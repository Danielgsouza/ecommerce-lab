/** Eventos publicados pelo módulo de Pagamentos (contratos públicos). */
export const PaymentEvents = {
  succeeded: 'payment.succeeded',
  failed: 'payment.failed',
  refundRequired: 'payment.refund_required',
  refunded: 'payment.refunded',
} as const;

export interface PaymentSucceededPayload {
  paymentId: string;
  orderId: string;
  amountCents: number;
}

export interface PaymentFailedPayload {
  paymentId: string;
  orderId: string;
  reason: string;
}

export interface RefundRequiredPayload {
  paymentId: string;
  orderId: string;
  amountCents: number;
}

export interface PaymentRefundedPayload {
  paymentId: string;
  orderId: string;
  amountCents: number;
  refundId: string;
}
