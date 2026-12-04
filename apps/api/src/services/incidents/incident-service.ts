import type { PoolClient } from "pg";
import { GROUPABLE_TYPES, LABELS, SEVERITY_RANK, type Severity } from "./rules.js";
import { channelsFor, isConfigured, loadChannelConfig, type NotificationType } from "./routing.js";
import { applyStoreHold } from "../recovery/recovery-engine.js";

/**
 * Incident changes and their notifications are written in the caller's transaction, so an
 * incident can't change without its notifications being queued (plan §3, "Notifications have a
 * stated delivery guarantee"; §5 rule 18).
 */

export interface KioskContext {
  kioskId: number;
  kioskNumber: string;
  storeId: number | null;
  storeNumber: string | null;
}

export const STORE_WINDOW_MIN = 5;
export const STORE_SHARE = 0.5;
export const STORE_MIN_KIOSKS = 2;

export async function addTimeline(client: PoolClient, incidentId: number, kind: string, detail?: Record<string, unknown>) {
  await client.query(`INSERT INTO incident_timeline (incident_id, kind, detail) VALUES ($1, $2, $3)`, [
    incidentId,
    kind,
    detail ?? null,
  ]);
}

/**
 * Queues one notification per routed, configured channel. In-app notifications are written right
 * here, in the same transaction, so they're delivered exactly once.
 */
export async function enqueueNotifications(client: PoolClient, incidentId: number, type: NotificationType) {
  const { rows } = await client.query(
    `SELECT i.id, i.title, i.severity, i.scope, i.type, i.status, i.details, s.store_number, k.kiosk_number
       FROM incidents i
       LEFT JOIN stores s ON s.id = i.store_id
       LEFT JOIN kiosks k ON k.id = i.kiosk_id
      WHERE i.id = $1`,
    [incidentId],
  );
  const inc = rows[0];
  if (!inc) return;

  const cfg = await loadChannelConfig(client);
  const channels = channelsFor(inc.severity as Severity, inc.store_number, type).filter((c) => isConfigured(cfg, c));

  for (const channel of channels) {
    const key = `incident:${incidentId}:${type}:${channel}`;
    if (channel === "in_app") {
      const inserted = await client.query(
        `INSERT INTO notification_outbox (incident_id, channel, notification_type, idempotency_key, status, attempts, delivered_at, last_attempt_at)
         VALUES ($1, 'in_app', $2, $3, 'delivered', 1, NOW(), NOW())
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [incidentId, type, key],
      );
      if (inserted.rowCount === 1) {
        const where = `Incident #${incidentId}${inc.store_number ? ` in store ${inc.store_number}` : ""}`;
        const { title, message } = {
          opened: { title: `[${String(inc.severity).toUpperCase()}] ${inc.title}`, message: `${where}. Open Incidents for details.` },
          resolved: { title: `Resolved: ${inc.title}`, message: `Incident #${incidentId} is resolved.` },
          escalated: { title: `Escalated: ${inc.title}`, message: `${where} needs a person: ${inc.details?.escalation?.reason ?? "automatic recovery isn't possible"}.` },
          escalation_update: { title: `Update: ${inc.title}`, message: `${where}: ${inc.details?.escalation_update?.note ?? "late result received"}` },
          approval_requested: { title: `Approval needed: ${inc.title}`, message: `${where}: a recovery action is waiting for approval. Open Incidents to approve or reject it.` },
        }[type];
        await client.query(
          `INSERT INTO notifications (user_id, title, message, type, data)
           SELECT id, $1, $2, $3, $4 FROM users
            WHERE COALESCE(is_active, TRUE) AND role IN ('admin', 'super_admin')`,
          [title, message, type === "resolved" ? "success" : type === "approval_requested" || inc.severity === "warning" || inc.severity === "info" ? "warning" : "error",
           { incident_id: incidentId, kind: "kiosk_incident", notification_type: type }],
        );
      }
      continue;
    }
    await client.query(
      `INSERT INTO notification_outbox (incident_id, channel, notification_type, idempotency_key)
       VALUES ($1, $2, $3, $4) ON CONFLICT (idempotency_key) DO NOTHING`,
      [incidentId, channel, type, key],
    );
  }
  await addTimeline(client, incidentId, "notifications_queued", { type, channels });
}

/** Moves a correlating incident to open and queues its alert. */
export async function alertIncident(client: PoolClient, incidentId: number) {
  const r = await client.query(
    `UPDATE incidents SET status = 'open', alerted_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND status = 'correlating' AND parent_incident_id IS NULL AND resolved_at IS NULL
      RETURNING id`,
    [incidentId],
  );
  if (r.rowCount === 1) {
    await addTimeline(client, incidentId, "alerted");
    await enqueueNotifications(client, incidentId, "opened");
  }
}

