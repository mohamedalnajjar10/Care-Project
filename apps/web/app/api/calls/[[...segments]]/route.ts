import type { NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

type Context = RouteContext<'/api/calls/[[...segments]]'>;

export async function GET(_request: NextRequest, { params }: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (
    segments.length === 2 &&
    segments[0] === 'appointments' &&
    uuidPattern.test(segments[1])
  ) {
    return upstream(`/calls/appointments/${segments[1]}`, {
      headers: bearer(token),
    });
  }
  return json({ message: 'Page not found.' }, 404);
}

export async function POST(request: NextRequest, { params }: Context) {
  if (!trustedOrigin(request)) {
    return json({ message: 'Request origin not allowed.' }, 403);
  }
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (
    segments.length === 3 &&
    segments[0] === 'appointments' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'start'
  ) {
    const body = await request.text();
    return upstream(`/calls/appointments/${segments[1]}/start`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    segments.length === 2 &&
    uuidPattern.test(segments[0]) &&
    (segments[1] === 'join' || segments[1] === 'end')
  ) {
    return upstream(`/calls/${segments[0]}/${segments[1]}`, {
      method: 'POST',
      headers: bearer(token),
    });
  }

  return json({ message: 'Page not found.' }, 404);
}
