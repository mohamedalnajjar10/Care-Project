import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(@Optional() private readonly config?: ConfigService) {}

  async sendOtp(mobile: string, code: string): Promise<void> {
    const nodeEnv =
      this.config?.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    const provider =
      this.config?.get<string>('SMS_PROVIDER') ??
      process.env.SMS_PROVIDER ??
      'stub';
    const message = `Your Cure verification code is ${code}. It expires in 3 minutes.`;

    if (provider === 'twilio') {
      await this.sendViaTwilio(mobile, message);
      return;
    }

    if (provider === 'http') {
      await this.sendViaHttpGateway(mobile, message);
      return;
    }

    if (provider !== 'stub') {
      throw new ServiceUnavailableException(
        'SMS provider configuration is invalid.',
      );
    }

    if (nodeEnv === 'production') {
      throw new ServiceUnavailableException(
        'SMS delivery requires a configured production provider.',
      );
    }

    this.logger.log(`[DEV SMS] OTP for ${mobile}: ${code}`);
  }

  private async sendViaTwilio(mobile: string, message: string): Promise<void> {
    const sid =
      this.config?.get<string>('TWILIO_ACCOUNT_SID') ??
      process.env.TWILIO_ACCOUNT_SID;
    const token =
      this.config?.get<string>('TWILIO_AUTH_TOKEN') ??
      process.env.TWILIO_AUTH_TOKEN;
    const from =
      this.config?.get<string>('TWILIO_FROM_NUMBER') ??
      process.env.TWILIO_FROM_NUMBER;

    if (!sid || !token || !from) {
      throw new ServiceUnavailableException(
        'Twilio SMS credentials are missing.',
      );
    }

    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const body = new URLSearchParams({ To: mobile, From: from, Body: message });

    await this.dispatchRequest('twilio', mobile, endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  }

  private async sendViaHttpGateway(
    mobile: string,
    message: string,
  ): Promise<void> {
    const apiUrl =
      this.config?.get<string>('SMS_API_URL') ?? process.env.SMS_API_URL;
    const apiKey =
      this.config?.get<string>('SMS_API_KEY') ?? process.env.SMS_API_KEY;
    const senderId =
      this.config?.get<string>('SMS_SENDER_ID') ??
      process.env.SMS_SENDER_ID ??
      'Cure';

    if (!apiUrl || !apiKey) {
      throw new ServiceUnavailableException(
        'HTTP SMS gateway is unconfigured.',
      );
    }

    await this.dispatchRequest('http', mobile, apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: mobile,
        senderId,
        message,
      }),
    });
  }

  private async dispatchRequest(
    provider: string,
    mobile: string,
    url: string,
    init: RequestInit,
  ): Promise<void> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      this.logger.warn({
        event: 'sms_delivery_failed',
        provider,
        mobileSuffix: mobile.slice(-4),
        reason: 'network_or_timeout',
      });
      throw new ServiceUnavailableException(
        'SMS delivery is temporarily unavailable.',
      );
    }

    if (!response.ok) {
      this.logger.warn({
        event: 'sms_delivery_failed',
        provider,
        mobileSuffix: mobile.slice(-4),
        status: response.status,
      });
      throw new ServiceUnavailableException(
        'SMS delivery is temporarily unavailable.',
      );
    }

    this.logger.log({
      event: 'sms_otp_sent',
      provider,
      mobileSuffix: mobile.slice(-4),
    });
  }
}
