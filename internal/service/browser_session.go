package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/umcp"
)

const browserSessionCookie = "memento_session"

type BrowserSessionOptions struct {
	TTL          time.Duration
	IdleTimeout  time.Duration
	SecureCookie bool
	MaxSessions  int
	ProxyHeader  string
	TrustedProxy []netip.Prefix
}

type browserSession struct {
	principal   string
	fingerprint string
	createdAt   time.Time
	lastSeen    time.Time
}

type BrowserSessions struct {
	identity *Identity
	random   io.Reader
	now      func() time.Time
	options  BrowserSessionOptions
	mu       sync.Mutex
	items    map[[sha256.Size]byte]browserSession
}

func DefaultBrowserSessionOptions() BrowserSessionOptions {
	return BrowserSessionOptions{TTL: 12 * time.Hour, IdleTimeout: 2 * time.Hour, MaxSessions: 4096}
}

func NewBrowserSessions(identity *Identity, options BrowserSessionOptions) *BrowserSessions {
	defaults := DefaultBrowserSessionOptions()
	if options.TTL <= 0 {
		options.TTL = defaults.TTL
	}
	if options.IdleTimeout <= 0 {
		options.IdleTimeout = defaults.IdleTimeout
	}
	if options.MaxSessions <= 0 {
		options.MaxSessions = defaults.MaxSessions
	}
	return &BrowserSessions{identity: identity, random: rand.Reader, now: time.Now, options: options, items: map[[sha256.Size]byte]browserSession{}}
}

