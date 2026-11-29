import type { NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

type Context = RouteContext<'/api/chat/[[...segments]]'>;

export async function GET(request: NextRequest, { params }: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (segments.length === 1 && segments[0] === 'conversations') {
    return upstream('/chat/conversations', { headers: bearer(token) });
  }
  if (
    segments.length === 3 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'messages'
  ) {
    const query = new URLSearchParams();
    for (const key of ['cursorCreatedAt', 'cursorId', 'limit']) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) query.set(key, value);
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return upstream(`/chat/conversations/${segments[1]}/messages${suffix}`, {
      headers: bearer(token),
    });
  }
  if (
    segments.length === 5 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    uuidPattern.test(segments[3]) &&
    segments[4] === 'download-url'
  ) {
    return upstream(
      `/chat/conversations/${segments[1]}/attachments/${segments[3]}/download-url`,
      { headers: bearer(token) },
    );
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
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'messages'
  ) {
    const body = await request.text();
    return upstream(`/chat/conversations/${segments[1]}/messages`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    segments.length === 4 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    segments[3] === 'presign'
  ) {
    const body = await request.text();
    return upstream(`/chat/conversations/${segments[1]}/attachments/presign`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    segments.length === 5 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    uuidPattern.test(segments[3]) &&
    segments[4] === 'confirm'
  ) {
    return upstream(
      `/chat/conversations/${segments[1]}/attachments/${segments[3]}/confirm`,
      { method: 'POST', headers: bearer(token) },
    );
  }

  return json({ message: 'Page not found.' }, 404);
}
