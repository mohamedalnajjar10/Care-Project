import {
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { AppointmentStatus, CallStatus, CallType } from '@prisma/client';
import { IsEnum } from 'class-validator';

export class StartCallDto {
  @ApiProperty({ enum: CallType })
  @IsEnum(CallType)
  callType: CallType;
}

export class CallSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  appointmentId: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  conversationId: string | null;

  @ApiProperty({ format: 'uuid' })
  initiatedById: string;

  @ApiProperty({ enum: CallType })
  callType: CallType;

  @ApiProperty({ enum: CallStatus })
  status: CallStatus;

  @ApiProperty()
  roomName: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  startedAt: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  endedAt: Date | null;

  @ApiProperty()
  expiresAt: Date;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class CallCredentialsDto {
  @ApiProperty()
  roomName: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: string;
}

export class CallIceServerDto {
  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
  })
  urls: string | string[];

  @ApiPropertyOptional()
  username?: string;

  @ApiPropertyOptional()
  credential?: string;
}

export class WebRtcCallCredentialsDto extends CallCredentialsDto {
  @ApiProperty({ enum: ['webrtc'] })
  provider: 'webrtc';

  @ApiProperty({ enum: ['/calls'] })
  signalNamespace: '/calls';

  @ApiProperty({ type: [CallIceServerDto] })
  iceServers: CallIceServerDto[];

  @ApiProperty()
  turnConfigured: boolean;
}

export class LiveKitCallCredentialsDto extends CallCredentialsDto {
  @ApiProperty({ enum: ['livekit'] })
  provider: 'livekit';

  @ApiProperty()
  token: string;

  @ApiProperty({ format: 'uri' })
  url: string;
}

export class JoinCallResponseDto {
  @ApiProperty({ type: CallSessionResponseDto })
  session: CallSessionResponseDto;

  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(WebRtcCallCredentialsDto) },
      { $ref: getSchemaPath(LiveKitCallCredentialsDto) },
    ],
  })
  credentials: WebRtcCallCredentialsDto | LiveKitCallCredentialsDto;
}

export class CallStatusResponseDto {
  @ApiProperty()
  eligible!: boolean;

  @ApiProperty({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty({ enum: AppointmentStatus })
  appointmentStatus!: AppointmentStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  appointmentStartsAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  windowStart!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  windowEnd!: Date;

  @ApiProperty({ type: String, nullable: true })
  peerName!: string | null;

  @ApiProperty({ type: CallSessionResponseDto, nullable: true })
  session!: CallSessionResponseDto | null;
}
