import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';

const webRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webRoot, '../..');
const apiRoot = path.resolve(repoRoot, 'apps/api');

const requireFromApi = createRequire(path.join(apiRoot, 'package.json'));
const requireFromWeb = createRequire(path.join(webRoot, 'package.json'));
const { PrismaClient } = requireFromApi('@prisma/client') as {
  PrismaClient: new (opts?: { datasources?: { db?: { url?: string } } }) => {
    $connect: () => Promise<void>;
    $disconnect: () => Promise<void>;
    user: {
      findUnique: (args: unknown) => Promise<{ id: string; mobile: string } | null>;
      upsert: (args: unknown) => Promise<{ id: string; mobile: string; fullName: string }>;
      deleteMany: (args: unknown) => Promise<{ count: number }>;
    };
    specialty: {
      upsert: (args: unknown) => Promise<{ id: string; name: string; createdAt: Date }>;
      deleteMany: (args: unknown) => Promise<{ count: number }>;
    };
    doctorProfile: {
      create: (args: unknown) => Promise<{
        id: string;
        userId: string;
        specialtyId: string;
        hospitalName: string;
        experience: number;
        rating: unknown;
        createdAt: Date;
      }>;
      deleteMany: (args: unknown) => Promise<{ count: number }>;
    };
    appointmentSlot: {
      create: (args: unknown) => Promise<{ id: string; startsAt: Date; endsAt: Date }>;
      deleteMany: (args: unknown) => Promise<{ count: number }>;
    };
    appointment: {
      findMany: (args: unknown) => Promise<
        Array<{
          id: string;
          status: string;
          appointmentDate: Date;
          payment: { id: string; paymobOrderId: string | null } | null;
        }>
      >;
      update: (args: unknown) => Promise<unknown>;
      deleteMany: (args: unknown) => Promise<{ count: number }>;
    };
    settlementLedgerEntry: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    doctorSettlement: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    payment: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    callSession: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    messageAttachment: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    message: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    conversation: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    notification: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    review: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    otpCode: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    pendingRegistration: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    refreshToken: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    favoriteDoctor: { deleteMany: (args: unknown) => Promise<{ count: number }> };
    slotReservation: { deleteMany: (args: unknown) => Promise<{ count: number }> };
  };
};

const DB_URL =
  process.env.E2E_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'mysql://care:care-local@127.0.0.1:33306/care_dev';
const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:36379';
const MEILI_HOST = process.env.MEILI_HOST || 'http://127.0.0.1:37700';
const MEILI_MASTER_KEY =
  process.env.MEILI_MASTER_KEY || 'care-local-meilisearch-key';
const MEILI_INDEX = process.env.MEILI_SEARCH_INDEX || 'care_search';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Could not determine free port'));
        return;
      }
      const port = addr.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function readJsonBody(req: AsyncIterable<Buffer>): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

async function waitForHttp(url: string, label: string, child: ChildProcess) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) {
      throw new Error(`${label} exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Wait for socket bind.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${label} did not become ready at ${url}`);
}

