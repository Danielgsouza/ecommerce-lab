import { hashRequest, parseIdempotencyKey } from './idempotency.service';
import { IdempotencyKeyRequiredError, InvalidIdempotencyKeyError } from './idempotency.errors';

describe('hashRequest', () => {
  it('ignora a ordem das chaves', () => {
    expect(hashRequest({ a: 1, b: { c: 2, d: 3 } })).toBe(hashRequest({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('ignora campos undefined', () => {
    expect(hashRequest({ a: 1, strategy: undefined })).toBe(hashRequest({ a: 1 }));
  });

  it('diferencia conteúdo diferente', () => {
    expect(hashRequest({ items: [{ q: 1 }] })).not.toBe(hashRequest({ items: [{ q: 2 }] }));
  });

  it('respeita a ordem de arrays (ordem dos itens é significativa)', () => {
    expect(hashRequest([1, 2])).not.toBe(hashRequest([2, 1]));
  });
});

describe('parseIdempotencyKey', () => {
  it('aceita uma chave válida', () => {
    expect(parseIdempotencyKey('pedido-123-abc', true)).toBe('pedido-123-abc');
  });

  it('é opcional quando não exigida', () => {
    expect(parseIdempotencyKey(undefined, false)).toBeUndefined();
  });

  it('é obrigatória quando exigida', () => {
    expect(() => parseIdempotencyKey(undefined, true)).toThrow(IdempotencyKeyRequiredError);
    expect(() => parseIdempotencyKey('', true)).toThrow(IdempotencyKeyRequiredError);
  });

  it.each(['curta', 'tem espaço no meio', 'x'.repeat(256), 'acentuação-ç'])(
    'recusa chave inválida: %p',
    (key) => {
      expect(() => parseIdempotencyKey(key, false)).toThrow(InvalidIdempotencyKeyError);
    },
  );
});
