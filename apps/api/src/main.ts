import { ConsoleLogger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { configureSocketAdapter } from './redis/socket.adapter';

async function bootstrap() {
  const logger = new ConsoleLogger({
    json: process.env.NODE_ENV === 'production',
  });
  const app = await NestFactory.create(AppModule, { rawBody: true, logger });
  configureApp(app);
  await configureSocketAdapter(app);
  app.enableShutdownHooks();
  const port = Number(app.get(ConfigService).get('PORT', 3000));
  await app.listen(port);
  logger.log({ event: 'api_listening', port });
}

void bootstrap();
