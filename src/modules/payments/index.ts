// API pública do módulo de Pagamentos.
export { PaymentsModule } from './payments.module';
export { PaymentsService } from './payments.service';
export type { Payment, WebhookOutcome } from './payments.service';
export type { PaymentStatus } from './payment-state';
export { PaymentEvents } from './payments.events';
export type {
  PaymentSucceededPayload,
  PaymentFailedPayload,
  RefundRequiredPayload,
  PaymentRefundedPayload,
} from './payments.events';
