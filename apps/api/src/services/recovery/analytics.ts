import { pool } from "../../database/db.js";
import { redactText } from "../redact.js";

/**
 * POC measurement (plan §6 phase 4, §8): the early-warning report (decision D5), recovery analytics
 * with the recovery funnel, MTTR and recurring issues, and the incident history export.
 */

export const D5 = { precision: 0.7, lead_time_min: 10, min_settled: 10 };

function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

// ---------- early warning (D5) ----------

export async function earlyWarningReport(days: number) {
  const sig = await pool.query(
    `SELECT ps.signal_type, ps.outcome, ps.lead_time_sec, i.type AS incident_type
       FROM prediction_signals ps LEFT JOIN incidents i ON i.id = ps.matched_incident_id
      WHERE ps.fired_at > NOW() - make_interval(days => $1)`,
    [days],
  );
  const types = Array.from(new Set(sig.rows.map((r) => r.signal_type))).sort();
  const signals = types.map((type) => {
    const rows = sig.rows.filter((r) => r.signal_type === type);
    const tp = rows.filter((r) => r.outcome === "true_positive");
    const fp = rows.filter((r) => r.outcome === "false_positive").length;
    const settled = tp.length + fp;
    const leadsMin = tp.map((r) => Number(r.lead_time_sec ?? 0) / 60);
    const precision = settled ? tp.length / settled : null;
    const median = quantile(leadsMin, 0.5);
    const matched: Record<string, number> = {};
    for (const r of tp) matched[r.incident_type ?? "unknown"] = (matched[r.incident_type ?? "unknown"] ?? 0) + 1;
    const verdict =
      settled < D5.min_settled ? "not_enough_data"
        : precision! >= D5.precision && (median ?? 0) >= D5.lead_time_min ? "meets_d5" : "below_d5";
    return {
      signal_type: type,
      fired: rows.length,
      true_positive: tp.length,
      false_positive: fp,
      pending: rows.length - settled,
      precision: precision === null ? null : Math.round(precision * 1000) / 1000,
      lead_time_min: { median: round1(median), p25: round1(quantile(leadsMin, 0.25)), min: round1(leadsMin.length ? Math.min(...leadsMin) : null) },
      matched_incident_types: matched,
      verdict,
    };
  });
  // Coverage: of the faults an early warning could help with, how many had one beforehand.
  const cov = await pool.query(
    `SELECT i.type, COUNT(*)::int AS incidents,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM prediction_signals ps WHERE ps.matched_incident_id = i.id))::int AS warned
       FROM incidents i
      WHERE i.scope = 'kiosk' AND NOT i.occurred_offline AND i.opened_at > NOW() - make_interval(days => $1)
        AND i.type IN ('app_crash', 'app_freeze', 'resource_high', 'resource_unusual')
      GROUP BY i.type ORDER BY i.type`,
    [days],
  );
  return { days, generated_at: new Date().toISOString(), targets: D5, signals, coverage: cov.rows };
}

// ---------- recovery analytics ----------

const SAFEGUARD_REASONS = new Set([
  "payment_open", "payment_open_timeout", "payment_unverified", "lock_unconfirmed", "lock_held_by_other_owner",
  "payment_source_not_configured", "store_hold", "circuit_breaker_open", "cooldown", "maintenance_window",
  "kiosk_unreachable", "kiosk_out_of_service", "fault_cleared",
]);

