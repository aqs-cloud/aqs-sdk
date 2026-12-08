/**
 * HFPQ, suite HFPQ1-MLKEM1024-X25519-HKDFSHA512 (PROTOCOL.md section 7), byte for byte as
 * hubfly-vpn/internal/hfpq does it. The SDK is always the initiator (stream mode); the responder
 * is here for the vector tests and the in-process fake target.
 *
 * `rand`, when given, is read in the order of the Go implementation, which makes an exchange a
 * pure function of it (test vectors only): initiator session(16) e_x(32) e_m seed(64) m(32),
 * responder f_x(32) m(32) m(32).
 */
import { type Bytes, concat, equal, u16, u64, utf8, wipe, readU64 } from './bytes';
import {
  hkdfExpand512,
  hkdfExtract512,
  mlkemDecaps,
  mlkemEncaps,
  mlkemPublic,
  randomBytes,
  sha512Of,
  x25519Public,
  x25519Shared,
} from './crypto';

export const SUITE = 'HFPQ1-MLKEM1024-X25519-HKDFSHA512';
export const MAGIC = utf8('HFQ1');
export const TYPE = { init: 1, resp: 2, confirm: 3, installed: 4, reject: 5 } as const;
export const MODE = { tunnel: 1, stream: 2 } as const;
export const REJECT = { unknownPeer: 1, staleEpoch: 2, busy: 3, badMessage: 4 } as const;
export const HEADER_SIZE = 32;
export const SIZES = { init: 3200, resp: 3232, confirm: 64, installed: 64, reject: 33 } as const;

export const LABELS = {
  psk: 'hfpq1 wg psk',
  probe: 'hfpq1 probe',
  streamI2R: 'hfpq1 stream i>r',
  streamR2I: 'hfpq1 stream r>i',
  confirmR: 'hfpq1 confirm r',
  confirmI: 'hfpq1 confirm i',
  installed: 'hfpq1 installed',
} as const;

/** A message was malformed or does not belong to the exchange: drop it. */
export class HfpqBadMessage extends Error {
  readonly kind = 'bad_message';
  constructor(m = 'hfpq: bad message') {
    super(m);
  }
}
/** A confirmation tag did not verify: the exchange ends with nothing kept. */
export class HfpqAuthError extends Error {
  readonly kind = 'auth';
  constructor() {
    super('hfpq: authentication failed');
  }
}
export class HfpqStateError extends Error {
  readonly kind = 'state';
  constructor() {
    super('hfpq: wrong state');
  }
}

/** The public side of a node, raw key bytes. `wg` is empty for an SDK node. */
export interface Party {
  nodeId: string;
  ikX25519: Bytes; // 32
  ikMlkem: Bytes; // 1568
  wg: Bytes;
}

/** This node: its public side and its private identity keys. */
export interface Local extends Party {
  x25519Private: Bytes; // 32
  mlkemSeed: Bytes; // 64, d || z
}

export interface Keys {
  psk: Bytes;
  probe: Bytes;
  streamI2R: Bytes;
  streamR2I: Bytes;
  epoch: bigint;
  session: Bytes;
}

export interface Trace {
  th0?: Bytes;
  th1?: Bytes;
  th2?: Bytes;
  k?: Bytes[];
  prk?: Bytes;
}

export interface Config {
  mode: number;
  networkId: string;
  local: Local;
  remote: Party;
  /** Deterministic randomness (vectors only). */
  rand?: (n: number) => Bytes;
  trace?: Trace;
}

export interface Header {
  type: number;
  mode: number;
  session: Bytes;
  epoch: bigint;
}

export function header(h: Header): Bytes {
  const b = new Uint8Array(HEADER_SIZE);
  b.set(MAGIC, 0);
  b[4] = h.type;
  b[5] = h.mode;
  b.set(h.session, 8);
  b.set(u64(h.epoch), 24);
  return b;
}

const SIZE_OF: Record<number, number> = { 1: SIZES.init, 2: SIZES.resp, 3: SIZES.confirm, 4: SIZES.installed, 5: SIZES.reject };

/** Parses the header and checks magic, reserved bytes and the size of the type. */
export function parseHeader(msg: Bytes): Header {
  if (msg.length < HEADER_SIZE || !equal(msg.subarray(0, 4), MAGIC) || msg[6] !== 0 || msg[7] !== 0) throw new HfpqBadMessage();
  const type = msg[4];
  if (SIZE_OF[type] === undefined || msg.length !== SIZE_OF[type]) throw new HfpqBadMessage();
  return { type, mode: msg[5], session: msg.slice(8, 24), epoch: readU64(msg, 24) };
}

