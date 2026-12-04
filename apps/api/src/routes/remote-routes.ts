import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { mfaStatus, startEnrolment, useCode } from "../services/remote/totp.js";
import {
  RemoteError, endRemoteSession, remoteState, requestRemoteSession, sessionView, sessionsFor, setRemoteSwitch,
} from "../services/remote/remote-sessions.js";
import { pool } from "../database/db.js";

/**
 * Remote desktop sessions (plan §6 phase 4d, D10). Mounted at /api/remote-sessions behind the
 * login gate. The viewer's WebSocket is handled by the relay (services/remote/remote-sessions.ts).
 */
const router = Router();

const isAdmin = (req: Request) => req.user?.role === "admin" || req.user?.role === "super_admin";

function fail(res: Response, err: unknown, what: string) {
  if (err instanceof RemoteError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`❌ [Remote] ${what} failed:`, err);
  res.status(500).json({ error: `${what} failed` });
}

router.get("/state", async (req, res) => {
  try {
    const st = await remoteState();
    res.json({ ...st, mfa: await mfaStatus(req.user!.id), may_connect: st.roles.includes(req.user!.role) });
  } catch (err) {
    fail(res, err, "Remote desktop state");
  }
});

/** The kill switch (admins): off ends open sessions and refuses new ones. */
router.put("/switch", async (req, res) => {
  if (!isAdmin(req)) {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  const p = z.object({ enabled: z.boolean() }).strict().safeParse(req.body ?? {});
  if (!p.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  try {
    await setRemoteSwitch(p.data.enabled, req.user!.id);
    console.log(`🖥️  [Remote] Switched ${p.data.enabled ? "on" : "off"} by ${req.user!.username}`);
    res.json(await remoteState());
  } catch (err) {
    fail(res, err, "Remote desktop switch");
  }
});

/** Authenticator enrolment: a new secret, confirmed by the first good code. */
router.post("/mfa/enroll", async (req, res) => {
  try {
    const r = await startEnrolment(req.user!.id, req.user!.username);
    if (!r) {
      res.status(409).json({ error: "An authenticator is already set up for you" });
      return;
    }
    res.json(r);
  } catch (err) {
    fail(res, err, "Authenticator enrolment");
  }
});

router.post("/mfa/confirm", async (req, res) => {
  const p = z.object({ code: z.string().max(10) }).strict().safeParse(req.body ?? {});
  if (!p.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  try {
    const why = await useCode(req.user!.id, p.data.code, { confirming: true });
    if (why) {
      res.status(400).json({ error: why === "wrong_code" ? "That code isn't right" : why === "code_already_used" ? "Wait for the next code" : "Start the setup first", code: why });
      return;
    }
    res.json({ enrolled: true });
  } catch (err) {
    fail(res, err, "Authenticator confirmation");
  }
});

const requestBody = z.object({ incident_id: z.number().int().positive(), reason: z.string().max(500), code: z.string().max(10) }).strict();

router.post("/", async (req, res) => {
  const p = requestBody.safeParse(req.body ?? {});
  if (!p.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  try {
    const r = await requestRemoteSession(req.user!, p.data as { incident_id: number; reason: string; code: string });
    res.status(201).json(r);
  } catch (err) {
    fail(res, err, "Remote session request");
  }
});

router.get("/", async (req, res) => {
  try {
    const incidentId = req.query.incident_id ? Number(req.query.incident_id) : undefined;
    const kioskId = req.query.kiosk_id ? Number(req.query.kiosk_id) : undefined;
    res.json({ sessions: await sessionsFor({ incidentId, kioskId }) });
  } catch (err) {
    fail(res, err, "Remote sessions");
  }
});

router.get("/:id", async (req, res) => {
  try {
    const s = await sessionView(Number(req.params.id));
    if (!s) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    res.json(s);
  } catch (err) {
    fail(res, err, "Remote session");
  }
});

/** End: the technician who asked for it, or an admin. */
router.post("/:id/end", async (req, res) => {
  const id = Number(req.params.id);
  try {
    const r = await pool.query(`SELECT requested_by FROM remote_sessions WHERE id = $1`, [id]);
    if (!r.rows[0]) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (r.rows[0].requested_by !== req.user!.id && !isAdmin(req)) {
      res.status(403).json({ error: "Only the technician who opened it, or an admin, can end it" });
      return;
    }
    await endRemoteSession(id, req.user!.id, r.rows[0].requested_by === req.user!.id ? "ended_by_technician" : "ended_by_admin");
    res.json(await sessionView(id));
  } catch (err) {
    fail(res, err, "Ending the session");
  }
});

export default router;
