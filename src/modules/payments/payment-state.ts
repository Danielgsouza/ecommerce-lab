/**
 * Máquina de estados do pagamento, como função pura (fácil de testar).
 *
 *   PENDING ──payment.succeeded──▶ SUCCEEDED   (ou REFUND_PENDING se o pedido já expirou)
 *                                                  └──reembolso executado──▶ REFUNDED
 *      │
 *      └─────payment.failed─────▶ FAILED
 *
 * Estados finais nunca mudam. Isso é o que torna o processamento de webhooks seguro
 * contra eventos FORA DE ORDEM: um "payment.processing" atrasado que chega depois do
 * "payment.succeeded" é simplesmente ignorado.
 */
export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUND_PENDING' | 'REFUNDED';

export const GATEWAY_EVENT_TYPES = [
  'payment.processing',
  'payment.succeeded',
  'payment.failed',
] as const;
export type GatewayEventType = (typeof GATEWAY_EVENT_TYPES)[number];

export type Transition =
  | { action: 'apply'; next: 'SUCCEEDED' | 'FAILED' }
  | { action: 'ignore'; reason: 'no_change' | 'already_final' };

export function decideTransition(current: PaymentStatus, event: GatewayEventType): Transition {
  if (current !== 'PENDING') return { action: 'ignore', reason: 'already_final' };
  switch (event) {
    case 'payment.succeeded':
      return { action: 'apply', next: 'SUCCEEDED' };
    case 'payment.failed':
      return { action: 'apply', next: 'FAILED' };
    case 'payment.processing':
      return { action: 'ignore', reason: 'no_change' };
  }
}
