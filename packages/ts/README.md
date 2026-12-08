# @aqs/sdk

Official TypeScript & JavaScript client SDK for **AQS Cloud Platform API** (`https://api.aqscloud.online`). Fully-typed, zero-dependency, isomorphic SDK supporting Node.js, Bun, Deno, and modern browsers.

---

## Installation

```bash
npm install @aqs/sdk
# or
bun add @aqs/sdk
# or
yarn add @aqs/sdk
```

---

## Usage

### Initializing Client
```typescript
import { AqsClient } from '@aqs/sdk';

const aqs = new AqsClient({
  token: 'YOUR_API_BEARER_TOKEN', // Defaults to process.env.AQS_TOKEN if omitted
  baseUrl: 'https://api.aqscloud.online', // Default (or process.env.AQS_API_URL)
  subaccountId: 'sub_123', // Optional: sends X-AQS-Subaccount on every request
});
```

What runs on AQS Cloud today (region `reg_kgl1`, Kigali): Cells (containers, served at
`<name>.cell.rw1.aqscloud.online`, TCP ports on `tcp.rw1.aqscloud.online`), Managed Databases
(PostgreSQL, MySQL, libSQL at `<name>.db.rw1.aqscloud.online`), Managed Realtime
(`<name>.rt.rw1.aqscloud.online`), Box and Storage (S3). Prices in API responses are in USD. Mail, Managed
Streams, GPU, VPN and Web Analytics are not offered on AQS Cloud: their modules stay in the SDK and their calls
return errors there.

---

## API Modules & Examples

### 1. Projects & Workloads
```typescript
// List projects (paged: { items, page, pageSize, total, pageCount })
const { data: page } = await aqs.projects.list({ pageSize: 50 });

// Create new project
const newProject = await aqs.projects.create({
  name: 'my-production-app',
  type: 'cell',
  regionId: 'reg_kgl1', // Kigali
});
```

### 2. Container Deployments
```typescript
// List containers in a project
const containers = await aqs.projects.containers.list('proj_123');

// Deploy a container
const container = await aqs.projects.containers.create({
  projectId: 'proj_123',
  name: 'frontend-service',
  image: 'nginx:alpine',
  ports: [{ container: 80, protocol: 'http' }],
  environment: [
    { key: 'ENV', value: 'production' },
    { key: 'API_URL', value: 'https://api.example.com' },
  ],
});

// Publish port 80: https://frontend-service.cell.rw1.aqscloud.online
const { data: endpoint } = await aqs.projects.containers.createEndpoint('proj_123', container.data.id, {
  port: 80,
  protocol: 'http',
  subdomain: 'frontend-service',
});
console.log(endpoint.hostname);

// Restart container
await aqs.projects.containers.restart('proj_123', 'cont_456');
```

### 3. Custom Domains & DNS
```typescript
// Register a custom domain
const domain = await aqs.domains.create({
  domainName: 'myapp.mydomain.com',
});

// Trigger DNS verification
const check = await aqs.domains.verify(domain.data.id);
```

### 4. Handling API Errors
```typescript
import { AqsClient, AqsApiError } from '@aqs/sdk';

try {
  await aqs.auth.getProfile();
} catch (err) {
  if (err instanceof AqsApiError) {
    console.error(`HTTP ${err.statusCode}: ${err.message}`);
    // err.code (e.g. "MANAGED_PRICE_CHANGED"), err.details, err.requestId, err.errorId (5xx)
  }
}
```

### 5. Managed Services: databases and realtime servers

`aqs.managed` covers the Managed Services API of the Dashboard:

| Module | Covers |
| :--- | :--- |
| `aqs.managed` | `catalog`, `clientIp`, `pricing`, `estimatePrice`, `workspace`, `listOperations` |
| `aqs.managed.instances` | Both services: `list`, `get`, `create`, `update`, `delete`, `start`, `stop`, `restart`, `resize`, `upgrade`, operations (`waitForOperation`), `metrics`, `logs`, `audit`, network, alerts, deletion protection |
| `aqs.managed.databases` | PostgreSQL, MySQL and libSQL: credentials, bindings, databases, users, extensions, exports/imports, config, insights, sessions, SQL, schema, table rows, tokens, shell |
| `aqs.managed.realtime` | AQS Realtime: apps, keys, webhooks (+ deliveries), `publish`, `send`, channels, connections, terminate, history, insights, usage, inspector token/recent, bindings, connection details |

