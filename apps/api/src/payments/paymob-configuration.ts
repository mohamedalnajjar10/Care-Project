type ReadSetting = (key: string) => unknown;

export function paymobKeyMode(
  nodeEnv: unknown,
  deployment: unknown,
): 'test' | 'live' {
  if (
    deployment !== undefined &&
    deployment !== '' &&
    deployment !== 'staging' &&
    deployment !== 'production'
  ) {
    throw new Error('CURE_DEPLOYMENT_ENV must be staging or production.');
  }
  if (
    (deployment === 'staging' || deployment === 'production') &&
    nodeEnv !== 'production'
  ) {
    throw new Error('CURE_DEPLOYMENT_ENV requires NODE_ENV=production.');
  }
  return nodeEnv === 'production' && deployment !== 'staging' ? 'live' : 'test';
}

export function readPaymobSettings(read: ReadSetting) {
  const nodeEnv = read('NODE_ENV');
  const mode = paymobKeyMode(nodeEnv, read('CURE_DEPLOYMENT_ENV'));

  function required(key: string): string {
    const value = read(key);
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`${key} is required when PAYMENTS_PAYMOB=true.`);
    }
    return value.trim();
  }

  const secret = required('PAYMOB_SECRET_KEY');
  if (!new RegExp(`^(?:[a-z0-9]+_)?sk_?${mode}_\\S+$`).test(secret)) {
    throw new Error(`PAYMOB_SECRET_KEY must be a ${mode} Paymob secret key.`);
  }
  const publicKey = required('PAYMOB_PUBLIC_KEY');
  if (!new RegExp(`^(?:[a-z0-9]+_)?pk_?${mode}_\\S+$`).test(publicKey)) {
    throw new Error(`PAYMOB_PUBLIC_KEY must be a ${mode} Paymob public key.`);
  }

  const integrationId = Number(required('PAYMOB_INTEGRATION_ID'));
  if (!Number.isSafeInteger(integrationId) || integrationId < 1) {
    throw new Error('PAYMOB_INTEGRATION_ID must be a positive integer.');
  }
  const callback = URL.parse(required('PAYMOB_WEBHOOK_URL'));
  if (
    callback?.protocol !== 'https:' ||
    callback.username ||
    callback.password
  ) {
    throw new Error('PAYMOB_WEBHOOK_URL must be a valid HTTPS URL.');
  }
  const frontend = URL.parse(required('FRONTEND_URL'));
  if (
    !frontend ||
    frontend.username ||
    frontend.password ||
    (frontend.protocol !== 'https:' &&
      (nodeEnv === 'production' || frontend.protocol !== 'http:'))
  ) {
    throw new Error(
      'FRONTEND_URL must be a valid web URL for this deployment.',
    );
  }
  return {
    secret,
    publicKey,
    hmac: required('PAYMOB_HMAC_SECRET'),
    apiKey: required('PAYMOB_API_KEY'),
    integrationId,
    callback,
    frontend,
  };
}
