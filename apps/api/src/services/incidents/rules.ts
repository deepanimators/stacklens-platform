/**
 * Detection rules for the kiosk POC (plan §1 scenarios, §5 rule 3).
 * Thresholds come from the kiosk's monitoring profile (`monitoring_profiles.thresholds`).
 */

export type Severity = "critical" | "high" | "warning" | "info";
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, high: 2, critical: 3 };

export interface Thresholds {
  cpu_pct: number;
  mem_pct: number;
  /** Live checks in a row before a fault counts (plan §5 rule 3: 3 × 15 s). */
  consecutive: number;
  /** Live checks in a row for sustained CPU/memory (S5). */
  resource_consecutive: number;
  /** Healthy live checks in a row before an incident auto-resolves. */
  clear_after: number;
  /** Seconds an incident waits for other kiosks in the store before alerting on its own. */
  alert_delay_sec: number;
  /** App-error incidents resolve after this many minutes without a new error. */
  app_error_quiet_min: number;
  /** A print job waiting this long, with the spooler running and no printer fault, is stuck (S4c). */
  stuck_job_sec: number;
  /** Early-warning levels (recorded only, never acted on; plan D5). */
  signal_cpu_pct: number;
  signal_mem_pct: number;
  /** Per-device baselines (S5, plan §6 phase 4): days of live samples, and the warm-up before use. */
  baseline_days: number;
  baseline_warmup_hours: number;
  /** "Unusual" = above mean + max(sigma × standard deviation, min_delta percentage points). */
  baseline_sigma: number;
  baseline_min_delta: number;
  /** Early warning: memory rising at least this many points per hour over the window. */
  memory_climb_pct_per_hour: number;
  memory_climb_window_min: number;
}

/** One metric's normal level on one kiosk, from its own live samples. */
export interface Baseline {
  mean: number;
  sd: number;
  n: number;
  warm: boolean;
}
export type Baselines = Partial<Record<"cpu" | "mem", Baseline>>;

/** The level above which a metric is unusual for this kiosk. */
export function unusualLevel(b: Baseline, t: Thresholds): number {
  return b.mean + Math.max(t.baseline_sigma * b.sd, t.baseline_min_delta);
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  cpu_pct: 90,
  mem_pct: 90,
  consecutive: 3,
  resource_consecutive: 20,
  clear_after: 2,
  alert_delay_sec: 10,
  app_error_quiet_min: 15,
  stuck_job_sec: 180,
  signal_cpu_pct: 80,
  signal_mem_pct: 80,
  baseline_days: 7,
  baseline_warmup_hours: 24,
  baseline_sigma: 3,
  baseline_min_delta: 15,
  memory_climb_pct_per_hour: 10,
  memory_climb_window_min: 30,
};

export function thresholdsFrom(raw: unknown): Thresholds {
  const t = { ...DEFAULT_THRESHOLDS };
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (k in t && typeof v === "number" && Number.isFinite(v)) (t as any)[k] = v;
    }
  }
  return t;
}

export interface Sample {
  event_id: string;
  observed_at: Date;
  delivery: "live" | "replayed";
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  net_ok: boolean | null;
  app_ready: boolean | null;
  app_health_ms: number | null;
  printer_state: string | null;
  spooler_state: string | null;
  extra: Record<string, any> | null;
}

export interface TelemetryRule {
  ruleId: string;
  type: string;
  scenario: string;
  label: string;
  severity: Severity;
  /** Can several kiosks in one store share the cause? Then it's grouped (plan §5 rule 6). */
  groupable: boolean;
  consecutive(t: Thresholds): number;
  /** true = fault, false = healthy, null = this sample can't tell. */
  check(s: Sample, t: Thresholds, b?: Baselines): boolean | null;
  evidence(s: Sample): Record<string, unknown>;
}

function processes(s: Sample): Record<string, boolean> | null {
  const p = s.extra?.processes;
  return p && typeof p === "object" && Object.keys(p).length > 0 ? (p as Record<string, boolean>) : null;
}

