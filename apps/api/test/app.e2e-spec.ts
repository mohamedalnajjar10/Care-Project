import { createHash, randomInt, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { io } from 'socket.io-client';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { RedisService } from '../src/redis/redis.service';
import { SharedRateLimitStorage } from '../src/redis/rate-limit.storage';
import { configureSocketAdapter } from '../src/redis/socket.adapter';
import { NotificationsService } from '../src/notifications/notifications.service';
import { SmsService } from '../src/sms/sms.service';
import { withBackgroundJobLease } from '../src/prisma/background-job-lease';
import { CareSearchIndexer } from '../src/search/indexes/care-search.indexer';
import { MeiliService } from '../src/search/meili/meili.service';
import { AppointmentsService } from '../src/appointments/appointments.service';

describe('Care API (e2e)', () => {
  const sendOtp = jest.fn<Promise<void>, [string, string]>();
  let app: INestApplication<App>;
  let apiPrefix: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(SmsService)
      .useValue({ sendOtp })
      .compile();

    const config = moduleFixture.get(ConfigService);
    const database = new URL(config.getOrThrow<string>('DATABASE_URL'));
    if (
      database.protocol !== 'mysql:' ||
      database.host !== '127.0.0.1:33306' ||
      database.pathname !== '/care_dev' ||
      database.search
    ) {
      throw new Error('E2E tests require the local Care development database.');
    }
    app = moduleFixture.createNestApplication();
    apiPrefix = '/' + configureApp(app);
    await configureSocketAdapter(app);
    await app.listen(0, '127.0.0.1');
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  it('allows another database client to take a released or expired job lease', async () => {
    const first = app.get(PrismaService);
    const second = new PrismaService();
    const name = `lease-test-${randomUUID()}`;
    const calls: string[] = [];
    try {
      await withBackgroundJobLease(first, name, 30, async () => {
        await Promise.all([
          second.$queryRaw`SELECT 1`,
          withBackgroundJobLease(second, name, 30, () => {
            calls.push('overlap');
            return Promise.resolve();
          }),
        ]);
      });
      await withBackgroundJobLease(second, name, 30, () => {
        calls.push('released');
        return Promise.resolve();
      });
      await first.backgroundJobLease.create({
        data: { name, owner: randomUUID(), expiresAt: new Date(0) },
      });
      await withBackgroundJobLease(second, name, 30, () => {
        calls.push('expired');
        return Promise.resolve();
      });
      expect(calls).toEqual(['released', 'expired']);
    } finally {
      await first.backgroundJobLease.deleteMany({ where: { name } });
      await second.$disconnect();
    }
  });

  it('repairs a doctor missed by the search index after the provider recovers', async () => {
    const prisma = app.get(PrismaService);
    const meili = app.get(MeiliService);
    const indexer = new CareSearchIndexer(prisma, meili);
    const marker = randomUUID();
    const [existing, missed] = await Promise.all(
      ['Existing', 'New'].map((name) =>
        prisma.user.create({
          data: { fullName: `${marker} ${name}`, role: 'DOCTOR' },
        }),
      ),
    );
    const specialty = await prisma.specialty.create({ data: { name: marker } });
    const index = meili.getIndex();
    const indexSpy = jest.spyOn(meili, 'getIndex').mockReturnValue(index);
    const write = jest.spyOn(index, 'addDocuments');
    const doctorIds: string[] = [];
    try {
      await indexer.initialize();
      for (const user of [existing, missed]) {
        const profile = await prisma.doctorProfile.create({
          data: {
            userId: user.id,
            specialtyId: specialty.id,
            hospitalName: 'Clinic',
            workingHours: '09:00-17:00',
            consultationFee: '100.00',
          },
        });
        doctorIds.push(profile.id);
      }
      await indexer.upsertDoctorProfile(doctorIds[0]);
      write.mockRejectedValueOnce(new Error('Search unavailable'));
      await expect(indexer.upsertDoctorProfile(doctorIds[1])).rejects.toThrow(
        'Search unavailable',
      );
      const before = await index.search<{ id: string }>(marker);
      expect(before.hits.map((hit) => hit.id)).toContain(
        `doctor_${doctorIds[0]}`,
      );
      expect(before.hits.map((hit) => hit.id)).not.toContain(
        `doctor_${doctorIds[1]}`,
      );

      await indexer.reconcileDoctors();
      const recovered = await index.search<{ id: string }>(marker);
      expect(recovered.hits.map((hit) => hit.id)).toContain(
        `doctor_${doctorIds[1]}`,
      );
    } finally {
      write.mockRestore();
      indexSpy.mockRestore();
      for (const id of doctorIds) await indexer.deleteDoctorProfile(id);
      await prisma.user.deleteMany({
        where: { id: { in: [existing.id, missed.id] } },
      });
      await prisma.specialty.delete({ where: { id: specialty.id } });
    }
  });

  it('serves the API and Swagger under the configured prefix', async () => {
    const server = request(app.getHttpServer());
    await server.get(apiPrefix).expect(200, 'Hello World!');
    await server.get(`${apiPrefix}/docs-json`).expect(200);
  });

  it('scopes workspace appointments by role, owner, and the clinic calendar', async () => {
    const prisma = app.get(PrismaService);
    const http = request(app.getHttpServer());
    const secret = app
      .get(ConfigService)
      .getOrThrow<string>('JWT_ACCESS_SECRET');
    const authorization = (id: string) =>
      'Bearer ' +
      app.get(JwtService).sign({ sub: id }, { secret, expiresIn: '5m' });
    const suffix = randomUUID();
    const startsAt = new Date('2090-12-01T22:30:00.000Z');
    const fixture = await prisma.$transaction(async (tx) => {
      const specialty = await tx.specialty.create({
        data: { name: 'Workspace ' + suffix },
      });
      const admin = await tx.user.create({
        data: { fullName: 'Workspace Admin ' + suffix, role: 'ADMIN' },
      });
      const patient = await tx.user.create({
        data: { fullName: 'Workspace Patient ' + suffix },
      });
      const createDoctor = async (label: string) => {
        const user = await tx.user.create({
          data: { fullName: label + suffix, role: 'DOCTOR' },
        });
        const profile = await tx.doctorProfile.create({
          data: {
            userId: user.id,
            specialtyId: specialty.id,
            hospitalName: 'Workspace Clinic',
            workingHours: '09:00–17:00',
            clinicTimezone: 'Africa/Cairo',
          },
        });
        return { user, profile };
      };
      const doctor = await createDoctor('Workspace Doctor ');
      const other = await createDoctor('Other Doctor ');
      const appointment = await tx.appointment.create({
        data: {
          patientId: patient.id,
          doctorProfileId: doctor.profile.id,
          appointmentDate: startsAt,
          status: 'CONFIRMED',
          notes: 'Private synthetic appointment note',
        },
      });
      await tx.appointment.create({
        data: {
          patientId: patient.id,
          doctorProfileId: doctor.profile.id,
          appointmentDate: new Date('2090-12-02T00:00:00.000Z'),
          status: 'CONFIRMED',
        },
      });
      return { specialty, admin, patient, doctor, other, appointment };
    });

    const admin = authorization(fixture.admin.id);
    const doctor = authorization(fixture.doctor.user.id);
    const other = authorization(fixture.other.user.id);
    const patient = authorization(fixture.patient.id);
    const adminList = apiPrefix + '/admin/appointments';
    const doctorOverview = apiPrefix + '/doctor/overview';
    try {
      await http.get(adminList).expect(401);
      await http.get(adminList).set('Authorization', doctor).expect(403);
      await http.get(doctorOverview).set('Authorization', patient).expect(403);
      await http
        .get(apiPrefix + '/admin/overview')
        .set('Authorization', admin)
        .expect(200)
        .expect(({ body }: { body: unknown }) => {
          expect(body).toMatchObject({ timeZone: 'Africa/Cairo' });
          expect(
            (body as { activeDoctors: number }).activeDoctors,
          ).toBeGreaterThanOrEqual(2);
        });
      await http
        .get(adminList)
        .set('Authorization', admin)
        .query({
          doctor: suffix,
          from: '2090-12-02',
          to: '2090-12-02',
          limit: 1,
          page: 2,
        })
        .expect(200)
        .expect(({ body }: { body: unknown }) => {
          expect(body).toEqual({
            timeZone: 'Africa/Cairo',
            meta: { total: 2, limit: 1, page: 2, totalPages: 2 },
            data: [
              {
                id: fixture.appointment.id,
                appointmentDate: startsAt.toISOString(),
                status: 'CONFIRMED',
                doctorName: fixture.doctor.user.fullName,
              },
            ],
          });
        });
      await http
        .get(adminList)
        .set('Authorization', admin)
        .query({
          from: '2090-12-03',
          to: '2090-12-02',
        })
        .expect(400);
      await http
        .get(doctorOverview)
        .set('Authorization', doctor)
        .expect(200)
        .expect(({ body }: { body: unknown }) => {
          expect(body).toMatchObject({
            schedule: { next: { id: fixture.appointment.id } },
          });
        });
      await http
        .get(apiPrefix + '/appointments')
        .set('Authorization', other)
        .query({ appointmentId: fixture.appointment.id })
        .expect(200)
        .expect(({ body }: { body: unknown }) => {
          expect(body).toMatchObject({ data: [], meta: { total: 0 } });
        });
      await http
        .get(apiPrefix + '/user')
        .set('Authorization', admin)
        .query({ search: suffix, role: 'DOCTOR', activity: 'active' })
        .expect(200)
        .expect(({ body }: { body: unknown }) => {
          expect(body).toMatchObject({ total: 2 });
        });
    } finally {
      await prisma.user.deleteMany({
        where: {
          id: {
            in: [
              fixture.admin.id,
              fixture.patient.id,
              fixture.doctor.user.id,
              fixture.other.user.id,
            ],
          },
        },
      });
      await prisma.specialty.delete({ where: { id: fixture.specialty.id } });
    }
  });

  it('shares rate-limit counters across independent Redis connections', async () => {
    const client = app.get(RedisService).client;
    if (!client) throw new Error('E2E tests require the local Redis instance.');
    const replica = client.duplicate();
    await replica.connect();
    const key = randomUUID();
    try {
      const first = new SharedRateLimitStorage(client);
      const second = new SharedRateLimitStorage(replica);
      await expect(
        first.increment(key, 60_000, 2, 60_000, 'test'),
      ).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
      await expect(
        second.increment(key, 60_000, 2, 60_000, 'test'),
      ).resolves.toMatchObject({ totalHits: 2, isBlocked: false });
      await expect(
        first.increment(key, 60_000, 2, 60_000, 'test'),
      ).resolves.toMatchObject({ totalHits: 3, isBlocked: true });
    } finally {
      replica.disconnect();
      await client.del(`cure:limit:test:${key}`);
    }
  });

  it('delivers notifications and disconnects suspended accounts across API replicas', async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const replica = module.createNestApplication();
    configureApp(replica);
    await configureSocketAdapter(replica);
    await replica.listen(0, '127.0.0.1');
    const prisma = app.get(PrismaService);
    const patient = await prisma.user.create({
      data: { fullName: 'Socket Patient' },
    });
    const admin = await prisma.user.create({
      data: { fullName: 'Socket Admin', role: 'ADMIN' },
    });
    const secret = app
      .get(ConfigService)
      .getOrThrow<string>('JWT_ACCESS_SECRET');
    const token = (id: string) =>
      app.get(JwtService).sign({ sub: id }, { secret, expiresIn: '5m' });
    const socket = io(`${await replica.getUrl()}/notifications`, {
      auth: { token: token(patient.id) },
      autoConnect: false,
      reconnection: false,
    });
    try {
      const subscribed = new Promise<void>((resolve, reject) => {
        socket.once('subscribed', () => resolve());
        socket.once('connect_error', reject);
        socket.once('connect', () => socket.emit('subscribe'));
      });
      socket.connect();
      await subscribed;
      const delivered = new Promise<unknown>((resolve) =>
        socket.once('notification', resolve),
      );
      const notification = await app
        .get(NotificationsService)
        .createNotification({
          userId: patient.id,
          type: 'APPOINTMENT_CONFIRMED',
          title: 'Example',
          message: 'Example',
        });
      await expect(delivered).resolves.toEqual({ id: notification.id });
      const disconnected = new Promise<void>((resolve) =>
        socket.once('disconnect', () => resolve()),
      );
      await request(app.getHttpServer())
        .patch(`${apiPrefix}/user/update/${patient.id}`)
        .set('Authorization', `Bearer ${token(admin.id)}`)
        .send({ isActive: false })
        .expect(200);
      await disconnected;
    } finally {
      socket.disconnect();
      await replica.close();
      await prisma.user.deleteMany({
        where: { id: { in: [patient.id, admin.id] } },
      });
    }
  }, 20_000);

  it('enforces slot ownership, concurrent holds, idempotency and expiration', async () => {
    const prisma = app.get(PrismaService);
    const server = request(app.getHttpServer());
    const jwt = app.get(JwtService);
    const secret = app
      .get(ConfigService)
      .getOrThrow<string>('JWT_ACCESS_SECRET');
    const token = (id: string) =>
      `Bearer ${jwt.sign({ sub: id }, { secret, expiresIn: '5m' })}`;
    const suffix = randomUUID();
    const startsAt =
      Math.ceil((Date.now() + 7 * 86_400_000) / 1_800_000) * 1_800_000;
    const dates = Array.from({ length: 4 }, (_, index) =>
      new Date(startsAt + index * 1_800_000).toISOString(),
    );
    const fixture = await prisma.$transaction(async (tx) => {
      const createUser = (fullName: string, role: 'DOCTOR' | 'PATIENT') =>
        tx.user.create({ data: { fullName, role, isVerified: true } });
      const doctor = await createUser('Booking Doctor', 'DOCTOR');
      const patient = await createUser('Booking Patient', 'PATIENT');
      const other = await createUser('Other Booking Patient', 'PATIENT');
      const specialty = await tx.specialty.create({
        data: { name: `Booking ${suffix}` },
      });
      const profile = await tx.doctorProfile.create({
        data: {
          userId: doctor.id,
          specialtyId: specialty.id,
          hospitalName: 'Demo Clinic',
          workingHours: '09:00–17:00',
          consultationFee: 50,
        },
      });
      return { doctor, patient, other, specialty, profile };
    });
    const { doctor, patient, other, profile, specialty } = fixture;
    const auth = token(patient.id);
    const doctorAuth = token(doctor.id);
    const availability = `${apiPrefix}/doctors/${profile.id}/availability`;
    const schedule = `${apiPrefix}/doctors/me/availability`;
    const appointments = `${apiPrefix}/appointments`;
    const reserve = (
      slotId: string,
      authorization = auth,
      key = randomUUID(),
    ) =>
      server
        .post(appointments)
        .set('Authorization', authorization)
        .set('Idempotency-Key', key)
        .send({ slotId });
    try {
      await server.get(availability).expect(401);
      await server
        .post(schedule)
        .set('Authorization', auth)
        .send({ starts: dates })
        .expect(403);
      await server
        .put(`${schedule}/settings`)
        .set('Authorization', doctorAuth)
        .send({ clinicTimezone: 'Africa/Cairo', bookingLeadTimeMinutes: 60 })
        .expect(200);
      await server
        .post(schedule)
        .set('Authorization', doctorAuth)
        .send({ starts: dates })
        .expect(201);
      await server.get(schedule).set('Authorization', doctorAuth).expect(200);
      const listing = await server
        .get(availability)
        .set('Authorization', auth)
        .expect(200);
      const { clinicTimezone, slots } = listing.body as {
        clinicTimezone: string;
        slots: { id: string }[];
      };
      expect(clinicTimezone).toBe('Africa/Cairo');
      expect(slots).toHaveLength(4);
      const [first, second, third, fourth] = slots.map(({ id }) => id);
      const otherAuth = token(other.id);
      const key = randomUUID();
      const contenders = await Promise.all([
        reserve(first, auth, key),
        reserve(first, otherAuth, key),
      ]);
      expect(contenders.map(({ status }) => status).sort()).toEqual([201, 409]);
      const winnerIndex = contenders.findIndex(({ status }) => status === 201);
      const [winnerAuth, loserAuth] =
        winnerIndex === 0 ? [auth, otherAuth] : [otherAuth, auth];
      const winning = contenders[winnerIndex].body as {
        appointment: { id: string; patient: Record<string, unknown> };
      };
      const bookingId = winning.appointment.id;
      await server.get(appointments).expect(401);
      await server
        .get(appointments)
        .set('Authorization', winnerAuth)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            perspective: 'patient',
            data: [{ id: bookingId }],
          }),
        );
      await server
        .get(appointments)
        .set('Authorization', doctorAuth)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            perspective: 'doctor',
            data: [{ id: bookingId }],
          }),
        );
      await server
        .get(appointments)
        .set('Authorization', loserAuth)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ perspective: 'patient', data: [] }),
        );
      expect(Object.keys(winning.appointment.patient).sort()).toEqual([
        'avatar',
        'fullName',
        'id',
      ]);
      const replay = await reserve(first, winnerAuth, key.toUpperCase()).expect(
        201,
      );
      expect(replay.body).toMatchObject({
        appointment: { id: bookingId, status: 'PENDING' },
      });
      await reserve(second, winnerAuth, key)
        .expect(409)
        .expect(({ body }) => {
          expect(body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
        });
      const capped = await Promise.all(
        [second, third, fourth].map((id) => reserve(id, winnerAuth)),
      );
      expect(capped.map(({ status }) => status).sort()).toEqual([
        201, 409, 409,
      ]);
      const blockedId = [second, third, fourth][
        capped.findIndex(({ status }) => status === 201)
      ];
      await server
        .delete(`${schedule}/${first}`)
        .set('Authorization', doctorAuth)
        .expect(409);
      await server
        .patch(`${appointments}/${bookingId}/patient`)
        .set('Authorization', loserAuth)
        .send({ slotId: fourth })
        .expect(403);
      await server
        .patch(`${appointments}/${bookingId}/patient`)
        .set('Authorization', winnerAuth)
        .send({ slotId: blockedId })
        .expect(409);
      expect(
        await prisma.slotReservation.findUnique({ where: { slotId: first } }),
      ).toMatchObject({ appointmentId: bookingId });
      await prisma.appointment.update({
        where: { id: bookingId },
        data: { expiresAt: new Date(0) },
      });
      const expiredReplay = await reserve(first, winnerAuth, key).expect(201);
      expect(expiredReplay.body).toMatchObject({
        appointment: { id: bookingId, status: 'EXPIRED' },
        paymentRequired: false,
      });
      const reused = await reserve(first, loserAuth, key).expect(201);
      expect(
        (
          await prisma.appointment.findUniqueOrThrow({
            where: { id: bookingId },
          })
        ).status,
      ).toBe('EXPIRED');
      const {
        appointment: { id: reusedId },
      } = reused.body as { appointment: { id: string } };
      const destination = [second, third, fourth].find(
        (id) => id !== blockedId,
      )!;
      await server
        .patch(`${appointments}/${reusedId}/reschedule`)
        .set('Authorization', doctorAuth)
        .send({ slotId: destination })
        .expect(200);
      expect(
        await prisma.slotReservation.findUnique({ where: { slotId: first } }),
      ).toBeNull();
      await server
        .post(`${appointments}/${reusedId}/cancel`)
        .set('Authorization', loserAuth)
        .send({})
        .expect(201);
      await server
        .delete(`${schedule}/${destination}`)
        .set('Authorization', doctorAuth)
        .expect(200);
      await prisma.appointment.updateMany({
        where: { doctorProfileId: profile.id, status: 'PENDING' },
        data: { expiresAt: new Date(0) },
      });
      await app.get(AppointmentsService).expirePendingAppointments();
      expect(
        await prisma.slotReservation.findUnique({
          where: { slotId: blockedId },
        }),
      ).toBeNull();
      await reserve(first, winnerAuth).expect(201);
      await prisma.user.delete({ where: { id: doctor.id } });
      expect(
        await prisma.appointmentSlot.count({
          where: { doctorProfileId: profile.id },
        }),
      ).toBe(0);
      expect(
        await prisma.appointment.count({
          where: { doctorProfileId: profile.id },
        }),
      ).toBe(0);
    } finally {
      await prisma.appointment.deleteMany({
        where: { doctorProfileId: profile.id },
      });
      await prisma.appointmentSlot.deleteMany({
        where: { doctorProfileId: profile.id },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [doctor.id, patient.id, other.id] } },
      });
      await prisma.specialty.delete({ where: { id: specialty.id } });
    }
  }, 30_000);

  it('preserves first read time and scopes notification mutations to their owner', async () => {
    const prisma = app.get(PrismaService);
    const owner = await prisma.user.create({
      data: { fullName: 'Notification Owner' },
    });
    const outsider = await prisma.user.create({
      data: { fullName: 'Other User' },
    });
    const token = (id: string) => {
      const secret = app
        .get(ConfigService)
        .getOrThrow<string>('JWT_ACCESS_SECRET');
      return `Bearer ${app.get(JwtService).sign({ sub: id }, { secret, expiresIn: '5m' })}`;
    };
    try {
      const notification = await prisma.notification.create({
        data: {
          userId: owner.id,
          title: 'Example',
          message: 'Example',
          type: 'APPOINTMENT_CONFIRMED',
        },
      });
      const url = `${apiPrefix}/notifications/${notification.id}`;
      const server = request(app.getHttpServer());
      await server
        .patch(`${url}/read`)
        .set('Authorization', token(outsider.id))
        .expect(404);
      await server
        .delete(url)
        .set('Authorization', token(outsider.id))
        .expect(404);
      const first = await server
        .patch(`${url}/read`)
        .set('Authorization', token(owner.id))
        .expect(200);
      await server
        .patch(`${url}/read`)
        .set('Authorization', token(owner.id))
        .expect(200, first.body as object);
      const racing = await Promise.all([
        server.patch(`${url}/read`).set('Authorization', token(owner.id)),
        server.delete(url).set('Authorization', token(owner.id)),
      ]);
      expect([200, 404]).toContain(racing[0].status);
      expect(racing[1].status).toBe(200);
      await server
        .patch(`${url}/read`)
        .set('Authorization', token(owner.id))
        .expect(404);
    } finally {
      await prisma.user.deleteMany({
        where: { id: { in: [owner.id, outsider.id] } },
      });
    }
  });

  it('maintains the doctor aggregate during concurrent reviews and account removal', async () => {
    const prisma = app.get(PrismaService);
    const { doctor, admin, patients, specialty, profile } =
      await prisma.$transaction(async (tx) => {
        const doctor = await tx.user.create({
          data: { fullName: 'Reviews Doctor', role: 'DOCTOR' },
        });
        const admin = await tx.user.create({
          data: { fullName: 'Reviews Admin', role: 'ADMIN' },
        });
        const patients = await Promise.all(
          ['Mona Example', 'Ali Example'].map((fullName) =>
            tx.user.create({ data: { fullName } }),
          ),
        );
        const specialty = await tx.specialty.create({
          data: { name: randomUUID() },
        });
        const profile = await tx.doctorProfile.create({
          data: {
            userId: doctor.id,
            specialtyId: specialty.id,
            hospitalName: 'Test',
            workingHours: '09:00–17:00',
          },
        });
        await tx.appointment.createMany({
          data: patients.map(({ id }) => ({
            patientId: id,
            doctorProfileId: profile.id,
            appointmentDate: new Date(0),
            status: 'COMPLETED',
          })),
        });
        return { doctor, admin, patients, specialty, profile };
      });
    const token = (id: string) => {
      const secret = app
        .get(ConfigService)
        .getOrThrow<string>('JWT_ACCESS_SECRET');
      return `Bearer ${app.get(JwtService).sign({ sub: id }, { secret, expiresIn: '5m' })}`;
    };
    try {
      const server = request(app.getHttpServer());
      const path = `${apiPrefix}/reviews`;
      await Promise.all(
        patients.map((patient, index) =>
          server
            .post(path)
            .set('Authorization', token(patient.id))
            .send({ doctorProfileId: profile.id, rating: index ? 3 : 5 })
            .expect(201)
            .expect(({ body }) => expect(body).not.toHaveProperty('patient')),
        ),
      );
      const where = { id: profile.id };
      await expect(
        prisma.doctorProfile.findUniqueOrThrow({ where }),
      ).resolves.toMatchObject({ rating: 4, reviewsCount: 2 });
      const listing = await server
        .get(`${path}/doctor/${profile.id}`)
        .set('Authorization', token(admin.id))
        .expect(200);
      const payload = listing.body as {
        data: Array<{ patient: { firstName: string } }>;
      };
      expect(
        payload.data
          .map(({ patient }) => patient)
          .sort((a, b) => a.firstName.localeCompare(b.firstName)),
      ).toEqual([{ firstName: 'Ali' }, { firstName: 'Mona' }]);
      await server
        .delete(`${apiPrefix}/user/delete/${patients[0].id}`)
        .set('Authorization', token(admin.id))
        .expect(200);
      await expect(
        prisma.doctorProfile.findUniqueOrThrow({ where }),
      ).resolves.toMatchObject({ rating: 3, reviewsCount: 1 });
    } finally {
      await prisma.user.deleteMany({
        where: {
          id: { in: [doctor.id, admin.id, ...patients.map(({ id }) => id)] },
        },
      });
      await prisma.specialty.delete({ where: { id: specialty.id } });
    }
  });

  it('signs in a patient and searches for a seeded doctor', async () => {
    const server = request(app.getHttpServer());
    await server.get(`${apiPrefix}/auth/me`).expect(401);

    const prisma = app.get(PrismaService);
    const mobile = `+999${randomInt(100_000_000, 1_000_000_000)}`;
    const patient = await prisma.user.create({
      data: { fullName: 'API Smoke Test', mobile, isVerified: true },
    });

    try {
      await server
        .post(`${apiPrefix}/auth/sign-in`)
        .send({ mobile })
        .expect(200);
      expect(sendOtp).toHaveBeenCalledWith(mobile, expect.any(String));
      const code = sendOtp.mock.lastCall?.[1];
      await server
        .post(`${apiPrefix}/auth/verify-otp`)
        .send({
          mobile,
          code: code === '000000' ? '111111' : '000000',
          purpose: 'SIGN_IN',
        })
        .expect(400);
      const otpWhere = { userId: patient.id, consumedAt: null };
      await prisma.otpCode.updateMany({
        where: otpWhere,
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await server
        .post(`${apiPrefix}/auth/verify-otp`)
        .send({ mobile, code, purpose: 'SIGN_IN' })
        .expect(400);
      await prisma.otpCode.updateMany({
        where: otpWhere,
        data: { expiresAt: new Date(Date.now() + 60_000) },
      });
      const login = await server
        .post(`${apiPrefix}/auth/verify-otp`)
        .send({ mobile, code, purpose: 'SIGN_IN' })
        .expect(200);
      const { accessToken } = (
        login.body as { tokens: { accessToken: string } }
      ).tokens;
      const authorization = `Bearer ${accessToken}`;

      await server
        .post(`${apiPrefix}/auth/verify-otp`)
        .send({ mobile, code, purpose: 'SIGN_IN' })
        .expect(400);

      await server
        .get(`${apiPrefix}/auth/me`)
        .set('Authorization', authorization)
        .expect(200);

      const socket = io(`${await app.getUrl()}/notifications`, {
        auth: { token: accessToken },
        autoConnect: false,
        reconnection: false,
      });
      const deadline = AbortSignal.timeout(3_000);
      try {
        const subscription = await new Promise<unknown>((resolve, reject) => {
          deadline.addEventListener(
            'abort',
            () => reject(new Error('Socket.IO subscription timed out')),
            { once: true },
          );
          socket.once('connect_error', reject);
          socket.once('subscribed', resolve);
          socket.once('connect', () => socket.emit('subscribe'));
          socket.connect();
        });
        expect(subscription).toEqual({ userId: patient.id });
      } finally {
        socket.disconnect();
      }

      const result = await server
        .get(`${apiPrefix}/doctors/search`)
        .query({ searchTerm: 'Morgan', type: 'doctor' })
        .set('Authorization', authorization)
        .expect(200);
      expect((result.body as { data: unknown }).data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'doctor',
            fullName: 'Dr. Morgan Demo',
          }),
        ]),
      );
      const [{ id }] = (result.body as { data: { id: string }[] }).data;
      const profileUrl = `${apiPrefix}/doctors/${id}`;
      await server.get(profileUrl).expect(401);
      const profile = await server
        .get(profileUrl)
        .set('Authorization', authorization)
        .expect(200);
      expect(profile.body).toEqual(
        expect.objectContaining({
          fullName: 'Dr. Morgan Demo',
          consultationFee: '50.00',
          isFavorite: false,
        }),
      );
      expect(profile.body).not.toHaveProperty('mobile');
      expect(profile.body).not.toHaveProperty('user');
      for (let retry = 0; retry < 2; retry += 1) {
        await server
          .put(`${profileUrl}/favorite`)
          .set('Authorization', authorization)
          .expect(200, { isFavorite: true });
      }
      const favorites = await server
        .get(`${apiPrefix}/doctors/favorites`)
        .set('Authorization', authorization)
        .expect(200);
      expect(favorites.body).toHaveLength(1);
      await server
        .delete(`${profileUrl}/favorite`)
        .set('Authorization', authorization)
        .expect(200, { isFavorite: false });
      await server
        .delete(`${profileUrl}/favorite`)
        .set('Authorization', authorization)
        .expect(200, { isFavorite: false });

      const { refreshToken } = (
        login.body as { tokens: { refreshToken: string } }
      ).tokens;
      const stored = await prisma.refreshToken.findMany({
        where: { userId: patient.id },
      });
      const expectedHash = createHash('sha256')
        .update(refreshToken)
        .digest('hex');
      expect(stored.map(({ tokenHash }) => tokenHash)).toContain(expectedHash);
      expect(stored.map(({ tokenHash }) => tokenHash)).not.toContain(
        refreshToken,
      );
      const rotations = await Promise.all([
        server.post(`${apiPrefix}/auth/refresh`).send({ refreshToken }),
        server.post(`${apiPrefix}/auth/refresh`).send({ refreshToken }),
      ]);
      expect(rotations.map(({ status }) => status).sort()).toEqual([200, 401]);
    } finally {
      await prisma.$transaction([
        prisma.otpCode.deleteMany({ where: { userId: patient.id } }),
        prisma.otpAttempt.deleteMany({ where: { mobile } }),
        prisma.user.delete({ where: { id: patient.id } }),
      ]);
    }
  });
});
