/**
 * Primitives of PROTOCOL.md section 1, behind one async interface with two backends:
 * WebCrypto where the runtime has the algorithm, `@noble/*` otherwise. The choice is made per
 * primitive by feature detection (`auto`), or forced for every primitive (`noble`, `webcrypto`).
 *
 * Private keys are always raw seeds (X25519 private key 32, ML-KEM-1024 d||z 64, Ed25519 seed 32,
 * ML-DSA-65 xi 32), so a stored identity is the same for both backends.
 *
 * One exception to `webcrypto`: an ML-KEM encapsulation with given randomness (test vectors only)
 * always runs on noble, since WebCrypto cannot take the randomness.
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { expand as hkdfExpand, extract as hkdfExtract } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { type Bytes, concat, own, unb64url } from './bytes';

export type BackendMode = 'auto' | 'noble' | 'webcrypto';
export type Primitive = 'sha' | 'hmac' | 'x25519' | 'ed25519' | 'mlkem' | 'mldsa' | 'aead';
export type Backends = Record<Primitive, 'webcrypto' | 'noble'>;

export class CryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CryptoError';
  }
}

const PRIMS: Primitive[] = ['sha', 'hmac', 'x25519', 'ed25519', 'mlkem', 'mldsa', 'aead'];

function subtle(): SubtleCrypto | undefined {
  return (globalThis as { crypto?: Crypto }).crypto?.subtle;
}

// SubtleCrypto as the WebCrypto modern-algorithms draft extends it (ML-KEM, ML-DSA, ChaCha20).
type ModernSubtle = SubtleCrypto & {
  encapsulateBits(alg: AlgorithmIdentifier, key: CryptoKey): Promise<{ ciphertext: ArrayBuffer; sharedKey: ArrayBuffer }>;
  decapsulateBits(alg: AlgorithmIdentifier, key: CryptoKey, ct: BufferSource): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: string[]): Promise<CryptoKey>;
};
const ms = () => subtle() as ModernSubtle;

const PKCS8_X25519 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
const PKCS8_ED25519 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

/** Imported CryptoKeys and noble expanded keys, cached per key buffer. */
const keyCache = new WeakMap<Bytes, Map<string, unknown>>();
async function cached<T>(k: Bytes, tag: string, make: () => Promise<T> | T): Promise<T> {
  let m = keyCache.get(k);
  if (!m) keyCache.set(k, (m = new Map()));
  if (!m.has(tag)) m.set(tag, await make());
  return m.get(tag) as T;
}

const u8 = (b: ArrayBuffer) => new Uint8Array(b);

// ---- WebCrypto implementations ----------------------------------------------------------

