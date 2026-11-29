import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { AppointmentsService } from '../appointments/appointments.service';
import { Role } from '../common/enums/role.enum';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from './payments.service';
import { StripeStrategy } from './strategies/stripe.strategy';

const patient = { id: 'patient', role: Role.PATIENT };
const dto = {
  appointmentId: 'appointment',
  paymentMethod: PaymentMethod.VISA_CARD,
} as const;
const payment = {
  id: 'payment',
  appointmentId: dto.appointmentId,
  amount: new Prisma.Decimal('195.25'),
  currency: 'EGP',
  paymentMethod: PaymentMethod.VISA_CARD,
  status: PaymentStatus.PROCESSING,
  createdAt: new Date('2026-11-29T06:00:00Z'),
  completedAt: null,
  refundedAt: null,
  refundAmount: null,
};
const intent = {
  id: 'pi_sandbox',
  livemode: false,
  amount: 19525,
  currency: 'egp',
  status: 'requires_payment_method',
  metadata: { curePaymentId: payment.id },
  client_secret: 'sandbox-demo-secret',
};

describe('PaymentsService', () => {
  const findFirst = jest.fn<
    Promise<typeof payment | null>,
    [Prisma.PaymentFindFirstArgs]
  >();
  const findUniqueOrThrow = jest.fn();
  const findMany = jest.fn();
  const queryRaw = jest.fn();
  const recordRefundInTx = jest.fn();
  const updateMany = jest.fn<
    Promise<Prisma.BatchPayload>,
    [Prisma.PaymentUpdateManyArgs]
  >();
  const transaction = jest.fn();
  const reserveSandboxPayment = jest.fn();
  const recordSandboxCapture = jest.fn();
  const createIntent = jest.fn();
  const readIntent = jest.fn();
  const requestRefund = jest.fn();
  const readRefund = jest.fn();
  const findRefund = jest.fn();
  const makeStripe = () =>
    new StripeStrategy(
      new ConfigService({
        STRIPE_SECRET_KEY: 'sk_test_demo',
        STRIPE_WEBHOOK_SECRET: 'whsec_demo',
        PAYMENTS_STRIPE_SANDBOX: 'true',
      }),
    );
  let service: PaymentsService;

  beforeEach(() => {
    jest.resetAllMocks();
    queryRaw.mockResolvedValue([{ acquired: 1 }]);
    updateMany.mockResolvedValue({ count: 1 });
    transaction.mockImplementation(
      (action: (tx: unknown) => Promise<unknown>) =>
        action({ payment: { updateMany } }),
    );
    findUniqueOrThrow.mockResolvedValue({
      ...payment,
      paymentIntentId: intent.id,
    });
    reserveSandboxPayment.mockResolvedValue({
      ...payment,
      paymentIntentId: null,
    });
    createIntent.mockResolvedValue(intent);
    readIntent.mockResolvedValue(intent);
    const stripe = Object.assign(makeStripe(), {
      createIntent,
      readIntent,
      requestRefund,
      readRefund,
      findRefund,
    });
    service = new PaymentsService(
      {
        payment: { findFirst, findUniqueOrThrow, findMany, updateMany },
        $queryRaw: queryRaw,
        $transaction: transaction,
      } as unknown as PrismaService,
      {
        reserveSandboxPayment,
        recordSandboxCapture,
      } as unknown as AppointmentsService,
      stripe,
      { recordRefundInTx } as never,
    );
  });

  it.each([
    [Role.PATIENT, { patientId: 'actor' }],
    [Role.DOCTOR, { doctorProfile: { userId: 'actor' } }],
    [Role.ADMIN, {}],
  ])(
    'scopes payment details for %s and formats amounts',
    async (role, appointment) => {
      findFirst.mockResolvedValue(payment);
      await expect(
        service.getPaymentByAppointment(
          { id: 'actor', role },
          dto.appointmentId,
        ),
      ).resolves.toEqual({ ...payment, amount: '195.25' });
      const query = findFirst.mock.calls[0][0];
      expect(query.where).toEqual({
        appointmentId: dto.appointmentId,
        appointment,
      });
      expect(query.select).not.toHaveProperty('paymentProviderData');
    },
  );

  it('uses the same 404 for missing and inaccessible payments', async () => {
    findFirst.mockResolvedValue(null);
    await expect(
      service.getPaymentByAppointment(patient, dto.appointmentId),
    ).rejects.toThrow(NotFoundException);
  });

  it('sends the amount and currency from the stored booking quote', async () => {
    const result = await service.initiatePayment(patient, dto);
    expect(result).toEqual({
      ...payment,
      amount: '195.25',
      clientSecret: intent.client_secret,
    });
    expect(createIntent).toHaveBeenCalledWith(payment.id, 19525, 'EGP');
  });

  it('returns a retryable error when the provider is unavailable', async () => {
    createIntent.mockRejectedValueOnce(new Error('Provider unavailable'));
    await expect(service.initiatePayment(patient, dto)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(service.initiatePayment(patient, dto)).resolves.toMatchObject({
      id: payment.id,
    });
  });

  it('resumes the linked intent without creating another', async () => {
    reserveSandboxPayment.mockResolvedValue({
      ...payment,
      paymentIntentId: intent.id,
    });
    await expect(service.initiatePayment(patient, dto)).resolves.toMatchObject({
      id: payment.id,
    });
    expect(readIntent).toHaveBeenCalledWith(intent.id);
    expect(createIntent).not.toHaveBeenCalled();
  });

  it('withholds checkout credentials when provider details differ from the booking', async () => {
    createIntent.mockResolvedValue({ ...intent, amount: 19524 });
    await expect(service.initiatePayment(patient, dto)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(updateMany).not.toHaveBeenCalled();
  });

  function eventPayload(
    type: string,
    object: Record<string, unknown>,
    livemode = false,
  ) {
    const body = JSON.stringify({ type, data: { object }, livemode });
    const stripe = new Stripe('sk_test_demo');
    return {
      body: Buffer.from(body),
      signature: stripe.webhooks.generateTestHeaderString({
        payload: body,
        secret: 'whsec_demo',
      }),
    };
  }

  it('rejects a changed body even if the original body had a valid signature', async () => {
    const { signature } = eventPayload('payment_intent.succeeded', intent);
    await expect(
      service.receiveStripeEvent(Buffer.from('{}'), signature),
    ).rejects.toThrow('Invalid Stripe event signature.');
    expect(recordSandboxCapture).not.toHaveBeenCalled();
  });

  it('passes only a verified, successful payment to the booking transaction', async () => {
    const { body, signature } = eventPayload('payment_intent.succeeded', {
      ...intent,
      status: 'succeeded',
      amount_received: 19525,
    });
    await expect(service.receiveStripeEvent(body, signature)).resolves.toEqual({
      received: true,
    });
    expect(recordSandboxCapture).toHaveBeenCalledWith({
      paymentId: payment.id,
      intentId: intent.id,
      amountReceived: 19525,
      currency: 'EGP',
    });
  });

  it('does not confirm from an event for an unpaid intent', async () => {
    const { body, signature } = eventPayload(
      'payment_intent.processing',
      intent,
    );
    await service.receiveStripeEvent(body, signature);
    expect(recordSandboxCapture).not.toHaveBeenCalled();
  });

  it('rejects a correctly signed live-mode event', async () => {
    const { body, signature } = eventPayload(
      'payment_intent.succeeded',
      intent,
      true,
    );
    await expect(service.receiveStripeEvent(body, signature)).rejects.toThrow(
      'Expected a Stripe sandbox event.',
    );
    expect(recordSandboxCapture).not.toHaveBeenCalled();
  });

  it('marks a refund completed only after the provider confirms the exact refund', async () => {
    const refundAmount = new Prisma.Decimal('136.68');
    findMany.mockResolvedValue([
      {
        ...payment,
        paymentIntentId: intent.id,
        refundAmount,
        refundRequestedAt: new Date(),
      },
    ]);
    requestRefund.mockResolvedValue({
      id: 're_sandbox',
      payment_intent: intent.id,
      amount: 13668,
      currency: 'egp',
      metadata: { curePaymentId: payment.id },
      status: 'succeeded',
    });
    await service.processSandboxRefunds();
    const update = updateMany.mock.calls[0][0];
    expect(update.data).toMatchObject({
      status: PaymentStatus.REFUNDED,
      refundTransactionId: 're_sandbox',
    });
  });

  it('reconciles an old pending refund without issuing a second refund', async () => {
    findMany.mockResolvedValue([
      {
        ...payment,
        paymentIntentId: intent.id,
        refundAmount: payment.amount,
        refundRequestedAt: new Date(0),
      },
    ]);
    findRefund.mockResolvedValue(null);
    await service.processSandboxRefunds();
    expect(findRefund).toHaveBeenCalledWith(intent.id, payment.id);
    expect(requestRefund).not.toHaveBeenCalled();
  });

  it('skips sandbox refunds when distributed lock is held by another replica', async () => {
    queryRaw.mockResolvedValueOnce([{ acquired: 0 }]);
    await service.processSandboxRefunds();
    expect(findMany).not.toHaveBeenCalled();
  });
});
