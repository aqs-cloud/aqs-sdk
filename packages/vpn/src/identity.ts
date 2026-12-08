/**
 * Trust chain, node keys and stored identities (PROTOCOL.md sections 1 to 4).
 *
 * Nothing is trusted because it came over TLS: the hub certificate verifies under the root
 * built in here, node certificates and maps under the hub certificate's key, with both
 * signatures (Ed25519 and ML-DSA-65) required every time.
 */
import { type Bytes, b64, concat, hex, unb64, utf8 } from './bytes';
import {
  ed25519Public,
  ed25519Sign,
  ed25519Verify,
  mldsaPublic,
  mldsaSign,
  mldsaVerify,
  mlkemPublic,
  randomBytes,
  sha256Of,
  x25519Public,
} from './crypto';
import { VpnError } from './errors';

export const SIG_CONTEXT = 'hubfly-vpn sig v1'; // wire protocol, defined by the VPN server: do not rebrand
export const CLOCK_SKEW_MS = 60_000;
export const TYP = {
  hubCert: 'hfvpn.hub_cert.v1',
  nodeCert: 'hfvpn.node_cert.v1',
  status: 'hfvpn.status.v1',
  release: 'hfvpn.release.v1',
  map: 'hfvpn.map.v1',
  enroll: 'hfvpn.enroll.v1',
  session: 'hfvpn.session.v1',
  refresh: 'hfvpn.refresh.v1',
} as const;

// ---- canonical JSON ---------------------------------------------------------------------

/** Compares strings by their UTF-8 bytes (= by code points, not UTF-16 units). */
function cmpUtf8(a: string, b: string): number {
  const ai = a[Symbol.iterator]();
  const bi = b[Symbol.iterator]();
  for (;;) {
    const x = ai.next();
    const y = bi.next();
    if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
    const d = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (d) return d;
  }
}

function str(s: string): string {
  let o = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) o += '\\"';
    else if (c === 0x5c) o += '\\\\';
    else if (c >= 0x20) o += s[i];
    else if (c === 8) o += '\\b';
    else if (c === 12) o += '\\f';
    else if (c === 10) o += '\\n';
    else if (c === 13) o += '\\r';
    else if (c === 9) o += '\\t';
    else o += '\\u00' + c.toString(16).padStart(2, '0');
  }
  return o + '"';
}

/** Canonical JSON (`proto.Canonical`): sorted keys by UTF-8 bytes, no whitespace, minimal escapes, integers only. */
export function canonical(v: unknown): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(v)) throw new TypeError('canonical JSON holds integers below 2^53 only');
      return String(v);
    case 'string':
      return str(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o).filter((k) => o[k] !== undefined);
      keys.sort(cmpUtf8);
      return '{' + keys.map((k) => str(k) + ':' + canonical(o[k])).join(',') + '}';
    }
  }
  throw new TypeError(`canonical JSON cannot hold ${typeof v}`);
}

export function sigInput(typ: string, message: Bytes): Bytes {
  return concat(utf8(SIG_CONTEXT), new Uint8Array([0]), utf8(typ), new Uint8Array([0]), message);
}

// ---- types ------------------------------------------------------------------------------

export interface HybridPublicKey {
  ed25519: string;
  mldsa65: string;
}
export interface HybridSignature {
  kid: string;
  ed25519: string;
  mldsa65: string;
}
export interface Signed {
  typ: string;
  payload: string;
  sig: HybridSignature;
  lock: HybridSignature | null;
}
export interface RootKey {
  v: number;
  kid: string;
  ed25519: string;
  mldsa65: string;
  created_at: string;
  dev?: boolean;
}
export interface TrustBundle {
  hub_cert: Signed;
  status?: Signed | null;
}
export interface NodeKeys {
  wg: string;
  ik_x25519: string;
  ik_mlkem: string;
  sig_ed25519: string;
  sig_mldsa: string;
}
export interface HubCert {
  v: number;
  kid: string;
  hub_id: string;
  keys: HybridPublicKey;
  roles: string[];
  hosts: string[];
  not_before: string;
  expires_at: string;
}
export interface StatusDocument {
  v: number;
  seq: number;
  revoked_hub_kids: string[];
  revoked_nodes: string[];
  min_agent_version?: string;
  issued_at: string;
  expires_at: string;
}
export interface NodeCert {
  v: number;
  network_id: string;
  node_id: string;
  name: string;
  kind: string;
  lifetime: string;
  ip4: string;
  ip6: string;
  keys: NodeKeys;
  fingerprint: string;
  hub_kid: string;
  issued_at: string;
  expires_at: string;
}
export interface PortRule {
  protocol: string;
  ports: string[];
}
export interface MapPeer {
  node_id: string;
  name: string;
  kind: string;
  ip4: string;
  ip6: string;
  keys: NodeKeys;
  fingerprint: string;
  path?: string;
  via?: string[];
  allowed_ips?: string[];
  link_ids?: string[];
  transit?: boolean;
}
export interface NetworkMap {
  v: number;
  network_id: string;
  revision: number;
  serial: number;
  hub_kid: string;
  issued_at: string;
  expires_at: string;
  domain: string;
  cidr4?: string;
  cidr6?: string;
  self: { node_id: string; name: string; kind: string; lifetime?: string; ip4: string; ip6: string; fingerprint: string; tags?: string[] };
  peers: MapPeer[];
  dns?: { enabled: boolean; domain: string; records: { name: string; node_id: string; ip4: string; ip6: string }[] };
  relays?: { id: string; udp: string[]; ws: string }[];
  [k: string]: unknown;
}

