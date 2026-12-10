import { requestWithRetry } from './payment-gateway.client';
import { GatewayRejectedError, GatewayUnavailableError } from './payments.errors';

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeFetch(...responses: (Response | Error)[]) {
  const calls: RequestInit[] = [];
  const fn = jest.fn((_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init!);
    const next = responses.shift();
    if (!next) throw new Error('chamada inesperada');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { fetchFn: fn as unknown as typeof fetch, calls, fn };
}

const timeoutError = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
const options = { timeoutMs: 100, maxAttempts: 3, sleep: () => Promise.resolve() };
const init: RequestInit = { method: 'POST', headers: { 'idempotency-key': 'pay_1' }, body: '{}' };

describe('requestWithRetry', () => {
  it('retorna na primeira tentativa quando dá certo', async () => {
    const { fetchFn, fn } = fakeFetch(json(201, { id: 'ch_1' }));
    await expect(requestWithRetry('http://gw', init, { ...options, fetchFn })).resolves.toEqual({
      id: 'ch_1',
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['503', () => json(503)],
    ['429', () => json(429)],
    ['timeout', timeoutError],
    ['erro de rede', () => new TypeError('fetch failed')],
  ])('tenta de novo após %s', async (_case, failure) => {
    const { fetchFn, fn } = fakeFetch(failure(), json(201, { id: 'ch_1' }));
    await expect(requestWithRetry('http://gw', init, { ...options, fetchFn })).resolves.toEqual({
      id: 'ch_1',
    });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('manda a MESMA Idempotency-Key em todas as tentativas', async () => {
    const { fetchFn, calls } = fakeFetch(json(503), timeoutError(), json(201, {}));
    await requestWithRetry('http://gw', init, { ...options, fetchFn });
    expect(calls.map((c) => (c.headers as Record<string, string>)['idempotency-key'])).toEqual([
      'pay_1',
      'pay_1',
      'pay_1',
    ]);
  });

  it('não repete erro 4xx (recusa definitiva)', async () => {
    const { fetchFn, fn } = fakeFetch(json(400, { error: 'invalid_payment_method' }));
    await expect(
      requestWithRetry('http://gw', init, { ...options, fetchFn }),
    ).rejects.toBeInstanceOf(GatewayRejectedError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('desiste após maxAttempts com erro de resultado desconhecido', async () => {
    const { fetchFn, fn } = fakeFetch(timeoutError(), timeoutError(), timeoutError());
    const error = await requestWithRetry('http://gw', init, { ...options, fetchFn }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GatewayUnavailableError);
    expect((error as GatewayUnavailableError).lastError).toContain('timeout');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('espera cada vez mais entre as tentativas (backoff exponencial)', async () => {
    const waits: number[] = [];
    const sleep = (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
    const { fetchFn } = fakeFetch(json(503), json(503), json(503), json(201));
    await requestWithRetry('http://gw', init, { timeoutMs: 100, maxAttempts: 4, fetchFn, sleep });
    // base 100, 200, 400 + jitter de até 100%
    expect(waits[0]).toBeGreaterThanOrEqual(100);
    expect(waits[1]).toBeGreaterThanOrEqual(200);
    expect(waits[2]).toBeGreaterThanOrEqual(400);
    expect(waits[2]).toBeLessThan(800);
  });
});
