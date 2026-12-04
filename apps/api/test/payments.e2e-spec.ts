import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  AppointmentStatus,
  PaymentMethod,
  PaymentStatus,
  UserRole,
} from '@prisma/client';
import Stripe from 'stripe';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PaymobService } from '../src/payments/paymob.service';
import { PaymobStrategy } from '../src/payments/strategies/paymob.strategy';
import { StripeStrategy } from '../src/payments/strategies/stripe.strategy';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Sandbox payment lifecycle (e2e)', () => {
  const webhookSecret = 'whsec_e2e_sandbox';
  const signer = new Stripe('sk_test_e2e');
  const provider = new StripeStrategy(
    new ConfigService({
      STRIPE_SECRET_KEY: 'sk_test_e2e',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
      PAYMENTS_STRIPE_SANDBOX: 'true',
    }),
  );
  const paymobSecret = 'paymob-e2e-test-secret';
  const paymob = new PaymobStrategy(
    new ConfigService({
      NODE_ENV: 'test',
      PAYMENTS_PAYMOB: 'true',
      PAYMOB_SECRET_KEY: 'egy_sk_test_sample',
      PAYMOB_PUBLIC_KEY: 'egy_pk_test_sample',
      PAYMOB_HMAC_SECRET: paymobSecret,
      PAYMOB_API_KEY: 'e2e-sample-key',
      PAYMOB_INTEGRATION_ID: '74',
      PAYMOB_WEBHOOK_URL:
        'https://api.example.test/api/v1/payments/webhooks/paymob',
      FRONTEND_URL: 'https://www.example.test',
    }),
  );

  function paymobEvent(amount: number) {
    const created = '2026-11-29T10:20:24.215253';
    const obj = {
      amount_cents: amount,
      created_at: created,
      currency: 'EGP',
      error_occured: false,
      has_parent_transaction: false,
      id: 88601,
      integration_id: 74,
      is_3d_secure: true,
      is_auth: false,
      is_capture: false,
      is_refunded: false,
      is_standalone_payment: true,
      is_voided: false,
      order: { id: 66901 },
      owner: 79,
      pending: false,
      source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
      success: true,
    };
    const values = [
      amount,
      created,
      'EGP',
      false,
      false,
      88601,
      74,
      true,
      false,
      false,
      false,
      true,
      false,
      66901,
      79,
      false,
      '2346',
      'MasterCard',
      'card',
      true,
    ];
    const signature = createHmac('sha512', paymobSecret)
      .update(values.join(''))
      .digest('hex');
    return { body: { type: 'TRANSACTION', obj }, signature };
  }

  const intents = new Map<string, ReturnType<typeof sandboxIntent>>();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let prefix: string;

  function sandboxIntent(paymentId: string, amount: number, currency: string) {
    return {
      id: `pi_${paymentId}`,
      client_secret: 'sandbox-test-client-secret',
      metadata: { curePaymentId: paymentId },
      livemode: false,
      amount,
      amount_received: amount,
      currency: currency.toLowerCase(),
      status: 'requires_payment_method',
    };
  }

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PaymobStrategy)
      .useValue(
        Object.assign(paymob, {
          createCheckout() {
            return Promise.resolve({
              orderId: '66901',
              checkoutUrl: 'https://eg.checkout.paymob.com/',
            });
          },
        }),
      )
      .overrideProvider(StripeStrategy)
      .useValue(
        Object.assign(provider, {
          createIntent(paymentId: string, amount: number, currency: string) {
            const intent = sandboxIntent(paymentId, amount, currency);
            intents.set(intent.id, intent);
            return Promise.resolve(intent);
          },
          readIntent(intentId: string) {
            return Promise.resolve(intents.get(intentId));
          },
        }),
      )
      .compile();
    const config = testingModule.get(ConfigService);
    const target = new URL(config.getOrThrow<string>('DATABASE_URL'));
    if (
      target.protocol !== 'mysql:' ||
      target.host !== '127.0.0.1:33306' ||
      target.pathname !== '/care_dev' ||
      target.search
    ) {
      throw new Error('E2E tests require the local Care development database.');
    }
    prisma = testingModule.get(PrismaService);
    app = testingModule.createNestApplication({ rawBody: true });
    prefix = '/' + configureApp(app);
    await app.listen(0, '127.0.0.1');
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  function token(id: string) {
    const config = app.get(ConfigService);
    const secret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
    return `Bearer ${app.get(JwtService).sign({ sub: id }, { secret, expiresIn: '5m' })}`;
  }

  async function fixture(hoursUntilAppointment = 48) {
    const fixture = await prisma.$transaction(async (tx) => {
      const makeUser = (role: UserRole) =>
        tx.user.create({ data: { fullName: 'Test user', role } });
      const patient = await makeUser(UserRole.PATIENT);
      const outsider = await makeUser(UserRole.PATIENT);
      const doctor = await makeUser(UserRole.DOCTOR);
      const admin = await makeUser(UserRole.ADMIN);
      const specialty = await tx.specialty.create({
        data: { name: randomUUID() },
      });
      const profile = await tx.doctorProfile.create({
        data: {
          userId: doctor.id,
          specialtyId: specialty.id,
          hospitalName: 'Test Clinic',
          workingHours: '09:00–17:00',
          consultationFee: '220.00',
        },
      });
      const startsAt = new Date(Date.now() + hoursUntilAppointment * 3_600_000);
      const slot = await tx.appointmentSlot.create({
        data: {
          doctorProfileId: profile.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 1_800_000),
        },
      });
      const appointment = await tx.appointment.create({
        data: {
          patientId: patient.id,
          doctorProfileId: profile.id,
          slotId: slot.id,
          appointmentDate: startsAt,
          expiresAt: new Date(Date.now() + 600_000),
          quotedAmount: '195.25',
          quotedCurrency: 'EGP',
        },
      });
      await tx.slotReservation.create({
        data: { slotId: slot.id, appointmentId: appointment.id },
      });
      return { patient, outsider, doctor, admin, specialty, appointment };
    });
    const { patient, outsider, doctor, admin, specialty } = fixture;
    const cleanup = async () => {
      await prisma.user.deleteMany({
        where: { id: { in: [patient.id, outsider.id, doctor.id, admin.id] } },
      });
      await prisma.specialty.delete({ where: { id: specialty.id } });
      intents.clear();
    };
    return { ...fixture, cleanup };
  }

  function start(appointmentId: string, actorId: string) {
    return request(app.getHttpServer())
      .post(`${prefix}/payments/initiate`)
      .set('Authorization', token(actorId))
      .send({ appointmentId, paymentMethod: PaymentMethod.VISA_CARD });
  }

  function verifiedCapture(intentId: string, amount?: number) {
    const intent = intents.get(intentId);
    if (!intent) throw new Error('Missing test intent');
    const body = JSON.stringify({
      type: 'payment_intent.succeeded',
      livemode: false,
      data: {
        object: {
          ...intent,
          status: 'succeeded',
          amount_received: amount ?? intent.amount,
        },
      },
    });
    const signature = signer.webhooks.generateTestHeaderString({
      payload: body,
      secret: webhookSecret,
    });
    return request(app.getHttpServer())
      .post(`${prefix}/payments/webhooks/stripe`)
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signature)
      .send(body);
  }

  async function boundIntent(appointmentId: string) {
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { appointmentId },
    });
    if (!payment.paymentIntentId)
      throw new Error('Missing bound payment intent');
    return payment.paymentIntentId;
  }

  it('uses the booking quote and exposes a safe projection to allowed participants', async () => {
    const f = await fixture();
    try {
      const read = `${prefix}/payments/appointment/${f.appointment.id}`;
      const server = request(app.getHttpServer());
      await start(f.appointment.id, f.outsider.id).expect(404);
      await start(f.appointment.id, f.patient.id)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ amount: '195.25', currency: 'EGP' }),
        );
      await server.get(read).expect(401);
      await server
        .get(read)
        .set('Authorization', token(f.outsider.id))
        .expect(404);
      for (const actor of [f.patient, f.doctor, f.admin]) {
        await server
          .get(read)
          .set('Authorization', token(actor.id))
          .expect(200)
          .expect(({ body }) =>
            expect(body).not.toHaveProperty('paymentIntentId'),
          );
      }
    } finally {
      await f.cleanup();
    }
  });

  it('confirms a Paymob booking only from its signed EGP transaction', async () => {
    const f = await fixture();
    try {
      await prisma.user.update({
        where: { id: f.patient.id },
        data: {
          email: `${f.patient.id}@example.test`,
          mobile: '+201555500001',
        },
      });
      const server = request(app.getHttpServer());
      const checkout = `${prefix}/payments/paymob/checkout`;
      await server
        .post(checkout)
        .set('Authorization', token(f.outsider.id))
        .send({ appointmentId: f.appointment.id })
        .expect(404);
      await server
        .post(checkout)
        .set('Authorization', token(f.patient.id))
        .send({ appointmentId: f.appointment.id })
        .expect(200);
      const event = paymobEvent(19525);
      const webhook = (signature: string) =>
        server
          .post(`${prefix}/payments/webhooks/paymob`)
          .query({ hmac: signature })
          .send(event.body);
      await webhook('0'.repeat(128)).expect(400);
      await Promise.all([
        webhook(event.signature).expect(200),
        webhook(event.signature).expect(200),
      ]);
      const row = await prisma.appointment.findUniqueOrThrow({
        where: { id: f.appointment.id },
        include: { payment: true },
      });
      expect(row).toMatchObject({
        status: 'CONFIRMED',
        payment: {
          status: 'COMPLETED',
          paymentMethod: 'PAYMOB',
          currency: 'EGP',
          transactionId: '88601',
        },
      });
    } finally {
      await f.cleanup();
    }
  });

  it('reuses one payment when checkout is started simultaneously', async () => {
    const f = await fixture();
    try {
      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          start(f.appointment.id, f.patient.id).expect(200),
        ),
      );
      for (const { body } of responses) expect(body).toEqual(responses[0].body);
      expect(
        await prisma.payment.count({
          where: { appointmentId: f.appointment.id },
        }),
      ).toBe(1);
      expect(intents.size).toBe(1);
    } finally {
      await f.cleanup();
    }
  });

  it('validates the amount and confirms the booking once under concurrent provider delivery', async () => {
    const f = await fixture();
    try {
      await start(f.appointment.id, f.patient.id).expect(200);
      const id = await boundIntent(f.appointment.id);
      await verifiedCapture(id, 19524).expect(409);
      const where = { id: f.appointment.id };
      expect(
        await prisma.appointment.findUniqueOrThrow({ where }),
      ).toMatchObject({ status: 'PENDING' });
      await Promise.all([
        verifiedCapture(id).expect(200),
        verifiedCapture(id).expect(200),
      ]);
      const appointment = await prisma.appointment.findUniqueOrThrow({
        where,
        include: { payment: true },
      });
      expect(appointment).toMatchObject({
        status: 'CONFIRMED',
        expiresAt: null,
        payment: { status: 'COMPLETED' },
      });
      expect(
        await prisma.notification.count({
          where: {
            type: 'APPOINTMENT_CONFIRMED',
            userId: { in: [f.patient.id, f.doctor.id] },
          },
        }),
      ).toBe(2);
    } finally {
      await f.cleanup();
    }
  });

  it('queues a full refund when capture is reported after expiry', async () => {
    const f = await fixture();
    try {
      await start(f.appointment.id, f.patient.id).expect(200);
      await prisma.appointment.update({
        where: { id: f.appointment.id },
        data: { expiresAt: new Date(0) },
      });
      await verifiedCapture(await boundIntent(f.appointment.id)).expect(200);
      const row = await prisma.appointment.findUniqueOrThrow({
        where: { id: f.appointment.id },
        include: { payment: true },
      });
      expect(row.status).toBe(AppointmentStatus.EXPIRED);
      expect(row.payment?.status).toBe(PaymentStatus.REFUND_PENDING);
      expect(row.payment?.refundAmount?.toFixed(2)).toBe('195.25');
    } finally {
      await f.cleanup();
    }
  });

  function startPaymob(appointmentId: string, patientId: string) {
    return request(app.getHttpServer())
      .post(`${prefix}/payments/paymob/checkout`)
      .set('Authorization', token(patientId))
      .send({ appointmentId });
  }

  it('does not use a different paid booking when a Paymob return has no reference', async () => {
    const f = await fixture();
    try {
      await prisma.user.update({
        where: { id: f.patient.id },
        data: {
          email: `${f.patient.id}@example.test`,
          mobile: '+201555500001',
        },
      });
      await startPaymob(f.appointment.id, f.patient.id).expect(200);
      const event = paymobEvent(19525);
      const server = request(app.getHttpServer());
      await server
        .post(`${prefix}/payments/webhooks/paymob`)
        .query({ hmac: event.signature })
        .send(event.body)
        .expect(200);
      const unpaid = await prisma.appointment.create({
        data: {
          patientId: f.patient.id,
          doctorProfileId: f.appointment.doctorProfileId,
          appointmentDate: new Date(Date.now() + 86_400_000),
          status: AppointmentStatus.PENDING,
        },
      });
      const verify = (body: object) =>
        server
          .post(`${prefix}/payments/paymob/verify`)
          .set('Authorization', token(f.patient.id))
          .send(body)
          .expect(200);
      for (const context of [
        {},
        { appointmentId: unpaid.id },
        { appointmentId: unpaid.id, orderId: '66901' },
      ]) {
        await verify(context).expect({ status: 'not_found' });
      }
      await verify({ appointmentId: f.appointment.id }).expect({
        status: 'confirmed',
        appointmentId: f.appointment.id,
      });
    } finally {
      await f.cleanup();
    }
  });

  it('reports refund pending when the hold expires during checkout inquiry', async () => {
    const f = await fixture();
    await prisma.user.update({
      where: { id: f.patient.id },
      data: { email: `${f.patient.id}@example.test`, mobile: '+201555500001' },
    });
    const inquiry = jest.spyOn(paymob, 'readOrderTransaction');
    try {
      await startPaymob(f.appointment.id, f.patient.id).expect(200);
      const event = paymobEvent(19525);
      const capture = paymob.verifyCallback(event.body, event.signature);
      expect(capture).not.toBeNull();
      inquiry.mockImplementationOnce(async () => {
        await prisma.appointment.update({
          where: { id: f.appointment.id },
          data: { expiresAt: new Date(0) },
        });
        return capture;
      });

      await startPaymob(f.appointment.id, f.patient.id)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'PAYMENT_REFUND_PENDING' }),
        );
      const row = await prisma.appointment.findUniqueOrThrow({
        where: { id: f.appointment.id },
        include: { payment: true },
      });
      expect(row.status).toBe(AppointmentStatus.EXPIRED);
      expect(row.payment?.status).toBe(PaymentStatus.REFUND_PENDING);
    } finally {
      inquiry.mockRestore();
      await f.cleanup();
    }
  });

  it('queues one full refund when capture arrives after reconciliation marked payment failed', async () => {
    const f = await fixture();
    await prisma.user.update({
      where: { id: f.patient.id },
      data: { email: `${f.patient.id}@example.test`, mobile: '+201555500001' },
    });
    const inquiry = jest
      .spyOn(paymob, 'readOrderTransaction')
      .mockResolvedValue(null);
    try {
      await startPaymob(f.appointment.id, f.patient.id).expect(200);
      await prisma.appointment.update({
        where: { id: f.appointment.id },
        data: { expiresAt: new Date(0) },
      });
      await prisma.payment.update({
        where: { appointmentId: f.appointment.id },
        data: { createdAt: new Date(0) },
      });
      await app.get(PaymobService).runReconcileBatch();
      const where = { appointmentId: f.appointment.id };
      expect((await prisma.payment.findUniqueOrThrow({ where })).status).toBe(
        PaymentStatus.FAILED,
      );

      const event = paymobEvent(19525);
      const deliverCapture = () =>
        request(app.getHttpServer())
          .post(`${prefix}/payments/webhooks/paymob`)
          .query({ hmac: event.signature })
          .send(event.body)
          .expect(200);
      await deliverCapture();
      const first = await prisma.payment.findUniqueOrThrow({ where });
      await deliverCapture();
      const replay = await prisma.payment.findUniqueOrThrow({ where });

      expect(first.status).toBe(PaymentStatus.REFUND_PENDING);
      expect(first.refundAmount?.toFixed(2)).toBe('195.25');
      expect(first.failureReason).toBeNull();
      expect(replay).toEqual(first);
      expect(
        (
          await prisma.appointment.findUniqueOrThrow({
            where: { id: f.appointment.id },
          })
        ).status,
      ).toBe(AppointmentStatus.EXPIRED);
    } finally {
      inquiry.mockRestore();
      await f.cleanup();
    }
  });

  it.each([
    ['patient', 48, '136.68'],
    ['patient', 12, null],
    ['doctor', 12, '195.25'],
  ] as const)(
    'applies the cancellation policy for %s at %s hours',
    async (actor, hours, refund) => {
      const f = await fixture(hours);
      try {
        await start(f.appointment.id, f.patient.id).expect(200);
        await verifiedCapture(await boundIntent(f.appointment.id)).expect(200);
        await request(app.getHttpServer())
          .post(`${prefix}/appointments/${f.appointment.id}/cancel`)
          .set('Authorization', token(f[actor].id))
          .send({})
          .expect(201);
        const row = await prisma.payment.findUniqueOrThrow({
          where: { appointmentId: f.appointment.id },
        });
        expect(row.refundAmount?.toFixed(2) ?? null).toBe(refund);
        expect(row.status).toBe(
          refund ? PaymentStatus.REFUND_PENDING : PaymentStatus.COMPLETED,
        );
      } finally {
        await f.cleanup();
      }
    },
  );
});