export const TELEMETRY_RULES: TelemetryRule[] = [
  {
    ruleId: "S1.app_crash",
    type: "app_crash",
    scenario: "S1",
    label: "Kiosk app has stopped",
    severity: "critical",
    groupable: true,
    consecutive: (t) => t.consecutive,
    check: (s) => {
      const p = processes(s);
      return p ? Object.values(p).some((running) => running === false) : null;
    },
    evidence: (s) => ({
      missing_processes: Object.entries(processes(s) ?? {}).filter(([, r]) => !r).map(([n]) => n),
    }),
  },
  {
    ruleId: "S2.app_freeze",
    type: "app_freeze",
    scenario: "S2",
    label: "Kiosk app not responding",
    severity: "high",
    groupable: true,
    consecutive: (t) => t.consecutive,
    check: (s) => {
      if (s.app_ready === null || s.app_ready === undefined) return null;
      if (s.app_ready) return false;
      // Process missing is a crash (S1), not a freeze.
      const p = processes(s);
      if (p && Object.values(p).some((running) => running === false)) return null;
      return true;
    },
    evidence: (s) => ({ app_ready: s.app_ready, app_health_ms: s.app_health_ms }),
  },
  {
    ruleId: "S4a.spooler_stopped",
    type: "spooler_stopped",
    scenario: "S4a",
    label: "Print spooler stopped",
    severity: "high",
    groupable: true,
    consecutive: (t) => t.consecutive,
    check: (s) => (s.spooler_state ? s.spooler_state === "stopped" : null),
    evidence: (s) => ({ spooler_state: s.spooler_state }),
  },
  {
    ruleId: "S4b.printer_fault",
    type: "printer_fault",
    scenario: "S4b",
    label: "Receipt printer fault",
    severity: "warning",
    groupable: false, // physical faults are local to one printer
    consecutive: (t) => t.consecutive,
    check: (s) => (s.printer_state ? ["error", "disabled"].includes(s.printer_state) : null),
    evidence: (s) => ({ printer_state: s.printer_state }),
  },
  {
    ruleId: "S4c.print_jobs_stuck",
    type: "print_jobs_stuck",
    scenario: "S4c",
    label: "Print jobs stuck in the queue",
    severity: "warning",
    groupable: false,
    consecutive: (t) => t.consecutive,
    check: (s, t) => {
      const jobs = s.extra?.print_jobs;
      if (!jobs || typeof jobs.count !== "number") return null;
      // A stopped spooler is S4a and a printer fault is S4b; this rule is for a queue that doesn't move
      // while both look fine.
      if (s.spooler_state && s.spooler_state !== "running") return null;
      if (s.printer_state && ["error", "disabled"].includes(s.printer_state)) return null;
      return jobs.count > 0 && Number(jobs.oldest_age_sec ?? 0) >= t.stuck_job_sec;
    },
    evidence: (s) => ({ print_jobs: s.extra?.print_jobs ?? null, printer_state: s.printer_state, spooler_state: s.spooler_state }),
  },
  {
    ruleId: "S5.resource_high",
    type: "resource_high",
    scenario: "S5",
    label: "Sustained high CPU or memory",
    severity: "warning",
    groupable: false,
    consecutive: (t) => t.resource_consecutive,
    check: (s, t) => {
      if (s.cpu === null && s.mem === null) return null;
      return (s.cpu ?? 0) >= t.cpu_pct || (s.mem ?? 0) >= t.mem_pct;
    },
    evidence: (s) => ({ cpu: s.cpu, mem: s.mem, top_processes: s.extra?.top_processes ?? null }),
  },
  {
    // S5 against the kiosk's own baseline (plan §6 phase 4). Alert only, and only once the baseline
    // is warm. Above the fixed S5 levels, resource_high takes over, so the two never both fire.
    ruleId: "S5.resource_unusual",
    type: "resource_unusual",
    scenario: "S5",
    label: "CPU or memory unusual for this kiosk",
    severity: "info",
    groupable: false,
    consecutive: (t) => t.resource_consecutive,
    check: (s, t, b) => {
      const metrics = (["cpu", "mem"] as const).filter((m) => b?.[m]?.warm && typeof s[m] === "number");
      if (metrics.length === 0) return null;
      if ((s.cpu ?? 0) >= t.cpu_pct || (s.mem ?? 0) >= t.mem_pct) return null;
      return metrics.some((m) => (s[m] as number) >= unusualLevel(b![m]!, t));
    },
    evidence: (s) => ({ cpu: s.cpu, mem: s.mem, top_processes: s.extra?.top_processes ?? null }),
  },
];

export const EVENT_RULES = {
  offline: {
    ruleId: "S3.kiosk_offline",
    type: "kiosk_offline",
    scenario: "S3",
    label: "Kiosk offline (no live heartbeat)",
    severity: "high" as Severity,
    groupable: true,
  },
  /** A StackLens maintenance lock found when the agent started (plan §3, T23). */
  outOfService: {
    ruleId: "lock_found_on_startup",
    type: "kiosk_out_of_service",
    scenario: "recovery",
    label: "Kiosk out of service: maintenance lock found after an agent restart",
    severity: "high" as Severity,
    groupable: false,
  },
  appError: {
    ruleId: "app_error",
    type: "app_error",
    scenario: "app",
    label: "Kiosk app errors",
    severity: "warning" as Severity,
    groupable: true,
  },
};

export const LABELS: Record<string, string> = Object.fromEntries([
  ...TELEMETRY_RULES.map((r) => [r.type, r.label]),
  [EVENT_RULES.offline.type, EVENT_RULES.offline.label],
  [EVENT_RULES.appError.type, EVENT_RULES.appError.label],
  [EVENT_RULES.outOfService.type, EVENT_RULES.outOfService.label],
]);

export const GROUPABLE_TYPES = new Set<string>([
  ...TELEMETRY_RULES.filter((r) => r.groupable).map((r) => r.type),
  EVENT_RULES.offline.type,
  EVENT_RULES.appError.type,
]);

/** App-error lines that mean the app itself is failing, not just one operation. */
export const SEVERE_APP_ERROR = /\b(fatal|critical|panic|crash(ed)?)\b/i;

/**
 * Length of the run of faulty samples at the start of `samples` (newest first). A gap longer than
 * 2.5 heartbeat intervals breaks the run, so checks either side of an outage aren't consecutive.
 */
export function leadingRun(
  samples: Sample[],
  intervalMs: number,
  predicate: (s: Sample) => boolean,
): number {
  let n = 0;
  for (let i = 0; i < samples.length; i++) {
    if (i > 0 && samples[i - 1].observed_at.getTime() - samples[i].observed_at.getTime() > 2.5 * intervalMs) break;
    if (!predicate(samples[i])) break;
    n++;
  }
  return n;
}
