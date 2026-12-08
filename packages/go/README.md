# AQS Go SDK (`github.com/aqs-cloud/aqs-sdk/packages/go`)

Official Go client library for **AQS Cloud Platform API** (`https://api.aqscloud.online`). Provides idiomatic, strongly-typed interfaces with full `context.Context` support for managing projects, containers, volumes, GPU instances, custom domains, and organizations.

---

## Installation

```bash
go get github.com/aqs-cloud/aqs-sdk/packages/go
```

The module lives in `packages/go` of the `aqs-cloud/aqs-sdk` repository, so that is its import
path; the package name is `aqs`. Nested modules: `.../packages/go/realtime`, `.../packages/go/streams`.

### Configuration

| Setting | Option | Environment |
|---|---|---|
| API token (`Authorization: Bearer`) | `aqs.WithToken` | `AQS_TOKEN` |
| API base URL (default `https://api.aqscloud.online`) | `aqs.WithBaseURL` | `AQS_API_URL` |
| Act for a subaccount (`X-AQS-Subaccount`) | `aqs.WithSubaccount` | — |

Requests carry `User-Agent: aqs-sdk-go/<version>`.

### What AQS Cloud offers today

Region `reg_kgl1` (Kigali): Cells, Managed Databases (PostgreSQL, MySQL, libSQL), Managed Realtime
and Storage. GPU, Mail, Managed Streams and VPN are not offered on AQS yet: their services exist in
this SDK (shared API surface) but the API answers them as unavailable. Some wire values keep their
original names and must be sent as they are, e.g. analytics site source `"hubfly_route"`.

---

## Quick Start

```go
package main

import (
	"context"
	"fmt"
	"log"

	"github.com/aqs-cloud/aqs-sdk/packages/go"
)

func main() {
	// Initialize Client (uses AQS_TOKEN env variable if set)
	client := aqs.NewClient(
		aqs.WithToken("YOUR_API_BEARER_TOKEN"),
	)

	ctx := context.Background()

	// List Projects
	projects, err := client.Projects.List(ctx)
	if err != nil {
		log.Fatalf("Failed to list projects: %v", err)
	}

	for _, p := range projects.Data.Items {
		fmt.Printf("Project: %s (ID: %s)\n", p.Name, p.ID)
	}
}
```

---

## Code Examples

### 1. Provisioning a Container Deployment
```go
container, err := client.Containers.Create(ctx, aqs.CreateContainerParams{
    ProjectID: "proj_9921",
    Name:      "api-service",
    Image:     "golang:1.22-alpine",
    Ports: []aqs.PortMapping{
        {Container: 8080, Protocol: "tcp"},
    },
    Environment: []aqs.EnvVar{
        {Key: "ENV", Value: "production"},
    },
})
if err != nil {
    log.Fatalf("Failed to deploy container: %v", err)
}

fmt.Printf("Deployed Container ID: %s\n", container.Data.ID)
```

### 2. Custom Domain Registration & Verification
```go
domain, err := client.Domains.Create(ctx, aqs.CreateDomainParams{
    DomainName: "api.mycompany.com",
})
if err != nil {
    log.Fatalf("Failed to register domain: %v", err)
}

// Trigger DNS verification
verifyResult, err := client.Domains.Verify(ctx, domain.Data.ID)
```

### 3. Error Handling
```go
_, err := client.Projects.Get(ctx, "invalid_id")
if err != nil {
    if apiErr, ok := err.(*aqs.APIError); ok {
        fmt.Printf("API Error HTTP %d: %s\n", apiErr.StatusCode, apiErr.Message)
        // apiErr.Code (e.g. "MANAGED_PRICE_CHANGED"), apiErr.Details, apiErr.RequestID, apiErr.ErrorID (5xx)
    } else {
        fmt.Printf("Network or unknown error: %v\n", err)
    }
}
```

### 4. Managed Services: databases and realtime servers

