package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rcarmo/memento/internal/access"
)

func sessionFixture(t *testing.T) (*BrowserSessions, *time.Time) {
	t.Helper()
	identity, err := NewIdentity([]BearerPrincipal{{Token: "session-token", Principal: access.Principal{Name: "human", Roles: []string{"admin"}}}}, access.AuthorizationConfig{}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	sessions := NewBrowserSessions(identity, BrowserSessionOptions{TTL: time.Hour, IdleTimeout: 15 * time.Minute, MaxSessions: 2})
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	sessions.now = func() time.Time { return now }
	sessions.random = bytes.NewReader(bytes.Repeat([]byte{9}, 128))
	return sessions, &now
}

func sessionHeaders() map[string]string {
	return map[string]string{"host": "memento.lan:18081", "origin": "http://memento.lan:18081", "content-type": "application/json"}
}

func sessionCookieHeader(t *testing.T, sessions *BrowserSessions, body string, peer string) (string, string) {
	t.Helper()
	response, err := sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), []byte(body), peer)
	if err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	for _, header := range response.Headers {
		if header[0] == "Set-Cookie" {
			return strings.SplitN(header[1], ";", 2)[0], header[1]
		}
	}
	t.Fatal("missing cookie")
	return "", ""
}

func TestBrowserSessionLifecycle(t *testing.T) {
	sessions, now := sessionFixture(t)
	cookie, setCookie := sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.10")
	for _, expected := range []string{"HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=3600"} {
		if !strings.Contains(setCookie, expected) {
			t.Fatal(setCookie, expected)
		}
	}
	headers := sessionHeaders()
	headers["cookie"] = cookie
	principal, err := sessions.Authenticate(t.Context(), headers)
	if err != nil || principal == nil || principal.Name != "human" {
		t.Fatal(principal, err)
	}
	response, err := sessions.Handle(t.Context(), "GET", "/auth/session", headers, nil, "192.168.1.10")
	if err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	response, err = sessions.Handle(t.Context(), "DELETE", "/auth/session", headers, nil, "192.168.1.10")
	if err != nil || response == nil || response.Status != 204 {
		t.Fatal(response, err)
	}
	response, err = sessions.Handle(t.Context(), "GET", "/auth/session", headers, nil, "192.168.1.10")
	if err != nil || response == nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	*now = now.Add(time.Minute)
}

func TestBrowserSessionExpiryFailuresAndProxy(t *testing.T) {
	sessions, now := sessionFixture(t)
	cookie, _ := sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.10")
	headers := sessionHeaders()
	headers["cookie"] = cookie
	*now = now.Add(16 * time.Minute)
	response, err := sessions.Handle(t.Context(), "GET", "/auth/session", headers, nil, "192.168.1.10")
	if err != nil || response == nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	if response, err = sessions.Handle(t.Context(), "POST", "/auth/session", map[string]string{"host": "memento.lan", "origin": "https://evil", "content-type": "application/json"}, []byte(`{}`), "192.168.1.10"); err != nil || response.Status != 403 {
		t.Fatal(response, err)
	}
	if response, err = sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), []byte(`{"credential":"wrong"}`), "192.168.1.10"); err != nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	options := sessions.options
	options.ProxyHeader = "x-proxy-authorization"
	options.TrustedProxy = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}
	sessions.options = options
	proxy := sessionHeaders()
	proxy[options.ProxyHeader] = "Bearer session-token"
	response, err = sessions.Handle(t.Context(), "POST", "/auth/session", proxy, []byte(`{}`), "10.2.3.4")
	if err != nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	response, err = sessions.Handle(t.Context(), "POST", "/auth/session", proxy, []byte(`{}`), "192.168.1.5")
	if err != nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	proxy[options.ProxyHeader] = "Basic session-token"
	response, err = sessions.Handle(t.Context(), "POST", "/auth/session", proxy, []byte(`{}`), "10.2.3.4")
	if err != nil || response.Status != 400 {
		t.Fatal(response, err)
	}
}

