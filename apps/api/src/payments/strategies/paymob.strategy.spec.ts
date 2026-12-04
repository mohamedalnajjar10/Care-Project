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

  it('ignores non-transaction Paymob webhook events like TOKEN cleanly', () => {
    expect(
      strategy.verifyCallback(
        { type: 'TOKEN', obj: { id: 1, token: 'tok' } },
        undefined,
      ),
    ).toBeNull();
  });

  it('accepts Intention-style transaction envelopes with body hmac', () => {
    expect(
      strategy.verifyCallback(
        {
          type: 'TRANSACTION',
          transaction: callback.obj,
          hmac: signature,
        },
        undefined,
      ),
    ).toMatchObject({
      id: '2556706',
      orderId: '4778239',
      successful: true,
      isCapture: true,
    });
  });

  it('reads an order transaction via Paymob inquiry and returns null on 404', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ token: 'bearer-token' }))
      .mockResolvedValueOnce(
        Response.json({
          ...callback.obj,
          order: {
            id: 4778239,
            merchant_order_id: 'ba2838c7-6f25-4714-85dc-fa1fffffc9ad',
          },
        }),
      );
    await expect(
      strategy.readOrderTransaction('4778239'),
    ).resolves.toMatchObject({
      id: '2556706',
      orderId: '4778239',
      merchantOrderId: 'ba2838c7-6f25-4714-85dc-fa1fffffc9ad',
      successful: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ token: 'bearer-token' }))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }));
    await expect(strategy.readOrderTransaction('999999')).resolves.toBeNull();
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

  it('uses sandbox credentials and the official Paymob origin on staging', async () => {
    const staging = new PaymobStrategy(
      new ConfigService({
        ...config,
        NODE_ENV: 'production',
        CURE_DEPLOYMENT_ENV: 'staging',
        PAYMOB_API_URL: 'http://127.0.0.1:3333',
      }),
    );
    const fetchCall = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        intention_order_id: 42,
        client_secret: 'mock-checkout-token',
        special_reference: 'staging-payment',
      }),
    );
    await expect(
      staging.createCheckout({
        paymentId: 'staging-payment',
        appointmentId: 'booking-fixture',
        amount: 100,
        expiresIn: 600,
        fullName: 'Test Patient',
        mobile: '+201000000000',
        email: 'demo@example.test',
      }),
    ).resolves.toMatchObject({ orderId: '42' });
    const [url, init] = fetchCall.mock.calls[0];
    expect(url).toBeInstanceOf(URL);
    expect((url as URL).href).toBe('https://accept.paymob.com/v1/intention/');
    expect(new Headers(init?.headers).get('authorization')).toBe(
      `Token ${config.PAYMOB_SECRET_KEY}`,
    );
    expect(staging.verifyCallback(callback, signature)).toMatchObject({
      successful: true,
    });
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
      appointmentId: 'booking-fixture',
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
      redirection_url: new URL(
        '/appointments?appointmentId=booking-fixture',
        config.FRONTEND_URL,
      ).href,
    });
  });

  it('throws PaymobRejectedException for a definitive intention rejection', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('bad request', { status: 400 }));
    await expect(
      strategy.createCheckout({
        paymentId: 'payment-id',
        appointmentId: 'booking-fixture',
        amount: 12550,
        expiresIn: 600,
        fullName: 'Test Patient',
        mobile: '+201000000000',
        email: 'demo@example.test',
      }),
    ).rejects.toThrow(PaymobRejectedException);
  });
  it.each([429, 500, 502, 503])(
    'keeps uncertain HTTP %s outcomes distinct from definitive rejections',
    async (status) => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(null, { status }));
      await expect(
        strategy.createCheckout({
          paymentId: 'payment-id',
          appointmentId: 'booking-fixture',
          amount: 12550,
          expiresIn: 600,
          fullName: 'Test Patient',
          mobile: '+201000000000',
          email: 'demo@example.test',
        }),
      ).rejects.toThrow('Paymob did not confirm the request');
    },
  );
});