function signPaymobWebhook(
  secret: string,
  orderId: number,
  transactionId: number,
  amountCents: number,
) {
  const created = '2026-11-29T10:20:24.215253';
  const obj = {
    amount_cents: amountCents,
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
    amountCents,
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
  const signature = createHmac('sha512', secret)
    .update(values.join(''))
    .digest('hex');
  return { payload: { type: 'TRANSACTION', obj }, signature };
}

function nextHalfHourAfter(msOffset: number): Date {
  const step = 30 * 60_000;
  return new Date(Math.ceil((Date.now() + msOffset) / step) * step);
}

async function assertNoHorizontalOverflow(page: Page, routeName: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow detected on ${routeName}`,
  ).toBeLessThanOrEqual(overflow.innerWidth);
}

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52,
]);

test.describe('Cure Egypt Production E2E (Desktop + Mobile)', () => {
  const runSuffix = randomBytes(4).toString('hex');
  const alphaSuffix = Array.from(runSuffix, (ch) =>
    String.fromCharCode(97 + parseInt(ch, 16)),
  ).join('');
  const numTail = String(10000000 + (parseInt(runSuffix, 16) % 80000000));
  const localPatientPhone = `010${numTail}`;
  const fullPatientPhone = `+20${localPatientPhone.slice(1)}`;
  const doctorNumTail = String(10000000 + ((parseInt(runSuffix, 16) + 77) % 80000000));
  const localDoctorPhone = `011${doctorNumTail}`;
  const fullDoctorPhone = `+20${localDoctorPhone.slice(1)}`;

  const paymobHmacSecret = 'paymob-e2e-web-hmac-secret-0123456789';
  const relaySecret = randomBytes(32).toString('hex');

  const otps = new Map<string, string>();
  const createdOrders = new Map<string, number>();
  let orderCounter = 810000 + (parseInt(runSuffix, 16) % 90000);
  let txCounter = 910000 + (parseInt(runSuffix, 16) % 90000);

  let smsServer: HttpServer | undefined;
  let paymobServer: HttpServer | undefined;
  let apiProc: ChildProcess | undefined;
  let webProc: ChildProcess | undefined;
  let apiBase = '';
  let webBase = '';

  const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
  let specialtyId = '';
  let doctorUserId = '';
  let doctorProfileId = '';
  let patientUserId = '';

  test.beforeAll(async () => {
    const [smsPort, paymobPort, apiPort, webPort] = await Promise.all([
      freePort(),
      freePort(),
      freePort(),
      freePort(),
    ]);
    apiBase = `http://127.0.0.1:${apiPort}/api/v1`;
    webBase = `http://127.0.0.1:${webPort}`;

    smsServer = createHttpServer((req, res) => {
      void (async () => {
        const body = await readJsonBody(req);
        const to = typeof body.to === 'string' ? body.to : '';
        const message = typeof body.message === 'string' ? body.message : '';
        const match = /(\d{6})/.exec(message);
        if (to && match) otps.set(to, match[1]);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      })();
    });
    await new Promise<void>((r) => smsServer!.listen(smsPort, '127.0.0.1', r));

    paymobServer = createHttpServer((req, res) => {
      void (async () => {
        const body = await readJsonBody(req);
        const paymentId =
          typeof body.special_reference === 'string'
            ? body.special_reference
            : '';
        const orderId = ++orderCounter;
        if (paymentId) createdOrders.set(paymentId, orderId);
        res.statusCode = 201;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            intention_order_id: orderId,
            client_secret: `cs_test_${orderId}`,
            special_reference: paymentId,
          }),
        );
      })();
    });
    await new Promise<void>((r) =>
      paymobServer!.listen(paymobPort, '127.0.0.1', r),
    );

    await prisma.$connect();

    const specialty = await prisma.specialty.upsert({
      where: { name: `E2E Care ${runSuffix}` },
      create: { name: `E2E Care ${runSuffix}` },
      update: {},
    });
    specialtyId = specialty.id;

    const docUser = await prisma.user.upsert({
      where: { mobile: fullDoctorPhone },
      create: {
        fullName: `Dr. Cairo ${alphaSuffix}`,
        mobile: fullDoctorPhone,
        email: `dr-${runSuffix}@example.test`,
        role: 'DOCTOR',
        isVerified: true,
      },
      update: {},
    });
    doctorUserId = docUser.id;

    const profile = await prisma.doctorProfile.create({
      data: {
        userId: doctorUserId,
        specialtyId,
        hospitalName: 'Nile Care Hospital',
        workingHours: 'Daily 09:00-18:00',
        experience: 9,
        consultationFee: 150,
        clinicTimezone: 'Africa/Cairo',
        bookingLeadTimeMinutes: 0,
        about: 'Isolated E2E cardiologist fixture for full checkout and comms testing.',
      },
    });
    doctorProfileId = profile.id;

    const startFar = nextHalfHourAfter(72 * 60 * 60_000);
    const startNear = nextHalfHourAfter(4 * 60 * 60_000);
    await prisma.appointmentSlot.create({
      data: {
        doctorProfileId,
        startsAt: startFar,
        endsAt: new Date(startFar.getTime() + 30 * 60_000),
      },
    });
    await prisma.appointmentSlot.create({
      data: {
        doctorProfileId,
        startsAt: startNear,
        endsAt: new Date(startNear.getTime() + 30 * 60_000),
      },
    });

    const docIndexRes = await fetch(
      `${MEILI_HOST}/indexes/${MEILI_INDEX}/documents`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${MEILI_MASTER_KEY}`,
        },
        body: JSON.stringify([
          {
            id: `doctor_${profile.id}`,
            type: 'doctor',
            doctorProfileId: profile.id,
            userId: doctorUserId,
            specialtyId,
            title: docUser.fullName,
            subtitle: `${specialty.name} - ${profile.hospitalName}`,
            tags: [specialty.name, profile.hospitalName],
            rating: 0,
            experience: 9,
            createdAt: profile.createdAt.getTime(),
          },
        ]),
      },
    );
    if (!docIndexRes.ok) {
      throw new Error(`Meilisearch fixture index failed: ${docIndexRes.status}`);
    }
    const { taskUid } = (await docIndexRes.json()) as { taskUid: number };
    for (let i = 0; i < 40; i++) {
      const taskRes = await fetch(`${MEILI_HOST}/tasks/${taskUid}`, {
        headers: { Authorization: `Bearer ${MEILI_MASTER_KEY}` },
      });
      const task = (await taskRes.json()) as { status?: string };
      if (task.status === 'succeeded') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    apiProc = spawn(process.execPath, [path.join(apiRoot, 'dist/main.js')], {
      cwd: apiRoot,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(apiPort),
        API_PREFIX: 'api/v1',
        APP_URL: apiBase,
        FRONTEND_URL: webBase,
        SOCKET_IO_CORS_ORIGIN: webBase,
        DATABASE_URL: DB_URL,
        REDIS_URL,
        MEILI_HOST,
        MEILI_MASTER_KEY,
        MEILI_SEARCH_INDEX: MEILI_INDEX,
        JWT_ACCESS_SECRET: `e2e-access-${randomBytes(16).toString('hex')}`,
        JWT_REFRESH_SECRET: `e2e-refresh-${randomBytes(16).toString('hex')}`,
        ACCESS_TOKEN_EXPIRES_IN: '15m',
        REFRESH_TOKEN_EXPIRES_IN: '30d',
        CURE_RATE_CLIENT_IP_SECRET: relaySecret,
        BOOKING_PENDING_CAP: '2',
        BOOKING_HOLD_MINUTES: '15',
        SMS_PROVIDER: 'http',
        SMS_API_URL: `http://127.0.0.1:${smsPort}/send`,
        SMS_API_KEY: 'e2e-sms-key',
        SMS_SENDER_ID: 'Cure',
        PAYMENTS_PAYMOB: 'true',
        PAYMOB_API_URL: `http://127.0.0.1:${paymobPort}`,
        PAYMOB_SECRET_KEY: 'egy_sk_test_e2e_key',
        PAYMOB_PUBLIC_KEY: 'egy_pk_test_e2e_key',
        PAYMOB_HMAC_SECRET: paymobHmacSecret,
        PAYMOB_API_KEY: 'e2e-paymob-api-key',
        PAYMOB_INTEGRATION_ID: '74',
        PAYMOB_WEBHOOK_URL: 'https://api.example.test/api/v1/payments/webhooks/paymob',
        STORAGE_PROVIDER: 'local',
        CALLS_PROVIDER: 'webrtc',
      },
      stdio: 'pipe',
      windowsHide: true,
    });
    await waitForHttp(`${apiBase}/ready`, 'API server', apiProc);

    const nextBin = requireFromWeb.resolve('next/dist/bin/next');
    webProc = spawn(
      process.execPath,
      [nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(webPort)],
      {
        cwd: webRoot,
        env: {
          ...process.env,
          CURE_API_URL: apiBase,
          CURE_WEB_ORIGIN: webBase,
          CURE_WS_ORIGIN: `http://127.0.0.1:${apiPort}`,
          CURE_STORAGE_ORIGIN: `http://127.0.0.1:${apiPort}`,
          CURE_RATE_CLIENT_IP_SECRET: relaySecret,
          CURE_CLIENT_IP_HEADER: 'x-test-edge-ip',
        },
        stdio: 'pipe',
        windowsHide: true,
      },
    );
    await waitForHttp(`${webBase}/sign-in`, 'Next.js web server', webProc);
  });

  test.afterAll(async () => {
    try {
      await fetch(`${MEILI_HOST}/indexes/${MEILI_INDEX}/documents/doctor_${doctorProfileId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${MEILI_MASTER_KEY}` },
      }).catch(() => undefined);

      const userIds = [doctorUserId, patientUserId].filter(Boolean);
      if (doctorProfileId) {
        await prisma.callSession.deleteMany({
          where: { appointment: { doctorProfileId } },
        });
        await prisma.settlementLedgerEntry.deleteMany({
          where: { settlement: { doctorProfileId } },
        });
        await prisma.doctorSettlement.deleteMany({
          where: { doctorProfileId },
        });
        await prisma.payment.deleteMany({
          where: { appointment: { doctorProfileId } },
        });
        await prisma.slotReservation.deleteMany({
          where: { appointment: { doctorProfileId } },
        });
        await prisma.appointment.deleteMany({ where: { doctorProfileId } });
        await prisma.appointmentSlot.deleteMany({ where: { doctorProfileId } });
        await prisma.message.deleteMany({
          where: { conversation: { doctorProfileId } },
        });
        await prisma.messageAttachment.deleteMany({
          where: { conversation: { doctorProfileId } },
        });
        await prisma.conversation.deleteMany({ where: { doctorProfileId } });
        await prisma.review.deleteMany({ where: { doctorProfileId } });
        await prisma.favoriteDoctor.deleteMany({ where: { doctorProfileId } });
        await prisma.doctorProfile.deleteMany({ where: { id: doctorProfileId } });
      }
      if (userIds.length) {
        await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      await prisma.otpCode.deleteMany({
        where: { mobile: { in: [fullPatientPhone, fullDoctorPhone] } },
      });
      await prisma.pendingRegistration.deleteMany({
        where: { mobile: { in: [fullPatientPhone, fullDoctorPhone] } },
      });
      if (specialtyId) {
        await prisma.specialty.deleteMany({ where: { id: specialtyId } });
      }
    } finally {
      await prisma.$disconnect();
      if (webProc && webProc.exitCode === null) {
        webProc.kill();
        await once(webProc, 'exit').catch(() => undefined);
      }
      if (apiProc && apiProc.exitCode === null) {
        apiProc.kill();
        await once(apiProc, 'exit').catch(() => undefined);
      }
      if (paymobServer) {
        await new Promise((r) => paymobServer!.close(() => r(undefined)));
      }
      if (smsServer) {
        await new Promise((r) => smsServer!.close(() => r(undefined)));
      }
    }
  });

  test('executes patient booking, Paymob checkout & webhook, 24h guard, refunds, chat+attachments, doctor schedule, 3% settlements, notifications, reviews, and calls on desktop & mobile', async ({
    browser,
  }) => {
    const patientCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const doctorCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });

    try {
      const patientPage = await patientCtx.newPage();

      // Intercept external Paymob checkout redirect without external network dependency.
      let interceptedCheckoutUrl = '';
      await patientPage.route('https://eg.checkout.paymob.com/**', async (route) => {
        interceptedCheckoutUrl = route.request().url();
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html><body><h1>Mock Paymob Hosted Checkout</h1></body></html>',
        });
      });

      // 1. Unauthenticated access redirects cleanly to sign-in.
      await patientPage.goto(`${webBase}/doctors`);
      await expect(patientPage).toHaveURL(/\/sign-in/);

      // 2. Patient registers with Egyptian local 010... mobile and NO email initially.
      await patientPage.goto(`${webBase}/sign-up`);
      await patientPage.getByLabel(/Full name/i).fill(`Nadia Hassan ${alphaSuffix}`);
      await patientPage.getByLabel(/Phone number/i).fill(localPatientPhone);
      await patientPage.getByRole('button', { name: /Send verification code|Continue|Sign up/i }).click();

      const otpInput = patientPage.locator('input[autocomplete="one-time-code"]');
      await expect(otpInput).toBeVisible();
      await expect.poll(() => otps.get(fullPatientPhone)).toMatch(/^\d{6}$/);
      await otpInput.fill(otps.get(fullPatientPhone)!);
      await patientPage.getByRole('button', { name: 'Verify code' }).click();
      await expect(patientPage).toHaveURL(/\/doctors/);
      await assertNoHorizontalOverflow(patientPage, 'Desktop /doctors');

      const createdPatient = await prisma.user.findUnique({
        where: { mobile: fullPatientPhone },
      });
      expect(createdPatient).not.toBeNull();
      patientUserId = createdPatient!.id;

      // 3. Visit doctor profile & reserve far slot (>48h).
      await patientPage.goto(`${webBase}/doctors/${doctorProfileId}`);
      const slotSelect = patientPage.getByLabel(/Available times/i);
      await expect(slotSelect).toBeVisible();
      const optionValues = await slotSelect
        .locator('option')
        .evaluateAll((opts) =>
          opts
            .map((o) => (o as HTMLOptionElement).value)
            .filter(Boolean),
        );
      expect(optionValues.length).toBe(2);
      // Select last option (far >72h slot).
      await slotSelect.selectOption(optionValues[1]);
      await patientPage.getByRole('button', { name: 'Reserve appointment' }).click();
      await expect(
        patientPage.getByText('Your appointment is reserved and awaiting payment.'),
      ).toBeVisible();

      // 4. Start Paymob checkout -> PAYMENT_BILLING_DETAILS_REQUIRED inline email prompt -> saves & opens Paymob.
      await patientPage.getByRole('button', { name: 'Pay now' }).click();
      await expect(patientPage.getByLabel('Email address')).toBeVisible();
      await patientPage
        .getByLabel('Email address')
        .fill(`nadia-${runSuffix}@example.test`);
      await patientPage
        .getByRole('button', { name: 'Save & continue to Paymob' })
        .click();
      await expect
        .poll(() => interceptedCheckoutUrl)
        .toContain('https://eg.checkout.paymob.com');

      // Find the far appointment + deliver signed Paymob webhook.
      const appts1 = await prisma.appointment.findMany({
        where: { doctorProfileId, patientId: patientUserId },
        include: { payment: { select: { id: true, paymobOrderId: true } } },
        orderBy: { appointmentDate: 'desc' },
      });
      const farAppt = appts1[0];
      expect(farAppt.payment?.paymobOrderId).toBeTruthy();

      const signed1 = signPaymobWebhook(
        paymobHmacSecret,
        Number(farAppt.payment!.paymobOrderId),
        ++txCounter,
        15000,
      );
      const hook1 = await fetch(`${apiBase}/payments/webhooks/paymob?hmac=${signed1.signature}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(signed1.payload),
      });
      expect(hook1.ok).toBe(true);

      // Return to appointments page -> verifies statusConfirmed + Paid (150.00 EGP).
      await patientPage.goto(`${webBase}/appointments?success=true`);
      await expect(patientPage.getByText('Confirmed').first()).toBeVisible();
      await expect(patientPage.getByText('Paid (150.00 EGP)').first()).toBeVisible();

      // 5. Reserve near slot (<24h), pay via Paymob, confirm webhook -> 24h reschedule guard hides Reschedule.
      await patientPage.goto(`${webBase}/doctors/${doctorProfileId}`);
      const nearSelect = patientPage.getByLabel(/Available times/i);
      await expect(nearSelect).toBeVisible();
      const nearOpts = await nearSelect
        .locator('option')
        .evaluateAll((opts) =>
          opts
            .map((o) => (o as HTMLOptionElement).value)
            .filter(Boolean),
        );
      expect(nearOpts.length).toBe(1);
      await nearSelect.selectOption(nearOpts[0]);
      await patientPage.getByRole('button', { name: 'Reserve appointment' }).click();
      interceptedCheckoutUrl = '';
      await patientPage.getByRole('button', { name: 'Pay now' }).click();
      await expect
        .poll(() => interceptedCheckoutUrl)
        .toContain('https://eg.checkout.paymob.com');

      const appts2 = await prisma.appointment.findMany({
        where: { doctorProfileId, patientId: patientUserId },
        include: { payment: { select: { id: true, paymobOrderId: true } } },
        orderBy: { appointmentDate: 'asc' },
      });
      const nearAppt = appts2.find((a) => a.id !== farAppt.id)!;
      const signed2 = signPaymobWebhook(
        paymobHmacSecret,
        Number(nearAppt.payment!.paymobOrderId),
        ++txCounter,
        15000,
      );
      const hook2 = await fetch(`${apiBase}/payments/webhooks/paymob?hmac=${signed2.signature}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(signed2.payload),
      });
      expect(hook2.ok).toBe(true);

      await patientPage.goto(`${webBase}/appointments`);
      await expect(
        patientPage.getByText(
          'Paid appointments cannot be rescheduled within 24 hours of start time.',
        ),
      ).toBeVisible();

      // 6. Open chat, send text message + PNG attachment.
      await patientPage.goto(`${webBase}/messages`);
      await expect(
        patientPage.getByRole('heading', { name: new RegExp(alphaSuffix) }),
      ).toBeVisible();
      await patientPage.getByLabel('Write a message').fill('Hello doctor from E2E');
      await patientPage.getByRole('button', { name: 'Send message' }).click();
      await expect(patientPage.getByText('Hello doctor from E2E')).toBeVisible();

      await patientPage.locator('input[type="file"]').setInputFiles({
        name: 'report.png',
        mimeType: 'image/png',
        buffer: VALID_PNG,
      });
      await expect(
        patientPage.getByRole('button', { name: /Download report\.png/i }),
      ).toBeVisible();

      // 7. Cancel >48h paid appointment -> sees 70% refund message -> Refund pending (105.00 EGP).
      await patientPage.goto(`${webBase}/appointments`);
      const farCard = patientPage
        .locator('article.profile-panel')
        .filter({ has: patientPage.getByRole('button', { name: 'Reschedule' }) })
        .first();
      await expect(farCard).toBeVisible();
      await farCard.getByRole('button', { name: 'Cancel' }).click();
      await expect(
        farCard.getByText(/Eligible for a 70% refund/i),
      ).toBeVisible();
      await farCard.getByRole('button', { name: 'Yes, cancel appointment' }).click();
      await expect(
        patientPage.getByText('Refund pending (105.00 EGP)'),
      ).toBeVisible();

      // 8. Notifications center & Mark all as read.
      await patientPage.goto(`${webBase}/notifications`);
      await expect(
        patientPage.getByRole('heading', { name: 'Notifications' }),
      ).toBeVisible();
      await expect(
        patientPage.getByText('Appointment confirmed').first(),
      ).toBeVisible();
      const markAll = patientPage.getByRole('button', { name: /Mark all as read/i });
      if (await markAll.isVisible()) {
        await markAll.click();
        await expect(patientPage.locator('.nav-badge')).toHaveCount(0);
      }

      // 9. Doctor portal: OTP sign-in -> Schedule -> 3% Settlements -> Messages.
      const doctorPage = await doctorCtx.newPage();
      await doctorPage.goto(`${webBase}/sign-in`);
      await doctorPage.getByLabel(/Phone number/i).fill(localDoctorPhone);
      await doctorPage.getByRole('button', { name: /Send verification code|Continue|Sign in/i }).click();
      const docOtp = doctorPage.locator('input[autocomplete="one-time-code"]');
      await expect(docOtp).toBeVisible();
      await expect.poll(() => otps.get(fullDoctorPhone)).toMatch(/^\d{6}$/);
      await docOtp.fill(otps.get(fullDoctorPhone)!);
      await doctorPage.getByRole('button', { name: 'Verify code' }).click();
      await expect(doctorPage).toHaveURL(/\/doctors/);

      await doctorPage.getByRole('link', { name: 'Schedule' }).click();
      await expect(doctorPage).toHaveURL(/\/doctor\/schedule/);
      await doctorPage.getByRole('button', { name: 'Publish slot' }).click();
      await expect(doctorPage.getByText('Appointment slot published.')).toBeVisible();

      await doctorPage.getByRole('link', { name: 'Settlements' }).click();
      await expect(doctorPage).toHaveURL(/\/doctor\/settlements/);
      await expect(doctorPage.getByText('300.00 EGP').first()).toBeVisible();
      await expect(doctorPage.getByText('9.00 EGP').first()).toBeVisible();
      await expect(doctorPage.getByText('291.00 EGP').first()).toBeVisible();

      await doctorPage.goto(`${webBase}/messages`);
      await expect(doctorPage.getByText('Hello doctor from E2E')).toBeVisible();
      await doctorPage.getByLabel('Write a message').fill('Doctor reply from E2E');
      await doctorPage.getByRole('button', { name: 'Send message' }).click();
      await expect(doctorPage.getByText('Doctor reply from E2E')).toBeVisible();

      // 10. Call room inside [appointmentDate - 5m, +30m] window + completion + review.
      await prisma.appointment.update({
        where: { id: nearAppt.id },
        data: { appointmentDate: new Date(Date.now() + 2 * 60_000) },
      });

      await patientPage.goto(`${webBase}/calls/${nearAppt.id}`);
      await expect(patientPage.getByText('Call window open')).toBeVisible();
      await patientPage.getByRole('button', { name: 'Start video call' }).click();
      await expect(patientPage.getByText(/VIDEO · RINGING/)).toBeVisible();

      await doctorPage.goto(`${webBase}/calls/${nearAppt.id}`);
      await doctorPage.getByRole('button', { name: /Join video call/i }).click();
      await expect(doctorPage.getByText(/VIDEO · ACTIVE/)).toBeVisible();
      await doctorPage.getByRole('button', { name: 'End call' }).click();
      await expect(doctorPage.getByText(/VIDEO · ENDED/)).toBeVisible();

      // Advance ended visit past slot duration -> doctor marks completed -> patient leaves review.
      await prisma.appointment.update({
        where: { id: nearAppt.id },
        data: { appointmentDate: new Date(Date.now() - 35 * 60_000) },
      });
      await doctorPage.goto(`${webBase}/appointments`);
      await doctorPage.getByRole('button', { name: 'Mark completed' }).first().click();
      await expect(
        doctorPage.getByText('Completed', { exact: true }).first(),
      ).toBeVisible();

      await patientPage.goto(`${webBase}/appointments`);
      await expect(
        patientPage.getByText('Completed', { exact: true }).first(),
      ).toBeVisible();
      await patientPage.getByRole('button', { name: 'Leave review' }).first().click();
      await patientPage.getByLabel('Comment (optional)').fill('Clear diagnosis and punctual.');
      await patientPage.getByRole('button', { name: 'Save review' }).click();
      await expect(
        patientPage.getByText(/Your review: 5\/5 — Clear diagnosis and punctual\./),
      ).toBeVisible();

      // 11. Mobile 375x812 responsive check across patient & doctor views.
      const mobilePatientPage = await patientCtx.newPage();
      await mobilePatientPage.setViewportSize({ width: 375, height: 812 });
      for (const route of ['/doctors', '/appointments', '/messages', '/notifications']) {
        await mobilePatientPage.goto(`${webBase}${route}`);
        await expect(mobilePatientPage.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(
          mobilePatientPage.getByText(/^Loading /i),
        ).toHaveCount(0);
        await assertNoHorizontalOverflow(mobilePatientPage, `Mobile Patient ${route}`);
      }

      const mobileDoctorPage = await doctorCtx.newPage();
      await mobileDoctorPage.setViewportSize({ width: 375, height: 812 });
      for (const route of ['/doctor/schedule', '/doctor/settlements']) {
        await mobileDoctorPage.goto(`${webBase}${route}`);
        await expect(mobileDoctorPage.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(
          mobileDoctorPage.getByText(/^Loading /i),
        ).toHaveCount(0);
        await assertNoHorizontalOverflow(mobileDoctorPage, `Mobile Doctor ${route}`);
      }
    } finally {
      await patientCtx.close();
      await doctorCtx.close();
    }
  });
});
