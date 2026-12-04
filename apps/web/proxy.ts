import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

type RefreshedTokens = { accessToken: string; refreshToken: string };
const inflightRefreshes = new Map<string, Promise<RefreshedTokens | null>>();

function jwtMaxAge(token: string): number {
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

async function silentRefresh(
  refreshToken: string,
): Promise<RefreshedTokens | null> {
  const existing = inflightRefreshes.get(refreshToken);
  if (existing) return existing;

  const task = (async (): Promise<RefreshedTokens | null> => {
    try {
      const base = process.env.CURE_API_URL || 'http://127.0.0.1:3000/api/v1';
      const response = await fetch(`${base.replace(/\/$/, '')}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { tokens?: RefreshedTokens };
      if (
        typeof body.tokens?.accessToken === 'string' &&
        typeof body.tokens?.refreshToken === 'string'
      ) {
        return body.tokens;
      }
      return null;
    } catch {
      return null;
    } finally {
      setTimeout(() => inflightRefreshes.delete(refreshToken), 1_500);
    }
  })();

  inflightRefreshes.set(refreshToken, task);
  return task;
}

export async function proxy(request: NextRequest) {
  const nonce = randomBytes(16).toString('base64');
  const development = process.env.NODE_ENV === 'development';
  const configuredWs =
    process.env.NEXT_PUBLIC_WS_ORIGIN || process.env.CURE_WS_ORIGIN || '';
  const configuredStorage =
    process.env.NEXT_PUBLIC_STORAGE_ORIGIN ||
    process.env.CURE_STORAGE_ORIGIN ||
    '';
  const configuredLiveKit =
    process.env.NEXT_PUBLIC_LIVEKIT_URL || process.env.LIVEKIT_URL || '';
  const connectSources = [
    "'self'",
    'https://*.livekit.cloud',
    'wss://*.livekit.cloud',
  ];
  if (configuredLiveKit) {
    try {
      const parsed = new URL(configuredLiveKit);
      connectSources.push(`https://${parsed.host}`, `wss://${parsed.host}`);
    } catch {
      // Ignore malformed optional URL
    }
  }
  if (development) {
    connectSources.push(
      'ws:',
      'wss:',
      'http://127.0.0.1:3000',
      'http://localhost:3000',
    );
  } else {
    for (const raw of `${configuredWs} ${configuredStorage}`
      .split(/[\s,]+/)
      .filter(Boolean)) {
      connectSources.push(raw);
      if (raw.startsWith('http://')) {
        connectSources.push(`ws://${raw.slice('http://'.length)}`);
      } else if (raw.startsWith('https://')) {
        connectSources.push(`wss://${raw.slice('https://'.length)}`);
      }
    }
  }
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "media-src 'self' https: blob:",
    "font-src 'self'",
    `connect-src ${connectSources.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  const headers = new Headers(request.headers);
  headers.delete('x-cure-access-token');
  headers.set('Content-Security-Policy', policy);

  const accessCookie = request.cookies.get('cure_access')?.value;
  const refreshCookie = request.cookies.get('cure_refresh')?.value;
  const authPage =
    request.nextUrl.pathname === '/sign-in' ||
    request.nextUrl.pathname === '/sign-up';

  let refreshed: RefreshedTokens | null = null;
  if (!accessCookie && refreshCookie && !authPage && request.method === 'GET') {
    refreshed = await silentRefresh(refreshCookie);
    if (refreshed) {
      headers.set('x-cure-access-token', refreshed.accessToken);
    }
  }

  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);

  if (refreshed) {
    let secureCookie = process.env.NODE_ENV === 'production';
    if (process.env.CURE_WEB_ORIGIN) {
      try {
        secureCookie = new URL(process.env.CURE_WEB_ORIGIN).protocol === 'https:';
      } catch {
        secureCookie = process.env.NODE_ENV === 'production';
      }
    }
    const cookieOpts = {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'lax' as const,
      path: '/',
    };
    const accessAge = jwtMaxAge(refreshed.accessToken);
    const refreshAge = jwtMaxAge(refreshed.refreshToken);
    if (accessAge > 0 && refreshAge > 0) {
      response.cookies.set('cure_access', refreshed.accessToken, {
        ...cookieOpts,
        maxAge: accessAge,
      });
      response.cookies.set('cure_refresh', refreshed.refreshToken, {
        ...cookieOpts,
        maxAge: refreshAge,
      });
    }
  }

  return response;
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|.*\\.[^/]+$).*)'],
};
