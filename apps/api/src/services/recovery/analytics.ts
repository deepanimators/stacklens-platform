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
