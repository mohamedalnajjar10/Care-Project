import type { IncomingMessage } from 'node:http';

export function isSocketOriginAllowed(origin?: string): boolean {
  const raw =
    process.env.SOCKET_IO_CORS_ORIGIN ||
    process.env.FRONTEND_URL ||
    'http://localhost:3001';
  if (!origin) return true;
  const allowed = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return allowed.includes(origin);
}

export function socketGatewayCors() {
  return {
    cors: {
      origin: (
        origin: string | undefined,
        callback: (err: Error | null, allow?: boolean) => void,
      ) => callback(null, isSocketOriginAllowed(origin)),
      credentials: true,
    },
    allowRequest: (
      request: IncomingMessage,
      callback: (error: string | null, allowed: boolean) => void,
    ) => callback(null, isSocketOriginAllowed(request.headers.origin)),
  };
}
