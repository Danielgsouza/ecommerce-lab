import type { DatabaseService, Tx } from '../../shared/database/database.service';
import { InventoryService } from './inventory.service';
import { reserveWith } from './stock-strategies';

/**
 * Unitário: testa a lógica que é do serviço (juntar itens, ordenar, escolher estratégia),
 * sem banco. O comportamento de cada estratégia sob concorrência é testado no e2e,
 * porque depende do Postgres de verdade.
 */
describe('InventoryService.reserve', () => {
  const tx = {} as Tx;
  const service = new InventoryService({} as DatabaseService);

  let calls: [string, number][];
  beforeEach(() => {
    calls = [];
    for (const strategy of ['atomic', 'pessimistic'] as const) {
      jest.spyOn(reserveWith, strategy).mockImplementation((_tx, productId, quantity) => {
        calls.push([productId, quantity]);
        return Promise.resolve({ productId, quantity, unitPriceCents: 100, remainingStock: 0 });
      });
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('junta itens repetidos do mesmo produto', async () => {
    await service.reserve(
      tx,
      [
        { productId: 'a', quantity: 1 },
        { productId: 'a', quantity: 2 },
      ],
      'atomic',
    );
    expect(calls).toEqual([['a', 3]]);
  });

  it('reserva sempre em ordem de productId (evita deadlock)', async () => {
    await service.reserve(
      tx,
      [
        { productId: 'c', quantity: 1 },
        { productId: 'a', quantity: 1 },
        { productId: 'b', quantity: 1 },
      ],
      'atomic',
    );
    expect(calls.map(([id]) => id)).toEqual(['a', 'b', 'c']);
  });

  it('usa a estratégia pedida', async () => {
    await service.reserve(tx, [{ productId: 'a', quantity: 1 }], 'pessimistic');
    expect(reserveWith.pessimistic).toHaveBeenCalledTimes(1);
    expect(reserveWith.atomic).not.toHaveBeenCalled();
  });

  it('para no primeiro item que falha e propaga o erro (quem chamou faz rollback)', async () => {
    jest.spyOn(reserveWith, 'atomic').mockRejectedValueOnce(new Error('sem estoque'));
    await expect(
      service.reserve(
        tx,
        [
          { productId: 'a', quantity: 1 },
          { productId: 'b', quantity: 1 },
        ],
        'atomic',
      ),
    ).rejects.toThrow('sem estoque');
  });
});
