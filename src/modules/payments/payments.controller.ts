import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  hashRequest,
  IdempotencyService,
  parseIdempotencyKey,
} from '../../shared/idempotency/idempotency.service';
import { respond } from '../../shared/idempotency/respond';
import { PayOrderDto } from './dto/pay-order.dto';
import { Payment, PaymentsService } from './payments.service';

@Controller()
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * Idempotency-Key é OBRIGATÓRIA: cobrar duas vezes é o pior bug possível num e-commerce.
   * Responde 202 Accepted: o pagamento foi aceito para processamento, mas o resultado
   * chega depois (via webhook). O cliente acompanha em GET /payments/:id.
   */
  @Post('orders/:orderId/payments')
  async pay(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: PayOrderDto,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Payment> {
    const key = parseIdempotencyKey(rawKey, true)!;
    const result = await this.idempotency.execute(
      'POST /orders/:orderId/payments',
      key,
      hashRequest({ orderId, paymentMethod: dto.paymentMethod }),
      202,
      () => this.payments.pay(orderId, dto.paymentMethod),
    );
    return respond(res, result);
  }

  @Get('payments/:id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Payment> {
    return this.payments.get(id);
  }
}
