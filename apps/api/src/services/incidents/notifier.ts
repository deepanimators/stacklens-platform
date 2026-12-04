import axios from "axios";
import { redactText } from "../redact.js";
import { pool } from "../../database/db.js";
import { loadChannelConfig, type ChannelConfig } from "./routing.js";

/**
 * Notification outbox sender (plan §3, decision D7; §5 rule 18).
 *
 * A row is marked `sending` before the provider is called and `delivered` after. A row left in
 * `sending` (StackLens stopped after the provider may have accepted it) is retried as ambiguous:
 *   - PagerDuty: same dedup_key, so PagerDuty merges it into the existing alert.
 *   - Jira: search for the incident's label first; create only if there's no ticket.
 *   - Slack: webhooks can't deduplicate, so the retry is marked "(retry, may duplicate)".
 */

const CLAIM_BATCH = 20;
const STALE_SENDING_SEC = 60;
const MAX_ATTEMPTS = 10;
/**
 * Slack and Jira wait up to this long for the incident's first brief (plan §6 phase 4) before
 * sending without it. Briefs are built by rules, usually within seconds.
 */
const BRIEF_WAIT_SEC = 15;

interface OutboxRow {
  id: number;
  incident_id: number;
  channel: "slack" | "pagerduty" | "jira";
  notification_type: "opened" | "resolved" | "escalated" | "escalation_update" | "approval_requested";
  attempts: number;
  ambiguous: boolean;
}

interface IncidentView {
  id: number;
  title: string;
  severity: string;
  scope: string;
  type: string;
  status: string;
  opened_at: Date;
  resolved_at: Date | null;
  resolution: string | null;
  details: Record<string, any> | null;
  rca: Record<string, any> | null;
  brief: Record<string, any> | null;
  store_number: string | null;
  kiosk_number: string | null;
  child_count: number;
}

export const pagerDutyDedupKey = (incidentId: number) => `stacklens-incident-${incidentId}`;
export const jiraLabel = (incidentId: number) => `stacklens-incident-${incidentId}`;

function incidentUrl(id: number): string {
  const base = (process.env.STACKLENS_PUBLIC_URL || "").replace(/\/+$/, "");
  return `${base}/incidents?id=${id}`;
}

async function loadIncident(id: number): Promise<IncidentView> {
  const r = await pool.query(
    `SELECT i.*, s.store_number, k.kiosk_number,
            (SELECT COUNT(*)::int FROM incidents c WHERE c.parent_incident_id = i.id) AS child_count
       FROM incidents i
       LEFT JOIN stores s ON s.id = i.store_id
       LEFT JOIN kiosks k ON k.id = i.kiosk_id
      WHERE i.id = $1`,
    [id],
  );
  return r.rows[0];
}

function summaryLines(inc: IncidentView): string[] {
  const lines = [
    `Severity: ${inc.severity}`,
    inc.store_number ? `Store: ${inc.store_number}` : "",
    inc.kiosk_number ? `Kiosk: ${inc.kiosk_number}` : inc.scope === "store" ? `Kiosks affected: ${inc.child_count}` : "",
    `Opened: ${new Date(inc.opened_at).toISOString()}`,
  ].filter(Boolean);
  const recent = inc.details?.recent_lines as string[] | undefined;
  if (recent?.length) lines.push(`Latest error: ${redactText(recent[0])}`);
  if (inc.scope === "store") lines.push("Automatic actions in this store are on hold.");
  if (inc.details?.escalation?.reason) lines.push(`Escalated: ${inc.details.escalation.reason}`);
  if (inc.details?.escalation_update?.note) lines.push(`Update: ${inc.details.escalation_update.note}`);
  // The incident brief (plan §6 phase 4); advisory. Incidents from before phase 4 may still carry an RCA.
  const b = inc.brief;
  if (b?.likely_cause?.text) {
    lines.push(`Likely cause (advisory, ${b.likely_cause.confidence} confidence${b.thin_evidence ? ", thin evidence" : ""}): ${b.likely_cause.text}`);
    if (b.next_check?.text) lines.push(`Next check (${String(b.next_check.who ?? "operator").replace("_", " ")}): ${b.next_check.text}`);
  } else if (inc.rca?.rootCause) {
    lines.push(`AI suggestion (advisory): ${inc.rca.rootCause}`);
    for (const step of (inc.rca.resolutionSteps ?? []).slice(0, 3)) lines.push(`  • ${step}`);
  }
  return lines;
}

// ---------- providers ----------