const wc = {
  sha256: async (d: Bytes) => u8(await subtle()!.digest('SHA-256', own(d))),
  sha512: async (d: Bytes) => u8(await subtle()!.digest('SHA-512', own(d))),
  async hmac(hash: 'SHA-256' | 'SHA-512', key: Bytes, data: Bytes) {
    const k = await subtle()!.importKey('raw', own(key), { name: 'HMAC', hash }, false, ['sign']);
    return u8(await subtle()!.sign('HMAC', k, own(data)));
  },
  x25519Key: (priv: Bytes) =>
    cached(priv, 'wc-x25519', () => subtle()!.importKey('pkcs8', own(concat(PKCS8_X25519, priv)), { name: 'X25519' }, true, ['deriveBits'])),
  async x25519Public(priv: Bytes) {
    const jwk = await subtle()!.exportKey('jwk', await wc.x25519Key(priv));
    return unb64url(jwk.x!);
  },
  async x25519(priv: Bytes, pub: Bytes) {
    const k = await wc.x25519Key(priv);
    const p = await subtle()!.importKey('raw', own(pub), { name: 'X25519' }, false, []);
    return u8(await subtle()!.deriveBits({ name: 'X25519', public: p } as AlgorithmIdentifier, k, 256));
  },
  edKey: (seed: Bytes) =>
    cached(seed, 'wc-ed', () => subtle()!.importKey('pkcs8', own(concat(PKCS8_ED25519, seed)), { name: 'Ed25519' }, true, ['sign'])),
  async edPublic(seed: Bytes) {
    const jwk = await subtle()!.exportKey('jwk', await wc.edKey(seed));
    return unb64url(jwk.x!);
  },
  edSign: async (seed: Bytes, msg: Bytes) => u8(await subtle()!.sign('Ed25519', await wc.edKey(seed), own(msg))),
  async edVerify(pub: Bytes, sig: Bytes, msg: Bytes) {
    const k = await subtle()!.importKey('raw', own(pub), { name: 'Ed25519' }, false, ['verify']);
    return subtle()!.verify('Ed25519', k, own(sig), own(msg));
  },
  kemKey: (seed: Bytes) =>
    cached(seed, 'wc-kem', () => subtle()!.importKey('raw-seed' as 'raw', own(seed), { name: 'ML-KEM-1024' }, true, ['decapsulateBits' as KeyUsage])),
  async kemPublic(seed: Bytes) {
    const pub = await ms().getPublicKey(await wc.kemKey(seed), ['encapsulateBits' as KeyUsage]);
    return u8(await subtle()!.exportKey('raw-public' as 'raw', pub));
  },
  async kemEncaps(ek: Bytes) {
    const k = await subtle()!.importKey('raw-public' as 'raw', own(ek), { name: 'ML-KEM-1024' }, false, ['encapsulateBits' as KeyUsage]);
    const r = await ms().encapsulateBits({ name: 'ML-KEM-1024' }, k);
    return { ct: u8(r.ciphertext), ss: u8(r.sharedKey) };
  },
  kemDecaps: async (seed: Bytes, ct: Bytes) => u8(await ms().decapsulateBits({ name: 'ML-KEM-1024' }, await wc.kemKey(seed), own(ct))),
  dsaKey: (seed: Bytes) =>
    cached(seed, 'wc-dsa', () => subtle()!.importKey('raw-seed' as 'raw', own(seed), { name: 'ML-DSA-65' }, true, ['sign'])),
  async dsaPublic(seed: Bytes) {
    const pub = await ms().getPublicKey(await wc.dsaKey(seed), ['verify']);
    return u8(await subtle()!.exportKey('raw-public' as 'raw', pub));
  },
  dsaSign: async (seed: Bytes, msg: Bytes) => u8(await subtle()!.sign({ name: 'ML-DSA-65' }, await wc.dsaKey(seed), own(msg))),
  async dsaVerify(pub: Bytes, sig: Bytes, msg: Bytes) {
    const k = await subtle()!.importKey('raw-public' as 'raw', own(pub), { name: 'ML-DSA-65' }, false, ['verify']);
    return subtle()!.verify({ name: 'ML-DSA-65' }, k, own(sig), own(msg));
  },
  aeadKey: (key: Bytes) =>
    cached(key, 'wc-aead', () => subtle()!.importKey('raw-secret' as 'raw', own(key), { name: 'ChaCha20-Poly1305' }, false, ['encrypt', 'decrypt'])),
  async seal(key: Bytes, nonce: Bytes, data: Bytes, aad: Bytes) {
    const alg = { name: 'ChaCha20-Poly1305', iv: own(nonce), additionalData: own(aad) };
    return u8(await subtle()!.encrypt(alg, await wc.aeadKey(key), own(data)));
  },
  async open(key: Bytes, nonce: Bytes, sealed: Bytes, aad: Bytes) {
    const alg = { name: 'ChaCha20-Poly1305', iv: own(nonce), additionalData: own(aad) };
    return u8(await subtle()!.decrypt(alg, await wc.aeadKey(key), own(sealed)));
  },
};

// ---- detection --------------------------------------------------------------------------

