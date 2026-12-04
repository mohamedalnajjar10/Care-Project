import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CallsService } from './calls.service';
import {
  CallStatusResponseDto,
  JoinCallResponseDto,
  LiveKitCallCredentialsDto,
  StartCallDto,
  WebRtcCallCredentialsDto,
} from './dto/calls.dto';

type Actor = { id: string };

@ApiTags('Calls')
@ApiBearerAuth()
@ApiExtraModels(WebRtcCallCredentialsDto, LiveKitCallCredentialsDto)
@UseGuards(JwtAuthGuard)
@Controller('calls')
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Get('appointments/:appointmentId')
  @ApiOkResponse({ type: CallStatusResponseDto })
  @ApiOperation({
    summary: 'Check appointment call eligibility and latest call session',
  })
  getCallStatus(
    @CurrentUser() user: Actor,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.calls.getCallStatus(user.id, appointmentId);
  }

  @Post('appointments/:appointmentId/start')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: JoinCallResponseDto })
  @ApiOperation({
    summary:
      'Start or resume an audio/video call within the confirmed visit window',
  })
  startCall(
    @CurrentUser() user: Actor,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() dto: StartCallDto,
  ) {
    return this.calls.startCall(user.id, appointmentId, dto.callType);
  }

  @Post(':callId/join')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: JoinCallResponseDto })
  @ApiOperation({ summary: 'Join a ringing or active call session' })
  joinCall(
    @CurrentUser() user: Actor,
    @Param('callId', ParseUUIDPipe) callId: string,
  ) {
    return this.calls.joinCall(user.id, callId);
  }

  @Post(':callId/end')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End or decline an active or ringing call session' })
  endCall(
    @CurrentUser() user: Actor,
    @Param('callId', ParseUUIDPipe) callId: string,
  ) {
    return this.calls.endCall(user.id, callId);
  }
}
