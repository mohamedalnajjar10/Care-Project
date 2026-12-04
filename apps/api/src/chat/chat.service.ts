import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { MessageType, NotificationType, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  MAX_ATTACHMENT_BYTES,
  StorageService,
  validateAttachmentMagicBytes,
} from '../storage/storage.service';
import { ChatBroker } from './chat.broker';
import type {
  ListMessagesQueryDto,
  PresignAttachmentDto,
  SendMessageDto,
} from './dto/chat.dto';

type Tx = Prisma.TransactionClient;

const conversationSelect = {
  id: true,
  patientId: true,
  doctorProfileId: true,
  lastMessageAt: true,
  createdAt: true,
  updatedAt: true,
  patient: { select: { id: true, fullName: true, avatar: true } },
  doctorProfile: {
    select: {
      id: true,
      userId: true,
      hospitalName: true,
      specialty: { select: { id: true, name: true } },
      user: { select: { id: true, fullName: true, avatar: true } },
    },
  },
  messages: {
    select: {
      id: true,
      senderId: true,
      type: true,
      body: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
  },
} satisfies Prisma.ConversationSelect;

const messageSelect = {
  id: true,
  conversationId: true,
  senderId: true,
  clientMessageId: true,
  type: true,
  body: true,
  createdAt: true,
  attachment: {
    select: {
      id: true,
      fileName: true,
      mimeType: true,
      sizeBytes: true,
    },
  },
} satisfies Prisma.MessageSelect;

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly broker: ChatBroker,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async ensureConversationInTx(
    tx: Tx,
    input: { patientId: string; doctorProfileId: string },
  ) {
    return tx.conversation.upsert({
      where: {
        patientId_doctorProfileId: {
          patientId: input.patientId,
          doctorProfileId: input.doctorProfileId,
        },
      },
      create: {
        patientId: input.patientId,
        doctorProfileId: input.doctorProfileId,
      },
      update: {},
      select: { id: true },
    });
  }

  async assertMember(conversationId: string, userId: string) {
    const conversation = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        OR: [{ patientId: userId }, { doctorProfile: { userId } }],
      },
      select: {
        id: true,
        patientId: true,
        doctorProfileId: true,
        doctorProfile: { select: { userId: true } },
      },
    });
    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }
    const recipientId =
      conversation.patientId === userId
        ? conversation.doctorProfile.userId
        : conversation.patientId;
    return { conversation, recipientId };
  }

  async listConversations(userId: string) {
    const rows = await this.prisma.conversation.findMany({
      where: {
        OR: [{ patientId: userId }, { doctorProfile: { userId } }],
      },
      select: conversationSelect,
      orderBy: [{ lastMessageAt: 'desc' }, { updatedAt: 'desc' }],
      take: 50,
    });
    return {
      data: rows.map(({ messages, ...rest }) => ({
        ...rest,
        lastMessage: messages[0] ?? null,
      })),
    };
  }

  async listMessages(
    userId: string,
    conversationId: string,
    query: ListMessagesQueryDto,
  ) {
    await this.assertMember(conversationId, userId);
    const limit = query.limit ?? 30;
    const cursorDate = query.cursorCreatedAt
      ? new Date(query.cursorCreatedAt)
      : undefined;

    const where: Prisma.MessageWhereInput = {
      conversationId,
      ...(cursorDate && query.cursorId
        ? {
            OR: [
              { createdAt: { lt: cursorDate } },
              {
                createdAt: cursorDate,
                id: { lt: query.cursorId },
              },
            ],
          }
        : cursorDate
          ? { createdAt: { lt: cursorDate } }
          : {}),
    };

    const rows = await this.prisma.message.findMany({
      where,
      select: messageSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    const last = data.at(-1);

    return {
      data,
      hasMore,
      nextCursor:
        hasMore && last
          ? { createdAt: last.createdAt.toISOString(), id: last.id }
          : null,
    };
  }

  async presignAttachment(
    userId: string,
    conversationId: string,
    dto: PresignAttachmentDto,
  ) {
    await this.assertMember(conversationId, userId);
    const sanitizedName = dto.fileName.replace(/[^\w.\- ]+/g, '_').trim();
    if (!sanitizedName) {
      throw new BadRequestException('Invalid file name.');
    }
    const attachmentId = randomUUID();
    const objectKey = `conversations/${conversationId}/${attachmentId}`;
    const attachment = await this.prisma.messageAttachment.create({
      data: {
        id: attachmentId,
        conversationId,
        uploaderId: userId,
        objectKey,
        fileName: sanitizedName.slice(0, 200),
        mimeType: dto.mimeType,
        sizeBytes: dto.sizeBytes,
      },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        objectKey: true,
      },
    });
    const presigned = this.storage.presignUpload(objectKey, dto.mimeType);
    return {
      attachment: {
        id: attachment.id,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      },
      uploadUrl: presigned.url,
      method: presigned.method,
      headers: presigned.headers,
      expiresInSeconds: presigned.expiresInSeconds,
    };
  }

  async confirmAttachment(
    userId: string,
    conversationId: string,
    attachmentId: string,
  ) {
    await this.assertMember(conversationId, userId);
    const attachment = await this.prisma.messageAttachment.findFirst({
      where: {
        id: attachmentId,
        conversationId,
        uploaderId: userId,
      },
      select: {
        id: true,
        objectKey: true,
        mimeType: true,
        fileName: true,
        sizeBytes: true,
        uploadedAt: true,
      },
    });
    if (!attachment) throw new NotFoundException('Attachment not found.');
    if (attachment.uploadedAt) {
      return {
        id: attachment.id,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        uploadedAt: attachment.uploadedAt,
      };
    }

    const inspected = await this.storage.inspectObject(attachment.objectKey);
    if (
      inspected.sizeBytes <= 0 ||
      inspected.sizeBytes > MAX_ATTACHMENT_BYTES ||
      !validateAttachmentMagicBytes(attachment.mimeType, inspected.header)
    ) {
      await this.storage.deleteObject(attachment.objectKey);
      await this.prisma.messageAttachment.deleteMany({
        where: { id: attachment.id, uploadedAt: null },
      });
      throw new BadRequestException(
        'Uploaded file does not match allowed format or size limits.',
      );
    }

    return this.prisma.messageAttachment.update({
      where: { id: attachment.id },
      data: {
        sizeBytes: inspected.sizeBytes,
        uploadedAt: new Date(),
      },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        uploadedAt: true,
      },
    });
  }

  async getAttachmentDownloadUrl(
    userId: string,
    conversationId: string,
    attachmentId: string,
  ) {
    await this.assertMember(conversationId, userId);
    const attachment = await this.prisma.messageAttachment.findFirst({
      where: {
        id: attachmentId,
        conversationId,
        uploadedAt: { not: null },
      },
      select: {
        id: true,
        objectKey: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
      },
    });
    if (!attachment) throw new NotFoundException('Attachment not found.');
    const signed = this.storage.presignDownload(attachment.objectKey);
    return {
      downloadUrl: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
    };
  }

  async sendMessage(
    userId: string,
    conversationId: string,
    dto: SendMessageDto,
  ) {
    const trimmedBody = dto.body?.trim() || null;
    if (!trimmedBody && !dto.attachmentId) {
      throw new BadRequestException(
        'Provide a message body or an uploaded attachment.',
      );
    }

    const { recipientId } = await this.assertMember(conversationId, userId);

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.message.findUnique({
          where: {
            conversationId_senderId_clientMessageId: {
              conversationId,
              senderId: userId,
              clientMessageId: dto.clientMessageId,
            },
          },
          select: messageSelect,
        });
        if (existing) {
          return { message: existing, deduplicated: true };
        }

        if (dto.attachmentId) {
          const validAttachment = await tx.messageAttachment.findFirst({
            where: {
              id: dto.attachmentId,
              conversationId,
              uploaderId: userId,
              uploadedAt: { not: null },
              messageId: null,
            },
            select: { id: true },
          });
          if (!validAttachment) {
            throw new BadRequestException(
              'Attachment must be uploaded and confirmed before sending.',
            );
          }
        }

        const created = await tx.message.create({
          data: {
            conversationId,
            senderId: userId,
            clientMessageId: dto.clientMessageId,
            type: dto.attachmentId ? MessageType.ATTACHMENT : MessageType.TEXT,
            body: trimmedBody,
          },
          select: { id: true, createdAt: true },
        });

        if (dto.attachmentId) {
          const linked = await tx.messageAttachment.updateMany({
            where: {
              id: dto.attachmentId,
              conversationId,
              uploaderId: userId,
              messageId: null,
            },
            data: { messageId: created.id },
          });
          if (linked.count !== 1) {
            throw new BadRequestException(
              'Attachment is already attached to another message.',
            );
          }
        }

        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: created.createdAt },
        });

        const message = await tx.message.findUniqueOrThrow({
          where: { id: created.id },
          select: messageSelect,
        });
        return { message, deduplicated: false };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );

    if (!outcome.deduplicated) {
      this.broker.emitMessage(conversationId, recipientId, outcome.message);
      if (this.notifications) {
        await this.notifications
          .createNotification({
            userId: recipientId,
            type: NotificationType.NEW_MESSAGE,
            title: 'New message',
            message: trimmedBody
              ? trimmedBody.slice(0, 140)
              : 'Sent an attachment',
            data: {
              conversationId,
              messageId: outcome.message.id,
            },
          })
          .catch(() =>
            this.logger.warn('Chat message notification delivery failed.'),
          );
      }
    }

    return outcome.message;
  }
}
