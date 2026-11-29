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
    recipientUserId: string,
    session: unknown,
  ): void {
    this.server?.to(`call:${callId}`).emit('call:state', session);
    this.server?.to(`user:${recipientUserId}`).emit('call:state', session);
  }
}
