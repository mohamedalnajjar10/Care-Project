import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { AppointmentsModule } from '../appointments/appointments.module';
import { SettlementsModule } from '../settlements/settlements.module';
import { PaymentsController } from './payments.controller';
import { PaymobController } from './paymob.controller';
import { PaymobService } from './paymob.service';
import { PaymobStrategy } from './strategies/paymob.strategy';
import { PaymentsService } from './payments.service';
import { StripeStrategy } from './strategies/stripe.strategy';

@Module({
  imports: [ConfigModule, PrismaModule, AppointmentsModule, SettlementsModule],
  controllers: [PaymentsController, PaymobController],
  providers: [PaymentsService, StripeStrategy, PaymobService, PaymobStrategy],
})
export class PaymentsModule {}
