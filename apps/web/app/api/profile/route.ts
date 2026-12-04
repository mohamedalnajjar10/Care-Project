import type { NextRequest } from 'next/server';
import {
  operationsBody,
  operationsMutation,
  operationsSession,
} from '../../../lib/operations-server';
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
  const access = await operationsSession();
  if (access.response) return access.response;
  const input = await operationsBody(request);
  if (input.response) return input.response;
  const rawBody = input.body;
  if (
    Object.keys(rawBody).some((key) => key !== 'fullName' && key !== 'email')
  ) {
    return json(
      { message: 'Only the name and email can be changed here.' },
      400,
    );
  }
  const payload: Record<string, string | null> = {};
  if (typeof rawBody.fullName === 'string' && rawBody.fullName.trim()) {
    payload.fullName = rawBody.fullName.trim();
  } else if ('fullName' in rawBody) {
    return json({ message: 'Enter a valid name.' }, 400);
  }
  if (typeof rawBody.email === 'string' && rawBody.email.trim()) {
    payload.email = rawBody.email.trim().toLowerCase();
  } else if (rawBody.email === null) {
    payload.email = null;
  } else if ('email' in rawBody) {
    return json({ message: 'Enter a valid email.' }, 400);
  }
  if (!Object.keys(payload).length) {
    return json({ message: 'Provide a name or email to update.' }, 400);
  }

  const response = await operationsMutation(
    `/user/update/${access.profile.id}`,
    access.token,
    'PATCH',
    payload,
  );
  if (!response.ok) return response;
  const { fullName, email } = (await response.json()) as {
    fullName: string;
    email: string | null;
  };
  return json({ fullName, email });
}
