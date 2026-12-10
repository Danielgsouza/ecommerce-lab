import { DomainError } from '../../shared/errors';

export class PaymentNotFoundError extends DomainError {
  readonly code = 'PAYMENT_NOT_FOUND';
  constructor(paymentId: string) {
    super(`Pagamento ${paymentId} não existe`, { paymentId });
  }
}

export class OrderNotPayableError extends DomainError {
  readonly code = 'ORDER_NOT_PAYABLE';
  constructor(orderId: string, status: string) {
    super(`Pedido ${orderId} não pode ser pago (status ${status})`, { orderId, status });
  }
}

export class InvalidWebhookSignatureError extends DomainError {
  readonly code = 'INVALID_WEBHOOK_SIGNATURE';
  constructor(reason: string) {
    super('Assinatura do webhook inválida', { reason });
  }
}

export class InvalidWebhookPayloadError extends DomainError {
  readonly code = 'INVALID_WEBHOOK_PAYLOAD';
  constructor(reason: string) {
    super('Payload do webhook inválido', { reason });
  }
}

/** O gateway recusou a requisição (4xx): tentar de novo não adianta. */
export class GatewayRejectedError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
  ) {
    super(`Gateway recusou a requisição (${status}): ${reason}`);
    this.name = 'GatewayRejectedError';
  }
}

/** Timeout, erro de rede ou 5xx em todas as tentativas: o resultado é DESCONHECIDO. */
export class GatewayUnavailableError extends Error {
  constructor(
    readonly attempts: number,
    readonly lastError: string,
  ) {
    super(`Gateway indisponível após ${attempts} tentativa(s): ${lastError}`);
    this.name = 'GatewayUnavailableError';
  }
}
