import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseService, Queryable, Tx } from '../database/database.service';
import {
  IdempotencyInProgressError,
  IdempotencyKeyRequiredError,
  IdempotencyKeyReusedError,
  InvalidIdempotencyKeyError,
} from './idempotency.errors';

export interface IdempotentResult<T> {
  status: number;
  body: T;
  /** true quando a resposta veio do armazenamento (a operação NÃO foi executada de novo). */
  replayed: boolean;
}

interface KeyRow {
  status: 'IN_PROGRESS' | 'COMPLETED';
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

const KEY_FORMAT = /^[\x21-\x7E]{8,255}$/;

/** Valida o header Idempotency-Key. Retorna undefined quando é opcional e não veio. */
export function parseIdempotencyKey(
  raw: string | undefined,
  required: boolean,
): string | undefined {
  if (raw === undefined || raw === '') {
    if (required) throw new IdempotencyKeyRequiredError();
    return undefined;
  }
  if (!KEY_FORMAT.test(raw)) throw new InvalidIdempotencyKeyError();
  return raw;
}

/** JSON com chaves ordenadas: {a,b} e {b,a} geram o mesmo hash. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashRequest(request: unknown): string {
  return createHash('sha256').update(canonical(request)).digest('hex');
}

/**
 * Idempotência: a mesma requisição (mesma chave) produz o mesmo efeito UMA vez,
 * não importa quantas vezes chegue. Há dois modos, porque há dois tipos de operação:
 *
 * 1. `executeInTransaction`: quando todo o trabalho é no nosso banco (ex.: criar pedido).
 *    A chave e o trabalho são gravados na MESMA transação: ou os dois acontecem, ou nenhum.
 *    Uma requisição duplicada simultânea fica esperando no índice único e, quando a
 *    primeira termina, recebe a resposta gravada.
 *
 * 2. `execute`: quando o trabalho chama um sistema externo (ex.: gateway de pagamento).
 *    Não dá para segurar uma transação aberta durante uma chamada de rede, então é em fases:
 *    reserva a chave (IN_PROGRESS) → executa → grava a resposta (COMPLETED).
 *    Se o processo morrer no meio, a chave fica "presa"; depois de `staleAfterMs` outra
 *    requisição pode assumi-la. Por isso o trabalho em si TAMBÉM precisa ser idempotente.
 *
 * Erros não são gravados: a chave é liberada e o cliente pode tentar de novo.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly db: DatabaseService) {}

  async executeInTransaction<T>(
    scope: string,
    key: string,
    requestHash: string,
    successStatus: number,
    work: (tx: Tx) => Promise<T>,
  ): Promise<IdempotentResult<T>> {
    return this.db.transaction(async (tx) => {
      const claimed = await tx.query(
        `INSERT INTO platform.idempotency_keys (scope, key, request_hash, status)
         VALUES ($1, $2, $3, 'IN_PROGRESS')
         ON CONFLICT (scope, key) DO NOTHING`,
        [scope, key, requestHash],
      );
      if (claimed.rowCount === 0) {
        return this.replay<T>(await this.find(tx, scope, key), key, requestHash);
      }

      const body = await work(tx);
      await this.complete(tx, scope, key, successStatus, body);
      return { status: successStatus, body, replayed: false };
    });
  }

  async execute<T>(
    scope: string,
    key: string,
    requestHash: string,
    successStatus: number,
    work: () => Promise<T>,
    staleAfterMs = 60_000,
  ): Promise<IdempotentResult<T>> {
    // Fase 1: reserva a chave (ou assume uma reserva abandonada há mais de staleAfterMs).
    const claimed = await this.db.query(
      `INSERT INTO platform.idempotency_keys (scope, key, request_hash, status)
       VALUES ($1, $2, $3, 'IN_PROGRESS')
       ON CONFLICT (scope, key) DO UPDATE SET updated_at = now()
        WHERE platform.idempotency_keys.status = 'IN_PROGRESS'
          AND platform.idempotency_keys.request_hash = EXCLUDED.request_hash
          AND platform.idempotency_keys.updated_at < now() - make_interval(secs => $4::double precision / 1000)`,
      [scope, key, requestHash, staleAfterMs],
    );
    if (claimed.rowCount === 0) {
      return this.replay<T>(await this.find(this.db, scope, key), key, requestHash);
    }

    // Fase 2: executa. Se falhar, libera a chave para o cliente poder tentar de novo.
    let body: T;
    try {
      body = await work();
    } catch (err) {
      await this.db.query(
        `DELETE FROM platform.idempotency_keys WHERE scope = $1 AND key = $2 AND status = 'IN_PROGRESS'`,
        [scope, key],
      );
      throw err;
    }

    // Fase 3: grava a resposta.
    await this.complete(this.db, scope, key, successStatus, body);
    return { status: successStatus, body, replayed: false };
  }

  private async find(runner: Queryable, scope: string, key: string): Promise<KeyRow> {
    const { rows } = await runner.query<KeyRow>(
      `SELECT status, request_hash, response_status, response_body
         FROM platform.idempotency_keys WHERE scope = $1 AND key = $2`,
      [scope, key],
    );
    // Linha sumiu entre o INSERT e o SELECT: a requisição original falhou e liberou a chave.
    if (!rows[0]) throw new IdempotencyInProgressError(key);
    return rows[0];
  }

  private replay<T>(row: KeyRow, key: string, requestHash: string): IdempotentResult<T> {
    if (row.request_hash !== requestHash) throw new IdempotencyKeyReusedError(key);
    if (row.status !== 'COMPLETED') throw new IdempotencyInProgressError(key);
    return { status: row.response_status!, body: row.response_body as T, replayed: true };
  }

  private async complete(
    runner: Queryable,
    scope: string,
    key: string,
    status: number,
    body: unknown,
  ): Promise<void> {
    await runner.query(
      `UPDATE platform.idempotency_keys
          SET status = 'COMPLETED', response_status = $3, response_body = $4, updated_at = now()
        WHERE scope = $1 AND key = $2`,
      [scope, key, status, JSON.stringify(body)],
    );
  }
}
