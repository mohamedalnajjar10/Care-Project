import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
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
const qaVideoDir = path.join(webRoot, 'test-results/qa-videos');
const rawVideoDir = path.join(webRoot, 'test-results/qa-raw-videos');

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
      create: (args: unknown) => Promise<{ id: string }>;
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
const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:36379/2';
const MEILI_HOST = process.env.MEILI_HOST || 'http://127.0.0.1:37700';
const MEILI_MASTER_KEY =
  process.env.MEILI_MASTER_KEY || 'care-local-meilisearch-key';
const MEILI_INDEX = process.env.MEILI_SEARCH_INDEX || 'care_search';

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52,
]);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

function signAccessToken(secret: string, sub: string): string {
  const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 1800 }),
  ).toString('base64url');
  const unsigned = `${header}.${body}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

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

async function readJsonBody(
  req: AsyncIterable<Buffer>,
): Promise<Record<string, unknown>> {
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

async function createRecordedContext(
  browser: Browser,
  size = { width: 1280, height: 720 },
): Promise<BrowserContext> {
  return browser.newContext({
    viewport: size,
    recordVideo: { dir: rawVideoDir, size },
  });
}

async function saveContextVideo(
  context: BrowserContext,
  page: Page | undefined,
  fileName: string,
) {
  const video = page?.video();
  await context.close();
  if (video) {
    await video.saveAs(path.join(qaVideoDir, fileName));
  }
}

async function installSyntheticMedia(
  context: BrowserContext,
  label: string,
  accentHex: string,
  toneHz: number,
  forceTurnRelay: boolean,
) {
  await context.addInitScript(
    ({ streamLabel, color, freq, relayOnly }) => {
      if (relayOnly) {
        const NativePeerConnection = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends NativePeerConnection {
          constructor(config?: RTCConfiguration) {
            super({ ...config, iceTransportPolicy: 'relay' });
            (window as Window & { cureTestPeer?: RTCPeerConnection }).cureTestPeer =
              this;
          }
        };
      }
      if (!navigator.mediaDevices) return;
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const tracks: MediaStreamTrack[] = [];
        let audioCtx: AudioContext | undefined;

        if (!constraints || constraints.audio !== false) {
          audioCtx = new AudioContext();
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.frequency.value = freq;
          gain.gain.value = 0.04;
          const dest = audioCtx.createMediaStreamDestination();
          osc.connect(gain);
          gain.connect(dest);
          osc.start();
          await audioCtx.resume();
          tracks.push(...dest.stream.getAudioTracks());
        }

        if (constraints && constraints.video) {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas 2D unavailable');
          const videoTrack = canvas.captureStream(15).getVideoTracks()[0];
          let frame = 0;
          const timer = window.setInterval(() => {
            if (videoTrack.readyState === 'ended') {
              window.clearInterval(timer);
              void audioCtx?.close();
              return;
            }
            frame += 1;
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            const x = 40 + ((frame * 6) % (canvas.width - 80));
            const y = 105 + Math.round(Math.sin(frame / 6) * 28);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(x, y, 22, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 16px sans-serif';
            ctx.fillText(streamLabel, 18, 34);
            ctx.font = '13px monospace';
            ctx.fillText(`Frame #${frame}`, 18, 56);
          }, 66);
          tracks.push(videoTrack);
        }

        return new MediaStream(tracks);
      };
    },
    {
      streamLabel: label,
      color: accentHex,
      freq: toneHz,
      relayOnly: forceTurnRelay,
    },
  );
}

async function expectActiveRelayedMedia(page: Page) {
  await expect(page.getByText('Path: TURN relay', { exact: true })).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const peer = (window as Window & { cureTestPeer?: RTCPeerConnection })
            .cureTestPeer;
          if (!peer) return [];
          const received = new Set<string>();
          const stats = await peer.getStats();
          stats.forEach(
            (stat: {
              type: string;
              bytesReceived?: number;
              kind?: string;
              mediaType?: string;
            }) => {
              const kind = stat.kind ?? stat.mediaType;
              if (
                stat.type === 'inbound-rtp' &&
                (stat.bytesReceived ?? 0) > 0 &&
                kind
              ) {
                received.add(kind);
              }
            },
          );
          return [...received].sort();
        }),
      { timeout: 15_000 },
    )
    .toEqual(['audio', 'video']);
}