export function reject(h: Header, code: number): Bytes {
  return concat(header({ ...h, type: TYPE.reject }), new Uint8Array([code]));
}

export function rejectCode(msg: Bytes): number {
  const h = parseHeader(msg);
  if (h.type !== TYPE.reject) throw new HfpqBadMessage();
  return msg[HEADER_SIZE];
}

function checkParty(p: Party): void {
  const id = utf8(p.nodeId);
  if (!id.length || id.length > 0xffff) throw new Error('hfpq: bad node id');
  if (p.ikX25519.length !== 32) throw new Error(`hfpq: bad ik_x25519 key of ${p.nodeId}`);
  if (p.ikMlkem.length !== 1568) throw new Error(`hfpq: bad ik_mlkem key of ${p.nodeId}`);
  if (p.wg.length !== 0 && p.wg.length !== 32) throw new Error(`hfpq: bad wg key of ${p.nodeId}`);
}

const lp = (b: Bytes) => concat(u16(b.length), b);

export async function transcript0(mode: number, networkId: string, i: Party, r: Party): Promise<Bytes> {
  return sha512Of(
    concat(
      utf8(SUITE),
      new Uint8Array([0, mode]),
      lp(utf8(networkId)),
      lp(utf8(i.nodeId)),
      lp(utf8(r.nodeId)),
      i.ikX25519,
      i.ikMlkem,
      r.ikX25519,
      r.ikMlkem,
      lp(i.wg),
      lp(r.wg),
    ),
  );
}

interface Schedule {
  tagR: Bytes;
  tagI: Bytes;
  tagD: Bytes;
  keys: Keys;
}

async function derive(th2: Bytes, k: Bytes[], session: Bytes, epoch: bigint, trace?: Trace): Promise<Schedule> {
  const ikm = concat(...k);
  const prk = await hkdfExtract512(th2, ikm);
  if (trace) {
    trace.th2 = th2.slice();
    trace.prk = prk.slice();
    trace.k = k.map((x) => x.slice());
  }
  const out = (label: string) => hkdfExpand512(prk, concat(utf8(label), new Uint8Array([0]), th2), 32);
  const s: Schedule = {
    tagR: await out(LABELS.confirmR),
    tagI: await out(LABELS.confirmI),
    tagD: await out(LABELS.installed),
    keys: {
      psk: await out(LABELS.psk),
      probe: await out(LABELS.probe),
      streamI2R: await out(LABELS.streamI2R),
      streamR2I: await out(LABELS.streamR2I),
      epoch,
      session: session.slice(),
    },
  };
  wipe(ikm, prk);
  return s;
}

function copyKeys(k: Keys): Keys {
  return { ...k, psk: k.psk.slice(), probe: k.probe.slice(), streamI2R: k.streamI2R.slice(), streamR2I: k.streamR2I.slice(), session: k.session.slice() };
}

export function wipeKeys(k: Keys | null | undefined): void {
  if (k) wipe(k.psk, k.probe, k.streamI2R, k.streamR2I);
}

async function prepare(cfg: Config, initiator: boolean) {
  if (cfg.mode !== MODE.tunnel && cfg.mode !== MODE.stream) throw new Error(`hfpq: bad mode ${cfg.mode}`);
  const nid = utf8(cfg.networkId);
  if (!nid.length || nid.length > 0xffff) throw new Error('hfpq: bad network id');
  checkParty(cfg.local);
  checkParty(cfg.remote);
  if (!equal(await x25519Public(cfg.local.x25519Private), cfg.local.ikX25519) || !equal(await mlkemPublic(cfg.local.mlkemSeed), cfg.local.ikMlkem)) {
    throw new Error('hfpq: local public keys do not match the private keys');
  }
  const [i, r] = initiator ? [cfg.local, cfg.remote] : [cfg.remote, cfg.local];
  const th0 = await transcript0(cfg.mode, cfg.networkId, i, r);
  if (cfg.trace) cfg.trace.th0 = th0.slice();
  const rnd = (n: number) => {
    const b = cfg.rand ? cfg.rand(n) : randomBytes(n);
    if (b.length !== n) throw new Error('hfpq: randomness');
    return b;
  };
  return { th0, rnd, det: !!cfg.rand };
}

type IState = 'init' | 'confirmed' | 'installed' | 'dead';

