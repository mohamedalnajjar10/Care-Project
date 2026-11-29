import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from 'src/prisma/prisma.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { HealthController } from './health.controller';
import { validateConfiguration } from './configuration';
import { AuthModule } from './auth/auth.module';
import { UserModule } from './user/user.module';
import { SmsModule } from './sms/sms.module';
import { AddressModule } from './user-address/user-address.module';
import { MapsModule } from './maps/maps.module';
import { SpecialtiesModule } from './specialties/specialties.module';
import { DoctorsModule } from './doctors/doctors.module';
import { SearchModule } from './search/search.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { PaymentsModule } from './payments/payments.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReviewsModule } from './reviews/reviews.module';
import { SettlementsModule } from './settlements/settlements.module';
import { RealtimeModule } from './realtime/realtime.module';
import { StorageModule } from './storage/storage.module';
import { ChatModule } from './chat/chat.module';
import { CallsModule } from './calls/calls.module';
import { RedisModule } from './redis/redis.module';
import { RedisService } from './redis/redis.service';
import { rateLimitOptions } from './redis/rate-limit.config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      validate: validateConfiguration,
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    RealtimeModule,
    StorageModule,
    AuthModule,
    // Register AddressModule before UserModule so /user/addresses is not shadowed by /user/:id
    AddressModule,
    UserModule,
    SmsModule,
    RedisModule,
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [ConfigService, RedisService],
      useFactory: rateLimitOptions,
    }),
    MapsModule,
    SpecialtiesModule,
    DoctorsModule,
    SearchModule,
    AppointmentsModule,
    PaymentsModule,
    NotificationsModule,
    ReviewsModule,
    SettlementsModule,
    ChatModule,
    CallsModule,
  ],
  controllers: [AppController, HealthController],
  providers: [AppService, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
