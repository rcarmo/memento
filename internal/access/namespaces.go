package access

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/rcarmo/memento/internal/repository"
)

// Directory keeps empty prefixes visible. Authorisation still uses only
// access_principals, so an older reader sees the same grants after rollback.
type Directory struct {
	Version    string             `json:"version"`
	Principals []ManagedPrincipal `json:"principals"`
	Prefixes   []string           `json:"prefixes"`
	Protected  []string           `json:"protected_read_prefixes"`
}

type PolicyEdit struct {
	Name   string   `json:"name"`
	Roles  []string `json:"roles"`
	Reads  []string `json:"read_prefixes"`
	Writes []string `json:"write_prefixes"`
}

type DirectoryEdit struct {
	Version   string       `json:"version"`
	Action    string       `json:"action"`
	Prefix    string       `json:"prefix,omitempty"`
	NewPrefix string       `json:"new_prefix,omitempty"`
	Policies  []PolicyEdit `json:"policies,omitempty"`
}

var ErrStaleDirectory = errors.New("access changed; reload before applying edits")
var ErrAdminChanged = errors.New("administrator credential no longer valid")

// Use the append-only audit sequence, not a second-resolution timestamp.
// This also catches concurrent MCP and legacy HTTP mutations.
func readDirectory(ctx context.Context, tx *sql.Tx, protected []string) (Directory, error) {
	d := Directory{Protected: unique(protected)}
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id),0), COALESCE((SELECT value FROM access_meta WHERE key='namespace_prefixes'),'[]') FROM access_audit`).Scan(&d.Version, &raw)
	if err != nil {
		return d, err
	}
	if json.Unmarshal([]byte(raw), &d.Prefixes) != nil || d.Prefixes == nil {
		return d, errors.New("invalid namespace catalogue")
	}
	d.Principals, err = listPrincipals(ctx, tx)
	if err != nil {
		return d, err
	}
	d.Prefixes = append(d.Prefixes, d.Protected...)
	for _, p := range d.Principals {
		if !p.Deleted {
			d.Prefixes = append(d.Prefixes, p.ReadPrefixes...)
			d.Prefixes = append(d.Prefixes, p.WritePrefixes...)
		}
	}
	d.Prefixes = unique(d.Prefixes)
	return d, nil
}

func (s *Store) Directory(ctx context.Context, protected []string) (Directory, error) {
	var d Directory
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var err error
		d, err = readDirectory(ctx, tx, protected)
		return err
	})
	return d, err
}

func validPrefix(prefix string) bool {
	path := strings.TrimSuffix(prefix, "/")
	return prefix == "/" || (path != "/" && strings.HasSuffix(prefix, "/") && trim(prefix) == prefix && !strings.HasPrefix(prefix, "/trash/") && !strings.HasPrefix(prefix, "/.git/") && !repository.IsReservedBundlePath(path) && repository.ValidateBundlePath(path) == nil)
}

func overlaps(a, b string) bool { return strings.HasPrefix(a, b) || strings.HasPrefix(b, a) }

// A rename transfers exact grants only. Refuse ambiguous trees rather than
// silently broadening, merging or orphaning a more specific grant.
func (d *Directory) checkMovable(prefix string) error {
	if prefix == "/" || !validPrefix(prefix) {
		return accessError("use a canonical, non-root namespace prefix ending in /")
	}
	for _, p := range d.Protected {
		if overlaps(p, prefix) {
			return accessError("protected namespace boundaries cannot be moved")
		}
	}
	for _, p := range d.Prefixes {
		if p != "/" && p != prefix && overlaps(p, prefix) {
			return accessError("namespace overlaps another prefix")
		}
	}
	return nil
}

func movedPrefixes(values []string, from, to string) []string {
	out := slices.Clone(values)
	if i := slices.Index(out, from); i >= 0 {
		if to == "" {
			return slices.Delete(out, i, i+1)
		}
		out[i] = to
	}
	return out
}

func (d *Directory) plan(edit DirectoryEdit) ([]PolicyEdit, error) {
	if edit.Action == "grants" && edit.Prefix == "" && edit.NewPrefix == "" && len(edit.Policies) > 0 {
		return edit.Policies, nil
	}
	from, to := edit.Prefix, edit.NewPrefix
	if len(edit.Policies) != 0 || !((edit.Action == "create" && from == "" && to != "") || (edit.Action == "rename" && from != "" && to != "") || (edit.Action == "remove" && from != "" && to == "")) {
		return nil, accessError("invalid namespace operation")
	}
	if from != "" {
		if !contains(d.Prefixes, from) {
			return nil, accessError("unknown namespace")
		}
		if err := d.checkMovable(from); err != nil {
			return nil, err
		}
	}
	if to != "" {
		if contains(d.Prefixes, to) {
			return nil, accessError("namespace already exists")
		}
		if err := d.checkMovable(to); err != nil {
			return nil, err
		}
	}
	changes := []PolicyEdit{}
	if from == "" {
		d.Prefixes = append(d.Prefixes, to)
		return changes, nil
	}
	d.Prefixes = movedPrefixes(d.Prefixes, from, to)
	for _, p := range d.Principals {
		if !p.Deleted && (contains(p.ReadPrefixes, from) || contains(p.WritePrefixes, from)) {
			changes = append(changes, PolicyEdit{p.Name, p.Roles, movedPrefixes(p.ReadPrefixes, from, to), movedPrefixes(p.WritePrefixes, from, to)})
		}
	}
	return changes, nil
}

func (d Directory) validateEdits(changes []PolicyEdit) error {
	current := make(map[string]ManagedPrincipal)
	for _, p := range d.Principals {
		if p.Deleted {
			continue
		}
		current[p.Name] = p
	}
	for i, c := range changes {
		_, ok := current[c.Name]
		if !ok || c.Writes == nil || len(c.Reads) == 0 {
			return accessError("choose an existing principal once and retain at least one read prefix")
		}
		delete(current, c.Name)
		roles, reads, writes, err := validatePolicy(c.Name, c.Roles, c.Reads, c.Writes)
		if err != nil {
			return err
		}
		for _, prefix := range slices.Concat(reads, writes) {
			if !validPrefix(prefix) || !contains(d.Prefixes, prefix) {
				return accessError("create the namespace before assigning grants")
			}
		}
		policy := EffectivePolicy{Principal: c.Name, Roles: roles, ReadPrefixes: reads, ProtectedReadPrefixes: d.Protected}
		for _, prefix := range writes {
			if _, err := AuthorizePath(policy, prefix, "read"); err != nil {
				return accessError("write grant needs explicit read access inside protected namespaces")
			}
		}
		changes[i] = PolicyEdit{c.Name, roles, reads, writes}
	}
	return nil
}

// ApplyDirectory locks the SQLite writer before rechecking the bearer and
// revision. No filesystem operation is involved, including on rename/remove.
func (s *Store) ApplyDirectory(ctx context.Context, actor, token string, protected []string, edit DirectoryEdit) error {
	return s.applyDirectory(ctx, actor, digest(s.verifier, token), protected, edit)
}

// ApplyDirectoryFingerprint applies an edit after authenticating a browser
// session's existing non-plaintext managed credential digest.
func (s *Store) ApplyDirectoryFingerprint(ctx context.Context, actor, fingerprint string, protected []string, edit DirectoryEdit) error {
	return s.applyDirectory(ctx, actor, fingerprint, protected, edit)
}

func (s *Store) applyDirectory(ctx context.Context, actor, fingerprint string, protected []string, edit DirectoryEdit) error {
	return s.writeTransaction(ctx, func(tx *sql.Tx) error {
		principal, err := authenticate(ctx, tx, fingerprint)
		if err != nil {
			return err
		}
		if principal == nil || principal.Name != actor || !contains(principal.Roles, "admin") {
			return ErrAdminChanged
		}
		d, err := readDirectory(ctx, tx, protected)
		if err != nil {
			return err
		}
		if edit.Version != d.Version {
			return ErrStaleDirectory
		}
		changes, err := d.plan(edit)
		if err != nil {
			return err
		}
		if err = d.validateEdits(changes); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO access_meta(key,value,updated_at) VALUES('namespace_prefixes',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`, stringsJSON(unique(d.Prefixes)), s.timestamp()); err != nil {
			return err
		}
		for _, c := range changes {
			if err = s.writePolicy(ctx, tx, actor, c); err != nil {
				return err
			}
		}
		if edit.Action == "grants" {
			return checkAdmin(ctx, tx, "", "retain at least one enabled administrator with a credential")
		}
		target := edit.Prefix
		if target == "" {
			target = edit.NewPrefix
		}
		return s.audit(ctx, tx, actor, "namespace."+edit.Action, target, map[string]any{"new_prefix": edit.NewPrefix, "principals_changed": len(changes)})
	})
}
