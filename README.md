# AQS Cloud SDK (`aqs-sdk`)

Official client SDK monorepo for the **AQS Cloud API** (`https://api.aqscloud.online`). Manage
projects, cells (containers), managed databases, managed realtime servers, domains, organizations,
sub-accounts and billing from TypeScript or Go.

---

## What works on AQS Cloud today

The SDK covers the whole Dashboard API. The region is Kigali (`kgl-1`); this is what it serves:

| Product | On AQS today | In the SDK |
| :--- | :--- | :--- |
| Cells (containers) | Yes | `client.projects.containers` / `client.Projects` |
| Managed Databases | Yes | `client.managed` / `client.Managed` |
| Managed Realtime | Yes (`<name>.rt.rw1.aqscloud.online`) | `client.managed.realtime`, `@aqs/realtime`, Go `.../packages/go/realtime` |
| Storage (S3) | Yes: `https://s3.aqscloud.online`, media `https://media.aqscloud.online` | Not in this SDK; use any S3 client |
| Box (VMs) | Yes, from the Dashboard | Not in this SDK |
| Web Analytics | Not yet | `client.analytics`, `@aqs/analytics` |
| Streams | Not yet | `client.managed.streams`, `@aqs/streams`, Go `.../packages/go/streams` |
| GPU | Not yet | `client.gpu` |
| Mail (mailboxes) | Not yet | `client.mail`, `MailboxClient`, Go `mailbox` |
| VPN | Not yet | `@aqs/vpn` |

Calls for a product marked "Not yet" fail on AQS until it is switched on there.

---

## Packages

| Language | Directory | Package / module | Status |
| :--- | :--- | :--- | :--- |
| **TypeScript / Node.js**: API client | [`packages/ts`](packages/ts) | `@aqs/sdk` | Production Ready |
| **Go**: API client | [`packages/go`](packages/go) | `github.com/aqs-cloud/aqs-sdk/packages/go` (package `aqs`) | Production Ready |
| **AQS Realtime (TypeScript)**: client, server, E2E | [`packages/realtime`](packages/realtime) | `@aqs/realtime` (`/server`, `/e2e`) | Preview |
| **AQS Realtime (Go)**: server | [`packages/go/realtime`](packages/go/realtime) | `github.com/aqs-cloud/aqs-sdk/packages/go/realtime` (nested module) | Preview |
| **AQS Web Analytics**: browser tracker and events API | [`packages/analytics`](packages/analytics) | `@aqs/analytics` | Preview, not on AQS yet |
| **AQS Streams (TypeScript)**: player, WHIP publishing, tokens, webhooks | [`packages/streams`](packages/streams) | `@aqs/streams` (`/player`, `/publish`, `/server`) | Preview, not on AQS yet |
| **AQS Streams (Go)**: playback tokens, webhooks | [`packages/go/streams`](packages/go/streams) | `github.com/aqs-cloud/aqs-sdk/packages/go/streams` (nested module) | Preview, not on AQS yet |
| **AQS Cloud VPN**: encrypted `fetch` and sockets to VPN nodes from serverless and edge code | [`packages/vpn`](packages/vpn) | `@aqs/vpn` (`/node`) | Preview, not on AQS yet |

The Go modules live under `packages/go` in this repository, so their import paths include
`packages/`. The nested modules are versioned with their own tags (`packages/go/vX.Y.Z`,
`packages/go/realtime/vX.Y.Z`, `packages/go/streams/vX.Y.Z`).

---

## Configuration

| Environment variable | Used by | Meaning |
| :--- | :--- | :--- |
| `AQS_TOKEN` | `@aqs/sdk`, Go client | API token when none is passed in code |
| `AQS_API_URL` | `@aqs/sdk`, Go client | API base URL (default `https://api.aqscloud.online`) |
| `AQS_REALTIME_URL`, `AQS_REALTIME_APP_ID`, `AQS_REALTIME_KEY`, `AQS_REALTIME_SECRET` | `RealtimeServer.fromEnv()`, Go realtime | Your realtime server and app credentials |
| `AQS_REALTIME_E2E_KEYS` | realtime E2E | End-to-end encryption master keys |
| `AQS_ANALYTICS_HOST`, `AQS_ANALYTICS_INGEST_KEY` | `@aqs/analytics/server` | Analytics collector and ingest key |
| `AQS_STREAM_URL`, `AQS_STREAM_PLAYBACK_KEY_ID`, `AQS_STREAM_PLAYBACK_KEY_SECRET`, `AQS_STREAM_WEBHOOK_SECRET` | `@aqs/streams`, Go streams | Streams (not on AQS yet) |
| `AQS_VPN_KEY`, `AQS_VPN_HUB` | `@aqs/vpn` | VPN SDK key (not on AQS yet) |
| `AQS_MAILBOX_KEY` | `MailboxClient` | Mailbox API key (not on AQS yet) |

Keep tokens and secrets in your environment or secret store, never in source.

### AQS wire names

The SDK sends the AQS names. AQS Cloud's API proxy passes `X-AQS-*` request headers and drops
every `X-Hubfly-*` one, so only the AQS names work against `https://api.aqscloud.online`.

