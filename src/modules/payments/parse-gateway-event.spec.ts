import { InvalidWebhookPayloadError } from './payments.errors';
import { parseGatewayEvent } from './payments.service';

const valid = {
  id: 'evt_1',
  type: 'payment.succeeded',
  data: {
    chargeId: 'ch_1',
    failureReason: null,
    metadata: { paymentId: '6f1c2a4e-8a3b-4c6d-9e0f-1a2b3c4d5e6f' },
  },
};

describe('parseGatewayEvent', () => {
  it('aceita um evento válido', () => {
    expect(parseGatewayEvent(valid)).toEqual(valid);
  });

  it.each([
    ['nulo', null],
    ['sem id', { ...valid, id: undefined }],
    ['tipo desconhecido', { ...valid, type: 'payment.exploded' }],
    ['sem paymentId', { ...valid, data: { ...valid.data, metadata: {} } }],
    [
      'paymentId não é uuid',
      { ...valid, data: { ...valid.data, metadata: { paymentId: '1; DROP' } } },
    ],
    ['sem chargeId', { ...valid, data: { ...valid.data, chargeId: undefined } }],
  ])('recusa: %s', (_case, payload) => {
    expect(() => parseGatewayEvent(payload)).toThrow(InvalidWebhookPayloadError);
  });
});
