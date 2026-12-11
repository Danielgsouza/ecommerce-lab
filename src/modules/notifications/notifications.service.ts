import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../shared/database/database.service';
import type { DomainEvent } from '../../shared/messaging/event';
import { InboxService } from '../../shared/messaging/inbox.service';
import { renderNotification } from './notification-templates';

export const NOTIFICATIONS_CONSUMER = 'notifications.customer';

export interface Notification {
  id: string;
  eventId: string;
  orderId: string;
  kind: string;
  title: string;
  body: string;
  createdAt: string;
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly inbox: InboxService,
  ) {}

  /**
   * "Envia" a notificação de um evento, UMA vez, mesmo que o evento chegue repetido.
   * Na vida real aqui chamaria um provedor de e-mail/push, idealmente também com
   * chave de idempotência.
   */
  async handle(event: DomainEvent): Promise<boolean> {
    const content = renderNotification(event);
    if (!content) return false;
    const orderId = (event.payload as { orderId: string }).orderId;
    return this.inbox.processOnce(NOTIFICATIONS_CONSUMER, event.id, async (tx) => {
      await tx.query(
        `INSERT INTO notifications.messages (event_id, order_id, kind, title, body)
         VALUES ($1, $2, $3, $4, $5)`,
        [event.id, orderId, content.kind, content.title, content.body],
      );
    });
  }

  async forOrder(orderId: string): Promise<Notification[]> {
    const { rows } = await this.db.query<{
      id: string;
      event_id: string;
      order_id: string;
      kind: string;
      title: string;
      body: string;
      created_at: Date;
    }>(`SELECT * FROM notifications.messages WHERE order_id = $1 ORDER BY created_at`, [orderId]);
    return rows.map((r) => ({
      id: r.id,
      eventId: r.event_id,
      orderId: r.order_id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      createdAt: r.created_at.toISOString(),
    }));
  }
}
