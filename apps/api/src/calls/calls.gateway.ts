import { Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service';
import { socketGatewayCors } from '../realtime/socket-cors';
import {
  type AuthenticatedSocketData,
  authenticateSocketClient,
  WsTicketService,
} from '../realtime/ws-ticket.service';
import { CallsBroker } from './calls.broker';
import { CallsService } from './calls.service';

type CallSignal =
  | { type: 'ready'; instanceId?: string }
  | { type: 'offer' | 'answer'; sdp: string }
  | {
      type: 'candidate';
      candidate: {
        candidate?: string;
        sdpMid?: string | null;
        sdpMLineIndex?: number | null;
        usernameFragment?: string | null;
      };
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeCallSignal(raw: unknown): CallSignal | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.type === 'ready') {
    if (
      raw.instanceId !== undefined &&
      (typeof raw.instanceId !== 'string' ||
        raw.instanceId.length === 0 ||
        raw.instanceId.length > 128)
    ) {
      return null;
    }
    return raw.instanceId
      ? { type: 'ready', instanceId: raw.instanceId }
      : { type: 'ready' };
  }
  if (raw.type === 'offer' || raw.type === 'answer') {
    if (
      typeof raw.sdp !== 'string' ||
      raw.sdp.length === 0 ||
      raw.sdp.length > 65_536
    ) {
      return null;
    }
    return { type: raw.type, sdp: raw.sdp };
  }
  if (raw.type === 'candidate' && isPlainRecord(raw.candidate)) {
    const candidate = raw.candidate;
    if (
      candidate.candidate !== undefined &&
      (typeof candidate.candidate !== 'string' ||
        candidate.candidate.length > 4096)
    ) {
      return null;
    }
    if (
      candidate.sdpMid !== undefined &&
      candidate.sdpMid !== null &&
      (typeof candidate.sdpMid !== 'string' || candidate.sdpMid.length > 128)
    ) {
      return null;
    }
    if (
      candidate.sdpMLineIndex !== undefined &&
      candidate.sdpMLineIndex !== null &&
      (typeof candidate.sdpMLineIndex !== 'number' ||
        !Number.isInteger(candidate.sdpMLineIndex) ||
        candidate.sdpMLineIndex < 0 ||
        candidate.sdpMLineIndex > 64)
    ) {
      return null;
    }
    if (
      candidate.usernameFragment !== undefined &&
      candidate.usernameFragment !== null &&
      (typeof candidate.usernameFragment !== 'string' ||
        candidate.usernameFragment.length > 128)
    ) {
      return null;
    }
    return {
      type: 'candidate',
      candidate: {
        ...(candidate.candidate !== undefined
          ? { candidate: candidate.candidate }
          : {}),
        ...(candidate.sdpMid !== undefined ? { sdpMid: candidate.sdpMid } : {}),
        ...(candidate.sdpMLineIndex !== undefined
          ? { sdpMLineIndex: candidate.sdpMLineIndex }
          : {}),
        ...(candidate.usernameFragment !== undefined
          ? { usernameFragment: candidate.usernameFragment }
          : {}),
      },
    };
  }
  return null;
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@WebSocketGateway({
  ...socketGatewayCors(),
  namespace: '/calls',
})
export class CallsGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer()
  server: Namespace;

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly calls: CallsService,
    private readonly broker: CallsBroker,
    @Optional() private readonly wsTickets?: WsTicketService,
  ) {}

  afterInit(server: Namespace) {
    this.broker.attachServer(server);
    server.use((client: Socket, next) => {
      void authenticateSocketClient(
        client,
        this.jwt,
        this.prisma,
        this.wsTickets,
      ).then(
        () => next(),
        () => next(new Error('Authentication required.')),
      );
    });
  }

  async handleConnection(client: Socket) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) {
      client.disconnect(true);
      return;
    }
    await client.join(`user:${userId}`);
    client.on('disconnecting', () => {
      for (const room of client.rooms) {
        if (room.startsWith('call:')) {
          client.to(room).emit('call:participant-left', {
            callId: room.slice(5),
            userId,
          });
        }
      }
    });
  }

  @SubscribeMessage('joinCall')
  async joinCall(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { callId?: string },
  ) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    const callId = payload?.callId;
    if (typeof callId !== 'string' || !uuidPattern.test(callId)) {
      throw new WsException('Invalid callId.');
    }
    await this.calls.verifyOpenCallParticipant(callId, userId);
    await client.join(`call:${callId}`);
    client.to(`call:${callId}`).emit('call:participant-joined', {
      callId,
      userId,
    });
    client.emit('joinedCall', { callId });
    return { ok: true, callId };
  }

  @SubscribeMessage('signal')
  async relaySignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { callId?: string; signal?: unknown },
  ) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    const callId = payload?.callId;
    const signal = sanitizeCallSignal(payload?.signal);
    if (typeof callId !== 'string' || !uuidPattern.test(callId) || !signal) {
      throw new WsException('Invalid signaling payload.');
    }
    await this.calls.verifyOpenCallParticipant(callId, userId);
    client.to(`call:${callId}`).emit('signal', {
      callId,
      fromUserId: userId,
      signal,
    });
    return { ok: true };
  }
}
