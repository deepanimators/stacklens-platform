import type { PoolClient } from "pg";
import { pool } from "../../database/db.js";
import {
  EVENT_RULES,
  SEVERE_APP_ERROR,
  TELEMETRY_RULES,
  leadingRun,
  thresholdsFrom,
  unusualLevel,
  type Baselines,
  type Sample,
  type Thresholds,
} from "./rules.js";
import {
  SIGNAL_MATCH_WINDOW_MIN,
  addTimeline,
  alertIncident,
  findActiveKioskIncident,
  openKioskIncident,
  raiseSeverity,
  resolveIncident,
  type KioskContext,
} from "./incident-service.js";
import { handleCommandResult, handleLockFound, runRecoveryCycle } from "../recovery/recovery-engine.js";
import { redactText } from "../redact.js";

/**
 * Rule engine (plan §6 phase 2). Processes the jobs written by the agent intake, opens and
 * resolves incidents, and runs the sweeps that alert, auto-resolve and close store incidents.
 * Everything it reads is in Postgres, so a server restart loses nothing.
 */

const BATCH = 200;
const MAX_JOB_ATTEMPTS = 5;

interface KioskInfo extends KioskContext {
  thresholds: Thresholds;
  intervalMs: number;
  baselines: Baselines;
}

async function kioskInfo(client: PoolClient, kioskId: number): Promise<KioskInfo | null> {
  const r = await client.query(
    `SELECT k.id, k.kiosk_number, k.store_id, s.store_number, mp.thresholds, mp.interval_sec
       FROM kiosks k
       LEFT JOIN stores s ON s.id = k.store_id
       LEFT JOIN monitoring_profiles mp ON mp.id = k.monitoring_profile_id
      WHERE k.id = $1`,
    [kioskId],
  );
  const row = r.rows[0];
  if (!row) return null;
  const b = await client.query(`SELECT metric, mean, sd, n, warm FROM kiosk_baselines WHERE kiosk_id = $1`, [kioskId]);
  const baselines: Baselines = {};
  for (const x of b.rows) baselines[x.metric as "cpu" | "mem"] = { mean: Number(x.mean), sd: Number(x.sd), n: Number(x.n), warm: !!x.warm };
  return {
    baselines,
    kioskId: row.id,
    kioskNumber: row.kiosk_number,
    storeId: row.store_id,
    storeNumber: row.store_number,
    thresholds: thresholdsFrom(row.thresholds),
    intervalMs: (row.interval_sec ?? 15) * 1000,
  };
}

const SAMPLE_COLUMNS = `event_id, observed_at, delivery, cpu, mem, disk, net_ok, app_ready, app_health_ms,
                        printer_state, spooler_state, extra`;

// ---------- live telemetry ----------

/**
 * Evaluates the newest live samples. A fault needs N faulty live checks in a row (plan §5 rule 3);
 * an open incident resolves after `clear_after` healthy live checks in a row.
 */
async function evaluateLiveTelemetry(client: PoolClient, k: KioskInfo) {
  const t = k.thresholds;
  const need = Math.max(...TELEMETRY_RULES.map((r) => r.consecutive(t)), t.clear_after) + 1;
  const r = await client.query(
    `SELECT ${SAMPLE_COLUMNS} FROM telemetry_samples
      WHERE kiosk_id = $1 AND delivery = 'live' ORDER BY observed_at DESC LIMIT $2`,
    [k.kioskId, need],
  );
  const samples: Sample[] = r.rows;
  if (samples.length === 0) return;
  const latest = samples[0];

  for (const rule of TELEMETRY_RULES) {
    const faultRun = leadingRun(samples, k.intervalMs, (s) => rule.check(s, t, k.baselines) === true);
    const healthyRun = leadingRun(samples, k.intervalMs, (s) => rule.check(s, t, k.baselines) === false);
    const active = await findActiveKioskIncident(client, k.kioskId, rule.type);

    if (faultRun >= rule.consecutive(t)) {
      await openKioskIncident(client, {
        ctx: k,
        ruleId: rule.ruleId,
        type: rule.type,
        severity: rule.severity,
        details: {
          scenario: rule.scenario, consecutive_checks: faultRun, ...rule.evidence(latest),
          ...(rule.type === "resource_unusual" ? { baselines: k.baselines } : {}),
        },
        faultAt: latest.observed_at,
        alertDelaySec: t.alert_delay_sec,
      });
    } else if (active && healthyRun >= t.clear_after) {
      await resolveIncident(client, active.id, `cleared: ${healthyRun} healthy live checks`);
    }
  }

  await recordPredictionSignals(client, k, samples);
}

