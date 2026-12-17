package store

import (
	"context"
	"crypto/rand"
	"fmt"
)

// Schema version 13 keeps server signing keys with the data they protect, so
// restarts and other processes using the same database accept the same tokens.
const serverKeySchemaVersion = 13

const serverKeySize = 32

const loginDeviceKeyName = "login_device"

var serverKeySchemaTable = schemaTable{"server_keys", []string{"name", "value"}}

const serverKeySchema = `
CREATE TABLE IF NOT EXISTS server_keys (
	name TEXT PRIMARY KEY,
	value BLOB NOT NULL CHECK (typeof(value)='blob' AND length(value)=32)
);
`

// LoginDeviceKey returns the key that signs login-device cookies, creating it
// on first use. Restore keeps the live key: like sessions, keys are never
// imported from an uploaded snapshot.
func (s *Store) LoginDeviceKey(ctx context.Context) ([]byte, error) {
	return s.serverKey(ctx, loginDeviceKeyName)
}

func (s *Store) serverKey(ctx context.Context, name string) ([]byte, error) {
	candidate := make([]byte, serverKeySize)
	rand.Read(candidate) // crypto/rand.Read does not return errors.
	// Concurrent first uses keep whichever key was inserted first.
	if _, err := s.db.ExecContext(ctx, `INSERT INTO server_keys(name,value) VALUES (?,?) ON CONFLICT(name) DO NOTHING`, name, candidate); err != nil {
		return nil, fmt.Errorf("create %s key: %w", name, err)
	}
	var key []byte
	if err := s.db.QueryRowContext(ctx, `SELECT value FROM server_keys WHERE name=?`, name).Scan(&key); err != nil {
		return nil, fmt.Errorf("read %s key: %w", name, err)
	}
	if len(key) != serverKeySize {
		return nil, fmt.Errorf("%s key has %d bytes, want %d", name, len(key), serverKeySize)
	}
	return key, nil
}
