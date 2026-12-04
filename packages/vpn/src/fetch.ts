/**
 * `vpn.fetch`: HTTP/1.1 over a stream. A request writer (Content-Length or chunked, streaming
 * bodies), a response parser (Content-Length, chunked, until-close; gzip and deflate decoded),
 * a keep-alive pool per origin, redirects off unless `redirect: "follow"`, AbortSignal. An
 * `https:` URL asks the target agent to open TLS to the service (the stream itself is already
 * end-to-end encrypted).
 */
import { type Bytes, concat, utf8 } from './bytes';
import { VpnError } from './errors';
import type { OpenRequest, Stream } from './mux';

/** What fetch needs from the client: open a stream to `host:port` on the node that serves `host`. */
export interface StreamOpener {
  openStream(req: OpenRequest & { via?: string }, signal?: AbortSignal): Promise<{ stream: Stream; node: string }>;
}

export interface VpnRequestInit extends RequestInit {
  /** The node that reaches this host when the host is not a node name or mesh address. */
  via?: string;
  /** Agent-side TLS: the name to verify (default the URL's host). */
  serverName?: string;
  /** Agent-side connect timeout, ms. */
  connectTimeoutMs?: number;
}

const IDLE_MS = 30_000;
const MAX_IDLE_PER_ORIGIN = 8;
const MAX_HEAD = 64 * 1024;
const UA = 'hubfly-vpn-sdk/0.1.0';

function latin1(b: Bytes): string {
  let s = '';
  for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, i + 4096));
  return s;
}

/** A buffered reader over a stream's readable side. */
class BufReader {
  buf: Bytes = new Uint8Array(0);
  eof = false;
  constructor(private r: ReadableStreamDefaultReader<Uint8Array>) {}

  async fill(): Promise<boolean> {
    if (this.eof) return false;
    const { value, done } = await this.r.read();
    if (done) {
      this.eof = true;
      return false;
    }
    this.buf = this.buf.length ? concat(this.buf, value) : value;
    return true;
  }

  private indexOf(seq: number[], from = 0): number {
    outer: for (let i = from; i + seq.length <= this.buf.length; i++) {
      for (let j = 0; j < seq.length; j++) if (this.buf[i + j] !== seq[j]) continue outer;
      return i;
    }
    return -1;
  }

  /** Reads up to and including CRLF CRLF; null at a clean EOF before any byte. */
  async head(): Promise<string | null> {
    let from = 0;
    for (;;) {
      const i = this.indexOf([13, 10, 13, 10], from);
      if (i >= 0) {
        const h = latin1(this.buf.subarray(0, i));
        this.buf = this.buf.subarray(i + 4);
        return h;
      }
      from = Math.max(0, this.buf.length - 3);
      if (this.buf.length > MAX_HEAD) throw new VpnError('protocol', 'response head too large');
      if (!(await this.fill())) {
        if (!this.buf.length) return null;
        throw new VpnError('protocol', 'connection closed inside the response head');
      }
    }
  }

  async line(): Promise<string> {
    for (;;) {
      const i = this.indexOf([13, 10]);
      if (i >= 0) {
        const l = latin1(this.buf.subarray(0, i));
        this.buf = this.buf.subarray(i + 2);
        return l;
      }
      if (this.buf.length > 4096) throw new VpnError('protocol', 'line too long');
      if (!(await this.fill())) throw new VpnError('protocol', 'connection closed inside a chunked body');
    }
  }

  /** Up to `max` bytes (at least one), or null at EOF. */
  async some(max: number): Promise<Bytes | null> {
    if (!this.buf.length && !(await this.fill())) return null;
    const n = Math.min(max, this.buf.length);
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  release(): void {
    try {
      this.r.releaseLock();
    } catch {}
  }
}

interface Conn {
  stream: Stream;
  node: string;
  reader: BufReader;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

function unref(t: unknown): void {
  (t as { unref?: () => void })?.unref?.();
}

export class HttpClient {
  private idle = new Map<string, Conn[]>();

  constructor(private opener: StreamOpener) {}

  private take(key: string): Conn | undefined {
    const list = this.idle.get(key);
    while (list?.length) {
      const c = list.pop()!;
      clearTimeout(c.idleTimer);
      if (!c.stream.error && !c.reader.eof) return c;
    }
    return undefined;
  }

  private release(key: string, c: Conn): void {
    let list = this.idle.get(key);
    if (!list) this.idle.set(key, (list = []));
    if (list.length >= MAX_IDLE_PER_ORIGIN) return void c.stream.reset('cancelled', 'pool full');
    c.idleTimer = setTimeout(() => {
      const i = list!.indexOf(c);
      if (i >= 0) list!.splice(i, 1);
      void c.writer.close().catch(() => {});
      c.stream.reset('cancelled', 'idle');
    }, IDLE_MS);
    unref(c.idleTimer);
    list.push(c);
  }

