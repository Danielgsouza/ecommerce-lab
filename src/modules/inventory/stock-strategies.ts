import type { Tx } from '../../shared/database/database.service';
import {
  ConcurrencyConflictError,
  InsufficientStockError,
  ProductNotFoundError,
} from './inventory.errors';

/**
 * Quatro formas de baixar estoque. Só uma delas está errada, e é justamente a mais
 * "intuitiva". Rode `npm run lab:oversell` para ver a diferença na prática.
 */
export const STOCK_STRATEGIES = ['naive', 'pessimistic', 'optimistic', 'atomic'] as const;
export type StockStrategy = (typeof STOCK_STRATEGIES)[number];

export interface ReservedLine {
  productId: string;
  quantity: number;
  unitPriceCents: number;
  remainingStock: number;
}

type Reserve = (tx: Tx, productId: string, quantity: number) => Promise<ReservedLine>;

interface ProductRow {
  stock: number;
  price_cents: number;
  version: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * ERRADA de propósito: lê, decide na aplicação e grava um valor absoluto.
 * Duas requisições leem stock=10 ao mesmo tempo, ambas gravam 9: uma venda some
 * (lost update) e o produto é vendido além do estoque.
 */
const naive: Reserve = async (tx, productId, quantity) => {
  const { rows } = await tx.query<ProductRow>(
    'SELECT stock, price_cents FROM inventory.products WHERE id = $1',
    [productId],
  );
  const p = rows[0];
  if (!p) throw new ProductNotFoundError(productId);
  if (p.stock < quantity) throw new InsufficientStockError(productId, quantity, p.stock);

  // Simula "processamento" entre a leitura e a escrita (validação, chamada a outro serviço...).
  await sleep(Number(process.env.NAIVE_DELAY_MS ?? 5));

  const remaining = p.stock - quantity;
  await tx.query('UPDATE inventory.products SET stock = $2, updated_at = now() WHERE id = $1', [
    productId,
    remaining,
  ]);
  return { productId, quantity, unitPriceCents: p.price_cents, remainingStock: remaining };
};

/**
 * Lock pessimista: SELECT ... FOR UPDATE trava a linha até o fim da transação.
 * Correto e simples. Custo: requisições pelo mesmo produto viram uma fila no banco,
 * e a transação inteira (incluindo o que vier depois) segura o lock.
 */
const pessimistic: Reserve = async (tx, productId, quantity) => {
  const { rows } = await tx.query<ProductRow>(
    'SELECT stock, price_cents FROM inventory.products WHERE id = $1 FOR UPDATE',
    [productId],
  );
  const p = rows[0];
  if (!p) throw new ProductNotFoundError(productId);
  if (p.stock < quantity) throw new InsufficientStockError(productId, quantity, p.stock);

  await tx.query(
    'UPDATE inventory.products SET stock = stock - $2, updated_at = now() WHERE id = $1',
    [productId, quantity],
  );
  return { productId, quantity, unitPriceCents: p.price_cents, remainingStock: p.stock - quantity };
};

/**
 * Lock otimista: não trava na leitura; grava só se a versão não mudou.
 * Se mudou, alguém chegou antes: relê e tenta de novo (com jitter para não
 * colidir de novo no mesmo instante).
 * Ótimo com pouca disputa. Com muita disputa (flash sale), as tentativas
 * se esgotam e você vê CONCURRENCY_CONFLICT mesmo havendo estoque.
 */
const MAX_OPTIMISTIC_ATTEMPTS = 15;
const optimistic: Reserve = async (tx, productId, quantity) => {
  for (let attempt = 1; attempt <= MAX_OPTIMISTIC_ATTEMPTS; attempt++) {
    const { rows } = await tx.query<ProductRow>(
      'SELECT stock, price_cents, version FROM inventory.products WHERE id = $1',
      [productId],
    );
    const p = rows[0];
    if (!p) throw new ProductNotFoundError(productId);
    if (p.stock < quantity) throw new InsufficientStockError(productId, quantity, p.stock);

    const res = await tx.query(
      `UPDATE inventory.products
          SET stock = stock - $2, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $3`,
      [productId, quantity, p.version],
    );
    if (res.rowCount === 1) {
      return {
        productId,
        quantity,
        unitPriceCents: p.price_cents,
        remainingStock: p.stock - quantity,
      };
    }
    await sleep(Math.random() * 5 * attempt); // backoff com jitter
  }
  throw new ConcurrencyConflictError(productId, MAX_OPTIMISTIC_ATTEMPTS);
};

/**
 * Update atômico condicional: a regra "só baixa se houver estoque" vai dentro do
 * próprio UPDATE, então ler, checar e gravar acontecem numa única operação no banco.
 * Geralmente a melhor opção para um contador simples como estoque.
 */
const atomic: Reserve = async (tx, productId, quantity) => {
  const { rows } = await tx.query<ProductRow>(
    `UPDATE inventory.products
        SET stock = stock - $2, updated_at = now()
      WHERE id = $1 AND stock >= $2
      RETURNING stock, price_cents`,
    [productId, quantity],
  );
  if (rows[0]) {
    return {
      productId,
      quantity,
      unitPriceCents: rows[0].price_cents,
      remainingStock: rows[0].stock,
    };
  }
  // Nenhuma linha atualizada: ou o produto não existe, ou não há estoque suficiente.
  const current = await tx.query<ProductRow>('SELECT stock FROM inventory.products WHERE id = $1', [
    productId,
  ]);
  if (!current.rows[0]) throw new ProductNotFoundError(productId);
  throw new InsufficientStockError(productId, quantity, current.rows[0].stock);
};

export const reserveWith: Record<StockStrategy, Reserve> = {
  naive,
  pessimistic,
  optimistic,
  atomic,
};
