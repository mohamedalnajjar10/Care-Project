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
  const findUnique = jest.fn();
  const findMany = jest.fn();
  const findFirst = jest.fn();
  const paymentByOrder = jest.fn();
  const recordRefundInTx = jest.fn();
  const createCheckout = jest.fn();
  const verifyCallback = jest.fn();
  const refund = jest.fn();
  const readTransaction = jest.fn();
  const readOrderTransaction = jest.fn();
  const isConfigured = jest.fn(() => true);
  const mockPrisma = {
    payment: { updateMany, findMany, findFirst, findUnique: paymentByOrder },
    user: { findUnique },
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
      isConfigured,
      assertConfigured: () => ({ integrationId: 123 }),
      createCheckout,
      verifyCallback,
      refund,
      readTransaction,
      readOrderTransaction,
    } as unknown as PaymobStrategy,
    { recordRefundInTx } as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    isConfigured.mockReturnValue(true);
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

  it('binds an unknown order only to the merchant reference confirmed by provider inquiry', async () => {
    const callback = {
      id: '50',
      orderId: '20',
      integrationId: 123,
      currency: 'EGP',
      amount: 12550,
      successful: true,
      pending: false,
      isCapture: true,
      hasParent: false,
    };
    verifyCallback.mockReturnValue({
      ...callback,
      merchantOrderId: 'untrusted',
    });
    paymentByOrder.mockResolvedValue(null);
    readTransaction.mockResolvedValue({
      ...callback,
      merchantOrderId: 'verified-payment',
    });
    await service.receiveCallback({}, 'signature');
    expect(recordPaymobCapture).toHaveBeenCalledWith({
      orderId: '20',
      transactionId: '50',
      currency: 'EGP',
      amountReceived: 12550,
      verifiedPaymentId: 'verified-payment',
    });
  });

  it('does not bind an order when inquiry disagrees with the signed callback', async () => {
    const callback = {
      id: '50',
      orderId: '20',
      integrationId: 123,
      currency: 'EGP',
      amount: 12550,
      successful: true,
      pending: false,
      isCapture: true,
      hasParent: false,
    };
    verifyCallback.mockReturnValue(callback);
    paymentByOrder.mockResolvedValue(null);
    readTransaction.mockResolvedValue({
      ...callback,
      orderId: 'different',
      merchantOrderId: 'verified-payment',
    });
    await expect(service.receiveCallback({}, 'signature')).rejects.toThrow(
      'could not be reconciled',
    );
    expect(recordPaymobCapture).not.toHaveBeenCalled();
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
      data: { status: PaymentStatus.REFUND_FAILED, failureReason: null },
    });
  });

  it('flags an unresolved refund for operator review without resubmitting it or declaring failure', async () => {
    findMany.mockResolvedValue([
      {
        id: 'payment',
        transactionId: '50',
        paymobOrderId: '20',
        refundAmount: new Prisma.Decimal('80.00'),
        refundSubmittedAt: new Date(Date.now() - 25 * 60 * 60_000),
        currency: 'EGP',
        failureReason: null,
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
    expect(refund).not.toHaveBeenCalled();
    const writes = updateMany.mock.calls as [Prisma.PaymentUpdateManyArgs][];
    expect(writes[0][0].where).toEqual({
      id: 'payment',
      status: PaymentStatus.REFUND_PENDING,
      failureReason: null,
    });
    expect(writes[0][0].data.failureReason).toContain(
      'Operator review required',
    );
    expect(writes.every(([write]) => write.data.status === undefined)).toBe(
      true,
    );
  });

  it('acknowledges ignored non-transaction callbacks without recording capture', async () => {
    verifyCallback.mockReturnValue(null);
    await expect(service.receiveCallback({}, undefined)).resolves.toEqual({
      received: true,
    });
    expect(recordPaymobCapture).not.toHaveBeenCalled();
  });

  it('verifies a patient payment via Paymob inquiry and confirms capture', async () => {
    findFirst.mockResolvedValue({
      id: 'payment-1',
      appointmentId: 'appt-1',
      amount: new Prisma.Decimal('70.00'),
      currency: 'EGP',
      status: PaymentStatus.PROCESSING,
      paymobOrderId: '668866088',
      transactionId: null,
      appointment: {
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    readTransaction.mockResolvedValue({
      id: '586987170',
      orderId: '668866088',
      merchantOrderId: 'payment-1',
      integrationId: 123,
      currency: 'EGP',
      amount: 7000,
      successful: true,
      pending: false,
      isCapture: true,
      hasParent: false,
      isRefund: false,
    });
    paymentByOrder.mockResolvedValue({ status: PaymentStatus.COMPLETED });

    await expect(
      service.verifyPatientPayment('patient-1', { transactionId: '586987170' }),
    ).resolves.toEqual({ status: 'confirmed', appointmentId: 'appt-1' });
    expect(recordPaymobCapture).toHaveBeenCalledWith({
      orderId: '668866088',
      transactionId: '586987170',
      currency: 'EGP',
      amountReceived: 7000,
      verifiedPaymentId: 'payment-1',
    });
  });

  it('reconciles captured PROCESSING payments and closes stale unpaid ones in background batch', async () => {
    findMany.mockResolvedValue([
      {
        id: 'pay-paid',
        appointmentId: 'appt-paid',
        amount: new Prisma.Decimal('70.00'),
        currency: 'EGP',
        status: PaymentStatus.PROCESSING,
        paymobOrderId: '1001',
        transactionId: null,
        appointment: {
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 60_000),
        },
      },
      {
        id: 'pay-expired',
        appointmentId: 'appt-expired',
        amount: new Prisma.Decimal('45.00'),
        currency: 'EGP',
        status: PaymentStatus.PROCESSING,
        paymobOrderId: '1002',
        transactionId: null,
        appointment: {
          status: 'EXPIRED',
          expiresAt: new Date(Date.now() - 300_000),
        },
      },
    ]);
    readOrderTransaction
      .mockResolvedValueOnce({
        id: '9001',
        orderId: '1001',
        merchantOrderId: 'pay-paid',
        integrationId: 123,
        currency: 'EGP',
        amount: 7000,
        successful: true,
        pending: false,
        isCapture: true,
        hasParent: false,
        isRefund: false,
      })
      .mockResolvedValueOnce(null);

    await service.runReconcileBatch();
    expect(recordPaymobCapture).toHaveBeenCalledTimes(1);
    expect(recordPaymobCapture).toHaveBeenCalledWith({
      orderId: '1001',
      transactionId: '9001',
      currency: 'EGP',
      amountReceived: 7000,
      verifiedPaymentId: 'pay-paid',
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-expired', status: PaymentStatus.PROCESSING },
      data: {
        status: PaymentStatus.FAILED,
        failureReason: 'Checkout expired without payment.',
      },
    });
  });
});
