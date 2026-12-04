import { Test, TestingModule } from '@nestjs/testing';
import { StorageService } from '../storage/storage.service';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

describe('ChatController', () => {
  let controller: ChatController;
  const mockChat = {
    listConversations: jest.fn(),
    listMessages: jest.fn(),
    sendMessage: jest.fn(),
    presignAttachment: jest.fn(),
    confirmAttachment: jest.fn(),
    getAttachmentDownloadUrl: jest.fn(),
  };
  const mockStorage = {
    verifyLocalToken: jest.fn(),
    writeLocalObject: jest.fn(),
    readLocalObject: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ChatController],
      providers: [
        { provide: ChatService, useValue: mockChat },
        { provide: StorageService, useValue: mockStorage },
      ],
    }).compile();
    controller = module.get(ChatController);
    jest.clearAllMocks();
  });

  it('delegates conversation listing, messaging, and attachment presign', async () => {
    mockChat.listConversations.mockResolvedValue({ data: [] });
    mockChat.sendMessage.mockResolvedValue({ id: 'm1' });
    mockChat.presignAttachment.mockResolvedValue({ uploadUrl: 'https://put' });

    await expect(
      controller.listConversations({ id: 'u1' }, {}),
    ).resolves.toEqual({
      data: [],
    });
    await expect(
      controller.sendMessage({ id: 'u1' }, 'c1', {
        clientMessageId: 'cid1',
        body: 'hi',
      }),
    ).resolves.toEqual({ id: 'm1' });
    await expect(
      controller.presignAttachment({ id: 'u1' }, 'c1', {
        fileName: 'lab.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 100,
      }),
    ).resolves.toEqual({ uploadUrl: 'https://put' });
  });
});
