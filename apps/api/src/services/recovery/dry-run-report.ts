import { pool } from "../../database/db.js";

/**
 * Dry-run evidence report (plan §6 phase 4). For each playbook, what it would have done while in
 * dry run, compared with what happened to the incident afterwards. It's the evidence for switching
 * a playbook on: in the POC run and again at the pre-production gate.
 *
 * Suggestions come from fixed rules over these numbers, so every one can be checked by hand.
 */

export interface PlaybookEvidence {
  playbook_id: number;
  name: string;
  scenario: string | null;
  incident_type: string;
  approval_mode: string;
  dry_run: boolean;
  correlation_delay_sec: number;
  decisions: number;
  would: { act: number; ask: number; skip: number };
  skip_reasons: Record<string, number>;
  after: {
    cleared_by_itself: number;
    cleared_minutes_median: number | null;
    cleared_minutes_p75: number | null;
    cleared_within_5_min: number;
    fixed_by_operator: number;
    not_fixed: number;
    part_of_store_incident: number;
    still_open: number;
    no_outcome_recorded: number;
  };
  suggestions: string[];
}

function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1));
  return Math.round(s[i] * 10) / 10;
}

export async function dryRunReport(days: number): Promise<{ days: number; generated_at: string; playbooks: PlaybookEvidence[] }> {
  const pb = await pool.query(`SELECT * FROM playbooks ORDER BY scenario NULLS LAST, id`);
  const rows = await pool.query(
    `SELECT x.playbook_id, x.skip_reason, x.evidence->>'would' AS would, x.created_at,
            i.id AS incident_id, i.resolved_at, i.resolution, i.parent_incident_id, i.outcome, i.action_taken
       FROM recovery_executions x
       JOIN incidents i ON i.id = x.incident_id
      WHERE x.kind = 'playbook' AND x.status = 'dry_run' AND x.created_at > NOW() - make_interval(days => $1)
      ORDER BY x.id`,
    [days],
  );
  const out: PlaybookEvidence[] = [];
  for (const p of pb.rows) {
    const mine = rows.rows.filter((r) => r.playbook_id === p.id);
    const ev: PlaybookEvidence = {
      playbook_id: p.id, name: p.name, scenario: p.scenario, incident_type: p.incident_type, approval_mode: p.approval_mode,
      dry_run: p.dry_run, correlation_delay_sec: p.correlation_delay_sec,
      decisions: mine.length,
      would: { act: 0, ask: 0, skip: 0 },
      skip_reasons: {},
      after: {
        cleared_by_itself: 0, cleared_minutes_median: null, cleared_minutes_p75: null, cleared_within_5_min: 0,
        fixed_by_operator: 0, not_fixed: 0, part_of_store_incident: 0, still_open: 0, no_outcome_recorded: 0,
      },
      suggestions: [],
    };
    const clearedMinutes: number[] = [];
    let actedThenOperatorFixed = 0;
    for (const r of mine) {
      const would = String(r.would ?? "");
      if (would.startsWith("send")) ev.would.act++;
      else if (would.startsWith("ask")) ev.would.ask++;
      else {
        ev.would.skip++;
        const reason = r.skip_reason ?? "unknown";
        ev.skip_reasons[reason] = (ev.skip_reasons[reason] ?? 0) + 1;
      }
      if (r.parent_incident_id) {
        ev.after.part_of_store_incident++;
        continue;
      }
      if (r.outcome === "fixed" && r.action_taken) {
        ev.after.fixed_by_operator++;
        if (!would.startsWith("skip")) actedThenOperatorFixed++;
        continue;
      }
      if (r.outcome === "not_fixed") {
        ev.after.not_fixed++;
        continue;
      }
      if (!r.resolved_at) {
        ev.after.still_open++;
        continue;
      }
      // Resolved by live health checks with no operator action recorded: it cleared by itself.
      if (r.outcome === "self_resolved" || !r.outcome) {
        ev.after.cleared_by_itself++;
        const m = (new Date(r.resolved_at).getTime() - new Date(r.created_at).getTime()) / 60_000;
        clearedMinutes.push(Math.max(0, m));
        if (m <= 5) ev.after.cleared_within_5_min++;
        if (!r.outcome) ev.after.no_outcome_recorded++;
      }
    }
    ev.after.cleared_minutes_median = quantile(clearedMinutes, 0.5);
    ev.after.cleared_minutes_p75 = quantile(clearedMinutes, 0.75);
    ev.suggestions = suggest(p, ev, actedThenOperatorFixed);
    out.push(ev);
  }
  return { days, generated_at: new Date().toISOString(), playbooks: out };
}

function suggest(p: any, ev: PlaybookEvidence, actedThenOperatorFixed: number): string[] {
  const s: string[] = [];
  if (p.approval_mode === "never" || p.action === "none") {
    s.push("Alert only: this playbook never acts, so there's nothing to switch on.");
    return s;
  }
  if (ev.decisions < 5) {
    s.push(`Not enough data yet: ${ev.decisions} decision(s) in this period. Wait for at least 5 before deciding.`);
    return s;
  }
  const acting = ev.would.act + ev.would.ask;
  const selfQuick = ev.after.cleared_within_5_min;
  if (acting > 0 && selfQuick / acting >= 0.3 && ev.after.cleared_minutes_p75 !== null) {
    const target = Math.min(300, Math.max(p.correlation_delay_sec, Math.ceil(ev.after.cleared_minutes_p75 * 60)));
    if (target > p.correlation_delay_sec) {
      s.push(`${selfQuick} of ${acting} faults it would have acted on cleared by themselves within 5 minutes. ` +
        `Raising the correlation delay from ${p.correlation_delay_sec} s to about ${target} s would have avoided most of those restarts.`);
    } else {
      s.push(`${selfQuick} of ${acting} faults it would have acted on cleared by themselves within 5 minutes; the current delay already covers most of them.`);
    }
  }
  if (actedThenOperatorFixed > 0) {
    s.push(`${actedThenOperatorFixed} fault(s) it would have acted on were fixed later by an operator; acting automatically would have fixed them sooner, if the action matches what the operator did.`);
  }
  if (ev.after.still_open > 0) s.push(`${ev.after.still_open} incident(s) are still open; check them before deciding.`);
  if (ev.after.not_fixed > 0) s.push(`${ev.after.not_fixed} incident(s) were recorded as not fixed by the operator's action: the playbook's action may not help those.`);
  const blocked = Object.entries(ev.skip_reasons).sort((a, b) => b[1] - a[1]);
  if (blocked.length && blocked[0][1] / ev.decisions >= 0.3) {
    s.push(`${blocked[0][1]} of ${ev.decisions} decisions would have been skipped (${blocked[0][0]}): switching on changes less than it seems.`);
  }
  if (p.approval_mode === "approval" && ev.would.ask >= 5 && actedThenOperatorFixed / ev.would.ask >= 0.9 && ev.after.not_fixed === 0) {
    s.push(`Operators fixed ${actedThenOperatorFixed} of ${ev.would.ask} approval cases themselves with no failures: consider automatic mode after the Stage B gate.`);
  }
  if (ev.after.no_outcome_recorded > 0) {
    s.push(`${ev.after.no_outcome_recorded} resolved incident(s) have no recorded outcome; they're counted as cleared by themselves, which may overstate it.`);
  }
  if (s.length === 0) s.push("Nothing in this period argues against switching it on; the Stage B gate still decides.");
  return s;
}
