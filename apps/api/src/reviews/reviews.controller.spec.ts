import { randomUUID } from 'node:crypto';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';

describe('Reviews HTTP contract', () => {
  const doctor = randomUUID();
  const getDoctorReviews = jest.fn().mockResolvedValue({ data: [] });
  const createOrUpdateReview = jest.fn();
  let app: INestApplication<App>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReviewsController],
      providers: [
        {
          provide: ReviewsService,
          useValue: { getDoctorReviews, createOrUpdateReview },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const incoming = context
            .switchToHttp()
            .getRequest<Request & { user?: { role: Role } }>();
          incoming.user = { role: Role.DOCTOR };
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

  it('uses ten reviews by default and accepts the maximum page size', async () => {
    const server = request(app.getHttpServer());
    await server.get(`/reviews/doctor/${doctor}`).expect(200);
    expect(getDoctorReviews).toHaveBeenLastCalledWith(doctor, 1, 10);
    await server.get(`/reviews/doctor/${doctor}?page=2&limit=100`).expect(200);
    expect(getDoctorReviews).toHaveBeenLastCalledWith(doctor, 2, 100);
  });

  it.each(['page=0', 'limit=101', 'page=10001'])(
    'rejects %s',
    async (query) => {
      await request(app.getHttpServer())
        .get(`/reviews/doctor/${doctor}?${query}`)
        .expect(400);
      expect(getDoctorReviews).not.toHaveBeenCalled();
    },
  );

  it('rejects a review created by a doctor', async () => {
    await request(app.getHttpServer())
      .post('/reviews')
      .send({ doctorProfileId: doctor, rating: 4 })
      .expect(403);
    expect(createOrUpdateReview).not.toHaveBeenCalled();
  });
});
