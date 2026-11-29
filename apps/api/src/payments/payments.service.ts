import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { AppointmentsService } from '../appointments/appointments.service';
import { Role } from '../common/enums/role.enum';
import { PrismaService } from '../prisma/prisma.service';
import { SettlementsService } from '../settlements/settlements.service';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { minorUnits } from './payment-money';
import { StripeStrategy } from './strategies/stripe.strategy';

export type PaymentActor = { id: string; role: Role };

const paymentSelect = {
  id: true,
  appointmentId: true,
  amount: true,
  currency: true,
  paymentMethod: true,
  status: true,
  createdAt: true,
  completedAt: true,
  refundedAt: true,
  refundAmount: true,
} satisfies Prisma.PaymentSelect;

type PaymentDetails = Prisma.PaymentGetPayload<{
  select: typeof paymentSelect;
}>;

function paymentResponse(payment: PaymentDetails) {
  return {
    ...payment,
    amount: payment.amount.toFixed(2),
    refundAmount: payment.refundAmount?.toFixed(2) ?? null,
  };
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentsService,
    private readonly stripe: StripeStrategy,
    @Optional() private readonly settlements?: SettlementsService,
  ) {}

  async getPaymentByAppointment(actor: PaymentActor, appointmentId: string) {
    const appointmentScope =
      actor.role === Role.ADMIN
        ? {}
        : actor.role === Role.PATIENT
          ? { patientId: actor.id }
          : actor.role === Role.DOCTOR
            ? { doctorProfile: { userId: actor.id } }
            : null;
    if (!appointmentScope) throw new ForbiddenException();
    const payment = await this.prisma.payment.findFirst({
      where: { appointmentId, appointment: appointmentScope },
      select: paymentSelect,
    });
    if (!payment) throw new NotFoundException('Payment not found.');
    return paymentResponse(payment);
  }

  async initiatePayment(actor: PaymentActor, dto: CreatePaymentDto) {
    if (actor.role !== Role.PATIENT) throw new ForbiddenException();
    if (dto.paymentMethod !== PaymentMethod.VISA_CARD) {
      throw new BadRequestException('Unsupported payment method.');
    }
    this.stripe.assertConfigured();
    const payment = await this.appointments.reserveSandboxPayment(
      actor.id,
      dto.appointmentId,
    );
    if (
      payment.status !== PaymentStatus.PROCESSING ||
      payment.paymentMethod !== PaymentMethod.VISA_CARD ||
      payment.completedAt
    ) {
      throw new ConflictException('This payment cannot be started.');
    }

    let intent: Awaited<ReturnType<StripeStrategy['readIntent']>>;
    try {
      intent = payment.paymentIntentId
        ? await this.stripe.readIntent(payment.paymentIntentId)
        : await this.stripe.createIntent(
            payment.id,
            minorUnits(payment.amount),
            payment.currency,
          );
    } catch {
      throw new ServiceUnavailableException(
        'Checkout is temporarily unavailable. You can retry this payment.',
      );
    }

    if (
      intent.livemode ||
      intent.metadata.curePaymentId !== payment.id ||
      intent.amount !== minorUnits(payment.amount) ||
      intent.currency !== payment.currency.toLowerCase()
    ) {
      throw new ServiceUnavailableException(
        'Checkout details could not be verified.',
      );
    }

    await this.prisma.payment.updateMany({
      where: { id: payment.id, paymentIntentId: null },
      data: { paymentIntentId: intent.id },
    });

    const current = await this.prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
      select: { ...paymentSelect, paymentIntentId: true },
    });
    const { paymentIntentId, ...details } = current;
    if (paymentIntentId !== intent.id) {
      throw new ConflictException('This payment changed. Try again.');
    }

    return {
      ...paymentResponse(details),
      ...(current.status === PaymentStatus.PROCESSING &&
      [
        'requires_payment_method',
        'requires_confirmation',
        'requires_action',
      ].includes(intent.status) &&
      intent.client_secret
        ? { clientSecret: intent.client_secret }
        : {}),
    };
  }

  async receiveStripeEvent(body?: Buffer, signature?: string) {
    const event = this.stripe.verifyEvent(body, signature);
    if (event.type === 'payment_intent.succeeded') {
      const intent = event.data.object;
      const paymentId = intent.metadata.curePaymentId;
      if (paymentId && intent.status === 'succeeded' && !intent.livemode) {
        await this.appointments.recordSandboxCapture({
          paymentId,
          intentId: intent.id,
          amountReceived: intent.amount_received,
          currency: intent.currency.toUpperCase(),
        });
      }
    }
    return { received: true };
  }

  @Cron('15 * * * * *', { waitForCompletion: true })
  async processSandboxRefunds() {
    const [{ acquired }] = await this.prisma.$queryRaw<
      { acquired: bigint | number | null }[]
    >`SELECT GET_LOCK(CONCAT(DATABASE(), ':cure-sandbox-refunds'), 0) AS acquired`;
    if (Number(acquired) !== 1) return;
    try {
      await this.runSandboxRefundBatch();
    } finally {
      await this.prisma
        .$queryRaw`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':cure-sandbox-refunds'))`;
    }
  }

  private async runSandboxRefundBatch() {
    const pending = await this.prisma.payment.findMany({
      where: {
        paymentMethod: PaymentMethod.VISA_CARD,
        status: PaymentStatus.REFUND_PENDING,
        paymentIntentId: { not: null },
        refundAmount: { not: null },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: 25,
    });
    for (const payment of pending) {
      const {
        id,
        paymentIntentId,
        refundAmount,
        refundRequestedAt,
        refundTransactionId,
      } = payment;
      if (!paymentIntentId || !refundAmount || !refundRequestedAt) continue;
      try {
        // A Stripe idempotency key can expire. Past the retry window, only
        // reconcile a refund that Stripe can still show for this payment.
        const refund = refundTransactionId
          ? await this.stripe.readRefund(refundTransactionId)
          : Date.now() - refundRequestedAt.getTime() < 23 * 60 * 60_000
            ? await this.stripe.requestRefund(
                paymentIntentId,
                id,
                minorUnits(refundAmount),
              )
            : await this.stripe.findRefund(paymentIntentId, id);

        if (!refund) {
          this.logger.warn(
            `Sandbox refund needs reconciliation for payment ${id}.`,
          );
          continue;
        }
        const intentId =
          typeof refund.payment_intent === 'string'
            ? refund.payment_intent
            : refund.payment_intent?.id;
        if (
          intentId !== paymentIntentId ||
          refund.metadata?.curePaymentId !== id ||
          refund.amount !== minorUnits(refundAmount) ||
          refund.currency !== payment.currency.toLowerCase()
        ) {
          this.logger.warn(
            `Sandbox refund details do not match payment ${id}.`,
          );
          continue;
        }
        const nextStatus =
          refund.status === 'succeeded'
            ? PaymentStatus.REFUNDED
            : refund.status === 'failed' || refund.status === 'canceled'
              ? PaymentStatus.REFUND_FAILED
              : PaymentStatus.REFUND_PENDING;
        if (nextStatus === PaymentStatus.REFUNDED) {
          await this.prisma.$transaction(
            async (tx) => {
              const updated = await tx.payment.updateMany({
                where: { id, status: PaymentStatus.REFUND_PENDING },
                data: {
                  refundTransactionId: refund.id,
                  status: PaymentStatus.REFUNDED,
                  refundedAt: new Date(),
                },
              });
              if (updated.count === 1) {
                await this.settlements?.recordRefundInTx(tx, {
                  paymentId: id,
                  refundAmountMinor: minorUnits(refundAmount),
                  occurredAt: new Date(),
                });
              }
            },
            {
              isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
              timeout: 8_000,
            },
          );
        } else {
          await this.prisma.payment.updateMany({
            where: { id, status: PaymentStatus.REFUND_PENDING },
            data: {
              refundTransactionId: refund.id,
              status: nextStatus,
            },
          });
        }
      } catch {
        this.logger.warn(
          `Sandbox refund could not be processed for payment ${id}.`,
        );
      } finally {
        // Move any still-pending row to the back so one repeatedly failing
        // refund cannot prevent later rows from being processed.
        await this.prisma.payment.updateMany({
          where: { id, status: PaymentStatus.REFUND_PENDING },
          data: { updatedAt: new Date() },
        });
      }
    }
  }
}
