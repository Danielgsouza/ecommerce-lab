import { Injectable } from '@nestjs/common';
import { DatabaseService, Tx } from '../../shared/database/database.service';
import { ProductNotFoundError } from './inventory.errors';
import { ReservedLine, StockStrategy, reserveWith } from './stock-strategies';

export interface Product {
  id: string;
  name: string;
  priceCents: number;
  stock: number;
}

export interface ReservationItem {
  productId: string;
  quantity: number;
}

interface ProductRow {
  id: string;
  name: string;
  price_cents: number;
  stock: number;
}

const toProduct = (r: ProductRow): Product => ({
  id: r.id,
  name: r.name,
  priceCents: r.price_cents,
  stock: r.stock,
});

/**
 * API pública do módulo de Estoque. É a ÚNICA porta de entrada para outros módulos.
 * Quando o Estoque virar um serviço separado (fase 4), esta classe vira um client
 * HTTP/gRPC ou um produtor de eventos, e quem a usa quase não muda.
 */
@Injectable()
export class InventoryService {
  constructor(private readonly db: DatabaseService) {}

  async createProduct(input: {
    name: string;
    priceCents: number;
    stock: number;
  }): Promise<Product> {
    const { rows } = await this.db.query<ProductRow>(
      `INSERT INTO inventory.products (name, price_cents, stock)
       VALUES ($1, $2, $3)
       RETURNING id, name, price_cents, stock`,
      [input.name, input.priceCents, input.stock],
    );
    return toProduct(rows[0]);
  }

  async getProduct(id: string): Promise<Product> {
    const { rows } = await this.db.query<ProductRow>(
      'SELECT id, name, price_cents, stock FROM inventory.products WHERE id = $1',
      [id],
    );
    if (!rows[0]) throw new ProductNotFoundError(id);
    return toProduct(rows[0]);
  }

  /**
   * Reserva (baixa) o estoque de todos os itens dentro da transação recebida.
   * Se qualquer item falhar, o erro sobe e quem abriu a transação faz rollback de tudo.
   */
  async reserve(
    tx: Tx,
    items: ReservationItem[],
    strategy: StockStrategy,
  ): Promise<ReservedLine[]> {
    const reserve = reserveWith[strategy];
    const lines: ReservedLine[] = [];
    for (const [productId, quantity] of mergeInLockOrder(items)) {
      lines.push(await reserve(tx, productId, quantity));
    }
    return lines;
  }

  /**
   * Devolve ao estoque o que foi reservado (pedido expirado ou cancelado).
   * É a "ação compensatória" da reserva: na fase 4, numa saga, ela vira um evento.
   */
  async release(tx: Tx, items: ReservationItem[]): Promise<void> {
    for (const [productId, quantity] of mergeInLockOrder(items)) {
      await tx.query(
        'UPDATE inventory.products SET stock = stock + $2, updated_at = now() WHERE id = $1',
        [productId, quantity],
      );
    }
  }
}

/**
 * 1) Junta itens repetidos do mesmo produto.
 * 2) Ordena por id: as linhas são sempre travadas na mesma ordem. Sem isso, o pedido A
 *    trava X e espera Y, o pedido B trava Y e espera X: deadlock.
 */
function mergeInLockOrder(items: ReservationItem[]): [string, number][] {
  const merged = new Map<string, number>();
  for (const i of items) merged.set(i.productId, (merged.get(i.productId) ?? 0) + i.quantity);
  return [...merged.entries()].sort(([a], [b]) => a.localeCompare(b));
}
