/**
 * Laboratório de overselling.
 *
 * Para cada estratégia: cria um produto com ESTOQUE unidades e dispara
 * REQUISICOES pedidos simultâneos de 1 unidade. Depois confere:
 *   - quantos pedidos foram criados (201)
 *   - quantos foram recusados por falta de estoque ou conflito (409)
 *   - se vendemos mais do que tínhamos (overselling)
 *   - se a conta fecha: vendidos + estoque final == estoque inicial
 *
 * Uso: npm run lab:oversell -- [estoque=10] [requisicoes=200]
 * (precisa da API rodando: npm run start:dev)
 */
import 'dotenv/config';

const API = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const STOCK = Number(process.argv[2] ?? 10);
const REQUESTS = Number(process.argv[3] ?? 200);
const STRATEGIES = ['naive', 'pessimistic', 'optimistic', 'atomic'] as const;

async function post(path: string, body: unknown) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function run(strategy: (typeof STRATEGIES)[number]) {
  const created = await post('/products', {
    name: `lab-${strategy}`,
    priceCents: 1000,
    stock: STOCK,
  });
  if (created.status !== 201)
    throw new Error(`Falha ao criar produto: ${JSON.stringify(created.body)}`);
  const productId: string = created.body.id;

  const started = performance.now();
  const results = await Promise.all(
    Array.from({ length: REQUESTS }, () =>
      post(`/orders?strategy=${strategy}`, { items: [{ productId, quantity: 1 }] }),
    ),
  );
  const elapsedMs = Math.round(performance.now() - started);

  const count = (pred: (r: (typeof results)[number]) => boolean) => results.filter(pred).length;
  const sold = count((r) => r.status === 201);
  const noStock = count((r) => r.body?.error === 'INSUFFICIENT_STOCK');
  const conflicts = count((r) => r.body?.error === 'CONCURRENCY_CONFLICT');
  const other = REQUESTS - sold - noStock - conflicts;

  const product = (await (await fetch(`${API}/products/${productId}`)).json()) as { stock: number };
  const finalStock = product.stock;
  const balanced = sold + finalStock === STOCK;

  return {
    estrategia: strategy,
    vendidos: sold,
    sem_estoque: noStock,
    conflitos: conflicts,
    outros_erros: other,
    estoque_final: finalStock,
    overselling: sold > STOCK ? `SIM (+${sold - STOCK})` : 'não',
    conta_fecha: balanced ? 'sim' : 'NÃO',
    tempo_ms: elapsedMs,
  };
}

async function main() {
  console.log(`\nEstoque inicial: ${STOCK} | Pedidos simultâneos: ${REQUESTS} | API: ${API}\n`);
  const rows = [];
  for (const s of STRATEGIES) rows.push(await run(s));
  console.table(rows);
  console.log(
    [
      'Como ler:',
      '- naive: vende mais do que tem e a conta não fecha (lost update).',
      '- pessimistic: correto; pedidos pelo mesmo produto viram fila no banco.',
      '- optimistic: correto, mas com muita disputa algumas tentativas se esgotam (conflitos).',
      '- atomic: correto e geralmente o mais rápido para um contador simples.',
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error(err.cause?.code === 'ECONNREFUSED' ? `API não está rodando em ${API}` : err);
  process.exit(1);
});
