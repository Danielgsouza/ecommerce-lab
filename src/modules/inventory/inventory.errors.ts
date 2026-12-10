import { DomainError } from '../../shared/errors';

export class ProductNotFoundError extends DomainError {
  readonly code = 'PRODUCT_NOT_FOUND';
  constructor(productId: string) {
    super(`Produto ${productId} não existe`, { productId });
  }
}

export class InsufficientStockError extends DomainError {
  readonly code = 'INSUFFICIENT_STOCK';
  constructor(productId: string, requested: number, available: number) {
    super(`Estoque insuficiente para ${productId}`, { productId, requested, available });
  }
}

/** Lock otimista esgotou as tentativas: muita disputa pela mesma linha. */
export class ConcurrencyConflictError extends DomainError {
  readonly code = 'CONCURRENCY_CONFLICT';
  constructor(productId: string, attempts: number) {
    super(`Conflito de concorrência em ${productId} após ${attempts} tentativas`, {
      productId,
      attempts,
    });
  }
}
