import { UserRole } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { EGYPT_OR_E164_MOBILE_REGEX } from '../../auth/constants/auth.constants';

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(100)
  @Matches(/^[\p{L}\s'.-]+$/u, {
    message: 'Full name can only contain letters and spaces',
  })
  fullName: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  @Matches(EGYPT_OR_E164_MOBILE_REGEX, {
    message: 'Enter a valid Egyptian or international mobile number',
  })
  mobile: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;
}
