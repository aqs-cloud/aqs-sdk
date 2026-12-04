/**
 * The SDK's side of one target node, like hubfly-vpn/internal/streams/client.go: a lazy HFPQ
 * exchange in stream mode (Init resent every 2 s, Reject 1 or 3 retried after 250 ms, 500 ms,
 * 1 s, 2 s, 15 s in all), one current session renewed before its hour is up while the old one
 * drains, and the open of streams on it.
 */
import { type Bytes, concat, equal } from './bytes';
import { StreamResetError, VpnError, abortError } from './errors';
import { Initiator, type Local, MODE, type Party, REJECT, TYPE, parseHeader, rejectCode, wipeKeys } from './hfpq';
import type { Metrics } from './metrics';
import { MSG, type OpenRequest, SESSION_MAX_AGE_MS, Session, type Stream } from './mux';

const EXCHANGE_TIMEOUT_MS = 15_000;
const RETRANSMIT_MS = 2_000;
const RENEW_AGE_MS = SESSION_MAX_AGE_MS - 300_000;
const REJECT_BACKOFF = [250, 500, 1000, 2000];

export interface TargetOptions {
  networkId: string;
  local: Local;
  remote: Party;
  /** Sends one channel message to the target (a carrier `stream` frame). */
  send: (msg: Bytes) => Promise<void>;
  metrics?: Metrics;
  /** Session tuning (tests). */
  keepaliveMs?: number;
}

class Rejected extends Error {
  constructor(readonly code: number) {
    super(`the target node refused the key exchange (reject ${code})`);
  }
}

function unref(t: unknown): void {
  (t as { unref?: () => void })?.unref?.();
}

export class TargetClient {
  private cur: Session | null = null;
  private sessions = new Map<string, Session>();
  private pending: Promise<Session> | null = null;
  private hsQueue: Bytes[] = [];
  private hsWake: (() => void) | null = null;
  private unreachable: number | null = null;
  private lastEpoch = 0n;
  private closed = false;
  lastUsed = Date.now();

  constructor(private o: TargetOptions) {}

  get nodeId(): string {
    return this.o.remote.nodeId;
  }

  get numStreams(): number {
    let n = 0;
    for (const s of this.sessions.values()) n += s.numStreams;
    return n;
  }

  get hasSession(): boolean {
    return !!this.cur && !this.cur.error;
  }

  /** A channel message from the target. */
  handleMessage(msg: Bytes): void {
    if (!msg.length) return;
    if (msg[0] === MSG.handshake) {
      this.hsQueue.push(msg.slice(1));
      if (this.hsQueue.length > 16) this.hsQueue.shift();
      this.wake();
    } else if (msg[0] === MSG.record && msg.length >= 17) {
      const s = this.sessions.get(key(msg.subarray(1, 17)));
      s?.handleRecord(msg).catch(() => {});
    }
  }

  /** The relay said the target cannot be reached (reason: 1 not permitted, 2 offline, 3 throttled). */
  handleUnreachable(reason: number): void {
    this.unreachable = reason;
    this.wake();
  }

  private wake(): void {
    const w = this.hsWake;
    this.hsWake = null;
    w?.();
  }

  /** The session to open streams on: the current one, or a new exchange. */
  async session(signal?: AbortSignal): Promise<Session> {
    if (this.closed) throw new VpnError('closed', 'the VPN client is closed');
    const cur = this.cur;
    if (cur && !cur.error && cur.age < RENEW_AGE_MS) return cur;
    if (!this.pending) {
      this.pending = this.exchange(signal).finally(() => (this.pending = null));
    }
    try {
      const s = await this.pending;
      if (this.closed) {
        s.close('going_away', 'closed');
        throw new VpnError('closed', 'the VPN client is closed');
      }
      if (this.cur && this.cur !== s && !this.cur.error) this.drain(this.cur);
      this.cur = s;
      return s;
    } catch (e) {
      if (cur && !cur.error && cur.age < SESSION_MAX_AGE_MS) return cur;
      throw e;
    }
  }

  private drain(s: Session): void {
    const t = setInterval(() => {
      if (s.error || s.numStreams === 0 || s.age >= SESSION_MAX_AGE_MS) {
        clearInterval(t);
        s.close('going_away', 'replaced by a new session');
      }
    }, 1000);
    unref(t);
  }

