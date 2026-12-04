import { ApiPropertyOptional } from '@nestjs/swagger';
import { AppointmentStatus } from '@prisma/client';
import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from 'src/common/dto/pagination-query.dto';

export enum AppointmentPeriod {
  TODAY = 'today',
  UPCOMING = 'upcoming',
  PAST = 'past',
}

export enum AppointmentView {
  ACTIVE = 'active',
  COMPLETED = 'completed',
  HISTORY = 'history',
}

export class AppointmentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Filter by appointment ID within the caller’s permitted scope.',
  })
  @IsOptional()
  @IsUUID()
  appointmentId?: string;

  @ApiPropertyOptional({ enum: AppointmentStatus })
  @IsOptional()
  @IsEnum(AppointmentStatus)
  status?: AppointmentStatus;

  @ApiPropertyOptional({ enum: AppointmentPeriod })
  @IsOptional()
  @IsEnum(AppointmentPeriod)
  period?: AppointmentPeriod;

  @ApiPropertyOptional({
    enum: AppointmentView,
    description:
      'Grouped lifecycle tab filter: active (confirmed/rescheduled then active pending), completed, or history (cancelled/expired).',
  })
  @IsOptional()
  @IsEnum(AppointmentView)
  view?: AppointmentView;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description:
      'Inclusive calendar date in the clinic timezone for doctors, and Africa/Cairo for administrators and patients.',
  })
  @IsOptional()
  @Matches(/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Inclusive calendar date using the same timezone as from.',
  })
  @IsOptional()
  @Matches(/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  to?: string;
}

export class AdminAppointmentQueryDto extends AppointmentQueryDto {
  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Search by doctor name.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  doctor?: string;
}
