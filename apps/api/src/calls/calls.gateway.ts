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
    await this.calls.verifyCallParticipant(callId, userId);
    await client.join(`call:${callId}`);
    return { event: 'joinedCall', data: { callId } };
  }

  @SubscribeMessage('signal')
  async relaySignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { callId?: string; signal?: unknown },
  ) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    const callId = payload?.callId;
    if (
      typeof callId !== 'string' ||
      !uuidPattern.test(callId) ||
      !payload?.signal ||
      typeof payload.signal !== 'object'
    ) {
      throw new WsException('Invalid signaling payload.');
    }
    await this.calls.verifyCallParticipant(callId, userId);
    client.to(`call:${callId}`).emit('signal', {
      callId,
      fromUserId: userId,
      signal: payload.signal,
    });
    return { ok: true };
  }
}
