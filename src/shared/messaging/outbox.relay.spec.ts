import type { Env } from '../config/env';
import type { DatabaseService } from '../database/database.service';
import type { MessagingConnection } from './messaging.connection';
import { OutboxRelay } from './outbox.relay';

const config = { messaging: { outboxPollIntervalMs: 0, outboxBatchSize: 2 } } as Env;
const row = (id: string, seconds: number) => ({
  id,
  event_type: 'order.paid',
  aggregate_id: 'o-' + id,
  payload: { orderId: 'o-' + id },
  occurred_at: new Date(2026, 0, 1, 0, 0, seconds),
});

function setup(batches: ReturnType<typeof row>[][], publish: (id: string) => Promise<void>) {
  const updates: { sql: string; params: unknown[] }[] = [];
  const db = {
    query: jest.fn((sql: string, params: unknown[]) => {
      if (sql.includes('RETURNING id, event_type'))
        return Promise.resolve({ rows: batches.shift() ?? [] });
      updates.push({ sql, params });
      return Promise.resolve({ rows: [] });
    }),
  };
  const database = { dedicatedPool: () => db } as unknown as DatabaseService;
  const published: string[] = [];
  const connection = {
    connected: true,
    publish: jest.fn((e: { id: string }) => publish(e.id).then(() => void published.push(e.id))),
  } as unknown as MessagingConnection;
  return { relay: new OutboxRelay(database, connection, config), updates, published, connection };
}

describe('OutboxRelay', () => {
  it('publica em ordem de ocorrência e marca como publicado', async () => {
    const { relay, updates, published } = setup([[row('b', 2), row('a', 1)]], () =>
      Promise.resolve(),
    );
    expect(await relay.publishBatch()).toBe(2);
    expect(published).toEqual(['a', 'b']);
    expect(updates[0].sql).toContain('published_at = now()');
    expect(updates[0].params[0]).toEqual(['a', 'b']);
  });

  it('falha de publicação: não marca como publicado e registra o erro', async () => {
    const { relay, updates } = setup([[row('a', 1), row('b', 2)]], (id) =>
      id === 'b' ? Promise.reject(new Error('broker caiu')) : Promise.resolve(),
    );
    expect(await relay.publishBatch()).toBe(1);
    expect(updates.find((u) => u.sql.includes('published_at'))!.params[0]).toEqual(['a']);
    const failed = updates.find((u) => u.sql.includes('last_error = $2'))!;
    expect(failed.params.slice(0, 2)).toEqual(['b', 'broker caiu']);
  });

  it('drain continua enquanto os lotes vêm cheios', async () => {
    const { relay } = setup([[row('a', 1), row('b', 2)], [row('c', 3)]], () => Promise.resolve());
    expect(await relay.drain()).toBe(3);
  });

  it('sem conexão com o broker, não reserva nada', async () => {
    const { relay, connection } = setup([[row('a', 1)]], () => Promise.resolve());
    (connection as { connected: boolean }).connected = false;
    expect(await relay.drain()).toBe(0);
    expect(connection.publish).not.toHaveBeenCalled();
  });
});
