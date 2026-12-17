package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func adminFixture(t *testing.T) (*Store, User) {
	t.Helper()
	db := openTestStore(t)
	user := createTestUser(t, db, "operator_user")
	if err := db.SetAdmin(context.Background(), user.ID, true, time.Now()); err != nil {
		t.Fatal(err)
	}
	user, err := db.UserByID(context.Background(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	return db, user
}

func TestRecoveryTransactionsRejectChangedActor(t *testing.T) {
	for _, change := range []string{"password", "role"} {
		t.Run(change, func(t *testing.T) {
			db, actor := adminFixture(t)
			ctx := context.Background()
			now := time.Now()
			snapshot, err := db.Backup(ctx, t.TempDir(), "before")
			if err != nil {
				t.Fatal(err)
			}
			if change == "password" {
				err = db.SetPassword(ctx, actor.ID, "replacement-password", now)
			} else {
				second := createTestUser(t, db, "other_admin")
				if err := db.SetAdmin(ctx, second.ID, true, now); err != nil {
					t.Fatal(err)
				}
				err = db.SetAdmin(ctx, actor.ID, false, now)
			}
			if err != nil {
				t.Fatal(err)
			}
			recoveryDir := t.TempDir()
			_, err = db.Restore(ctx, snapshot, recoveryDir, actor, now)
			if !errors.Is(err, ErrCredentialsChanged) {
				t.Fatalf("stale actor accepted: %v", err)
			}
			if files, err := os.ReadDir(recoveryDir); err != nil || len(files) != 0 {
				t.Fatalf("stale actor created recovery snapshot: files=%d err=%v", len(files), err)
			}
			current, err := db.UserByID(ctx, actor.ID)
			if err != nil || (change == "role" && current.Admin) || (change == "password" && current.PasswordHash == actor.PasswordHash) {
				t.Fatalf("revocation was overwritten: %+v %v", current, err)
			}
		})
	}
}

func TestAdminGrantRevokesSessionsAndProtectsLastAdmin(t *testing.T) {
	db := openTestStore(t)
	user := createTestUser(t, db, "promoted")
	ctx := context.Background()
	now := time.Now()
	token := []byte("existing session")
	if err := db.CreateSession(ctx, token, user.ID, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if err := db.SetAdmin(ctx, user.ID, true, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UserBySession(ctx, token, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("promotion retained session: %v", err)
	}
	if err := db.SetAdmin(ctx, user.ID, false, now); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("last admin revocation: %v", err)
	}
	second := createTestUser(t, db, "second_admin")
	if err := db.SetAdmin(ctx, second.ID, true, now); err != nil {
		t.Fatal(err)
	}
	other, err := Open(dbPath(t, db))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	results := make(chan error, 2)
	var wg sync.WaitGroup
	wg.Go(func() { results <- db.SetAdmin(ctx, user.ID, false, now) })
	wg.Go(func() { results <- other.SetAdmin(ctx, second.ID, false, now) })
	wg.Wait()
	close(results)
	success, denied := 0, 0
	for err := range results {
		if err == nil {
			success++
		} else if errors.Is(err, ErrLastAdmin) {
			denied++
		} else {
			t.Fatal(err)
		}
	}
	if success != 1 || denied != 1 {
		t.Fatalf("concurrent revocations: success=%d denied=%d", success, denied)
	}
}

func dbPath(t *testing.T, db *Store) string {
	t.Helper()
	var seq int
	var name, path string
	if err := db.db.QueryRow(`PRAGMA database_list`).Scan(&seq, &name, &path); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAdminStatsAndActivity(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	now := time.Now().UTC()
	player := createTestUser(t, db, "ordinary_player")
	for range 3 {
		if _, err := db.Increment(ctx, player.ID, now); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.CreateSession(ctx, []byte("admin session"), user.ID, now.Add(24*time.Hour), now); err != nil {
		t.Fatal(err)
	}
	stats, err := db.AdminOverview(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if stats.Players != 2 || stats.Admins != 1 || stats.Clicks != 3 || stats.Clicks24h != 3 || stats.ActivePlayers != 1 || len(stats.Daily) != 7 || stats.Daily[6].Clicks != 3 {
		t.Fatalf("stats: %+v", stats)
	}
	items, total, err := db.ListPlayers(ctx, "ordinary_", "clicks", 25, 0)
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(items) != 1 || items[0].Clicks != 3 {
		t.Fatalf("players: %+v total=%d", items, total)
	}
	events, total, err := db.Activity(ctx, ActivityFilter{UserID: player.ID}, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	if total != 5 || len(events) != 2 || events[0].Action != "click" || *events[0].ClickCount != 3 {
		t.Fatalf("activity: %+v total=%d", events, total)
	}
	if _, err := db.UserBySession(ctx, []byte("admin session"), now.Add(12*time.Hour)); err != nil {
		t.Fatalf("valid admin session rejected after eight hours: %v", err)
	}
	if _, err := db.UserBySession(ctx, []byte("admin session"), now.Add(24*time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired admin session accepted: %v", err)
	}
}

func TestActivitySummaryGroupsRecordedClicksByPlayerAndUTCDay(t *testing.T) {
	db, first := adminFixture(t)
	second := createTestUser(t, db, "another_player")
	ctx := context.Background()
	now := time.Date(2025, 11, 8, 12, 0, 0, 0, time.UTC)
	if _, err := db.db.Exec(`INSERT INTO player_activity(id,user_id,action,occurred_at,click_count) VALUES
		(100,?,'click','2025-11-02T00:00:00+01:00',50),
		(101,?,'click','2025-11-01T23:45:00-01:00',51),
		(102,?,'click','2025-11-02 01:00:00',1),
		(103,?,'sign_in','2025-11-02T02:00:00Z',NULL),
		(104,?,'click','2025-11-02T03:00:00Z',52),
		(105,?,'click','2025-11-03T00:00:00Z',53),
		(106,?,'click','2025-11-09T00:00:00Z',54)`,
		first.ID, first.ID, second.ID, first.ID, first.ID, first.ID, first.ID); err != nil {
		t.Fatal(err)
	}

	filter := ActivityFilter{View: ActivitySummary, Now: now}
	items, total, err := db.Activity(ctx, filter, 2, 0)
	if err != nil || total != 4 || len(items) != 2 ||
		items[0].ID != 105 || items[0].Clicks != 1 ||
		items[1].ID != 104 || items[1].Clicks != 2 || items[1].ClickCount == nil || *items[1].ClickCount != 52 {
		t.Fatalf("first page = %+v, total %d, err %v", items, total, err)
	}
	items, total, err = db.Activity(ctx, filter, 2, 2)
	if err != nil || total != 4 || len(items) != 2 ||
		items[0].Action != "sign_in" || items[0].Clicks != 0 ||
		items[1].UserID != second.ID || items[1].Clicks != 1 {
		t.Fatalf("second page = %+v, total %d, err %v", items, total, err)
	}
	filter.UserID = first.ID
	items, total, err = db.Activity(ctx, filter, 2, 4)
	if err != nil || total != 3 || len(items) != 0 {
		t.Fatalf("past last page = %+v, total %d, err %v", items, total, err)
	}
}

func TestBackupRestorePreservesDataAndRevokesSessions(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	now := time.Now().UTC()
	legacy := seedArchivedPlayer(t, db, user.PasswordHash)
	original, err := db.Increment(ctx, user.ID, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`INSERT INTO rails_entities(id,user_id,kind,count,created_at,updated_at) VALUES(11,?,'custom_bonus',7,?,?),(12,?,NULL,NULL,?,?)`, user.ID, formatTime(now), formatTime(now), user.ID, formatTime(now), formatTime(now)); err != nil {
		t.Fatal(err)
	}
	if err := db.CreateSession(ctx, []byte("old token"), user.ID, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "saved")
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(snapshot)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("snapshot permissions: %v %v", info, err)
	}
	if _, err := db.Increment(ctx, user.ID, now.AddDate(0, 0, 1)); err != nil {
		t.Fatal(err)
	}
	createTestUser(t, db, "after_backup")
	result, err := db.Restore(ctx, snapshot, t.TempDir(), user, now)
	if err != nil {
		t.Fatal(err)
	}
	if result.Users != 2 || result.Entities != 4 || !strings.HasPrefix(result.RecoveryBackup, "pre-restore-") {
		t.Fatalf("restore: %+v", result)
	}
	restored, err := db.UserByID(ctx, user.ID)
	if err != nil || restored.PasswordHash != user.PasswordHash || !restored.Admin || !restored.CreatedAt.Equal(user.CreatedAt) {
		t.Fatalf("restored user: %+v %v", restored, err)
	}
	counters, err := db.CurrentCounters(ctx, user.ID)
	if err != nil || counters.Clicks != 1 || counters.Progress != original.Progress || counters.Achievements != original.Achievements {
		t.Fatalf("restored counters: %+v %v", counters, err)
	}
	entities, total, err := db.ArchivedEntities(ctx, user.ID, 25, 0)
	if err != nil || total != 2 || entities[1].Kind != nil || entities[1].Count != nil || *entities[0].Kind != "custom_bonus" {
		t.Fatalf("archive: %+v %v", entities, err)
	}
	archived, err := db.UserByID(ctx, legacy.ID)
	if err != nil || archived != legacy {
		t.Fatalf("historical account changed: %+v %v", archived, err)
	}
	var payload string
	if err := db.db.QueryRow(`SELECT payload FROM rails_json_users WHERE user_id=?`, legacy.ID).Scan(&payload); err != nil || payload != historicalPlayerArchive {
		t.Fatalf("historical JSON archive changed: %q %v", payload, err)
	}
	legacyCounters, err := db.CurrentCounters(ctx, legacy.ID)
	if err != nil || legacyCounters.Clicks != 123 {
		t.Fatalf("historical progress changed: %+v %v", legacyCounters, err)
	}
	if _, err := db.UserBySession(ctx, []byte("old token"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("restored revoked session: %v", err)
	}
	audit, _, err := db.Audit(ctx, 25, 0)
	if err != nil || audit[0].Action != "backup_restore" {
		t.Fatalf("audit: %+v %v", audit, err)
	}
	// The uploaded original keeps its sessions and rows unchanged.
	raw, _, err := readOnlyDatabase(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	var count int
	if err := raw.QueryRow(`SELECT COUNT(*) FROM sessions`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("modified input backup: %d %v", count, err)
	}
}

func TestRestoreTransactionFailurePreservesLiveData(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	snapshot, err := db.Backup(ctx, t.TempDir(), "good")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Increment(ctx, user.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`CREATE TRIGGER fail_restore BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT,'forced restore failure'); END`); err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	result, err := db.Restore(ctx, snapshot, directory, user, time.Now())
	if err == nil {
		t.Fatal("restore unexpectedly succeeded")
	}
	if result.RecoveryBackup == "" {
		t.Fatal("failure omitted recovery snapshot")
	}
	if _, err := os.Stat(filepath.Join(directory, result.RecoveryBackup)); err != nil {
		t.Fatal(err)
	}
	counters, err := db.CurrentCounters(ctx, user.ID)
	if err != nil || counters.Clicks != 1 {
		t.Fatalf("failed restore changed counters: %+v %v", counters, err)
	}
	if _, err := db.UserByID(ctx, user.ID); err != nil {
		t.Fatal("failed restore removed live user", err)
	}
}

func TestRestoreRejectsUntrustedAndInvalidBackups(t *testing.T) {
	for _, test := range []struct{ name, sql string }{
		{"trigger", `CREATE TRIGGER uploaded AFTER INSERT ON users BEGIN DELETE FROM counters; END`},
		{"system-prefix lookalike trigger", `CREATE TRIGGER sqlitex_hidden AFTER UPDATE ON counters BEGIN SELECT 1; END`},
		{"uppercase system-prefix lookalike trigger", `CREATE TRIGGER SQLITEX_hidden AFTER UPDATE ON counters BEGIN SELECT 1; END`},
		{"view", `CREATE VIEW uploaded AS SELECT * FROM users`},
		{"extra table", `CREATE TABLE uploaded(value TEXT)`},
		{"future schema", `PRAGMA user_version=999`},
		{"unknown achievement", `UPDATE player_activity SET achievement_id='unknown-badge' WHERE action='achievement'`},
		{"Go Click schema zero", `PRAGMA user_version=0`},
		{"no administrator", `UPDATE users SET admin=0`},
		{"bad credentials", `UPDATE users SET password_hash='malformed'`},
		{"bad timestamp", `UPDATE counters SET last_clicked_at='invalid'`},
		{"invalid counter type", `UPDATE counters SET click_count='not a number'`},
		{"orphan", `PRAGMA foreign_keys=OFF; INSERT INTO counters(user_id) VALUES(999)`},
		{"bad JSON archive", `INSERT INTO rails_json_users VALUES (1,'{"id":1,"entities":"invalid"}')`},
	} {
		t.Run(test.name, func(t *testing.T) {
			db, user := adminFixture(t)
			ctx := context.Background()
			if _, err := db.Increment(ctx, user.ID, time.Now()); err != nil {
				t.Fatal(err)
			}
			snapshot, err := db.Backup(ctx, t.TempDir(), "invalid")
			if err != nil {
				t.Fatal(err)
			}
			raw, err := sql.Open("sqlite", snapshot)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := raw.Exec(test.sql); err != nil {
				t.Fatal(err)
			}
			raw.Close()
			if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, time.Now()); !errors.Is(err, ErrInvalidBackup) {
				t.Fatalf("accepted invalid backup: %v", err)
			}
			counters, err := db.CurrentCounters(ctx, user.ID)
			if err != nil || counters.Clicks != 1 {
				t.Fatalf("invalid upload changed live database: %+v %v", counters, err)
			}
		})
	}
}

func TestVersionTwoBackupCanBeRestored(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	snapshot, err := db.Backup(ctx, t.TempDir(), "v2")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`DROP TABLE server_keys; DROP TABLE click_sound_profiles; DROP TABLE button_achievements; DROP TABLE click_achievements; DROP TABLE click_progress; DROP TABLE player_activity; DROP TABLE admin_audit; DROP TABLE rails_json_users; PRAGMA user_version=2`); err != nil {
		t.Fatal(err)
	}
	raw.Close()
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Increment(ctx, user.ID, time.Now()); err != nil {
		t.Fatal("v2 restore lost current schema", err)
	}
}

func TestVersionThreeBackupCanBeRestored(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	snapshot, err := db.Backup(ctx, t.TempDir(), "v3")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	prepareLegacyActivity(t, raw)
	if _, err := raw.Exec(`DROP TABLE server_keys; DROP TABLE click_sound_profiles; DROP TABLE button_achievements; DROP TABLE click_achievements; DROP TABLE click_progress; DROP TABLE rails_json_users; DROP INDEX player_activity_sign_in; DROP INDEX player_activity_accounts; PRAGMA user_version=3`); err != nil {
		t.Fatal(err)
	}
	raw.Close()
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, time.Now()); err != nil {
		t.Fatal(err)
	}
	var version int
	if err := db.db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil || version != schemaVersion {
		t.Fatal("restore downgraded the live schema")
	}
}

func TestVersionFourBackupCanBeRestored(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	legacy := seedArchivedPlayer(t, db, user.PasswordHash)
	if _, err := db.Increment(ctx, user.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "v4")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	prepareLegacyActivity(t, raw)
	if _, err := raw.Exec(`DROP TABLE server_keys; DROP TABLE click_sound_profiles; DROP TABLE button_achievements; DROP TABLE click_achievements; DROP TABLE click_progress; DROP INDEX player_activity_sign_in; PRAGMA user_version=4`); err != nil {
		t.Fatal(err)
	}
	raw.Close()
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, time.Now()); err != nil {
		t.Fatal(err)
	}
	counters, err := db.Increment(ctx, user.ID, time.Now())
	if err != nil || counters.Clicks != 2 {
		t.Fatalf("v4 restore changed gameplay: %+v, %v", counters, err)
	}
	if _, err := db.AdminPlayer(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	entities, total, err := db.ArchivedEntities(ctx, 42, 25, 0)
	if err != nil || total != 2 || entities[0].Kind == nil || *entities[0].Kind != "special_achievement" ||
		entities[1].Kind != nil || entities[1].Count != nil {
		t.Fatalf("v4 restore changed lossless archive: %+v, %v", entities, err)
	}
	restored, err := db.UserByID(ctx, 42)
	if err != nil || restored.PasswordHash != legacy.PasswordHash || restored.ID != legacy.ID || restored.CreatedAt != legacy.CreatedAt {
		t.Fatal("v4 restore changed migrated account credentials or identity")
	}
}

func TestActivityFilteringAndSignInSurviveVersionFourUpgrade(t *testing.T) {
	db := openTestStore(t)
	ctx := context.Background()
	first := createTestUser(t, db, "history_first")
	second := createTestUser(t, db, "history_second")
	now := time.Now().UTC().Truncate(time.Second)
	if err := db.CreateSession(ctx, []byte("first_session"), first.ID, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if err := db.CreateSession(ctx, []byte("older_session"), first.ID, now.Add(time.Hour), now.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	for i := range 5 {
		for _, user := range []User{first, second} {
			if _, err := db.Increment(ctx, user.ID, now.Add(time.Duration(i)*time.Second)); err != nil {
				t.Fatal(err)
			}
		}
	}
	path := dbPath(t, db)
	prepareLegacyActivity(t, db.db)
	if _, err := db.db.Exec(`DROP TABLE server_keys; DROP TABLE click_sound_profiles; DROP TABLE button_achievements; DROP TABLE click_achievements; DROP TABLE click_progress; DROP INDEX player_activity_sign_in; PRAGMA user_version=4`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	upgraded, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var version int
	if err := upgraded.db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil || version != schemaVersion {
		t.Fatalf("upgrade: version=%d, %v", version, err)
	}
	player, err := upgraded.AdminPlayer(ctx, first.ID)
	if err != nil || player.LastSignInAt == nil || *player.LastSignInAt != formatTime(now) {
		t.Fatalf("upgrade changed latest sign-in: %+v, %v", player, err)
	}
	if sessionUser, err := upgraded.UserBySession(ctx, []byte("first_session"), now); err != nil || sessionUser.ID != first.ID {
		t.Fatal("index upgrade invalidated an existing session", err)
	}
	items, total, err := upgraded.Activity(ctx, ActivityFilter{UserID: first.ID}, 2, 1)
	if err != nil || total != 8 || len(items) != 2 || items[0].UserID != first.ID || items[1].UserID != first.ID ||
		items[0].ClickCount == nil || *items[0].ClickCount != 4 || *items[1].ClickCount != 3 {
		t.Fatalf("filtered pagination: %+v, total=%d, %v", items, total, err)
	}
	_, total, err = upgraded.Activity(ctx, ActivityFilter{}, 25, 0)
	if err != nil || total != 14 {
		t.Fatalf("global history: total=%d, %v", total, err)
	}
	players, _, err := upgraded.ListPlayers(ctx, "history_", "username", 25, 0)
	if err != nil || len(players) != 2 || players[1].LastSignInAt != nil {
		t.Fatalf("player list: %+v, %v", players, err)
	}
}

func TestAuditRejectsInvalidBounds(t *testing.T) {
	db := openTestStore(t)
	ctx := context.Background()
	for _, tc := range [][2]int{{0, 0}, {-1, 0}, {101, 0}, {10, -1}} {
		if _, _, err := db.Audit(ctx, tc[0], tc[1]); err == nil {
			t.Fatalf("Audit(%d, %d) succeeded, want error", tc[0], tc[1])
		}
	}
}

func TestVersionElevenBackupRestoreAndConcurrentUpgrade(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	profile, _ := ParseClickSoundProfile("clack")
	if _, err := db.IncrementWithClickFeedback(ctx, user.ID, now, 0, profile); err != nil {
		t.Fatal(err)
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "v11")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	prepareLegacyActivity(t, raw)
	if _, err := raw.Exec(`DROP TABLE server_keys; PRAGMA user_version = 11`); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	token := []byte("live session")
	if err := db.CreateSession(ctx, token, user.ID, now.Add(time.Hour), now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UserBySession(ctx, token, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("v11 restore retained a live session: %v", err)
	}
	checkProgress := func(opened *Store) error {
		counters, err := opened.CurrentCounters(ctx, user.ID)
		if err != nil {
			return err
		}
		if counters.Clicks != 1 || counters.SoundProfiles != profile {
			return fmt.Errorf("v11 progress changed: clicks=%d profiles=%d", counters.Clicks, counters.SoundProfiles)
		}
		history, total, err := opened.Activity(ctx, ActivityFilter{UserID: user.ID}, 25, 0)
		if err != nil {
			return err
		}
		if total != 2 || len(history) != 2 || history[0].Action != "click" || history[1].Action != "signup" {
			return fmt.Errorf("v11 activity changed: total=%d, history=%+v", total, history)
		}
		return nil
	}
	if err := checkProgress(db); err != nil {
		t.Fatal(err)
	}

	const openers = 8
	start := make(chan struct{})
	results := make(chan error, openers)
	for range openers {
		go func() {
			<-start
			upgraded, err := Open(snapshot)
			if err != nil {
				results <- err
				return
			}
			results <- errors.Join(checkProgress(upgraded), upgraded.Close())
		}()
	}
	close(start)
	for range openers {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
}

func TestConcurrentWritesAcrossStoresWaitForLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "shared.db")
	first, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	admin := createTestUser(t, first, "primary_admin")
	if err := first.SetAdmin(context.Background(), admin.ID, true, time.Now()); err != nil {
		t.Fatal(err)
	}
	target := createTestUser(t, first, "player_user")
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	now := time.Now().UTC()
	wg.Go(func() {
		for i := range 20 {
			if _, err := first.Increment(context.Background(), target.ID, now.Add(time.Duration(i)*time.Millisecond)); err != nil {
				errs <- err
				return
			}
		}
	})
	wg.Go(func() {
		for i := range 20 {
			if err := second.SetAdmin(context.Background(), target.ID, i%2 == 0, now.Add(time.Duration(i)*time.Millisecond)); err != nil {
				errs <- err
				return
			}
		}
	})
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
}

func prepareLegacyActivity(t *testing.T, db *sql.DB) {
	t.Helper()
	if _, err := db.Exec(`
		ALTER TABLE player_activity RENAME TO current_player_activity;
		` + legacyPlayerActivityDDL + `;
		INSERT INTO player_activity (` + playerActivityColumns + `)
			SELECT ` + playerActivityColumns + ` FROM current_player_activity WHERE action IN ('signup', 'sign_in', 'click');
		DROP TABLE current_player_activity;
		` + playerActivityBaseIndexes + legacyPlayerAccountsDDL); err != nil {
		t.Fatal(err)
	}
}
