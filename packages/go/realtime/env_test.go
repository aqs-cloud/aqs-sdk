package realtime

import (
	"strings"
	"testing"
)

func envFunc(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestFromEnvCanonicalNames(t *testing.T) {
	keys, _ := vectorKeys(t)
	c, err := FromEnvFunc(envFunc(map[string]string{
		"AQS_REALTIME_URL":      "https://blue.rt.rw1.aqscloud.online",
		"AQS_REALTIME_APP_ID":   "1000001",
		"AQS_REALTIME_KEY":      "k3n9x2m4q8w1e7r5t6y0",
		"AQS_REALTIME_SECRET":   "s",
		"AQS_REALTIME_E2E_KEYS": keys,
	}))
	if err != nil || c.URL != "https://blue.rt.rw1.aqscloud.online" || c.AppID != "1000001" || c.EncryptionKeys != keys {
		t.Fatalf("%+v %v", c, err)
	}
}

func TestFromEnvPusherFallbacks(t *testing.T) {
	c, err := FromEnvFunc(envFunc(map[string]string{
		"PUSHER_HOST": "blue.rt.rw1.aqscloud.online", "PUSHER_PORT": "443", "PUSHER_SCHEME": "https",
		"PUSHER_APP_ID": "7", "PUSHER_APP_KEY": "pk", "PUSHER_APP_SECRET": "ps",
	}))
	if err != nil || c.URL != "https://blue.rt.rw1.aqscloud.online" || c.AppID != "7" || c.Key != "pk" || c.Secret != "ps" {
		t.Fatalf("%+v %v", c, err)
	}
	c, err = FromEnvFunc(envFunc(map[string]string{
		"PUSHER_HOST": "127.0.0.1", "PUSHER_PORT": "6001", "PUSHER_SCHEME": "http",
		"PUSHER_APP_ID": "7", "PUSHER_APP_KEY": "pk", "PUSHER_APP_SECRET": "ps",
	}))
	if err != nil || c.URL != "http://127.0.0.1:6001" {
		t.Fatalf("%+v %v", c, err)
	}
}

func TestFromEnvErrors(t *testing.T) {
	_, err := FromEnvFunc(envFunc(map[string]string{"AQS_REALTIME_URL": "https://x"}))
	if err == nil || !strings.Contains(err.Error(), "missing environment variables: AQS_REALTIME_APP_ID, AQS_REALTIME_KEY, AQS_REALTIME_SECRET") {
		t.Errorf("missing: %v", err)
	}
	_, err = FromEnvFunc(envFunc(map[string]string{
		"AQS_REALTIME_URL": "https://x", "AQS_REALTIME_APP_ID": "1", "AQS_REALTIME_KEY": "k",
		"AQS_REALTIME_SECRET": "s", "AQS_REALTIME_E2E_KEYS": "k1:AAAA",
	}))
	if err == nil || !strings.Contains(err.Error(), "32 bytes") {
		t.Errorf("bad keys: %v", err)
	}
	t.Setenv("AQS_REALTIME_URL", "https://env.rt.rw1.aqscloud.online")
	t.Setenv("AQS_REALTIME_APP_ID", "42")
	t.Setenv("AQS_REALTIME_KEY", "kk")
	t.Setenv("AQS_REALTIME_SECRET", "ss")
	if c, err := FromEnv(); err != nil || c.AppID != "42" {
		t.Errorf("FromEnv: %+v %v", c, err)
	}
}
