import { InvalidEnvError, validateEnv } from './env';

describe('validateEnv', () => {
  it('usa padrões seguros quando nada é informado', () => {
    expect(validateEnv({})).toEqual({
      databaseUrl: expect.stringMatching(/^postgres:\/\//),
      dbPoolSize: 20,
      port: 3000,
      stockStrategy: 'atomic',
      runMigrations: false,
      gateway: {
        url: 'http://localhost:4000',
        webhookSecret: expect.any(String),
        timeoutMs: 2000,
        maxAttempts: 3,
      },
      orderExpiry: { afterMinutes: 15, intervalMs: 30_000 },
      messaging: {
        rabbitmqUrl: 'amqp://lab:lab@localhost:5672',
        prefix: '',
        outboxPollIntervalMs: 200,
        outboxBatchSize: 100,
        consumersEnabled: true,
        maxAttempts: 5,
        retryBaseDelayMs: 500,
      },
    });
  });

  it('lê os valores informados', () => {
    const env = validateEnv({
      DATABASE_URL: 'postgresql://u:p@db:5432/x',
      DB_POOL_SIZE: '5',
      PORT: '8080',
      STOCK_STRATEGY: 'pessimistic',
      RUN_MIGRATIONS: 'true',
    });
    expect(env).toMatchObject({
      port: 8080,
      dbPoolSize: 5,
      stockStrategy: 'pessimistic',
      runMigrations: true,
    });
  });

  it('reporta todos os problemas de uma vez', () => {
    let error: InvalidEnvError | undefined;
    try {
      validateEnv({
        DATABASE_URL: 'mysql://x',
        PORT: 'abc',
        STOCK_STRATEGY: 'yolo',
        RUN_MIGRATIONS: 'sim',
      });
    } catch (e) {
      error = e as InvalidEnvError;
    }
    expect(error).toBeInstanceOf(InvalidEnvError);
    expect(error!.problems).toHaveLength(4);
  });

  it.each(['0', '70000', '3.5', '-1'])('recusa PORT=%s', (PORT) => {
    expect(() => validateEnv({ PORT })).toThrow(InvalidEnvError);
  });

  it('valida as configurações de pagamento e expiração', () => {
    const env = validateEnv({
      GATEWAY_URL: 'https://gateway.exemplo.com/',
      GATEWAY_TIMEOUT_MS: '500',
      ORDER_EXPIRY_INTERVAL_MS: '0',
    });
    expect(env.gateway.url).toBe('https://gateway.exemplo.com'); // barra final removida
    expect(env.gateway.timeoutMs).toBe(500);
    expect(env.orderExpiry.intervalMs).toBe(0);
  });

  it.each([
    ['GATEWAY_URL', 'ftp://x'],
    ['GATEWAY_WEBHOOK_SECRET', 'curto'],
    ['GATEWAY_MAX_ATTEMPTS', '0'],
    ['ORDER_EXPIRY_MINUTES', '0'],
    ['RABBITMQ_URL', 'http://broker'],
    ['CONSUMERS_ENABLED', 'sim'],
  ])('recusa %s=%s', (name, value) => {
    expect(() => validateEnv({ [name]: value })).toThrow(InvalidEnvError);
  });
});
