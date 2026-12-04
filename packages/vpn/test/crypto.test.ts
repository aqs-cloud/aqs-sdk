/** Both backends agree on every primitive; detection picks WebCrypto where the runtime has it. */
import { afterAll, expect, test } from 'bun:test';
import { b64 } from '../src/bytes';
import * as c from '../src/crypto';

afterAll(() => c.setCryptoBackend('auto'));

async function run(mode: c.BackendMode) {
  c.setCryptoBackend(mode);
  const seed32 = new Uint8Array(32).fill(1);
  const seed64 = new Uint8Array(64).fill(2);
  const msg = new TextEncoder().encode('hubfly');
  const ek = await c.mlkemPublic(seed64);
  const { ct, ss } = await c.mlkemEncaps(ek);
  const dsaPub = await c.mldsaPublic(seed32);
  const edPub = await c.ed25519Public(seed32);
  const sealed = await c.aeadSeal(seed32, new Uint8Array(12), msg, msg);
  return {
    sha: b64(await c.sha512Of(msg)),
    hkdf: b64(await c.hkdfExpand512(await c.hkdfExtract512(msg, seed32), msg, 80)),
    tag: b64(await c.tag16(seed32, msg)),
    x: b64(await c.x25519Shared(seed32, await c.x25519Public(new Uint8Array(32).fill(3)))),
    ek: b64(ek),
    kem: b64(await c.mlkemDecaps(seed64, ct)) === b64(ss),
    dsaPub: b64(dsaPub),
    dsa: await c.mldsaVerify(dsaPub, await c.mldsaSign(seed32, msg), msg),
    ed: b64(await c.ed25519Sign(seed32, msg)),
    edOk: await c.ed25519Verify(edPub, await c.ed25519Sign(seed32, msg), msg),
    aead: b64(sealed),
    open: b64(await c.aeadOpen(seed32, new Uint8Array(12), sealed, msg)),
  };
}

test('noble and WebCrypto give the same bytes', async () => {
  const n = await run('noble');
  const w = await run('webcrypto');
  expect(w).toEqual(n);
  expect(n.kem && n.dsa && n.edOk).toBe(true);
});

test('auto picks a backend per primitive; failures are typed', async () => {
  c.setCryptoBackend('auto');
  const b = await c.cryptoBackends();
  expect(Object.keys(b).sort()).toEqual(['aead', 'ed25519', 'hmac', 'mldsa', 'mlkem', 'sha', 'x25519']);
  await expect(c.x25519Shared(new Uint8Array(32).fill(1), new Uint8Array(32))).rejects.toBeInstanceOf(c.CryptoError);
  await expect(c.aeadOpen(new Uint8Array(32), new Uint8Array(12), new Uint8Array(20), new Uint8Array(0))).rejects.toBeInstanceOf(c.CryptoError);
});
