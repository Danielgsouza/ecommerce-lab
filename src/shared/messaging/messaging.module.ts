import { Global, Module } from '@nestjs/common';
import { ConsumerHost } from './consumer.host';
import { InboxService } from './inbox.service';
import { MessagingConnection } from './messaging.connection';
import { OutboxRelay } from './outbox.relay';
import { OutboxService } from './outbox.service';

@Global()
@Module({
  providers: [MessagingConnection, OutboxService, OutboxRelay, ConsumerHost, InboxService],
  exports: [MessagingConnection, OutboxService, OutboxRelay, ConsumerHost, InboxService],
})
export class MessagingModule {}
