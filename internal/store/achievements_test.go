package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"testing"
	"time"
)

func TestAccountBadgeIDsMatchOfflineFixtures(t *testing.T) {
	raw, err := os.ReadFile("testdata/achievement-badges.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []struct {
		Counters
		Name   string
		Earned []string
	}
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range fixtures {
		t.Run(fixture.Name, func(t *testing.T) {
			if got := fixture.EarnedBadgeIDs(); !slices.Equal(got, fixture.Earned) {
				t.Fatalf("earned badges = %v, want %v", got, fixture.Earned)
			}
		})
	}
}

func TestCalendarAchievementPeriods(t *testing.T) {
	var a ClickAchievements
	sunday := time.Date(2026, 1, 25, 21, 0, 0, 0, time.UTC)
	a.record(nil, sunday, 99)
	if a.Earned != 0 {
		t.Fatalf("99 clicks earned a badge: %+v", a)
	}
	a.record(&sunday, sunday, 1)
	late := sunday.Add(time.Hour)
	a.record(&sunday, late, 1000)
	lastHour := late.Add(time.Hour)
	a.record(&late, lastHour, 3898)
	if a.Earned != century|fourDigits|threeVisits {
		t.Fatalf("Sunday milestones: %+v", a)
	}
	monday := lastHour.Add(time.Hour)
	a.record(&lastHour, monday, 1)
	if a.DayClicks != 1 || a.WeekClicks != 1 || a.MonthClicks != 4999 || a.Hours != 1 {
		t.Fatalf("midnight Monday should reset only day and week: %+v", a)
	}
	a.record(&monday, monday, 1)
	february := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	a.record(&monday, february, 1)
	if a.MonthClicks != 1 || a.WeekClicks != 3 || a.Earned != 15 || a.ActiveDays != 3 || a.ActiveMonths != 2 {
		t.Fatalf("first of February should reset the month and keep all badges: %+v", a)
	}
}

func TestSchemaSixAchievementBackfillAndRestore(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 1, 5, 5, 2, 0, 0, time.UTC)
	for _, at := range []time.Time{now.Add(-4 * time.Hour), now.Add(-3 * time.Hour), now} {
		if _, err := db.Increment(ctx, user.ID, at); err != nil {
			t.Fatal(err)
		}
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "v6")
	if err != nil {
		t.Fatal(err)
	}
	old, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	prepareLegacyActivity(t, old)
	if _, err := old.Exec(`DROP TABLE server_keys; DROP TABLE click_sound_profiles; DROP TABLE button_achievements; DROP TABLE click_achievements; PRAGMA user_version=6`); err != nil {
		old.Close()
		t.Fatal(err)
	}
	if _, err := old.Exec(`
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<97)
		INSERT INTO player_activity(user_id,action,occurred_at)
		SELECT ?1,'click','2026-01-05T06:00:00+01:00' FROM n`, user.ID); err != nil {
		old.Close()
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Increment(ctx, user.ID, now.AddDate(0, 0, 1)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, now.AddDate(0, 0, 2)); err != nil {
		t.Fatal(err)
	}
	read, err := db.CurrentCounters(ctx, user.ID)
	if err != nil || read.Achievements.Earned != century|threeVisits || read.Achievements.DayClicks != 100 ||
		read.Achievements.Hours != (1<<1)|(1<<2)|(1<<5) || read.Achievements.ActiveDays != 1 {
		t.Fatalf("restored historical achievements: %+v, %v", read.Achievements, err)
	}
	clicked, err := db.Increment(ctx, user.ID, now.AddDate(0, 0, 1))
	if err != nil || clicked.Achievements.Earned != read.Achievements.Earned || clicked.Achievements.ActiveDays != 2 {
		t.Fatalf("click after backfill: %+v, %v", clicked.Achievements, err)
	}
	_, total, err := db.Activity(ctx, ActivityFilter{View: ActivityAchievements}, 25, 0)
	if err != nil || total != 0 {
		t.Fatalf("backfilled achievements got activity timestamps: total %d, error %v", total, err)
	}
}

