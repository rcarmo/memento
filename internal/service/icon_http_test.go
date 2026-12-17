package service

import (
	"bytes"
	"encoding/json"
	"image/png"
	"strings"
	"testing"
)

func TestMementoIconAssets(t *testing.T) {
	for _, tc := range []struct {
		path, mime string
		width      int
	}{
		{"/assets/memento/app-icon.svg", "image/svg+xml", 0},
		{"/assets/memento/apple-touch-icon.png", "image/png", 180},
		{"/assets/memento/icon-192.png", "image/png", 192},
		{"/assets/memento/icon-512.png", "image/png", 512},
		{"/assets/memento/favicon-16.png", "image/png", 16},
		{"/assets/memento/favicon-32.png", "image/png", 32},
		{"/assets/memento/favicon.ico", "image/x-icon", 0},
		{"/favicon.ico", "image/x-icon", 0},
	} {
		response := iconResponse("GET", tc.path)
		if response == nil || response.Status != 200 || response.ContentType == nil || *response.ContentType != tc.mime || len(response.Body) == 0 {
			t.Fatal(tc.path, response)
		}
		if tc.width > 0 {
			config, err := png.DecodeConfig(bytes.NewReader(response.Body))
			if err != nil || config.Width != tc.width || config.Height != tc.width {
				t.Fatal(tc.path, config, err)
			}
		}
	}
	response := iconResponse("GET", "/assets/memento/site.webmanifest")
	if response == nil || response.ContentType == nil || *response.ContentType != "application/manifest+json" {
		t.Fatal(response)
	}
	var manifest struct {
		Name            string `json:"name"`
		BackgroundColor string `json:"background_color"`
		Icons           []struct {
			Source  string `json:"src"`
			Sizes   string `json:"sizes"`
			Purpose string `json:"purpose"`
		} `json:"icons"`
	}
	if err := json.Unmarshal(response.Body, &manifest); err != nil || manifest.Name != "Memento" || manifest.BackgroundColor != "#071018" || len(manifest.Icons) != 2 {
		t.Fatal(manifest, err)
	}
	if manifest.Icons[0].Sizes != "192x192" || manifest.Icons[1].Sizes != "512x512" || !strings.Contains(manifest.Icons[0].Purpose, "maskable") {
		t.Fatal(manifest.Icons)
	}
}

func TestMementoIconRoutesRejectInvalidRequests(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"POST", "/assets/memento/favicon.ico", 405},
		{"GET", "/assets/memento/", 404},
		{"GET", "/assets/memento/unknown.png", 404},
		{"GET", "/assets/memento/nested/icon.png", 404},
		{"GET", "/assets/memento/.", 404},
		{"GET", "/assets/memento/app-icon.unknown", 404},
	} {
		response := iconResponse(tc.method, tc.path)
		if response == nil || response.Status != tc.status {
			t.Fatal(tc, response)
		}
	}
	if response := iconResponse("GET", "/not-an-icon"); response != nil {
		t.Fatal(response)
	}
}
