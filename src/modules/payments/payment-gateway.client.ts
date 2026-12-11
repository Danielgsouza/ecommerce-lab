import { Injectable, Logger } from '@nestjs/common';
import { InjectConfig } from '../../shared/config/config.module';
import type { Env } from '../../shared/config/env';
import { GatewayRejectedError, GatewayUnavailableError } from './payments.errors';

export interface CreateChargeInput {
  /** Usamos o id do NOSSO pagamento: todo retry manda a mesma chave, e o gateway deduplica. */
  idempotencyKey: string;
  amountCents: number;
  paymentMethod: string;
  metadata: { paymentId: string; orderId: string };
}

export interface Charge {
  id: string;
  status: 'processing' | 'succeeded' | 'failed';
}

export interface Refund {
  id: string;
  chargeId: string;
  amountCents: number;
}

export interface RetryOptions {
  timeoutMs: number;
  maxAttempts: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, reason: string) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Chamada HTTP com timeout + retry com backoff exponencial e jitter.
 *
 * - **Retry** só no que é transitório: timeout, erro de rede, 429 e 5xx.
 *   4xx é erro nosso ou recusa definitiva: repetir não muda nada.
 * - **Backoff exponencial** (100, 200, 400 ms...) para não martelar um serviço que
 *   já está com problema; **jitter** (aleatoriedade) para milhares de clientes não
 *   tentarem de novo no mesmo instante (thundering herd).
 * - Só é seguro repetir um POST porque mandamos sempre a mesma Idempotency-Key.
 */
export async function requestWithRetry<T>(
  url: string,
  init: RequestInit,
  { timeoutMs, maxAttempts, fetchFn = fetch, sleep = defaultSleep, onRetry }: RetryOptions,
): Promise<T> {
  let lastError = 'nenhuma tentativa';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return (await res.json()) as T;

      const text = await res.text().catch(() => '');
      if (res.status !== 429 && res.status < 500) throw new GatewayRejectedError(res.status, text);
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      if (err instanceof GatewayRejectedError) throw err;
      lastError =
        (err as Error).name === 'TimeoutError'
          ? `timeout de ${timeoutMs} ms`
          : (err as Error).message;
    }
    if (attempt < maxAttempts) {
      onRetry?.(attempt, lastError);
      const backoff = 100 * 2 ** (attempt - 1);
      await sleep(backoff + Math.random() * backoff);
    }
  }
  throw new GatewayUnavailableError(maxAttempts, lastError);
}

/**
 * Adaptador para o gateway de pagamento. O resto do módulo depende desta classe,
 * não do formato HTTP do provedor: trocar de provedor mexe só aqui.
 */
@Injectable()
export class PaymentGatewayClient {
  private readonly logger = new Logger(PaymentGatewayClient.name);

  constructor(@InjectConfig() private readonly config: Env) {}

  createCharge(input: CreateChargeInput): Promise<Charge> {
    const { url, timeoutMs, maxAttempts } = this.config.gateway;
    return requestWithRetry<Charge>(
      `${url}/v1/charges`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': input.idempotencyKey },
        body: JSON.stringify({
          amountCents: input.amountCents,
          currency: 'BRL',
          paymentMethod: input.paymentMethod,
          metadata: input.metadata,
        }),
      },
      {
        timeoutMs,
        maxAttempts,
        onRetry: (attempt, reason) =>
          this.logger.warn(`gateway: tentativa ${attempt} falhou (${reason}), tentando de novo`),
      },
    );
  }

  /**
   * Reembolso com UMA tentativa só: quem chama é um consumidor de fila, e a fila já
   * tem retry com backoff e DLQ. Retry aqui E na fila multiplicaria as tentativas
   * (3 × 5 = 15 chamadas a um gateway que já está com problema): "retry amplification".
   */
  refund(chargeId: string, idempotencyKey: string): Promise<Refund> {
    const { url, timeoutMs } = this.config.gateway;
    return requestWithRetry<Refund>(
      `${url}/v1/charges/${chargeId}/refunds`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
        body: '{}',
      },
      { timeoutMs, maxAttempts: 1 },
    );
  }
}
