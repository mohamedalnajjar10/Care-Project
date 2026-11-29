import { ConflictException } from '@nestjs/common';
import { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import type { AppointmentsService } from '../appointments/appointments.service';
import type { PrismaService } from '../prisma/prisma.service';
import {
  PaymobRejectedException,
  type PaymobStrategy,
} from './strategies/paymob.strategy';
import { PaymobService } from './paymob.service';

describe('PaymobService', () => {
  const payment = {
    id: 'payment',
    status: PaymentStatus.PROCESSING,
    paymentMethod: PaymentMethod.PAYMOB,
    amount: new Prisma.Decimal('125.50'),
    expiresAt: new Date(Date.now() + 300_000),
  };
  const reservePaymobPayment = jest.fn();
  const recordPaymobCapture = jest.fn();
  const updateMany = jest.fn();
  const update = jest.fn();
  const findUnique = jest.fn();
  const findMany = jest.fn();
  const queryRaw = jest.fn();
  const recordRefundInTx = jest.fn();
  const createCheckout = jest.fn();
  const verifyCallback = jest.fn();
  const refund = jest.fn();
  const readTransaction = jest.fn();
  const mockPrisma = {
    payment: { updateMany, update, findMany },
    user: { findUnique },
    $queryRaw: queryRaw,
    $transaction: jest.fn((action: (tx: unknown) => Promise<unknown>) =>
      action({ payment: { updateMany } }),
    ),
  };
  const service = new PaymobService(
    mockPrisma as unknown as PrismaService,
    {
      reservePaymobPayment,
      recordPaymobCapture,
    } as unknown as AppointmentsService,
    {
      assertConfigured: () => ({ integrationId: 123 }),
      createCheckout,
      verifyCallback,
      refund,
      readTransaction,
    } as unknown as PaymobStrategy,
    { recordRefundInTx } as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    queryRaw.mockResolvedValue([{ acquired: 1 }]);
    updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.$transaction.mockImplementation(
      (action: (tx: unknown) => Promise<unknown>) =>
        action({ payment: { updateMany } }),
    );
    reservePaymobPayment.mockResolvedValue(payment);
    findUnique.mockResolvedValue({
      fullName: 'Test Patient',
      mobile: '+201000000000',
      email: 'demo@example.test',
    });
  });

  it('allows one provider request when two patients requests for the same hold arrive', async () => {
    updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    createCheckout.mockResolvedValue({
      orderId: '123',
      checkoutUrl: 'https://eg.checkout.paymob.com/',
    });
    const results = await Promise.allSettled([
      service.checkout('patient', 'appointment'),
      service.checkout('patient', 'appointment'),
    ]);
    expect(results.map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it('does not call the provider again when a checkout submission remains uncertain', async () => {
    updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    createCheckout.mockRejectedValue(new Error('Unknown outcome'));
    await expect(service.checkout('patient', 'appointment')).rejects.toThrow(
      'temporarily unavailable',
    );
    await expect(service.checkout('patient', 'appointment')).rejects.toThrow(
      ConflictException,
    );
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it('releases checkoutStartedAt when Paymob explicitly rejects intention creation', async () => {
    updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    createCheckout
      .mockRejectedValueOnce(new PaymobRejectedException())
      .mockResolvedValueOnce({
        orderId: '456',
        checkoutUrl: 'https://eg.checkout.paymob.com/',
      });
    await expect(service.checkout('patient', 'appointment')).rejects.toThrow(
      'temporarily unavailable',
    );
    expect(updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        id: payment.id,
        status: PaymentStatus.PROCESSING,
        paymobOrderId: null,
      },
      data: { checkoutStartedAt: null },
    });
    await expect(service.checkout('patient', 'appointment')).resolves.toEqual({
      checkoutUrl: 'https://eg.checkout.paymob.com/',
    });
  });

  it('does not confirm from a pending or unsuccessful provider event', async () => {
    verifyCallback.mockReturnValue({
      integrationId: 123,
      successful: true,
      pending: true,
      isCapture: true,
    });
    await service.receiveCallback({}, 'signature');
    expect(recordPaymobCapture).not.toHaveBeenCalled();
  });

  it('skips refund processing when distributed lock is held by another replica', async () => {
    queryRaw.mockResolvedValueOnce([{ acquired: 0 }]);
    await service.processRefunds();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('reads the provider refund status before marking an unknown outcome as refunded', async () => {
    findMany.mockResolvedValue([
      {
        id: 'payment',
        transactionId: '50',
        paymobOrderId: '20',
        refundAmount: new Prisma.Decimal('80.00'),
        refundSubmittedAt: new Date(),
        currency: 'EGP',
      },
    ]);
    readTransaction.mockResolvedValue({
      id: '50',
      orderId: '20',
      integrationId: 123,
      refundedAmount: 8000,
      currency: 'EGP',
    });
    await service.processRefunds();
    expect(refund).not.toHaveBeenCalled();
    const saved = updateMany.mock.calls[0] as [Prisma.PaymentUpdateManyArgs];
    expect(saved[0].data).toMatchObject({ status: PaymentStatus.REFUNDED });
  });

  it('marks refund as REFUND_FAILED when child refund transaction failed', async () => {
    findMany.mockResolvedValue([
      {
        id: 'payment',
        transactionId: '50',
        paymobOrderId: '20',
        refundTransactionId: '99',
        refundAmount: new Prisma.Decimal('80.00'),
        refundSubmittedAt: new Date(),
        currency: 'EGP',
      },
    ]);
    readTransaction.mockResolvedValue({
      id: '99',
      orderId: '20',
      parentId: '50',
      integrationId: 123,
      amount: 8000,
      currency: 'EGP',
      isRefund: true,
      pending: false,
      successful: false,
    });
    await service.processRefunds();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'payment', status: PaymentStatus.REFUND_PENDING },
      data: { status: PaymentStatus.REFUND_FAILED },
    });
  });

  it('marks refund as REFUND_FAILED after 24h reconciliation timeout', async () => {
    findMany.mockResolvedValue([
      {
        id: 'payment',
        transactionId: '50',
        paymobOrderId: '20',
        refundAmount: new Prisma.Decimal('80.00'),
        refundSubmittedAt: new Date(Date.now() - 25 * 60 * 60_000),
        currency: 'EGP',
      },
    ]);
    readTransaction.mockResolvedValue({
      id: '50',
      orderId: '20',
      integrationId: 123,
      refundedAmount: 0,
      currency: 'EGP',
    });
    await service.processRefunds();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'payment', status: PaymentStatus.REFUND_PENDING },
      data: { status: PaymentStatus.REFUND_FAILED },
    });
  });
});
