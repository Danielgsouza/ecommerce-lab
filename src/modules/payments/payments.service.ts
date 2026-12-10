import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService, Tx } from '../../shared/database/database.service';
// Só a API pública do módulo de Pedidos.
import { OrdersService } from '../orders';
import { PaymentGatewayClient } from './payment-gateway.client';
import {
  decideTransition,
  GATEWAY_EVENT_TYPES,
  GatewayEventType,
  PaymentStatus,
} from './payment-state';
import {
  GatewayRejectedError,
  GatewayUnavailableError,
  InvalidWebhookPayloadError,
  OrderNotPayableError,
  PaymentNotFoundError,
} from './payments.errors';

export interface Payment {
  id: string;
  orderId: string;
  amountCents: number;
  paymentMethod: string;
  status: PaymentStatus;
  providerChargeId: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayEvent {
  id: string;
  type: GatewayEventType;
  data: { chargeId: string; failureReason: string | null; metadata: { paymentId: string } };
}

export type WebhookOutcome =
  | 'duplicate'
  | 'unknown_payment'
  | 'ignored:no_change'
  | 'ignored:already_final'
  | 'payment_succeeded'
  | 'payment_failed'
  | 'refund_required';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_cents: number;
  payment_method: string;
  status: PaymentStatus;
  provider_charge_id: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

const toPayment = (r: PaymentRow): Payment => ({
  id: r.id,
  orderId: r.order_id,
  amountCents: r.amount_cents,
  paymentMethod: r.payment_method,
  status: r.status,
  providerChargeId: r.provider_charge_id,
  failureReason: r.failure_reason,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

const UNIQUE_VIOLATION = '23505';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fluxo de pagamento assíncrono:
 *
 *  1. Cliente: POST /orders/:id/payments  → criamos o pagamento PENDING (commit!)
 *  2. Nós → gateway: cria a cobrança (FORA de qualquer transação, com timeout e retry)
 *  3. Respondemos 202 Accepted: o resultado ainda não existe
 *  4. Gateway → nós: webhook payment.succeeded / payment.failed (pode chegar duplicado,
 *     fora de ordem, ou ANTES da resposta do passo 2)
 *  5. Webhook: PENDING → SUCCEEDED e pedido → PAID, na mesma transação
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly orders: OrdersService,
    private readonly gateway: PaymentGatewayClient,
  ) {}

  async get(id: string): Promise<Payment> {
    const { rows } = await this.db.query<PaymentRow>(
      'SELECT * FROM payments.payments WHERE id = $1',
      [id],
    );
    if (!rows[0]) throw new PaymentNotFoundError(id);
    return toPayment(rows[0]);
  }

  /**
   * Seguro para chamar várias vezes: se já existe um pagamento ativo para o pedido,
   * ele é reaproveitado (e reenviado ao gateway com a MESMA chave, se preciso).
   * Isso é idempotência no nível do domínio, independente do header Idempotency-Key.
   */
  async pay(orderId: string, paymentMethod: string): Promise<Payment> {
    const order = await this.orders.get(orderId);
    if (order.status !== 'PENDING_PAYMENT') throw new OrderNotPayableError(orderId, order.status);

    const payment = await this.findOrCreateActive(orderId, order.totalCents, paymentMethod);
    // Já resolvido, ou já enviado ao gateway: nada a fazer além de devolver o estado atual.
    if (payment.status !== 'PENDING' || payment.providerChargeId) return payment;

    try {
      const charge = await this.gateway.createCharge({
        idempotencyKey: payment.id,
        amountCents: payment.amountCents,
        paymentMethod: payment.paymentMethod,
        metadata: { paymentId: payment.id, orderId },
      });
      await this.db.query(
        `UPDATE payments.payments SET provider_charge_id = $2, updated_at = now()
          WHERE id = $1 AND provider_charge_id IS NULL`,
        [payment.id, charge.id],
      );
    } catch (err) {
      if (err instanceof GatewayRejectedError) {
        // Recusa definitiva (ex.: método inválido): o pagamento falha, o pedido segue pagável.
        await this.db.query(
          `UPDATE payments.payments SET status = 'FAILED', failure_reason = $2, updated_at = now()
            WHERE id = $1 AND status = 'PENDING'`,
          [payment.id, `gateway_rejected_${err.status}`],
        );
      } else if (err instanceof GatewayUnavailableError) {
        // Resultado DESCONHECIDO: a cobrança pode ou não ter sido criada.
        // Não marcamos como falha! O pagamento fica PENDING e o webhook (ou um novo
        // POST, que reenvia com a mesma chave) resolve. Ver ADR 0003.
        this.logger.warn(`pagamento ${payment.id} com resultado incerto: ${err.message}`);
      } else {
        throw err;
      }
    }
    return this.get(payment.id);
  }

  private async findOrCreateActive(
    orderId: string,
    amountCents: number,
    paymentMethod: string,
  ): Promise<Payment> {
    const active = await this.findActive(orderId);
    if (active) return active;
    try {
      const { rows } = await this.db.query<PaymentRow>(
        `INSERT INTO payments.payments (order_id, amount_cents, payment_method, status)
         VALUES ($1, $2, $3, 'PENDING') RETURNING *`,
        [orderId, amountCents, paymentMethod],
      );
      return toPayment(rows[0]);
    } catch (err) {
      // Duas requisições criaram ao mesmo tempo: o índice único deixou só uma vencer.
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        const winner = await this.findActive(orderId);
        if (winner) return winner;
      }
      throw err;
    }
  }

