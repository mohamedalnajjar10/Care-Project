import { randomUUID } from 'node:crypto';
import type { PrismaService } from './prisma.service';

export async function withBackgroundJobLease(
  prisma: PrismaService,
  name: string,
  seconds: number,
  work: () => Promise<void>,
): Promise<void> {
  const owner = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO BackgroundJobLease (name, owner, expiresAt)
    VALUES (${name}, ${owner}, TIMESTAMPADD(SECOND, ${seconds}, UTC_TIMESTAMP(3)))
    ON DUPLICATE KEY UPDATE
      owner = IF(expiresAt <= UTC_TIMESTAMP(3), ${owner}, owner),
      expiresAt = IF(expiresAt <= UTC_TIMESTAMP(3),
        TIMESTAMPADD(SECOND, ${seconds}, UTC_TIMESTAMP(3)), expiresAt)
  `;
  const lease = await prisma.backgroundJobLease.findUnique({
    where: { name },
    select: { owner: true },
  });
  if (lease?.owner !== owner) return;

  try {
    await work();
  } finally {
    await prisma.backgroundJobLease.deleteMany({ where: { name, owner } });
  }
}