Managed instances live in a managed project: `aqs.projects.create({ name, type: 'managed',
managedService: 'database' })` (or `'realtime'`). Database creates need an explicit `version` from
`catalog().engines[].versions` (the API rejects a missing one with `MANAGED_VERSION_UNSUPPORTED`);
realtime falls back to the catalog default. On AQS Cloud, databases are served at
`<name>.db.rw1.aqscloud.online` and realtime servers at `<name>.rt.rw1.aqscloud.online`.

All request and response types (`ManagedInstance`, `ManagedRealtimeApp`, `ManagedRealtimeKey`, …) are
generated from the Dashboard's `openapi.json`. Each method's JSDoc names the permission it needs:
`realtime:read`, `realtime:publish`, `realtime:admin`, `database:read|query|admin`, or a level
(read/operate/admin) for routes shared by both services. Secrets are returned only where the API
returns them (marked **Returns a secret** in the JSDoc): realtime `createApp`, `createKey`,
`rotateKey`, `revealKey` and `createInspectorToken`; database `revealCredentials`,
`rotateCredentials`, `createUser`, `rotateUserPassword`, `createToken`, `createShellSession`,
`downloadExport` and `uploadImport`.

```typescript
import { AqsClient, ManagedErrorCodes, isManagedApiError } from '@aqs/sdk';

const aqs = new AqsClient();
const projectId = 'proj_123';

// Create a realtime server: quote the price from the catalog, create, wait.
const { data: catalog } = await aqs.managed.catalog();
const size = catalog.realtime.sizes[0];
const { data: created } = await aqs.managed.instances.create(projectId, {
  name: 'chat',
  service: 'realtime',
  size: { cpu: size.cpu, memoryMib: size.memoryMib },
  quotedHourlyTotal: size.price.hourly.total, // 409 MANAGED_PRICE_CHANGED if it moved
  idempotencyKey: crypto.randomUUID(),        // reuse it when retrying
  initialApp: { name: 'production' },
});
const instanceId = created.instance.id;
const op = await aqs.managed.instances.waitForOperation(projectId, instanceId, created.operationId);
if (op.status !== 'succeeded') throw new Error(op.error?.message ?? op.status);

// The first app's secret is not in the create response: reveal it (realtime:admin).
const appId = created.initialApp!.appId;
const { data: key } = await aqs.managed.realtime.revealKey(projectId, instanceId, appId, created.initialApp!.keyId);

// Publish to channels; send to connections or a user (realtime:publish).
await aqs.managed.realtime.publish(projectId, instanceId, appId, {
  event: 'order.created',
  data: { id: 42 }, // any JSON value, or a string sent as is
  channels: ['private-orders'],
});
const { data: sent } = await aqs.managed.realtime.send(projectId, instanceId, appId, {
  event: 'ping',
  data: 'hi',
  userId: 'user_1',
});
console.log(sent.counts); // { delivered, buffered, queued, offline }

// Inspect: channel lists need realtime:read; connections, channel inspect and the inspector
// need realtime:publish. Lists page with nextCursor; the iterators follow it.
for await (const channel of aqs.managed.realtime.iterateChannels(projectId, instanceId, appId)) {
  console.log(channel.name, channel.subscriptionCount);
}

try {
  await aqs.managed.realtime.getHistory(projectId, instanceId, appId, { channel: 'private-orders', since: 0 });
} catch (err) {
  if (isManagedApiError(err, ManagedErrorCodes.REALTIME_ENGINE_UNSUPPORTED)) {
    // 409: this server's engine version does not have the feature yet
  }
}
```

