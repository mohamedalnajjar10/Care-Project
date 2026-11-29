import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ALLOWED_ATTACHMENT_MIMES,
  MAX_ATTACHMENT_BYTES,
} from '../../storage/storage.service';

export class ListMessagesQueryDto {
  @ApiPropertyOptional({
    description: 'ISO timestamp cursor from previous page',
  })
  @IsOptional()
  @IsISO8601()
  cursorCreatedAt?: string;

  @ApiPropertyOptional({ description: 'Message UUID tie-breaker cursor' })
  @IsOptional()
  @IsUUID()
  cursorId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class SendMessageDto {
  @ApiProperty({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/)
  clientMessageId: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  attachmentId?: string;
}

export class PresignAttachmentDto {
  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(200)
  fileName: string;

  @ApiProperty({ enum: ALLOWED_ATTACHMENT_MIMES })
  @IsString()
  @IsIn(ALLOWED_ATTACHMENT_MIMES)
  mimeType: string;

  @ApiProperty({ minimum: 1, maximum: MAX_ATTACHMENT_BYTES })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ATTACHMENT_BYTES)
  sizeBytes: number;
}

export class LocalStorageQueryDto {
  @IsString()
  @IsNotEmpty()
  key: string;

  @IsString()
  @IsNotEmpty()
  exp: string;

  @IsString()
  @IsNotEmpty()
  sig: string;
}
