/**
 * `@hubfly/vpn/node`: node:net-compatible sockets and an http.Agent over VPN streams, for
 * drivers that take a socket (pg, mysql2, …) and for node:http clients. The only module of the
 * package that imports `node:` builtins.
 *
 *   import { createSocket } from "@hubfly/vpn/node";
 *   const client = new pg.Client({ host: "db-server", port: 5432, stream: () => createSocket(vpn) });
 */
import { Agent, type AgentOptions } from 'node:http';
import { Duplex } from 'node:stream';
import type { SocketOptions, Vpn, VpnSocket } from './index';

export interface NodeSocketOptions extends Omit<SocketOptions, 'signal'> {}

/**
 * A Duplex that looks enough like a net.Socket for database drivers: `connect(port, host)` opens
 * the VPN stream (drivers call it themselves), then it emits `connect` and `ready`.
 */
export class VpnNodeSocket extends Duplex {
  remoteAddress?: string;
  remotePort?: number;
  remoteFamily?: string;
  localAddress = '';
  localPort = 0;
  bytesRead = 0;
  bytesWritten = 0;
  connecting = false;
  readyState: 'opening' | 'open' | 'readOnly' | 'writeOnly' | 'closed' = 'closed';
  private sock: VpnSocket | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private wantRead = false;
  private pumping = false;
  private more: (() => void) | null = null;
  private timeoutMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pendingFinal: ((e?: Error | null) => void) | null = null;

  constructor(
    private vpn: Vpn,
    private opts: NodeSocketOptions = {},
  ) {
    super({ allowHalfOpen: true });
  }

  /** Wraps a VPN socket that is already open. */
  static fromVpnSocket(vpn: Vpn, sock: VpnSocket): VpnNodeSocket {
    const s = new VpnNodeSocket(vpn);
    s.attach(sock);
    return s;
  }

  connect(port: number | { port: number; host?: string }, host?: string | (() => void), cb?: () => void): this {
    let p: number;
    let h: string;
    if (typeof port === 'object') {
      p = Number(port.port);
      h = port.host ?? 'localhost';
      if (typeof host === 'function') cb = host;
    } else {
      p = Number(port);
      if (typeof host === 'function') {
        cb = host;
        h = 'localhost';
      } else h = host ?? 'localhost';
    }
    if (cb) this.once('connect', cb);
    this.connecting = true;
    this.readyState = 'opening';
    this.vpn.socket(h, p, this.opts).then(
      (sock) => {
        if (this.destroyed) return sock.close();
        this.attach(sock);
      },
      (err) => this.destroy(err),
    );
    return this;
  }

  private attach(sock: VpnSocket): void {
    this.sock = sock;
    this.writer = sock.writable.getWriter();
    const [ip, port] = splitAddr(sock.remoteAddress);
    this.remoteAddress = ip;
    this.remotePort = port;
    this.remoteFamily = ip.includes(':') ? 'IPv6' : 'IPv4';
    this.connecting = false;
    this.readyState = 'open';
    this.emit('connect');
    this.emit('ready');
    if (this.wantRead) this.startPump();
  }

  private startPump(): void {
    if (this.pumping) return;
    this.pumping = true;
    void this.pump();
  }

  private async pump(): Promise<void> {
    const r = this.sock!.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        this.bytesRead += value.length;
        this.touch();
        if (!this.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
          await new Promise<void>((res) => (this.more = res));
        }
      }
      this.push(null);
    } catch (e) {
      this.destroy(e as Error);
    } finally {
      r.releaseLock();
    }
  }

  _read(): void {
    const m = this.more;
    this.more = null;
    if (m) return m();
    this.wantRead = true;
    if (this.sock) this.startPump();
  }

  _write(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null) => void): void {
    const go = () => {
      this.writer!.write(new Uint8Array(chunk)).then(() => {
        this.bytesWritten += chunk.length;
        this.touch();
        cb();
      }, cb);
    };
    if (this.writer) go();
    else this.once('connect', go);
  }

  _final(cb: (e?: Error | null) => void): void {
    if (!this.writer) {
      this.pendingFinal = cb;
      this.once('connect', () => this._final(this.pendingFinal!));
      return;
    }
    this.writer.close().then(() => cb(), cb);
  }

  _destroy(err: Error | null, cb: (e?: Error | null) => void): void {
    if (this.timer) clearTimeout(this.timer);
    this.readyState = 'closed';
    this.sock?.close();
    cb(err);
  }

  private touch(): void {
    if (!this.timeoutMs) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.emit('timeout'), this.timeoutMs);
    this.timer.unref?.();
  }

  setTimeout(ms: number, cb?: () => void): this {
    this.timeoutMs = ms;
    if (cb) this.once('timeout', cb);
    if (!ms && this.timer) clearTimeout(this.timer);
    else this.touch();
    return this;
  }
  setNoDelay(_noDelay?: boolean): this {
    return this;
  }
  setKeepAlive(_enable?: boolean, _delayMs?: number): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
  address(): { address: string; family: string; port: number } {
    return { address: '', family: 'IPv4', port: 0 };
  }
  destroySoon(): void {
    this.end();
  }
}

function splitAddr(a: string): [string, number] {
  const i = a.lastIndexOf(':');
  if (i < 0) return [a, 0];
  return [a.slice(0, i).replace(/^\[|\]$/g, ''), Number(a.slice(i + 1))];
}

/** An unconnected socket: the driver calls `connect(port, host)` (pg's and mysql2's `stream` option). */
export function createSocket(vpn: Vpn, opts?: NodeSocketOptions): VpnNodeSocket {
  return new VpnNodeSocket(vpn, opts);
}

/** A connected socket to `host:port`. */
export function connectSocket(vpn: Vpn, host: string, port: number, opts?: NodeSocketOptions): Promise<VpnNodeSocket> {
  return new Promise((resolve, reject) => {
    const s = new VpnNodeSocket(vpn, opts);
    s.once('error', reject);
    s.connect(port, host, () => {
      s.off('error', reject);
      resolve(s);
    });
  });
}

export interface VpnAgentOptions extends AgentOptions {
  /** The node that reaches hosts that are not node names. */
  via?: string;
  /** Ask the target agent to open TLS to the service (use with http: URLs; the agent speaks TLS onward). */
  tls?: boolean;
}

/** An http.Agent whose connections are VPN streams: `http.request(url, { agent })`, axios, got … */
export class VpnAgent extends Agent {
  constructor(
    private vpn: Vpn,
    private vopts: VpnAgentOptions = {},
  ) {
    super({ keepAlive: true, ...vopts });
  }

  // Node's Agent uses the returned socket (and ignores the callback when one is returned).
  createConnection(options: { host?: string; hostname?: string; port?: number | string }): VpnNodeSocket {
    const host = options.hostname ?? options.host ?? 'localhost';
    const port = Number(options.port ?? (this.vopts.tls ? 443 : 80));
    const s = new VpnNodeSocket(this.vpn, { via: this.vopts.via, tls: this.vopts.tls });
    s.connect(port, host);
    return s;
  }
}

export function createAgent(vpn: Vpn, opts?: VpnAgentOptions): VpnAgent {
  return new VpnAgent(vpn, opts);
}
