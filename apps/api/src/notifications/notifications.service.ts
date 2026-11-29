import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateNotificationDto } from './dto/notification.dto';
import { NotificationsGateway } from './notifications.gateway';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsGateway: NotificationsGateway,
  ) {}

  async createNotification(dto: CreateNotificationDto) {
    const notification = await this.prisma.notification.create({
      data: {
        userId: dto.userId,
        type: dto.type,
        title: dto.title,
        message: dto.message,
        data: dto.data ?? {},
      },
    });
    try {
      this.notificationsGateway.sendNotificationToUser(
        dto.userId,
        notification,
      );
    } catch {
      this.logger.warn(
        'Stored notification could not be delivered in real time.',
      );
    }
    return notification;
  }

  async getUserNotifications(userId: string, page = 1, limit = 20) {
    const [notifications, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notification.count({ where: { userId } }),
      this.prisma.notification.count({ where: { userId, isRead: false } }),
    ]);
    return {
      data: notifications,
      meta: {
        total,
        unreadCount,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  markAsRead(userId: string, notificationId: string) {
    return this.prisma.$transaction(async (tx) => {
      const ownerScope = { id: notificationId, userId };
      await tx.notification.updateMany({
        where: { ...ownerScope, isRead: false },
        data: { isRead: true, readAt: new Date() },
      });
      const notification = await tx.notification.findUnique({
        where: ownerScope,
      });
      if (!notification) throw new NotFoundException('Notification not found.');
      return notification;
    });
  }

  async markAllAsRead(userId: string) {
    await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { message: 'All notifications marked as read' };
  }

  async getUnreadCount(userId: string) {
    const unreadCount = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { unreadCount };
  }

  async deleteNotification(userId: string, notificationId: string) {
    const { count } = await this.prisma.notification.deleteMany({
      where: { id: notificationId, userId },
    });
    if (!count) throw new NotFoundException('Notification not found.');
    return { message: 'Notification deleted' };
  }
}
