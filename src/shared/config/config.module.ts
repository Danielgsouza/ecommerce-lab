import { Global, Inject, Module } from '@nestjs/common';
import { Env, validateEnv } from './env';

export const APP_CONFIG = Symbol('APP_CONFIG');

/** Injeta a configuração validada: `constructor(@InjectConfig() config: Env)`. */
export const InjectConfig = () => Inject(APP_CONFIG);

/**
 * A configuração é lida e validada UMA vez e injetada onde precisa.
 * Nada de `process.env` espalhado pelo código: fica fácil de testar e de auditar.
 */
@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: (): Env => validateEnv() }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
