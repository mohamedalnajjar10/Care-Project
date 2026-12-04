import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SettlementStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

export class SettlementsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ minimum: 2024, maximum: 2100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2024)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  @ApiPropertyOptional({ enum: SettlementStatus })
  @IsOptional()
  @IsEnum(SettlementStatus)
  status?: SettlementStatus;
}

export class CloseMonthDto {
  @ApiProperty({ minimum: 2024, maximum: 2100 })
  @Type(() => Number)
  @IsInt()
  @Min(2024)
  @Max(2100)
  year: number;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month: number;
}

export class MarkPaidDto {
  @ApiProperty({ minLength: 3, maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(128)
  payoutReference: string;
}
