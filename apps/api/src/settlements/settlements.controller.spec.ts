import { Test, TestingModule } from '@nestjs/testing';
import { SettlementsController } from './settlements.controller';
import { SettlementsService } from './settlements.service';

describe('SettlementsController', () => {
  let controller: SettlementsController;
  const mockService = {
    getDoctorSettlements: jest.fn(),
    listAdminSettlements: jest.fn(),
    closeMonth: jest.fn(),
    markPaid: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SettlementsController],
      providers: [{ provide: SettlementsService, useValue: mockService }],
    }).compile();

    controller = module.get<SettlementsController>(SettlementsController);
    jest.clearAllMocks();
  });

  it('scopes doctor settlements to the current doctor', async () => {
    mockService.getDoctorSettlements.mockResolvedValue({ data: [], meta: {} });
    await controller.doctorSettlements({ id: 'doc-user' }, { year: 2026 });
    expect(mockService.getDoctorSettlements).toHaveBeenCalledWith('doc-user', {
      year: 2026,
    });
  });

  it('forwards admin close-month and mark-paid calls', async () => {
    mockService.closeMonth.mockResolvedValue({ approvedCount: 2 });
    mockService.markPaid.mockResolvedValue({ id: 'set-1', status: 'PAID' });

    await expect(
      controller.closeMonth({ year: 2026, month: 11 }),
    ).resolves.toEqual({ approvedCount: 2 });
    await expect(
      controller.markPaid('set-1', { payoutReference: 'PAYMOB-REF-1' }),
    ).resolves.toEqual({ id: 'set-1', status: 'PAID' });
  });
});
