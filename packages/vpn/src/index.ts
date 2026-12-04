/**
 * @hubfly/vpn: end-to-end encrypted, post-quantum streams from serverless and edge code to the
 * nodes of a Hubfly space VPN network, through the hub's relay WebSocket. No WireGuard: the SDK
 * joins as a node of kind `sdk`, runs HFPQ in stream mode with each target node's agent and
 * sends multiplexed sealed streams; the relay sees node ids and ciphertext only.
 *
 *   const vpn = await connect({ key: process.env.HUBFLY_VPN_KEY });
 *   const res = await vpn.fetch("http://billing-api:8080/invoices");
 *   const socket = await vpn.socket("db-server", 5432);
 */
import { type Bytes, b64, hex, unb64, utf8 } from './bytes';
import { Carrier, type RelayTicket } from './carrier';
import { type Backends, cryptoBackends, randomBytes, sha256Of } from './crypto';
import { VpnError } from './errors';
import { HttpClient, type VpnRequestInit } from './fetch';
import type { Local, Party } from './hfpq';
import {
  type HubCert,
  type MapPeer,
  type NetworkMap,
  type NodeKeyPair,
  type RootKey,
  type Signed,
  type StoredIdentity,
  type TrustBundle,
  TYP,
  exportIdentity,
  generateSecrets,
  importIdentity,
  nodeKeysFrom,
  nodeProof,
  trustRoot,
  verifyMap,
  verifyNodeCert,
  verifyTrust,
} from './identity';
import { type Metric, Metrics, type VpnStats } from './metrics';
import type { OpenRequest, Stream } from './mux';
import { TargetClient } from './target';

export const VERSION = '0.1.0';
export const DEFAULT_LOCATOR = 'https://vpn.hubfly.space';

/** The fetch the hub API calls use. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type VpnState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface ConnectOptions {
  /** The network key (`hfvk_…`); defaults to the HUBFLY_VPN_KEY environment variable. Not needed with `identity`. */
  key?: string;
  /** The hub's URL; defaults to HUBFLY_VPN_HUB, else the locator finds it from the key. */
  hub?: string;
  /** The node name to ask for (the hub makes it unique). */
  name?: string;
  /** A permanent SDK node saved from `vpn.identity()`: refreshes instead of enrolling. */
  identity?: StoredIdentity | string;
  signal?: AbortSignal;
  /** A WebSocket class where the runtime has no global one (Node 20: `ws`). */
  WebSocket?: typeof WebSocket;
  /** The fetch used for the hub's HTTP API (enroll, refresh, locate). */
  fetch?: FetchLike;
  /** Another root key: tests and labs only, refused by builds that embed the owner's root. */
  root?: RootKey;
  /** Target sessions without streams close after this long. Default 60 s. */
  idleTimeoutMs?: number;
  /** Reconnect when the relay connection drops. Default true. */
  reconnect?: boolean;
  /** Called for every metric (see `vpn.stats()`). */
  onMetric?: (m: Metric) => void;
}

export interface VpnNode {
  id: string;
  name: string;
  /** name.domain */
  fqdn: string;
  kind: string;
  ip4: string;
  ip6: string;
  fingerprint: string;
}

export interface VpnStatus {
  state: VpnState;
  hub: string;
  hubId: string;
  networkId: string;
  nodeId: string;
  name: string;
  lifetime: string;
  ip4: string;
  ip6: string;
  domain: string;
  mapSerial: number;
  mapExpiresAt: string;
  certExpiresAt: string;
  observedAddress: string;
  throttled: boolean;
  /** The root is the development root (no release root embedded yet). */
  devRoot: boolean;
  /** The status document (revocations) is past its expiry. */
  statusStale: boolean;
  crypto: Backends;
  targets: { node: string; session: boolean; streams: number }[];
}

