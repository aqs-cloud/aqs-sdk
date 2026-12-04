/**
 * The Go implementation's vectors (copied byte for byte from hubfly-vpn/testdata/vectors by
 * scripts/sync-vectors.ts), with each crypto backend: HFPQ messages, transcript and keys;
 * stream records; certificates and node proofs; canonical JSON and signing inputs.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { b64, hex, unb64, utf8 } from '../src/bytes';
import { setCryptoBackend, sha256Of } from '../src/crypto';
import { HfpqAuthError, HfpqBadMessage, Initiator, Responder, type Trace } from '../src/hfpq';
import { type HybridPublicKey, canonical, fingerprint, hybridKid, sigInput, verifyHybrid, verifyMap, verifyNodeCert, verifyTrust } from '../src/identity';
import { MSG, encodeFrame, openRecord, parseFrame, sealRecord, streamNonce } from '../src/mux';

const dir = join(import.meta.dir, 'vectors');
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const HFPQ = load('hfpq.json');
const STREAMS = load('streams.json');
const CERTS = load('certs.json');
const CANON = load('canonical.json');

afterAll(() => setCryptoBackend('auto'));

test('vector copies are byte-identical to hubfly-vpn/testdata/vectors', () => {
  const src = join(import.meta.dir, '..', '..', '..', '..', 'hubfly-vpn', 'testdata', 'vectors');
  if (!existsSync(src)) return; // the package outside the monorepo workspace
  for (const f of ['hfpq.json', 'certs.json', 'streams.json', 'canonical.json']) {
    expect({ f, same: Buffer.compare(readFileSync(join(src, f)), readFileSync(join(dir, f))) === 0 }).toEqual({ f, same: true });
  }
});

const party = (p: any) => ({
  nodeId: p.node_id,
  ikX25519: unb64(p.keys.ik_x25519),
  ikMlkem: unb64(p.keys.ik_mlkem),
  wg: p.keys.wg ? unb64(p.keys.wg) : new Uint8Array(0),
  x25519Private: unb64(p.ik_x25519_private),
  mlkemSeed: unb64(p.ik_mlkem_seed),
});
const seq = (arr: string[]) => {
  const q = arr.map(unb64);
  return (n: number) => {
    const b = q.shift();
    if (!b || b.length !== n) throw new Error(`randomness: want ${n}`);
    return b;
  };
};

async function exchange(c: any, traceI?: Trace, traceR?: Trace) {
  const r = c.random;
  const I = party(c.initiator);
  const R = party(c.responder);
  const ini = await Initiator.create(
    { mode: c.mode, networkId: c.network_id, local: I, remote: R, rand: seq([r.session, r.e_x_private, r.e_m_seed, r.ct_rs_random]), trace: traceI },
    BigInt(c.epoch),
  );
  const res = await Responder.create({ mode: c.mode, networkId: c.network_id, local: R, remote: I, rand: seq([r.f_x_private, r.ct_e_random, r.ct_is_random]), trace: traceR });
  return { ini, res };
}

for (const backend of ['noble', 'webcrypto'] as const) {
  describe(`vectors (${backend})`, () => {
    test('setup', () => setCryptoBackend(backend));

    for (const c of HFPQ.cases) {
      test(`hfpq ${c.name}: messages, transcript and keys byte for byte`, async () => {
        expect(HFPQ.suite).toBe('HFPQ1-MLKEM1024-X25519-HKDFSHA512');
        const ti: Trace = {};
        const tr: Trace = {};
        const { ini, res } = await exchange(c, ti, tr);
        expect(b64(ini.init())).toBe(c.messages.init);
        const resp = await res.handleInit(ini.init());
        expect(b64(resp)).toBe(c.messages.resp);
        const { confirm, keys } = await ini.handleResp(resp);
        expect(b64(confirm)).toBe(c.messages.confirm);
        const out = res.handleConfirm(confirm);
        expect(b64(out.installed)).toBe(c.messages.installed);
        ini.handleInstalled(out.installed);
        for (const t of [ti, tr]) {
          expect(b64(t.th0!)).toBe(c.trace.th0);
          expect(b64(t.th1!)).toBe(c.trace.th1);
          expect(b64(t.th2!)).toBe(c.trace.th2);
          expect(b64(t.prk!)).toBe(c.trace.prk);
          expect(t.k!.map(b64)).toEqual([c.trace.k1, c.trace.k2, c.trace.k3, c.trace.k4, c.trace.k5, c.trace.k6]);
        }
        for (const k of [keys, out.keys]) {
          expect(b64(k.psk)).toBe(c.keys.psk);
          expect(b64(k.probe)).toBe(c.keys.probe);
          expect(b64(k.streamI2R)).toBe(c.keys.stream_i2r);
          expect(b64(k.streamR2I)).toBe(c.keys.stream_r2i);
          expect(k.epoch).toBe(BigInt(c.epoch));
          expect(b64(k.session)).toBe(c.random.session);
        }
      });

      test(`hfpq ${c.name}: invalid messages are refused as the vectors say`, async () => {
        for (const inv of c.invalid) {
          const { ini, res } = await exchange(c);
          const msg = unb64(inv.message);
          let err: unknown;
          try {
            if (inv.step === 'init') await res.handleInit(msg);
            else if (inv.step === 'resp') await ini.handleResp(msg);
            else if (inv.step === 'confirm') {
              await res.handleInit(ini.init());
              res.handleConfirm(msg);
            } else if (inv.step === 'installed') {
              const r = await res.handleInit(ini.init());
              await ini.handleResp(r);
              ini.handleInstalled(msg);
            }
          } catch (e) {
            err = e;
          }
          const kind = err instanceof HfpqAuthError ? 'auth' : err instanceof HfpqBadMessage ? 'bad_message' : String(err);
          expect({ name: inv.name, kind }).toEqual({ name: inv.name, kind: inv.expect });
        }
      });
    }

    test('stream records seal and open byte for byte', async () => {
      const session = unb64(STREAMS.session);
      const keys = { i2r: unb64(STREAMS.key_i2r), r2i: unb64(STREAMS.key_r2i) };
      const stream = HFPQ.cases.find((c: any) => c.name === STREAMS.hfpq_case);
      expect(STREAMS.key_i2r).toBe(stream.keys.stream_i2r);
      expect(b64(new Uint8Array([MSG.handshake, ...unb64(STREAMS.handshake.hfpq_message)]))).toBe(STREAMS.handshake.message);
      for (const r of STREAMS.records) {
        const key = keys[r.direction as 'i2r' | 'r2i'];
        const frame = encodeFrame(r.frame.type, r.frame.stream_id, unb64(r.frame.payload));
        expect(b64(frame)).toBe(r.plaintext);
        expect(b64(streamNonce(BigInt(r.counter)))).toBe(r.nonce);
        const msg = await sealRecord(key, session, BigInt(r.counter), frame);
        expect(b64(msg.subarray(0, 25))).toBe(r.aad);
        expect(b64(msg.subarray(25))).toBe(r.sealed);
        expect(b64(msg)).toBe(r.message);
        const opened = await openRecord(key, unb64(r.message), session, BigInt(r.counter));
        const f = parseFrame(opened);
        expect([f.type, f.id, b64(f.payload)]).toEqual([r.frame.type, r.frame.stream_id, r.frame.payload]);
        if (r.frame.payload_text) expect(new TextDecoder().decode(f.payload)).toBe(r.frame.payload_text);
      }
    });

    test('stream records the vectors call invalid are refused', async () => {
      const session = unb64(STREAMS.session);
      for (const inv of STREAMS.invalid) {
        const key = unb64(inv.direction === 'i2r' ? STREAMS.key_i2r : STREAMS.key_r2i);
        const err = await openRecord(key, unb64(inv.message), session, BigInt(inv.expected_counter)).then(() => null, (e) => e);
        expect({ name: inv.name, refused: !!err }).toEqual({ name: inv.name, refused: true });
      }
    });

    test('certificates and node proofs', async () => {
      const keys = CERTS.keys as Record<string, HybridPublicKey & { kid: string }>;
      // root and hub kids are hybrid kids; node keys are named by their node's fingerprint
      for (const name of ['root', 'hub']) expect(await hybridKid(keys[name])).toBe(keys[name].kid);
      for (const name of ['node', 'sdk_node']) {
        const n = CERTS.nodes[name];
        expect(await fingerprint(n.keys)).toBe(n.fingerprint);
        expect(keys[name].kid).toBe(n.fingerprint.slice(0, 16));
      }
      for (const c of CERTS.cases) {
        const k = keys[c.key];
        let ok: boolean;
        if (c.kind === 'envelope') {
          const input = sigInput(c.typ, utf8(c.envelope.payload));
          expect(hex(await sha256Of(input))).toBe(c.sig_input_sha256);
          ok = c.envelope.typ === c.typ && (await verifyHybrid(k, k.kid, c.envelope.sig, c.typ, utf8(c.envelope.payload)));
        } else {
          expect(canonical(c.input)).toBe(c.canonical);
          expect(hex(await sha256Of(sigInput(c.typ, utf8(c.canonical))))).toBe(c.sig_input_sha256);
          ok = await verifyHybrid(k, k.kid, c.sig, c.typ, utf8(c.canonical));
        }
        expect({ name: c.name, ok }).toEqual({ name: c.name, ok: c.expect === 'valid' });
      }
    });

    test('the trust bundle, node certificate and map verify through the chain at `now`', async () => {
      const now = Date.parse(CERTS.now);
      const root = { v: 1, ...CERTS.root };
      const t = await verifyTrust(CERTS.trust, now, root);
      expect(t.hub.kid).toBe(CERTS.keys.hub.kid);
      const byName = (n: string) => CERTS.cases.find((c: any) => c.name === n).envelope;
      const cert = await verifyNodeCert(byName('node_cert'), t.hub, now);
      expect(cert.fingerprint).toBe(await fingerprint(cert.keys));
      const mapEnv = byName('map');
      const payload = JSON.parse(mapEnv.payload);
      const m = await verifyMap(mapEnv, t.hub, { networkId: payload.network_id, nodeId: payload.self.node_id, fingerprint: payload.self.fingerprint }, 0, now);
      expect(m.serial).toBe(payload.serial);
      await expect(verifyTrust({ hub_cert: byName('hub_cert_self_signed') }, now, root)).rejects.toThrow();
      await expect(verifyTrust(CERTS.trust, Date.parse('2030-01-01T00:00:00Z'), root)).rejects.toThrow(/validity/);
    });

    test('canonical JSON and signing inputs', async () => {
      for (const c of CANON.cases) {
        const out = canonical(c.input);
        expect({ name: c.name, out }).toEqual({ name: c.name, out: c.canonical });
        expect(hex(await sha256Of(utf8(out)))).toBe(c.sha256);
      }
      expect(CANON.sig_context).toBe('hubfly-vpn sig v1');
      for (const s of CANON.sig_inputs) expect(b64(sigInput(s.typ, utf8(s.message)))).toBe(s.input_b64);
    });
  });
}
