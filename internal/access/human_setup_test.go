package access

import (
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/rcarmo/memento/internal/control"
)

func TestHumanSetupConcurrent(t *testing.T) {
	s, path, admin := directoryFixture(t)
	ctx := t.Context()
	db, err := control.Connect(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	next := s.WithDB(db)
	var wg sync.WaitGroup
	var tokens [2]string
	var errs [2]error
	for i, store := range []*Store{s, next} {
		wg.Go(func() { tokens[i], errs[i] = store.SetupHumanAdmin(ctx) })
	}
	wg.Wait()
	winners := 0
	for i, err := range errs {
		if errors.Is(err, ErrHumanSetupClosed) && tokens[i] == "" {
			continue
		}
		if err != nil || tokens[i] == "" {
			t.Fatal("unexpected claim result", err)
		}
		winners++
		p, err := next.Authenticate(ctx, tokens[i])
		if err != nil || p == nil || p.Name != HumanAdmin || !contains(p.Roles, "curator") || !contains(p.Roles, "admin") {
			t.Fatal("unusable credential", err)
		}
	}
	if winners != 1 {
		t.Fatal("claims", winners)
	}
	if p, err := s.Authenticate(ctx, admin); err != nil || p == nil || p.Name != "root" {
		t.Fatal("existing admin changed", err)
	}
	events, err := s.Audit(ctx, 1)
	if err != nil || len(events) != 1 || events[0].Action != "principal.bootstrap" {
		t.Fatal("missing audit event", err)
	}
	if _, err = s.Rename(ctx, "root", HumanAdmin, "rui"); err != nil {
		t.Fatal(err)
	}
	if ok, err := next.HumanSetupAvailable(ctx); ok || err != nil {
		t.Fatal("renaming reopened setup", err)
	}
}

func TestHumanSetupExisting(t *testing.T) {
	ctx := t.Context()
	s, _, _ := directoryFixture(t)
	_, token, err := s.Create(ctx, "root", HumanAdmin, []string{"reader"}, []string{"/skills/"}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	blocked := func() {
		t.Helper()
		if _, err := s.SetupHumanAdmin(ctx); !errors.Is(err, ErrHumanSetupClosed) {
			t.Fatal(err)
		}
	}
	blocked()
	if p, err := s.Authenticate(ctx, token); p == nil || err != nil || contains(p.Roles, "admin") {
		t.Fatal("account overwritten", err)
	}
	if _, err = s.Revoke(ctx, "root", HumanAdmin); err != nil {
		t.Fatal(err)
	}
	blocked()
	if _, err = s.Delete(ctx, "root", HumanAdmin); err != nil {
		t.Fatal(err)
	}
	blocked()
}

func TestHumanSetupRollback(t *testing.T) {
	ctx := t.Context()
	for _, table := range []string{"access_principals", "access_credentials", "access_audit", "access_meta"} {
		s, _ := syntheticStore(t)
		if _, err := s.db.Exec("CREATE TRIGGER blocked BEFORE INSERT ON " + table + " BEGIN SELECT RAISE(ABORT,'test'); END"); err != nil {
			t.Fatal(err)
		}
		if token, err := s.SetupHumanAdmin(ctx); err == nil || token != "" {
			t.Fatal(table, "claim did not fail cleanly")
		}
		if ok, err := s.HumanSetupAvailable(ctx); !ok || err != nil {
			t.Fatal(table, "partial claim", err)
		}
	}
	s, _ := syntheticStore(t)
	s.random = strings.NewReader("")
	if token, err := s.SetupHumanAdmin(ctx); err == nil || token != "" {
		t.Fatal("failed entropy")
	}
	// Fail the eligibility query under the writer lock.
	if _, err := s.db.Exec("DROP TABLE access_credentials; DROP TABLE access_principals"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetupHumanAdmin(ctx); err == nil {
		t.Fatal("ignored missing table")
	}
	if _, err := s.HumanSetupAvailable(ctx); err == nil {
		t.Fatal("ignored status error")
	}
	s.db.Close()
	if _, err := s.SetupHumanAdmin(ctx); err == nil {
		t.Fatal("ignored closed store")
	}
}

func TestResetHumanAdminSetup(t *testing.T) {
	ctx := t.Context()
	s, _ := syntheticStore(t)
	token, err := s.SetupHumanAdmin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if p, err := s.Authenticate(ctx, token); err != nil || p == nil {
		t.Fatal("missing human principal", err)
	}
	if removed, err := s.ResetHumanAdminSetup(ctx); err != nil || !removed {
		t.Fatal("reset", removed, err)
	}
	if ok, err := s.HumanSetupAvailable(ctx); err != nil || !ok {
		t.Fatal("setup remained closed", ok, err)
	}
	if p, err := s.Authenticate(ctx, token); err != nil || p != nil {
		t.Fatal("old token survived", p, err)
	}
	if removed, err := s.ResetHumanAdminSetup(ctx); err != nil || removed {
		t.Fatal("repeat reset", removed, err)
	}
	events, err := s.Audit(ctx, 10)
	if err != nil || len(events) < 3 || events[0].Action != "principal.setup_reset" || events[1].Action != "principal.setup_reset" || events[2].Action != "principal.bootstrap" {
		t.Fatal("reset audit missing", events, err)
	}
	if _, err := s.SetupHumanAdmin(ctx); err != nil {
		t.Fatal("could not reclaim", err)
	}
}

func TestResetHumanAdminSetupRollback(t *testing.T) {
	ctx := t.Context()
	for _, blocked := range []struct{ table, event string }{
		{"access_credentials", "DELETE"},
		{"access_principals", "DELETE"},
		{"access_meta", "DELETE"},
		{"access_audit", "INSERT"},
	} {
		t.Run(blocked.table, func(t *testing.T) {
			s, _ := syntheticStore(t)
			token, err := s.SetupHumanAdmin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = s.db.Exec("CREATE TRIGGER blocked BEFORE " + blocked.event + " ON " + blocked.table + " BEGIN SELECT RAISE(ABORT,'test'); END"); err != nil {
				t.Fatal(err)
			}
			if _, err = s.ResetHumanAdminSetup(ctx); err == nil {
				t.Fatal("reset ignored storage failure")
			}
			if p, err := s.Authenticate(ctx, token); err != nil || p == nil {
				t.Fatal("failed reset was not atomic", err)
			}
			if ok, err := s.HumanSetupAvailable(ctx); err != nil || ok {
				t.Fatal("failed reset changed claim state", ok, err)
			}
		})
	}
	s, _ := syntheticStore(t)
	if _, err := s.db.Exec("DELETE FROM access_credentials; DROP TABLE access_principals"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ResetHumanAdminSetup(ctx); err == nil {
		t.Fatal("reset ignored query failure")
	}
}
