/**
 * The sealed stream channel and its multiplexer (PROTOCOL.md 12.1, 12.2), the same for both
 * ends like hubfly-vpn/internal/streams: records sealed with ChaCha20-Poly1305 under the key of
 * their direction, strict counters, frames, per-stream windows of 256 KiB with credit given back
 * as the application reads (back-pressure), at most 256 streams, ping keepalive.
 *
 * Streams are WHATWG streams: `stream.readable` and `stream.writable`.
 */
import { type Bytes, concat, equal, fromUtf8, readU32, readU64, u32, u64, utf8, wipe } from './bytes';
import { aeadOpen, aeadSeal } from './crypto';
import { StreamResetError, VpnError } from './errors';
import type { Keys } from './hfpq';

export const MSG = { handshake: 1, record: 2 } as const;
export const FRAME = { open: 1, accept: 2, data: 3, window: 4, close: 5, reset: 6, ping: 7, pong: 8, goAway: 9 } as const;
export const RECORD_HEADER_SIZE = 25;
export const FRAME_HEADER_SIZE = 6;
export const INITIAL_WINDOW = 256 * 1024;
export const MAX_DATA = 16 * 1024;
export const MAX_OPEN = 256;
export const SESSION_MAX_AGE_MS = 3600_000;
export const OPEN_TIMEOUT_MS = 15_000;
const WINDOW_UPDATE = INITIAL_WINDOW / 4;
const MAX_WINDOW = 2 ** 30;
const MAX_RECORDS = 2n ** 48n;

export interface OpenRequest {
  host: string;
  port: number;
  tls?: boolean;
  server_name?: string;
  timeout_ms?: number;
}

export interface Frame {
  type: number;
  id: number;
  payload: Bytes;
}

export function encodeFrame(type: number, id: number, payload: Bytes = new Uint8Array(0)): Bytes {
  return concat(new Uint8Array([type, 0]), u32(id), payload);
}

export function parseFrame(b: Bytes): Frame {
  if (b.length < FRAME_HEADER_SIZE) throw new VpnError('protocol', 'short frame');
  if (b[0] < FRAME.open || b[0] > FRAME.goAway || b[1] !== 0) throw new VpnError('protocol', 'bad frame');
  return { type: b[0], id: readU32(b, 2), payload: b.subarray(6) };
}

export function streamNonce(counter: bigint): Bytes {
  return concat(new Uint8Array(4), u64(counter));
}

export function recordHeader(session: Bytes, counter: bigint): Bytes {
  return concat(new Uint8Array([MSG.record]), session, u64(counter));
}

export async function sealRecord(key: Bytes, session: Bytes, counter: bigint, frame: Bytes): Promise<Bytes> {
  const aad = recordHeader(session, counter);
  return concat(aad, await aeadSeal(key, streamNonce(counter), frame, aad));
}

/** Opens a record; refuses another session, any counter but `expected`, and anything that does not authenticate. */
export async function openRecord(key: Bytes, msg: Bytes, session: Bytes, expected: bigint): Promise<Bytes> {
  if (msg.length < RECORD_HEADER_SIZE + 16 || msg[0] !== MSG.record) throw new VpnError('protocol', 'short record');
  const counter = readU64(msg, 17);
  if (!equal(msg.subarray(1, 17), session) || counter !== expected || counter >= MAX_RECORDS) throw new VpnError('protocol', 'record refused');
  try {
    return await aeadOpen(key, streamNonce(counter), msg.subarray(RECORD_HEADER_SIZE), msg.subarray(0, RECORD_HEADER_SIZE));
  } catch {
    throw new VpnError('protocol', 'record refused');
  }
}

