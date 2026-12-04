import { CallsService } from '../calls/calls.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import {
  AppointmentStatus as State,
  NotificationType,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SettlementStatus,
  UserRole,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { paymobReconciliationFailures } from '../payments/paymob-reconciliation';
import { minorUnits, refundAmount } from '../payments/payment-money';
import { ChatService } from '../chat/chat.service';
import { SettlementsService } from '../settlements/settlements.service';
import { calendarDay, operationsTimezone } from './appointment-calendar';
import { appointmentFilter, displayedStatus } from './appointment-filters';
import {
  AdminAppointmentQueryDto,
  AppointmentPeriod,
  AppointmentQueryDto,
  AppointmentView as AppointmentViewFilter,
} from './dto/appointment-query.dto';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { UpdateAppointmentDto } from './dto/update-appointment.dto';

const slotLength = 30 * 60_000;
const patientRefundWindow = 24 * 60 * 60_000;
const activeStates: State[] = [
  State.PENDING,
  State.CONFIRMED,
  State.RESCHEDULED,
];
const appointmentSelect = {
  id: true,
  patientId: true,
  doctorProfileId: true,
  appointmentDate: true,
  slotId: true,
  status: true,
  notes: true,
  cancelReason: true,
  expiresAt: true,
  quotedAmount: true,
  quotedCurrency: true,
  createdAt: true,
  updatedAt: true,
  patient: { select: { id: true, fullName: true, avatar: true } },
  doctorProfile: {
    select: {
      id: true,
      userId: true,
      hospitalName: true,
      clinicTimezone: true,
      user: { select: { id: true, fullName: true, avatar: true } },
      specialty: { select: { id: true, name: true } },
    },
  },
  payment: {
    select: {
      id: true,
      amount: true,
      currency: true,
      status: true,
      paymentMethod: true,
      refundAmount: true,
      refundedAt: true,
      completedAt: true,
    },
  },
} satisfies Prisma.AppointmentSelect;
type AppointmentView = Prisma.AppointmentGetPayload<{
  select: typeof appointmentSelect;
}>;
const adminAppointmentSelect = {
  id: true,
  appointmentDate: true,
  status: true,
  expiresAt: true,
  doctorProfile: { select: { user: { select: { fullName: true } } } },
} satisfies Prisma.AppointmentSelect;

const dashboardAppointmentSelect = {
  id: true,
  appointmentDate: true,
  status: true,
  expiresAt: true,
  patient: { select: { fullName: true } },
  payment: { select: { status: true } },
} satisfies Prisma.AppointmentSelect;

type DashboardAppointment = Prisma.AppointmentGetPayload<{
  select: typeof dashboardAppointmentSelect;
}>;
type Tx = Prisma.TransactionClient;
const slotSelect = {
  id: true,
  doctorProfileId: true,
  startsAt: true,
  endsAt: true,
  isPublished: true,
} satisfies Prisma.AppointmentSlotSelect;
type Slot = Prisma.AppointmentSlotGetPayload<{ select: typeof slotSelect }>;

