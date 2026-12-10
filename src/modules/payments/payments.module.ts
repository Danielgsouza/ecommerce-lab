import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders';
import { PaymentGatewayClient } from './payment-gateway.client';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [OrdersModule],
  controllers: [PaymentsController, WebhooksController],
  providers: [PaymentsService, PaymentGatewayClient],
  exports: [PaymentsService],
})
export class PaymentsModule {}
