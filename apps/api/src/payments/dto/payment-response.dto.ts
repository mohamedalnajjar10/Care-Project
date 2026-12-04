import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentMethod, PaymentStatus } from '@prisma/client';

export class PaymentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  appointmentId: string;

  @ApiProperty({ example: '150.00' })
  amount: string;

  @ApiProperty({ example: 'EGP' })
  currency: string;

  @ApiProperty({ enum: PaymentMethod })
  paymentMethod: PaymentMethod;

  @ApiProperty({ enum: PaymentStatus })
  status: PaymentStatus;

  @ApiProperty({ type: Date })
  createdAt: Date;

  @ApiProperty({ type: Date, nullable: true })
  completedAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  refundedAt: Date | null;

  @ApiProperty({ type: String, nullable: true, example: '105.00' })
  refundAmount: string | null;
}

export class CheckoutResponseDto extends PaymentResponseDto {
  @ApiPropertyOptional({
    description: 'Sandbox client secret for the booking owner',
  })
  clientSecret?: string;
}
