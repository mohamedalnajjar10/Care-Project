import type { RedisService } from '../redis/redis.service';
import { WsTicketService } from './ws-ticket.service';

describe('WsTicketService', () => {
  it('issues and consumes single-use tickets in Redis when ready', async () => {
    const set = jest.fn().mockResolvedValue('OK');
    const getdel = jest
      .fn()
      .mockResolvedValueOnce('user-1')
      .mockResolvedValueOnce(null);
    const service = new WsTicketService({
      client: { status: 'ready', set, getdel },
    } as unknown as RedisService);

    const { ticket, expiresInSeconds } = await service.issueTicket('user-1');
    expect(expiresInSeconds).toBe(60);
    expect(ticket).toMatch(/^[a-f0-9]{48}$/);
    await expect(service.consumeTicket(ticket)).resolves.toBe('user-1');
    await expect(service.consumeTicket(ticket)).resolves.toBeNull();
  });

  it('falls back to local single-use tickets when Redis is disabled', async () => {
    const service = new WsTicketService({} as RedisService);
    const { ticket } = await service.issueTicket('user-2');
    await expect(service.consumeTicket(ticket)).resolves.toBe('user-2');
    await expect(service.consumeTicket(ticket)).resolves.toBeNull();
  });

  it('rejects malformed tickets', async () => {
    const service = new WsTicketService({} as RedisService);
    await expect(service.consumeTicket('bad-ticket')).resolves.toBeNull();
  });
});
