/**
 * Eventos publicados pelo módulo de Pedidos. São CONTRATOS públicos: outros módulos
 * (e, na fase 4, outros serviços) dependem deles. Mudar um campo é como mudar uma API.
 */
export const OrderEvents = {
  placed: 'order.placed',
  paid: 'order.paid',
  cancelled: 'order.cancelled',
} as const;

export interface OrderPlacedPayload {
  orderId: string;
  totalCents: number;
  items: { productId: string; quantity: number; unitPriceCents: number }[];
}

export interface OrderPaidPayload {
  orderId: string;
  totalCents: number;
}

export interface OrderCancelledPayload {
  orderId: string;
  reason: 'payment_timeout';
}