export interface SocketOptions {
  /** The node that reaches `host` when it is not a node name or mesh address. */
  via?: string;
  /** Ask the target agent to open TLS to the service. */
  tls?: boolean;
  serverName?: string;
  /** Agent-side connect timeout, ms. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** A duplex byte stream to a service behind a node (WHATWG streams). */
export interface VpnSocket {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  /** The node the stream ends on. */
  readonly node: string;
  /** The address the agent connected to, "ip:port". */
  readonly remoteAddress: string;
  /** Settles when the stream is gone. */
  readonly closed: Promise<void>;
  /** Half-close: no more data from this side. */
  closeWrite(): Promise<void>;
  /** Reset both directions now. */
  close(): void;
  /** @internal the underlying stream */
  readonly stream: Stream;
}

export interface Vpn {
  fetch(input: string | URL | Request, init?: VpnRequestInit): Promise<Response>;
  socket(host: string, port: number, opts?: SocketOptions): Promise<VpnSocket>;
  nodes(): VpnNode[];
  status(): VpnStatus;
  stats(): VpnStats;
  on(event: 'state', fn: (state: VpnState) => void): () => void;
  off(event: 'state', fn: (state: VpnState) => void): void;
  /** The stored identity of this node (null for an ephemeral node). Holds private keys. */
  identity(): StoredIdentity | null;
  /** Fetch a new certificate, map and relay ticket now. */
  refresh(): Promise<void>;
  close(): Promise<void>;
}

interface Joined {
  nodeId: string;
  networkId: string;
  name: string;
  lifetime: string;
  trust: TrustBundle;
  nodeCert: Signed;
  map: Signed;
  relay: RelayTicket;
}

function env(name: string): string | undefined {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env?.[name] || undefined;
}

function hubUrl(h: string): string {
  const u = new URL(/^[a-z]+:\/\//i.test(h) ? h : `https://${h}`);
  return u.origin;
}

function runtimeName(): string {
  const g = globalThis as { Bun?: unknown; Deno?: unknown; process?: { versions?: { node?: string } }; navigator?: { userAgent?: string } };
  if (g.Bun) return 'bun';
  if (g.Deno) return 'deno';
  if (g.navigator?.userAgent?.includes('Cloudflare-Workers')) return 'workerd';
  if (g.process?.versions?.node) return 'node';
  return 'edge';
}

function unref(t: unknown): void {
  (t as { unref?: () => void })?.unref?.();
}

const KEY_RE = /^hfvk_([a-z2-7]{8})_[a-z2-7]{40}$/;

class Client implements Vpn {
  private state: VpnState = 'connecting';
  private listeners = new Set<(s: VpnState) => void>();
  private metrics: Metrics;
  private http: HttpClient;
  private targets = new Map<string, { client: TargetClient; fingerprint: string }>();
  private carrier: Carrier | null = null;
  private hubCert!: HubCert;
  private statusStale = false;
  private nodeCertExpires = '';
  private networkMap!: NetworkMap;
  private ticket!: RelayTicket;
  private joined!: Joined;
  private keys!: NodeKeyPair;
  private local!: Local;
  private backends!: Backends;
  private timers: ReturnType<typeof setInterval>[] = [];
  private refreshing: Promise<void> | null = null;
  private lastNameRefresh = 0;
  private reconnecting = false;
  private closedFlag = false;
  private doFetch: FetchLike;

  constructor(
    private o: ConnectOptions,
    private hub: string,
  ) {
    this.metrics = new Metrics(o.onMetric);
    this.http = new HttpClient({ openStream: (req, signal) => this.openStream(req, signal) });
    this.doFetch = o.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  // ---- hub API ----------------------------------------------------------------------

  private async post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(this.hub + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new VpnError('hub', `the hub ${this.hub} cannot be reached: ${(e as Error).message}`, undefined, { cause: e });
    }
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new VpnError('hub', `the hub answered ${res.status} without JSON`, String(res.status));
    }
    const err = (data as { error?: { code?: string; message?: string } }).error;
    if (!res.ok || err) throw new VpnError('hub', err?.message ?? `the hub answered ${res.status}`, err?.code ?? String(res.status));
    return data as T;
  }

  async join(signal?: AbortSignal): Promise<void> {
    this.backends = await cryptoBackends();
    if (this.o.identity) {
      const { identity, secrets } = importIdentity(this.o.identity);
      this.keys = await nodeKeysFrom(secrets);
      this.joined = { nodeId: identity.node_id, networkId: identity.network_id, name: identity.name, lifetime: 'permanent' } as Joined;
      await this.refreshNow(signal, true);
    } else {
      const key = this.o.key ?? env('HUBFLY_VPN_KEY');
      if (!key || !KEY_RE.test(key)) throw new VpnError('enroll_refused', 'connect() needs a network key (hfvk_…) or a stored identity', 'key_invalid');
      this.keys = await nodeKeysFrom(generateSecrets());
      const name = this.o.name ?? 'sdk';
      const keyHash = hex(await sha256Of(utf8(key)));
      const proof = await nodeProof(this.keys, TYP.enroll, { v: 1, key_hash: keyHash, name, kind: 'sdk', keys: this.keys.keys });
      const res = await this.post<Partial<Joined> & { refused?: { code: string; message: string }; node_id?: string; network_id?: string; node_cert?: Signed }>(
        '/v1/enroll',
        { v: 1, key, name, kind: 'sdk', keys: this.keys.keys, info: { hostname: '', os: runtimeName(), kernel: '', agent_version: `@hubfly/vpn ${VERSION}` }, proof },
        signal,
      );
      if (res.refused) throw new VpnError('enroll_refused', `the hub refused the key: ${res.refused.message || res.refused.code}`, res.refused.code);
      await this.accept(
        { nodeId: res.node_id!, networkId: res.network_id!, name: res.name ?? name, lifetime: res.lifetime ?? 'ephemeral', trust: res.trust!, nodeCert: res.node_cert!, map: res.map!, relay: res.relay! },
        0,
      );
    }
    this.local = {
      nodeId: this.joined.nodeId,
      ikX25519: unb64(this.keys.keys.ik_x25519),
      ikMlkem: unb64(this.keys.keys.ik_mlkem),
      wg: new Uint8Array(0),
      x25519Private: this.keys.secrets.ikX25519,
      mlkemSeed: this.keys.secrets.ikMlkemSeed,
    };
    await this.openCarrier(signal);
    this.setState('connected');
    if (this.timers.length === 0) {
      const tick = setInterval(() => this.tick(), 15_000);
      unref(tick);
      this.timers.push(tick);
    }
  }

  /** Verifies what enrollment or refresh gave and takes it. */
  private async accept(j: Joined, heldSerial: number): Promise<void> {
    const root = this.o.root ?? trustRoot();
    const t = await verifyTrust(j.trust, Date.now(), root);
    const cert = await verifyNodeCert(j.nodeCert, t.hub, Date.now(), { nodeId: j.nodeId, fingerprint: this.keys.fingerprint });
    if (cert.network_id !== j.networkId) throw new VpnError('trust', 'node certificate: other network');
    let map: NetworkMap | null = null;
    try {
      map = await verifyMap(j.map, t.hub, { networkId: j.networkId, nodeId: j.nodeId, fingerprint: this.keys.fingerprint }, heldSerial ? heldSerial - 1 : 0);
    } catch (e) {
      if (!heldSerial) throw e;
    }
    this.hubCert = t.hub;
    this.statusStale = t.statusStale;
    this.nodeCertExpires = cert.expires_at;
    this.joined = { ...j, name: cert.name || j.name, lifetime: cert.lifetime || j.lifetime };
    this.ticket = j.relay;
    if (map && (!this.networkMap || map.serial > this.networkMap.serial)) this.applyMap(map);
  }

  private applyMap(map: NetworkMap): void {
    this.networkMap = map;
    for (const [id, t] of this.targets) {
      const peer = map.peers.find((p) => p.node_id === id);
      if (!peer || peer.fingerprint !== t.fingerprint) {
        t.client.close();
        this.targets.delete(id);
      }
    }
  }

  private async refreshNow(signal?: AbortSignal, first = false): Promise<void> {
    const input = {
      v: 1,
      hub_host: new URL(this.hub).host,
      network_id: this.joined.networkId,
      node_id: this.joined.nodeId,
      nonce: b64(randomBytes(16)),
      ts: Math.floor(Date.now() / 1000),
    };
    const proof = await nodeProof(this.keys, TYP.refresh, input);
    const res = await this.post<{ trust: TrustBundle; node_cert: Signed; map: Signed; relay: RelayTicket }>('/v1/refresh', { input, proof }, signal);
    await this.accept({ ...this.joined, trust: res.trust, nodeCert: res.node_cert, map: res.map, relay: res.relay }, first ? 0 : (this.networkMap?.serial ?? 0));
  }

  async refresh(): Promise<void> {
    if (!this.refreshing) this.refreshing = this.refreshNow().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async openCarrier(signal?: AbortSignal): Promise<void> {
    const url = this.ticket.ws || this.hub.replace(/^http/, 'ws') + '/relay/v1/ws';
    this.carrier = await Carrier.open(
      {
        url,
        networkId: this.joined.networkId,
        nodeId: this.joined.nodeId,
        ticket: this.ticket,
        WebSocket: this.o.WebSocket,
        onStream: (from, payload) => this.targets.get(from)?.client.handleMessage(payload),
        onUnreachable: (peer, reason) => this.targets.get(peer)?.client.handleUnreachable(reason),
        onRtt: (ms) => this.metrics.carrierRtt(ms),
        onClose: (err) => this.carrierLost(err),
      },
      signal,
    );
  }

  private carrierLost(err: Error): void {
    this.carrier = null;
    for (const t of this.targets.values()) t.client.carrierLost(err);
    this.http.closeIdle();
    if (this.closedFlag) return;
    if (this.o.reconnect === false) {
      void this.close();
      return;
    }
    void this.reconnectLoop();
  }

  private async reconnectLoop(): Promise<void> {
    if (this.reconnecting) return;
    this.reconnecting = true;
    this.setState('reconnecting');
    let delay = 1000;
    while (!this.closedFlag) {
      try {
        if (Date.parse(this.ticket.expires_at) - Date.now() < 120_000) await this.refresh();
        await this.openCarrier();
        this.metrics.carrierReconnect();
        this.reconnecting = false;
        this.setState('connected');
        return;
      } catch (e) {
        const code = e instanceof VpnError ? e.detail : undefined;
        // An ephemeral node the hub forgot comes back as a new node with the same key. The relay
        // refuses its carrier with `unauthorized` (PROTOCOL.md 9.5); the hub API answers 401/403/404.
        if (code && ['unauthorized', 'not_found', 'node_unknown', 'auth', '401', '403', '404'].includes(code) && this.o.key && !this.o.identity) {
          try {
            // Target sessions belong to the forgotten node's keys.
            for (const t of this.targets.values()) t.client.close();
            this.targets.clear();
            await this.join();
            this.reconnecting = false;
            return;
          } catch {}
        }
      }
      await new Promise((r) => unref(setTimeout(r, delay * (0.8 + Math.random() * 0.4))));
      delay = Math.min(delay * 2, 60_000);
    }
    this.reconnecting = false;
  }

  private tick(): void {
    if (this.closedFlag) return;
    const now = Date.now();
    // refresh before the ticket, the certificate or a quarter of the map's life runs out
    const mapLeft = Date.parse(this.networkMap.expires_at) - now;
    const mapLife = Date.parse(this.networkMap.expires_at) - Date.parse(this.networkMap.issued_at);
    if (Date.parse(this.ticket.expires_at) - now < 600_000 || mapLeft < mapLife / 4 || Date.parse(this.nodeCertExpires) - now < 8 * 3600_000) {
      this.refresh().catch(() => {});
    }
    const idle = this.o.idleTimeoutMs ?? 60_000;
    for (const t of this.targets.values()) if (t.client.numStreams === 0 && now - t.client.lastUsed > idle) t.client.closeIdle();
  }

  private setState(s: VpnState): void {
    if (this.state === s) return;
    this.state = s;
    for (const fn of this.listeners) {
      try {
        fn(s);
      } catch {}
    }
  }

  // ---- names and targets --------------------------------------------------------------

  private findPeer(name: string): MapPeer | undefined {
    const n = name.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
    const domain = (this.networkMap.domain || '').toLowerCase();
    return this.networkMap.peers.find(
      (p) =>
        p.kind !== 'sdk' &&
        (p.name.toLowerCase() === n || (domain && `${p.name.toLowerCase()}.${domain}` === n) || p.ip4 === n || (p.ip6 && p.ip6.toLowerCase() === n) || p.node_id === n),
    );
  }

  private async peerFor(host: string, via?: string): Promise<MapPeer> {
    const want = via ?? host;
    let peer = this.findPeer(want);
    if (!peer && Date.now() - this.lastNameRefresh > 10_000) {
      this.lastNameRefresh = Date.now();
      await this.refresh().catch(() => {});
      peer = this.findPeer(want);
    }
    if (!peer) {
      throw new VpnError(
        'name_unknown',
        via
          ? `${via} is not a node this SDK node may reach (no link to it)`
          : `${host} is not a node of the network this SDK node may reach; for another host name the node with { via: "<node>" }`,
        'name_unknown',
      );
    }
    return peer;
  }

  private target(peer: MapPeer): TargetClient {
    const t = this.targets.get(peer.node_id);
    if (t) return t.client;
    const remote: Party = { nodeId: peer.node_id, ikX25519: unb64(peer.keys.ik_x25519), ikMlkem: unb64(peer.keys.ik_mlkem), wg: peer.keys.wg ? unb64(peer.keys.wg) : new Uint8Array(0) };
    const client = new TargetClient({
      networkId: this.joined.networkId,
      local: this.local,
      remote,
      metrics: this.metrics,
      send: async (msg: Bytes) => {
        if (!this.carrier) throw new VpnError('carrier', 'the relay connection is down; reconnecting');
        await this.carrier.sendStream(peer.node_id, msg);
      },
    });
    this.targets.set(peer.node_id, { client, fingerprint: peer.fingerprint });
    return client;
  }

  private async waitConnected(signal?: AbortSignal): Promise<void> {
    if (this.state === 'connected') return;
    if (this.state === 'closed') throw new VpnError('closed', 'the VPN client is closed');
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => done(new VpnError('carrier', 'the relay connection is down')), 15_000);
      unref(t);
      const onAbort = () => done(signal!.reason);
      const off = this.on('state', (s) => (s === 'connected' ? done() : s === 'closed' ? done(new VpnError('closed', 'the VPN client is closed')) : undefined));
      signal?.addEventListener('abort', onAbort, { once: true });
      function done(e?: unknown) {
        clearTimeout(t);
        off();
        signal?.removeEventListener('abort', onAbort);
        if (e) reject(e);
        else resolve();
      }
    });
  }

  async openStream(req: OpenRequest & { via?: string }, signal?: AbortSignal): Promise<{ stream: Stream; node: string }> {
    await this.waitConnected(signal);
    const peer = await this.peerFor(req.host, req.via);
    const open: OpenRequest = { host: req.host, port: req.port };
    if (req.tls) {
      open.tls = true;
      open.server_name = req.server_name ?? req.host;
    }
    if (req.timeout_ms) open.timeout_ms = req.timeout_ms;
    const stream = await this.target(peer).open(open, { signal });
    return { stream, node: peer.node_id };
  }

  // ---- public API -------------------------------------------------------------------

  fetch(input: string | URL | Request, init?: VpnRequestInit): Promise<Response> {
    if (this.closedFlag) return Promise.reject(new VpnError('closed', 'the VPN client is closed'));
    return this.http.fetch(input, init);
  }

  async socket(host: string, port: number, opts: SocketOptions = {}): Promise<VpnSocket> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('vpn.socket: bad port');
    const { stream, node } = await this.openStream(
      { host, port, tls: opts.tls, server_name: opts.serverName, timeout_ms: opts.timeoutMs, via: opts.via },
      opts.signal,
    );
    return {
      readable: stream.readable,
      writable: stream.writable,
      node,
      remoteAddress: stream.remote,
      closed: stream.closed,
      closeWrite: () => stream.closeWrite(),
      close: () => stream.reset('cancelled', 'closed by the application'),
      stream,
    };
  }

  nodes(): VpnNode[] {
    const d = this.networkMap.domain;
    return this.networkMap.peers
      .filter((p) => p.kind !== 'sdk')
      .map((p) => ({ id: p.node_id, name: p.name, fqdn: d ? `${p.name}.${d}` : p.name, kind: p.kind, ip4: p.ip4, ip6: p.ip6, fingerprint: p.fingerprint }));
  }

  status(): VpnStatus {
    const m = this.networkMap;
    return {
      state: this.state,
      hub: this.hub,
      hubId: this.hubCert.hub_id,
      networkId: this.joined.networkId,
      nodeId: this.joined.nodeId,
      name: this.joined.name,
      lifetime: this.joined.lifetime,
      ip4: m.self.ip4,
      ip6: m.self.ip6,
      domain: m.domain,
      mapSerial: m.serial,
      mapExpiresAt: m.expires_at,
      certExpiresAt: this.nodeCertExpires,
      observedAddress: this.carrier?.observedAddress ?? '',
      throttled: this.carrier?.throttled ?? false,
      devRoot: !!(this.o.root ?? trustRoot()).dev,
      statusStale: this.statusStale,
      crypto: { ...this.backends },
      targets: [...this.targets.values()].map((t) => ({ node: t.client.nodeId, session: t.client.hasSession, streams: t.client.numStreams })),
    };
  }

  stats(): VpnStats {
    return this.metrics.snapshot();
  }

  on(event: 'state', fn: (state: VpnState) => void): () => void {
    if (event === 'state') this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  off(event: 'state', fn: (state: VpnState) => void): void {
    if (event === 'state') this.listeners.delete(fn);
  }

  identity(): StoredIdentity | null {
    if (this.joined.lifetime === 'ephemeral') return null;
    return exportIdentity(this.hub, this.joined.networkId, this.joined.nodeId, this.joined.name, this.keys.secrets);
  }

  async close(): Promise<void> {
    if (this.closedFlag) return;
    this.closedFlag = true;
    for (const t of this.timers) clearInterval(t);
    this.http.closeIdle();
    for (const t of this.targets.values()) t.client.close();
    this.targets.clear();
    await new Promise((r) => setTimeout(r, 0));
    this.carrier?.close();
    this.carrier = null;
    this.setState('closed');
  }
}

