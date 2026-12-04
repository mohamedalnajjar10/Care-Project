import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { AppointmentStatus, CallType, UserRole } from '@prisma/client';
import { io } from 'socket.io-client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ChatService } from '../src/chat/chat.service';
import { StorageService } from '../src/storage/storage.service';
import { CallsService } from '../src/calls/calls.service';
import { PaymobStrategy } from '../src/payments/strategies/paymob.strategy';
import { PrismaService } from '../src/prisma/prisma.service';
import { configureSocketAdapter } from '../src/redis/socket.adapter';

describe('Settlements, Chat, Attachments & Calls (e2e)', () => {
  const paymobSecret = 'paymob-e2e-comms-secret';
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

  function signPaymobEvent(
    orderId: number,
    transactionId: number,
    amount: number,
  ) {
    const created = '2026-11-29T10:20:24.215253';
    const obj = {
      amount_cents: amount,
      created_at: created,
      currency: 'EGP',
      error_occured: false,
      has_parent_transaction: false,
      id: transactionId,
      integration_id: 74,
      is_3d_secure: true,
      is_auth: false,
      is_capture: false,
      is_refunded: false,
      is_standalone_payment: true,
      is_voided: false,
      order: { id: orderId },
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
      transactionId,
      74,
      true,
      false,
      false,
      false,
      true,
      false,
      orderId,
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

  let app: INestApplication<App>;
  let prisma: PrismaService;
  let prefix: string;

  beforeAll(async () => {
    const orderNum = 77000 + Math.floor(Math.random() * 10000);
    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PaymobStrategy)
      .useValue(
        Object.assign(paymob, {
          createCheckout() {
            return Promise.resolve({
              orderId: String(orderNum),
              checkoutUrl: 'https://eg.checkout.paymob.com/',
            });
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
    await configureSocketAdapter(app);
    await app.listen(0, '127.0.0.1');
    (app as unknown as { __testOrderNum?: number }).__testOrderNum = orderNum;
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  function bearer(id: string) {
    const secret = app
      .get(ConfigService)
      .getOrThrow<string>('JWT_ACCESS_SECRET');
    return `Bearer ${app.get(JwtService).sign({ sub: id }, { secret, expiresIn: '5m' })}`;
  }

  it('opens chat, records 3% settlement, supports private attachments, and enforces call windows', async () => {
    const orderNum =
      (app as unknown as { __testOrderNum?: number }).__testOrderNum ?? 77101;
    const txId = orderNum + 10000;
    const now = new Date();
    const visitTime = new Date(now.getTime() + 60_000);

    const setup = await prisma.$transaction(async (tx) => {
      const patient = await tx.user.create({
        data: {
          fullName: 'E2E Patient',
          role: UserRole.PATIENT,
          email: `${randomUUID()}@example.test`,
          mobile: `+2010${Math.floor(10000000 + Math.random() * 89999999)}`,
        },
      });
      const outsider = await tx.user.create({
        data: { fullName: 'E2E Outsider', role: UserRole.PATIENT },
      });
      const doctor = await tx.user.create({
        data: { fullName: 'Dr. E2E Comms', role: UserRole.DOCTOR },
      });
      const admin = await tx.user.create({
        data: { fullName: 'E2E Admin', role: UserRole.ADMIN },
      });
      const specialty = await tx.specialty.create({
        data: { name: `Spec-${randomUUID()}` },
      });
      const doctorProfile = await tx.doctorProfile.create({
        data: {
          userId: doctor.id,
          specialtyId: specialty.id,
          hospitalName: 'Nile Clinic',
          workingHours: '09:00-17:00',
          clinicTimezone: 'Africa/Cairo',
          consultationFee: '200.00',
        },
      });
      const slot = await tx.appointmentSlot.create({
        data: {
          doctorProfileId: doctorProfile.id,
          startsAt: visitTime,
          endsAt: new Date(visitTime.getTime() + 1_800_000),
        },
      });
      const appointment = await tx.appointment.create({
        data: {
          patientId: patient.id,
          doctorProfileId: doctorProfile.id,
          slotId: slot.id,
          appointmentDate: visitTime,
          expiresAt: new Date(now.getTime() + 600_000),
          quotedAmount: '200.00',
          quotedCurrency: 'EGP',
        },
      });
      await tx.slotReservation.create({
        data: { slotId: slot.id, appointmentId: appointment.id },
      });
      return {
        patient,
        outsider,
        doctor,
        admin,
        specialty,
        doctorProfile,
        appointment,
      };
    });

    try {
      const server = request(app.getHttpServer());
      await server
        .post(`${prefix}/payments/paymob/checkout`)
        .set('Authorization', bearer(setup.patient.id))
        .send({ appointmentId: setup.appointment.id })
        .expect(200);

      const event = signPaymobEvent(orderNum, txId, 20000);
      await server
        .post(`${prefix}/payments/webhooks/paymob`)
        .query({ hmac: event.signature })
        .send(event.body)
        .expect(200);

      // 1. Settlement 3% ledger recorded & Doctor/Admin lifecycle works
      const settlementsRes = await server
        .get(`${prefix}/doctor/settlements`)
        .set('Authorization', bearer(setup.doctor.id))
        .expect(200);
      const settlementsBody = settlementsRes.body as {
        data: {
          id: string;
          grossMinor: number;
          platformFeeMinor: number;
          netPayoutMinor: number;
          status: string;
        }[];
      };
      expect(settlementsBody.data[0]).toMatchObject({
        grossMinor: 20000,
        platformFeeMinor: 600,
        netPayoutMinor: 19400,
        status: 'DRAFT',
      });
      const settlement = settlementsBody.data[0];

      await server
        .get(`${prefix}/doctor/settlements`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(403);

      const year = Number(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Africa/Cairo',
          year: 'numeric',
        }).format(now),
      );
      const month = Number(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Africa/Cairo',
          month: '2-digit',
        }).format(now),
      );
      await server
        .post(`${prefix}/admin/settlements/close-month`)
        .set('Authorization', bearer(setup.admin.id))
        .send({ year, month })
        .expect(201);
      await server
        .post(`${prefix}/admin/settlements/${settlement.id}/mark-paid`)
        .set('Authorization', bearer(setup.admin.id))
        .send({ payoutReference: 'PAYMOB-PAYOUT-E2E-1' })
        .expect(201)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            status: 'PAID',
            payoutReference: 'PAYMOB-PAYOUT-E2E-1',
          }),
        );

      // 2. Chat conversation opened automatically after first paid booking
      const convRes = await server
        .get(`${prefix}/chat/conversations`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(200);
      const conversations = (convRes.body as { data: { id: string }[] }).data;
      expect(conversations).toHaveLength(1);
      const conversationId = conversations[0].id;

      // Outsider blocked (anti-IDOR)
      await server
        .get(`${prefix}/chat/conversations/${conversationId}/messages`)
        .set('Authorization', bearer(setup.outsider.id))
        .expect(404);

      // Socket.IO WS ticket + real-time chat message delivery
      const ticketRes = await server
        .post(`${prefix}/auth/ws-ticket`)
        .set('Authorization', bearer(setup.doctor.id))
        .expect(200);
      const { ticket } = ticketRes.body as { ticket: string };
      const doctorSocket = io(`${await app.getUrl()}/chat`, {
        auth: { ticket },
        autoConnect: false,
        reconnection: false,
      });

      const receivedRealtime = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Chat socket timed out')),
          4000,
        );
        doctorSocket.once('connect_error', reject);
        doctorSocket.once('message', (msg: unknown) => {
          clearTimeout(timer);
          resolve(msg);
        });
        doctorSocket.once('connect', () => {
          doctorSocket.emit('joinConversation', { conversationId });
        });
      });
      doctorSocket.connect();
      await new Promise((r) => setTimeout(r, 150));

      const cid = randomUUID();
      const sendMessage = (body: string) =>
        server
          .post(`${prefix}/chat/conversations/${conversationId}/messages`)
          .set('Authorization', bearer(setup.patient.id))
          .send({ clientMessageId: cid, body });
      const [firstSend, secondSend] = await Promise.all([
        sendMessage('Hello Dr. E2E').expect(201),
        sendMessage('Hello Dr. E2E').expect(201),
      ]);
      expect((secondSend.body as { id: string }).id).toBe(
        (firstSend.body as { id: string }).id,
      );
      await sendMessage('Different body').expect(409);
      await expect(receivedRealtime).resolves.toMatchObject({
        body: 'Hello Dr. E2E',
      });
      doctorSocket.disconnect();

      // Private Attachment: presign -> upload -> confirm -> attach -> download-url
      const clientUploadId = randomUUID();
      const presignUpload = (uploadId: string) =>
        server
          .post(
            `${prefix}/chat/conversations/${conversationId}/attachments/presign`,
          )
          .set('Authorization', bearer(setup.patient.id))
          .send({
            clientUploadId: uploadId,
            fileName: 'blood-test.png',
            mimeType: 'image/png',
            sizeBytes: 12,
          })
          .expect(201);
      const presignRes = await presignUpload(clientUploadId);
      await presignUpload(clientUploadId).expect(({ body }) =>
        expect(body).toMatchObject({
          attachment: {
            id: (presignRes.body as { attachment: { id: string } }).attachment
              .id,
          },
        }),
      );
      const presign = presignRes.body as {
        attachment: { id: string };
        uploadUrl: string;
      };
      const uploadUrl = new URL(presign.uploadUrl);
      const pngBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
      ]);
      const confirmPath = `${prefix}/chat/conversations/${conversationId}/attachments/${presign.attachment.id}/confirm`;
      await server
        .post(confirmPath)
        .set('Authorization', bearer(setup.patient.id))
        .expect(400);
      await server
        .put(`${uploadUrl.pathname}${uploadUrl.search}`)
        .set('Content-Type', 'image/png')
        .send(pngBytes)
        .expect(200);
      await server.post(confirmPath).expect(401);
      await server
        .put(`${uploadUrl.pathname}${uploadUrl.search}`)
        .set('Content-Type', 'image/png')
        .send(pngBytes)
        .expect(409);
      await server
        .post(
          `${prefix}/chat/conversations/${conversationId}/attachments/${presign.attachment.id}/confirm`,
        )
        .set('Authorization', bearer(setup.patient.id))
        .expect(200);
      const sendAttachment = () =>
        server
          .post(`${prefix}/chat/conversations/${conversationId}/messages`)
          .set('Authorization', bearer(setup.patient.id))
          .send({
            attachmentId: presign.attachment.id,
            clientMessageId: clientUploadId,
          })
          .expect(201);
      const sentAttachment = await sendAttachment();
      await sendAttachment().expect(({ body }) =>
        expect(body).toEqual(sentAttachment.body as unknown),
      );
      expect(
        await prisma.message.count({
          where: { conversationId, clientMessageId: clientUploadId },
        }),
      ).toBe(1);

      const abandoned = (await presignUpload(randomUUID()))
        .body as typeof presign;
      const abandonedUrl = new URL(abandoned.uploadUrl);
      await server
        .put(`${abandonedUrl.pathname}${abandonedUrl.search}`)
        .set('Content-Type', 'image/png')
        .send(pngBytes)
        .expect(200);
      const orphan = await prisma.messageAttachment.update({
        where: { id: abandoned.attachment.id },
        data: { createdAt: new Date(0) },
      });
      await app.get(ChatService).cleanupAbandonedAttachments();
      expect(
        await prisma.messageAttachment.findUnique({ where: { id: orphan.id } }),
      ).toBeNull();
      await expect(
        app.get(StorageService).readLocalObject(orphan.objectKey),
      ).rejects.toHaveProperty('code', 'ENOENT');
      await server
        .get(
          `${prefix}/chat/conversations/${conversationId}/attachments/${presign.attachment.id}/download-url`,
        )
        .set('Authorization', bearer(setup.doctor.id))
        .expect(200);

      // 3. Calls: start within window -> join -> end (outsider blocked)
      await server
        .post(`${prefix}/calls/appointments/${setup.appointment.id}/start`)
        .set('Authorization', bearer(setup.outsider.id))
        .send({ callType: CallType.VIDEO })
        .expect(404);
      const startCall = (userId: string) =>
        server
          .post(`${prefix}/calls/appointments/${setup.appointment.id}/start`)
          .set('Authorization', bearer(userId))
          .send({ callType: CallType.VIDEO })
          .expect(200);
      const [startCallRes, concurrentCallRes] = await Promise.all([
        startCall(setup.patient.id),
        startCall(setup.doctor.id),
      ]);
      expect(
        (concurrentCallRes.body as { session: { id: string } }).session.id,
      ).toBe((startCallRes.body as { session: { id: string } }).session.id);
      const startBody = startCallRes.body as {
        session: { id: string };
        credentials: {
          provider: string;
          turnConfigured: boolean;
          expiresAt: string;
          iceServers: { urls: string | string[] }[];
        };
      };
      expect(startBody.credentials).toMatchObject({
        provider: 'webrtc',
        turnConfigured: false,
      });
      expect(Date.parse(startBody.credentials.expiresAt)).toBeGreaterThan(
        Date.now(),
      );
      expect(startBody.credentials.iceServers.length).toBeGreaterThan(0);
      expect(startBody.credentials).not.toHaveProperty('token');

      const callId = startBody.session.id;
      await server
        .post(`${prefix}/calls/${callId}/join`)
        .set('Authorization', bearer(setup.doctor.id))
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ session: { status: 'ACTIVE' } }),
        );

      // WebSocket /calls signaling: room join, non-participant rejection, ready + offer relay
      const [patientWsRes, doctorWsRes, outsiderWsRes] = await Promise.all([
        server
          .post(`${prefix}/auth/ws-ticket`)
          .set('Authorization', bearer(setup.patient.id))
          .expect(200),
        server
          .post(`${prefix}/auth/ws-ticket`)
          .set('Authorization', bearer(setup.doctor.id))
          .expect(200),
        server
          .post(`${prefix}/auth/ws-ticket`)
          .set('Authorization', bearer(setup.outsider.id))
          .expect(200),
      ]);
      const baseWsUrl = await app.getUrl();
      const patientCallSocket = io(`${baseWsUrl}/calls`, {
        auth: { ticket: (patientWsRes.body as { ticket: string }).ticket },
        autoConnect: false,
        reconnection: false,
      });
      const doctorCallSocket = io(`${baseWsUrl}/calls`, {
        auth: { ticket: (doctorWsRes.body as { ticket: string }).ticket },
        autoConnect: false,
        reconnection: false,
      });
      const outsiderCallSocket = io(`${baseWsUrl}/calls`, {
        auth: { ticket: (outsiderWsRes.body as { ticket: string }).ticket },
        autoConnect: false,
        reconnection: false,
      });

      try {
        await Promise.all([
          new Promise<void>((resolve, reject) => {
            patientCallSocket.once('connect', resolve);
            patientCallSocket.once('connect_error', reject);
            patientCallSocket.connect();
          }),
          new Promise<void>((resolve, reject) => {
            doctorCallSocket.once('connect', resolve);
            doctorCallSocket.once('connect_error', reject);
            doctorCallSocket.connect();
          }),
          new Promise<void>((resolve, reject) => {
            outsiderCallSocket.once('connect', resolve);
            outsiderCallSocket.once('connect_error', reject);
            outsiderCallSocket.connect();
          }),
        ]);

        await patientCallSocket.emitWithAck('joinCall', { callId });
        await doctorCallSocket.emitWithAck('joinCall', { callId });

        const outsiderRejected = new Promise<unknown>((resolve) => {
          outsiderCallSocket.once('exception', resolve);
        });
        outsiderCallSocket.emit('joinCall', { callId });
        await expect(outsiderRejected).resolves.toMatchObject({
          status: 'error',
        });

        const offerReceived = new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Calls signal timed out')),
            4000,
          );
          doctorCallSocket.once('signal', (packet: unknown) => {
            clearTimeout(timer);
            resolve(packet);
          });
        });
        patientCallSocket.emit('signal', {
          callId,
          signal: {
            type: 'offer',
            sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n',
          },
        });
        await expect(offerReceived).resolves.toMatchObject({
          callId,
          fromUserId: setup.patient.id,
          signal: {
            type: 'offer',
            sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n',
          },
        });
        await prisma.callSession.update({
          where: { id: callId },
          data: { expiresAt: new Date(Date.now() - 1000) },
        });
        await server
          .post(`${prefix}/calls/${callId}/join`)
          .set('Authorization', bearer(setup.doctor.id))
          .expect(409);

        const expiredEvents = [patientCallSocket, doctorCallSocket].map(
          (socket) =>
            new Promise<unknown>((resolve) =>
              socket.once('call:state', resolve),
            ),
        );
        await app.get(CallsService).expireStaleCalls();
        for (const event of await Promise.all(expiredEvents)) {
          expect(event).toMatchObject({ id: callId, status: 'ENDED' });
        }
      } finally {
        patientCallSocket.disconnect();
        doctorCallSocket.disconnect();
        outsiderCallSocket.disconnect();
      }

      await server
        .post(`${prefix}/calls/${callId}/end`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ status: 'ENDED' }));

      // Verify confirmed status remained intact
      const finalAppointment = await prisma.appointment.findUniqueOrThrow({
        where: { id: setup.appointment.id },
      });
      expect(finalAppointment.status).toBe(AppointmentStatus.CONFIRMED);

      // A room left open by an older deployment must not block a new visit.
      const obsoleteRoom = await prisma.callSession.create({
        data: {
          appointmentId: setup.appointment.id,
          initiatedById: setup.patient.id,
          callType: CallType.VIDEO,
          roomName: 'obsolete-' + randomUUID(),
          expiresAt: new Date(
            finalAppointment.appointmentDate.getTime() + 25 * 60_000,
          ),
        },
      });
      const nextCall = await startCall(setup.patient.id);
      const nextCallId = (nextCall.body as { session: { id: string } }).session
        .id;
      expect(nextCallId).not.toBe(obsoleteRoom.id);
      expect(
        await prisma.callSession.findUnique({ where: { id: obsoleteRoom.id } }),
      ).toMatchObject({ status: 'ENDED' });

      // 4. Doctor ends consultation -> closes active calls, blocks new audio/video calls & chat messages, preserves read-only history
      // Even if an older elapsed CONFIRMED appointment exists from hours ago, it must NOT keep chat open.
      await prisma.appointment.create({
        data: {
          patientId: setup.patient.id,
          doctorProfileId: setup.doctorProfile.id,
          appointmentDate: new Date(Date.now() - 2 * 3_600_000),
          status: AppointmentStatus.CONFIRMED,
          quotedAmount: '200.00',
          quotedCurrency: 'EGP',
          payment: {
            create: {
              amount: '200.00',
              currency: 'EGP',
              paymentMethod: 'PAYMOB',
              status: 'COMPLETED',
              completedAt: new Date(Date.now() - 3 * 3_600_000),
            },
          },
        },
      });
      await server
        .post(`${prefix}/appointments/${setup.appointment.id}/complete`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(403);
      const appointmentWhere = { id: setup.appointment.id };
      await prisma.appointment.update({
        where: appointmentWhere,
        data: { appointmentDate: new Date(Date.now() + 60_000) },
      });
      await server
        .post(`${prefix}/appointments/${setup.appointment.id}/complete`)
        .set('Authorization', bearer(setup.doctor.id))
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'BOOKING_NOT_STARTED' }),
        );
      expect(
        await prisma.callSession.findUnique({ where: { id: nextCallId } }),
      ).toMatchObject({ status: 'RINGING' });

      await prisma.appointment.update({
        where: appointmentWhere,
        data: { appointmentDate: new Date(Date.now() - 60_000) },
      });
      await server
        .post(`${prefix}/appointments/${setup.appointment.id}/complete`)
        .set('Authorization', bearer(setup.doctor.id))
        .expect(201)
        .expect(({ body }) =>
          expect(body).toMatchObject({ status: 'COMPLETED' }),
        );
      await server
        .post(`${prefix}/calls/${nextCallId}/join`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(409);
      await server
        .post(`${prefix}/calls/appointments/${setup.appointment.id}/start`)
        .set('Authorization', bearer(setup.patient.id))
        .send({ callType: CallType.VIDEO })
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'CALL_APPOINTMENT_ENDED' }),
        );
      await server
        .post(`${prefix}/calls/appointments/${setup.appointment.id}/start`)
        .set('Authorization', bearer(setup.patient.id))
        .send({ callType: CallType.AUDIO })
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'CALL_APPOINTMENT_ENDED' }),
        );
      await server
        .post(`${prefix}/chat/conversations/${conversationId}/messages`)
        .set('Authorization', bearer(setup.patient.id))
        .send({
          clientMessageId: randomUUID(),
          body: 'Message after consultation ended',
        })
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'CONSULTATION_ENDED' }),
        );
      await server
        .post(
          `${prefix}/chat/conversations/${conversationId}/attachments/presign`,
        )
        .set('Authorization', bearer(setup.patient.id))
        .send({
          fileName: 'after-close.png',
          mimeType: 'image/png',
          sizeBytes: 12,
        })
        .expect(409);
      // Read-only history and past attachment downloads stay accessible
      await server
        .get(`${prefix}/chat/conversations`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(200)
        .expect(({ body }) => {
          const items = (
            body as {
              data: { canSendMessages: boolean; closedReason: string | null }[];
            }
          ).data;
          expect(items[0]).toMatchObject({
            canSendMessages: false,
            closedReason: 'CONSULTATION_ENDED',
          });
        });
      await server
        .get(`${prefix}/chat/conversations/${conversationId}/messages`)
        .set('Authorization', bearer(setup.patient.id))
        .expect(200);
      await server
        .get(
          `${prefix}/chat/conversations/${conversationId}/attachments/${presign.attachment.id}/download-url`,
        )
        .set('Authorization', bearer(setup.patient.id))
        .expect(200);
      expect(
        await prisma.callSession.findUnique({ where: { id: nextCallId } }),
      ).toMatchObject({ status: 'ENDED' });
    } finally {
      await prisma.user.deleteMany({
        where: {
          id: {
            in: [
              setup.patient.id,
              setup.outsider.id,
              setup.doctor.id,
              setup.admin.id,
            ],
          },
        },
      });
      await prisma.specialty.delete({ where: { id: setup.specialty.id } });
    }
  });

  it('pages older conversations and finds them by participant without including other users', async () => {
    const marker = randomUUID();
    const doctor = await prisma.user.create({
      data: { fullName: 'Pagination Doctor', role: UserRole.DOCTOR },
    });
    const specialty = await prisma.specialty.create({ data: { name: marker } });
    const patients = Array.from({ length: 51 }, (_, i) => ({
      id: randomUUID(),
      fullName: `${marker} Patient ${i === 0 ? 'Oldest' : i}`,
      role: UserRole.PATIENT,
    }));
    try {
      const profile = await prisma.doctorProfile.create({
        data: {
          userId: doctor.id,
          specialtyId: specialty.id,
          workingHours: '09:00-17:00',
          hospitalName: 'Pagination Clinic',
          consultationFee: '100.00',
        },
      });
      await prisma.user.createMany({ data: patients });
      const records = patients.map((patient, index) => ({
        id: randomUUID(),
        patientId: patient.id,
        doctorProfileId: profile.id,
        updatedAt: new Date(Date.UTC(2025, 0, 1) + index * 1000),
      }));
      await prisma.conversation.createMany({ data: records });
      const server = request(app.getHttpServer());
      const list = (actor: string) =>
        server
          .get(`${prefix}/chat/conversations`)
          .set('Authorization', bearer(actor))
          .expect(200);
      const { data, nextCursor } = (await list(doctor.id)).body as {
        data: { id: string }[];
        nextCursor: { updatedAt: string; id: string };
      };
      expect(data).toHaveLength(50);
      expect(data.some((item) => item.id === records[0].id)).toBe(false);
      const next = (
        await list(doctor.id).query({
          cursorUpdatedAt: nextCursor.updatedAt,
          cursorId: nextCursor.id,
        })
      ).body as { data: { id: string }[] };
      expect(next.data.map((item) => item.id)).toEqual([records[0].id]);
      await list(doctor.id)
        .query({ q: `${marker} Patient Oldest` })
        .expect(({ body }) =>
          expect(body).toMatchObject({ data: [{ id: records[0].id }] }),
        );
      await list(patients[1].id)
        .query({ q: `${marker} Patient Oldest` })
        .expect({ data: [], nextCursor: null });
    } finally {
      await prisma.user.deleteMany({
        where: { id: { in: [doctor.id, ...patients.map(({ id }) => id)] } },
      });
      await prisma.specialty.delete({ where: { id: specialty.id } });
    }
  });
});
