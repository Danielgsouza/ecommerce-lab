import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Channel, ChannelModel, ConfirmChannel, connect } from 'amqplib';
import { InjectConfig } from '../config/config.module';
import type { Env } from '../config/env';
import { DomainEvent, topology } from './event';

type Setup = (channel: Channel) => Promise<void>;

/**
 * Conexão com o RabbitMQ, resistente a quedas.
 *
 * - Conecta em segundo plano: a API sobe e atende pedidos MESMO com o broker fora.
 *   Os eventos esperam no outbox e são publicados quando a conexão voltar.
 * - Reconecta sozinha com backoff exponencial, e refaz filas e consumidores.
 * - Publica com "publisher confirms": só consideramos publicado quando o broker
 *   confirma que gravou a mensagem.
 */
@Injectable()
export class MessagingConnection implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MessagingConnection.name);
  private model?: ChannelModel;
  private publisher?: ConfirmChannel;
  private consumerChannel?: Channel;
  private readonly setups: Setup[] = [];
  private reconnectTimer?: NodeJS.Timeout;
  private stopping = false;
  readonly names;

  constructor(@InjectConfig() private readonly config: Env) {
    this.names = topology(config.messaging.prefix);
  }

  get connected(): boolean {
    return !!this.publisher;
  }

  onModuleInit(): void {
    void this.connect(1);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    await this.model?.close().catch(() => undefined);
  }

  /** Espera a conexão ficar pronta (usado na inicialização dos testes e dos labs). */
  async ready(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.connected) {
      if (Date.now() > deadline) throw new Error('RabbitMQ não conectou a tempo');
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private async connect(attempt: number): Promise<void> {
    try {
      const model = await connect(this.config.messaging.rabbitmqUrl);
      model.on('error', (err: Error) => this.logger.error(`conexão: ${err.message}`));
      model.on('close', () => {
        this.publisher = undefined;
        this.consumerChannel = undefined;
        if (!this.stopping) {
          this.logger.warn('conexão com o RabbitMQ caiu; reconectando');
          this.scheduleReconnect(1);
        }
      });

      const publisher = await model.createConfirmChannel();
      await publisher.assertExchange(this.names.exchange, 'topic', { durable: true });
      const consumerChannel = await model.createChannel();
      await consumerChannel.prefetch(10); // no máximo 10 mensagens "em voo" por consumidor
      for (const setup of this.setups) await setup(consumerChannel);

      this.model = model;
      this.consumerChannel = consumerChannel;
      this.publisher = publisher;
      this.logger.log('conectado ao RabbitMQ');
    } catch (err) {
      if (this.stopping) return;
      this.logger.warn(`RabbitMQ indisponível (${(err as Error).message}); tentativa ${attempt}`);
      this.scheduleReconnect(attempt + 1);
    }
  }

  private scheduleReconnect(attempt: number): void {
    const delay = Math.min(500 * 2 ** (attempt - 1), 30_000);
    this.reconnectTimer = setTimeout(() => void this.connect(attempt), delay);
  }

  /** Registra algo para rodar a cada (re)conexão: criar filas, começar a consumir. */
  async addSetup(setup: Setup): Promise<void> {
    this.setups.push(setup);
    if (this.consumerChannel) await setup(this.consumerChannel);
  }

  /** Publica no exchange de eventos e espera a confirmação do broker. */
  publish(event: DomainEvent): Promise<void> {
    const channel = this.publisher;
    if (!channel) return Promise.reject(new Error('RabbitMQ desconectado'));
    return new Promise((resolve, reject) => {
      channel.publish(
        this.names.exchange,
        event.type,
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true, // sobrevive a um restart do broker
          contentType: 'application/json',
          messageId: event.id,
          type: event.type,
          timestamp: Math.floor(Date.now() / 1000),
        },
        (err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve()),
      );
    });
  }

  /** Quantidade de mensagens paradas numa fila (ex.: a DLQ). */
  async messageCount(queue: string): Promise<number> {
    if (!this.publisher) throw new Error('RabbitMQ desconectado');
    return (await this.publisher.checkQueue(queue)).messageCount;
  }

  /** Só para testes: apaga as filas e o exchange deste prefixo. */
  async deleteTopology(queues: string[]): Promise<void> {
    if (!this.publisher) return;
    for (const q of queues) await this.publisher.deleteQueue(q).catch(() => undefined);
    await this.publisher.deleteExchange(this.names.exchange).catch(() => undefined);
  }

  /** Só para testes: publica uma mensagem crua (ex.: duplicada ou malformada). */
  async publishRaw(routingKey: string, content: Buffer, messageId?: string): Promise<void> {
    const channel = this.publisher;
    if (!channel) throw new Error('RabbitMQ desconectado');
    channel.publish(this.names.exchange, routingKey, content, { persistent: true, messageId });
    await channel.waitForConfirms();
  }
}
