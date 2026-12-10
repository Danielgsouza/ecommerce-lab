import { ArgumentsHost } from '@nestjs/common';
import {
  ConcurrencyConflictError,
  InsufficientStockError,
  ProductNotFoundError,
} from '../../modules/inventory';
import { DomainError } from '../errors';
import { DomainExceptionFilter } from './domain-exception.filter';

class UnknownError extends DomainError {
  readonly code = 'SOMETHING_NEW';
}

function fakeHost() {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  return { host, res };
}

describe('DomainExceptionFilter', () => {
  const filter = new DomainExceptionFilter();

  it.each([
    [new ProductNotFoundError('p1'), 404],
    [new InsufficientStockError('p1', 3, 1), 409],
    [new ConcurrencyConflictError('p1', 15), 409],
    [new UnknownError('x'), 422],
  ])('%s → HTTP %i', (error, status) => {
    const { host, res } = fakeHost();
    filter.catch(error, host);
    expect(res.status).toHaveBeenCalledWith(status);
  });

  it('devolve código, mensagem e detalhes no corpo', () => {
    const { host, res } = fakeHost();
    filter.catch(new InsufficientStockError('p1', 3, 1), host);
    expect(res.json).toHaveBeenCalledWith({
      error: 'INSUFFICIENT_STOCK',
      message: expect.any(String),
      details: { productId: 'p1', requested: 3, available: 1 },
    });
  });
});
