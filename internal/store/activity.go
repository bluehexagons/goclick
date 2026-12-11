package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"
)

const activitySchemaVersion = 12
const playerActivityColumns = "id,user_id,action,occurred_at,click_count"

// Keep the old definition for exact schema validation of versions 3–11.
const legacyPlayerActivityDDL = `CREATE TABLE player_activity (
	id INTEGER PRIMARY KEY,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	action TEXT NOT NULL CHECK (action IN ('signup', 'sign_in', 'click')),
	occurred_at TEXT NOT NULL,
	click_count INTEGER
)`

const legacyPlayerAccountsDDL = `CREATE INDEX player_activity_accounts ON player_activity(id DESC, user_id) WHERE action IN ('signup', 'sign_in')`

const playerActivitySchema = `CREATE TABLE IF NOT EXISTS player_activity (
	id INTEGER PRIMARY KEY,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	action TEXT NOT NULL CHECK (action IN ('signup', 'sign_in', 'sign_out', 'click', 'achievement')),
	occurred_at TEXT NOT NULL,
	click_count INTEGER,
	achievement_id TEXT,
	CHECK (CASE WHEN action='achievement' THEN
		typeof(achievement_id)='text' AND length(achievement_id)>0 AND click_count IS NULL
	ELSE achievement_id IS NULL END)
);
`

const playerActivityBaseIndexes = `
CREATE INDEX IF NOT EXISTS player_activity_user_time ON player_activity(user_id, id DESC);
CREATE INDEX IF NOT EXISTS player_activity_time ON player_activity(occurred_at);
CREATE INDEX IF NOT EXISTS player_activity_sign_in ON player_activity(user_id, occurred_at DESC) WHERE action='sign_in';
`

const playerActivityIndexes = playerActivityBaseIndexes + `
CREATE INDEX IF NOT EXISTS player_activity_accounts ON player_activity(id DESC, user_id) WHERE action IN ('signup', 'sign_in', 'sign_out');
CREATE INDEX IF NOT EXISTS player_activity_achievements ON player_activity(id DESC, user_id) WHERE action='achievement';
CREATE UNIQUE INDEX IF NOT EXISTS player_activity_achievement_once ON player_activity(user_id, achievement_id) WHERE action='achievement';
`

