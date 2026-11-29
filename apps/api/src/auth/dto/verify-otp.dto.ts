import { OtpPurpose } from '@prisma/client';
import { IsEnum, IsString, Length, Matches, MaxLength } from 'class-validator';
import {
  AUTH_CONSTANTS,
  EGYPT_OR_E164_MOBILE_REGEX,
} from '../constants/auth.constants';

export class VerifyOtpDto {
  @IsString()
  @MaxLength(20)
  @Matches(EGYPT_OR_E164_MOBILE_REGEX, {
    message: 'mobile must be a valid phone number',
  })
  mobile: string;

  @IsString()
  @Length(AUTH_CONSTANTS.OTP_LENGTH, AUTH_CONSTANTS.OTP_LENGTH)
  code: string;

  @IsEnum(OtpPurpose)
  purpose: OtpPurpose;
}
