import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { startFakeGateway, FakeGateway } from '../../tools/fake-gateway/gateway';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { ConsumerHost } from '../../src/shared/messaging/consumer.host';
import { MessagingConnection } from '../../src/shared/messaging/messaging.connection';
import { OutboxRelay } from '../../src/shared/messaging/outbox.relay';

export interface HttpResult {
  status: number;
  headers: Headers;
  body: any;
}

/**
 * Sobe a aplicação de verdade + o gateway falso (outro servidor HTTP) em portas
 * aleatórias, ligados entre si como em produção: API → gateway por HTTP,
 * gateway → API por webhook assinado.
 */
export async function startHarness() {
  const gateway: FakeGateway = await startFakeGateway({
    webhookUrl: 'http://placeholder', // trocado abaixo, quando a API já tem porta
    webhookSecret: process.env.GATEWAY_WEBHOOK_SECRET!,
    chaos: { webhookDelayMs: 20, slowResponseMs: 1500 },
  });
  process.env.GATEWAY_URL = gateway.url;

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app: INestApplication = configureApp(moduleRef.createNestApplication({ rawBody: true }));
  await app.listen(0);
  const baseUrl = (await app.getUrl()).replace('[::1]', 'localhost');
  gateway.setWebhookUrl(`${baseUrl}/webhooks/payment-gateway`);

  const messaging = app.get(MessagingConnection);
  const consumers = app.get(ConsumerHost);
  const relay = app.get(OutboxRelay);
  await messaging.ready(); // conectado e com as filas dos consumidores criadas

  const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

  const request = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<HttpResult> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };

  const post = (path: string, body: unknown, headers?: Record<string, string>) =>
    request('POST', path, body, headers);
  const get = async (path: string) => (await request('GET', path)).body;

  const createProduct = async (stock: number, priceCents = 1000): Promise<string> => {
    const res = await post('/products', { name: 'produto de teste', priceCents, stock });
    if (res.status !== 201) throw new Error(`criar produto falhou: ${JSON.stringify(res.body)}`);
    return res.body.id as string;
  };

  const createOrder = async (
    stock = 10,
    quantity = 1,
  ): Promise<{ orderId: string; productId: string }> => {
    const productId = await createProduct(stock);
    const res = await post('/orders', { items: [{ productId, quantity }] });
    if (res.status !== 201) throw new Error(`criar pedido falhou: ${JSON.stringify(res.body)}`);
    return { orderId: res.body.id as string, productId };
  };

  /** Espera algo assíncrono (ex.: webhook) acontecer, sem sleep fixo. */
  const waitFor = async <T>(
    read: () => Promise<T>,
    done: (value: T) => boolean,
    timeoutMs = 5000,
  ): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    let value = await read();
    while (!done(value)) {
      if (Date.now() > deadline) {
        throw new Error(`waitFor: tempo esgotado. Último valor: ${JSON.stringify(value)}`);
      }
      await new Promise((r) => setTimeout(r, 25));
      value = await read();
    }
    return value;
  };

  const close = async () => {
    // Remove as filas e o exchange desta execução (prefixo exclusivo).
    await messaging.deleteTopology(consumers.consumerNames.flatMap((n) => consumers.queuesOf(n)));
    await gateway.close();
    await app.close();
    await db.end();
  };

  return {
    app,
    baseUrl,
    gateway,
    db,
    messaging,
    consumers,
    relay,
    request,
    post,
    get,
    createProduct,
    createOrder,
    waitFor,
    close,
  };
}

export type Harness = Awaited<ReturnType<typeof startHarness>>;

let counter = 0;
/** Gera uma Idempotency-Key única, como um cliente bem-comportado faria. */
export const newKey = (prefix = 'teste') => `${prefix}-${Date.now()}-${++counter}`;
