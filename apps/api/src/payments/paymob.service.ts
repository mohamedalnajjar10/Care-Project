import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AppointmentStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { SettlementsService } from '../settlements/settlements.service';
import {
  PaymobVerifyDto,
  PaymobVerifyResponseDto,
} from './dto/paymob-checkout.dto';
import { minorUnits } from './payment-money';
import { paymobReconciliationFailures } from './paymob-reconciliation';
import {
  PaymobRejectedException,
  PaymobStrategy,
} from './strategies/paymob.strategy';

const refundReviewReason =
  'Paymob refund submission could not be confirmed. Operator review required.';
const refundReconcileTimeoutMs = 24 * 60 * 60_000;
const staleProcessingGraceMs = 2 * 60_000;
const freshCheckoutSkipMs = 15_000;

const verifyPaymentSelect = {
  id: true,
  appointmentId: true,
  amount: true,
  currency: true,
  status: true,
  paymobOrderId: true,
  transactionId: true,
  appointment: {
    select: {
      status: true,
      expiresAt: true,
    },
  },
} satisfies Prisma.PaymentSelect;

type VerifiablePayment = Prisma.PaymentGetPayload<{
  select: typeof verifyPaymentSelect;
}>;

@Injectable()
export class PaymobService {
  private readonly logger = new Logger(PaymobService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentsService,
    private readonly paymob: PaymobStrategy,
    @Optional() private readonly settlements?: SettlementsService,
  ) {}

  async checkout(patientId: string, appointmentId: string) {
    const { integrationId } = this.paymob.assertConfigured();
    const payment = await this.appointments.reservePaymobPayment(
      patientId,
      appointmentId,
    );
    if (
      payment.status !== PaymentStatus.PROCESSING ||
      payment.paymentMethod !== PaymentMethod.PAYMOB
    ) {
      throw new ConflictException('This payment cannot be started.');
    }
    if (payment.paymobCheckoutUrl) {
      if (
        payment.paymobOrderId &&
        (await this.tryCaptureExistingOrder(
          payment.paymobOrderId,
          payment.id,
          minorUnits(payment.amount),
          payment.currency,
          integrationId,
        ))
      ) {
        const current = await this.prisma.payment.findUnique({
          where: { id: payment.id },
          select: verifyPaymentSelect,
        });
        if (
          current?.status === PaymentStatus.COMPLETED &&
          current.appointment.status === AppointmentStatus.CONFIRMED
        ) {
          throw new ConflictException({
            code: 'ALREADY_PAID',
            message: 'This appointment is already paid and confirmed.',
          });
        }
        if (current?.status === PaymentStatus.REFUND_PENDING) {
          throw new ConflictException({
            code: 'PAYMENT_REFUND_PENDING',
            message: 'This payment was received and a refund is pending.',
          });
        }
        throw new ConflictException({
          code: 'PAYMENT_CHECKOUT_CLOSED',
          message: 'Checkout is closed. Review the current appointment status.',
        });
      }
      return { checkoutUrl: payment.paymobCheckoutUrl };
    }

    const patient = await this.prisma.user.findUnique({
      where: { id: patientId },
      select: { fullName: true, email: true, mobile: true },
    });
    if (!patient?.email || !patient.mobile || !patient.fullName.trim()) {
      throw new ConflictException({
        code: 'PAYMENT_BILLING_DETAILS_REQUIRED',
        message:
          'Add your name, email, and mobile number before starting checkout.',
      });
    }
    const expiresIn = Math.floor(
      (payment.expiresAt.getTime() - Date.now()) / 1000,
    );
    if (expiresIn < 1)
      throw new ConflictException('This booking is no longer payable.');

    const attempt = await this.prisma.payment.updateMany({
      where: {
        id: payment.id,
        status: PaymentStatus.PROCESSING,
        checkoutStartedAt: null,
      },
      data: { checkoutStartedAt: new Date() },
    });
    if (!attempt.count) {
      // Paymob does not document automatic deduplication of intention creation.
      // Do not create a second order while the first one's result is unknown.
      throw new ConflictException({
        code: 'CHECKOUT_IN_PROGRESS',
        message: 'Checkout is being prepared. Check this appointment again.',
      });
    }
    try {
      const checkout = await this.paymob.createCheckout({
        paymentId: payment.id,
        amount: minorUnits(payment.amount),
        expiresIn,
        fullName: patient.fullName,
        email: patient.email,
        mobile: patient.mobile,
      });
      const stored = await this.prisma.payment.updateMany({
        where: {
          id: payment.id,
          OR: [{ paymobOrderId: null }, { paymobOrderId: checkout.orderId }],
        },
        data: {
          paymobOrderId: checkout.orderId,
          paymobCheckoutUrl: checkout.checkoutUrl,
        },
      });
      if (!stored.count)
        throw new ConflictException(
          'A different Paymob order is already linked.',
        );
      return { checkoutUrl: checkout.checkoutUrl };
    } catch (error) {
      if (error instanceof PaymobRejectedException) {
        // Only a definitive intention rejection allows another submission.
        await this.prisma.payment.updateMany({
          where: {
            id: payment.id,
            status: PaymentStatus.PROCESSING,
            paymobOrderId: null,
          },
          data: { checkoutStartedAt: null },
        });
      }
      this.logger.warn({
        event: 'paymob_checkout_unconfirmed',
        paymentId: payment.id,
        definiteReject: error instanceof PaymobRejectedException,
      });
      throw new ServiceUnavailableException(
        'Checkout is temporarily unavailable.',
      );
    }
  }

