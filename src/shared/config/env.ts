// Importa só o arquivo-folha com a lista de estratégias. Importar o index do módulo
// carregaria InventoryService → DatabaseService → config: importação circular.
import { STOCK_STRATEGIES, StockStrategy } from '../../modules/inventory/stock-strategies';
import { DEFAULT_DATABASE_URL } from '../database/config';

export interface Env {
  databaseUrl: string;
  dbPoolSize: number;
  port: number;
  stockStrategy: StockStrategy;
  runMigrations: boolean;
  gateway: {
    url: string;
    /** Segredo compartilhado para validar a assinatura dos webhooks. */
    webhookSecret: string;
    /** Tempo máximo de cada chamada ao gateway. */
    timeoutMs: number;
    /** Tentativas totais (1 = sem retry). */
    maxAttempts: number;
  };
  orderExpiry: {
    /** Pedido não pago há mais que isso é cancelado e o estoque volta. */
    afterMinutes: number;
    /** De quanto em quanto tempo o job roda. 0 desliga (usado nos testes). */
    intervalMs: number;
  };
  messaging: {
    rabbitmqUrl: string;
    /** Prefixo de exchange/filas: isola ambientes no mesmo broker (ex.: testes). */
    prefix: string;
    /** Intervalo do relay do outbox. 0 desliga o relay. */
    outboxPollIntervalMs: number;
    outboxBatchSize: number;
    /** Liga os consumidores (notificações, reembolsos) neste processo. */
    consumersEnabled: boolean;
    /** Tentativas por mensagem antes de ir para a DLQ. */
    maxAttempts: number;
    /** Espera da 1ª nova tentativa; dobra a cada falha. */
    retryBaseDelayMs: number;
  };
}

/** Só para desenvolvimento local e testes. Em produção vem de um secret manager. */
export const DEV_WEBHOOK_SECRET = 'whsec_dev_only_nao_use_em_producao';

export class InvalidEnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuração inválida:\n- ${problems.join('\n- ')}`);
    this.name = 'InvalidEnvError';
  }
}

/**
 * Fail fast: valida TODAS as variáveis no boot e reporta todos os problemas de uma vez.
 * Melhor a aplicação nem subir do que subir e quebrar na primeira requisição
 * (ou pior: rodar com um valor errado sem ninguém perceber).
 */
export function validateEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const problems: string[] = [];

  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = source[name];
    const value = raw === undefined || raw === '' ? fallback : Number(raw);
    if (Number.isInteger(value) && value >= min && value <= max) return value;
    problems.push(`${name} deve ser um inteiro entre ${min} e ${max}`);
    return fallback;
  };

  const url = (name: string, fallback: string, protocols: RegExp): string => {
    const value = source[name] ?? fallback;
    if (!protocols.test(value)) problems.push(`${name} tem formato inválido`);
    return value;
  };

  const databaseUrl = url('DATABASE_URL', DEFAULT_DATABASE_URL, /^postgres(ql)?:\/\//);
  const dbPoolSize = int('DB_POOL_SIZE', 20, 1, 200);
  const port = int('PORT', 3000, 1, 65535);

  const stockStrategy = (source.STOCK_STRATEGY ?? 'atomic') as StockStrategy;
  if (!STOCK_STRATEGIES.includes(stockStrategy)) {
    problems.push(`STOCK_STRATEGY deve ser um de: ${STOCK_STRATEGIES.join(', ')}`);
  }

  const rawMigrations = source.RUN_MIGRATIONS ?? 'false';
  if (!['true', 'false'].includes(rawMigrations)) {
    problems.push('RUN_MIGRATIONS deve ser true ou false');
  }

  const gatewayUrl = url('GATEWAY_URL', 'http://localhost:4000', /^https?:\/\//);
  const webhookSecret = source.GATEWAY_WEBHOOK_SECRET ?? DEV_WEBHOOK_SECRET;
  if (webhookSecret.length < 16) {
    problems.push('GATEWAY_WEBHOOK_SECRET deve ter pelo menos 16 caracteres');
  }

  const bool = (name: string, fallback: boolean): boolean => {
    const raw = source[name];
    if (raw === undefined || raw === '') return fallback;
    if (raw === 'true' || raw === 'false') return raw === 'true';
    problems.push(`${name} deve ser true ou false`);
    return fallback;
  };

  const env: Env = {
    databaseUrl,
    dbPoolSize,
    port,
    stockStrategy,
    runMigrations: rawMigrations === 'true',
    gateway: {
      url: gatewayUrl.replace(/\/+$/, ''),
      webhookSecret,
      timeoutMs: int('GATEWAY_TIMEOUT_MS', 2000, 50, 60_000),
      maxAttempts: int('GATEWAY_MAX_ATTEMPTS', 3, 1, 10),
    },
    orderExpiry: {
      afterMinutes: int('ORDER_EXPIRY_MINUTES', 15, 1, 24 * 60),
      intervalMs: int('ORDER_EXPIRY_INTERVAL_MS', 30_000, 0, 3_600_000),
    },
    messaging: {
      rabbitmqUrl: url('RABBITMQ_URL', 'amqp://lab:lab@localhost:5672', /^amqps?:\/\//),
      prefix: source.MESSAGING_PREFIX ?? '',
      outboxPollIntervalMs: int('OUTBOX_POLL_INTERVAL_MS', 200, 0, 60_000),
      outboxBatchSize: int('OUTBOX_BATCH_SIZE', 100, 1, 1000),
      consumersEnabled: bool('CONSUMERS_ENABLED', true),
      maxAttempts: int('CONSUMER_MAX_ATTEMPTS', 5, 1, 20),
      retryBaseDelayMs: int('CONSUMER_RETRY_BASE_DELAY_MS', 500, 10, 600_000),
    },
  };

  if (problems.length) throw new InvalidEnvError(problems);
  return env;
}
