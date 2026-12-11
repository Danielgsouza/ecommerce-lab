import { decideTransition, GatewayEventType, PaymentStatus } from './payment-state';

describe('decideTransition (máquina de estados do pagamento)', () => {
  it.each<[PaymentStatus, GatewayEventType, ReturnType<typeof decideTransition>]>([
    ['PENDING', 'payment.succeeded', { action: 'apply', next: 'SUCCEEDED' }],
    ['PENDING', 'payment.failed', { action: 'apply', next: 'FAILED' }],
    ['PENDING', 'payment.processing', { action: 'ignore', reason: 'no_change' }],
  ])('%s + %s → %j', (current, event, expected) => {
    expect(decideTransition(current, event)).toEqual(expected);
  });

  // Eventos atrasados ou fora de ordem nunca mudam um estado final.
  it.each<PaymentStatus>(['SUCCEEDED', 'FAILED', 'REFUND_PENDING', 'REFUNDED'])(
    '%s é final: ignora qualquer evento',
    (current) => {
      for (const event of ['payment.processing', 'payment.succeeded', 'payment.failed'] as const) {
        expect(decideTransition(current, event)).toEqual({
          action: 'ignore',
          reason: 'already_final',
        });
      }
    },
  );
});
