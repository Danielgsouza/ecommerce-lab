import type { DomainEvent } from '../../shared/messaging/event';

export interface NotificationContent {
  kind: string;
  title: string;
  body: string;
}

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/**
 * Função pura: evento → mensagem para o cliente. Sem banco, sem rede: fácil de testar.
 * Retorna null para eventos que não geram notificação.
 */
export function renderNotification(event: DomainEvent): NotificationContent | null {
  const p = event.payload;
  switch (event.type) {
    case 'order.paid':
      return {
        kind: 'order_paid',
        title: 'Pagamento confirmado 🎉',
        body: `Recebemos o pagamento de ${brl(p.totalCents as number)}. Seu pedido já está sendo preparado.`,
      };
    case 'payment.failed':
      return {
        kind: 'payment_failed',
        title: 'Pagamento recusado',
        body: 'Seu pagamento não foi aprovado. Você pode tentar de novo com outro cartão.',
      };
    case 'order.cancelled':
      return {
        kind: 'order_cancelled',
        title: 'Pedido cancelado',
        body: 'Não recebemos o pagamento a tempo, então o pedido foi cancelado e os itens voltaram ao estoque.',
      };
    case 'payment.refunded':
      return {
        kind: 'payment_refunded',
        title: 'Reembolso realizado',
        body: `Devolvemos ${brl(p.amountCents as number)} para o seu meio de pagamento.`,
      };
    default:
      return null;
  }
}
