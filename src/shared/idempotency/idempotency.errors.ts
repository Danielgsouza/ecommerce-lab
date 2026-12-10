import { DomainError } from '../errors';

/** A mesma chave foi usada com um corpo diferente: é um bug no cliente. */
export class IdempotencyKeyReusedError extends DomainError {
  readonly code = 'IDEMPOTENCY_KEY_REUSED';
  constructor(key: string) {
    super('Esta Idempotency-Key já foi usada com outra requisição', { key });
  }
}

/** Uma requisição com a mesma chave ainda está em andamento. O cliente deve tentar mais tarde. */
export class IdempotencyInProgressError extends DomainError {
  readonly code = 'IDEMPOTENCY_IN_PROGRESS';
  constructor(key: string) {
    super('Uma requisição com esta Idempotency-Key ainda está em andamento', { key });
  }
}

export class IdempotencyKeyRequiredError extends DomainError {
  readonly code = 'IDEMPOTENCY_KEY_REQUIRED';
  constructor() {
    super('Esta operação exige o header Idempotency-Key');
  }
}

export class InvalidIdempotencyKeyError extends DomainError {
  readonly code = 'INVALID_IDEMPOTENCY_KEY';
  constructor() {
    super('Idempotency-Key deve ter entre 8 e 255 caracteres visíveis');
  }
}
