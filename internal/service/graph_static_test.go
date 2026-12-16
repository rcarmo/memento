package service

import (
	"strings"
	"testing"
)

func TestGraphStaticAssets(t *testing.T) {
	h := graphHandler(&graphSnapshotsStub{})
	for _, name := range []string{"api.js", "diagnostics.js", "app.css", "app.js", "graph-scene.js", "layout-worker.js", "vendor/LICENSES.md", "vendor/manifest.json", "vendor/preact-hooks.module.js", "vendor/preact.module.js", "vendor/three.core.min.js", "vendor/three.module.min.js"} {
		response := h.staticResponse(name)
		if response.Status != 200 || response.ContentType == nil {
			t.Fatal(name, response)
		}
		if len(response.Body) == 0 {
			t.Fatal(name, "empty embedded asset")
		}
	}
	h.Config.RoutePrefix = "/custom"
	index := h.staticResponse("index.html")
	if index.Status != 200 || !strings.Contains(string(index.Body), `data-graph-prefix="/custom"`) || strings.Contains(string(index.Body), "__GRAPH_PREFIX__") {
		t.Fatal(string(index.Body))
	}
	for _, name := range []string{"", "/x", ".", "..", "a/../b", "a//b", "missing"} {
		if response := h.staticResponse(name); response.Status != 404 {
			t.Fatal(name, response)
		}
	}
	app := string(h.staticResponse("app.js").Body)
	for _, required := range []string{
		"setDetail({ node, loading: true })",
		"selectionAbort.current?.abort()",
		"request !== selectionRequest.current",
		"if (!node)",
		"setSelected(null)",
		"setDetail(null)",
		`data-testid": "inspector-loading"`,
	} {
		if !strings.Contains(app, required) {
			t.Fatal("missing optimistic inspector behavior", required)
		}
	}
	graphScene := string(h.staticResponse("graph-scene.js").Body)
	for _, required := range []string{
		"this.select(node?.id ?? null)",
		"this.callbacks.select?.(node)",
		"this.drawHalos()",
		"this.drawSelectedEdges()",
	} {
		if !strings.Contains(graphScene, required) {
			t.Fatal("missing empty-canvas deselection behavior", required)
		}
	}
}
func TestGraphHTTPStatic(t *testing.T) {
	h := graphHandler(&graphSnapshotsStub{})
	for _, tc := range []struct{ path, mime string }{{"/graph", "text/html; charset=utf-8"}, {"/graph/", "text/html; charset=utf-8"}, {"/graph/assets/app.css", "text/css; charset=utf-8"}, {"/graph/assets/vendor/LICENSES.md", "application/octet-stream"}, {"/graph/assets/missing", ""}, {"/graph/assets/../app.css", ""}} {
		response, err := h.Handle(t.Context(), "GET", tc.path, nil, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		if tc.mime == "" {
			if response.Status != 404 {
				t.Fatal(tc, response)
			}
			continue
		}
		if response.Status != 200 || response.ContentType == nil || *response.ContentType != tc.mime {
			t.Fatal(tc, response)
		}
	}
}
