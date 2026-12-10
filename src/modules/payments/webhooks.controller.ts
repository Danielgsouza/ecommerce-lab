import { Controller, Headers, HttpCode, Post, RawBodyRequest, Req } from '@nestjs/common';
import type { Request } from 'express';
import { InjectConfig } from '../../shared/config/config.module';
import type { Env } from '../../shared/config/env';
import { PaymentsService, WebhookOutcome } from './payments.service';
import { InvalidWebhookSignatureError } from './payments.errors';
import { verifyWebhookSignature } from './webhook-signature';

/**
 * Recebe os webhooks do gateway. Regras de ouro:
 * 1. Verificar a assinatura ANTES de qualquer coisa (qualquer um pode chamar esta URL).
 * 2. Responder 2xx rápido para eventos já processados, desconhecidos ou ignorados;
 *    senão o gateway reenvia para sempre.
 * 3. Responder 5xx só quando QUEREMOS que ele tente de novo (ex.: banco fora do ar).
 */
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly payments: PaymentsService,
    @InjectConfig() private readonly config: Env,
  ) {}

  @Post('payment-gateway')
  @HttpCode(200)
  async paymentGateway(
    @Req() req: RawBodyRequest<Request>,
    @Headers('gateway-signature') signature: string | undefined,
  ): Promise<{ received: true; outcome: WebhookOutcome }> {
    if (!req.rawBody) throw new InvalidWebhookSignatureError('corpo bruto indisponível');
    verifyWebhookSignature(this.config.gateway.webhookSecret, req.rawBody, signature);
    const outcome = await this.payments.handleWebhook(req.body);
    return { received: true, outcome };
  }
}
