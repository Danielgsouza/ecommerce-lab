import { Injectable } from '@nestjs/common';
import { DatabaseService, Tx } from '../database/database.service';

/**
 * Consumidor idempotente ("inbox"). O broker entrega pelo menos uma vez, então o
 * mesmo evento pode chegar duas ou três vezes (relay que publicou de novo, consumidor
 * que caiu antes do ack...). Aqui, o registro "já processei" e o efeito do handler
 * são gravados na MESMA transação: ou os dois acontecem, ou nenhum.
 *
 * Retorna false quando o evento já tinha sido processado (nada foi feito).
 */
@Injectable()
export class InboxService {
  constructor(private readonly db: DatabaseService) {}

  processOnce(
    consumer: string,
    eventId: string,
    work: (tx: Tx) => Promise<void>,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const fresh = await tx.query(
        `INSERT INTO platform.processed_events (consumer, event_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [consumer, eventId],
      );
      if (fresh.rowCount === 0) return false;
      await work(tx);
      return true;
    });
  }
}