  /** Closes every idle connection. */
  closeIdle(): void {
    for (const list of this.idle.values()) for (const c of list.splice(0)) {
      clearTimeout(c.idleTimer);
      c.stream.reset('cancelled', 'closed');
    }
  }

  async fetch(input: string | URL | Request, init: VpnRequestInit = {}): Promise<Response> {
    let req = new Request(input, init.body instanceof ReadableStream ? ({ ...init, duplex: 'half' } as RequestInit) : init);
    const signal = init.signal ?? req.signal;
    const follow = init.redirect === 'follow';
    let streamed = init.body instanceof ReadableStream || (input instanceof Request && !!input.body && init.body === undefined);
    for (let hop = 0; ; hop++) {
      const res = await this.once(req, init, streamed, signal ?? undefined);
      const loc = res.headers.get('location');
      if (!follow || ![301, 302, 303, 307, 308].includes(res.status) || !loc) return res;
      if (hop >= 20) throw new VpnError('protocol', 'too many redirects');
      await res.body?.cancel().catch(() => {});
      const next = new URL(loc, req.url);
      const toGet = res.status === 303 || ((res.status === 301 || res.status === 302) && req.method === 'POST');
      if (!toGet && streamed) return res; // a streamed body cannot be sent twice
      const headers = new Headers(req.headers);
      if (next.origin !== new URL(req.url).origin) headers.delete('authorization');
      if (toGet) {
        headers.delete('content-type');
        headers.delete('content-length');
      }
      req = new Request(next, { method: toGet ? 'GET' : req.method, headers, body: toGet ? null : await req.arrayBuffer(), redirect: 'manual' });
      streamed = false;
    }
  }

  private async once(req: Request, init: VpnRequestInit, streamed: boolean, signal?: AbortSignal): Promise<Response> {
    const url = new URL(req.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError(`vpn.fetch: unsupported scheme ${url.protocol}`);
    const tls = url.protocol === 'https:';
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port ? Number(url.port) : tls ? 443 : 80;
    const key = `${init.via ?? ''}|${host}|${port}|${tls}|${init.serverName ?? ''}`;
    signal?.throwIfAborted();

    const method = req.method.toUpperCase();
    const body: Bytes | ReadableStream<Uint8Array> | null =
      req.body === null ? null : streamed ? req.body : new Uint8Array(await req.arrayBuffer());

    let conn = this.take(key);
    const reused = !!conn;
    if (!conn) conn = await this.connect({ host, port, tls, server_name: tls ? (init.serverName ?? host) : undefined, timeout_ms: init.connectTimeoutMs, via: init.via }, signal);
    const c = conn;
    const onAbort = () => c.stream.reset('cancelled', 'the request was aborted');
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const head = this.head(req, method, url, body);
      let upload: Promise<void>;
      if (body === null || body instanceof Uint8Array) {
        upload = c.writer.write(body ? concat(head, body) : head);
      } else {
        upload = (async () => {
          await c.writer.write(head);
          const r = body.getReader();
          for (;;) {
            const { value, done } = await r.read();
            if (done) break;
            if (value.length) await c.writer.write(concat(utf8(value.length.toString(16) + '\r\n'), value, utf8('\r\n')));
          }
          await c.writer.write(utf8('0\r\n\r\n'));
        })();
      }
      let uploadDone = false;
      upload = upload.then(() => void (uploadDone = true));
      upload.catch(() => {});

      // Response head; informational answers are skipped.
      let status = 0;
      let statusText = '';
      let headers = new Headers();
      let version = '';
      for (;;) {
        const h = await c.reader.head();
        if (h === null) {
          if (reused) {
            // the server closed an idle keep-alive connection: once more on a new one
            c.stream.reset('cancelled', 'stale');
            signal?.removeEventListener('abort', onAbort);
            return this.once(req, init, streamed, signal);
          }
          throw new VpnError('protocol', 'the server closed the connection without a response');
        }
        const lines = h.split('\r\n');
        const m = /^HTTP\/(1\.[01]) (\d{3})(?: (.*))?$/.exec(lines[0]);
        if (!m) throw new VpnError('protocol', `bad status line: ${lines[0].slice(0, 80)}`);
        version = m[1];
        status = Number(m[2]);
        statusText = m[3] ?? '';
        headers = new Headers();
        for (const l of lines.slice(1)) {
          const i = l.indexOf(':');
          if (i <= 0) continue;
          try {
            headers.append(l.slice(0, i).trim(), l.slice(i + 1).trim());
          } catch {}
        }
        if (status >= 200 || status === 101) break;
      }
      if (status === 101 || status > 599) throw new VpnError('protocol', `unsupported status ${status}`);

      const te = (headers.get('transfer-encoding') ?? '').toLowerCase();
      const cl = headers.get('content-length');
      const noBody = method === 'HEAD' || status === 204 || status === 304;
      const connClose = (headers.get('connection') ?? '').toLowerCase().includes('close') || version === '1.0' || (req.headers.get('connection') ?? '').toLowerCase() === 'close';
      const mode: 'none' | 'chunked' | 'length' | 'close' = noBody ? 'none' : te.includes('chunked') ? 'chunked' : cl !== null ? 'length' : 'close';
      let remaining = mode === 'length' ? Number(cl) : 0;
      if (mode === 'length' && !(Number.isSafeInteger(remaining) && remaining >= 0)) throw new VpnError('protocol', 'bad content-length');

      const finish = (ok: boolean) => {
        signal?.removeEventListener('abort', onAbort);
        if (ok && mode !== 'close' && !connClose && uploadDone && !c.stream.error) this.release(key, c);
        else c.stream.reset('cancelled', 'done');
      };

      if (mode === 'none' || (mode === 'length' && remaining === 0)) {
        finish(true);
        return this.response(null, status, statusText, headers, req.url);
      }

      let chunkLeft = 0;
      let chunkedDone = false;
      const stream = new ReadableStream<Uint8Array>({
        pull: async (ctl) => {
          try {
            if (mode === 'length') {
              const b = await c.reader.some(Math.min(remaining, 64 * 1024));
              if (!b) throw new VpnError('protocol', 'connection closed inside the body');
              remaining -= b.length;
              ctl.enqueue(b.slice());
              if (remaining === 0) {
                ctl.close();
                finish(true);
              }
            } else if (mode === 'close') {
              const b = await c.reader.some(64 * 1024);
              if (!b) {
                ctl.close();
                finish(false);
              } else ctl.enqueue(b.slice());
            } else {
              while (chunkLeft === 0 && !chunkedDone) {
                const size = parseInt((await c.reader.line()).split(';')[0].trim(), 16);
                if (!Number.isFinite(size) || size < 0) throw new VpnError('protocol', 'bad chunk size');
                if (size === 0) {
                  while ((await c.reader.line()) !== '') {} // trailers
                  chunkedDone = true;
                } else chunkLeft = size;
              }
              if (chunkedDone) {
                ctl.close();
                finish(true);
                return;
              }
              const b = await c.reader.some(chunkLeft);
              if (!b) throw new VpnError('protocol', 'connection closed inside a chunk');
              chunkLeft -= b.length;
              ctl.enqueue(b.slice());
              if (chunkLeft === 0 && (await c.reader.line()) !== '') throw new VpnError('protocol', 'bad chunk end');
            }
          } catch (e) {
            finish(false);
            ctl.error(signal?.aborted ? signal.reason : e);
          }
        },
        cancel: () => finish(false),
      });
      return this.response(stream, status, statusText, headers, req.url);
    } catch (e) {
      signal?.removeEventListener('abort', onAbort);
      c.stream.reset('cancelled', 'failed');
      if (signal?.aborted) throw signal.reason;
      throw e;
    }
  }

