import type { NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

type Context = RouteContext<'/api/doctor/[[...segments]]'>;

export async function GET(request: NextRequest, { params }: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (segments.length === 1 && segments[0] === 'availability') {
    return upstream('/doctors/me/availability', { headers: bearer(token) });
  }
  if (segments.length === 1 && segments[0] === 'settlements') {
    const query = new URLSearchParams();
    for (const key of ['year', 'month', 'status', 'page', 'limit']) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) query.set(key, value);
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return upstream(`/doctor/settlements${suffix}`, {
      headers: bearer(token),
    });
  }
  return json({ message: 'Page not found.' }, 404);
}

async function mutate(request: NextRequest, { params }: Context) {
  if (!trustedOrigin(request)) {
    return json({ message: 'Request origin not allowed.' }, 403);
  }
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (
    request.method === 'PUT' &&
    segments.length === 2 &&
    segments[0] === 'availability' &&
    segments[1] === 'settings'
  ) {
    const body = await request.text();
    return upstream('/doctors/me/availability/settings', {
      method: 'PUT',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    request.method === 'POST' &&
    segments.length === 1 &&
    segments[0] === 'availability'
  ) {
    const body = await request.text();
    return upstream('/doctors/me/availability', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    request.method === 'DELETE' &&
    segments.length === 2 &&
    segments[0] === 'availability' &&
    uuidPattern.test(segments[1])
  ) {
    return upstream(`/doctors/me/availability/${segments[1]}`, {
      method: 'DELETE',
      headers: bearer(token),
    });
  }

  return json({ message: 'Page not found.' }, 404);
}

export const POST = mutate;
export const PUT = mutate;
export const DELETE = mutate;
