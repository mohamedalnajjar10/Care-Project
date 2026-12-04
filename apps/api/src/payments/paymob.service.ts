import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { SettlementsService } from '../settlements/settlements.service';
import { minorUnits } from './payment-money';
import {
  PaymobRejectedException,
  PaymobStrategy,
} from './strategies/paymob.strategy';

const refundReconcileTimeoutMs = 24 * 60 * 60_000;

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
    this.paymob.assertConfigured();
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
    if (payment.paymobCheckoutUrl)
      return { checkoutUrl: payment.paymobCheckoutUrl };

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
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          paymobOrderId: checkout.orderId,
          paymobCheckoutUrl: checkout.checkoutUrl,
        },
      });
      return { checkoutUrl: checkout.checkoutUrl };
    } catch (error) {
      if (error instanceof PaymobRejectedException) {
        // Explicit HTTP rejection from /v1/intention/ guarantees no order was created,
        // so release checkoutStartedAt so the patient can retry within the hold window.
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

  async receiveCallback(payload: unknown, signature: unknown) {
    const transaction = this.paymob.verifyCallback(payload, signature);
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
      await this.appointments.recordPaymobCapture({
        orderId: transaction.orderId,
        transactionId: transaction.id,
        currency: transaction.currency,
        amountReceived: transaction.amount,
      });
    }
    return { received: true };
  }

  @Cron('40 * * * * *', { waitForCompletion: true })
  async processRefunds() {
    const [{ acquired }] = await this.prisma.$queryRaw<
      { acquired: bigint | number | null }[]
    >`SELECT GET_LOCK(CONCAT(DATABASE(), ':cure-paymob-refunds'), 0) AS acquired`;
    if (Number(acquired) !== 1) return;
    try {
      await this.runRefundBatch();
    } finally {
      await this.prisma
        .$queryRaw`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':cure-paymob-refunds'))`;
    }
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
                  data: { status: PaymentStatus.REFUND_FAILED },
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
          } else if (
            Date.now() - refundSubmittedAt.getTime() >
            refundReconcileTimeoutMs
          ) {
            await this.prisma.payment.updateMany({
              where: { id, status: PaymentStatus.REFUND_PENDING },
              data: { status: PaymentStatus.REFUND_FAILED },
            });
            this.logger.error({
              event: 'paymob_refund_failed_timeout',
              paymentId: id,
            });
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
        await this.prisma.payment.updateMany({
          where: { id, status: PaymentStatus.REFUND_PENDING },
          data: { updatedAt: new Date() },
        });
      }
    }
  }
}
