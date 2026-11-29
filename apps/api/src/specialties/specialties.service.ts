import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { CareSearchIndexer } from 'src/search/indexes/care-search.indexer';
import { CreateSpecialtyDto } from './dto/create-specialty.dto';
import { UpdateSpecialtyDto } from './dto/update-specialty.dto';

@Injectable()
export class SpecialtiesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly careSearchIndexer?: CareSearchIndexer,
  ) {}

  async create(dto: CreateSpecialtyDto) {
    const existing = await this.prisma.specialty.findUnique({
      where: { name: dto.name },
    });
    if (existing) {
      throw new ConflictException('The specialization already exists');
    }

    const specialty = await this.prisma.specialty.create({ data: dto });
    await this.careSearchIndexer?.upsertSpecialty(specialty.id);
    return specialty;
  }

  async findAll(page: number = 1, limit: number = 10) {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeLimit =
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    const skip = (safePage - 1) * safeLimit;

    const [data, total] = await Promise.all([
      this.prisma.specialty.findMany({
        skip,
        take: safeLimit,
        orderBy: { name: 'asc' },
      }),
      this.prisma.specialty.count(),
    ]);

    return {
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
      data,
    };
  }

  async update(id: string, dto: UpdateSpecialtyDto) {
    const specialty = await this.prisma.specialty.findUnique({ where: { id } });
    if (!specialty) {
      throw new NotFoundException('The specialization does not exist');
    }

    if (dto.name && dto.name !== specialty.name) {
      const duplicate = await this.prisma.specialty.findUnique({
        where: { name: dto.name },
        select: { id: true },
      });
      if (duplicate) {
        throw new ConflictException('The specialization already exists');
      }
    }

    const updated = await this.prisma.specialty.update({
      where: { id },
      data: dto,
    });
    await this.careSearchIndexer?.upsertSpecialty(updated.id);
    return updated;
  }

  async remove(id: string) {
    const specialty = await this.prisma.specialty.findUnique({ where: { id } });
    if (!specialty) {
      throw new NotFoundException('The specialization does not exist');
    }

    const assignedDoctors = await this.prisma.doctorProfile.count({
      where: { specialtyId: id },
    });
    if (assignedDoctors > 0) {
      throw new ConflictException(
        'Cannot delete a specialization assigned to active doctor profiles',
      );
    }

    await this.prisma.specialty.delete({ where: { id } });
    await this.careSearchIndexer?.deleteSpecialty(id);
    return { message: 'The specialization has been deleted successfully' };
  }
}
