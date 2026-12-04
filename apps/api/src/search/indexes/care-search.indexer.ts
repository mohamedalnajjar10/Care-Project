import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from 'src/prisma/prisma.service';
import { MeiliService } from '../meili/meili.service';
import { CareSearchMapper } from './care-search.mapper';

@Injectable()
export class CareSearchIndexer implements OnModuleInit {
  private readonly logger = new Logger(CareSearchIndexer.name);
  private ready = false;
  private initializing = false;
  private doctorCursor: string | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly meili: MeiliService,
  ) {}

  isReady(): boolean {
    return this.ready;
  }

  async checkHealth(): Promise<'up' | 'degraded'> {
    try {
      await this.meili.client.health();
      return this.ready ? 'up' : 'degraded';
    } catch {
      return 'degraded';
    }
  }

  onModuleInit() {
    void this.initialize();
  }

  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async initialize() {
    if (this.ready || this.initializing) return;
    this.initializing = true;
    try {
      await this.ensureSettings();
      this.ready = true;
    } catch {
      this.logger.warn(
        'Search index is unavailable. The directory can use MySQL.',
      );
    } finally {
      this.initializing = false;
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async reconcileDoctors(): Promise<void> {
    if (!this.ready) return;
    try {
      const doctors = await this.prisma.doctorProfile.findMany({
        where: {
          id: this.doctorCursor ? { gt: this.doctorCursor } : undefined,
          user: { isActive: true },
        },
        orderBy: { id: 'asc' },
        take: 100,
        include: {
          user: { select: { id: true, fullName: true } },
          specialty: { select: { id: true, name: true } },
        },
      });
      if (doctors.length) {
        const task = await this.meili
          .getIndex()
          .addDocuments(
            doctors.map((doctor) => CareSearchMapper.doctorToDocument(doctor)),
          );
        await this.meili.waitForTask(task.taskUid);
      }
      this.doctorCursor =
        doctors.length === 100 ? doctors.at(-1)?.id : undefined;
    } catch {
      this.ready = false;
      this.logger.warn(
        'Doctor index reconciliation will retry its current batch.',
      );
    }
  }

  async ensureSettings(): Promise<void> {
    await this.meili.ensureIndex();
    const index = this.meili.getIndex();
    const task = await index.updateSettings({
      searchableAttributes: ['title', 'subtitle', 'tags'],
      filterableAttributes: ['type', 'specialtyId'],
      sortableAttributes: ['createdAt', 'rating', 'experience'],
      rankingRules: [
        'words',
        'typo',
        'proximity',
        'attribute',
        'sort',
        'exactness',
      ],
    });
    await this.meili.waitForTask(task.taskUid);
  }

  async reindexAll(): Promise<void> {
    const index = this.meili.getIndex();

    const [doctors, specialties] = await Promise.all([
      this.prisma.doctorProfile.findMany({
        where: { user: { isActive: true } },
        include: {
          user: { select: { id: true, fullName: true } },
          specialty: { select: { id: true, name: true } },
        },
      }),
      this.prisma.specialty.findMany(),
    ]);

    const documents = [
      ...doctors.map((doctor) => CareSearchMapper.doctorToDocument(doctor)),
      ...specialties.map((specialty) =>
        CareSearchMapper.specialtyToDocument(specialty),
      ),
    ];

    this.logger.log(`Indexing ${documents.length} documents to Meilisearch`);

    const deleteTask = await index.deleteAllDocuments();
    await this.meili.waitForTask(deleteTask.taskUid);
    if (documents.length > 0) {
      const addTask = await index.addDocuments(documents);
      await this.meili.waitForTask(addTask.taskUid);
    }
  }

  async upsertDoctorProfile(doctorProfileId: string): Promise<void> {
    const index = this.meili.getIndex();
    const doctor = await this.prisma.doctorProfile.findFirst({
      where: { id: doctorProfileId, user: { isActive: true } },
      include: {
        user: { select: { id: true, fullName: true } },
        specialty: { select: { id: true, name: true } },
      },
    });

    if (!doctor) {
      await this.deleteDoctorProfile(doctorProfileId);
      return;
    }
    const task = await index.addDocuments([
      CareSearchMapper.doctorToDocument(doctor),
    ]);
    await this.meili.waitForTask(task.taskUid);
  }

  async deleteDoctorProfile(doctorProfileId: string): Promise<void> {
    const index = this.meili.getIndex();
    const task = await index.deleteDocument(`doctor_${doctorProfileId}`);
    await this.meili.waitForTask(task.taskUid);
  }

  async upsertSpecialty(specialtyId: string): Promise<void> {
    const index = this.meili.getIndex();
    const specialty = await this.prisma.specialty.findUnique({
      where: { id: specialtyId },
    });
    if (!specialty) return;
    const task = await index.addDocuments([
      CareSearchMapper.specialtyToDocument(specialty),
    ]);
    await this.meili.waitForTask(task.taskUid);
  }

  async deleteSpecialty(specialtyId: string): Promise<void> {
    const index = this.meili.getIndex();
    const task = await index.deleteDocument(`specialty_${specialtyId}`);
    await this.meili.waitForTask(task.taskUid);
  }
}
