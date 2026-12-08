package aqs_test

import (
	"context"
	"fmt"
	"log"

	"github.com/aqs-cloud/aqs-sdk/packages/go"
)

// Creates a realtime server, waits for it, then publishes and sends events.
func ExampleManagedRealtimeService() {
	client := aqs.NewClient() // AQS_TOKEN
	ctx := context.Background()
	projectID := "proj_123"
	rt := client.Managed.Realtime

	catalog, err := client.Managed.Catalog(ctx)
	if err != nil {
		log.Fatal(err)
	}
	size := catalog.Data.Realtime.Sizes[0]
	created, err := client.Managed.Instances.Create(ctx, projectID, aqs.CreateManagedInstanceBody{
		Name:              "chat",
		Service:           "realtime",
		Size:              &aqs.ManagedInstanceSizeInput{CPU: size.CPU, MemoryMib: size.MemoryMib},
		QuotedHourlyTotal: size.Price.Hourly.Total,
		IdempotencyKey:    "create-chat-1",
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

	if _, err := rt.Publish(ctx, projectID, instanceID, appID, aqs.PostManagedRealtimePublishBody{
		Event: "order.created", Data: `{"id":42}`, Channels: []string{"private-orders"},
	}); err != nil {
		log.Fatal(err)
	}
	sent, err := rt.Send(ctx, projectID, instanceID, appID, aqs.PostManagedRealtimeSendBody{
		Event: "ping", Data: "hi", UserID: "user_1",
	})
	if err == nil {
		fmt.Printf("%+v\n", sent.Data.Counts)
	}

	_, err = rt.GetHistory(ctx, projectID, instanceID, appID, aqs.GetManagedRealtimeHistoryQuery{
		Channel: "private-orders", Since: aqs.Float(0),
	})
	if aqs.IsAPIErrorCode(err, aqs.ErrCodeManagedRealtimeEngineUnsupported) {
		fmt.Println("this server's engine version does not have history yet")
	}
}

// Creates a 100 Mbps stream server with a first input, then mints a test
// playback token for one channel. Production tokens are signed on your own
// server with github.com/aqs-cloud/aqs-sdk/packages/go/streams.
func ExampleManagedStreamsService() {
	client := aqs.NewClient() // AQS_TOKEN
	ctx := context.Background()
	projectID := "proj_123"
	st := client.Managed.Streams

	quote, err := st.EstimatePrice(ctx, aqs.GetStreamPriceEstimateQuery{SpeedMbps: 100})
	if err != nil {
		log.Fatal(err)
	}
	created, err := client.Managed.Instances.Create(ctx, projectID, aqs.CreateManagedInstanceBody{
		Name:              "acme-tv",
		Service:           "stream",
		Stream:            &aqs.CreateManagedInstanceStreamInput{SpeedMbps: 100, Timezone: "Africa/Kigali", FirstInput: &aqs.CreateManagedInstanceStreamFirstInputInput{Name: "Studio A"}},
		QuotedHourlyTotal: quote.Data.Hourly.SpeedMicroUsd / 1e6,
		IdempotencyKey:    "create-acme-tv-1",
	})
	if err != nil {
		log.Fatal(err)
	}
	instanceID := created.Data.Instance.ID
	// created.Data.Stream.FirstInput.Keys.Primary is the stream key, shown once:
	// hand it to the encoder, never log it.

	channels, err := st.ListChannels(ctx, projectID, instanceID)
	if err != nil || len(channels.Data) == 0 {
		log.Fatal("no channel yet: ", err)
	}
	token, err := st.CreatePlaybackToken(ctx, projectID, instanceID, channels.Data[0].ID, aqs.CreateManagedStreamPlaybackTokenBody{TTLSeconds: 3600})
	if aqs.IsAPIErrorCode(err, aqs.ErrCodeStreamNodeUnavailable) {
		fmt.Println("the stream node is not answering; retry shortly")
		return
	}
	if err == nil {
		fmt.Println("token expires at", token.Data.ExpiresAt)
	}
}