async function sendPagerDuty(cfg: NonNullable<ChannelConfig["pagerduty"]>, row: OutboxRow, inc: IncidentView): Promise<string> {
  const dedupKey = pagerDutyDedupKey(inc.id);
  const body =
    row.notification_type === "resolved"
      ? { routing_key: cfg.routingKey, event_action: "resolve", dedup_key: dedupKey }
      : {
          routing_key: cfg.routingKey,
          event_action: "trigger",
          dedup_key: dedupKey,
          payload: {
            summary: `${row.notification_type === "opened" ? "" : row.notification_type === "escalated" ? "Escalated: " : "Update: "}${inc.title}`.slice(0, 1000),
            source: inc.kiosk_number ? `kiosk ${inc.kiosk_number}` : `store ${inc.store_number ?? "?"}`,
            severity: inc.severity === "critical" ? "critical" : inc.severity === "high" ? "error" : inc.severity === "warning" ? "warning" : "info",
            component: "StackLens kiosk monitoring",
            group: inc.store_number ? `store-${inc.store_number}` : undefined,
            class: inc.type,
            custom_details: {
              incident_id: inc.id,
              link: incidentUrl(inc.id),
              details: inc.details,
              escalation: inc.details?.escalation ?? null,
              escalation_update: inc.details?.escalation_update ?? null,
              likely_cause: inc.brief?.likely_cause?.text ?? inc.rca?.rootCause ?? null,
              next_check: inc.brief?.next_check?.text ?? null,
            },
          },
        };
  await axios.post(cfg.eventsUrl, body, { timeout: 10_000 });
  return dedupKey;
}

async function sendJira(cfg: NonNullable<ChannelConfig["jira"]>, inc: IncidentView): Promise<string> {
  const http = axios.create({
    baseURL: `${cfg.host}/rest/api/3`,
    auth: { username: cfg.email, password: cfg.apiToken },
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    timeout: 15_000,
  });
  const label = jiraLabel(inc.id);
  // Search first, on every attempt: a ticket may exist from an attempt whose reply was lost.
  const found = await http.post("/search/jql", { jql: `labels = "${label}"`, fields: ["key"], maxResults: 1 });
  const existing = found.data?.issues?.[0]?.key;
  if (existing) return existing;

  const text = [...summaryLines(inc), "", `StackLens: ${incidentUrl(inc.id)}`].join("\n");
  const created = await http.post("/issue", {
    fields: {
      project: { key: cfg.projectKey },
      summary: `[${inc.severity.toUpperCase()}] ${inc.title}`.slice(0, 250),
      issuetype: { name: cfg.issueType },
      labels: [label, "stacklens", `kiosk-${inc.type}`],
      description: {
        type: "doc",
        version: 1,
        content: text.split("\n").map((line) => ({
          type: "paragraph",
          content: line ? [{ type: "text", text: line }] : [],
        })),
      },
    },
  });
  return created.data?.key;
}

async function sendSlack(cfg: NonNullable<ChannelConfig["slack"]>, row: OutboxRow, inc: IncidentView): Promise<string> {
  const retryNote = row.ambiguous ? " (retry, may duplicate)" : "";
  const heads: Record<OutboxRow["notification_type"], string> = {
    opened: `:rotating_light: [${inc.severity.toUpperCase()}] ${inc.title} (#${inc.id})`,
    resolved: `:white_check_mark: Resolved: ${inc.title} (#${inc.id})`,
    escalated: `:sos: Escalated: ${inc.title} (#${inc.id})`,
    escalation_update: `:information_source: Update: ${inc.title} (#${inc.id})`,
    approval_requested: `:raised_hand: Approval needed: ${inc.title} (#${inc.id}). Approve or reject it in StackLens`,
  };
  const head = heads[row.notification_type] + retryNote;
  const text =
    row.notification_type === "resolved"
      ? `${head}\n${inc.resolution ?? ""}\n${incidentUrl(inc.id)}`
      : `${head}\n${summaryLines(inc).join("\n")}\n${incidentUrl(inc.id)}`;
  if (cfg.webhookUrl) {
    await axios.post(cfg.webhookUrl, { text }, { timeout: 10_000 });
    return "webhook";
  }
  const r = await axios.post(
    "https://slack.com/api/chat.postMessage",
    { channel: cfg.channel, text },
    { headers: { Authorization: `Bearer ${cfg.botToken}` }, timeout: 10_000 },
  );
  if (!r.data?.ok) throw new Error(`Slack: ${r.data?.error ?? "post failed"}`);
  return r.data.ts;
}

// ---------- worker ----------

/** Test hook for T18b: stop the process after the provider accepted, before `delivered` is saved. */
function maybeExitForTest(channel: string) {
  const channels = (process.env.STACKLENS_TEST_EXIT_AFTER_PROVIDER_ACCEPT || "").split(",").map((c) => c.trim());
  if (channels.includes(channel)) {
    console.error(`🧪 [Outbox] Test hook: exiting after ${channel} accepted, before marking delivered`);
    process.exit(99);
  }
}

