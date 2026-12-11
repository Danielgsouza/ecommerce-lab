import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { InjectConfig } from '../config/config.module';
import type { Env } from '../config/env';

/**
 * Uma transação aberta. Os módulos recebem `Tx` para participar de uma transação
 * iniciada por outro módulo (ex.: Pedidos abre, Estoque participa).
 *
 * Isso só é possível porque, na fase 1, todos os módulos compartilham o mesmo banco.
 * Na fase 4 (microserviços) essa garantia ACID entre módulos deixa de existir
 * e precisa ser substituída por saga + outbox.
 */
export type Tx = PoolClient;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly extraPools: Pool[] = [];
  private readonly connectionString: string;

  constructor(@InjectConfig() config: Env) {
    this.connectionString = config.databaseUrl;
    this.pool = new Pool({ connectionString: config.databaseUrl, max: config.dbPoolSize });
  }

  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, params);
  }

  async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Pool separado para trabalho de fundo (relay do outbox, jobs). Se o trabalho de
   * fundo dividir o pool com as requisições HTTP, sob carga as requisições ocupam
   * todas as conexões e o trabalho de fundo fica parado na fila (pool starvation).
   */
  dedicatedPool(max: number): Queryable {
    const pool = new Pool({ connectionString: this.connectionString, max });
    this.extraPools.push(pool);
    return pool;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.pool, ...this.extraPools].map((p) => p.end()));
  }
}

/** Qualquer coisa que executa SQL: o pool (DatabaseService) ou uma transação (Tx). */
export interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
}
