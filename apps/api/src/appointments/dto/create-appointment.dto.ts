import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreateAppointmentDto {
  @ApiProperty({ format: 'uuid', required: false })
  @IsOptional()
  @IsUUID()
  slotId?: string;

  @ApiProperty({ example: 'uuid-of-doctor-profile', required: false })
  @IsOptional()
  @IsUUID()
  doctorProfileId?: string;

  @ApiProperty({ example: '2024-01-20T10:00:00Z', required: false })
  @IsOptional()
  @IsDateString()
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  appointmentDate?: string;

  @ApiProperty({ example: 'I have a headache', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
