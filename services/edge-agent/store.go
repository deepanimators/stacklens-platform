package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// Identity is what the agent keeps after enrolment. The device key is a secret: the file is 0600.
type Identity struct {
	Server      string `json:"server"`
	KioskNumber string `json:"kiosk_number"`
	StoreNumber string `json:"store_number"`
	KeyID       string `json:"key_id"`
	DeviceKey   string `json:"device_key"`
	DeviceUID   string `json:"device_uid"`
	// CommandPublicKey is the server's Ed25519 key (base64), pinned at enrolment. Commands signed
	// with any other key are rejected (plan §3).
	CommandPublicKey string `json:"command_public_key,omitempty"`
	// Device key rotation (keys.go): when the current key was issued, and the previous key while a
	// rotation waits for confirmation.
	KeyIssuedAt   string `json:"key_issued_at,omitempty"`
	PrevKeyID     string `json:"prev_key_id,omitempty"`
	PrevDeviceKey string `json:"prev_device_key,omitempty"`
}

// LocalConfig holds optional overrides set on the kiosk itself (agent.json in the data dir).
// Values from the server's monitoring profile are used when these are empty.
type LocalConfig struct {
	AppHealthURL     string   `json:"app_health_url,omitempty"`
	AppLogPath       string   `json:"app_log_path,omitempty"`
	WatchedProcesses []string `json:"watched_processes,omitempty"`
	Printers         []string `json:"printers,omitempty"`
	// Payment is set on the kiosk only: it names the kiosk at the payment source (plan §3, D8).
	Payment *PaymentConfig `json:"payment,omitempty"`
	// Recovery is the local allow-list for recovery actions (plan §3 "No remote shell"). Without it
	// every command is refused.
	Recovery *RecoveryConfig `json:"recovery,omitempty"`
	// Diagnostics set to false refuses collect_diagnostics. It's read-only, so it's on by default.
	Diagnostics *bool `json:"diagnostics,omitempty"`
	// RemoteDesktop opts the kiosk in to brokered remote desktop sessions (plan §6 phase 4d). Absent:
	// every open_remote_session command is refused.
	RemoteDesktop *RemoteDesktopConfig `json:"remote_desktop,omitempty"`
}

func identityPath(dataDir string) string    { return filepath.Join(dataDir, "identity.json") }
func localConfigPath(dataDir string) string { return filepath.Join(dataDir, "agent.json") }

func loadIdentity(dataDir string) (*Identity, error) {
	b, err := os.ReadFile(identityPath(dataDir))
	if err != nil {
		return nil, err
	}
	var id Identity
	if err := json.Unmarshal(b, &id); err != nil {
		return nil, fmt.Errorf("read identity: %w", err)
	}
	return &id, nil
}

func saveIdentity(dataDir string, id *Identity) error {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(id, "", "  ")
	tmp := identityPath(dataDir) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, identityPath(dataDir))
}

func loadLocalConfig(dataDir string) LocalConfig {
	var c LocalConfig
	if b, err := os.ReadFile(localConfigPath(dataDir)); err == nil {
		_ = json.Unmarshal(b, &c)
	}
	return c
}

// Buffer is the local SQLite queue. An item is deleted only after the server acknowledges it,
// so nothing is lost while the kiosk is offline or the server restarts (plan §3).
type Buffer struct {
	db       *sql.DB
	maxItems int
}

// Item is one heartbeat, telemetry sample or event waiting to be sent.
type Item struct {
	EventID    string
	Kind       string // heartbeat | telemetry | event
	Seq        int64
	ObservedAt time.Time
	Body       json.RawMessage
}

func openBuffer(dataDir string, maxItems int) (*Buffer, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(dataDir, "buffer.db")+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(FULL)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`CREATE TABLE IF NOT EXISTS items (
		event_id    TEXT PRIMARY KEY,
		kind        TEXT NOT NULL,
		seq         INTEGER NOT NULL,
		observed_at INTEGER NOT NULL,
		body        TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS items_observed ON items (observed_at);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	b := &Buffer{db: db, maxItems: maxItems}
	if err := b.initJournal(); err != nil {
		db.Close()
		return nil, err
	}
	return b, nil
}

func (b *Buffer) Close() error { return b.db.Close() }

func (b *Buffer) Add(it Item) error {
	_, err := b.db.Exec(`INSERT INTO items (event_id, kind, seq, observed_at, body) VALUES (?, ?, ?, ?, ?)`,
		it.EventID, it.Kind, it.Seq, it.ObservedAt.UnixMilli(), string(it.Body))
	if err != nil {
		return err
	}
	return b.enforceCap()
}

// enforceCap keeps the buffer bounded during a long outage: the oldest heartbeats go first,
// then the oldest telemetry. Events (app errors) are kept.
func (b *Buffer) enforceCap() error {
	var n int
	if err := b.db.QueryRow(`SELECT COUNT(*) FROM items`).Scan(&n); err != nil {
		return err
	}
	excess := n - b.maxItems
	if excess <= 0 {
		return nil
	}
	for _, kind := range []string{"heartbeat", "telemetry"} {
		res, err := b.db.Exec(`DELETE FROM items WHERE event_id IN (
			SELECT event_id FROM items WHERE kind = ? ORDER BY observed_at LIMIT ?)`, kind, excess)
		if err != nil {
			return err
		}
		d, _ := res.RowsAffected()
		excess -= int(d)
		if excess <= 0 {
			return nil
		}
	}
	return nil
}

// Live returns items observed after `since`, in sequence order.
func (b *Buffer) Live(since time.Time, limit int) ([]Item, error) {
	return b.query(`SELECT event_id, kind, seq, observed_at, body FROM items
		WHERE observed_at >= ? ORDER BY seq LIMIT ?`, since.UnixMilli(), limit)
}

// Backlog returns items of one kind observed before `before`, oldest first.
func (b *Buffer) Backlog(kind string, before time.Time, limit int) ([]Item, error) {
	return b.query(`SELECT event_id, kind, seq, observed_at, body FROM items
		WHERE kind = ? AND observed_at < ? ORDER BY observed_at, seq LIMIT ?`, kind, before.UnixMilli(), limit)
}

func (b *Buffer) query(q string, args ...any) ([]Item, error) {
	rows, err := b.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Item
	for rows.Next() {
		var it Item
		var obs int64
		var body string
		if err := rows.Scan(&it.EventID, &it.Kind, &it.Seq, &obs, &body); err != nil {
			return nil, err
		}
		it.ObservedAt = time.UnixMilli(obs)
		it.Body = json.RawMessage(body)
		out = append(out, it)
	}
	return out, rows.Err()
}

// Ack deletes items the server confirmed it has saved.
func (b *Buffer) Ack(ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	tx, err := b.db.Begin()
	if err != nil {
		return err
	}
	stmt, err := tx.Prepare(`DELETE FROM items WHERE event_id = ?`)
	if err != nil {
		tx.Rollback()
		return err
	}
	defer stmt.Close()
	for _, id := range ids {
		if _, err := stmt.Exec(id); err != nil {
			tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

func (b *Buffer) Count() (int, error) {
	var n int
	err := b.db.QueryRow(`SELECT COUNT(*) FROM items`).Scan(&n)
	return n, err
}

var errNotEnrolled = errors.New("not enrolled: run `stacklens-agent enroll --server URL --token TOKEN` first")
