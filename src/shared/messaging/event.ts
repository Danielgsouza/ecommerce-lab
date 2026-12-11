/**
 * Envelope de todo evento publicado. O `id` é único e estável: é ele que os
 * consumidores usam para descartar entregas repetidas (inbox).
 */
export interface DomainEvent<T = Record<string, unknown>> {
  id: string;
  type: string; // ex.: 'order.paid' (também é a routing key no RabbitMQ)
  aggregateId: string; // ex.: id do pedido
  occurredAt: string;
  payload: T;
}

export type NewEvent<T = Record<string, unknown>> = Pick<
  DomainEvent<T>,
  'type' | 'aggregateId' | 'payload'
>;

/** Nomes do RabbitMQ. O prefixo isola ambientes no mesmo broker (ex.: testes). */
export const topology = (prefix: string) => ({
  exchange: `${prefix}ecommerce.events`,
  queue: (consumer: string) => `${prefix}${consumer}`,
  retryQueue: (consumer: string) => `${prefix}${consumer}.retry`,
  deadLetterQueue: (consumer: string) => `${prefix}${consumer}.dlq`,
});