/**
 * Early-warning signals (plan D5): recorded only, never acted on. One signal per type per episode:
 * CPU or memory above the warning level for 3 live checks, at most once every 30 minutes.
 */
async function recordPredictionSignals(client: PoolClient, k: KioskInfo, samples: Sample[]) {
  const t = k.thresholds;
  const signals: Array<{ type: string; field: "cpu" | "mem"; level: number }> = [
    { type: "cpu_warning", field: "cpu", level: t.signal_cpu_pct },
    { type: "memory_warning", field: "mem", level: t.signal_mem_pct },
  ];
  for (const sig of signals) {
    const run = leadingRun(samples, k.intervalMs, (s) => (s[sig.field] ?? 0) >= sig.level);
    if (run < 3) continue;
    const value = samples[0][sig.field];
    await client.query(
      `INSERT INTO prediction_signals (kiosk_id, signal_type, score, fired_at, details)
       SELECT $1, $2, $3, $4, $5
        WHERE NOT EXISTS (SELECT 1 FROM prediction_signals
                           WHERE kiosk_id = $1 AND signal_type = $2 AND fired_at > $4::timestamptz - INTERVAL '30 minutes')`,
      [k.kioskId, sig.type, value, samples[0].observed_at, { level: sig.level, consecutive_checks: run }],
    );
  }

  // Against the kiosk's own baseline (plan §6 phase 4): unusual for this kiosk, though maybe not high.
  for (const field of ["cpu", "mem"] as const) {
    const b = k.baselines[field];
    if (!b?.warm) continue;
    const level = unusualLevel(b, t);
    const run = leadingRun(samples, k.intervalMs, (s) => typeof s[field] === "number" && (s[field] as number) >= level);
    if (run < 3) continue;
    await insertSignal(client, k.kioskId, field === "cpu" ? "cpu_unusual" : "memory_unusual", samples[0][field], samples[0].observed_at, {
      level: Math.round(level * 10) / 10, mean: Math.round(b.mean * 10) / 10, sd: Math.round(b.sd * 10) / 10,
      consecutive_checks: run, top_processes: samples[0].extra?.top_processes ?? null,
    });
  }

  // Memory climbing steadily: the usual shape of a leak, well before it crashes the app.
  const w = await client.query(
    `SELECT EXTRACT(EPOCH FROM observed_at) AS x, mem AS y FROM telemetry_samples
      WHERE kiosk_id = $1 AND delivery = 'live' AND mem IS NOT NULL AND observed_at > $2::timestamptz - make_interval(mins => $3)
      ORDER BY observed_at`,
    [k.kioskId, samples[0].observed_at, t.memory_climb_window_min],
  );
  const pts = w.rows.map((r) => ({ x: Number(r.x), y: Number(r.y) }));
  const fit = linearFit(pts);
  if (fit && pts.length >= 10 && fit.r2 >= 0.7) {
    const perHour = fit.slope * 3600;
    const span = (pts[pts.length - 1].x - pts[0].x) / 60;
    const current = pts[pts.length - 1].y;
    if (perHour >= t.memory_climb_pct_per_hour && span >= t.memory_climb_window_min / 3 && current < t.mem_pct) {
      await insertSignal(client, k.kioskId, "memory_climbing", current, samples[0].observed_at, {
        pct_per_hour: Math.round(perHour * 10) / 10, r2: Math.round(fit.r2 * 100) / 100, window_min: Math.round(span),
        minutes_to_limit: Math.round(((t.mem_pct - current) / perHour) * 60), top_processes: samples[0].extra?.top_processes ?? null,
      });
    }
  }
}

