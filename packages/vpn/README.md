# @aqs/vpn

End-to-end encrypted, post-quantum streams from your code to services behind the nodes of a
[AQS Cloud VPN](https://aqscloud.online) network: `fetch` to an internal API, a socket to a database
that listens only on localhost. It runs on Node 20+, Bun, Deno, Vercel (Node and Edge) and Cloudflare
Workers.

There is no WireGuard inside. The SDK joins the network as a node of kind `sdk`, opens one WebSocket
to the hub's relay, runs the HFPQ key exchange (ML-KEM-1024 + X25519, HKDF-SHA-512) with the agent
on the target node and sends multiplexed streams sealed with ChaCha20-Poly1305. The relay sees node
ids and ciphertext only. The target agent checks every stream against the network's links, resolves
the name itself and dials exactly the address it checked: the SDK reaches what a link allows and
nothing else.

```ts
import { connect } from "@aqs/vpn";
const vpn = await connect({ key: process.env.AQS_VPN_KEY });
const res = await vpn.fetch("http://billing-api:8080/invoices");
```

`AQS_VPN_HUB` (shown next to the key in the Dashboard) tells the SDK which hub to use; without it
the SDK asks `https://vpn.aqscloud.online/v1/locate` for the hub of the key. Set `AQS_VPN_HUB` as the
Dashboard shows it: the Dashboard snippet always sets it, and no locator answers on AQS Cloud yet.

## Availability on AQS Cloud

The VPN is **not yet enabled on AQS Cloud**: there are no AQS VPN hubs, the locator
`vpn.aqscloud.online` does not answer, and networks cannot be created in the AQS Dashboard. This
package is ready for when it is switched on. Nothing here has been tested against AQS Cloud.

The wire protocol is shared with the VPN server software (`hubfly-vpn`) and keeps its names: keys are
`hfvk_…`, the signature context is `hubfly-vpn sig v1`, the key exchange is `HFPQ1`. The test vectors
in `test/vectors` are byte copies of `hubfly-vpn/testdata/vectors` (`VECTORS_DIR=… bun run vectors:check`).

## Status

`@aqs/vpn` is **not on npm yet**. A build that embeds the production root key exists but is not
published. Until it is, ask AQS Cloud for the package file. A build from this repository embeds the
development root, so it cannot join production networks (`vpn.status().devRoot` is `true`).

## Get a key

In the Dashboard, open a VPN network, choose **Add node**, then **Code (SDK)**. It creates an SDK key
and shows the snippet with `AQS_VPN_KEY` and `AQS_VPN_HUB`. The secret is shown once. With the
CLI: `aqs vpn keys create <network> --kind sdk`. A link must allow the key's node (or one of its
tags) before the code can reach anything.

## Install

```sh
npm install @aqs/vpn   # once published; until then, install the package file you were given
```

