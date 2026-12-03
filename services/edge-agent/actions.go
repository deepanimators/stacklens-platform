package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/shirou/gopsutil/v4/process"
)

// RecoveryConfig is the kiosk's local allow-list (agent.json "recovery"). The server can only ask
// for compiled-in action types, and each one acts only on what is named here (plan §3).
type RecoveryConfig struct {
	// Apps the agent may restart, by the name the playbook uses (for example "kiosk-app").
	Apps map[string]AppLaunch `json:"apps,omitempty"`
	// Spooler allows restarting the print spooler (S4a).
	Spooler bool `json:"spooler,omitempty"`
	// Printers whose queue may be cleared (S4c) and that may print a test receipt.
	Printers []string `json:"printers,omitempty"`
}

// AppLaunch says how the kiosk app is started, which decides how it's restarted (plan §3, D9):
//   - "service": a Windows service, systemd unit or launchd job (`service` names it; on macOS use
//     the full launchd target, for example "system/com.example.kiosk");
//   - "kill": end the process and let its supervisor (Shell Launcher restart-on-exit, a user-level
//     service) start it again;
//   - "process": end the process and start it with `start`. For dev machines and test rigs, where
//     nothing else supervises the app.
type AppLaunch struct {
	Method  string            `json:"method"`
	Service string            `json:"service,omitempty"`
	Match   string            `json:"match,omitempty"` // process name, or "cmd:<text>" to match the command line
	Start   []string          `json:"start,omitempty"`
	Cwd     string            `json:"cwd,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	Log     string            `json:"log,omitempty"`
}

// compiledActions is the complete set of things a command can ask for. There is no remote shell.
var compiledActions = map[string]bool{
	"restart_app":       true,
	"restart_spooler":   true,
	"clear_print_queue": true,
	"release_lock":      true,
	// Read-only: changes nothing on the kiosk (plan §6 phase 4).
	"collect_diagnostics": true,
	// A technician's remote desktop session, only with agent.json "remote_desktop" (plan §6 phase 4d).
	"open_remote_session": true,
}

// allowed checks a command's parameters against the local allow-list.
func allowed(cmd *Command, rc *RecoveryConfig, cfg effectiveConfig) error {
	if cmd.Action == "release_lock" {
		return nil // only ever reduces what's locked
	}
	if cmd.Action == "collect_diagnostics" {
		return nil // read-only; execute refuses it only if agent.json sets "diagnostics": false
	}
	if rc == nil {
		return errors.New("recovery_not_enabled_on_kiosk")
	}
	switch cmd.Action {
	case "restart_app":
		name, _ := cmd.Params["app"].(string)
		l, ok := rc.Apps[name]
		if !ok {
			return fmt.Errorf("app_not_allowed: %q", name)
		}
		switch l.Method {
		case "service":
			if l.Service == "" {
				return errors.New("app_misconfigured: service name missing")
			}
		case "kill":
			if l.Match == "" {
				return errors.New("app_misconfigured: match missing")
			}
		case "process":
			if l.Match == "" || len(l.Start) == 0 {
				return errors.New("app_misconfigured: match or start missing")
			}
		default:
			return fmt.Errorf("app_misconfigured: unknown method %q", l.Method)
		}
	case "restart_spooler":
		if !rc.Spooler {
			return errors.New("spooler_restart_not_allowed")
		}
	case "clear_print_queue":
		p := commandPrinter(cmd, cfg)
		if p == "" || !contains(rc.Printers, p) {
			return fmt.Errorf("printer_not_allowed: %q", p)
		}
	}
	return nil
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}

// commandPrinter is the printer named in the command, or the first monitored printer.
func commandPrinter(cmd *Command, cfg effectiveConfig) string {
	if p, ok := cmd.Params["printer"].(string); ok && p != "" {
		return p
	}
	if len(cfg.Printers) > 0 {
		return cfg.Printers[0]
	}
	return ""
}

// runAction runs one allowed action, once.
func runAction(ctx context.Context, cmd *Command, rc *RecoveryConfig, cfg effectiveConfig) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	switch cmd.Action {
	case "restart_app":
		l := rc.Apps[cmd.Params["app"].(string)]
		switch l.Method {
		case "service":
			return restartService(ctx, l.Service)
		case "kill":
			n, err := stopProcesses(ctx, l.Match)
			return fmt.Sprintf("ended %d process(es); its supervisor restarts it", n), err
		case "process":
			n, err := stopProcesses(ctx, l.Match)
			if err != nil {
				return "", err
			}
			pid, err := startProcess(l)
			return fmt.Sprintf("ended %d process(es), started pid %d", n, pid), err
		}
	case "restart_spooler":
		return restartService(ctx, spoolerService())
	case "clear_print_queue":
		return cancelAllJobs(ctx, commandPrinter(cmd, cfg))
	}
	return "", fmt.Errorf("unknown action %q", cmd.Action)
}

func spoolerService() string {
	switch runtime.GOOS {
	case "windows":
		return "Spooler"
	case "darwin":
		return "system/org.cups.cupsd"
	}
	return "cups"
}

// restartService restarts a service by name; stop and start keep the print queue (S4a).
func restartService(ctx context.Context, name string) (string, error) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
			"Restart-Service -Name '"+strings.ReplaceAll(name, "'", "''")+"' -Force")
	case "darwin":
		cmd = exec.CommandContext(ctx, "launchctl", "kickstart", "-k", name)
	default:
		cmd = exec.CommandContext(ctx, "systemctl", "restart", name)
	}
	out, err := cmd.CombinedOutput()
	msg := strings.TrimSpace(string(out))
	if err != nil {
		return msg, fmt.Errorf("restart %s: %v %s", name, err, msg)
	}
	return "restarted " + name, nil
}

func matchingProcesses(ctx context.Context, match string) []*process.Process {
	procs, err := process.ProcessesWithContext(ctx)
	if err != nil {
		return nil
	}
	self := int32(os.Getpid())
	pattern, byCmd := strings.CutPrefix(match, "cmd:")
	var out []*process.Process
	for _, p := range procs {
		if p.Pid == self {
			continue
		}
		if byCmd {
			if c, err := p.CmdlineWithContext(ctx); err == nil && pattern != "" && strings.Contains(c, pattern) {
				out = append(out, p)
			}
			continue
		}
		if n, err := p.NameWithContext(ctx); err == nil &&
			(strings.EqualFold(n, match) || strings.EqualFold(strings.TrimSuffix(n, ".exe"), match)) {
			out = append(out, p)
		}
	}
	return out
}

// stopProcesses asks the matching processes to end, then kills any still running after 5 s (a hung
// app may never handle the request).
func stopProcesses(ctx context.Context, match string) (int, error) {
	procs := matchingProcesses(ctx, match)
	for _, p := range procs {
		_ = p.TerminateWithContext(ctx)
	}
	deadline := time.Now().Add(5 * time.Second)
	for _, p := range procs {
		for time.Now().Before(deadline) {
			if running, _ := p.IsRunningWithContext(ctx); !running {
				break
			}
			time.Sleep(200 * time.Millisecond)
		}
		if running, _ := p.IsRunningWithContext(ctx); running {
			if err := p.KillWithContext(ctx); err != nil {
				return len(procs), fmt.Errorf("kill pid %d: %v", p.Pid, err)
			}
		}
	}
	return len(procs), nil
}

// startProcess starts the app detached from the agent, so it keeps running if the agent restarts.
func startProcess(l AppLaunch) (int, error) {
	cmd := exec.Command(l.Start[0], l.Start[1:]...)
	cmd.Dir = l.Cwd
	cmd.Env = os.Environ()
	for k, v := range l.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	out := os.DevNull
	if l.Log != "" {
		out = l.Log
	}
	f, err := os.OpenFile(out, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	cmd.Stdout, cmd.Stderr = f, f
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	go func() { _ = cmd.Wait() }()
	return cmd.Process.Pid, nil
}
