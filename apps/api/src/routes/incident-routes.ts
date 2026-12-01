import { Router, type Request, type Response, type NextFunction } from "express";
import { pool } from "../database/db.js";
import { recoveryForIncident } from "./recovery-routes.js";

/**
 * Kiosk and store incidents (plan §6 phase 2). Mounted at /api/incidents; the API gate has
 * already checked the user login.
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

const LIST_COLUMNS = `
  i.id, i.scope, i.kiosk_id, i.store_id, i.parent_incident_id, i.rule_id, i.type, i.severity, i.status,
  i.source, i.occurred_offline, i.title, i.details, i.event_count, i.opened_at, i.alerted_at,
  i.last_fault_at, i.resolved_at, i.resolution, i.hold_active, i.rca_status,
  s.store_number, k.kiosk_number,
  (SELECT COUNT(*)::int FROM incidents c WHERE c.parent_incident_id = i.id) AS child_count,
  (SELECT COALESCE(jsonb_object_agg(o.channel || ':' || o.notification_type, o.status), '{}'::jsonb)
     FROM notification_outbox o WHERE o.incident_id = i.id) AS notifications`;

router.get("/", async (req, res) => {
  const status = String(req.query.status ?? "active");
  const kioskId = req.query.kiosk_id ? Number(req.query.kiosk_id) : null;
  const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
  const where: string[] = [];
  const params: unknown[] = [];
  if (status === "active") where.push("i.resolved_at IS NULL");
  else if (status === "resolved") where.push("i.resolved_at IS NOT NULL");
  if (kioskId !== null && Number.isInteger(kioskId)) {
    params.push(kioskId);
    where.push(`i.kiosk_id = $${params.length}`);
  }
  params.push(limit);
  try {
    const { rows } = await pool.query(
      `SELECT ${LIST_COLUMNS}
         FROM incidents i
         LEFT JOIN stores s ON s.id = i.store_id
         LEFT JOIN kiosks k ON k.id = i.kiosk_id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY (i.resolved_at IS NULL) DESC, i.opened_at DESC
        LIMIT $${params.length}`,
      params,
    );
    const counts = await pool.query(
      `SELECT severity, COUNT(*)::int AS n FROM incidents
        WHERE resolved_at IS NULL AND parent_incident_id IS NULL GROUP BY severity`,
    );
    res.json({
      incidents: rows,
      active_by_severity: Object.fromEntries(counts.rows.map((r) => [r.severity, r.n])),
    });
  } catch (err) {
    console.error("❌ [Incidents] List failed:", err);
    res.status(500).json({ error: "Failed to load incidents" });
  }
});

router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid incident id" });
    return;
  }
  try {
    const inc = await pool.query(
      `SELECT ${LIST_COLUMNS}, i.rca, i.hold_released_at, u.username AS hold_released_by
         FROM incidents i
         LEFT JOIN stores s ON s.id = i.store_id
         LEFT JOIN kiosks k ON k.id = i.kiosk_id
         LEFT JOIN users u ON u.id = i.hold_released_by
        WHERE i.id = $1`,
      [id],
    );
    if (inc.rows.length === 0) {
      res.status(404).json({ error: "Incident not found" });
      return;
    }
    const [children, timeline, outbox, recovery] = await Promise.all([
      pool.query(
        `SELECT ${LIST_COLUMNS} FROM incidents i
           LEFT JOIN stores s ON s.id = i.store_id LEFT JOIN kiosks k ON k.id = i.kiosk_id
          WHERE i.parent_incident_id = $1 ORDER BY i.opened_at`,
        [id],
      ),
      pool.query(`SELECT at, kind, detail FROM incident_timeline WHERE incident_id = $1 ORDER BY at, id`, [id]),
      pool.query(
        `SELECT channel, notification_type, status, attempts, ambiguous, provider_ref, last_error, delivered_at, created_at
           FROM notification_outbox WHERE incident_id = $1 ORDER BY id`,
        [id],
      ),
      recoveryForIncident(id),
    ]);
    res.json({ incident: inc.rows[0], children: children.rows, timeline: timeline.rows, notifications: outbox.rows, recovery });
  } catch (err) {
    console.error("❌ [Incidents] Detail failed:", err);
    res.status(500).json({ error: "Failed to load incident" });
  }
});

/** An operator can release a store-wide hold before the store incident resolves (plan §3, D4). */
router.post("/:id/release-hold", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid incident id" });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      `UPDATE incidents SET hold_active = FALSE, hold_released_by = $2, hold_released_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND scope = 'store' AND hold_active RETURNING id`,
      [id, req.user?.id ?? null],
    );
    if (r.rowCount !== 1) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "No active hold on this incident" });
      return;
    }
    await client.query(`INSERT INTO incident_timeline (incident_id, kind, detail) VALUES ($1, 'hold_released', $2)`, [
      id,
      { by: req.user?.username ?? req.user?.id },
    ]);
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("❌ [Incidents] Release hold failed:", err);
    res.status(500).json({ error: "Failed to release hold" });
  } finally {
    client.release();
  }
});

export default router;
