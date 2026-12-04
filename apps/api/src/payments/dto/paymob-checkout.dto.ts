import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';

export class PaymobCheckoutDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  appointmentId: string;
}

export class PaymobCheckoutResponseDto {
  @ApiProperty({ format: 'uri' })
  checkoutUrl: string;
}

export class PaymobVerifyDto {
  @ApiPropertyOptional({
    example: '586987170',
    description: 'Numeric Paymob transaction ID returned on checkout redirect.',
  })
  @IsOptional()
  @Matches(/^\d{1,20}$/)
  transactionId?: string;

  @ApiPropertyOptional({
    example: '668866088',
    description: 'Numeric Paymob order ID returned on checkout redirect.',
  })
  @IsOptional()
  @Matches(/^\d{1,20}$/)
  orderId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Appointment ID owned by the signed-in patient.',
  })
  @IsOptional()
  @IsUUID()
  appointmentId?: string;
}

export type PaymobVerifyStatus =
  | 'confirmed'
  | 'pending'
  | 'failed'
  | 'refund_pending'
  | 'not_found';

export class PaymobVerifyResponseDto {
  @ApiProperty({
    enum: ['confirmed', 'pending', 'failed', 'refund_pending', 'not_found'],
  })
  status: PaymobVerifyStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  appointmentId?: string;
}
