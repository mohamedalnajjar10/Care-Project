import { BadRequestException } from '@nestjs/common';
import { AppointmentStatus, Prisma } from '@prisma/client';
import {
  calendarDay,
  calendarDayStart,
  nextCalendarDay,
} from './appointment-calendar';
import {
  AppointmentPeriod,
  AppointmentQueryDto,
  AppointmentView,
} from './dto/appointment-query.dto';

export function appointmentFilter(
  query: AppointmentQueryDto,
  now: Date,
  timeZone: string,
): Prisma.AppointmentWhereInput {
  if (query.from && query.to && query.from > query.to) {
    throw new BadRequestException(
      'The start date must be on or before the end date.',
    );
  }
  const clauses: Prisma.AppointmentWhereInput[] = [];
  if (query.appointmentId) clauses.push({ id: query.appointmentId });
  if (query.from) {
    clauses.push({
      appointmentDate: { gte: calendarDayStart(query.from, timeZone) },
    });
  }
  if (query.to) {
    clauses.push({
      appointmentDate: {
        lt: calendarDayStart(nextCalendarDay(query.to), timeZone),
      },
    });
  }
  if (query.period === AppointmentPeriod.TODAY) {
    const day = calendarDay(now, timeZone);
    clauses.push({
      appointmentDate: {
        gte: calendarDayStart(day, timeZone),
        lt: calendarDayStart(nextCalendarDay(day), timeZone),
      },
    });
  } else if (query.period === AppointmentPeriod.UPCOMING) {
    clauses.push({ appointmentDate: { gte: now } });
  } else if (query.period === AppointmentPeriod.PAST) {
    clauses.push({ appointmentDate: { lt: now } });
  }
  if (query.view === AppointmentView.ACTIVE) {
    clauses.push({
      OR: [
        {
          status: {
            in: [AppointmentStatus.CONFIRMED, AppointmentStatus.RESCHEDULED],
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
    });
  } else if (query.view === AppointmentView.COMPLETED) {
    clauses.push({ status: AppointmentStatus.COMPLETED });
  } else if (query.view === AppointmentView.HISTORY) {
    clauses.push({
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
    });
  }
  if (query.status === AppointmentStatus.EXPIRED) {
    clauses.push({
      OR: [
        { status: AppointmentStatus.EXPIRED },
        { status: AppointmentStatus.PENDING, expiresAt: { lte: now } },
      ],
    });
  } else if (query.status === AppointmentStatus.PENDING) {
    clauses.push({
      status: AppointmentStatus.PENDING,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    });
  } else if (query.status) {
    clauses.push({ status: query.status });
  }
  return { AND: clauses };
}

export function displayedStatus(
  status: AppointmentStatus,
  expiresAt: Date | null,
  now: Date,
): AppointmentStatus {
  return status === AppointmentStatus.PENDING && expiresAt && expiresAt <= now
    ? AppointmentStatus.EXPIRED
    : status;
}
