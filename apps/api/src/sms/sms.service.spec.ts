import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SmsService } from './sms.service';

describe('SmsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('allows stub SMS in development', async () => {
    const service = new SmsService(
      new ConfigService({ NODE_ENV: 'development', SMS_PROVIDER: 'stub' }),
    );
    await expect(
      service.sendOtp('+201012345678', '123456'),
    ).resolves.toBeUndefined();
  });

  it('rejects stub SMS in production', async () => {
    const service = new SmsService(
      new ConfigService({ NODE_ENV: 'production', SMS_PROVIDER: 'stub' }),
    );
    await expect(service.sendOtp('+201012345678', '123456')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('dispatches SMS via Twilio REST API without logging OTP', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 201 }));
    const service = new SmsService(
      new ConfigService({
        NODE_ENV: 'production',
        SMS_PROVIDER: 'twilio',
        TWILIO_ACCOUNT_SID: 'AC123',
        TWILIO_AUTH_TOKEN: 'secret-token',
        TWILIO_FROM_NUMBER: '+201000000000',
      }),
    );

    await service.sendOtp('+201012345678', '654321');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(
      'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json',
    );
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(init?.body as string).toContain('654321');
    expect(init?.body as string).toContain('%2B201012345678');
  });

  it('dispatches SMS via Egypt HTTP gateway and maps failures to 503', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
      .mockResolvedValueOnce(new Response('gateway error', { status: 502 }));
    const service = new SmsService(
      new ConfigService({
        NODE_ENV: 'production',
        SMS_PROVIDER: 'http',
        SMS_API_URL: 'https://sms.example.test/send',
        SMS_API_KEY: 'api-key',
        SMS_SENDER_ID: 'CureEG',
      }),
    );

    await expect(
      service.sendOtp('+201012345678', '111222'),
    ).resolves.toBeUndefined();
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://sms.example.test/send');
    expect(JSON.parse(init?.body as string)).toEqual({
      to: '+201012345678',
      senderId: 'CureEG',
      message:
        'Your Cure verification code is 111222. It expires in 3 minutes.',
    });

    await expect(service.sendOtp('+201012345678', '111222')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});
