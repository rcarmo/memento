package service

import (
	"embed"
	"io/fs"
	"strings"

	"github.com/rcarmo/memento/umcp"
)

//go:embed admin_static/*
var adminStatic embed.FS

var adminReadFile = fs.ReadFile

func adminNotFound() *umcp.HTTPResponse {
	return &umcp.HTTPResponse{Status: 404, Headers: adminHeaders}
}
func (h AdminHTTP) staticResponse(relative string) *umcp.HTTPResponse {
	if relative == "" || strings.HasPrefix(relative, "/") {
		return adminNotFound()
	}
	for _, part := range strings.Split(relative, "/") {
		if part == "" || part == "." || part == ".." {
			return adminNotFound()
		}
	}
	mime := ""
	switch relative {
	case "index.html":
		mime = "text/html; charset=utf-8"
	case "app.js":
		mime = "text/javascript; charset=utf-8"
	case "admin.css":
		mime = "text/css; charset=utf-8"
	default:
		return adminNotFound()
	}
	body, err := adminReadFile(adminStatic, "admin_static/"+relative)
	if err != nil {
		return adminNotFound()
	}
	if relative == "index.html" {
		h.navigation.admin = true
		body = h.navigation.page(body, "admin")
	}
	return &umcp.HTTPResponse{Status: 200, Body: body, ContentType: &mime, Headers: append(adminHeaders[:len(adminHeaders):len(adminHeaders)],
		[2]string{"Referrer-Policy", "no-referrer"},
		[2]string{"Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"},
	)}
}
