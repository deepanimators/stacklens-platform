package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Guarded recovery on the kiosk (plan §3 "Re-check, lock, payment check, then begin, in this
// order"). For each signed command the agent:
//  1. checks the signature, device, expiry and single-use nonce, and the local allow-list;
//  2. re-runs the detection check: the fault must still be there;
//  3. takes the maintenance lock (journalled first) and confirms it by reading it back;
//  4. reads the payment state from the independent source, after the lock;
//  5. calls begin as the last step, and acts only on a go, within 5 seconds;
//  6. runs the action once, validates, and releases the lock only if validation passes.
// If a step fails it releases the lock it took (unless it can't tell whether it holds it), doesn't
// act, and reports which step failed. Results go through the durable send buffer.

const (
	commandPollWait = 25 * time.Second
	goWindow        = 5 * time.Second
	paymentMaxAge   = 5 * time.Second
	stepTimeout     = 5 * time.Second
	defaultValidate = 60 * time.Second
)

// Command is the signed payload (see apps/api/src/services/recovery/signing.ts).
type Command struct {
	V            int            `json:"v"`
	CommandID    int64          `json:"command_id"`
	DeviceUID    string         `json:"device_uid"`
	Action       string         `json:"action"`
	Params       map[string]any `json:"params"`
	Check        *string        `json:"check"`
	RequiresLock bool           `json:"requires_payment_lock"`
	Validation   map[string]any `json:"validation"`
	IssuedAt     time.Time      `json:"issued_at"`
	ExpiresAt    time.Time      `json:"expires_at"`
	Nonce        string         `json:"nonce"`
}

func (c *Command) check() string {
	if c.Check == nil {
		return ""
	}
	return *c.Check
}

type lockReport struct {
	RequestID  string `json:"request_id,omitempty"`
	StateAfter string `json:"state_after"` // none | released | held | unknown
	AcquiredAt string `json:"acquired_at,omitempty"`
	ReleasedAt string `json:"released_at,omitempty"`
}

// Validation is the fresh health check that must pass before a lock is released.
type Validation struct {
	OK     bool           `json:"ok"`
	Checks map[string]any `json:"checks"`
	At     string         `json:"at"`
}

type commandResult struct {
	CommandID    int64          `json:"command_id"`
	Status       string         `json:"status"` // recovered | failed | skipped | interrupted | rejected | released | collected | ended
	Reason       string         `json:"reason,omitempty"`
	FailedStep   string         `json:"failed_step,omitempty"`
	Action       string         `json:"action,omitempty"`
	ActionRan    bool           `json:"action_ran"`
	ActionOutput string         `json:"action_output,omitempty"`
	Precheck     map[string]any `json:"precheck,omitempty"`
	Lock         *lockReport    `json:"lock,omitempty"`
	PaymentCheck map[string]any `json:"payment_check,omitempty"`
	Validation   *Validation    `json:"validation,omitempty"`
	Diagnostics  map[string]any `json:"diagnostics,omitempty"`
}

// recoveryState is the agent's command-handling state.
type recoveryState struct {
	mu      sync.Mutex
	skew    time.Duration // server clock minus local clock, from the last poll
	pending map[int64]bool
	// rejected remembers signed commands already rejected, so a repeat delivery is reported once.
	rejected map[string]time.Time
}

// testCrash is a test-only hook (T14, T23): STACKLENS_AGENT_TEST_CRASH=<point> stops the agent at
// that point, as a crash would. Never set on a real kiosk.
func testCrash(point string) {
	if os.Getenv("STACKLENS_AGENT_TEST_CRASH") == point {
		log.Printf("test hook: stopping the agent at %s", point)
		os.Exit(70)
	}
}

func (a *Agent) serverNow() time.Time {
	a.rec.mu.Lock()
	defer a.rec.mu.Unlock()
	return time.Now().Add(a.rec.skew)
}

// commandLoop long-polls for commands and hands them to the executor, one at a time.
func (a *Agent) commandLoop(ctx context.Context) {
	queue := make(chan SignedCommand, 32)
	go a.executor(ctx, queue)
	backoff := 2 * time.Second
	for ctx.Err() == nil {
		resp, err := a.client.Commands(ctx, commandPollWait)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 30*time.Second {
				backoff *= 2
			}
			continue
		}
		backoff = 2 * time.Second
		a.adoptHandovers(resp.CommandKeyHandovers)
		if st, err := time.Parse(time.RFC3339Nano, resp.ServerTime); err == nil {
			a.rec.mu.Lock()
			a.rec.skew = time.Until(st)
			a.rec.mu.Unlock()
		}
		fresh := 0
		for _, c := range resp.Commands {
			a.rec.mu.Lock()
			seen := a.rec.pending[c.ID]
			_, wasRejected := a.rec.rejected[c.Payload+"."+c.Signature]
			if !seen && !wasRejected {
				a.rec.pending[c.ID] = true
			}
			a.rec.mu.Unlock()
			if !seen && !wasRejected {
				fresh++
				queue <- c
			}
		}
		// The server answers at once while it has commands; don't spin on ones already handled.
		if len(resp.Commands) > 0 && fresh == 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
			}
		}
	}
}

