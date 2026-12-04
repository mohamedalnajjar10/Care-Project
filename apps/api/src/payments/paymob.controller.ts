import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  PaymobCheckoutDto,
  PaymobCheckoutResponseDto,
  PaymobVerifyDto,
  PaymobVerifyResponseDto,
} from './dto/paymob-checkout.dto';
import { PaymobService } from './paymob.service';

@ApiTags('Payments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('payments')
export class PaymobController {
  constructor(private readonly payments: PaymobService) {}

  @Post('paymob/checkout')
  @Throttle({ account: { limit: 15, ttl: 60_000 } })
  @Roles(Role.PATIENT)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start or resume Paymob checkout in Egyptian pounds',
  })
  @ApiOkResponse({ type: PaymobCheckoutResponseDto })
  @ApiConflictResponse({
    description:
      'Includes ALREADY_PAID for a confirmed appointment, PAYMENT_REFUND_PENDING for a capture awaiting refund, and PAYMENT_CHECKOUT_CLOSED when checkout can no longer resume.',
  })
  checkout(
    @CurrentUser() user: { id: string },
    @Body() input: PaymobCheckoutDto,
  ) {
    return this.payments.checkout(user.id, input.appointmentId);
  }

  @Post('paymob/verify')
  @Throttle({ account: { limit: 20, ttl: 60_000 } })
  @Roles(Role.PATIENT)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Verify and reconcile the signed-in patient’s payment by appointment, order, or transaction reference. Returns not_found when no reference is provided.',
  })
  @ApiOkResponse({ type: PaymobVerifyResponseDto })
  verify(@CurrentUser() user: { id: string }, @Body() input: PaymobVerifyDto) {
    return this.payments.verifyPatientPayment(user.id, input);
  }

  @Post('webhooks/paymob')
  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive a signed Paymob transaction' })
  receivePaymobEvent(
    @Body() payload: unknown,
    @Query('hmac') signature?: string,
  ) {
    return this.payments.receiveCallback(payload, signature);
  }
}
