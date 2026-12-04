import { randomUUID } from 'node:crypto';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PaymentMethod } from '@prisma/client';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

describe('Payments HTTP contract', () => {
  let app: INestApplication<App>;
  const actor = { id: randomUUID(), role: Role.PATIENT };
  const dto = {
    appointmentId: randomUUID(),
    paymentMethod: PaymentMethod.VISA_CARD,
  };
  const initiatePayment = jest.fn().mockResolvedValue({ status: 'PROCESSING' });
  const getPaymentByAppointment = jest
    .fn()
    .mockResolvedValue({ amount: '150.00' });
  const receiveStripeEvent = jest.fn().mockResolvedValue({ received: true });

  beforeAll(async () => {
    const reflector = new Reflector();
    const module = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [
        RolesGuard,
        {
          provide: PaymentsService,
          useValue: {
            initiatePayment,
            getPaymentByAppointment,
            receiveStripeEvent,
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          if (reflector.get<boolean>(IS_PUBLIC_KEY, context.getHandler()))
            return true;
          const incoming = context
            .switchToHttp()
            .getRequest<Request & { user?: typeof actor }>();
          const role = incoming.get('x-test-role');
          if (role !== Role.PATIENT && role !== Role.DOCTOR)
            throw new UnauthorizedException();
          incoming.user = { ...actor, role };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('requires a signed-in patient to start checkout', async () => {
    const server = request(app.getHttpServer());
    await server.post('/api/v1/payments/initiate').send(dto).expect(401);
    await server
      .post('/api/v1/payments/initiate')
      .set('x-test-role', Role.DOCTOR)
      .send(dto)
      .expect(403);
    expect(initiatePayment).not.toHaveBeenCalled();
    await server
      .post('/api/v1/payments/initiate')
      .set('x-test-role', Role.PATIENT)
      .send(dto)
      .expect(200);
    expect(initiatePayment).toHaveBeenCalledWith(actor, dto);
  });

  it('rejects client-supplied amounts and currencies before starting checkout', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/initiate')
      .set('x-test-role', Role.PATIENT)
      .send({ ...dto, amount: 1, currency: 'USD' })
      .expect(400);
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it('validates the appointment id before reading a payment', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/payments/appointment/invalid')
      .set('x-test-role', Role.PATIENT)
      .expect(400);
    expect(getPaymentByAppointment).not.toHaveBeenCalled();
  });

  it('forwards the original request bytes and signature to the provider verifier', async () => {
    const payload = '{ "type": "example", "data": {} }';
    await request(app.getHttpServer())
      .post('/api/v1/payments/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', 'test-signature')
      .send(payload)
      .expect(200);
    expect(receiveStripeEvent).toHaveBeenCalledWith(
      Buffer.from(payload),
      'test-signature',
    );
  });
});
