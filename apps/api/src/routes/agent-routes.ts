import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { pool } from "../database/db.js";
import {
  authenticateDevice,
  confirmDeviceKey,
  enrolDevice,
  enrolRequest,
  EnrolmentError,
  eventsRequest,
  heartbeatRequest,
  ingest,
  rotateDeviceKey,
  telemetryRequest,
  type IntakeKind,
} from "../services/agent-intake.js";
import { beginCommand, claimCommand, deliverCommands } from "../services/recovery/recovery-engine.js";
import { commandKeyHandovers, commandPublicKey } from "../services/recovery/signing.js";

/**
 * Edge agent API (plan §3). Mounted at /api/agent. The user login gate lets these routes through;
 * enrolment needs a one-time enrolment token, everything else needs the device key.
 */
const router = Router();

declare module "express-serve-static-core" {
  interface Request {
    device?: { kioskId: number; credentialId: number };
  }
}

async function requireDevice(req: Request, res: Response, next: NextFunction) {
  try {
    const device = await authenticateDevice(req.headers.authorization);
    if (!device) {
      res.status(401).json({ error: "Device authentication required" });
      return;
    }
    req.device = device;
    next();
  } catch (err) {
    console.error("❌ [Agent] Device authentication failed:", err);
    res.status(500).json({ error: "Device authentication failed" });
  }
}

// ---------- rate limits (plan §6 phase 4, hardening) ----------

/**
 * Fixed-window limits per kiosk (or per IP for enrolment), well above what a healthy agent sends:
 * a heartbeat, a sample and a few events every 15 s, a backlog in batches, one long-poll at a time.
 * A limited agent keeps its items and tries again later, so nothing is lost.
 */
const LIMITS = {
  intake: { max: 240, windowMs: 60_000 },
  commands: { max: 120, windowMs: 60_000 },
  config: { max: 60, windowMs: 60_000 },
  rotate: { max: 10, windowMs: 3_600_000 },
  enroll: { max: 20, windowMs: 60_000 },
} as const;
type LimitName = keyof typeof LIMITS;
const windows = new Map<string, { count: number; reset: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, w] of Array.from(windows.entries())) if (w.reset <= now) windows.delete(k);
}, 60_000).unref();

function limit(name: LimitName) {
  return (req: Request, res: Response, next: NextFunction) => {
    const who = req.device ? `k${req.device.kioskId}` : `ip${req.ip}`;
    const key = `${name}:${who}`;
    const now = Date.now();
    let w = windows.get(key);
    if (!w || w.reset <= now) {
      w = { count: 0, reset: now + LIMITS[name].windowMs };
      windows.set(key, w);
    }
    if (++w.count > LIMITS[name].max) {
      res.setHeader("Retry-After", String(Math.ceil((w.reset - now) / 1000)));
      res.status(429).json({ error: "Too many requests" });
      return;
    }
    next();
  };
}

router.post("/enroll", limit("enroll"), async (req, res) => {
  const parsed = enrolRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid enrolment request", details: parsed.error.flatten() });
    return;
  }
  try {
    const result = await enrolDevice(parsed.data);
    console.log(`🔐 [Agent] Kiosk ${result.kiosk_number} enrolled (store ${result.store_number})`);
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof EnrolmentError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("❌ [Agent] Enrolment failed:", err);
    res.status(500).json({ error: "Enrolment failed" });
  }
});

router.get("/config", requireDevice, limit("config"), async (req, res) => {
  try {
    // The agent says which command key it has pinned, so the UI can show who hasn't switched yet.
    const fp = typeof req.query.command_key === "string" ? req.query.command_key.slice(0, 32) : null;
    if (fp) {
      await pool.query(`UPDATE kiosks SET command_key_fp = $2, command_key_seen_at = NOW() WHERE id = $1`, [req.device!.kioskId, fp]);
    }
    const { rows } = await pool.query(
      `SELECT k.kiosk_number, s.store_number, mp.name AS profile, mp.interval_sec, mp.thresholds, k.rotate_key_requested,
              mp.watched_processes, mp.printers, mp.app_health_url, mp.app_log_path
         FROM kiosks k
         JOIN stores s ON s.id = k.store_id
         LEFT JOIN monitoring_profiles mp ON mp.id = k.monitoring_profile_id
        WHERE k.id = $1`,
      [req.device!.kioskId],
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: "Kiosk not found" });
      return;
    }
    res.json({
      kiosk_number: row.kiosk_number,
      store_number: row.store_number,
      profile: row.profile ?? "default",
      interval_sec: row.interval_sec ?? 15,
      thresholds: row.thresholds ?? {},
      watched_processes: row.watched_processes ?? [],
      printers: row.printers ?? [],
      app_health_url: row.app_health_url,
      app_log_path: row.app_log_path,
      // For agents enrolled before command signing existed; new agents pin it at enrolment.
      command_public_key: commandPublicKey(),
      // Signed by the previous key each time; an agent follows the chain from the key it pinned.
      command_key_handovers: commandKeyHandovers(),
      rotate_device_key: !!row.rotate_key_requested,
      device_key_max_age_days: DEVICE_KEY_MAX_AGE_DAYS,
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    console.error("❌ [Agent] Config lookup failed:", err);
    res.status(500).json({ error: "Config lookup failed" });
  }
});