ESM only, with types. Dependencies: `@noble/post-quantum`, `@noble/curves`, `@noble/hashes`,
`@noble/ciphers` (used only where the runtime's WebCrypto lacks an algorithm). The `.` entry is
**about 49 KB min+gzip** with every fallback; the size test keeps it under 56 KiB.

## API

```ts
const vpn = await connect({
  key,            // hfvk_… (default: AQS_VPN_KEY)
  hub,            // https://… (default: AQS_VPN_HUB, then the locator)
  name,           // node name to ask for, made unique by the hub
  identity,       // a stored identity (permanent SDK node), instead of a key
  signal,         // AbortSignal for connect
  WebSocket,      // a WebSocket class where the runtime has none (Node 20: the `ws` package)
  fetch,          // the fetch used for the hub's HTTP API (enroll, refresh, locate)
  idleTimeoutMs,  // close target sessions without streams after this long (60 s)
  reconnect,      // reconnect when the relay connection drops (default true)
  onMetric,       // (m) => void, every metric
});

await vpn.fetch("http://billing-api:8080/invoices", { method: "POST", body, signal });
await vpn.fetch("https://api.internal/health");            // the agent opens TLS to the service
await vpn.fetch("http://10.0.0.5/", { via: "office-gw" }); // a host behind a node: name the node

const socket = await vpn.socket("db-server", 5432);       // { readable, writable, node, remoteAddress, closed, closeWrite(), close() }
await vpn.socket("10.0.0.5", 22, { via: "office-gw", tls, serverName, timeoutMs, signal });
vpn.nodes();      // the nodes this SDK node may reach
vpn.status();     // state, network, map serial, certificate expiry, crypto backend per primitive …
vpn.stats();      // sessions, streams, bytes, handshake/open/round-trip times per target
const off = vpn.on("state", (s) => …);   // connecting | connected | reconnecting | closed; off() or vpn.off("state", fn)
vpn.identity();   // the stored identity of a permanent node (null for an ephemeral one)
await vpn.refresh();  // fetch a new certificate, map and relay ticket now
await vpn.close();
```

A host is a node's name (`db-server`, or `db-server.<network domain>`) or its mesh address. For
anything else (an IP or name the node itself reaches) pass `via: "<node>"`.

A service that listens only on `127.0.0.1` or `::1` is reached by the node's name too. The target
agent tries the node's mesh addresses first, then its loopback, and a loopback dial is allowed only
when the link has the localhost option. This needs agent 0.1.1 or newer on the target node.

`fetch` speaks HTTP/1.1 over the stream and returns a standard `Response`: streaming request and
response bodies, chunked encoding, gzip/deflate decoding, a keep-alive pool per origin, `AbortSignal`.
Redirects are **not** followed unless you pass `redirect: "follow"`.

### Errors

Every failure is a `VpnError` with a stable `code`; refusals from the target also carry the
protocol's reset code in `detail` (`StreamResetError.resetCode`):

| `code` | When |
|---|---|
| `link_refused` | no link allows this target (`denied`), or the relay does not permit the pair |
| `name_unknown` | the host is not a node this SDK node may reach, or did not resolve on the target |
| `blocked` | the address is in a range streams never reach (link-local, metadata, multicast…) |
| `target_unreachable` | the node is offline or could not reach the service |
| `connection_refused`, `timeout`, `tls` | the service refused, did not answer, or failed TLS |
| `session_limit` | too many streams in a session or SDK sessions in the network |
| `enroll_refused` | the hub refused the key (`detail`: `key_expired`, `limit_reached`, …) |
| `trust` | a certificate, map or signature did not verify under the built-in root |
| `carrier`, `hub`, `protocol`, `aborted`, `closed` | transport, hub API, protocol, cancellation |

## Databases: `@aqs/vpn/node`

Drivers that take a socket get a `node:net`-compatible Duplex. **pg**:

```ts
import pg from "pg";
import { connect } from "@aqs/vpn";
import { createSocket } from "@aqs/vpn/node";

const vpn = await connect({ key: process.env.AQS_VPN_KEY });
const client = new pg.Client({
  host: "db-server",        // the node; the link can allow its localhost port
  port: 5432,
  user: "app",
  password: process.env.PGPASSWORD,
  database: "billing",
  stream: () => createSocket(vpn),   // pg calls socket.connect(port, host) itself
});
await client.connect();
const { rows } = await client.query("select now()");
```

mysql2 takes the same `stream` option. `connectSocket(vpn, host, port)` gives a connected socket,
and `createAgent(vpn)` an `http.Agent` for `node:http`, axios or got. `@aqs/vpn/node` is the only
module that imports `node:` builtins; the main entry has none.

## Permanent SDK nodes

An ephemeral key makes a new node at each `connect`, removed shortly after it goes offline. With a
permanent key, save the identity once and pass it back; the SDK then refreshes its certificate and
map (`/v1/refresh`) instead of enrolling again:

```ts
const vpn = await connect({ key });            // first run
await secrets.put("vpn-identity", JSON.stringify(vpn.identity()));
// later
const vpn = await connect({ identity: await secrets.get("vpn-identity") });
```

The identity holds private keys: store it like a password.

## Runtimes

- **Vercel (Node)**: Node 22+ has a global `WebSocket`; WebCrypto ML-KEM/ML-DSA arrived in Node
  24.7 (older versions use the bundled `@noble` code, with the same bytes). Create the client at
  module scope so warm invocations reuse it. Node 20: `connect({ WebSocket })` with the
  `ws` package.
- **Vercel Edge, Deno, Bun**: nothing to configure.
- **Cloudflare Workers**: the main entry needs no compatibility flag. Post-quantum WebCrypto is
  feature-detected per primitive: where the runtime has ML-KEM-1024, ML-DSA-65, X25519, Ed25519 or
  ChaCha20-Poly1305 the SDK uses it, otherwise the `@noble` code runs, with the same bytes. If your
  Workers runtime offers these algorithms behind a compatibility flag, turning it on moves the work
  to native code. `@aqs/vpn/node` needs `nodejs_compat`.
- `vpn.status().crypto` shows which backend each primitive uses.

Timers are unref'd, so an idle client never keeps a process alive; call `vpn.close()` when done.

## Security

- Maps, certificates and the hub's key are trusted only when their signatures (Ed25519 **and**
  ML-DSA-65) verify under the root key built into this package; TLS to the hub is not what makes them
  trusted. This repository embeds the development root of `hubfly-vpn`; the release build embeds the
  production root and refuses any root override.
- Stream keys come from HFPQ (hybrid: breaking it needs breaking both X25519 and ML-KEM-1024), live in
  memory only, and a session is replaced before it is one hour old. HFPQ is under outside review.
- See `hubfly-vpn/docs/PROTOCOL.md` (sections 7, 9.5 and 12) and `docs/SECURITY.md`.

## Development

```sh
bun run typecheck && bun test     # unit, vectors (both crypto backends), end to end with a fake hub
bun run build                     # dist/
bun run vectors:sync              # copy hubfly-vpn/testdata/vectors (vectors:check compares)
make test-vpn                     # from aqs-sdk/
```

The vector tests load byte-for-byte copies of the Go implementation's vectors (HFPQ, stream records,
certificates and proofs, canonical JSON) and must match them exactly with each backend.

MIT
