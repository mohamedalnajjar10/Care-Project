import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OtpPurpose, Prisma, User } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { UsersService } from 'src/user/user.service';
import { GoogleProfile } from '../common/interfaces/google-profile.interface';
import { JwtPayload } from '../common/interfaces/jwt-payload.interface';
import { SmsService } from '../sms/sms.service';
import { AuthResponse, AuthTokens } from './auth.types';
import {
  AUTH_CONSTANTS,
  AUTH_ERROR_MESSAGES,
} from './constants/auth.constants';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';

class TooManyRequestsException extends HttpException {
  constructor(message?: string) {
    super(
      message || AUTH_ERROR_MESSAGES.TOO_MANY_ATTEMPTS,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly smsService: SmsService,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
  ) {}

  private normalizeMobile(mobile: string): string {
    const compact = mobile.replace(/[\s().-]/g, '');
    const egyptian = /^(?:\+?20|0)?(1[0125]\d{8})$/.exec(compact);
    if (egyptian) return '+20' + egyptian[1];
    // Existing development accounts use reserved international example numbers.
    if (
      this.configService.get('NODE_ENV') !== 'production' &&
      /^\+[1-9]\d{7,14}$/.test(compact)
    ) {
      return compact;
    }
    throw new BadRequestException('Enter a valid Egyptian mobile number.');
  }

  private generateOtpCode(length: number): string {
    return String(randomInt(10 ** (length - 1), 10 ** length));
  }

  private hashValue(value: string): Promise<string> {
    return bcrypt.hash(value, AUTH_CONSTANTS.BCRYPT_ROUNDS);
  }

  private compareValue(value: string, hash: string): Promise<boolean> {
    return bcrypt.compare(value, hash);
  }

  private getOtpExpiresAt(): Date {
    const seconds = Number(
      this.configService.get(
        'OTP_EXPIRES_SECONDS',
        AUTH_CONSTANTS.OTP_EXPIRY_SECONDS,
      ),
    );
    return new Date(Date.now() + seconds * 1000);
  }

  private getOtpResendAllowedAt(): Date {
    const seconds = Number(
      this.configService.get(
        'OTP_RESEND_SECONDS',
        AUTH_CONSTANTS.OTP_RESEND_LOCK_SECONDS,
      ),
    );
    return new Date(Date.now() + seconds * 1000);
  }

  private async checkAttempts(mobile: string, purpose: OtpPurpose) {
    const attempt = await this.prisma.otpAttempt.findUnique({
      where: {
        mobile_purpose: {
          mobile,
          purpose,
        },
      },
    });

    if (attempt?.blockedUntil && attempt.blockedUntil > new Date()) {
      throw new TooManyRequestsException(
        `Too many invalid OTP attempts. Try again after ${attempt.blockedUntil.toISOString()}`,
      );
    }
  }

  private async incrementAttempts(mobile: string, purpose: OtpPurpose) {
    const maxAttempts = Number(
      this.configService.get(
        'OTP_MAX_ATTEMPTS',
        AUTH_CONSTANTS.MAX_OTP_ATTEMPTS,
      ),
    );
    const blockSeconds = Number(
      this.configService.get(
        'OTP_BLOCK_SECONDS',
        AUTH_CONSTANTS.OTP_BLOCK_SECONDS,
      ),
    );
    const now = new Date();
    const blockDate = new Date(now.getTime() + blockSeconds * 1000);

    const blockedUntil = await this.prisma.$transaction(async (tx) => {
      const resetExpired = await tx.otpAttempt.updateMany({
        where: {
          mobile,
          purpose,
          blockedUntil: { lte: now },
        },
        data: {
          attempts: 1,
          blockedUntil: maxAttempts <= 1 ? blockDate : null,
        },
      });

      if (resetExpired.count > 0) {
        return maxAttempts <= 1 ? blockDate : null;
      }

      const record = await tx.otpAttempt.upsert({
        where: {
          mobile_purpose: {
            mobile,
            purpose,
          },
        },
        create: {
          mobile,
          purpose,
          attempts: 1,
          blockedUntil: maxAttempts <= 1 ? blockDate : null,
        },
        update: {
          attempts: { increment: 1 },
        },
      });

      if (record.attempts >= maxAttempts) {
        const nextBlock =
          record.blockedUntil && record.blockedUntil > now
            ? record.blockedUntil
            : blockDate;
        await tx.otpAttempt.update({
          where: { id: record.id },
          data: { blockedUntil: nextBlock },
        });
        return nextBlock;
      }

      return null;
    });

    if (blockedUntil) {
      throw new TooManyRequestsException(
        `Too many invalid OTP attempts. Try again after ${blockedUntil.toISOString()}`,
      );
    }
  }

  private async createAndSendOtp(
    mobile: string,
    purpose: OtpPurpose,
    userId?: string,
  ) {
    await this.checkAttempts(mobile, purpose);
    const code = this.generateOtpCode(AUTH_CONSTANTS.OTP_LENGTH);
    const hashedCode = await this.hashValue(code);
    const now = new Date();

    await this.prisma.$transaction(
      async (tx) => {
        const attempt = await tx.otpAttempt.upsert({
          where: { mobile_purpose: { mobile, purpose } },
          create: { mobile, purpose },
          update: { updatedAt: now },
        });
        if (attempt?.blockedUntil && attempt.blockedUntil > now) {
          throw new TooManyRequestsException();
        }
        const latestOtp = await tx.otpCode.findFirst({
          where: { mobile, purpose, consumedAt: null },
          orderBy: { createdAt: 'desc' },
          select: { resendAllowedAt: true },
        });
        if (latestOtp?.resendAllowedAt && latestOtp.resendAllowedAt > now) {
          throw new TooManyRequestsException(
            `Resend allowed after ${latestOtp.resendAllowedAt.toISOString()}`,
          );
        }
        await tx.otpCode.updateMany({
          where: { mobile, purpose, consumedAt: null },
          data: { consumedAt: now },
        });
        await tx.otpCode.create({
          data: {
            mobile,
            purpose,
            hashedCode,
            userId,
            expiresAt: this.getOtpExpiresAt(),
            resendAllowedAt: this.getOtpResendAllowedAt(),
          },
        });
      },
      {
        timeout: 8_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );

    if (purpose === OtpPurpose.SIGN_UP) {
      await this.smsService.sendOtp(mobile, code);
    } else if (userId) {
      setImmediate(() => {
        void Promise.resolve()
          .then(() => this.smsService.sendOtp(mobile, code))
          .catch(() => {
            this.logger.warn('Sign-in code delivery failed.');
          });
      });
    }

    return {
      message:
        purpose === OtpPurpose.SIGN_IN
          ? 'If this number is eligible, you will receive a verification code.'
          : 'OTP sent successfully',
      mobile,
      purpose,
      expiresInSeconds: Number(
        this.configService.get(
          'OTP_EXPIRES_SECONDS',
          AUTH_CONSTANTS.OTP_EXPIRY_SECONDS,
        ),
      ),
      resendInSeconds: Number(
        this.configService.get(
          'OTP_RESEND_SECONDS',
          AUTH_CONSTANTS.OTP_RESEND_LOCK_SECONDS,
        ),
      ),
    };
  }

  async signUp(dto: RegisterDto) {
    const mobile = this.normalizeMobile(dto.mobile);
    const email = dto.email?.trim().toLowerCase() || null;
    const fullName = dto.fullName.trim();

    const existingUserByMobile = await this.usersService.findByMobile(mobile);
    if (existingUserByMobile) {
      throw new BadRequestException(
        AUTH_ERROR_MESSAGES.MOBILE_ALREADY_REGISTERED,
      );
    }

    if (email) {
      const existingByEmail = await this.prisma.user.findUnique({
        where: { email },
      });

      if (existingByEmail) {
        throw new BadRequestException(
          AUTH_ERROR_MESSAGES.EMAIL_ALREADY_REGISTERED,
        );
      }

      const existingPendingByEmail =
        await this.prisma.pendingRegistration.findUnique({
          where: { email },
        });

      if (existingPendingByEmail && existingPendingByEmail.mobile !== mobile) {
        throw new BadRequestException(
          'Email already used in pending registration',
        );
      }
    }

    await this.prisma.pendingRegistration.upsert({
      where: { mobile },
      create: {
        fullName,
        mobile,
        email,
      },
      update: {
        fullName,
        email,
      },
    });

    return this.createAndSendOtp(mobile, OtpPurpose.SIGN_UP);
  }

  async signIn(dto: LoginDto) {
    const mobile = this.normalizeMobile(dto.mobile);
    const user = await this.usersService.findByMobile(mobile);
    return this.createAndSendOtp(
      mobile,
      OtpPurpose.SIGN_IN,
      user?.isActive ? user.id : undefined,
    );
  }

  async resendOtp(dto: ResendOtpDto) {
    const mobile = this.normalizeMobile(dto.mobile);

    if (dto.purpose === OtpPurpose.SIGN_UP) {
      const pending = await this.prisma.pendingRegistration.findUnique({
        where: { mobile },
      });

      if (!pending) {
        throw new BadRequestException('No pending sign-up found');
      }

      return this.createAndSendOtp(mobile, OtpPurpose.SIGN_UP);
    }

    return this.signIn({ mobile });
  }

  async verifyOtp(dto: VerifyOtpDto): Promise<AuthResponse> {
    const mobile = this.normalizeMobile(dto.mobile);

    await this.checkAttempts(mobile, dto.purpose);

    const otp = await this.prisma.otpCode.findFirst({
      where: {
        mobile,
        purpose: dto.purpose,
        consumedAt: null,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    const valid = otp && (await this.compareValue(dto.code, otp.hashedCode));
    if (
      !otp ||
      !valid ||
      otp.expiresAt <= new Date() ||
      (dto.purpose === OtpPurpose.SIGN_IN && !otp.userId)
    ) {
      await this.incrementAttempts(mobile, dto.purpose);
      throw new BadRequestException(
        'The verification code is invalid or has expired.',
      );
    }
    if (dto.purpose === OtpPurpose.SIGN_UP)
      return this.verifySignUpOtpTransactional(mobile, otp.id);
    return this.verifySignInOtpTransactional(mobile, otp.id, otp.userId);
  }

  private async verifySignUpOtpTransactional(
    mobile: string,
    otpId: string,
  ): Promise<AuthResponse> {
    return this.prisma.$transaction(async (tx) => {
      const pending = await tx.pendingRegistration.findUnique({
        where: { mobile },
      });

      if (!pending) {
        throw new BadRequestException('Pending registration not found');
      }

      const existingUser = await tx.user.findUnique({
        where: { mobile },
      });

      if (existingUser) {
        throw new BadRequestException(
          AUTH_ERROR_MESSAGES.MOBILE_ALREADY_REGISTERED,
        );
      }

      if (pending.email) {
        const existingEmail = await tx.user.findUnique({
          where: { email: pending.email },
        });

        if (existingEmail) {
          throw new BadRequestException(
            AUTH_ERROR_MESSAGES.EMAIL_ALREADY_REGISTERED,
          );
        }
      }

      const user = await tx.user.create({
        data: {
          fullName: pending.fullName,
          mobile: pending.mobile,
          email: pending.email,
          isVerified: true,
          lastLoginAt: new Date(),
        },
      });

      await this.consumeOtp(tx, otpId);
      await this.resetAttemptsInTx(tx, mobile, OtpPurpose.SIGN_UP);

      const tokens = await this.generateTokens(user);
      await this.storeRefreshToken(user.id, tokens.refreshToken, tx);

      await tx.pendingRegistration.delete({
        where: { mobile },
      });

      return {
        user: this.sanitizeUser(user),
        tokens,
      };
    });
  }

  private async verifySignInOtpTransactional(
    mobile: string,
    otpId: string,
    userId: string | null,
  ): Promise<AuthResponse> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { mobile } });
      if (!user?.isActive || user.id !== userId) {
        throw new BadRequestException(
          'The verification code is invalid or has expired.',
        );
      }

      await this.consumeOtp(tx, otpId);
      await this.resetAttemptsInTx(tx, mobile, OtpPurpose.SIGN_IN);

      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: {
          lastLoginAt: new Date(),
          isVerified: true,
        },
      });

      const tokens = await this.generateTokens(updatedUser);
      await this.storeRefreshToken(updatedUser.id, tokens.refreshToken, tx);

      return {
        user: this.sanitizeUser(updatedUser),
        tokens,
      };
    });
  }

  private async resetAttemptsInTx(
    tx: Prisma.TransactionClient,
    mobile: string,
    purpose: OtpPurpose,
  ) {
    await tx.otpAttempt.upsert({
      where: {
        mobile_purpose: {
          mobile,
          purpose,
        },
      },
      create: {
        mobile,
        purpose,
        attempts: 0,
        blockedUntil: null,
      },
      update: {
        attempts: 0,
        blockedUntil: null,
      },
    });
  }

  private async consumeOtp(tx: Prisma.TransactionClient, otpId: string) {
    const now = new Date();
    const result = await tx.otpCode.updateMany({
      where: { id: otpId, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (result.count !== 1) {
      throw new BadRequestException(AUTH_ERROR_MESSAGES.NO_OTP_FOUND);
    }
  }

  async refreshToken(refreshToken: string): Promise<AuthResponse> {
    const stored = await this.prisma.refreshToken.findUnique({
      where: {
        tokenHash: createHash('sha256').update(refreshToken).digest('hex'),
      },
      include: { user: true },
    });

    if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = stored.user;

    if (!user.isActive) {
      throw new UnauthorizedException(AUTH_ERROR_MESSAGES.ACCOUNT_DEACTIVATED);
    }

    const tokens = await this.generateTokens(user);

    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const revoked = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (revoked.count !== 1) {
        throw new UnauthorizedException('Invalid refresh token');
      }
      await this.storeRefreshToken(user.id, tokens.refreshToken, tx);
    });

    return {
      user: this.sanitizeUser(user),
      tokens,
    };
  }

  async logout(refreshToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: {
        tokenHash: createHash('sha256').update(refreshToken).digest('hex'),
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return { message: 'Logged out successfully' };
  }

  async authenticateWithGoogle(profile: GoogleProfile): Promise<AuthResponse> {
    const trustedEmail =
      profile.email && profile.emailVerified !== false
        ? profile.email
        : undefined;
    const existingUser = await this.findUserByGoogleIdOrEmail(
      profile.googleId,
      trustedEmail,
    );

    if (!existingUser) {
      const newUser = await this.createGoogleUser({
        ...profile,
        email: trustedEmail ?? null,
      });
      return this.buildAuthResponse(newUser);
    }

    this.ensureUserIsActive(existingUser);

    const updatedUser = await this.updateGoogleLoginData(existingUser, profile);
    return this.buildAuthResponse(updatedUser);
  }

  async linkGoogleToExistingUser(
    user: User,
    googleId: string,
    avatar?: string,
  ): Promise<AuthResponse> {
    this.ensureUserIsActive(user);

    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        googleId,
        ...(avatar ? { avatar } : {}),
        isVerified: true,
        lastLoginAt: new Date(),
      },
    });

    return this.buildAuthResponse(updatedUser);
  }

  private async findUserByGoogleIdOrEmail(
    googleId: string,
    email?: string,
  ): Promise<User | null> {
    return this.prisma.user.findFirst({
      where: {
        OR: [{ googleId }, ...(email ? [{ email }] : [])],
      },
    });
  }

  private ensureUserIsActive(user: User): void {
    if (!user.isActive) {
      throw new ForbiddenException('Account is inactive');
    }
  }

  private async updateGoogleLoginData(
    user: User,
    profile: GoogleProfile,
  ): Promise<User> {
    return this.prisma.user.update({
      where: { id: user.id },
      data: {
        googleId: profile.googleId,
        avatar: profile.avatar ?? user.avatar,
        isVerified: true,
        lastLoginAt: new Date(),
      },
    });
  }

  private async createGoogleUser(profile: GoogleProfile): Promise<User> {
    return this.prisma.user.create({
      data: {
        fullName: profile.fullName,
        email: profile.email,
        googleId: profile.googleId,
        avatar: profile.avatar,
        isVerified: true,
        isActive: true,
        lastLoginAt: new Date(),
      },
    });
  }

  private async buildAuthResponse(user: User): Promise<AuthResponse> {
    const tokens = await this.generateTokens(user);
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    return {
      user: this.sanitizeUser(user),
      tokens,
    };
  }

  async me(userId: string) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException(AUTH_ERROR_MESSAGES.USER_NOT_FOUND);
    }

    return this.sanitizeUser(user);
  }

  private sanitizeUser(user: Omit<User, 'googleId'>) {
    return {
      id: user.id,
      fullName: user.fullName,
      mobile: user.mobile,
      email: user.email,
      isVerified: user.isVerified,
      isActive: user.isActive,
      role: user.role,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  private async generateTokens(user: User): Promise<AuthTokens> {
    const payload: JwtPayload = {
      sub: user.id,
      mobile: user.mobile,
      role: user.role,
    };

    const accessExpiresIn = this.configService.get<string>(
      'ACCESS_TOKEN_EXPIRES_IN',
      '15m',
    ) as JwtSignOptions['expiresIn'];

    const refreshExpiresIn = this.configService.get<string>(
      'REFRESH_TOKEN_EXPIRES_IN',
      '30d',
    ) as JwtSignOptions['expiresIn'];

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
      expiresIn: accessExpiresIn,
    });

    const refreshToken = await this.jwtService.signAsync(
      { sub: user.id },
      {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
        expiresIn: refreshExpiresIn,
        jwtid: randomUUID(),
      },
    );

    return {
      accessToken,
      refreshToken,
    };
  }

  private async storeRefreshToken(
    userId: string,
    token: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const decoded = this.jwtService.decode<{ exp?: number } | null>(token);

    if (!decoded?.exp) {
      throw new UnauthorizedException('Invalid refresh token payload');
    }

    await db.refreshToken.create({
      data: {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        userId,
        expiresAt: new Date(decoded.exp * 1000),
      },
    });
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    timeZone: 'UTC',
    waitForCompletion: true,
  })
  async cleanupExpiredTokens(): Promise<void> {
    const started = Date.now();
    try {
      const deleted = await this.prisma.$transaction(
        async (tx) => {
          const [{ acquired }] = await tx.$queryRaw<
            { acquired: bigint | number | null }[]
          >`SELECT GET_LOCK(CONCAT(DATABASE(), ':cure-auth-cleanup'), 0) AS acquired`;
          if (Number(acquired) !== 1) return null;
          try {
            const refreshTokens = await tx.$executeRaw`DELETE FROM RefreshToken
            WHERE expiresAt <= UTC_TIMESTAMP(3) ORDER BY expiresAt LIMIT 1000`;
            const otpCodes = await tx.$executeRaw`DELETE FROM OtpCode
            WHERE expiresAt <= UTC_TIMESTAMP(3) OR consumedAt IS NOT NULL
            ORDER BY expiresAt LIMIT 1000`;
            const pendingRegistrations =
              await tx.$executeRaw`DELETE FROM PendingRegistration
            WHERE updatedAt <= UTC_TIMESTAMP(3) - INTERVAL 1 DAY
            ORDER BY updatedAt LIMIT 1000`;
            return { refreshTokens, otpCodes, pendingRegistrations };
          } finally {
            await tx.$queryRaw`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':cure-auth-cleanup'))`;
          }
        },
        {
          timeout: 8_000,
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        },
      );
      if (deleted) {
        this.logger.log({
          event: 'auth_retention_cleanup',
          ...deleted,
          durationMs: Date.now() - started,
        });
      }
    } catch {
      this.logger.warn('Expired auth record cleanup failed.');
    }
  }
}
