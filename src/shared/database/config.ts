export const DEFAULT_DATABASE_URL = 'postgres://lab:lab@localhost:55432/ecommerce';

export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
}
