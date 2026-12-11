package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// ButtonAchievements tracks earned button gestures and individual socket visits.
type ButtonAchievements uint8

const (
	ReconnectedPlug ButtonAchievements = 1 << iota
	SlackCordClick
	ResetOutlet
	Rebound
	HoldThatThought
	OffGrid
	TopSocket
	BottomSocket

	ClickButtonAchievementMask = SlackCordClick | Rebound | HoldThatThought | OffGrid
	bothSockets                = TopSocket | BottomSocket
)

var buttonAchievementSchemaTable = schemaTable{"button_achievements", []string{"user_id", "earned"}}

func (s *Store) RecordButtonAchievement(ctx context.Context, userID int64, earned ButtonAchievements, now time.Time) (ButtonAchievements, error) {
	switch earned {
	case ReconnectedPlug, ResetOutlet, ReconnectedPlug | TopSocket, ReconnectedPlug | BottomSocket:
	default:
		return 0, fmt.Errorf("invalid standalone button achievement %d", earned)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	before, _, _, err := s.readCounters(ctx, tx, userID)
	if err != nil {
		return 0, err
	}
	if earned & ^before.ButtonAchievements == 0 {
		return before.ButtonAchievements, nil
	}
	after := before
	after.ButtonAchievements, err = saveButtonAchievement(ctx, tx, userID, earned)
	if err != nil {
		return 0, err
	}
	if err := recordAchievementUnlocks(ctx, tx, userID, before, after, now); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return after.ButtonAchievements, nil
}

func saveButtonAchievement(ctx context.Context, tx *sql.Tx, userID int64, earned ButtonAchievements) (ButtonAchievements, error) {
	var result ButtonAchievements
	err := tx.QueryRowContext(ctx, `
		INSERT INTO button_achievements (user_id,earned) VALUES (?,?)
		ON CONFLICT(user_id) DO UPDATE SET earned=button_achievements.earned | excluded.earned
		RETURNING earned`, userID, earned).Scan(&result)
	if err != nil {
		return 0, fmt.Errorf("save button achievement: %w", err)
	}
	return result, nil
}
