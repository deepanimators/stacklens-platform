package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// The execution journal lives in the same SQLite file as the send buffer (synchronous=FULL, so
// every write is on disk before the next step). It records each command's progress and every
// maintenance lock the agent requested, so that after a crash the agent reports `interrupted` and
// never runs an action twice, and finds any lock it may still hold (plan §3).

// Journal states for a command. Only "done" means the result is safely in the send buffer.
const (
	jReceived      = "received"
	jLockRequested = "lock_requested"
	jLockHeld      = "lock_held"
	jLockUnknown   = "lock_unknown"
	jExecuting     = "executing"
	jExecuted      = "executed"
	jDone          = "done"
)

// Lock states recorded per command.
const (
	lockNone      = "none"
	lockRequested = "requested"
	lockHeld      = "held"
	lockUnknown   = "unknown"
	lockReleased  = "released"
)

var errDuplicateCommand = errors.New("command already received")

type journalRow struct {
	CommandID     int64
	Nonce         string
	Action        string
	State         string
	LockRequestID string
	LockState     string
}

func (b *Buffer) initJournal() error {
	_, err := b.db.Exec(`
	CREATE TABLE IF NOT EXISTS journal (
		command_id      INTEGER PRIMARY KEY,
		nonce           TEXT NOT NULL,
		action          TEXT NOT NULL,
		state           TEXT NOT NULL,
		lock_request_id TEXT,
		lock_state      TEXT NOT NULL DEFAULT 'none',
		updated_at      INTEGER NOT NULL,
		detail          TEXT
	);
	CREATE TABLE IF NOT EXISTS used_nonces (
		nonce      TEXT PRIMARY KEY,
		command_id INTEGER NOT NULL,
		used_at    INTEGER NOT NULL
	);`)
	return err
}

// NonceUsed reports whether a nonce was already accepted, and for which command.
func (b *Buffer) NonceUsed(nonce string) (bool, int64, error) {
	var id int64
	err := b.db.QueryRow(`SELECT command_id FROM used_nonces WHERE nonce = ?`, nonce).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, 0, nil
	}
	return err == nil, id, err
}

// JournalStart records the nonce as used and the command as received, in one transaction, before
// anything is done. A second delivery of the same command fails with errDuplicateCommand.
func (b *Buffer) JournalStart(commandID int64, nonce, action string) error {
	tx, err := b.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM journal WHERE command_id = ?`, commandID).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return errDuplicateCommand
	}
	now := time.Now().UnixMilli()
	if _, err := tx.Exec(`INSERT INTO used_nonces (nonce, command_id, used_at) VALUES (?, ?, ?)`, nonce, commandID, now); err != nil {
		return errDuplicateCommand
	}
	if _, err := tx.Exec(`INSERT INTO journal (command_id, nonce, action, state, updated_at) VALUES (?, ?, ?, ?, ?)`,
		commandID, nonce, action, jReceived, now); err != nil {
		return err
	}
	return tx.Commit()
}

func (b *Buffer) JournalState(commandID int64, state string) error {
	_, err := b.db.Exec(`UPDATE journal SET state = ?, updated_at = ? WHERE command_id = ?`, state, time.Now().UnixMilli(), commandID)
	return err
}

func (b *Buffer) JournalLock(commandID int64, state, lockState, requestID string) error {
	_, err := b.db.Exec(`UPDATE journal SET state = COALESCE(NULLIF(?, ''), state), lock_state = ?,
		lock_request_id = COALESCE(NULLIF(?, ''), lock_request_id), updated_at = ? WHERE command_id = ?`,
		state, lockState, requestID, time.Now().UnixMilli(), commandID)
	return err
}

// JournalReleaseAll marks every lock this agent journalled as released (after a confirmed release).
func (b *Buffer) JournalReleaseAll() error {
	_, err := b.db.Exec(`UPDATE journal SET lock_state = ?, updated_at = ? WHERE lock_state IN (?, ?, ?)`,
		lockReleased, time.Now().UnixMilli(), lockRequested, lockHeld, lockUnknown)
	return err
}

// OutstandingLocks lists journal entries whose lock may still be held (anything but none/released).
func (b *Buffer) OutstandingLocks(except int64) ([]journalRow, error) {
	return b.journalQuery(`SELECT command_id, nonce, action, state, COALESCE(lock_request_id, ''), lock_state FROM journal
		WHERE lock_state IN (?, ?, ?) AND command_id <> ? ORDER BY command_id`, lockRequested, lockHeld, lockUnknown, except)
}

// Unfinished lists commands whose result never reached the send buffer.
func (b *Buffer) Unfinished() ([]journalRow, error) {
	return b.journalQuery(`SELECT command_id, nonce, action, state, COALESCE(lock_request_id, ''), lock_state FROM journal
		WHERE state <> ? ORDER BY command_id`, jDone)
}

func (b *Buffer) JournalGet(commandID int64) (*journalRow, error) {
	rows, err := b.journalQuery(`SELECT command_id, nonce, action, state, COALESCE(lock_request_id, ''), lock_state FROM journal
		WHERE command_id = ?`, commandID)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

func (b *Buffer) journalQuery(q string, args ...any) ([]journalRow, error) {
	rows, err := b.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []journalRow
	for rows.Next() {
		var r journalRow
		if err := rows.Scan(&r.CommandID, &r.Nonce, &r.Action, &r.State, &r.LockRequestID, &r.LockState); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// FinishWithResult puts the result in the send buffer and marks the command done in one
// transaction, so a crash can't leave one without the other.
func (b *Buffer) FinishWithResult(commandID int64, it Item, result any) error {
	tx, err := b.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT INTO items (event_id, kind, seq, observed_at, body) VALUES (?, ?, ?, ?, ?)`,
		it.EventID, it.Kind, it.Seq, it.ObservedAt.UnixMilli(), string(it.Body)); err != nil {
		return err
	}
	detail, _ := json.Marshal(result)
	if commandID > 0 {
		if _, err := tx.Exec(`UPDATE journal SET state = ?, detail = ?, updated_at = ? WHERE command_id = ?`,
			jDone, string(detail), time.Now().UnixMilli(), commandID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// PruneJournal forgets finished commands and nonces after a week (commands expire after 60 s).
func (b *Buffer) PruneJournal() error {
	cutoff := time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	if _, err := b.db.Exec(`DELETE FROM used_nonces WHERE used_at < ?`, cutoff); err != nil {
		return err
	}
	_, err := b.db.Exec(`DELETE FROM journal WHERE state = ? AND lock_state IN (?, ?) AND updated_at < ?`, jDone, lockNone, lockReleased, cutoff)
	return err
}
