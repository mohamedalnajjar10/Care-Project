import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { AppointmentsService } from './appointments.service';
import { AdminAppointmentQueryDto } from './dto/appointment-query.dto';
import {
  AdminAppointmentPageDto,
  AdminOverviewDto,
  DoctorOverviewDto,
} from './dto/dashboard-appointments.dto';

@ApiTags('Administration')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminAppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get('overview')
  @ApiOperation({
    summary:
      'Financial and operational overview for administration (Africa/Cairo)',
  })
  @ApiOkResponse({ type: AdminOverviewDto })
  overview() {
    return this.appointments.getAdminOverview();
  }

  @Get('appointments')
  @ApiOperation({
    summary: 'Read-only operational list of appointments (Africa/Cairo)',
  })
  @ApiOkResponse({ type: AdminAppointmentPageDto })
  list(@Query() query: AdminAppointmentQueryDto) {
    return this.appointments.getAdminAppointments(query);
  }
}

@ApiTags('Doctor workspace')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.DOCTOR)
@Controller('doctor')
export class DoctorWorkspaceController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get('overview')
  @ApiOperation({
    summary:
      'Next confirmed appointment and clinic-local schedule for the signed-in doctor',
  })
  @ApiOkResponse({ type: DoctorOverviewDto })
  overview(@CurrentUser() actor: { id: string }) {
    return this.appointments.getDoctorOverview(actor.id);
  }
}
