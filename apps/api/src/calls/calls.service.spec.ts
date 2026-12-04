import { createHmac } from 'node:crypto';
import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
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
import { JwtStrategy } from '../common/strategies/jwt.strategy';
import type { UsersService } from '../user/user.service';
import { CallsService } from './calls.service';

describe('CallsService', () => {
  const findFirstAppointment = jest.fn();
  const findFirstCall = jest.fn();
  const findUniqueOrThrowCall = jest.fn();
  const createCall = jest.fn();
  const updateManyCall = jest.fn();
  const findUniqueConversation = jest.fn();
  const queryRaw = jest.fn<Promise<{ now: Date }[]>, []>();
  const emitIncomingCall = jest.fn();
  const emitCallState = jest.fn();
  const emitAppointmentEnded = jest.fn();
  const createNotification = jest.fn();

  const tx = {
    appointment: { findFirst: findFirstAppointment },
    $queryRaw: (query: TemplateStringsArray) =>
      query.join('').includes('FOR UPDATE') ? Promise.resolve([]) : queryRaw(),
    callSession: {
      findFirst: findFirstCall,
      create: createCall,
      updateMany: updateManyCall,
      findUniqueOrThrow: findUniqueOrThrowCall,
    },
    conversation: { findUnique: findUniqueConversation },
  };

  const prisma = {
    appointment: { findFirst: findFirstAppointment },
    callSession: {
      findFirst: findFirstCall,
      findUniqueOrThrow: findUniqueOrThrowCall,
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
    {
      emitIncomingCall,
      emitCallState,
      emitAppointmentEnded,
    } as unknown as CallsBroker,
    { createNotification } as unknown as NotificationsService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (action: (client: unknown) => Promise<unknown>) => action(tx),
    );
    createNotification.mockResolvedValue({});
    updateManyCall.mockResolvedValue({ count: 0 });
  });

  it('rejects legacy room credentials at HTTP authentication before looking up the user', async () => {
    const findById = jest.fn();
    const access = new JwtStrategy(
      new ConfigService({ JWT_ACCESS_SECRET: 'unit-test-access-key' }),
      { findById } as unknown as UsersService,
    );
    const validClaims = {
      sub: 'doctor-1',
      mobile: null,
      role: 'DOCTOR' as const,
    };
    const legacyClaims = { ...validClaims, roomName: 'legacy-room' };
    await expect(access.validate(legacyClaims)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(findById).not.toHaveBeenCalled();
    findById.mockResolvedValue({ id: 'doctor-1', isActive: true });
    await expect(access.validate(validClaims)).resolves.toMatchObject({
      id: 'doctor-1',
    });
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
    expect(started.credentials).not.toHaveProperty('token');
    expect(emitIncomingCall).toHaveBeenCalledWith('doc-1', session);

    findFirstCall.mockResolvedValue({
      ...session,
      appointment: {
        patientId: 'patient-1',
        doctorProfile: { userId: 'doc-1' },
      },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);
    updateManyCall.mockResolvedValueOnce({ count: 1 });
    findUniqueOrThrowCall.mockResolvedValueOnce({
      ...session,
      status: CallStatus.ACTIVE,
      startedAt: now,
    });

    findFirstAppointment.mockResolvedValue({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate,
      status: AppointmentStatus.CONFIRMED,
      doctorProfile: { userId: 'doc-1' },
      payment: { status: PaymentStatus.COMPLETED },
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
    updateManyCall.mockResolvedValueOnce({ count: 1 });
    findUniqueOrThrowCall.mockResolvedValueOnce({
      ...session,
      status: CallStatus.ENDED,
      endedAt: now,
    });

    const ended = await service.endCall('patient-1', 'call-1');
    expect(ended.status).toBe(CallStatus.ENDED);

    findFirstAppointment.mockResolvedValue({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate,
      status: AppointmentStatus.CANCELLED,
      doctorProfile: { userId: 'doc-1' },
      payment: { status: PaymentStatus.COMPLETED },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);
    await expect(
      service.verifyOpenCallParticipant('call-1', 'doc-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('mints short-lived per-participant TURN HMAC credentials without exposing the shared secret', async () => {
    const turnSecret = 'super-strong-turn-secret-for-unit-test';
    const turnService = new CallsService(
      prisma as unknown as PrismaService,
      new ConfigService({
        CALLS_PROVIDER: 'webrtc',
        JWT_ACCESS_SECRET: 'test-secret',
        CALLS_TURN_URLS:
          'turn:turn.cure.example:3478?transport=udp,turns:turn.cure.example:5349?transport=tcp',
        CALLS_TURN_SECRET: turnSecret,
      }),
      {
        emitIncomingCall,
        emitCallState,
        emitAppointmentEnded,
      } as unknown as CallsBroker,
      { createNotification } as unknown as NotificationsService,
    );

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 60_000);
    const session = {
      id: 'call-turn-1',
      appointmentId: 'app-1',
      conversationId: 'conv-1',
      initiatedById: 'patient-1',
      callType: CallType.AUDIO,
      status: CallStatus.RINGING,
      roomName: 'cure-app-1-turn',
      startedAt: null,
      endedAt: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };

    findFirstCall.mockResolvedValue({
      ...session,
      appointment: {
        patientId: 'patient-1',
        doctorProfile: { userId: 'doc-1' },
      },
    });
    queryRaw.mockResolvedValueOnce([{ now }]);
    updateManyCall.mockResolvedValueOnce({ count: 1 });
    findUniqueOrThrowCall.mockResolvedValueOnce({
      ...session,
      status: CallStatus.ACTIVE,
      startedAt: now,
    });

    findFirstAppointment.mockResolvedValue({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate: now,
      status: AppointmentStatus.CONFIRMED,
      doctorProfile: { userId: 'doc-1' },
      payment: { status: PaymentStatus.COMPLETED },
    });
    const joined = await turnService.joinCall('doc-1', 'call-turn-1');
    expect(joined.credentials.provider).toBe('webrtc');
    if (joined.credentials.provider !== 'webrtc') {
      throw new Error('Expected webrtc credentials');
    }
    expect(joined.credentials.turnConfigured).toBe(true);
    expect(joined.credentials.expiresAt).toBeTruthy();

    const turnEntry = joined.credentials.iceServers.find(
      (entry) =>
        Array.isArray(entry.urls) &&
        entry.urls.includes('turn:turn.cure.example:3478?transport=udp'),
    );
    expect(turnEntry).toBeDefined();
    expect(turnEntry?.username).toMatch(/^\d+:doc-1$/);
    const expectedHmac = createHmac('sha1', turnSecret)
      .update(turnEntry!.username!)
      .digest('base64');
    expect(turnEntry?.credential).toBe(expectedHmac);
    expect(JSON.stringify(joined.credentials)).not.toContain(turnSecret);
  });

  it('blocks starting audio or video calls with CALL_APPOINTMENT_ENDED once completed', async () => {
    const now = new Date('2026-11-29T12:05:00Z');
    const appointmentDate = new Date('2026-11-29T12:00:00Z');
    findFirstAppointment.mockResolvedValue({
      id: 'app-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentDate,
      status: AppointmentStatus.COMPLETED,
      patient: { fullName: 'Patient One' },
      doctorProfile: { userId: 'doc-1', user: { fullName: 'Dr. One' } },
      payment: { status: PaymentStatus.COMPLETED },
    });
    queryRaw.mockResolvedValue([{ now }]);
    findFirstCall.mockResolvedValueOnce(null);

    const status = await service.getCallStatus('patient-1', 'app-1');
    expect(status).toMatchObject({
      eligible: false,
      reason: 'CALL_APPOINTMENT_ENDED',
      appointmentStatus: AppointmentStatus.COMPLETED,
    });

    await expect(
      service.startCall('patient-1', 'app-1', CallType.VIDEO),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CALL_APPOINTMENT_ENDED',
      }) as unknown,
    });

    await expect(
      service.startCall('patient-1', 'app-1', CallType.AUDIO),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CALL_APPOINTMENT_ENDED',
      }) as unknown,
    });
  });
});