func TestButtonAchievementsSurviveNativeBackupRestore(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 1, 5, 5, 2, 0, 0, time.UTC)
	for range 2 {
		got, err := db.RecordButtonAchievement(ctx, user.ID, ReconnectedPlug, now)
		if err != nil || got != ReconnectedPlug {
			t.Fatalf("record reconnect = %d, %v", got, err)
		}
	}
	before, err := db.CurrentCounters(ctx, user.ID)
	if err != nil || before.Exists || !slices.Equal(before.EarnedBadgeIDs(), []string{"live-wire"}) {
		t.Fatalf("badge before playing = %+v, %v", before, err)
	}
	for _, socket := range []ButtonAchievements{TopSocket, BottomSocket} {
		if _, err := db.RecordButtonAchievement(ctx, user.ID, ReconnectedPlug|socket, now); err != nil {
			t.Fatal(err)
		}
	}
	clicked, err := db.IncrementWithButtonAchievements(ctx, user.ID, now, ClickButtonAchievementMask)
	if err != nil || clicked.Clicks != 1 || clicked.ButtonAchievements != ReconnectedPlug|ClickButtonAchievementMask|bothSockets {
		t.Fatalf("save click with gestures = %+v, %v", clicked, err)
	}
	snapshot, err := db.Backup(ctx, t.TempDir(), "hardware")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.RecordButtonAchievement(ctx, user.ID, ResetOutlet, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, now); err != nil {
		t.Fatal(err)
	}
	after, err := db.CurrentCounters(ctx, user.ID)
	if err != nil || after.Clicks != 1 ||
		!slices.Equal(after.EarnedBadgeIDs(), []string{"gone-click", "live-wire", "hanging-loose", "rebound", "hold-that-thought", "off-grid", "parallel-outlet"}) {
		t.Fatalf("restored button achievements = %+v, %v", after, err)
	}
	events, total, err := db.Activity(ctx, ActivityFilter{UserID: user.ID, View: ActivityAchievements}, 25, 0)
	var unlocked []string
	for _, event := range events {
		if event.Action != "achievement" || event.OccurredAt != formatTime(now) || event.ClickCount != nil {
			t.Fatalf("restored activity: %+v", event)
		}
		unlocked = append(unlocked, event.AchievementID)
	}
	if err != nil || total != 7 || !slices.Equal(unlocked, []string{"off-grid", "hold-that-thought", "rebound", "hanging-loose", "gone-click", "parallel-outlet", "live-wire"}) {
		t.Fatalf("restored unlock history = %v, total %d, error %v", unlocked, total, err)
	}

	old, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	prepareLegacyActivity(t, old)
	if _, err := old.Exec(`DROP TABLE server_keys; DROP TABLE click_sound_profiles; DROP TABLE button_achievements; PRAGMA user_version=7`); err != nil {
		old.Close()
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, now); err != nil {
		t.Fatal(err)
	}
	after, err = db.CurrentCounters(ctx, user.ID)
	if err != nil || after.Clicks != 1 || after.ButtonAchievements != 0 {
		t.Fatalf("schema 7 restore with no button achievements = %+v, %v", after, err)
	}
}

func TestAchievementActivityFailureRollsBackUnlock(t *testing.T) {
	db, user := adminFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 1, 5, 5, 2, 0, 0, time.UTC)
	if _, err := db.db.Exec(`CREATE TRIGGER fail_achievement_activity BEFORE INSERT ON player_activity
		WHEN NEW.action='achievement' BEGIN SELECT RAISE(ABORT, 'activity unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Increment(ctx, user.ID, now); err == nil {
		t.Fatal("click unexpectedly succeeded")
	}
	if _, err := db.RecordButtonAchievement(ctx, user.ID, ResetOutlet, now); err == nil {
		t.Fatal("standalone unlock unexpectedly succeeded")
	}
	state, err := db.CurrentCounters(ctx, user.ID)
	if err != nil || state.Exists || len(state.EarnedBadgeIDs()) != 0 {
		t.Fatalf("failed activity left changes: %+v, %v", state, err)
	}
	events, total, err := db.Activity(ctx, ActivityFilter{UserID: user.ID}, 25, 0)
	if err != nil || total != 1 || len(events) != 1 || events[0].Action != "signup" {
		t.Fatalf("failed activity left log rows: %+v, %d, %v", events, total, err)
	}
}

func TestOlderButtonAchievementsRestoreAndMigrate(t *testing.T) {
	for _, test := range []struct {
		version   int
		maxMask   int
		clickBits ButtonAchievements
	}{
		{8, 7, SlackCordClick},
		{9, 31, SlackCordClick | Rebound | HoldThatThought},
		{10, 255, SlackCordClick | Rebound | OffGrid},
	} {
		t.Run(fmt.Sprintf("schema-%d", test.version), func(t *testing.T) {
			db, user := adminFixture(t)
			ctx := context.Background()
			now := time.Date(2026, 1, 5, 5, 2, 0, 0, time.UTC)
			if _, err := db.RecordButtonAchievement(ctx, user.ID, ReconnectedPlug, now); err != nil {
				t.Fatal(err)
			}
			if _, err := db.IncrementWithButtonAchievements(ctx, user.ID, now, test.clickBits); err != nil {
				t.Fatal(err)
			}
			snapshot, err := db.Backup(ctx, t.TempDir(), "older-schema")
			if err != nil {
				t.Fatal(err)
			}
			old, err := sql.Open("sqlite", snapshot)
			if err != nil {
				t.Fatal(err)
			}
			prepareLegacyActivity(t, old)
			_, err = old.Exec(fmt.Sprintf(`
ALTER TABLE button_achievements RENAME TO saved_button_achievements;
CREATE TABLE button_achievements (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  earned INTEGER NOT NULL CHECK (earned BETWEEN 1 AND %d)
);
INSERT INTO button_achievements SELECT user_id, earned FROM saved_button_achievements;
DROP TABLE saved_button_achievements;
DROP TABLE server_keys; DROP TABLE click_sound_profiles;
PRAGMA user_version=%d;
`, test.maxMask, test.version))
			if closeErr := old.Close(); closeErr != nil {
				t.Fatal(closeErr)
			}
			if err != nil {
				t.Fatal(err)
			}

			if _, err := db.Restore(ctx, snapshot, t.TempDir(), user, now); err != nil {
				t.Fatal(err)
			}
			restored, err := db.CurrentCounters(ctx, user.ID)
			if err != nil || restored.Clicks != 1 || restored.ButtonAchievements != ReconnectedPlug|test.clickBits {
				t.Fatalf("restored progress = %+v, %v", restored, err)
			}
			migrated, err := Open(snapshot)
			if err != nil {
				t.Fatal(err)
			}
			defer migrated.Close()
			clicked, err := migrated.IncrementWithButtonAchievements(ctx, user.ID, now, OffGrid)
			if err != nil || clicked.Clicks != 2 || clicked.ButtonAchievements != ReconnectedPlug|test.clickBits|OffGrid {
				t.Fatalf("migrated progress = %+v, %v", clicked, err)
			}
		})
	}
}
