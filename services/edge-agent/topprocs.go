package main

import (
	"context"
	"os"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/shirou/gopsutil/v4/process"
)

// Top-process attribution for S5 (plan §6 phase 4): which processes use the most CPU and memory,
// so a resource alert names the likely culprit. CPU is measured as the change in each process's
// CPU time since the previous sample, divided by the wall time and the number of CPUs, so it's
// comparable with the system CPU figure.

const (
	topN = 3
	// Attribution runs every tick while the kiosk is busy, otherwise every 4th tick, to keep the
	// agent's own overhead low (plan §8: < 2% CPU).
	topBusyCPU = 50.0
	topBusyMem = 60.0
	topEvery   = 4
)

type procCPU struct {
	total float64 // user + system seconds
	at    time.Time
}

type procTracker struct {
	prev map[int32]procCPU
	tick int
}

type topProc struct {
	Name  string  `json:"name"`
	PID   int32   `json:"pid"`
	CPU   float64 `json:"cpu_pct,omitempty"`
	MemMB float64 `json:"mem_mb,omitempty"`
}

// sample returns the top processes by CPU and by memory, or nil when it's not this tick's turn.
func (pt *procTracker) sample(ctx context.Context, sysCPU, sysMem *float64) map[string]any {
	pt.tick++
	busy := (sysCPU != nil && *sysCPU >= topBusyCPU) || (sysMem != nil && *sysMem >= topBusyMem)
	if !busy && pt.tick%topEvery != 1 && pt.prev != nil {
		return nil
	}
	procs, err := process.ProcessesWithContext(ctx)
	if err != nil {
		return nil
	}
	now := time.Now()
	self := int32(os.Getpid())
	next := make(map[int32]procCPU, len(procs))
	var byCPU, byMem []topProc
	cpus := float64(runtime.NumCPU())
	for _, p := range procs {
		if p.Pid == self || p.Pid == 0 {
			continue
		}
		name, err := p.NameWithContext(ctx)
		if err != nil || name == "" {
			continue
		}
		name = strings.TrimSuffix(name, ".exe")
		if t, err := p.TimesWithContext(ctx); err == nil {
			cur := procCPU{total: t.User + t.System, at: now}
			next[p.Pid] = cur
			if old, ok := pt.prev[p.Pid]; ok {
				if wall := cur.at.Sub(old.at).Seconds(); wall > 0 {
					pct := (cur.total - old.total) / wall / cpus * 100
					if pct > 0.5 {
						byCPU = append(byCPU, topProc{Name: name, PID: p.Pid, CPU: round1(pct)})
					}
				}
			}
		}
		if m, err := p.MemoryInfoWithContext(ctx); err == nil && m != nil {
			byMem = append(byMem, topProc{Name: name, PID: p.Pid, MemMB: round1(float64(m.RSS) / (1 << 20))})
		}
	}
	pt.prev = next
	sort.Slice(byCPU, func(i, j int) bool { return byCPU[i].CPU > byCPU[j].CPU })
	sort.Slice(byMem, func(i, j int) bool { return byMem[i].MemMB > byMem[j].MemMB })
	if len(byCPU) > topN {
		byCPU = byCPU[:topN]
	}
	if len(byMem) > topN {
		byMem = byMem[:topN]
	}
	return map[string]any{"cpu": byCPU, "mem": byMem}
}

func round1(v float64) float64 { return float64(int(v*10+0.5)) / 10 }