  private async tryCaptureExistingOrder(
    orderId: string,
    paymentId: string,
    expectedMinor: number,
    expectedCurrency: string,
    integrationId: number,
  ): Promise<boolean> {
    try {
      const tx = await this.paymob.readOrderTransaction(orderId);
      if (
        !tx ||
        tx.integrationId !== integrationId ||
        tx.orderId !== orderId ||
        tx.currency !== expectedCurrency ||
        tx.amount !== expectedMinor ||
        !tx.successful ||
        tx.pending ||
        !tx.isCapture ||
        tx.hasParent
      ) {
        return false;
      }
      await this.appointments.recordPaymobCapture({
        orderId: tx.orderId,
        transactionId: tx.id,
        currency: tx.currency,
        amountReceived: tx.amount,
        ...(tx.merchantOrderId
          ? { verifiedPaymentId: tx.merchantOrderId }
          : {}),
      });
      this.logger.log({
        event: 'paymob_existing_order_reconciled',
        paymentId,
        orderId,
      });
      return true;
    } catch {
      return false;
    }
  }

  async verifyPatientPayment(
    patientId: string,
    input: PaymobVerifyDto,
  ): Promise<PaymobVerifyResponseDto> {
    const { integrationId } = this.paymob.assertConfigured();
    let prefetchedTx:
      | Awaited<ReturnType<PaymobStrategy['readTransaction']>>
      | undefined;

    let payment: VerifiablePayment | null = null;
    if (input.appointmentId) {
      payment = await this.prisma.payment.findFirst({
        where: {
          appointmentId: input.appointmentId,
          paymentMethod: PaymentMethod.PAYMOB,
          appointment: { patientId },
        },
        select: verifyPaymentSelect,
      });
    } else if (input.orderId) {
      payment = await this.prisma.payment.findFirst({
        where: {
          paymobOrderId: input.orderId,
          paymentMethod: PaymentMethod.PAYMOB,
          appointment: { patientId },
        },
        select: verifyPaymentSelect,
      });
    } else if (input.transactionId) {
      payment = await this.prisma.payment.findFirst({
        where: {
          transactionId: input.transactionId,
          paymentMethod: PaymentMethod.PAYMOB,
          appointment: { patientId },
        },
        select: verifyPaymentSelect,
      });
      if (!payment) {
        try {
          prefetchedTx = await this.paymob.readTransaction(input.transactionId);
        } catch {
          return { status: 'pending' };
        }
        payment = await this.prisma.payment.findFirst({
          where: {
            paymentMethod: PaymentMethod.PAYMOB,
            appointment: { patientId },
            OR: [
              { paymobOrderId: prefetchedTx.orderId },
              ...(prefetchedTx.merchantOrderId
                ? [{ id: prefetchedTx.merchantOrderId }]
                : []),
            ],
          },
          select: verifyPaymentSelect,
        });
      }
    } else {
      payment = await this.prisma.payment.findFirst({
        where: {
          paymentMethod: PaymentMethod.PAYMOB,
          status: PaymentStatus.PROCESSING,
          appointment: { patientId },
        },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        select: verifyPaymentSelect,
      });
      if (!payment) {
        payment = await this.prisma.payment.findFirst({
          where: {
            paymentMethod: PaymentMethod.PAYMOB,
            status: PaymentStatus.COMPLETED,
            completedAt: { gte: new Date(Date.now() - 10 * 60_000) },
            appointment: { patientId },
          },
          orderBy: [{ completedAt: 'desc' }],
          select: verifyPaymentSelect,
        });
      }
    }

    if (!payment) return { status: 'not_found' };
    if (payment.status === PaymentStatus.COMPLETED) {
      return { status: 'confirmed', appointmentId: payment.appointmentId };
    }
    if (
      payment.status === PaymentStatus.REFUND_PENDING ||
      payment.status === PaymentStatus.REFUNDED
    ) {
      return { status: 'refund_pending', appointmentId: payment.appointmentId };
    }
    if (payment.status === PaymentStatus.FAILED) {
      return { status: 'failed', appointmentId: payment.appointmentId };
    }

    let tx = prefetchedTx;
    if (!tx) {
      try {
        if (input.transactionId) {
          tx = await this.paymob.readTransaction(input.transactionId);
        } else if (payment.paymobOrderId) {
          tx =
            (await this.paymob.readOrderTransaction(payment.paymobOrderId)) ??
            undefined;
        }
      } catch {
        this.logger.warn({
          event: 'paymob_verify_inquiry_failed',
          paymentId: payment.id,
        });
        return { status: 'pending', appointmentId: payment.appointmentId };
      }
    }

    if (!tx) {
      return { status: 'pending', appointmentId: payment.appointmentId };
    }

    const matchesOrder = payment.paymobOrderId
      ? tx.orderId === payment.paymobOrderId
      : tx.merchantOrderId === payment.id;
    if (
      tx.integrationId !== integrationId ||
      !matchesOrder ||
      tx.currency !== payment.currency ||
      tx.amount !== minorUnits(payment.amount)
    ) {
      return { status: 'not_found' };
    }

    if (tx.pending) {
      return { status: 'pending', appointmentId: payment.appointmentId };
    }
    if (!tx.successful) {
      return { status: 'failed', appointmentId: payment.appointmentId };
    }
    if (!tx.isCapture || tx.hasParent) {
      return { status: 'pending', appointmentId: payment.appointmentId };
    }

    await this.appointments.recordPaymobCapture({
      orderId: tx.orderId,
      transactionId: tx.id,
      currency: tx.currency,
      amountReceived: tx.amount,
      ...(tx.merchantOrderId ? { verifiedPaymentId: tx.merchantOrderId } : {}),
    });

    const refreshed = await this.prisma.payment.findUnique({
      where: { id: payment.id },
      select: { status: true },
    });
    if (refreshed?.status === PaymentStatus.COMPLETED) {
      return { status: 'confirmed', appointmentId: payment.appointmentId };
    }
    if (
      refreshed?.status === PaymentStatus.REFUND_PENDING ||
      refreshed?.status === PaymentStatus.REFUNDED
    ) {
      return { status: 'refund_pending', appointmentId: payment.appointmentId };
    }
    return { status: 'pending', appointmentId: payment.appointmentId };
  }

