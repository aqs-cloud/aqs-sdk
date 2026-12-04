import { describe, expect, test } from 'bun:test';
import { StreamResetError } from '../src/errors';
import { FRAME, INITIAL_WINDOW, MAX_OPEN, encodeFrame, parseFrame, type Stream } from '../src/mux';
import { readN, sessionPair } from './helpers';

const echo = (st: Stream) => {
  void st.accept('10.0.0.1:7');
  void st.readable.pipeTo(st.writable).catch(() => {});
};

describe('mux', () => {
  test('frames round-trip and bad frames are refused', () => {
    const f = parseFrame(encodeFrame(FRAME.data, 7, new Uint8Array([1, 2])));
    expect([f.type, f.id, [...f.payload]]).toEqual([3, 7, [1, 2]]);
    expect(() => parseFrame(new Uint8Array([10, 0, 0, 0, 0, 1]))).toThrow();
    expect(() => parseFrame(new Uint8Array([3, 1, 0, 0, 0, 1]))).toThrow();
    expect(() => parseFrame(new Uint8Array([3, 0]))).toThrow();
  });

  test('open, accept, echo, half-close', async () => {
    const { a } = sessionPair(echo);
    const st = await a.open({ host: 'db', port: 7 });
    expect(st.remote).toBe('10.0.0.1:7');
    const w = st.writable.getWriter();
    await w.write(new TextEncoder().encode('ping'));
    await w.close();
    expect(new TextDecoder().decode(await readN(st.readable, 100))).toBe('ping');
    await st.closed;
    expect(a.numStreams).toBe(0);
  });

  test('back-pressure: a sender stops at the window until the reader reads', async () => {
    let peer!: Stream;
    const { a } = sessionPair((st) => {
      peer = st;
      void st.accept('x:1');
    });
    const st = await a.open({ host: 'h', port: 1 });
    const w = st.writable.getWriter();
    let written = 0;
    const big = new Uint8Array(INITIAL_WINDOW * 2);
    const writing = w.write(big).then(() => (written = big.length));
    await Bun.sleep(30);
    expect(written).toBe(0); // blocked: nobody reads on the other side
    const got = await readN(peer.readable, big.length);
    await writing;
    expect(got.length).toBe(big.length);
  });

  test('reset from the responder fails the open with the code', async () => {
    const { a } = sessionPair((st) => st.reset('denied', 'no rule'));
    const err = await a.open({ host: 'h', port: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(StreamResetError);
    expect([err.resetCode, err.code]).toEqual(['denied', 'link_refused']);
  });

  test('open timeout and abort', async () => {
    const { a } = sessionPair(() => {});
    const t = await a.open({ host: 'h', port: 1 }, { timeoutMs: 20 }).catch((e) => e);
    expect(t.code).toBe('timeout');
    const ac = new AbortController();
    const p = a.open({ host: 'h', port: 1 }, { signal: ac.signal }).catch((e) => e);
    ac.abort();
    expect((await p).code).toBe('aborted');
  });

  test('a tampered record ends the session for every stream', async () => {
    let tamper = false;
    const { a, b } = sessionPair(echo, (dir, m) => {
      if (tamper && dir === 'i2r') {
        const c = m.slice();
        c[c.length - 1] ^= 1;
        return c;
      }
      return m;
    });
    const st = await a.open({ host: 'h', port: 1 });
    tamper = true;
    await st.write(new Uint8Array([1])).catch(() => {});
    await Bun.sleep(10);
    expect(b.error).not.toBeNull();
  });

  test('go-away ends the other side with its code; ping measures rtt', async () => {
    let rtt = -1;
    const { a, b } = sessionPair(echo);
    (a as any).opts.onRtt = (ms: number) => (rtt = ms);
    a.ping();
    await Bun.sleep(10);
    expect(rtt).toBeGreaterThanOrEqual(0);
    b.close('going_away', 'agent stopping');
    const err = await a.done;
    expect((err as StreamResetError).resetCode).toBe('going_away');
  });

  test(`at most ${MAX_OPEN} streams per session`, async () => {
    const { a } = sessionPair((st) => void st.accept('x:1'));
    const all = await Promise.all(Array.from({ length: MAX_OPEN }, () => a.open({ host: 'h', port: 1 })));
    const err = await a.open({ host: 'h', port: 1 }).catch((e) => e);
    expect(err.code).toBe('session_limit');
    for (const s of all) s.reset();
  });
});
