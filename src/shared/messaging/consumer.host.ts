import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { Channel, ConsumeMessage } from 'amqplib';
import { InjectConfig } from '../config/config.module';
import type { Env } from '../config/env';
import type { DomainEvent } from './event';
import { MessagingConnection } from './messaging.connection';
import { decideOnFailure } from './retry-policy';

export interface ConsumerDefinition {
  /** Nome estável: vira o nome da fila e a chave do inbox. */
  name: string;
  /** Tipos de evento (routing keys) que este consumidor quer receber. */
  events: string[];
  handle(event: DomainEvent): Promise<void>;
}

export interface ConsumerStats {
  processed: number;
  retried: number;
  deadLettered: number;
}

/**
 * Hospeda os consumidores. Para cada um cria três filas:
 *
 *   <nome>         fila principal, ligada ao exchange pelos tipos de evento
 *   <nome>.retry   espera: cada mensagem fica lá pelo tempo do backoff e, ao expirar,
 *                  o RabbitMQ a devolve para a fila principal (dead-letter → fila principal)
 *   <nome>.dlq     mensagens que falharam em todas as tentativas
 *
 * Falhou? Republica na .retry com o contador de tentativas no header e confirma (ack)
 * a original. Esgotou? Vai para a .dlq. Nunca descartamos uma mensagem em silêncio.
 */
@Injectable()
export class ConsumerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(ConsumerHost.name);
  private readonly definitions: ConsumerDefinition[] = [];
  private readonly stats = new Map<string, ConsumerStats>();

  constructor(
    private readonly connection: MessagingConnection,
    @InjectConfig() private readonly config: Env,
  ) {}

  /** Chamado pelos módulos no onModuleInit. */
  register(definition: ConsumerDefinition): void {
    this.definitions.push(definition);
    this.stats.set(definition.name, { processed: 0, retried: 0, deadLettered: 0 });
  }

  statsOf(name: string): ConsumerStats {
    return { ...this.stats.get(name)! };
  }

  queuesOf(name: string): string[] {
    const n = this.connection.names;
    return [n.queue(name), n.retryQueue(name), n.deadLetterQueue(name)];
  }

  get consumerNames(): string[] {
    return this.definitions.map((d) => d.name);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.messaging.consumersEnabled) return;
    for (const def of this.definitions) {
      await this.connection.addSetup((channel) => this.subscribe(channel, def));
    }
  }

  private async subscribe(channel: Channel, def: ConsumerDefinition): Promise<void> {
    const n = this.connection.names;
    const queue = n.queue(def.name);
    await channel.assertExchange(n.exchange, 'topic', { durable: true });
    await channel.assertQueue(queue, { durable: true });
    await channel.assertQueue(n.retryQueue(def.name), {
      durable: true,
      deadLetterExchange: '', // exchange padrão: entrega direto na fila com o nome da routing key
      deadLetterRoutingKey: queue,
    });
    await channel.assertQueue(n.deadLetterQueue(def.name), { durable: true });
    for (const type of def.events) await channel.bindQueue(queue, n.exchange, type);

    await channel.consume(queue, (msg) => {
      if (msg) void this.onMessage(channel, def, msg);
    });
  }

  private async onMessage(
    channel: Channel,
    def: ConsumerDefinition,
    msg: ConsumeMessage,
  ): Promise<void> {
    const stats = this.stats.get(def.name)!;
    const headers = msg.properties.headers ?? {};
    const attempt = Number(headers['x-attempt'] ?? 0) + 1;

    let event: DomainEvent;
    try {
      event = JSON.parse(msg.content.toString('utf8')) as DomainEvent;
      if (!event?.id || !event?.type) throw new Error('envelope sem id/type');
    } catch (err) {
      // Mensagem malformada nunca vai dar certo: direto para a DLQ, sem retry.
      this.deadLetter(channel, def, msg, attempt, `malformada: ${(err as Error).message}`);
      return;
    }

    try {
      await def.handle(event);
      stats.processed++;
      channel.ack(msg);
    } catch (err) {
      const reason = (err as Error).message;
      const decision = decideOnFailure(
        attempt,
        this.config.messaging.maxAttempts,
        this.config.messaging.retryBaseDelayMs,
      );
      if (decision.action === 'retry') {
        channel.sendToQueue(this.connection.names.retryQueue(def.name), msg.content, {
          persistent: true,
          messageId: msg.properties.messageId as string | undefined,
          expiration: String(decision.delayMs),
          headers: { ...headers, 'x-attempt': attempt, 'x-last-error': reason },
        });
        stats.retried++;
        this.logger.warn(
          `${def.name}: ${event.type} falhou (tentativa ${attempt}): ${reason}. Nova tentativa em ${decision.delayMs} ms`,
        );
        channel.ack(msg);
      } else {
        this.deadLetter(channel, def, msg, attempt, reason);
      }
    }
  }

  private deadLetter(
    channel: Channel,
    def: ConsumerDefinition,
    msg: ConsumeMessage,
    attempt: number,
    reason: string,
  ): void {
    channel.sendToQueue(this.connection.names.deadLetterQueue(def.name), msg.content, {
      persistent: true,
      messageId: msg.properties.messageId as string | undefined,
      headers: {
        ...(msg.properties.headers ?? {}),
        'x-attempt': attempt,
        'x-error': reason,
        'x-dead-lettered-at': new Date().toISOString(),
      },
    });
    this.stats.get(def.name)!.deadLettered++;
    this.logger.error(
      `${def.name}: mensagem enviada para a DLQ após ${attempt} tentativa(s): ${reason}`,
    );
    channel.ack(msg);
  }
}
