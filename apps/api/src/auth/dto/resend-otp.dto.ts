import { OtpPurpose } from '@prisma/client';
import { IsEnum, IsString, Matches, MaxLength } from 'class-validator';
import { EGYPT_OR_E164_MOBILE_REGEX } from '../constants/auth.constants';

export class ResendOtpDto {
  @IsString()
  @MaxLength(20)
  @Matches(EGYPT_OR_E164_MOBILE_REGEX, {
    message: 'mobile must be a valid phone number',
  })
  mobile: string;

  @IsEnum(OtpPurpose)
  purpose: OtpPurpose;
}