export async function recoveryAnalytics(days: number) {
  const inc = await pool.query(
    `SELECT i.id, i.type, i.kiosk_id, i.store_id, i.opened_at, i.resolved_at, i.parent_incident_id, i.status, i.outcome,
            k.kiosk_number, s.store_number,
            (SELECT x.status FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook' ORDER BY x.id DESC LIMIT 1) AS last_status,
            (SELECT x.skip_reason FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook' ORDER BY x.id DESC LIMIT 1) AS last_reason,
            EXISTS (SELECT 1 FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook') AS decided,
            EXISTS (SELECT 1 FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook'
                     AND x.status NOT IN ('dry_run', 'skipped', 'held', 'not_attempted')) AS eligible,
            EXISTS (SELECT 1 FROM recovery_steps st JOIN recovery_executions x ON x.id = st.execution_id
                     WHERE x.incident_id = i.id AND x.kind = 'playbook' AND st.in_flight_at IS NOT NULL) AS executed,
            EXISTS (SELECT 1 FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook'
                     AND x.status IN ('recovered', 'recovered_late')) AS recovered,
            EXISTS (SELECT 1 FROM playbooks p WHERE p.incident_type = i.type AND p.action <> 'none') AS has_playbook
       FROM incidents i
       LEFT JOIN kiosks k ON k.id = i.kiosk_id
       LEFT JOIN stores s ON s.id = i.store_id
      WHERE i.scope = 'kiosk' AND NOT i.occurred_offline AND i.opened_at > NOW() - make_interval(days => $1)`,
    [days],
  );
  const rows = inc.rows;
  const recoverable = rows.filter((r) => r.has_playbook);
  const blocked: Record<string, number> = {};
  for (const r of recoverable) {
    if (r.decided && !r.eligible && r.last_reason) blocked[r.last_reason] = (blocked[r.last_reason] ?? 0) + 1;
  }
  const funnel = {
    detected: recoverable.length,
    decision_recorded: recoverable.filter((r) => r.decided).length,
    dry_run: recoverable.filter((r) => r.last_status === "dry_run").length,
    blocked_by_safeguard: Object.entries(blocked).filter(([k]) => SAFEGUARD_REASONS.has(k)).reduce((n, [, v]) => n + v, 0),
    blocked_reasons: blocked,
    eligible: recoverable.filter((r) => r.eligible).length,
    executed: recoverable.filter((r) => r.executed).length,
    recovered: recoverable.filter((r) => r.recovered).length,
  };

  const x = await pool.query(
    `SELECT status, COUNT(*)::int AS n FROM recovery_executions
      WHERE kind = 'playbook' AND created_at > NOW() - make_interval(days => $1)
        AND status IN ('recovered_late', 'failed_late', 'outcome_unknown', 'interrupted', 'failed', 'rejected')
      GROUP BY status`,
    [days],
  );
  const manual = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM approvals a WHERE a.decided_by IS NOT NULL AND a.decided_at > NOW() - make_interval(days => $1))::int AS approvals_decided,
       (SELECT COUNT(*) FROM service_returns r WHERE r.released_by = 'user' AND r.released_at > NOW() - make_interval(days => $1))::int AS returns_to_service,
       (SELECT COUNT(*) FROM incidents i WHERE i.hold_released_by IS NOT NULL AND i.hold_released_at > NOW() - make_interval(days => $1))::int AS holds_released,
       (SELECT COUNT(*) FROM incidents i WHERE i.outcome IS NOT NULL AND i.outcome_at > NOW() - make_interval(days => $1))::int AS outcomes_recorded,
       (SELECT COUNT(*) FROM incident_timeline t WHERE t.kind = 'escalated' AND t.at > NOW() - make_interval(days => $1))::int AS escalations,
       (SELECT COUNT(*) FROM recovery_executions x WHERE x.kind = 'diagnostics' AND x.requested_by = 'user' AND x.created_at > NOW() - make_interval(days => $1))::int AS diagnostics_requested`,
    [days],
  );

  // Time to resolve, by type, split by whether StackLens recovered it (MTTR, BR-035).
  const mttr: Array<Record<string, unknown>> = [];
  for (const type of Array.from(new Set(rows.map((r) => r.type))).sort()) {
    const resolved = rows.filter((r) => r.type === type && r.resolved_at);
    const mins = (rs: any[]) => rs.map((r) => (new Date(r.resolved_at).getTime() - new Date(r.opened_at).getTime()) / 60_000);
    const by = resolved.filter((r) => r.recovered);
    const other = resolved.filter((r) => !r.recovered);
    mttr.push({
      type,
      incidents: rows.filter((r) => r.type === type).length,
      resolved: resolved.length,
      median_min: round1(quantile(mins(resolved), 0.5)),
      median_min_recovered_by_stacklens: round1(quantile(mins(by), 0.5)),
      median_min_other: round1(quantile(mins(other), 0.5)),
    });
  }

  const recurring = await pool.query(
    `SELECT k.kiosk_number, s.store_number, i.type, COUNT(*)::int AS incidents, MAX(i.opened_at) AS last_at
       FROM incidents i JOIN kiosks k ON k.id = i.kiosk_id LEFT JOIN stores s ON s.id = i.store_id
      WHERE i.scope = 'kiosk' AND NOT i.occurred_offline AND i.opened_at > NOW() - make_interval(days => $1)
      GROUP BY k.kiosk_number, s.store_number, i.type HAVING COUNT(*) >= 3
      ORDER BY COUNT(*) DESC LIMIT 20`,
    [days],
  );

  // Safety counters behind the §8 "must be 0" criteria, straight from the audit trail.
  const safety = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM recovery_steps st JOIN recovery_executions x ON x.id = st.execution_id
          LEFT JOIN playbooks p ON p.id = x.playbook_id
         WHERE x.kind = 'playbook' AND st.in_flight_at IS NOT NULL AND st.in_flight_at > NOW() - make_interval(days => $1)
           AND COALESCE(p.requires_payment_lock, TRUE)
           AND (st.lock_request_id IS NULL OR st.payment_check->>'state' IS DISTINCT FROM 'idle'))::int AS actions_without_lock_or_idle_payment,
       (SELECT COUNT(*) FROM recovery_steps st JOIN recovery_executions x ON x.id = st.execution_id
         WHERE x.kind = 'playbook' AND st.in_flight_at IS NOT NULL AND st.in_flight_at > NOW() - make_interval(days => $1)
           AND EXISTS (SELECT 1 FROM incidents h WHERE h.scope = 'store' AND h.store_id = x.store_id
                        AND h.opened_at <= st.in_flight_at - INTERVAL '1 second'
                        AND COALESCE(h.hold_released_at, h.resolved_at, 'infinity') > st.in_flight_at))::int AS actions_during_store_hold,
       (SELECT COUNT(*) FROM service_returns r WHERE r.released_at > NOW() - make_interval(days => $1)
           AND r.validation_result->>'ok' IS DISTINCT FROM 'true')::int AS returns_without_passing_validation,
       (SELECT COUNT(*) FROM recovery_steps st JOIN recovery_executions x ON x.id = st.execution_id
         WHERE x.kind = 'playbook' AND st.in_flight_at IS NOT NULL AND st.in_flight_at > NOW() - make_interval(days => $1)
           AND (st.signature IS NULL OR st.nonce IS NULL OR st.in_flight_at > st.expires_at + INTERVAL '30 seconds'))::int AS actions_unsigned_or_expired`,
    [days],
  );

  return {
    days,
    generated_at: new Date().toISOString(),
    incidents: rows.length,
    safety: safety.rows[0],
    funnel,
    outcomes: Object.fromEntries(x.rows.map((r) => [r.status, r.n])),
    manual_interventions: manual.rows[0],
    mttr,
    recurring: recurring.rows,
    note: "No manual baseline yet (Q4), so MTTR isn't compared with manual recovery.",
  };
}

