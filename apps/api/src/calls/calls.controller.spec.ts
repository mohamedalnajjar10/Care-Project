import { Test, TestingModule } from '@nestjs/testing';
import { CallType } from '@prisma/client';
import { CallsController } from './calls.controller';
import { CallsService } from './calls.service';

describe('CallsController', () => {
  let controller: CallsController;
  const mockCalls = {
    getCallStatus: jest.fn(),
    startCall: jest.fn(),
    joinCall: jest.fn(),
    endCall: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CallsController],
      providers: [{ provide: CallsService, useValue: mockCalls }],
    }).compile();
    controller = module.get(CallsController);
    jest.clearAllMocks();
  });

  it('delegates start, join, end, and status calls for authenticated participants', async () => {
    mockCalls.getCallStatus.mockResolvedValue({ eligible: true });
    mockCalls.startCall.mockResolvedValue({ session: { id: 'call-1' } });
    mockCalls.joinCall.mockResolvedValue({ session: { status: 'ACTIVE' } });
    mockCalls.endCall.mockResolvedValue({ status: 'ENDED' });

    await expect(
      controller.getCallStatus({ id: 'u1' }, 'app-1'),
    ).resolves.toEqual({ eligible: true });
    await expect(
      controller.startCall({ id: 'u1' }, 'app-1', { callType: CallType.VIDEO }),
    ).resolves.toEqual({ session: { id: 'call-1' } });
    await expect(controller.joinCall({ id: 'u1' }, 'call-1')).resolves.toEqual({
      session: { status: 'ACTIVE' },
    });
    await expect(controller.endCall({ id: 'u1' }, 'call-1')).resolves.toEqual({
      status: 'ENDED',
    });
  });
});
