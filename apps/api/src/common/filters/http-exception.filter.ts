import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ErrorResponseBody {
  readonly statusCode: number;
  readonly message: string | string[];
  readonly code?: string;
  readonly path?: string;
}

/**
 * Global filter that normalizes all non-Prisma HTTP exceptions
 * into a consistent error response body.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const path = request?.path ?? '';

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const res = exception.getResponse();
      const message =
        typeof res === 'object' && res !== null && 'message' in res
          ? ((res as { message?: string | string[] }).message ??
            exception.message)
          : exception.message;
      const body: ErrorResponseBody = {
        statusCode: status,
        message,
        ...(typeof res === 'object' &&
        res !== null &&
        'code' in res &&
        typeof res.code === 'string'
          ? { code: res.code }
          : {}),
        path,
      };
      response.status(status).json(body);
      return;
    }

    const detail =
      exception instanceof Error
        ? exception.stack || exception.message
        : String(exception);
    this.logger.error(
      'Unhandled exception on ' +
        (request?.method ?? 'HTTP') +
        ' ' +
        path +
        ': ' +
        detail,
    );

    const body: ErrorResponseBody = {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
      code: 'INTERNAL_ERROR',
      path,
    };
    response.status(body.statusCode).json(body);
  }
}