// ---- root -------------------------------------------------------------------------------

/** The root public key built into this package (hubfly-vpn/internal/identity/root.json). */
export const EMBEDDED_ROOT: RootKey = {
  v: 1,
  kid: '7c51a13da3bad61a',
  ed25519: 'dhRF8cluvEj0xcaevDBOSPLBBaXuIbk2sP4ew0P4YD4=',
  mldsa65: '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',
  created_at: '2026-12-04T00:00:00Z',
  dev: true,
};

let rootOverride: RootKey | null = null;

/**
 * Replaces the root for tests and labs. Like the agent, only a package that embeds the
 * development root accepts an override; a release embeds the owner's root and refuses it.
 */
export function setTrustRootForTesting(root: RootKey | null): void {
  if (root && !EMBEDDED_ROOT.dev) throw new VpnError('trust', 'this build accepts no root override');
  rootOverride = root;
}

export function trustRoot(): RootKey {
  return rootOverride ?? EMBEDDED_ROOT;
}

// ---- hashes, kids, fingerprints -----------------------------------------------------------

function key(value: string, size: number, name: string): Bytes {
  let raw: Bytes;
  try {
    raw = unb64(value);
  } catch {
    throw new VpnError('trust', `bad ${name} key`);
  }
  if (raw.length !== size) throw new VpnError('trust', `bad ${name} key`);
  return raw;
}

export async function hybridKid(k: HybridPublicKey): Promise<string> {
  return hex(await sha256Of(concat(key(k.ed25519, 32, 'ed25519'), key(k.mldsa65, 1952, 'mldsa65')))).slice(0, 16);
}

/** SHA-256 hex over the raw keys in order (an empty `wg` contributes nothing). */
export async function fingerprint(k: NodeKeys): Promise<string> {
  const parts = [
    ...(k.wg ? [key(k.wg, 32, 'wg')] : []),
    key(k.ik_x25519, 32, 'ik_x25519'),
    key(k.ik_mlkem, 1568, 'ik_mlkem'),
    key(k.sig_ed25519, 32, 'sig_ed25519'),
    key(k.sig_mldsa, 1952, 'sig_mldsa'),
  ];
  return hex(await sha256Of(concat(...parts)));
}

/** Both signatures must verify, and `sig.kid` must name the expected key. */
export async function verifyHybrid(pub: HybridPublicKey, kid: string, sig: HybridSignature, typ: string, message: Bytes): Promise<boolean> {
  if (!sig || sig.kid !== kid) return false;
  let ed: Bytes, ml: Bytes, edSig: Bytes, mlSig: Bytes;
  try {
    ed = unb64(pub.ed25519);
    ml = unb64(pub.mldsa65);
    edSig = unb64(sig.ed25519);
    mlSig = unb64(sig.mldsa65);
  } catch {
    return false;
  }
  const input = sigInput(typ, message);
  const [a, b] = await Promise.all([ed25519Verify(ed, edSig, input), mldsaVerify(ml, mlSig, input)]);
  return a && b;
}

/** Verifies an envelope of type `typ` under `pub` and parses its payload. */
export async function openSigned<T>(s: Signed, typ: string, pub: HybridPublicKey, kid: string, what: string): Promise<T> {
  if (!s || s.typ !== typ || typeof s.payload !== 'string') throw new VpnError('trust', `${what}: not a ${typ} envelope`);
  if (!(await verifyHybrid(pub, kid, s.sig, typ, utf8(s.payload)))) throw new VpnError('trust', `${what}: signature does not verify`);
  try {
    return JSON.parse(s.payload) as T;
  } catch {
    throw new VpnError('trust', `${what}: payload is not JSON`);
  }
}

