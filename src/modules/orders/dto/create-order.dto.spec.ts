import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOrderDto, CreateOrderQuery } from './create-order.dto';

const UUID = '6f1c2a4e-8a3b-4c6d-9e0f-1a2b3c4d5e6f';
const errorsOf = async (cls: new () => object, plain: object) =>
  (await validate(plainToInstance(cls, plain))).map((e) => e.property);

describe('CreateOrderDto', () => {
  it('aceita um pedido válido', async () => {
    expect(await errorsOf(CreateOrderDto, { items: [{ productId: UUID, quantity: 2 }] })).toEqual(
      [],
    );
  });

  it.each([
    ['sem itens', { items: [] }],
    ['itens ausentes', {}],
    ['productId inválido', { items: [{ productId: 'x', quantity: 1 }] }],
    ['quantidade zero', { items: [{ productId: UUID, quantity: 0 }] }],
    ['quantidade fracionada', { items: [{ productId: UUID, quantity: 1.5 }] }],
    ['quantidade absurda', { items: [{ productId: UUID, quantity: 101 }] }],
  ])('recusa: %s', async (_case, body) => {
    expect(await errorsOf(CreateOrderDto, body)).toContain('items');
  });
});

describe('CreateOrderQuery', () => {
  it('aceita estratégia conhecida ou ausente', async () => {
    expect(await errorsOf(CreateOrderQuery, { strategy: 'atomic' })).toEqual([]);
    expect(await errorsOf(CreateOrderQuery, {})).toEqual([]);
  });

  it('recusa estratégia desconhecida', async () => {
    expect(await errorsOf(CreateOrderQuery, { strategy: 'yolo' })).toEqual(['strategy']);
  });
});