`client.Managed` mirrors the TypeScript `aqs.managed` module: `Managed` (`Catalog`, `ClientIP`,
`Pricing`, `EstimatePrice`, `Workspace`, `ListOperations`), `Managed.Instances` (lifecycle of both
services, `WaitForOperation`, metrics, logs, audit, network, alerts), `Managed.Databases` (PostgreSQL,
MySQL, libSQL) and `Managed.Realtime` (apps, keys, webhooks, `Publish`, `Send`, channels, connections,
history, insights, usage, inspector, bindings, connection details). Request and response types are
generated from the Dashboard's `openapi.json` (`managed_types.go`); each method's doc comment names the
permission it needs and says when it returns a secret.

Conventions of the generated types: JSON numbers are `float64` (the spec has no integer type);
nullable fields are pointers; optional numbers and booleans in request bodies and queries are pointers
(`nil` leaves them out, so `false` and `0` can be sent: `aqs.Ptr(false)`, `aqs.Float(0)`);
optional strings are left out when empty; empty, non-nil slices are sent as `[]`.

```go
ctx := context.Background()
projectID := "proj_123"
rt := client.Managed.Realtime

// Create a realtime server: quote the price from the catalog, create, wait.
catalog, err := client.Managed.Catalog(ctx)
if err != nil {
    log.Fatal(err)
}
size := catalog.Data.Realtime.Sizes[0]
created, err := client.Managed.Instances.Create(ctx, projectID, aqs.CreateManagedInstanceBody{
    Name:              "chat",
    Service:           "realtime",
    Size:              &aqs.ManagedInstanceSizeInput{CPU: size.CPU, MemoryMib: size.MemoryMib},
    QuotedHourlyTotal: size.Price.Hourly.Total, // 409 MANAGED_PRICE_CHANGED if it moved
    IdempotencyKey:    "create-chat-1",        // reuse it when retrying
    InitialApp:        &aqs.ManagedRealtimeInitialAppInput{Name: "production"},
})
if err != nil {
    log.Fatal(err)
}
instanceID := created.Data.Instance.ID
op, err := client.Managed.Instances.WaitForOperation(ctx, projectID, instanceID, created.Data.OperationID, nil)
if err != nil || op.Status != "succeeded" {
    log.Fatalf("create: %v %+v", err, op)
}
appID := created.Data.InitialApp.AppID

// Publish (Data is the event's data string, usually JSON) and send (realtime:publish).
_, err = rt.Publish(ctx, projectID, instanceID, appID, aqs.PostManagedRealtimePublishBody{
    Event: "order.created", Data: `{"id":42}`, Channels: []string{"private-orders"},
})
sent, err := rt.Send(ctx, projectID, instanceID, appID, aqs.PostManagedRealtimeSendBody{
    Event: "ping", Data: "hi", UserID: "user_1",
})
if err == nil {
    fmt.Printf("%+v\n", sent.Data.Counts) // Delivered, Buffered, Queued, Offline
}

// History (realtime:publish); feature gaps of the engine version answer 409.
_, err = rt.GetHistory(ctx, projectID, instanceID, appID, aqs.GetManagedRealtimeHistoryQuery{
    Channel: "private-orders", Since: aqs.Float(0),
})
if aqs.IsAPIErrorCode(err, aqs.ErrCodeManagedRealtimeEngineUnsupported) {
    // this server's engine version does not have the feature yet
}
```

Error codes worth branching on are the `ErrCodeManaged*` constants (`IsAPIErrorCode(err, code)`).

**Inspector socket.** `Managed.Realtime.OpenInspector` mints an inspector token (realtime:publish) and
connects to the server's `/aqs/v1/inspect` socket (built-in WebSocket client, no dependencies),
sending the token as the first frame. When the socket is refused (4403 origin, 4429 too many
sessions) or the engine has no inspector socket, poll
`GetInspectorRecent` instead. Tested against an in-process fake only; not yet against a live
instance.

```go
session, err := client.Managed.Realtime.OpenInspector(ctx, projectID, instanceID, &aqs.InspectorOptions{
    Filter:  &aqs.InspectorFilter{Families: []string{"msg", "err"}},
    OnEvent: func(e aqs.InspectorEvent) { fmt.Println(e.Seq, e.Kind, e.Fields) },
})
var refused *aqs.InspectorCloseError // 4401 token, 4403 origin, 4408 no auth, 4429 too many sessions
if errors.As(err, &refused) {
    log.Fatal(refused.Message)
}
defer session.Close()
<-session.Done() // session.CloseInfo() says why it ended
```

