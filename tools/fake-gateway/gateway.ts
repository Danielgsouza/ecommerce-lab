/**
 * Gateway de pagamento FALSO, que se comporta como um provedor real (Stripe, Adyen,
 * Pagar.me...) e falha de propósito, do jeito que provedores reais falham.
 *
 * Ele é um "sistema externo": roda em outro processo, tem sua própria API e não
 * compartilha código com a aplicação. A assinatura dos webhooks é implementada aqui
 * de forma independente, exatamente como faria um provedor de verdade.
 *
 * Métodos de pagamento de teste (como os cartões de teste dos provedores reais):
 *   pm_ok        → aprovado
 *   pm_declined  → recusado (card_declined)
 *   pm_flaky     → a 1ª tentativa responde 503; o retry com a mesma chave funciona
 *   pm_slow      → registra a cobrança, mas demora para responder (o cliente dá timeout)
 *
 * Caos nos webhooks (configurável): atraso, entrega duplicada e ordem invertida.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const PAYMENT_METHODS = ['pm_ok', 'pm_declined', 'pm_flaky', 'pm_slow'] as const;
type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface Chaos {
  /** Quanto tempo depois da cobrança os webhooks são enviados. */
  webhookDelayMs: number;
  /** Envia cada webhook duas vezes (entrega at-least-once). */
  duplicateWebhooks: boolean;
  /** Envia o evento final ANTES do evento "processing". */
  reverseWebhookOrder: boolean;
  /** Atraso da resposta para pm_slow. */
  slowResponseMs: number;
  /**
   * Processa a cobrança (e manda os webhooks), mas derruba a conexão sem responder.
   * Simula "o servidor fez, mas a resposta se perdeu na rede": o pior caso possível.
   */
  loseResponses: boolean;
  /** As próximas N requisições de reembolso respondem 503. */
  refundFailures: number;
}

export interface FakeGatewayOptions {
  port?: number;
  webhookUrl: string;
  webhookSecret: string;
  chaos?: Partial<Chaos>;
  log?: (message: string) => void;
}

interface Charge {
  id: string;
  amountCents: number;
  currency: string;
  paymentMethod: PaymentMethod;
  metadata: Record<string, string>;
  status: 'processing' | 'succeeded' | 'failed';
  failureReason: string | null;
  createdAt: string;
  requestHash: string;
}

export interface GatewayStats {
  chargeRequests: number;
  chargesCreated: number;
  webhookDeliveries: number;
  webhookRejections: number;
  refundRequests: number;
  refundsCreated: number;
}

