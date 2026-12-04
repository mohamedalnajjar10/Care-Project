import type { NextRequest } from 'next/server';
import {
  accessToken,
  bearer,
  json,
  upstream,
  type SessionProfile,
} from './server-api';

export async function operationsSession(admin = false) {
  const token = await accessToken();
  if (!token) return { response: json({ message: 'Please sign in.' }, 401) };
  const response = await upstream('/auth/me', { headers: bearer(token) });
  if (!response.ok) return { response };
  const profile = (await response.json()) as SessionProfile;
  if (admin && profile.role !== 'ADMIN') {
    return {
      response: json({ message: 'Administrator access is required.' }, 403),
    };
  }
  return { token, profile };
}

export async function operationsBody(request: NextRequest) {
  const limit = 48_000;
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  ) {
    return { response: json({ message: 'Expected a JSON request.' }, 415) };
  }
  if (Number(request.headers.get('content-length')) > limit) {
    return { response: json({ message: 'The request is too large.' }, 413) };
  }
  const reader = request.body?.getReader();
  if (!reader)
    return { response: json({ message: 'Expected a JSON body.' }, 400) };
  const decoder = new TextDecoder();
  let received = 0;
  let raw = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) {
        await reader.cancel();
        return {
          response: json({ message: 'The request is too large.' }, 413),
        };
      }
      raw += decoder.decode(value, { stream: true });
    }
    const body: unknown = JSON.parse(raw + decoder.decode());
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      return { body: body as Record<string, unknown> };
    }
  } catch {
    // Treat an interrupted or malformed body like any other invalid JSON.
  } finally {
    reader.releaseLock();
  }
  return { response: json({ message: 'Expected a JSON object.' }, 400) };
}

export function operationsMutation(
  path: string,
  token: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: object,
) {
  return upstream(path, {
    method,
    headers: {
      ...bearer(token),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
