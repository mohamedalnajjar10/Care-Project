import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

export class PaymobRejectedException extends ServiceUnavailableException {
  constructor() {
    super('Paymob rejected checkout creation.');
  }
}

const apiOrigin = 'https://accept.paymob.com';
const checkoutOrigin = 'https://eg.checkout.paymob.com';

const signedFields = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
] as const;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

type TransactionData = {
  id: string;
  orderId: string;
  amount: number;
  currency: string;
  integrationId: number;
  pending: boolean;
  successful: boolean;
  isCapture: boolean;
  hasParent: boolean;
  refundedAmount?: number;
  parentId?: string;
  isRefund: boolean;
};

function transaction(value: unknown): TransactionData {
  const data = object(value);
  const id = data.id;
  const order = object(data.order);
  const orderId = order.id;
  const amount = data.amount_cents;
  const integrationId = data.integration_id;
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof orderId !== 'number' ||
    !Number.isSafeInteger(orderId) ||
    orderId < 1 ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    typeof integrationId !== 'number' ||
    !Number.isSafeInteger(integrationId) ||
    typeof data.currency !== 'string' ||
    typeof data.pending !== 'boolean' ||
    typeof data.success !== 'boolean' ||
    typeof data.has_parent_transaction !== 'boolean'
  ) {
    throw new BadRequestException('Invalid Paymob transaction.');
  }
  const parent = data.parent_transaction;
  const parentId = typeof parent === 'number' ? parent : object(parent).id;
  const refundedAmount = data.refunded_amount_cents;
  return {
    id: String(id),
    orderId: String(orderId),
    amount,
    currency: data.currency,
    integrationId,
    pending: data.pending,
    successful: data.success && data.error_occured === false,
    isCapture:
      (data.is_standalone_payment === true || data.is_capture === true) &&
      data.is_voided === false &&
      data.is_refunded === false &&
      data.is_auth === false,
    hasParent: data.has_parent_transaction,
    ...(typeof refundedAmount === 'number' &&
    Number.isSafeInteger(refundedAmount)
      ? { refundedAmount }
      : {}),
    ...(typeof parentId === 'number' && Number.isSafeInteger(parentId)
      ? { parentId: String(parentId) }
      : {}),
    isRefund: data.is_refund === true,
  };
}

@Injectable()
export class PaymobStrategy {
  constructor(private readonly config: ConfigService) {}

  assertConfigured() {
    const secret = this.config.get<string>('PAYMOB_SECRET_KEY');
    const publicKey = this.config.get<string>('PAYMOB_PUBLIC_KEY');
    const hmac = this.config.get<string>('PAYMOB_HMAC_SECRET');
    const apiKey = this.config.get<string>('PAYMOB_API_KEY');
    const integrationId = Number(this.config.get('PAYMOB_INTEGRATION_ID'));
    const callback = URL.parse(
      this.config.get<string>('PAYMOB_WEBHOOK_URL', ''),
    );
    const frontend = URL.parse(this.config.get<string>('FRONTEND_URL', ''));
    const production = this.config.get('NODE_ENV') === 'production';
    const keyType = production ? /(?:^|_)sk_?live_/ : /(?:^|_)sk_?test_/;
    if (
      this.config.get('PAYMENTS_PAYMOB') !== 'true' ||
      !secret ||
      !keyType.test(secret) ||
      !publicKey ||
      !hmac ||
      !apiKey ||
      !Number.isSafeInteger(integrationId) ||
      integrationId < 1 ||
      callback?.protocol !== 'https:' ||
      !frontend ||
      (production && frontend.protocol !== 'https:')
    ) {
      throw new ServiceUnavailableException('Paymob checkout is unavailable.');
    }
    return {
      secret,
      publicKey,
      hmac,
      apiKey,
      integrationId,
      callback,
      frontend,
    };
  }

  private async request(path: string, init: RequestInit): Promise<unknown> {
    const baseUrl =
      this.config.get('NODE_ENV') === 'production'
        ? apiOrigin
        : this.config.get<string>('PAYMOB_API_URL') || apiOrigin;
    const response = await fetch(new URL(path, baseUrl), {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      throw new PaymobRejectedException();
    }
    return response.json() as Promise<unknown>;
  }

  async createCheckout(input: {
    paymentId: string;
    amount: number;
    expiresIn: number;
    fullName: string;
    email: string;
    mobile: string;
  }): Promise<{ orderId: string; checkoutUrl: string }> {
    const settings = this.assertConfigured();
    const [firstName, ...lastNames] = input.fullName.trim().split(/\s+/);
    const data = object(
      await this.request('/v1/intention/', {
        method: 'POST',
        headers: {
          authorization: `Token ${settings.secret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          amount: input.amount,
          currency: 'EGP',
          payment_methods: [settings.integrationId],
          special_reference: input.paymentId,
          expiration: input.expiresIn,
          notification_url: settings.callback.href,
          redirection_url: new URL('/appointments', settings.frontend).href,
          billing_data: {
            first_name: firstName,
            last_name: lastNames.join(' ') || firstName,
            phone_number: input.mobile,
            email: input.email,
            country: 'EG',
          },
        }),
      }),
    );
    const orderId = data.intention_order_id;
    if (
      typeof orderId !== 'number' ||
      !Number.isSafeInteger(orderId) ||
      orderId < 1 ||
      typeof data.client_secret !== 'string' ||
      !data.client_secret ||
      data.special_reference !== input.paymentId
    ) {
      throw new ServiceUnavailableException(
        'Paymob checkout could not be verified.',
      );
    }
    const checkout = new URL(checkoutOrigin);
    checkout.searchParams.set('publicKey', settings.publicKey);
    checkout.searchParams.set('clientSecret', data.client_secret);
    return { orderId: String(orderId), checkoutUrl: checkout.href };
  }

  verifyCallback(payload: unknown, signature: unknown): TransactionData {
    const settings = this.assertConfigured();
    const outer = object(payload);
    const data = object(outer.obj);
    if (
      outer.type !== 'TRANSACTION' ||
      typeof signature !== 'string' ||
      !/^[a-f0-9]{128}$/i.test(signature)
    ) {
      throw new BadRequestException('Invalid Paymob callback signature.');
    }

    const fields = signedFields.map((name) => {
      const [base, leaf] = name.split('.');
      const value = leaf ? object(data[base])[leaf] : data[base];
      if (value === null) return '';
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      )
        return String(value);
      throw new BadRequestException('Invalid Paymob callback payload.');
    });
    const expected = createHmac('sha512', settings.hmac)
      .update(fields.join(''))
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
      throw new BadRequestException('Invalid Paymob callback signature.');
    }
    return transaction(data);
  }

  async refund(id: string, amount: number): Promise<TransactionData> {
    const { secret } = this.assertConfigured();
    const result = await this.request('/api/acceptance/void_refund/refund', {
      method: 'POST',
      headers: {
        authorization: `Token ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        transaction_id: id,
        amount_cents: String(amount),
      }),
    });
    return transaction(result);
  }

  async readTransaction(id: string): Promise<TransactionData> {
    const { apiKey } = this.assertConfigured();
    const auth = object(
      await this.request('/api/auth/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ api_key: apiKey }),
      }),
    );
    if (typeof auth.token !== 'string' || !auth.token) {
      throw new ServiceUnavailableException('Paymob inquiry is unavailable.');
    }
    const result = await this.request(
      `/api/acceptance/transactions/${encodeURIComponent(id)}`,
      {
        headers: { authorization: `Bearer ${auth.token}` },
      },
    );
    return transaction(result);
  }
}