func TestBrowserSessionOptionsAndCapacity(t *testing.T) {
	values := map[string]string{}
	lookup := func(key string) (string, bool) { value, ok := values[key]; return value, ok }
	options, err := BrowserSessionOptionsFromEnv(lookup)
	if err != nil || options.TTL != 12*time.Hour || options.SecureCookie {
		t.Fatal(options, err)
	}
	values["MEMENTO_BROWSER_SESSION_TTL"] = "30m"
	values["MEMENTO_BROWSER_SESSION_IDLE"] = "5m"
	values["MEMENTO_BROWSER_SESSION_SECURE"] = "1"
	values["MEMENTO_PROXY_AUTH_HEADER"] = "X-Forwarded-Authorization"
	values["MEMENTO_TRUSTED_PROXY_CIDRS"] = "10.0.0.0/8,192.168.1.4"
	options, err = BrowserSessionOptionsFromEnv(lookup)
	if err != nil || options.TTL != 30*time.Minute || options.IdleTimeout != 5*time.Minute || !options.SecureCookie || options.ProxyHeader != "x-forwarded-authorization" || len(options.TrustedProxy) != 2 {
		t.Fatal(options, err)
	}
	for _, invalid := range []map[string]string{
		{"MEMENTO_PROXY_AUTH_HEADER": "X-Proxy"},
		{"MEMENTO_TRUSTED_PROXY_CIDRS": "10.0.0.0/8"},
		{"MEMENTO_PROXY_AUTH_HEADER": "Authorization", "MEMENTO_TRUSTED_PROXY_CIDRS": "10.0.0.0/8"},
		{"MEMENTO_PROXY_AUTH_HEADER": "Bad Header", "MEMENTO_TRUSTED_PROXY_CIDRS": "10.0.0.0/8"},
		{"MEMENTO_PROXY_AUTH_HEADER": "X-Proxy", "MEMENTO_TRUSTED_PROXY_CIDRS": "bad"},
		{"MEMENTO_BROWSER_SESSION_TTL": "never"},
		{"MEMENTO_BROWSER_SESSION_IDLE": "0s"},
		{"MEMENTO_BROWSER_SESSION_SECURE": "maybe"},
	} {
		lookup := func(key string) (string, bool) { value, ok := invalid[key]; return value, ok }
		if _, err := BrowserSessionOptionsFromEnv(lookup); err == nil {
			t.Fatal("accepted", invalid)
		}
	}
	sessions, _ := sessionFixture(t)
	sessions.options.MaxSessions = 1
	sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.10")
	response, err := sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), []byte(`{"credential":"session-token"}`), "192.168.1.10")
	if response != nil || err == nil {
		t.Fatal(response, err)
	}
	if response, err := sessions.Handle(t.Context(), "GET", "/auth/other", nil, nil, ""); response != nil || err != nil {
		t.Fatal(response, err)
	}
}