export interface FakeGateway {
  url: string;
  stats(): GatewayStats;
  setChaos(chaos: Partial<Chaos>): void;
  setWebhookUrl(url: string): void;
  /** Espera todos os webhooks pendentes serem entregues. */
  drain(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_CHAOS: Chaos = {
  webhookDelayMs: 50,
  duplicateWebhooks: false,
  reverseWebhookOrder: false,
  slowResponseMs: 3000,
  loseResponses: false,
  refundFailures: 0,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function signWebhook(secret: string, body: string, timestamp: number): string {
  const v1 = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

export async function startFakeGateway(options: FakeGatewayOptions): Promise<FakeGateway> {
  const log = options.log ?? (() => undefined);
  let chaos: Chaos = { ...DEFAULT_CHAOS, ...options.chaos };
  let closing = false;
  let webhookUrl = options.webhookUrl;

  const byKey = new Map<string, Charge>();
  const byId = new Map<string, Charge>();
  const flakyFailures = new Set<string>();
  const pending = new Set<Promise<void>>();
  const stats: GatewayStats = {
    chargeRequests: 0,
    chargesCreated: 0,
    webhookDeliveries: 0,
    webhookRejections: 0,
    refundRequests: 0,
    refundsCreated: 0,
  };
  const refundsByKey = new Map<string, { id: string; chargeId: string; amountCents: number }>();

  const publicCharge = ({ requestHash: _hash, ...charge }: Charge) => charge;

  async function deliver(event: Record<string, unknown>): Promise<void> {
    const body = JSON.stringify(event);
    for (let attempt = 1; attempt <= 5 && !closing; attempt++) {
      try {
        const res = await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'gateway-signature': signWebhook(
              options.webhookSecret,
              body,
              Math.floor(Date.now() / 1000),
            ),
          },
          body,
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          stats.webhookDeliveries++;
          return;
        }
        stats.webhookRejections++;
        log(`webhook ${String(event.type)} recusado (${res.status}), tentativa ${attempt}`);
      } catch (err) {
        stats.webhookRejections++;
        log(`webhook ${String(event.type)} falhou: ${(err as Error).message}`);
      }
      await sleep(100 * 2 ** attempt); // retry com backoff, como provedores reais
    }
  }

  function settle(charge: Charge): void {
    const job = (async () => {
      await sleep(chaos.webhookDelayMs);
      if (closing) return;

      const declined = charge.paymentMethod === 'pm_declined';
      charge.status = declined ? 'failed' : 'succeeded';
      charge.failureReason = declined ? 'card_declined' : null;

      const event = (type: string, status: string) => ({
        id: `evt_${randomUUID()}`,
        type,
        created: new Date().toISOString(),
        data: {
          chargeId: charge.id,
          status,
          failureReason: status === 'failed' ? charge.failureReason : null,
          amountCents: charge.amountCents,
          metadata: charge.metadata,
        },
      });

      const events = [
        event('payment.processing', 'processing'),
        event(declined ? 'payment.failed' : 'payment.succeeded', charge.status),
      ];
      if (chaos.reverseWebhookOrder) events.reverse();

      for (const e of events) {
        await deliver(e);
        if (chaos.duplicateWebhooks) await deliver(e);
      }
    })();
    pending.add(job);
    void job.finally(() => pending.delete(job));
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  function send(res: ServerResponse, status: number, body: unknown): void {
    if (res.writableEnded || res.destroyed) return; // o cliente já desistiu (timeout)
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  async function createCharge(req: IncomingMessage, res: ServerResponse): Promise<void> {
    stats.chargeRequests++;
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !key) {
      return send(res, 400, { error: 'idempotency_key_required' });
    }
    const body = await readJson(req);
    const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');

    const existing = byKey.get(key);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        return send(res, 409, { error: 'idempotency_key_reused' });
      }
      if (chaos.loseResponses) return void req.socket.destroy();
      return send(res, 200, publicCharge(existing)); // idempotente: mesma cobrança
    }

    const { amountCents, currency = 'BRL', paymentMethod, metadata = {} } = body;
    if (!Number.isInteger(amountCents) || (amountCents as number) <= 0) {
      return send(res, 400, { error: 'invalid_amount' });
    }
    if (!PAYMENT_METHODS.includes(paymentMethod as PaymentMethod)) {
      return send(res, 400, { error: 'invalid_payment_method' });
    }

    if (paymentMethod === 'pm_flaky' && !flakyFailures.has(key)) {
      flakyFailures.add(key);
      return send(res, 503, { error: 'service_unavailable' });
    }

    const charge: Charge = {
      id: `ch_${randomUUID()}`,
      amountCents: amountCents as number,
      currency: String(currency),
      paymentMethod: paymentMethod as PaymentMethod,
      metadata: metadata as Record<string, string>,
      status: 'processing',
      failureReason: null,
      createdAt: new Date().toISOString(),
      requestHash,
    };
    byKey.set(key, charge);
    byId.set(charge.id, charge);
    stats.chargesCreated++;
    settle(charge);

    // A cobrança JÁ existe, mas a resposta demora: do lado do cliente, o resultado é ambíguo.
    if (charge.paymentMethod === 'pm_slow') await sleep(chaos.slowResponseMs);
    if (chaos.loseResponses) return void req.socket.destroy();
    send(res, 201, publicCharge(charge));
  }

  /** Reembolso: idempotente pela chave, como a cobrança. */
  async function createRefund(
    req: IncomingMessage,
    res: ServerResponse,
    chargeId: string,
  ): Promise<void> {
    stats.refundRequests++;
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !key)
      return send(res, 400, { error: 'idempotency_key_required' });
    await readJson(req);

    const existing = refundsByKey.get(key);
    if (existing) return send(res, 200, existing);
    if (chaos.refundFailures > 0) {
      chaos.refundFailures--;
      return send(res, 503, { error: 'service_unavailable' });
    }
    const charge = byId.get(chargeId);
    if (!charge) return send(res, 404, { error: 'charge_not_found' });
    if (charge.status !== 'succeeded') return send(res, 409, { error: 'charge_not_refundable' });

    const created = { id: `re_${randomUUID()}`, chargeId, amountCents: charge.amountCents };
    refundsByKey.set(key, created);
    stats.refundsCreated++;
    send(res, 201, created);
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://gateway');
    const handle = async () => {
      if (req.method === 'POST' && url.pathname === '/v1/charges') return createCharge(req, res);

      const refund = /^\/v1\/charges\/([\w-]+)\/refunds$/.exec(url.pathname);
      if (req.method === 'POST' && refund) return createRefund(req, res, refund[1]);

      const match = /^\/v1\/charges\/([\w-]+)$/.exec(url.pathname);
      if (req.method === 'GET' && match) {
        const charge = byId.get(match[1]);
        return charge
          ? send(res, 200, publicCharge(charge))
          : send(res, 404, { error: 'not_found' });
      }
      if (req.method === 'GET' && url.pathname === '/v1/_stats') return send(res, 200, stats);
      if (req.method === 'POST' && url.pathname === '/v1/_chaos') {
        chaos = { ...chaos, ...(await readJson(req)) };
        return send(res, 200, chaos);
      }
      send(res, 404, { error: 'not_found' });
    };
    handle().catch((err: Error) => send(res, 500, { error: err.message }));
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://localhost:${port}`,
    stats: () => ({ ...stats }),
    setChaos: (c) => {
      chaos = { ...chaos, ...c };
    },
    setWebhookUrl: (url) => {
      webhookUrl = url;
    },
    drain: async () => {
      while (pending.size) await Promise.allSettled([...pending]);
    },
    close: async () => {
      closing = true;
      await Promise.allSettled([...pending]);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