  private async findActive(orderId: string): Promise<Payment | undefined> {
    const { rows } = await this.db.query<PaymentRow>(
      `SELECT * FROM payments.payments
        WHERE order_id = $1 AND status IN ('PENDING', 'SUCCEEDED')`,
      [orderId],
    );
    return rows[0] ? toPayment(rows[0]) : undefined;
  }

  /**
   * Processa um webhook do gateway. Precisa ser seguro contra:
   * - **duplicatas**: a PK de webhook_events garante que cada evento é aplicado uma vez;
   * - **fora de ordem**: a máquina de estados ignora eventos que chegam depois do estado final;
   * - **concorrência**: o pagamento é travado (FOR UPDATE) durante a transição.
   */
  async handleWebhook(payload: unknown): Promise<WebhookOutcome> {
    const event = parseGatewayEvent(payload);
    const paymentId = event.data.metadata.paymentId;

    return this.db.transaction(async (tx) => {
      const fresh = await tx.query(
        `INSERT INTO payments.webhook_events (event_id, type, payment_id, outcome, payload)
         VALUES ($1, $2, $3, 'processing', $4)
         ON CONFLICT (event_id) DO NOTHING`,
        [event.id, event.type, paymentId, JSON.stringify(payload)],
      );
      if (fresh.rowCount === 0) return 'duplicate';

      const outcome = await this.applyEvent(tx, event, paymentId);
      await tx.query('UPDATE payments.webhook_events SET outcome = $2 WHERE event_id = $1', [
        event.id,
        outcome,
      ]);
      if (outcome === 'refund_required') {
        this.logger.warn(`pagamento ${paymentId} aprovado para pedido já cancelado: reembolsar`);
      }
      return outcome;
    });
  }

  private async applyEvent(
    tx: Tx,
    event: GatewayEvent,
    paymentId: string,
  ): Promise<WebhookOutcome> {
    const { rows } = await tx.query<PaymentRow>(
      'SELECT * FROM payments.payments WHERE id = $1 FOR UPDATE',
      [paymentId],
    );
    const payment = rows[0];
    if (!payment) return 'unknown_payment';

    const transition = decideTransition(payment.status, event.type);
    if (transition.action === 'ignore') return `ignored:${transition.reason}`;

    if (transition.next === 'FAILED') {
      await tx.query(
        `UPDATE payments.payments
            SET status = 'FAILED', failure_reason = $2,
                provider_charge_id = coalesce(provider_charge_id, $3), updated_at = now()
          WHERE id = $1`,
        [paymentId, event.data.failureReason ?? 'unknown', event.data.chargeId],
      );
      return 'payment_failed';
    }

    // Aprovado: o pedido vira PAID na MESMA transação. Se o pedido já expirou,
    // o cliente foi cobrado por algo que não vai receber: precisa de reembolso.
    const paid = await this.orders.markPaid(tx, payment.order_id);
    await tx.query(
      `UPDATE payments.payments
          SET status = $2, provider_charge_id = coalesce(provider_charge_id, $3), updated_at = now()
        WHERE id = $1`,
      [paymentId, paid ? 'SUCCEEDED' : 'REFUND_PENDING', event.data.chargeId],
    );
    return paid ? 'payment_succeeded' : 'refund_required';
  }
}

/** Nunca confie no formato de um payload externo, mesmo assinado. */
export function parseGatewayEvent(payload: unknown): GatewayEvent {
  const p = payload as Partial<GatewayEvent> | null;
  if (!p || typeof p.id !== 'string' || !p.id) throw new InvalidWebhookPayloadError('id ausente');
  if (!GATEWAY_EVENT_TYPES.includes(p.type as GatewayEventType)) {
    throw new InvalidWebhookPayloadError(`tipo desconhecido: ${String(p.type)}`);
  }
  const paymentId = p.data?.metadata?.paymentId;
  if (typeof paymentId !== 'string' || !UUID.test(paymentId)) {
    throw new InvalidWebhookPayloadError('metadata.paymentId ausente ou inválido');
  }
  if (typeof p.data?.chargeId !== 'string') {
    throw new InvalidWebhookPayloadError('chargeId ausente');
  }
  return p as GatewayEvent;
}
