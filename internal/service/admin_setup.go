package service

import (
	"context"
	"errors"
	"net/netip"
	"net/url"
	"slices"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/umcp"
)

const humanSetupRoute = "/admin/api/setup"

type humanSetup interface {
	HumanSetupAvailable(context.Context) (bool, error)
	SetupHumanAdmin(context.Context) (string, error)
}

func privateSetupAddress(raw string) bool {
	addr, err := netip.ParseAddr(raw)
	addr = addr.Unmap()
	return err == nil && (addr.IsPrivate() || addr.IsLoopback())
}

func setupOriginAllowed(host, origin string, allowed []string) bool {
	if host == "" || (origin != "http://"+host && origin != "https://"+host) {
		return false
	}
	if slices.Contains(allowed, origin) {
		return true
	}
	// An arbitrary DNS name can resolve to the LAN after the page loads. Require
	// a local IP literal or an explicitly configured origin for hostnames.
	u, err := url.Parse(origin)
	return err == nil && u.Host == host && (u.Hostname() == "localhost" || privateSetupAddress(u.Hostname()))
}

func (h AdminHTTP) setup(ctx context.Context, method string, headers map[string]string, body []byte, peer string) (*umcp.HTTPResponse, error) {
	// Use the actual peer, never a forwarding header. A reverse proxy must
	// enforce its own LAN boundary before forwarding to an enabled instance.
	if h.HumanSetup == nil || !privateSetupAddress(peer) {
		return adminNotFound(), nil
	}
	if method == "GET" {
		available, err := h.HumanSetup.HumanSetupAvailable(ctx)
		if err != nil {
			return nil, err
		}
		return adminJSON(map[string]bool{"available": available}, 200)
	}
	if method != "POST" {
		return adminNotFound(), nil
	}
	// An Origin check is stricter than the transport's general CORS allowlist.
	// Reject cross-site form posts, including from other hosts on the same LAN.
	if !setupOriginAllowed(headers["host"], headers["origin"], h.setupOrigins) {
		return adminError("Open Admin using the server's LAN IP address or a configured origin.", 403)
	}
	if len(body) != 0 {
		return adminError("Setup does not accept a request body.", 400)
	}
	credential, err := h.HumanSetup.SetupHumanAdmin(ctx)
	if errors.Is(err, access.ErrHumanSetupClosed) {
		return adminError(err.Error(), 409)
	}
	if err != nil {
		return nil, err
	}
	return adminJSON(map[string]string{"credential": credential}, 201)
}
