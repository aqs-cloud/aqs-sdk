/** The node:net-compatible socket and the http.Agent from @hubfly/vpn/node. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { get } from 'node:http';
import { connect, type Vpn } from '../src/index';
import { connectSocket, createAgent, createSocket } from '../src/node';
import { type FakeHub, startFakeHub } from './fake-hub';

let hub: FakeHub;
let vpn: Vpn;
let echo: { port: number; stop(closeActive?: boolean): void };
let http: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  echo = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: (s, d) => void s.write(d) } });
  http = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('via agent') });
  hub = await startFakeHub();
  vpn = await connect({ key: 'hfvk_abc2def3_' + 'c'.repeat(40), hub: hub.url, root: hub.root });
});
afterAll(async () => {
  await vpn.close();
  hub.stop();
  echo.stop(true);
  http.stop(true);
});

test('connectSocket gives a Duplex with net.Socket manners', async () => {
  const s = await connectSocket(vpn, 'db-server', echo.port);
  expect([s.remoteAddress, s.remotePort, s.readyState]).toEqual(['127.0.0.1', echo.port, 'open']);
  s.setNoDelay(true).setKeepAlive(true);
  const got = new Promise<string>((r) => s.once('data', (d: Buffer) => r(d.toString())));
  s.write('hello duplex');
  expect(await got).toBe('hello duplex');
  s.destroy();
});

test('createSocket is connected by the driver (pg-style stream option)', async () => {
  const s = createSocket(vpn);
  const connected = new Promise<void>((r) => s.once('connect', () => r()));
  s.connect(echo.port, 'db-server');
  await connected;
  const got = new Promise<string>((r) => s.once('data', (d: Buffer) => r(d.toString())));
  s.write(Buffer.from('pg'));
  expect(await got).toBe('pg');
  s.end();
});

test('createSocket reports a refused target as an error event', async () => {
  const s = createSocket(vpn);
  const err = new Promise<Error>((r) => s.once('error', r));
  s.connect(1, 'nowhere');
  expect(((await err) as { code?: string }).code).toBe('name_unknown');
});

test('http.Agent over VPN streams', async () => {
  const agent = createAgent(vpn);
  const body = await new Promise<string>((resolve, reject) => {
    get({ host: 'db-server', port: http.port, path: '/', agent }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve(b));
    }).on('error', reject);
  });
  expect(body).toBe('via agent');
  agent.destroy();
});
