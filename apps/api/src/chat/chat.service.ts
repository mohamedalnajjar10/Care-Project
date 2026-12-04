import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AppointmentStatus,
  MessageType,
  NotificationType,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Cron } from '@nestjs/schedule';
import { withBackgroundJobLease } from '../prisma/background-job-lease';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  MAX_ATTACHMENT_BYTES,
  PRESIGN_TTL_SECONDS,
  StorageService,
  validateAttachmentMagicBytes,
} from '../storage/storage.service';
import { ChatBroker, type ConversationStatusEvent } from './chat.broker';
import type {
  ListConversationsQueryDto,
  ListMessagesQueryDto,
  PresignAttachmentDto,
  SendMessageDto,
} from './dto/chat.dto';

type Tx = Prisma.TransactionClient;
const ATTACHMENT_RETRY_MS = 24 * 60 * 60_000;
// The cleanup delay outlasts the last issued URL and in-flight uploads.
const ATTACHMENT_CLEANUP_MS =
  ATTACHMENT_RETRY_MS + 2 * PRESIGN_TTL_SECONDS * 1000;
const uploadAttachmentSelect = {
  id: true,
  fileName: true,
  mimeType: true,
  sizeBytes: true,
  objectKey: true,
  uploadedAt: true,
  createdAt: true,
} satisfies Prisma.MessageAttachmentSelect;

const CALL_EARLY_WINDOW_MS = 5 * 60_000;
const CALL_DURATION_WINDOW_MS = 30 * 60_000;

export interface ConversationAccess {
  canSendMessages: boolean;
  closedReason: 'CONSULTATION_ENDED' | null;
  activeAppointmentId: string | null;
  activeAppointmentDate: string | null;
  activeAppointmentStatus: AppointmentStatus | null;
}

export interface ConsultationChatUpdate {
  conversationId: string;
  recipients: string[];
  systemMessage: Prisma.MessageGetPayload<{
    select: typeof messageSelect;
  }> | null;
  access: ConversationAccess;
}

interface ActiveAppointmentSummary {
  id: string;
  patientId: string;
  doctorProfileId: string;
  appointmentDate: Date;
  status: AppointmentStatus;
}

function activeConsultationWhere(
  patientId: string,
  doctorProfileId: string,
  now: Date,
): Prisma.AppointmentWhereInput {
  return {
    patientId,
    doctorProfileId,
    status: {
      in: [AppointmentStatus.CONFIRMED, AppointmentStatus.RESCHEDULED],
    },
    payment: { status: PaymentStatus.COMPLETED },
    appointmentDate: {
      gt: new Date(now.getTime() - CALL_DURATION_WINDOW_MS),
    },
  };
}

