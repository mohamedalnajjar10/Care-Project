import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

const logger = new Logger('HttpRequest');

export const requestLog: RequestHandler = (request, response, next) => {
  const requestId = randomUUID();
  const start = performance.now();
  response.setHeader('X-Request-Id', requestId);
  response.once('finish', () => {
    const route = request.route as { path?: unknown } | undefined;
    logger.log({
      event: 'http_request',
      requestId,
      method: request.method,
      path: typeof route?.path === 'string' ? route.path : 'unmatched',
      statusCode: response.statusCode,
      durationMs: Math.round(performance.now() - start),
    });
  });
  next();
};
