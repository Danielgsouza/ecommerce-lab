import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { OrdersService } from '../src/modules/orders';
import { signWebhook } from '../tools/fake-gateway/gateway';
import { Harness, newKey, startHarness } from './support/harness';

/**
 * Pagamentos de ponta a ponta: API real + Postgres real + gateway falso real (HTTP),
 * com as falhas que acontecem em produção: retry, timeout, resposta perdida,
 * webhook duplicado, fora de ordem e atrasado.
 */
describe('Pagamentos (e2e)', () => {
  let h: Harness;
  let orders: OrdersService;

  const pay = (orderId: string, paymentMethod = 'pm_ok', key = newKey('pay')) =>
    h.post(`/orders/${orderId}/payments`, { paymentMethod }, { 'idempotency-key': key });
  const paymentOf = (id: string) => h.get(`/payments/${id}`);
  const orderOf = (id: string) => h.get(`/orders/${id}`);
  const waitPayment = (id: string, status: string, timeoutMs?: number) =>
    h.waitFor(
      () => paymentOf(id),
      (p) => p.status === status,
      timeoutMs,
    );

  beforeAll(async () => {
    h = await startHarness();
    orders = h.app.get(OrdersService);
  });

  beforeEach(() => {
    h.gateway.setChaos({
      webhookDelayMs: 20,
      duplicateWebhooks: false,
      reverseWebhookOrder: false,
      loseResponses: false,
    });
  });

  afterAll(async () => {
    await h.close();
  });

  describe('fluxo básico', () => {
    it('responde 202 PENDING; o webhook aprova e o pedido vira PAID', async () => {
      const { orderId } = await h.createOrder();

      const res = await pay(orderId, 'pm_ok');
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ orderId, status: 'PENDING', amountCents: 1000 });
      expect(res.body.providerChargeId).toMatch(/^ch_/);

      await waitPayment(res.body.id, 'SUCCEEDED');
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('cartão recusado: pagamento FAILED, o pedido continua pagável', async () => {
      const { orderId } = await h.createOrder();

      const declined = await pay(orderId, 'pm_declined');
      const failed = await waitPayment(declined.body.id, 'FAILED');
      expect(failed.failureReason).toBe('card_declined');
      expect((await orderOf(orderId)).status).toBe('PENDING_PAYMENT');

      // Nova tentativa com outro cartão cria OUTRO pagamento e funciona.
      const retry = await pay(orderId, 'pm_ok');
      expect(retry.body.id).not.toBe(declined.body.id);
      await waitPayment(retry.body.id, 'SUCCEEDED');
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('pedido já pago não aceita novo pagamento', async () => {
      const { orderId } = await h.createOrder();
      await waitPayment((await pay(orderId)).body.id, 'SUCCEEDED');

      const again = await pay(orderId);
      expect(again.status).toBe(409);
      expect(again.body.error).toBe('ORDER_NOT_PAYABLE');
    });

    it('pedido inexistente → 404', async () => {
      const res = await pay(randomUUID());
      expect(res.status).toBe(404);
    });
  });

  describe('idempotência', () => {
    it('exige Idempotency-Key para pagar', async () => {
      const { orderId } = await h.createOrder();
      const res = await h.post(`/orders/${orderId}/payments`, { paymentMethod: 'pm_ok' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('clique duplo: 10 requisições simultâneas com a mesma chave geram UMA cobrança', async () => {
      const { orderId } = await h.createOrder();
      const before = h.gateway.stats();
      const key = newKey('clique-duplo');

      const results = await Promise.all(
        Array.from({ length: 10 }, () => pay(orderId, 'pm_ok', key)),
      );

      // Quem chegou enquanto a primeira executava recebe 409 (tente de novo); o resto, 202.
      expect(results.every((r) => r.status === 202 || r.status === 409)).toBe(true);
      const accepted = results.filter((r) => r.status === 202);
      expect(new Set(accepted.map((r) => r.body.id)).size).toBe(1);
      expect(h.gateway.stats().chargesCreated - before.chargesCreated).toBe(1);

      // Depois de concluída, a mesma chave devolve a resposta gravada.
      const replay = await pay(orderId, 'pm_ok', key);
      expect(replay.status).toBe(202);
      expect(replay.headers.get('idempotent-replayed')).toBe('true');
      expect(replay.body.id).toBe(accepted[0].body.id);
    });

    it('mesma chave com corpo diferente → 422', async () => {
      const { orderId } = await h.createOrder();
      const key = newKey('reuso');
      expect((await pay(orderId, 'pm_ok', key)).status).toBe(202);

      const reused = await pay(orderId, 'pm_declined', key);
      expect(reused.status).toBe(422);
      expect(reused.body.error).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('chaves diferentes ao mesmo tempo: o banco garante um único pagamento ativo', async () => {
      const { orderId } = await h.createOrder();
      const before = h.gateway.stats();

      const results = await Promise.all(Array.from({ length: 10 }, () => pay(orderId, 'pm_ok')));

      expect(results.every((r) => r.status === 202)).toBe(true);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(h.gateway.stats().chargesCreated - before.chargesCreated).toBe(1);
      const { rows } = await h.db.query(
        'SELECT count(*)::int AS n FROM payments.payments WHERE order_id = $1',
        [orderId],
      );
      expect(rows[0].n).toBe(1);
    });

    it('POST /orders com a mesma chave: um pedido só e o estoque baixa uma vez', async () => {
      const productId = await h.createProduct(10);
      const key = newKey('pedido');
      const body = { items: [{ productId, quantity: 3 }] };

      const results = await Promise.all(
        Array.from({ length: 5 }, () => h.post('/orders', body, { 'idempotency-key': key })),
      );

      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(results.filter((r) => r.headers.get('idempotent-replayed')).length).toBe(4);
      expect((await h.get(`/products/${productId}`)).stock).toBe(7);
    });
  });

  describe('falhas do gateway', () => {
    it('503 na primeira tentativa: retry com a mesma chave, uma cobrança só', async () => {
      const { orderId } = await h.createOrder();
      const before = h.gateway.stats();

      const res = await pay(orderId, 'pm_flaky');

      expect(res.status).toBe(202);
      expect(res.body.providerChargeId).toMatch(/^ch_/);
      const after = h.gateway.stats();
      expect(after.chargeRequests - before.chargeRequests).toBe(2);
      expect(after.chargesCreated - before.chargesCreated).toBe(1);
      await waitPayment(res.body.id, 'SUCCEEDED');
    });

    it('timeout: o retry encontra a cobrança que já tinha sido criada', async () => {
      const { orderId } = await h.createOrder();
      const before = h.gateway.stats();

      const res = await pay(orderId, 'pm_slow');

      expect(res.status).toBe(202);
      expect(res.body.providerChargeId).toMatch(/^ch_/);
      const after = h.gateway.stats();
      expect(after.chargeRequests - before.chargeRequests).toBeGreaterThanOrEqual(2);
      expect(after.chargesCreated - before.chargesCreated).toBe(1);
    });

    it('resposta perdida: resultado ambíguo fica PENDING e o webhook resolve', async () => {
      h.gateway.setChaos({ loseResponses: true, webhookDelayMs: 1500 });
      const { orderId } = await h.createOrder();
      const before = h.gateway.stats();

      const res = await pay(orderId, 'pm_ok');

      // Todas as tentativas "falharam" do nosso lado, mas a cobrança EXISTE no gateway.
      // Marcar como FAILED aqui seria um bug grave: o cliente foi cobrado.
      expect(res.status).toBe(202);
      expect(res.body.status).toBe('PENDING');
      expect(res.body.providerChargeId).toBeNull();
      expect(h.gateway.stats().chargesCreated - before.chargesCreated).toBe(1);

      const settled = await waitPayment(res.body.id, 'SUCCEEDED');
      expect(settled.providerChargeId).toMatch(/^ch_/); // veio pelo webhook
      expect((await orderOf(orderId)).status).toBe('PAID');
    });
  });

  describe('webhooks', () => {
    it('duplicados e fora de ordem: estado final correto, cada evento aplicado uma vez', async () => {
      h.gateway.setChaos({ duplicateWebhooks: true, reverseWebhookOrder: true });
      const { orderId } = await h.createOrder();
      const before = h.gateway.stats();

      const res = await pay(orderId, 'pm_ok');
      await waitPayment(res.body.id, 'SUCCEEDED');
      await h.gateway.drain();

      // 2 eventos × 2 entregas = 4 webhooks recebidos com sucesso...
      expect(h.gateway.stats().webhookDeliveries - before.webhookDeliveries).toBe(4);
      // ...mas só 2 eventos distintos registrados. O "processing" chegou DEPOIS
      // do "succeeded" (ordem invertida) e foi ignorado pela máquina de estados.
      const { rows } = await h.db.query(
        `SELECT type, outcome FROM payments.webhook_events WHERE payment_id = $1 ORDER BY type`,
        [res.body.id],
      );
      expect(rows).toEqual([
        { type: 'payment.processing', outcome: 'ignored:already_final' },
        { type: 'payment.succeeded', outcome: 'payment_succeeded' },
      ]);
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('assinatura inválida → 401', async () => {
      const body = JSON.stringify({ id: 'evt_x', type: 'payment.succeeded' });
      const send = (signature: string) =>
        fetch(`${h.baseUrl}/webhooks/payment-gateway`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'gateway-signature': signature },
          body,
        });
      const now = Math.floor(Date.now() / 1000);

      expect((await send('t=1,v1=abc')).status).toBe(401);
      expect((await send(signWebhook('whsec_segredo_de_um_atacante', body, now))).status).toBe(401);
      expect(
        (await send(signWebhook(process.env.GATEWAY_WEBHOOK_SECRET!, body, now - 3600))).status,
      ).toBe(401);
    });

    it('evento para pagamento desconhecido: aceita (200) e registra, sem efeito', async () => {
      const event = {
        id: `evt_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { chargeId: 'ch_x', failureReason: null, metadata: { paymentId: randomUUID() } },
      };
      const body = JSON.stringify(event);
      const res = await fetch(`${h.baseUrl}/webhooks/payment-gateway`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'gateway-signature': signWebhook(
            process.env.GATEWAY_WEBHOOK_SECRET!,
            body,
            Math.floor(Date.now() / 1000),
          ),
        },
        body,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ received: true, outcome: 'unknown_payment' });
    });
  });

  describe('expiração de reservas', () => {
    it('pedido não pago expira, devolve o estoque e deixa de ser pagável', async () => {
      const { orderId, productId } = await h.createOrder(5, 2);
      expect((await h.get(`/products/${productId}`)).stock).toBe(3);

      const expired = await orders.expireStale(0);

      expect(expired).toContain(orderId);
      expect((await orderOf(orderId)).status).toBe('CANCELLED');
      expect((await h.get(`/products/${productId}`)).stock).toBe(5);
      expect((await pay(orderId)).body.error).toBe('ORDER_NOT_PAYABLE');
    });

    // Desde a fase 3, o REFUND_PENDING dura milissegundos: um consumidor executa o
    // reembolso logo em seguida. O fluxo completo é testado em events.e2e-spec.ts.
    it('pagamento aprovado DEPOIS da expiração → marcado para reembolso', async () => {
      h.gateway.setChaos({ webhookDelayMs: 800 });
      const { orderId } = await h.createOrder();

      const res = await pay(orderId, 'pm_ok');
      await orders.expireStale(0); // expira antes de o webhook chegar

      await h.waitFor(
        () => paymentOf(res.body.id),
        (pay) => ['REFUND_PENDING', 'REFUNDED'].includes(pay.status),
      );
      expect((await orderOf(orderId)).status).toBe('CANCELLED');
    });

    it('várias instâncias expirando ao mesmo tempo (SKIP LOCKED): nada é processado duas vezes', async () => {
      const productId = await h.createProduct(10);
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        ids.push((await h.post('/orders', { items: [{ productId, quantity: 1 }] })).body.id);
      }
      expect((await h.get(`/products/${productId}`)).stock).toBe(4);

      // 3 "instâncias" do job, cada uma em lotes de 2, rodando em paralelo.
      const instance = async () => {
        const mine: string[] = [];
        for (
          let batch = await orders.expireStale(0, 2);
          batch.length;
          batch = await orders.expireStale(0, 2)
        ) {
          mine.push(...batch);
        }
        return mine;
      };
      const all = (await Promise.all([instance(), instance(), instance()])).flat();

      expect(new Set(all).size).toBe(all.length); // nenhum pedido em duas instâncias
      expect(all).toEqual(expect.arrayContaining(ids));
      expect((await h.get(`/products/${productId}`)).stock).toBe(10); // devolvido uma vez só
    });
  });
});
