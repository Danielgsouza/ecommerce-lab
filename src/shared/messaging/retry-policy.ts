export type FailureDecision = { action: 'retry'; delayMs: number } | { action: 'dead_letter' };

export const MAX_RETRY_DELAY_MS = 60_000;

/**
 * O que fazer quando um consumidor falha ao processar uma mensagem.
 *
 * - Tenta de novo com backoff exponencial (base, 2×base, 4×base...) até `maxAttempts`.
 * - Depois disso, a mensagem vai para a DLQ (dead-letter queue): um "estacionamento"
 *   de mensagens problemáticas, para um humano investigar e reprocessar.
 *   Sem DLQ, uma mensagem que sempre falha ("poison message") seria retentada
 *   para sempre, ou descartada em silêncio.
 */
export function decideOnFailure(
  attempt: number,
  maxAttempts: number,
  baseDelayMs: number,
  random: () => number = Math.random,
): FailureDecision {
  if (attempt >= maxAttempts) return { action: 'dead_letter' };
  const exponential = Math.min(baseDelayMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
  const jitter = exponential * 0.2 * random(); // até +20%: espalha as novas tentativas
  return { action: 'retry', delayMs: Math.round(exponential + jitter) };
}
