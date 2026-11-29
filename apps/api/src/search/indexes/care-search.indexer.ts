import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MeiliService } from '../meili/meili.service';
import { CareSearchMapper } from './care-search.mapper';

@Injectable()
export class CareSearchIndexer implements OnModuleInit {
  private readonly logger = new Logger(CareSearchIndexer.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meili: MeiliService,
  ) {}

  async onModuleInit() {
    await this.meili.ensureIndex();
    await this.ensureSettings();
  }

  async ensureSettings(): Promise<void> {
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
      ...doctors.map(CareSearchMapper.doctorToDocument),
      ...specialties.map(CareSearchMapper.specialtyToDocument),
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