function computeConversationAccess(
  appointments: Pick<
    ActiveAppointmentSummary,
    'id' | 'appointmentDate' | 'status'
  >[],
  nowMs: number,
): ConversationAccess {
  const valid = appointments.filter(
    (item) => item.appointmentDate.getTime() + CALL_DURATION_WINDOW_MS > nowMs,
  );
  if (!valid.length) {
    return {
      canSendMessages: false,
      closedReason: 'CONSULTATION_ENDED',
      activeAppointmentId: null,
      activeAppointmentDate: null,
      activeAppointmentStatus: null,
    };
  }
  const inWindow = valid.find((item) => {
    const start = item.appointmentDate.getTime();
    return (
      nowMs >= start - CALL_EARLY_WINDOW_MS &&
      nowMs < start + CALL_DURATION_WINDOW_MS
    );
  });
  const chosen = inWindow ?? valid[0];
  return {
    canSendMessages: true,
    closedReason: null,
    activeAppointmentId: chosen.id,
    activeAppointmentDate: chosen.appointmentDate.toISOString(),
    activeAppointmentStatus: chosen.status,
  };
}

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
        patient: { select: { fullName: true } },
        doctorProfile: {
          select: {
            userId: true,
            user: { select: { fullName: true } },
          },
        },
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

  private async dbNow(client: Tx | PrismaService = this.prisma): Promise<Date> {
    if (typeof client.$queryRaw === 'function') {
      const rows = await client.$queryRaw<
        { now: Date }[]
      >`SELECT UTC_TIMESTAMP(3) AS now`;
      if (rows?.[0]?.now) return rows[0].now;
    }
    return new Date();
  }

  async assertActiveConsultation(
    patientId: string,
    doctorProfileId: string,
    client: Tx | PrismaService = this.prisma,
    now?: Date,
  ) {
    const currentTime = now ?? (await this.dbNow(client));
    const active = await client.appointment.findFirst({
      where: activeConsultationWhere(patientId, doctorProfileId, currentTime),
      select: { id: true },
    });
    if (!active) {
      throw new ConflictException({
        code: 'CONSULTATION_ENDED',
        message:
          'This consultation has ended. Sending new messages and attachments is closed until a new appointment is booked.',
      });
    }
    return active;
  }

  async assertCanMessage(conversationId: string, userId: string) {
    const membership = await this.assertMember(conversationId, userId);
    await this.assertActiveConsultation(
      membership.conversation.patientId,
      membership.conversation.doctorProfileId,
    );
    return membership;
  }

  async recordConsultationEndedInTx(
    tx: Tx,
    input: {
      patientId: string;
      doctorProfileId: string;
      appointmentId: string;
      actorUserId: string;
      reason: 'COMPLETED' | 'CANCELLED';
      now: Date;
    },
  ): Promise<ConsultationChatUpdate | null> {
    const conversation = await tx.conversation.findUnique({
      where: {
        patientId_doctorProfileId: {
          patientId: input.patientId,
          doctorProfileId: input.doctorProfileId,
        },
      },
      select: {
        id: true,
        patientId: true,
        doctorProfile: { select: { userId: true } },
      },
    });
    if (!conversation) return null;

    await tx.$queryRaw`SELECT id FROM Conversation WHERE id = ${conversation.id} FOR UPDATE`;

    const remaining = await tx.appointment.findMany({
      where: activeConsultationWhere(
        input.patientId,
        input.doctorProfileId,
        input.now,
      ),
      select: { id: true, appointmentDate: true, status: true },
      orderBy: [{ appointmentDate: 'asc' }, { id: 'asc' }],
    });
    const access = computeConversationAccess(remaining, input.now.getTime());

    let systemBody: string | null = null;
    if (input.reason === 'COMPLETED') {
      systemBody = access.canSendMessages
        ? 'The doctor completed an appointment. Chat remains open for your other confirmed appointment.'
        : 'The doctor ended this consultation. New messages and audio/video calls are now closed.';
    } else if (!access.canSendMessages) {
      systemBody =
        'This appointment was cancelled. New messages and audio/video calls are closed until a new appointment is booked.';
    }

    let systemMessage: Prisma.MessageGetPayload<{
      select: typeof messageSelect;
    }> | null = null;
    if (systemBody) {
      const clientMessageId =
        `sys_${input.reason.toLowerCase()}_${input.appointmentId}`.slice(0, 64);
      const existing = await tx.message.findUnique({
        where: {
          conversationId_senderId_clientMessageId: {
            conversationId: conversation.id,
            senderId: input.actorUserId,
            clientMessageId,
          },
        },
        select: messageSelect,
      });
      if (!existing) {
        const created = await tx.message.create({
          data: {
            conversationId: conversation.id,
            senderId: input.actorUserId,
            clientMessageId,
            type: MessageType.SYSTEM,
            body: systemBody,
          },
          select: messageSelect,
        });
        await tx.conversation.update({
          where: { id: conversation.id },
          data: { lastMessageAt: created.createdAt },
        });
        systemMessage = created;
      }
    }

    return {
      conversationId: conversation.id,
      recipients: [conversation.patientId, conversation.doctorProfile.userId],
      systemMessage,
      access,
    };
  }

  publishConversationUpdate(update: ConsultationChatUpdate) {
    if (update.systemMessage) {
      this.broker.emitMessage(
        update.conversationId,
        update.recipients,
        update.systemMessage,
      );
    }
    const statusEvent: ConversationStatusEvent = {
      conversationId: update.conversationId,
      ...update.access,
    };
    this.broker.emitConversationStatus(update.recipients, statusEvent);
  }

  publishConversationReopened(input: {
    conversationId: string;
    patientId: string;
    doctorUserId: string;
    appointmentId: string;
    appointmentDate: Date;
    appointmentStatus: AppointmentStatus;
  }) {
    this.broker.emitConversationStatus([input.patientId, input.doctorUserId], {
      conversationId: input.conversationId,
      canSendMessages: true,
      closedReason: null,
      activeAppointmentId: input.appointmentId,
      activeAppointmentDate: input.appointmentDate.toISOString(),
      activeAppointmentStatus: input.appointmentStatus,
    });
  }

  async listConversations(
    userId: string,
    query: ListConversationsQueryDto = {},
  ) {
    const limit = 50;
    const term = query.q?.trim();
    const cursor = query.cursorUpdatedAt
      ? new Date(query.cursorUpdatedAt)
      : undefined;
    const criteria: Prisma.ConversationWhereInput[] = [
      { OR: [{ patientId: userId }, { doctorProfile: { userId } }] },
    ];
    if (term) {
      criteria.push({
        OR: [
          {
            patientId: userId,
            doctorProfile: {
              OR: [
                { user: { fullName: { contains: term } } },
                { hospitalName: { contains: term } },
              ],
            },
          },
          {
            doctorProfile: { userId },
            OR: [
              { patient: { fullName: { contains: term } } },
              { doctorProfile: { specialty: { name: { contains: term } } } },
            ],
          },
          { messages: { some: { body: { contains: term } } } },
        ],
      });
    }
    if (cursor && query.cursorId) {
      criteria.push({
        OR: [
          { updatedAt: { lt: cursor } },
          { updatedAt: cursor, id: { lt: query.cursorId } },
        ],
      });
    } else if (cursor || query.cursorId) {
      throw new BadRequestException(
        'Both conversation cursor fields are required.',
      );
    }
    const page = await this.prisma.conversation.findMany({
      where: {
        id: query.conversationId,
        patientId: query.patientId,
        doctorProfileId: query.doctorProfileId,
        AND: criteria,
      },
      select: conversationSelect,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const rows = page.slice(0, limit);
    const last = rows.at(-1);

    const now = await this.dbNow();
    const activeByPair = new Map<string, ActiveAppointmentSummary[]>();
    if (rows.length) {
      const activeAppointments = await this.prisma.appointment.findMany({
        where: {
          status: {
            in: [AppointmentStatus.CONFIRMED, AppointmentStatus.RESCHEDULED],
          },
          payment: { status: PaymentStatus.COMPLETED },
          appointmentDate: {
            gt: new Date(now.getTime() - CALL_DURATION_WINDOW_MS),
          },
          OR: rows.map((row) => ({
            patientId: row.patientId,
            doctorProfileId: row.doctorProfileId,
          })),
        },
        select: {
          id: true,
          patientId: true,
          doctorProfileId: true,
          appointmentDate: true,
          status: true,
        },
        orderBy: [{ appointmentDate: 'asc' }, { id: 'asc' }],
      });
      for (const item of activeAppointments) {
        const key = `${item.patientId}:${item.doctorProfileId}`;
        const list = activeByPair.get(key) ?? [];
        list.push(item);
        activeByPair.set(key, list);
      }
    }

    const nowMs = now.getTime();
    return {
      nextCursor:
        page.length > limit && last
          ? { updatedAt: last.updatedAt.toISOString(), id: last.id }
          : null,
      data: rows.map(({ messages, ...rest }) => {
        const pairAppointments =
          activeByPair.get(`${rest.patientId}:${rest.doctorProfileId}`) ?? [];
        const access = computeConversationAccess(pairAppointments, nowMs);
        return {
          ...rest,
          ...access,
          lastMessage: messages[0] ?? null,
        };
      }),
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
    const { conversation } = await this.assertMember(conversationId, userId);
    await this.assertActiveConsultation(
      conversation.patientId,
      conversation.doctorProfileId,
    );
    const sanitizedName = dto.fileName.replace(/[^\w.\- ]+/g, '_').trim();
    if (!sanitizedName) {
      throw new BadRequestException('Invalid file name.');
    }
    const attachmentId = randomUUID();
    const { clientUploadId } = dto;
    const data = {
      id: attachmentId,
      conversationId,
      uploaderId: userId,
      clientUploadId,
      objectKey: `conversations/${conversationId}/${attachmentId}`,
      fileName: sanitizedName.slice(0, 200),
      mimeType: dto.mimeType,
      sizeBytes: dto.sizeBytes,
    };
    const attachment = clientUploadId
      ? await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM Conversation WHERE id = ${conversationId} FOR UPDATE`;
          const existing = await tx.messageAttachment.findUnique({
            where: {
              conversationId_uploaderId_clientUploadId: {
                conversationId,
                uploaderId: userId,
                clientUploadId,
              },
            },
            select: uploadAttachmentSelect,
          });
          return (
            existing ??
            tx.messageAttachment.create({
              data,
              select: uploadAttachmentSelect,
            })
          );
        })
      : await this.prisma.messageAttachment.create({
          data,
          select: uploadAttachmentSelect,
        });
    if (
      attachment.fileName !== data.fileName ||
      attachment.mimeType !== data.mimeType ||
      attachment.sizeBytes !== data.sizeBytes
    ) {
      throw new ConflictException(
        'This upload ID belongs to different file metadata.',
      );
    }
    if (
      clientUploadId &&
      attachment.createdAt.getTime() <=
        (await this.dbNow()).getTime() - ATTACHMENT_RETRY_MS
    ) {
      throw new ConflictException({
        code: 'ATTACHMENT_UPLOAD_EXPIRED',
        message: 'This upload expired. Select the file again.',
      });
    }
    const presigned = this.storage.presignUpload(
      attachment.objectKey,
      attachment.mimeType,
    );
    return {
      attachment: {
        id: attachment.id,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      },
      uploaded: Boolean(attachment.uploadedAt),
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
    const { conversation } = await this.assertMember(conversationId, userId);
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
        createdAt: true,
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

    await this.assertActiveConsultation(
      conversation.patientId,
      conversation.doctorProfileId,
    );

    if (
      attachment.createdAt &&
      attachment.createdAt.getTime() <=
        (await this.dbNow()).getTime() - ATTACHMENT_RETRY_MS
    ) {
      throw new ConflictException({
        code: 'ATTACHMENT_UPLOAD_EXPIRED',
        message: 'This upload expired. Select the file again.',
      });
    }
    const inspected = await this.storage.inspectObject(attachment.objectKey);
    if (
      inspected.sizeBytes !== attachment.sizeBytes ||
      inspected.sizeBytes <= 0 ||
      inspected.sizeBytes > MAX_ATTACHMENT_BYTES ||
      !validateAttachmentMagicBytes(attachment.mimeType, inspected.header)
    ) {
      throw new BadRequestException({
        code: 'ATTACHMENT_UPLOAD_INVALID',
        message: 'Uploaded file does not match allowed format or size limits.',
      });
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

  @Cron('50 */5 * * * *', { waitForCompletion: true })
  async cleanupAbandonedAttachments() {
    await withBackgroundJobLease(
      this.prisma,
      'cleanup-chat-attachments',
      600,
      async () => {
        const cutoff = new Date(
          (await this.dbNow()).getTime() - ATTACHMENT_CLEANUP_MS,
        );
        const abandoned = await this.prisma.messageAttachment.findMany({
          where: { messageId: null, createdAt: { lte: cutoff } },
          select: { id: true, objectKey: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 50,
        });
        for (const attachment of abandoned) {
          try {
            await this.storage.deleteObject(attachment.objectKey);
            await this.prisma.messageAttachment.deleteMany({
              where: {
                id: attachment.id,
                messageId: null,
                createdAt: { lte: cutoff },
              },
            });
          } catch {
            this.logger.warn('Abandoned chat attachment cleanup will retry.');
          }
        }
      },
    );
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
        OR: [{ messageId: { not: null } }, { uploaderId: userId }],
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

    const { conversation, recipientId } = await this.assertMember(
      conversationId,
      userId,
    );

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        // Serialize sends before checking retries or consuming attachments.
        await tx.$queryRaw`SELECT id FROM Conversation WHERE id = ${conversationId} FOR UPDATE`;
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
          if (
            existing.body !== trimmedBody ||
            (existing.attachment?.id ?? null) !== (dto.attachmentId ?? null)
          ) {
            throw new ConflictException({
              code: 'MESSAGE_ID_REUSED',
              message:
                'This message ID was already used for different content.',
            });
          }
          return { message: existing, deduplicated: true };
        }

        await this.assertActiveConsultation(
          conversation.patientId,
          conversation.doctorProfileId,
          tx,
        );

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
            throw new BadRequestException({
              code: 'ATTACHMENT_UPLOAD_UNAVAILABLE',
              message:
                'Attachment must be uploaded and confirmed before sending.',
            });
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
          const oldestUpload = new Date(
            (await this.dbNow(tx)).getTime() - ATTACHMENT_RETRY_MS,
          );
          const linked = await tx.messageAttachment.updateMany({
            where: {
              id: dto.attachmentId,
              conversationId,
              uploaderId: userId,
              messageId: null,
              createdAt: { gt: oldestUpload },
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
        const senderName =
          conversation.patientId === userId
            ? conversation.patient?.fullName
            : conversation.doctorProfile.user?.fullName;
        const isImage = Boolean(
          outcome.message.attachment?.mimeType.startsWith('image/'),
        );
        const notificationMessage = trimmedBody
          ? senderName
            ? `${senderName}: ${trimmedBody.slice(0, 120)}`
            : trimmedBody.slice(0, 140)
          : senderName
            ? isImage
              ? `${senderName} sent an image`
              : `${senderName} sent an attachment`
            : isImage
              ? 'Sent an image'
              : 'Sent an attachment';
        await this.notifications
          .createNotification({
            userId: recipientId,
            type: NotificationType.NEW_MESSAGE,
            title: 'New message',
            message: notificationMessage,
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
