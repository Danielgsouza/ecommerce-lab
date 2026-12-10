import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  hashRequest,
  IdempotencyService,
  parseIdempotencyKey,
} from '../../shared/idempotency/idempotency.service';
import { respond } from '../../shared/idempotency/respond';
import { CreateOrderDto, CreateOrderQuery } from './dto/create-order.dto';
import { Order, OrdersService } from './orders.service';

@Controller('orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * Idempotency-Key é opcional aqui, mas recomendado: com ela, um retry do cliente
   * (timeout, clique duplo) devolve o MESMO pedido em vez de criar outro.
   */
  @Post()
  async create(
    @Body() dto: CreateOrderDto,
    @Query() query: CreateOrderQuery,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Order> {
    const key = parseIdempotencyKey(rawKey, false);
    if (!key) return this.orders.create(dto.items, query.strategy);

    const result = await this.idempotency.executeInTransaction(
      'POST /orders',
      key,
      hashRequest({ items: dto.items, strategy: query.strategy }),
      201,
      (tx) => this.orders.createInTx(tx, dto.items, query.strategy),
    );
    return respond(res, result);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Order> {
    return this.orders.get(id);
  }
}
