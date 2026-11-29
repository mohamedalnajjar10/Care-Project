'use client';

import { io, type Socket } from 'socket.io-client';
import { readResponse } from './client-api';

interface WsTicketPayload {
  ticket: string;
  expiresInSeconds: number;
  wsOrigin: string;
}

export async function fetchWsTicket(
  signal?: AbortSignal,
): Promise<WsTicketPayload> {
  const response = await fetch('/api/realtime/ticket', {
    method: 'POST',
    signal,
    cache: 'no-store',
  });
  return readResponse<WsTicketPayload>(response);
}

export async function connectNamespaceSocket(
  namespace: '/notifications' | '/chat' | '/calls',
  signal?: AbortSignal,
): Promise<Socket> {
  const initial = await fetchWsTicket(signal);
  let nextTicket: string | null = initial.ticket;

  const target = `${initial.wsOrigin.replace(/\/$/, '')}${namespace}`;
  return io(target, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
    auth: (callback) => {
      if (nextTicket) {
        const current = nextTicket;
        nextTicket = null;
        callback({ ticket: current });
        return;
      }
      void fetchWsTicket()
        .then((fresh) => callback({ ticket: fresh.ticket }))
        .catch(() => callback({}));
    },
  });
}
