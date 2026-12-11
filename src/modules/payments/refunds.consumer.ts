import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConsumerHost } from '../../shared/messaging/consumer.host';
import { PaymentEvents, RefundRequiredPayload } from './payments.events';
import { PaymentsService } from './payments.service';

export const REFUNDS_CONSUMER = 'payments.refunds';

/** Escuta `payment.refund_required` e executa o reembolso no gateway. */
@Injectable()
export class RefundsConsumer implements OnModuleInit {
  private readonly logger = new Logger(RefundsConsumer.name);

  constructor(
    private readonly host: ConsumerHost,
    private readonly payments: PaymentsService,
  ) {}

  onModuleInit(): void {
    this.host.register({
      name: REFUNDS_CONSUMER,
      events: [PaymentEvents.refundRequired],
      handle: async (event) => {
        const { paymentId } = event.payload as unknown as RefundRequiredPayload;
        const result = await this.payments.refund(paymentId);
        this.logger.log(`reembolso do pagamento ${paymentId}: ${result}`);
      },
    });
  }
}
