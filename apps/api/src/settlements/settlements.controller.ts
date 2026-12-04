import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  CloseMonthDto,
  MarkPaidDto,
  SettlementsQueryDto,
} from './dto/settlements-query.dto';
import { SettlementsService } from './settlements.service';

type Actor = { id: string };

@ApiTags('Settlements')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class SettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  @Get('doctor/settlements')
  @Roles(Role.DOCTOR)
  @ApiOperation({
    summary: 'List monthly settlements and 3% fee ledger for current doctor',
    description:
      'Settlements are grouped by currency. legacyMixedCurrency flags historical totals requiring reconciliation.',
  })
  doctorSettlements(
    @CurrentUser() user: Actor,
    @Query() query: SettlementsQueryDto,
  ) {
    return this.settlements.getDoctorSettlements(user.id, query);
  }

  @Get('admin/settlements')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'List all doctor settlements (admin only)',
    description:
      'Settlements are grouped by currency. legacyMixedCurrency flags historical totals requiring reconciliation.',
  })
  adminSettlements(@Query() query: SettlementsQueryDto) {
    return this.settlements.listAdminSettlements(query);
  }

  @Post('admin/settlements/close-month')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Approve all draft settlements for a calendar month',
  })
  closeMonth(@Body() dto: CloseMonthDto) {
    return this.settlements.closeMonth(dto.year, dto.month);
  }

  @Post('admin/settlements/:id/mark-paid')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Mark an approved doctor settlement as paid with reference',
    description:
      'Historical mixed-currency settlements are blocked until they are reconciled.',
  })
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MarkPaidDto) {
    return this.settlements.markPaid(id, dto.payoutReference);
  }
}
