package service

import (
	"context"
	"io"
	"testing"

	"github.com/rcarmo/memento/internal/access"
)

func TestAdminNamespaces(t *testing.T) {
	ctx, s, token, h := adminFixture(t)
	const path = "/admin/api/namespaces"
	_, reader, err := s.Create(ctx, "root", "tester", []string{"reader"}, []string{"/shared/"}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	check := func(method, auth string, body any, status int) map[string]any {
		t.Helper()
		r, data, err := adminCall(t, h, method, path, auth, body)
		if err != nil || r.Status != status {
			t.Fatalf("want %d: %v, %v", status, data, err)
		}
		return data
	}
	r, _, err := adminCall(t, h, "GET", "/admin/namespaces", "", nil)
	if err != nil || r.Status != 200 {
		t.Fatal(err)
	}
	r, _, err = adminCall(t, h, "GET", "/admin/admin.css", "", nil)
	if err != nil || r.Status != 200 || *r.ContentType != "text/css; charset=utf-8" {
		t.Fatal(r, err)
	}
	check("PUT", token, nil, 404)
	check("GET", reader, nil, 401)
	check("POST", "", nil, 401)
	d := check("GET", token, nil, 200)
	if d["protected_read_prefixes"].([]any)[0] != "/private/" {
		t.Fatal(d)
	}
	for _, raw := range []string{`null`, `{}`, `{"version":"1","actor":"root"}`, `{"version":"1"}{}`, `{"action":"remove"}`} {
		check("POST", token, []byte(raw), 400)
	}
	edit := map[string]any{"action": "create", "version": d["version"], "new_prefix": "/private/"}
	check("POST", token, edit, 400)
	edit["new_prefix"] = "/scratch/tester/"
	check("POST", token, edit, 200)
	check("POST", token, edit, 409)
	h.Store = managedAccessStoreStub{adminStore: s, authenticate: func(context.Context, string) (*access.Principal, error) {
		return &access.Principal{Name: "root", Roles: []string{"admin"}}, nil
	}}
	check("POST", reader, edit, 401)
	h.Store = failedDirectory{s}
	check("GET", token, nil, 400)
	h.Store = failedDirectoryWriter{s}
	check("POST", token, edit, 400)
}

type failedDirectory struct{ adminStore }

func (failedDirectory) Directory(context.Context, []string) (access.Directory, error) {
	return access.Directory{}, adminAccessError(io.ErrUnexpectedEOF.Error())
}

type failedDirectoryWriter struct{ adminStore }

func (failedDirectoryWriter) ApplyDirectory(context.Context, string, string, []string, access.DirectoryEdit) error {
	return adminAccessError(io.ErrUnexpectedEOF.Error())
}
