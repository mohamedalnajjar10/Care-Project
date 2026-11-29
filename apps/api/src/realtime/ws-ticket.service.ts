import { Injectable } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'node:crypto';
import type { Socket } from 'socket.io';
import type { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

const TICKET_TTL_SECONDS = 60;
const TICKET_PREFIX = 'cure:ws_ticket:';
const MAX_LOCAL_TICKETS = 5_000;

@Injectable()
export class WsTicketService {
  private readonly localTickets = new Map<
    string,
    { userId: string; expiresAt: number }
  >();

  constructor(private readonly redis: RedisService) {}

  async issueTicket(userId: string): Promise<{
    ticket: string;
    expiresInSeconds: number;
  }> {
    const ticket = randomBytes(24).toString('hex');
    const client = this.redis.client;
    if (client?.status === 'ready') {
      try {
        await client.set(
          `${TICKET_PREFIX}${ticket}`,
          userId,
          'EX',
          TICKET_TTL_SECONDS,
        );
        return { ticket, expiresInSeconds: TICKET_TTL_SECONDS };
      } catch {
        // Fall through to bounded local fallback when Redis is temporarily degraded.
      }
    }

    const now = Date.now();
    if (this.localTickets.size >= MAX_LOCAL_TICKETS) {
      for (const [key, entry] of this.localTickets) {
        if (entry.expiresAt <= now) this.localTickets.delete(key);
      }
      if (this.localTickets.size >= MAX_LOCAL_TICKETS) {
        const oldest = this.localTickets.keys().next();
        if (!oldest.done) this.localTickets.delete(oldest.value);
      }
    }
    this.localTickets.set(ticket, {
      userId,
      expiresAt: now + TICKET_TTL_SECONDS * 1000,
    });
    return { ticket, expiresInSeconds: TICKET_TTL_SECONDS };
  }

  async consumeTicket(ticket: string): Promise<string | null> {
    if (!/^[a-f0-9]{48}$/.test(ticket)) return null;
    const client = this.redis.client;
    if (client?.status === 'ready') {
      try {
        const key = `${TICKET_PREFIX}${ticket}`;
        const userId = await client.getdel(key);
        if (userId) return userId;
      } catch {
        // Check local map below if Redis errored.
      }
    }

    const entry = this.localTickets.get(ticket);
    if (!entry) return null;
    this.localTickets.delete(ticket);
    return entry.expiresAt > Date.now() ? entry.userId : null;
  }
}

export type AuthenticatedSocketData = { userId?: string };

export async function authenticateSocketClient(
  client: Socket,
  jwt: JwtService,
  prisma: PrismaService,
  wsTickets?: WsTicketService,
): Promise<string> {
  const auth = client.handshake.auth as {
    token?: unknown;
    ticket?: unknown;
  };
  let userId: string | undefined;

  if (typeof auth.ticket === 'string' && wsTickets) {
    const resolved = await wsTickets.consumeTicket(auth.ticket);
    if (resolved) userId = resolved;
  }

  if (!userId) {
    const token = auth.token ?? client.handshake.headers.authorization;
    if (typeof token !== 'string') throw new Error('Missing credentials.');
    const decoded = jwt.verify<{ sub?: string }>(
      token.replace(/^Bearer /i, ''),
    );
    if (!decoded.sub) throw new Error('Invalid credentials.');
    userId = decoded.sub;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, isActive: true },
  });
  if (!user?.isActive) throw new Error('Account unavailable.');
  (client.data as AuthenticatedSocketData).userId = user.id;
  return user.id;
}
