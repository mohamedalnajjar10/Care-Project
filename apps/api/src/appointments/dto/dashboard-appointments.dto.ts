import { ApiProperty } from '@nestjs/swagger';
import { AppointmentStatus } from '@prisma/client';

class AppointmentSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'date-time' }) appointmentDate!: Date;
  @ApiProperty({ enum: AppointmentStatus }) status!: AppointmentStatus;
}

class AdminAppointmentDto extends AppointmentSummaryDto {
  @ApiProperty() doctorName!: string;
}

class PageMetaDto {
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
}

export class AdminAppointmentPageDto {
  @ApiProperty({ type: [AdminAppointmentDto] }) data!: AdminAppointmentDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ example: 'Africa/Cairo' }) timeZone!: string;
}

class AdminFinancialPeriodDto {
  @ApiProperty({ example: 2026 }) year!: number;
  @ApiProperty({ example: 12 }) month!: number;
}

export class AdminFinancialOverviewDto {
  @ApiProperty({ example: 'EGP' }) currency!: string;
  @ApiProperty({ type: AdminFinancialPeriodDto })
  currentPeriod!: AdminFinancialPeriodDto;
  @ApiProperty({ example: '12500.00' }) grossCollectedAmount!: string;
  @ApiProperty({ example: '400.00' }) refundedAmount!: string;
  @ApiProperty({ example: '12100.00' }) retainedAmount!: string;
  @ApiProperty({ example: '363.00' }) platformFeeAmount!: string;
  @ApiProperty({ example: '11737.00' }) doctorNetPayoutsAmount!: string;
  @ApiProperty({ example: '3200.00' }) monthGrossAmount!: string;
  @ApiProperty({ example: '96.00' }) monthPlatformFeeAmount!: string;
  @ApiProperty({ example: '3104.00' }) monthNetPayoutAmount!: string;
  @ApiProperty({ example: '0.00' }) monthRefundedAmount!: string;
  @ApiProperty() draftPayoutCount!: number;
  @ApiProperty({ example: '2400.00' }) draftPayoutAmount!: string;
  @ApiProperty() approvedPayoutCount!: number;
  @ApiProperty({ example: '1850.00' }) approvedPayoutAmount!: string;
  @ApiProperty() paidPayoutCount!: number;
  @ApiProperty({ example: '7487.00' }) paidPayoutAmount!: string;
  @ApiProperty() completedPayments!: number;
  @ApiProperty() processingPayments!: number;
  @ApiProperty() pendingRefundPayments!: number;
  @ApiProperty() failedRefundPayments!: number;
  @ApiProperty() legacyMixedSettlements!: number;
}

export class AdminOverviewDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ example: 'Africa/Cairo' }) timeZone!: string;
  @ApiProperty() appointmentsToday!: number;
  @ApiProperty() activePatients!: number;
  @ApiProperty() activeDoctors!: number;
  @ApiProperty() activeAdmins!: number;
  @ApiProperty() draftSettlements!: number;
  @ApiProperty() approvedSettlements!: number;
  @ApiProperty({ type: AdminFinancialOverviewDto })
  financials!: AdminFinancialOverviewDto;
}

class DoctorAppointmentDto extends AppointmentSummaryDto {
  @ApiProperty() patientName!: string;
  @ApiProperty() paid!: boolean;
}

class DoctorScheduleSummaryDto {
  @ApiProperty({ example: 'Africa/Cairo' }) timeZone!: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ type: String, format: 'date-time' }) asOf!: Date;
  @ApiProperty({ type: DoctorAppointmentDto, nullable: true })
  next!: DoctorAppointmentDto | null;
  @ApiProperty({
    type: [DoctorAppointmentDto],
    description: 'First eight appointments on the clinic calendar day.',
  })
  today!: DoctorAppointmentDto[];
  @ApiProperty() totalToday!: number;
}

export class DoctorOverviewDto {
  @ApiProperty({ type: DoctorScheduleSummaryDto, nullable: true })
  schedule!: DoctorScheduleSummaryDto | null;
}
