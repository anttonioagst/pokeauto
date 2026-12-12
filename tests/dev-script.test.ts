import net from 'node:net';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { findFreePort } from '../scripts/dev.mjs';

const listen = (port: number) =>
  new Promise<net.Server>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen({ port, host: '127.0.0.1', exclusive: true }, () => resolve(srv));
  });
const close = (srv: net.Server) => new Promise<void>((res) => srv.close(() => res()));

describe('findFreePort', () => {
  it('skips an occupied start port and returns a free one', async () => {
    const busy = await listen(0);
    const busyPort = (busy.address() as net.AddressInfo).port;
    try {
      const port: number = await findFreePort(busyPort, '127.0.0.1');
      expect(port).not.toBe(busyPort);
      expect(port).toBeGreaterThan(0);
      // the returned port must really be bindable (and was released by findFreePort)
      const probe = await listen(port);
      await close(probe);
    } finally {
      await close(busy);
    }
  });

  it('returns the start port itself when it is free', async () => {
    const tmp = await listen(0);
    const freePort = (tmp.address() as net.AddressInfo).port;
    await close(tmp);
    expect(await findFreePort(freePort, '127.0.0.1')).toBe(freePort);
  });
});
