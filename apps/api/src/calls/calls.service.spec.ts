import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AppointmentStatus,
  CallStatus,
  CallType,
  PaymentStatus,
} from '@prisma/client';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { CallsBroker } from './calls.broker';
import { CallsService } from './calls.service';

describe('CallsService', () => {
  const findFirstAppointment = jest.fn();
  const findFirstCall = jest.fn();
  const findUniqueOrThrowCall = jest.fn();
  const createCall = jest.fn();
  const updateCall = jest.fn();
  const updateManyCall = jest.fn();
  const findUniqueConversation = jest.fn();
  const queryRaw = jest.fn();
  const emitIncomingCall = jest.fn();
  const emitCallState = jest.fn();
  const createNotification = jest.fn();

  const tx = {
    callSession: { findFirst: findFirstCall, create: createCall },
    conversation: { findUnique: findUniqueConversation },
  };

  const prisma = {
    appointment: { findFirst: findFirstAppointment },
    callSession: {
      findFirst: findFirstCall,
      findUniqueOrThrow: findUniqueOrThrowCall,
      update: updateCall,
      updateMany: updateManyCall,
    },
    $queryRaw: queryRaw,
    $transaction: jest.fn((action: (client: unknown) => Promise<unknown>) =>
      action(tx),
    ),
  };

  const service = new CallsService(
    prisma as unknown as PrismaService,
    new ConfigService({
      CALLS_PROVIDER: 'webrtc',
      JWT_ACCESS_SECRET: 'test-secret',
    }),
    { emitIncomingCall, emitCallState } as unknown as CallsBroker,
    { createNotification } as unknown as NotificationsService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (action: (client: unknown) => Promise<unknown>) => action(tx),
    );
    createNotification.mockResolvedValue({});
  });

  it('rejects non-participants with 404 anti-IDOR', async () => {
    findFirstAppointment.mockResolvedValueOnce(null);
    await expect(
      service.startCall('outsider', 'app-1', CallType.VIDEO),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects calls for unpaid or unconfirmed appointments', async () => {
    const now = new Date('2026-11-29T12:00:00Z');
    findFirstAppointment.mockResolvedValueOnce({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate: now,
      status: AppointmentStatus.PENDING,
      doctorProfile: { userId: 'doc-1' },
      payment: { status: PaymentStatus.PROCESSING },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);

    await expect(
      service.startCall('patient-1', 'app-1', CallType.AUDIO),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects calls outside the [startsAt - 5m, startsAt + 30m] window', async () => {
    const appointmentDate = new Date('2026-11-29T12:00:00Z');
    const tooEarly = new Date('2026-11-29T11:50:00Z');
    findFirstAppointment.mockResolvedValueOnce({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate,
      status: AppointmentStatus.CONFIRMED,
      doctorProfile: { userId: 'doc-1' },
      payment: { status: PaymentStatus.COMPLETED },
    });
    queryRaw.mockResolvedValueOnce([{ now: tooEarly }]);

    await expect(
      service.startCall('patient-1', 'app-1', CallType.VIDEO),
    ).rejects.toThrow(ConflictException);
  });

  it('starts a call within window, transitions RINGING -> ACTIVE on join, and ENDED on end', async () => {
    const appointmentDate = new Date('2026-11-29T12:00:00Z');
    const now = new Date('2026-11-29T11:57:00Z');
    const expiresAt = new Date('2026-11-29T12:30:00Z');
    findFirstAppointment.mockResolvedValueOnce({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate,
      status: AppointmentStatus.CONFIRMED,
      doctorProfile: { userId: 'doc-1' },
      payment: { status: PaymentStatus.COMPLETED },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);
    findFirstCall.mockResolvedValueOnce(null);
    findUniqueConversation.mockResolvedValueOnce({ id: 'conv-1' });
    const session = {
      id: 'call-1',
      appointmentId: 'app-1',
      conversationId: 'conv-1',
      initiatedById: 'patient-1',
      callType: CallType.VIDEO,
      status: CallStatus.RINGING,
      roomName: 'cure-app-1-1234',
      startedAt: null,
      endedAt: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    createCall.mockResolvedValueOnce(session);

    const started = await service.startCall(
      'patient-1',
      'app-1',
      CallType.VIDEO,
    );
    expect(started.session.status).toBe(CallStatus.RINGING);
    expect(started.credentials.provider).toBe('webrtc');
    expect(emitIncomingCall).toHaveBeenCalledWith('doc-1', session);

    findFirstCall.mockResolvedValueOnce({
      ...session,
      appointment: {
        patientId: 'patient-1',
        doctorProfile: { userId: 'doc-1' },
      },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);
    updateCall.mockResolvedValueOnce({
      ...session,
      status: CallStatus.ACTIVE,
      startedAt: now,
    });

    const joined = await service.joinCall('doc-1', 'call-1');
    expect(joined.session.status).toBe(CallStatus.ACTIVE);
    expect(emitCallState).toHaveBeenCalled();

    findFirstCall.mockResolvedValueOnce({
      ...session,
      status: CallStatus.ACTIVE,
      appointment: {
        patientId: 'patient-1',
        doctorProfile: { userId: 'doc-1' },
      },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);
    updateCall.mockResolvedValueOnce({
      ...session,
      status: CallStatus.ENDED,
      endedAt: now,
    });

    const ended = await service.endCall('patient-1', 'call-1');
    expect(ended.status).toBe(CallStatus.ENDED);
  });
});
