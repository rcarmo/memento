package service

import (
	"strings"
	"testing"
)

func TestSharedLoginPage(t *testing.T) {
	nav := uiNavigation{admin: true, graphPrefix: "/graph"}
	for _, tc := range []struct{ route, method, mime, body string }{
		{"/login", "GET", "text/html; charset=utf-8", `type="password"`},
		{"/auth/browser.js", "GET", "text/javascript; charset=utf-8", "function browserSession"},
		{"/auth/login.css", "GET", "text/css; charset=utf-8", "color-scheme"},
	} {
		t.Run(tc.route, func(t *testing.T) {
			r := nav.loginPage(tc.method, tc.route)
			if r.Status != 200 || *r.ContentType != tc.mime || !strings.Contains(string(r.Body), tc.body) {
				t.Fatalf("unexpected page response: %d %v", r.Status, r.ContentType)
			}
			headers := make(map[string]string)
			for _, header := range r.Headers {
				headers[header[0]] = header[1]
			}
			if headers["Cache-Control"] != "no-store" || headers["Referrer-Policy"] != "no-referrer" || !strings.Contains(headers["Content-Security-Policy"], "form-action 'none'") {
				t.Fatal(headers)
			}
			if rejected := nav.loginPage("POST", tc.route); rejected.Status != 405 {
				t.Fatal(rejected.Status)
			}
		})
	}
	for _, route := range []string{"/auth/session", "/editor", "/admin", "/auth/../login"} {
		if nav.loginPage("GET", route) != nil {
			t.Fatal("unexpected login route", route)
		}
	}
}