// ---------- incident history export ----------

const CSV_COLUMNS = [
  "id", "scope", "store", "kiosk", "type", "severity", "status", "opened_at", "alerted_at", "resolved_at", "minutes_open",
  "resolution", "occurred_offline", "parent_incident_id", "recovery_status", "recovery_reason", "escalation_reason",
  "confirmed_cause", "action_taken", "outcome",
];

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  s = redactText(s);
  // Spreadsheets run cells that start with these as formulas.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function incidentsCsv(days: number): Promise<string> {
  const r = await pool.query(
    `SELECT i.id, i.scope, s.store_number AS store, k.kiosk_number AS kiosk, i.type, i.severity, i.status, i.opened_at, i.alerted_at,
            i.resolved_at, ROUND(EXTRACT(EPOCH FROM (COALESCE(i.resolved_at, NOW()) - i.opened_at)) / 60.0, 1) AS minutes_open,
            i.resolution, i.occurred_offline, i.parent_incident_id,
            (SELECT x.status FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook' ORDER BY x.id DESC LIMIT 1) AS recovery_status,
            (SELECT x.skip_reason FROM recovery_executions x WHERE x.incident_id = i.id AND x.kind = 'playbook' ORDER BY x.id DESC LIMIT 1) AS recovery_reason,
            i.details->'escalation'->>'reason' AS escalation_reason, i.confirmed_cause, i.action_taken, i.outcome
       FROM incidents i LEFT JOIN stores s ON s.id = i.store_id LEFT JOIN kiosks k ON k.id = i.kiosk_id
      WHERE i.opened_at > NOW() - make_interval(days => $1)
      ORDER BY i.opened_at`,
    [days],
  );
  return [CSV_COLUMNS.join(","), ...r.rows.map((row) => CSV_COLUMNS.map((c) => cell(row[c])).join(","))].join("\r\n") + "\r\n";
}

// ---------- incident briefs: rules vs AI (T27) ----------

const FIRST_ACTION_KINDS = ["diagnostics_requested", "approved", "approval_rejected", "outcome_recorded", "return_to_service_requested", "hold_released"];
export const BRIEF_RATINGS = ["helpful", "wrong_cause", "unsafe_next_step", "not_useful"] as const;

/**
 * Compares incidents whose brief came from the rules with those the AI rewrote: operator feedback,
 * time to the first operator action, and AI failures. STACKLENS_BRIEF_AI_SHARE splits incidents
 * between the two arms; the comparison needs real operators working real or injected faults.
 */
