import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from '../shared/database/database.service';

/** Usado pelo load balancer / ECS para saber se a instância está saudável. */
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async check(): Promise<{ status: 'ok'; db: 'ok' }> {
    await this.db.query('SELECT 1');
    return { status: 'ok', db: 'ok' };
  }
}
