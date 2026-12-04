import {
  type ExecutionContext,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  constructor(@Optional() private readonly config?: ConfigService) {
    super();
  }

  override canActivate(context: ExecutionContext) {
    const clientId = this.config?.get<string>('GOOGLE_CLIENT_ID');
    const clientSecret = this.config?.get<string>('GOOGLE_CLIENT_SECRET');
    if (
      this.config?.get<string>('GOOGLE_AUTH_ENABLED') !== 'true' ||
      !clientId ||
      /placeholder/i.test(clientId) ||
      !clientSecret ||
      /placeholder/i.test(clientSecret)
    ) {
      throw new NotFoundException('Google sign-in is disabled.');
    }
    return super.canActivate(context);
  }
}
