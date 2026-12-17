package service

import (
	"embed"

	"github.com/rcarmo/memento/umcp"
)

//go:embed login_static/*
var loginStatic embed.FS

func (n uiNavigation) loginPage(method, route string) *umcp.HTTPResponse {
	var file, mime string
	switch route {
	case "/login":
		file, mime = "index.html", "text/html; charset=utf-8"
	case "/auth/browser.js":
		file, mime = "browser.js", "text/javascript; charset=utf-8"
	case "/auth/login.css":
		file, mime = "login.css", "text/css; charset=utf-8"
	default:
		return nil
	}
	if method != "GET" {
		return &umcp.HTTPResponse{Status: 405, Headers: [][2]string{{"Allow", "GET"}}}
	}
	body, _ := loginStatic.ReadFile("login_static/" + file)
	if route == "/login" {
		body = n.page(body, "login")
	}
	return &umcp.HTTPResponse{Status: 200, Body: body, ContentType: &mime, Headers: [][2]string{
		{"Cache-Control", "no-store"}, {"X-Content-Type-Options", "nosniff"}, {"Referrer-Policy", "no-referrer"},
		{"Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"},
	}}
}
