import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { STOCK_STRATEGIES, StockStrategy } from '../../inventory';

export class OrderItemDto {
  @IsUUID()
  productId!: string;

  @IsInt()
  @Min(1)
  @Max(100)
  quantity!: number;
}

export class CreateOrderDto {
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  items!: OrderItemDto[];
}

/** Só existe para o laboratório: escolher a estratégia de estoque por requisição. */
export class CreateOrderQuery {
  @IsOptional()
  @IsIn(STOCK_STRATEGIES)
  strategy?: StockStrategy;
}
