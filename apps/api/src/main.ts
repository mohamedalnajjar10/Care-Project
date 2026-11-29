import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const apiPrefix = configureApp(app);
  const port = Number(app.get(ConfigService).get('PORT', 3000));
  await app.listen(port);
  console.log(`Application is running on http://localhost:${port}`);
  console.log(
    `API documentation is at http://localhost:${port}/${apiPrefix}/docs`,
  );
}

void bootstrap();
