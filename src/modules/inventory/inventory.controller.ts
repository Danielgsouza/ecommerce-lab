import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CreateProductDto } from './dto/create-product.dto';
import { InventoryService, Product } from './inventory.service';

@Controller('products')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Post()
  create(@Body() dto: CreateProductDto): Promise<Product> {
    return this.inventory.createProduct(dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Product> {
    return this.inventory.getProduct(id);
  }
}
