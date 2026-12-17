package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

var ErrLastAdmin = errors.New("cannot revoke the last administrator")

func (s *Store) UserByUsername(ctx context.Context, username string) (User, error) {
	return scanUser(s.db.QueryRowContext(ctx, `SELECT id,username,email,password_hash,admin,created_at,updated_at FROM users WHERE username=?`, username))
}

func allSchemaTables(version int) []schemaTable {
	tables := append([]schemaTable{}, coreSchemaTables...)
	activityColumns := strings.Split(playerActivityColumns, ",")
	if version >= activitySchemaVersion {
		activityColumns = append(activityColumns, "achievement_id")
	}
	tables = append(tables, archiveSchemaTable,
		schemaTable{"player_activity", activityColumns},
		schemaTable{"admin_audit", []string{"id", "actor_id", "actor_username", "action", "target_user_id", "result", "details", "occurred_at"}})
	if version >= 4 {
		tables = append(tables, schemaTable{"rails_json_users", []string{"user_id", "payload"}})
	}
	if version >= 6 {
		tables = append(tables, progressSchemaTable)
	}
	if version >= 7 {
		tables = append(tables, achievementSchemaTable)
	}
	if version >= 8 {
		tables = append(tables, buttonAchievementSchemaTable)
	}
	if version >= 11 {
		tables = append(tables, soundProfileSchemaTable)
	}
	if version >= serverKeySchemaVersion {
		tables = append(tables, serverKeySchemaTable)
	}
	return tables
}

// SetAdmin is an operator-only operation. Revoking sessions requires a fresh
// sign-in after either promotion or demotion, including for the first admin.
func (s *Store) SetAdmin(ctx context.Context, userID int64, admin bool, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Take the SQLite writer lock before checking the last-admin invariant.
	result, err := tx.ExecContext(ctx, `UPDATE users SET updated_at = updated_at WHERE id = ?`, userID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrNotFound
	}
	var current bool
	if err := tx.QueryRowContext(ctx, `SELECT admin FROM users WHERE id = ?`, userID).Scan(&current); err != nil {
		return err
	}
	if current == admin {
		return nil
	}
	if !admin {
		var admins int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE admin = 1`).Scan(&admins); err != nil {
			return err
		}
		if admins <= 1 {
			return ErrLastAdmin
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET admin = ?, updated_at = ? WHERE id = ?`, admin, formatTime(now), userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID); err != nil {
		return err
	}
	action := "admin_granted"
	if !admin {
		action = "admin_revoked"
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO admin_audit(actor_username,action,target_user_id,result,details,occurred_at) VALUES ('operator',?,?,'success','',?)`, action, userID, formatTime(now)); err != nil {
		return err
	}
	return tx.Commit()
}

type AdminPlayer struct {
	ID            int64   `json:"id,string"`
	Username      string  `json:"username"`
	Email         *string `json:"email"`
	Admin         bool    `json:"admin"`
	CreatedAt     string  `json:"created_at"`
	UpdatedAt     string  `json:"updated_at"`
	Clicks        int64   `json:"clicks"`
	DayStreak     int64   `json:"day_streak"`
	MonthStreak   int64   `json:"month_streak"`
	YearStreak    int64   `json:"year_streak"`
	LastClickedAt *string `json:"last_clicked_at"`
	LastSignInAt  *string `json:"last_sign_in_at"`
}

type AdminPlayerDetail struct {
	AdminPlayer
	Counters       Counters
	ActiveSessions int64
}

const adminPlayerSource = ` FROM users u LEFT JOIN counters c ON c.user_id=u.id`

// The latest instant is at least as recent as the raw maximum's instant.
// Bound the exact sort with the same partial index used to find that anchor.
const latestSignIn = `SELECT occurred_at FROM player_activity WHERE user_id=u.id AND action='sign_in'
	AND occurred_at >= (SELECT goclick_date_floor(MAX(occurred_at)) FROM player_activity
		WHERE user_id=u.id AND action='sign_in')
	ORDER BY goclick_time_key(occurred_at) DESC LIMIT 1`

const adminPlayersQuery = `SELECT u.id,u.username,u.email,u.admin,u.created_at,u.updated_at,
	COALESCE(c.click_count,0),COALESCE(c.day_streak,0),COALESCE(c.month_streak,0),COALESCE(c.year_streak,0),c.last_clicked_at,
	(` + latestSignIn + `)
` + adminPlayerSource

type DailyClicks struct {
	Date   string `json:"date"`
	Clicks int64  `json:"clicks"`
}

type Overview struct {
	Players        int64         `json:"players"`
	Admins         int64         `json:"admins"`
	Clicks         int64         `json:"clicks"`
	ActivePlayers  int64         `json:"active_players_24h"`
	ActiveSessions int64         `json:"active_sessions"`
	Clicks24h      int64         `json:"clicks_24h"`
	Daily          []DailyClicks `json:"daily_clicks"`
}

const overviewClickTimes = `SELECT occurred_at FROM player_activity
	WHERE action='click' AND occurred_at >= ?`

func (s *Store) AdminOverview(ctx context.Context, now time.Time) (Overview, error) {
	now = now.UTC()
	since := now.Add(-24 * time.Hour)
	var out Overview
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM users WHERE admin = 1),
		(SELECT COALESCE(SUM(click_count),0) FROM counters),
		(SELECT COUNT(*) FROM counters WHERE goclick_time_key(last_clicked_at) >= goclick_time_key(?)),
		(SELECT COUNT(*) FROM sessions WHERE expires_at > ?)`, formatTime(since), now.Unix()).Scan(&out.Players, &out.Admins, &out.Clicks, &out.ActivePlayers, &out.ActiveSessions)
	if err != nil {
		return out, err
	}
	startOfWeek := now.AddDate(0, 0, -6)
	firstDay := utcDay(startOfWeek)
	out.Daily = make([]DailyClicks, 7)
	for i := range out.Daily {
		out.Daily[i].Date = dateKey(startOfWeek.AddDate(0, 0, i))
	}
	// Both windows share the same indexed scan and exact timestamp parse.
	rows, err := tx.QueryContext(ctx, overviewClickTimes, timestampDateFloor(startOfWeek))
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return out, err
		}
		clicked, err := parseTime(raw)
		if err != nil {
			return out, err
		}
		if !clicked.Before(since) {
			out.Clicks24h++
		}
		if i := utcDay(clicked) - firstDay; i >= 0 && i < int64(len(out.Daily)) {
			out.Daily[i].Clicks++
		}
	}
	return out, rows.Err()
}

