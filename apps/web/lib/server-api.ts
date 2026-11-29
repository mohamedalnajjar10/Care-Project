import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { cache } from 'react';

const accessCookie = 'cure_access';
const refreshCookie = 'cure_refresh';

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function upstream(path: string, init?: RequestInit) {
  try {
    const base = process.env.CURE_API_URL || 'http://127.0.0.1:3000/api/v1';
    const response = await fetch(base.replace(/\/$/, '') + path, {
      ...init,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    return json(await response.json(), response.status);
  } catch {
    return json(
      { message: 'Cure is temporarily unavailable. Please try again.' },
      503,
    );
  }
}

export async function accessToken() {
  return (await cookies()).get(accessCookie)?.value;
}

export async function refreshToken() {
  return (await cookies()).get(refreshCookie)?.value;
}

export const sessionRole = cache(async () => {
  const token = await accessToken();
  if (!token) return undefined;
  const response = await upstream('/auth/me', { headers: bearer(token) });
  if (!response.ok) return undefined;
  const { role } = (await response.json()) as { role?: string };
  return role;
});

export function trustedOrigin(request: NextRequest) {
  const configured = process.env.CURE_WEB_ORIGIN;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  if (configured) return origin === new URL(configured).origin;

  const host = request.headers.get('host');
  return Boolean(host && origin === `${request.nextUrl.protocol}//${host}`);
}

function maxAge(token: string) {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    ) as { exp?: unknown };
    return typeof payload.exp === 'number'
      ? Math.max(0, payload.exp - Math.floor(Date.now() / 1000))
      : 0;
  } catch {
    return 0;
  }
}

export function withSession(tokens: Tokens) {
  const response = json({ authenticated: true });
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
  };
  const accessAge = maxAge(tokens.accessToken);
  const refreshAge = maxAge(tokens.refreshToken);
  if (!accessAge || !refreshAge)
    return json({ message: 'The session could not be started.' }, 502);
  response.cookies.set(accessCookie, tokens.accessToken, {
    ...options,
    maxAge: accessAge,
  });
  response.cookies.set(refreshCookie, tokens.refreshToken, {
    ...options,
    maxAge: refreshAge,
  });
  return response;
}

export function withoutSession(response: NextResponse) {
  response.cookies.delete(accessCookie);
  response.cookies.delete(refreshCookie);
  return response;
}

export function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}
