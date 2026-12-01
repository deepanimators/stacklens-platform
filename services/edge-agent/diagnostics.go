package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"os"
	"regexp"
	"strings"
	"time"
)

// Remote diagnostics (plan §6 phase 4): `collect_diagnostics` is a read-only command. It runs a
// fixed set of checks and changes nothing on the kiosk, so it takes no maintenance lock and needs
// no `begin`. Log lines are redacted here, before the result leaves the kiosk.

const (
	diagLogLines     = 50
	diagLogLineMax   = 300
	diagLogReadBytes = 64 * 1024
	diagMaxJobs      = 20
	diagMaxBytes     = 48 * 1024
)

var agentStarted = time.Now()

var redactions = []struct {
	re   *regexp.Regexp
	with string
}{
	// Bearer tokens first, so the key=value rule below doesn't stop at the word "Bearer".
	{regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+`), "Bearer [redacted]"},
	// Secrets and card verification values given as key=value or key: value.
	{regexp.MustCompile(`(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|cvv2?|cvc|pin)\b(\s*[:=]\s*)("[^"]*"|\S+)`), "${1}${2}[redacted]"},
	// Magnetic stripe track data.
	{regexp.MustCompile(`%B\d{12,19}\^[^?]*\?`), "[card]"},
	{regexp.MustCompile(`;\d{12,19}=\d+\?`), "[card]"},
	// Card numbers: 13–19 digits, optionally grouped by spaces or dashes. Masked whether or not the
	// Luhn check passes: a false positive costs a log detail, a miss leaks a card number.
	{regexp.MustCompile(`\b\d(?:[ -]?\d){12,18}\b`), "[card]"},
	{regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`), "[email]"},
	{regexp.MustCompile(`\+\d[\d ()-]{7,}\d`), "[phone]"},
}

// redact removes card data, personal data and secrets from one line. It returns the line and the
// number of replacements made.
func redact(s string) (string, int) {
	n := 0
	for _, r := range redactions {
		s = r.re.ReplaceAllStringFunc(s, func(m string) string {
			n++
			return r.re.ReplaceAllString(m, r.with)
		})
	}
	return s, n
}

// tailLines reads the last n lines of a file without reading all of it.
func tailLines(path string, n int) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	start := info.Size() - diagLogReadBytes
	if start < 0 {
		start = 0
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	lines := strings.Split(strings.TrimRight(string(b), "\r\n"), "\n")
	if start > 0 && len(lines) > 0 {
		lines = lines[1:] // the first line was probably cut in half
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return lines, nil
}

// diagnose runs the read-only checks for a collect_diagnostics command and reports them.
func (a *Agent) diagnose(ctx context.Context, cmd *Command) {
	res := commandResult{CommandID: cmd.CommandID, Action: cmd.Action}
	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	d := a.collectDiagnostics(cctx)
	res.Status = "collected"
	res.Diagnostics = d
	log.Printf("command %d: diagnostics collected (%d log lines, %d redactions)", cmd.CommandID, len(d["log"].(map[string]any)["lines"].([]string)), d["redactions"])
	a.finish(cmd.CommandID, res, true)
}

func (a *Agent) collectDiagnostics(ctx context.Context) map[string]any {
	cfg := a.config()
	redacted := 0
	d := map[string]any{"collected_at": time.Now().UTC().Format(time.RFC3339Nano)}

	buffered, _ := a.buf.Count()
	locks, _ := a.buf.OutstandingLocks(0)
	agentInfo := map[string]any{
		"version":          version,
		"uptime_sec":       int(time.Since(agentStarted).Seconds()),
		"boot_id":          a.bootID,
		"buffered_items":   buffered,
		"journalled_locks": len(locks),
	}
	if !a.lastFailure.IsZero() {
		agentInfo["last_send_failure"] = a.lastFailure.UTC().Format(time.RFC3339Nano)
	}
	d["agent"] = agentInfo

	t := collect(ctx, a.id.Server, cfg)
	d["system"] = map[string]any{"cpu": t.CPU, "mem": t.Mem, "disk": t.Disk, "server_reachable": t.NetOK}

	app := map[string]any{"configured": cfg.AppHealthURL != ""}
	if cfg.AppHealthURL != "" {
		ready, ms, body := checkAppHealth(ctx, cfg.AppHealthURL)
		app["ready"], app["health_ms"] = ready, ms
		// Only the fields StackLens knows; anything else the app returns stays on the kiosk.
		for _, k := range []string{"transaction_state", "screen_state", "version", "uptime_s"} {
			if v, ok := body[k]; ok {
				app[k] = v
			}
		}
	}
	if len(cfg.WatchedProcesses) > 0 {
		app["processes"] = runningProcesses(ctx, cfg.WatchedProcesses)
	}
	d["app"] = app

	printers := map[string]any{}
	if t.PrinterState != nil {
		printers["printer_state"] = *t.PrinterState
	}
	if t.SpoolerState != nil {
		printers["spooler_state"] = *t.SpoolerState
	}
	queues := map[string]any{}
	for _, p := range cfg.Printers {
		jobs, ok := printJobs(ctx, p)
		if !ok {
			queues[p] = map[string]any{"readable": false}
			continue
		}
		q := map[string]any{"readable": true, "job_count": len(jobs)}
		if len(jobs) > diagMaxJobs {
			jobs = jobs[:diagMaxJobs]
		}
		q["jobs"] = jobs
		queues[p] = q
	}
	printers["queues"] = queues
	d["printers"] = printers

	if a.payment != nil {
		pctx, cancel := context.WithTimeout(ctx, stepTimeout)
		ps := map[string]any{"source": a.paymentCfg.Type}
		if st, err := a.payment.GetPaymentState(pctx); err == nil {
			ps["state"], ps["open_transactions"] = st.State, st.OpenTransactions
		} else {
			ps["error"] = err.Error()
		}
		if l, err := a.payment.ReadLock(pctx); err == nil {
			ps["lock_held"] = l.Held
			ps["lock_ours"] = l.Held && l.OwnerTag == ownerTag(a.id)
		}
		cancel()
		d["payment"] = ps
	}

	logInfo := map[string]any{"lines": []string{}}
	if cfg.AppLogPath != "" {
		lines, err := tailLines(cfg.AppLogPath, diagLogLines)
		if err != nil {
			logInfo["error"] = "log_unreadable"
		} else {
			out := make([]string, 0, len(lines))
			for _, l := range lines {
				l, n := redact(l)
				redacted += n
				if len(l) > diagLogLineMax {
					l = l[:diagLogLineMax] + "…"
				}
				out = append(out, l)
			}
			logInfo["lines"] = out
		}
	}
	d["log"] = logInfo
	d["redactions"] = redacted

	// Keep the result small: drop log lines from the oldest until it fits.
	for {
		b, _ := json.Marshal(d)
		lines := logInfo["lines"].([]string)
		if len(b) <= diagMaxBytes || len(lines) == 0 {
			break
		}
		logInfo["lines"] = lines[len(lines)/4+1:]
		logInfo["truncated"] = true
	}
	return d
}
