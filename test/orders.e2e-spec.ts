import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

/**
 * Testes de integração contra um Postgres de verdade (docker compose).
 * Concorrência não se testa com mocks: o comportamento depende do banco.
 */
describe('Pedidos + Estoque (e2e)', () => {
  let app: INestApplication;
  let baseUrl: string;

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const get = async (path: string) => (await (await fetch(`${baseUrl}${path}`)).json()) as any;

  const createProduct = async (stock: number, priceCents = 1000) => {
    const res = await post('/products', { name: 'produto de teste', priceCents, stock });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.listen(0);
    baseUrl = (await app.getUrl()).replace('[::1]', 'localhost');
  });

  afterAll(async () => {
    await app.close();
  });

  it('cria pedido, calcula total e baixa estoque', async () => {
    const a = await createProduct(5, 1500);
    const b = await createProduct(5, 250);

    const res = await post('/orders', {
      items: [
        { productId: a, quantity: 2 },
        { productId: b, quantity: 1 },
        { productId: a, quantity: 1 }, // item repetido é somado
      ],
    });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PENDING_PAYMENT');
    expect(res.body.totalCents).toBe(3 * 1500 + 250);
    expect((await get(`/products/${a}`)).stock).toBe(2);
    expect((await get(`/products/${b}`)).stock).toBe(4);
    expect((await get(`/orders/${res.body.id}`)).items).toHaveLength(2);
  });

  it('é atômico: se um item não tem estoque, nenhum estoque é baixado', async () => {
    const ok = await createProduct(10);
    const empty = await createProduct(0);

    const res = await post('/orders', {
      items: [
        { productId: ok, quantity: 3 },
        { productId: empty, quantity: 1 },
      ],
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('INSUFFICIENT_STOCK');
    expect((await get(`/products/${ok}`)).stock).toBe(10); // rollback funcionou
  });

  it('responde 404 para produto e pedido inexistentes', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await fetch(`${baseUrl}/products/${missing}`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/orders/${missing}`)).status).toBe(404);

    const res = await post('/orders', { items: [{ productId: missing, quantity: 1 }] });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('PRODUCT_NOT_FOUND');
  });

  it('valida a entrada', async () => {
    const res = await post('/orders', { items: [{ productId: 'nao-e-uuid', quantity: 0 }] });
    expect(res.status).toBe(400);
  });

  it.each(['pessimistic', 'optimistic', 'atomic'])(
    'estratégia %s nunca vende além do estoque sob concorrência',
    async (strategy) => {
      const STOCK = 10;
      const productId = await createProduct(STOCK);

      const results = await Promise.all(
        Array.from({ length: 60 }, () =>
          post(`/orders?strategy=${strategy}`, { items: [{ productId, quantity: 1 }] }),
        ),
      );
      const sold = results.filter((r) => r.status === 201).length;
      const finalStock = (await get(`/products/${productId}`)).stock;

      expect(sold).toBeLessThanOrEqual(STOCK);
      expect(sold + finalStock).toBe(STOCK); // a conta sempre fecha
      if (strategy !== 'optimistic') expect(sold).toBe(STOCK); // otimista pode desistir por conflito
    },
  );

  it('pedidos cruzados com vários produtos não causam deadlock', async () => {
    const x = await createProduct(100);
    const y = await createProduct(100);

    // Metade pede [x, y], metade pede [y, x]. Sem ordenar os locks, isso dá deadlock.
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        post('/orders?strategy=pessimistic', {
          items:
            i % 2 === 0
              ? [
                  { productId: x, quantity: 1 },
                  { productId: y, quantity: 1 },
                ]
              : [
                  { productId: y, quantity: 1 },
                  { productId: x, quantity: 1 },
                ],
        }),
      ),
    );

    expect(results.every((r) => r.status === 201)).toBe(true);
    expect((await get(`/products/${x}`)).stock).toBe(60);
    expect((await get(`/products/${y}`)).stock).toBe(60);
  });
});
