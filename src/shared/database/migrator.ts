import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { databaseUrl } from './config';

// Funciona tanto a partir de src/ (tsx, jest) quanto de dist/ (produção): ambos ficam
// três níveis abaixo da raiz do projeto.
const MIGRATIONS_DIR = resolve(__dirname, '..', '..', '..', 'db', 'migrations');

/**
 * Migrator mínimo e explícito: aplica, em ordem, os arquivos .sql ainda não aplicados.
 * Um advisory lock impede que duas instâncias rodem migrations ao mesmo tempo
 * (ex.: várias tasks do ECS subindo juntas).
 */
export async function runMigrations(
  url = databaseUrl(),
  log: (msg: string) => void = () => undefined,
): Promise<string[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(727272)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const done = new Set(
      (await client.query<{ name: string }>('SELECT name FROM public.schema_migrations')).rows.map(
        (r) => r.name,
      ),
    );
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();

    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO public.schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} falhou: ${(err as Error).message}`);
      }
      applied.push(file);
      log(`migration aplicada: ${file}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727272)').catch(() => undefined);
    await client.end();
  }
  return applied;
}
