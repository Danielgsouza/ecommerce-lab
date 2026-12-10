import { signWebhook } from '../../../tools/fake-gateway/gateway';
import { InvalidWebhookSignatureError } from './payments.errors';
import { SIGNATURE_TOLERANCE_SECONDS, verifyWebhookSignature } from './webhook-signature';

const SECRET = 'whsec_teste_unitario_123';
const BODY = '{"id":"evt_1","type":"payment.succeeded"}';
const NOW = 1_800_000_000;

describe('verifyWebhookSignature', () => {
  // Teste de contrato: a assinatura gerada pelo "provedor" (implementação independente)
  // precisa ser aceita pela nossa verificação.
  it('aceita a assinatura gerada pelo gateway', () => {
    expect(() =>
      verifyWebhookSignature(SECRET, BODY, signWebhook(SECRET, BODY, NOW), NOW),
    ).not.toThrow();
  });

  it('aceita o corpo como Buffer (é como ele chega do Express)', () => {
    const header = signWebhook(SECRET, BODY, NOW);
    expect(() => verifyWebhookSignature(SECRET, Buffer.from(BODY), header, NOW)).not.toThrow();
  });

  it.each([
    ['corpo adulterado', SECRET, BODY.replace('succeeded', 'failed'), NOW],
    ['segredo errado', 'whsec_outro_segredo_qualquer', BODY, NOW],
    ['webhook antigo (replay)', SECRET, BODY, NOW + SIGNATURE_TOLERANCE_SECONDS + 1],
    ['webhook do futuro', SECRET, BODY, NOW - SIGNATURE_TOLERANCE_SECONDS - 1],
  ])('recusa: %s', (_case, secret, body, now) => {
    const header = signWebhook(SECRET, BODY, NOW);
    expect(() => verifyWebhookSignature(secret, body, header, now)).toThrow(
      InvalidWebhookSignatureError,
    );
  });

  it.each([undefined, '', 'lixo', 't=abc,v1=00', `t=${NOW}`, `t=${NOW},v1=xyz`])(
    'recusa header malformado: %p',
    (header) => {
      expect(() => verifyWebhookSignature(SECRET, BODY, header, NOW)).toThrow(
        InvalidWebhookSignatureError,
      );
    },
  );
});
