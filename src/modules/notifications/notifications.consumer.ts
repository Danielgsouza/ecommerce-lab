import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConsumerHost } from '../../shared/messaging/consumer.host';
// Depende só dos CONTRATOS de eventos (tipos públicos), não dos serviços de outros módulos.
import { OrderEvents } from '../orders';
import { PaymentEvents } from '../payments';
import { NOTIFICATIONS_CONSUMER, NotificationsService } from './notifications.service';

@Injectable()
export class NotificationsConsumer implements OnModuleInit {
  constructor(
    private readonly host: ConsumerHost,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.host.register({
      name: NOTIFICATIONS_CONSUMER,
      events: [
        OrderEvents.paid,
        OrderEvents.cancelled,
        PaymentEvents.failed,
        PaymentEvents.refunded,
      ],
      handle: async (event) => {
        await this.notifications.handle(event);
      },
    });
  }
}