const ms = (t: string) => {
  const v = Date.parse(t);
  if (Number.isNaN(v)) throw new VpnError('trust', `bad time ${t}`);
  return v;
};

// ---- verifier ---------------------------------------------------------------------------

export interface VerifiedTrust {
  hub: HubCert;
  status: StatusDocument | null;
  statusStale: boolean;
}

/** PROTOCOL.md 2.4: the hub certificate (and status document) under the root. */
export async function verifyTrust(b: TrustBundle, now = Date.now(), root = trustRoot(), minStatusSeq = 0): Promise<VerifiedTrust> {
  const rootPub = { ed25519: root.ed25519, mldsa65: root.mldsa65 };
  let status: StatusDocument | null = null;
  let statusStale = false;
  if (b.status) {
    status = await openSigned<StatusDocument>(b.status, TYP.status, rootPub, root.kid, 'status document');
    if (status.seq < minStatusSeq) throw new VpnError('trust', 'status document: older than the one held');
    statusStale = now > ms(status.expires_at);
  }
  const hub = await openSigned<HubCert>(b.hub_cert, TYP.hubCert, rootPub, root.kid, 'hub certificate');
  if (hub.kid !== (await hybridKid(hub.keys))) throw new VpnError('trust', 'hub certificate: kid does not match its keys');
  const nb = ms(hub.not_before);
  const exp = ms(hub.expires_at);
  if (now < nb - CLOCK_SKEW_MS || now > exp + CLOCK_SKEW_MS) throw new VpnError('trust', 'hub certificate: outside its validity');
  if (exp - nb > 31 * 86400_000) throw new VpnError('trust', 'hub certificate: lifetime above 31 days');
  if (status?.revoked_hub_kids?.includes(hub.kid)) throw new VpnError('trust', 'hub certificate: revoked');
  if (!hub.roles?.includes('coordinator')) throw new VpnError('trust', 'hub certificate: not a coordinator');
  return { hub, status, statusStale };
}

/** A node certificate signed by the verified hub, inside its validity, for these keys. */
export async function verifyNodeCert(s: Signed, hub: HubCert, now = Date.now(), expect?: { nodeId?: string; fingerprint?: string }): Promise<NodeCert> {
  const c = await openSigned<NodeCert>(s, TYP.nodeCert, hub.keys, hub.kid, 'node certificate');
  if (c.hub_kid !== hub.kid) throw new VpnError('trust', 'node certificate: other hub key');
  if (now < ms(c.issued_at) - CLOCK_SKEW_MS || now > ms(c.expires_at) + CLOCK_SKEW_MS) throw new VpnError('trust', 'node certificate: outside its validity');
  if (c.fingerprint !== (await fingerprint(c.keys))) throw new VpnError('trust', 'node certificate: fingerprint does not match its keys');
  if (expect?.nodeId && c.node_id !== expect.nodeId) throw new VpnError('trust', 'node certificate: other node');
  if (expect?.fingerprint && c.fingerprint !== expect.fingerprint) throw new VpnError('trust', 'node certificate: other keys');
  return c;
}

/** PROTOCOL.md 4.3. */
export async function verifyMap(
  s: Signed,
  hub: HubCert,
  self: { networkId?: string; nodeId: string; fingerprint: string },
  heldSerial = 0,
  now = Date.now(),
): Promise<NetworkMap> {
  const m = await openSigned<NetworkMap>(s, TYP.map, hub.keys, hub.kid, 'network map');
  if (m.hub_kid !== hub.kid) throw new VpnError('trust', 'network map: other hub key');
  if ((self.networkId && m.network_id !== self.networkId) || m.self?.node_id !== self.nodeId) throw new VpnError('trust', 'network map: not ours');
  if (m.self.fingerprint !== self.fingerprint) throw new VpnError('trust', 'network map: fingerprint is not ours');
  if (now < ms(m.issued_at) - CLOCK_SKEW_MS || now > ms(m.expires_at)) throw new VpnError('trust', 'network map: outside its validity');
  if (!(m.serial > heldSerial)) throw new VpnError('trust', 'network map: not newer than the one held');
  if (!Array.isArray(m.peers)) m.peers = [];
  return m;
}

// ---- node keys and identities -------------------------------------------------------------

/** The private halves of a node's keys, as raw seeds. */
export interface NodeSecrets {
  ikX25519: Bytes; // 32
  ikMlkemSeed: Bytes; // 64
  sigEd25519Seed: Bytes; // 32
  sigMldsaSeed: Bytes; // 32
}

