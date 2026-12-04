import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { CreatePaymentDto } from './dto/create-payment.dto';
import {
  CheckoutResponseDto,
  PaymentResponseDto,
} from './dto/payment-response.dto';
import { PaymentsService } from './payments.service';
import type { PaymentActor } from './payments.service';

@ApiTags('Payments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('initiate')
  @Throttle({ account: { limit: 15, ttl: 60_000 } })
  @Roles(Role.PATIENT)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start or resume sandbox checkout for your appointment',
  })
  @ApiOkResponse({ type: CheckoutResponseDto })
  initiatePayment(
    @CurrentUser() actor: PaymentActor,
    @Body() dto: CreatePaymentDto,
  ) {
    return this.paymentsService.initiatePayment(actor, dto);
  }

  @Get('appointment/:appointmentId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Read payment details for an appointment you can access',
  })
  @ApiOkResponse({ type: PaymentResponseDto })
  getPaymentByAppointment(
    @CurrentUser() actor: PaymentActor,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.paymentsService.getPaymentByAppointment(actor, appointmentId);
  }

  @Post('webhooks/stripe')
  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive a signed Stripe sandbox event' })
  @ApiHeader({ name: 'Stripe-Signature', required: true })
  receiveStripeEvent(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.paymentsService.receiveStripeEvent(request.rawBody, signature);
  }
}
