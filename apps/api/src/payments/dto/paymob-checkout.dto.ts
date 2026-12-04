import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class PaymobCheckoutDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  appointmentId: string;
}

export class PaymobCheckoutResponseDto {
  @ApiProperty({ format: 'uri' })
  checkoutUrl: string;
}
