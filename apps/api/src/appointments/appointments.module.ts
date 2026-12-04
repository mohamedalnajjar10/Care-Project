import { CallsModule } from '../calls/calls.module';
import { Module } from '@nestjs/common';
import {
  AppointmentsController,
  AvailabilityController,
} from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import {
  AdminAppointmentsController,
  DoctorWorkspaceController,
} from './dashboard-appointments.controller';
import { PrismaService } from 'src/prisma/prisma.service';
import { ChatModule } from '../chat/chat.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SettlementsModule } from '../settlements/settlements.module';

@Module({
  imports: [NotificationsModule, SettlementsModule, ChatModule, CallsModule],
  controllers: [
    AppointmentsController,
    AvailabilityController,
    AdminAppointmentsController,
    DoctorWorkspaceController,
  ],
  providers: [AppointmentsService, PrismaService],
  exports: [AppointmentsService],
})
export class AppointmentsModule {}
