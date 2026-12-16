package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/umcp"
)

func TestAdminLANSetup(t *testing.T) {
	ctx, store, admin, h := adminFixture(t)
	call := func(method string, headers map[string]string, body []byte, peer string, want int) map[string]any {
		t.Helper()
		r, err := h.Handle(ctx, method, humanSetupRoute, headers, body, peer)
		if err != nil || r == nil || r.Status != want || r.Headers[0][1] != "no-store" {
			t.Fatalf("setup %s: expected %d, got %v", method, want, err)
		}
		var result map[string]any
		if len(r.Body) > 0 && json.Unmarshal(r.Body, &result) != nil {
			t.Fatal("invalid response")
		}
		return result
	}
	same := map[string]string{"host": "192.168.1.250:8080", "origin": "http://192.168.1.250:8080"}
	call("GET", nil, nil, "127.0.0.1", 404)
	call("POST", same, nil, "192.168.1.20", 404)
	h.HumanSetup = store
	for _, peer := range []string{"", "203.0.113.1", "fe80::1"} {
		call("GET", nil, nil, peer, 404)
		call("POST", map[string]string{"host": same["host"], "origin": same["origin"], "x-forwarded-for": "192.168.1.20"}, nil, peer, 404)
	}
	for _, peer := range []string{"127.0.0.1", "192.168.1.20", "::ffff:10.0.0.1", "fd00::1", "::1"} {
		if data := call("GET", nil, nil, peer, 200); len(data) != 1 || data["available"] != true {
			t.Fatal("unexpected setup status")
		}
	}
	call("PUT", same, nil, "127.0.0.1", 404)
	call("POST", nil, nil, "127.0.0.1", 403)
	call("POST", map[string]string{"host": same["host"], "origin": "http://other.lan:8080"}, nil, "127.0.0.1", 403)
	call("POST", same, []byte(`{"roles":["admin"]}`), "127.0.0.1", 400)
	reply := call("POST", same, nil, "192.168.1.20", 201)
	credential, ok := reply["credential"].(string)
	if !ok || credential == "" {
		t.Fatal("no token issued")
	}
	if p, err := store.Authenticate(ctx, credential); err != nil || p == nil || p.Name != access.HumanAdmin {
		t.Fatal("unusable credential", err)
	}
	if p, err := store.Authenticate(ctx, admin); err != nil || p == nil || p.Name != "root" {
		t.Fatal("existing admin changed", err)
	}
	if data := call("GET", nil, nil, "127.0.0.1", 200); data["available"] != false {
		t.Fatal("setup did not close")
	}
	call("POST", same, nil, "127.0.0.1", 409)
	h.HumanSetup = setupFailure{}
	for _, method := range []string{"GET", "POST"} {
		if r, err := h.Handle(ctx, method, humanSetupRoute, same, nil, "127.0.0.1"); r != nil || !errors.Is(err, errSetupTest) {
			t.Fatal("setup storage failure hidden")
		}
	}
}

var errSetupTest = errors.New("offline")

type setupFailure struct{}

func (setupFailure) HumanSetupAvailable(context.Context) (bool, error) { return false, errSetupTest }
func (setupFailure) SetupHumanAdmin(context.Context) (string, error)   { return "", errSetupTest }

func TestLANSetupOrigin(t *testing.T) {
	for _, c := range []struct {
		host, origin string
		want         bool
	}{
		{"localhost:8000", "http://localhost:8000", true},
		{"[fd00::1]:8000", "https://[fd00::1]:8000", true},
		{"nas.local", "https://nas.local", true},
		{"nas.local", "http://nas.local", false},
		{"unknown.example", "http://unknown.example", false},
		{"localhost:bad", "http://localhost:bad", false},
		{"", "", false},
	} {
		if got := setupOriginAllowed(c.host, c.origin, []string{"https://nas.local"}); got != c.want {
			t.Fatal(c, got)
		}
	}
}

func TestRuntimeLANSetup(t *testing.T) {
	t.Setenv("MEMENTO_ADMIN_MASTER_KEY", "synthetic-test-master")
	for _, opt := range []struct {
		value string
		want  int
	}{{"", 404}, {"true", 404}, {"1", 200}} {
		t.Setenv("MEMENTO_LAN_SETUP", opt.value)
		var config RuntimeConfig
		config.Repository.RootPath = t.TempDir()
		rt, s, err := BuildModelsOffRuntime(t.Context(), config, ModelsOffRuntimeOptions{Surface: "compact", Limits: endpointLimits()})
		if err != nil {
			t.Fatal(err)
		}
		http, err := umcp.NewStreamableHTTP(s, umcp.DefaultHTTPOptions(), rt.HTTPHooks)
		if err != nil {
			t.Fatal(err)
		}
		get := httptest.NewRequest("GET", "http://localhost"+humanSetupRoute, nil)
		get.RemoteAddr = "127.0.0.1:12345"
		r := httptest.NewRecorder()
		http.ServeHTTP(r, get)
		if r.Code != opt.want {
			t.Fatal(opt.value, r.Code)
		}
		req := httptest.NewRequest("POST", "http://localhost"+humanSetupRoute, nil)
		req.Header.Set("Origin", "https://other.invalid")
		rec := httptest.NewRecorder()
		http.ServeHTTP(rec, req)
		if rec.Code != 403 {
			t.Fatal("cross-origin POST reached setup", rec.Code)
		}
		http.Close()
		if err := rt.Close(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
}
