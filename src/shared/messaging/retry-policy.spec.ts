import { decideOnFailure, MAX_RETRY_DELAY_MS } from './retry-policy';

const noJitter = () => 0;

describe('decideOnFailure', () => {
  it('dobra a espera a cada tentativa (backoff exponencial)', () => {
    const delays = [1, 2, 3, 4].map((a) => decideOnFailure(a, 10, 500, noJitter));
    expect(delays).toEqual([
      { action: 'retry', delayMs: 500 },
      { action: 'retry', delayMs: 1000 },
      { action: 'retry', delayMs: 2000 },
      { action: 'retry', delayMs: 4000 },
    ]);
  });

  it('manda para a DLQ ao esgotar as tentativas', () => {
    expect(decideOnFailure(5, 5, 500)).toEqual({ action: 'dead_letter' });
    expect(decideOnFailure(9, 5, 500)).toEqual({ action: 'dead_letter' });
  });

  it('nunca espera mais que o teto', () => {
    const d = decideOnFailure(30, 50, 500, noJitter);
    expect(d).toEqual({ action: 'retry', delayMs: MAX_RETRY_DELAY_MS });
  });

  it('soma até 20% de jitter', () => {
    const d = decideOnFailure(1, 5, 1000, () => 1);
    expect(d).toEqual({ action: 'retry', delayMs: 1200 });
  });
});