export async function resolveIncident(client: PoolClient, incidentId: number, resolution: string, at?: Date) {
  const r = await client.query(
    `UPDATE incidents
        SET status = 'resolved', resolved_at = COALESCE($3, NOW()), resolution = $2, hold_active = FALSE, updated_at = NOW(),
            rca_status = CASE WHEN rca_status = 'pending' AND alerted_at IS NULL THEN 'skipped' ELSE rca_status END
      WHERE id = $1 AND resolved_at IS NULL
      RETURNING alerted_at, scope, parent_incident_id`,
    [incidentId, resolution, at ?? null],
  );
  if (r.rowCount !== 1) return;
  const { alerted_at } = r.rows[0];
  await addTimeline(client, incidentId, "resolved", { resolution, alerted: !!alerted_at });
  // Only incidents that alerted someone send a "resolved"; a blip resolved while correlating stays quiet.
  if (alerted_at) await enqueueNotifications(client, incidentId, "resolved");
}

export interface OpenKioskIncident {
  ctx: KioskContext;
  ruleId: string;
  type: string;
  severity: Severity;
  details: Record<string, unknown>;
  faultAt: Date;
  alertDelaySec: number;
  source?: string;
}

/**
 * Opens a kiosk incident (deduplicated per kiosk and fault). It starts as `correlating` and
 * alerts after a short delay unless a store incident takes it over first.
 * Returns the incident id and whether it was new.
 */
export async function openKioskIncident(client: PoolClient, o: OpenKioskIncident): Promise<{ id: number; created: boolean }> {
  const dedupKey = `kiosk:${o.ctx.kioskId}:${o.type}`;
  const title = `${o.ctx.kioskNumber}: ${LABELS[o.type] ?? o.type}`;
  const ins = await client.query(
    `INSERT INTO incidents (scope, kiosk_id, store_id, rule_id, type, severity, status, source, title, details,
                            dedup_key, opened_at, last_fault_at, alert_after)
     VALUES ('kiosk', $1, $2, $3, $4, $5, 'correlating', $6, $7, $8, $9, NOW(), $10, NOW() + make_interval(secs => $11))
     ON CONFLICT (dedup_key) WHERE resolved_at IS NULL DO NOTHING
     RETURNING id`,
    [o.ctx.kioskId, o.ctx.storeId, o.ruleId, o.type, o.severity, o.source ?? "agent", title, o.details, dedupKey,
     o.faultAt, o.alertDelaySec],
  );
  if (ins.rowCount === 1) {
    const id = ins.rows[0].id as number;
    await addTimeline(client, id, "opened", { rule: o.ruleId, ...o.details });
    await matchPredictionSignals(client, o.ctx.kioskId, id);
    if (o.ctx.storeId && GROUPABLE_TYPES.has(o.type)) await correlateStore(client, o.ctx.storeId, o.type);
    return { id, created: true };
  }
  const existing = await client.query(
    `UPDATE incidents SET last_fault_at = GREATEST(last_fault_at, $2), updated_at = NOW()
      WHERE dedup_key = $1 AND resolved_at IS NULL RETURNING id`,
    [dedupKey, o.faultAt],
  );
  return { id: existing.rows[0]?.id, created: false };
}

export async function findActiveKioskIncident(client: PoolClient, kioskId: number, type: string) {
  const r = await client.query(
    `SELECT id, severity, status, details, event_count FROM incidents WHERE dedup_key = $1 AND resolved_at IS NULL`,
    [`kiosk:${kioskId}:${type}`],
  );
  return r.rows[0] as { id: number; severity: Severity; status: string; details: any; event_count: number } | undefined;
}

/** Raises severity without re-alerting (for example, a FATAL line on an app-error incident). */
export async function raiseSeverity(client: PoolClient, incidentId: number, current: Severity, next: Severity) {
  if (SEVERITY_RANK[next] <= SEVERITY_RANK[current]) return;
  await client.query(`UPDATE incidents SET severity = $2, updated_at = NOW() WHERE id = $1`, [incidentId, next]);
  await addTimeline(client, incidentId, "severity_raised", { from: current, to: next });
}

/**
 * Store-wide grouping (plan §5 rule 6, decision D4): if at least half the store's enrolled
 * kiosks (minimum 2) have the same fault class within 5 minutes, open one store incident, link the
 * kiosk incidents under it, alert once at store level and hold automatic actions in that store.
 */
