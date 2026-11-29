import { BadRequestException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';

export interface AuthenticatedUser {
  id?: string;
  sub?: string;
  role?: UserRole | string;
  mobile?: string | null;
}

export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}

export function extractUserId(req: { user?: AuthenticatedUser }): string {
  const userId = req.user?.id || req.user?.sub;
  if (!userId) {
    throw new BadRequestException('User ID is missing from token');
  }
  return userId;
}
