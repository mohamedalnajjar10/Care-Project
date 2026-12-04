import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AppointmentStatus, NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CareSearchIndexer } from '../search/indexes/care-search.indexer';
import { CreateReviewDto } from './dto/create-review.dto';
import { lockDoctorProfile, updateDoctorRating } from './review-rating';

const reviewSelect = {
  id: true,
  rating: true,
  comment: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ReviewSelect;

@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly searchIndexer: CareSearchIndexer,
  ) {}

  private async lockPatient(tx: Prisma.TransactionClient, patientId: string) {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM \`User\` WHERE id = ${patientId} FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Patient not found.');
  }

  private async indexDoctor(doctorProfileId: string) {
    try {
      await this.searchIndexer.upsertDoctorProfile(doctorProfileId);
    } catch {
      this.logger.warn('Doctor rating search update could not be delivered.');
    }
  }

  async createOrUpdateReview(patientId: string, dto: CreateReviewDto) {
    const { doctorProfileId, rating, comment } = dto;
    const { review, doctorUserId } = await this.prisma.$transaction(
      async (tx) => {
        await this.lockPatient(tx, patientId);
        const doctor = await lockDoctorProfile(tx, doctorProfileId);
        if (!doctor) throw new NotFoundException('Doctor profile not found.');

        const visit = await tx.appointment.findFirst({
          where: {
            patientId,
            doctorProfileId,
            status: AppointmentStatus.COMPLETED,
          },
          select: { id: true },
        });
        if (!visit) {
          throw new BadRequestException(
            'You must have a completed appointment with this doctor to leave a review.',
          );
        }

        const review = await tx.review.upsert({
          where: { patientId_doctorProfileId: { patientId, doctorProfileId } },
          create: { patientId, doctorProfileId, rating, comment },
          update: { rating, comment },
          select: reviewSelect,
        });
        await updateDoctorRating(tx, doctorProfileId);
        return { review, doctorUserId: doctor.userId };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );

    await Promise.all([
      this.indexDoctor(doctorProfileId),
      this.notifications
        .createNotification({
          userId: doctorUserId,
          type: NotificationType.REVIEW_RECEIVED,
          title: 'Review received',
          message: 'A patient left or updated a review.',
          data: { reviewId: review.id, rating: review.rating },
        })
        .catch(() =>
          this.logger.warn('Review notification could not be stored.'),
        ),
    ]);
    return review;
  }

  async getDoctorReviews(doctorProfileId: string, page = 1, limit = 10) {
    const where = { doctorProfileId };
    const [reviews, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          ...reviewSelect,
          patient: { select: { fullName: true } },
        },
      }),
      this.prisma.review.count({ where }),
    ]);
    return {
      data: reviews.map(({ patient, ...review }) => ({
        ...review,
        patient: {
          firstName: patient.fullName.trim().split(/\s+/)[0] || 'Patient',
        },
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  getPatientReviews(patientId: string) {
    return this.prisma.review.findMany({
      where: { patientId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        ...reviewSelect,
        doctorProfile: {
          select: {
            id: true,
            user: { select: { id: true, fullName: true, avatar: true } },
            specialty: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  async deleteReview(patientId: string, reviewId: string) {
    const doctorProfileId = await this.prisma.$transaction(
      async (tx) => {
        await this.lockPatient(tx, patientId);
        const review = await tx.review.findUnique({
          where: { id: reviewId, patientId },
          select: { doctorProfileId: true },
        });
        if (!review || !(await lockDoctorProfile(tx, review.doctorProfileId))) {
          throw new NotFoundException('Review not found.');
        }
        await tx.review.delete({ where: { id: reviewId, patientId } });
        await updateDoctorRating(tx, review.doctorProfileId);
        return review.doctorProfileId;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );

    await this.indexDoctor(doctorProfileId);
    return { message: 'Review deleted successfully' };
  }
}
