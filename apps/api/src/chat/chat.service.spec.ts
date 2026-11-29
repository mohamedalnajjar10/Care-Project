import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MessageType } from '@prisma/client';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { ChatBroker } from './chat.broker';
import { ChatService } from './chat.service';

describe('ChatService', () => {
  const findFirstConv = jest.fn();
  const findManyConv = jest.fn();
  const updateConv = jest.fn();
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
  const createNotification = jest.fn();

  const tx = {
    message: {
      findUnique: findUniqueMsg,
      create: createMsg,
      findUniqueOrThrow: findUniqueOrThrowMsg,
    },
    messageAttachment: {
      findFirst: findFirstAtt,
      updateMany: updateManyAtt,
    },
    conversation: { update: updateConv },
  };

  const prisma = {
    conversation: {
      findFirst: findFirstConv,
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
    { emitMessage } as unknown as ChatBroker,
    { createNotification } as unknown as NotificationsService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (action: (client: unknown) => Promise<unknown>) => action(tx),
    );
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
});