func (a *Agent) executor(ctx context.Context, queue <-chan SignedCommand) {
	for {
		select {
		case <-ctx.Done():
			return
		case sc := <-queue:
			a.execute(ctx, sc)
			// From here on the nonce store and journal catch a repeat delivery, and log it.
			a.rec.mu.Lock()
			delete(a.rec.pending, sc.ID)
			a.rec.mu.Unlock()
		}
	}
}

// verify checks signature, device, id, expiry and the compiled-in action set (plan §3, T8).
func (a *Agent) verify(sc SignedCommand) (*Command, string) {
	pinned := commandKey(a.id)
	if pinned == "" {
		return nil, "no_pinned_key"
	}
	pub, err := base64.StdEncoding.DecodeString(pinned)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return nil, "bad_pinned_key"
	}
	payload, err1 := base64.StdEncoding.DecodeString(sc.Payload)
	sig, err2 := base64.StdEncoding.DecodeString(sc.Signature)
	if err1 != nil || err2 != nil || !ed25519.Verify(ed25519.PublicKey(pub), payload, sig) {
		return nil, "bad_signature"
	}
	var cmd Command
	if err := json.Unmarshal(payload, &cmd); err != nil || cmd.V != 1 {
		return nil, "bad_payload"
	}
	if cmd.CommandID != sc.ID {
		return nil, "id_mismatch"
	}
	if cmd.DeviceUID != a.id.DeviceUID {
		return nil, "wrong_device"
	}
	now := a.serverNow()
	if !now.Before(cmd.ExpiresAt) {
		return &cmd, "expired"
	}
	if cmd.IssuedAt.After(now.Add(30 * time.Second)) {
		return &cmd, "issued_in_the_future"
	}
	if !compiledActions[cmd.Action] {
		return &cmd, "action_not_compiled_in"
	}
	if cmd.Nonce == "" {
		return &cmd, "missing_nonce"
	}
	return &cmd, ""
}

// reject logs and reports a command that failed verification, once per signed command.
func (a *Agent) reject(sc SignedCommand, why string) {
	a.rec.mu.Lock()
	for sig, at := range a.rec.rejected {
		if time.Since(at) > 10*time.Minute {
			delete(a.rec.rejected, sig)
		}
	}
	a.rec.rejected[sc.Payload+"."+sc.Signature] = time.Now()
	a.rec.mu.Unlock()
	log.Printf("command %d rejected: %s", sc.ID, why)
	a.finish(sc.ID, commandResult{CommandID: sc.ID, Status: "rejected", Reason: why, FailedStep: "verify"}, false)
}

