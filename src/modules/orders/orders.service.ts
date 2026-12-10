import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../shared/database/database.service';
// Importa só a API pública do módulo de Estoque (index.ts), nunca arquivos internos.
import { InventoryService, ReservationItem, STOCK_STRATEGIES, StockStrategy } from '../inventory';
import { OrderNotFoundError } from './orders.errors';

export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED';

export interface Order {
  id: string;
  status: OrderStatus;
  totalCents: number;
  createdAt: string;
  items: { productId: string; quantity: number; unitPriceCents: number }[];
}

function defaultStrategy(): StockStrategy {
  const s = process.env.STOCK_STRATEGY as StockStrategy | undefined;
  return s && STOCK_STRATEGIES.includes(s) ? s : 'atomic';
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * Cria o pedido e reserva o estoque NA MESMA TRANSAÇÃO.
   * Ou tudo acontece, ou nada acontece: não existe pedido sem estoque reservado,
   * nem estoque baixado sem pedido.
   *
   * Essa é a grande vantagem do monólito modular, e a primeira coisa que você
   * perde ao separar Pedidos e Estoque em serviços com bancos diferentes (fase 4).
   */
  async create(
    items: ReservationItem[],
    strategy: StockStrategy = defaultStrategy(),
  ): Promise<Order> {
    return this.db.transaction(async (tx) => {
      const lines = await this.inventory.reserve(tx, items, strategy);
      const total = lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);

      const { rows } = await tx.query<{ id: string; status: OrderStatus; created_at: Date }>(
        `INSERT INTO orders.orders (status, total_cents)
         VALUES ('PENDING_PAYMENT', $1)
         RETURNING id, status, created_at`,
        [total],
      );
      const order = rows[0];

      await tx.query(
        `INSERT INTO orders.order_items (order_id, product_id, quantity, unit_price_cents)
         SELECT $1, * FROM unnest($2::uuid[], $3::int[], $4::int[])`,
        [
          order.id,
          lines.map((l) => l.productId),
          lines.map((l) => l.quantity),
          lines.map((l) => l.unitPriceCents),
        ],
      );

      return {
        id: order.id,
        status: order.status,
        totalCents: total,
        createdAt: order.created_at.toISOString(),
        items: lines.map(({ productId, quantity, unitPriceCents }) => ({
          productId,
          quantity,
          unitPriceCents,
        })),
      };
    });
  }

  async get(id: string): Promise<Order> {
    const { rows } = await this.db.query<{
      id: string;
      status: OrderStatus;
      total_cents: number;
      created_at: Date;
      items: Order['items'];
    }>(
      `SELECT o.id, o.status, o.total_cents, o.created_at,
              coalesce(json_agg(json_build_object(
                'productId', i.product_id,
                'quantity', i.quantity,
                'unitPriceCents', i.unit_price_cents)) FILTER (WHERE i.order_id IS NOT NULL), '[]') AS items
         FROM orders.orders o
         LEFT JOIN orders.order_items i ON i.order_id = o.id
        WHERE o.id = $1
        GROUP BY o.id`,
      [id],
    );
    const o = rows[0];
    if (!o) throw new OrderNotFoundError(id);
    return {
      id: o.id,
      status: o.status,
      totalCents: o.total_cents,
      createdAt: o.created_at.toISOString(),
      items: o.items,
    };
  }
}
