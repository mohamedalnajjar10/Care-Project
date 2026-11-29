import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CareSearchIndexer } from 'src/search/indexes/care-search.indexer';
import { CareSearchService } from 'src/search/indexes/care-search.service';
import {
  CareSearchDoctorDocument,
  CareSearchSpecialtyDocument,
} from 'src/search/indexes/care-search.types';
import { MeiliService } from 'src/search/meili/meili.service';
import { CreateDoctorProfileDto } from './dto/create-doctor-profile.dto';
import { DoctorDetailDto } from './dto/doctor-detail.dto';
import { DoctorSearchType, SearchDoctorsDto } from './dto/search-doctors.dto';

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
export class DoctorsService {
  private readonly logger = new Logger(DoctorsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly careSearch: CareSearchService,
    private readonly careSearchIndexer: CareSearchIndexer,
    private readonly meili: MeiliService,
  ) {}

  async createProfileForDoctor(userId: string, dto: CreateDoctorProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });

    if (!user) throw new NotFoundException('User not found');
    if (user.role !== UserRole.DOCTOR) {
      throw new ForbiddenException(
        'Only a doctor can create a medical profile',
      );
    }

    const existingProfile = await this.prisma.doctorProfile.findUnique({
      where: { userId },
      select: { id: true },
    });

    if (existingProfile) {
      throw new ConflictException('You already have a medical profile');
    }

    const specialtyExists = await this.prisma.specialty.findUnique({
      where: { id: dto.specialtyId },
      select: { id: true },
    });
    if (!specialtyExists) throw new BadRequestException('Specialty not found');

    try {
      const profile = await this.prisma.doctorProfile.create({
        data: {
          userId,
          specialtyId: dto.specialtyId,
          hospitalName: dto.hospitalName,
          workingHours: dto.workingHours,
          experience: dto.experience ?? 0,
          consultationFee: dto.consultationFee,
          about: dto.about,
        },
      });
      await this.careSearchIndexer.upsertDoctorProfile(profile.id);
      return profile;
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('You already have a medical profile');
      }
      throw error;
    }
  }

  async searchDoctors(currentUserId: string, query: SearchDoctorsDto) {
    try {
      const page = query.page ?? 1;
      const limit = query.limit ?? 10;
      const term = (query.searchTerm ?? '').trim();

      const { items, total } = await this.careSearch.search({
        term,
        page,
        limit,
        specialtyId: query.specialtyId,
        sortBy: query.sortBy,
        types:
          query.type === DoctorSearchType.DOCTOR
            ? ['doctor']
            : ['doctor', 'specialty'],
      });

      const doctorIds = items
        .filter((i): i is CareSearchDoctorDocument => i.type === 'doctor')
        .map((i) => i.doctorProfileId);

      const specialtyIds = items
        .filter((i): i is CareSearchSpecialtyDocument => i.type === 'specialty')
        .map((i) => i.specialtyId);

      const doctors = doctorIds.length
        ? await this.prisma.doctorProfile.findMany({
            where: { id: { in: doctorIds }, user: { isActive: true } },
            include: {
              user: { select: { id: true, fullName: true, avatar: true } },
              specialty: { select: { id: true, name: true, iconUrl: true } },
              favoritedBy: {
                where: { userId: currentUserId },
                select: { id: true },
              },
            },
          })
        : [];

      const specialties = specialtyIds.length
        ? await this.prisma.specialty.findMany({
            where: { id: { in: specialtyIds } },
          })
        : [];

      const doctorsMap = new Map(doctors.map((d) => [d.id, d]));
      const specialtiesMap = new Map(specialties.map((s) => [s.id, s]));

      const orderedData = items
        .map((item) => {
          if (item.type === 'doctor') {
            const doc = doctorsMap.get(item.doctorProfileId);
            if (!doc) return null;
            return {
              type: 'doctor',
              id: doc.id,
              userId: doc.user?.id,
              fullName: doc.user?.fullName,
              avatar: doc.user?.avatar,
              specialty: doc.specialty?.name,
              specialtyId: doc.specialty?.id,
              hospitalName: doc.hospitalName,
              workingHours: doc.workingHours,
              experience: doc.experience,
              consultationFee: doc.consultationFee?.toFixed(2),
              rating: doc.rating,
              isFavorite: doc.favoritedBy.length > 0,
            };
          } else if (item.type === 'specialty') {
            const spec = specialtiesMap.get(item.specialtyId);
            if (!spec) return null;
            return {
              type: 'specialty',
              id: spec.id,
              name: spec.name,
              iconUrl: spec.iconUrl,
            };
          }
          return null;
        })
        .filter(Boolean);

      return {
        data: orderedData,
        meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
      };
    } catch (error: unknown) {
      if (error instanceof HttpException) {
        throw error;
      }
      const message =
        error instanceof Error ? error.stack || error.message : String(error);
      this.logger.error(`Error in searchDoctors: ${message}`);
      throw new InternalServerErrorException(
        'An error occurred while searching',
      );
    }
  }

  async getDoctor(
    userId: string,
    doctorProfileId: string,
  ): Promise<DoctorDetailDto> {
    const doctor = await this.prisma.doctorProfile.findFirst({
      where: { id: doctorProfileId, user: { isActive: true } },
      select: {
        id: true,
        hospitalName: true,
        workingHours: true,
        experience: true,
        consultationFee: true,
        rating: true,
        reviewsCount: true,
        about: true,
        user: { select: { fullName: true, avatar: true } },
        specialty: { select: { id: true, name: true } },
        favoritedBy: { where: { userId }, select: { id: true } },
      },
    });
    if (!doctor) {
      throw new NotFoundException('Doctor profile not found');
    }

    const { user, specialty, consultationFee, favoritedBy, ...profile } =
      doctor;
    return {
      ...profile,
      fullName: user.fullName,
      avatar: user.avatar,
      specialty: specialty.name,
      specialtyId: specialty.id,
      consultationFee: consultationFee.toFixed(2),
      isFavorite: favoritedBy.length > 0,
    };
  }

  async syncAllDoctorsToSearch() {
    this.logger.log('Syncing active doctors and specialties to search index');
    await this.careSearchIndexer.ensureSettings();
    await this.careSearchIndexer.reindexAll();
    const stats = await this.meili.getIndex().getStats();
    return {
      message: 'Sync Completed',
      totalDocuments: stats.numberOfDocuments,
    };
  }

  async toggleFavorite(userId: string, doctorProfileId: string) {
    const doctor = await this.prisma.doctorProfile.findFirst({
      where: { id: doctorProfileId, user: { isActive: true } },
      select: { id: true },
    });

    if (!doctor) {
      throw new NotFoundException('Doctor profile not found');
    }

    const existingFavorite = await this.prisma.favoriteDoctor.findUnique({
      where: {
        userId_doctorProfileId: { userId, doctorProfileId },
      },
    });

    if (existingFavorite) {
      await this.prisma.favoriteDoctor.delete({
        where: { id: existingFavorite.id },
      });
      return { message: 'Doctor removed from favorites', isFavorite: false };
    }

    try {
      await this.prisma.favoriteDoctor.create({
        data: { userId, doctorProfileId },
      });
      return { message: 'Doctor added to favorites', isFavorite: true };
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        return { message: 'Doctor added to favorites', isFavorite: true };
      }
      throw error;
    }
  }

  async getFavorites(userId: string) {
    const favorites = await this.prisma.favoriteDoctor.findMany({
      where: { userId, doctorProfile: { user: { isActive: true } } },
      include: {
        doctorProfile: {
          include: {
            user: { select: { id: true, fullName: true, avatar: true } },
            specialty: { select: { id: true, name: true, iconUrl: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return favorites.map((fav) => ({
      id: fav.doctorProfile.id,
      fullName: fav.doctorProfile.user.fullName,
      avatar: fav.doctorProfile.user.avatar,
      specialty: fav.doctorProfile.specialty.name,
      specialtyIcon: fav.doctorProfile.specialty.iconUrl,
      hospitalName: fav.doctorProfile.hospitalName,
      rating: fav.doctorProfile.rating,
      reviewsCount: fav.doctorProfile.reviewsCount,
      isFavorite: true,
      addedAt: fav.createdAt,
    }));
  }

  async setFavorite(
    userId: string,
    doctorProfileId: string,
    isFavorite: boolean,
  ) {
    if (isFavorite) {
      const doctor = await this.prisma.doctorProfile.findFirst({
        where: { id: doctorProfileId, user: { isActive: true } },
        select: { id: true },
      });
      if (!doctor) throw new NotFoundException('Doctor profile not found');

      await this.prisma.favoriteDoctor.createMany({
        data: { userId, doctorProfileId },
        skipDuplicates: true,
      });
    } else {
      await this.prisma.favoriteDoctor.deleteMany({
        where: { userId, doctorProfileId },
      });
    }
    return { isFavorite };
  }
}
