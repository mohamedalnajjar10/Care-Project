import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { CareSearchIndexer } from '../search/indexes/care-search.indexer';
import { ReviewsService } from './reviews.service';

describe('ReviewsService', () => {
  const item = {
    id: 'review',
    rating: 4.5,
    comment: 'Helpful',
    createdAt: new Date('2026-11-29T08:00:00Z'),
    updatedAt: new Date('2026-11-29T08:00:00Z'),
  };
  const tx = {
    $queryRaw: jest.fn(),
    appointment: { findFirst: jest.fn() },
    review: { upsert: jest.fn(), aggregate: jest.fn() },
    doctorProfile: { update: jest.fn() },
  };
  const review = { findMany: jest.fn(), count: jest.fn() };
  const upsertDoctorProfile = jest.fn();
  const createNotification = jest.fn();
  const service = new ReviewsService(
    {
      review,
      $transaction: (action: (transaction: typeof tx) => unknown) => action(tx),
    } as unknown as PrismaService,
    { createNotification } as unknown as NotificationsService,
    { upsertDoctorProfile } as unknown as CareSearchIndexer,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    tx.$queryRaw.mockResolvedValue([{ id: 'doctor', userId: 'doctor-user' }]);
    tx.appointment.findFirst.mockResolvedValue({ id: 'visit' });
    tx.review.upsert.mockResolvedValue(item);
    tx.review.aggregate.mockResolvedValue({
      _avg: { rating: 3.25 },
      _count: 2,
    });
    createNotification.mockResolvedValue(undefined);
  });

  it('publishes only the reviewer first name', async () => {
    review.findMany.mockResolvedValue([
      { ...item, patient: { fullName: '  Mary Example ' } },
    ]);
    review.count.mockResolvedValue(1);
    await expect(service.getDoctorReviews('doctor')).resolves.toMatchObject({
      data: [{ ...item, patient: { firstName: 'Mary' } }],
      meta: { page: 1, limit: 10, total: 1 },
    });
  });

  it('requires a completed appointment before writing a review', async () => {
    tx.appointment.findFirst.mockResolvedValue(null);
    await expect(
      service.createOrUpdateReview('patient', {
        doctorProfileId: 'doctor',
        rating: 4,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.review.upsert).not.toHaveBeenCalled();
  });

  it('updates the rating and count even if index delivery fails after commit', async () => {
    upsertDoctorProfile.mockRejectedValue(new Error('Unavailable'));
    await expect(
      service.createOrUpdateReview('patient', {
        doctorProfileId: 'doctor',
        rating: 4.5,
      }),
    ).resolves.toEqual(item);
    expect(tx.doctorProfile.update).toHaveBeenCalledWith({
      where: { id: 'doctor' },
      data: { rating: 3.3, reviewsCount: 2 },
    });
  });
});
