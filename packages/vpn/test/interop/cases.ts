/**
 * Interop cases: the SDK's public API against the real Go hub, relay and agent stream acceptor.
 * Driven by hubfly-vpn/test/interop (go test ./test/interop/...), which starts the lab and passes:
 *
 *   HFV_HUB, HFV_KEY (tag "sdk"), HFV_LIM_KEY (network with sdk_sessions = 1), HFV_ROOT (root JSON),
 *   HFV_CTL (lab control: /link/remove, /link/restore, /hub/restart), HFV_DOMAIN,
 *   HFV_PORT_HTTP, HFV_PORT_HTTPS, HFV_PORT_ECHO (on node "web"), HFV_PORT_LOCAL (127.0.0.1 on "db").
 *
 * argv[2] is the crypto backend: "noble" (forced) or "auto" (WebCrypto where available).
 * Prints one `RESULT {json}` line per case; exits 1 when a case failed.
 * Runs under bun as is and under Node 20+ once bundled (`bun build --target=node`).
 */
import { connect, cryptoBackends, setCryptoBackend, VpnError, type Vpn } from '../../src/index';

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: run through hubfly-vpn/test/interop`);
  return v;
};
const HUB = env('HFV_HUB');
const KEY = env('HFV_KEY');
const LIM_KEY = env('HFV_LIM_KEY');
const ROOT = JSON.parse(env('HFV_ROOT'));
const CTL = env('HFV_CTL');
const DOMAIN = env('HFV_DOMAIN');
const P_HTTP = Number(env('HFV_PORT_HTTP'));
const P_HTTPS = Number(env('HFV_PORT_HTTPS'));
const P_ECHO = Number(env('HFV_PORT_ECHO'));
const P_LOCAL = Number(env('HFV_PORT_LOCAL'));
const backend = (process.argv[2] ?? 'auto') as 'auto' | 'noble';

/** With HFV_DEBUG set, a WebSocket that logs the carrier's opens, closes and text frames to stderr. */
const WS: typeof WebSocket | undefined = process.env.HFV_DEBUG
  ? (class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const t0 = Date.now();
        console.error(`ws ${url} opening`);
        this.addEventListener('open', () => console.error(`ws open +${Date.now() - t0}ms`));
        this.addEventListener('close', (e) => console.error(`ws close ${e.code} ${e.reason} +${Date.now() - t0}ms`));
        this.addEventListener('message', (e) => typeof e.data === 'string' && console.error(`ws text ${e.data.slice(0, 200)}`));
      }
    } as typeof WebSocket)
  : undefined;
setCryptoBackend(backend);

let failed = false;
function report(c: string, ok: boolean, ms: number, detail = '', data?: unknown): void {
  if (!ok) failed = true;
  console.log('RESULT ' + JSON.stringify({ case: c, ok, ms: Math.round(ms * 10) / 10, detail, data }));
}

async function run(name: string, fn: () => Promise<{ detail?: string; data?: unknown } | void>): Promise<void> {
  const t0 = performance.now();
  try {
    const r = (await withTimeout(fn(), 120_000, name)) || {};
    report(name, true, performance.now() - t0, r.detail ?? '', r.data);
  } catch (e) {
    const err = e as Error & { code?: string; detail?: string };
    report(name, false, performance.now() - t0, `${err?.name}: ${err?.message}${err?.code ? ` [${err.code}/${err.detail}]` : ''}`);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`${what}: no answer within ${ms} ms`)), ms);
    }),
  ]);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function ctl(path: string): Promise<void> {
  const res = await fetch(CTL + path, { method: 'POST' });
  assert(res.ok, `lab control ${path}: ${res.status}`);
}

/** Expects `fn` to fail with a VpnError of `code`. */
async function expectError(fn: () => Promise<unknown>, codes: string[]): Promise<{ detail: string }> {
  try {
    const r = (await fn()) as { close?: () => void };
    r?.close?.();
  } catch (e) {
    assert(e instanceof VpnError, `not a VpnError: ${(e as Error)?.name}: ${(e as Error)?.message}`);
    assert(codes.includes(e.code), `code ${e.code} (${e.detail}: ${e.message}), want ${codes.join(' or ')}`);
    return { detail: `${e.code}/${e.detail ?? ''}` };
  }
  throw new Error(`succeeded, want ${codes.join(' or ')}`);
}

function pattern(n: number, seed: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(new ArrayBuffer(n));
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    b[i] = x & 0xff;
  }
  return b;
}

async function sha256(chunks: Uint8Array[]): Promise<string> {
  let n = 0;
  for (const c of chunks) n += c.length;
  const all = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Writes `data` in `chunk`-sized pieces while reading the echo back; resolves to what came back. */
async function echoThrough(vpn: Vpn, data: Uint8Array, chunk: number): Promise<{ back: Uint8Array[]; maxAhead: number }> {
  const sock = await vpn.socket('web', P_ECHO);
  const writer = sock.writable.getWriter();
  let written = 0;
  let read = 0;
  let maxAhead = 0;
  const back: Uint8Array[] = [];
  const reading = (async () => {
    const reader = sock.readable.getReader();
    while (read < data.length) {
      const { value, done } = await reader.read();
      if (done) break;
      back.push(value.slice());
      read += value.length;
    }
    reader.releaseLock();
  })();
  for (let o = 0; o < data.length; o += chunk) {
    await writer.ready; // back-pressure: waits while the stream window is full
    await writer.write(data.subarray(o, Math.min(o + chunk, data.length)));
    written = Math.min(o + chunk, data.length);
    maxAhead = Math.max(maxAhead, written - read);
  }
  await reading;
  await writer.close().catch(() => {});
  sock.close();
  return { back, maxAhead };
}

async function main(): Promise<void> {
  const backends = await cryptoBackends();
  const rt = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : `node ${process.versions.node}`;
  let vpn!: Vpn;

  await run('connect', async () => {
    const t0 = performance.now();
    vpn = await connect({ key: KEY, hub: HUB, root: ROOT, name: 'interop', WebSocket: WS });
    const connectMs = performance.now() - t0;
    const st = vpn.status();
    assert(st.state === 'connected', `state ${st.state}`);
    const names = vpn.nodes().map((n) => n.name).sort();
    assert(names.includes('web') && names.includes('db'), `nodes ${names}`);
    assert(!names.includes('lonely'), 'a node without a link is in the map');
    const t1 = performance.now();
    const res = await vpn.fetch(`http://web:${P_HTTP}/first`);
    await res.text();
    const firstMs = performance.now() - t1;
    return { detail: `${rt}, ${backend}`, data: { connect_ms: Math.round(connectMs), first_stream_ms: Math.round(firstMs), backends, node: st.name, domain: st.domain } };
  });
  if (!vpn) {
    process.exit(1);
  }

  await run('fetch_get', async () => {
    const res = await vpn.fetch(`http://web.${DOMAIN}:${P_HTTP}/hello?x=1`);
    assert(res.status === 200, `status ${res.status}`);
    const j = (await res.json()) as { path: string; method: string };
    assert(j.path === '/hello' && j.method === 'GET', JSON.stringify(j));
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) await (await vpn.fetch(`http://web:${P_HTTP}/n${i}`)).text();
    return { data: { keepalive_get_ms: Math.round((performance.now() - t0) / 20) } };
  });

  await run('fetch_post_large', async () => {
    const body = pattern(8 << 20, 7);
    const t0 = performance.now();
    const res = await vpn.fetch(`http://web:${P_HTTP}/echo`, { method: 'POST', body });
    const back = new Uint8Array(await res.arrayBuffer());
    const ms = performance.now() - t0;
    assert(res.headers.get('x-method') === 'POST', 'method');
    assert(back.length === body.length, `got ${back.length} bytes`);
    assert((await sha256([back])) === (await sha256([body])), 'body differs');
    return { data: { bytes: body.length, roundtrip_mbit_s: Math.round(((2 * body.length * 8) / (ms / 1000)) / 1e6) } };
  });

  await run('fetch_streamed', async () => {
    const t0 = performance.now();
    const res = await vpn.fetch(`http://web:${P_HTTP}/stream`);
    const reader = res.body!.getReader();
    let first = -1;
    let text = '';
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (first < 0) first = performance.now() - t0;
      text += dec.decode(value, { stream: true });
    }
    const total = performance.now() - t0;
    assert(text.split(';').filter(Boolean).length === 10, `got ${text}`);
    assert(first < total - 500, `first byte at ${first} ms of ${total} ms: not streamed`);
    return { data: { first_chunk_ms: Math.round(first), total_ms: Math.round(total) } };
  });

  await run('fetch_https', async () => {
    const res = await vpn.fetch(`https://web:${P_HTTPS}/secure`);
    assert(res.status === 200, `status ${res.status}`);
    const j = (await res.json()) as { tls: boolean; path: string };
    assert(j.tls && j.path === '/secure', JSON.stringify(j));
  });

  await run('socket_echo_50mb', async () => {
    const data = pattern(50 << 20, 99);
    const rss0 = process.memoryUsage().rss;
    const t0 = performance.now();
    const { back, maxAhead } = await echoThrough(vpn, data, 256 << 10);
    const ms = performance.now() - t0;
    const rss = process.memoryUsage().rss - rss0;
    assert((await sha256(back)) === (await sha256([data])), 'echo differs');
    // 256 KiB window each way plus the chunk in flight: the writer must have been held back.
    assert(maxAhead <= 2 << 20, `the writer ran ${maxAhead} bytes ahead of the echo: no back-pressure`);
    return { data: { mbit_s_each_way: Math.round(((data.length * 8) / (ms / 1000)) / 1e6), max_ahead_kib: Math.round(maxAhead / 1024), rss_growth_mib: Math.round(rss / 1048576) } };
  });

  await run('concurrent_200', async () => {
    const t0 = performance.now();
    const done = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const data = pattern(32 << 10, i + 1);
        const { back } = await echoThrough(vpn, data, 8 << 10);
        return (await sha256(back)) === (await sha256([data]));
      }),
    );
    const ok = done.filter(Boolean).length;
    assert(ok === 200, `${ok} of 200 streams echoed correctly`);
    return { data: { total_ms: Math.round(performance.now() - t0) } };
  });

  await run('refuse_port', () => expectError(() => vpn.socket('web', 9), ['link_refused']));
  await run('refuse_no_link', () => expectError(() => vpn.socket('lonely', P_HTTP), ['name_unknown', 'link_refused']));
  await run('refuse_localhost', () => expectError(() => vpn.socket('localhost', P_LOCAL, { via: 'web' }), ['blocked']));
  await run('localhost_allowed', async () => {
    const res = await vpn.fetch(`http://localhost:${P_LOCAL}/`, { via: 'db' });
    const text = await res.text();
    assert(text === 'db-local', `got ${text}`);
  });
  await run('refuse_blocked', async () => {
    const a = await expectError(() => vpn.socket('169.254.169.254', 80, { via: 'web' }), ['blocked']);
    const b = await expectError(() => vpn.socket('224.0.0.1', 80, { via: 'web' }), ['blocked']);
    return { detail: `${a.detail}, ${b.detail}` };
  });
  await run('refuse_unknown', async () => {
    const a = await expectError(() => vpn.socket('no-such-node', 80), ['name_unknown']);
    const b = await expectError(() => vpn.socket('no-such-host.invalid', 80, { via: 'web' }), ['name_unknown']);
    return { detail: `${a.detail}, ${b.detail}` };
  });

  await run('link_removed', async () => {
    const sock = await vpn.socket('web', P_ECHO);
    const writer = sock.writable.getWriter();
    await writer.write(new Uint8Array([1, 2, 3]));
    const reader = sock.readable.getReader();
    await reader.read();
    const t0 = performance.now();
    await ctl('/link/remove');
    let restored = false;
    try {
    let cutMs = -1;
    let how = '';
    try {
      const cut = (async () => {
        for (;;) {
          const { done } = await reader.read();
          if (done) return 'eof';
        }
      })();
      how = await withTimeout(cut, 10_000, 'stream after link removal');
    } catch (e) {
      how = e instanceof VpnError ? `${e.code}/${e.detail}` : String((e as Error).message);
      if (!(e instanceof VpnError)) throw e;
    }
    cutMs = performance.now() - t0;
    const after = await expectError(() => vpn.socket('web', P_ECHO), ['link_refused', 'name_unknown']);
    await ctl('/link/restore');
    restored = true;
    // The SDK learns the restored link by refresh (it has no node session).
    const back = performance.now();
    for (;;) {
      try {
        const s = await vpn.socket('web', P_ECHO);
        s.close();
        break;
      } catch (e) {
        if (performance.now() - back > 30_000) throw e;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    return { detail: `cut by ${how}; new opens ${after.detail}`, data: { cut_ms: Math.round(cutMs), restored_ms: Math.round(performance.now() - back) } };
    } finally {
      if (!restored) await ctl('/link/restore');
    }
  });

  /** Restarts (or wipes) the hub through the lab and waits until a fetch to web works again. */
  async function survive(path: string): Promise<{ detail: string; data: Record<string, unknown>; before: string; after: string }> {
    const states: string[] = [];
    const off = vpn.on('state', (s) => states.push(s));
    const before = vpn.status().nodeId;
    const t0 = performance.now();
    await ctl(path);
    const restartMs = performance.now() - t0;
    const t1 = performance.now();
    let attempts = 0;
    try {
      for (;;) {
        attempts++;
        try {
          const res = await vpn.fetch(`http://web:${P_HTTP}/after-restart`);
          const j = (await res.json()) as { path: string };
          assert(j.path === '/after-restart', JSON.stringify(j));
          break;
        } catch (e) {
          if (performance.now() - t1 > 60_000) throw new Error(`${(e as Error).message}; states ${states.join('>')}; state ${vpn.status().state}`);
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    } finally {
      off();
    }
    const after = vpn.status().nodeId;
    return { before, after, detail: `states ${states.join('>') || '(none)'}`, data: { restart_ms: Math.round(restartMs), back_ms: Math.round(performance.now() - t1), attempts } };
  }

  await run('hub_restart', async () => {
    const r = await survive('/hub/restart');
    assert(r.after === r.before, `the SDK node changed across a hub restart: ${r.before} -> ${r.after}`);
    return { detail: `${r.detail}; same node`, data: r.data };
  });

  await run('hub_forgot_node', async () => {
    const r = await survive('/hub/wipe');
    assert(r.after !== r.before, 'the node id did not change, yet the hub forgot it');
    return { detail: `${r.detail}; enrolled again as a new node`, data: r.data };
  });

  await run('session_limit', async () => {
    const first = await connect({ key: LIM_KEY, hub: HUB, root: ROOT, name: 'lim-a' });
    try {
      const r = await expectError(() => connect({ key: LIM_KEY, hub: HUB, root: ROOT, name: 'lim-b' }), ['enroll_refused', 'session_limit']);
      assert(r.detail.endsWith('limit_reached'), `detail ${r.detail}`);
      return { detail: r.detail };
    } finally {
      await first.close();
    }
  });

  await vpn.close();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
