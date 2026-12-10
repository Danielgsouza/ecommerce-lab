import { createHmac, timingSafeEqual } from 'node:crypto';
import { InvalidWebhookSignatureError } from './payments.errors';

/** Webhooks mais velhos que isso são recusados (proteção contra replay attack). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * Verifica o header `gateway-signature: t=<unix seconds>,v1=<hex>`, onde
 * v1 = HMAC-SHA256(secret, `${t}.${corpoBruto}`).
 *
 * Por que cada detalhe importa:
 * - **corpo bruto**: re-serializar o JSON muda espaços/ordem e quebra a assinatura;
 * - **timestamp assinado**: sem ele, um atacante que capturou um webhook válido
 *   poderia reenviá-lo para sempre (replay);
 * - **timingSafeEqual**: comparar com `===` vaza, pelo tempo de resposta, quantos
 *   caracteres iniciais batem (timing attack).
 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: Buffer | string,
  header: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): void {
  if (!header) throw new InvalidWebhookSignatureError('header ausente');

  const parts = new Map(
    header.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
    }),
  );
  const timestamp = Number(parts.get('t'));
  const received = parts.get('v1');
  if (!Number.isInteger(timestamp) || !received || !/^[0-9a-f]{64}$/.test(received)) {
    throw new InvalidWebhookSignatureError('formato inválido');
  }
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    throw new InvalidWebhookSignatureError('timestamp fora da janela de tolerância');
  }

  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
  if (!timingSafeEqual(expected, Buffer.from(received, 'hex'))) {
    throw new InvalidWebhookSignatureError('assinatura não confere');
  }
}
