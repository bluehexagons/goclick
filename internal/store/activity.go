package store

import (
	"context"
	"errors"
	"strings"
	"time"
)

type Activity struct {
	ID         int64  `json:"id,string"`
	UserID     int64  `json:"user_id,string"`
	Username   string `json:"username"`
	Action     string `json:"action"`
	OccurredAt string `json:"occurred_at"`
	ClickCount *int64 `json:"click_count"`
	Clicks     int64  `json:"clicks,omitempty"`
}

type ActivityView string

const (
	ActivityRaw      ActivityView = "raw"
	ActivityAccounts ActivityView = "accounts"
	ActivitySummary  ActivityView = "summary"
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
		conditions = append(conditions, "action IN ('signup', 'sign_in')")
	case ActivitySummary:
		today := filter.Now.UTC().Truncate(24 * time.Hour)
		start := today.AddDate(0, 0, -6)
		conditions = append(conditions, "occurred_at>=? AND occurred_at<? AND goclick_utc_day(occurred_at) BETWEEN ? AND ?")
		args = append(args, timestampDateFloor(start), timestampDateCeiling(today), utcDay(start), utcDay(today))
		selection = "MAX(id) AS id, CASE WHEN action='click' THEN COUNT(*) ELSE 0 END AS clicks"
		grouping = ` GROUP BY user_id, action,
			CASE WHEN action='click' THEN goclick_utc_day(occurred_at) ELSE id END`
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
		COALESCE(a.action,''), COALESCE(a.occurred_at,''), a.click_count, COALESCE(page.clicks,0), totals.total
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
		if err := rows.Scan(&item.ID, &item.UserID, &item.Username, &item.Action, &item.OccurredAt, &item.ClickCount, &item.Clicks, &total); err != nil {
			return nil, 0, err
		}
		if item.Action != "" {
			items = append(items, item)
		}
	}
	return items, total, rows.Err()
}
