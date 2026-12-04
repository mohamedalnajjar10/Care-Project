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
  return upstream('/auth/me', { headers: bearer(token) });
}

export async function PATCH(request: NextRequest) {
  if (!trustedOrigin(request)) {
    return json({ message: 'Request origin not allowed.' }, 403);
  }
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);

  const meResponse = await upstream('/auth/me', { headers: bearer(token) });
  if (!meResponse.ok) return meResponse;
  const me = (await meResponse.json()) as { id?: string };
  if (!me.id) return json({ message: 'Profile not found.' }, 404);

  const rawBody = (await request.json().catch(() => null)) as {
    fullName?: unknown;
    email?: unknown;
  } | null;
  if (!rawBody || typeof rawBody !== 'object') {
    return json({ message: 'Enter valid profile details.' }, 400);
  }

  const payload: Record<string, string> = {};
  if (typeof rawBody.fullName === 'string' && rawBody.fullName.trim()) {
    payload.fullName = rawBody.fullName.trim();
  }
  if (typeof rawBody.email === 'string' && rawBody.email.trim()) {
    payload.email = rawBody.email.trim().toLowerCase();
  }
  if (!Object.keys(payload).length) {
    return json({ message: 'Provide a name or email to update.' }, 400);
  }

  return upstream(`/user/update/${me.id}`, {
    method: 'PATCH',
    headers: { ...bearer(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
