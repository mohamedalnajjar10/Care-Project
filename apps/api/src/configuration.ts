function requireStrongSecret(
  env: Record<string, unknown>,
  key: string,
): string {
  const value = env[key];
  if (
    typeof value !== 'string' ||
    value.length < 32 ||
    /example|placeholder|development|local-only/i.test(value)
  ) {
    throw new Error(
      `${key} requires a production secret of at least 32 characters.`,
    );
  }
  return value;
}

function validateIntRange(
  env: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
) {
  const raw = env[key];
  if (raw === undefined || raw === '') return;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}.`);
  }
}

export function validateConfiguration(env: Record<string, unknown>) {
  validateIntRange(env, 'BOOKING_PENDING_CAP', 1, 20);
  validateIntRange(env, 'BOOKING_HOLD_MINUTES', 1, 120);

  if (env.NODE_ENV !== 'production') return env;

  requireStrongSecret(env, 'JWT_ACCESS_SECRET');
  requireStrongSecret(env, 'JWT_REFRESH_SECRET');
  if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
    throw new Error('Access and refresh tokens require separate secrets.');
  }
  requireStrongSecret(env, 'CURE_RATE_CLIENT_IP_SECRET');

  const protocols = { DATABASE_URL: 'mysql:', FRONTEND_URL: 'https:' };
  for (const key of Object.keys(protocols) as (keyof typeof protocols)[]) {
    const value = env[key];
    const url = typeof value === 'string' ? URL.parse(value) : null;
    if (!url || url.protocol !== protocols[key]) {
      throw new Error(`${key} must be a valid ${protocols[key]} URL.`);
    }
  }
  const redis =
    typeof env.REDIS_URL === 'string' ? URL.parse(env.REDIS_URL) : null;
  if (!redis || !['redis:', 'rediss:'].includes(redis.protocol)) {
    throw new Error('REDIS_URL must be set in production.');
  }

  const smsProvider = env.SMS_PROVIDER;
  if (smsProvider !== 'twilio' && smsProvider !== 'http') {
    throw new Error(
      'SMS_PROVIDER must be configured as twilio or http in production.',
    );
  }
  if (smsProvider === 'twilio') {
    for (const key of [
      'TWILIO_ACCOUNT_SID',
      'TWILIO_AUTH_TOKEN',
      'TWILIO_FROM_NUMBER',
    ]) {
      if (typeof env[key] !== 'string' || !env[key]) {
        throw new Error(`${key} is required when SMS_PROVIDER=twilio.`);
      }
    }
  } else {
    const smsUrl =
      typeof env.SMS_API_URL === 'string' ? URL.parse(env.SMS_API_URL) : null;
    if (!smsUrl || smsUrl.protocol !== 'https:') {
      throw new Error(
        'SMS_API_URL must be an https URL for SMS_PROVIDER=http.',
      );
    }
    if (typeof env.SMS_API_KEY !== 'string' || !env.SMS_API_KEY) {
      throw new Error('SMS_API_KEY is required when SMS_PROVIDER=http.');
    }
  }

  if (env.PAYMENTS_PAYMOB === 'true') {
    const secret = env.PAYMOB_SECRET_KEY;
    if (typeof secret !== 'string' || !/(?:^|_)sk_?live_/.test(secret)) {
      throw new Error('PAYMOB_SECRET_KEY must be a live Paymob secret key.');
    }
    for (const key of [
      'PAYMOB_PUBLIC_KEY',
      'PAYMOB_HMAC_SECRET',
      'PAYMOB_API_KEY',
    ]) {
      if (typeof env[key] !== 'string' || !env[key]) {
        throw new Error(`${key} is required when PAYMENTS_PAYMOB=true.`);
      }
    }
    const integrationId = Number(env.PAYMOB_INTEGRATION_ID);
    if (!Number.isSafeInteger(integrationId) || integrationId < 1) {
      throw new Error('PAYMOB_INTEGRATION_ID must be a positive integer.');
    }
    const webhookUrl =
      typeof env.PAYMOB_WEBHOOK_URL === 'string'
        ? URL.parse(env.PAYMOB_WEBHOOK_URL)
        : null;
    if (!webhookUrl || webhookUrl.protocol !== 'https:') {
      throw new Error('PAYMOB_WEBHOOK_URL must be a valid https URL.');
    }
  }

  if (env.STORAGE_PROVIDER === 's3') {
    for (const key of [
      'STORAGE_S3_BUCKET',
      'STORAGE_S3_REGION',
      'STORAGE_S3_ACCESS_KEY_ID',
      'STORAGE_S3_SECRET_ACCESS_KEY',
    ]) {
      if (typeof env[key] !== 'string' || !env[key]) {
        throw new Error(`${key} is required when STORAGE_PROVIDER=s3.`);
      }
    }
  }

  if (env.CALLS_PROVIDER === 'livekit') {
    const livekitUrl =
      typeof env.LIVEKIT_URL === 'string' ? URL.parse(env.LIVEKIT_URL) : null;
    if (!livekitUrl || !['wss:', 'https:'].includes(livekitUrl.protocol)) {
      throw new Error('LIVEKIT_URL must be wss: or https: in production.');
    }
    for (const key of ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) {
      if (typeof env[key] !== 'string' || !env[key]) {
        throw new Error(`${key} is required when CALLS_PROVIDER=livekit.`);
      }
    }
  }

  return env;
}
