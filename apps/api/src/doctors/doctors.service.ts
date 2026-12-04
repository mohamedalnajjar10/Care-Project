import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CareSearchIndexer } from 'src/search/indexes/care-search.indexer';
import { CareSearchService } from 'src/search/indexes/care-search.service';
import { MeiliService } from 'src/search/meili/meili.service';
import {
  CreateDoctorProfileDto,
  type OwnDoctorProfileDto,
  type UpdateDoctorProfileDto,
} from './dto/create-doctor-profile.dto';
import { DoctorDetailDto } from './dto/doctor-detail.dto';
import {
  DoctorSearchType,
  SearchDoctorsDto,
  SortDoctorsBy,
} from './dto/search-doctors.dto';

function searchRelations(userId: string) {
  return {
    user: { select: { id: true, fullName: true, avatar: true } },
    specialty: { select: { id: true, name: true, iconUrl: true } },
    favoritedBy: { where: { userId }, select: { id: true } },
  } satisfies Prisma.DoctorProfileInclude;
}

type SearchDoctor = Prisma.DoctorProfileGetPayload<{
  include: ReturnType<typeof searchRelations>;
}>;

const ownProfileSelect = {
  id: true,
  specialtyId: true,
  hospitalName: true,
  workingHours: true,
  experience: true,
  consultationFee: true,
  about: true,
} satisfies Prisma.DoctorProfileSelect;

function doctorResult(doctor: SearchDoctor) {
  return {
    type: 'doctor' as const,
    id: doctor.id,
    userId: doctor.user.id,
    fullName: doctor.user.fullName,
    avatar: doctor.user.avatar,
    specialty: doctor.specialty.name,
    specialtyId: doctor.specialty.id,
    hospitalName: doctor.hospitalName,
    workingHours: doctor.workingHours,
    experience: doctor.experience,
    consultationFee: doctor.consultationFee.toFixed(2),
    rating: doctor.rating,
    isFavorite: doctor.favoritedBy.length > 0,
  };
}

function specialtyResult(specialty: {
  id: string;
  name: string;
  iconUrl: string | null;
}) {
  return { type: 'specialty' as const, ...specialty };
}

type SearchResult =
  | ReturnType<typeof doctorResult>
  | ReturnType<typeof specialtyResult>;

