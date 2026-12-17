package access

import (
	"context"
	"database/sql"
	"errors"
)

const HumanAdmin = "human-admin"
const humanSetupMarker = "human_admin_setup_claimed"

var ErrHumanSetupClosed = errors.New("human admin setup is already closed")

type setupReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func humanSetupAvailable(ctx context.Context, db setupReader) (bool, error) {
	var available bool
	err := db.QueryRowContext(ctx, `SELECT NOT EXISTS(SELECT 1 FROM access_principals WHERE name=?)
 AND NOT EXISTS(SELECT 1 FROM access_meta WHERE key=?)`, HumanAdmin, humanSetupMarker).Scan(&available)
	return available, err
}

// HumanSetupAvailable is a UI hint; SetupHumanAdmin checks again under the writer lock.
func (s *Store) HumanSetupAvailable(ctx context.Context) (bool, error) {
	return humanSetupAvailable(ctx, s.db)
}

// SetupHumanAdmin is an operator-enabled, one-time claim. The caller must enforce
// the network boundary. A disabled, revoked or deleted principal still blocks setup.
func (s *Store) SetupHumanAdmin(ctx context.Context) (string, error) {
	var token string
	err := s.writeTransaction(ctx, func(tx *sql.Tx) error {
		available, err := humanSetupAvailable(ctx, tx)
		if err != nil {
			return err
		}
		if !available {
			return ErrHumanSetupClosed
		}
		token, err = s.token()
		if err != nil {
			return err
		}
		// Match the Administrator preset; do not take names, roles or grants from the request.
		roles := []string{"admin", "curator", "proposer", "reader"}
		reads := []string{"/"}
		writes := []string{"/instances/", "/people/", "/projects/", "/services/", "/skills/", "/systems/"}
		if err = s.insertPrincipal(ctx, tx, HumanAdmin, "principal.bootstrap", HumanAdmin, roles, reads, writes, token); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO access_meta(key,value,updated_at) VALUES(?,'1',?)", humanSetupMarker, s.timestamp())
		return err
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// ResetHumanAdminSetup is an offline operator recovery operation. It removes
// the fixed human principal, its credential, and the one-time claim marker in
// one transaction so MEMENTO_LAN_SETUP can issue a replacement. Call it only
// after stopping the service and taking a backup.
func (s *Store) ResetHumanAdminSetup(ctx context.Context) (bool, error) {
	var removed bool
	err := s.writeTransaction(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM access_principals WHERE name=?)", HumanAdmin).Scan(&exists); err != nil {
			return err
		}
		removed = exists
		if _, err := tx.ExecContext(ctx, "DELETE FROM access_credentials WHERE principal_name=?", HumanAdmin); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM access_principals WHERE name=?", HumanAdmin); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM access_meta WHERE key=?", humanSetupMarker); err != nil {
			return err
		}
		return s.audit(ctx, tx, "operator-recovery", "principal.setup_reset", HumanAdmin, map[string]any{"principal_removed": exists})
	})
	return removed, err
}
