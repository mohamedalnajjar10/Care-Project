import { ServiceUnavailableException } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type Redis from 'ioredis';

const increment = `
local nowParts = redis.call('TIME')
local now = tonumber(nowParts[1]) * 1000 + math.floor(nowParts[2] / 1000)
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockDuration = tonumber(ARGV[3])
local values = redis.call('HMGET', KEYS[1], 'hits', 'resetAt', 'blockUntil')
local hits = tonumber(values[1]) or 0
local resetAt = tonumber(values[2]) or 0
local blockUntil = tonumber(values[3]) or 0
if blockUntil > now then
  return {hits, math.ceil(math.max(resetAt - now, 0) / 1000), 1, math.ceil((blockUntil - now) / 1000)}
end
if resetAt <= now or blockUntil > 0 then
  hits = 0
  resetAt = now + ttl
  blockUntil = 0
end
hits = hits + 1
if hits > limit then blockUntil = now + blockDuration end
redis.call('HSET', KEYS[1], 'hits', hits, 'resetAt', resetAt, 'blockUntil', blockUntil)
redis.call('PEXPIRE', KEYS[1], math.max(resetAt, blockUntil) - now)
return {hits, math.ceil((resetAt - now) / 1000), hits > limit and 1 or 0, math.ceil(math.max(blockUntil - now, 0) / 1000)}
`;

export class SharedRateLimitStorage implements ThrottlerStorage {
  constructor(private readonly redis: Pick<Redis, 'eval'>) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    name: string,
  ) {
    let counters: unknown;
    try {
      counters = await this.redis.eval(
        increment,
        1,
        `cure:limit:${name}:${key}`,
        ttl,
        limit,
        blockDuration,
      );
    } catch {
      throw new ServiceUnavailableException(
        'Request limits are temporarily unavailable.',
      );
    }
    if (
      !Array.isArray(counters) ||
      counters.length !== 4 ||
      !counters.every((value: unknown) => typeof value === 'number')
    ) {
      throw new ServiceUnavailableException(
        'Request limits are temporarily unavailable.',
      );
    }
    const [totalHits, timeToExpire, blocked, timeToBlockExpire] = counters;
    return {
      totalHits,
      timeToExpire,
      isBlocked: blocked === 1,
      timeToBlockExpire,
    };
  }
}
