import { Injectable } from '@nestjs/common';
import { InjectConfig } from '../../shared/config/config.module';
import type { Env } from '../../shared/config/env';
import { DatabaseService, Tx } from '../../shared/database/database.service';
import { OutboxService } from '../../shared/messaging/outbox.service';
// Importa só a API pública do módulo de Estoque (index.ts), nunca arquivos internos.
import { InventoryService, ReservationItem, StockStrategy } from '../inventory';
import { OrderNotFoundError } from './orders.errors';
import {
  OrderCancelledPayload,
  OrderEvents,
  OrderPaidPayload,
  OrderPlacedPayload,
} from './orders.events';

export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED';

export interface Order {
  id: string;
  status: OrderStatus;
  totalCents: number;
  createdAt: string;
  items: { productId: string; quantity: number; unitPriceCents: number }[];
}

/**
 * Máquina de estados do pedido:
 *
 *   PENDING_PAYMENT ──(pagamento aprovado)──▶ PAID
 *          │
 *          └──(prazo de pagamento expirou)──▶ CANCELLED  (estoque devolvido)
 *
 * PAID e CANCELLED são finais. Cada transição é um UPDATE condicional
 * (`WHERE status = 'PENDING_PAYMENT'`), então duas transições concorrentes
 * nunca vencem ao mesmo tempo.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly inventory: InventoryService,
    @InjectConfig() private readonly config: Env,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Cria o pedido e reserva o estoque NA MESMA TRANSAÇÃO.
   * Ou tudo acontece, ou nada acontece: não existe pedido sem estoque reservado,
   * nem estoque baixado sem pedido.
   *
   * Essa é a grande vantagem do monólito modular, e a primeira coisa que você
   * perde ao separar Pedidos e Estoque em serviços com bancos diferentes (fase 4).
   */
  async create(items: ReservationItem[], strategy?: StockStrategy): Promise<Order> {
    return this.db.transaction((tx) => this.createInTx(tx, items, strategy));
  }

  /** Mesma coisa, dentro de uma transação que já existe (usado pela idempotência). */
  async createInTx(
    tx: Tx,
    items: ReservationItem[],
    strategy: StockStrategy = this.config.stockStrategy,
  ): Promise<Order> {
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

    const orderItems = lines.map(({ productId, quantity, unitPriceCents }) => ({
      productId,
      quantity,
      unitPriceCents,
    }));
    // Mesma transação: se o pedido sofrer rollback, o evento some junto.
    await this.outbox.append(tx, {
      type: OrderEvents.placed,
      aggregateId: order.id,
      payload: {
        orderId: order.id,
        totalCents: total,
        items: orderItems,
      } satisfies OrderPlacedPayload,
    });

    return {
      id: order.id,
      status: order.status,
      totalCents: total,
      createdAt: order.created_at.toISOString(),
      items: orderItems,
    };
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

  /**
   * PENDING_PAYMENT → PAID. Retorna false se o pedido não estava mais aguardando
   * pagamento (ex.: expirou antes do webhook chegar). Quem chama decide o que fazer
   * (no caso de Pagamentos: marcar para reembolso).
   */
  async markPaid(tx: Tx, orderId: string): Promise<boolean> {
    const { rows } = await tx.query<{ total_cents: number }>(
      `UPDATE orders.orders SET status = 'PAID', updated_at = now()
        WHERE id = $1 AND status = 'PENDING_PAYMENT'
        RETURNING total_cents`,
      [orderId],
    );
    if (!rows[0]) return false;
    await this.outbox.append(tx, {
      type: OrderEvents.paid,
      aggregateId: orderId,
      payload: { orderId, totalCents: rows[0].total_cents } satisfies OrderPaidPayload,
    });
    return true;
  }

  /**
   * Cancela pedidos não pagos há mais de `olderThanMinutes` e devolve o estoque.
   *
   * `FOR UPDATE SKIP LOCKED` é o que permite rodar este job em VÁRIAS instâncias ao
   * mesmo tempo (ex.: 3 tasks no ECS): cada uma pega um lote diferente, sem esperar
   * e sem processar o mesmo pedido duas vezes. É o mesmo padrão de filas em Postgres.
   */
  async expireStale(olderThanMinutes: number, batchSize = 100): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const { rows: orders } = await tx.query<{ id: string }>(
        `SELECT id FROM orders.orders
          WHERE status = 'PENDING_PAYMENT'
            AND created_at <= now() - make_interval(mins => $1)
          ORDER BY created_at
          LIMIT $2
          FOR UPDATE SKIP LOCKED`,
        [olderThanMinutes, batchSize],
      );
      if (!orders.length) return [];
      const ids = orders.map((o) => o.id);

      const { rows: items } = await tx.query<{ product_id: string; quantity: number }>(
        `SELECT product_id, quantity FROM orders.order_items WHERE order_id = ANY($1::uuid[])`,
        [ids],
      );
      await this.inventory.release(
        tx,
        items.map((i) => ({ productId: i.product_id, quantity: i.quantity })),
      );
      await tx.query(
        `UPDATE orders.orders SET status = 'CANCELLED', updated_at = now()
          WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      for (const orderId of ids) {
        await this.outbox.append(tx, {
          type: OrderEvents.cancelled,
          aggregateId: orderId,
          payload: { orderId, reason: 'payment_timeout' } satisfies OrderCancelledPayload,
        });
      }
      return ids;
    });
  }
}
