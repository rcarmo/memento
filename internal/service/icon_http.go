package service

import (
	"embed"
	"io/fs"
	"path"
	"strings"

	"github.com/rcarmo/memento/umcp"
)

//go:embed icon_static/*
var iconStatic embed.FS

var iconHeaders = [][2]string{
	{"Cache-Control", "public, max-age=86400"},
	{"X-Content-Type-Options", "nosniff"},
	{"Referrer-Policy", "no-referrer"},
}

var iconTypes = map[string]string{
	".ico":         "image/x-icon",
	".png":         "image/png",
	".svg":         "image/svg+xml",
	".webmanifest": "application/manifest+json",
}

func iconResponse(method, route string) *umcp.HTTPResponse {
	const prefix = "/assets/memento/"
	if route == "/favicon.ico" {
		route = prefix + "favicon.ico"
	} else if !strings.HasPrefix(route, prefix) {
		return nil
	}
	if method != "GET" {
		return &umcp.HTTPResponse{Status: 405, Headers: append([][2]string{}, iconHeaders...)}
	}
	name := strings.TrimPrefix(route, prefix)
	if name == "" || strings.Contains(name, "/") || name == "." || name == ".." {
		return &umcp.HTTPResponse{Status: 404, Headers: append([][2]string{}, iconHeaders...)}
	}
	mime := iconTypes[path.Ext(name)]
	if mime == "" {
		return &umcp.HTTPResponse{Status: 404, Headers: append([][2]string{}, iconHeaders...)}
	}
	body, err := fs.ReadFile(iconStatic, "icon_static/"+name)
	if err != nil {
		return &umcp.HTTPResponse{Status: 404, Headers: append([][2]string{}, iconHeaders...)}
	}
	return &umcp.HTTPResponse{Status: 200, Body: body, ContentType: &mime, Headers: append([][2]string{}, iconHeaders...)}
}
