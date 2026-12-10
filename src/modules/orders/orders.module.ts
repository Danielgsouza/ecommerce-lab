import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory';
import { OrderExpiryWorker } from './order-expiry.worker';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [InventoryModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderExpiryWorker],
  exports: [OrdersService],
})
export class OrdersModule {}
