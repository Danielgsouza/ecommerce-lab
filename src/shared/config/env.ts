import { STOCK_STRATEGIES, StockStrategy } from '../../modules/inventory';
import { DEFAULT_DATABASE_URL } from '../database/config';

export interface Env {
  databaseUrl: string;
  dbPoolSize: number;
  port: number;
  stockStrategy: StockStrategy;
  runMigrations: boolean;
}

export class InvalidEnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuração inválida:\n- ${problems.join('\n- ')}`);
    this.name = 'InvalidEnvError';
  }
}

const int = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
};

/**
 * Fail fast: valida TODAS as variáveis no boot e reporta todos os problemas de uma vez.
 * Melhor a aplicação nem subir do que subir e quebrar na primeira requisição
 * (ou pior: rodar com um valor errado sem ninguém perceber).
 */
export function validateEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const problems: string[] = [];

  const databaseUrl = source.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    problems.push('DATABASE_URL deve começar com postgres:// ou postgresql://');
  }

  const dbPoolSize = int(source.DB_POOL_SIZE, 20, 1, 200);
  if (dbPoolSize === undefined) problems.push('DB_POOL_SIZE deve ser um inteiro entre 1 e 200');

  const port = int(source.PORT, 3000, 1, 65535);
  if (port === undefined) problems.push('PORT deve ser um inteiro entre 1 e 65535');

  const stockStrategy = (source.STOCK_STRATEGY ?? 'atomic') as StockStrategy;
  if (!STOCK_STRATEGIES.includes(stockStrategy)) {
    problems.push(`STOCK_STRATEGY deve ser um de: ${STOCK_STRATEGIES.join(', ')}`);
  }

  const rawMigrations = source.RUN_MIGRATIONS ?? 'false';
  if (!['true', 'false'].includes(rawMigrations)) {
    problems.push('RUN_MIGRATIONS deve ser true ou false');
  }

  if (problems.length) throw new InvalidEnvError(problems);
  return {
    databaseUrl,
    dbPoolSize: dbPoolSize!,
    port: port!,
    stockStrategy,
    runMigrations: rawMigrations === 'true',
  };
}
