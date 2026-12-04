import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { PaymobRejectedException, PaymobStrategy } from './paymob.strategy';

const hmacSecret = 'paymob-test-signing-secret';
const config = {
  NODE_ENV: 'test',
  PAYMENTS_PAYMOB: 'true',
  PAYMOB_SECRET_KEY: 'egy_sk_test_sample',
  PAYMOB_PUBLIC_KEY: 'egy_pk_test_sample',
  PAYMOB_HMAC_SECRET: hmacSecret,
  PAYMOB_API_KEY: 'sample-api-key',
  PAYMOB_INTEGRATION_ID: '6741',
  PAYMOB_WEBHOOK_URL:
    'https://api.example.test/api/v1/payments/webhooks/paymob',
  FRONTEND_URL: 'https://www.example.test',
};
const callback = {
  type: 'TRANSACTION',
  obj: {
    amount_cents: 100,
    created_at: '2020-03-25T18:39:44.719228',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 2556706,
    integration_id: 6741,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 4778239 },
    owner: 4705,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true,
  },
};
const signature = createHmac('sha512', hmacSecret)
  .update(
    [
      '100',
      '2020-03-25T18:39:44.719228',
      'EGP',
      'false',
      'false',
      '2556706',
      '6741',
      'true',
      'false',
      'false',
      'false',
      'true',
      'false',
      '4778239',
      '4705',
      'false',
      '2346',
      'MasterCard',
      'card',
      'true',
    ].join(''),
  )
  .digest('hex');

describe('PaymobStrategy', () => {
  const strategy = new PaymobStrategy(new ConfigService(config));
  afterEach(() => jest.restoreAllMocks());

  it('accepts the Paymob transaction signature and extracts the payment identifiers', () => {
    expect(strategy.verifyCallback(callback, signature)).toMatchObject({
      id: '2556706',
      orderId: '4778239',
      amount: 100,
      currency: 'EGP',
      successful: true,
      isCapture: true,
    });
  });

  it('rejects a transaction whose amount changed after signing', () => {
    expect(() =>
      strategy.verifyCallback(
        {
          ...callback,
          obj: { ...callback.obj, amount_cents: 101 },
        },
        signature,
      ),
    ).toThrow('Invalid Paymob callback signature.');
  });

  it('keeps test keys out of the production payment path', () => {
    const production = new PaymobStrategy(
      new ConfigService({ ...config, NODE_ENV: 'production' }),
    );
    expect(() => production.assertConfigured()).toThrow(
      'Paymob checkout is unavailable.',
    );
  });

  it('creates a checkout link on the documented Paymob host and uses EGP minor units', async () => {
    const fetchCall = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        intention_order_id: 42,
        client_secret: 'sample-checkout-token',
        special_reference: 'payment-id',
      }),
    );
    const result = await strategy.createCheckout({
      paymentId: 'payment-id',
      amount: 12550,
      expiresIn: 600,
      fullName: 'Test Patient',
      mobile: '+201000000000',
      email: 'demo@example.test',
    });
    expect(result).toEqual({
      orderId: '42',
      checkoutUrl:
        'https://eg.checkout.paymob.com/?publicKey=egy_pk_test_sample&clientSecret=sample-checkout-token',
    });
    const [url, init] = fetchCall.mock.calls[0];
    expect(url).toBeInstanceOf(URL);
    expect((url as URL).href).toBe('https://accept.paymob.com/v1/intention/');
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as object) : null;
    expect(body).toMatchObject({
      amount: 12550,
      currency: 'EGP',
      special_reference: 'payment-id',
    });
  });

  it('throws PaymobRejectedException when Paymob returns a non-2xx HTTP status', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('bad request', { status: 400 }));
    await expect(
      strategy.createCheckout({
        paymentId: 'payment-id',
        amount: 12550,
        expiresIn: 600,
        fullName: 'Test Patient',
        mobile: '+201000000000',
        email: 'demo@example.test',
      }),
    ).rejects.toThrow(PaymobRejectedException);
  });
});
