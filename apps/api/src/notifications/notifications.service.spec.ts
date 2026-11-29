import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationsGateway } from './notifications.gateway';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const notification = {
    updateMany: jest.fn<
      Promise<{ count: number }>,
      [Prisma.NotificationUpdateManyArgs]
    >(),
    deleteMany: jest.fn<
      Promise<{ count: number }>,
      [Prisma.NotificationDeleteManyArgs]
    >(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
  };
  const sendNotificationToUser = jest.fn();
  const prisma = {
    notification,
    $transaction: (
      operation: (tx: {
        notification: typeof notification;
      }) => Promise<unknown>,
    ) => operation({ notification }),
  };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    { sendNotificationToUser } as unknown as NotificationsGateway,
  );

  beforeEach(() => jest.resetAllMocks());

  it('does not replace the original read time on a retry', async () => {
    const readAt = new Date('2026-01-01T09:00:00.000Z');
    notification.updateMany.mockResolvedValue({ count: 0 });
    notification.findUnique.mockResolvedValue({
      id: 'id',
      userId: 'owner',
      isRead: true,
      readAt,
    });
    await expect(service.markAsRead('owner', 'id')).resolves.toMatchObject({
      readAt,
    });
    const update = notification.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: 'id', userId: 'owner', isRead: false });
  });

  it('returns 404 if a read target has been deleted or is not owned', async () => {
    notification.updateMany.mockResolvedValue({ count: 0 });
    notification.findUnique.mockResolvedValue(null);
    await expect(service.markAsRead('owner', 'id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('scopes deletion to the caller and returns 404 when no row was deleted', async () => {
    notification.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.deleteNotification('owner', 'id')).rejects.toThrow(
      NotFoundException,
    );
    expect(notification.deleteMany).toHaveBeenCalledWith({
      where: { id: 'id', userId: 'owner' },
    });
  });

  it('keeps a notification stored when real-time delivery fails', async () => {
    const stored = { id: 'id' };
    notification.create.mockResolvedValue(stored);
    sendNotificationToUser.mockImplementation(() => {
      throw new Error('Disconnected');
    });
    await expect(
      service.createNotification({
        userId: 'owner',
        type: 'APPOINTMENT_CONFIRMED',
        title: 'New booking',
        message: 'Confirmed',
      }),
    ).resolves.toBe(stored);
  });
});
