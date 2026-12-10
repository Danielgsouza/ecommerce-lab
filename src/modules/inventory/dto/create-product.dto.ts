import { IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

export class CreateProductDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsInt()
  @Min(0)
  priceCents!: number;

  @IsInt()
  @Min(0)
  @Max(1_000_000)
  stock!: number;
}