export interface NodeKeyPair {
  secrets: NodeSecrets;
  keys: NodeKeys;
  fingerprint: string;
}

export async function nodeKeysFrom(secrets: NodeSecrets): Promise<NodeKeyPair> {
  const keys: NodeKeys = {
    wg: '',
    ik_x25519: b64(await x25519Public(secrets.ikX25519)),
    ik_mlkem: b64(await mlkemPublic(secrets.ikMlkemSeed)),
    sig_ed25519: b64(await ed25519Public(secrets.sigEd25519Seed)),
    sig_mldsa: b64(await mldsaPublic(secrets.sigMldsaSeed)),
  };
  return { secrets, keys, fingerprint: await fingerprint(keys) };
}

export function generateSecrets(): NodeSecrets {
  return { ikX25519: randomBytes(32), ikMlkemSeed: randomBytes(64), sigEd25519Seed: randomBytes(32), sigMldsaSeed: randomBytes(32) };
}

/** A node proof (PROTOCOL.md 3): both signatures over the canonical JSON of `input`, kid = fingerprint[:16]. */
export async function nodeProof(k: NodeKeyPair, typ: string, input: unknown): Promise<HybridSignature> {
  const msg = sigInput(typ, utf8(canonical(input)));
  const [ed, ml] = await Promise.all([ed25519Sign(k.secrets.sigEd25519Seed, msg), mldsaSign(k.secrets.sigMldsaSeed, msg)]);
  return { kid: k.fingerprint.slice(0, 16), ed25519: b64(ed), mldsa65: b64(ml) };
}

/** Signs an envelope with hybrid seeds (tests and the fake hub use it). */
export async function signEnvelope(seeds: { ed25519: Bytes; mldsa65: Bytes }, kid: string, typ: string, payload: unknown): Promise<Signed> {
  const text = typeof payload === 'string' ? payload : canonical(payload);
  const msg = sigInput(typ, utf8(text));
  const [ed, ml] = await Promise.all([ed25519Sign(seeds.ed25519, msg), mldsaSign(seeds.mldsa65, msg)]);
  return { typ, payload: text, sig: { kid, ed25519: b64(ed), mldsa65: b64(ml) }, lock: null };
}

/** Public half of hybrid seeds, with its kid. */
export async function hybridPublic(seeds: { ed25519: Bytes; mldsa65: Bytes }): Promise<HybridPublicKey & { kid: string }> {
  const pub = { ed25519: b64(await ed25519Public(seeds.ed25519)), mldsa65: b64(await mldsaPublic(seeds.mldsa65)) };
  return { ...pub, kid: await hybridKid(pub) };
}

/**
 * A permanent SDK node, saved by the application (a secret store, an environment variable) and
 * passed back as `connect({ identity })`: the SDK then refreshes instead of enrolling again.
 * It holds private keys: store it like a password.
 */
export interface StoredIdentity {
  v: 1;
  hub: string;
  network_id: string;
  node_id: string;
  name: string;
  secrets: { ik_x25519: string; ik_mlkem_seed: string; sig_ed25519_seed: string; sig_mldsa_seed: string };
}

export function exportIdentity(hub: string, networkId: string, nodeId: string, name: string, s: NodeSecrets): StoredIdentity {
  return {
    v: 1,
    hub,
    network_id: networkId,
    node_id: nodeId,
    name,
    secrets: { ik_x25519: b64(s.ikX25519), ik_mlkem_seed: b64(s.ikMlkemSeed), sig_ed25519_seed: b64(s.sigEd25519Seed), sig_mldsa_seed: b64(s.sigMldsaSeed) },
  };
}

export function importIdentity(id: StoredIdentity | string): { identity: StoredIdentity; secrets: NodeSecrets } {
  const identity = (typeof id === 'string' ? JSON.parse(id) : id) as StoredIdentity;
  if (identity?.v !== 1 || !identity.node_id || !identity.network_id || !identity.secrets) throw new VpnError('identity', 'not a stored @aqs/vpn identity');
  const s = identity.secrets;
  const secrets = {
    ikX25519: unb64(s.ik_x25519),
    ikMlkemSeed: unb64(s.ik_mlkem_seed),
    sigEd25519Seed: unb64(s.sig_ed25519_seed),
    sigMldsaSeed: unb64(s.sig_mldsa_seed),
  };
  if (secrets.ikX25519.length !== 32 || secrets.ikMlkemSeed.length !== 64 || secrets.sigEd25519Seed.length !== 32 || secrets.sigMldsaSeed.length !== 32) {
    throw new VpnError('identity', 'stored identity has keys of the wrong size');
  }
  return { identity, secrets };
}
