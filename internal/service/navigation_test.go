package service

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/rcarmo/memento/internal/access"
)

func TestSectionNavigation(t *testing.T) {
	const prefix = "/debug/memory-graph"
	for _, tc := range []struct {
		name           string
		graph, managed bool
	}{
		{"custom route", true, true},
		{"disabled graph", false, true},
		{"static principals", true, false},
		{"editor only", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MEMENTO_ADMIN_MASTER_KEY", "isolated-nav-master")
			t.Setenv("NAV_TEST_TOKEN", "isolated-nav-token")
			var config RuntimeConfig
			config.Repository.RootPath = filepath.Join(t.TempDir(), "runtime")
			config.Authorization.Principals = map[string]access.NamespacePolicy{
				"viewer": {TokenEnv: "NAV_TEST_TOKEN", Roles: []string{"reader"}, ReadPrefixes: []string{"/"}},
			}
			graph := DefaultGraphExplorerConfig()
			graph.Enabled, graph.RoutePrefix = tc.graph, " "+prefix+" "
			options := ModelsOffRuntimeOptions{Surface: "standard", Graph: graph.HTTPConfig()}
			if !tc.managed {
				options.Tokens = []BearerPrincipal{}
			}
			runtime, _, err := BuildModelsOffRuntime(t.Context(), config, options)
			if err != nil {
				t.Fatal(err)
			}
			defer runtime.Close(t.Context())
			sections := []struct {
				name, route string
				available   bool
			}{
				{"graph", prefix, tc.graph}, {"editor", "/editor", true},
				{"proposals", "/editor/proposals", true}, {"admin", "/admin", tc.managed},
			}
			login, err := runtime.HTTPHooks.Route(t.Context(), "GET", "/login", nil, nil, "")
			if err != nil || login == nil || login.Status != 200 || strings.Count(string(login.Body), `type="password"`) != 1 {
				t.Fatalf("shared login unavailable: %v", err)
			}
			for _, page := range sections {
				response, err := runtime.HTTPHooks.Route(t.Context(), "GET", page.route, nil, nil, "")
				if err != nil || response == nil {
					t.Fatalf("%s: %v", page.route, err)
				}
				if !page.available {
					want := 404
					if page.name == "admin" {
						want = 503
					}
					if response.Status != want {
						t.Errorf("%s: status %d, want %d", page.route, response.Status, want)
					}
					continue
				}
				body := string(response.Body)
				if strings.Contains(body, `type="password"`) {
					t.Fatalf("%s has its own password field", page.route)
				}
				_, rest, found := strings.Cut(body, `<nav class="memento-nav" aria-label="Memento">`)
				nav, _, closed := strings.Cut(rest, "</nav>")
				if response.Status != 200 || !found || !closed || strings.Count(nav, `aria-current="page"`) != 1 || strings.Count(nav, `data-section=`) != len(sections) {
					t.Fatalf("%s: invalid navigation: %s", page.route, nav)
				}
				for _, expected := range []string{`rel="icon" href="/assets/memento/favicon.ico"`, `rel="apple-touch-icon" href="/assets/memento/apple-touch-icon.png"`, `rel="manifest" href="/assets/memento/site.webmanifest"`} {
					if !strings.Contains(body, expected) {
						t.Errorf("%s missing %s", page.route, expected)
					}
				}
				if strings.Contains(body, "isolated-nav-") || strings.Contains(body, "__GRAPH_") || strings.Contains(body, "__ADMIN_LINK__") {
					t.Errorf("%s: exposed fixture data or unresolved template", page.route)
				}
				for _, item := range sections {
					var ok bool
					_, nav, ok = strings.Cut(nav, `data-section="`+item.name+`"`)
					attrs, _, _ := strings.Cut(nav, ">")
					if !ok || strings.Contains(attrs, `aria-current="page"`) != (item.name == page.name) {
						t.Fatalf("%s: wrong position or active section for %s", page.route, item.name)
					}
					if item.available {
						if !strings.Contains(attrs, `href="`+item.route+`"`) || strings.Contains(attrs, "aria-disabled") {
							t.Errorf("%s: wrong destination for %s: %s", page.route, item.name, attrs)
						}
					} else if !strings.Contains(attrs, `aria-disabled="true"`) || strings.Contains(attrs, "href=") {
						t.Errorf("%s: enabled unavailable %s", page.route, item.name)
					}
				}
			}
		})
	}
}