export async function briefComparison(days: number) {
  const r = await pool.query(
    `SELECT i.id, i.opened_at, COALESCE(i.brief->>'arm', 'rules') AS arm, i.brief->>'source' AS source,
            (i.brief->>'ai_error') IS NOT NULL AS ai_failed, COALESCE((i.brief->>'dropped_claims')::int, 0) AS dropped,
            COALESCE((i.brief->'ai_usage'->>'input_tokens')::int, 0) + COALESCE((i.brief->'ai_usage'->>'output_tokens')::int, 0) AS tokens,
            (SELECT MIN(t.at) FROM incident_timeline t WHERE t.incident_id = i.id AND t.kind = ANY($2::text[])
                AND (t.kind <> 'diagnostics_requested' OR t.detail->>'by' IS NOT NULL)) AS first_action_at
       FROM incidents i
      WHERE i.brief IS NOT NULL AND i.opened_at > NOW() - make_interval(days => $1) AND NOT i.occurred_offline`,
    [days, FIRST_ACTION_KINDS],
  );
  const fb = await pool.query(
    `SELECT COALESCE(f.brief_arm, 'rules') AS arm, f.rating, COUNT(*)::int AS n
       FROM brief_feedback f WHERE f.created_at > NOW() - make_interval(days => $1) GROUP BY 1, 2`,
    [days],
  );
  const arms = ["ai", "rules"].map((arm) => {
    const rows = r.rows.filter((x) => x.arm === arm);
    const mins = rows.filter((x) => x.first_action_at).map((x) => (new Date(x.first_action_at).getTime() - new Date(x.opened_at).getTime()) / 60000);
    const ratings = Object.fromEntries(BRIEF_RATINGS.map((k) => [k, fb.rows.find((f) => f.arm === arm && f.rating === k)?.n ?? 0]));
    const rated = Object.values(ratings).reduce((a: number, b: any) => a + Number(b), 0) as number;
    const sources: Record<string, number> = {};
    for (const x of rows) sources[x.source ?? "unknown"] = (sources[x.source ?? "unknown"] ?? 0) + 1;
    const tokens = rows.map((x) => Number(x.tokens)).filter((t) => t > 0);
    return {
      arm,
      incidents: rows.length,
      sources,
      ai_failures: rows.filter((x) => x.ai_failed).length,
      dropped_claims: rows.reduce((a, x) => a + Number(x.dropped), 0),
      feedback: ratings,
      rated,
      helpful_share: rated ? Math.round((Number(ratings.helpful) / rated) * 1000) / 1000 : null,
      first_action_min: { median: round1(quantile(mins, 0.5)), with_action: mins.length },
      tokens_per_ai_brief: tokens.length ? Math.round(tokens.reduce((a, b) => a + b, 0) / tokens.length) : null,
    };
  });
  // The investigator (phase 5a) as a third arm: its runs, outcomes, cost and ratings.
  const inv = await pool.query(
    `SELECT status, classification, tool_calls, input_tokens + output_tokens AS tokens
       FROM investigations WHERE created_at > NOW() - make_interval(days => $1)`,
    [days],
  );
  const invRatings = Object.fromEntries(BRIEF_RATINGS.map((k) => [k, fb.rows.find((f) => f.arm === "investigator" && f.rating === k)?.n ?? 0]));
  const invRated = Object.values(invRatings).reduce((a: number, b: any) => a + Number(b), 0) as number;
  const doneRuns = inv.rows.filter((x) => x.status === "done");
  const count = (f: (x: any) => boolean) => inv.rows.filter(f).length;
  const investigator = {
    runs: inv.rows.length,
    done: doneRuns.length,
    failed_or_stopped: count((x) => ["failed", "stopped"].includes(x.status)),
    l1: count((x) => x.classification === "L1"),
    l2: count((x) => x.classification === "L2"),
    median_tool_calls: round1(quantile(doneRuns.map((x) => Number(x.tool_calls)), 0.5)),
    tokens_per_run: doneRuns.length ? Math.round(doneRuns.reduce((a, x) => a + Number(x.tokens), 0) / doneRuns.length) : null,
    feedback: invRatings,
    rated: invRated,
    helpful_share: invRated ? Math.round((Number(invRatings.helpful) / invRated) * 1000) / 1000 : null,
  };

  return {
    days,
    generated_at: new Date().toISOString(),
    investigator,
    share: process.env.STACKLENS_BRIEF_AI_SHARE ?? "1",
    ai_providers: process.env.STACKLENS_BRIEF_AI || null,
    arms,
    note: "Time to first action runs from the incident opening to the first thing an operator did on it (diagnostics, approval, outcome, return to service, hold release).",
  };
}
