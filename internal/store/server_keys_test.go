package store

import (
	"bytes"
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestLoginDeviceKeyPersistsAcrossStores(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "keys.db")
	stores := make([]*Store, 2)
	for i := range stores {
		opened, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		stores[i] = opened
	}
	// Processes sharing a database agree on the key created by the first use.
	keys := make(chan []byte, 8)
	errs := make(chan error, 8)
	for i := range 8 {
		go func() {
			key, err := stores[i%2].LoginDeviceKey(ctx)
			keys <- key
			errs <- err
		}()
	}
	var first []byte
	for range 8 {
		key := <-keys
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
		if len(key) != serverKeySize {
			t.Fatalf("key length = %d, want %d", len(key), serverKeySize)
		}
		if first == nil {
			first = key
		} else if !bytes.Equal(key, first) {
			t.Fatal("concurrent first uses produced different keys")
		}
	}
	for _, opened := range stores {
		if err := opened.Close(); err != nil {
			t.Fatal(err)
		}
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	key, err := reopened.LoginDeviceKey(ctx)
	if err != nil || !bytes.Equal(key, first) {
		t.Fatalf("key changed after reopening: %v", err)
	}
}

func TestRestoreKeepsLiveLoginDeviceKey(t *testing.T) {
	ctx := context.Background()
	db, user := adminFixture(t)
	live, err := db.LoginDeviceKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "keys")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	_, err = raw.Exec(`UPDATE server_keys SET value=zeroblob(32) WHERE name='login_device'`)
	if closeErr := raw.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, time.Now()); err != nil {
		t.Fatal(err)
	}
	key, err := db.LoginDeviceKey(ctx)
	if err != nil || !bytes.Equal(key, live) {
		t.Fatalf("restore replaced the live key: %v", err)
	}
}

func TestVersionTwelveBackupRestoresAndUpgrades(t *testing.T) {
	ctx := context.Background()
	db, user := adminFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	if _, err := db.Increment(ctx, user.ID, now); err != nil {
		t.Fatal(err)
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "v12")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	_, err = raw.Exec(`DROP TABLE server_keys; PRAGMA user_version = 12`)
	if closeErr := raw.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, now); err != nil {
		t.Fatal(err)
	}
	if counters, err := db.CurrentCounters(ctx, user.ID); err != nil || counters.Clicks != 1 {
		t.Fatalf("v12 restore counters = %+v, %v", counters, err)
	}
	upgraded, err := Open(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var version int
	if err := upgraded.db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil || version != schemaVersion {
		t.Fatalf("upgraded version = %d, %v", version, err)
	}
	if key, err := upgraded.LoginDeviceKey(ctx); err != nil || len(key) != serverKeySize {
		t.Fatalf("upgraded key = %d bytes, %v", len(key), err)
	}
	if counters, err := upgraded.CurrentCounters(ctx, user.ID); err != nil || counters.Clicks != 1 {
		t.Fatalf("upgraded counters = %+v, %v", counters, err)
	}
}

func TestServerKeysRejectWrongSizes(t *testing.T) {
	db := openTestStore(t)
	for _, value := range []string{`zeroblob(16)`, `randomblob(33)`, `'thirty-two characters of text!!!'`} {
		if _, err := db.db.Exec(`INSERT INTO server_keys(name,value) VALUES ('login_device',` + value + `)`); err == nil {
			t.Fatalf("stored key %s", value)
		}
	}
	if key, err := db.LoginDeviceKey(context.Background()); err != nil || len(key) != serverKeySize {
		t.Fatalf("key after rejected writes = %d bytes, %v", len(key), err)
	}
}
