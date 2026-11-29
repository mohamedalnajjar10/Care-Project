import { NotificationType, type Prisma } from '@prisma/client';

export class CreateNotificationDto {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  data?: Prisma.InputJsonObject;
}
