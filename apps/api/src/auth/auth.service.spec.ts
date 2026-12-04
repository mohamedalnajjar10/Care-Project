import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { UsersService } from 'src/user/user.service';
import { SmsService } from '../sms/sms.service';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { OtpPurpose } from '@prisma/client';
import { AUTH_ERROR_MESSAGES } from './constants/auth.constants';

describe('AuthService', () => {
  let authService: AuthService;

  const mockPrismaService: {
    user: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock };
    pendingRegistration: {
      findUnique: jest.Mock;
      upsert: jest.Mock;
      delete: jest.Mock;
    };
    otpAttempt: { findUnique: jest.Mock; upsert: jest.Mock };
    otpCode: {
      findFirst: jest.Mock;
      create: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
    };
    refreshToken: {
      create: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      deleteMany: jest.Mock;
    };
    $queryRaw: jest.Mock;
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  } = {
    user: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    pendingRegistration: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    otpAttempt: { findUnique: jest.fn(), upsert: jest.fn() },
    otpCode: {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    refreshToken: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn(
      (callback: (tx: typeof mockPrismaService) => unknown) =>
        callback(mockPrismaService),
    ),
  };

  const mockUsersService = {
    findByMobile: jest.fn(),
    findById: jest.fn(),
  };

  const mockSmsService = {
    sendOtp: jest.fn().mockResolvedValue(undefined),
  };

  const mockConfigService = {
    get: jest.fn().mockImplementation((_key: string, def: unknown) => def),
  };

  const mockJwtService = {
    signAsync: jest.fn().mockResolvedValue('test_token'),
    decode: jest
      .fn()
      .mockReturnValue({ exp: Math.floor(Date.now() / 1000) + 3600 }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: UsersService, useValue: mockUsersService },
        { provide: SmsService, useValue: mockSmsService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: JwtService, useValue: mockJwtService },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(authService).toBeDefined();
  });

  describe('signUp', () => {
    const dto: RegisterDto = {
      fullName: 'John Doe',
      mobile: '+201000000000',
      email: 'john@example.com',
    };

    it('should throw BadRequestException if mobile already registered', async () => {
      mockUsersService.findByMobile.mockResolvedValue({ id: '1' });

      await expect(authService.signUp(dto)).rejects.toThrow(
        new BadRequestException(AUTH_ERROR_MESSAGES.MOBILE_ALREADY_REGISTERED),
      );
    });

    it('should upsert pending registration and send OTP on success', async () => {
      mockUsersService.findByMobile.mockResolvedValue(null);
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.pendingRegistration.findUnique.mockResolvedValue(null);

      mockPrismaService.otpAttempt.findUnique.mockResolvedValue(null);
      mockPrismaService.otpCode.findFirst.mockResolvedValue(null);

      const result = await authService.signUp(dto);

      expect(mockPrismaService.pendingRegistration.upsert).toHaveBeenCalled();
      expect(mockPrismaService.otpCode.create).toHaveBeenCalled();
      expect(mockSmsService.sendOtp).toHaveBeenCalled();
      expect(result.message).toBe('OTP sent successfully');
      expect(result.purpose).toBe(OtpPurpose.SIGN_UP);
    });
  });

  describe('signIn', () => {
    const dto: LoginDto = { mobile: '+201000000000' };
    const message =
      'If this number is eligible, you will receive a verification code.';

    it.each([null, { id: 'inactive', isActive: false }])(
      'uses the same public challenge response for an ineligible number',
      async (user) => {
        mockUsersService.findByMobile.mockResolvedValue(user);
        mockPrismaService.otpCode.findFirst.mockResolvedValue(null);
        const result = await authService.signIn(dto);
        expect(result).toMatchObject({
          message,
          mobile: dto.mobile,
          purpose: 'SIGN_IN',
        });
        expect(mockSmsService.sendOtp).not.toHaveBeenCalled();
      },
    );

    it('issues the same challenge and queues a code for the active account', async () => {
      mockUsersService.findByMobile.mockResolvedValue({
        id: 'active',
        isActive: true,
      });
      mockPrismaService.otpCode.findFirst.mockResolvedValue(null);
      const result = await authService.signIn({ mobile: '01000000000' });
      expect(result).toMatchObject({
        message,
        mobile: dto.mobile,
        purpose: 'SIGN_IN',
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mockSmsService.sendOtp).toHaveBeenCalledTimes(1);
    });

    it('rejects non-Egyptian phone numbers in production', async () => {
      mockConfigService.get.mockReturnValueOnce('production');
      await expect(
        authService.signIn({ mobile: '+12025550101' }),
      ).rejects.toThrow(BadRequestException);
      expect(mockUsersService.findByMobile).not.toHaveBeenCalled();
    });
  });

  describe('resendOtp', () => {
    it('should throw error if pending registration not found for sign_up', async () => {
      mockPrismaService.pendingRegistration.findUnique.mockResolvedValue(null);

      await expect(
        authService.resendOtp({
          mobile: '+201000000000',
          purpose: OtpPurpose.SIGN_UP,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should trigger create and send OTP for valid request', async () => {
      mockUsersService.findByMobile.mockResolvedValue({
        id: 'user1',
        isActive: true,
        isVerified: true,
      });
      mockPrismaService.otpAttempt.findUnique.mockResolvedValue(null);
      mockPrismaService.otpCode.findFirst.mockResolvedValue(null);

      const result = await authService.resendOtp({
        mobile: '+201000000000',
        purpose: OtpPurpose.SIGN_IN,
      });

      expect(result.message).toBe(
        'If this number is eligible, you will receive a verification code.',
      );
    });
  });

  describe('me', () => {
    it('should throw UnauthorizedException if user not found', async () => {
      mockUsersService.findById.mockResolvedValue(null);

      await expect(authService.me('invalid-id')).rejects.toThrow(
        new UnauthorizedException(AUTH_ERROR_MESSAGES.USER_NOT_FOUND)
          .constructor,
      );
    });

    it('should return sanitized user details if found', async () => {
      const mockUser = {
        id: '1',
        fullName: 'Test',
        mobile: '+2010',
        email: 'test@test.com',
        isVerified: true,
        isActive: true,
        role: 'USER',
        createdAt: new Date(),
        updatedAt: new Date(),
        lastLoginAt: new Date(),
        password: 'hashedpassword123',
      };

      mockUsersService.findById.mockResolvedValue(mockUser);

      const result = await authService.me('1');

      expect(result).toHaveProperty('id', mockUser.id);
      expect(result).toHaveProperty('fullName', mockUser.fullName);
      expect(result).not.toHaveProperty('password');
    });
  });

  describe('cleanupExpiredTokens', () => {
    it('cleans up RefreshToken, OtpCode, and PendingRegistration when lock acquired', async () => {
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ acquired: 1 }])
        .mockResolvedValueOnce([{ released: 1 }]);
      mockPrismaService.$executeRaw
        .mockResolvedValueOnce(3)
        .mockResolvedValueOnce(5)
        .mockResolvedValueOnce(2);

      await authService.cleanupExpiredTokens();

      expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(3);
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('skips cleanup when distributed lock is held by another pod', async () => {
      mockPrismaService.$queryRaw.mockResolvedValueOnce([{ acquired: 0 }]);

      await authService.cleanupExpiredTokens();

      expect(mockPrismaService.$executeRaw).not.toHaveBeenCalled();
    });
  });
});
