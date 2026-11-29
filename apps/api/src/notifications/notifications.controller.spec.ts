import { randomUUID } from 'node:crypto';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

describe('Notifications HTTP contract', () => {
  const getUserNotifications = jest.fn().mockResolvedValue({ data: [] });
  const markAsRead = jest.fn().mockResolvedValue({ isRead: true });
  const user = { id: randomUUID() };
  let app: INestApplication<App>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [
        {
          provide: NotificationsService,
          useValue: { getUserNotifications, markAsRead },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const incoming = context
            .switchToHttp()
            .getRequest<Request & { user?: typeof user }>();
          if (!incoming.get('x-test-user')) throw new UnauthorizedException();
          incoming.user = user;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => {
    await app?.close();
  });

  it('returns the original paging defaults for a signed-in caller', async () => {
    await request(app.getHttpServer()).get('/notifications').expect(401);
    await request(app.getHttpServer())
      .get('/notifications')
      .set('x-test-user', 'yes')
      .expect(200);
    expect(getUserNotifications).toHaveBeenCalledWith(user.id, 1, 20);
  });

  it.each([
    'limit=0',
    'limit=101',
    'page=0',
    'page=1.5',
    'page=10001',
    'page=invalid',
  ])('rejects invalid pagination (%s)', async (query) => {
    await request(app.getHttpServer())
      .get(`/notifications?${query}`)
      .set('x-test-user', 'yes')
      .expect(400);
    expect(getUserNotifications).not.toHaveBeenCalled();
  });

  it('accepts the documented upper limit', async () => {
    await request(app.getHttpServer())
      .get('/notifications?limit=100')
      .set('x-test-user', 'yes')
      .expect(200);
    expect(getUserNotifications).toHaveBeenCalledWith(user.id, 1, 100);
  });

  it('rejects invalid IDs before passing the request to the service', async () => {
    await request(app.getHttpServer())
      .patch('/notifications/invalid/read')
      .set('x-test-user', 'yes')
      .expect(400);
    expect(markAsRead).not.toHaveBeenCalled();
  });
});
