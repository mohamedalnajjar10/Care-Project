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
import { buildWebRtcIceServers } from './ice-servers';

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
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const appointment = await tx.appointment.findFirst({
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
        patient: { select: { fullName: true } },
        doctorProfile: {
          select: { userId: true, user: { select: { fullName: true } } },
        },
        payment: { select: { status: true } },
      },
    });
    if (!appointment) {
      throw new NotFoundException('Appointment not found.');
    }

    const now = await this.dbNow(tx);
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
    const inactive =
      appointment.status === AppointmentStatus.CANCELLED ||
      appointment.status === AppointmentStatus.COMPLETED;
    const inWindow = now >= windowStart && now < windowEnd;
    const recipientId =
      appointment.patientId === userId
        ? appointment.doctorProfile.userId
        : appointment.patientId;
    const peerName =
      appointment.patientId === userId
        ? (appointment.doctorProfile.user?.fullName ?? null)
        : (appointment.patient?.fullName ?? null);

    return {
      appointment,
      now,
      windowStart,
      windowEnd,
      paid,
      confirmed,
      inactive,
      inWindow,
      recipientId,
      peerName,
    };
  }

  private mintCredentials(
    roomName: string,
    userId: string,
    expiresAt: Date,
    now: Date,
  ) {
    const nowSec = Math.floor(now.getTime() / 1000);
    const expSec = Math.min(
      Math.ceil(expiresAt.getTime() / 1000),
      nowSec + 3600,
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
        expiresAt: new Date(expSec * 1000).toISOString(),
        token,
      };
    }

    const { iceServers, turnConfigured } = buildWebRtcIceServers({
      iceServersJson: this.config.get<string>('CALLS_ICE_SERVERS_JSON'),
      turnUrls: this.config.get<string>('CALLS_TURN_URLS'),
      turnSecret: this.config.get<string>('CALLS_TURN_SECRET'),
      userId,
      expSec,
      onWarning: (msg) => this.logger.warn(msg),
    });
    return {
      provider: 'webrtc' as const,
      signalNamespace: '/calls',
      roomName,
      iceServers,
      turnConfigured,
      expiresAt: new Date(expSec * 1000).toISOString(),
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
    const obsoleteRoom =
      latest &&
      (latest.status === CallStatus.RINGING ||
        latest.status === CallStatus.ACTIVE) &&
      (!eligible || latest.expiresAt.getTime() !== context.windowEnd.getTime());
    const reason = context.inactive
      ? 'CALL_APPOINTMENT_ENDED'
      : !context.paid || !context.confirmed
        ? 'CALL_PAYMENT_REQUIRED'
        : !context.inWindow
          ? 'CALL_WINDOW_CLOSED'
          : null;

    return {
      eligible,
      reason,
      appointmentStatus: context.appointment.status,
      appointmentStartsAt: context.appointment.appointmentDate,
      windowStart: context.windowStart,
      windowEnd: context.windowEnd,
      peerName: context.peerName,
      session: obsoleteRoom ? null : latest,
    };
  }

  async startCall(userId: string, appointmentId: string, callType: CallType) {
    const { session, created, context } = await this.prisma.$transaction(
      async (tx) => {
        await this.lockAppointment(tx, appointmentId);
        const context = await this.verifyAppointmentContext(
          appointmentId,
          userId,
          tx,
        );
        if (context.inactive) {
          throw new ConflictException({
            code: 'CALL_APPOINTMENT_ENDED',
            message:
              'Calls are closed because this appointment is completed or cancelled.',
          });
        }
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
        await tx.callSession.updateMany({
          where: {
            appointmentId,
            status: { in: [CallStatus.RINGING, CallStatus.ACTIVE] },
            expiresAt: { not: context.windowEnd },
          },
          data: { status: CallStatus.ENDED, endedAt: context.now },
        });
        const existing = await tx.callSession.findFirst({
          where: {
            appointmentId,
            status: { in: [CallStatus.RINGING, CallStatus.ACTIVE] },
            expiresAt: { gt: context.now },
          },
          select: callSessionSelect,
        });
        if (existing) {
          return { session: existing, created: false, context };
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
        return { session: createdSession, created: true, context };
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
        context.now,
      ),
    };
  }

  async verifyCallParticipant(
    callId: string,
    userId: string,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const session = await tx.callSession.findFirst({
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

  private async lockAppointment(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM Appointment WHERE id = ${id} FOR UPDATE`;
  }

  async verifyOpenCallParticipant(
    callId: string,
    userId: string,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const { session, recipientId } = await this.verifyCallParticipant(
      callId,
      userId,
      tx,
    );
    const context = await this.verifyAppointmentContext(
      session.appointmentId,
      userId,
      tx,
    );
    if (
      session.status === CallStatus.ENDED ||
      session.status === CallStatus.MISSED ||
      session.expiresAt <= context.now ||
      session.expiresAt.getTime() !== context.windowEnd.getTime() ||
      !context.confirmed ||
      !context.paid ||
      !context.inWindow
    ) {
      throw new ConflictException({
        code: 'CALL_ENDED',
        message: 'This call session has already ended.',
      });
    }
    return { session, recipientId, now: context.now };
  }

  async joinCall(userId: string, callId: string) {
    const { session: initial } = await this.verifyCallParticipant(
      callId,
      userId,
    );
    const { updated, recipientId, now, activated } =
      await this.prisma.$transaction(
        async (tx) => {
          await this.lockAppointment(tx, initial.appointmentId);
          const { recipientId, now } = await this.verifyOpenCallParticipant(
            callId,
            userId,
            tx,
          );
          const activated = await tx.callSession.updateMany({
            where: { id: callId, status: CallStatus.RINGING },
            data: { status: CallStatus.ACTIVE, startedAt: now },
          });
          const updated = await tx.callSession.findUniqueOrThrow({
            where: { id: callId },
            select: callSessionSelect,
          });
          if (updated.status !== CallStatus.ACTIVE) {
            throw new ConflictException({
              code: 'CALL_ENDED',
              message: 'This call session has already ended.',
            });
          }
          return {
            updated,
            recipientId,
            now,
            activated: activated.count === 1,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    if (activated) this.broker.emitCallState(callId, recipientId, updated);

    return {
      session: updated,
      credentials: this.mintCredentials(
        updated.roomName,
        userId,
        updated.expiresAt,
        now,
      ),
    };
  }

  async closeAppointmentCallsInTx(
    tx: Prisma.TransactionClient,
    appointmentId: string,
    now: Date,
  ) {
    const where = {
      appointmentId,
      status: { in: [CallStatus.RINGING, CallStatus.ACTIVE] },
    };
    const sessions = await tx.callSession.findMany({
      where,
      select: { id: true },
    });
    const closed: Prisma.CallSessionGetPayload<{
      select: typeof callSessionSelect;
    }>[] = [];
    for (const { id } of sessions) {
      const result = await tx.callSession.updateMany({
        where: { ...where, id },
        data: { status: CallStatus.ENDED, endedAt: now },
      });
      if (result.count) {
        closed.push(
          await tx.callSession.findUniqueOrThrow({
            where: { id },
            select: callSessionSelect,
          }),
        );
      }
    }
    return closed;
  }

  publishClosedCalls(
    sessions: Prisma.CallSessionGetPayload<{
      select: typeof callSessionSelect;
    }>[],
    participants: string[],
  ) {
    for (const session of sessions)
      this.broker.emitCallState(session.id, participants, session);
  }

  publishAppointmentEnded(
    appointmentId: string,
    participants: string[],
    status: AppointmentStatus,
  ) {
    this.broker.emitAppointmentEnded(appointmentId, participants, status);
  }

  async endCall(
    userId: string,
    callId: string,
  ): Promise<
    Prisma.CallSessionGetPayload<{ select: typeof callSessionSelect }>
  > {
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
    const result = await this.prisma.callSession.updateMany({
      where: { id: session.id, status: session.status },
      data: { status: nextStatus, endedAt: now },
    });
    if (!result.count) return this.endCall(userId, callId);
    const updated = await this.prisma.callSession.findUniqueOrThrow({
      where: { id: session.id },
      select: callSessionSelect,
    });
    this.broker.emitCallState(callId, recipientId, updated);
    return updated;
  }

  @Cron('30 * * * * *', { waitForCompletion: true })
  async expireStaleCalls() {
    const ended = await this.prisma.$transaction(
      async (tx) => {
        const now = await this.dbNow(tx);
        const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM CallSession
        WHERE status IN ('RINGING', 'ACTIVE') AND expiresAt <= ${now}
        ORDER BY expiresAt, id
        LIMIT 100 FOR UPDATE SKIP LOCKED
      `;
        if (!rows.length) return [];
        const calls = await tx.callSession.findMany({
          where: { id: { in: rows.map(({ id }) => id) } },
          select: {
            id: true,
            status: true,
            appointment: {
              select: {
                patientId: true,
                doctorProfile: { select: { userId: true } },
              },
            },
          },
        });
        const updates: {
          session: Prisma.CallSessionGetPayload<{
            select: typeof callSessionSelect;
          }>;
          recipients: string[];
        }[] = [];
        for (const { appointment, id, status } of calls) {
          const session = await tx.callSession.update({
            where: { id },
            data: {
              status:
                status === CallStatus.RINGING
                  ? CallStatus.MISSED
                  : CallStatus.ENDED,
              endedAt: now,
            },
            select: callSessionSelect,
          });
          updates.push({
            session,
            recipients: [
              appointment.patientId,
              appointment.doctorProfile.userId,
            ],
          });
        }
        return updates;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    for (const { session, recipients } of ended) {
      this.broker.emitCallState(session.id, recipients, session);
    }
  }
}