export async function correlateStore(client: PoolClient, storeId: number, type: string) {
  // Serialise grouping per store and fault class.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`store-group:${storeId}:${type}`]);

  const storeKey = `store:${storeId}:${type}`;
  const active = await client.query(`SELECT id FROM incidents WHERE dedup_key = $1 AND resolved_at IS NULL`, [storeKey]);
  let storeIncidentId: number | undefined = active.rows[0]?.id;

  const candidates = await client.query(
    `SELECT id, kiosk_id, status FROM incidents
      WHERE scope = 'kiosk' AND store_id = $1 AND type = $2 AND resolved_at IS NULL AND NOT occurred_offline
        AND parent_incident_id IS NULL
        AND ($3::boolean OR opened_at > NOW() - make_interval(mins => $4))`,
    [storeId, type, !!storeIncidentId, STORE_WINDOW_MIN],
  );

  if (!storeIncidentId) {
    const enrolled = await client.query(`SELECT COUNT(*)::int AS n FROM kiosks WHERE store_id = $1 AND device_uid IS NOT NULL`, [storeId]);
    const affected = new Set(candidates.rows.map((r) => r.kiosk_id)).size;
    const needed = Math.max(STORE_MIN_KIOSKS, Math.ceil(enrolled.rows[0].n * STORE_SHARE));
    if (affected < needed) return;

    const store = await client.query(`SELECT store_number FROM stores WHERE id = $1`, [storeId]);
    const title = `Store ${store.rows[0]?.store_number ?? storeId}: ${LABELS[type] ?? type} on ${affected} kiosks`;
    const created = await client.query(
      `INSERT INTO incidents (scope, store_id, rule_id, type, severity, status, title, details, dedup_key,
                              opened_at, alerted_at, last_fault_at, hold_active)
       VALUES ('store', $1, 'store_wide', $2, 'critical', 'open', $3, $4, $5, NOW(), NOW(), NOW(), TRUE)
       ON CONFLICT (dedup_key) WHERE resolved_at IS NULL DO NOTHING RETURNING id`,
      [storeId, type, title, { affected_kiosks: affected, enrolled_kiosks: enrolled.rows[0].n, window_min: STORE_WINDOW_MIN }, storeKey],
    );
    storeIncidentId = created.rows[0]?.id;
    if (!storeIncidentId) return;
    await addTimeline(client, storeIncidentId, "opened", { rule: "store_wide", affected_kiosks: affected });
    await addTimeline(client, storeIncidentId, "hold_started", { reason: "store-wide fault" });
    // Cancel queued commands and supersede approvals in the store (plan §5 rule 6).
    await applyStoreHold(client, storeId, storeIncidentId);
    await enqueueNotifications(client, storeIncidentId, "opened");
  }

  for (const c of candidates.rows) {
    // Linked kiosk incidents don't alert on their own; the store incident has alerted once.
    await client.query(
      `UPDATE incidents SET parent_incident_id = $2,
              status = CASE WHEN status = 'correlating' THEN 'open' ELSE status END,
              rca_status = CASE WHEN rca_status = 'pending' THEN 'skipped' ELSE rca_status END, -- the store incident gets the RCA
              brief_status = 'pending', brief_requested_at = NOW(), -- the brief now names the store incident
              updated_at = NOW()
        WHERE id = $1`,
      [c.id, storeIncidentId],
    );
    await addTimeline(client, c.id, "linked_to_store_incident", { store_incident_id: storeIncidentId, alerted_on_its_own: c.status !== "correlating" });
    await addTimeline(client, storeIncidentId, "kiosk_incident_linked", { incident_id: c.id, kiosk_id: c.kiosk_id });
  }
  if (candidates.rows.length > 0) {
    await client.query(
      `UPDATE incidents SET details = jsonb_set(COALESCE(details, '{}'), '{affected_kiosks}',
              to_jsonb((SELECT COUNT(DISTINCT kiosk_id) FROM incidents WHERE parent_incident_id = $1))), updated_at = NOW()
        WHERE id = $1`,
      [storeIncidentId],
    );
  }
}

/** Early-warning signals that fired up to 60 minutes before an incident count as true positives (D5). */
export const SIGNAL_MATCH_WINDOW_MIN = 60;

async function matchPredictionSignals(client: PoolClient, kioskId: number, incidentId: number) {
  await client.query(
    `UPDATE prediction_signals ps
        SET matched_incident_id = $2, outcome = 'true_positive',
            lead_time_sec = GREATEST(0, EXTRACT(EPOCH FROM (i.opened_at - ps.fired_at)))::int
       FROM incidents i
      WHERE i.id = $2 AND ps.kiosk_id = $1 AND ps.matched_incident_id IS NULL AND ps.outcome IS NULL
        AND ps.fired_at BETWEEN i.opened_at - make_interval(mins => $3) AND i.opened_at`,
    [kioskId, incidentId, SIGNAL_MATCH_WINDOW_MIN],
  );
}
