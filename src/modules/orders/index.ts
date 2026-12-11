// API pública do módulo de Pedidos.
export { OrdersModule } from './orders.module';
export { OrdersService } from './orders.service';
export type { Order, OrderStatus } from './orders.service';
export { OrderEvents } from './orders.events';
export type { OrderPlacedPayload, OrderPaidPayload, OrderCancelledPayload } from './orders.events';
