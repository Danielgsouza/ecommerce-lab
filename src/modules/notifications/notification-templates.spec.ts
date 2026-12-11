import type { DomainEvent } from '../../shared/messaging/event';
import { renderNotification } from './notification-templates';

const event = (type: string, payload: Record<string, unknown>): DomainEvent => ({
  id: 'e1',
  type,
  aggregateId: 'o1',
  occurredAt: new Date().toISOString(),
  payload: { orderId: 'o1', ...payload },
});

describe('renderNotification', () => {
  it('pagamento confirmado mostra o valor em reais', () => {
    const n = renderNotification(event('order.paid', { totalCents: 4990 }));
    expect(n?.kind).toBe('order_paid');
    expect(n?.body).toMatch(/R\$\s?49,90/);
  });

  it.each([
    ['payment.failed', 'payment_failed'],
    ['order.cancelled', 'order_cancelled'],
    ['payment.refunded', 'payment_refunded'],
  ])('%s → %s', (type, kind) => {
    expect(renderNotification(event(type, { amountCents: 100 }))?.kind).toBe(kind);
  });

  it('eventos sem notificação retornam null', () => {
    expect(renderNotification(event('order.placed', {}))).toBeNull();
    expect(renderNotification(event('payment.succeeded', {}))).toBeNull();
  });
});