async function probe(p: Primitive): Promise<boolean> {
  const s = subtle();
  if (!s) return false;
  const z = new Uint8Array(32).fill(7);
  try {
    switch (p) {
      case 'sha':
        return (await wc.sha512(z)).length === 64;
      case 'hmac':
        return (await wc.hmac('SHA-512', z, z)).length === 64;
      case 'x25519':
        return (await wc.x25519(new Uint8Array(32).fill(9), await wc.x25519Public(z))).length === 32;
      case 'ed25519': {
        const seed = new Uint8Array(32).fill(5);
        return await wc.edVerify(await wc.edPublic(seed), await wc.edSign(seed, z), z);
      }
      case 'mlkem': {
        const seed = new Uint8Array(64).fill(3);
        const ek = await wc.kemPublic(seed);
        const { ct, ss } = await wc.kemEncaps(ek);
        const ss2 = await wc.kemDecaps(seed, ct);
        return ek.length === 1568 && ss.length === 32 && ss2[0] === ss[0];
      }
      case 'mldsa': {
        const seed = new Uint8Array(32).fill(4);
        return await wc.dsaVerify(await wc.dsaPublic(seed), await wc.dsaSign(seed, z), z);
      }
      case 'aead': {
        const n = new Uint8Array(12);
        const c = await wc.seal(z, n, z, z);
        return (await wc.open(z, n, c, z)).length === 32;
      }
    }
  } catch {
    return false;
  }
}

let mode: BackendMode = 'auto';
let chosen: Promise<Backends> | null = null;

/** Picks the backend for every primitive: `auto` (default) detects, the others force one. */
export function setCryptoBackend(m: BackendMode): void {
  mode = m;
  chosen = null;
}

/** The backend each primitive uses (detection runs once per mode). */
export function cryptoBackends(): Promise<Backends> {
  if (!chosen) {
    const m = mode;
    chosen = (async () => {
      const out = {} as Backends;
      for (const p of PRIMS) {
        if (m === 'noble') out[p] = 'noble';
        else if (m === 'webcrypto') out[p] = 'webcrypto';
        else out[p] = (await probe(p)) ? 'webcrypto' : 'noble';
      }
      return out;
    })();
  }
  return chosen;
}

const use = async (p: Primitive) => (await cryptoBackends())[p] === 'webcrypto';

// ---- the interface the protocol code uses ------------------------------------------------

