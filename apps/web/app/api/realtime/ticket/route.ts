import type { NextRequest } from 'next/server';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

export async function POST(request: NextRequest) {
  if (!trustedOrigin(request)) {
    return json({ message: 'Request origin not allowed.' }, 403);
  }
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);

  const response = await upstream('/auth/ws-ticket', {
    method: 'POST',
    headers: bearer(token),
  });
  if (!response.ok) return response;

  const payload = (await response.json()) as {
    ticket: string;
    expiresInSeconds: number;
  };
  const wsOrigin =
    process.env.NEXT_PUBLIC_WS_ORIGIN ||
    process.env.CURE_WS_ORIGIN ||
    new URL(process.env.CURE_API_URL || 'http://127.0.0.1:3000/api/v1').origin;

  return json({ ...payload, wsOrigin });
}
