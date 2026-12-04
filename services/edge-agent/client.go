package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Client talks to the StackLens agent API over HTTPS (outbound only).
type Client struct {
	server string
	id     *Identity
	http   *http.Client
}

func newClient(server string, id *Identity) *Client {
	return &Client{server: strings.TrimRight(server, "/"), id: id, http: &http.Client{Timeout: 15 * time.Second}}
}

type apiError struct {
	Status int
	Body   string
}

func (e *apiError) Error() string { return fmt.Sprintf("server returned %d: %s", e.Status, e.Body) }

func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.server+path, r)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "stacklens-agent/"+version)
	req.Header.Set("X-Agent-Version", version)
	if c.id != nil {
		idMu.RLock()
		keyID, secret := c.id.KeyID, c.id.DeviceKey
		idMu.RUnlock()
		if keyID != "" {
			req.Header.Set("Authorization", "Device "+keyID+"."+secret)
		}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		msg := strings.TrimSpace(string(data))
		if len(msg) > 300 {
			msg = msg[:300]
		}
		return &apiError{Status: resp.StatusCode, Body: msg}
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

type enrolResponse struct {
	KioskID     int    `json:"kiosk_id"`
	KioskNumber string `json:"kiosk_number"`
	StoreNumber string `json:"store_number"`
	KeyID       string `json:"key_id"`
	DeviceKey   string `json:"device_key"`
	// CommandPublicKey is pinned by the agent at enrolment.
	CommandPublicKey string `json:"command_public_key"`
}

func (c *Client) Enrol(ctx context.Context, token, deviceUID, hostname, osName string, hardware map[string]any) (*enrolResponse, error) {
	var out enrolResponse
	err := c.do(ctx, http.MethodPost, "/api/agent/enroll", map[string]any{
		"token": token, "device_uid": deviceUID, "hostname": hostname, "os": osName,
		"agent_version": version, "hardware": hardware,
	}, &out)
	return &out, err
}

// ServerConfig is the monitoring profile the server assigns to this kiosk.
type ServerConfig struct {
	KioskNumber      string         `json:"kiosk_number"`
	StoreNumber      string         `json:"store_number"`
	Profile          string         `json:"profile"`
	IntervalSec      int            `json:"interval_sec"`
	Thresholds       map[string]any `json:"thresholds"`
	WatchedProcesses []string       `json:"watched_processes"`
	Printers         []string       `json:"printers"`
	AppHealthURL     string         `json:"app_health_url"`
	AppLogPath       string         `json:"app_log_path"`
	CommandPublicKey string         `json:"command_public_key"`
	ServerTime       string         `json:"server_time"`
	// Hardening (plan §6 phase 4): key rotation.
	CommandKeyHandovers []KeyHandover `json:"command_key_handovers"`
	RotateDeviceKey     bool          `json:"rotate_device_key"`
	DeviceKeyMaxAgeDays int           `json:"device_key_max_age_days"`
}

func (c *Client) Config(ctx context.Context) (*ServerConfig, error) {
	var out ServerConfig
	// Tell the server which command key is pinned, so it can show kiosks that haven't switched.
	err := c.do(ctx, http.MethodGet, "/api/agent/config?command_key="+url.QueryEscape(keyFingerprint(commandKey(c.id))), nil, &out)
	return &out, err
}

type intakeResponse struct {
	Acked      []string `json:"acked"`
	Accepted   int      `json:"accepted"`
	Duplicates int      `json:"duplicates"`
	Live       int      `json:"live"`
	Replayed   int      `json:"replayed"`
}

var intakePath = map[string]string{
	"heartbeat": "/api/agent/heartbeat",
	"telemetry": "/api/agent/telemetry",
	"event":     "/api/agent/events",
}

// Send posts items of one kind on one lane. sent_at lets the server correct for the kiosk's clock.
func (c *Client) Send(ctx context.Context, kind, lane string, items []Item) (*intakeResponse, error) {
	raw := make([]json.RawMessage, len(items))
	for i, it := range items {
		raw[i] = it.Body
	}
	var out intakeResponse
	err := c.do(ctx, http.MethodPost, intakePath[kind], map[string]any{
		"lane": lane, "sent_at": time.Now().UTC().Format(time.RFC3339Nano), "items": raw,
	}, &out)
	return &out, err
}

// ---------- command channel ----------

// SignedCommand is one command as the server sends it: the exact payload bytes (base64) and the
// Ed25519 signature over them.
type SignedCommand struct {
	ID        int64  `json:"id"`
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

type commandsResponse struct {
	Commands   []SignedCommand `json:"commands"`
	ServerTime string          `json:"server_time"`
	// Handovers come with every poll, so the key switch happens before a new-key command is verified.
	CommandKeyHandovers []KeyHandover `json:"command_key_handovers"`
}

// Commands long-polls for commands. The server answers when one is ready or after `wait`.
func (c *Client) Commands(ctx context.Context, wait time.Duration) (*commandsResponse, error) {
	var out commandsResponse
	lp := &Client{server: c.server, id: c.id, http: &http.Client{Timeout: wait + 15*time.Second}}
	err := lp.do(ctx, http.MethodGet, fmt.Sprintf("/api/agent/commands?wait=%d", int(wait.Seconds())), nil, &out)
	return &out, err
}

type claimResponse struct {
	OK     bool   `json:"ok"`
	Reason string `json:"reason"`
}

func (c *Client) Claim(ctx context.Context, id int64) (*claimResponse, error) {
	var out claimResponse
	err := c.do(ctx, http.MethodPost, fmt.Sprintf("/api/agent/commands/%d/claim", id), map[string]any{}, &out)
	return &out, err
}

type beginResponse struct {
	Go          bool   `json:"go"`
	Reason      string `json:"reason"`
	GoExpiresAt string `json:"go_expires_at"`
}

func (c *Client) Begin(ctx context.Context, id int64, body map[string]any) (*beginResponse, error) {
	var out beginResponse
	err := c.do(ctx, http.MethodPost, fmt.Sprintf("/api/agent/commands/%d/begin", id), body, &out)
	return &out, err
}
