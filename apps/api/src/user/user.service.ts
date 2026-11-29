import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, User, UserRole } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';

function isUniqueViolation(error: unknown): boolean {
  return (
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002') ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002')
  );
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findByMobile(
    mobile: string,
    currentUserId?: string,
    currentUserRole?: string,
  ): Promise<User | null> {
    const user = await this.prisma.user.findUnique({
      where: { mobile },
    });
    if (!currentUserId && !currentUserRole) {
      return user;
    }
    if (!user) {
      throw new NotFoundException('User not found with this mobile number');
    }
    if (currentUserRole !== UserRole.ADMIN && user.id !== currentUserId) {
      throw new ForbiddenException('You can only view your own profile');
    }
    return user;
  }

  async findById(
    id: string,
    currentUserId?: string,
    currentUserRole?: string,
  ): Promise<User | null> {
    const user = await this.prisma.user.findUnique({
      where: { id },
    });

    if (!currentUserId && !currentUserRole) {
      return user;
    }

    if (!user) {
      throw new NotFoundException('User not found in the system');
    }

    if (currentUserRole !== UserRole.ADMIN && user.id !== currentUserId) {
      throw new ForbiddenException('You can only view your own profile');
    }

    return user;
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { email },
    });
  }

  async findByGoogleId(googleId: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { googleId },
    });
  }

  async create(data: CreateUserDto): Promise<User> {
    try {
      return await this.prisma.user.create({
        data: {
          fullName: data.fullName,
          mobile: data.mobile,
          email: data.email,
          role: data.role || UserRole.PATIENT,
        },
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw new BadRequestException(
          'Phone number or email is already registered',
        );
      }
      throw new InternalServerErrorException(
        'An error occurred while creating the user',
      );
    }
  }

  async findAll(
    page: number = 1,
    limit: number = 10,
  ): Promise<{
    data: User[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeLimit =
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    const skip = (safePage - 1) * safeLimit;
    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        skip,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.user.count(),
    ]);

    return {
      totalPages: Math.ceil(total / safeLimit),
      total,
      page: safePage,
      limit: safeLimit,
      data,
    };
  }

  async update(
    id: string,
    data: UpdateUserDto,
    currentUserId?: string,
    currentUserRole?: string,
  ): Promise<User> {
    const user = await this.findById(id, currentUserId, currentUserRole);
    if (!user) {
      throw new NotFoundException('User not found in the system');
    }

    const isAdmin = currentUserRole === UserRole.ADMIN;
    if (
      !isAdmin &&
      (data.role !== undefined ||
        data.isActive !== undefined ||
        data.mobile !== undefined)
    ) {
      throw new ForbiddenException(
        'Only administrators can modify role, account status, or mobile number',
      );
    }

    const updateData: Prisma.UserUpdateInput = {
      ...(data.fullName !== undefined ? { fullName: data.fullName } : {}),
      ...(data.email !== undefined ? { email: data.email } : {}),
      ...(isAdmin && data.mobile !== undefined ? { mobile: data.mobile } : {}),
      ...(isAdmin && data.role !== undefined ? { role: data.role } : {}),
      ...(isAdmin && data.isActive !== undefined
        ? { isActive: data.isActive }
        : {}),
    };

    try {
      return await this.prisma.user.update({
        where: { id },
        data: updateData,
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw new BadRequestException(
          'Phone number or email is already registered',
        );
      }
      throw new InternalServerErrorException(
        'An error occurred while updating the user',
      );
    }
  }

  async remove(
    id: string,
    currentUserId?: string,
    currentUserRole?: string,
  ): Promise<{ message: string }> {
    const user = await this.findById(id, currentUserId, currentUserRole);

    if (!user) {
      throw new NotFoundException('User not found in the system');
    }

    await this.prisma.user.delete({
      where: { id },
    });

    return {
      message: 'User deleted successfully',
    };
  }

  async updateVerified(userId: string): Promise<User> {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        isVerified: true,
      },
    });
  }

  async updateLastLogin(userId: string): Promise<User> {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        lastLoginAt: new Date(),
      },
    });
  }
}
