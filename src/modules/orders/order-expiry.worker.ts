import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectConfig } from '../../shared/config/config.module';
import type { Env } from '../../shared/config/env';
import { OrdersService } from './orders.service';

/**
 * Job periódico: cancela pedidos não pagos e devolve o estoque.
 * Sem isso, um cliente que abandona o checkout "prende" o estoque para sempre.
 *
 * Pode rodar em várias instâncias ao mesmo tempo graças ao SKIP LOCKED
 * (ver OrdersService.expireStale).
 */
@Injectable()
export class OrderExpiryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OrderExpiryWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly orders: OrdersService,
    @InjectConfig() private readonly config: Env,
  ) {}

  onApplicationBootstrap(): void {
    const { intervalMs, afterMinutes } = this.config.orderExpiry;
    if (intervalMs === 0) return; // desligado (testes chamam expireStale direto)
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.logger.log(
      `expirando pedidos não pagos após ${afterMinutes} min (a cada ${intervalMs} ms)`,
    );
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return; // nunca sobrepõe execuções na mesma instância
    this.running = true;
    try {
      let expired: string[];
      do {
        expired = await this.orders.expireStale(this.config.orderExpiry.afterMinutes);
        if (expired.length) this.logger.log(`${expired.length} pedido(s) expirado(s)`);
      } while (expired.length > 0);
    } catch (err) {
      this.logger.error(`falha ao expirar pedidos: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