  async receiveCallback(payload: unknown, signature: unknown) {
    const transaction = this.paymob.verifyCallback(payload, signature);
    if (!transaction) return { received: true };
    const { integrationId } = this.paymob.assertConfigured();
    if (transaction.integrationId !== integrationId) {
      throw new ConflictException('Paymob integration does not match.');
    }
    if (
      transaction.successful &&
      !transaction.pending &&
      transaction.isCapture &&
      !transaction.hasParent
    ) {
      const knownOrder = await this.prisma.payment.findUnique({
        where: { paymobOrderId: transaction.orderId },
        select: { id: true },
      });
      // The merchant reference isn't covered by the callback signature.
      // For an unknown order, obtain the binding from authenticated Paymob inquiry.
      let verifiedPaymentId: string | undefined;
      if (!knownOrder) {
        const verified = await this.paymob.readTransaction(transaction.id);
        if (
          verified.id !== transaction.id ||
          verified.orderId !== transaction.orderId ||
          verified.integrationId !== integrationId ||
          verified.amount !== transaction.amount ||
          verified.currency !== transaction.currency ||
          !verified.successful ||
          verified.pending ||
          !verified.isCapture ||
          verified.hasParent ||
          !verified.merchantOrderId
        ) {
          throw new ServiceUnavailableException(
            'Paymob capture could not be reconciled.',
          );
        }
        verifiedPaymentId = verified.merchantOrderId;
      }
      await this.appointments.recordPaymobCapture({
        orderId: transaction.orderId,
        transactionId: transaction.id,
        currency: transaction.currency,
        amountReceived: transaction.amount,
        ...(verifiedPaymentId ? { verifiedPaymentId } : {}),
      });
    }
    return { received: true };
  }

