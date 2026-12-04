import { ConfigService } from '@nestjs/config';
import { RedisService } from './redis.service';

describe('RedisService', () => {
  it('continues in degraded mode when initial Redis connection fails', async () => {
    const service = new RedisService(
      new ConfigService({ REDIS_URL: 'redis://127.0.0.1:36379' }),
    );
    const client = service.client as unknown as {
      status: string;
      connect: jest.Mock;
      disconnect: jest.Mock;
      duplicate: jest.Mock;
    };
    jest.spyOn(client, 'connect').mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await expect(service.clientsForSockets()).resolves.toBeNull();
    await expect(service.ping()).resolves.toBe('down');
    client.disconnect();
  });

  it('reports disabled when REDIS_URL is not configured', async () => {
    const service = new RedisService(new ConfigService({}));
    await expect(service.ping()).resolves.toBe('disabled');
    await expect(service.clientsForSockets()).resolves.toBeNull();
  });
});
