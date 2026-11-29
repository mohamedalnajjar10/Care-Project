import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { cookies, headers } from 'next/headers';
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
    const forwarded = new Headers(init?.headers);
    const relaySecret = process.env.CURE_RATE_CLIENT_IP_SECRET;
    const headerName = process.env.CURE_CLIENT_IP_HEADER;
    if (relaySecret && headerName) {
      const ip = (await headers()).get(headerName);
      if (ip && isIP(ip)) {
        const time = String(Date.now());
        const signature = createHmac('sha256', relaySecret)
          .update(`${ip}|${time}`)
          .digest('hex');
        forwarded.set('x-cure-client-ip', ip);
        forwarded.set('x-cure-client-time', time);
        forwarded.set('x-cure-client-signature', signature);
      }
    }
    const response = await fetch(base.replace(/\/$/, '') + path, {
      ...init,
      headers: forwarded,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    const result = json(await response.json(), response.status);
    const retryAfter =
      response.headers.get('retry-after') ??
      response.headers.get('retry-after-account');
    if (response.status === 429 && retryAfter && /^\d+$/.test(retryAfter)) {
      result.headers.set('Retry-After', retryAfter);
    }
    return result;
  } catch {
    return json(
      { message: 'Cure is temporarily unavailable. Please try again.' },
      503,
    );
  }
}

export async function accessToken() {
  const fromCookie = (await cookies()).get(accessCookie)?.value;
  if (fromCookie) return fromCookie;
  return (await headers()).get('x-cure-access-token') ?? undefined;
}

export async function refreshToken() {
  return (await cookies()).get(refreshCookie)?.value;
}

export interface SessionProfile {
  id: string;
  fullName: string;
  email: string | null;
  mobile: string | null;
  role: string;
}

export const sessionProfile = cache(async (): Promise<SessionProfile | undefined> => {
  const token = await accessToken();
  if (!token) return undefined;
  const response = await upstream('/auth/me', { headers: bearer(token) });
  if (!response.ok) return undefined;
  return (await response.json()) as SessionProfile;
});

export const sessionRole = cache(async () => {
  return (await sessionProfile())?.role;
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

function secureCookieFlag() {
  const origin = process.env.CURE_WEB_ORIGIN;
  if (origin) {
    try {
      return new URL(origin).protocol === 'https:';
    } catch {
      return process.env.NODE_ENV === 'production';
    }
  }
  return process.env.NODE_ENV === 'production';
}

export function withSession(tokens: Tokens) {
  const response = json({ authenticated: true });
  const options = {
    httpOnly: true,
    secure: secureCookieFlag(),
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
