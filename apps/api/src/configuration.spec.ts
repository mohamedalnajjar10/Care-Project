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

  it('validates booking limits outside production too', () => {
    expect(() =>
      validateConfiguration({
        NODE_ENV: 'development',
        BOOKING_PENDING_CAP: '0',
      }),
    ).toThrow('BOOKING_PENDING_CAP');
  });
});
