/**
 * Laboratório de pagamentos: roda cenários de falha reais contra a API e o gateway falso
 * e mostra, para cada um, quantas cobranças o cliente REALMENTE sofreu.
 *
 * Precisa de três terminais:
 *   npm run gateway      (gateway falso na porta 4000)
 *   npm run start:dev    (API na porta 3000)
 *   npm run lab:payments
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';

const API = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:4000';

interface Res {
  status: number;
  body: any;
}

async function call(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Res> {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const stats = async () =>
  (await call('GET', `${GATEWAY}/v1/_stats`)).body as { chargesCreated: number };
const chaos = (c: Record<string, unknown>) => call('POST', `${GATEWAY}/v1/_chaos`, c);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function newOrder(): Promise<string> {
  const product = await call('POST', `${API}/products`, {
    name: 'lab',
    priceCents: 4990,
    stock: 100,
  });
  const order = await call('POST', `${API}/orders`, {
    items: [{ productId: product.body.id, quantity: 1 }],
  });
  return order.body.id as string;
}

/** Espera os webhooks chegarem e devolve o status final do pedido. */
async function settle(orderId: string): Promise<string> {
  for (let i = 0; i < 80; i++) {
    const order = (await call('GET', `${API}/orders/${orderId}`)).body;
    if (order.status !== 'PENDING_PAYMENT') break;
    await sleep(100);
  }
  await sleep(300); // deixa duplicatas/atrasados chegarem também
  const order = (await call('GET', `${API}/orders/${orderId}`)).body;
  return order.status as string;
}

async function scenario(
  name: string,
  setup: Record<string, unknown>,
  requests: number,
  paymentMethod: string,
  sameKey: boolean,
) {
  await chaos({
    webhookDelayMs: 200,
    duplicateWebhooks: false,
    reverseWebhookOrder: false,
    loseResponses: false,
    ...setup,
  });
  const orderId = await newOrder();
  const before = await stats();
  const key = `lab-${randomUUID()}`;

  const results = await Promise.all(
    Array.from({ length: requests }, () =>
      call(
        'POST',
        `${API}/orders/${orderId}/payments`,
        { paymentMethod },
        { 'idempotency-key': sameKey ? key : `lab-${randomUUID()}` },
      ),
    ),
  );
  const order = await settle(orderId);
  const charges = (await stats()).chargesCreated - before.chargesCreated;
  const paymentIds = new Set(results.filter((r) => r.status === 202).map((r) => r.body.id));
  const firstPayment = [...paymentIds][0];
  const payment = firstPayment
    ? (await call('GET', `${API}/payments/${firstPayment}`)).body.status
    : '-';

  const count = (s: number) => results.filter((r) => r.status === s).length;
  return {
    cenario: name,
    requisicoes: requests,
    resp_202: count(202),
    resp_409: count(409),
    pagamentos: paymentIds.size,
    cobrancas_no_gateway: charges,
    pagamento: payment,
    pedido: order,
    cliente_cobrado_a_mais: charges > 1 ? `SIM (${charges}x)` : 'não',
  };
}

async function main() {
  console.log(`\nAPI: ${API} | Gateway: ${GATEWAY}\n`);
  const rows = [];
  rows.push(await scenario('caminho feliz', {}, 1, 'pm_ok', true));
  rows.push(await scenario('clique duplo (mesma chave)', {}, 20, 'pm_ok', true));
  rows.push(await scenario('20 abas (chaves diferentes)', {}, 20, 'pm_ok', false));
  rows.push(await scenario('gateway instável (503)', {}, 1, 'pm_flaky', true));
  rows.push(
    await scenario(
      'resposta perdida na rede',
      { loseResponses: true, webhookDelayMs: 1500 },
      1,
      'pm_ok',
      true,
    ),
  );
  rows.push(await scenario('webhooks duplicados', { duplicateWebhooks: true }, 1, 'pm_ok', true));
  rows.push(
    await scenario('webhooks fora de ordem', { reverseWebhookOrder: true }, 1, 'pm_ok', true),
  );
  rows.push(await scenario('cartão recusado', {}, 1, 'pm_declined', true));
  await chaos({ loseResponses: false, duplicateWebhooks: false, reverseWebhookOrder: false });

  console.table(rows);
  console.log(
    [
      'Como ler:',
      '- cobrancas_no_gateway é o que importa para o cliente: NUNCA pode passar de 1 (uma recusada também conta como tentativa).',
      '- 409 = "outra requisição com esta chave ainda está em andamento": o cliente tenta de novo depois.',
      '- resposta perdida: a API não soube o resultado, mas NÃO marcou como falha; o webhook resolveu.',
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error(
    err.cause?.code === 'ECONNREFUSED'
      ? 'API ou gateway não estão rodando (veja o topo do script)'
      : err,
  );
  process.exit(1);
});
