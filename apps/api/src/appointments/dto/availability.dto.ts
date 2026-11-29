import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class PublishSlotsDto {
  @ApiProperty({ type: [String], example: ['2026-12-29T09:00:00Z'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsDateString({ strict: true }, { each: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/, { each: true })
  starts!: string[];
}

export class ScheduleSettingsDto {
  @ApiProperty({ example: 'Africa/Cairo' })
  @IsString()
  @MaxLength(64)
  clinicTimezone!: string;

  @ApiProperty({ minimum: 0, maximum: 10080 })
  @IsInt()
  @Min(0)
  @Max(10080)
  bookingLeadTimeMinutes!: number;
}

export class CancelAppointmentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string;
}

export class RescheduleAppointmentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  slotId!: string;
}
