import 'dotenv/config';
import { Client } from 'pg';
import { runMigrations } from '../src/shared/database/migrator';
import { testDatabaseUrl } from './test-db';

/** Roda uma vez antes de todos os e2e: cria o banco de teste, migra e limpa. */
export default async function globalSetup(): Promise<void> {
  const testUrl = new URL(testDatabaseUrl());
  const dbName = testUrl.pathname.slice(1);

  const admin = new URL(testUrl);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!exists.rowCount) await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  } finally {
    await client.end();
  }

  await runMigrations(testUrl.toString());

  const db = new Client({ connectionString: testUrl.toString() });
  await db.connect();
  try {
    await db.query(
      `TRUNCATE notifications.messages, platform.outbox, platform.processed_events,
               payments.webhook_events, payments.payments, platform.idempotency_keys,
               orders.order_items, orders.orders, inventory.products`,
    );
  } finally {
    await db.end();
  }
}