**End-to-end connection ids** (`<socket_id>~<key>`): the key must never reach AQS. `Send`,
`TerminateConnection`, `ListConnections` and `Publish` (`ExcludeSocketID`) remove it before the request
is built (`aqs.ToSocketID` does the same), and `Send` refuses plaintext to such an id locally with
`MANAGED_REALTIME_E2E_CONNECTION_ID`. Send sealed messages from your own server with
[`github.com/aqs-cloud/aqs-sdk/packages/go/realtime`](realtime/README.md).

### 5. Mailboxes (AQS Mail)

AQS Mail keeps mail in mailboxes that share the Mail project's storage pool (1 GB by default).
`client.Mail` (Dashboard API, your AQS token) administers mailboxes, address delivery, people,
sender identities, branding, storage, AI settings and Mailbox API keys. Mail is not offered on AQS yet. The
[`mailbox`](mailbox) package talks to a Mail node (default `https://mail.hubmail.space/client/v1`, change it with `mailbox.WithBaseURL`) with a
Mailbox API key (`hfmb_…`) to read and send mail.

**1. Create a key in the Dashboard.** Scopes are `read`, `organize` and `send`; roles per mailbox are
`read`, `full` and `owner`. The secret is returned once.

```go
key, err := client.Mail.MailboxKeys.Create(ctx, projectID, aqs.CreateMailMailboxKeyParams{
    Name:         "helpdesk-bot",
    Scopes:       []string{"read", "organize", "send"},
    MailboxRoles: map[string]string{supportMailboxID: "full"},
    IdentityIDs:  []string{supportIdentityID}, // from client.Mail.Identities.List
})
// Store key.Data.Secret in your secret manager now.
```

**2. Read the inbox and 3. send a reply.**

```go
import "github.com/aqs-cloud/aqs-sdk/packages/go/mailbox"

mb := mailbox.NewClient(os.Getenv("AQS_MAILBOX_KEY"))

page, err := mb.ListThreads(ctx, mailbox.ListQuery{MailboxID: supportMailboxID, Unread: true, Limit: 25})
thread, err := mb.Thread(ctx, page.Threads[0].ID) // messages with sanitised bodies, notes, presence
last := thread.Messages[len(thread.Messages)-1]

upload, err := mb.Upload(ctx, bytes.NewReader(pdf), "invoice.pdf", "application/pdf")
sent, err := mb.Send(ctx, mailbox.Compose{
    MailboxID:        thread.MailboxID,
    From:             "support@acme.com", // one of Me().Identities
    To:               []mailbox.Address{last.From},
    Subject:          "Re: " + thread.Subject,
    Text:             "Thanks, the invoice is attached.",
    ReplyToMessageID: last.ID,
    Attachments:      []mailbox.AttachmentRef{mailbox.UploadRef(upload.ID)},
}, &mailbox.SendOptions{UndoSeconds: 10, IdempotencyKey: "reply-" + last.ID}) // or SendAt: time.Time
// Within 10 s: mb.CancelSend(ctx, sent.Message.ID)
_, err = mb.UpdateThreads(ctx, mailbox.Patch{IDs: []string{thread.ID}, Seen: mailbox.Bool(true), MoveTo: "archive"})
```

**4. Page through everything.** `IterateThreads` and `IterateMessages` follow `NextCursor`.

```go
it := mb.IterateThreads(mailbox.ListQuery{Folder: "anywhere", Q: "from:bob has:attachment"})
for it.Next(ctx) {
    fmt.Println(it.Value().LastAt, it.Value().Subject)
}
if err := it.Err(); err != nil {
    log.Fatal(err)
}
```

**5. Handle `storage_full`.** Errors are `*mailbox.APIError` (`StatusCode`, `Code`, `Message`). When
the pool or a mailbox cap is full, drafts and sends fail with 507 `storage_full`; deleting messages
and emptying Trash or Spam always works.

