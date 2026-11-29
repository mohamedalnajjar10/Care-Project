import { Injectable } from '@nestjs/common';
import type { Namespace } from 'socket.io';

@Injectable()
export class ChatBroker {
  private server?: Namespace;

  attachServer(server: Namespace) {
    this.server = server;
  }

  emitMessage(
    conversationId: string,
    recipientId: string,
    message: unknown,
  ): void {
    if (!this.server) return;
    this.server.to(`conversation:${conversationId}`).emit('message', message);
    this.server
      .to(`user:${recipientId}`)
      .emit('conversation:updated', { conversationId, message });
  }
}