/** One signal per type per kiosk every 30 minutes (plan D5): recorded only, never acted on. */
async function insertSignal(client: PoolClient, kioskId: number, type: string, score: unknown, at: Date, details: Record<string, unknown>) {
  await client.query(
    `INSERT INTO prediction_signals (kiosk_id, signal_type, score, fired_at, details)
     SELECT $1, $2, $3, $4, $5
      WHERE NOT EXISTS (SELECT 1 FROM prediction_signals
                         WHERE kiosk_id = $1 AND signal_type = $2 AND fired_at > $4::timestamptz - INTERVAL '30 minutes')`,
    [kioskId, type, score, at, details],
  );
}

/** Least-squares line through the points; null if there's nothing to fit. */
function linearFit(pts: Array<{ x: number; y: number }>): { slope: number; r2: number } | null {
  const n = pts.length;
  if (n < 2) return null;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
    syy += (p.y - my) ** 2;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { slope, r2 };
}

// ---------- replayed telemetry ----------

/**
 * Replayed items never act (plan §5 rule 15). A fault that started and cleared while the kiosk was
 * offline is recorded in history as an `occurred_offline` incident, with no alert.
 */
async function evaluateReplayedTelemetry(client: PoolClient, k: KioskInfo, from: Date, to: Date) {
  const t = k.thresholds;
  const pad = (Math.max(...TELEMETRY_RULES.map((r) => r.consecutive(t))) + 2) * k.intervalMs;
  const r = await client.query(
    `SELECT ${SAMPLE_COLUMNS} FROM telemetry_samples
      WHERE kiosk_id = $1 AND observed_at BETWEEN $2 AND $3 ORDER BY observed_at ASC`,
    [k.kioskId, new Date(from.getTime() - pad), new Date(to.getTime() + 3 * k.intervalMs)],
  );
  const samples: Sample[] = r.rows;

  const gapBefore = (i: number) =>
    i > 0 && samples[i].observed_at.getTime() - samples[i - 1].observed_at.getTime() > 2.5 * k.intervalMs;

  for (const rule of TELEMETRY_RULES) {
    const faulty = (i: number) => samples[i].delivery === "replayed" && rule.check(samples[i], t) === true;
    let i = 0;
    while (i < samples.length) {
      if (!faulty(i)) {
        i++;
        continue;
      }
      const start = i;
      let j = i + 1;
      while (j < samples.length && !gapBefore(j) && faulty(j)) j++;
      // Only a fault that cleared while still offline is recorded here; one still present at
      // reconnect is handled by the live checks.
      const end = samples[j];
      const cleared = !!end && !gapBefore(j) && end.delivery === "replayed" && rule.check(end, t) === false;
      if (j - start >= rule.consecutive(t) && cleared) {
        await recordOfflineIncident(client, k, rule.ruleId, rule.type, rule.severity,
          samples[start].observed_at, end.observed_at, 1,
          { scenario: rule.scenario, checks: j - start, ...rule.evidence(samples[start]) });
      }
      i = j;
    }
  }
}

