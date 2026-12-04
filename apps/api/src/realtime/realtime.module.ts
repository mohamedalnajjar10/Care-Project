import { Global, Module } from '@nestjs/common';
import { RedisModule } from '../redis/redis.module';
import { WsTicketService } from './ws-ticket.service';

@Global()
@Module({
  imports: [RedisModule],
  providers: [WsTicketService],
  exports: [WsTicketService],
})
export class RealtimeModule {}