function searchPage(
  data: SearchResult[],
  total: number,
  page: number,
  limit: number,
) {
  return {
    data,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  };
}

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
      await this.refreshProfileIndex(profile.id);
      return profile;
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('You already have a medical profile');
      }
      throw error;
    }
  }

  async getOwnProfile(userId: string): Promise<OwnDoctorProfileDto> {
    const profile = await this.prisma.doctorProfile.findUnique({
      where: { userId },
      select: ownProfileSelect,
    });
    if (!profile) throw new NotFoundException('Doctor profile not found.');
    return { ...profile, consultationFee: profile.consultationFee.toFixed(2) };
  }

  async updateOwnProfile(
    userId: string,
    dto: UpdateDoctorProfileDto,
  ): Promise<OwnDoctorProfileDto> {
    await this.getOwnProfile(userId);
    if (
      dto.specialtyId &&
      !(await this.prisma.specialty.findUnique({
        where: { id: dto.specialtyId },
        select: { id: true },
      }))
    ) {
      throw new BadRequestException('Specialty not found.');
    }

    const profile = await this.prisma.doctorProfile.update({
      where: { userId },
      data: {
        specialtyId: dto.specialtyId,
        hospitalName: dto.hospitalName,
        workingHours: dto.workingHours,
        experience: dto.experience,
        consultationFee: dto.consultationFee,
        about: dto.about === undefined ? undefined : dto.about || null,
      },
      select: ownProfileSelect,
    });
    await this.refreshProfileIndex(profile.id);
    return { ...profile, consultationFee: profile.consultationFee.toFixed(2) };
  }

  private async refreshProfileIndex(id: string) {
    await this.careSearchIndexer.upsertDoctorProfile(id).catch(() => {
      this.logger.warn('Doctor profile search update could not be delivered.');
    });
  }

  async searchDoctors(currentUserId: string, query: SearchDoctorsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const term = (query.searchTerm ?? '').trim();
    const activeDoctor = {
      user: { isActive: true },
      specialtyId: query.specialtyId,
    };
    const includeSpecialties = query.type !== DoctorSearchType.DOCTOR;
    const include = searchRelations(currentUserId);
    const start = (page - 1) * limit;

    // Hydrate all matches within a bounded window before paginating so stale
    // entries cannot affect the count or leave holes in the returned page.
    if (term) {
      let search: Awaited<ReturnType<CareSearchService['search']>> | undefined;
      try {
        search = await this.careSearch.search({
          term,
          page: 1,
          limit: 501,
          specialtyId: query.specialtyId,
          sortBy: query.sortBy,
          types: includeSpecialties ? ['doctor', 'specialty'] : ['doctor'],
        });
      } catch {
        this.logger.warn('Directory search is using MySQL.');
      }
      if (search && search.total <= 500 && search.items.length <= 500) {
        const doctorIds = search.items.flatMap((item) =>
          item.type === 'doctor' ? [item.doctorProfileId] : [],
        );
        const specialtyIds = search.items.flatMap((item) =>
          item.type === 'specialty' ? [item.specialtyId] : [],
        );
        const [doctors, specialties] = await Promise.all([
          doctorIds.length
            ? this.prisma.doctorProfile.findMany({
                where: { ...activeDoctor, id: { in: doctorIds } },
                include,
              })
            : [],
          specialtyIds.length
            ? this.prisma.specialty.findMany({
                where: { id: { in: specialtyIds } },
                select: { id: true, name: true, iconUrl: true },
              })
            : [],
        ]);
        const indexed = new Map<string, SearchResult>([
          ...doctors.map(
            (doctor) => [`doctor_${doctor.id}`, doctorResult(doctor)] as const,
          ),
          ...specialties.map(
            (specialty) =>
              [
                `specialty_${specialty.id}`,
                specialtyResult(specialty),
              ] as const,
          ),
        ]);
        const results = search.items.flatMap((item) => {
          const id =
            item.type === 'doctor' ? item.doctorProfileId : item.specialtyId;
          const result = indexed.get(`${item.type}_${id}`);
          return result ? [result] : [];
        });
        if (results.length)
          return searchPage(
            results.slice(start, start + limit),
            results.length,
            page,
            limit,
          );
      }
    }

    const matches = term ? { contains: term } : undefined;
    const doctorWhere: Prisma.DoctorProfileWhereInput = {
      ...activeDoctor,
      ...(matches
        ? {
            OR: [
              { user: { fullName: matches } },
              { hospitalName: matches },
              { specialty: { name: matches } },
            ],
          }
        : {}),
    };
    const specialtyWhere: Prisma.SpecialtyWhereInput = {
      id: query.specialtyId,
      name: matches,
    };
    const [doctorCount, specialtyCount] = await Promise.all([
      this.prisma.doctorProfile.count({ where: doctorWhere }),
      includeSpecialties
        ? this.prisma.specialty.count({ where: specialtyWhere })
        : 0,
    ]);
    const doctorsOnPage = Math.min(limit, Math.max(0, doctorCount - start));
    const specialtiesOnPage = includeSpecialties ? limit - doctorsOnPage : 0;
    const orderBy: Prisma.DoctorProfileOrderByWithRelationInput[] = [
      ...(query.sortBy === SortDoctorsBy.RATING
        ? [{ rating: 'desc' as const }]
        : []),
      ...(query.sortBy === SortDoctorsBy.EXPERIENCE
        ? [{ experience: 'desc' as const }]
        : []),
      { createdAt: 'desc' },
      { id: 'asc' },
    ];
    const [doctors, specialties] = await Promise.all([
      doctorsOnPage
        ? this.prisma.doctorProfile.findMany({
            where: doctorWhere,
            include,
            orderBy,
            skip: start,
            take: doctorsOnPage,
          })
        : [],
      specialtiesOnPage && specialtyCount
        ? this.prisma.specialty.findMany({
            where: specialtyWhere,
            select: { id: true, name: true, iconUrl: true },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            skip: Math.max(0, start - doctorCount),
            take: specialtiesOnPage,
          })
        : [],
    ]);
    return searchPage(
      [...doctors.map(doctorResult), ...specialties.map(specialtyResult)],
      doctorCount + specialtyCount,
      page,
      limit,
    );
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
