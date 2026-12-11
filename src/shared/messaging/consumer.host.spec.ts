import type { Env } from '../config/env';
import { topology } from './event';
import type { MessagingConnection } from './messaging.connection';
import { ConsumerHost, ConsumerDefinition } from './consumer.host';

const config = {
  messaging: { consumersEnabled: true, maxAttempts: 3, retryBaseDelayMs: 100 },
} as Env;

/** Canal falso do RabbitMQ: guarda o callback de consumo e o que foi enviado/confirmado. */
function fakeChannel() {
  let onMessage!: (msg: unknown) => void;
  const sent: { queue: string; headers: Record<string, unknown>; expiration?: string }[] = [];
  const acks: unknown[] = [];
  const channel = {
    assertExchange: jest.fn(),
    assertQueue: jest.fn(),
    bindQueue: jest.fn(),
    consume: jest.fn((_q: string, cb: (m: unknown) => void) => {
      onMessage = cb;
    }),
    ack: jest.fn((m: unknown) => acks.push(m)),
    sendToQueue: jest.fn(
      (
        queue: string,
        _c: Buffer,
        opts: { headers: Record<string, unknown>; expiration?: string },
      ) => {
        sent.push({ queue, headers: opts.headers, expiration: opts.expiration });
        return true;
      },
    ),
  };
  const deliver = async (content: string, headers: Record<string, unknown> = {}) => {
    const msg = { content: Buffer.from(content), properties: { headers, messageId: 'm1' } };
    onMessage(msg);
    await new Promise((r) => setImmediate(r));
    return msg;
  };
  return { channel, sent, acks, deliver };
}

async function setup(handle: ConsumerDefinition['handle']) {
  const fake = fakeChannel();
  const connection = {
    names: topology('t.'),
    addSetup: (fn: (ch: unknown) => Promise<void>) => fn(fake.channel),
  } as unknown as MessagingConnection;
  const host = new ConsumerHost(connection, config);
  host.register({ name: 'teste', events: ['order.paid'], handle });
  await host.onApplicationBootstrap();
  return { host, ...fake };
}

const event = JSON.stringify({
  id: 'e1',
  type: 'order.paid',
  aggregateId: 'o1',
  occurredAt: '',
  payload: {},
});

describe('ConsumerHost', () => {
  it('cria fila principal, de retry (que devolve para a principal) e DLQ', async () => {
    const { channel } = await setup(() => Promise.resolve());
    expect(channel.assertQueue).toHaveBeenCalledWith('t.teste', { durable: true });
    expect(channel.assertQueue).toHaveBeenCalledWith('t.teste.retry', {
      durable: true,
      deadLetterExchange: '',
      deadLetterRoutingKey: 't.teste',
    });
    expect(channel.assertQueue).toHaveBeenCalledWith('t.teste.dlq', { durable: true });
    expect(channel.bindQueue).toHaveBeenCalledWith('t.teste', 't.ecommerce.events', 'order.paid');
  });

  it('sucesso: confirma a mensagem', async () => {
    const { host, acks, sent, deliver } = await setup(() => Promise.resolve());
    const msg = await deliver(event);
    expect(acks).toEqual([msg]);
    expect(sent).toHaveLength(0);
    expect(host.statsOf('teste').processed).toBe(1);
  });

  it('falha: manda para a fila de retry com o contador de tentativas e espera', async () => {
    const { host, acks, sent, deliver } = await setup(() =>
      Promise.reject(new Error('gateway 503')),
    );
    await deliver(event);
    expect(sent[0].queue).toBe('t.teste.retry');
    expect(sent[0].headers).toMatchObject({ 'x-attempt': 1, 'x-last-error': 'gateway 503' });
    expect(Number(sent[0].expiration)).toBeGreaterThanOrEqual(100);
    expect(acks).toHaveLength(1); // a original é confirmada: a cópia está na fila de retry
    expect(host.statsOf('teste').retried).toBe(1);
  });

  it('última tentativa falhou: vai para a DLQ com o motivo', async () => {
    const { host, sent, deliver } = await setup(() => Promise.reject(new Error('fora do ar')));
    await deliver(event, { 'x-attempt': 2 }); // esta é a 3ª tentativa (máximo)
    expect(sent[0].queue).toBe('t.teste.dlq');
    expect(sent[0].headers).toMatchObject({ 'x-attempt': 3, 'x-error': 'fora do ar' });
    expect(host.statsOf('teste').deadLettered).toBe(1);
  });

  it('mensagem malformada vai direto para a DLQ, sem chamar o handler', async () => {
    const handle = jest.fn();
    const { sent, deliver } = await setup(handle);
    await deliver('isto não é json');
    expect(handle).not.toHaveBeenCalled();
    expect(sent[0].queue).toBe('t.teste.dlq');
  });
});