  private async connect(open: OpenRequest & { via?: string }, signal?: AbortSignal): Promise<Conn> {
    const { stream, node } = await this.opener.openStream(open, signal);
    return { stream, node, reader: new BufReader(stream.readable.getReader()), writer: stream.writable.getWriter() };
  }

  private head(req: Request, method: string, url: URL, body: Bytes | ReadableStream<Uint8Array> | null): Bytes {
    const h = new Headers(req.headers);
    const lines = [`${method} ${url.pathname || '/'}${url.search} HTTP/1.1`, `host: ${url.host}`];
    if (!h.has('user-agent')) h.set('user-agent', UA);
    if (!h.has('accept')) h.set('accept', '*/*');
    if (!h.has('accept-encoding') && typeof DecompressionStream !== 'undefined') h.set('accept-encoding', 'gzip, deflate');
    h.delete('host');
    h.delete('transfer-encoding');
    h.delete('content-length');
    if (body instanceof Uint8Array) h.set('content-length', String(body.length));
    else if (body) h.set('transfer-encoding', 'chunked');
    else if (['POST', 'PUT', 'PATCH'].includes(method)) h.set('content-length', '0');
    h.forEach((v, k) => {
      if (/[\r\n]/.test(v) || /[\r\n:]/.test(k)) throw new TypeError('vpn.fetch: bad header');
      lines.push(`${k}: ${v}`);
    });
    return utf8(lines.join('\r\n') + '\r\n\r\n');
  }

  private response(body: ReadableStream<Uint8Array> | null, status: number, statusText: string, headers: Headers, url: string): Response {
    const enc = (headers.get('content-encoding') ?? '').toLowerCase().trim();
    if (body && (enc === 'gzip' || enc === 'x-gzip' || enc === 'deflate') && typeof DecompressionStream !== 'undefined') {
      body = body.pipeThrough(new DecompressionStream(enc === 'deflate' ? 'deflate' : 'gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
      headers.delete('content-encoding');
      headers.delete('content-length');
    }
    const res = new Response(body, { status, statusText, headers });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  }
}
