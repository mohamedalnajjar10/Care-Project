import { Injectable } from '@nestjs/common';
import type { Namespace } from 'socket.io';

export interface ConversationStatusEvent {
  conversationId: string;
  canSendMessages: boolean;
  closedReason: 'CONSULTATION_ENDED' | null;
  activeAppointmentId: string | null;
  activeAppointmentDate: string | null;
  activeAppointmentStatus: string | null;
}

@Injectable()
export class ChatBroker {
  private server?: Namespace;

  attachServer(server: Namespace) {
    this.server = server;
  }

  emitMessage(
    conversationId: string,
    recipients: string | string[],
    message: unknown,
  ): void {
    if (!this.server) return;
    const userIds = Array.isArray(recipients) ? recipients : [recipients];
    this.server.to(`conversation:${conversationId}`).emit('message', message);
    for (const userId of new Set(userIds)) {
      this.server
        .to(`user:${userId}`)
        .emit('conversation:updated', { conversationId, message });
    }
  }

  emitConversationStatus(
    recipients: string[],
    payload: ConversationStatusEvent,
  ): void {
    if (!this.server) return;
    const rooms = [
      `conversation:${payload.conversationId}`,
      ...[...new Set(recipients)].map((id) => `user:${id}`),
    ];
    this.server.to(rooms).emit('conversation:status', payload);
  }
}
