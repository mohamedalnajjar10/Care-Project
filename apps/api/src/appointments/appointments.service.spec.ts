import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AppointmentStatus as State,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SettlementStatus,
  UserRole,
} from '@prisma/client';
import type { CallsService } from '../calls/calls.service';
import type { ChatService } from '../chat/chat.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { SettlementsService } from '../settlements/settlements.service';
import { AppointmentsService } from './appointments.service';

describe('AppointmentsService', () => {
  const now = new Date('2026-11-29T10:00:00.000Z');
  const slotStart = new Date('2026-12-02T10:00:00.000Z');
  const slotEnd = new Date('2026-12-02T10:30:00.000Z');

  const queryRaw = jest.fn();
  const appointmentFindUnique = jest.fn();
  const appointmentFindUniqueOrThrow = jest.fn();
  const appointmentFindFirst = jest.fn();
  const appointmentFindMany = jest.fn();
  const appointmentCount = jest.fn();
  const appointmentCreate = jest.fn();
  const appointmentUpdate = jest.fn();
  const slotFindUnique = jest.fn();
  const slotFindUniqueOrThrow = jest.fn();
  const slotFindFirst = jest.fn();
  const slotFindMany = jest.fn();
  const slotUpsert = jest.fn();
  const slotUpdate = jest.fn();
  const reservationFindUnique = jest.fn();
  const reservationFindMany = jest.fn();
  const reservationCreate = jest.fn();
  const reservationDeleteMany = jest.fn();
  const doctorFindFirst = jest.fn();
  const doctorFindUnique = jest.fn();
  const paymentUpsert = jest.fn();
  const paymentUpdate = jest.fn();
  const paymentUpdateMany = jest.fn();
  const paymentFindUnique = jest.fn();
  const paymentFindUniqueOrThrow = jest.fn();
  const paymentGroupBy = jest.fn();
  const userGroupBy = jest.fn();
  const settlementGroupBy = jest.fn();
  const settlementAggregate = jest.fn();
  const settlementCount = jest.fn();
  const createNotification = jest.fn();
  const recordCaptureInTx = jest.fn();
  const ensureConversationInTx = jest.fn();
  const recordConsultationEndedInTx = jest.fn();
  const publishConversationUpdate = jest.fn();
  const publishConversationReopened = jest.fn();
  const closeAppointmentCallsInTx = jest.fn();
  const publishClosedCalls = jest.fn();
  const publishAppointmentEnded = jest.fn();

  const tx = {
    $queryRaw: queryRaw,
    appointment: {
      findUnique: appointmentFindUnique,
      findUniqueOrThrow: appointmentFindUniqueOrThrow,
      findFirst: appointmentFindFirst,
      findMany: appointmentFindMany,
      count: appointmentCount,
      create: appointmentCreate,
      update: appointmentUpdate,
    },
    appointmentSlot: {
      findUnique: slotFindUnique,
      findUniqueOrThrow: slotFindUniqueOrThrow,
      findFirst: slotFindFirst,
      findMany: slotFindMany,
      upsert: slotUpsert,
      update: slotUpdate,
    },
    slotReservation: {
      findUnique: reservationFindUnique,
      findMany: reservationFindMany,
      create: reservationCreate,
      deleteMany: reservationDeleteMany,
    },
    doctorProfile: {
      findFirst: doctorFindFirst,
      findUnique: doctorFindUnique,
    },
    payment: {
      upsert: paymentUpsert,
      update: paymentUpdate,
      updateMany: paymentUpdateMany,
      findUnique: paymentFindUnique,
      findUniqueOrThrow: paymentFindUniqueOrThrow,
      groupBy: paymentGroupBy,
    },
    user: {
      groupBy: userGroupBy,
    },
    doctorSettlement: {
      groupBy: settlementGroupBy,
      aggregate: settlementAggregate,
      count: settlementCount,
    },
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn((action: (client: unknown) => Promise<unknown>) =>
      action(tx),
    ),
  };

  const service = new AppointmentsService(
    prisma as unknown as PrismaService,
    { createNotification } as unknown as NotificationsService,
    new ConfigService({
      BOOKING_PENDING_CAP: '2',
      BOOKING_HOLD_MINUTES: '15',
    }),
    { recordCaptureInTx } as unknown as SettlementsService,
    {
      ensureConversationInTx,
      recordConsultationEndedInTx,
      publishConversationUpdate,
      publishConversationReopened,
    } as unknown as ChatService,
    {
      closeAppointmentCallsInTx,
      publishClosedCalls,
      publishAppointmentEnded,
    } as unknown as CallsService,
  );

  const slot = {
    id: 'slot-1',
    doctorProfileId: 'doc-prof-1',
    startsAt: slotStart,
    endsAt: slotEnd,
    isPublished: true,
  };

  const baseAppointment = {
    id: 'app-1',
    patientId: 'patient-1',
    doctorProfileId: 'doc-prof-1',
    appointmentDate: slotStart,
    slotId: 'slot-1',
    status: State.PENDING,
    notes: null,
    cancelReason: null,
    expiresAt: new Date(now.getTime() + 15 * 60_000),
    quotedAmount: new Prisma.Decimal('200.00'),
    quotedCurrency: 'EGP',
    createdAt: now,
    updatedAt: now,
    patient: { id: 'patient-1', fullName: 'Patient One', avatar: null },
    doctorProfile: {
      id: 'doc-prof-1',
      userId: 'doc-user-1',
      hospitalName: 'Cairo Clinic',
      clinicTimezone: 'Africa/Cairo',
      user: { id: 'doc-user-1', fullName: 'Dr. Test', avatar: null },
      specialty: { id: 'spec-1', name: 'Cardiology' },
    },
    payment: null,
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (action: (client: unknown) => Promise<unknown>) => action(tx),
    );
    queryRaw.mockResolvedValue([{ now }]);
    createNotification.mockResolvedValue({});
  });

  it('rejects malformed Idempotency-Key and mixed slotId/date payloads', async () => {
    await expect(
      service.createAppointment('patient-1', { slotId: 'slot-1' }, 'bad key!'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createAppointment(
        'patient-1',
        { slotId: 'slot-1', doctorProfileId: 'doc-1' },
        'valid-key',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('replays identical case-insensitive idempotent bookings and returns EXPIRED when elapsed', async () => {
    const expiredPrior = {
      ...baseAppointment,
      expiresAt: new Date(now.getTime() - 1_000),
      requestHash: expect.any(String) as string,
    };
    const createdCopy = { ...baseAppointment };
    slotFindUnique.mockResolvedValue(slot);
    slotFindUniqueOrThrow.mockResolvedValue(slot);
    doctorFindFirst.mockResolvedValue({
      bookingLeadTimeMinutes: 60,
      consultationFee: new Prisma.Decimal('200.00'),
    });
    reservationFindUnique.mockResolvedValue(null);
    appointmentFindFirst.mockResolvedValue(null);
    appointmentCount.mockResolvedValue(0);
    appointmentCreate.mockResolvedValue(createdCopy);

    const first = await service.createAppointment(
      'patient-1',
      { slotId: 'slot-1' },
      'Key-Abc',
    );
    expect(first.paymentRequired).toBe(true);
    expect(appointmentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          quotedCurrency: 'EGP',
          idempotencyKey: 'key-abc',
        }) as unknown,
      }),
    );

    const createCall = appointmentCreate.mock.calls[0] as [
      { data: { requestHash: string } },
    ];
    const savedHash = createCall[0].data.requestHash;
    appointmentFindUnique.mockResolvedValueOnce({
      ...expiredPrior,
      requestHash: savedHash,
    });
    const replay = await service.createAppointment(
      'patient-1',
      { slotId: 'slot-1' },
      'KEY-ABC',
    );
    expect(replay.appointment.status).toBe(State.EXPIRED);
    expect(replay.paymentRequired).toBe(false);

    appointmentFindUnique.mockResolvedValueOnce({
      ...expiredPrior,
      requestHash: savedHash,
    });
    await expect(
      service.createAppointment('patient-1', { slotId: 'slot-2' }, 'KEY-ABC'),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces BOOKING_PENDING_CAP boundary at cap = 2', async () => {
    slotFindUnique.mockResolvedValue(slot);
    slotFindUniqueOrThrow.mockResolvedValue(slot);
    doctorFindFirst.mockResolvedValue({
      bookingLeadTimeMinutes: 60,
      consultationFee: new Prisma.Decimal('200.00'),
    });
    reservationFindUnique.mockResolvedValue(null);
    appointmentFindFirst.mockResolvedValue(null);
    appointmentCount.mockResolvedValueOnce(2);

    await expect(
      service.createAppointment('patient-1', { slotId: 'slot-1' }, 'cap-key'),
    ).rejects.toThrow(ConflictException);
  });

  it('validates 30-minute UTC slot alignment and 90-day publish horizon', async () => {
    doctorFindUnique.mockResolvedValue({
      id: 'doc-prof-1',
      clinicTimezone: 'Africa/Cairo',
      bookingLeadTimeMinutes: 60,
    });

    await expect(
      service.publishSlots('doc-user-1', ['2026-12-02T10:15:00.000Z']),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.publishSlots('doc-user-1', ['2027-04-01T10:00:00.000Z']),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.publishSlots('doc-user-1', [slotStart.toISOString()]),
    ).resolves.toEqual({ published: 1 });
    expect(slotUpsert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['patient', 48, '140.00', true],
    ['patient', 12, null, false],
    ['doctor', 12, '200.00', true],
  ] as const)(
    'applies cancellation refund rules for %s at %ih',
    async (actor, hoursAhead, expectedRefund, expectRefundPending) => {
      const visitAt = new Date(now.getTime() + hoursAhead * 3_600_000);
      const paidAppointment = {
        ...baseAppointment,
        status: State.CONFIRMED,
        expiresAt: null,
        appointmentDate: visitAt,
        payment: {
          id: 'pay-1',
          amount: new Prisma.Decimal('200.00'),
          currency: 'EGP',
          status: PaymentStatus.COMPLETED,
          paymentMethod: PaymentMethod.PAYMOB,
          refundAmount: null,
          refundedAt: null,
          completedAt: now,
        },
      };
      appointmentFindUnique.mockResolvedValueOnce(paidAppointment);
      appointmentFindUniqueOrThrow.mockResolvedValueOnce(paidAppointment);
      appointmentUpdate.mockResolvedValueOnce({
        ...paidAppointment,
        status: State.CANCELLED,
      });

      const userId = actor === 'doctor' ? 'doc-user-1' : 'patient-1';
      await service.updateAppointment(userId, 'app-1', {
        status: State.CANCELLED,
      });

      if (expectRefundPending) {
        expect(paymentUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 'pay-1' },
            data: expect.objectContaining({
              status: PaymentStatus.REFUND_PENDING,
              refundAmount: new Prisma.Decimal(expectedRefund),
            }) as unknown,
          }),
        );
      } else {
        expect(paymentUpdate).not.toHaveBeenCalled();
      }
    },
  );

  it('blocks patient rescheduling a paid visit within 24 hours and non-owners', async () => {
    const within24h = new Date(now.getTime() + 6 * 3_600_000);
    const paidSoon = {
      ...baseAppointment,
      status: State.CONFIRMED,
      expiresAt: null,
      appointmentDate: within24h,
      payment: {
        id: 'pay-1',
        amount: new Prisma.Decimal('200.00'),
        currency: 'EGP',
        status: PaymentStatus.COMPLETED,
        paymentMethod: PaymentMethod.PAYMOB,
        refundAmount: null,
        refundedAt: null,
        completedAt: now,
      },
    };

    appointmentFindUnique.mockResolvedValueOnce(paidSoon);
    await expect(
      service.updateAppointment('stranger', 'app-1', {
        status: State.CANCELLED,
      }),
    ).rejects.toThrow(ForbiddenException);

    appointmentFindUnique.mockResolvedValueOnce(paidSoon);
    slotFindFirst.mockResolvedValueOnce({
      ...slot,
      id: 'slot-2',
      startsAt: new Date(within24h.getTime() + 3_600_000),
      endsAt: new Date(within24h.getTime() + 5_400_000),
    });
    appointmentFindUniqueOrThrow.mockResolvedValueOnce(paidSoon);

    await expect(
      service.updateAppointment('patient-1', 'app-1', { slotId: 'slot-2' }),
    ).rejects.toThrow(ConflictException);
  });

  it('records settlement capture and opens chat conversation atomically on verified payment', async () => {
    paymentUpdateMany.mockResolvedValue({ count: 1 });
    appointmentUpdate.mockResolvedValue({
      ...baseAppointment,
      status: State.CONFIRMED,
      expiresAt: null,
    });
    paymentFindUnique
      .mockResolvedValueOnce({ id: 'pay-1' })
      .mockResolvedValueOnce({
        appointmentId: 'app-1',
        appointment: { patientId: 'patient-1' },
      });
    appointmentFindUniqueOrThrow
      .mockResolvedValueOnce(baseAppointment)
      .mockResolvedValueOnce({
        status: State.PENDING,
        expiresAt: new Date(now.getTime() + 60_000),
      });
    paymentFindUniqueOrThrow.mockResolvedValueOnce({
      amount: new Prisma.Decimal('200.00'),
      currency: 'EGP',
      status: PaymentStatus.PROCESSING,
      paymentMethod: PaymentMethod.PAYMOB,
      paymentIntentId: null,
      paymobOrderId: 'order-1',
      completedAt: null,
    });
    reservationFindUnique
      .mockResolvedValueOnce({
        appointment: {
          id: 'app-1',
          expiresAt: new Date(now.getTime() + 60_000),
          status: State.PENDING,
        },
      })
      .mockResolvedValueOnce({ slotId: 'slot-1' });

    await service.recordPaymobCapture({
      orderId: 'order-1',
      transactionId: 'tx-1',
      amountReceived: 20000,
      currency: 'EGP',
    });

    expect(recordCaptureInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        paymentId: 'pay-1',
        amountMinor: 20000,
        currency: 'EGP',
      }),
    );
    expect(ensureConversationInTx).toHaveBeenCalledWith(tx, {
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
    });
  });

  it('aggregates financial metrics, payout pipeline, and payment alerts in admin overview', async () => {
    appointmentCount.mockResolvedValueOnce(6);
    userGroupBy.mockResolvedValueOnce([
      { role: UserRole.PATIENT, _count: { _all: 40 } },
      { role: UserRole.DOCTOR, _count: { _all: 8 } },
      { role: UserRole.ADMIN, _count: { _all: 2 } },
    ]);
    settlementGroupBy.mockResolvedValueOnce([
      {
        status: SettlementStatus.DRAFT,
        currency: 'EGP',
        _count: { _all: 2 },
        _sum: {
          grossMinor: 100000,
          refundedMinor: 10000,
          retainedMinor: 90000,
          platformFeeMinor: 2700,
          netPayoutMinor: 87300,
        },
      },
      {
        status: SettlementStatus.APPROVED,
        currency: 'EGP',
        _count: { _all: 1 },
        _sum: {
          grossMinor: 50000,
          refundedMinor: 0,
          retainedMinor: 50000,
          platformFeeMinor: 1500,
          netPayoutMinor: 48500,
        },
      },
      {
        status: SettlementStatus.PAID,
        currency: 'EGP',
        _count: { _all: 3 },
        _sum: {
          grossMinor: 200000,
          refundedMinor: 20000,
          retainedMinor: 180000,
          platformFeeMinor: 5400,
          netPayoutMinor: 174600,
        },
      },
    ]);
    settlementAggregate.mockResolvedValueOnce({
      _sum: {
        grossMinor: 100000,
        refundedMinor: 10000,
        platformFeeMinor: 2700,
        netPayoutMinor: 87300,
      },
    });
    paymentGroupBy.mockResolvedValueOnce([
      { status: PaymentStatus.COMPLETED, _count: { _all: 14 } },
      { status: PaymentStatus.PROCESSING, _count: { _all: 1 } },
      { status: PaymentStatus.REFUND_PENDING, _count: { _all: 2 } },
      { status: PaymentStatus.REFUND_FAILED, _count: { _all: 1 } },
    ]);
    settlementCount.mockResolvedValueOnce(0);

    const overview = await service.getAdminOverview();

    expect(overview).toEqual({
      date: '2026-11-29',
      timeZone: 'Africa/Cairo',
      appointmentsToday: 6,
      activePatients: 40,
      activeDoctors: 8,
      activeAdmins: 2,
      draftSettlements: 2,
      approvedSettlements: 1,
      financials: {
        currency: 'EGP',
        currentPeriod: { year: 2026, month: 11 },
        grossCollectedAmount: '3500.00',
        refundedAmount: '300.00',
        retainedAmount: '3200.00',
        platformFeeAmount: '96.00',
        doctorNetPayoutsAmount: '3104.00',
        monthGrossAmount: '1000.00',
        monthPlatformFeeAmount: '27.00',
        monthNetPayoutAmount: '873.00',
        monthRefundedAmount: '100.00',
        draftPayoutCount: 2,
        draftPayoutAmount: '873.00',
        approvedPayoutCount: 1,
        approvedPayoutAmount: '485.00',
        paidPayoutCount: 3,
        paidPayoutAmount: '1746.00',
        completedPayments: 14,
        processingPayments: 1,
        pendingRefundPayments: 2,
        failedRefundPayments: 1,
        legacyMixedSettlements: 0,
      },
    });
  });

  it('rejects completing a future appointment before mutating the visit or communications', async () => {
    const futureVisit = {
      ...baseAppointment,
      status: State.CONFIRMED,
      expiresAt: null,
      appointmentDate: new Date(now.getTime() + 10 * 60_000),
    };
    appointmentFindUnique.mockResolvedValueOnce(futureVisit);
    appointmentFindUniqueOrThrow.mockResolvedValueOnce(futureVisit);

    await expect(
      service.updateAppointment('doc-user-1', 'app-1', {
        status: State.COMPLETED,
      }),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_NOT_STARTED' },
    });
    expect(appointmentUpdate).not.toHaveBeenCalled();
    expect(reservationDeleteMany).not.toHaveBeenCalled();
    expect(closeAppointmentCallsInTx).not.toHaveBeenCalled();
    expect(recordConsultationEndedInTx).not.toHaveBeenCalled();
  });

  it('allows the owning doctor to end an active confirmed consultation early, closing calls and chat atomically', async () => {
    const activeVisit = {
      ...baseAppointment,
      status: State.CONFIRMED,
      expiresAt: null,
      appointmentDate: new Date(now.getTime() - 10 * 60_000),
      payment: {
        id: 'pay-1',
        amount: new Prisma.Decimal('200.00'),
        currency: 'EGP',
        status: PaymentStatus.COMPLETED,
        paymentMethod: PaymentMethod.PAYMOB,
        refundAmount: null,
        refundedAt: null,
        completedAt: now,
      },
    };
    const completedVisit = { ...activeVisit, status: State.COMPLETED };
    const closedCall = { id: 'call-1', status: 'ENDED' };
    const chatUpdate = {
      conversationId: 'conv-1',
      recipients: ['patient-1', 'doc-user-1'],
      systemMessage: { id: 'sys-1', type: 'SYSTEM', body: 'Ended' },
      access: {
        canSendMessages: false,
        closedReason: 'CONSULTATION_ENDED',
        activeAppointmentId: null,
        activeAppointmentDate: null,
        activeAppointmentStatus: null,
      },
    };

    appointmentFindUnique.mockResolvedValueOnce(activeVisit);
    appointmentFindUniqueOrThrow.mockResolvedValueOnce(activeVisit);
    appointmentUpdate.mockResolvedValueOnce(completedVisit);
    closeAppointmentCallsInTx.mockResolvedValueOnce([closedCall]);
    recordConsultationEndedInTx.mockResolvedValueOnce(chatUpdate);

    const result = await service.updateAppointment('doc-user-1', 'app-1', {
      status: State.COMPLETED,
    });

    expect(result.status).toBe(State.COMPLETED);
    expect(reservationDeleteMany).toHaveBeenCalledWith({
      where: { appointmentId: 'app-1' },
    });
    expect(closeAppointmentCallsInTx).toHaveBeenCalledWith(tx, 'app-1', now);
    expect(recordConsultationEndedInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        patientId: 'patient-1',
        doctorProfileId: 'doc-prof-1',
        appointmentId: 'app-1',
        actorUserId: 'doc-user-1',
        reason: State.COMPLETED,
        now,
      }),
    );
    expect(publishClosedCalls).toHaveBeenCalledWith(
      [closedCall],
      ['patient-1', 'doc-user-1'],
    );
    expect(publishAppointmentEnded).toHaveBeenCalledWith(
      'app-1',
      ['patient-1', 'doc-user-1'],
      State.COMPLETED,
    );
    expect(publishConversationUpdate).toHaveBeenCalledWith(chatUpdate);
  });

  it('rejects patient completing an appointment and rejects completing pending appointments', async () => {
    const confirmedVisit = {
      ...baseAppointment,
      status: State.CONFIRMED,
      expiresAt: null,
    };
    appointmentFindUnique.mockResolvedValueOnce(confirmedVisit);
    await expect(
      service.updateAppointment('patient-1', 'app-1', {
        status: State.COMPLETED,
      }),
    ).rejects.toThrow(BadRequestException);

    appointmentFindUnique.mockResolvedValueOnce(baseAppointment);
    appointmentFindUniqueOrThrow.mockResolvedValueOnce(baseAppointment);
    await expect(
      service.updateAppointment('doc-user-1', 'app-1', {
        status: State.COMPLETED,
      }),
    ).rejects.toThrow(ConflictException);
  });
});
