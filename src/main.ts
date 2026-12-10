import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { validateEnv } from './shared/config/env';
import { runMigrations } from './shared/database/migrator';

const logger = new Logger('Bootstrap');

async function bootstrap() {
  const env = validateEnv();
  if (env.runMigrations) {
    await runMigrations(env.databaseUrl, (m) => logger.log(m));
  }
  const app = configureApp(await NestFactory.create(AppModule, { rawBody: true }));
  await app.listen(env.port);
  logger.log(`API ouvindo em http://localhost:${env.port}`);
}

bootstrap().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
