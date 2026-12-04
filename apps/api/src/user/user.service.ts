import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, User, UserRole } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationsGateway } from '../notifications/notifications.gateway';
import {
  lockDoctorProfile,
  updateDoctorRating,
} from '../reviews/review-rating';
import { CareSearchIndexer } from '../search/indexes/care-search.indexer';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';

export const publicUserSelect = {
  id: true,
  fullName: true,
  mobile: true,
  email: true,
  avatar: true,
  isVerified: true,
  isActive: true,
  lastLoginAt: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export type PublicUser = Prisma.UserGetPayload<{
  select: typeof publicUserSelect;
}>;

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
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly searchIndexer: CareSearchIndexer,
    private readonly notificationsGateway: NotificationsGateway,
  ) {}

  async findByMobile(
    mobile: string,
    currentUserId?: string,
    currentUserRole?: string,
  ): Promise<PublicUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { mobile },
      select: publicUserSelect,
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
  ): Promise<PublicUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: publicUserSelect,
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

  async create(data: CreateUserDto): Promise<PublicUser> {
    try {
      return await this.prisma.user.create({
        data: {
          fullName: data.fullName.trim(),
          mobile: data.mobile.trim(),
          email: data.email?.trim().toLowerCase(),
          role: data.role || UserRole.PATIENT,
        },
        select: publicUserSelect,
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
    data: PublicUser[];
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
        select: publicUserSelect,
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
  ): Promise<PublicUser> {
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
      ...(data.fullName !== undefined
        ? { fullName: data.fullName.trim() }
        : {}),
      ...(data.email !== undefined
        ? { email: data.email.trim().toLowerCase() }
        : {}),
      ...(isAdmin && data.mobile !== undefined
        ? { mobile: data.mobile.trim() }
        : {}),
      ...(isAdmin && data.role !== undefined ? { role: data.role } : {}),
      ...(isAdmin && data.isActive !== undefined
        ? { isActive: data.isActive }
        : {}),
    };

    try {
      const updatedUser = await this.prisma.user.update({
        where: { id },
        data: updateData,
        select: publicUserSelect,
      });
      if (isAdmin && data.isActive === false) {
        this.notificationsGateway.disconnectUser(id);
      }
      return updatedUser;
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

    const affectedProfiles = await this.prisma.$transaction(
      async (tx) => {
        const lockedUser = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM \`User\` WHERE id = ${id} FOR UPDATE`;
        if (!lockedUser.length)
          throw new NotFoundException('User not found in the system');
        const reviews = await tx.review.findMany({
          where: { patientId: id },
          select: { doctorProfileId: true },
          orderBy: { doctorProfileId: 'asc' },
        });
        const profiles: string[] = [];
        for (const doctorProfileId of new Set(
          reviews.map((review) => review.doctorProfileId),
        )) {
          if (await lockDoctorProfile(tx, doctorProfileId))
            profiles.push(doctorProfileId);
        }
        await tx.user.delete({ where: { id } });
        for (const doctorProfileId of profiles)
          await updateDoctorRating(tx, doctorProfileId);
        return profiles;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );
    this.notificationsGateway.disconnectUser(id);
    await Promise.all(
      affectedProfiles.map(async (doctorProfileId) => {
        try {
          await this.searchIndexer.upsertDoctorProfile(doctorProfileId);
        } catch {
          this.logger.warn(
            'Doctor rating search update could not be delivered.',
          );
        }
      }),
    );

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
