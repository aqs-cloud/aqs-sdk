/** Counters behind `vpn.stats()` and the optional `onMetric` hook. */

export interface TargetStats {
  node: string;
  /** Sessions (HFPQ exchanges) that succeeded with this node. */
  sessions: number;
  streamsOpened: number;
  streamErrors: number;
  bytesSent: number;
  bytesReceived: number;
  /** Time of the last HFPQ exchange, ms. */
  handshakeMs: number | null;
  /** Last ping round trip through the session, ms. */
  rttMs: number | null;
  /** Last open-to-accept time, ms. */
  openMs: number | null;
}

export interface VpnStats {
  sessions: number;
  streamsOpened: number;
  streamErrors: number;
  streamsOpen: number;
  bytesSent: number;
  bytesReceived: number;
  carrierReconnects: number;
  /** Round trip of the relay keepalive, ms. */
  carrierRttMs: number | null;
  targets: Record<string, TargetStats>;
}

export type MetricName =
  | 'session' // value: handshake ms
  | 'session_error'
  | 'stream_open' // value: open ms
  | 'stream_error'
  | 'bytes_sent'
  | 'bytes_received'
  | 'rtt' // value: ms
  | 'carrier_rtt' // value: ms
  | 'carrier_reconnect';

export interface Metric {
  name: MetricName;
  value: number;
  node?: string;
  detail?: string;
}

export class Metrics {
  private s: VpnStats = {
    sessions: 0,
    streamsOpened: 0,
    streamErrors: 0,
    streamsOpen: 0,
    bytesSent: 0,
    bytesReceived: 0,
    carrierReconnects: 0,
    carrierRttMs: null,
    targets: {},
  };

  constructor(private hook?: (m: Metric) => void) {}

  private t(node: string): TargetStats {
    return (this.s.targets[node] ??= {
      node,
      sessions: 0,
      streamsOpened: 0,
      streamErrors: 0,
      bytesSent: 0,
      bytesReceived: 0,
      handshakeMs: null,
      rttMs: null,
      openMs: null,
    });
  }

  private emit(m: Metric): void {
    if (!this.hook) return;
    try {
      this.hook(m);
    } catch {
      // a metrics hook never breaks traffic
    }
  }

  session(node: string, ms: number): void {
    this.s.sessions++;
    const t = this.t(node);
    t.sessions++;
    t.handshakeMs = ms;
    this.emit({ name: 'session', value: ms, node });
  }
  sessionError(node: string, detail: string): void {
    this.emit({ name: 'session_error', value: 1, node, detail });
  }
  streamOpen(node: string, ms: number): void {
    this.s.streamsOpened++;
    this.s.streamsOpen++;
    const t = this.t(node);
    t.streamsOpened++;
    t.openMs = ms;
    this.emit({ name: 'stream_open', value: ms, node });
  }
  streamClosed(): void {
    this.s.streamsOpen = Math.max(0, this.s.streamsOpen - 1);
  }
  streamError(node: string, detail: string): void {
    this.s.streamErrors++;
    this.t(node).streamErrors++;
    this.emit({ name: 'stream_error', value: 1, node, detail });
  }
  sent(node: string, n: number): void {
    this.s.bytesSent += n;
    this.t(node).bytesSent += n;
    this.emit({ name: 'bytes_sent', value: n, node });
  }
  received(node: string, n: number): void {
    this.s.bytesReceived += n;
    this.t(node).bytesReceived += n;
    this.emit({ name: 'bytes_received', value: n, node });
  }
  rtt(node: string, ms: number): void {
    this.t(node).rttMs = ms;
    this.emit({ name: 'rtt', value: ms, node });
  }
  carrierRtt(ms: number): void {
    this.s.carrierRttMs = ms;
    this.emit({ name: 'carrier_rtt', value: ms });
  }
  carrierReconnect(): void {
    this.s.carrierReconnects++;
    this.emit({ name: 'carrier_reconnect', value: 1 });
  }

  snapshot(): VpnStats {
    return structuredClone(this.s);
  }
}
