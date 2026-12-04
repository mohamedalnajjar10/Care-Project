import type { Prisma } from '@prisma/client';

export async function lockDoctorProfile(
  tx: Prisma.TransactionClient,
  doctorProfileId: string,
) {
  const rows = await tx.$queryRaw<
    { id: string; userId: string }[]
  >`SELECT id, userId FROM DoctorProfile WHERE id = ${doctorProfileId} FOR UPDATE`;
  return rows[0];
}

export async function updateDoctorRating(
  tx: Prisma.TransactionClient,
  doctorProfileId: string,
) {
  const { _avg, _count } = await tx.review.aggregate({
    where: { doctorProfileId },
    _avg: { rating: true },
    _count: true,
  });
  await tx.doctorProfile.update({
    where: { id: doctorProfileId },
    data: {
      rating: Math.round((_avg.rating ?? 0) * 10) / 10,
      reviewsCount: _count,
    },
  });
}