  @Cron('20 * * * * *', { waitForCompletion: true })
  async reconcilePendingPayments() {
    if (!this.paymob.isConfigured()) return;
    const [{ acquired }] = await this.prisma.$queryRaw<
      { acquired: bigint | number | null }[]
    >`SELECT GET_LOCK(CONCAT(DATABASE(), ':cure-reconcile-paymob-payments'), 0) AS acquired`;
    if (Number(acquired) !== 1) return;
    try {
      await this.runReconcileBatch();
    } finally {
      await this.prisma
        .$queryRaw`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':cure-reconcile-paymob-payments'))`;
    }
  }

  async runReconcileBatch() {
    if (!this.paymob.isConfigured()) return;
    const { integrationId } = this.paymob.assertConfigured();
    const nowMs = Date.now();
    const payments = await this.prisma.payment.findMany({
      where: {
        paymentMethod: PaymentMethod.PAYMOB,
        status: PaymentStatus.PROCESSING,
        paymobOrderId: { not: null },
        createdAt: { lte: new Date(nowMs - freshCheckoutSkipMs) },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: 20,
      select: verifyPaymentSelect,
    });

    for (const payment of payments) {
      if (!payment.paymobOrderId) continue;
      try {
        const tx = await this.paymob.readOrderTransaction(
          payment.paymobOrderId,
        );
        if (
          tx &&
          tx.integrationId === integrationId &&
          tx.orderId === payment.paymobOrderId &&
          tx.currency === payment.currency &&
          tx.amount === minorUnits(payment.amount) &&
          tx.successful &&
          !tx.pending &&
          tx.isCapture &&
          !tx.hasParent
        ) {
          await this.appointments.recordPaymobCapture({
            orderId: tx.orderId,
            transactionId: tx.id,
            currency: tx.currency,
            amountReceived: tx.amount,
            ...(tx.merchantOrderId
              ? { verifiedPaymentId: tx.merchantOrderId }
              : {}),
          });
          this.logger.log({
            event: 'paymob_background_reconciled',
            paymentId: payment.id,
            orderId: tx.orderId,
          });
          continue;
        }

        const terminalAppointment =
          payment.appointment.status === AppointmentStatus.EXPIRED ||
          payment.appointment.status === AppointmentStatus.CANCELLED ||
          (payment.appointment.status === AppointmentStatus.PENDING &&
            payment.appointment.expiresAt !== null &&
            payment.appointment.expiresAt.getTime() <=
              nowMs - staleProcessingGraceMs);

        if (terminalAppointment && (!tx || (!tx.pending && !tx.successful))) {
          await this.prisma.payment.updateMany({
            where: { id: payment.id, status: PaymentStatus.PROCESSING },
            data: {
              status: PaymentStatus.FAILED,
              failureReason: tx
                ? paymobReconciliationFailures.declined
                : paymobReconciliationFailures.expired,
            },
          });
        }
      } catch {
        this.logger.warn({
          event: 'paymob_reconcile_failed',
          paymentId: payment.id,
        });
      } finally {
        await this.prisma.payment.updateMany({
          where: { id: payment.id, status: PaymentStatus.PROCESSING },
          data: { updatedAt: new Date() },
        });
      }
    }
  }

  @Cron('40 * * * * *', { waitForCompletion: true })
  async processRefunds() {
    // Paymob submission is claimed atomically on the payment row.
    await this.runRefundBatch();
  }

  private async completeRefund(
    id: string,
    expectedMinor: number,
    refundTransactionId?: string,
  ) {
    await this.prisma.$transaction(
      async (tx) => {
        const updated = await tx.payment.updateMany({
          where: { id, status: PaymentStatus.REFUND_PENDING },
          data: {
            status: PaymentStatus.REFUNDED,
            failureReason: null,
            refundedAt: new Date(),
            ...(refundTransactionId ? { refundTransactionId } : {}),
          },
        });
        if (updated.count === 1) {
          await this.settlements?.recordRefundInTx(tx, {
            paymentId: id,
            refundAmountMinor: expectedMinor,
            occurredAt: new Date(),
          });
        }
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );
  }

  private async runRefundBatch() {
    const payments = await this.prisma.payment.findMany({
      where: {
        paymentMethod: PaymentMethod.PAYMOB,
        status: PaymentStatus.REFUND_PENDING,
        transactionId: { not: null },
        paymobOrderId: { not: null },
        refundAmount: { not: null },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: 20,
    });

    for (const payment of payments) {
      const {
        id,
        transactionId,
        paymobOrderId,
        refundAmount,
        refundSubmittedAt,
        refundTransactionId,
      } = payment;
      if (!transactionId || !paymobOrderId || !refundAmount) continue;
      const expected = minorUnits(refundAmount);
      try {
        const { integrationId } = this.paymob.assertConfigured();
        if (refundSubmittedAt) {
          if (refundTransactionId) {
            const child =
              await this.paymob.readTransaction(refundTransactionId);
            if (
              child.id === refundTransactionId &&
              child.orderId === paymobOrderId &&
              child.parentId === transactionId &&
              child.integrationId === integrationId &&
              child.currency === payment.currency &&
              child.amount === expected &&
              child.isRefund &&
              !child.pending
            ) {
              if (child.successful) {
                await this.completeRefund(id, expected);
              } else {
                await this.prisma.payment.updateMany({
                  where: { id, status: PaymentStatus.REFUND_PENDING },
                  data: {
                    status: PaymentStatus.REFUND_FAILED,
                    failureReason: null,
                  },
                });
              }
              continue;
            }
          }
          const capture = await this.paymob.readTransaction(transactionId);
          if (
            capture.id === transactionId &&
            capture.orderId === paymobOrderId &&
            capture.integrationId === integrationId &&
            capture.currency === payment.currency &&
            capture.refundedAmount === expected
          ) {
            await this.completeRefund(id, expected);
          }
          continue;
        }

        const claim = await this.prisma.payment.updateMany({
          where: {
            id,
            status: PaymentStatus.REFUND_PENDING,
            refundSubmittedAt: null,
          },
          data: { refundSubmittedAt: new Date() },
        });
        if (!claim.count) continue;
        const refund = await this.paymob.refund(transactionId, expected);
        if (
          refund.orderId !== paymobOrderId ||
          refund.parentId !== transactionId ||
          refund.amount !== expected ||
          refund.currency !== payment.currency ||
          refund.integrationId !== integrationId ||
          !refund.isRefund
        ) {
          this.logger.warn({
            event: 'paymob_refund_needs_reconciliation',
            paymentId: id,
          });
          continue;
        }
        if (!refund.pending && refund.successful) {
          await this.completeRefund(id, expected, refund.id);
        } else {
          await this.prisma.payment.updateMany({
            where: { id, status: PaymentStatus.REFUND_PENDING },
            data: {
              status: refund.pending
                ? PaymentStatus.REFUND_PENDING
                : PaymentStatus.REFUND_FAILED,
              refundTransactionId: refund.id,
            },
          });
        }
      } catch {
        this.logger.warn({
          event: 'paymob_refund_needs_reconciliation',
          paymentId: id,
        });
      } finally {
        if (
          refundSubmittedAt &&
          Date.now() - refundSubmittedAt.getTime() > refundReconcileTimeoutMs &&
          payment.failureReason !== refundReviewReason
        ) {
          const review = await this.prisma.payment.updateMany({
            where: {
              id,
              status: PaymentStatus.REFUND_PENDING,
              failureReason: payment.failureReason,
            },
            data: { failureReason: refundReviewReason },
          });
          if (review.count) {
            this.logger.error({
              event: 'paymob_refund_requires_operator_review',
              paymentId: id,
            });
          }
        }
        await this.prisma.payment.updateMany({
          where: { id, status: PaymentStatus.REFUND_PENDING },
          data: { updatedAt: new Date() },
        });
      }
    }
  }
}
