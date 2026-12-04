import { ApiProperty } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateSpecialtyDto {
  @ApiProperty({
    example: 'Dentist',
    description: 'Specialty name',
    maxLength: 191,
  })
  @Transform(({ value }: TransformFnParams) =>
    typeof value === 'string' ? value.trim() : (value as unknown),
  )
  @IsNotEmpty({ message: 'Specialty name is required' })
  @IsString()
  @MaxLength(191)
  name: string;

  @ApiProperty({ example: 'https://example.com/icon.png', required: false })
  @IsOptional()
  @IsString()
  iconUrl?: string;
}
