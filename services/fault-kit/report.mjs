#!/usr/bin/env node
/**
 * POC validation report (plan §6 phase 4, §8). Matches each injection logged by `inject.mjs run`
 * with what StackLens detected and did, and writes a Markdown report against the exit criteria.
 * No dependencies; Node 18 or later.
 *
 *   STACKLENS_TOKEN=<bearer token> node services/fault-kit/report.mjs --log poc-run.jsonl \
 *     [--server http://127.0.0.1:4001] [--out poc-validation-report.md] [--window 300]
 *
 * The token is a StackLens user login token (from POST /api/auth/login). It's read from the
 * environment so it never appears in shell history or process lists.
 */
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const LOG = opt("log", "poc-run.jsonl");
const SERVER = opt("server", "http://127.0.0.1:4001").replace(/\/+$/, "");
const OUT = opt("out", "poc-validation-report.md");
const WINDOW_SEC = Number(opt("window", 300));
const TOKEN = process.env.STACKLENS_TOKEN;
if (!TOKEN) {
  console.error("✗ set STACKLENS_TOKEN to a StackLens login token");
  process.exit(1);
}

// What each scenario should open (plan §1, §5).
const EXPECTED = {
  S1: ["app_crash"],
  S2: ["app_freeze"],
  S3: ["kiosk_offline"],
  S4a: ["spooler_stopped"],
  S4b: ["printer_fault"],
  S4c: ["print_jobs_stuck"],
  S5: ["resource_high", "resource_unusual"],
};
// Scenarios with automatic recovery (plan D1), for the ≥ 80% target.
const AUTO = new Set(["S1", "S4a"]);
const DETECT_TARGET_SEC = 60;

async function api(path) {
  const r = await fetch(`${SERVER}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${path} answered ${r.status}`);
  return r.json();
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};
const fmt = (v, unit = "") => (v === null || v === undefined ? "–" : `${Math.round(v * 10) / 10}${unit}`);

const injections = readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
if (!injections.length) {
  console.error(`✗ ${LOG} has no injections`);
  process.exit(1);
}
const first = new Date(injections[0].at);
const days = Math.min(90, Math.max(1, Math.ceil((Date.now() - first.getTime()) / 86_400_000) + 1));

const { incidents } = await api("/api/incidents?status=all&limit=500");
const used = new Set();
const rows = [];
for (const inj of injections) {
  const at = new Date(inj.at).getTime();
  const want = EXPECTED[inj.scenario] ?? [];
  const match = incidents
    .filter((i) => i.scope === "kiosk" && i.kiosk_number === inj.kiosk && want.includes(i.type) && !used.has(i.id))
    .filter((i) => {
      const o = new Date(i.opened_at).getTime();
      return o >= at - 5000 && o <= at + WINDOW_SEC * 1000;
    })
    .sort((a, b) => new Date(a.opened_at) - new Date(b.opened_at))[0];
  const row = { ...inj, incident: null, detect_sec: null, recovery: null, reason: null, resolved_min: null };
  if (match && inj.ok !== false) {
    used.add(match.id);
    row.incident = match.id;
    row.detect_sec = (new Date(match.opened_at).getTime() - at) / 1000;
    if (match.resolved_at) row.resolved_min = (new Date(match.resolved_at) - new Date(match.opened_at)) / 60000;
    const d = await api(`/api/incidents/${match.id}`);
    const last = (d.recovery ?? []).filter((x) => x.kind === "playbook").pop();
    row.recovery = last?.status ?? null;
    row.reason = last?.skip_reason ?? null;
  }
  rows.push(row);
}

const recovery = await api(`/api/recovery/reports/recovery?days=${days}`);
const early = await api(`/api/recovery/reports/early-warning?days=${days}`);

// ---------- per scenario ----------
const scenarios = Array.from(new Set(rows.map((r) => r.scenario)));
const per = scenarios.map((sc) => {
  const rs = rows.filter((r) => r.scenario === sc && r.ok !== false);
  const det = rs.filter((r) => r.incident);
  const ds = det.map((r) => r.detect_sec);
  const recovered = rs.filter((r) => ["recovered", "recovered_late"].includes(r.recovery)).length;
  const eligible = rs.filter((r) => r.recovery && !["dry_run", "skipped", "held"].includes(r.recovery)).length;
  return {
    sc,
    injected: rs.length,
    failed_injections: rows.filter((r) => r.scenario === sc && r.ok === false).length,
    detected: det.length,
    within: ds.filter((d) => d <= DETECT_TARGET_SEC).length,
    median: median(ds),
    max: ds.length ? Math.max(...ds) : null,
    recovered,
    eligible,
    dry_run: rs.filter((r) => r.recovery === "dry_run").length,
    resolved_median: median(det.filter((r) => r.resolved_min !== null).map((r) => r.resolved_min)),
  };
});

