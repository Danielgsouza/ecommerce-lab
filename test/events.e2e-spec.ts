import 'reflect-metadata';
import { OrdersService } from '../src/modules/orders';
import { NOTIFICATIONS_CONSUMER } from '../src/modules/notifications/notifications.service';
import { REFUNDS_CONSUMER } from '../src/modules/payments/refunds.consumer';
import { Harness, newKey, startHarness } from './support/harness';

/**
 * Fase 3 de ponta a ponta: outbox → relay → RabbitMQ (de verdade) → consumidores.
 * Prova as garantias: atomicidade do outbox, entrega pelo menos uma vez, consumidores
 * idempotentes, retry com backoff, DLQ e tolerância ao broker fora do ar.
 */
describe('Eventos (e2e)', () => {
  let h: Harness;
  let orders: OrdersService;

  const pay = (orderId: string, paymentMethod = 'pm_ok') =>
    h.post(`/orders/${orderId}/payments`, { paymentMethod }, { 'idempotency-key': newKey('pay') });
  const notificationsOf = (orderId: string) => h.get(`/orders/${orderId}/notifications`);
  const outboxOf = async (orderId: string, type?: string) =>
    (
      await h.db.query(
        `SELECT id, event_type, payload, occurred_at, published_at FROM platform.outbox
          WHERE aggregate_id = $1 AND ($2::text IS NULL OR event_type = $2) ORDER BY occurred_at`,
        [orderId, type ?? null],
      )
    ).rows;
  const dlqCount = (consumer: string) =>
    h.messaging.messageCount(h.messaging.names.deadLetterQueue(consumer));

  beforeAll(async () => {
    h = await startHarness();
    orders = h.app.get(OrdersService);
  });

  beforeEach(() => {
    h.gateway.setChaos({ webhookDelayMs: 20, refundFailures: 0 });
    h.relay.start();
  });

  afterAll(async () => {
    await h.close();
  });

  describe('outbox', () => {
    it('o evento é gravado na mesma transação do pedido e o relay publica', async () => {
      const { orderId } = await h.createOrder();

      const [placed] = await outboxOf(orderId, 'order.placed');
      expect(placed.payload).toMatchObject({ orderId, totalCents: 1000 });

      const published = await h.waitFor(
        () => outboxOf(orderId, 'order.placed'),
        (rows) => rows[0].published_at !== null,
      );
      expect(published[0].published_at.getTime()).toBeGreaterThanOrEqual(
        published[0].occurred_at.getTime(),
      );
    });

    it('rollback não gera evento: pedido sem estoque não deixa nada no outbox', async () => {
      const productId = await h.createProduct(0);
      const count = async () =>
        (
          await h.db.query(
            `SELECT count(*)::int AS n FROM platform.outbox WHERE event_type = 'order.placed'`,
          )
        ).rows[0].n as number;
      const before = await count();

      const res = await h.post('/orders', { items: [{ productId, quantity: 1 }] });

      expect(res.status).toBe(409);
      expect(await count()).toBe(before);
    });

    it('broker fora do ar: a API continua aceitando pedidos e os eventos esperam no outbox', async () => {
      h.relay.stop(); // equivalente ao relay sem conseguir publicar

      const { orderId } = await h.createOrder();
      await new Promise((r) => setTimeout(r, 300));
      expect((await outboxOf(orderId))[0].published_at).toBeNull();

      h.relay.start(); // "broker voltou"
      await h.waitFor(
        () => outboxOf(orderId),
        (rows) => rows.every((r) => r.published_at !== null),
      );
    });

    it('vários relays em paralelo não publicam o mesmo evento duas vezes', async () => {
      h.relay.stop();
      const productId = await h.createProduct(100);
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) {
        ids.push((await h.post('/orders', { items: [{ productId, quantity: 1 }] })).body.id);
      }

      // 3 "instâncias" do relay publicando em paralelo até não sobrar nada.
      const instance = async () => {
        while ((await h.relay.publishBatch()) > 0) {
          /* próximo lote */
        }
      };
      await Promise.all([instance(), instance(), instance()]);

      // Só os eventos DESTE teste: o banco pode ter eventos de outros testes ainda
      // sob o lease de uma instância que já foi desligada.
      const { rows } = await h.db.query(
        `SELECT count(*) FILTER (WHERE published_at IS NULL)::int AS pendentes,
                max(attempts)::int AS max_tentativas
           FROM platform.outbox WHERE aggregate_id = ANY($1::uuid[])`,
        [ids],
      );
      expect(rows[0].pendentes).toBe(0);
      expect(rows[0].max_tentativas).toBe(1); // nenhum evento foi reservado duas vezes
    });
  });

  describe('notificações', () => {
    it('pagamento aprovado → "Pagamento confirmado", uma vez só', async () => {
      const { orderId } = await h.createOrder();
      await pay(orderId);

      const list = await h.waitFor(
        () => notificationsOf(orderId),
        (n) => n.length === 1,
      );
      expect(list[0]).toMatchObject({ kind: 'order_paid', title: 'Pagamento confirmado 🎉' });
    });

    it('evento entregue de novo (at-least-once) não gera notificação duplicada', async () => {
      const { orderId } = await h.createOrder();
      await pay(orderId);
      await h.waitFor(
        () => notificationsOf(orderId),
        (n) => n.length === 1,
      );
      const before = h.consumers.statsOf(NOTIFICATIONS_CONSUMER).processed;

      // Republica o MESMO evento duas vezes, como faria um relay que caiu depois de
      // publicar e antes de marcar published_at.
      const [paid] = await outboxOf(orderId, 'order.paid');
      const envelope = Buffer.from(
        JSON.stringify({
          id: paid.id,
          type: 'order.paid',
          aggregateId: orderId,
          occurredAt: paid.occurred_at,
          payload: paid.payload,
        }),
      );
      await h.messaging.publishRaw('order.paid', envelope, paid.id);
      await h.messaging.publishRaw('order.paid', envelope, paid.id);

      await h.waitFor(
        async () => h.consumers.statsOf(NOTIFICATIONS_CONSUMER).processed,
        (n) => n >= before + 2,
      );
      expect(await notificationsOf(orderId)).toHaveLength(1);
    });

    it('pagamento recusado e pedido expirado também notificam', async () => {
      // A expiração vem ANTES: expireStale(0) cancela TODOS os pedidos pendentes,
      // inclusive um com pagamento recusado (que continua PENDING_PAYMENT).
      const expired = await h.createOrder();
      await orders.expireStale(0);
      const declined = await h.createOrder();
      await pay(declined.orderId, 'pm_declined');

      const [failedMsg] = await h.waitFor(
        () => notificationsOf(declined.orderId),
        (n) => n.length >= 1,
      );
      expect(failedMsg.kind).toBe('payment_failed');
      const cancelled = await h.waitFor(
        () => notificationsOf(expired.orderId),
        (n) => n.some((x: { kind: string }) => x.kind === 'order_cancelled'),
      );
      expect(cancelled.map((n: { kind: string }) => n.kind)).toContain('order_cancelled');
    });

    it('mensagem malformada vai direto para a DLQ, sem derrubar o consumidor', async () => {
      const before = h.consumers.statsOf(NOTIFICATIONS_CONSUMER).deadLettered;
      await h.messaging.publishRaw('order.paid', Buffer.from('isto não é json'));
      await h.waitFor(
        async () => h.consumers.statsOf(NOTIFICATIONS_CONSUMER).deadLettered,
        (n) => n === before + 1,
      );
      expect(await dlqCount(NOTIFICATIONS_CONSUMER)).toBeGreaterThanOrEqual(1);

      // O consumidor continua vivo: um evento novo é processado normalmente.
      const { orderId } = await h.createOrder();
      await pay(orderId);
      await h.waitFor(
        () => notificationsOf(orderId),
        (n) => n.length === 1,
      );
    });
  });

  describe('reembolso automático', () => {
    /** Pagamento aprovado DEPOIS que o pedido expirou: o cenário que exige reembolso. */
    const latePayment = async () => {
      h.gateway.setChaos({ webhookDelayMs: 600 });
      const { orderId } = await h.createOrder();
      const res = await pay(orderId);
      await orders.expireStale(0);
      return { orderId, paymentId: res.body.id as string };
    };
    const paymentOf = (id: string) => h.get(`/payments/${id}`);

    it('pagamento aprovado após a expiração é reembolsado e o cliente é avisado', async () => {
      const before = h.gateway.stats();
      const { orderId, paymentId } = await latePayment();

      const refunded = await h.waitFor(
        () => paymentOf(paymentId),
        (p) => p.status === 'REFUNDED',
      );
      expect(refunded.providerRefundId).toMatch(/^re_/);
      expect(h.gateway.stats().refundsCreated - before.refundsCreated).toBe(1);

      const kinds = await h.waitFor(
        async () => (await notificationsOf(orderId)).map((n: { kind: string }) => n.kind),
        (k) => k.includes('payment_refunded'),
      );
      expect(kinds).toEqual(expect.arrayContaining(['order_cancelled', 'payment_refunded']));
    });

    it('gateway instável: retry com backoff pela fila até o reembolso dar certo', async () => {
      const { paymentId } = await latePayment();
      const before = {
        gw: h.gateway.stats(),
        retried: h.consumers.statsOf(REFUNDS_CONSUMER).retried,
      };
      h.gateway.setChaos({ refundFailures: 2 }); // falha 2x, a 3ª (última) tentativa funciona

      await h.waitFor(
        () => paymentOf(paymentId),
        (p) => p.status === 'REFUNDED',
        10_000,
      );
      const gw = h.gateway.stats();
      expect(h.consumers.statsOf(REFUNDS_CONSUMER).retried - before.retried).toBe(2);
      expect(gw.refundRequests - before.gw.refundRequests).toBe(3);
      expect(gw.refundsCreated - before.gw.refundsCreated).toBe(1);
    });

    it('gateway fora do ar: esgota as tentativas, vai para a DLQ e o pagamento fica REFUND_PENDING', async () => {
      const { paymentId } = await latePayment();
      h.gateway.setChaos({ refundFailures: 1000 });
      const before = h.consumers.statsOf(REFUNDS_CONSUMER).deadLettered;

      await h.waitFor(
        async () => h.consumers.statsOf(REFUNDS_CONSUMER).deadLettered,
        (n) => n === before + 1,
        10_000,
      );
      expect((await paymentOf(paymentId)).status).toBe('REFUND_PENDING');
      expect(await dlqCount(REFUNDS_CONSUMER)).toBeGreaterThanOrEqual(1);
      h.gateway.setChaos({ refundFailures: 0 });
    });
  });
});