func (a *Agent) execute(ctx context.Context, sc SignedCommand) {
	cmd, why := a.verify(sc)
	if why != "" {
		a.reject(sc, why)
		return
	}
	if used, prevID, _ := a.buf.NonceUsed(cmd.Nonce); used {
		if prevID == cmd.CommandID {
			if row, _ := a.buf.JournalGet(cmd.CommandID); row != nil && row.State != jDone {
				log.Printf("command %d delivered again while in progress; ignored", cmd.CommandID)
				return
			}
		}
		a.reject(sc, "replayed")
		return
	}
	if err := a.buf.JournalStart(cmd.CommandID, cmd.Nonce, cmd.Action); err != nil {
		if errors.Is(err, errDuplicateCommand) {
			log.Printf("command %d already received; ignored", cmd.CommandID)
		} else {
			log.Printf("command %d: journal: %v", cmd.CommandID, err) // not journalled → not acted on
		}
		return
	}
	testCrash("after_receipt")
	log.Printf("command %d accepted: %s %v", cmd.CommandID, cmd.Action, cmd.Params)

	cctx, cancel := context.WithTimeout(ctx, stepTimeout)
	if cl, err := a.client.Claim(cctx, cmd.CommandID); err == nil && !cl.OK {
		cancel()
		a.finish(cmd.CommandID, commandResult{CommandID: cmd.CommandID, Status: "skipped", Reason: "begin_no_go:" + cl.Reason,
			FailedStep: "claim", Action: cmd.Action}, true)
		return
	}
	cancel()

	local := loadLocalConfig(a.dataDir)
	cfg := a.config()
	if cmd.Action == "collect_diagnostics" && local.Diagnostics != nil && !*local.Diagnostics {
		a.finish(cmd.CommandID, commandResult{CommandID: cmd.CommandID, Status: "rejected", Reason: "diagnostics_disabled_on_kiosk", FailedStep: "allow_list", Action: cmd.Action}, true)
		return
	}
	if cmd.Action == "open_remote_session" {
		a.remoteSession(ctx, cmd, local, cfg) // checks its own allow-list entry
		return
	}
	if err := allowed(cmd, local.Recovery, cfg); err != nil {
		log.Printf("command %d rejected: %v", cmd.CommandID, err)
		a.finish(cmd.CommandID, commandResult{CommandID: cmd.CommandID, Status: "rejected", Reason: err.Error(), FailedStep: "allow_list", Action: cmd.Action}, true)
		return
	}
	if cmd.Action == "release_lock" {
		a.returnToService(ctx, cmd)
		return
	}
	if cmd.Action == "collect_diagnostics" {
		a.diagnose(ctx, cmd)
		return
	}
	a.recover(ctx, cmd, local.Recovery, cfg)
}

// recover runs steps 2–6 for one recovery command.
func (a *Agent) recover(ctx context.Context, cmd *Command, rc *RecoveryConfig, cfg effectiveConfig) {
	res := commandResult{CommandID: cmd.CommandID, Action: cmd.Action}
	skip := func(reason, step string) {
		res.Status, res.Reason, res.FailedStep = "skipped", reason, step
		a.finish(cmd.CommandID, res, true)
	}

	// A kiosk already held out of service by an earlier StackLens lock waits for Return to service.
	if out, _ := a.buf.OutstandingLocks(cmd.CommandID); len(out) > 0 {
		skip("kiosk_out_of_service", "precheck")
		return
	}

	// 2. Re-run the detection check.
	present, detail, ok := a.precheck(ctx, cmd.check(), cfg)
	res.Precheck = detail
	if !ok {
		skip("precheck_unavailable", "precheck")
		return
	}
	if !present {
		skip("fault_cleared", "precheck")
		return
	}

	// 3 and 4. Maintenance lock, then the independent payment check.
	tag := ownerTag(a.id)
	lockHeldByUs := false
	if cmd.RequiresLock {
		if a.payment == nil {
			skip("payment_source_not_configured", "lock")
			return
		}
		lr, reason := a.takeLock(ctx, cmd.CommandID, tag)
		res.Lock = lr
		if reason != "" {
			skip(reason, "lock")
			return
		}
		lockHeldByUs = true
		testCrash("after_lock_held")

		pc, reason := a.paymentCheck(ctx)
		res.PaymentCheck = pc
		if reason != "" {
			a.release(ctx, cmd.CommandID, tag, res.Lock)
			skip(reason, "payment_check")
			return
		}
	}

	// 5. begin: the server's last check. No answer is a no-go.
	body := map[string]any{"precheck": res.Precheck, "payment_check": res.PaymentCheck}
	if res.Lock != nil {
		body["lock"] = map[string]any{"request_id": res.Lock.RequestID, "state": "held", "acquired_at": res.Lock.AcquiredAt}
	}
	started := time.Now()
	bctx, cancel := context.WithTimeout(ctx, goWindow-time.Second)
	br, err := a.client.Begin(bctx, cmd.CommandID, body)
	cancel()
	noGo := ""
	switch {
	case err != nil:
		noGo = "begin_no_go:no_answer"
	case !br.Go:
		noGo = "begin_no_go:" + br.Reason
	case time.Since(started) >= goWindow:
		noGo = "go_window_expired"
	}
	if noGo != "" {
		if lockHeldByUs {
			a.release(ctx, cmd.CommandID, tag, res.Lock)
		}
		skip(noGo, "begin")
		return
	}

	// 6. Act once, then validate.
	_ = a.buf.JournalState(cmd.CommandID, jExecuting)
	testCrash("after_go")
	out, actErr := runAction(ctx, cmd, rc, cfg)
	res.ActionRan, res.ActionOutput = true, out
	_ = a.buf.JournalState(cmd.CommandID, jExecuted)
	log.Printf("command %d: %s ran (%s) err=%v", cmd.CommandID, cmd.Action, out, actErr)

	v := a.validate(ctx, cmd, cfg, validationTimeout(cmd))
	res.Validation = &v
	switch {
	case !v.OK:
		res.Status = "failed"
		res.Reason = "validation_failed"
		if actErr != nil {
			res.Reason = "action_failed: " + actErr.Error()
		}
		res.FailedStep = "validation"
		// The kiosk stays locked (out of service) and the incident escalates (plan §3).
	case lockHeldByUs:
		if a.release(ctx, cmd.CommandID, tag, res.Lock) {
			res.Status = "recovered"
		} else {
			res.Status, res.Reason, res.FailedStep = "failed", "lock_release_unconfirmed", "release"
		}
	default:
		res.Status = "recovered"
	}
	a.finish(cmd.CommandID, res, true)
}