| What | AQS Cloud |
| :--- | :--- |
| API request headers | `X-AQS-Subaccount`, `X-AQS-Access-Key`, `X-AQS-Key-Id`, `X-AQS-Token` |
| Dashboard webhook headers | `X-AQS-Event-Id`, `X-AQS-Timestamp`, `X-AQS-Event`, `X-AQS-Signature`; User-Agent `AQS-Cloud-Webhooks/1.0` |
| Realtime webhook headers | `X-Pusher-Key`, `X-Pusher-Signature`, `X-AQS-Signature` (`t=<unix s>,v1=<hex>`), `X-AQS-Delivery-Id` (dedupe on it); User-Agent `aqs-realtime-webhooks/1` |
| Realtime paths | `/aqs/v1/…`, REST `/apps/{app_id}/aqs/v1/…` |
| Realtime protocol events | `aqs:hello`, `aqs:ack`, `aqs:reconnect`, `aqs:resumed`; `"aqs"` member in frames; `protocol: "aqs"` |
| Realtime E2E events | `aqs.e2e`, `client-aqs.e2e` |
| Realtime client query | `client=aqs-js` |
| Realtime webhook events | `aqs.connection_opened`, `aqs.connection_closed`, `aqs.user_online`, `aqs.user_offline`, `aqs.message_delivered`, `aqs.test` |
| Analytics browser global, first-party path | `window.aqs`, `/.aqs/a` |
| Edge response headers | `X-AQS-Cache`, `X-AQS-Edge`, `X-AQS-Request-Id` |

Some API values keep their original spelling because the AQS engine uses them on the wire: the
domain type `hubfly`, the analytics source `hubfly_route`, and the realtime binding preset, which
accepts `aqs` and `hubfly`.

---

## Quick Start

### TypeScript / JavaScript
```bash
npm install @aqs/sdk
# or
bun add @aqs/sdk
```

```typescript
import { AqsClient } from '@aqs/sdk';

const client = new AqsClient({
  token: process.env.AQS_TOKEN, // the default when omitted
});

// List projects
const projects = await client.projects.list();
console.log(projects);

// Deploy a container
const container = await client.projects.containers.create({
  projectId: 'proj_123',
  name: 'my-web-app',
  image: 'nginx:alpine',
});
```

### Go
```bash
go get github.com/aqs-cloud/aqs-sdk/packages/go
```

```go
package main

import (
	"context"
	"fmt"
	"log"
	"os"

	aqs "github.com/aqs-cloud/aqs-sdk/packages/go"
)

func main() {
	client := aqs.NewClient(aqs.WithToken(os.Getenv("AQS_TOKEN")))

	ctx := context.Background()
	projects, err := client.Projects.List(ctx)
	if err != nil {
		log.Fatalf("failed to list projects: %v", err)
	}

	for _, p := range projects.Data {
		fmt.Printf("Project: %s (ID: %s)\n", p.Name, p.ID)
	}
}
```

### AQS Realtime
Managed, Pusher-compatible WebSockets with resume, recovery, direct messages and end-to-end
encryption. Your server's address is shown in the Dashboard (`<name>.rt.rw1.aqscloud.online`). See
[`packages/realtime`](packages/realtime/README.md) (browser, Next.js, Node/Bun/Workers, Laravel Echo,
E2E) and [`packages/go/realtime`](packages/go/realtime/README.md).

```typescript
import { Realtime } from '@aqs/realtime';                // browser
import { RealtimeServer } from '@aqs/realtime/server';   // your backend

const rt = new Realtime({ url, key, authEndpoint: '/api/realtime/auth' });
const { id } = await rt.connect();
rt.subscribe('private-orders').bind('order.created', (order) => render(order));

await RealtimeServer.fromEnv().channel('private-orders').publish('order.created', { id: 42 });
```

### Managed Services (Databases + Realtime) through the Dashboard API
`@aqs/sdk` (`client.managed`) and the Go SDK (`client.Managed`) manage databases and realtime
servers: lifecycle, operations, metrics, network, alerts, the database-specific endpoints, and every
realtime endpoint (apps, keys, webhooks, publish/send, channels, connections, history, insights, usage,
inspector, bindings). See [`packages/ts`](packages/ts/README.md) and [`packages/go`](packages/go/README.md).

```typescript
const { data } = await client.managed.realtime.send(projectId, instanceId, appId, {
  event: 'ping', data: { hello: 'world' }, userId: 'user_1',
});
console.log(data.counts); // { delivered, buffered, queued, offline }
```

Their request and response types are generated from the Dashboard's `openapi.json` by
`scripts/generate-managed.ts` (TypeScript `packages/ts/src/modules/managed-types.ts`, Go
`packages/go/managed_types.go`; do not edit them by hand). The same script generates the Web Analytics
types (`analytics-types.ts`, `analytics_types.go`).

### Not on AQS yet
The SDK already has these; they work once AQS Cloud switches the product on:

- **Web Analytics**: `client.analytics` / `client.Analytics` (sites, reports, goals, funnels,
  exports) and the [`@aqs/analytics`](packages/analytics) browser tracker.
- **Streams**: [`@aqs/streams`](packages/streams) (player, WHIP publishing, playback tokens,
  webhooks), [`packages/go/streams`](packages/go/streams), and `client.managed.streams`.
- **VPN**: [`@aqs/vpn`](packages/vpn), encrypted `fetch` and sockets from serverless and edge code
  to services behind VPN nodes.
- **GPU** (`client.gpu`) and **Mail** (`client.mail`, `MailboxClient`, Go `mailbox`).

---

## Monorepo Commands

```bash
make help            # every target
make install         # bun install (workspaces)
make build           # build every package: ts, go, realtime, go-realtime, analytics, streams, go-streams, vpn
make test            # test every package
make build-ts        # one package: build-<pkg> / test-<pkg>

# Check the SDK against the Dashboard's ../aqscloud-dashboard/openapi.json (OPENAPI_PATH overrides):
make verify-spec            # coverage report for all operations
make verify-spec-managed    # strict: every managed operation covered, generated types in sync
make verify-spec-analytics  # strict: every Web Analytics operation covered, generated types in sync
make generate-managed       # regenerate the managed + analytics types (TS + Go) from the spec
```

---

## License

Internal & Proprietary to AQS Cloud.
