/** HTTP/1.1 over streams against raw responses written by an in-memory target. */
import { describe, expect, test } from 'bun:test';
import { HttpClient } from '../src/fetch';
import type { Stream } from '../src/mux';
import { sessionPair } from './helpers';

const enc = new TextEncoder();

/** A target that answers each request head with the raw bytes `answer(head)` gives. */
function rawServer(answer: (head: string, n: number) => string | Uint8Array | null) {
  let opens = 0;
  const { a } = sessionPair((st: Stream) => {
    opens++;
    void st.accept('10.0.0.1:80');
    void (async () => {
      const r = st.readable.getReader();
      let buf = '';
      let n = 0;
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
        let i: number;
        while ((i = buf.indexOf('\r\n\r\n')) >= 0) {
          const head = buf.slice(0, i);
          const len = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
          if (buf.length < i + 4 + len) break;
          buf = buf.slice(i + 4 + len);
          const out = answer(head, n++);
          if (out === null) {
            await st.closeWrite();
            return;
          }
          await st.write(typeof out === 'string' ? enc.encode(out) : out);
          if (/connection: close/i.test(typeof out === 'string' ? out : '')) {
            await st.closeWrite();
            return;
          }
        }
      }
      await st.closeWrite().catch(() => {});
    })().catch(() => {}); // the client may reset the stream
  });
  const client = new HttpClient({ openStream: async (req) => ({ stream: await a.open(req), node: 'n1' }) });
  return { client, opens: () => opens };
}

describe('fetch over a stream', () => {
  test('content-length, keep-alive reuse, request head', async () => {
    const heads: string[] = [];
    const { client, opens } = rawServer((h) => {
      heads.push(h);
      return 'HTTP/1.1 200 OK\r\ncontent-length: 2\r\nx-a: 1\r\nset-cookie: a=1\r\nset-cookie: b=2\r\n\r\nok';
    });
    const r = await client.fetch('http://db:8080/p?q=1', { headers: { authorization: 'Bearer t' } });
    expect([r.status, r.statusText, await r.text(), r.headers.get('x-a')]).toEqual([200, 'OK', 'ok', '1']);
    expect(r.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(r.url).toBe('http://db:8080/p?q=1');
    await (await client.fetch('http://db:8080/two')).text();
    expect(opens()).toBe(1);
    expect(heads[0]).toMatch(/^GET \/p\?q=1 HTTP\/1\.1\r\nhost: db:8080\r\n/);
    expect(heads[0]).toContain('authorization: Bearer t');
  });

  test('chunked with extensions and trailers', async () => {
    const { client } = rawServer(() => 'HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3;x=y\r\nabc\r\n2\r\nde\r\n0\r\nx-trailer: 1\r\n\r\n');
    expect(await (await client.fetch('http://db/')).text()).toBe('abcde');
  });

  test('until-close bodies, HEAD and 204 have no body, 1xx skipped', async () => {
    const close = rawServer(() => 'HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nall of it');
    expect(await (await close.client.fetch('http://db/')).text()).toBe('all of it');
    const head = rawServer(() => 'HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n');
    const h = await head.client.fetch('http://db/', { method: 'HEAD' });
    expect([h.status, h.body]).toEqual([200, null]);
    const nc = rawServer(() => 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n');
    expect((await nc.client.fetch('http://db/', { method: 'DELETE' })).status).toBe(204);
  });

  test('a stale keep-alive connection is retried once on a new stream', async () => {
    const { client, opens } = rawServer((_h, n) => (n === 0 ? 'HTTP/1.1 200 OK\r\ncontent-length: 1\r\n\r\na' : null));
    await (await client.fetch('http://db/')).text();
    await Bun.sleep(5);
    const r = await client.fetch('http://db/');
    expect(await r.text()).toBe('a');
    expect(opens()).toBe(2);
  });

  test('bad responses are protocol errors', async () => {
    const { client } = rawServer(() => 'SMTP ready\r\n\r\n');
    const err = await client.fetch('http://db/').catch((e) => e);
    expect(err.code).toBe('protocol');
  });
});
