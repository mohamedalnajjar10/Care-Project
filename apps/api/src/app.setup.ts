import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { requestLog } from './request-log';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter';

export function configureApp(app: INestApplication): string {
  const config = app.get(ConfigService);
  const apiPrefix = config.get<string>('API_PREFIX', 'api/v1');
  const production = config.get('NODE_ENV') === 'production';
  app.setGlobalPrefix(apiPrefix);
  app.use(requestLog);
  app.use(helmet({ contentSecurityPolicy: production ? undefined : false }));
  const allowedCorsOrigins = (
    config.get<string>('SOCKET_IO_CORS_ORIGIN') ||
    config.get<string>('FRONTEND_URL') ||
    'http://localhost:3000'
  )
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin || allowedCorsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter(), new PrismaExceptionFilter());

  if (production) return apiPrefix;

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Medical Platform API')
    .setDescription('Comprehensive Medical Platform API Documentation')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup(`${apiPrefix}/docs`, app, document);
  return apiPrefix;
}
