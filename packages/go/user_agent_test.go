package aqs_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/aqs-cloud/aqs-sdk/packages/go"
)

func TestRequestSendsUserAgent(t *testing.T) {
	var got string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get("User-Agent")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"data":{}}`))
	}))
	defer server.Close()

	client := aqs.NewClient(aqs.WithToken("t"), aqs.WithBaseURL(server.URL))
	if _, err := aqs.Request[map[string]any](context.Background(), client, http.MethodGet, "/api/v1/projects", nil); err != nil {
		t.Fatalf("request failed: %v", err)
	}
	want := "aqs-sdk-go/" + aqs.Version
	if got != want || aqs.UserAgent != want {
		t.Fatalf("User-Agent = %q, want %q", got, want)
	}
}
