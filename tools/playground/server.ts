/**
 * Servidor do PLAYGROUND: um painel no navegador para ver o ecommerce-lab funcionando.
 *
 * Ferramenta de desenvolvimento, não faz parte da aplicação. Ele:
 *  - serve a página (index.html);
 *  - repassa /api/* para a API e /gw/* para o gateway falso (mesma origem, sem CORS);
 *  - mostra os "bastidores": outbox, filas do RabbitMQ e estatísticas do gateway;
 *  - oferece um atalho de laboratório: "envelhecer" um pedido para simular o tempo passando.
 *
 * Uso: npm run demo (sobe tudo) ou npm run playground (só o painel).
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Pool } from 'pg';
import { DEFAULT_DATABASE_URL } from '../../src/shared/database/config';

const PORT = Number(process.env.PLAYGROUND_PORT ?? 5173);
const API = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:4000';
const RABBIT_ADMIN = process.env.RABBITMQ_MANAGEMENT_URL ?? 'http://localhost:15672';
const RABBIT_AUTH =
  'Basic ' + Buffer.from(process.env.RABBITMQ_MANAGEMENT_AUTH ?? 'lab:lab').toString('base64');

const db = new Pool({ connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, max: 3 });

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** Repassa a requisição para a API ou o gateway, preservando o que importa para os testes. */
async function proxy(req: IncomingMessage, res: ServerResponse, target: string): Promise<void> {
  const body = ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : await readBody(req);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const key = req.headers['idempotency-key'];
  if (typeof key === 'string') headers['idempotency-key'] = key;
  try {
    const upstream = await fetch(target, { method: req.method, headers, body });
    const out: Record<string, string> = {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
    };
    const replayed = upstream.headers.get('idempotent-replayed');
    if (replayed) out['idempotent-replayed'] = replayed;
    res.writeHead(upstream.status, out);
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    json(res, 502, { error: 'SERVICO_FORA_DO_AR', message: `Não consegui falar com ${target}` });
  }
}

async function online(url: string, init?: RequestInit): Promise<boolean> {
  try {
    return (await fetch(url, { ...init, signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

/** Tudo o que acontece por trás da tela, num único JSON para o painel desenhar. */
async function bastidores() {
  const rabbitInit = { headers: { authorization: RABBIT_AUTH } };
  const [api, gateway, rabbit] = await Promise.all([
    online(`${API}/health`),
    online(`${GATEWAY}/v1/_stats`),
    online(`${RABBIT_ADMIN}/api/overview`, rabbitInit),
  ]);

  let outbox = { pendentes: 0, recentes: [] as unknown[] };
  try {
    const pend = await db.query(
      `SELECT count(*)::int AS n FROM platform.outbox WHERE published_at IS NULL`,
    );
    const recentes = await db.query(
      `SELECT event_type AS tipo, aggregate_id AS agregado, published_at IS NOT NULL AS publicado,
              round(extract(epoch FROM published_at - occurred_at) * 1000)::int AS latencia_ms,
              occurred_at AS ocorreu_em
         FROM platform.outbox ORDER BY occurred_at DESC LIMIT 14`,
    );
    outbox = { pendentes: pend.rows[0].n as number, recentes: recentes.rows };
  } catch {
    /* banco fora do ar: o painel mostra o status */
  }

  let filas: { nome: string; mensagens: number; consumidores: number }[] = [];
  if (rabbit) {
    try {
      const res = await fetch(`${RABBIT_ADMIN}/api/queues/%2F`, rabbitInit);
      const all = (await res.json()) as { name: string; messages?: number; consumers?: number }[];
      filas = all
        .filter((q) => !q.name.startsWith('test.')) // filas dos testes automáticos não interessam aqui
        .map((q) => ({ nome: q.name, mensagens: q.messages ?? 0, consumidores: q.consumers ?? 0 }))
        .sort((a, b) => a.nome.localeCompare(b.nome));
    } catch {
      /* painel do RabbitMQ indisponível */
    }
  }

  let gatewayStats: unknown = null;
  if (gateway) gatewayStats = await (await fetch(`${GATEWAY}/v1/_stats`)).json();

  return { servicos: { api, gateway, rabbitmq: rabbit }, outbox, filas, gateway: gatewayStats };
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://playground');
  const handle = async () => {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = await readFile(join(__dirname, 'index.html'));
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      return res.end(html);
    }
    if (url.pathname.startsWith('/api/'))
      return proxy(req, res, API + url.pathname.slice(4) + url.search);
    if (url.pathname.startsWith('/gw/'))
      return proxy(req, res, GATEWAY + url.pathname.slice(3) + url.search);
    if (req.method === 'GET' && url.pathname === '/bastidores')
      return json(res, 200, await bastidores());

    // Atalho de laboratório: faz o pedido "nascer" 20 minutos atrás. O job de expiração
    // (a cada ORDER_EXPIRY_INTERVAL_MS) vai cancelá-lo como se o tempo tivesse passado.
    if (req.method === 'POST' && url.pathname === '/bastidores/envelhecer') {
      const { orderId } = JSON.parse((await readBody(req)).toString() || '{}') as {
        orderId?: string;
      };
      const r = await db.query(
        `UPDATE orders.orders SET created_at = created_at - interval '20 minutes'
          WHERE id = $1 AND status = 'PENDING_PAYMENT'`,
        [orderId],
      );
      return json(res, 200, { envelhecidos: r.rowCount });
    }
    json(res, 404, { error: 'NAO_ENCONTRADO' });
  };
  handle().catch((err: Error) => json(res, 500, { error: err.message }));
});

server.listen(PORT, () => {
  console.log(`[playground] painel em http://localhost:${PORT}`);
});
