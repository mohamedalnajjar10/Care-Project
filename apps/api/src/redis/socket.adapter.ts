import type { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Server, ServerOptions } from 'socket.io';
import { RedisService } from './redis.service';

export async function configureSocketAdapter(app: INestApplication) {
  const connections = await app.get(RedisService).clientsForSockets();
  if (!connections) return;
  const { publisher, subscriber } = connections;
  const redisAdapter = createAdapter(publisher, subscriber);

  class SharedSocketAdapter extends IoAdapter {
    override createIOServer(
      port: number,
      options?: Partial<ServerOptions>,
    ): Server {
      const server = super.createIOServer(port, options) as Server;
      server.adapter(redisAdapter);
      return server;
    }
  }

  app.useWebSocketAdapter(new SharedSocketAdapter(app));
}