Errors worth branching on are in `ManagedErrorCodes`: `MANAGED_REALTIME_ENGINE_UNSUPPORTED` (409),
`MANAGED_REALTIME_E2E_REQUIRED` (403: the app only accepts end-to-end encrypted payloads),
`MANAGED_REALTIME_PAYLOAD_TOO_LARGE` (413), `MANAGED_REALTIME_E2E_CONNECTION_ID` (400),
`MANAGED_FEATURE_UNSUPPORTED` (409: a database route called on a realtime server, or the reverse),
`MANAGED_PRICE_CHANGED`, `MANAGED_INSTANCE_NOT_RUNNING` and more.

**End-to-end connection ids.** E2E connection ids look like `<socket_id>~<key>`. The key must never
reach AQS, and the Dashboard API is AQS. `send`, `terminateConnection`, `listConnections` and
`publish` (`excludeSocketId`) accept these ids and remove the key on your machine before the request is
built (`toSocketId()` does the same). The Dashboard cannot encrypt for you, so `send` refuses plaintext
to an E2E connection id locally with `MANAGED_REALTIME_E2E_CONNECTION_ID`. Send sealed messages from
your own server with [`@aqs/realtime/server`](../realtime/README.md) instead.

**Inspector socket.** `openInspector()` mints an inspector token (`realtime:publish`, at most 120 s),
connects to the server's `/aqs/v1/inspect` socket with the token's origin, and sends the token as
the first frame (never in the URL). When the socket is refused (4403 origin, 4429 too many sessions)
or the engine has no inspector socket, poll
`getInspectorRecent()` instead. Tested against an in-process fake only; not yet against a live
instance.

```typescript
const session = await aqs.managed.realtime.openInspector(projectId, instanceId, {
  filter: { families: ['msg', 'err'], channelPrefix: 'orders' },
  onEvent: (event) => console.log(event.seq, event.kind, event),
});
// later: session.setFilter({}); session.close(); await session.closed;
```

In Node the default WebSocket is the built-in one (Node 22+); pass `webSocket: (url, origin) => new WS(url, { headers: { Origin: origin } })`
to use another implementation. Refusals reject with `RealtimeInspectorError` (`closeCode` 4401 token,
4403 origin, 4408 no auth, 4429 too many sessions).

The types and the operation table are regenerated with `make generate-managed`, and
`make verify-spec-managed` checks them against the spec (see the root README).

### 6. Mailboxes (Mail)

> **Not available on AQS Cloud.** Mail is not offered on AQS Cloud today. `aqs.mail` calls return
> errors there, and `MailboxClient` still defaults to the Hubfly space Mail node
> (`https://mail.hubmail.space`); pass `baseUrl` to point it at another Mail node. The section below
> documents the modules for platforms that run Mail.

AQS Mail keeps mail in mailboxes that share the Mail project's storage pool (1 GB by default).
There are two clients:

- `aqs.mail` (Dashboard API, your AQS token) administers mailboxes, address delivery, people,
  sender identities, branding, storage, AI settings and Mailbox API keys.