async function recordOfflineIncident(
  client: PoolClient,
  k: KioskInfo,
  ruleId: string,
  type: string,
  severity: string,
  openedAt: Date,
  resolvedAt: Date,
  count: number,
  details: Record<string, unknown>,
  bucketKey?: string,
) {
  const dedupKey = `offline:${k.kioskId}:${type}:${bucketKey ?? openedAt.getTime()}`;
  const title = `${k.kioskNumber}: ${type === "app_error" ? "Kiosk app errors" : details.scenario ? `${String(details.scenario)} fault` : type} while offline`;
  const r = await client.query(
    `INSERT INTO incidents (scope, kiosk_id, store_id, rule_id, type, severity, status, occurred_offline, title, details,
                            dedup_key, opened_at, last_fault_at, resolved_at, resolution, rca_status, event_count)
     VALUES ('kiosk', $1, $2, $3, $4, $5, 'resolved', TRUE, $6, $7, $8, $9, $10, $10, 'occurred and cleared while offline', 'skipped', $11)
     ON CONFLICT (dedup_key) WHERE occurred_offline
     DO UPDATE SET opened_at = LEAST(incidents.opened_at, EXCLUDED.opened_at),
                   resolved_at = GREATEST(incidents.resolved_at, EXCLUDED.resolved_at),
                   last_fault_at = GREATEST(incidents.last_fault_at, EXCLUDED.last_fault_at),
                   event_count = CASE WHEN $12 THEN incidents.event_count + EXCLUDED.event_count ELSE incidents.event_count END,
                   updated_at = NOW()
     RETURNING id, (xmax = 0) AS inserted`,
    [k.kioskId, k.storeId, ruleId, type, severity, title, details, dedupKey, openedAt, resolvedAt, count, !!bucketKey],
  );
  if (r.rows[0]?.inserted) {
    await addTimeline(client, r.rows[0].id, "recorded_from_backlog", { opened_at: openedAt, resolved_at: resolvedAt });
  }
}

// ---------- events ----------

interface EventRow {
  event_id: string;
  type: string;
  severity: string | null;
  delivery: "live" | "replayed";
  observed_at: Date;
  payload: Record<string, any> | null;
}

async function handleEvent(client: PoolClient, k: KioskInfo, e: EventRow) {
  // Command results and lock reports count whether they arrive live or late (plan §5 rule 9).
  if (e.type === "command_result") {
    await handleCommandResult(client, k.kioskId, (e.payload ?? {}) as any, e.observed_at);
    return;
  }
  if (e.type === "lock_found_on_startup") {
    await handleLockFound(client, k, e.payload ?? {}, e.observed_at);
    return;
  }
  if (e.type === "command_rejected") return; // logged on the device and recorded with the command's result
  if (e.type === "status_change") {
    const to = e.payload?.to;
    const rule = EVENT_RULES.offline;
    if (to === "offline") {
      await openKioskIncident(client, {
        ctx: k,
        ruleId: rule.ruleId,
        type: rule.type,
        severity: rule.severity,
        details: { scenario: rule.scenario, reason: e.payload?.reason ?? null },
        faultAt: e.observed_at,
        alertDelaySec: k.thresholds.alert_delay_sec,
      });
    } else if (to === "online" || to === "degraded") {
      const active = await findActiveKioskIncident(client, k.kioskId, rule.type);
      if (active) await resolveIncident(client, active.id, "live heartbeat received");
    }
    return;
  }

  if (e.type === "app_error") {
    const line = String(e.payload?.line ?? e.payload?.message ?? "").slice(0, 500);
    const severe = SEVERE_APP_ERROR.test(line);
    const rule = EVENT_RULES.appError;
    if (e.delivery === "replayed") {
      // One history entry per kiosk and hour of backlog.
      const bucket = Math.floor(e.observed_at.getTime() / 3_600_000);
      await recordOfflineIncident(client, k, rule.ruleId, rule.type, severe ? "high" : "warning",
        e.observed_at, e.observed_at, 1, { scenario: rule.scenario, sample_line: line }, `h${bucket}`);
      return;
    }
    await recordAppError(client, k, line, severe, e.observed_at, "agent");
  }
}

/**
 * Opens or updates the kiosk's app-error incident. The agent's log tail and the existing inputs
 * (POS API, log watcher, simulations) feed the same incident; `sources` records which ones did.
 */
