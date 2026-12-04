import { validateConfiguration } from './configuration';

describe('production configuration', () => {
  const environment = {
    NODE_ENV: 'production',
    REDIS_URL: 'rediss://redis.example.test',
    DATABASE_URL: 'mysql://example.test/cure',
    FRONTEND_URL: 'https://example.test',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    CURE_RATE_CLIENT_IP_SECRET: 'c'.repeat(40),
    SMS_PROVIDER: 'http',
    SMS_API_URL: 'https://sms.example.test/send',
    SMS_API_KEY: 'live-sms-key',
  };
  const sandbox = {
    PAYMENTS_PAYMOB: 'true',
    PAYMOB_SECRET_KEY: 'egy_sk_test_fixture',
    PAYMOB_PUBLIC_KEY: 'egy_pk_test_fixture',
    PAYMOB_HMAC_SECRET: 'fixture-signing-key',
    PAYMOB_API_KEY: 'fixture-account-key',
    PAYMOB_INTEGRATION_ID: '74',
    PAYMOB_WEBHOOK_URL:
      'https://api.example.test/api/v1/payments/webhooks/paymob',
  };

  it('accepts the required production settings', () => {
    expect(validateConfiguration(environment)).toBe(environment);
  });

  it('rejects reused JWT secrets', () => {
    expect(() =>
      validateConfiguration({
        ...environment,
        JWT_REFRESH_SECRET: environment.JWT_ACCESS_SECRET,
      }),
    ).toThrow('separate secrets');
  });

  it('requires an HTTPS frontend in production', () => {
    expect(() =>
      validateConfiguration({
        ...environment,
        FRONTEND_URL: 'http://example.test',
      }),
    ).toThrow('FRONTEND_URL');
  });

  it('rejects stub SMS in production', () => {
    expect(() =>
      validateConfiguration({
        ...environment,
        SMS_PROVIDER: 'stub',
      }),
    ).toThrow('SMS_PROVIDER');
  });

  it('requires live Paymob settings when PAYMENTS_PAYMOB=true in production', () => {
    expect(() =>
      validateConfiguration({
        ...environment,
        PAYMENTS_PAYMOB: 'true',
        PAYMOB_SECRET_KEY: 'egy_sk_test_123',
      }),
    ).toThrow('PAYMOB_SECRET_KEY');
  });

  it('accepts sandbox Paymob on staging with the production runtime', () => {
    const staging = {
      ...environment,
      ...sandbox,
      CURE_DEPLOYMENT_ENV: 'staging',
    };
    expect(validateConfiguration(staging)).toBe(staging);
    expect(() =>
      validateConfiguration({ ...staging, SMS_PROVIDER: 'stub' }),
    ).toThrow('SMS_PROVIDER');
  });

  it.each([
    ['PAYMOB_SECRET_KEY', 'egy_sklive_fixture'],
    ['PAYMOB_PUBLIC_KEY', 'egy_pklive_fixture'],
  ])('rejects a live %s on staging', (key, value) => {
    expect(() =>
      validateConfiguration({
        ...environment,
        ...sandbox,
        CURE_DEPLOYMENT_ENV: 'staging',
        [key]: value,
      }),
    ).toThrow(key);
  });

  it('keeps explicit production on live keys and rejects mislabelled deployments', () => {
    const production = {
      ...environment,
      ...sandbox,
      CURE_DEPLOYMENT_ENV: 'production',
      PAYMOB_SECRET_KEY: 'egy_sklive_fixture',
      PAYMOB_PUBLIC_KEY: 'egy_pklive_fixture',
    };
    expect(validateConfiguration(production)).toBe(production);
    expect(() =>
      validateConfiguration({ ...production, NODE_ENV: 'development' }),
    ).toThrow('requires NODE_ENV=production');
    expect(() =>
      validateConfiguration({ ...production, CURE_DEPLOYMENT_ENV: 'stagin' }),
    ).toThrow('CURE_DEPLOYMENT_ENV');
  });

  it('validates booking limits outside production too', () => {
    expect(() =>
      validateConfiguration({
        NODE_ENV: 'development',
        BOOKING_PENDING_CAP: '0',
      }),
    ).toThrow('BOOKING_PENDING_CAP');
  });

  it('rejects malformed CALLS_ICE_SERVERS_JSON and incomplete TURN config', () => {
    expect(() =>
      validateConfiguration({
        NODE_ENV: 'development',
        CALLS_ICE_SERVERS_JSON: '{bad-json',
      }),
    ).toThrow('CALLS_ICE_SERVERS_JSON');

    expect(() =>
      validateConfiguration({
        NODE_ENV: 'development',
        CALLS_ICE_SERVERS_JSON: JSON.stringify([
          { urls: 'https://invalid.example' },
        ]),
      }),
    ).toThrow('Invalid ICE server URL');

    expect(() =>
      validateConfiguration({
        NODE_ENV: 'development',
        CALLS_TURN_URLS: 'turn:turn.example.test:3478?transport=udp',
      }),
    ).toThrow('CALLS_TURN_URLS and CALLS_TURN_SECRET');

    expect(() =>
      validateConfiguration({
        ...environment,
        CALLS_TURN_URLS: 'turn:turn.example.test:3478?transport=udp',
        CALLS_TURN_SECRET: 'short',
      }),
    ).toThrow('CALLS_TURN_SECRET');
  });

  it('accepts valid static ICE JSON and strong dynamic TURN config in production', () => {
    const valid = {
      ...environment,
      CALLS_PROVIDER: 'webrtc',
      CALLS_ICE_SERVERS_JSON: JSON.stringify([
        { urls: 'stun:stun.example.test:3478' },
      ]),
      CALLS_TURN_URLS:
        'turn:turn.example.test:3478?transport=udp,turns:turn.example.test:5349?transport=tcp',
      CALLS_TURN_SECRET: 'd'.repeat(32),
    };
    expect(validateConfiguration(valid)).toBe(valid);
  });
});
