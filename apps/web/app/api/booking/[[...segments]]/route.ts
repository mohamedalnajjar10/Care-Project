import type { NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

type Context = RouteContext<'/api/booking/[[...segments]]'>;

export async function GET(request: NextRequest, { params }: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;
  if (
    segments.length === 2 &&
    segments[0] === 'availability' &&
    uuidPattern.test(segments[1])
  ) {
    return upstream(`/doctors/${segments[1]}/availability`, {
      headers: bearer(token),
    });
  }
  if (segments.length === 2 && uuidPattern.test(segments[0]) && segments[1] === 'payment') {
    return upstream(`/payments/appointment/${segments[0]}`, { headers: bearer(token) });
  }
  if (segments.length) return json({ message: 'Page not found.' }, 404);
  const query = new URLSearchParams({ limit: '10' });
  for (const key of ['page', 'status']) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) query.set(key, value);
  }
  return upstream(`/appointments?${query}`, {
    headers: bearer(token),
  });
}

async function mutate(request: NextRequest, { params }: Context) {
  if (!trustedOrigin(request))
    return json({ message: 'Request origin not allowed.' }, 403);
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;
  const [id, action] = segments;
  if (request.method === 'POST' && segments.length === 2 && uuidPattern.test(id) && action === 'payment') {
    return upstream('/payments/paymob/checkout', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ appointmentId: id }),
    });
  }
  let path: string;
  if (request.method === 'POST' && !segments.length) path = '/appointments';
  else if (
    segments.length === 2 &&
    uuidPattern.test(id) &&
    action === 'cancel' &&
    request.method === 'POST'
  ) {
    path = `/appointments/${id}/cancel`;
  } else if (
    segments.length === 2 &&
    uuidPattern.test(id) &&
    action === 'reschedule' &&
    request.method === 'PATCH'
  ) {
    path = `/appointments/${id}/reschedule`;
  } else if (
    segments.length === 2 &&
    uuidPattern.test(id) &&
    action === 'complete' &&
    request.method === 'POST'
  ) {
    path = `/appointments/${id}/complete`;
  } else return json({ message: 'Page not found.' }, 404);
  const key = request.headers.get('idempotency-key');
  return upstream(path, {
    method: request.method,
    headers: {
      ...bearer(token),
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: await request.text(),
  });
}

export const POST = mutate;
export const PATCH = mutate;
