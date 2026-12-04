/**
 * An in-process hub, relay and target agent, in TypeScript, for end-to-end tests of fetch and
 * sockets: `/v1/enroll`, `/v1/refresh`, `/relay/v1/ws` (the carrier of PROTOCOL.md 9.5) and one
 * target node whose agent answers HFPQ in stream mode and dials what streams open, on 127.0.0.1.
 */
import type { ServerWebSocket } from 'bun';
import { b64, concat, hex, unb64, utf8 } from '../src/bytes';
import { CARRIER, carrierHelloTag, encodeCarrierFrame, parseCarrierFrame } from '../src/carrier';
import { randomBytes, sha256Of } from '../src/crypto';
import { MODE, REJECT, Responder, TYPE, parseHeader, reject as rejectMsg } from '../src/hfpq';
import {
  type NodeKeys,
  type RootKey,
  type Signed,
  TYP,
  canonical,
  fingerprint,
  generateSecrets,
  hybridPublic,
  nodeKeysFrom,
  signEnvelope,
  verifyHybrid,
} from '../src/identity';
import { MSG, Session, type Stream } from '../src/mux';

export interface FakeHubOptions {
  /** Ports the target's stream rule allows (default: every port). */
  allowPorts?: number[];
  /** Answer Reject 1 this many times before taking an Init (map not there yet). */
  rejectFirst?: number;
  /** Refuse enrollment with this code. */
  refuse?: string;
  /** Make the map's serial not move on refresh. */
  networkId?: string;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function startFakeHub(opts: FakeHubOptions = {}) {
  const now = Date.now();
  const rootSeeds = { ed25519: randomBytes(32), mldsa65: randomBytes(32) };
  const hubSeeds = { ed25519: randomBytes(32), mldsa65: randomBytes(32) };
  const rootPub = await hybridPublic(rootSeeds);
  const hubPub = await hybridPublic(hubSeeds);
  const root: RootKey = { v: 1, kid: rootPub.kid, ed25519: rootPub.ed25519, mldsa65: rootPub.mldsa65, created_at: iso(now), dev: true };
  const networkId = opts.networkId ?? 'vpn_test-network';
  const domain = 'acme.vpn.internal';
  const hubCert = await signEnvelope(rootSeeds, root.kid, TYP.hubCert, {
    v: 1,
    kid: hubPub.kid,
    hub_id: 'vpnh_test',
    keys: { ed25519: hubPub.ed25519, mldsa65: hubPub.mldsa65 },
    roles: ['coordinator', 'relay'],
    hosts: ['127.0.0.1'],
    not_before: iso(now - 3600_000),
    expires_at: iso(now + 20 * 86400_000),
  });
  const status = await signEnvelope(rootSeeds, root.kid, TYP.status, {
    v: 1,
    seq: 1,
    revoked_hub_kids: [],
    revoked_nodes: [],
    issued_at: iso(now - 3600_000),
    expires_at: iso(now + 30 * 86400_000),
  });
  const trust = { hub_cert: hubCert, status };

  // The target node and its agent.
  const targetSecrets = generateSecrets();
  const targetPair = await nodeKeysFrom(targetSecrets);
  const targetKeys: NodeKeys = { ...targetPair.keys, wg: b64(randomBytes(32)) };
  const target = {
    node_id: 'vpnn_target-1',
    name: 'db-server',
    kind: 'device',
    ip4: '10.81.4.9',
    ip6: 'fd7a:115c:a1e0::9',
    keys: targetKeys,
    fingerprint: await fingerprint(targetKeys),
  };

  interface SdkNode {
    nodeId: string;
    name: string;
    keys: NodeKeys;
    fingerprint: string;
    bindId: string;
    bindKey: Uint8Array;
    lifetime: string;
  }
  const nodes = new Map<string, SdkNode>();
  let serial = now;
  let seq = 0;
  const stats = { enrolls: 0, refreshes: 0, opens: [] as { host: string; port: number; tls?: boolean }[], inits: 0, carriers: 0 };
  let rejectsLeft = opts.rejectFirst ?? 0;

  async function issue(n: SdkNode) {
    const t = Date.now();
    const nodeCert = await signEnvelope(hubSeeds, hubPub.kid, TYP.nodeCert, {
      v: 1,
      network_id: networkId,
      node_id: n.nodeId,
      name: n.name,
      kind: 'sdk',
      lifetime: n.lifetime,
      ip4: '10.81.7.10',
      ip6: 'fd7a:115c:a1e0::30a',
      keys: n.keys,
      fingerprint: n.fingerprint,
      hub_kid: hubPub.kid,
      issued_at: iso(t - 1000),
      expires_at: iso(t + 86400_000),
    });
    const map = await signEnvelope(hubSeeds, hubPub.kid, TYP.map, {
      v: 1,
      network_id: networkId,
      revision: 3,
      serial: ++serial,
      hub_kid: hubPub.kid,
      issued_at: iso(t - 1000),
      expires_at: iso(t + 86400_000),
      domain,
      cidr4: '10.81.4.0/22',
      cidr6: 'fd7a:115c:a1e0::/64',
      self: { node_id: n.nodeId, name: n.name, kind: 'sdk', lifetime: n.lifetime, expires_at: null, tags: [], ip4: '10.81.7.10', ip6: 'fd7a:115c:a1e0::30a', fingerprint: n.fingerprint, roles: { router: false, exit: false, hop: false }, nat_mappings: [] },
      peers: [{ ...target, path: 'relay', via: [], allowed_ips: [], link_ids: ['vpnl_1'], transit: false }],
      inbound: [],
      streams: [],
      routes: [],
      exit: null,
      hops: [],
      dns: { enabled: true, domain, records: [] },
      relays: [{ id: 'relay-1', udp: [], ws: `${wsBase}/relay/v1/ws` }],
    });
    const relay = { relay_id: 'relay-1', udp: [], ws: `${wsBase}/relay/v1/ws`, bind_id: n.bindId, bind_key: b64(n.bindKey), expires_at: iso(t + 3600_000) };
    return { trust, node_cert: nodeCert, map, relay };
  }

  // carrier sockets by node id
  const carriers = new Map<string, ServerWebSocket<{ nodeId?: string }>>();
  const sendToSdk = (sdk: string, payload: Uint8Array) => carriers.get(sdk)?.send(encodeCarrierFrame(CARRIER.stream, target.node_id, payload));

  // The target agent: one responder per SDK peer, sessions by id.
  const responders = new Map<string, Responder>();
  const sessions = new Map<string, Session>();
  const sessionsByPeer = new Map<string, Session[]>();
  const targetLocal = {
    nodeId: target.node_id,
    ikX25519: unb64(targetKeys.ik_x25519),
    ikMlkem: unb64(targetKeys.ik_mlkem),
    wg: unb64(targetKeys.wg),
    x25519Private: targetSecrets.ikX25519,
    mlkemSeed: targetSecrets.ikMlkemSeed,
  };

  async function agentMessage(from: string, msg: Uint8Array) {
    if (msg[0] === MSG.handshake) {
      const m = msg.subarray(1);
      let h;
      try {
        h = parseHeader(m);
      } catch {
        return;
      }
      if (h.mode !== MODE.stream) return;
      const peer = nodes.get(from);
      const reply = (b: Uint8Array) => sendToSdk(from, concat(new Uint8Array([MSG.handshake]), b));
      if (h.type === TYPE.init) {
        stats.inits++;
        if (!peer || rejectsLeft > 0) {
          rejectsLeft--;
          return reply(rejectMsg(h, REJECT.unknownPeer));
        }
        const k = `${from}/${hex(h.session)}`;
        let r = responders.get(k);
        if (!r) {
          r = await Responder.create({
            mode: MODE.stream,
            networkId,
            local: targetLocal,
            remote: { nodeId: from, ikX25519: unb64(peer.keys.ik_x25519), ikMlkem: unb64(peer.keys.ik_mlkem), wg: new Uint8Array(0) },
          });
          responders.set(k, r);
        }
        reply(await r.handleInit(m));
      } else if (h.type === TYPE.confirm) {
        const k = `${from}/${hex(h.session)}`;
        const r = responders.get(k);
        if (!r) return;
        let res;
        try {
          res = r.handleConfirm(m);
        } catch {
          return;
        }
        if (!sessions.has(k)) {
          const s = new Session({ keys: res.keys, initiator: false, send: (b) => void sendToSdk(from, b), onOpen: (st, req) => void onOpen(st, req), keepaliveMs: 0 });
          sessions.set(k, s);
          sessionsByPeer.set(from, [...(sessionsByPeer.get(from) ?? []), s]);
        }
        reply(res.installed);
      }
    } else if (msg[0] === MSG.record && msg.length > 17) {
      const s = sessions.get(`${from}/${hex(msg.subarray(1, 17))}`);
      s?.handleRecord(msg).catch(() => {});
    }
  }

  async function onOpen(st: Stream, req: { host: string; port: number; tls?: boolean }) {
    stats.opens.push(req);
    const h = req.host.toLowerCase();
    if (![target.name, `${target.name}.${domain}`, 'localhost', '127.0.0.1', target.ip4].includes(h)) return st.reset('resolve', `${req.host} does not resolve on ${target.name}`);
    if (opts.allowPorts && !opts.allowPorts.includes(req.port)) return st.reset('denied', `no stream rule allows ${req.host}:${req.port}`);
    let sock: Awaited<ReturnType<typeof Bun.connect>>;
    try {
      sock = await Bun.connect({
        hostname: '127.0.0.1',
        port: req.port,
        socket: {
          data: (_s, d) => void st.write(new Uint8Array(d)).catch(() => {}),
          close: () => void st.closeWrite().catch(() => {}),
          error: () => st.reset('internal', 'socket error'),
        },
      });
    } catch {
      return st.reset('refused', `connection refused by ${req.host}:${req.port}`);
    }
    await st.accept(`127.0.0.1:${req.port}`);
    const r = st.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        sock.write(value);
      }
      sock.end();
    } catch {
      sock.end();
    }
  }

  let wsBase = '';
  const server: Bun.Server<{ nodeId?: string }> = Bun.serve<{ nodeId?: string }>({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req, srv): Promise<Response | undefined> {
      const url = new URL(req.url);
      if (url.pathname === '/relay/v1/ws') {
        if (srv.upgrade(req, { data: {} })) return undefined;
        return new Response('upgrade expected', { status: 400 });
      }
      if (req.method === 'POST' && url.pathname === '/v1/enroll') {
        const body = (await req.json()) as { key: string; name: string; kind: string; keys: NodeKeys; proof: { kid: string; ed25519: string; mldsa65: string } };
        stats.enrolls++;
        if (opts.refuse) return Response.json({ refused: { code: opts.refuse, message: 'refused by the test' } });
        const fp = await fingerprint(body.keys);
        const keyHash = hex(await sha256Of(utf8(body.key)));
        const ok = await verifyHybrid(
          { ed25519: body.keys.sig_ed25519, mldsa65: body.keys.sig_mldsa },
          fp.slice(0, 16),
          body.proof,
          TYP.enroll,
          utf8(canonical({ v: 1, key_hash: keyHash, name: body.name, kind: body.kind, keys: body.keys })),
        );
        if (!ok || body.kind !== 'sdk') return Response.json({ error: { code: 'bad_proof', message: 'proof does not verify' } }, { status: 400 });
        const lifetime = body.key.startsWith('hfvk_permanen_') ? 'permanent' : 'ephemeral';
        const n: SdkNode = { nodeId: `eph_${(++seq).toString().padStart(20, 'a')}`, name: body.name, keys: body.keys, fingerprint: fp, bindId: hex(randomBytes(8)), bindKey: randomBytes(32), lifetime };
        nodes.set(n.nodeId, n);
        const issued = await issue(n);
        return Response.json({ node_id: n.nodeId, network_id: networkId, name: n.name, lifetime, ip4: '10.81.7.10', ip6: 'fd7a:115c:a1e0::30a', hub: { id: 'vpnh_test', url: `http://${url.host}` }, ...issued });
      }
      if (req.method === 'POST' && url.pathname === '/v1/refresh') {
        const body = (await req.json()) as { input: { node_id: string; network_id: string; hub_host: string; ts: number }; proof: { kid: string; ed25519: string; mldsa65: string } };
        stats.refreshes++;
        const n = nodes.get(body.input.node_id);
        if (!n) return Response.json({ error: { code: 'node_unknown', message: 'no such node' } }, { status: 404 });
        const ok = await verifyHybrid({ ed25519: n.keys.sig_ed25519, mldsa65: n.keys.sig_mldsa }, n.fingerprint.slice(0, 16), body.proof, TYP.refresh, utf8(canonical(body.input)));
        if (!ok || body.input.hub_host !== url.host || Math.abs(body.input.ts - Date.now() / 1000) > 60) return Response.json({ error: { code: 'auth', message: 'bad proof' } }, { status: 401 });
        return Response.json(await issue(n));
      }
      return Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 });
    },
    websocket: {
      async message(ws, raw) {
        if (typeof raw === 'string') {
          const m = JSON.parse(raw) as { t: string; d: { network_id: string; node_id: string; bind_id: string; ts: number; tag: string } };
          const n = nodes.get(m.d?.node_id);
          if (m.t !== 'hello' || !n || n.bindId !== m.d.bind_id || Math.abs(m.d.ts - Date.now() / 1000) > 60 || m.d.tag !== (await carrierHelloTag(n.bindKey, m.d.network_id, n.nodeId, m.d.ts))) {
            ws.send(JSON.stringify({ t: 'error', d: { code: 'unauthorized', message: 'the hello does not match a node of this relay' } }));
            return ws.close();
          }
          ws.data.nodeId = n.nodeId;
          carriers.set(n.nodeId, ws);
          stats.carriers++;
          ws.send(JSON.stringify({ t: 'welcome', d: { observed_address: '127.0.0.1:1', throttled: false } }));
          return;
        }
        if (!ws.data.nodeId) return ws.close();
        const f = parseCarrierFrame(new Uint8Array(raw));
        if (f.type === CARRIER.keepalive) return void ws.send(encodeCarrierFrame(CARRIER.keepalive, '', f.payload));
        if (f.type !== CARRIER.stream) return;
        if (f.peer !== target.node_id) return void ws.send(encodeCarrierFrame(CARRIER.unreachable, f.peer, new Uint8Array([2])));
        if (targetOffline) return void ws.send(encodeCarrierFrame(CARRIER.unreachable, f.peer, new Uint8Array([2])));
        await agentMessage(ws.data.nodeId, f.payload.slice());
      },
      close(ws) {
        if (ws.data.nodeId && carriers.get(ws.data.nodeId) === ws) carriers.delete(ws.data.nodeId);
      },
    },
  });
  wsBase = `ws://127.0.0.1:${server.port}`;
  let targetOffline = false;

  return {
    url: `http://127.0.0.1:${server.port}`,
    root,
    target,
    domain,
    networkId,
    stats,
    nodes,
    trust,
    hubSeeds,
    hubPub,
    rootSeeds,
    issue: async (nodeId: string) => issue(nodes.get(nodeId)!),
    setTargetOffline(v: boolean) {
      targetOffline = v;
    },
    /** Drops every carrier (the relay restarts). */
    dropCarriers() {
      for (const ws of carriers.values()) ws.close(1012, 'restart');
      carriers.clear();
    },
    sessionsOf: (sdk: string) => sessionsByPeer.get(sdk) ?? [],
    stop: () => server.stop(true),
  };
}

export type FakeHub = Awaited<ReturnType<typeof startFakeHub>>;
export type { Signed };