func validProxyHeader(name string) bool {
	if name == "" || strings.EqualFold(name, "Authorization") {
		return false
	}
	for _, char := range name {
		if !((char >= '0' && char <= '9') || (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || strings.ContainsRune("!#$%&'*+-.^_`|~", char)) {
			return false
		}
	}
	return true
}

func sessionDuration(lookup func(string) (string, bool), key string, fallback time.Duration) (time.Duration, error) {
	raw, ok := lookup(key)
	if !ok || strings.TrimSpace(raw) == "" {
		return fallback, nil
	}
	value, err := time.ParseDuration(strings.TrimSpace(raw))
	if err != nil || value < time.Second {
		return 0, fmt.Errorf("%s must be a Go duration of at least one second", key)
	}
	return value, nil
}

func BrowserSessionOptionsFromEnv(lookup func(string) (string, bool)) (BrowserSessionOptions, error) {
	options := DefaultBrowserSessionOptions()
	var err error
	if options.TTL, err = sessionDuration(lookup, "MEMENTO_BROWSER_SESSION_TTL", options.TTL); err != nil {
		return options, err
	}
	if options.IdleTimeout, err = sessionDuration(lookup, "MEMENTO_BROWSER_SESSION_IDLE", options.IdleTimeout); err != nil {
		return options, err
	}
	if raw, _ := lookup("MEMENTO_BROWSER_SESSION_SECURE"); raw != "" {
		switch strings.TrimSpace(raw) {
		case "0", "false":
		case "1", "true":
			options.SecureCookie = true
		default:
			return options, errors.New("MEMENTO_BROWSER_SESSION_SECURE must be 0 or 1")
		}
	}
	header, _ := lookup("MEMENTO_PROXY_AUTH_HEADER")
	trusted, _ := lookup("MEMENTO_TRUSTED_PROXY_CIDRS")
	header, trusted = strings.TrimSpace(header), strings.TrimSpace(trusted)
	if (header == "") != (trusted == "") {
		return options, errors.New("MEMENTO_PROXY_AUTH_HEADER and MEMENTO_TRUSTED_PROXY_CIDRS must be configured together")
	}
	if header != "" {
		if !validProxyHeader(header) {
			return options, errors.New("MEMENTO_PROXY_AUTH_HEADER must be a valid non-Authorization header")
		}
		options.ProxyHeader = strings.ToLower(header)
		for _, raw := range strings.Split(trusted, ",") {
			prefix, parseErr := netip.ParsePrefix(strings.TrimSpace(raw))
			if parseErr != nil {
				address, addressErr := netip.ParseAddr(strings.TrimSpace(raw))
				if addressErr != nil {
					return options, fmt.Errorf("invalid MEMENTO_TRUSTED_PROXY_CIDRS entry %q", raw)
				}
				bits := 128
				if address.Is4() {
					bits = 32
				}
				prefix = netip.PrefixFrom(address, bits)
			}
			options.TrustedProxy = append(options.TrustedProxy, prefix.Masked())
		}
	}
	return options, nil
}

func sessionCookie(headers map[string]string) string {
	for _, item := range strings.Split(headers["cookie"], ";") {
		name, value, ok := strings.Cut(strings.TrimSpace(item), "=")
		if ok && name == browserSessionCookie {
			return value
		}
	}
	return ""
}

func sessionKey(raw string) ([sha256.Size]byte, bool) {
	var key [sha256.Size]byte
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil || len(decoded) != sha256.Size {
		return key, false
	}
	return sha256.Sum256(decoded), true
}

func (s *BrowserSessions) valid(record browserSession, now time.Time) bool {
	return now.Before(record.createdAt.Add(s.options.TTL)) && now.Before(record.lastSeen.Add(s.options.IdleTimeout))
}

func (s *BrowserSessions) remove(key [sha256.Size]byte) {
	s.mu.Lock()
	delete(s.items, key)
	s.mu.Unlock()
}

func (s *BrowserSessions) principal(ctx context.Context, headers map[string]string, touch bool) (*access.Principal, string, error) {
	cookie := sessionCookie(headers)
	key, ok := sessionKey(cookie)
	if !ok {
		return nil, "", nil
	}
	now := s.now()
	s.mu.Lock()
	record, exists := s.items[key]
	if !exists || !s.valid(record, now) {
		delete(s.items, key)
		s.mu.Unlock()
		return nil, "", nil
	}
	if touch {
		record.lastSeen = now
		s.items[key] = record
	}
	s.mu.Unlock()
	principal, err := s.identity.AuthenticateSession(ctx, record.principal, record.fingerprint)
	if err != nil || principal == nil {
		s.remove(key)
		return nil, "", err
	}
	return principal, cookie, nil
}

func (s *BrowserSessions) Authenticate(ctx context.Context, headers map[string]string) (*access.Principal, error) {
	principal, _, err := s.principal(ctx, headers, true)
	return principal, err
}

func (s *BrowserSessions) fingerprint(headers map[string]string, principal string) string {
	key, ok := sessionKey(sessionCookie(headers))
	if !ok {
		return ""
	}
	s.mu.Lock()
	record, exists := s.items[key]
	s.mu.Unlock()
	if !exists || record.principal != principal || !s.valid(record, s.now()) {
		return ""
	}
	return record.fingerprint
}

func (s *BrowserSessions) issue(ctx context.Context, token string) (*access.Principal, string, error) {
	principal, fingerprint, err := s.identity.SessionCredential(ctx, token)
	if err != nil || principal == nil {
		return principal, "", err
	}
	raw := make([]byte, sha256.Size)
	if _, err = io.ReadFull(s.random, raw); err != nil {
		return nil, "", err
	}
	key := sha256.Sum256(raw)
	now := s.now()
	s.mu.Lock()
	for stored, item := range s.items {
		if !s.valid(item, now) {
			delete(s.items, stored)
		}
	}
	if len(s.items) >= s.options.MaxSessions {
		s.mu.Unlock()
		return nil, "", errors.New("browser session capacity reached")
	}
	s.items[key] = browserSession{principal: principal.Name, fingerprint: fingerprint, createdAt: now, lastSeen: now}
	s.mu.Unlock()
	return principal, base64.RawURLEncoding.EncodeToString(raw), nil
}

func (s *BrowserSessions) cookie(value string, seconds int) string {
	parts := []string{browserSessionCookie + "=" + value, "Path=/", "HttpOnly", "SameSite=Strict", fmt.Sprintf("Max-Age=%d", seconds)}
	if s.options.SecureCookie {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

func (s *BrowserSessions) trustedProxy(peer string) bool {
	address, err := netip.ParseAddr(peer)
	if err != nil {
		return false
	}
	address = address.Unmap()
	for _, prefix := range s.options.TrustedProxy {
		if prefix.Contains(address) {
			return true
		}
	}
	return false
}

func (s *BrowserSessions) sameOrigin(headers map[string]string) bool {
	origin, host := headers["origin"], headers["host"]
	site := headers["sec-fetch-site"]
	return host != "" && (site == "" || site == "same-origin") &&
		(origin == "https://"+host || (!s.options.SecureCookie && origin == "http://"+host))
}

func (s *BrowserSessions) loginToken(headers map[string]string, body []byte, peer string) (string, error) {
	var payload struct {
		Credential string `json:"credential"`
	}
	if len(body) != 0 {
		decoder := json.NewDecoder(strings.NewReader(string(body)))
		decoder.DisallowUnknownFields()
		if !utf8.Valid(body) || decoder.Decode(&payload) != nil || decoder.Decode(new(any)) != io.EOF {
			return "", errors.New("invalid session request")
		}
	}
	if payload.Credential != "" {
		return payload.Credential, nil
	}
	if s.options.ProxyHeader != "" && s.trustedProxy(peer) {
		if value := headers[s.options.ProxyHeader]; value != "" {
			token, ok := bearerToken(value)
			if !ok {
				return "", errors.New("proxy authentication header must use the Bearer scheme")
			}
			return token, nil
		}
	}
	if authorization := headers["authorization"]; authorization != "" {
		token, ok := bearerToken(authorization)
		if !ok {
			return "", errors.New("authorization header must use the Bearer scheme")
		}
		return token, nil
	}
	return payload.Credential, nil
}

func sessionJSON(principal *access.Principal) *umcp.HTTPResponse {
	body, _ := json.Marshal(map[string]any{
		"principal": map[string]any{"name": principal.Name, "roles": principal.Roles},
	})
	mime := "application/json; charset=utf-8"
	return &umcp.HTTPResponse{Status: 200, Body: body, ContentType: &mime, Headers: [][2]string{{"Cache-Control", "no-store"}, {"X-Content-Type-Options", "nosniff"}}}
}

// Handle owns browser session lifecycle. Existing bearer and MCP routes remain unchanged.
func (s *BrowserSessions) Handle(ctx context.Context, method, path string, headers map[string]string, body []byte, peer string) (*umcp.HTTPResponse, error) {
	if path != "/auth/session" {
		return nil, nil
	}
	if method != http.MethodGet && method != http.MethodPost && method != http.MethodDelete {
		return adminError("Session method not allowed.", http.StatusMethodNotAllowed)
	}
	if method != http.MethodGet && !s.sameOrigin(headers) {
		return adminError("Open Memento directly to manage the browser session.", http.StatusForbidden)
	}
	if method == http.MethodDelete {
		if key, ok := sessionKey(sessionCookie(headers)); ok {
			s.remove(key)
		}
		return &umcp.HTTPResponse{Status: http.StatusNoContent, Headers: [][2]string{{"Cache-Control", "no-store"}, {"Set-Cookie", s.cookie("", 0)}}}, nil
	}
	if method == http.MethodGet {
		principal, _, err := s.principal(ctx, headers, false)
		if err != nil {
			return nil, err
		}
		if principal == nil {
			return adminError("No active browser session.", http.StatusUnauthorized)
		}
		return sessionJSON(principal), nil
	}
	media, _, err := mime.ParseMediaType(headers["content-type"])
	if err != nil || media != "application/json" {
		return adminError("Session login requires application/json.", http.StatusUnsupportedMediaType)
	}
	if len(body) > 8192 {
		return adminError("Session request too large.", http.StatusRequestEntityTooLarge)
	}
	token, err := s.loginToken(headers, body, peer)
	if err != nil {
		return adminError(err.Error(), http.StatusBadRequest)
	}
	if token == "" {
		return adminError("Enter a bearer credential or configure trusted proxy authentication.", http.StatusUnauthorized)
	}
	principal, cookie, err := s.issue(ctx, token)
	if err != nil {
		return nil, err
	}
	if principal == nil {
		return adminError("A valid bearer credential is required.", http.StatusUnauthorized)
	}
	if old, ok := sessionKey(sessionCookie(headers)); ok {
		s.remove(old)
	}
	response := sessionJSON(principal)
	response.Headers = append(response.Headers, [2]string{"Set-Cookie", s.cookie(cookie, int(s.options.TTL.Seconds()))})
	return response, nil
}