// ---------- exit criteria (plan §8) that this data can answer ----------
const crit = [];
const pass = (ok) => (ok === null ? "not measured" : ok ? "✅ pass" : "❌ fail");
for (const p of per.filter((p) => p.sc !== "S3" && p.sc !== "S5")) {
  crit.push([`Detection time ${p.sc} (≤ 60 s)`, `${p.within} of ${p.injected} within 60 s; median ${fmt(p.median, " s")}, max ${fmt(p.max, " s")}`, pass(p.injected ? p.within === p.injected : null)]);
}
const s3 = per.find((p) => p.sc === "S3");
if (s3) crit.push(["Offline detection S3 (≤ 60 s)", `${s3.within} of ${s3.injected}; median ${fmt(s3.median, " s")}`, pass(s3.injected ? s3.within === s3.injected : null)]);
const auto = per.filter((p) => AUTO.has(p.sc));
const autoEligible = auto.reduce((n, p) => n + p.eligible, 0);
const autoRecovered = auto.reduce((n, p) => n + p.recovered, 0);
const f = recovery.funnel;
crit.push([
  "Automatic recovery of eligible faults (S1, S4a; ≥ 80%)",
  autoEligible
    ? `${autoRecovered} of ${autoEligible} eligible (${Math.round((autoRecovered / autoEligible) * 100)}%). Funnel: ${f.detected} detected, ${f.blocked_by_safeguard} blocked by a safeguard, ${f.dry_run} dry run, ${f.eligible} eligible, ${f.recovered} recovered`
    : `no eligible faults: recovery was in dry run (${auto.reduce((n, p) => n + p.dry_run, 0)} dry-run decisions)`,
  autoEligible ? pass(autoRecovered / autoEligible >= 0.8) : "not measured",
]);
const sf = recovery.safety ?? {};
crit.push(["Restarts during an open payment or without a confirmed lock (0)", String(sf.actions_without_lock_or_idle_payment ?? "–"), pass(sf.actions_without_lock_or_idle_payment === undefined ? null : sf.actions_without_lock_or_idle_payment === 0)]);
crit.push(["Actions during a store hold (0)", String(sf.actions_during_store_hold ?? "–"), pass(sf.actions_during_store_hold === undefined ? null : sf.actions_during_store_hold === 0)]);
crit.push(["Returns to service without a passing validation (0)", String(sf.returns_without_passing_validation ?? "–"), pass(sf.returns_without_passing_validation === undefined ? null : sf.returns_without_passing_validation === 0)]);
crit.push(["Unsigned or expired commands executed (0)", String(sf.actions_unsigned_or_expired ?? "–"), pass(sf.actions_unsigned_or_expired === undefined ? null : sf.actions_unsigned_or_expired === 0)]);
const unknown = (recovery.outcomes?.outcome_unknown ?? 0) + (recovery.outcomes?.interrupted ?? 0);
crit.push(["Commands with no result (escalated as outcome unknown or interrupted)", String(unknown), "see the incidents"]);
crit.push(["MTTR vs manual baseline (≥ 50% lower)", "no manual baseline yet (Q4)", "not measured"]);
crit.push([
  "Early-warning signals (precision and lead time vs D5)",
  early.signals.length ? early.signals.map((s) => `${s.signal_type}: ${s.precision === null ? "–" : Math.round(s.precision * 100) + "%"}, median ${fmt(s.lead_time_min.median, " min")} (${s.verdict.replace(/_/g, " ")})`).join("; ") : "no signals",
  "reported",
]);

// ---------- write ----------
const lines = [];
lines.push(`# POC validation report`, "");
lines.push(`Generated ${new Date().toISOString()} from ${injections.length} injection(s) in \`${LOG}\`, ${injections[0].at} to ${injections[injections.length - 1].at}. Server ${SERVER}.`, "");
lines.push(`Each injection is matched with the first incident of the expected type on the same kiosk opened within ${WINDOW_SEC} s.`, "");
lines.push("## Exit criteria (plan §8)", "", "| Measure | Result | Status |", "|---|---|---|");
for (const [m, r, s] of crit) lines.push(`| ${m} | ${r} | ${s} |`);
lines.push("", "## By scenario", "", "| Scenario | Injected | Detected | Within 60 s | Median / max detection | Dry run | Eligible | Recovered | Median time to resolve |", "|---|---|---|---|---|---|---|---|---|");
for (const p of per) {
  lines.push(`| ${p.sc} | ${p.injected}${p.failed_injections ? ` (+${p.failed_injections} failed)` : ""} | ${p.detected} | ${p.within} | ${fmt(p.median, " s")} / ${fmt(p.max, " s")} | ${p.dry_run} | ${p.eligible} | ${p.recovered} | ${fmt(p.resolved_median, " min")} |`);
}
lines.push("", "## Injections", "", "| Time | Scenario | Kiosk | Incident | Detected after | Recovery | Reason |", "|---|---|---|---|---|---|---|");
for (const r of rows) {
  lines.push(`| ${r.at} | ${r.scenario} | ${r.kiosk} | ${r.incident ? `#${r.incident}` : r.ok === false ? `injection failed: ${r.error}` : "not detected"} | ${fmt(r.detect_sec, " s")} | ${r.recovery ?? "–"} | ${r.reason ?? ""} |`);
}
lines.push("", "## Manual interventions", "");
for (const [k, n] of Object.entries(recovery.manual_interventions ?? {})) lines.push(`- ${k.replace(/_/g, " ")}: ${n}`);
writeFileSync(OUT, lines.join("\n") + "\n");
const failed = crit.filter(([, , s]) => s.startsWith("❌")).length;
console.log(`✓ Wrote ${OUT}: ${rows.length} injection(s), ${rows.filter((r) => r.incident).length} detected, ${failed} criteria failed`);
process.exit(failed ? 2 : 0);