func validationTimeout(cmd *Command) time.Duration {
	if s, ok := cmd.Validation["timeout_sec"].(float64); ok && s > 0 {
		return time.Duration(s) * time.Second
	}
	return defaultValidate
}

// takeLock journals the request, takes the lock with our owner tag and confirms it by reading it
// back. A lost reply counts as possibly held: only the read-back decides (plan §3, T24).
func (a *Agent) takeLock(ctx context.Context, id int64, tag string) (*lockReport, string) {
	reqID := uuid.NewString()
	lr := &lockReport{RequestID: reqID, StateAfter: lockNone}
	_ = a.buf.JournalLock(id, jLockRequested, lockRequested, reqID)
	testCrash("after_lock_request")

	cctx, cancel := context.WithTimeout(ctx, stepTimeout)
	_, acqErr := a.payment.AcquireLock(cctx, tag, reqID)
	cancel()
	testCrash("after_lock_acquired") // lock taken, lock_held not yet journalled (T23)
	if errors.Is(acqErr, ErrLockHeldByOther) {
		_ = a.buf.JournalLock(id, "", lockNone, "")
		return lr, "lock_held_by_other_owner"
	}
	cctx, cancel = context.WithTimeout(ctx, stepTimeout)
	l, readErr := a.payment.ReadLock(cctx)
	cancel()
	switch {
	case readErr != nil:
		// Can't tell: treat as held. Nothing runs and only Return to service releases it.
		_ = a.buf.JournalLock(id, jLockUnknown, lockUnknown, "")
		lr.StateAfter = lockUnknown
		return lr, "lock_unconfirmed"
	case l.Held && l.OwnerTag == tag:
		_ = a.buf.JournalLock(id, jLockHeld, lockHeld, "")
		lr.StateAfter = lockHeld
		if !l.AcquiredAt.IsZero() {
			lr.AcquiredAt = l.AcquiredAt.UTC().Format(time.RFC3339Nano)
		}
		if acqErr != nil {
			log.Printf("command %d: lock request got no reply (%v) but the read-back shows our lock", id, acqErr)
		}
		return lr, ""
	case l.Held:
		_ = a.buf.JournalLock(id, "", lockNone, "")
		return lr, "lock_held_by_other_owner"
	default:
		_ = a.buf.JournalLock(id, "", lockNone, "")
		return lr, "lock_unconfirmed"
	}
}

