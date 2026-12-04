import { HttpException, Optional } from '@nestjs/common';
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
import { ChatBroker } from './chat.broker';
import { ChatService } from './chat.service';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@WebSocketGateway({
  ...socketGatewayCors(),
  namespace: '/chat',
})
export class ChatGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer()
  server: Namespace;

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly chat: ChatService,
    private readonly broker: ChatBroker,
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

  @SubscribeMessage('joinConversation')
  async joinConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId?: string },
  ) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    const conversationId = payload?.conversationId;
    if (
      typeof conversationId !== 'string' ||
      !uuidPattern.test(conversationId)
    ) {
      throw new WsException('Invalid conversationId.');
    }
    await this.chat.assertMember(conversationId, userId);
    await client.join(`conversation:${conversationId}`);
    return { event: 'joinedConversation', data: { conversationId } };
  }

  @SubscribeMessage('sendMessage')
  async sendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      conversationId?: string;
      clientMessageId?: string;
      body?: string;
      attachmentId?: string;
    },
  ) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    if (
      !payload ||
      typeof payload.conversationId !== 'string' ||
      !uuidPattern.test(payload.conversationId) ||
      typeof payload.clientMessageId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(payload.clientMessageId)
    ) {
      throw new WsException('Invalid chat message payload.');
    }
    try {
      const message = await this.chat.sendMessage(
        userId,
        payload.conversationId,
        {
          clientMessageId: payload.clientMessageId,
          body: typeof payload.body === 'string' ? payload.body : undefined,
          attachmentId:
            typeof payload.attachmentId === 'string' &&
            uuidPattern.test(payload.attachmentId)
              ? payload.attachmentId
              : undefined,
        },
      );
      return { event: 'messageSent', data: message };
    } catch (error) {
      if (error instanceof HttpException) {
        throw new WsException(error.getResponse());
      }
      throw error;
    }
  }

  @SubscribeMessage('typing')
  async handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId?: string; typing?: boolean },
  ) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    const conversationId = payload?.conversationId;
    if (
      typeof conversationId !== 'string' ||
      !uuidPattern.test(conversationId)
    ) {
      throw new WsException('Invalid conversationId.');
    }
    try {
      await this.chat.assertCanMessage(conversationId, userId);
    } catch (error) {
      if (error instanceof HttpException) {
        throw new WsException(error.getResponse());
      }
      throw error;
    }
    client.to(`conversation:${conversationId}`).emit('typing', {
      conversationId,
      userId,
      typing: Boolean(payload.typing),
    });
    return { ok: true };
  }
}