func TestBrowserSessionManagedRotation(t *testing.T) {
	_, store, adminToken, _ := adminFixture(t)
	adminPrincipal, err := store.Authenticate(t.Context(), adminToken)
	if err != nil || adminPrincipal == nil {
		t.Fatal(adminPrincipal, err)
	}
	admin := adminPrincipal.Name
	if p, err := store.AuthenticateSession(t.Context(), "human-admin", ""); err != nil || p != nil {
		t.Fatal(p, err)
	}
	_, token, err := store.Create(t.Context(), admin, "session-human", []string{"admin"}, []string{"/"}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := NewIdentity(nil, access.AuthorizationConfig{}, store, nil)
	if err != nil {
		t.Fatal(err)
	}
	sessions := NewBrowserSessions(identity, BrowserSessionOptions{})
	cookie, _ := sessionCookieHeader(t, sessions, `{"credential":"`+token+`"}`, "192.168.1.10")
	headers := sessionHeaders()
	headers["cookie"] = cookie
	if _, err = store.Rotate(t.Context(), admin, "session-human", nil); err != nil {
		t.Fatal(err)
	}
	principal, err := sessions.Authenticate(t.Context(), headers)
	if err != nil || principal != nil {
		t.Fatal(principal, err)
	}
}

type failedSessionManaged struct{}

func (failedSessionManaged) Authenticate(context.Context, string) (*access.Principal, error) {
	return &access.Principal{Name: "failed", Roles: []string{"reader"}}, nil
}
func (failedSessionManaged) Policy(context.Context, string) (*access.NamespacePolicy, error) {
	return nil, nil
}
func (failedSessionManaged) SessionFingerprint(string) string { return "fingerprint" }
func (failedSessionManaged) AuthenticateSession(context.Context, string, string) (*access.Principal, error) {
	return nil, errors.New("session database unavailable")
}

func TestBrowserSessionAuthenticationFailure(t *testing.T) {
	identity, err := NewIdentity(nil, access.AuthorizationConfig{}, failedSessionManaged{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	sessions := NewBrowserSessions(identity, BrowserSessionOptions{})
	cookie, _ := sessionCookieHeader(t, sessions, `{"credential":"x"}`, "192.168.1.10")
	response, err := sessions.Handle(t.Context(), "GET", "/auth/session", map[string]string{"cookie": cookie}, nil, "192.168.1.10")
	if response != nil || err == nil {
		t.Fatal(response, err)
	}
}

type sessionErrorReader struct{}

func (sessionErrorReader) Read([]byte) (int, error) { return 0, errors.New("entropy") }

func TestBrowserSessionConstructorAndRequestFailures(t *testing.T) {
	sessions, _ := sessionFixture(t)
	sessions.random = sessionErrorReader{}
	if response, err := sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), []byte(`{"credential":"session-token"}`), "192.168.1.10"); response != nil || err == nil {
		t.Fatal(response, err)
	}
	if _, ok := sessionKey("bad"); ok {
		t.Fatal("accepted malformed session")
	}
	for _, body := range []string{`{`, `{"unknown":true}`} {
		response, err := sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), []byte(body), "192.168.1.10")
		if err != nil || response.Status != 400 {
			t.Fatal(response, err)
		}
	}
}

func TestBrowserSessionFingerprintAndCookieBranches(t *testing.T) {
	sessions, now := sessionFixture(t)
	cookie, setCookie := sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.10")
	if sessions.fingerprint(map[string]string{"cookie": "broken"}, "human") != "" {
		t.Fatal("malformed cookie authenticated")
	}
	headers := map[string]string{"cookie": cookie}
	if fingerprint := sessions.fingerprint(headers, "human"); fingerprint == "" {
		t.Fatal("valid fingerprint missing")
	}
	if sessions.fingerprint(headers, "other") != "" {
		t.Fatal("principal mismatch authenticated")
	}
	*now = now.Add(16 * time.Minute)
	if sessions.fingerprint(headers, "human") != "" {
		t.Fatal("expired fingerprint authenticated")
	}
	sessions.options.SecureCookie = true
	if !strings.Contains(sessions.cookie("secure", 10), "Secure") {
		t.Fatal("secure cookie flag missing")
	}
	if strings.Contains(setCookie, "session-token") || strings.Contains(cookie, "session-token") {
		t.Fatal("bearer leaked into cookie")
	}
	if sessions.trustedProxy("not-an-ip") {
		t.Fatal("invalid peer trusted")
	}
	if sessions.trustedProxy("10.0.0.1") {
		t.Fatal("unconfigured proxy trusted")
	}
	for _, headers := range []map[string]string{{}, {"origin": "not a url"}, {"origin": "https://other", "host": "memento.lan"}} {
		if sessions.sameOrigin(headers) {
			t.Fatal("cross-origin request accepted", headers)
		}
	}
}

func TestBrowserSessionHandlerBranches(t *testing.T) {
	sessions, now := sessionFixture(t)
	if response, err := sessions.Handle(t.Context(), "PUT", "/auth/session", sessionHeaders(), nil, "192.168.1.1"); err != nil || response == nil || response.Status != 405 {
		t.Fatal(response, err)
	}
	if response, err := sessions.Handle(t.Context(), "POST", "/auth/session", map[string]string{"host": "memento.lan", "origin": "http://memento.lan"}, nil, "192.168.1.1"); err != nil || response == nil || response.Status != 415 {
		t.Fatal(response, err)
	}
	if response, err := sessions.Handle(t.Context(), "GET", "/auth/session", sessionHeaders(), nil, "192.168.1.1"); err != nil || response == nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	bad := sessionHeaders()
	bad["authorization"] = "Basic session-token"
	if response, err := sessions.Handle(t.Context(), "POST", "/auth/session", bad, []byte(`{}`), "192.168.1.1"); err != nil || response == nil || response.Status != 400 {
		t.Fatal(response, err)
	}
	good := sessionHeaders()
	good["authorization"] = "Bearer session-token"
	if response, err := sessions.Handle(t.Context(), "POST", "/auth/session", good, []byte(`{}`), "192.168.1.1"); err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	// An expired item is purged before capacity is checked for the next issue.
	cookie, _ := sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.10")
	_ = cookie
	*now = now.Add(16 * time.Minute)
	sessions.options.MaxSessions = 1
	if response, err := sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), []byte(`{"credential":"session-token"}`), "192.168.1.10"); err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
}

