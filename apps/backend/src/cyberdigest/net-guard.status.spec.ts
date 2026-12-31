import { EventEmitter } from 'events';
import * as https from 'https';
import { createGuardedFetch } from './net-guard';

jest.mock('https', () => ({ request: jest.fn() }));

/** Answers the next request with this status, the way node:https does: the response events fire outside the caller's promise chain. */
function reply(status: number) {
  (https.request as jest.Mock).mockImplementationOnce((_options: unknown, onResponse: (res: any) => void) => {
    const req: any = new EventEmitter();
    req.destroy = jest.fn();
    req.end = () => {
      const res: any = Object.assign(new EventEmitter(), { statusCode: status, headers: {} });
      onResponse(res);
      setImmediate(() => res.emit('end'));
    };
    return req;
  });
}

describe('createGuardedFetch with a status no Response can carry', () => {
  const fetch = createGuardedFetch();

  it.each([101, 600, 999])('rejects %i instead of ending the process', async (status) => {
    reply(status);
    await expect(fetch('https://feed.example/rss')).rejects.toThrow('Invalid response');
  });

  it('still resolves an ordinary reply', async () => {
    reply(503);
    await expect(fetch('https://feed.example/rss')).resolves.toMatchObject({ status: 503 });
  });
});
