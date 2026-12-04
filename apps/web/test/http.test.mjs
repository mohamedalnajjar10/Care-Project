import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const id = '5eac0aff-cb10-4575-b59c-bd2e21be7f95';
const relaySecret = 'web-test-relay-secret';
const checkoutUrl =
  'https://eg.checkout.paymob.com/?clientSecret=test-checkout';
const calls = [];
let next;
let api;
let origin;

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server.address().port)),
  );
}

before(async () => {
  api = createServer((req, res) => {
    const body = [];
    req.on('data', (chunk) => body.push(chunk));
    req.on('end', () => {
      calls.push({
        path: req.url,
        headers: req.headers,
        body: Buffer.concat(body).toString(),
      });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/v1/payments/paymob/verify')
        return res.end(JSON.stringify({ status: 'confirmed', appointmentId: id }));
      if (req.method === 'POST')
        return res.end(JSON.stringify({ checkoutUrl }));
      res.writeHead(429, { 'Retry-After-account': '23' });
      res.end(JSON.stringify({ message: 'Wait before asking again.' }));
    });
  });
  const apiPort = await listen(api);
  const reserved = createServer();
  const port = await listen(reserved);
  await new Promise((resolve) => reserved.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  next = spawn(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve('next/dist/bin/next')),
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    {
      env: {
        ...process.env,
        CURE_API_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        CURE_WEB_ORIGIN: origin,
        CURE_RATE_CLIENT_IP_SECRET: relaySecret,
        CURE_CLIENT_IP_HEADER: 'x-test-edge-ip',
      },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  for (let attempt = 0; attempt < 100; attempt++) {
    if (next.exitCode !== null)
      throw new Error('Next.js stopped during startup.');
    try {
      await fetch(origin);
      return;
    } catch {
      await delay(100);
    }
  }
  throw new Error('Next.js did not start. Run the web production build first.');
});

after(async () => {
  if (next && next.exitCode === null && next.signalCode === null) {
    next.kill();
    await once(next, 'exit');
  }
  if (api) await new Promise((resolve) => api.close(resolve));
});

test('uses a per-response script nonce and matching production headers', async () => {
  const response = await fetch(`${origin}/sign-in`);
  const policy = response.headers.get('content-security-policy');
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  assert.ok(nonce);
  assert.ok((await response.text()).includes(`nonce="${nonce}"`));
  assert.ok(policy.includes("frame-ancestors 'none'"));
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const second = await fetch(`${origin}/sign-in`);
  assert.notEqual(second.headers.get('content-security-policy'), policy);
  await second.arrayBuffer();
});

test('rejects payment starts without a trusted origin or authenticated session', async () => {
  const url = `${origin}/api/booking/${id}/payment`;
  const start = calls.length;
  const crossOrigin = await fetch(url, {
    method: 'POST',
    headers: {
      origin: 'http://untrusted.example.test',
      cookie: 'cure_access=test-access',
    },
  });
  assert.equal(crossOrigin.status, 403);
  const anonymous = await fetch(url, { method: 'POST', headers: { origin } });
  assert.equal(anonymous.status, 401);
  assert.equal(calls.length, start);
});

test('sends only the appointment identifier and signs a trusted client address', async () => {
  const response = await fetch(`${origin}/api/booking/${id}/payment`, {
    method: 'POST',
    headers: {
      origin,
      cookie: 'cure_access=test-access',
      'x-test-edge-ip': '198.51.100.15',
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { checkoutUrl });
  const sent = calls.at(-1);
  assert.equal(sent.path, '/api/v1/payments/paymob/checkout');
  assert.equal(sent.headers.authorization, 'Bearer test-access');
  assert.deepEqual(JSON.parse(sent.body), { appointmentId: id });
  const time = sent.headers['x-cure-client-time'];
  const signature = createHmac('sha256', relaySecret)
    .update(`198.51.100.15|${time}`)
    .digest('hex');
  assert.equal(sent.headers['x-cure-client-signature'], signature);
});

test('relays the remaining wait when the account limit is reached', async () => {
  const response = await fetch(`${origin}/api/booking/${id}/payment`, {
    headers: { cookie: 'cure_access=test-access' },
  });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '23');
  await response.arrayBuffer();
});

test('verifies Paymob payments through the BFF with origin, auth, and payload sanitization', async () => {
  const url = `${origin}/api/booking/verify-payment`;
  const crossOrigin = await fetch(url, {
    method: 'POST',
    headers: {
      origin: 'http://untrusted.example.test',
      cookie: 'cure_access=test-access',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ transactionId: '586987170' }),
  });
  assert.equal(crossOrigin.status, 403);

  const anonymous = await fetch(url, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ transactionId: '586987170' }),
  });
  assert.equal(anonymous.status, 401);

  const ok = await fetch(url, {
    method: 'POST',
    headers: {
      origin,
      cookie: 'cure_access=test-access',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      transactionId: '586987170',
      orderId: '668866088',
      appointmentId: id,
      spoofedAmount: 1,
    }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { status: 'confirmed', appointmentId: id });
  const sent = calls.at(-1);
  assert.equal(sent.path, '/api/v1/payments/paymob/verify');
  assert.deepEqual(JSON.parse(sent.body), {
    transactionId: '586987170',
    orderId: '668866088',
    appointmentId: id,
  });
});