/** The initiator (the SDK). Build with `Initiator.create`. */
export class Initiator {
  private state: IState = 'init';
  private resp?: Bytes;
  private confirm?: Bytes;
  private sc?: Schedule;

  private constructor(
    private cfg: Config,
    readonly hdr: Header,
    private initMsg: Bytes,
    private ex: Bytes | null,
    private emSeed: Bytes | null,
    private k1: Bytes | null,
    private k2: Bytes | null,
    private th1: Bytes,
  ) {}

  static async create(cfg: Config, epoch: bigint): Promise<Initiator> {
    const { th0, rnd, det } = await prepare(cfg, true);
    const hdr: Header = { type: TYPE.init, mode: cfg.mode, session: rnd(16), epoch };
    const ex = rnd(32);
    const emSeed = rnd(64);
    const { ct: ctRS, ss: k1 } = await mlkemEncaps(cfg.remote.ikMlkem, det ? rnd(32) : undefined);
    let k2: Bytes;
    try {
      k2 = await x25519Shared(ex, cfg.remote.ikX25519);
    } catch {
      throw new Error(`hfpq: bad ik_x25519 key of ${cfg.remote.nodeId}`);
    }
    const init = concat(header(hdr), await x25519Public(ex), await mlkemPublic(emSeed), ctRS);
    const th1 = await sha512Of(concat(th0, init));
    if (cfg.trace) cfg.trace.th1 = th1.slice();
    return new Initiator(cfg, hdr, init, ex, emSeed, k1, k2, th1);
  }

  get session(): Bytes {
    return this.hdr.session;
  }
  get epoch(): bigint {
    return this.hdr.epoch;
  }

  init(): Bytes {
    if (this.state === 'dead') throw new HfpqStateError();
    return this.initMsg.slice();
  }

  /** Takes Resp; gives Confirm and the keys. A repeated identical Resp gives the same answer. */
  async handleResp(resp: Bytes): Promise<{ confirm: Bytes; keys: Keys }> {
    if (this.state === 'confirmed' || this.state === 'installed') {
      if (this.resp && equal(resp, this.resp)) return { confirm: this.confirm!.slice(), keys: copyKeys(this.sc!.keys) };
      throw new HfpqStateError();
    }
    if (this.state !== 'init') throw new HfpqStateError();
    const h = parseHeader(resp);
    if (h.type !== TYPE.resp || h.mode !== this.hdr.mode || !equal(h.session, this.hdr.session) || h.epoch !== this.hdr.epoch) {
      throw new HfpqBadMessage();
    }
    const body = resp.subarray(HEADER_SIZE);
    const fx = body.subarray(0, 32);
    const ctE = body.subarray(32, 32 + 1568);
    const ctIS = body.subarray(32 + 1568, 32 + 2 * 1568);
    const tagR = body.subarray(32 + 2 * 1568);
    let sc: Schedule;
    try {
      const k3 = await mlkemDecaps(this.emSeed!, ctE);
      const k4 = await mlkemDecaps(this.cfg.local.mlkemSeed, ctIS);
      const k5 = await x25519Shared(this.ex!, fx);
      const k6 = await x25519Shared(this.cfg.local.x25519Private, fx);
      const th2 = await sha512Of(concat(this.th1, resp.subarray(0, resp.length - 32)));
      sc = await derive(th2, [this.k1!, this.k2!, k3, k4, k5, k6], this.hdr.session, this.hdr.epoch, this.cfg.trace);
      wipe(k3, k4, k5, k6);
    } catch {
      this.end();
      throw new HfpqBadMessage();
    }
    if (!equal(sc.tagR, tagR)) {
      wipeKeys(sc.keys);
      this.end();
      throw new HfpqAuthError();
    }
    this.wipeSecrets();
    this.sc = sc;
    this.resp = resp.slice();
    this.confirm = concat(header({ ...this.hdr, type: TYPE.confirm }), sc.tagI);
    this.state = 'confirmed';
    return { confirm: this.confirm.slice(), keys: copyKeys(sc.keys) };
  }

  handleInstalled(msg: Bytes): void {
    if (this.state !== 'confirmed' && this.state !== 'installed') throw new HfpqStateError();
    const h = parseHeader(msg);
    if (h.type !== TYPE.installed || h.mode !== this.hdr.mode || !equal(h.session, this.hdr.session) || h.epoch !== this.hdr.epoch) {
      throw new HfpqBadMessage();
    }
    if (!equal(this.sc!.tagD, msg.subarray(HEADER_SIZE))) throw new HfpqAuthError();
    this.state = 'installed';
  }

