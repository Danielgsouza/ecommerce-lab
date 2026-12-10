import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller';
import { InventoryModule } from './modules/inventory';
import { OrdersModule } from './modules/orders';
import { DatabaseModule } from './shared/database/database.module';

@Module({
  imports: [DatabaseModule, InventoryModule, OrdersModule],
  controllers: [HealthController],
})
export class AppModule {}
