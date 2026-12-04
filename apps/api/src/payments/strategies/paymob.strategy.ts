import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readPaymobSettings } from '../paymob-configuration';

export class PaymobRejectedException extends ServiceUnavailableException {
  constructor() {
    super('Paymob rejected checkout creation.');
  }
}

const apiOrigin = 'https://accept.paymob.com';
const checkoutOrigin = 'https://eg.checkout.paymob.com';
const ignorableWebhookTypes = new Set(['TOKEN', 'DELIVERY_STATUS']);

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
  merchantOrderId?: string;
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

function transaction(value: unknown, fromInquiry = false): TransactionData {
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
    ...(fromInquiry &&
    typeof order.merchant_order_id === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
      order.merchant_order_id,
    )
      ? { merchantOrderId: order.merchant_order_id }
      : {}),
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
  private readonly logger = new Logger(PaymobStrategy.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    if (this.config.get('PAYMENTS_PAYMOB') !== 'true') return false;
    try {
      readPaymobSettings((key) => this.config.get<unknown>(key));
      return true;
    } catch {
      return false;
    }
  }

  assertConfigured() {
    if (this.config.get('PAYMENTS_PAYMOB') !== 'true') {
      throw new ServiceUnavailableException('Paymob checkout is unavailable.');
    }
    try {
      return readPaymobSettings((key) => this.config.get<unknown>(key));
    } catch {
      throw new ServiceUnavailableException('Paymob checkout is unavailable.');
    }
  }

  private apiBaseUrl(): string {
    return this.config.get('NODE_ENV') === 'production'
      ? apiOrigin
      : this.config.get<string>('PAYMOB_API_URL') || apiOrigin;
  }

  private async request(path: string, init: RequestInit): Promise<unknown> {
    const response = await fetch(new URL(path, this.apiBaseUrl()), {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      if (
        path === '/v1/intention/' &&
        [400, 401, 403, 422].includes(response.status)
      ) {
        throw new PaymobRejectedException();
      }
      throw new ServiceUnavailableException(
        'Paymob did not confirm the request.',
      );
    }
    return response.json() as Promise<unknown>;
  }

  private async authenticate(): Promise<string> {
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
    return auth.token;
  }

  async createCheckout(input: {
    paymentId: string;
    appointmentId: string;
    amount: number;
    expiresIn: number;
    fullName: string;
    email: string;
    mobile: string;
  }): Promise<{ orderId: string; checkoutUrl: string }> {
    const settings = this.assertConfigured();
    const redirect = new URL('/appointments', settings.frontend);
    redirect.searchParams.set('appointmentId', input.appointmentId);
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
          redirection_url: redirect.href,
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

  verifyCallback(payload: unknown, signature: unknown): TransactionData | null {
    const settings = this.assertConfigured();
    const outer = object(payload);
    if (
      typeof outer.type === 'string' &&
      ignorableWebhookTypes.has(outer.type)
    ) {
      this.logger.log({
        event: 'paymob_webhook_ignored',
        type: outer.type,
      });
      return null;
    }

    const rawHmac =
      typeof signature === 'string' && signature.trim()
        ? signature.trim()
        : typeof outer.hmac === 'string' && outer.hmac.trim()
          ? outer.hmac.trim()
          : undefined;
    const data =
      outer.obj && typeof outer.obj === 'object' && !Array.isArray(outer.obj)
        ? object(outer.obj)
        : object(outer.transaction);

    if (
      outer.type !== 'TRANSACTION' ||
      !rawHmac ||
      !/^[a-f0-9]{128}$/i.test(rawHmac) ||
      !Object.keys(data).length
    ) {
      this.logger.warn({
        event: 'paymob_webhook_rejected',
        reason: 'envelope_or_signature_format',
        type: typeof outer.type === 'string' ? outer.type : null,
        hasQueryHmac: typeof signature === 'string' && signature.length > 0,
        hasBodyHmac: typeof outer.hmac === 'string' && outer.hmac.length > 0,
        hasObj: Boolean(outer.obj),
        hasTransaction: Boolean(outer.transaction),
      });
      throw new BadRequestException('Invalid Paymob callback signature.');
    }

    const fields = signedFields.map((name) => {
      const [base, leaf] = name.split('.');
      const value = leaf ? object(data[base])[leaf] : data[base];
      if (value === null || value === undefined) return '';
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      )
        return String(value);
      this.logger.warn({
        event: 'paymob_webhook_rejected',
        reason: 'unexpected_signed_field_type',
        field: name,
      });
      throw new BadRequestException('Invalid Paymob callback payload.');
    });
    const expected = createHmac('sha512', settings.hmac)
      .update(fields.join(''))
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(rawHmac, 'hex'))) {
      this.logger.warn({
        event: 'paymob_webhook_rejected',
        reason: 'hmac_mismatch',
      });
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
    const token = await this.authenticate();
    const result = await this.request(
      `/api/acceptance/transactions/${encodeURIComponent(id)}`,
      {
        headers: { authorization: `Bearer ${token}` },
      },
    );
    return transaction(result, true);
  }

  async readOrderTransaction(orderId: string): Promise<TransactionData | null> {
    const numericOrderId = Number(orderId);
    if (!Number.isSafeInteger(numericOrderId) || numericOrderId < 1) {
      return null;
    }
    const token = await this.authenticate();
    const response = await fetch(
      new URL('/api/ecommerce/orders/transaction_inquiry', this.apiBaseUrl()),
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ order_id: numericOrderId }),
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new ServiceUnavailableException('Paymob inquiry is unavailable.');
    }
    const payload = (await response.json()) as unknown;
    return transaction(payload, true);
  }
}
