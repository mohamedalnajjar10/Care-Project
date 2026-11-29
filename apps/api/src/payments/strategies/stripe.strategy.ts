import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

type StripeClient = InstanceType<typeof Stripe>;
type StripeEvent = ReturnType<StripeClient['webhooks']['constructEvent']>;
type StripeIntent = Awaited<
  ReturnType<StripeClient['paymentIntents']['retrieve']>
>;
type StripeRefund = Omit<
  Awaited<ReturnType<StripeClient['refunds']['retrieve']>>,
  'lastResponse'
>;

@Injectable()
export class StripeStrategy {
  private readonly stripe?: StripeClient;

  constructor(private readonly config: ConfigService) {
    const key = config.get<string>('STRIPE_SECRET_KEY');
    if (key && /^(?:sk|rk)_test_/.test(key)) {
      this.stripe = new Stripe(key, { timeout: 5_000, maxNetworkRetries: 0 });
    }
  }

  assertConfigured(): void {
    this.client();
  }

  private client(): StripeClient {
    if (
      this.config.get('NODE_ENV') === 'production' ||
      !this.stripe ||
      !this.config.get<string>('STRIPE_WEBHOOK_SECRET') ||
      this.config.get<string>('PAYMENTS_STRIPE_SANDBOX') !== 'true'
    ) {
      throw new ServiceUnavailableException('Sandbox checkout is unavailable.');
    }
    return this.stripe;
  }

  createIntent(
    paymentId: string,
    amount: number,
    currency: string,
  ): Promise<StripeIntent> {
    return this.client().paymentIntents.create(
      {
        amount,
        currency: currency.toLowerCase(),
        metadata: { curePaymentId: paymentId },
      },
      { idempotencyKey: `cure-sandbox-intent-${paymentId}` },
    );
  }

  readIntent(intentId: string): Promise<StripeIntent> {
    return this.client().paymentIntents.retrieve(intentId);
  }

  verifyEvent(body?: Buffer, signature?: string): StripeEvent {
    const stripe = this.client();
    if (!body || !signature) {
      throw new BadRequestException('Missing Stripe event signature.');
    }
    let event: StripeEvent;
    try {
      event = stripe.webhooks.constructEvent(
        body,
        signature,
        this.config.getOrThrow<string>('STRIPE_WEBHOOK_SECRET'),
      );
    } catch {
      throw new BadRequestException('Invalid Stripe event signature.');
    }
    if (event.livemode) {
      throw new BadRequestException('Expected a Stripe sandbox event.');
    }
    return event;
  }

  requestRefund(
    intentId: string,
    paymentId: string,
    amount: number,
  ): Promise<StripeRefund> {
    return this.client().refunds.create(
      {
        payment_intent: intentId,
        amount,
        metadata: { curePaymentId: paymentId },
      },
      { idempotencyKey: `cure-sandbox-refund-${paymentId}` },
    );
  }

  readRefund(refundId: string): Promise<StripeRefund> {
    return this.client().refunds.retrieve(refundId);
  }

  async findRefund(
    intentId: string,
    paymentId: string,
  ): Promise<StripeRefund | null> {
    for await (const refund of this.client().refunds.list({
      payment_intent: intentId,
      limit: 100,
    })) {
      if (refund.metadata?.curePaymentId === paymentId) return refund;
    }
    return null;
  }
}