func (s *Store) ListPlayers(ctx context.Context, search, sort string, limit, offset int) ([]AdminPlayer, int64, error) {
	if limit < 1 || limit > 100 || offset < 0 {
		return nil, 0, errors.New("invalid player query")
	}
	var sortKey, direction string
	switch sort {
	case "recent":
		sortKey, direction = "goclick_time_key(c.last_clicked_at)", " DESC"
	case "clicks":
		sortKey, direction = "COALESCE(c.click_count,0)", " DESC"
	case "username":
		sortKey = "u.username"
	default:
		return nil, 0, errors.New("invalid player query")
	}
	order := " ORDER BY sort_key" + direction + ", u.id" + direction
	search = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search)
	pattern := "%" + search + "%"
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	var total int64
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE username LIKE ? ESCAPE '\' OR email LIKE ? ESCAPE '\'`, pattern, pattern).Scan(&total); err != nil {
		return nil, 0, err
	}
	// Resolve sign-ins only for the accounts on this page. When sorting by
	// recent activity, reuse the chronological key computed to select the page.
	rows, err := tx.QueryContext(ctx, `WITH page AS MATERIALIZED (
		SELECT u.id, `+sortKey+` AS sort_key`+adminPlayerSource+`
		WHERE u.username LIKE ? ESCAPE '\' OR u.email LIKE ? ESCAPE '\'`+order+` LIMIT ? OFFSET ?
	)
	`+adminPlayersQuery+` JOIN page ON page.id=u.id`+order, pattern, pattern, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	players := make([]AdminPlayer, 0)
	for rows.Next() {
		p, err := scanAdminPlayer(rows)
		if err != nil {
			return nil, 0, err
		}
		players = append(players, p)
	}
	return players, total, rows.Err()
}

