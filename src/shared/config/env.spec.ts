import { InvalidEnvError, validateEnv } from './env';

describe('validateEnv', () => {
  it('usa padrões seguros quando nada é informado', () => {
    expect(validateEnv({})).toEqual({
      databaseUrl: expect.stringMatching(/^postgres:\/\//),
      dbPoolSize: 20,
      port: 3000,
      stockStrategy: 'atomic',
      runMigrations: false,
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
});
