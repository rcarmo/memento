package service

import (
	_ "embed"
	"html"
	"strings"
)

//go:embed navigation.html
var sectionLinks string

//go:embed navigation.css
var sectionStyle string

// Render links in the initial document, including the sign-in and no-WebGL
// screens. The shared bar never needs a credential, a policy or a script.
type uiNavigation struct {
	graphPrefix string
	admin       bool
}

func (n uiNavigation) page(index []byte, section string) []byte {
	graph := `aria-disabled="true" title="Graph debugger is disabled"`
	if n.graphPrefix != "" {
		graph = `href="` + html.EscapeString(n.graphPrefix) + `"`
	}
	admin := `aria-disabled="true" title="Access management is not configured"`
	if n.admin {
		admin = `href="/admin"`
	}
	active := `data-section="` + section + `"`
	links := strings.NewReplacer("__GRAPH_LINK__", graph, "__ADMIN_LINK__", admin, active, active+` aria-current="page"`).Replace(sectionLinks)
	icons := `<meta name="theme-color" content="#071018"><link rel="icon" href="/assets/memento/favicon.ico" sizes="any"><link rel="icon" type="image/svg+xml" href="/assets/memento/app-icon.svg"><link rel="apple-touch-icon" href="/assets/memento/apple-touch-icon.png"><link rel="manifest" href="/assets/memento/site.webmanifest">`
	return []byte(strings.NewReplacer("</head>", icons+"<style>"+sectionStyle+"</style></head>", "<!--memento-nav-->", links).Replace(string(index)))
}