@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger(AppointmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly config: ConfigService,
    @Optional() private readonly settlements?: SettlementsService,
    @Optional() private readonly chat?: ChatService,
    @Optional() private readonly calls?: CallsService,
  ) {}

  private setting(key: string, fallback: number, max: number) {
    const value = Number(this.config.get(key, fallback));
    if (!Number.isInteger(value) || value < 1 || value > max)
      throw new Error(key + ' is outside the supported range.');
    return value;
  }

  private conflict(code: string, message: string) {
    return new ConflictException({ code, message });
  }

  private async now(tx: Tx) {
    const [row] = await tx.$queryRaw<
      { now: Date }[]
    >`SELECT UTC_TIMESTAMP(3) AS now`;
    return row.now;
  }

  private async write<T>(action: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(action, {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: 8_000,
        });
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' ||
            (error.code === 'P2010' &&
              ['1213', '1205'].includes(String(error.meta?.code))));
        if (!retryable) throw error;
        if (attempt === 2)
          throw this.conflict(
            'BOOKING_BUSY',
            'The schedule is busy. Try again.',
          );
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  }

  private async lockPatient(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM \`User\` WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Patient not found.');
  }

  private async lockSlots(tx: Tx, ...ids: (string | null | undefined)[]) {
    for (const id of [
      ...new Set(ids.filter((value): value is string => Boolean(value))),
    ].sort()) {
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM AppointmentSlot WHERE id = ${id} FOR UPDATE`;
      if (!rows.length)
        throw new NotFoundException('Appointment slot not found.');
    }
  }

  private async profile(userId: string) {
    const doctor = await this.prisma.doctorProfile.findUnique({
      where: { userId },
      select: { id: true, clinicTimezone: true, bookingLeadTimeMinutes: true },
    });
    if (!doctor) throw new NotFoundException('Doctor profile not found.');
    return doctor;
  }

  private async expireReservation(tx: Tx, slotId: string, now: Date) {
    const reservation = await tx.slotReservation.findUnique({
      where: { slotId },
      select: {
        appointment: { select: { id: true, expiresAt: true, status: true } },
      },
    });
    if (!reservation) return;
    const { appointment } = reservation;
    if (
      appointment.status === State.PENDING &&
      appointment.expiresAt &&
      appointment.expiresAt <= now
    ) {
      await tx.appointment.update({
        where: { id: appointment.id },
        data: { status: State.EXPIRED },
      });
      await tx.slotReservation.deleteMany({
        where: { slotId, appointmentId: appointment.id },
      });
    }
  }

  private legacyBlock(
    slot: Slot,
    except?: string,
  ): Prisma.AppointmentWhereInput {
    return {
      id: except ? { not: except } : undefined,
      doctorProfileId: slot.doctorProfileId,
      slotId: null,
      status: { in: activeStates },
      appointmentDate: {
        gt: new Date(slot.startsAt.getTime() - slotLength),
        lt: slot.endsAt,
      },
    };
  }

  private async reservable(tx: Tx, slot: Slot, now: Date, except?: string) {
    const doctor = await tx.doctorProfile.findFirst({
      where: { id: slot.doctorProfileId, user: { isActive: true } },
      select: { bookingLeadTimeMinutes: true, consultationFee: true },
    });
    if (
      !doctor ||
      !slot.isPublished ||
      slot.startsAt <= now ||
      slot.startsAt.getTime() <
        now.getTime() + doctor.bookingLeadTimeMinutes * 60_000
    ) {
      throw this.conflict(
        'SLOT_UNAVAILABLE',
        'This time is no longer available.',
      );
    }
    await this.expireReservation(tx, slot.id, now);
    if (
      (await tx.slotReservation.findUnique({ where: { slotId: slot.id } })) ||
      (await tx.appointment.findFirst({
        where: this.legacyBlock(slot, except),
        select: { id: true },
      }))
    ) {
      throw this.conflict(
        'SLOT_UNAVAILABLE',
        'This time is no longer available.',
      );
    }
    return doctor;
  }

  private view(appointment: AppointmentView, now: Date) {
    const status = displayedStatus(
      appointment.status,
      appointment.expiresAt,
      now,
    );
    return status === appointment.status
      ? appointment
      : { ...appointment, status };
  }

  async createAppointment(
    patientId: string,
    dto: CreateAppointmentDto,
    key?: string,
  ) {
    if (key !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(key))
      throw new BadRequestException('Invalid Idempotency-Key.');
    const idempotencyKey = key?.toLowerCase();
    if (!dto.slotId && (!dto.doctorProfileId || !dto.appointmentDate)) {
      throw new BadRequestException(
        'Provide a slotId or doctorProfileId and appointmentDate.',
      );
    }
    if (dto.slotId && (!key || dto.doctorProfileId || dto.appointmentDate)) {
      throw new BadRequestException(
        'Use slotId and Idempotency-Key together, without a separate date or doctor.',
      );
    }
    const notes = dto.notes?.trim() || null;
    const date = dto.appointmentDate
      ? new Date(dto.appointmentDate)
      : undefined;
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          dto.slotId?.toLowerCase() ?? null,
          dto.doctorProfileId?.toLowerCase() ?? null,
          date?.toISOString() ?? null,
          notes,
        ]),
      )
      .digest('hex');
    return this.write(async (tx) => {
      await this.lockPatient(tx, patientId);
      if (idempotencyKey) {
        const prior = await tx.appointment.findUnique({
          where: { patientId_idempotencyKey: { patientId, idempotencyKey } },
          select: { ...appointmentSelect, requestHash: true },
        });
        if (prior) {
          const { requestHash, ...row } = prior;
          if (requestHash !== hash)
            throw this.conflict(
              'IDEMPOTENCY_KEY_REUSED',
              'This key belongs to a different request.',
            );
          const appointment = this.view(row, await this.now(tx));
          return {
            appointment,
            paymentRequired: appointment.status === State.PENDING,
            amount: appointment.quotedAmount,
          };
        }
      }
      const slot = await tx.appointmentSlot.findUnique({
        where: dto.slotId
          ? { id: dto.slotId }
          : {
              doctorProfileId_startsAt: {
                doctorProfileId: dto.doctorProfileId!,
                startsAt: date!,
              },
            },
        select: slotSelect,
      });
      if (!slot) throw new NotFoundException('Appointment slot not found.');
      await this.lockSlots(tx, slot.id);
      const current = await tx.appointmentSlot.findUniqueOrThrow({
        where: { id: slot.id },
        select: slotSelect,
      });
      const now = await this.now(tx);
      const doctor = await this.reservable(tx, current, now);
      const count = await tx.appointment.count({
        where: {
          patientId,
          status: State.PENDING,
          appointmentDate: { gt: now },
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      });
      if (count >= this.setting('BOOKING_PENDING_CAP', 2, 20)) {
        throw this.conflict(
          'PENDING_BOOKING_LIMIT',
          'Cancel a pending appointment or wait for it to expire.',
        );
      }
      const expiresAt = new Date(
        Math.min(
          now.getTime() +
            this.setting('BOOKING_HOLD_MINUTES', 15, 120) * 60_000,
          current.startsAt.getTime(),
        ),
      );
      const appointment = await tx.appointment.create({
        data: {
          patientId,
          doctorProfileId: current.doctorProfileId,
          appointmentDate: current.startsAt,
          slotId: current.id,
          expiresAt,
          notes,
          quotedAmount: doctor.consultationFee,
          quotedCurrency: 'EGP',
          idempotencyKey,
          requestHash: idempotencyKey ? hash : undefined,
        },
        select: appointmentSelect,
      });
      await tx.slotReservation.create({
        data: { slotId: current.id, appointmentId: appointment.id },
      });
      return {
        appointment,
        paymentRequired: true,
        amount: appointment.quotedAmount,
      };
    });
  }

  async availability(doctorProfileId: string) {
    const doctor = await this.prisma.doctorProfile.findFirst({
      where: { id: doctorProfileId, user: { isActive: true } },
      select: { clinicTimezone: true, bookingLeadTimeMinutes: true },
    });
    if (!doctor) throw new NotFoundException('Doctor profile not found.');
    const now = await this.now(this.prisma);
    const cutoff = new Date(
      now.getTime() + doctor.bookingLeadTimeMinutes * 60_000,
    );
    const horizon = new Date(now.getTime() + 90 * 86_400_000);
    const [slots, legacy] = await Promise.all([
      this.prisma.appointmentSlot.findMany({
        where: {
          doctorProfileId,
          isPublished: true,
          startsAt: { gt: now, gte: cutoff, lte: horizon },
          OR: [
            { reservation: null },
            {
              reservation: {
                appointment: { status: State.PENDING, expiresAt: { lte: now } },
              },
            },
          ],
        },
        orderBy: { startsAt: 'asc' },
        select: slotSelect,
      }),
      this.prisma.appointment.findMany({
        where: {
          doctorProfileId,
          slotId: null,
          status: { in: activeStates },
          appointmentDate: {
            gt: new Date(cutoff.getTime() - slotLength),
            lte: new Date(horizon.getTime() + slotLength),
          },
        },
        select: { appointmentDate: true },
      }),
    ]);
    return {
      ...doctor,
      clinicTimezone: operationsTimezone,
      slots: slots.filter(
        (slot) =>
          !legacy.some(
            ({ appointmentDate }) =>
              appointmentDate < slot.endsAt &&
              appointmentDate.getTime() + slotLength > slot.startsAt.getTime(),
          ),
      ),
    };
  }

  async doctorSchedule(userId: string) {
    const profile = await this.profile(userId);
    const slots = await this.prisma.appointmentSlot.findMany({
      where: {
        doctorProfileId: profile.id,
        startsAt: { gt: await this.now(this.prisma) },
      },
      select: slotSelect,
      orderBy: { startsAt: 'asc' },
    });
    return { ...profile, slots };
  }

  async updateScheduleSettings(
    userId: string,
    clinicTimezone: string,
    bookingLeadTimeMinutes: number,
  ) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: clinicTimezone });
    } catch {
      throw new BadRequestException(
        'Use an IANA time zone, such as Africa/Cairo.',
      );
    }
    if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(clinicTimezone))
      throw new BadRequestException('Use an IANA time zone.');
    return this.prisma.doctorProfile.update({
      where: { id: (await this.profile(userId)).id },
      data: { clinicTimezone, bookingLeadTimeMinutes },
      select: { clinicTimezone: true, bookingLeadTimeMinutes: true },
    });
  }

  async publishSlots(userId: string, starts: string[]) {
    const profile = await this.profile(userId);
    const dates = [
      ...new Set(starts.map((value) => new Date(value).getTime())),
    ].sort((a, b) => a - b);
    return this.write(async (tx) => {
      const now = await this.now(tx);
      for (const ms of dates) {
        if (
          !Number.isFinite(ms) ||
          ms <= now.getTime() ||
          ms > now.getTime() + 90 * 86_400_000 ||
          ms % slotLength !== 0
        ) {
          throw new BadRequestException(
            'Slots must start on a UTC half-hour within the next 90 days.',
          );
        }
        const startsAt = new Date(ms);
        await tx.appointmentSlot.upsert({
          where: {
            doctorProfileId_startsAt: { doctorProfileId: profile.id, startsAt },
          },
          create: {
            doctorProfileId: profile.id,
            startsAt,
            endsAt: new Date(ms + slotLength),
          },
          update: { isPublished: true },
        });
      }
      return { published: dates.length };
    });
  }

  async withdrawSlot(userId: string, slotId: string) {
    const profile = await this.profile(userId);
    return this.write(async (tx) => {
      const slot = await tx.appointmentSlot.findFirst({
        where: { id: slotId, doctorProfileId: profile.id },
        select: slotSelect,
      });
      if (!slot) throw new NotFoundException('Appointment slot not found.');
      await this.lockSlots(tx, slot.id);
      await this.expireReservation(tx, slot.id, await this.now(tx));
      if (
        (await tx.slotReservation.findUnique({ where: { slotId: slot.id } })) ||
        (await tx.appointment.findFirst({
          where: this.legacyBlock(slot),
          select: { id: true },
        }))
      ) {
        throw this.conflict(
          'SLOT_RESERVED',
          'This slot still has an active booking.',
        );
      }
      return tx.appointmentSlot.update({
        where: { id: slot.id },
        data: { isPublished: false },
        select: slotSelect,
      });
    });
  }

  @Cron('0 * * * * *', { waitForCompletion: true })
  async expirePendingAppointments() {
    const [{ acquired }] = await this.prisma.$queryRaw<
      { acquired: bigint | number | null }[]
    >`SELECT GET_LOCK(CONCAT(DATABASE(), ':cure-expire-pending-appointments'), 0) AS acquired`;
    if (Number(acquired) !== 1) return;
    try {
      const due = await this.prisma.slotReservation.findMany({
        where: {
          appointment: {
            status: State.PENDING,
            expiresAt: { lte: await this.now(this.prisma) },
          },
        },
        orderBy: [{ appointment: { expiresAt: 'asc' } }, { slotId: 'asc' }],
        take: 100,
        select: { slotId: true },
      });
      for (const { slotId } of due) {
        await this.write(async (tx) => {
          await this.lockSlots(tx, slotId);
          await this.expireReservation(tx, slotId, await this.now(tx));
        });
      }
    } finally {
      await this.prisma
        .$queryRaw`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':cure-expire-pending-appointments'))`;
    }
  }

  private async list<T extends Prisma.AppointmentSelect>(
    where: Prisma.AppointmentWhereInput,
    query: AppointmentQueryDto,
    select: T,
    timeZone = operationsTimezone,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;
    const now = await this.now(this.prisma);
    const filter: Prisma.AppointmentWhereInput = {
      AND: [where, appointmentFilter(query, now, timeZone)],
    };

    if (query.view === AppointmentViewFilter.ACTIVE) {
      const confirmedWhere: Prisma.AppointmentWhereInput = {
        AND: [filter, { status: { in: [State.CONFIRMED, State.RESCHEDULED] } }],
      };
      const pendingWhere: Prisma.AppointmentWhereInput = {
        AND: [filter, { status: State.PENDING }],
      };
      const activeOrder: Prisma.AppointmentOrderByWithRelationInput[] = [
        { appointmentDate: 'asc' },
        { id: 'asc' },
      ];
      const [confirmedTotal, pendingTotal] = await Promise.all([
        this.prisma.appointment.count({ where: confirmedWhere }),
        this.prisma.appointment.count({ where: pendingWhere }),
      ]);
      const total = confirmedTotal + pendingTotal;
      const confirmedTake =
        skip < confirmedTotal ? Math.min(limit, confirmedTotal - skip) : 0;
      const pendingSkip = Math.max(0, skip - confirmedTotal);
      const pendingTake = limit - confirmedTake;

      const [confirmedRows, pendingRows] = await Promise.all([
        confirmedTake > 0
          ? this.prisma.appointment.findMany({
              where: confirmedWhere,
              select,
              orderBy: activeOrder,
              skip,
              take: confirmedTake,
            })
          : Promise.resolve([]),
        pendingTake > 0
          ? this.prisma.appointment.findMany({
              where: pendingWhere,
              select,
              orderBy: activeOrder,
              skip: pendingSkip,
              take: pendingTake,
            })
          : Promise.resolve([]),
      ]);
      return {
        now,
        rows: [...confirmedRows, ...pendingRows],
        meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
      };
    }

    const chronological =
      query.period === AppointmentPeriod.UPCOMING ||
      query.period === AppointmentPeriod.TODAY;
    const orderBy: Prisma.AppointmentOrderByWithRelationInput[] =
      query.view === AppointmentViewFilter.HISTORY
        ? [{ updatedAt: 'desc' }, { appointmentDate: 'desc' }, { id: 'asc' }]
        : [{ appointmentDate: chronological ? 'asc' : 'desc' }, { id: 'asc' }];
    const [rows, total] = await Promise.all([
      this.prisma.appointment.findMany({
        where: filter,
        select,
        orderBy,
        skip,
        take: limit,
      }),
      this.prisma.appointment.count({ where: filter }),
    ]);
    return {
      now,
      rows,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  private async listForParticipant(
    where: Prisma.AppointmentWhereInput,
    query: AppointmentQueryDto,
    timeZone?: string,
  ) {
    const { rows, now, meta } = await this.list(
      where,
      query,
      appointmentSelect,
      timeZone,
    );
    return { data: rows.map((row) => this.view(row, now)), meta };
  }

  getPatientAppointments(patientId: string, query: AppointmentQueryDto) {
    return this.listForParticipant({ patientId }, query);
  }

  async getDoctorAppointments(userId: string, query: AppointmentQueryDto) {
    const doctor =
      query.from || query.to || query.period === AppointmentPeriod.TODAY
        ? await this.prisma.doctorProfile.findUnique({
            where: { userId },
            select: { clinicTimezone: true },
          })
        : undefined;
    return this.listForParticipant(
      { doctorProfile: { userId } },
      query,
      doctor?.clinicTimezone,
    );
  }

  async getAdminAppointments(query: AdminAppointmentQueryDto) {
    const doctor = query.doctor?.trim();
    const { rows, now, meta } = await this.list(
      doctor
        ? { doctorProfile: { user: { fullName: { contains: doctor } } } }
        : {},
      query,
      adminAppointmentSelect,
      operationsTimezone,
    );
    return {
      data: rows.map(
        ({ id, appointmentDate, status, expiresAt, doctorProfile }) => ({
          id,
          appointmentDate,
          status: displayedStatus(status, expiresAt, now),
          doctorName: doctorProfile.user.fullName,
        }),
      ),
      meta,
      timeZone: operationsTimezone,
    };
  }

  async getAdminOverview() {
    const now = await this.now(this.prisma);
    const date = calendarDay(now, operationsTimezone);
    const [yearText, monthText] = date.split('-');
    const periodYear = Number(yearText);
    const periodMonth = Number(monthText);
    const primaryCurrency = 'EGP';
    const formatMinor = (minor: number) => (minor / 100).toFixed(2);

    const [
      appointmentsToday,
      users,
      settlementsByStatusAndCurrency,
      monthSettlementTotals,
      paymentStatuses,
      legacyMixedSettlements,
    ] = await Promise.all([
      this.prisma.appointment.count({
        where: appointmentFilter(
          { period: AppointmentPeriod.TODAY },
          now,
          operationsTimezone,
        ),
      }),
      this.prisma.user.groupBy({
        by: ['role'],
        where: { isActive: true },
        _count: { _all: true },
      }),
      this.prisma.doctorSettlement.groupBy({
        by: ['status', 'currency'],
        where: {
          legacyMixedCurrency: false,
        },
        _count: { _all: true },
        _sum: {
          grossMinor: true,
          refundedMinor: true,
          retainedMinor: true,
          platformFeeMinor: true,
          netPayoutMinor: true,
        },
      }),
      this.prisma.doctorSettlement.aggregate({
        where: {
          periodYear,
          periodMonth,
          currency: primaryCurrency,
          legacyMixedCurrency: false,
        },
        _sum: {
          grossMinor: true,
          refundedMinor: true,
          platformFeeMinor: true,
          netPayoutMinor: true,
        },
      }),
      this.prisma.payment.groupBy({
        by: ['status'],
        where: {
          status: {
            in: [
              PaymentStatus.COMPLETED,
              PaymentStatus.PROCESSING,
              PaymentStatus.REFUND_PENDING,
              PaymentStatus.REFUND_FAILED,
            ],
          },
        },
        _count: { _all: true },
      }),
      this.prisma.doctorSettlement.count({
        where: { legacyMixedCurrency: true },
      }),
    ]);

    const activeUsers = (role: UserRole) =>
      users.find((row) => row.role === role)?._count._all ?? 0;

    const settlementCount = (status: SettlementStatus) =>
      settlementsByStatusAndCurrency
        .filter((row) => row.status === status)
        .reduce((sum, row) => sum + row._count._all, 0);

    const primarySettlements = settlementsByStatusAndCurrency.filter(
      (row) => row.currency === primaryCurrency,
    );

    const sumPrimaryField = (
      selector: (row: (typeof primarySettlements)[number]) => number | null,
    ) => primarySettlements.reduce((sum, row) => sum + (selector(row) ?? 0), 0);

    const statusPayout = (status: SettlementStatus) => {
      const row = primarySettlements.find((item) => item.status === status);
      return {
        count: row?._count._all ?? 0,
        amount: formatMinor(row?._sum.netPayoutMinor ?? 0),
      };
    };

    const paymentCount = (status: PaymentStatus) =>
      paymentStatuses.find((row) => row.status === status)?._count._all ?? 0;

    const draftPayout = statusPayout(SettlementStatus.DRAFT);
    const approvedPayout = statusPayout(SettlementStatus.APPROVED);
    const paidPayout = statusPayout(SettlementStatus.PAID);

    return {
      date,
      timeZone: operationsTimezone,
      appointmentsToday,
      activePatients: activeUsers(UserRole.PATIENT),
      activeDoctors: activeUsers(UserRole.DOCTOR),
      activeAdmins: activeUsers(UserRole.ADMIN),
      draftSettlements: settlementCount(SettlementStatus.DRAFT),
      approvedSettlements: settlementCount(SettlementStatus.APPROVED),
      financials: {
        currency: primaryCurrency,
        currentPeriod: { year: periodYear, month: periodMonth },
        grossCollectedAmount: formatMinor(
          sumPrimaryField((row) => row._sum.grossMinor),
        ),
        refundedAmount: formatMinor(
          sumPrimaryField((row) => row._sum.refundedMinor),
        ),
        retainedAmount: formatMinor(
          sumPrimaryField((row) => row._sum.retainedMinor),
        ),
        platformFeeAmount: formatMinor(
          sumPrimaryField((row) => row._sum.platformFeeMinor),
        ),
        doctorNetPayoutsAmount: formatMinor(
          sumPrimaryField((row) => row._sum.netPayoutMinor),
        ),
        monthGrossAmount: formatMinor(
          monthSettlementTotals._sum.grossMinor ?? 0,
        ),
        monthPlatformFeeAmount: formatMinor(
          monthSettlementTotals._sum.platformFeeMinor ?? 0,
        ),
        monthNetPayoutAmount: formatMinor(
          monthSettlementTotals._sum.netPayoutMinor ?? 0,
        ),
        monthRefundedAmount: formatMinor(
          monthSettlementTotals._sum.refundedMinor ?? 0,
        ),
        draftPayoutCount: draftPayout.count,
        draftPayoutAmount: draftPayout.amount,
        approvedPayoutCount: approvedPayout.count,
        approvedPayoutAmount: approvedPayout.amount,
        paidPayoutCount: paidPayout.count,
        paidPayoutAmount: paidPayout.amount,
        completedPayments: paymentCount(PaymentStatus.COMPLETED),
        processingPayments: paymentCount(PaymentStatus.PROCESSING),
        pendingRefundPayments: paymentCount(PaymentStatus.REFUND_PENDING),
        failedRefundPayments: paymentCount(PaymentStatus.REFUND_FAILED),
        legacyMixedSettlements,
      },
    };
  }

  async getDoctorOverview(userId: string) {
    const doctor = await this.prisma.doctorProfile.findUnique({
      where: { userId },
      select: { id: true, clinicTimezone: true },
    });
    if (!doctor) return { schedule: null };

    const now = await this.now(this.prisma);
    const today: Prisma.AppointmentWhereInput = {
      doctorProfileId: doctor.id,
      ...appointmentFilter(
        { period: AppointmentPeriod.TODAY },
        now,
        doctor.clinicTimezone,
      ),
    };
    const upcoming: Prisma.AppointmentWhereInput = {
      doctorProfileId: doctor.id,
      appointmentDate: { gte: now },
      status: { in: [State.CONFIRMED, State.RESCHEDULED] },
    };
    const orderBy = [
      { appointmentDate: 'asc' },
      { id: 'asc' },
    ] satisfies Prisma.AppointmentOrderByWithRelationInput[];
    const [next, rows, totalToday] = await Promise.all([
      this.prisma.appointment.findFirst({
        where: upcoming,
        select: dashboardAppointmentSelect,
        orderBy,
      }),
      this.prisma.appointment.findMany({
        where: today,
        select: dashboardAppointmentSelect,
        orderBy,
        take: 8,
      }),
      this.prisma.appointment.count({ where: today }),
    ]);
    const present = ({
      id,
      appointmentDate,
      status,
      expiresAt,
      patient,
      payment,
    }: DashboardAppointment) => ({
      id,
      appointmentDate,
      status: displayedStatus(status, expiresAt, now),
      patientName: patient.fullName,
      paid: payment?.status === PaymentStatus.COMPLETED,
    });
    return {
      schedule: {
        timeZone: doctor.clinicTimezone,
        date: calendarDay(now, doctor.clinicTimezone),
        asOf: now,
        next: next ? present(next) : null,
        today: rows.map(present),
        totalToday,
      },
    };
  }

  async getDoctorTodayAppointments(userId: string) {
    const doctor = await this.profile(userId);
    const now = await this.now(this.prisma);
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: doctor.clinicTimezone,
      dateStyle: 'short',
    });
    const today = day.format(now);
    const rows = await this.prisma.appointment.findMany({
      where: {
        doctorProfileId: doctor.id,
        appointmentDate: {
          gte: new Date(now.getTime() - 26 * 3_600_000),
          lt: new Date(now.getTime() + 26 * 3_600_000),
        },
        OR: [
          { status: { in: [State.CONFIRMED, State.RESCHEDULED] } },
          {
            status: State.PENDING,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        ],
      },
      select: appointmentSelect,
      orderBy: { appointmentDate: 'asc' },
    });
    return rows.filter((row) => day.format(row.appointmentDate) === today);
  }

  private async notify(
    appointment: AppointmentView,
    userId: string,
    type: NotificationType,
    message: string,
  ) {
    try {
      await this.notificationsService.createNotification({
        userId,
        type,
        title: message,
        message,
        data: { appointmentId: appointment.id },
      });
    } catch {
      this.logger.warn(
        'Could not deliver appointment notification for ' + appointment.id,
      );
    }
  }

  async updateAppointment(
    userId: string,
    id: string,
    dto: UpdateAppointmentDto,
  ) {
    if (dto.slotId && dto.appointmentDate)
      throw new BadRequestException('Choose one destination slot.');
    const updated = await this.write(async (tx) => {
      const initial = await tx.appointment.findUnique({
        where: { id },
        select: appointmentSelect,
      });
      if (!initial) throw new NotFoundException('Appointment not found.');
      const doctor = initial.doctorProfile.userId === userId;
      if (!doctor && initial.patientId !== userId)
        throw new ForbiddenException('You cannot change this appointment.');
      if (
        dto.status &&
        dto.status !== State.CANCELLED &&
        !(doctor && dto.status === State.COMPLETED)
      ) {
        throw new BadRequestException(
          'This appointment status cannot be set directly.',
        );
      }
      if (dto.status && (dto.slotId || dto.appointmentDate))
        throw new BadRequestException(
          'Change the status or reschedule in separate requests.',
        );
      await this.lockPatient(tx, initial.patientId);
      const target =
        dto.slotId || dto.appointmentDate
          ? await tx.appointmentSlot.findFirst({
              where: {
                doctorProfileId: initial.doctorProfileId,
                id: dto.slotId,
                startsAt: dto.appointmentDate
                  ? new Date(dto.appointmentDate)
                  : undefined,
              },
              select: slotSelect,
            })
          : null;
      if ((dto.slotId || dto.appointmentDate) && !target)
        throw new NotFoundException('Destination slot not found.');
      await this.lockSlots(tx, initial.slotId, target?.id);
      const current = await tx.appointment.findUniqueOrThrow({
        where: { id },
        select: appointmentSelect,
      });
      if (current.slotId !== initial.slotId)
        throw this.conflict(
          'BOOKING_CHANGED',
          'This appointment changed. Refresh and try again.',
        );
      const now = await this.now(tx);
      if (dto.status === State.CANCELLED && current.status === State.CANCELLED)
        return { appointment: current, changed: false };
      if (dto.status === State.COMPLETED && current.status === State.COMPLETED)
        return { appointment: current, changed: false };
      if (
        !activeStates.includes(current.status) ||
        this.view(current, now).status === State.EXPIRED
      ) {
        throw this.conflict(
          'BOOKING_CLOSED',
          'This appointment is no longer active.',
        );
      }
      if (target && target.id === current.slotId)
        return { appointment: current, changed: false };
      if (target && !current.slotId && current.status === State.PENDING) {
        throw this.conflict(
          'LEGACY_BOOKING_PENDING',
          'Cancel the existing reservation or complete its payment before rescheduling.',
        );
      }
      if (
        (target || dto.status === State.CANCELLED) &&
        current.appointmentDate <= now
      )
        throw this.conflict(
          'BOOKING_STARTED',
          'This appointment already started.',
        );
      if (
        dto.status === State.COMPLETED &&
        current.status !== State.CONFIRMED &&
        current.status !== State.RESCHEDULED
      ) {
        throw this.conflict(
          'BOOKING_NOT_COMPLETABLE',
          'Only a confirmed appointment can be completed.',
        );
      }
      if (dto.status === State.COMPLETED && current.appointmentDate > now) {
        throw this.conflict(
          'BOOKING_NOT_STARTED',
          'This appointment cannot be completed before its scheduled start.',
        );
      }
      const outsideRefundWindow =
        current.appointmentDate.getTime() - now.getTime() >=
        patientRefundWindow;
      const payment = current.payment;
      const paid = payment?.status === PaymentStatus.COMPLETED;
      if (target && !doctor && paid && !outsideRefundWindow) {
        throw this.conflict(
          'RESCHEDULE_WINDOW_CLOSED',
          'Paid appointments cannot be rescheduled by the patient in the last 24 hours.',
        );
      }
      if (
        dto.status === State.CANCELLED &&
        paid &&
        (doctor || outsideRefundWindow)
      ) {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: PaymentStatus.REFUND_PENDING,
            refundAmount: refundAmount(payment.amount, doctor ? 100 : 70),
            refundRequestedAt: now,
          },
        });
      }
      if (target) {
        const fresh = await tx.appointmentSlot.findUniqueOrThrow({
          where: { id: target.id },
          select: slotSelect,
        });
        await this.reservable(tx, fresh, now, current.id);
        await tx.slotReservation.deleteMany({ where: { appointmentId: id } });
        await tx.slotReservation.create({
          data: { slotId: target.id, appointmentId: id },
        });
      } else if (dto.status) {
        await tx.slotReservation.deleteMany({ where: { appointmentId: id } });
      }
      const appointment = await tx.appointment.update({
        where: { id },
        data: {
          notes: dto.notes,
          cancelReason:
            dto.status === State.CANCELLED
              ? dto.cancelReason?.trim()
              : undefined,
          status: dto.status ?? undefined,
          ...(target
            ? {
                slotId: target.id,
                appointmentDate: target.startsAt,
                expiresAt:
                  current.status === State.PENDING
                    ? new Date(
                        Math.min(
                          current.expiresAt?.getTime() ??
                            now.getTime() +
                              this.setting('BOOKING_HOLD_MINUTES', 15, 120) *
                                60_000,
                          target.startsAt.getTime(),
                        ),
                      )
                    : null,
              }
            : {}),
        },
        select: appointmentSelect,
      });
      const closedCalls =
        target || dto.status
          ? await this.calls?.closeAppointmentCallsInTx(tx, id, now)
          : undefined;
      const endedStatus =
        dto.status === State.COMPLETED || dto.status === State.CANCELLED
          ? dto.status
          : undefined;
      const chatUpdate = endedStatus
        ? await this.chat?.recordConsultationEndedInTx(tx, {
            patientId: appointment.patientId,
            doctorProfileId: appointment.doctorProfileId,
            appointmentId: appointment.id,
            actorUserId: userId,
            reason: endedStatus,
            now,
          })
        : undefined;
      return {
        appointment,
        closedCalls,
        chatUpdate,
        endedStatus,
        changed: Boolean(dto.status === State.CANCELLED || target),
      };
    });
    const participants = [
      updated.appointment.patientId,
      updated.appointment.doctorProfile.userId,
    ];
    if (updated.closedCalls?.length) {
      this.calls?.publishClosedCalls(updated.closedCalls, participants);
    }
    if (updated.endedStatus) {
      this.calls?.publishAppointmentEnded(
        updated.appointment.id,
        participants,
        updated.endedStatus,
      );
    }
    if (updated.chatUpdate) {
      this.chat?.publishConversationUpdate(updated.chatUpdate);
    }
    if (updated.changed) {
      const { appointment } = updated;
      const recipient =
        userId === appointment.patientId
          ? appointment.doctorProfile.userId
          : appointment.patientId;
      const cancelled = dto.status === State.CANCELLED;
      await this.notify(
        appointment,
        recipient,
        cancelled
          ? NotificationType.APPOINTMENT_CANCELLED
          : NotificationType.APPOINTMENT_RESCHEDULED,
        cancelled ? 'Appointment cancelled' : 'Appointment rescheduled',
      );
    }
    return updated.appointment;
  }

  reserveSandboxPayment(patientId: string, appointmentId: string) {
    return this.reserveQuotedPayment(
      patientId,
      appointmentId,
      PaymentMethod.VISA_CARD,
    );
  }

  reservePaymobPayment(patientId: string, appointmentId: string) {
    return this.reserveQuotedPayment(
      patientId,
      appointmentId,
      PaymentMethod.PAYMOB,
    );
  }

  private async reserveQuotedPayment(
    patientId: string,
    appointmentId: string,
    method: PaymentMethod,
  ) {
    return this.write(async (tx) => {
      const initial = await tx.appointment.findFirst({
        where: { id: appointmentId, patientId },
        select: { id: true },
      });
      if (!initial) throw new NotFoundException('Appointment not found.');
      await this.lockPatient(tx, patientId);
      const current = await tx.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
        select: {
          slotId: true,
          status: true,
          expiresAt: true,
          appointmentDate: true,
          quotedAmount: true,
          quotedCurrency: true,
        },
      });
      if (!current.slotId) {
        throw this.conflict(
          'CHECKOUT_NOT_AVAILABLE',
          'This booking has no published slot.',
        );
      }
      await this.lockSlots(tx, current.slotId);
      const now = await this.now(tx);
      const reservation = await tx.slotReservation.findUnique({
        where: { slotId: current.slotId },
        select: { appointmentId: true },
      });
      if (
        current.status !== State.PENDING ||
        !current.expiresAt ||
        current.expiresAt <= now ||
        current.appointmentDate <= now ||
        reservation?.appointmentId !== appointmentId
      ) {
        throw this.conflict(
          'BOOKING_CLOSED',
          'This booking is no longer payable.',
        );
      }
      if (
        !current.quotedAmount ||
        !current.quotedAmount.gt(0) ||
        (current.quotedCurrency !== 'EGP' && current.quotedCurrency !== 'USD')
      ) {
        throw this.conflict(
          'PAYMENT_QUOTE_REQUIRED',
          'A valid booking quote is required.',
        );
      }
      if (method === PaymentMethod.PAYMOB && current.quotedCurrency !== 'EGP') {
        throw this.conflict(
          'PAYMENT_QUOTE_REQUIRED',
          'An Egyptian pound booking quote is required.',
        );
      }
      const payment = await tx.payment.upsert({
        where: { appointmentId },
        update: {},
        create: {
          appointmentId,
          amount: current.quotedAmount,
          currency: current.quotedCurrency,
          paymentMethod: method,
          status: PaymentStatus.PROCESSING,
        },
        select: {
          id: true,
          amount: true,
          currency: true,
          status: true,
          paymentMethod: true,
          paymentIntentId: true,
          completedAt: true,
          paymobOrderId: true,
          paymobCheckoutUrl: true,
        },
      });
      return { ...payment, expiresAt: current.expiresAt };
    });
  }

  recordSandboxCapture(capture: {
    paymentId: string;
    intentId: string;
    amountReceived: number;
    currency: string;
  }) {
    return this.recordVerifiedCapture({
      ...capture,
      method: PaymentMethod.VISA_CARD,
      orderId: capture.intentId,
      transactionId: capture.intentId,
    });
  }

  async recordPaymobCapture(capture: {
    orderId: string;
    transactionId: string;
    amountReceived: number;
    currency: string;
    verifiedPaymentId?: string;
  }) {
    const payment = await this.prisma.payment.findUnique({
      where: { paymobOrderId: capture.orderId },
      select: { id: true },
    });
    const paymentId = payment?.id ?? capture.verifiedPaymentId;
    if (!paymentId) return;
    return this.recordVerifiedCapture({
      ...capture,
      method: PaymentMethod.PAYMOB,
      paymentId,
    });
  }

  private async recordVerifiedCapture(capture: {
    paymentId: string;
    method: PaymentMethod;
    orderId: string;
    transactionId: string;
    amountReceived: number;
    currency: string;
    verifiedPaymentId?: string;
  }) {
    const updated = await this.write(async (tx) => {
      const initial = await tx.payment.findUnique({
        where: { id: capture.paymentId },
        select: {
          appointmentId: true,
          appointment: { select: { patientId: true } },
        },
      });
      if (!initial) return null;
      await this.lockPatient(tx, initial.appointment.patientId);
      const appointment = await tx.appointment.findUniqueOrThrow({
        where: { id: initial.appointmentId },
        select: appointmentSelect,
      });
      await this.lockSlots(tx, appointment.slotId);
      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: capture.paymentId },
        select: {
          amount: true,
          currency: true,
          status: true,
          paymentMethod: true,
          paymentIntentId: true,
          paymobOrderId: true,
          checkoutStartedAt: true,
          completedAt: true,
          failureReason: true,
        },
      });
      const orderId =
        capture.method === PaymentMethod.PAYMOB
          ? payment.paymobOrderId
          : payment.paymentIntentId;
      const canBindPaymobOrder =
        capture.method === PaymentMethod.PAYMOB &&
        capture.verifiedPaymentId === capture.paymentId &&
        orderId === null &&
        payment.checkoutStartedAt !== null;
      if (
        payment.paymentMethod !== capture.method ||
        (orderId !== capture.orderId && !canBindPaymobOrder) ||
        minorUnits(payment.amount) !== capture.amountReceived ||
        payment.currency !== capture.currency
      ) {
        throw this.conflict(
          'PAYMENT_DETAILS_MISMATCH',
          'Could not match the verified payment.',
        );
      }
      const latePaymobCapture =
        capture.method === PaymentMethod.PAYMOB &&
        payment.status === PaymentStatus.FAILED &&
        (payment.failureReason === paymobReconciliationFailures.declined ||
          payment.failureReason === paymobReconciliationFailures.expired);
      if (
        payment.completedAt ||
        (payment.status !== PaymentStatus.PROCESSING && !latePaymobCapture)
      ) {
        return null;
      }

      const now = await this.now(tx);
      if (appointment.slotId)
        await this.expireReservation(tx, appointment.slotId, now);
      const current = await tx.appointment.findUniqueOrThrow({
        where: { id: appointment.id },
        select: { status: true, expiresAt: true },
      });
      const reservation = await tx.slotReservation.findUnique({
        where: { appointmentId: appointment.id },
        select: { slotId: true },
      });
      const canConfirm =
        !latePaymobCapture &&
        current.status === State.PENDING &&
        !!current.expiresAt &&
        current.expiresAt > now &&
        appointment.appointmentDate > now &&
        !!appointment.slotId &&
        reservation?.slotId === appointment.slotId;
      const captured = await tx.payment.updateMany({
        where: {
          id: capture.paymentId,
          status: payment.status,
          completedAt: null,
          ...(capture.method === PaymentMethod.PAYMOB
            ? {
                OR: [
                  { paymobOrderId: capture.orderId },
                  ...(canBindPaymobOrder ? [{ paymobOrderId: null }] : []),
                ],
              }
            : {}),
        },
        data: {
          transactionId: capture.transactionId,
          ...(canBindPaymobOrder ? { paymobOrderId: capture.orderId } : {}),
          completedAt: now,
          failureReason: null,
          status: canConfirm
            ? PaymentStatus.COMPLETED
            : PaymentStatus.REFUND_PENDING,
          ...(canConfirm
            ? {}
            : { refundAmount: payment.amount, refundRequestedAt: now }),
        },
      });
      if (!captured.count) {
        throw this.conflict(
          'PAYMENT_DETAILS_MISMATCH',
          'Could not match the verified payment.',
        );
      }
      if (!canConfirm) return null;
      await this.settlements?.recordCaptureInTx(tx, {
        paymentId: capture.paymentId,
        appointmentId: appointment.id,
        doctorProfileId: appointment.doctorProfileId,
        clinicTimezone: appointment.doctorProfile.clinicTimezone,
        currency: payment.currency,
        amountMinor: capture.amountReceived,
        occurredAt: now,
      });
      const conversation = await this.chat?.ensureConversationInTx(tx, {
        patientId: appointment.patientId,
        doctorProfileId: appointment.doctorProfileId,
      });
      const confirmed = await tx.appointment.update({
        where: { id: appointment.id },
        data: { status: State.CONFIRMED, expiresAt: null },
        select: appointmentSelect,
      });
      return {
        appointment: confirmed,
        conversationId: conversation?.id ?? null,
      };
    });
    if (!updated) return;
    if (updated.conversationId) {
      this.chat?.publishConversationReopened({
        conversationId: updated.conversationId,
        patientId: updated.appointment.patientId,
        doctorUserId: updated.appointment.doctorProfile.userId,
        appointmentId: updated.appointment.id,
        appointmentDate: updated.appointment.appointmentDate,
        appointmentStatus: updated.appointment.status,
      });
    }
    await this.notify(
      updated.appointment,
      updated.appointment.doctorProfile.userId,
      NotificationType.APPOINTMENT_CONFIRMED,
      'Appointment confirmed',
    );
    await this.notify(
      updated.appointment,
      updated.appointment.patientId,
      NotificationType.APPOINTMENT_CONFIRMED,
      'Appointment confirmed',
    );
  }
}