- `MailboxClient` (the Mail node's `/client/v1`, default `https://mail.hubmail.space`) reads and sends mail with a
  Mailbox API key (`hfmb_…`). Its responses keep the node's snake_case field names.

**1. Create a key in the Dashboard.** A key has scopes (`read`, `organize`, `send`) and a role per
mailbox (`read`, `full`, `owner`). The secret is shown once.

```typescript
const { data: overview } = await aqs.mail.mailboxes.list(projectId);
const support = overview.mailboxes.find((m) => m.name === 'Support')!;
const { data: identities } = await aqs.mail.identities.list(projectId);

const { data: created } = await aqs.mail.mailboxKeys.create(projectId, {
  name: 'helpdesk-bot',
  scopes: ['read', 'organize', 'send'],
  mailboxRoles: { [support.id]: 'full' },
  identityIds: identities.filter((i) => i.address === 'support@acme.com').map((i) => i.id),
});
// Store created.secret (hfmb_…) in your secret manager now.
```

**2. Read the inbox.**

```typescript
import { MailboxClient } from '@aqs/sdk';

const mailbox = new MailboxClient({ apiKey: process.env.AQS_MAILBOX_KEY! });

const me = await mailbox.me(); // granted mailboxes, folders, identities, storage, state
const page = await mailbox.threads.list({ mailboxId: support.id, unread: true, limit: 25 });
const thread = await mailbox.threads.get(page.threads[0]!.id); // messages with sanitised bodies, notes
```

**3. Send a reply.** `from` must be one of `me.identities`. Attach files by uploading them first.

```typescript
const last = thread.messages[thread.messages.length - 1]!;
const upload = await mailbox.uploads.create(pdfBytes, { filename: 'invoice.pdf', contentType: 'application/pdf' });

const sent = await mailbox.send({
  mailboxId: thread.mailbox_id,
  from: 'support@acme.com',
  to: [last.from],
  subject: `Re: ${thread.subject}`,
  text: 'Thanks, the invoice is attached.',
  replyToMessageId: last.id,          // threads the reply
  attachments: [{ uploadId: upload.id }],
  undoSeconds: 10,                    // or sendAt: new Date(...) to schedule
  idempotencyKey: `reply-${last.id}`, // safe to retry
});
// Changed your mind within 10 s: await mailbox.messages.cancelSend(sent.message!.id);
await mailbox.threads.update({ ids: [thread.id], seen: true, moveTo: 'archive' });
```

**4. Page through everything.** `threads.iterate()` and `messages.iterate()` follow `next_cursor`
for you; `threads.list()` returns one page.

```typescript
for await (const t of mailbox.threads.iterate({ folder: 'anywhere', q: 'from:bob has:attachment' })) {
  console.log(t.last_at, t.subject);
}
```

**5. Handle `storage_full`.** Every error is a `MailboxApiError` with `status` and `code`. When the
pool or a mailbox cap is full, drafts and sends fail with 507 `storage_full` (inbound mail is
retried by the sender's server until there is room). Deleting messages and emptying Trash or Spam
always works.

```typescript
import { MailboxErrorCodes, isMailboxApiError } from '@aqs/sdk';

try {
  await mailbox.send(reply);
} catch (err) {
  if (isMailboxApiError(err, MailboxErrorCodes.STORAGE_FULL)) {
    console.warn(`${err.scope} full: ${err.usedBytes} of ${err.limitBytes} bytes`); // scope: 'pool' | 'mailbox'
    const { largest } = await mailbox.storage({ mailboxId: err.mailboxId });   // the 30 biggest messages
    // Free space: move to Trash, then empty it.
    await mailbox.messages.update({ ids: largest.slice(0, 10).map((m) => m.id), moveTo: 'trash' });
    const trash = me.folders.find((f) => f.mailbox_id === reply.mailboxId && f.role === 'trash')!;
    await mailbox.folders.empty(trash.id);
    // Or raise this mailbox's cap within the pool (mailboxes.update). Extra pool storage is coming soon.
  } else if (isMailboxApiError(err, MailboxErrorCodes.RATE_LIMITED)) {
    await new Promise((r) => setTimeout(r, (err.retryAfter ?? 2) * 1000));
  } else {
    throw err;
  }
}
```

Other codes: `send_limit_reached` (429, a person's hourly/daily limit), `attachment_too_large` (413),
`sender_not_ready` (409, the identity's domain cannot send yet), `too_late` (409, cancel after
dispatch). Raw messages and attachments download as `MailboxFile` (`data: ArrayBuffer`, `blob()`).

### 7. Web Analytics

> **Not available on AQS Cloud** today (no analytics pipeline in the Kigali region); the module is
> kept for when it is.

`aqs.analytics` manages cookieless Web Analytics. A site belongs to a Cell, Box or standalone
Analytics project and lives in its region. Browsers send events with the
[`@aqs/analytics`](../analytics) tracker (or the snippet each site returns); this module manages
sites and reads reports. Reading needs `project:read`; changes need `project:edit`, sites on AQS
domains also `network:manage`, and the monthly event cap `billing:manage`.

```typescript
import { AnalyticsErrorCodes, AqsApiError } from '@aqs/sdk';

// A website hosted elsewhere: its domain must be a verified custom domain.
const check = await aqs.analytics.verifyDomain(projectId, 'example.com');
if (check.data.status === 'pending') console.log(`TXT ${check.data.txtHost} = ${check.data.txtValue}`);

try {
  const { data: site } = await aqs.analytics.sites.create(projectId, {
    source: 'external', domain: 'example.com', retentionDays: 90,
  });
  console.log(site.install.snippet); // <script …> for every page's <head>
} catch (err) {
  if (err instanceof AqsApiError && err.code === AnalyticsErrorCodes.UNAVAILABLE) {
    console.log((err.details as { reason: string }).reason); // disabled, billing_not_live, …
  }
}

// A domain the project serves on AQS: AQS injects the script.
const { data: routes } = await aqs.analytics.routes(projectId);
const route = routes.find((r) => r.hostname === 'app.example.com')!;
await aqs.analytics.sites.create(projectId, {
  source: 'hubfly_route', domain: route.hostname, routeType: route.routeType, routeId: route.routeId,
});
```

Reports go through one typed `query`; the result type follows `type`:

```typescript
const { data: totals } = await aqs.analytics.sites.query(projectId, siteId, {
  type: 'aggregate', range: { period: '30d' }, compare: 'previous_period',
  metrics: ['visitors', 'pageviews', 'bounce_rate', 'visit_duration'],
});
console.log(totals.results.visitors.value, totals.results.visitors.change); // change in %

const { data: pages } = await aqs.analytics.sites.query(projectId, siteId, {
  type: 'breakdown', dim: 'page', limit: 10, range: { from: '2026-10-01', to: '2026-10-28' },
  filters: [{ dim: 'country', op: 'is', values: ['DE'] }],
});
for (const row of pages.results) console.log(row.value, row.values.visitors);

const { data: live } = await aqs.analytics.sites.realtime(projectId, siteId);
console.log(`${live.visitors} visitors right now`);
```

Other report types: `timeseries` (`interval`), `goals`, `funnel` (`funnel` or a saved `funnelId`),
`journeys`, `vitals` (`by`), `errors` and `props`. `segmentId` applies a saved segment.
`meta.partial` and `meta.coveredFrom` say when a filtered report could only read the site's raw
retention.

```typescript
await aqs.analytics.goals.create(projectId, siteId, { name: 'Signup', kind: 'event', match: 'Signup' });
await aqs.analytics.funnels.create(projectId, siteId, {
  name: 'Checkout',
  steps: [
    { kind: 'pageview', match: '/cart', label: 'Cart' },
    { kind: 'event', match: 'Purchase', label: 'Paid' },
  ],
});
const { data: link } = await aqs.analytics.shares.create(projectId, siteId, { password: 'board-only' });
const { data: key } = await aqs.analytics.keys.create(projectId, siteId, 'backend'); // key.key is shown once
const { data: csv } = await aqs.analytics.sites.export(projectId, siteId, {
  from: '2026-10-01', to: '2026-10-07', kind: 'sessions', format: 'csv',
}); // csv.content, csv.truncated beyond 8 MB
await aqs.analytics.setEventCap(projectId, 5_000_000); // null removes it
```

`aqs.analytics.shared` reads a shared dashboard by its slug without signing in
(`unlock(slug, password)` returns a 24-hour token for protected links). The types and the operation
table (`ANALYTICS_OPERATIONS`) are generated with `make generate-managed`; `make verify-spec-analytics`
checks them.

### 8. Global projects

A global project (`gpj_…`) spans every region. It owns hidden regional child projects (`prj_…`), one
per region and type, created on demand; create resources with the usual product methods and the
child's id.

```typescript
const project = await aqs.globalProjects.create({ name: 'shop' });
const child = await aqs.globalProjects.ensureChild(project.data.id, { type: 'cell', regionId: 'reg_kgl1' });
await aqs.projects.containers.create({ projectId: child.data.projectId, name: 'web', image: 'nginx:alpine' });

const bill = await aqs.globalProjects.billing(project.data.id); // live cost by region and resource
```

`list`, `get`, `update` (name, Monthly Cap `budget`, `groupId`), `delete` (409
`GLOBAL_PROJECT_NOT_EMPTY` while resources remain), `graph` and `live` are also available. Scoped and
machine tokens get 403 `GLOBAL_PROJECT_SCOPED_TOKEN`.

---

## License

MIT License. Copyright (c) AQS Cloud Platform.