func TestIdentityStaticSessionBranches(t *testing.T) {
	identity, err := NewIdentity([]BearerPrincipal{{Token: "static", Principal: access.Principal{Name: "static", Roles: []string{"reader"}}}}, access.AuthorizationConfig{}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	principal, fingerprint, err := identity.SessionCredential(t.Context(), "static")
	if err != nil || principal == nil || fingerprint == "" {
		t.Fatal(principal, fingerprint, err)
	}
	if principal, err = identity.AuthenticateSession(t.Context(), "static", fingerprint); err != nil || principal == nil {
		t.Fatal(principal, err)
	}
	if principal, err = identity.AuthenticateSession(t.Context(), "static", "wrong"); err != nil || principal != nil {
		t.Fatal(principal, err)
	}
	if principal, err = identity.AuthenticateSession(t.Context(), "other", fingerprint); err != nil || principal != nil {
		t.Fatal(principal, err)
	}
	if principal, fingerprint, err = identity.SessionCredential(t.Context(), "wrong"); err != nil || principal != nil || fingerprint != "" {
		t.Fatal(principal, fingerprint, err)
	}
}

func TestAdminHTTPUsesBrowserSessionFingerprint(t *testing.T) {
	ctx, store, token, handler := adminFixture(t)
	identity, err := NewIdentity(nil, access.AuthorizationConfig{}, store, nil)
	if err != nil {
		t.Fatal(err)
	}
	sessions := NewBrowserSessions(identity, BrowserSessionOptions{})
	handler.Sessions = sessions
	cookie, _ := sessionCookieHeader(t, sessions, `{"credential":"`+token+`"}`, "192.168.1.10")
	headers := sessionHeaders()
	headers["cookie"] = cookie
	response, _, err := adminCall(t, handler, "GET", "/admin/api/principals", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if response.Status != 401 {
		t.Fatal(response)
	}
	response, err = handler.Handle(ctx, "GET", "/admin/api/principals", headers, nil, "192.168.1.10")
	if err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	directoryResponse, err := handler.Handle(ctx, "GET", "/admin/api/namespaces", headers, nil, "192.168.1.10")
	if err != nil || directoryResponse.Status != 200 {
		t.Fatal(directoryResponse, err)
	}
	var directory access.Directory
	if err = json.Unmarshal(directoryResponse.Body, &directory); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(access.DirectoryEdit{Version: directory.Version, Action: "create", NewPrefix: "/session-created/"})
	response, err = handler.Handle(ctx, "POST", "/admin/api/namespaces", headers, body, "192.168.1.10")
	if err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	for _, origin := range []string{"", "http://wrong.lan"} {
		headers["origin"] = origin
		response, err = handler.Handle(ctx, "POST", "/admin/api/namespaces", headers, body, "192.168.1.10")
		if err != nil || response.Status != 403 {
			t.Fatal(response, err)
		}
	}
	headers["authorization"] = "Basic invalid"
	if response, err = handler.Handle(ctx, "GET", "/admin/api/principals", headers, nil, "192.168.1.10"); err != nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	missing := sessionHeaders()
	missing["cookie"] = "memento_session=broken"
	response, err = handler.Handle(ctx, "POST", "/admin/api/namespaces", missing, body, "192.168.1.10")
	if err != nil || response.Status != 401 {
		t.Fatal(response, err)
	}
	noSession := handler
	noSession.Sessions = nil
	response, err = noSession.Handle(ctx, "POST", "/admin/api/namespaces", missing, body, "192.168.1.10")
	if err != nil || response.Status != 401 {
		t.Fatal(response, err)
	}
}

func TestRuntimeBrowserSessionRoutingAndOptions(t *testing.T) {
	t.Setenv("MEMENTO_BROWSER_SESSION_TTL", "later")
	var config RuntimeConfig
	config.Repository.RootPath = filepath.Join(t.TempDir(), "runtime")
	if _, _, err := BuildModelsOffRuntime(t.Context(), config, ModelsOffRuntimeOptions{Surface: "compact"}); err == nil || !strings.Contains(err.Error(), "MEMENTO_BROWSER_SESSION_TTL") {
		t.Fatal("accepted invalid browser session duration")
	}
	t.Setenv("MEMENTO_BROWSER_SESSION_TTL", "1h")
	config.Authorization = access.AuthorizationConfig{Principals: map[string]access.NamespacePolicy{"browser": {Roles: []string{"reader"}, ReadPrefixes: []string{"/skills/"}}}}
	runtime, _, err := BuildModelsOffRuntime(t.Context(), config, ModelsOffRuntimeOptions{Surface: "compact", Tokens: []BearerPrincipal{{Token: "browser-token", Principal: access.Principal{Name: "browser", Roles: []string{"reader"}}}}})
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close(t.Context())
	headers := sessionHeaders()
	headers["authorization"] = "Bearer browser-token"
	response, err := runtime.HTTPHooks.Route(t.Context(), "POST", "/auth/session", headers, []byte(`{}`), "192.168.1.1")
	if err != nil || response == nil || response.Status != 200 {
		t.Fatal(response, err)
	}
	for _, h := range response.Headers {
		if h[0] == "Set-Cookie" {
			headers["cookie"] = strings.SplitN(h[1], ";", 2)[0]
		}
	}
	delete(headers, "authorization")
	for _, tc := range []struct {
		origin string
		want   int
	}{{"http://outside.lan", 401}, {"http://memento.lan:18081", 200}} {
		headers["origin"] = tc.origin
		r, e := runtime.HTTPHooks.Route(t.Context(), "POST", "/editor/api/files", headers, []byte(`{}`), "192.168.1.1")
		if e != nil || r.Status != tc.want {
			t.Fatal(tc, r, e)
		}
	}
}

func TestBrowserSessionReplacement(t *testing.T) {
	sessions, _ := sessionFixture(t)
	sessions.random = bytes.NewReader(append(bytes.Repeat([]byte{9}, 32), bytes.Repeat([]byte{10}, 32)...))
	headers := sessionHeaders()
	headers["cookie"], _ = sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.1")
	post := func(token string, want int) {
		t.Helper()
		r, e := sessions.Handle(t.Context(), "POST", "/auth/session", headers, []byte(`{"credential":"`+token+`"}`), "192.168.1.1")
		if e != nil || r.Status != want {
			t.Fatal(r, e)
		}
	}
	post("invalid", 401)
	if p, e := sessions.Authenticate(t.Context(), headers); e != nil || p == nil {
		t.Fatal(p, e)
	}
	post("session-token", 200)
	if p, e := sessions.Authenticate(t.Context(), headers); e != nil || p != nil {
		t.Fatal(p, e)
	}
}

func TestBrowserSessionLimits(t *testing.T) {
	sessions, now := sessionFixture(t)
	if response, err := sessions.Handle(t.Context(), "POST", "/auth/session", sessionHeaders(), bytes.Repeat([]byte{' '}, 8193), "192.168.1.1"); err != nil || response.Status != 413 {
		t.Fatal(response, err)
	}
	cookie, _ := sessionCookieHeader(t, sessions, `{"credential":"session-token"}`, "192.168.1.1")
	headers := sessionHeaders()
	headers["cookie"] = cookie
	*now = now.Add(10 * time.Minute)
	if r, e := sessions.Handle(t.Context(), "GET", "/auth/session", headers, nil, "192.168.1.1"); e != nil || r.Status != 200 {
		t.Fatal(r, e)
	}
	*now = now.Add(5 * time.Minute)
	if r, e := sessions.Handle(t.Context(), "GET", "/auth/session", headers, nil, "192.168.1.1"); e != nil || r.Status != 401 {
		t.Fatal("status must not keep an idle session alive", r, e)
	}
}
