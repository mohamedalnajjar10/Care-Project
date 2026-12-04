import { Injectable } from '@nestjs/common';
import type { Namespace } from 'socket.io';

@Injectable()
export class CallsBroker {
  private server?: Namespace;

  attachServer(server: Namespace) {
    this.server = server;
  }

  emitIncomingCall(recipientUserId: string, session: unknown): void {
    this.server?.to(`user:${recipientUserId}`).emit('call:incoming', session);
  }

  emitCallState(
    callId: string,
    recipients: string | string[],
    session: unknown,
  ): void {
    const userIds = Array.isArray(recipients) ? recipients : [recipients];
    this.server
      ?.to([`call:${callId}`, ...userIds.map((id) => `user:${id}`)])
      .emit('call:state', session);
  }

  emitAppointmentEnded(
    appointmentId: string,
    recipients: string[],
    status: string,
  ): void {
    if (!this.server) return;
    const rooms = [...new Set(recipients)].map((id) => `user:${id}`);
    this.server
      .to(rooms)
      .emit('call:appointment-ended', { appointmentId, status });
  }
}
