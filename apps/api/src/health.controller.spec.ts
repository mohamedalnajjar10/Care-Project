import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HealthController } from './health.controller';
import type { PrismaService } from './prisma/prisma.service';
import type { RedisService } from './redis/redis.service';
import type { CareSearchIndexer } from './search/indexes/care-search.indexer';

describe('HealthController', () => {
  const query = jest.fn();
  const ping = jest.fn();
  const checkHealth = jest.fn();
  const config = new ConfigService({ NODE_ENV: 'development' });
  const controller = new HealthController(
    { $queryRaw: query } as unknown as PrismaService,
    { ping } as unknown as RedisService,
    { checkHealth } as unknown as CareSearchIndexer,
    config,
  );

  beforeEach(() => jest.resetAllMocks());

  it('checks liveness without reaching the database', () => {
    expect(controller.health()).toEqual({ status: 'ok' });
    expect(query).not.toHaveBeenCalled();
  });

  it('reports readiness with a reachable database and dependency statuses', async () => {
    query.mockResolvedValue([1]);
    ping.mockResolvedValue('up');
    checkHealth.mockResolvedValue('up');
    await expect(controller.ready()).resolves.toEqual({
      status: 'ok',
      dependencies: {
        database: 'up',
        redis: 'up',
        search: 'up',
      },
    });
  });

  it('stays ready when optional dependencies degrade', async () => {
    query.mockResolvedValue([1]);
    ping.mockResolvedValue('down');
    checkHealth.mockResolvedValue('degraded');
    await expect(controller.ready()).resolves.toEqual({
      status: 'ok',
      dependencies: {
        database: 'up',
        redis: 'down',
        search: 'degraded',
      },
    });
  });

  it('reports an unavailable database without exposing its error', async () => {
    query.mockRejectedValue(new Error('internal database error'));
    await expect(controller.ready()).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(controller.ready()).rejects.toThrow('The API is not ready.');
  });

  it.each(['down', 'disabled'])(
    'rejects production readiness when Redis is %s',
    async (status) => {
      const production = new HealthController(
        { $queryRaw: query } as unknown as PrismaService,
        { ping } as unknown as RedisService,
        { checkHealth } as unknown as CareSearchIndexer,
        new ConfigService({ NODE_ENV: 'production' }),
      );
      query.mockResolvedValue([1]);
      ping.mockResolvedValue(status);
      checkHealth.mockResolvedValue('up');
      await expect(production.ready()).rejects.toMatchObject({
        status: 503,
        response: { code: 'REDIS_UNAVAILABLE' },
      });
      expect(production.health()).toEqual({ status: 'ok' });
    },
  );
});
