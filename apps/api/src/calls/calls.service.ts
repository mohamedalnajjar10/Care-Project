import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import {
  AppointmentStatus,
  CallStatus,
  CallType,
  NotificationType,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { createHmac, randomUUID } from 'node:crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { CallsBroker } from './calls.broker';

export const CALL_EARLY_WINDOW_MS = 5 * 60_000;
export const CALL_DURATION_WINDOW_MS = 30 * 60_000;

const callSessionSelect = {
  id: true,
  appointmentId: true,
  conversationId: true,
  initiatedById: true,
  callType: true,
  status: true,
  roomName: true,
  startedAt: true,
  endedAt: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CallSessionSelect;

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function signHs256Jwt(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64Url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly broker: CallsBroker,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async dbNow(
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const [row] = await tx.$queryRaw<
      { now: Date }[]
    >`SELECT UTC_TIMESTAMP(3) AS now`;
    return row.now;
  }

  private async verifyAppointmentContext(
    appointmentId: string,
    userId: string,
  ) {
    const appointment = await this.prisma.appointment.findFirst({
      where: {
        id: appointmentId,
        OR: [{ patientId: userId }, { doctorProfile: { userId } }],
      },
      select: {
        id: true,
        patientId: true,
        doctorProfileId: true,
        appointmentDate: true,
        status: true,
        doctorProfile: { select: { userId: true } },
        payment: { select: { status: true } },
      },
    });
    if (!appointment) {
      throw new NotFoundException('Appointment not found.');
    }

    const now = await this.dbNow();
    const windowStart = new Date(
      appointment.appointmentDate.getTime() - CALL_EARLY_WINDOW_MS,
    );
    const windowEnd = new Date(
      appointment.appointmentDate.getTime() + CALL_DURATION_WINDOW_MS,
    );
    const paid = appointment.payment?.status === PaymentStatus.COMPLETED;
    const confirmed =
      appointment.status === AppointmentStatus.CONFIRMED ||
      appointment.status === AppointmentStatus.RESCHEDULED;
    const inWindow = now >= windowStart && now <= windowEnd;
    const recipientId =
      appointment.patientId === userId
        ? appointment.doctorProfile.userId
        : appointment.patientId;

    return {
      appointment,
      now,
      windowStart,
      windowEnd,
      paid,
      confirmed,
      inWindow,
      recipientId,
    };
  }

  private mintCredentials(roomName: string, userId: string, expiresAt: Date) {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = Math.max(
      nowSec + 60,
      Math.floor(expiresAt.getTime() / 1000),
    );
    const provider = this.config.get<string>('CALLS_PROVIDER', 'webrtc');
    if (provider === 'livekit') {
      const url = this.config.getOrThrow<string>('LIVEKIT_URL');
      const apiKey = this.config.getOrThrow<string>('LIVEKIT_API_KEY');
      const apiSecret = this.config.getOrThrow<string>('LIVEKIT_API_SECRET');
      const token = signHs256Jwt(
        {
          iss: apiKey,
          sub: userId,
          nbf: nowSec,
          exp: expSec,
          video: {
            roomJoin: true,
            room: roomName,
            canPublish: true,
            canSubscribe: true,
          },
        },
        apiSecret,
      );
      return {
        provider: 'livekit' as const,
        url,
        roomName,
        token,
      };
    }

    let iceServers: { urls: string | string[] }[] = [
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    const customIce = this.config.get<string>('CALLS_ICE_SERVERS_JSON');
    if (customIce) {
      try {
        const parsed = JSON.parse(customIce) as unknown;
        if (Array.isArray(parsed)) {
          iceServers = parsed as { urls: string | string[] }[];
        }
      } catch {
        this.logger.warn('Ignoring invalid CALLS_ICE_SERVERS_JSON value.');
      }
    }
    const secret =
      this.config.get<string>('JWT_ACCESS_SECRET') || 'local-call-secret';
    const token = signHs256Jwt({ sub: userId, roomName, exp: expSec }, secret);
    return {
      provider: 'webrtc' as const,
      signalNamespace: '/calls',
      roomName,
      iceServers,
      token,
    };
  }

  async getCallStatus(userId: string, appointmentId: string) {
    const context = await this.verifyAppointmentContext(appointmentId, userId);
    const latest = await this.prisma.callSession.findFirst({
      where: { appointmentId },
      orderBy: [{ createdAt: 'desc' }],
      select: callSessionSelect,
    });
    const eligible = context.paid && context.confirmed && context.inWindow;
    const reason =
      !context.paid || !context.confirmed
        ? 'CALL_PAYMENT_REQUIRED'
        : !context.inWindow
          ? 'CALL_WINDOW_CLOSED'
          : null;

    return {
      eligible,
      reason,
      windowStart: context.windowStart,
      windowEnd: context.windowEnd,
      session: latest,
    };
  }

  async startCall(userId: string, appointmentId: string, callType: CallType) {
    const context = await this.verifyAppointmentContext(appointmentId, userId);
    if (!context.paid || !context.confirmed) {
      throw new ConflictException({
        code: 'CALL_PAYMENT_REQUIRED',
        message:
          'Calls are available only for confirmed and paid appointments.',
      });
    }
    if (!context.inWindow) {
      throw new ConflictException({
        code: 'CALL_WINDOW_CLOSED',
        message:
          'Calls open 5 minutes before the appointment and close 30 minutes after start.',
      });
    }

    const { session, created } = await this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.callSession.findFirst({
          where: {
            appointmentId,
            status: { in: [CallStatus.RINGING, CallStatus.ACTIVE] },
            expiresAt: { gt: context.now },
          },
          select: callSessionSelect,
        });
        if (existing) {
          return { session: existing, created: false };
        }
        const conversation = await tx.conversation.findUnique({
          where: {
            patientId_doctorProfileId: {
              patientId: context.appointment.patientId,
              doctorProfileId: context.appointment.doctorProfileId,
            },
          },
          select: { id: true },
        });
        const createdSession = await tx.callSession.create({
          data: {
            appointmentId,
            conversationId: conversation?.id ?? null,
            initiatedById: userId,
            callType,
            status: CallStatus.RINGING,
            roomName: `cure-${appointmentId}-${randomUUID().slice(0, 8)}`,
            expiresAt: context.windowEnd,
          },
          select: callSessionSelect,
        });
        return { session: createdSession, created: true };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );

    if (created) {
      this.broker.emitIncomingCall(context.recipientId, session);
      if (this.notifications) {
        await this.notifications
          .createNotification({
            userId: context.recipientId,
            type: NotificationType.INCOMING_CALL,
            title:
              callType === CallType.VIDEO
                ? 'Incoming video consultation'
                : 'Incoming audio consultation',
            message: 'Join your scheduled appointment call.',
            data: { appointmentId, callId: session.id, callType },
          })
          .catch(() =>
            this.logger.warn('Incoming call notification delivery failed.'),
          );
      }
    }

    return {
      session,
      credentials: this.mintCredentials(
        session.roomName,
        userId,
        session.expiresAt,
      ),
    };
  }

  async verifyCallParticipant(callId: string, userId: string) {
    const session = await this.prisma.callSession.findFirst({
      where: {
        id: callId,
        appointment: {
          OR: [{ patientId: userId }, { doctorProfile: { userId } }],
        },
      },
      select: {
        ...callSessionSelect,
        appointment: {
          select: {
            patientId: true,
            doctorProfile: { select: { userId: true } },
          },
        },
      },
    });
    if (!session) throw new NotFoundException('Call session not found.');
    const recipientId =
      session.appointment.patientId === userId
        ? session.appointment.doctorProfile.userId
        : session.appointment.patientId;
    return { session, recipientId };
  }

  async joinCall(userId: string, callId: string) {
    const { session, recipientId } = await this.verifyCallParticipant(
      callId,
      userId,
    );
    const now = await this.dbNow();
    if (
      session.status === CallStatus.ENDED ||
      session.status === CallStatus.MISSED ||
      session.expiresAt <= now
    ) {
      throw new ConflictException({
        code: 'CALL_ENDED',
        message: 'This call session has already ended.',
      });
    }

    const updated =
      session.status === CallStatus.RINGING
        ? await this.prisma.callSession.update({
            where: { id: session.id },
            data: { status: CallStatus.ACTIVE, startedAt: now },
            select: callSessionSelect,
          })
        : await this.prisma.callSession.findUniqueOrThrow({
            where: { id: session.id },
            select: callSessionSelect,
          });

    if (session.status === CallStatus.RINGING) {
      this.broker.emitCallState(callId, recipientId, updated);
    }

    return {
      session: updated,
      credentials: this.mintCredentials(
        updated.roomName,
        userId,
        updated.expiresAt,
      ),
    };
  }

  async endCall(userId: string, callId: string) {
    const { session, recipientId } = await this.verifyCallParticipant(
      callId,
      userId,
    );
    if (
      session.status === CallStatus.ENDED ||
      session.status === CallStatus.MISSED
    ) {
      const existing = await this.prisma.callSession.findUniqueOrThrow({
        where: { id: session.id },
        select: callSessionSelect,
      });
      return existing;
    }

    const now = await this.dbNow();
    const nextStatus =
      session.status === CallStatus.RINGING
        ? CallStatus.MISSED
        : CallStatus.ENDED;
    const updated = await this.prisma.callSession.update({
      where: { id: session.id },
      data: { status: nextStatus, endedAt: now },
      select: callSessionSelect,
    });
    this.broker.emitCallState(callId, recipientId, updated);
    return updated;
  }

  @Cron('30 * * * * *', { waitForCompletion: true })
  async expireStaleCalls() {
    const [{ acquired }] = await this.prisma.$queryRaw<
      { acquired: bigint | number | null }[]
    >`SELECT GET_LOCK(CONCAT(DATABASE(), ':cure-call-timeout'), 0) AS acquired`;
    if (Number(acquired) !== 1) return;
    try {
      const now = await this.dbNow();
      await this.prisma.callSession.updateMany({
        where: { status: CallStatus.RINGING, expiresAt: { lte: now } },
        data: { status: CallStatus.MISSED, endedAt: now },
      });
      await this.prisma.callSession.updateMany({
        where: { status: CallStatus.ACTIVE, expiresAt: { lte: now } },
        data: { status: CallStatus.ENDED, endedAt: now },
      });
    } finally {
      await this.prisma
        .$queryRaw`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':cure-call-timeout'))`;
    }
  }
}
