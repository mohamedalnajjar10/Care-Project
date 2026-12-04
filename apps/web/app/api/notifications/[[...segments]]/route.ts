import type { NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

type Context = RouteContext<'/api/notifications/[[...segments]]'>;

export async function GET(request: NextRequest, { params }: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (!segments.length) {
    const query = new URLSearchParams();
    for (const key of ['page', 'limit']) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) query.set(key, value);
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return upstream(`/notifications${suffix}`, { headers: bearer(token) });
  }
  if (segments.length === 1 && segments[0] === 'unread-count') {
    return upstream('/notifications/unread-count', { headers: bearer(token) });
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
    (request.method === 'POST' || request.method === 'PATCH') &&
    segments.length === 1 &&
    (segments[0] === 'read-all' || segments[0] === 'mark-all-read')
  ) {
    return upstream('/notifications/mark-all-read', {
      method: 'PATCH',
      headers: bearer(token),
    });
  }

  if (
    request.method === 'PATCH' &&
    segments.length === 2 &&
    uuidPattern.test(segments[0]) &&
    segments[1] === 'read'
  ) {
    return upstream(`/notifications/${segments[0]}/read`, {
      method: 'PATCH',
      headers: bearer(token),
    });
  }

  if (
    request.method === 'DELETE' &&
    segments.length === 1 &&
    uuidPattern.test(segments[0])
  ) {
    return upstream(`/notifications/${segments[0]}`, {
      method: 'DELETE',
      headers: bearer(token),
    });
  }

  return json({ message: 'Page not found.' }, 404);
}

export const POST = mutate;
export const PATCH = mutate;
export const DELETE = mutate;
