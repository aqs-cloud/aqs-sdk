import { randomBytes } from '../src/crypto';
import type { Keys } from '../src/hfpq';
import { type OpenRequest, Session, type Stream } from '../src/mux';

export function testKeys(): Keys {
  return { psk: randomBytes(32), probe: randomBytes(32), streamI2R: randomBytes(32), streamR2I: randomBytes(32), epoch: 1n, session: randomBytes(16) };
}

/** Two sessions wired to each other in memory (optionally through a tap that can drop or alter messages). */
export function sessionPair(onOpen: (st: Stream, req: OpenRequest) => void, tap?: (dir: 'i2r' | 'r2i', m: Uint8Array) => Uint8Array | null) {
  const keys = testKeys();
  let a!: Session;
  let b!: Session;
  a = new Session({
    keys,
    initiator: true,
    keepaliveMs: 0,
    send: (m) => {
      const x = tap ? tap('i2r', m) : m;
      if (x) void b.handleRecord(x).catch(() => {});
    },
  });
  b = new Session({
    keys,
    initiator: false,
    keepaliveMs: 0,
    onOpen,
    send: (m) => {
      const x = tap ? tap('r2i', m) : m;
      if (x) void a.handleRecord(x).catch(() => {});
    },
  });
  return { a, b };
}

export async function readN(r: ReadableStream<Uint8Array>, n: number): Promise<Uint8Array> {
  const reader = r.getReader();
  const out = new Uint8Array(n);
  let o = 0;
  while (o < n) {
    const { value, done } = await reader.read();
    if (done) break;
    out.set(value, o);
    o += value.length;
  }
  reader.releaseLock();
  return out.subarray(0, o);
}
