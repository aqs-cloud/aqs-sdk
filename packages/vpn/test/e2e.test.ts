/**
 * End to end against the in-process fake hub, relay and target agent (test/fake-hub.ts): enroll,
 * trust verification, carrier, HFPQ, sealed streams, fetch and sockets, with each crypto backend.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { connect, setCryptoBackend, VpnError, type Vpn } from '../src/index';
import { type FakeHub, startFakeHub } from './fake-hub';

const KEY = 'hfvk_abc2def3_' + 'a'.repeat(40);
const PERM_KEY = 'hfvk_permanen_' + 'b'.repeat(40);

let http: ReturnType<typeof Bun.serve>;
let echo: { port: number; stop(closeActive?: boolean): void };

beforeAll(() => {
  http = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === '/echo') return new Response(await req.arrayBuffer(), { headers: { 'x-method': req.method, 'x-len': req.headers.get('content-length') ?? 'chunked' } });
      if (u.pathname === '/big') return new Response(new Uint8Array(1_500_000).map((_, i) => i % 251));
      if (u.pathname === '/chunked') return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('one,')); c.enqueue(new TextEncoder().encode('two')); c.close(); } }));
      if (u.pathname === '/redirect') return Response.redirect(`http://${u.host}/echo`, 302);
      if (u.pathname === '/gzip') return new Response(Bun.gzipSync(new TextEncoder().encode('compressed hello')), { headers: { 'content-encoding': 'gzip' } });
      return Response.json({ path: u.pathname, host: req.headers.get('host'), q: u.search });
    },
  });
  echo = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data: (s, d) => void s.write(d) },
  });
});

afterAll(() => {
  http.stop(true);
  echo.stop(true);
  setCryptoBackend('auto');
});

async function readAll(r: ReadableStream<Uint8Array>, n: number): Promise<Uint8Array> {
  const reader = r.getReader();
  const out = new Uint8Array(n);
  let o = 0;
  while (o < n) {
    const { value, done } = await reader.read();
    if (done) break;
    out.set(value, o);
    o += value.length;
  }
  reader.releaseLock();
  return out.subarray(0, o);
}

for (const backend of ['noble', 'webcrypto'] as const) {
  describe(`e2e (${backend})`, () => {
    let hub: FakeHub;
    let vpn: Vpn;

    beforeAll(async () => {
      setCryptoBackend(backend);
      hub = await startFakeHub({ allowPorts: [http.port!, echo.port] });
      vpn = await connect({ key: KEY, hub: hub.url, root: hub.root, name: 'vercel-fn' });
    });
    afterAll(async () => {
      await vpn?.close();
      hub?.stop();
    });

    test('connect verifies the chain and lists the nodes', () => {
      const st = vpn.status();
      expect(st.state).toBe('connected');
      expect(st.networkId).toBe(hub.networkId);
      expect(st.lifetime).toBe('ephemeral');
      expect(st.crypto.mlkem).toBe(backend);
      expect(vpn.nodes()).toEqual([expect.objectContaining({ id: hub.target.node_id, name: 'db-server', fqdn: `db-server.${hub.domain}` })]);
      expect(vpn.identity()).toBeNull();
    });

    test('fetch GET with keep-alive reuse', async () => {
      const a = await vpn.fetch(`http://db-server:${http.port}/hello?x=1`);
      expect(a.status).toBe(200);
      expect(await a.json()).toEqual({ path: '/hello', host: `db-server:${http.port}`, q: '?x=1' });
      const opens = hub.stats.opens.length;
      const b = await vpn.fetch(`http://db-server.${hub.domain}:${http.port}/again`);
      expect((await b.json()).path).toBe('/again');
      const c = await vpn.fetch(`http://db-server:${http.port}/third`);
      await c.text();
      expect(hub.stats.opens.length).toBeLessThanOrEqual(opens + 1); // the db-server origin was reused
    });

    test('fetch POST bodies: fixed length and streamed (chunked)', async () => {
      const r1 = await vpn.fetch(`http://db-server:${http.port}/echo`, { method: 'POST', body: 'hello body' });
      expect(r1.headers.get('x-len')).toBe('10');
      expect(await r1.text()).toBe('hello body');
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('part1-'));
          c.enqueue(new TextEncoder().encode('part2'));
          c.close();
        },
      });
      const r2 = await vpn.fetch(`http://db-server:${http.port}/echo`, { method: 'PUT', body });
      expect(await r2.text()).toBe('part1-part2');
    });

    test('fetch large and chunked responses, gzip, redirects off by default', async () => {
      const big = new Uint8Array(await (await vpn.fetch(`http://db-server:${http.port}/big`)).arrayBuffer());
      expect(big.length).toBe(1_500_000);
      expect(big[1000]).toBe(1000 % 251);
      expect(await (await vpn.fetch(`http://db-server:${http.port}/chunked`)).text()).toBe('one,two');
      expect(await (await vpn.fetch(`http://db-server:${http.port}/gzip`)).text()).toBe('compressed hello');
      const manual = await vpn.fetch(`http://db-server:${http.port}/redirect`);
      expect(manual.status).toBe(302);
      await manual.text();
      const followed = await vpn.fetch(`http://db-server:${http.port}/redirect`, { redirect: 'follow' });
      expect(followed.status).toBe(200);
      expect(followed.headers.get('x-method')).toBe('GET');
    });

    test('socket: duplex echo with back-pressure across windows', async () => {
      const s = await vpn.socket('db-server', echo.port);
      expect(s.remoteAddress).toBe(`127.0.0.1:${echo.port}`);
      const data = new Uint8Array(700_000).map((_, i) => (i * 7) % 256);
      const w = s.writable.getWriter();
      const reading = readAll(s.readable, data.length);
      await w.write(data);
      const got = await reading;
      expect(got.length).toBe(data.length);
      expect(Buffer.compare(Buffer.from(got), Buffer.from(data))).toBe(0);
      await w.close();
      s.close();
    });

    test('typed errors: link refused, name unknown, offline target, abort', async () => {
      const denied = await vpn.socket('db-server', 1).catch((e) => e);
      expect(denied).toBeInstanceOf(VpnError);
      expect(denied.code).toBe('link_refused');
      expect(denied.detail).toBe('denied');
      const unknown = await vpn.fetch('http://nowhere:80/').catch((e) => e);
      expect(unknown.code).toBe('name_unknown');
      const ac = new AbortController();
      ac.abort(new Error('stop'));
      const aborted = await vpn.fetch(`http://db-server:${http.port}/x`, { signal: ac.signal }).catch((e) => e);
      expect(aborted.message).toBe('stop');
      const st = vpn.stats();
      expect(st.sessions).toBeGreaterThanOrEqual(1);
      expect(st.streamsOpened).toBeGreaterThanOrEqual(2);
      expect(st.streamErrors).toBeGreaterThanOrEqual(1);
      expect(st.bytesReceived).toBeGreaterThan(1_500_000);
      expect(st.targets[hub.target.node_id].handshakeMs).not.toBeNull();
    });
  });
}

describe('e2e lifecycle', () => {
  test('a refused key is a typed error', async () => {
    const hub = await startFakeHub({ refuse: 'key_expired' });
    const err = await connect({ key: KEY, hub: hub.url, root: hub.root }).catch((e) => e);
    expect(err).toBeInstanceOf(VpnError);
    expect(err.code).toBe('enroll_refused');
    expect(err.detail).toBe('key_expired');
    hub.stop();
  });

  test('a chain under another root is refused', async () => {
    const hub = await startFakeHub();
    const other = await startFakeHub();
    const err = await connect({ key: KEY, hub: hub.url, root: other.root }).catch((e) => e);
    expect(err.code).toBe('trust');
    hub.stop();
    other.stop();
  });

  test('Reject 1 (map not there yet) is retried', async () => {
    const hub = await startFakeHub({ rejectFirst: 2 });
    const vpn = await connect({ key: KEY, hub: hub.url, root: hub.root });
    const s = await vpn.socket('db-server', echo.port);
    expect(hub.stats.inits).toBeGreaterThanOrEqual(3);
    s.close();
    await vpn.close();
    hub.stop();
  });

  test('offline target is target_unreachable', async () => {
    const hub = await startFakeHub();
    const vpn = await connect({ key: KEY, hub: hub.url, root: hub.root });
    hub.setTargetOffline(true);
    const err = await vpn.socket('db-server', echo.port).catch((e) => e);
    expect(err.code).toBe('target_unreachable');
    await vpn.close();
    hub.stop();
  });

  test('stored identity: export, then connect again through /v1/refresh', async () => {
    const hub = await startFakeHub();
    const first = await connect({ key: PERM_KEY, hub: hub.url, root: hub.root, name: 'worker' });
    const id = first.identity();
    expect(id?.node_id).toBe(first.status().nodeId);
    await first.close();
    const again = await connect({ identity: JSON.stringify(id), root: hub.root });
    expect(hub.stats.enrolls).toBe(1);
    expect(hub.stats.refreshes).toBe(1);
    expect(again.status().nodeId).toBe(id!.node_id);
    const s = await again.socket('db-server', echo.port);
    s.close();
    await again.close();
    hub.stop();
  });

  test('reconnects after the relay drops the carrier, with state events', async () => {
    const hub = await startFakeHub();
    const vpn = await connect({ key: KEY, hub: hub.url, root: hub.root });
    const states: string[] = [];
    vpn.on('state', (s) => states.push(s));
    hub.dropCarriers();
    await Bun.sleep(1500);
    expect(states).toEqual(['reconnecting', 'connected']);
    const s = await vpn.socket('db-server', echo.port);
    const w = s.writable.getWriter();
    const reading = readAll(s.readable, 5);
    await w.write(new TextEncoder().encode('again'));
    expect(new TextDecoder().decode(await reading)).toBe('again');
    s.close();
    await vpn.close();
    expect(vpn.status().state).toBe('closed');
    hub.stop();
  });

  test('enrolls again when the relay refuses the carrier as unauthorized (the hub forgot the node)', async () => {
    const hub = await startFakeHub();
    const vpn = await connect({ key: KEY, hub: hub.url, root: hub.root });
    const before = vpn.status().nodeId;
    const warm = await vpn.socket('db-server', echo.port);
    warm.close();
    hub.nodes.delete(before);
    hub.dropCarriers();
    for (let i = 0; i < 40 && vpn.status().nodeId === before; i++) await Bun.sleep(100);
    expect(vpn.status().nodeId).not.toBe(before);
    expect(vpn.status().state).toBe('connected');
    expect(hub.stats.enrolls).toBe(2);
    const s = await vpn.socket('db-server', echo.port);
    const w = s.writable.getWriter();
    const reading = readAll(s.readable, 5);
    await w.write(new TextEncoder().encode('fresh'));
    expect(new TextDecoder().decode(await reading)).toBe('fresh');
    s.close();
    await vpn.close();
    hub.stop();
  });
});