export function randomBytes(n: number): Bytes {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export const sha256Of = async (d: Bytes): Promise<Bytes> => ((await use('sha')) ? wc.sha256(d) : sha256(d));
export const sha512Of = async (d: Bytes): Promise<Bytes> => ((await use('sha')) ? wc.sha512(d) : sha512(d));

export async function hmacSha256(key: Bytes, data: Bytes): Promise<Bytes> {
  return (await use('hmac')) ? wc.hmac('SHA-256', key, data) : hmac(sha256, key, data);
}

export async function hmacSha512(key: Bytes, data: Bytes): Promise<Bytes> {
  return (await use('hmac')) ? wc.hmac('SHA-512', key, data) : hmac(sha512, key, data);
}

/** HKDF-Extract-SHA-512 (RFC 5869): HMAC(salt, ikm). */
export async function hkdfExtract512(salt: Bytes, ikm: Bytes): Promise<Bytes> {
  if (await use('hmac')) return hmacSha512(salt, ikm);
  return hkdfExtract(sha512, ikm, salt);
}

/** HKDF-Expand-SHA-512 (RFC 5869). */
export async function hkdfExpand512(prk: Bytes, info: Bytes, n: number): Promise<Bytes> {
  if (!(await use('hmac'))) return hkdfExpand(sha512, prk, info, n);
  const out = new Uint8Array(n);
  let t: Bytes = new Uint8Array(0);
  for (let i = 1, o = 0; o < n; i++) {
    t = await hmacSha512(prk, concat(t, info, new Uint8Array([i])));
    out.set(t.subarray(0, Math.min(t.length, n - o)), o);
    o += t.length;
  }
  return out;
}

export async function tag16(key: Bytes, data: Bytes): Promise<Bytes> {
  return (await hmacSha256(key, data)).subarray(0, 16);
}

export async function x25519Public(priv: Bytes): Promise<Bytes> {
  return (await use('x25519')) ? wc.x25519Public(priv) : x25519.getPublicKey(priv);
}

/** X25519; an all-zero result (a low-order public key) aborts, as PROTOCOL.md 7.1 says. */
export async function x25519Shared(priv: Bytes, pub: Bytes): Promise<Bytes> {
  if (pub.length !== 32) throw new CryptoError('bad X25519 public key');
  let k: Bytes;
  try {
    k = (await use('x25519')) ? await wc.x25519(priv, pub) : x25519.getSharedSecret(priv, pub);
  } catch {
    throw new CryptoError('X25519 failed');
  }
  if (k.every((b) => b === 0)) throw new CryptoError('X25519 gave the all-zero value');
  return k;
}

const nobleKem = (seed: Bytes) => cached(seed, 'noble-kem', () => ml_kem1024.keygen(seed));

export async function mlkemPublic(seed: Bytes): Promise<Bytes> {
  if (seed.length !== 64) throw new CryptoError('bad ML-KEM seed');
  return (await use('mlkem')) ? wc.kemPublic(seed) : (await nobleKem(seed)).publicKey;
}

/** ML-KEM-1024 Encaps. `m` (32 bytes) makes it deterministic (vectors only). */
export async function mlkemEncaps(ek: Bytes, m?: Bytes): Promise<{ ct: Bytes; ss: Bytes }> {
  if (ek.length !== 1568) throw new CryptoError('bad ML-KEM encapsulation key');
  try {
    if (!m && (await use('mlkem'))) return await wc.kemEncaps(ek);
    const r = ml_kem1024.encapsulate(ek, m);
    return { ct: r.cipherText, ss: r.sharedSecret };
  } catch {
    throw new CryptoError('ML-KEM encapsulation key refused');
  }
}

export async function mlkemDecaps(seed: Bytes, ct: Bytes): Promise<Bytes> {
  if (ct.length !== 1568) throw new CryptoError('bad ML-KEM ciphertext');
  if (await use('mlkem')) return wc.kemDecaps(seed, ct);
  return ml_kem1024.decapsulate(ct, (await nobleKem(seed)).secretKey);
}

export async function ed25519Public(seed: Bytes): Promise<Bytes> {
  return (await use('ed25519')) ? wc.edPublic(seed) : ed25519.getPublicKey(seed);
}

export async function ed25519Sign(seed: Bytes, msg: Bytes): Promise<Bytes> {
  return (await use('ed25519')) ? wc.edSign(seed, msg) : ed25519.sign(msg, seed);
}

export async function ed25519Verify(pub: Bytes, sig: Bytes, msg: Bytes): Promise<boolean> {
  if (pub.length !== 32 || sig.length !== 64) return false;
  try {
    return (await use('ed25519')) ? await wc.edVerify(pub, sig, msg) : ed25519.verify(sig, msg, pub);
  } catch {
    return false;
  }
}

const nobleDsa = (seed: Bytes) => cached(seed, 'noble-dsa', () => ml_dsa65.keygen(seed));

export async function mldsaPublic(seed: Bytes): Promise<Bytes> {
  return (await use('mldsa')) ? wc.dsaPublic(seed) : (await nobleDsa(seed)).publicKey;
}

/** ML-DSA-65, pure, empty context, hedged. */
export async function mldsaSign(seed: Bytes, msg: Bytes): Promise<Bytes> {
  return (await use('mldsa')) ? wc.dsaSign(seed, msg) : ml_dsa65.sign(msg, (await nobleDsa(seed)).secretKey);
}

export async function mldsaVerify(pub: Bytes, sig: Bytes, msg: Bytes): Promise<boolean> {
  if (pub.length !== 1952 || sig.length !== 3309) return false;
  try {
    return (await use('mldsa')) ? await wc.dsaVerify(pub, sig, msg) : ml_dsa65.verify(sig, msg, pub);
  } catch {
    return false;
  }
}

/** ChaCha20-Poly1305 (RFC 8439): ciphertext || tag. */
export async function aeadSeal(key: Bytes, nonce: Bytes, data: Bytes, aad: Bytes): Promise<Bytes> {
  return (await use('aead')) ? wc.seal(key, nonce, data, aad) : chacha20poly1305(key, nonce, aad).encrypt(data);
}

/** Opens a sealed record; throws CryptoError when it does not authenticate. */
export async function aeadOpen(key: Bytes, nonce: Bytes, sealed: Bytes, aad: Bytes): Promise<Bytes> {
  try {
    return (await use('aead')) ? await wc.open(key, nonce, sealed, aad) : chacha20poly1305(key, nonce, aad).decrypt(sealed);
  } catch {
    throw new CryptoError('record did not authenticate');
  }
}

