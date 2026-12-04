import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AppointmentStatus, MessageType } from '@prisma/client';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { ChatBroker } from './chat.broker';
import { ChatService } from './chat.service';

describe('ChatService', () => {
  const findFirstConv = jest.fn();
  const findUniqueConv = jest.fn();
  const findManyConv = jest.fn();
  const updateConv = jest.fn();
  const findFirstAppointment = jest.fn();
  const findManyAppointment = jest.fn();
  const findManyMsg = jest.fn();
  const findUniqueMsg = jest.fn();
  const findUniqueOrThrowMsg = jest.fn();
  const createMsg = jest.fn();
  const createAtt = jest.fn();
  const findFirstAtt = jest.fn();
  const updateAtt = jest.fn();
  const updateManyAtt = jest.fn();
  const deleteManyAtt = jest.fn();

  const presignUpload = jest.fn();
  const presignDownload = jest.fn();
  const inspectObject = jest.fn();
  const deleteObject = jest.fn();
  const emitMessage = jest.fn();
  const emitConversationStatus = jest.fn();
  const createNotification = jest.fn();

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    appointment: {
      findFirst: findFirstAppointment,
      findMany: findManyAppointment,
    },
    message: {
      findUnique: findUniqueMsg,
      create: createMsg,
      findUniqueOrThrow: findUniqueOrThrowMsg,
    },
    messageAttachment: {
      findFirst: findFirstAtt,
      updateMany: updateManyAtt,
    },
    conversation: {
      findUnique: findUniqueConv,
      update: updateConv,
    },
  };

  const prisma = {
    appointment: {
      findFirst: findFirstAppointment,
      findMany: findManyAppointment,
    },
    conversation: {
      findFirst: findFirstConv,
      findUnique: findUniqueConv,
      findMany: findManyConv,
      upsert: jest.fn(),
    },
    message: { findMany: findManyMsg },
    messageAttachment: {
      create: createAtt,
      findFirst: findFirstAtt,
      update: updateAtt,
      deleteMany: deleteManyAtt,
    },
    $transaction: jest.fn((action: (client: unknown) => Promise<unknown>) =>
      action(tx),
    ),
  };

  const service = new ChatService(
    prisma as unknown as PrismaService,
    {
      presignUpload,
      presignDownload,
      inspectObject,
      deleteObject,
    } as unknown as StorageService,
    { emitMessage, emitConversationStatus } as unknown as ChatBroker,
    { createNotification } as unknown as NotificationsService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (action: (client: unknown) => Promise<unknown>) => action(tx),
    );
    findFirstAppointment.mockResolvedValue({ id: 'app-active-1' });
    findManyAppointment.mockResolvedValue([]);
    createNotification.mockResolvedValue({});
  });

  it('denies non-members with 404 anti-IDOR', async () => {
    findFirstConv.mockResolvedValueOnce(null);
    await expect(
      service.listMessages('outsider', 'conv-1', {}),
    ).rejects.toThrow(NotFoundException);
  });

  it('deduplicates repeated clientMessageId without double emitting', async () => {
    findFirstConv.mockResolvedValueOnce({
      id: 'conv-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      doctorProfile: { userId: 'doc-1' },
    });
    const existing = {
      id: 'msg-1',
      conversationId: 'conv-1',
      senderId: 'patient-1',
      clientMessageId: 'cid-1',
      type: MessageType.TEXT,
      body: 'Hello doctor',
      createdAt: new Date(),
      attachment: null,
    };
    findUniqueMsg.mockResolvedValueOnce(existing);

    const result = await service.sendMessage('patient-1', 'conv-1', {
      clientMessageId: 'cid-1',
      body: 'Hello doctor',
    });

    expect(result).toEqual(existing);
    expect(createMsg).not.toHaveBeenCalled();
    expect(emitMessage).not.toHaveBeenCalled();
  });

  it('persists message before emitting to room and recipient', async () => {
    findFirstConv.mockResolvedValueOnce({
      id: 'conv-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      doctorProfile: { userId: 'doc-1' },
    });
    const now = new Date();
    const saved = {
      id: 'msg-2',
      conversationId: 'conv-1',
      senderId: 'patient-1',
      clientMessageId: 'cid-2',
      type: MessageType.TEXT,
      body: 'How are my labs?',
      createdAt: now,
      attachment: null,
    };
    findUniqueMsg.mockResolvedValueOnce(null);
    createMsg.mockResolvedValueOnce({ id: 'msg-2', createdAt: now });
    findUniqueOrThrowMsg.mockResolvedValueOnce(saved);

    const result = await service.sendMessage('patient-1', 'conv-1', {
      clientMessageId: 'cid-2',
      body: 'How are my labs?',
    });

    expect(result).toEqual(saved);
    expect(emitMessage).toHaveBeenCalledWith('conv-1', 'doc-1', saved);
    expect(createNotification).toHaveBeenCalled();
  });

  it('rejects mismatched magic bytes and deletes untrusted upload on confirm', async () => {
    findFirstConv.mockResolvedValueOnce({
      id: 'conv-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      doctorProfile: { userId: 'doc-1' },
    });
    findFirstAtt.mockResolvedValueOnce({
      id: 'att-1',
      objectKey: 'conversations/conv-1/att-1',
      mimeType: 'image/png',
      fileName: 'scan.png',
      sizeBytes: 1200,
      uploadedAt: null,
    });
    inspectObject.mockResolvedValueOnce({
      sizeBytes: 1200,
      header: Buffer.from('%PDF-1.7'),
    });

    await expect(
      service.confirmAttachment('patient-1', 'conv-1', 'att-1'),
    ).rejects.toThrow(BadRequestException);
    expect(deleteObject).toHaveBeenCalledWith('conversations/conv-1/att-1');
  });

  it('paginates messages with keyset cursor', async () => {
    findFirstConv.mockResolvedValueOnce({
      id: 'conv-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      doctorProfile: { userId: 'doc-1' },
    });
    const t1 = new Date('2026-11-29T10:01:00Z');
    const t2 = new Date('2026-11-29T10:00:00Z');
    findManyMsg.mockResolvedValueOnce([
      { id: 'm2', createdAt: t1 },
      { id: 'm1', createdAt: t2 },
    ]);

    const page = await service.listMessages('patient-1', 'conv-1', {
      limit: 1,
    });

    expect(page.hasMore).toBe(true);
    expect(page.data).toHaveLength(1);
    expect(page.nextCursor).toEqual({
      createdAt: t1.toISOString(),
      id: 'm2',
    });
  });

  it('blocks sending messages and presigning attachments after consultation ends', async () => {
    const member = {
      id: 'conv-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      doctorProfile: { userId: 'doc-1' },
    };
    findFirstConv.mockResolvedValue(member);
    findUniqueMsg.mockResolvedValue(null);
    findFirstAppointment.mockResolvedValue(null);

    await expect(
      service.sendMessage('patient-1', 'conv-1', {
        clientMessageId: 'cid-closed-1',
        body: 'Can I still message?',
      }),
    ).rejects.toThrow(ConflictException);
    expect(createMsg).not.toHaveBeenCalled();

    await expect(
      service.presignAttachment('patient-1', 'conv-1', {
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      }),
    ).rejects.toThrow(ConflictException);
    expect(createAtt).not.toHaveBeenCalled();
  });

  it('keeps reading messages and downloading past attachments available after consultation ends', async () => {
    findFirstConv.mockResolvedValue({
      id: 'conv-1',
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      doctorProfile: { userId: 'doc-1' },
    });
    findFirstAppointment.mockResolvedValue(null);
    findFirstAtt.mockResolvedValueOnce({
      id: 'att-1',
      objectKey: 'conversations/conv-1/att-1',
      fileName: 'rx.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 512,
    });
    presignDownload.mockReturnValueOnce({
      url: 'https://storage.test/rx.pdf',
      expiresInSeconds: 300,
    });

    const download = await service.getAttachmentDownloadUrl(
      'patient-1',
      'conv-1',
      'att-1',
    );
    expect(download.downloadUrl).toBe('https://storage.test/rx.pdf');
  });

  it('enriches listed conversations with active/ended status and ignores elapsed confirmed appointments', async () => {
    const now = new Date();
    const elapsedDate = new Date(now.getTime() - 45 * 60_000);
    findManyConv.mockResolvedValueOnce([
      {
        id: 'conv-open',
        patientId: 'patient-1',
        doctorProfileId: 'doc-prof-1',
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now,
        patient: { id: 'patient-1', fullName: 'Patient One', avatar: null },
        doctorProfile: {
          id: 'doc-prof-1',
          userId: 'doc-1',
          hospitalName: 'Cairo Clinic',
          specialty: { id: 'spec-1', name: 'Cardiology' },
          user: { id: 'doc-1', fullName: 'Dr. One', avatar: null },
        },
        messages: [],
      },
      {
        id: 'conv-closed',
        patientId: 'patient-2',
        doctorProfileId: 'doc-prof-1',
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now,
        patient: { id: 'patient-2', fullName: 'Patient Two', avatar: null },
        doctorProfile: {
          id: 'doc-prof-1',
          userId: 'doc-1',
          hospitalName: 'Cairo Clinic',
          specialty: { id: 'spec-1', name: 'Cardiology' },
          user: { id: 'doc-1', fullName: 'Dr. One', avatar: null },
        },
        messages: [],
      },
    ]);
    findManyAppointment.mockResolvedValueOnce([
      {
        id: 'app-open-1',
        patientId: 'patient-1',
        doctorProfileId: 'doc-prof-1',
        appointmentDate: now,
        status: AppointmentStatus.CONFIRMED,
      },
      {
        id: 'app-elapsed-2',
        patientId: 'patient-2',
        doctorProfileId: 'doc-prof-1',
        appointmentDate: elapsedDate,
        status: AppointmentStatus.CONFIRMED,
      },
    ]);

    const listed = await service.listConversations('doc-1');
    expect(listed.data[0]).toMatchObject({
      id: 'conv-open',
      canSendMessages: true,
      closedReason: null,
      activeAppointmentId: 'app-open-1',
    });
    expect(listed.data[1]).toMatchObject({
      id: 'conv-closed',
      canSendMessages: false,
      closedReason: 'CONSULTATION_ENDED',
      activeAppointmentId: null,
    });

    findUniqueConv.mockResolvedValueOnce({
      id: 'conv-open',
      patientId: 'patient-1',
      doctorProfile: { userId: 'doc-1' },
    });
    findManyAppointment.mockResolvedValueOnce([]);
    findUniqueMsg.mockResolvedValueOnce(null);
    const sysMsg = {
      id: 'msg-sys-1',
      conversationId: 'conv-open',
      senderId: 'doc-1',
      clientMessageId: 'sys_completed_app-open-1',
      type: MessageType.SYSTEM,
      body: 'The doctor ended this consultation. New messages and audio/video calls are now closed.',
      createdAt: now,
      attachment: null,
    };
    createMsg.mockResolvedValueOnce(sysMsg);

    const update = await service.recordConsultationEndedInTx(tx as never, {
      patientId: 'patient-1',
      doctorProfileId: 'doc-prof-1',
      appointmentId: 'app-open-1',
      actorUserId: 'doc-1',
      reason: 'COMPLETED',
      now,
    });
    expect(update?.access.canSendMessages).toBe(false);
    expect(update?.systemMessage?.type).toBe(MessageType.SYSTEM);

    service.publishConversationUpdate(update!);
    expect(emitMessage).toHaveBeenCalledWith(
      'conv-open',
      ['patient-1', 'doc-1'],
      sysMsg,
    );
    expect(emitConversationStatus).toHaveBeenCalledWith(
      ['patient-1', 'doc-1'],
      expect.objectContaining({
        conversationId: 'conv-open',
        canSendMessages: false,
        closedReason: 'CONSULTATION_ENDED',
      }),
    );
  });
});
