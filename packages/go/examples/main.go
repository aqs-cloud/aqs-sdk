package main

import (
	"context"
	"fmt"
	"log"

	"github.com/aqs-cloud/aqs-sdk/packages/go"
)

func main() {
	// Initialize client
	client := aqs.NewClient(
		aqs.WithToken("demo_token_123"),
		aqs.WithBaseURL("https://api.aqscloud.online"),
	)

	ctx := context.Background()

	// 1. Fetch System Health
	health, err := client.System.Health(ctx)
	if err != nil {
		fmt.Printf("Health check error: %v\n", err)
	} else {
		fmt.Printf("System Status: %s (Uptime: %d s)\n", health.Data.Status, health.Data.UptimeMs/1000)
	}

	// 2. List Projects
	projects, err := client.Projects.List(ctx)
	if err != nil {
		log.Printf("Projects list error: %v\n", err)
		return
	}

	fmt.Printf("Found %d Projects:\n", len(projects.Data.Items))
	for _, p := range projects.Data.Items {
		fmt.Printf(" - [%s] %s (Region: %s)\n", p.ID, p.Name, p.RegionName)
	}
}