test.describe.serial('Cure Full-Project QA & Video Suite', () => {
  const jwtAccessSecret = `qa-access-${randomBytes(16).toString('hex')}`;
  const turnSecret = randomBytes(32).toString('hex');
  const paymobHmacSecret = 'paymob-qa-web-hmac-secret-0123456789';
  const relaySecret = randomBytes(32).toString('hex');

  const runSuffix = randomBytes(4).toString('hex');
  const alphaSuffix = Array.from(runSuffix, (ch) =>
    String.fromCharCode(97 + parseInt(ch, 16)),
  ).join('');
  const numTail = String(10000000 + (parseInt(runSuffix, 16) % 70000000));
  const localPatientPhone = `010${numTail}`;
  const fullPatientPhone = `+20${localPatientPhone.slice(1)}`;
  const doctorNumTail = String(
    10000000 + ((parseInt(runSuffix, 16) + 77) % 70000000),
  );
  const localDoctorPhone = `011${doctorNumTail}`;
  const fullDoctorPhone = `+20${localDoctorPhone.slice(1)}`;
  const doctor2Phone = `+2012${String(
    10000000 + ((parseInt(runSuffix, 16) + 199) % 70000000),
  )}`;

  const otps = new Map<string, string>();
  const createdOrders = new Map<string, number>();
  let orderCounter = 910000 + (parseInt(runSuffix, 16) % 50000);
  let txCounter = 960000 + (parseInt(runSuffix, 16) % 30000);

  let turnContainer: string | undefined;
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
  let doctor2UserId = '';
  let doctor2ProfileId = '';
  let patientUserId = '';
  let nearApptId = '';

  test.beforeAll(async () => {
    rmSync(qaVideoDir, { recursive: true, force: true });
    rmSync(rawVideoDir, { recursive: true, force: true });
    mkdirSync(qaVideoDir, { recursive: true });
    mkdirSync(rawVideoDir, { recursive: true });

    turnContainer = execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--detach',
        '--publish',
        '127.0.0.1::3478/tcp',
        'coturn/coturn:4.18.0-r0',
        '-n',
        '--log-file=stdout',
        '--realm=cure-qa.test',
        '--use-auth-secret',
        `--static-auth-secret=${turnSecret}`,
        '--no-tls',
        '--no-cli',
        '--min-port=49200',
        '--max-port=49230',
        '--relay-threads=1',
      ],
      { encoding: 'utf8', timeout: 90_000 },
    ).trim();
    const endpoint = execFileSync(
      'docker',
      ['port', turnContainer, '3478/tcp'],
      { encoding: 'utf8', timeout: 10_000 },
    ).trim();
    const turnUrl = `turn:${endpoint}?transport=tcp`;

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
            client_secret: `cs_qa_${orderId}`,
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
      where: { name: `QA Cardiology ${runSuffix}` },
      create: { name: `QA Cardiology ${runSuffix}` },
      update: {},
    });
    specialtyId = specialty.id;

    const docUser = await prisma.user.upsert({
      where: { mobile: fullDoctorPhone },
      create: {
        fullName: `Dr. QA Cairo ${alphaSuffix}`,
        mobile: fullDoctorPhone,
        email: `dr-qa-${runSuffix}@example.test`,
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
        hospitalName: 'Nile QA Medical Center',
        workingHours: 'Daily 09:00-18:00',
        experience: 11,
        consultationFee: 150,
        clinicTimezone: 'Africa/Cairo',
        bookingLeadTimeMinutes: 0,
        about: 'QA suite verified cardiologist.',
      },
    });
    doctorProfileId = profile.id;

    const doc2User = await prisma.user.upsert({
      where: { mobile: doctor2Phone },
      create: {
        fullName: `Dr. QA Audio ${alphaSuffix}`,
        mobile: doctor2Phone,
        email: `dr2-qa-${runSuffix}@example.test`,
        role: 'DOCTOR',
        isVerified: true,
      },
      update: {},
    });
    doctor2UserId = doc2User.id;
    const profile2 = await prisma.doctorProfile.create({
      data: {
        userId: doctor2UserId,
        specialtyId,
        hospitalName: 'Cairo Clinic Two',
        workingHours: 'Daily 10:00-16:00',
        experience: 6,
        consultationFee: 150,
        clinicTimezone: 'Africa/Cairo',
        bookingLeadTimeMinutes: 0,
        about: 'Secondary doctor fixture for audio & guard QA.',
      },
    });
    doctor2ProfileId = profile2.id;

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
            experience: 11,
            createdAt: profile.createdAt.getTime(),
          },
        ]),
      },
    );
    if (!docIndexRes.ok) {
      throw new Error(`Meilisearch index failed: ${docIndexRes.status}`);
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
        JWT_ACCESS_SECRET: jwtAccessSecret,
        JWT_REFRESH_SECRET: `qa-refresh-${randomBytes(16).toString('hex')}`,
        ACCESS_TOKEN_EXPIRES_IN: '30m',
        REFRESH_TOKEN_EXPIRES_IN: '30d',
        CURE_RATE_CLIENT_IP_SECRET: relaySecret,
        BOOKING_PENDING_CAP: '5',
        BOOKING_HOLD_MINUTES: '15',
        SMS_PROVIDER: 'http',
        SMS_API_URL: `http://127.0.0.1:${smsPort}/send`,
        SMS_API_KEY: 'qa-sms-key',
        SMS_SENDER_ID: 'Cure',
        PAYMENTS_PAYMOB: 'true',
        PAYMOB_API_URL: `http://127.0.0.1:${paymobPort}`,
        PAYMOB_SECRET_KEY: 'egy_sk_test_qa_key',
        PAYMOB_PUBLIC_KEY: 'egy_pk_test_qa_key',
        PAYMOB_HMAC_SECRET: paymobHmacSecret,
        PAYMOB_API_KEY: 'qa-paymob-api-key',
        PAYMOB_INTEGRATION_ID: '74',
        PAYMOB_WEBHOOK_URL: 'https://api.example.test/api/v1/payments/webhooks/paymob',
        STORAGE_PROVIDER: 'local',
        CALLS_PROVIDER: 'webrtc',
        CALLS_ICE_SERVERS_JSON: '',
        CALLS_TURN_URLS: turnUrl,
        CALLS_TURN_SECRET: turnSecret,
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    await waitForHttp(`${apiBase}/ready`, 'QA API server', apiProc);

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
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    await waitForHttp(`${webBase}/sign-in`, 'QA Next.js web server', webProc);
  });

  test.afterAll(async () => {
    try {
      await fetch(
        `${MEILI_HOST}/indexes/${MEILI_INDEX}/documents/doctor_${doctorProfileId}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${MEILI_MASTER_KEY}` },
        },
      ).catch(() => undefined);

      const profiles = [doctorProfileId, doctor2ProfileId].filter(Boolean);
      const userIds = [doctorUserId, doctor2UserId, patientUserId].filter(
        Boolean,
      );
      if (profiles.length) {
        await prisma.callSession.deleteMany({
          where: { appointment: { doctorProfileId: { in: profiles } } },
        });
        await prisma.settlementLedgerEntry.deleteMany({
          where: { settlement: { doctorProfileId: { in: profiles } } },
        });
        await prisma.doctorSettlement.deleteMany({
          where: { doctorProfileId: { in: profiles } },
        });
        await prisma.payment.deleteMany({
          where: { appointment: { doctorProfileId: { in: profiles } } },
        });
        await prisma.slotReservation.deleteMany({
          where: { appointment: { doctorProfileId: { in: profiles } } },
        });
        await prisma.appointment.deleteMany({
          where: { doctorProfileId: { in: profiles } },
        });
        await prisma.appointmentSlot.deleteMany({
          where: { doctorProfileId: { in: profiles } },
        });
        await prisma.message.deleteMany({
          where: { conversation: { doctorProfileId: { in: profiles } } },
        });
        await prisma.messageAttachment.deleteMany({
          where: { conversation: { doctorProfileId: { in: profiles } } },
        });
        await prisma.conversation.deleteMany({
          where: { doctorProfileId: { in: profiles } },
        });
        await prisma.review.deleteMany({
          where: { doctorProfileId: { in: profiles } },
        });
        await prisma.favoriteDoctor.deleteMany({
          where: { doctorProfileId: { in: profiles } },
        });
        await prisma.doctorProfile.deleteMany({
          where: { id: { in: profiles } },
        });
      }
      if (userIds.length) {
        await prisma.notification.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.refreshToken.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      await prisma.otpCode.deleteMany({
        where: {
          mobile: { in: [fullPatientPhone, fullDoctorPhone, doctor2Phone] },
        },
      });
      await prisma.pendingRegistration.deleteMany({
        where: {
          mobile: { in: [fullPatientPhone, fullDoctorPhone, doctor2Phone] },
        },
      });
      if (specialtyId) {
        await prisma.specialty.deleteMany({ where: { id: specialtyId } });
      }
    } finally {
      if (turnContainer) {
        spawnSync('docker', ['stop', '--time', '1', turnContainer], {
          encoding: 'utf8',
          timeout: 10_000,
        });
      }
      try {
        rmSync(rawVideoDir, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows handle locks on raw video directory.
      }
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

  async function addSessionCookie(context: BrowserContext, userId: string) {
    await context.addCookies([
      {
        name: 'cure_access',
        value: signAccessToken(jwtAccessSecret, userId),
        url: webBase,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
  }

  test('01 - Patient OTP auth, directory search, favorites, and slot booking', async ({
    browser,
  }) => {
    const context = await createRecordedContext(browser);
    let page: Page | undefined;
    try {
      page = await context.newPage();

      await page.goto(`${webBase}/doctors`);
      await expect(page).toHaveURL(/\/sign-in/);

      await page.goto(`${webBase}/sign-up`);
      await page.getByLabel(/Full name/i).fill(`Nadia QA ${alphaSuffix}`);
      await page.getByLabel(/Phone number/i).fill(localPatientPhone);
      await page
        .getByRole('button', { name: /Send verification code|Continue|Sign up/i })
        .click();

      const otpInput = page.locator('input[autocomplete="one-time-code"]');
      await expect(otpInput).toBeVisible();
      await expect.poll(() => otps.get(fullPatientPhone)).toMatch(/^\d{6}$/);
      await otpInput.fill(otps.get(fullPatientPhone)!);
      await page.getByRole('button', { name: 'Verify code' }).click();
      await expect(page).toHaveURL(/\/doctors/);

      const createdPatient = await prisma.user.findUnique({
        where: { mobile: fullPatientPhone },
      });
      expect(createdPatient).not.toBeNull();
      patientUserId = createdPatient!.id;

      await page.getByLabel('Search doctors').fill(alphaSuffix);
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(page.getByText(`Dr. QA Cairo ${alphaSuffix}`).first()).toBeVisible();

      await page.goto(`${webBase}/doctors/${doctorProfileId}`);
      const saveBtn = page.getByRole('button', { name: 'Save doctor' });
      await saveBtn.click();
      await expect(saveBtn).toHaveAttribute('aria-pressed', 'true');

      await page.goto(`${webBase}/favorites`);
      await expect(page.getByRole('heading', { name: 'Saved doctors' })).toBeVisible();
      await expect(page.getByText(`Dr. QA Cairo ${alphaSuffix}`).first()).toBeVisible();

      await page.goto(`${webBase}/doctors/${doctorProfileId}`);
      const slotSelect = page.getByLabel(/Available times/i);
      await expect(slotSelect).toBeVisible();
      const optionValues = await slotSelect
        .locator('option')
        .evaluateAll((opts) =>
          opts
            .map((o) => (o as HTMLOptionElement).value)
            .filter(Boolean),
        );
      expect(optionValues.length).toBe(2);
      await slotSelect.selectOption(optionValues[1]);
      await page.getByRole('button', { name: 'Reserve appointment' }).click();
      await expect(
        page.getByRole('status').filter({ hasText: /is reserved and awaiting payment/ }),
      ).toHaveText(/^Your appointment \(.+\) is reserved and awaiting payment\.$/);
    } finally {
      await saveContextVideo(
        context,
        page,
        '01-auth-directory-favorites-booking.webm',
      );
    }
  });

  test('02 - Paymob checkout, HMAC webhook, 24h guard, 70% refund, and notifications', async ({
    browser,
  }) => {
    const context = await createRecordedContext(browser);
    let page: Page | undefined;
    try {
      await addSessionCookie(context, patientUserId);
      page = await context.newPage();

      let interceptedCheckoutUrl = '';
      await page.route('https://eg.checkout.paymob.com/**', async (route) => {
        interceptedCheckoutUrl = route.request().url();
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html><body><h1>Paymob Sandbox Mock</h1></body></html>',
        });
      });

      await page.goto(`${webBase}/appointments`);
      await page.getByRole('button', { name: 'Pay now' }).click();
      await expect(page.getByLabel('Email address')).toBeVisible();
      await page.getByLabel('Email address').fill(`nadia-qa-${runSuffix}@example.test`);
      await page
        .getByRole('button', { name: 'Save & continue to Paymob' })
        .click();
      await expect
        .poll(() => interceptedCheckoutUrl)
        .toContain('https://eg.checkout.paymob.com');

      const appts1 = await prisma.appointment.findMany({
        where: { doctorProfileId, patientId: patientUserId },
        include: { payment: { select: { id: true, paymobOrderId: true } } },
        orderBy: { appointmentDate: 'desc' },
      });
      const farAppt = appts1[0];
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

      await page.goto(`${webBase}/appointments?appointmentId=${farAppt.id}&success=true`);
      await expect(page.getByText('Confirmed').first()).toBeVisible();
      await expect(page.getByText('Paid (150.00 EGP)').first()).toBeVisible();

      await page.goto(`${webBase}/doctors/${doctorProfileId}`);
      const nearSelect = page.getByLabel(/Available times/i);
      await expect(nearSelect).toBeVisible();
      const nearOpts = await nearSelect
        .locator('option')
        .evaluateAll((opts) =>
          opts.map((o) => (o as HTMLOptionElement).value).filter(Boolean),
        );
      await nearSelect.selectOption(nearOpts[0]);
      await page.getByRole('button', { name: 'Reserve appointment' }).click();
      interceptedCheckoutUrl = '';
      await page.getByRole('button', { name: 'Pay now' }).click();
      await expect
        .poll(() => interceptedCheckoutUrl)
        .toContain('https://eg.checkout.paymob.com');

      const appts2 = await prisma.appointment.findMany({
        where: { doctorProfileId, patientId: patientUserId },
        include: { payment: { select: { id: true, paymobOrderId: true } } },
        orderBy: { appointmentDate: 'asc' },
      });
      const nearAppt = appts2.find((a) => a.id !== farAppt.id)!;
      nearApptId = nearAppt.id;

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

      await page.goto(`${webBase}/appointments`);
      await expect(
        page.getByText(
          'Paid appointments cannot be rescheduled within 24 hours of start time.',
        ),
      ).toBeVisible();

      const farCard = page
        .locator('article.profile-panel')
        .filter({ has: page.getByRole('button', { name: 'Reschedule' }) })
        .first();
      await farCard.getByRole('button', { name: 'Cancel' }).click();
      await expect(
        farCard.getByText(/Eligible for a 70% refund/i),
      ).toBeVisible();
      await farCard.getByRole('button', { name: 'Yes, cancel appointment' }).click();
      await expect(page.getByText('Refund pending (105.00 EGP)')).toBeVisible();

      await page.goto(`${webBase}/notifications`);
      await expect(page.getByText('Appointment confirmed').first()).toBeVisible();
      const markAll = page.getByRole('button', { name: /Mark all as read/i });
      if (await markAll.isVisible()) {
        await markAll.click();
        await expect(page.locator('.nav-badge')).toHaveCount(0);
      }
    } finally {
      await saveContextVideo(
        context,
        page,
        '02-payments-guards-refunds-notifications.webm',
      );
    }
  });

  test('03 - Live two-way real-time chat, MIME guard, PNG/PDF upload & private signed download', async ({
    browser,
  }) => {
    const patientCtx = await createRecordedContext(browser);
    const doctorCtx = await createRecordedContext(browser);
    let patientPage: Page | undefined;
    let doctorPage: Page | undefined;

    try {
      await addSessionCookie(patientCtx, patientUserId);
      patientPage = await patientCtx.newPage();
      doctorPage = await doctorCtx.newPage();

      // Doctor signs in via real OTP login flow
      await doctorPage.goto(`${webBase}/sign-in`);
      await doctorPage.getByLabel(/Phone number/i).fill(localDoctorPhone);
      await doctorPage
        .getByRole('button', { name: /Send verification code|Continue|Sign in/i })
        .click();
      const docOtp = doctorPage.locator('input[autocomplete="one-time-code"]');
      await expect(docOtp).toBeVisible();
      await expect.poll(() => otps.get(fullDoctorPhone)).toMatch(/^\d{6}$/);
      await docOtp.fill(otps.get(fullDoctorPhone)!);
      await doctorPage.getByRole('button', { name: 'Verify code' }).click();
      await expect(doctorPage).toHaveURL(/\/doctor(?:\?|$)/);

      // Both open /messages simultaneously
      await Promise.all([
        patientPage.goto(`${webBase}/messages`),
        doctorPage.goto(`${webBase}/messages`),
      ]);
      await expect(patientPage.getByText(/No messages yet|Write a message/).first()).toBeVisible();
      await expect(doctorPage.getByText(/No messages yet|Write a message/).first()).toBeVisible();
      // Give Socket.IO chat rooms a brief moment to settle
      await patientPage.waitForTimeout(350);

      // Patient sends live text -> Doctor receives in real time without page reload
      await patientPage
        .getByLabel('Write a message')
        .fill('Patient live message: experiencing mild dizziness.');
      await patientPage.getByRole('button', { name: 'Send message' }).click();
      await expect(
        patientPage.getByText('Patient live message: experiencing mild dizziness.').first(),
      ).toBeVisible();
      await expect(
        doctorPage.getByText('Patient live message: experiencing mild dizziness.').first(),
      ).toBeVisible();

      // Doctor replies live -> Patient receives in real time without page reload
      await doctorPage
        .getByLabel('Write a message')
        .fill('Doctor live reply: please share your CBC PNG report.');
      await doctorPage.getByRole('button', { name: 'Send message' }).click();
      await expect(
        patientPage.getByText('Doctor live reply: please share your CBC PNG report.').first(),
      ).toBeVisible();

      // Unsupported attachment MIME validation test
      await patientPage.locator('input[type="file"]').setInputFiles({
        name: 'unsupported.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('not allowed'),
      });
      await expect(
        patientPage.getByText(
          'Only JPEG, PNG, WebP images and PDF documents are supported.',
        ),
      ).toBeVisible();

      // Patient uploads PNG -> Doctor receives live and verifies private signed download bytes
      await patientPage.locator('input[type="file"]').setInputFiles({
        name: 'lab-panel.png',
        mimeType: 'image/png',
        buffer: VALID_PNG,
      });
      await expect(
        doctorPage.getByRole('button', { name: /Download lab-panel\.png/i }),
      ).toBeVisible();

      const pngDownloadRes = doctorPage.waitForResponse(
        (res) => res.url().includes('/download-url') && res.status() === 200,
      );
      await doctorPage
        .getByRole('button', { name: /Download lab-panel\.png/i })
        .click();
      const pngMeta = (await (await pngDownloadRes).json()) as {
        downloadUrl: string;
      };
      const downloadedPng = Buffer.from(
        await (await fetch(pngMeta.downloadUrl)).arrayBuffer(),
      );
      expect(downloadedPng.subarray(0, 8)).toEqual(VALID_PNG.subarray(0, 8));
      await doctorPage.bringToFront();

      // Doctor uploads PDF prescription -> Patient receives live and verifies %PDF bytes
      await doctorPage.locator('input[type="file"]').setInputFiles({
        name: 'rx-summary.pdf',
        mimeType: 'application/pdf',
        buffer: VALID_PDF,
      });
      await expect(
        patientPage.getByRole('button', { name: /Download rx-summary\.pdf/i }),
      ).toBeVisible();

      const pdfDownloadRes = patientPage.waitForResponse(
        (res) => res.url().includes('/download-url') && res.status() === 200,
      );
      await patientPage
        .getByRole('button', { name: /Download rx-summary\.pdf/i })
        .click();
      const pdfMeta = (await (await pdfDownloadRes).json()) as {
        downloadUrl: string;
      };
      const downloadedPdf = Buffer.from(
        await (await fetch(pdfMeta.downloadUrl)).arrayBuffer(),
      );
      expect(downloadedPdf.subarray(0, 4).toString('utf8')).toBe('%PDF');
      await patientPage.bringToFront();
      await patientPage.waitForTimeout(400);
    } finally {
      await saveContextVideo(
        patientCtx,
        patientPage,
        '03a-chat-realtime-patient.webm',
      );
      await saveContextVideo(
        doctorCtx,
        doctorPage,
        '03b-chat-realtime-doctor.webm',
      );
    }
  });

  test('04 - Live bidirectional WebRTC video call through Coturn TURN relay', async ({
    browser,
  }) => {
    const patientCtx = await createRecordedContext(browser);
    const doctorCtx = await createRecordedContext(browser);
    let patientPage: Page | undefined;
    let doctorPage: Page | undefined;

    try {
      await Promise.all([
        addSessionCookie(patientCtx, patientUserId),
        addSessionCookie(doctorCtx, doctorUserId),
        installSyntheticMedia(
          patientCtx,
          'PATIENT LIVE CAM',
          '#38bdf8',
          440,
          true,
        ),
        installSyntheticMedia(
          doctorCtx,
          'DOCTOR LIVE CAM',
          '#22c55e',
          587,
          true,
        ),
      ]);

      await prisma.appointment.update({
        where: { id: nearApptId },
        data: { appointmentDate: new Date(Date.now() + 2 * 60_000) },
      });

      patientPage = await patientCtx.newPage();
      doctorPage = await doctorCtx.newPage();

      const callUrl = `${webBase}/calls/${nearApptId}`;
      await patientPage.goto(callUrl);
      await expect(patientPage.getByText('Call window open')).toBeVisible();
      await patientPage.getByRole('button', { name: 'Start video call' }).click();

      await expect(patientPage.getByText(/VIDEO · RINGING/)).toBeVisible();
      await expect(patientPage.getByText('TURN relay configured')).toBeVisible();
      await expect(
        patientPage.getByText('Waiting for participant to join media').first(),
      ).toBeVisible();

      await doctorPage.goto(callUrl);
      await doctorPage.getByRole('button', { name: /Join video call/i }).click();

      await Promise.all([
        expect(patientPage.getByText(/VIDEO · ACTIVE/)).toBeVisible(),
        expect(doctorPage.getByText(/VIDEO · ACTIVE/)).toBeVisible(),
        expect(patientPage.getByText('Media connected').first()).toBeVisible(),
        expect(doctorPage.getByText('Media connected').first()).toBeVisible(),
        expect(patientPage.getByText('Remote media connected')).toBeVisible(),
        expect(doctorPage.getByText('Remote media connected')).toBeVisible(),
        expectActiveRelayedMedia(patientPage),
        expectActiveRelayedMedia(doctorPage),
      ]);

      // Let live relayed frames render visibly in both recorded videos
      await patientPage.waitForTimeout(1500);

      // Verify mute & camera toggles during live call
      await patientPage.getByRole('button', { name: 'Mute microphone' }).click();
      await expect(
        patientPage.getByRole('button', { name: 'Unmute microphone' }),
      ).toBeVisible();
      await patientPage.getByRole('button', { name: 'Turn camera off' }).click();
      await expect(
        patientPage.getByRole('button', { name: 'Turn camera on' }),
      ).toBeVisible();
      await patientPage.waitForTimeout(500);
      await patientPage.getByRole('button', { name: 'Turn camera on' }).click();
      await patientPage.getByRole('button', { name: 'Unmute microphone' }).click();
      await patientPage.waitForTimeout(600);

      // Doctor ends call -> both peers transition cleanly to ENDED
      await doctorPage.getByRole('button', { name: 'End call' }).click();
      await expect(doctorPage.getByText(/VIDEO · ENDED/)).toBeVisible();
      await expect(patientPage.getByText(/VIDEO · ENDED/)).toBeVisible();
      await patientPage.waitForTimeout(400);
    } finally {
      await saveContextVideo(
        patientCtx,
        patientPage,
        '04a-call-video-webrtc-turn-patient.webm',
      );
      await saveContextVideo(
        doctorCtx,
        doctorPage,
        '04b-call-video-webrtc-turn-doctor.webm',
      );
    }
  });

  test('05 - Audio call, unpaid window guard, permission denial & Retry media recovery', async ({
    browser,
  }) => {
    const patientCtx = await createRecordedContext(browser);
    const doctorCtx = await createRecordedContext(browser);
    let patientPage: Page | undefined;
    let doctorPage: Page | undefined;

    try {
      const unpaidAppt = await prisma.appointment.create({
        data: {
          patientId: patientUserId,
          doctorProfileId: doctor2ProfileId,
          appointmentDate: new Date(Date.now() + 2 * 60_000),
          status: 'PENDING',
        },
      });
      const paidAudioAppt = await prisma.appointment.create({
        data: {
          patientId: patientUserId,
          doctorProfileId: doctor2ProfileId,
          appointmentDate: new Date(Date.now() + 2 * 60_000),
          status: 'CONFIRMED',
          payment: {
            create: {
              amount: 150,
              currency: 'EGP',
              paymentMethod: 'PAYMOB',
              status: 'COMPLETED',
            },
          },
        },
      });

      await addSessionCookie(patientCtx, patientUserId);
      await addSessionCookie(doctorCtx, doctor2UserId);
      await installSyntheticMedia(
        doctorCtx,
        'DOCTOR AUDIO',
        '#22c55e',
        520,
        false,
      );

      patientPage = await patientCtx.newPage();
      doctorPage = await doctorCtx.newPage();

      // 1. Unpaid appointment cannot start a call
      await patientPage.goto(`${webBase}/calls/${unpaidAppt.id}`);
      await expect(patientPage.getByText('Unavailable now')).toBeVisible();
      await expect(
        patientPage.getByText('Calls unlock once the appointment is confirmed and paid.'),
      ).toBeVisible();

      // 2. Patient opens confirmed visit, initially denies mic permission -> Retry media recovers
      await patientPage.goto(`${webBase}/calls/${paidAudioAppt.id}`);
      await patientPage.evaluate(() => {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: () =>
              Promise.reject(
                new DOMException('Permission denied', 'NotAllowedError'),
              ),
          },
        });
      });

      await patientPage.getByRole('button', { name: 'Start audio call' }).click();
      await expect(patientPage.getByText(/AUDIO · RINGING/)).toBeVisible();
      await expect(
        patientPage.getByText(
          /Microphone permission was denied\..*Retry media\./,
        ),
      ).toBeVisible();

      // Patient grants mic access and clicks Retry media
      await patientPage.evaluate(() => {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => {
              const ctx = new AudioContext();
              const osc = ctx.createOscillator();
              const dest = ctx.createMediaStreamDestination();
              osc.connect(dest);
              osc.start();
              await ctx.resume();
              return dest.stream;
            },
          },
        });
      });
      await patientPage.getByRole('button', { name: 'Retry media' }).click();
      await expect(patientPage.getByText('Microphone active')).toBeVisible();
      await expect(
        patientPage.getByText(/Microphone permission was denied/i),
      ).toHaveCount(0);

      // Doctor joins audio call -> verifies AUDIO · ACTIVE + Audio stream receiving + End call
      await doctorPage.goto(`${webBase}/calls/${paidAudioAppt.id}`);
      await doctorPage.getByRole('button', { name: /Join audio call/i }).click();
      await expect(patientPage.getByText(/AUDIO · ACTIVE/)).toBeVisible();
      await expect(patientPage.getByText('Media connected').first()).toBeVisible();
      await expect(
        patientPage.getByText('Audio stream receiving'),
      ).toBeVisible();
      await patientPage.waitForTimeout(800);

      await patientPage.getByRole('button', { name: 'End call' }).click();
      await expect(patientPage.getByText(/AUDIO · ENDED/)).toBeVisible();
      await expect(doctorPage.getByText(/AUDIO · ENDED/)).toBeVisible();
    } finally {
      await saveContextVideo(
        patientCtx,
        patientPage,
        '05-call-audio-permission-recovery-guards.webm',
      );
      await doctorCtx.close();
    }
  });

  test('06 - Doctor schedule, 3% settlements, visit completion review, and mobile layout', async ({
    browser,
  }) => {
    const doctorCtx = await createRecordedContext(browser);
    const mobileCtx = await createRecordedContext(browser, {
      width: 375,
      height: 812,
    });
    let doctorPage: Page | undefined;
    let mobilePage: Page | undefined;

    try {
      await addSessionCookie(doctorCtx, doctorUserId);
      await addSessionCookie(mobileCtx, patientUserId);

      doctorPage = await doctorCtx.newPage();
      await doctorPage.goto(`${webBase}/doctor/schedule`);
      await doctorPage.getByRole('button', { name: 'Publish slot' }).click();
      await expect(
        doctorPage.getByText('Appointment slot published and immediately available to patients.'),
      ).toBeVisible();

      await doctorPage.goto(`${webBase}/doctor/settlements`);
      await expect(doctorPage.getByText('300.00 EGP').first()).toBeVisible();
      await expect(doctorPage.getByText('9.00 EGP').first()).toBeVisible();
      await expect(doctorPage.getByText('291.00 EGP').first()).toBeVisible();

      await prisma.appointment.update({
        where: { id: nearApptId },
        data: { appointmentDate: new Date(Date.now() - 35 * 60_000) },
      });
      await doctorPage.goto(`${webBase}/appointments`);
      await doctorPage.getByRole('button', { name: 'Mark completed' }).first().click();
      await expect(
        doctorPage.getByText('Appointment marked as Completed.'),
      ).toBeVisible();

      mobilePage = await mobileCtx.newPage();
      await mobilePage.goto(`${webBase}/appointments?tab=completed`);
      await expect(
        mobilePage.locator('article.appointment-card').getByText('Completed', { exact: true }).first(),
      ).toBeVisible();
      await mobilePage.getByRole('button', { name: 'Leave review' }).first().click();
      await mobilePage
        .getByLabel('Comment (optional)')
        .fill('Clear consultation and reliable video call.');
      await mobilePage.getByRole('button', { name: 'Save review' }).click();
      await expect(
        mobilePage.getByText(
          /Your review: 5\/5 — Clear consultation and reliable video call\./,
        ),
      ).toBeVisible();

      for (const route of [
        '/doctors',
        '/favorites',
        '/appointments',
        '/messages',
        '/notifications',
        `/calls/${nearApptId}`,
      ]) {
        await mobilePage.goto(`${webBase}${route}`);
        await expect(mobilePage.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(mobilePage.getByText(/^Loading /i)).toHaveCount(0);
        await assertNoHorizontalOverflow(mobilePage, `Mobile ${route}`);
      }
      await expect(
        mobilePage.getByText(
          'Calls are closed because this appointment is completed or cancelled.',
        ),
      ).toBeVisible();
    } finally {
      await saveContextVideo(
        doctorCtx,
        doctorPage,
        '06a-doctor-schedule-settlements-desktop.webm',
      );
      await saveContextVideo(
        mobileCtx,
        mobilePage,
        '06b-patient-review-mobile-responsive.webm',
      );
    }
  });
});
