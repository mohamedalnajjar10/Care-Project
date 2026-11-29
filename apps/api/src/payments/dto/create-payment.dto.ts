import { ApiProperty } from '@nestjs/swagger';
import { PaymentMethod } from '@prisma/client';
import { Equals, IsUUID } from 'class-validator';

export class CreatePaymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  appointmentId: string;

  @ApiProperty({
    enum: [PaymentMethod.VISA_CARD],
    description: 'Sandbox card checkout',
  })
  @Equals(PaymentMethod.VISA_CARD)
  paymentMethod: typeof PaymentMethod.VISA_CARD;
}
