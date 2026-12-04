import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : (value as unknown);
}

export class CreateDoctorProfileDto {
  @ApiProperty({ example: 'uuid-of-specialty' })
  @IsNotEmpty()
  @IsUUID()
  specialtyId: string;

  @ApiProperty({ example: 'El-Nasr Hospital', maxLength: 255 })
  @Transform(trimText)
  @IsNotEmpty()
  @IsString()
  @MaxLength(255)
  hospitalName: string;

  @ApiProperty({ example: '9:30am - 8:00pm', maxLength: 100 })
  @Transform(trimText)
  @IsNotEmpty()
  @IsString()
  @MaxLength(100)
  workingHours: string;

  @ApiPropertyOptional({ example: 10, description: 'Years of experience' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  experience?: number;

  @ApiProperty({ example: 150, description: 'Consultation fee in EGP' })
  @IsNotEmpty()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99_999_999.99)
  consultationFee: number;

  @ApiPropertyOptional({ example: 'About the doctor...', maxLength: 10_000 })
  @Transform(trimText)
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(10_000)
  about?: string;
}

export class UpdateDoctorProfileDto extends PartialType(
  CreateDoctorProfileDto,
  {
    skipNullProperties: false,
  },
) {}

export class OwnDoctorProfileDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  specialtyId: string;

  @ApiProperty()
  hospitalName: string;

  @ApiProperty()
  workingHours: string;

  @ApiProperty({ type: 'integer' })
  experience: number;

  @ApiProperty({ example: '150.00', description: 'Consultation fee in EGP' })
  consultationFee: string;

  @ApiProperty({ type: String, nullable: true })
  about: string | null;
}