  private async exchange(signal?: AbortSignal): Promise<Session> {
    const started = Date.now();
    const deadline = started + EXCHANGE_TIMEOUT_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        const s = await this.exchangeOnce(deadline, signal);
        this.o.metrics?.session(this.nodeId, Date.now() - started);
        return s;
      } catch (e) {
        const retry = e instanceof Rejected && (e.code === REJECT.unknownPeer || e.code === REJECT.busy) && attempt < REJECT_BACKOFF.length;
        if (!retry || Date.now() + REJECT_BACKOFF[attempt] > deadline) {
          this.o.metrics?.sessionError(this.nodeId, e instanceof Error ? e.message : String(e));
          if (e instanceof Rejected) {
            throw new VpnError(
              e.code === REJECT.unknownPeer ? 'link_refused' : 'target_unreachable',
              e.code === REJECT.unknownPeer
                ? `${this.nodeId} does not know this SDK node: no link allows it, or its map is not updated yet`
                : e.message,
              `reject_${e.code}`,
            );
          }
          throw e;
        }
        await sleep(REJECT_BACKOFF[attempt], signal);
      }
    }
  }

  private async exchangeOnce(deadline: number, signal?: AbortSignal): Promise<Session> {
    this.hsQueue = [];
    this.unreachable = null;
    let epoch = BigInt(Math.floor(Date.now() / 1000));
    if (epoch <= this.lastEpoch) epoch = this.lastEpoch + 1n;
    this.lastEpoch = epoch;
    const ini = await Initiator.create({ mode: MODE.stream, networkId: this.o.networkId, local: this.o.local, remote: this.o.remote }, epoch);
    let out = ini.init();
    const sendHs = (m: Bytes) => this.o.send(concat(new Uint8Array([MSG.handshake]), m));
    await sendHs(out);
    let session: Session | null = null;
    let nextSend = Date.now() + RETRANSMIT_MS;
    const fail = (e: Error): never => {
      if (session) {
        this.sessions.delete(key(session.id));
        session.abort(e);
      }
      throw e;
    };
    for (;;) {
      if (signal?.aborted) fail(abortError(signal));
      if (this.closed) fail(new VpnError('closed', 'the VPN client is closed'));
      if (this.unreachable !== null) {
        const r = this.unreachable;
        fail(
          r === 1
            ? new VpnError('link_refused', `the relay does not permit streams to ${this.nodeId}`, 'not_permitted')
            : r === 3
              ? new VpnError('throttled', 'the relay is slowing this network down (over the allowance)', 'throttled')
              : new VpnError('target_unreachable', `${this.nodeId} is offline`, 'offline'),
        );
      }
      const now = Date.now();
      if (now >= deadline) fail(new VpnError('timeout', `${this.nodeId} did not answer the key exchange`, 'timeout'));
      if (now >= nextSend) {
        await sendHs(out);
        nextSend = now + RETRANSMIT_MS;
      }
      const m = this.hsQueue.shift();
      if (!m) {
        await this.waitHs(Math.min(nextSend, deadline) - Date.now(), signal);
        continue;
      }
      let h;
      try {
        h = parseHeader(m);
      } catch {
        continue;
      }
      if (!equal(h.session, ini.session) || h.mode !== MODE.stream) continue;
      if (h.type === TYPE.reject) {
        if (session) continue; // not authenticated: the session stands
        throw new Rejected(rejectCode(m));
      }
      if (h.type === TYPE.resp) {
        if (session) continue;
        let r;
        try {
          r = await ini.handleResp(m);
        } catch (e) {
          throw new VpnError('protocol', `key exchange with ${this.nodeId}: ${(e as Error).message}`);
        }
        const s: Session = new Session({
          keys: r.keys,
          initiator: true,
          send: this.o.send,
          keepaliveMs: this.o.keepaliveMs,
          onRtt: (ms) => this.o.metrics?.rtt(this.nodeId, ms),
          onBytes: (dir, n) => (dir === 'sent' ? this.o.metrics?.sent(this.nodeId, n) : this.o.metrics?.received(this.nodeId, n)),
          onEnd: () => {
            this.sessions.delete(key(s.id));
            if (this.cur === s) this.cur = null;
          },
        });
        wipeKeys(r.keys);
        session = s;
        this.sessions.set(key(s.id), s); // records may come before Installed is read
        out = r.confirm;
        await sendHs(out);
        nextSend = Date.now() + RETRANSMIT_MS;
        continue;
      }
      if (h.type === TYPE.installed && session) {
        try {
          ini.handleInstalled(m);
        } catch {
          continue;
        }
        return session;
      }
    }
  }

  private waitHs(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        signal?.removeEventListener('abort', done);
        this.hsWake = null;
        resolve();
      };
      const t = setTimeout(done, Math.max(1, ms));
      unref(t);
      signal?.addEventListener('abort', done, { once: true });
      this.hsWake = done;
    });
  }

  /** Opens a stream; a failed session is replaced once. */
  async open(req: OpenRequest, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Stream> {
    this.lastUsed = Date.now();
    for (let attempt = 0; ; attempt++) {
      const s = await this.session(opts.signal);
      const started = Date.now();
      try {
        const st = await s.open(req, opts);
        this.o.metrics?.streamOpen(this.nodeId, Date.now() - started);
        void st.closed.then(() => this.o.metrics?.streamClosed());
        return st;
      } catch (e) {
        const sessionDied = !!s.error;
        if (!sessionDied || attempt > 0 || opts.signal?.aborted) {
          this.o.metrics?.streamError(this.nodeId, e instanceof StreamResetError ? e.resetCode : (e as Error).message);
          throw e;
        }
        if (this.cur === s) this.cur = null;
      }
    }
  }

  /** Closes every session (go-away). */
  close(): void {
    this.closed = true;
    this.wake();
    for (const s of this.sessions.values()) s.close('going_away', 'closed');
    this.sessions.clear();
    this.cur = null;
  }

  /** Ends sessions that carry no stream (idle close). */
  closeIdle(): void {
    for (const s of [...this.sessions.values()]) if (s.numStreams === 0) s.close('going_away', 'idle');
  }

  /** The carrier dropped: records in flight are lost, so every session is over. */
  carrierLost(err: Error): void {
    for (const s of this.sessions.values()) s.abort(err);
    this.sessions.clear();
    this.cur = null;
    this.wake();
  }
}

const key = (id: Bytes) => Array.from(id, (b) => b.toString(16).padStart(2, '0')).join('');

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
