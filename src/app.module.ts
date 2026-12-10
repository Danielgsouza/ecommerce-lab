import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller';
import { InventoryModule } from './modules/inventory';
import { OrdersModule } from './modules/orders';
import { PaymentsModule } from './modules/payments';
import { ConfigModule } from './shared/config/config.module';
import { DatabaseModule } from './shared/database/database.module';
import { IdempotencyModule } from './shared/idempotency/idempotency.module';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    IdempotencyModule,
    InventoryModule,
    OrdersModule,
    PaymentsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
