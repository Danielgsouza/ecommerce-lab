import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class PayOrderDto {
  /** Token do meio de pagamento (no gateway falso: pm_ok, pm_declined, pm_flaky, pm_slow). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  paymentMethod!: string;
}
