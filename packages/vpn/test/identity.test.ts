import { describe, expect, test } from 'bun:test';
import { randomBytes } from '../src/crypto';
import {
  EMBEDDED_ROOT,
  TYP,
  canonical,
  exportIdentity,
  generateSecrets,
  hybridKid,
  hybridPublic,
  importIdentity,
  nodeKeysFrom,
  nodeProof,
  setTrustRootForTesting,
  signEnvelope,
  trustRoot,
  verifyHybrid,
  verifyMap,
  verifyTrust,
} from '../src/identity';
import { utf8 } from '../src/bytes';

const iso = (ms: number) => new Date(ms).toISOString();

async function chain(over: Record<string, unknown> = {}) {
  const rootSeeds = { ed25519: randomBytes(32), mldsa65: randomBytes(32) };
  const hubSeeds = { ed25519: randomBytes(32), mldsa65: randomBytes(32) };
  const rp = await hybridPublic(rootSeeds);
  const hp = await hybridPublic(hubSeeds);
  const now = Date.now();
  const root = { v: 1, kid: rp.kid, ed25519: rp.ed25519, mldsa65: rp.mldsa65, created_at: iso(now) };
  const cert = { v: 1, kid: hp.kid, hub_id: 'h', keys: { ed25519: hp.ed25519, mldsa65: hp.mldsa65 }, roles: ['coordinator'], hosts: [], not_before: iso(now - 1000), expires_at: iso(now + 86400_000), ...over };
  return { root, rootSeeds, hubSeeds, hp, now, hub_cert: await signEnvelope(rootSeeds, rp.kid, TYP.hubCert, cert) };
}

describe('identity', () => {
  test('canonical JSON sorts by UTF-8 bytes and refuses floats', () => {
    expect(canonical({ '🚀': 1, '￭': 2, z: 3 })).toBe('{"z":3,"￭":2,"🚀":1}');
    expect(canonical({ a: undefined, b: [null] })).toBe('{"b":[null]}');
    expect(() => canonical({ x: 1.5 })).toThrow();
  });

  test('the embedded root is the development root of hubfly-vpn', async () => {
    expect(EMBEDDED_ROOT.dev).toBe(true);
    expect(await hybridKid(EMBEDDED_ROOT)).toBe(EMBEDDED_ROOT.kid);
    expect(trustRoot()).toBe(EMBEDDED_ROOT);
    const c = await chain();
    setTrustRootForTesting(c.root);
    expect(trustRoot()).toBe(c.root);
    setTrustRootForTesting(null);
  });

  test('hub certificate rules: validity, lifetime, role, revocation', async () => {
    const ok = await chain();
    expect((await verifyTrust({ hub_cert: ok.hub_cert }, ok.now, ok.root)).hub.hub_id).toBe('h');
    const long = await chain({ expires_at: iso(Date.now() + 40 * 86400_000) });
    await expect(verifyTrust({ hub_cert: long.hub_cert }, long.now, long.root)).rejects.toThrow(/31 days/);
    const relayOnly = await chain({ roles: ['relay'] });
    await expect(verifyTrust({ hub_cert: relayOnly.hub_cert }, relayOnly.now, relayOnly.root)).rejects.toThrow(/coordinator/);
    await expect(verifyTrust({ hub_cert: ok.hub_cert }, ok.now + 2 * 86400_000, ok.root)).rejects.toThrow(/validity/);
    const status = await signEnvelope(ok.rootSeeds, ok.root.kid, TYP.status, { v: 1, seq: 2, revoked_hub_kids: [ok.hp.kid], revoked_nodes: [], issued_at: iso(ok.now), expires_at: iso(ok.now + 1000) });
    await expect(verifyTrust({ hub_cert: ok.hub_cert, status }, ok.now, ok.root)).rejects.toThrow(/revoked/);
    await expect(verifyTrust({ hub_cert: ok.hub_cert, status }, ok.now, ok.root, 3)).rejects.toThrow(/older/);
  });

  test('map rules: ours, fresh, newer', async () => {
    const c = await chain();
    const hub = (await verifyTrust({ hub_cert: c.hub_cert }, c.now, c.root)).hub;
    const map = (o: Record<string, unknown> = {}) =>
      signEnvelope(c.hubSeeds, c.hp.kid, TYP.map, { v: 1, network_id: 'n', revision: 1, serial: 5, hub_kid: c.hp.kid, issued_at: iso(c.now), expires_at: iso(c.now + 1000), domain: 'd', self: { node_id: 'me', fingerprint: 'fp' }, peers: [], ...o });
    const self = { networkId: 'n', nodeId: 'me', fingerprint: 'fp' };
    expect((await verifyMap(await map(), hub, self, 0, c.now)).serial).toBe(5);
    await expect(verifyMap(await map(), hub, self, 5, c.now)).rejects.toThrow(/newer/);
    await expect(verifyMap(await map(), hub, { ...self, fingerprint: 'other' }, 0, c.now)).rejects.toThrow(/fingerprint/);
    await expect(verifyMap(await map(), hub, self, 0, c.now + 5000)).rejects.toThrow(/validity/);
  });

  test('node proofs verify with both halves; stored identities round-trip', async () => {
    const k = await nodeKeysFrom(generateSecrets());
    const input = { v: 1, key_hash: 'x', name: 'n', kind: 'sdk', keys: k.keys };
    const proof = await nodeProof(k, TYP.enroll, input);
    const pub = { ed25519: k.keys.sig_ed25519, mldsa65: k.keys.sig_mldsa };
    expect(await verifyHybrid(pub, k.fingerprint.slice(0, 16), proof, TYP.enroll, utf8(canonical(input)))).toBe(true);
    expect(await verifyHybrid(pub, k.fingerprint.slice(0, 16), proof, TYP.refresh, utf8(canonical(input)))).toBe(false);
    const stored = exportIdentity('https://hub', 'net', 'node', 'name', k.secrets);
    const back = importIdentity(JSON.stringify(stored));
    expect((await nodeKeysFrom(back.secrets)).fingerprint).toBe(k.fingerprint);
    expect(() => importIdentity({ v: 2 } as never)).toThrow();
  });
});
