import { Logger, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import type { Notification } from '@prisma/client';
import type { Namespace, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service';
import { socketGatewayCors } from '../realtime/socket-cors';
import {
  type AuthenticatedSocketData,
  authenticateSocketClient,
  WsTicketService,
} from '../realtime/ws-ticket.service';

@WebSocketGateway({
  ...socketGatewayCors(),
  namespace: '/notifications',
})
export class NotificationsGateway
  implements OnGatewayInit, OnGatewayConnection
{
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger(NotificationsGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    @Optional() private readonly wsTickets?: WsTicketService,
  ) {}

  afterInit(server: Namespace) {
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

  @SubscribeMessage('subscribe')
  async handleSubscribe(@ConnectedSocket() client: Socket) {
    const { userId } = client.data as AuthenticatedSocketData;
    if (!userId) throw new WsException('Authentication required.');
    await client.join(`user:${userId}`);
    return { event: 'subscribed', data: { userId } };
  }

  disconnectUser(userId: string) {
    this.server?.in(`user:${userId}`).disconnectSockets(true);
  }

  sendNotificationToUser(userId: string, notification: Notification) {
    this.server
      .to(`user:${userId}`)
      .emit('notification', { id: notification.id });
    this.logger.log({
      event: 'notification_emitted',
      notificationId: notification.id,
    });
  }
}
