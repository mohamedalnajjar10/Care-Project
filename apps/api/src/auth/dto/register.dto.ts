import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { EGYPT_OR_E164_MOBILE_REGEX } from '../constants/auth.constants';

export class RegisterDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2, { message: 'Full name must be at least 2 characters' })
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
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @MaxLength(254)
  email?: string;
}
