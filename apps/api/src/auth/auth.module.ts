import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SmsModule } from '../sms/sms.module';
import { UserModule } from 'src/user/user.module';
import { JwtStrategy } from 'src/common/strategies/jwt.strategy';
import { PrismaModule } from 'src/prisma/prisma.module';
import { ConfigService } from '@nestjs/config';
import { GoogleStrategy } from 'src/common/strategies/google.strategy';

function isGoogleAuthConfigured(config: ConfigService): boolean {
  const clientId = config.get<string>('GOOGLE_CLIENT_ID');
  const clientSecret = config.get<string>('GOOGLE_CLIENT_SECRET');
  const callbackUrl = config.get<string>('GOOGLE_CALLBACK_URL');
  return (
    config.get<string>('GOOGLE_AUTH_ENABLED') === 'true' &&
    Boolean(clientId && !/placeholder/i.test(clientId)) &&
    Boolean(clientSecret && !/placeholder/i.test(clientSecret)) &&
    Boolean(callbackUrl)
  );
}

@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        secret: config.get('JWT_ACCESS_SECRET'),
        signOptions: {
          expiresIn: config.get('ACCESS_TOKEN_EXPIRES_IN', '15m'),
        },
      }),
      inject: [ConfigService],
    }),
    UserModule,
    SmsModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy,
    {
      provide: GoogleStrategy,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        isGoogleAuthConfigured(config) ? new GoogleStrategy(config) : null,
    },
  ],
  exports: [AuthService],
})
export class AuthModule {}
