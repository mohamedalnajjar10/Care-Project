import { ConflictException, NotFoundException } from '@nestjs/common';
import { SettlementEntryType, SettlementStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  calculatePlatformFeeMinor,
  settlementPeriod,
  SettlementsService,
} from './settlements.service';

describe('SettlementsService', () => {
  const upsert = jest.fn();
  const update = jest.fn();
  const updateMany = jest.fn();
  const findUnique = jest.fn();
  const findUniqueOrThrow = jest.fn();
  const findMany = jest.fn();
  const count = jest.fn();
  const createEntry = jest.fn();
  const findEntry = jest.fn();
  const findDoctorProfile = jest.fn();
  const queryRaw = jest.fn();

  const tx = {
    doctorSettlement: { upsert, update },
    settlementLedgerEntry: {
      findUnique: findEntry,
      create: createEntry,
    },
    $queryRaw: queryRaw,
  };

  const prisma = {
    doctorProfile: { findUnique: findDoctorProfile },
    doctorSettlement: {
      findMany,
      count,
      updateMany,
      findUnique,
      findUniqueOrThrow,
    },
    $transaction: jest.fn((action: (client: unknown) => Promise<unknown>) =>
      action({
        ...tx,
        doctorSettlement: {
          ...tx.doctorSettlement,
          findUnique,
          updateMany,
          findUniqueOrThrow,
        },
      }),
    ),
  };

  const service = new SettlementsService(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (action: (client: unknown) => Promise<unknown>) =>
        action({
          ...tx,
          doctorSettlement: {
            ...tx.doctorSettlement,
            findUnique,
            updateMany,
            findUniqueOrThrow,
          },
        }),
    );
  });

  it('computes 3% fee in integer minor units and resolves Africa/Cairo period', () => {
    expect(calculatePlatformFeeMinor(20000)).toBe(600);
    expect(calculatePlatformFeeMinor(6000)).toBe(180);
    expect(calculatePlatformFeeMinor(3333)).toBe(100);
    expect(
      settlementPeriod(new Date('2026-11-30T22:30:00.000Z'), 'Africa/Cairo'),
    ).toEqual({ year: 2026, month: 12 });
  });

  it('records capture ledger entry and updates 3% settlement totals atomically', async () => {
    findEntry.mockResolvedValueOnce(null);
    upsert.mockResolvedValueOnce({
      id: 'set-1',
      status: SettlementStatus.DRAFT,
    });
    queryRaw.mockResolvedValueOnce([
      {
        id: 'set-1',
        status: SettlementStatus.DRAFT,
        grossMinor: 0,
        refundedMinor: 0,
        retainedMinor: 0,
        platformFeeMinor: 0,
        netPayoutMinor: 0,
      },
    ]);
    createEntry.mockResolvedValueOnce({ id: 'entry-1' });

    await service.recordCaptureInTx(tx as never, {
      paymentId: 'pay-1',
      appointmentId: 'app-1',
      doctorProfileId: 'doc-1',
      clinicTimezone: 'Africa/Cairo',
      currency: 'EGP',
      amountMinor: 20000,
      occurredAt: new Date('2026-11-15T10:00:00Z'),
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 'set-1' },
      data: {
        grossMinor: 20000,
        retainedMinor: 20000,
        platformFeeMinor: 600,
        netPayoutMinor: 19400,
      },
    });
    expect(createEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entryType: SettlementEntryType.CAPTURE,
          grossDeltaMinor: 20000,
          refundDeltaMinor: 0,
          retainedDeltaMinor: 20000,
          feeDeltaMinor: 600,
          netDeltaMinor: 19400,
        }) as unknown,
      }),
    );
  });

  it('recomputes 3% fee on retained amount after a 70% refund', async () => {
    findEntry.mockResolvedValueOnce(null).mockResolvedValueOnce({
      settlementId: 'set-1',
      doctorProfileId: 'doc-1',
      appointmentId: 'app-1',
      currency: 'EGP',
      settlement: {
        id: 'set-1',
        status: SettlementStatus.DRAFT,
        doctorProfile: { clinicTimezone: 'Africa/Cairo' },
      },
    });
    queryRaw.mockResolvedValueOnce([
      {
        id: 'set-1',
        status: SettlementStatus.DRAFT,
        grossMinor: 20000,
        refundedMinor: 0,
        retainedMinor: 20000,
        platformFeeMinor: 600,
        netPayoutMinor: 19400,
      },
    ]);
    createEntry.mockResolvedValueOnce({ id: 'entry-2' });

    await service.recordRefundInTx(tx as never, {
      paymentId: 'pay-1',
      refundAmountMinor: 14000,
      occurredAt: new Date('2026-11-16T10:00:00Z'),
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 'set-1' },
      data: {
        refundedMinor: 14000,
        retainedMinor: 6000,
        platformFeeMinor: 180,
        netPayoutMinor: 5820,
      },
    });
    expect(createEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entryType: SettlementEntryType.REFUND,
          grossDeltaMinor: 0,
          refundDeltaMinor: 14000,
          retainedDeltaMinor: -14000,
          feeDeltaMinor: -420,
          netDeltaMinor: -13580,
        }) as unknown,
      }),
    );
  });

  it('skips refund ledger when payment never had a capture entry', async () => {
    findEntry.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await expect(
      service.recordRefundInTx(tx as never, {
        paymentId: 'late-expired-pay',
        refundAmountMinor: 10000,
        occurredAt: new Date(),
      }),
    ).resolves.toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects marking a draft settlement as paid before month close', async () => {
    findUnique.mockResolvedValueOnce({
      id: 'set-1',
      status: SettlementStatus.DRAFT,
    });
    await expect(service.markPaid('set-1', 'PAYMOB-TX-1')).rejects.toThrow(
      ConflictException,
    );
  });

  it('throws NotFoundException when doctor profile is missing', async () => {
    findDoctorProfile.mockResolvedValueOnce(null);
    await expect(service.getDoctorSettlements('user-1', {})).rejects.toThrow(
      NotFoundException,
    );
  });
});
