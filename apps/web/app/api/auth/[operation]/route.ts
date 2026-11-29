import type { NextRequest } from 'next/server';
import { mobilePattern } from '../../../../lib/contracts';
import {
  json,
  refreshToken,
  trustedOrigin,
  upstream,
  withoutSession,
  withSession,
} from '../../../../lib/server-api';

const challengeOperations = ['sign-in', 'sign-up', 'verify-otp', 'resend-otp'];

async function authenticate(operation: string, payload: unknown) {
  const response = await upstream(`/auth/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok || (operation !== 'verify-otp' && operation !== 'refresh')) {
    return response;
  }
  const { tokens } = (await response.json()) as {
    tokens?: { accessToken: string; refreshToken: string };
  };
  return tokens &&
    typeof tokens.accessToken === 'string' &&
    typeof tokens.refreshToken === 'string'
    ? withSession(tokens)
    : json({ message: 'The session could not be started.' }, 502);
}

export async function POST(
  request: NextRequest,
  context: RouteContext<'/api/auth/[operation]'>,
) {
  if (!trustedOrigin(request))
    return json({ message: 'Request origin not allowed.' }, 403);
  const { operation } = await context.params;

  if (operation === 'logout' || operation === 'refresh') {
    const token = await refreshToken();
    if (!token) {
      return operation === 'logout'
        ? withoutSession(json({ authenticated: false }))
        : json({ message: 'Please sign in again.' }, 401);
    }
    const response = await authenticate(operation, { refreshToken: token });
    return operation === 'logout' ? withoutSession(response) : response;
  }

  if (!challengeOperations.includes(operation))
    return json({ message: 'Page not found.' }, 404);
  if (
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return json({ message: 'Expected a JSON request.' }, 415);
  }
  if (Number(request.headers.get('content-length')) > 4096) {
    return json({ message: 'Request is too large.' }, 413);
  }
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (
    !body ||
    typeof body.mobile !== 'string' ||
    !mobilePattern.test(body.mobile)
  ) {
    return json(
      { message: 'Enter a valid phone number, including the country code.' },
      400,
    );
  }
  if (operation === 'verify-otp' || operation === 'resend-otp') {
    if (body.purpose !== 'SIGN_IN' && body.purpose !== 'SIGN_UP') {
      return json({ message: 'Start verification again.' }, 400);
    }
    const { mobile, purpose, code } = body;
    if (operation === 'verify-otp') {
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
        return json({ message: 'Enter the six-digit verification code.' }, 400);
      }
      return authenticate(operation, { mobile, purpose, code });
    }
    return authenticate(operation, { mobile, purpose });
  }
  if (operation === 'sign-up') {
    return authenticate(operation, {
      mobile: body.mobile,
      fullName: body.fullName,
      email: body.email,
    });
  }
  return authenticate(operation, { mobile: body.mobile });
}
