package main

import (
	"context"
	"log"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"time"

	"github.com/shirou/gopsutil/v4/process"
)

// Resource caps and a self-watchdog (plan §6 phase 4, hardening; plan §8: < 2% CPU, < 50 MB RAM).
//
// The Go runtime is asked to stay under a soft memory limit and to use at most two CPUs. If the
// agent's resident memory still stays above the hard limit for three checks in a row, it exits with
// code 3 while no command is running; the service manager (systemd Restart=always, Windows service
// recovery, launchd KeepAlive) starts it again. The execution journal makes a restart safe.

const (
	softMemoryLimit  = 64 << 20
	defaultHardRSSMB = 200
	watchdogStrikes  = 3
)

func envInt(name string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(name)); err == nil && v > 0 {
		return v
	}
	return def
}

func applyResourceCaps() {
	debug.SetMemoryLimit(softMemoryLimit)
	if runtime.NumCPU() > 2 {
		runtime.GOMAXPROCS(2)
	}
}

func (a *Agent) watchdog(ctx context.Context) {
	hardMB := envInt("STACKLENS_AGENT_MAX_RSS_MB", defaultHardRSSMB)
	every := time.Duration(envInt("STACKLENS_AGENT_WATCHDOG_SEC", 60)) * time.Second
	self, err := process.NewProcessWithContext(ctx, int32(os.Getpid()))
	if err != nil {
		return
	}
	strikes := 0
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		m, err := self.MemoryInfoWithContext(ctx)
		if err != nil || m == nil {
			continue
		}
		rssMB := int(m.RSS >> 20)
		if rssMB <= hardMB {
			strikes = 0
			continue
		}
		strikes++
		log.Printf("watchdog: agent memory %d MB is above %d MB (%d/%d)", rssMB, hardMB, strikes, watchdogStrikes)
		if strikes < watchdogStrikes {
			continue
		}
		a.rec.mu.Lock()
		busy := len(a.rec.pending) > 0
		a.rec.mu.Unlock()
		if busy {
			log.Printf("watchdog: a command is running; restarting after it finishes")
			continue
		}
		log.Printf("watchdog: restarting the agent to free memory (exit 3; the service manager starts it again)")
		os.Exit(3)
	}
}
