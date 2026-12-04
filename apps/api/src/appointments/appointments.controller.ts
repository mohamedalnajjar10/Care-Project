import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AppointmentStatus } from '@prisma/client';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { AppointmentsService } from './appointments.service';
import { AppointmentQueryDto } from './dto/appointment-query.dto';
import {
  CancelAppointmentDto,
  PublishSlotsDto,
  RescheduleAppointmentDto,
  ScheduleSettingsDto,
} from './dto/availability.dto';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { UpdateAppointmentDto } from './dto/update-appointment.dto';

type Actor = { id: string; role: Role };

@ApiTags('Appointments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Throttle({ account: { ttl: 60_000, limit: 25 } })
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly appointmentsService: AppointmentsService) {}

  @Post()
  @Roles(Role.PATIENT)
  @ApiOperation({ summary: 'Reserve a published slot pending payment' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Required when submitting slotId.',
  })
  @ApiConflictResponse({
    description:
      'Slot unavailable, booking cap reached, or key reused with a different request.',
  })
  createAppointment(
    @CurrentUser() user: Actor,
    @Body() dto: CreateAppointmentDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.appointmentsService.createAppointment(user.id, dto, key);
  }

  @Get()
  @Roles(Role.PATIENT, Role.DOCTOR)
  @ApiOperation({
    summary: 'List appointments for the signed-in patient or doctor',
  })
  async listAppointments(
    @CurrentUser() user: Actor,
    @Query() query: AppointmentQueryDto,
  ) {
    if (user.role === Role.DOCTOR) {
      const result = await this.appointmentsService.getDoctorAppointments(
        user.id,
        query,
      );
      return { ...result, perspective: 'doctor' };
    }
    const result = await this.appointmentsService.getPatientAppointments(
      user.id,
      query,
    );
    return { ...result, perspective: 'patient' };
  }

  @Get('my-appointments')
  @Roles(Role.PATIENT)
  getMyAppointments(
    @CurrentUser() user: Actor,
    @Query() query: AppointmentQueryDto,
  ) {
    return this.appointmentsService.getPatientAppointments(user.id, query);
  }

  @Get('doctor/today')
  @Roles(Role.DOCTOR)
  getDoctorTodayAppointments(@CurrentUser() user: Actor) {
    return this.appointmentsService.getDoctorTodayAppointments(user.id);
  }

  @Get('doctor/all')
  @Roles(Role.DOCTOR)
  getDoctorAppointments(
    @CurrentUser() user: Actor,
    @Query() query: AppointmentQueryDto,
  ) {
    return this.appointmentsService.getDoctorAppointments(user.id, query);
  }

  @Patch(':id/patient')
  @Roles(Role.PATIENT)
  updateByPatient(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAppointmentDto,
  ) {
    return this.appointmentsService.updateAppointment(user.id, id, dto);
  }

  @Patch(':id/doctor')
  @Roles(Role.DOCTOR)
  updateByDoctor(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAppointmentDto,
  ) {
    return this.appointmentsService.updateAppointment(user.id, id, dto);
  }

  @Patch(':id/reschedule')
  @Roles(Role.PATIENT, Role.DOCTOR)
  @ApiOperation({
    summary: 'Move an owned appointment to another published slot',
  })
  rescheduleAppointment(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RescheduleAppointmentDto,
  ) {
    return this.appointmentsService.updateAppointment(user.id, id, {
      slotId: dto.slotId,
    });
  }

  @Post(':id/cancel')
  @Roles(Role.PATIENT, Role.DOCTOR)
  cancelAppointment(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelAppointmentDto,
  ) {
    return this.appointmentsService.updateAppointment(user.id, id, {
      status: AppointmentStatus.CANCELLED,
      cancelReason: dto.cancelReason,
    });
  }

  @Post(':id/complete')
  @Roles(Role.DOCTOR)
  @ApiOperation({
    summary:
      'End a confirmed consultation, mark the appointment completed, and close active calls and chat',
  })
  @ApiConflictResponse({
    description:
      'A confirmed appointment can only be completed from its scheduled start.',
  })
  completeAppointment(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.appointmentsService.updateAppointment(user.id, id, {
      status: AppointmentStatus.COMPLETED,
    });
  }
}

@ApiTags('Availability')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('doctors')
export class AvailabilityController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get('me/availability')
  @Roles(Role.DOCTOR)
  schedule(@CurrentUser() user: Actor) {
    return this.appointments.doctorSchedule(user.id);
  }

  @Put('me/availability/settings')
  @Roles(Role.DOCTOR)
  settings(@CurrentUser() user: Actor, @Body() dto: ScheduleSettingsDto) {
    return this.appointments.updateScheduleSettings(
      user.id,
      dto.clinicTimezone,
      dto.bookingLeadTimeMinutes,
    );
  }

  @Post('me/availability')
  @Roles(Role.DOCTOR)
  publish(@CurrentUser() user: Actor, @Body() dto: PublishSlotsDto) {
    return this.appointments.publishSlots(user.id, dto.starts);
  }

  @Delete('me/availability/:slotId')
  @Roles(Role.DOCTOR)
  withdraw(
    @CurrentUser() user: Actor,
    @Param('slotId', ParseUUIDPipe) slotId: string,
  ) {
    return this.appointments.withdrawSlot(user.id, slotId);
  }
  @Get(':id/availability')
  @ApiOperation({
    summary: 'List a doctor’s available slots for the next 31 days',
  })
  availability(@Param('id', ParseUUIDPipe) id: string) {
    return this.appointments.availability(id);
  }
}
