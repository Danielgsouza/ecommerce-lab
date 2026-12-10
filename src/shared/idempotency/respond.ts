import type { Response } from 'express';
import type { IdempotentResult } from './idempotency.service';

/**
 * Escreve o status e avisa o cliente quando a resposta é uma repetição.
 * Use com `@Res({ passthrough: true })` para o Nest continuar serializando o corpo.
 */
export function respond<T>(res: Response, result: IdempotentResult<T>): T {
  res.status(result.status);
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  return result.body;
}
