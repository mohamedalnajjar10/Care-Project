import { AppointmentStatus } from '@prisma/client';
import { appointmentFilter } from './appointment-filters';
import { AppointmentView } from './dto/appointment-query.dto';

describe('appointmentFilter view tabs', () => {
  const now = new Date('2026-12-03T01:00:00.000Z');

  it('includes confirmed, rescheduled, and non-expired pending rows in active view', () => {
    const where = appointmentFilter(
      { view: AppointmentView.ACTIVE },
      now,
      'UTC',
    );
    expect(where).toEqual({
      AND: [
        {
          OR: [
            {
              status: {
                in: [
                  AppointmentStatus.CONFIRMED,
                  AppointmentStatus.RESCHEDULED,
                ],
              },
            },
            {
              status: AppointmentStatus.PENDING,
              OR: [
                { expiresAt: { gt: now } },
                { expiresAt: null, appointmentDate: { gte: now } },
              ],
            },
          ],
        },
      ],
    });
  });

  it('filters completed view to COMPLETED appointments only', () => {
    const where = appointmentFilter(
      { view: AppointmentView.COMPLETED },
      now,
      'UTC',
    );
    expect(where).toEqual({
      AND: [{ status: AppointmentStatus.COMPLETED }],
    });
  });

  it('groups cancelled, expired, and lazily expired pending rows into history view', () => {
    const where = appointmentFilter(
      { view: AppointmentView.HISTORY },
      now,
      'UTC',
    );
    expect(where).toEqual({
      AND: [
        {
          OR: [
            {
              status: {
                in: [AppointmentStatus.CANCELLED, AppointmentStatus.EXPIRED],
              },
            },
            { status: AppointmentStatus.PENDING, expiresAt: { lte: now } },
            {
              status: AppointmentStatus.PENDING,
              expiresAt: null,
              appointmentDate: { lt: now },
            },
          ],
        },
      ],
    });
  });
});
