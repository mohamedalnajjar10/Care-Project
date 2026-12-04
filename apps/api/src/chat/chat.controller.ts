import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  MAX_ATTACHMENT_BYTES,
  StorageService,
} from '../storage/storage.service';
import { ChatService } from './chat.service';
import {
  ListConversationsQueryDto,
  ListMessagesQueryDto,
  LocalStorageQueryDto,
  PresignAttachmentDto,
  SendMessageDto,
} from './dto/chat.dto';

type Actor = { id: string };

async function readBinaryBody(req: RawBodyRequest<Request>): Promise<Buffer> {
  if (req.rawBody && Buffer.isBuffer(req.rawBody)) {
    return req.rawBody;
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException('Attachment exceeds 10 MB limit.');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

@ApiTags('Chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('chat')
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly storage: StorageService,
  ) {}

  @Get('conversations')
  @ApiOkResponse({
    description:
      'Returns conversation data and nextCursor with updatedAt and id, or null on the final page.',
  })
  @ApiOperation({
    summary: 'List patient-doctor conversations for current user',
  })
  listConversations(
    @CurrentUser() user: Actor,
    @Query() query: ListConversationsQueryDto,
  ) {
    return this.chat.listConversations(user.id, query);
  }

  @Get('conversations/:id/messages')
  @ApiOperation({
    summary: 'List conversation messages using keyset cursor pagination',
  })
  listMessages(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Query() query: ListMessagesQueryDto,
  ) {
    return this.chat.listMessages(user.id, conversationId, query);
  }

  @Post('conversations/:id/messages')
  @ApiOperation({ summary: 'Send an idempotent chat message' })
  sendMessage(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.chat.sendMessage(user.id, conversationId, dto);
  }

  @Post('conversations/:id/attachments/presign')
  @ApiOperation({
    summary:
      'Request a short-lived pre-signed upload URL for a private attachment',
    description:
      'Send every response header with the PUT request. S3 uploads include a signed If-None-Match header to prevent replacing an existing object.',
  })
  presignAttachment(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Body() dto: PresignAttachmentDto,
  ) {
    return this.chat.presignAttachment(user.id, conversationId, dto);
  }

  @Post('conversations/:id/attachments/:attachmentId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify uploaded magic bytes and mark attachment ready',
  })
  confirmAttachment(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    return this.chat.confirmAttachment(user.id, conversationId, attachmentId);
  }

  @Get('conversations/:id/attachments/:attachmentId/download-url')
  @ApiOperation({
    summary: 'Get a short-lived signed download URL for a private attachment',
  })
  downloadUrl(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    return this.chat.getAttachmentDownloadUrl(
      user.id,
      conversationId,
      attachmentId,
    );
  }

  @Put('storage/upload')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Signed local upload endpoint for non-production development',
  })
  async uploadLocal(
    @Query() query: LocalStorageQueryDto,
    @Req() req: RawBodyRequest<Request>,
  ) {
    this.storage.verifyLocalToken('put', query.key, query.exp, query.sig);
    const payload = await readBinaryBody(req);
    await this.storage.writeLocalObject(query.key, payload);
    return { uploaded: true };
  }

  @Get('storage/download')
  @Public()
  @ApiOperation({
    summary: 'Signed local download endpoint for non-production development',
  })
  async downloadLocal(
    @Query() query: LocalStorageQueryDto,
    @Res() res: Response,
  ) {
    this.storage.verifyLocalToken('get', query.key, query.exp, query.sig);
    const payload = await this.storage.readLocalObject(query.key);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(payload);
  }
}
