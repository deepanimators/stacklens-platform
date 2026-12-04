import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { pool } from "../database/db.js";
import { newEnrolmentToken, sha256 } from "../services/agent-intake.js";
import { SOURCE_TYPES, mapSource } from "../services/source-intake.js";

/**
 * Fleet overview and kiosk enrolment for operators (plan §6, phase 1).
 * Mounted at /api/fleet; the API gate has already checked the user login.
 */
const router = Router();

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const role = req.user?.role;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  next();
}

router.get("/kiosks", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT k.id, k.kiosk_number, k.kiosk_name, k.status, k.status_changed_at, k.last_seen_at,
              k.agent_version, k.enrolled_at, k.clock_offset_ms, k.hardware,
              k.payment_state, k.payment_state_at, k.lock_state, k.app_version, k.screen_state,
              s.store_number, s.store_name,
              t.observed_at AS telemetry_at, t.cpu, t.mem, t.disk, t.net_ok, t.app_ready,
              t.app_health_ms, t.printer_state, t.spooler_state
         FROM kiosks k
         LEFT JOIN stores s ON s.id = k.store_id
         LEFT JOIN LATERAL (
              SELECT * FROM telemetry_samples ts
               WHERE ts.kiosk_id = k.id AND ts.delivery = 'live'
               ORDER BY ts.observed_at DESC LIMIT 1
         ) t ON TRUE
        ORDER BY s.store_number NULLS LAST, k.kiosk_number`,
    );
    res.json({ kiosks: rows, server_time: new Date().toISOString() });
  } catch (err) {
    console.error("❌ [Fleet] Kiosk list failed:", err);
    res.status(500).json({ error: "Failed to load kiosks" });
  }
});

/** Device detail: kiosk, last hour of live telemetry and recent incidents. */
/**
 * Heartbeat feed: the kiosk's latest heartbeats and health samples, newest first, with how each
 * arrived (live, or replayed after an outage) and how long it took to reach the server.
 */
router.get("/kiosks/:id/heartbeats", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid kiosk id" });
    return;
  }
  const limit = Math.min(Math.max(Number(req.query.limit ?? 60) || 60, 10), 300);
  try {
    const [items, k] = await Promise.all([
      pool.query(
        `SELECT * FROM (
           SELECT 'heartbeat' AS kind, observed_at, received_at, delivery, seq, boot_id,
                  NULL::real AS cpu, NULL::real AS mem, NULL::boolean AS app_ready, NULL::text AS printer_state
             FROM device_events WHERE kiosk_id = $1 AND type = 'heartbeat'
           UNION ALL
           SELECT 'sample', observed_at, received_at, delivery, seq, boot_id, cpu, mem, app_ready, printer_state
             FROM telemetry_samples WHERE kiosk_id = $1
         ) x ORDER BY observed_at DESC LIMIT $2`,
        [id, limit],
      ),
      pool.query(
        `SELECT k.status, k.last_seen_at, k.boot_id, mp.interval_sec
           FROM kiosks k LEFT JOIN monitoring_profiles mp ON mp.id = k.monitoring_profile_id WHERE k.id = $1`,
        [id],
      ),
    ]);
    if (!k.rows[0]) {
      res.status(404).json({ error: "Kiosk not found" });
      return;
    }
    res.json({
      interval_sec: k.rows[0].interval_sec ?? 15,
      status: k.rows[0].status,
      last_seen_at: k.rows[0].last_seen_at,
      boot_id: k.rows[0].boot_id,
      items: items.rows,
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    console.error("❌ [Fleet] Heartbeat feed failed:", err);
    res.status(500).json({ error: "Failed to load heartbeats" });
  }
});

router.get("/kiosks/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid kiosk id" });
    return;
  }
  const minutes = Math.min(Math.max(Number(req.query.minutes ?? 60) || 60, 5), 24 * 60);
  try {
    const kiosk = await pool.query(
      `SELECT k.id, k.kiosk_number, k.kiosk_name, k.status, k.status_changed_at, k.last_seen_at, k.agent_version,
              k.enrolled_at, k.clock_offset_ms, k.hardware, k.os_version, k.boot_id,
              k.payment_state, k.payment_state_at, k.lock_state, k.lock_checked_at,
              k.maintenance_until, k.breaker_open_at, k.breaker_reason, k.last_validation, k.last_validation_at,
              k.app_version, k.app_version_at, k.screen_state, k.screen_state_at,
              EXISTS (SELECT 1 FROM recovery_steps rs JOIN recovery_executions rx ON rx.id = rs.execution_id
                       WHERE rs.kiosk_id = k.id AND rs.status IN ('queued', 'sent', 'claimed', 'in_flight') AND rx.kind <> 'diagnostics') AS command_active,
              s.store_number, s.store_name, mp.name AS profile, mp.interval_sec, mp.thresholds
         FROM kiosks k
         LEFT JOIN stores s ON s.id = k.store_id
         LEFT JOIN monitoring_profiles mp ON mp.id = k.monitoring_profile_id
        WHERE k.id = $1`,
      [id],
    );
    if (kiosk.rows.length === 0) {
      res.status(404).json({ error: "Kiosk not found" });
      return;
    }
    const [telemetry, incidents, recoveries, baselines, signals] = await Promise.all([
      pool.query(
        `SELECT observed_at, delivery, cpu, mem, disk, net_ok, app_ready, app_health_ms, printer_state, spooler_state, extra
           FROM telemetry_samples
          WHERE kiosk_id = $1 AND observed_at > NOW() - make_interval(mins => $2)
          ORDER BY observed_at`,
        [id, minutes],
      ),
      pool.query(
        `SELECT id, type, severity, status, title, opened_at, resolved_at, occurred_offline, parent_incident_id
           FROM incidents WHERE kiosk_id = $1 ORDER BY opened_at DESC LIMIT 20`,
        [id],
      ),
      pool.query(
        `SELECT x.id, x.kind, x.incident_id, x.status, x.skip_reason, x.result, x.attempt, x.created_at, x.finished_at,
                p.name AS playbook, p.action
           FROM recovery_executions x LEFT JOIN playbooks p ON p.id = x.playbook_id
          WHERE x.kiosk_id = $1 AND x.kind <> 'diagnostics' ORDER BY x.id DESC LIMIT 20`,
        [id],
      ),
      pool.query(`SELECT metric, mean, sd, n, first_at, last_at, warm, computed_at FROM kiosk_baselines WHERE kiosk_id = $1`, [id]),
      pool.query(
        `SELECT signal_type, score, fired_at, outcome, lead_time_sec, matched_incident_id, details
           FROM prediction_signals WHERE kiosk_id = $1 ORDER BY fired_at DESC LIMIT 10`,
        [id],
      ),
    ]);
    res.json({ kiosk: kiosk.rows[0], telemetry: telemetry.rows, incidents: incidents.rows, recoveries: recoveries.rows,
               baselines: baselines.rows, signals: signals.rows,
               server_time: new Date().toISOString() });
  } catch (err) {
    console.error("❌ [Fleet] Kiosk detail failed:", err);
    res.status(500).json({ error: "Failed to load kiosk" });
  }
});

router.get("/kiosks/:id/events", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid kiosk id" });
    return;
  }
  try {
    const { rows } = await pool.query(
      `SELECT event_id, type, severity, delivery, observed_at, received_at, payload
         FROM device_events
        WHERE kiosk_id = $1 AND type <> 'heartbeat'
        ORDER BY observed_at DESC LIMIT 50`,
      [id],
    );
    res.json({ events: rows });
  } catch (err) {
    console.error("❌ [Fleet] Event list failed:", err);
    res.status(500).json({ error: "Failed to load events" });
  }
});

const tokenRequest = z.object({
  storeNumber: z.string().min(1).max(64),
  kioskNumber: z.string().min(1).max(64),
  kioskName: z.string().max(200).optional(),
  expiresInHours: z.number().int().min(1).max(168).default(24),
});

router.post("/enrolment-tokens", requireAdmin, async (req, res) => {
  const parsed = tokenRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }
  const { storeNumber, kioskNumber, kioskName, expiresInHours } = parsed.data;
  try {
    const store = await pool.query(`SELECT id FROM stores WHERE store_number = $1`, [storeNumber]);
    if (store.rows.length === 0) {
      res.status(404).json({ error: `Store ${storeNumber} not found. Add it under Add Store & Kiosk first.` });
      return;
    }
    const kiosk = await pool.query(`SELECT store_id FROM kiosks WHERE kiosk_number = $1`, [kioskNumber]);
    if (kiosk.rows[0] && kiosk.rows[0].store_id !== store.rows[0].id) {
      res.status(409).json({ error: `Kiosk ${kioskNumber} belongs to another store` });
      return;
    }

    const token = newEnrolmentToken();
    const { rows } = await pool.query(
      `INSERT INTO enrolment_tokens (token_hash, store_id, kiosk_number, kiosk_name, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(hours => $6))
       RETURNING expires_at`,
      [sha256(token), store.rows[0].id, kioskNumber, kioskName ?? null, req.user?.id ?? null, expiresInHours],
    );
    // The token itself is returned once and never stored.
    res.status(201).json({ token, storeNumber, kioskNumber, expiresAt: rows[0].expires_at });
  } catch (err) {
    console.error("❌ [Fleet] Token creation failed:", err);
    res.status(500).json({ error: "Failed to create enrolment token" });
  }
});

// ---------- existing inputs: identity mapping (plan §3, test T12) ----------

/** Events from the POS API, log watcher or uploads whose store/kiosk names match no enrolled kiosk. */
router.get("/unmapped-sources", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT external_store, external_kiosk,
              array_agg(DISTINCT source_type) AS source_types,
              COUNT(*)::int AS events,
              MAX(received_at) AS last_seen,
              (array_agg(message ORDER BY received_at DESC))[1] AS latest_message
         FROM source_events
        WHERE mapping = 'unmapped'
        GROUP BY external_store, external_kiosk
        ORDER BY MAX(received_at) DESC
        LIMIT 200`,
    );
    res.json({ unmapped: rows });
  } catch (err) {
    console.error("❌ [Fleet] Unmapped list failed:", err);
    res.status(500).json({ error: "Failed to load unmapped events" });
  }
});

