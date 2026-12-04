import {
  Controller,
  Get,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';
import { CareSearchIndexer } from './search/indexes/care-search.indexer';

@ApiTags('Health')
@SkipThrottle({ account: true, default: true })
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly searchIndexer?: CareSearchIndexer,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Check whether the API process is alive' })
  health() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Check whether the API can reach its database' })
  async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        code: 'DATABASE_UNAVAILABLE',
        message: 'The API is not ready.',
      });
    }
    const [redis, search] = await Promise.all([
      this.redis ? this.redis.ping() : Promise.resolve('disabled' as const),
      this.searchIndexer
        ? this.searchIndexer.checkHealth()
        : Promise.resolve('disabled' as const),
    ]);
    return {
      status: 'ok',
      dependencies: {
        database: 'up' as const,
        redis,
        search,
      },
    };
  }
}
