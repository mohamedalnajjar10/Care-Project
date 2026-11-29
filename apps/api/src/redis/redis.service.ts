import { Injectable, Logger } from '@nestjs/common';
import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnApplicationShutdown {
  readonly client?: Redis;
  private subscriber?: Redis;
  private readonly logger = new Logger(RedisService.name);

  constructor(config: ConfigService) {
    const url = config.get<string>('REDIS_URL');
    if (url) {
      this.client = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        commandTimeout: 2_000,
        connectTimeout: 3_000,
      });
      this.client.on('error', () =>
        this.logger.warn('Redis connection is unavailable.'),
      );
    }
  }

  async onModuleInit() {
    if (this.client?.status !== 'wait') return;
    try {
      await this.client.connect();
    } catch {
      this.logger.warn(
        'Redis initial connection failed; continuing in degraded mode.',
      );
    }
  }

  async ping(): Promise<'up' | 'down' | 'disabled'> {
    if (!this.client) return 'disabled';
    if (this.client.status !== 'ready') return 'down';
    try {
      await this.client.ping();
      return 'up';
    } catch {
      return 'down';
    }
  }

  async clientsForSockets() {
    const publisher = this.client;
    if (!publisher) return null;
    await this.onModuleInit();
    if (publisher.status !== 'ready') return null;
    if (!this.subscriber) {
      this.subscriber = publisher.duplicate();
      this.subscriber.on('error', () =>
        this.logger.warn('Redis subscription is unavailable.'),
      );
      try {
        await this.subscriber.connect();
      } catch {
        this.subscriber.disconnect();
        this.subscriber = undefined;
        return null;
      }
    }
    return { publisher, subscriber: this.subscriber };
  }

  onApplicationShutdown() {
    this.subscriber?.disconnect();
    this.client?.disconnect();
  }
}
