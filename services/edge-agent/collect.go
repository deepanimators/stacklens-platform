package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/shirou/gopsutil/v4/process"
)

// Telemetry is one sample, matching the server's telemetry item.
type Telemetry struct {
	CPU          *float64       `json:"cpu"`
	Mem          *float64       `json:"mem"`
	Disk         *float64       `json:"disk"`
	NetOK        *bool          `json:"net_ok"`
	AppReady     *bool          `json:"app_ready"`
	AppHealthMs  *int           `json:"app_health_ms"`
	PaymentState *string        `json:"payment_state"`
	PrinterState *string        `json:"printer_state"`
	SpoolerState *string        `json:"spooler_state"`
	Extra        map[string]any `json:"extra,omitempty"`
}

func ptr[T any](v T) *T { return &v }

func rootPath() string {
	if runtime.GOOS == "windows" {
		return `C:\`
	}
	return "/"
}

// collect gathers one sample. Each probe is best effort: a failed probe leaves its field empty.
func collect(ctx context.Context, server string, cfg effectiveConfig) Telemetry {
	t := Telemetry{Extra: map[string]any{}}

	if p, err := cpu.PercentWithContext(ctx, 0, false); err == nil && len(p) > 0 {
		t.CPU = ptr(p[0])
	}
	if v, err := mem.VirtualMemoryWithContext(ctx); err == nil {
		t.Mem = ptr(v.UsedPercent)
	}
	if d, err := disk.UsageWithContext(ctx, rootPath()); err == nil {
		t.Disk = ptr(d.UsedPercent)
	}

	t.NetOK = ptr(canReach(server))

	if cfg.AppHealthURL != "" {
		ready, ms, body := checkAppHealth(ctx, cfg.AppHealthURL)
		t.AppReady = ptr(ready)
		if ms >= 0 {
			t.AppHealthMs = ptr(ms)
		}
		// The app's own transaction state is extra evidence only, never the payment safeguard (plan §3).
		if s, ok := body["transaction_state"].(string); ok {
			t.Extra["app_transaction_state"] = s
		}
		// Screen state and version as the app reports them (plan §6 phase 4); shown, never acted on.
		if s, ok := body["screen_state"].(string); ok {
			t.Extra["app_screen_state"] = s
		}
		if s, ok := body["version"].(string); ok {
			t.Extra["app_version"] = s
		}
	}

	if len(cfg.WatchedProcesses) > 0 {
		t.Extra["processes"] = runningProcesses(ctx, cfg.WatchedProcesses)
	}

	printer, spooler := printerStatus(ctx, cfg.Printers)
	if printer != "" {
		t.PrinterState = ptr(printer)
	}
	if spooler != "" {
		t.SpoolerState = ptr(spooler)
	}
	if len(t.Extra) == 0 {
		t.Extra = nil
	}
	return t
}

// canReach checks DNS and a TCP connection to the StackLens server.
func canReach(server string) bool {
	u, err := url.Parse(server)
	if err != nil {
		return false
	}
	hostPort := u.Host
	if u.Port() == "" {
		if u.Scheme == "https" {
			hostPort = net.JoinHostPort(u.Hostname(), "443")
		} else {
			hostPort = net.JoinHostPort(u.Hostname(), "80")
		}
	}
	conn, err := net.DialTimeout("tcp", hostPort, 3*time.Second)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// checkAppHealth calls the kiosk app's health endpoint. Ready means a 2xx answer whose JSON
// doesn't say ready=false.
func checkAppHealth(ctx context.Context, healthURL string) (bool, int, map[string]any) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, healthURL, nil)
	if err != nil {
		return false, -1, nil
	}
	start := time.Now()
	resp, err := http.DefaultClient.Do(req)
	ms := int(time.Since(start).Milliseconds())
	if err != nil {
		return false, -1, nil
	}
	defer resp.Body.Close()
	body := map[string]any{}
	_ = json.NewDecoder(http.MaxBytesReader(nil, resp.Body, 64<<10)).Decode(&body)
	ready := resp.StatusCode >= 200 && resp.StatusCode < 300
	if r, ok := body["ready"].(bool); ok && !r {
		ready = false
	}
	return ready, ms, body
}

// runningProcesses reports whether each watched process is running. An entry is a process name
// ("KioskApp.exe"), or "cmd:<text>" to match part of the command line, for apps that run inside an
// interpreter (java, python, node) where the process name alone isn't unique.
func runningProcesses(ctx context.Context, names []string) map[string]bool {
	out := make(map[string]bool, len(names))
	needCmdline := false
	for _, n := range names {
		out[n] = false
		if strings.HasPrefix(n, "cmd:") {
			needCmdline = true
		}
	}
	procs, err := process.ProcessesWithContext(ctx)
	if err != nil {
		return out
	}
	self := int32(os.Getpid())
	for _, p := range procs {
		if p.Pid == self {
			continue
		}
		name, err := p.NameWithContext(ctx)
		if err != nil {
			continue
		}
		cmdline := ""
		if needCmdline {
			cmdline, _ = p.CmdlineWithContext(ctx)
		}
		for _, want := range names {
			if pattern, ok := strings.CutPrefix(want, "cmd:"); ok {
				if pattern != "" && strings.Contains(cmdline, pattern) {
					out[want] = true
				}
			} else if strings.EqualFold(name, want) || strings.EqualFold(strings.TrimSuffix(name, ".exe"), want) {
				out[want] = true
			}
		}
	}
	return out
}

func hardwareInfo() (map[string]any, string, string) {
	hw := map[string]any{"arch": runtime.GOARCH, "cpus": runtime.NumCPU()}
	hostname, osName := "", runtime.GOOS
	if h, err := host.Info(); err == nil {
		hostname = h.Hostname
		osName = strings.TrimSpace(h.Platform + " " + h.PlatformVersion)
		hw["kernel"] = h.KernelVersion
	}
	if c, err := cpu.Info(); err == nil && len(c) > 0 {
		hw["cpu_model"] = c[0].ModelName
	}
	if v, err := mem.VirtualMemory(); err == nil {
		hw["mem_total_mb"] = v.Total / (1 << 20)
	}
	return hw, hostname, osName
}

// deviceUID is a stable machine id, so a re-installed agent is recognised as the same device.
func deviceUID() string {
	if id, err := host.HostID(); err == nil && id != "" {
		return id
	}
	h, _ := host.Info()
	if h != nil && h.Hostname != "" {
		return "host-" + h.Hostname
	}
	return ""
}