router.get("/source-mappings", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT m.id, m.source_type, m.external_store, m.external_kiosk, m.kiosk_id, m.created_at,
              k.kiosk_number, s.store_number, u.username AS created_by
         FROM source_identity_map m
         LEFT JOIN kiosks k ON k.id = m.kiosk_id
         LEFT JOIN stores s ON s.id = k.store_id
         LEFT JOIN users u ON u.id = m.created_by
        ORDER BY m.created_at DESC`,
    );
    res.json({ mappings: rows });
  } catch (err) {
    console.error("❌ [Fleet] Mapping list failed:", err);
    res.status(500).json({ error: "Failed to load mappings" });
  }
});

const mappingRequest = z
  .object({
    sourceType: z.enum(["any", ...SOURCE_TYPES] as [string, ...string[]]).default("any"),
    externalStore: z.string().max(100).nullable().optional(),
    externalKiosk: z.string().max(100).nullable().optional(),
    kioskId: z.number().int().positive(),
  })
  .refine((v) => (v.externalStore ?? "") !== "" || (v.externalKiosk ?? "") !== "", {
    message: "Give the external store or kiosk name",
  });

router.post("/source-mappings", requireAdmin, async (req, res) => {
  const parsed = mappingRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }
  const { sourceType, externalStore, externalKiosk, kioskId } = parsed.data;
  try {
    const result = await mapSource(sourceType, externalStore || null, externalKiosk || null, kioskId, req.user?.id ?? null);
    res.status(201).json(result);
  } catch (err: any) {
    if (err?.status === 404) {
      res.status(404).json({ error: err.message });
      return;
    }
    console.error("❌ [Fleet] Mapping failed:", err);
    res.status(500).json({ error: "Failed to save mapping" });
  }
});

router.delete("/source-mappings/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid mapping id" });
    return;
  }
  try {
    // Events already attached keep their kiosk; only new events stop matching.
    const r = await pool.query(`DELETE FROM source_identity_map WHERE id = $1`, [id]);
    res.status(r.rowCount ? 200 : 404).json({ deleted: r.rowCount === 1 });
  } catch (err) {
    console.error("❌ [Fleet] Mapping delete failed:", err);
    res.status(500).json({ error: "Failed to delete mapping" });
  }
});

export default router;
