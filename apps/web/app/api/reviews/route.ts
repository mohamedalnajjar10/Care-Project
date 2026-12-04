import type { NextRequest } from 'next/server';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../lib/server-api';

export async function GET() {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  return upstream('/reviews/my-reviews', { headers: bearer(token) });
}

export async function POST(request: NextRequest) {
  if (!trustedOrigin(request)) {
    return json({ message: 'Request origin not allowed.' }, 403);
  }
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const body = await request.text();
  return upstream('/reviews', {
    method: 'POST',
    headers: { ...bearer(token), 'Content-Type': 'application/json' },
    body,
  });
}