// paymentCheck reads the independent source after the lock: no open transaction, read < 5 s ago.
func (a *Agent) paymentCheck(ctx context.Context) (map[string]any, string) {
	cctx, cancel := context.WithTimeout(ctx, stepTimeout)
	defer cancel()
	asked := time.Now()
	ps, err := a.payment.GetPaymentState(cctx)
	got := time.Now()
	pc := map[string]any{"source": a.paymentCfg.Type, "checked_at": got.UTC().Format(time.RFC3339Nano)}
	if err != nil {
		pc["error"] = err.Error()
		return pc, "payment_unverified"
	}
	pc["state"], pc["open_transactions"] = ps.State, ps.OpenTransactions
	readAt := ps.ReadAt
	if readAt.IsZero() {
		readAt = asked
	}
	pc["read_at"] = readAt.UTC().Format(time.RFC3339Nano)
	if age := got.Sub(readAt); age > paymentMaxAge || age < -paymentMaxAge {
		pc["age_ms"] = age.Milliseconds()
		return pc, "payment_unverified"
	}
	if ps.State != "idle" || ps.OpenTransactions > 0 {
		return pc, "payment_open"
	}
	return pc, ""
}

// release releases our lock and confirms it by reading it back. Returns true if it's gone.
func (a *Agent) release(ctx context.Context, id int64, tag string, lr *lockReport) bool {
	// Each call gets its own time limit, so a slow source doesn't turn a release into "unknown".
	cctx, cancel := context.WithTimeout(ctx, stepTimeout)
	relErr := a.payment.ReleaseLock(cctx, tag)
	cancel()
	cctx, cancel = context.WithTimeout(ctx, stepTimeout)
	l, readErr := a.payment.ReadLock(cctx)
	cancel()
	switch {
	case readErr != nil:
		_ = a.buf.JournalLock(id, "", lockUnknown, "")
		if lr != nil {
			lr.StateAfter = lockUnknown
		}
		return false
	case l.Held && l.OwnerTag == tag:
		log.Printf("command %d: lock still held after release (%v)", id, relErr)
		if lr != nil {
			lr.StateAfter = lockHeld
		}
		return false
	}
	_ = a.buf.JournalLock(id, "", lockReleased, "")
	if lr != nil {
		lr.StateAfter = lockReleased
		lr.ReleasedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	return true
}

// precheck re-runs the detection check for the incident type. ok is false if it can't be run.
func (a *Agent) precheck(ctx context.Context, check string, cfg effectiveConfig) (bool, map[string]any, bool) {
	d := map[string]any{"check": check, "at": time.Now().UTC().Format(time.RFC3339Nano)}
	switch check {
	case "app_crash":
		if len(cfg.WatchedProcesses) == 0 {
			return false, d, false
		}
		procs := runningProcesses(ctx, cfg.WatchedProcesses)
		d["processes"] = procs
		for _, running := range procs {
			if !running {
				return true, d, true
			}
		}
		return false, d, true
	case "app_freeze":
		if cfg.AppHealthURL == "" {
			return false, d, false
		}
		ready, ms, _ := checkAppHealth(ctx, cfg.AppHealthURL)
		d["app_ready"], d["app_health_ms"] = ready, ms
		return !ready, d, true
	case "spooler_stopped":
		_, spooler := printerStatus(ctx, cfg.Printers)
		d["spooler_state"] = spooler
		if spooler == "" {
			return false, d, false
		}
		return spooler == "stopped", d, true
	case "print_jobs_stuck":
		if len(cfg.Printers) == 0 {
			return false, d, false
		}
		jobs, ok := printJobs(ctx, cfg.Printers[0])
		d["jobs"] = jobs
		return len(jobs) > 0, d, ok
	}
	return false, d, false
}

// healthChecks is one pass of the checks a fresh validation needs: the app is running and ready,
// the payment source answers with no open transaction, and (for print actions) the spooler runs.
func (a *Agent) healthChecks(ctx context.Context, cfg effectiveConfig, printing bool) (bool, map[string]any) {
	checks := map[string]any{}
	ok := true
	if len(cfg.WatchedProcesses) > 0 {
		procs := runningProcesses(ctx, cfg.WatchedProcesses)
		checks["processes"] = procs
		for _, r := range procs {
			ok = ok && r
		}
	}
	if cfg.AppHealthURL != "" {
		ready, _, _ := checkAppHealth(ctx, cfg.AppHealthURL)
		checks["app_ready"] = ready
		ok = ok && ready
	}
	if a.payment != nil {
		cctx, cancel := context.WithTimeout(ctx, stepTimeout)
		ps, err := a.payment.GetPaymentState(cctx)
		cancel()
		if err != nil {
			checks["payment"] = "unreachable"
			ok = false
		} else {
			checks["payment"] = ps.State
			ok = ok && ps.State == "idle" && ps.OpenTransactions == 0
		}
	}
	if printing {
		_, spooler := printerStatus(ctx, cfg.Printers)
		checks["spooler_state"] = spooler
		ok = ok && spooler == "running"
	}
	return ok, checks
}

// validate waits up to `timeout` for the fault to clear and the kiosk to be healthy. Printer
// actions also print a test receipt and wait for its job to complete (plan §5 rule 16).
func (a *Agent) validate(ctx context.Context, cmd *Command, cfg effectiveConfig, timeout time.Duration) Validation {
	deadline := time.Now().Add(timeout)
	printing := cmd.Action == "restart_spooler" || cmd.Action == "clear_print_queue"
	var checks map[string]any
	ok := false
	for {
		ok, checks = a.healthChecks(ctx, cfg, printing)
		if present, d, supported := a.precheck(ctx, cmd.check(), cfg); supported {
			checks["fault_cleared"] = !present
			checks["fault_check"] = d
			ok = ok && !present
		}
		if ok || time.Now().After(deadline) || ctx.Err() != nil {
			break
		}
		time.Sleep(2 * time.Second)
	}
	if ok && printing {
		if want, _ := cmd.Validation["test_receipt"].(bool); want {
			ok = a.testReceipt(ctx, commandPrinter(cmd, cfg), deadline, checks)
		}
	}
	return Validation{OK: ok, Checks: checks, At: time.Now().UTC().Format(time.RFC3339Nano)}
}

func (a *Agent) testReceipt(ctx context.Context, printer string, deadline time.Time, checks map[string]any) bool {
	if printer == "" {
		checks["test_receipt"] = "no printer configured"
		return false
	}
	job, err := printTestReceipt(ctx, printer)
	if err != nil {
		checks["test_receipt"] = err.Error()
		return false
	}
	for time.Now().Before(deadline.Add(30 * time.Second)) {
		if jobCompleted(ctx, printer, job) {
			checks["test_receipt"] = "printed: job " + job
			return true
		}
		time.Sleep(2 * time.Second)
	}
	checks["test_receipt"] = "job " + job + " didn't complete"
	return false
}

// returnToService releases a StackLens lock after a fresh validation, when an operator asked for it
// (plan §3 "Returning a kiosk to service").
func (a *Agent) returnToService(ctx context.Context, cmd *Command) {
	res := commandResult{CommandID: cmd.CommandID, Action: cmd.Action}
	if a.payment == nil {
		res.Status, res.Reason = "failed", "payment_source_not_configured"
		a.finish(cmd.CommandID, res, true)
		return
	}
	ok, checks := a.healthChecks(ctx, a.config(), false)
	v := Validation{OK: ok, Checks: checks, At: time.Now().UTC().Format(time.RFC3339Nano)}
	res.Validation = &v
	if !ok {
		res.Status, res.Reason, res.FailedStep = "failed", "validation_failed", "validation"
		a.finish(cmd.CommandID, res, true)
		return
	}
	lr := &lockReport{}
	res.Lock = lr
	if a.release(ctx, cmd.CommandID, ownerTag(a.id), lr) {
		_ = a.buf.JournalReleaseAll()
		res.Status = "released"
		log.Printf("command %d: returned to service, lock released", cmd.CommandID)
	} else {
		res.Status, res.Reason, res.FailedStep = "failed", "release_unconfirmed", "release"
	}
	a.finish(cmd.CommandID, res, true)
}

// finish puts the result in the durable send buffer (and marks the journal entry done).
func (a *Agent) finish(id int64, res commandResult, journalled bool) {
	log.Printf("command %d result: %s %s %s", id, res.Status, res.Reason, res.FailedStep)
	it, err := a.makeItem("event", map[string]any{
		"type": "command_result", "severity": "info", "payload": res,
	})
	if err != nil {
		log.Printf("command %d: result: %v", id, err)
		return
	}
	jid := int64(0)
	if journalled {
		jid = id
	}
	if err := a.buf.FinishWithResult(jid, it, res); err != nil {
		log.Printf("command %d: saving result: %v", id, err)
		return
	}
	a.triggerSend()
}

// reconcile runs on every start before anything else (plan §3): it reports commands interrupted by
// a restart, never re-running them, and any StackLens lock that may still be held. It never
// releases a lock by itself.
func (a *Agent) reconcile(ctx context.Context) {
	unfinished, err := a.buf.Unfinished()
	if err != nil {
		log.Printf("reconcile: %v", err)
	}
	for _, r := range unfinished {
		ran := r.State == jExecuting || r.State == jExecuted
		log.Printf("reconcile: command %d was interrupted at %s (action may have run: %v)", r.CommandID, r.State, ran)
		res := commandResult{CommandID: r.CommandID, Status: "interrupted", FailedStep: r.State, Action: r.Action, ActionRan: ran,
			Lock: &lockReport{RequestID: r.LockRequestID, StateAfter: r.LockState}}
		a.finish(r.CommandID, res, true)
	}

	outstanding, _ := a.buf.OutstandingLocks(0)
	tag := ownerTag(a.id)
	state := ""
	if a.payment == nil {
		if len(outstanding) > 0 {
			state = lockUnknown
		}
	} else {
		cctx, cancel := context.WithTimeout(ctx, stepTimeout)
		l, err := a.payment.ReadLock(cctx)
		cancel()
		switch {
		case err != nil && len(outstanding) > 0:
			state = lockUnknown
		case err == nil && l.Held && l.OwnerTag == tag:
			state = lockHeld
		case err == nil && len(outstanding) > 0:
			// The lock isn't held: the request never took effect, or someone released it.
			for _, r := range outstanding {
				_ = a.buf.JournalLock(r.CommandID, "", lockReleased, "")
			}
			log.Printf("reconcile: %d journalled lock(s) not held at the payment source", len(outstanding))
		}
	}
	if state == "" {
		return
	}
	var cmdID int64
	for _, r := range outstanding {
		_ = a.buf.JournalLock(r.CommandID, "", state, "")
		cmdID = r.CommandID
	}
	log.Printf("reconcile: StackLens maintenance lock found on startup (%s); the kiosk stays out of service", state)
	if err := a.newItem("event", map[string]any{
		"type": "lock_found_on_startup", "severity": "critical",
		"payload": map[string]any{"command_id": cmdID, "state": state, "owner_tag": tag},
	}); err != nil {
		log.Printf("reconcile: %v", err)
	}
	a.triggerSend()
}

// quickValidation is the per-tick validation the server uses for Return to service.
func quickValidation(t Telemetry, paymentConfigured bool) map[string]any {
	ok := true
	checks := map[string]any{}
	if p, has := t.Extra["processes"].(map[string]bool); has {
		checks["processes"] = p
		for _, r := range p {
			ok = ok && r
		}
	}
	if t.AppReady != nil {
		checks["app_ready"] = *t.AppReady
		ok = ok && *t.AppReady
	}
	if paymentConfigured {
		state := ""
		if t.PaymentState != nil {
			state = *t.PaymentState
		}
		checks["payment"] = state
		ok = ok && state == "idle"
	}
	return map[string]any{"ok": ok, "checks": checks, "at": time.Now().UTC().Format(time.RFC3339Nano)}
}

// ensureCommandKey pins the server's command key if this agent was enrolled before signing existed
// (trust on first use, logged). Agents enrolled since get the key at enrolment.
func (a *Agent) ensureCommandKey(ctx context.Context) {
	if commandKey(a.id) != "" {
		return
	}
	sc, err := a.client.Config(ctx)
	if err != nil || sc.CommandPublicKey == "" {
		return
	}
	idMu.Lock()
	a.id.CommandPublicKey = sc.CommandPublicKey
	err = saveIdentity(a.dataDir, a.id)
	idMu.Unlock()
	if err != nil {
		log.Printf("command key: %v", err)
		return
	}
	log.Printf("command key pinned from the server (first use): %s…", fmt.Sprint(sc.CommandPublicKey[:12]))
}