/** Agents rotate their device key after this many days (and whenever an admin asks). */
const DEVICE_KEY_MAX_AGE_DAYS = Math.max(Number(process.env.STACKLENS_DEVICE_KEY_MAX_AGE_DAYS ?? 90) || 90, 1);

/** Device key rotation, step 1: a provisional new key. The current key keeps working until step 2. */
router.post("/rotate-key", requireDevice, limit("rotate"), async (req, res) => {
  try {
    res.status(201).json(await rotateDeviceKey(req.device!.kioskId));
  } catch (err) {
    if (err instanceof EnrolmentError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("❌ [Agent] Key rotation failed:", err);
    res.status(500).json({ error: "Key rotation failed" });
  }
});

/** Step 2, sent with the new key once the agent has saved it: every other key of the kiosk stops working. */
router.post("/rotate-key/confirm", requireDevice, limit("rotate"), async (req, res) => {
  try {
    const ok = await confirmDeviceKey(req.device!.kioskId, req.device!.credentialId);
    if (!ok) {
      res.status(409).json({ error: "This key is already confirmed" });
      return;
    }
    console.log(`🔑 [Agent] Kiosk ${req.device!.kioskId} rotated its device key`);
    res.json({ ok: true });
  } catch (err) {
    console.error("❌ [Agent] Key confirmation failed:", err);
    res.status(500).json({ error: "Key confirmation failed" });
  }
});

function intakeHandler(kind: IntakeKind, schema: z.ZodTypeAny) {
  return async (req: Request, res: Response) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
      return;
    }
    try {
      // Acknowledge only after the transaction has committed.
      const result = await ingest(kind, req.device!.kioskId, parsed.data, req.get("x-agent-version") ?? undefined);
      res.json(result);
    } catch (err) {
      console.error(`❌ [Agent] ${kind} intake failed:`, err);
      res.status(500).json({ error: "Failed to save items; resend them" });
    }
  };
}

// ---------- command channel (plan §3): the agent pulls, the server never pushes ----------

const MAX_WAIT_SEC = 30;

/** Long-poll: answers as soon as a command is ready, or with an empty list after `wait` seconds. */
router.get("/commands", requireDevice, limit("commands"), async (req, res) => {
  const wait = Math.min(Math.max(Number(req.query.wait ?? 25) || 0, 0), MAX_WAIT_SEC);
  const until = Date.now() + wait * 1000;
  let closed = false;
  req.on("close", () => (closed = true));
  try {
    for (;;) {
      const commands = await deliverCommands(req.device!.kioskId);
      if (commands.length > 0 || Date.now() >= until || closed) {
        if (!closed) res.json({ commands, command_key_handovers: commandKeyHandovers(), server_time: new Date().toISOString() });
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (err) {
    console.error("❌ [Agent] Command poll failed:", err);
    if (!closed) res.status(500).json({ error: "Command poll failed" });
  }
});

const idParam = (req: Request) => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

router.post("/commands/:id/claim", requireDevice, limit("commands"), async (req, res) => {
  const id = idParam(req);
  if (!id) {
    res.status(400).json({ error: "Invalid command id" });
    return;
  }
  try {
    res.json(await claimCommand(req.device!.kioskId, id));
  } catch (err) {
    console.error("❌ [Agent] Claim failed:", err);
    res.status(500).json({ error: "Claim failed" });
  }
});

const beginRequest = z.object({
  precheck: z.record(z.unknown()).nullable().optional(),
  lock: z
    .object({ request_id: z.string().max(100).optional(), state: z.string().max(20).optional(), acquired_at: z.string().datetime({ offset: true }).optional() })
    .nullable()
    .optional(),
  payment_check: z.record(z.unknown()).nullable().optional(),
});

/** The last check before the agent acts. Any error is a no-go on the agent's side. */
router.post("/commands/:id/begin", requireDevice, limit("commands"), async (req, res) => {
  const id = idParam(req);
  const parsed = beginRequest.safeParse(req.body ?? {});
  if (!id || !parsed.success) {
    res.status(400).json({ go: false, reason: "invalid_request" });
    return;
  }
  try {
    res.json(await beginCommand(req.device!.kioskId, id, parsed.data));
  } catch (err) {
    console.error("❌ [Agent] Begin failed:", err);
    res.status(500).json({ go: false, reason: "server_error" });
  }
});

router.post("/heartbeat", requireDevice, limit("intake"), intakeHandler("heartbeat", heartbeatRequest));
router.post("/telemetry", requireDevice, limit("intake"), intakeHandler("telemetry", telemetryRequest));
router.post("/events", requireDevice, limit("intake"), intakeHandler("event", eventsRequest));

export default router;