async function recordAppError(client: PoolClient, k: KioskInfo, rawLine: string, severe: boolean, at: Date, source: string) {
  // Lines from the POS API, log watcher or uploads haven't passed the agent's redaction.
  const line = redactText(rawLine);
  const rule = EVENT_RULES.appError;
  const opened = await openKioskIncident(client, {
    ctx: k,
    ruleId: rule.ruleId,
    type: rule.type,
    severity: severe ? "high" : rule.severity,
    details: { scenario: rule.scenario, recent_lines: [line], sources: [source] },
    faultAt: at,
    alertDelaySec: k.thresholds.alert_delay_sec,
    source,
  });
  if (!opened.created && opened.id) {
    const active = await findActiveKioskIncident(client, k.kioskId, rule.type);
    if (active) {
      const recent = [line, ...((active.details?.recent_lines as string[]) ?? [])].slice(0, 10);
      const sources = Array.from(new Set([...((active.details?.sources as string[]) ?? ["agent"]), source]));
      await client.query(
        `UPDATE incidents SET event_count = event_count + 1,
                details = COALESCE(details, '{}') || jsonb_build_object('recent_lines', $2::jsonb, 'sources', $3::jsonb),
                updated_at = NOW()
          WHERE id = $1`,
        [active.id, JSON.stringify(recent), JSON.stringify(sources)],
      );
      if (severe) await raiseSeverity(client, active.id, active.severity, "high");
    }
  }
}

interface SourceEventRow {
  kiosk_id: number;
  source_type: string;
  type: string;
  severity: string | null;
  message: string | null;
  observed_at: Date;
}

/**
 * Events from the existing inputs (plan §3). Only mapped, current errors get a job. They open or
 * update the app-error incident, never a recovery action (plan §5 rule 14).
 */
async function handleSourceEvent(client: PoolClient, k: KioskInfo, e: SourceEventRow) {
  if (e.type !== "error") return;
  const message = String(e.message ?? "").slice(0, 480);
  const severe = SEVERE_APP_ERROR.test(message) || e.severity === "critical" || e.severity === "fatal";
  await recordAppError(client, k, `[${e.source_type}] ${message}`, severe, e.observed_at, e.source_type);
}

// ---------- job worker ----------

