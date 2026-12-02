package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// PaymentConfig says how the agent reaches the independent payment source (plan §3, D3, D8).
// In the POC this is the mock payment service; the real terminal or backend adapter comes later.
type PaymentConfig struct {
	Type     string `json:"type"`      // "mock" (only type in the POC); empty = no payment source
	URL      string `json:"url"`       // e.g. http://127.0.0.1:4010
	KioskRef string `json:"kiosk_ref"` // the kiosk's id at the payment source
	Token    string `json:"token,omitempty"`
}

// PaymentState is what the payment source reports for this kiosk. It never contains card data.
type PaymentState struct {
	State            string    `json:"state"` // idle | in_progress
	OpenTransactions int       `json:"open_transactions"`
	ReadAt           time.Time `json:"read_at"`
}

// LockState is the maintenance lock as read back from the payment source.
type LockState struct {
	Held       bool      `json:"held"`
	OwnerTag   string    `json:"owner_tag,omitempty"`
	AcquiredAt time.Time `json:"acquired_at,omitempty"`
}

// Lock errors the recovery sequence must tell apart (plan §5 rules 2, 10, 17).
var (
	ErrLockHeldByOther = errors.New("lock held by another owner")
	ErrPaymentSource   = errors.New("payment source unavailable")
)

// PaymentAdapter is the interface every payment integration implements: the mock now, the
// customer's terminal SDK or backend at the pre-production gate (plan §6).
type PaymentAdapter interface {
	GetPaymentState(ctx context.Context) (PaymentState, error)
	// AcquireLock is idempotent for the same owner tag: a retry after a lost reply returns the same lock.
	AcquireLock(ctx context.Context, ownerTag, requestID string) (LockState, error)
	ReadLock(ctx context.Context) (LockState, error)
	// ReleaseLock releases only a lock with this owner tag; other owners' locks are never touched.
	ReleaseLock(ctx context.Context, ownerTag string) error
}

func newPaymentAdapter(cfg PaymentConfig) (PaymentAdapter, error) {
	switch cfg.Type {
	case "":
		return nil, nil
	case "mock":
		if cfg.URL == "" || cfg.KioskRef == "" {
			return nil, errors.New("payment: mock needs url and kiosk_ref")
		}
		return &mockPayment{cfg: cfg, http: &http.Client{Timeout: 5 * time.Second}}, nil
	}
	return nil, fmt.Errorf("payment: unknown type %q", cfg.Type)
}

// ownerTag identifies locks taken by this agent; store staff use other tags.
// ownerTag names StackLens's maintenance lock at the payment source. It uses the device UID, not the
// device key, so a key rotation never orphans a lock (plan §6 phase 4).
func ownerTag(id *Identity) string { return "stacklens:" + id.DeviceUID }

// ---------- mock payment service (services/mock-payment) ----------

type mockPayment struct {
	cfg  PaymentConfig
	http *http.Client
}

func (m *mockPayment) do(ctx context.Context, method, path string, body any, out any) (int, error) {
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(m.cfg.URL, "/")+path, rdr)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	if m.cfg.Token != "" {
		req.Header.Set("Authorization", "Bearer "+m.cfg.Token)
	}
	resp, err := m.http.Do(req)
	if err != nil {
		return 0, fmt.Errorf("%w: %v", ErrPaymentSource, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if out != nil && len(raw) > 0 {
		_ = json.Unmarshal(raw, out)
	}
	return resp.StatusCode, nil
}

func (m *mockPayment) kioskPath(suffix string) string {
	return "/v1/kiosks/" + url.PathEscape(m.cfg.KioskRef) + suffix
}

func (m *mockPayment) GetPaymentState(ctx context.Context) (PaymentState, error) {
	var body struct {
		State            string            `json:"state"`
		OpenTransactions []json.RawMessage `json:"open_transactions"`
		ReadAt           time.Time         `json:"read_at"`
	}
	status, err := m.do(ctx, http.MethodGet, m.kioskPath("/payment-state"), nil, &body)
	if err != nil {
		return PaymentState{}, err
	}
	if status != http.StatusOK || body.State == "" {
		return PaymentState{}, fmt.Errorf("%w: payment-state answered %d", ErrPaymentSource, status)
	}
	return PaymentState{State: body.State, OpenTransactions: len(body.OpenTransactions), ReadAt: body.ReadAt}, nil
}

func (m *mockPayment) AcquireLock(ctx context.Context, ownerTag, requestID string) (LockState, error) {
	var body LockState
	status, err := m.do(ctx, http.MethodPut, m.kioskPath("/lock"), map[string]string{"owner_tag": ownerTag, "request_id": requestID}, &body)
	if err != nil {
		return LockState{}, err
	}
	switch status {
	case http.StatusOK:
		return body, nil
	case http.StatusConflict:
		return body, ErrLockHeldByOther
	}
	return LockState{}, fmt.Errorf("%w: lock answered %d", ErrPaymentSource, status)
}

func (m *mockPayment) ReadLock(ctx context.Context) (LockState, error) {
	var body LockState
	status, err := m.do(ctx, http.MethodGet, m.kioskPath("/lock"), nil, &body)
	if err != nil {
		return LockState{}, err
	}
	if status != http.StatusOK {
		return LockState{}, fmt.Errorf("%w: lock read-back answered %d", ErrPaymentSource, status)
	}
	return body, nil
}

func (m *mockPayment) ReleaseLock(ctx context.Context, ownerTag string) error {
	status, err := m.do(ctx, http.MethodDelete, m.kioskPath("/lock?owner_tag="+url.QueryEscape(ownerTag)), nil, nil)
	if err != nil {
		return err
	}
	switch status {
	case http.StatusOK:
		return nil
	case http.StatusConflict:
		return ErrLockHeldByOther
	}
	return fmt.Errorf("%w: release answered %d", ErrPaymentSource, status)
}

// ---------- telemetry ----------

// paymentTelemetry reads payment state and lock for the health sample. Phase 2 only reports them;
// the recovery sequence that acts on them is phase 3.
func paymentTelemetry(ctx context.Context, p PaymentAdapter, tag string) (string, string) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	state := "unreachable"
	if s, err := p.GetPaymentState(ctx); err == nil {
		state = s.State
	}
	lock := "unknown"
	if l, err := p.ReadLock(ctx); err == nil {
		switch {
		case !l.Held:
			lock = "none"
		case l.OwnerTag == tag:
			lock = "stacklens"
		default:
			lock = "other"
		}
	}
	return state, lock
}
