import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller';
import { InventoryModule } from './modules/inventory';
import { NotificationsModule } from './modules/notifications';
import { OrdersModule } from './modules/orders';
import { PaymentsModule } from './modules/payments';
import { ConfigModule } from './shared/config/config.module';
import { DatabaseModule } from './shared/database/database.module';
import { IdempotencyModule } from './shared/idempotency/idempotency.module';
import { MessagingModule } from './shared/messaging/messaging.module';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    IdempotencyModule,
    MessagingModule,
    InventoryModule,
    OrdersModule,
    PaymentsModule,
    NotificationsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
