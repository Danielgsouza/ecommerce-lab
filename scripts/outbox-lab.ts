/**
 * Laboratório do outbox: mede a latência evento → broker e DERRUBA o RabbitMQ de
 * verdade no meio do caminho para provar que nenhum evento se perde.
 *
 * Precisa da API rodando (npm run start:dev) e do Docker (npm run db:up).
 * Uso: npm run lab:outbox -- [pedidos=200]
 */
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { DEFAULT_DATABASE_URL } from '../src/shared/database/config';

const API = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const ORDERS = Number(process.argv[2] ?? 200);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function createOrders(n: number): Promise<{ ids: string[]; ok: number }> {
  const product = await post('/products', { name: 'lab-outbox', priceCents: 1000, stock: n });
  const results = await Promise.all(
    Array.from({ length: n }, () =>
      post('/orders', { items: [{ productId: product.body.id, quantity: 1 }] }),
    ),
  );
  return {
    ids: results.filter((r) => r.status === 201).map((r) => r.body.id),
    ok: results.filter((r) => r.status === 201).length,
  };
}

async function waitPublished(db: Client, ids: string[], timeoutMs = 60_000): Promise<number> {
  const started = Date.now();
  for (;;) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM platform.outbox WHERE aggregate_id = ANY($1::uuid[]) AND published_at IS NULL`,
      [ids],
    );
    if (rows[0].n === 0) return Date.now() - started;
    if (Date.now() - started > timeoutMs)
      throw new Error(`${rows[0].n} eventos não publicados em ${timeoutMs} ms`);
    await sleep(100);
  }
}

async function latency(db: Client, ids: string[]) {
  const { rows } = await db.query(
    `SELECT percentile_cont(ARRAY[0.5, 0.95, 0.99]) WITHIN GROUP (ORDER BY ms) AS p, max(ms) AS max, count(*)::int AS n
       FROM (SELECT extract(epoch FROM published_at - occurred_at) * 1000 AS ms
               FROM platform.outbox WHERE aggregate_id = ANY($1::uuid[])) t`,
    [ids],
  );
  const [p50, p95, p99] = (rows[0].p as number[]).map((v) => Math.round(v));
  return {
    eventos: rows[0].n as number,
    p50_ms: p50,
    p95_ms: p95,
    p99_ms: p99,
    max_ms: Math.round(rows[0].max),
  };
}

const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', ...args], { stdio: 'ignore' });

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL });
  await db.connect();
  console.log(`\nAPI: ${API} | ${ORDERS} pedidos por cenário\n`);

  // Cenário 1: broker saudável.
  const healthy = await createOrders(ORDERS);
  await waitPublished(db, healthy.ids);
  const r1 = {
    cenario: 'broker saudável',
    pedidos_aceitos: healthy.ok,
    ...(await latency(db, healthy.ids)),
  };

  // Cenário 2: o RabbitMQ cai no meio do caminho.
  console.log('Derrubando o RabbitMQ (docker compose stop rabbitmq)...');
  compose('stop', 'rabbitmq');
  const during = await createOrders(ORDERS);
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM platform.outbox WHERE aggregate_id = ANY($1::uuid[]) AND published_at IS NULL`,
    [during.ids],
  );
  console.log(
    `Com o broker fora: ${during.ok}/${ORDERS} pedidos aceitos, ${rows[0].n} eventos esperando no outbox.`,
  );
  await sleep(3000);
  console.log('Religando o RabbitMQ (docker compose start rabbitmq)...');
  compose('start', 'rabbitmq');
  const drainMs = await waitPublished(db, during.ids, 120_000);
  const r2 = {
    cenario: 'broker caiu e voltou',
    pedidos_aceitos: during.ok,
    ...(await latency(db, during.ids)),
  };

  console.table([r1, r2]);
  console.log(
    [
      `Depois que o broker voltou, o outbox foi esvaziado em ${(drainMs / 1000).toFixed(1)} s (inclui o tempo de o RabbitMQ subir).`,
      'Como ler:',
      '- pedidos_aceitos igual nos dois cenários: a API não depende do broker para funcionar.',
      '- a latência do cenário 2 é alta de propósito: é o tempo que os eventos esperaram, guardados, sem se perder.',
    ].join('\n'),
  );
  await db.end();
}

main().catch((err) => {
  console.error(err.cause?.code === 'ECONNREFUSED' ? `API não está rodando em ${API}` : err);
  try {
    compose('start', 'rabbitmq');
  } catch {
    /* já estava ligado */
  }
  process.exit(1);
});
