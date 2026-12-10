// API pública do módulo de Estoque.
// Outros módulos importam SÓ daqui, nunca de arquivos internos (stock-strategies,
// controller, tabelas...). Esse é o contrato que protege a fronteira do módulo.
export { InventoryModule } from './inventory.module';
export { InventoryService } from './inventory.service';
export type { Product, ReservationItem } from './inventory.service';
export { STOCK_STRATEGIES } from './stock-strategies';
export type { StockStrategy, ReservedLine } from './stock-strategies';
export {
  InsufficientStockError,
  ProductNotFoundError,
  ConcurrencyConflictError,
} from './inventory.errors';
