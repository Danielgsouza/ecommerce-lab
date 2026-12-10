import { databaseUrl } from '../src/shared/database/config';

/**
 * Os testes e2e usam um banco SEPARADO do de desenvolvimento (<nome>_test).
 * Assim rodar os testes nunca apaga ou suja os dados com que você está brincando.
 */
export function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const url = new URL(databaseUrl());
  url.pathname = `${url.pathname.replace(/^\//, '')}_test`;
  return url.toString();
}