func (s *Store) RecordSignOut(ctx context.Context, userID int64, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO player_activity(user_id,action,occurred_at) VALUES (?, 'sign_out', ?)`, userID, formatTime(now))
	return err
}

func migratePlayerActivity(ctx context.Context, tx *sql.Tx) error {
	// Free the old index pages before the copy. Create new indexes after the
	// old table has been dropped so their names are free and SQLite can build
	// them in bulk.
	_, err := tx.ExecContext(ctx, `
		DROP INDEX IF EXISTS player_activity_user_time;
		DROP INDEX IF EXISTS player_activity_time;
		DROP INDEX IF EXISTS player_activity_sign_in;
		DROP INDEX IF EXISTS player_activity_accounts;
		ALTER TABLE player_activity RENAME TO previous_player_activity;
		`+playerActivitySchema+`
		INSERT INTO player_activity (`+playerActivityColumns+`)
			SELECT `+playerActivityColumns+` FROM previous_player_activity;
		DROP TABLE previous_player_activity;
	`)
	return err
}

func validateAchievementActivity(ctx context.Context, db *sql.DB) error {
	rows, err := db.QueryContext(ctx, `SELECT DISTINCT achievement_id FROM player_activity WHERE action='achievement'`)
	if err != nil {
		return err
	}
	defer rows.Close()
	known := (Counters{}).badgeStatuses()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		if !slices.ContainsFunc(known[:], func(badge badgeStatus) bool { return badge.id == id }) {
			return errors.New("backup contains an unknown activity achievement")
		}
	}
	return rows.Err()
}

type Activity struct {
	ID            int64  `json:"id,string"`
	UserID        int64  `json:"user_id,string"`
	Username      string `json:"username"`
	Action        string `json:"action"`
	OccurredAt    string `json:"occurred_at"`
	ClickCount    *int64 `json:"click_count"`
	Clicks        int64  `json:"clicks,omitempty"`
	AchievementID string `json:"achievement_id,omitempty"`
}

type ActivityView string

const (
	ActivityRaw          ActivityView = "raw"
	ActivityAccounts     ActivityView = "accounts"
	ActivitySummary      ActivityView = "summary"
	ActivityAchievements ActivityView = "achievements"
)

type ActivityFilter struct {
	UserID int64
	View   ActivityView
	Now    time.Time
}

func (s *Store) Activity(ctx context.Context, filter ActivityFilter, limit, offset int) ([]Activity, int64, error) {
	if filter.UserID < 0 || limit < 1 || limit > 100 || offset < 0 {
		return nil, 0, errors.New("invalid activity query")
	}
	var conditions []string
	var args []any
	if filter.UserID != 0 {
		conditions = append(conditions, "user_id=?")
		args = append(args, filter.UserID)
	}
	selection, grouping, materialized := "id, 0 AS clicks", "", "NOT MATERIALIZED"
	switch filter.View {
	case "", ActivityRaw:
	case ActivityAccounts:
		conditions = append(conditions, "action IN ('signup', 'sign_in', 'sign_out')")
	case ActivityAchievements:
		conditions = append(conditions, "action='achievement'")
	case ActivitySummary:
		today := filter.Now.UTC().Truncate(24 * time.Hour)
		start := today.AddDate(0, 0, -6)
		conditions = append(conditions, "occurred_at>=? AND occurred_at<?")
		args = append(args, timestampDateFloor(start), timestampDateCeiling(today), utcDay(start), utcDay(today))
		selection = "MAX(id) AS id, CASE WHEN action='click' THEN COUNT(*) ELSE 0 END AS clicks"
		// The text range narrows the scan. Each group falls on a single UTC day,
		// so the exact range check only needs one timestamp from the group.
		grouping = ` GROUP BY user_id, action,
			CASE WHEN action='click' THEN goclick_utc_day(occurred_at) ELSE id END
			HAVING goclick_utc_day(occurred_at) BETWEEN ? AND ?`
		materialized = "MATERIALIZED"
	default:
		return nil, 0, errors.New("invalid activity view")
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}

	// Materialize the bounded summary once. For single events, let SQLite use
	// the relevant index directly for both the page and the count. The left
	// join returns a count even when the requested page is empty.
	rows, err := s.db.QueryContext(ctx, `WITH matching AS `+materialized+` (
		SELECT `+selection+` FROM player_activity`+where+grouping+`
	), page AS (
		SELECT id, clicks FROM matching ORDER BY id DESC LIMIT ? OFFSET ?
	)
	SELECT COALESCE(a.id,0), COALESCE(a.user_id,0), COALESCE(u.username,''),
		COALESCE(a.action,''), COALESCE(a.occurred_at,''), a.click_count, COALESCE(page.clicks,0),
		COALESCE(a.achievement_id,''), totals.total
	FROM (SELECT COUNT(*) AS total FROM matching) totals
	LEFT JOIN page ON true
	LEFT JOIN player_activity a ON a.id=page.id
	LEFT JOIN users u ON u.id=a.user_id
	ORDER BY page.id DESC`, append(args, limit, offset)...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]Activity, 0)
	var total int64
	for rows.Next() {
		var item Activity
		if err := rows.Scan(&item.ID, &item.UserID, &item.Username, &item.Action, &item.OccurredAt, &item.ClickCount, &item.Clicks, &item.AchievementID, &total); err != nil {
			return nil, 0, err
		}
		if item.Action != "" {
			items = append(items, item)
		}
	}
	return items, total, rows.Err()
}