```go
var apiErr *mailbox.APIError
switch {
case errors.As(err, &apiErr) && apiErr.Code == mailbox.ErrCodeStorageFull:
    log.Printf("%s full: %d of %d bytes", apiErr.Scope, apiErr.UsedBytes, apiErr.LimitBytes) // Scope: pool | mailbox
    usage, _ := mb.Storage(ctx, apiErr.MailboxID) // usage.Largest: the 30 biggest messages
    // Move some to Trash and EmptyFolder it, or raise the cap/buy storage in the Dashboard.
    _ = usage
case mailbox.IsErrorCode(err, mailbox.ErrCodeRateLimited):
    time.Sleep(apiErr.RetryAfter)
}
```

Other codes: `send_limit_reached` (429), `attachment_too_large` (413), `sender_not_ready` (409),
`too_late` (409, cancel after dispatch). `RawMessage` and `Attachment` return a `*mailbox.File`.

### 6. Web Analytics

`client.Analytics` manages cookieless Web Analytics: sites, reports, exports, usage, goals, funnels,
segments, shared dashboard links and ingest keys. Browsers send events with the `@aqs/analytics`
tracker or the snippet each site returns. Reading needs `project:read`; changes need
`project:edit`, sites on AQS domains also `network:manage`, the event cap `billing:manage`.

```go
site, err := client.Analytics.Sites.Create(ctx, projectID, aqs.CreateProjectAnalyticsSiteBody{
    Source:        "external",
    Domain:        "example.com",
    RetentionDays: aqs.Float(90),
})
switch {
case aqs.IsAPIErrorCode(err, aqs.ErrCodeAnalyticsDomainUnverified):
    check, _ := client.Analytics.VerifyDomain(ctx, projectID, "example.com")
    fmt.Println("add TXT", *check.Data.TxtHost, *check.Data.TxtValue)
case err != nil:
    log.Fatal(err)
default:
    fmt.Println(site.Data.Install.Snippet)
}
```

`Sites.Query` runs every report type. The response merges the variants; read `Results` with the
typed accessor of the type you asked for (`AggregateResults`, `TimeseriesResults`,
`BreakdownResults`, `GoalsResults`, `VitalsResults`, `ErrorsResults`, `PropsResults`); realtime,
funnel and journeys fields are plain fields.

```go
resp, err := client.Analytics.Sites.Query(ctx, projectID, siteID, aqs.AnalyticsQuery{
    Type:    "breakdown",
    Dim:     "page",
    Limit:   aqs.Float(10),
    Range:   &aqs.AnalyticsRangeInput{Period: "30d"},
    Filters: []aqs.AnalyticsFilterInput{{Dim: "country", Op: "is", Values: []string{"DE"}}},
})
if err != nil {
    log.Fatal(err)
}
rows, err := resp.Data.BreakdownResults()
for _, row := range rows {
    fmt.Println(row.Value, row.Values["visitors"])
}

live, _ := client.Analytics.Sites.Realtime(ctx, projectID, siteID)
fmt.Println(live.Data.Visitors, "visitors right now")
```

`Keys.Create` returns an ingest key (`hfak_…`) once; `Shares.Create` a shared dashboard link;
`Sites.Export` CSV or NDJSON up to 8 MB per call. `client.Analytics.Shared` reads shared dashboards
by slug without signing in. The types are generated with `make generate-managed`.

### 7. Global projects

A global project (`gpj_…`) spans every region and owns hidden regional child projects (`prj_…`),
created on demand with `EnsureChild`; create resources with the usual services and the child's id.

```go
project, err := client.GlobalProjects.Create(ctx, aqs.CreateGlobalProjectParams{Name: "shop"})
child, err := client.GlobalProjects.EnsureChild(ctx, project.Data.ID,
	aqs.EnsureGlobalProjectChildParams{Type: "cell", RegionID: "reg_kgl1"})
// child.Data.ProjectID is the regional project to deploy Cells into.
bill, err := client.GlobalProjects.Billing(ctx, project.Data.ID) // live cost by region and resource
```

`List`, `Get`, `Update`, `Delete` (409 `GLOBAL_PROJECT_NOT_EMPTY` while resources remain), `Graph`
and `Live` are also available.

---

## License

MIT License. Copyright (c) AQS Cloud Platform.
