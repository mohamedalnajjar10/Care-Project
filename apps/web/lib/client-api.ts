import { safeDestination } from './contracts';

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function readResponse<T>(response: Response): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return body as T;
  const payload = body as { message?: unknown; code?: string } | null;
  const message = payload?.message;
  throw new RequestError(
    response.status,
    Array.isArray(message)
      ? String(message[0])
      : typeof message === 'string'
        ? message
        : 'Please try again.',
    payload?.code,
  );
}

export async function postAuth<T>(operation: string, body?: unknown) {
  const response = await fetch(`/api/auth/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readResponse<T>(response);
}

let refreshing: Promise<Response> | undefined;
function refresh() {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST' }).finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}

export function signOut() {
  const submit = () => postAuth('logout');
  return typeof navigator.locks?.request === 'function'
    ? navigator.locks.request('cure-session', submit)
    : submit();
}

export async function directoryRequest<T>(
  path = '',
  init?: RequestInit,
): Promise<T> {
  return protectedRequest<T>(`/api/directory${path}`, init);
}

export async function protectedRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const request = () => fetch(path, { ...init, cache: 'no-store' });
  let response = await request();
  if (response.status === 401) {
    if (typeof navigator.locks?.request === 'function') {
      response = await navigator.locks.request('cure-session', async () => {
        const current = await request();
        if (current.status !== 401) return current;
        const refreshed = await refresh();
        return refreshed.ok ? request() : refreshed.clone();
      });
    } else {
      const refreshed = await refresh();
      response = refreshed.ok ? await request() : refreshed.clone();
    }
  }
  if (response.status === 401) {
    const next = safeDestination(location.pathname + location.search);
    location.replace(`/sign-in?next=${encodeURIComponent(next)}`);
  }
  return readResponse<T>(response);
}

export function errorMessage(error: unknown) {
  return error instanceof RequestError
    ? error.message
    : 'There was a connection problem. Please try again.';
}
