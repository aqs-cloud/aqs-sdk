/**
 * The relay's WebSocket carrier (PROTOCOL.md 9.5), the only transport of an SDK node: a text
 * hello authenticated with the relay ticket's bind key, then binary frames
 * `type(1) id_len(1) peer_id payload`.
 */
import { type Bytes, b64, concat, fromUtf8, readU64, u64, unb64, utf8 } from './bytes';
import { tag16 } from './crypto';
import { VpnError } from './errors';

export const CARRIER = { packet: 1, stream: 2, keepalive: 3, unreachable: 4 } as const;
export const UNREACHABLE = { notPermitted: 1, offline: 2, throttled: 3 } as const;
export const CARRIER_MAX_PAYLOAD = 64 * 1024;
const HIGH_WATER = 1 << 20;

export interface RelayTicket {
  relay_id: string;
  udp: string[];
  ws: string;
  bind_id: string;
  bind_key: string;
  expires_at: string;
}

export interface CarrierOptions {
  url: string;
  networkId: string;
  nodeId: string;
  ticket: RelayTicket;
  WebSocket?: typeof WebSocket;
  onStream: (from: string, payload: Bytes) => void;
  onUnreachable?: (peer: string, reason: number) => void;
  onClose?: (err: Error) => void;
  onRtt?: (ms: number) => void;
  keepaliveMs?: number;
  idleMs?: number;
  /** Clock for the hello's `ts` (unix seconds). */
  now?: () => number;
}

export function encodeCarrierFrame(type: number, peer: string, payload: Bytes = new Uint8Array(0)): Bytes {
  const id = utf8(peer);
  if (id.length > 64 || payload.length > CARRIER_MAX_PAYLOAD) throw new VpnError('internal', 'carrier frame too large');
  return concat(new Uint8Array([type, id.length]), id, payload);
}

export function parseCarrierFrame(b: Bytes): { type: number; peer: string; payload: Bytes } {
  if (b.length < 2) throw new VpnError('protocol', 'short carrier frame');
  const n = b[1];
  if (n > 64 || b.length < 2 + n || b[0] < 1 || b[0] > 4) throw new VpnError('protocol', 'bad carrier frame');
  return { type: b[0], peer: fromUtf8(b.subarray(2, 2 + n)), payload: b.subarray(2 + n) };
}

export async function carrierHelloTag(bindKey: Bytes, networkId: string, nodeId: string, ts: number): Promise<string> {
  return b64(await tag16(bindKey, utf8(`hfvpn carrier v1\0${networkId}\0${nodeId}\0${ts}`)));
}

function unref(t: unknown): void {
  (t as { unref?: () => void })?.unref?.();
}

export class Carrier {
  observedAddress = '';
  throttled = false;
  private closedErr: Error | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRecv = Date.now();

  private constructor(
    private ws: WebSocket,
    private opts: CarrierOptions,
  ) {}

  static async open(opts: CarrierOptions, signal?: AbortSignal): Promise<Carrier> {
    const WS = opts.WebSocket ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WS) throw new VpnError('carrier', 'no WebSocket in this runtime: pass `WebSocket` to connect() (Node 20: the "ws" package, or Node 22+)');
    const ts = Math.floor((opts.now?.() ?? Date.now()) / 1000);
    const tag = await carrierHelloTag(unb64(opts.ticket.bind_key), opts.networkId, opts.nodeId, ts);
    const ws = new WS(opts.url);
    ws.binaryType = 'arraybuffer';
    const c = new Carrier(ws, opts);
    await new Promise<void>((resolve, reject) => {
      const fail = (e: Error) => {
        cleanup();
        try {
          ws.close();
        } catch {}
        reject(e);
      };
      const onAbort = () => fail(new VpnError('aborted', 'connect was aborted'));
      const timer = setTimeout(() => fail(new VpnError('carrier', 'the relay did not answer the hello')), 15_000);
      unref(timer);
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      ws.onopen = () =>
        ws.send(JSON.stringify({ t: 'hello', d: { v: 1, network_id: opts.networkId, node_id: opts.nodeId, bind_id: opts.ticket.bind_id, ts, tag } }));
      ws.onerror = () => fail(new VpnError('carrier', 'the relay WebSocket failed'));
      ws.onclose = (ev) => fail(new VpnError('carrier', `the relay closed the WebSocket (${ev.code})`));
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return fail(new VpnError('protocol', 'binary frame before welcome'));
        let m: { t?: string; d?: { observed_address?: string; throttled?: boolean; code?: string; message?: string } };
        try {
          m = JSON.parse(ev.data);
        } catch {
          return fail(new VpnError('protocol', 'bad relay message'));
        }
        if (m.t === 'welcome') {
          cleanup();
          c.observedAddress = m.d?.observed_address ?? '';
          c.throttled = !!m.d?.throttled;
          resolve();
        } else if (m.t === 'error') {
          fail(new VpnError('carrier', `the relay refused the carrier: ${m.d?.message ?? m.d?.code}`, m.d?.code));
        }
      };
    });
    c.start();
    return c;
  }

  private start(): void {
    const ws = this.ws;
    ws.onmessage = (ev) => {
      this.lastRecv = Date.now();
      if (typeof ev.data === 'string') {
        try {
          const m = JSON.parse(ev.data);
          if (m?.t === 'throttled') this.throttled = !!m.d?.throttled;
        } catch {}
        return;
      }
      let f: ReturnType<typeof parseCarrierFrame>;
      try {
        f = parseCarrierFrame(new Uint8Array(ev.data as ArrayBuffer));
      } catch {
        return;
      }
      if (f.type === CARRIER.stream) this.opts.onStream(f.peer, f.payload);
      else if (f.type === CARRIER.unreachable) this.opts.onUnreachable?.(f.peer, f.payload[0] ?? 0);
      else if (f.type === CARRIER.keepalive && f.payload.length === 8) this.opts.onRtt?.(Date.now() - Number(readU64(f.payload, 0)));
    };
    ws.onclose = (ev) => this.end(new VpnError('carrier', `the relay closed the WebSocket (${ev.code})`));
    ws.onerror = () => this.end(new VpnError('carrier', 'the relay WebSocket failed'));
    const every = this.opts.keepaliveMs ?? 20_000;
    this.timer = setInterval(() => {
      if (Date.now() - this.lastRecv > (this.opts.idleMs ?? 60_000)) return this.end(new VpnError('carrier', 'the relay went silent'));
      this.send(CARRIER.keepalive, '', u64(Date.now()));
    }, every);
    unref(this.timer);
  }

  get closed(): boolean {
    return !!this.closedErr;
  }

  send(type: number, peer: string, payload: Bytes): void {
    if (this.closedErr) throw this.closedErr;
    this.ws.send(encodeCarrierFrame(type, peer, payload));
  }

  /** Sends a stream channel message, waiting while the socket's buffer is full. */
  async sendStream(peer: string, payload: Bytes): Promise<void> {
    while (this.ws.bufferedAmount > HIGH_WATER && !this.closedErr) await new Promise((r) => setTimeout(r, 5));
    this.send(CARRIER.stream, peer, payload);
  }

  private end(err: Error): void {
    if (this.closedErr) return;
    this.closedErr = err;
    if (this.timer) clearInterval(this.timer);
    try {
      this.ws.close();
    } catch {}
    this.opts.onClose?.(err);
  }

  close(): void {
    this.end(new VpnError('closed', 'the carrier was closed'));
  }
}
