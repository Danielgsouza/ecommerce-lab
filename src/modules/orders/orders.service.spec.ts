import type { Env } from '../../shared/config/env';
import type { DatabaseService, Tx } from '../../shared/database/database.service';
import { InsufficientStockError, InventoryService, ReservedLine } from '../inventory';
import { OutboxService } from '../../shared/messaging/outbox.service';
import { OrdersService } from './orders.service';

function setup(lines: ReservedLine[] | Error) {
  const queries: { sql: string; params?: unknown[] }[] = [];
  const tx = {
    query: jest.fn((sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('INSERT INTO orders.orders')) {
        return Promise.resolve({
          rows: [{ id: 'order-1', status: 'PENDING_PAYMENT', created_at: new Date('2026-01-01') }],
        });
      }
      return Promise.resolve({ rows: [] });
    }),
  } as unknown as Tx;
  const db = {
    transaction: jest.fn(<T>(fn: (t: Tx) => Promise<T>) => fn(tx)),
  } as unknown as DatabaseService;
  const inventory = {
    reserve: jest.fn(() =>
      lines instanceof Error ? Promise.reject(lines) : Promise.resolve(lines),
    ),
  } as unknown as InventoryService;

  const config = { stockStrategy: 'atomic' } as Env;
  return {
    service: new OrdersService(db, inventory, config, new OutboxService()),
    queries,
    inventory,
    db,
  };
}

describe('OrdersService.create', () => {
  const lines: ReservedLine[] = [
    { productId: 'a', quantity: 2, unitPriceCents: 1500, remainingStock: 8 },
    { productId: 'b', quantity: 1, unitPriceCents: 250, remainingStock: 4 },
  ];

  it('calcula o total a partir dos preços reservados (não confia no cliente)', async () => {
    const { service } = setup(lines);
    const order = await service.create([], 'atomic');
    expect(order.totalCents).toBe(2 * 1500 + 250);
  });

  it('nasce aguardando pagamento, com os itens reservados', async () => {
    const { service } = setup(lines);
    const order = await service.create([], 'atomic');
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(order.items).toEqual([
      { productId: 'a', quantity: 2, unitPriceCents: 1500 },
      { productId: 'b', quantity: 1, unitPriceCents: 250 },
    ]);
  });

  it('reserva estoque antes de gravar o pedido, dentro de uma única transação', async () => {
    const { service, queries, db, inventory } = setup(lines);
    await service.create([{ productId: 'a', quantity: 2 }], 'pessimistic');

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(inventory.reserve).toHaveBeenCalledWith(
      expect.anything(),
      [{ productId: 'a', quantity: 2 }],
      'pessimistic',
    );
    expect(queries.map((q) => q.sql.match(/INSERT INTO (\S+)/)?.[1])).toEqual([
      'orders.orders',
      'orders.order_items',
      'platform.outbox', // evento order.placed na MESMA transação
    ]);
  });

  it('sem estoque, não grava nada e propaga o erro de domínio', async () => {
    const { service, queries } = setup(new InsufficientStockError('a', 2, 0));
    await expect(service.create([], 'atomic')).rejects.toBeInstanceOf(InsufficientStockError);
    expect(queries).toHaveLength(0);
  });
});