  private wipeSecrets(): void {
    wipe(this.k1, this.k2, this.ex, this.emSeed);
    this.k1 = this.k2 = this.ex = this.emSeed = null;
  }

  private end(): void {
    this.wipeSecrets();
    this.state = 'dead';
  }
}

type RState = 'new' | 'answered' | 'done' | 'dead';

/** The responder (a target agent): vectors and the in-process fake target. */
export class Responder {
  private state: RState = 'new';
  private hdr?: Header;
  private initMsg?: Bytes;
  private respMsg?: Bytes;
  private confirmMsg?: Bytes;
  private installedMsg?: Bytes;
  private sc?: Schedule;

  private constructor(
    private cfg: Config,
    private th0: Bytes,
    private rnd: (n: number) => Bytes,
    private det: boolean,
  ) {}

  static async create(cfg: Config): Promise<Responder> {
    const { th0, rnd, det } = await prepare(cfg, false);
    return new Responder(cfg, th0, rnd, det);
  }

  get session(): Bytes | undefined {
    return this.hdr?.session;
  }

  async handleInit(init: Bytes): Promise<Bytes> {
    if (this.state === 'answered' || this.state === 'done') {
      if (equal(init, this.initMsg!)) return this.respMsg!.slice();
      throw new HfpqStateError();
    }
    if (this.state !== 'new') throw new HfpqStateError();
    const h = parseHeader(init);
    if (h.type !== TYPE.init || h.mode !== this.cfg.mode) throw new HfpqBadMessage();
    const body = init.subarray(HEADER_SIZE);
    const ex = body.subarray(0, 32);
    const em = body.subarray(32, 32 + 1568);
    const ctRS = body.subarray(32 + 1568);
    let k: Bytes[];
    let fxPub: Bytes;
    let ctE: Bytes;
    let ctIS: Bytes;
    try {
      const k1 = await mlkemDecaps(this.cfg.local.mlkemSeed, ctRS);
      const k2 = await x25519Shared(this.cfg.local.x25519Private, ex);
      const fx = this.rnd(32);
      const e3 = await mlkemEncaps(em, this.det ? this.rnd(32) : undefined);
      const e4 = await mlkemEncaps(this.cfg.remote.ikMlkem, this.det ? this.rnd(32) : undefined);
      const k5 = await x25519Shared(fx, ex);
      const k6 = await x25519Shared(fx, this.cfg.remote.ikX25519);
      fxPub = await x25519Public(fx);
      wipe(fx);
      ctE = e3.ct;
      ctIS = e4.ct;
      k = [k1, k2, e3.ss, e4.ss, k5, k6];
    } catch {
      throw new HfpqBadMessage();
    }
    const th1 = await sha512Of(concat(this.th0, init));
    if (this.cfg.trace) this.cfg.trace.th1 = th1.slice();
    const out = concat(header({ ...h, type: TYPE.resp }), fxPub, ctE, ctIS);
    const th2 = await sha512Of(concat(th1, out));
    const sc = await derive(th2, k, h.session, h.epoch, this.cfg.trace);
    wipe(...k);
    this.hdr = h;
    this.sc = sc;
    this.initMsg = init.slice();
    this.respMsg = concat(out, sc.tagR);
    this.state = 'answered';
    return this.respMsg.slice();
  }

  handleConfirm(confirm: Bytes): { keys: Keys; installed: Bytes } {
    if (this.state === 'done') {
      if (equal(confirm, this.confirmMsg!)) return { keys: copyKeys(this.sc!.keys), installed: this.installedMsg!.slice() };
      throw new HfpqStateError();
    }
    if (this.state !== 'answered') throw new HfpqStateError();
    const h = parseHeader(confirm);
    const w = this.hdr!;
    if (h.type !== TYPE.confirm || h.mode !== w.mode || !equal(h.session, w.session) || h.epoch !== w.epoch) throw new HfpqBadMessage();
    if (!equal(this.sc!.tagI, confirm.subarray(HEADER_SIZE))) {
      wipeKeys(this.sc!.keys);
      this.sc = undefined;
      this.state = 'dead';
      throw new HfpqAuthError();
    }
    this.confirmMsg = confirm.slice();
    this.installedMsg = concat(header({ ...w, type: TYPE.installed }), this.sc!.tagD);
    this.state = 'done';
    return { keys: copyKeys(this.sc!.keys), installed: this.installedMsg.slice() };
  }
}
