import { ApiProperty } from '@nestjs/swagger';
import { CallType } from '@prisma/client';
import { IsEnum } from 'class-validator';

export class StartCallDto {
  @ApiProperty({ enum: CallType })
  @IsEnum(CallType)
  callType: CallType;
}
