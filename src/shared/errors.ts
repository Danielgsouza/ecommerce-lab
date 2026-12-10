/**
 * Erro de domínio: descreve o que deu errado no negócio, sem saber nada de HTTP.
 * Quem traduz para status HTTP é o DomainExceptionFilter.
 */
export abstract class DomainError extends Error {
  abstract readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.details = details;
  }
}
