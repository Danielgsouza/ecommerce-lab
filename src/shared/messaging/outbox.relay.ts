import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectConfig } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService, Queryable } from '../database/database.service';
import type { DomainEvent } from './event';
import { MessagingConnection } from './messaging.connection';

interface OutboxRow {
  id: string;
  event_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  occurred_at: Date;
}

/** Quanto tempo um relay "segura" um lote antes de outro poder assumir. */
const LEASE_SECONDS = 30;
/** Depois de uma falha de publicação, espera um pouco antes de tentar de novo. */
const RETRY_AFTER_SECONDS = 2;

/**
 * Relay do outbox: lê eventos ainda não publicados e publica no RabbitMQ.
 *
 * Usa um LEASE em vez de segurar uma transação aberta durante a publicação
 * (mesma lição da fase 2: nada de transação esperando a rede):
 *   1. reserva um lote: locked_until = agora + 30 s (commit imediato)
 *   2. publica, fora de transação, esperando a confirmação do broker
 *   3. marca published_at nos que foram confirmados
 * Se o processo morrer no meio, o lease expira e outro relay assume o lote.
 * Consequência: um evento pode ser publicado DUAS vezes (at-least-once).
 * Por isso os consumidores são idempotentes (inbox).
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Pool próprio (2 conexões): sob carga, o relay não disputa conexão com o HTTP. */
  private readonly db: Queryable;

  constructor(
    database: DatabaseService,
    private readonly connection: MessagingConnection,
    @InjectConfig() private readonly config: Env,
  ) {
    this.db = database.dedicatedPool(2);
  }

  onApplicationBootstrap(): void {
    this.start();
  }

  onModuleDestroy(): void {
    this.stop();
  }

  start(): void {
    const interval = this.config.messaging.outboxPollIntervalMs;
    if (interval === 0 || this.timer) return;
    this.timer = setInterval(() => void this.drain(), interval);
  }

  /** Pausa o relay (os testes usam para simular o broker fora do ar). */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Publica lotes até não sobrar nada (ou o broker falhar). */
  async drain(): Promise<number> {
    if (this.running || !this.connection.connected) return 0;
    this.running = true;
    let total = 0;
    try {
      let published: number;
      do {
        published = await this.publishBatch();
        total += published;
      } while (published === this.config.messaging.outboxBatchSize);
    } catch (err) {
      this.logger.error(`relay falhou: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
    return total;
  }

  async publishBatch(): Promise<number> {
    const { rows } = await this.db.query<OutboxRow>(
      `UPDATE platform.outbox
          SET locked_until = now() + make_interval(secs => $2), attempts = attempts + 1
        WHERE id IN (
          SELECT id FROM platform.outbox
           WHERE published_at IS NULL AND (locked_until IS NULL OR locked_until < now())
           ORDER BY occurred_at
           LIMIT $1
           FOR UPDATE SKIP LOCKED)
        RETURNING id, event_type, aggregate_id, payload, occurred_at`,
      [this.config.messaging.outboxBatchSize, LEASE_SECONDS],
    );
    if (!rows.length) return 0;
    rows.sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime());

    const results = await Promise.allSettled(rows.map((r) => this.connection.publish(toEvent(r))));
    const ok = rows.filter((_, i) => results[i].status === 'fulfilled').map((r) => r.id);
    const failed = rows.filter((_, i) => results[i].status === 'rejected');

    if (ok.length) {
      await this.db.query(
        `UPDATE platform.outbox SET published_at = now(), locked_until = NULL, last_error = NULL
          WHERE id = ANY($1::uuid[])`,
        [ok],
      );
    }
    for (const row of failed) {
      const reason = (results[rows.indexOf(row)] as PromiseRejectedResult).reason as Error;
      await this.db.query(
        `UPDATE platform.outbox SET last_error = $2, locked_until = now() + make_interval(secs => $3)
          WHERE id = $1`,
        [row.id, reason.message, RETRY_AFTER_SECONDS],
      );
    }
    if (failed.length)
      this.logger.warn(`${failed.length} evento(s) não publicados; nova tentativa em breve`);
    return ok.length;
  }
}

function toEvent(r: OutboxRow): DomainEvent {
  return {
    id: r.id,
    type: r.event_type,
    aggregateId: r.aggregate_id,
    occurredAt: r.occurred_at.toISOString(),
    payload: r.payload,
  };
}