func scanAdminPlayer(row rowScanner) (AdminPlayer, error) {
	var p AdminPlayer
	err := row.Scan(&p.ID, &p.Username, &p.Email, &p.Admin, &p.CreatedAt, &p.UpdatedAt, &p.Clicks, &p.DayStreak, &p.MonthStreak, &p.YearStreak, &p.LastClickedAt, &p.LastSignInAt)
	if errors.Is(err, sql.ErrNoRows) {
		return p, ErrNotFound
	}
	return p, err
}

func (s *Store) AdminPlayer(ctx context.Context, id int64) (AdminPlayer, error) {
	return scanAdminPlayer(s.db.QueryRowContext(ctx, adminPlayersQuery+` WHERE u.id=?`, id))
}

func (s *Store) AdminPlayerDetail(ctx context.Context, id int64, now time.Time) (AdminPlayerDetail, error) {
	var detail AdminPlayerDetail
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return detail, err
	}
	defer tx.Rollback()
	detail.AdminPlayer, err = scanAdminPlayer(tx.QueryRowContext(ctx, adminPlayersQuery+` WHERE u.id=?`, id))
	if err != nil {
		return detail, err
	}
	detail.Counters, _, _, err = s.readCounters(ctx, tx, id)
	if err != nil {
		return detail, err
	}
	err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE user_id=? AND expires_at>?`, id, now.Unix()).Scan(&detail.ActiveSessions)
	return detail, err
}

type ArchivedEntity struct {
	ID           int64   `json:"id,string"`
	UserID       int64   `json:"user_id,string"`
	Kind         *string `json:"kind"`
	Count        *int64  `json:"count"`
	CreatedTime  *string `json:"created_time"`
	ModifiedTime *string `json:"modified_time"`
	CreatedAt    *string `json:"created_at"`
	UpdatedAt    *string `json:"updated_at"`
	Source       string  `json:"source"`
}

const entityArchiveQuery = `SELECT id,user_id,kind,count,created_time,modified_time,created_at,updated_at,'sqlite' AS source FROM rails_entities
UNION ALL SELECT json_extract(e.value,'$.id'),j.user_id,json_extract(e.value,'$.kind'),json_extract(e.value,'$.count'),json_extract(e.value,'$.created_time'),json_extract(e.value,'$.modified_time'),NULL,NULL,'json' FROM rails_json_users j,json_each(j.payload,'$.entities') e`

func (s *Store) ArchivedEntities(ctx context.Context, id int64, limit, offset int) ([]ArchivedEntity, int64, error) {
	if limit < 1 || limit > 100 || offset < 0 {
		return nil, 0, fmt.Errorf("invalid archive query")
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	var total int64
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM (`+entityArchiveQuery+`) WHERE user_id=?`, id).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT * FROM (`+entityArchiveQuery+`) WHERE user_id=? ORDER BY id LIMIT ? OFFSET ?`, id, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]ArchivedEntity, 0)
	for rows.Next() {
		var e ArchivedEntity
		if err := rows.Scan(&e.ID, &e.UserID, &e.Kind, &e.Count, &e.CreatedTime, &e.ModifiedTime, &e.CreatedAt, &e.UpdatedAt, &e.Source); err != nil {
			return nil, 0, err
		}
		items = append(items, e)
	}
	return items, total, rows.Err()
}

func (s *Store) RecordAdminAudit(ctx context.Context, actor User, action, result, details string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO admin_audit(actor_id,actor_username,action,result,details,occurred_at) VALUES (?,?,?,?,?,?)`, actor.ID, actor.Username, action, result, details, formatTime(now))
	return err
}

type AuditEvent struct {
	ID            int64  `json:"id,string"`
	ActorUsername string `json:"actor_username"`
	Action        string `json:"action"`
	Result        string `json:"result"`
	OccurredAt    string `json:"occurred_at"`
}

func (s *Store) Audit(ctx context.Context, limit, offset int) ([]AuditEvent, int64, error) {
	if limit < 1 || limit > 100 || offset < 0 {
		return nil, 0, errors.New("invalid audit query")
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	var total int64
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM admin_audit`).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,actor_username,action,result,occurred_at FROM admin_audit ORDER BY id DESC LIMIT ? OFFSET ?`, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]AuditEvent, 0)
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.ID, &e.ActorUsername, &e.Action, &e.Result, &e.OccurredAt); err != nil {
			return nil, 0, err
		}
		items = append(items, e)
	}
	return items, total, rows.Err()
}
