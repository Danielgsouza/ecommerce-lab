import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/database.service';
import type { NewEvent } from './event';

/**
 * Grava um evento no outbox. SEMPRE dentro da transação que muda o estado:
 *
 *   BEGIN
 *     UPDATE orders SET status = 'PAID' ...
 *     INSERT INTO platform.outbox ('order.paid', ...)   ← aqui
 *   COMMIT
 *
 * Publicar direto no broker aqui dentro seria o "dual write": se o broker aceitar
 * e o COMMIT falhar, o mundo fica sabendo de algo que não aconteceu; se o COMMIT
 * funcionar e o broker estiver fora, o evento se perde. Com o outbox, os dois
 * viram uma escrita só no banco.
 */
@Injectable()
export class OutboxService {
  async append(tx: Queryable, event: NewEvent): Promise<void> {
    await tx.query(
      `INSERT INTO platform.outbox (event_type, aggregate_id, payload) VALUES ($1, $2, $3)`,
      [event.type, event.aggregateId, JSON.stringify(event.payload)],
    );
  }
}
