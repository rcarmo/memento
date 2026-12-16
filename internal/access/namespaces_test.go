package access

import (
	"errors"
	"reflect"
	"slices"
	"sync"
	"testing"

	"github.com/rcarmo/memento/internal/control"
)

func directoryFixture(t *testing.T) (*Store, string, string) {
	t.Helper()
	s, path := syntheticStore(t)
	_, token, err := s.Create(t.Context(), "bootstrap", "root", []string{"admin", "reader"}, []string{"/"}, []string{"/"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return s, path, token
}

func TestDirectoryEdits(t *testing.T) {
	ctx := t.Context()
	s, path, token := directoryFixture(t)
	protected := []string{"/private/"}
	for _, name := range []string{"alice", "bob"} {
		if _, _, err := s.Create(ctx, "root", name, []string{"reader"}, []string{"/shared/"}, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	read := func() Directory {
		t.Helper()
		d, err := s.Directory(ctx, protected)
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	apply := func(edit DirectoryEdit) {
		t.Helper()
		edit.Version = read().Version
		if err := s.ApplyDirectory(ctx, "root", token, protected, edit); err != nil {
			t.Fatal(err)
		}
	}
	apply(DirectoryEdit{Action: "grants", Policies: []PolicyEdit{{"root", []string{"reader", "admin"}, []string{"/"}, []string{"/"}}}})
	start := read()
	if !slices.Equal(start.Prefixes, []string{"/", "/private/", "/shared/"}) {
		t.Fatal(start)
	}
	create := DirectoryEdit{Version: start.Version, Action: "create", NewPrefix: "/scratch/alice/"}
	apply(create)
	if err := s.ApplyDirectory(ctx, "root", token, protected, create); !errors.Is(err, ErrStaleDirectory) {
		t.Fatal(err)
	}
	db, err := control.Connect(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	reopened, err := s.WithDB(db).Directory(ctx, protected)
	if err != nil || !contains(reopened.Prefixes, create.NewPrefix) {
		t.Fatal(reopened, err)
	}
	alice := PolicyEdit{"alice", []string{"reader", "proposer", "curator"}, []string{"/shared/", create.NewPrefix}, []string{create.NewPrefix}}
	bob := PolicyEdit{"bob", []string{"reader"}, []string{"/shared/", create.NewPrefix}, []string{}}
	apply(DirectoryEdit{Action: "grants", Policies: []PolicyEdit{alice, bob}})
	if _, err = s.SetEnabled(ctx, "root", "bob", false); err != nil {
		t.Fatal(err)
	}
	apply(DirectoryEdit{Action: "rename", Prefix: create.NewPrefix, NewPrefix: "/daily/"})
	d := read()
	if contains(d.Prefixes, create.NewPrefix) || !slices.Equal(d.Principals[0].WritePrefixes, []string{"/daily/"}) || d.Principals[1].Enabled || !contains(d.Principals[1].ReadPrefixes, "/daily/") {
		t.Fatal(d)
	}
	p, err := s.Policy(ctx, "alice")
	if err != nil {
		t.Fatal(err)
	}
	policy := EffectivePolicy{Principal: "alice", Roles: p.Roles, ReadPrefixes: p.ReadPrefixes, WritePrefixes: p.WritePrefixes, ProtectedReadPrefixes: protected}
	for _, c := range []struct {
		path, action string
		ok           bool
	}{{"/daily/now.md", "write", true}, {"/shared/a.md", "read", true}, {"/shared/a.md", "write", false}, {"/private/a.md", "read", false}, {"/scratch/alice/now.md", "write", false}} {
		if _, err := AuthorizePath(policy, c.path, c.action); (err == nil) != c.ok {
			t.Fatal(c, err)
		}
	}
	if err := RequireRole(policy, "curator"); err != nil {
		t.Fatal(err)
	}
	apply(DirectoryEdit{Action: "remove", Prefix: "/daily/"})
	d = read()
	if contains(d.Prefixes, "/daily/") || len(d.Principals[0].WritePrefixes) != 0 || !slices.Equal(d.Principals[1].ReadPrefixes, []string{"/shared/"}) {
		t.Fatal(d)
	}
	audit, err := s.Audit(ctx, 3)
	if err != nil || len(audit) != 3 || audit[0].Action != "namespace.remove" || audit[0].Actor != "root" || audit[1].Target != "bob" || audit[2].Target != "alice" {
		t.Fatal(audit, err)
	}
	if _, err := s.Update(ctx, "root", "alice", []string{"reader"}, []string{"/shared/"}, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyDirectory(ctx, "root", token, protected, DirectoryEdit{Version: d.Version, Action: "remove", Prefix: "/shared/"}); !errors.Is(err, ErrStaleDirectory) {
		t.Fatal(err)
	}
}

func TestDirectoryRejectsUnsafeEdits(t *testing.T) {
	ctx := t.Context()
	s, _, token := directoryFixture(t)
	protected := []string{"/private/"}
	_, reader, err := s.Create(ctx, "root", "reader", []string{"reader"}, []string{"/shared/"}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.Create(ctx, "root", "gone", []string{"reader"}, []string{"/old/"}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Revoke(ctx, "root", "gone"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SetEnabled(ctx, "root", "gone", true); err == nil {
		t.Fatal("enabled revoked")
	}
	if _, err = s.Delete(ctx, "root", "gone"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Rotate(ctx, "root", "gone", nil); err == nil {
		t.Fatal("issued deleted")
	}
	before, err := s.Directory(ctx, protected)
	if err != nil || contains(before.Prefixes, "/old/") {
		t.Fatal(err, before)
	}
	for _, auth := range [][2]string{{"reader", reader}, {"root", reader}, {"root", "invalid"}, {"another", token}} {
		if err := s.ApplyDirectory(ctx, auth[0], auth[1], protected, DirectoryEdit{}); !errors.Is(err, ErrAdminChanged) {
			t.Fatal(err)
		}
	}
	edits := []DirectoryEdit{{}, {Action: "remove", Prefix: "/private/"}, {Action: "remove", Prefix: "/shared/"}, {Action: "remove", Prefix: "/"}, {Action: "rename", Prefix: "/absent/", NewPrefix: "/moved/"}, {Action: "grants"}}
	for _, to := range []string{"/", "//", "/a//", "/a/../", "/.assets/", "/.git/", "/trash/", "/private/sub/", "/private/", "/shared/child/", "/plain", " /bad/", "/bad\\name/", "/a\x00/"} {
		edits = append(edits, DirectoryEdit{Action: "create", NewPrefix: to})
	}
	for _, p := range []PolicyEdit{
		{"root", []string{"reader"}, []string{"/"}, []string{}},
		{"reader", []string{"unknown"}, []string{"/"}, []string{}},
		{"reader", []string{"reader"}, []string{"/new/"}, []string{}},
		{"reader", []string{"reader"}, []string{"/"}, []string{"/private/"}},
		{"reader", []string{"reader"}, []string{"/shared/"}, []string{"/"}},
		{"reader", []string{"reader"}, []string{"/"}, nil},
		{"gone", []string{"reader"}, []string{"/"}, []string{}},
	} {
		edits = append(edits, DirectoryEdit{Action: "grants", Policies: []PolicyEdit{p}})
	}
	for i, edit := range edits {
		edit.Version = before.Version
		var bad *AccessError
		if err := s.ApplyDirectory(ctx, "root", token, protected, edit); !errors.As(err, &bad) {
			t.Fatalf("edit %d: %v", i, err)
		}
	}
	after, err := s.Directory(ctx, protected)
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatal(after, err)
	}
}

func TestDirectoryRollbackAndFailures(t *testing.T) {
	ctx := t.Context()
	for _, sql := range []string{
		`CREATE TRIGGER blocked BEFORE INSERT ON access_meta BEGIN SELECT RAISE(ABORT,'test'); END`,
		`CREATE TRIGGER blocked BEFORE UPDATE ON access_principals WHEN NEW.name='b' BEGIN SELECT RAISE(ABORT,'test'); END`,
		`CREATE TRIGGER blocked BEFORE INSERT ON access_audit WHEN NEW.action='namespace.rename' BEGIN SELECT RAISE(ABORT,'test'); END`,
		`DROP TABLE access_credentials`, `DROP TABLE access_audit`, `DROP TABLE access_meta`, `INSERT INTO access_meta VALUES('namespace_prefixes','null','')`, `UPDATE access_principals SET write_prefixes_json='bad' WHERE name='b'`,
	} {
		s, _, token := directoryFixture(t)
		for _, n := range []string{"a", "b"} {
			if _, _, err := s.Create(ctx, "root", n, []string{"reader"}, []string{"/shared/"}, nil, nil); err != nil {
				t.Fatal(err)
			}
		}
		before, err := s.Directory(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.db.Exec(sql); err != nil {
			t.Fatal(err)
		}
		if err = s.ApplyDirectory(ctx, "root", token, nil, DirectoryEdit{Version: before.Version, Action: "rename", Prefix: "/shared/", NewPrefix: "/work/"}); err == nil {
			t.Fatal(sql)
		}
		after, err := s.Directory(ctx, nil)
		if err == nil && !reflect.DeepEqual(after, before) {
			t.Fatal(sql, after)
		}
	}
}

func TestDirectoryCompetingWriters(t *testing.T) {
	ctx := t.Context()
	s, path, token := directoryFixture(t)
	db, err := control.Connect(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	d, err := s.Directory(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var results [2]error
	for i, store := range []*Store{s, s.WithDB(db)} {
		wg.Go(func() {
			results[i] = store.ApplyDirectory(ctx, "root", token, nil, DirectoryEdit{Version: d.Version, Action: "create", NewPrefix: []string{"/first/", "/second/"}[i]})
		})
	}
	wg.Wait()
	if results[0] != nil {
		results[0], results[1] = results[1], results[0]
	}
	if results[0] != nil || !errors.Is(results[1], ErrStaleDirectory) {
		t.Fatal(results)
	}
}

func TestDirectoryCannotLeaveCredentiallessAdmin(t *testing.T) {
	ctx := t.Context()
	s, _, token := directoryFixture(t)
	if err := s.Bootstrap(ctx, []ConfiguredPrincipal{{"standby", NamespacePolicy{Roles: []string{"admin"}, ReadPrefixes: []string{"/"}}}}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetEnabled(ctx, "root", "root", false); err == nil {
		t.Fatal("credentialless administrator counted")
	}
	d, err := s.Directory(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	edit := DirectoryEdit{Version: d.Version, Action: "grants", Policies: []PolicyEdit{{"root", []string{"reader"}, []string{"/"}, []string{}}}}
	if err = s.ApplyDirectory(ctx, "root", token, nil, edit); err == nil {
		t.Fatal("credentialless administrator counted")
	}
	if p, err := s.Authenticate(ctx, token); err != nil || p == nil || !contains(p.Roles, "admin") {
		t.Fatal(p, err)
	}
	standby, err := s.Rotate(ctx, "root", "standby", nil)
	if err != nil {
		t.Fatal(err)
	}
	if p, err := s.Authenticate(ctx, standby); err != nil || p == nil || !contains(p.Roles, "admin") {
		t.Fatal(p, err)
	}
}

func TestConcurrentAdminRemoval(t *testing.T) {
	ctx := t.Context()
	s, path, token := directoryFixture(t)
	if _, _, err := s.Create(ctx, "root", "other", []string{"admin"}, []string{"/"}, nil, nil); err != nil {
		t.Fatal(err)
	}
	db, err := control.Connect(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	d, err := s.Directory(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var a, b error
	wg.Go(func() {
		a = s.ApplyDirectory(ctx, "root", token, nil, DirectoryEdit{Version: d.Version, Action: "grants", Policies: []PolicyEdit{{"root", []string{"reader"}, []string{"/"}, []string{}}}})
	})
	wg.Go(func() { _, b = s.WithDB(db).SetEnabled(ctx, "other", "other", false) })
	wg.Wait()
	if (a == nil) == (b == nil) {
		t.Fatal(a, b)
	}
}

func TestCredentialDecisionFailures(t *testing.T) {
	ctx := t.Context()
	s, _, _ := directoryFixture(t)
	if _, err := s.Rotate(ctx, "root", "missing", nil); err == nil {
		t.Fatal("unknown principal")
	}
	key := "attempt"
	if _, err := s.Rotate(ctx, "root", "missing", &key); err == nil {
		t.Fatal("unknown principal with key")
	}
	if _, _, err := s.Create(ctx, "root", "gone", []string{"reader"}, []string{"/"}, nil, &key); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Revoke(ctx, "root", "gone"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Delete(ctx, "root", "gone"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Rotate(ctx, "root", "gone", &key); err == nil {
		t.Fatal("deleted principal with key")
	}
	if _, err := s.db.Exec("DROP TABLE access_credentials"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetEnabled(ctx, "root", "root", false); err == nil {
		t.Fatal("missing credentials table")
	}
}

func FuzzNamespaceRename(f *testing.F) {
	for _, prefix := range []string{"/new/", "/shared/", "/shared/nested/", "/private/", "/new/../", "/é/", "/", "//"} {
		f.Add(prefix)
	}
	f.Fuzz(func(t *testing.T, to string) {
		const from = "/shared/"
		d := Directory{Prefixes: []string{"/", from, "/private/"}, Protected: []string{"/private/"}, Principals: []ManagedPrincipal{{Name: "a", Roles: []string{"curator"}, ReadPrefixes: []string{"/", from}, WritePrefixes: []string{from}}}}
		edit := DirectoryEdit{Action: "rename", Prefix: from, NewPrefix: to}
		policies, err := d.plan(edit)
		if err != nil {
			return
		}
		if err := d.validateEdits(policies); err != nil {
			t.Fatal(err)
		}
		if len(policies) != 1 || !slices.Equal(policies[0].Reads, unique([]string{"/", to})) || !slices.Equal(policies[0].Writes, []string{to}) || contains(d.Prefixes, from) || !contains(d.Prefixes, to) {
			t.Fatal(d, policies)
		}
		p := policies[0]
		d.Principals[0].ReadPrefixes = p.Reads
		d.Principals[0].WritePrefixes = p.Writes
		back, err := d.plan(DirectoryEdit{Action: "rename", Prefix: to, NewPrefix: from})
		if err != nil || len(back) != 1 || !slices.Equal(back[0].Reads, []string{"/", from}) || !slices.Equal(back[0].Writes, []string{from}) {
			t.Fatal(back, err)
		}
	})
}
