import type { Env } from '../../shared/config/env';
import { OrderExpiryWorker } from './order-expiry.worker';
import type { OrdersService } from './orders.service';

const config = { orderExpiry: { afterMinutes: 15, intervalMs: 0 } } as Env;

describe('OrderExpiryWorker', () => {
  it('processa em lotes até não sobrar pedido expirado', async () => {
    const expireStale = jest
      .fn()
      .mockResolvedValueOnce(['a', 'b'])
      .mockResolvedValueOnce(['c'])
      .mockResolvedValueOnce([]);
    const worker = new OrderExpiryWorker({ expireStale } as unknown as OrdersService, config);

    await worker.tick();

    expect(expireStale).toHaveBeenCalledTimes(3);
    expect(expireStale).toHaveBeenCalledWith(15);
  });

  it('não sobrepõe execuções na mesma instância', async () => {
    let release!: (v: string[]) => void;
    const expireStale = jest
      .fn()
      .mockReturnValueOnce(new Promise<string[]>((r) => (release = r)))
      .mockResolvedValue([]);
    const worker = new OrderExpiryWorker({ expireStale } as unknown as OrdersService, config);

    const first = worker.tick();
    await worker.tick(); // chega enquanto a primeira ainda roda: deve sair sem fazer nada
    release([]);
    await first;

    expect(expireStale).toHaveBeenCalledTimes(1);
  });

  it('não derruba a aplicação se o banco falhar', async () => {
    const expireStale = jest.fn().mockRejectedValue(new Error('banco fora do ar'));
    const worker = new OrderExpiryWorker({ expireStale } as unknown as OrdersService, config);
    await expect(worker.tick()).resolves.toBeUndefined();
  });

  it('com intervalo 0 não agenda nada', () => {
    const spy = jest.spyOn(global, 'setInterval');
    const worker = new OrderExpiryWorker({} as OrdersService, config);
    worker.onApplicationBootstrap();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