const json = (v: unknown) => utf8(JSON.stringify(v));
function parseJson<T>(b: Bytes): T | null {
  try {
    return JSON.parse(fromUtf8(b)) as T;
  } catch {
    return null;
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function unref(t: unknown): void {
  (t as { unref?: () => void })?.unref?.();
}

export interface SessionOptions {
  keys: Keys;
  initiator: boolean;
  /** Sends one channel message (a carrier `stream` frame payload). */
  send: (msg: Bytes) => void | Promise<void>;
  /** Responder: a new stream asks to be opened; answer with `stream.accept()` or `stream.reset()`. */
  onOpen?: (stream: Stream, req: OpenRequest) => void;
  onEnd?: (err: Error) => void;
  onRtt?: (ms: number) => void;
  onBytes?: (dir: 'sent' | 'received', n: number) => void;
  keepaliveMs?: number;
  silentMs?: number;
}

/** One HFPQ stream session with one target node. */
export class Session {
  readonly id: Bytes;
  readonly created = Date.now();
  private sendKey: Bytes;
  private recvKey: Bytes;
  private sendCtr = 0n;
  private recvCtr = 0n;
  private sendChain: Promise<void> = Promise.resolve();
  private recvChain: Promise<void> = Promise.resolve();
  private streams = new Map<number, Stream>();
  private nextId = 1;
  private lastPeerId = 0;
  private err: Error | null = null;
  private lastRecv = Date.now();
  private pings = new Map<bigint, number>();
  private pingSeq = 0n;
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly done: Promise<Error>;
  private endDone!: (e: Error) => void;

  constructor(private opts: SessionOptions) {
    this.id = opts.keys.session.slice();
    this.sendKey = (opts.initiator ? opts.keys.streamI2R : opts.keys.streamR2I).slice();
    this.recvKey = (opts.initiator ? opts.keys.streamR2I : opts.keys.streamI2R).slice();
    this.done = new Promise((r) => (this.endDone = r));
    const every = opts.keepaliveMs ?? 25_000;
    if (every > 0) {
      this.timer = setInterval(() => this.keepalive(), every);
      unref(this.timer);
    }
  }

  get initiator(): boolean {
    return this.opts.initiator;
  }
  get error(): Error | null {
    return this.err;
  }
  get age(): number {
    return Date.now() - this.created;
  }
  get numStreams(): number {
    return this.streams.size;
  }

  private keepalive(): void {
    if (this.err) return;
    if (Date.now() - this.lastRecv > (this.opts.silentMs ?? 80_000)) {
      this.abort(new StreamResetError('timeout', 'the session went silent'), { code: 'timeout', message: 'the session went silent' });
      return;
    }
    this.ping();
  }

  /** Sends a ping; the pong reports the round trip through `onRtt`. */
  ping(): void {
    const seq = ++this.pingSeq;
    this.pings.set(seq, Date.now());
    this.writeFrame(FRAME.ping, 0, u64(seq));
  }

  /** Seals and sends one frame, in order. Rejects when the session ended. */
  writeFrame(type: number, id: number, payload?: Bytes): Promise<void> {
    if (this.err) return Promise.reject(this.err);
    const frame = encodeFrame(type, id, payload);
    const p = this.sendChain.then(async () => {
      if (this.err) throw this.err;
      const ctr = this.sendCtr++;
      const msg = await sealRecord(this.sendKey, this.id, ctr, frame);
      await this.opts.send(msg);
      if (type === FRAME.data) this.opts.onBytes?.('sent', payload!.length);
    });
    this.sendChain = p.catch((e) => {
      if (!this.err) this.abort(e instanceof Error ? e : new VpnError('carrier', String(e)));
    });
    return p;
  }

  /** Takes one record message for this session (in carrier order). */
  handleRecord(msg: Bytes): Promise<void> {
    const p = this.recvChain.then(() => this.receive(msg));
    this.recvChain = p.catch(() => {});
    return p;
  }

  private async receive(msg: Bytes): Promise<void> {
    if (this.err) return;
    let frame: Frame;
    try {
      const plain = await openRecord(this.recvKey, msg, this.id, this.recvCtr);
      this.recvCtr++;
      this.lastRecv = Date.now();
      frame = parseFrame(plain);
    } catch (e) {
      this.abort(e instanceof Error ? e : new VpnError('protocol', 'record refused'));
      throw e;
    }
    try {
      this.handleFrame(frame);
    } catch (e) {
      const err = e instanceof Error ? e : new VpnError('protocol', String(e));
      this.abort(err, { code: 'protocol', message: err.message });
      throw err;
    }
  }

  private handleFrame({ type, id, payload }: Frame): void {
    const sessionFrame = type === FRAME.ping || type === FRAME.pong || type === FRAME.goAway;
    if (sessionFrame !== (id === 0)) throw new StreamResetError('protocol', sessionFrame ? 'session frame with a stream id' : 'stream frame without a stream id');
    const st = this.streams.get(id);
    switch (type) {
      case FRAME.open:
        return this.handleOpen(id, payload);
      case FRAME.accept: {
        if (!this.opts.initiator) throw new StreamResetError('protocol', 'accept from the initiator');
        const acc = parseJson<{ remote?: string }>(payload);
        if (!acc) throw new StreamResetError('protocol', 'bad accept');
        st?.remoteAccept(acc.remote ?? '');
        return;
      }
      case FRAME.data:
        if (payload.length > MAX_DATA) throw new StreamResetError('protocol', 'data frame too large');
        this.opts.onBytes?.('received', payload.length);
        st?.remoteData(payload);
        return;
      case FRAME.window:
        if (payload.length !== 4) throw new StreamResetError('protocol', 'bad window frame');
        st?.remoteWindow(readU32(payload, 0));
        return;
      case FRAME.close:
        st?.remoteClose();
        return;
      case FRAME.reset: {
        const r = parseJson<{ code?: string; message?: string }>(payload) ?? { code: 'protocol', message: 'bad reset' };
        if (st) {
          this.streams.delete(id);
          st.fail(new StreamResetError(r.code ?? 'protocol', r.message ?? ''));
        }
        return;
      }
      case FRAME.ping:
        if (payload.length !== 8) throw new StreamResetError('protocol', 'bad ping');
        this.writeFrame(FRAME.pong, 0, payload.slice()).catch(() => {});
        return;
      case FRAME.pong: {
        if (payload.length !== 8) throw new StreamResetError('protocol', 'bad pong');
        const seq = readU64(payload, 0);
        const at = this.pings.get(seq);
        if (at !== undefined) {
          this.pings.delete(seq);
          this.opts.onRtt?.(Date.now() - at);
        }
        return;
      }
      case FRAME.goAway: {
        const r = parseJson<{ code?: string; message?: string }>(payload) ?? {};
        this.abort(new StreamResetError(r.code ?? 'going_away', r.message ?? 'the session ended'));
        return;
      }
    }
  }

  private handleOpen(id: number, payload: Bytes): void {
    if (this.opts.initiator) throw new StreamResetError('protocol', 'open from the responder');
    if (id <= this.lastPeerId) throw new StreamResetError('protocol', 'stream id reused');
    this.lastPeerId = id;
    const req = parseJson<OpenRequest>(payload);
    const reset = (code: string, message: string) => this.writeFrame(FRAME.reset, id, json({ code, message })).catch(() => {});
    if (!req || typeof req.host !== 'string' || typeof req.port !== 'number') return void reset('protocol', 'bad open');
    if (this.streams.size >= MAX_OPEN || !this.opts.onOpen) return void reset('limit', 'too many streams open in the session');
    const st = new Stream(this, id);
    this.streams.set(id, st);
    this.opts.onOpen(st, req);
  }

  /** Opens a stream (initiator). Resolves on `accept`; rejects with StreamResetError on `reset`. */
  async open(req: OpenRequest, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Stream> {
    if (this.err) throw this.err;
    if (!this.opts.initiator) throw new VpnError('internal', 'only the initiator opens streams');
    if (this.streams.size >= MAX_OPEN) throw new VpnError('session_limit', 'too many streams open in the session', 'limit');
    const id = this.nextId++;
    const st = new Stream(this, id);
    this.streams.set(id, st);
    const timeoutMs = opts.timeoutMs ?? OPEN_TIMEOUT_MS + (req.timeout_ms ?? 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => st.cancel(new VpnError('aborted', 'the open was cancelled'));
    try {
      opts.signal?.throwIfAborted();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => st.cancel(new VpnError('timeout', 'the target did not answer the open in time', 'timeout')), timeoutMs);
      unref(timer);
      await this.writeFrame(FRAME.open, id, json(req));
      await st.accepted;
      return st;
    } catch (e) {
      this.streams.delete(id);
      throw e;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** @internal */
  removeStream(id: number): void {
    this.streams.delete(id);
  }

  /** Ends the session politely: go-away, then local teardown. */
  close(code = 'going_away', message = 'closed'): void {
    this.abort(new StreamResetError(code, message), { code, message });
  }

  /** Ends the session now; `goAway` is sent first when given. */
  abort(err: Error, goAway?: { code: string; message: string }): void {
    if (this.err) return;
    if (goAway) {
      const frame = encodeFrame(FRAME.goAway, 0, json(goAway));
      const ctr = this.sendCtr++;
      const key = this.sendKey;
      this.sendChain = this.sendChain.then(async () => this.opts.send(await sealRecord(key, this.id, ctr, frame))).catch(() => {});
    }
    this.err = err;
    this.teardown(err);
  }

  private teardown(err: Error): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const st of this.streams.values()) st.fail(err);
    this.streams.clear();
    void this.sendChain.finally(() => wipe(this.sendKey, this.recvKey));
    this.endDone(err);
    this.opts.onEnd?.(err);
  }
}

/**
 * One stream: `readable` gives what the target sends, `writable` takes what to send. Closing the
 * writable half-closes (FIN); cancelling or aborting resets the stream.
 */
export class Stream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  /** The address the target agent connected to ("ip:port"), after accept. */
  remote = '';
  private sendWindow = INITIAL_WINDOW;
  private recvWindow = INITIAL_WINDOW;
  private unacked = 0;
  private queue: Bytes[] = [];
  private readWaiter: Deferred<void> | null = null;
  private windowWaiter: Deferred<void> | null = null;
  private remoteClosed = false;
  private localClosed = false;
  private err: Error | null = null;
  private acceptD = deferred<void>();
  private ended = deferred<void>();
  private isAccepted = false;

  constructor(
    private s: Session,
    readonly id: number,
  ) {
    this.readable = new ReadableStream<Uint8Array>(
      {
        pull: async (c) => {
          for (;;) {
            if (this.queue.length) {
              const chunk = this.queue.shift()!;
              c.enqueue(chunk);
              this.consumed(chunk.length);
              return;
            }
            if (this.err) return c.error(this.err);
            if (this.remoteClosed) {
              c.close();
              this.maybeEnd();
              return;
            }
            this.readWaiter = deferred();
            await this.readWaiter.promise;
          }
        },
        cancel: () => {
          if (!this.remoteClosed && !this.err) this.reset('cancelled', 'the reader cancelled');
          this.queue = [];
        },
      },
      { highWaterMark: 0 },
    );
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => this.write(chunk),
      close: () => this.closeWrite(),
      abort: () => this.reset('cancelled', 'the writer aborted'),
    });
  }

  /** @internal resolves on accept */
  get accepted(): Promise<void> {
    return this.acceptD.promise;
  }

  /** Settles when the stream is gone (both halves closed, or reset). */
  get closed(): Promise<void> {
    return this.ended.promise;
  }

  get error(): Error | null {
    return this.err;
  }

  private consumed(n: number): void {
    this.unacked += n;
    if (this.unacked >= WINDOW_UPDATE && !this.err && !this.remoteClosed) {
      const credit = this.unacked;
      this.unacked = 0;
      this.recvWindow += credit;
      this.s.writeFrame(FRAME.window, this.id, u32(credit)).catch(() => {});
    }
  }

  private writeChain: Promise<void> = Promise.resolve();

  /** Writes data within the window, waiting for credit (back-pressure). Concurrent writes keep their order. */
  write(chunk: Uint8Array): Promise<void> {
    const p = this.writeChain.then(() => this.writeNow(chunk));
    this.writeChain = p.catch(() => {});
    return p;
  }

  private async writeNow(chunk: Uint8Array): Promise<void> {
    let off = 0;
    while (off < chunk.length) {
      if (this.err) throw this.err;
      if (this.localClosed) throw new VpnError('closed', 'write after close');
      if (this.sendWindow <= 0) {
        this.windowWaiter = deferred();
        await this.windowWaiter.promise;
        continue;
      }
      const n = Math.min(chunk.length - off, MAX_DATA, this.sendWindow);
      this.sendWindow -= n;
      await this.s.writeFrame(FRAME.data, this.id, chunk.slice(off, off + n));
      off += n;
    }
  }

  /** Half-closes: the other side reads end of stream after the data sent. */
  async closeWrite(): Promise<void> {
    await this.writeChain;
    if (this.localClosed || this.err) return;
    this.localClosed = true;
    await this.s.writeFrame(FRAME.close, this.id);
    this.maybeEnd();
  }

  /** Resets the stream in both directions. */
  reset(code = 'cancelled', message = ''): void {
    if (this.err) return;
    this.s.writeFrame(FRAME.reset, this.id, json({ code, message })).catch(() => {});
    this.s.removeStream(this.id);
    this.fail(new StreamResetError(code, message));
  }

  /** @internal the opener gave up (timeout, abort) */
  cancel(err: Error): void {
    if (this.err) return;
    this.s.writeFrame(FRAME.reset, this.id, json({ code: 'cancelled', message: err.message })).catch(() => {});
    this.s.removeStream(this.id);
    this.fail(err);
  }

  /** Responder: the target is connected. */
  async accept(remote: string): Promise<void> {
    this.isAccepted = true;
    this.remote = remote;
    await this.s.writeFrame(FRAME.accept, this.id, json({ remote }));
  }

  /** @internal */
  remoteAccept(remote: string): void {
    this.remote = remote;
    this.isAccepted = true;
    this.acceptD.resolve();
  }

  /** @internal */
  remoteData(p: Bytes): void {
    if (this.remoteClosed) throw new StreamResetError('protocol', 'data after close');
    if (p.length > this.recvWindow) throw new StreamResetError('protocol', 'data beyond the window');
    this.recvWindow -= p.length;
    if (!p.length) return;
    this.queue.push(p);
    this.wakeReader();
  }

  /** @internal */
  remoteWindow(n: number): void {
    if (this.sendWindow + n > MAX_WINDOW) throw new StreamResetError('protocol', 'window too large');
    this.sendWindow += n;
    const w = this.windowWaiter;
    this.windowWaiter = null;
    w?.resolve();
  }

  /** @internal */
  remoteClose(): void {
    this.remoteClosed = true;
    this.wakeReader();
    this.maybeEnd();
  }

  /** @internal */
  fail(err: Error): void {
    if (this.err) return;
    this.err = err;
    this.acceptD.reject(err);
    this.wakeReader();
    const w = this.windowWaiter;
    this.windowWaiter = null;
    w?.reject(err);
    this.ended.resolve();
  }

  private wakeReader(): void {
    const w = this.readWaiter;
    this.readWaiter = null;
    w?.resolve();
  }

  private maybeEnd(): void {
    if (this.remoteClosed && this.localClosed && !this.queue.length) {
      this.s.removeStream(this.id);
      this.ended.resolve();
    }
  }

  get isOpen(): boolean {
    return this.isAccepted && !this.err;
  }
}
