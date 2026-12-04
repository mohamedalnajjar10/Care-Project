import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';
import { SharedRateLimitStorage } from './rate-limit.storage';
import { RedisService } from './redis.service';

export function trustedClientIp(req: Request, secret?: string) {
  const ip = req.get('x-cure-client-ip');
  const time = req.get('x-cure-client-time');
  const signature = req.get('x-cure-client-signature');
  if (
    secret &&
    ip &&
    isIP(ip) &&
    time &&
    /^\d{13}$/.test(time) &&
    Math.abs(Date.now() - Number(time)) <= 30_000 &&
    signature &&
    /^[a-f0-9]{64}$/i.test(signature)
  ) {
    const expected = createHmac('sha256', secret)
      .update(`${ip}|${time}`)
      .digest();
    if (timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return ip;
  }
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function rateLimitOptions(
  config: ConfigService,
  redis: RedisService,
): ThrottlerModuleOptions {
  const jwt = new JwtService();
  const secret = config.get<string>('JWT_ACCESS_SECRET');
  const relaySecret = config.get<string>('CURE_RATE_CLIENT_IP_SECRET');
  const identity = new WeakMap<Request, string | undefined>();
  function account(req: Request) {
    if (identity.has(req)) return identity.get(req);
    let userId: string | undefined;
    const authorization = req.get('authorization');
    if (secret && authorization?.startsWith('Bearer ')) {
      try {
        const { sub } = jwt.verify<{ sub?: string }>(authorization.slice(7), {
          secret,
          algorithms: ['HS256'],
        });
        if (typeof sub === 'string' && /^[\da-f-]{36}$/i.test(sub))
          userId = sub;
      } catch {
        // Invalid or expired credentials still count against the network limit.
      }
    }
    identity.set(req, userId);
    return userId;
  }
  const request = (context: ExecutionContext) =>
    context.switchToHttp().getRequest<Request>();
  return {
    ...(redis.client
      ? { storage: new SharedRateLimitStorage(redis.client) }
      : {}),
    skipIf: (context) => context.getType() !== 'http',
    throttlers: [
      {
        name: 'default',
        ttl: 60_000,
        limit: 200,
        getTracker: (_, ctx) => trustedClientIp(request(ctx), relaySecret),
      },
      {
        name: 'account',
        ttl: 60_000,
        limit: 80,
        skipIf: (ctx) => ctx.getType() !== 'http' || !account(request(ctx)),
        getTracker: (_, ctx) => account(request(ctx)) ?? 'anonymous',
      },
    ],
  };
}
