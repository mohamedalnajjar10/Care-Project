import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

const CONFLICT_STATUS = HttpStatus.CONFLICT;
const BAD_REQUEST_STATUS = HttpStatus.BAD_REQUEST;
const NOT_FOUND_STATUS = HttpStatus.NOT_FOUND;
const INTERNAL_ERROR_STATUS = HttpStatus.INTERNAL_SERVER_ERROR;

interface ErrorResponseBody {
  readonly statusCode: number;
  readonly message: string;
  readonly code?: string;
  readonly path?: string;
}

/**
 * Global filter that normalizes Prisma errors into consistent HTTP responses.
 */
@Catch(Prisma.PrismaClientKnownRequestError, Prisma.PrismaClientValidationError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const path = request?.path ?? '';

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const body = this.buildKnownRequestErrorBody(exception, path);
      response.status(body.statusCode).json(body);
      return;
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      this.logger.warn('Prisma validation error on ' + path);
      const body: ErrorResponseBody = {
        statusCode: BAD_REQUEST_STATUS,
        message: 'Invalid request data',
        code: 'VALIDATION_ERROR',
        path,
      };
      response.status(body.statusCode).json(body);
      return;
    }

    const body: ErrorResponseBody = {
      statusCode: INTERNAL_ERROR_STATUS,
      message: 'Internal server error',
      code: 'INTERNAL_ERROR',
      path,
    };
    response.status(body.statusCode).json(body);
  }

  private buildKnownRequestErrorBody(
    error: Prisma.PrismaClientKnownRequestError,
    path: string,
  ): ErrorResponseBody {
    switch (error.code) {
      case 'P2002': {
        return {
          statusCode: CONFLICT_STATUS,
          message: 'Unique constraint violation',
          code: error.code,
          path,
        };
      }
      case 'P2003': {
        return {
          statusCode: CONFLICT_STATUS,
          message: 'Foreign key constraint failed',
          code: error.code,
          path,
        };
      }
      case 'P2025': {
        return {
          statusCode: NOT_FOUND_STATUS,
          message: 'Record not found',
          code: error.code,
          path,
        };
      }
      case 'P2021':
      case 'P2022': {
        this.logger.error(
          `Prisma schema mismatch (${error.code}) on ${path}: ${error.message}`,
        );
        return {
          statusCode: INTERNAL_ERROR_STATUS,
          message: 'Internal server error',
          code: 'INTERNAL_ERROR',
          path,
        };
      }
      default: {
        this.logger.warn(`Prisma known error (${error.code}) on ${path}`);
        return {
          statusCode: BAD_REQUEST_STATUS,
          message: 'Database request error',
          code: error.code,
          path,
        };
      }
    }
  }
}
