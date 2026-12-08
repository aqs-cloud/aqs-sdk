package aqs_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/aqs-cloud/aqs-sdk/packages/go"
)

// State-changing endpoints are POST on the engine (a GET mutation is a CSRF
// hole), so the SDK must call them with POST.
func TestMutatingEndpointsUsePOST(t *testing.T) {
	var method, path string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"data":{},"meta":{"requestId":"r","timestamp":""}}`))
	}))
	defer server.Close()

	client := aqs.NewClient(aqs.WithToken("t"), aqs.WithBaseURL(server.URL))
	ctx := context.Background()

	cases := []struct {
		name string
		call func() error
		path string
	}{
		{"hibernate", func() error { _, err := client.Hibernation.Hibernate(ctx, "p1"); return err }, "/api/v1/projects/p1/hibernation/hibernate"},
		{"restore", func() error { _, err := client.Hibernation.Restore(ctx, "p1"); return err }, "/api/v1/projects/p1/hibernation/restore"},
		{"github refresh", func() error { _, err := client.Github.RefreshToken(ctx); return err }, "/api/v1/github/refresh-token"},
	}
	for _, tc := range cases {
		method, path = "", ""
		if err := tc.call(); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if method != http.MethodPost || path != tc.path {
			t.Errorf("%s: got %s %s, want POST %s", tc.name, method, path, tc.path)
		}
	}
}

// These methods used to call routes the engine does not have; each must hit
// the engine's real method + path (aqscloud-dashboard/engine/src/api).
func TestEngineRoutes(t *testing.T) {
	var method, path, body string
	reply := `{}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"data":` + reply + `,"meta":{"requestId":"r","timestamp":""}}`))
	}))
	defer server.Close()
	client := aqs.NewClient(aqs.WithToken("t"), aqs.WithBaseURL(server.URL))
	ctx := context.Background()
	expect := func(name, wantMethod, wantPath string, err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if method != wantMethod || path != wantPath {
			t.Errorf("%s: got %s %s, want %s %s", name, method, path, wantMethod, wantPath)
		}
	}

	reply = `{"id":"c1","name":"web"}`
	_, err := client.Containers.Create(ctx, aqs.CreateContainerParams{
		ProjectID: "p1", Name: "web", Image: "nginx:alpine",
		Environment: []aqs.EnvVar{{Key: "A", Value: "1"}},
	})
	expect("containers create", "POST", "/api/v1/projects/p1/containers/create", err)
	var sent map[string]any
	if err := json.Unmarshal([]byte(body), &sent); err != nil {
		t.Fatal(err)
	}
	if src, _ := sent["source"].(map[string]any); src["type"] != "docker" || src["dockerImage"] != "nginx:alpine" {
		t.Errorf("containers create source = %v", sent["source"])
	}
	if res, _ := sent["resources"].(map[string]any); res["cpu"] != 1.0 || res["ram"] != 1024.0 || res["storage"] != 4.0 {
		t.Errorf("containers create resources = %v", sent["resources"])
	}
	if env, _ := sent["environmentVariables"].([]any); len(env) != 1 {
		t.Errorf("containers create environmentVariables = %v", sent["environmentVariables"])
	}
	for _, k := range []string{"projectId", "image", "environment"} {
		if _, ok := sent[k]; ok {
			t.Errorf("containers create sent %q", k)
		}
	}
	if _, err := client.Containers.Create(ctx, aqs.CreateContainerParams{ProjectID: "p1", Name: "x"}); err == nil {
		t.Error("containers create without image: want error")
	}

	reply = `{"success":true,"projectId":"p1"}`
	removed, err := client.Containers.Delete(ctx, "p1", "c1")
	expect("containers delete", "DELETE", "/api/v1/projects/p1/containers/c1/remove", err)
	if !removed.Data.Success {
		t.Error("containers delete: success false")
	}

	reply = `{"status":"running"}`
	restarted, err := client.Containers.Restart(ctx, "p1", "c1")
	expect("containers restart", "POST", "/api/v1/projects/p1/containers/c1/control", err)
	if body != `{"action":"restart"}` || restarted.Data.Status != "running" {
		t.Errorf("containers restart: body %s, status %q", body, restarted.Data.Status)
	}

	reply = `{"id":"p1","volumes":[{"id":"v1","name":"data","description":null,"sizeGb":"10","performanceMode":null,"hourlyCost":"0.0010","monthlyCost":"0.73","status":"available","readOnly":false,"createdAt":"2026-12-08T10:00:00.000Z","updatedAt":"2026-12-08T10:00:00.000Z"}]}`
	volumes, err := client.Volumes.List(ctx, "p1")
	expect("volumes list", "GET", "/api/v1/projects/p1", err)
	if len(volumes.Data) != 1 || volumes.Data[0].SizeGB != "10" {
		t.Errorf("volumes list = %+v", volumes.Data)
	}

	reply = `{"id":"v1","projectId":"p1","name":"data","sizeGb":"10","status":"creating","runtimeId":"r","createdAt":"2026-12-08T10:00:00.000Z"}`
	_, err = client.Volumes.Create(ctx, aqs.CreateVolumeParams{ProjectID: "p1", Name: "data", SizeGB: 10})
	expect("volumes create", "POST", "/api/v1/projects/p1/volumes/create", err)

	reply = `{"projectId":"p1","instances":[{"id":"g1","name":"gpu","status":"running","createdAt":"2026-12-08T10:00:00.000Z","updatedAt":"2026-12-08T10:00:00.000Z","lastSyncedAt":null}]}`
	gpus, err := client.Gpu.List(ctx, "p1")
	expect("gpu list", "GET", "/api/v1/projects/p1/gpu", err)
	if len(gpus.Data) != 1 || gpus.Data[0].ID != "g1" {
		t.Errorf("gpu list = %+v", gpus.Data)
	}

	reply = `[{"id":"o1","name":"Acme","slug":"acme","type":"company","role":"owner","createdAt":"2026-12-08T10:00:00.000Z","initialDepositConfirmed":true}]`
	org, err := client.Organizations.Get(ctx, "o1")
	expect("organizations get", "GET", "/api/v1/organizations", err)
	if org.Data.Name != "Acme" || org.Data.Role != "owner" {
		t.Errorf("organizations get = %+v", org.Data)
	}
	var apiErr *aqs.APIError
	if _, err := client.Organizations.Get(ctx, "nope"); !errors.As(err, &apiErr) || apiErr.StatusCode != 404 {
		t.Errorf("organizations get unknown: err = %v", err)
	}

	reply = `{"id":"o2","name":"New","slug":"new","type":"company","createdAt":"2026-12-08T10:00:00.000Z"}`
	_, err = client.Organizations.Create(ctx, "New")
	expect("organizations create", "POST", "/api/v1/organizations/create", err)

	reply = `{"organization":{"id":"o1","name":"Acme","slug":"acme"},"currentRole":"owner","canManage":true,"members":[{"userId":"u1","name":null,"email":"a@example.com","image":null,"role":"owner","joinedAt":"2026-12-08T10:00:00.000Z","isCurrentUser":true,"groups":[]}],"invitations":[]}`
	members, err := client.Organizations.ListMembers(ctx, "o1")
	expect("organizations members", "GET", "/api/v1/organizations/o1/team", err)
	if len(members.Data) != 1 || members.Data[0].ID != "u1" || !members.Data[0].IsCurrentUser {
		t.Errorf("organizations members = %+v", members.Data)
	}
}