async function locate(key: string, f: FetchLike, signal?: AbortSignal): Promise<string> {
  const m = KEY_RE.exec(key);
  if (!m) throw new VpnError('enroll_refused', 'not a Hubfly space VPN key (hfvk_…)', 'key_invalid');
  const res = await f(`${DEFAULT_LOCATOR}/v1/locate?lookup=${m[1]}`, { signal });
  if (!res.ok) throw new VpnError('hub', `the locator could not find the hub of this key (${res.status}); set HUBFLY_VPN_HUB`, String(res.status));
  const { hub_url } = (await res.json()) as { hub_url?: string };
  if (!hub_url) throw new VpnError('hub', 'the locator gave no hub; set HUBFLY_VPN_HUB');
  return hub_url;
}

/** Joins the network as an SDK node and opens the relay connection. */
export async function connect(opts: ConnectOptions = {}): Promise<Vpn> {
  opts.signal?.throwIfAborted();
  const f: FetchLike = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const stored = opts.identity ? importIdentity(opts.identity).identity : null;
  let hub = opts.hub ?? stored?.hub ?? env('HUBFLY_VPN_HUB');
  if (!hub) hub = await locate(opts.key ?? env('HUBFLY_VPN_KEY') ?? '', f, opts.signal);
  const c = new Client(opts, hubUrl(hub));
  await c.join(opts.signal);
  return c;
}

export { VpnError, StreamResetError, type VpnErrorCode } from './errors';
export { setCryptoBackend, cryptoBackends, type BackendMode, type Backends } from './crypto';
export { setTrustRootForTesting, type StoredIdentity, type RootKey } from './identity';
export type { Metric, MetricName, VpnStats, TargetStats } from './metrics';
export type { VpnRequestInit } from './fetch';
export type { Stream } from './mux';