async function claimDue(): Promise<OutboxRow[]> {
  const r = await pool.query(
    `UPDATE notification_outbox o
        SET status = 'sending', attempts = o.attempts + 1, last_attempt_at = NOW(),
            ambiguous = o.ambiguous OR o.status = 'sending'
      WHERE o.id IN (
        SELECT ob.id FROM notification_outbox ob JOIN incidents i ON i.id = ob.incident_id
         WHERE ob.channel <> 'in_app'
           AND ((ob.status IN ('pending', 'failed') AND ob.next_attempt_at <= NOW())
                OR (ob.status = 'sending' AND ob.last_attempt_at < NOW() - make_interval(secs => $2)))
           AND NOT (ob.channel IN ('slack', 'jira') AND ob.notification_type = 'opened'
                    AND i.brief IS NULL AND i.brief_status IN ('pending', 'running')
                    AND ob.created_at > NOW() - make_interval(secs => $3))
         ORDER BY ob.id LIMIT $1
         FOR UPDATE OF ob SKIP LOCKED)
      RETURNING o.id, o.incident_id, o.channel, o.notification_type, o.attempts, o.ambiguous`,
    [CLAIM_BATCH, STALE_SENDING_SEC, BRIEF_WAIT_SEC],
  );
  return r.rows;
}

export async function deliverDueNotifications(): Promise<number> {
  const rows = await claimDue();
  if (rows.length === 0) return 0;
  const cfg = await loadChannelConfig(pool);

  for (const row of rows) {
    try {
      const inc = await loadIncident(row.incident_id);
      let ref: string;
      if (row.channel === "pagerduty") {
        if (!cfg.pagerduty) throw new Error("PagerDuty is no longer configured");
        ref = await sendPagerDuty(cfg.pagerduty, row, inc);
      } else if (row.channel === "jira") {
        if (!cfg.jira) throw new Error("Jira is no longer configured");
        ref = await sendJira(cfg.jira, inc);
      } else {
        if (!cfg.slack) throw new Error("Slack is no longer configured");
        ref = await sendSlack(cfg.slack, row, inc);
      }
      maybeExitForTest(row.channel);
      await pool.query(
        `UPDATE notification_outbox SET status = 'delivered', delivered_at = NOW(), provider_ref = $2, last_error = NULL WHERE id = $1`,
        [row.id, ref],
      );
      await pool.query(`INSERT INTO incident_timeline (incident_id, kind, detail) VALUES ($1, 'notification_delivered', $2)`, [
        row.incident_id,
        { channel: row.channel, type: row.notification_type, ref, attempts: row.attempts, after_ambiguous_attempt: row.ambiguous },
      ]);
    } catch (err: any) {
      const message = String(err?.response?.data ? JSON.stringify(err.response.data) : err?.message ?? err).slice(0, 500);
      const dead = row.attempts >= MAX_ATTEMPTS;
      // Back off: 5 s, 10 s, 20 s … up to 10 minutes.
      const delaySec = Math.min(600, 5 * 2 ** Math.max(0, row.attempts - 1));
      await pool.query(
        `UPDATE notification_outbox SET status = $2, last_error = $3, next_attempt_at = NOW() + make_interval(secs => $4) WHERE id = $1`,
        [row.id, dead ? "dead" : "failed", message, delaySec],
      );
      console.error(`❌ [Outbox] ${row.channel} ${row.notification_type} for incident ${row.incident_id} failed (attempt ${row.attempts}): ${message}`);
      if (dead) {
        await pool.query(`INSERT INTO incident_timeline (incident_id, kind, detail) VALUES ($1, 'notification_failed', $2)`, [
          row.incident_id,
          { channel: row.channel, type: row.notification_type, error: message },
        ]);
      }
    }
  }
  return rows.length;
}

let started = false;

export function startNotificationSender() {
  if (started) return;
  started = true;
  loadChannelConfig(pool)
    .then((cfg) => {
      const channels = ["in_app", ...(["slack", "pagerduty", "jira"] as const).filter((c) => cfg[c])];
      console.log(`🔔 [Alerts] Incident notification channels: ${channels.join(", ")}`);
    })
    .catch((err) => console.error("❌ [Alerts] Couldn't read channel config:", err));
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      while ((await deliverDueNotifications()) === CLAIM_BATCH) {
        /* keep going */
      }
    } catch (err) {
      console.error("❌ [Outbox] Cycle failed:", err);
    } finally {
      busy = false;
    }
  }, 2000);
}