export async function processPendingJobs(): Promise<number> {
  const client = await pool.connect();
  let jobIds: number[] = [];
  try {
    await client.query("BEGIN");
    const jobs = await client.query(
      `SELECT id, event_id, kiosk_id, kind FROM processing_jobs
        WHERE status = 'pending' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [BATCH],
    );
    if (jobs.rows.length === 0) {
      await client.query("COMMIT");
      return 0;
    }
    jobIds = jobs.rows.map((j) => Number(j.id));

    const telemetryIds = jobs.rows.filter((j) => j.kind === "telemetry").map((j) => j.event_id);
    const eventIds = jobs.rows.filter((j) => j.kind === "device_event").map((j) => j.event_id);
    const sourceIds = jobs.rows.filter((j) => j.kind === "source_event").map((j) => j.event_id);
    const telemetry = telemetryIds.length
      ? (await client.query(`SELECT kiosk_id, delivery, observed_at FROM telemetry_samples WHERE event_id = ANY($1::uuid[])`, [telemetryIds])).rows
      : [];
    const events: (EventRow & { kiosk_id: number })[] = eventIds.length
      ? (await client.query(
          `SELECT kiosk_id, event_id, type, severity, delivery, observed_at, payload FROM device_events
            WHERE event_id = ANY($1::uuid[]) ORDER BY observed_at, id`,
          [eventIds],
        )).rows
      : [];

    const sourceEvents: SourceEventRow[] = sourceIds.length
      ? (await client.query(
          `SELECT kiosk_id, source_type, type, severity, message, observed_at FROM source_events
            WHERE event_id = ANY($1::uuid[]) AND kiosk_id IS NOT NULL ORDER BY observed_at, id`,
          [sourceIds],
        )).rows
      : [];

    const kioskIds = new Set<number>([
      ...telemetry.map((t) => t.kiosk_id),
      ...events.map((e) => e.kiosk_id),
      ...sourceEvents.map((e) => e.kiosk_id),
    ]);
    for (const kioskId of Array.from(kioskIds)) {
      const k = await kioskInfo(client, kioskId);
      if (!k) continue;
      // One kiosk at a time across workers.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`kiosk-rules:${kioskId}`]);

      for (const e of events.filter((ev) => ev.kiosk_id === kioskId)) await handleEvent(client, k, e);
      for (const e of sourceEvents.filter((ev) => ev.kiosk_id === kioskId)) await handleSourceEvent(client, k, e);

      const mine = telemetry.filter((t) => t.kiosk_id === kioskId);
      const replayed = mine.filter((t) => t.delivery === "replayed");
      if (replayed.length > 0) {
        const times = replayed.map((t) => new Date(t.observed_at).getTime());
        await evaluateReplayedTelemetry(client, k, new Date(Math.min(...times)), new Date(Math.max(...times)));
      }
      if (mine.some((t) => t.delivery === "live")) await evaluateLiveTelemetry(client, k);
    }

    await client.query(
      `UPDATE processing_jobs SET status = 'done', attempts = attempts + 1, updated_at = NOW() WHERE id = ANY($1::bigint[])`,
      [jobIds],
    );
    await client.query("COMMIT");
    return jobIds.length;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("❌ [Rules] Job batch failed:", err);
    if (jobIds.length) {
      await pool.query(
        `UPDATE processing_jobs SET attempts = attempts + 1, last_error = $2, updated_at = NOW(),
                status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END
          WHERE id = ANY($1::bigint[])`,
        [jobIds, String((err as Error)?.message ?? err).slice(0, 500), MAX_JOB_ATTEMPTS],
      ).catch(() => {});
    }
    return 0;
  } finally {
    client.release();
  }
}

// ---------- sweeps ----------

async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Alerts incidents whose correlation delay has passed without a store incident taking them over. */
export async function alertDueIncidents() {
  await inTransaction(async (client) => {
    const due = await client.query(
      `SELECT id FROM incidents WHERE status = 'correlating' AND alert_after <= NOW() AND resolved_at IS NULL
        ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`,
    );
    for (const row of due.rows) await alertIncident(client, row.id);
  });
}

/** Resolves app-error incidents after a quiet period, and store incidents once every kiosk has recovered. */
export async function resolveQuietIncidents() {
  await inTransaction(async (client) => {
    const quiet = await client.query(
      `SELECT i.id FROM incidents i
         JOIN kiosks k ON k.id = i.kiosk_id
         LEFT JOIN monitoring_profiles mp ON mp.id = k.monitoring_profile_id
        WHERE i.type = 'app_error' AND i.scope = 'kiosk' AND i.resolved_at IS NULL
          AND i.last_fault_at < NOW() - make_interval(mins => COALESCE((mp.thresholds->>'app_error_quiet_min')::int, 15))
        FOR UPDATE OF i SKIP LOCKED`,
    );
    for (const row of quiet.rows) await resolveIncident(client, row.id, "no new app errors");

    const stores = await client.query(
      `SELECT s.id FROM incidents s
        WHERE s.scope = 'store' AND s.resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM incidents c WHERE c.parent_incident_id = s.id AND c.resolved_at IS NULL)
        FOR UPDATE SKIP LOCKED`,
    );
    for (const row of stores.rows) await resolveIncident(client, row.id, "all kiosk incidents resolved");
  });
}

/** Signals that no incident followed within the match window count as false positives (D5). */
export async function settlePredictionSignals() {
  await pool.query(
    `UPDATE prediction_signals SET outcome = 'false_positive'
      WHERE outcome IS NULL AND fired_at < NOW() - make_interval(mins => $1)`,
    [SIGNAL_MATCH_WINDOW_MIN],
  );
}

let started = false;

export function startRuleEngine() {
  if (started) return;
  started = true;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      // Drain the queue, then run the sweeps.
      while ((await processPendingJobs()) === BATCH) {
        /* keep going */
      }
      await alertDueIncidents();
      await resolveQuietIncidents();
      await runRecoveryCycle();
    } catch (err) {
      console.error("❌ [Rules] Cycle failed:", err);
    } finally {
      busy = false;
    }
  }, 2000);
  setInterval(() => settlePredictionSignals().catch((e) => console.error("❌ [Rules] Signal settle failed:", e)), 5 * 60_000);
}
