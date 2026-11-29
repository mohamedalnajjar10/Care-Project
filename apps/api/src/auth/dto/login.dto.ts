import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { EGYPT_OR_E164_MOBILE_REGEX } from '../constants/auth.constants';

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  @Matches(EGYPT_OR_E164_MOBILE_REGEX, {
    message: 'Enter a valid Egyptian or international mobile number',
  })
  mobile: string;
}
