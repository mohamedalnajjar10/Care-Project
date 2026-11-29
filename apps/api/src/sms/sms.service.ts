import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  sendOtp(mobile: string, code: string): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      this.logger.log(`Dispatching OTP SMS to ${mobile}`);
    } else {
      this.logger.log(`Sending OTP to ${mobile}: ${code}`);
    }
    return Promise.resolve();
  }
}
