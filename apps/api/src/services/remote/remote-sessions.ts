import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { IncomingMessage, Server } from "http";
import type { Duplex } from "stream";
import { WebSocketServer, type WebSocket } from "ws";
import { pool } from "../../database/db.js";
import { addTimeline } from "../incidents/incident-service.js";
import { authenticateDevice } from "../agent-intake.js";
import { cancelRemoteCommand, queueRemoteSession } from "../recovery/recovery-engine.js";
import { redactText } from "../redact.js";
import { useCode } from "./totp.js";

/**
 * Remote desktop to a Windows kiosk, brokered by StackLens (plan §6 phase 4d, D10).
 *
 * A technician asks for a session from an open incident with a fresh authenticator code. A signed
 * `open_remote_session` command makes the agent take the payment lock, confirm payments are idle
 * and call begin; then it opens an outbound tunnel (an HTTP upgrade on /api/agent/remote/:id,
 * authenticated with its device key) to its loopback VNC target. This relay joins that tunnel to
 * the technician's browser viewer (noVNC over a WebSocket on /api/remote-sessions/:id/view, with a
 * one-time viewer token). One viewer, one session per kiosk, a time limit, and every step recorded.
 * When either side closes, the other is closed; the agent then checks the kiosk's health and
 * releases the lock only if it passes.
 */

const ROLES = new Set(["admin", "super_admin", "technician"]);
const PER_KIOSK_PER_HOUR = Math.max(1, Number(process.env.STACKLENS_REMOTE_DESKTOP_PER_HOUR ?? 3) || 3);
const OPEN = ["requested", "connecting", "active", "ending"];
const VIEWER_JOIN_SEC = 120;
const TOKEN_PROTOCOL = "stacklens.token.";

export function remoteMinutes(): number {
  const n = Number(process.env.STACKLENS_REMOTE_DESKTOP_MINUTES ?? 30);
  return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), 1), 120) : 30;
}

export async function remoteState() {
  const env = process.env.STACKLENS_REMOTE_DESKTOP === "on";
  const r = await pool.query(`SELECT enabled FROM feature_switches WHERE name = 'remote_desktop'`);
  const sw = r.rows[0] ? !!r.rows[0].enabled : true;
  return { env_on: env, switch_on: sw, enabled: env && sw, max_minutes: remoteMinutes(), roles: Array.from(ROLES) };
}

export async function setRemoteSwitch(enabled: boolean, userId: number | null) {
  await pool.query(
    `INSERT INTO feature_switches (name, enabled, updated_by, updated_at) VALUES ('remote_desktop', $1, $2, NOW())
     ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [enabled, userId],
  );
  if (!enabled) {
    const open = await pool.query(`SELECT id FROM remote_sessions WHERE status = ANY($1::text[])`, [OPEN]);
    for (const row of open.rows) await endRemoteSession(row.id, userId, "switched_off");
  }
}

export class RemoteError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function requestRemoteSession(user: { id: number; username: string; role: string }, body: { incident_id: number; reason: string; code: string }) {
  const st = await remoteState();
  if (!st.enabled) throw new RemoteError(503, !st.env_on ? "Remote desktop is off (STACKLENS_REMOTE_DESKTOP isn't on)" : "Remote desktop is switched off");
  if (!ROLES.has(user.role)) throw new RemoteError(403, "Only technicians and admins may open a remote desktop session", "role");
  const reason = redactText(String(body.reason ?? "").trim()).slice(0, 300);
  if (reason.length < 5) throw new RemoteError(400, "Say why you need the session (at least 5 characters)");

  const inc = await pool.query(
    `SELECT i.id, i.kiosk_id, i.store_id, i.resolved_at, k.status AS kiosk_status, k.device_uid, k.kiosk_number
       FROM incidents i LEFT JOIN kiosks k ON k.id = i.kiosk_id WHERE i.id = $1`,
    [body.incident_id],
  );
  const i = inc.rows[0];
  if (!i) throw new RemoteError(404, "Incident not found");
  if (i.resolved_at) throw new RemoteError(409, "The incident is resolved", "incident_resolved");
  if (!i.kiosk_id || !i.device_uid) throw new RemoteError(409, "A remote session needs an incident on one kiosk with an agent", "no_kiosk");
  if (!["online", "degraded"].includes(i.kiosk_status)) throw new RemoteError(409, "The kiosk is offline", "kiosk_offline");
  const open = await pool.query(`SELECT id FROM remote_sessions WHERE kiosk_id = $1 AND status = ANY($2::text[])`, [i.kiosk_id, OPEN]);
  if (open.rowCount) throw new RemoteError(409, `Session #${open.rows[0].id} is already open on this kiosk`, "session_open");
  const recent = await pool.query(`SELECT COUNT(*)::int AS n FROM remote_sessions WHERE kiosk_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`, [i.kiosk_id]);
  if (recent.rows[0].n >= PER_KIOSK_PER_HOUR) throw new RemoteError(429, `At most ${PER_KIOSK_PER_HOUR} remote sessions per kiosk per hour`, "rate_limited");

  // The step-up check comes last, so a code isn't used up by a request that fails anyway.
  const why = await useCode(user.id, body.code);
  if (why === "not_enrolled") throw new RemoteError(403, "Set up an authenticator app first", "mfa_not_enrolled");
  if (why === "wrong_code") throw new RemoteError(403, "That authenticator code isn't right", "mfa_wrong_code");
  if (why === "code_already_used") throw new RemoteError(403, "That code was already used; wait for the next one", "mfa_code_used");

  const token = randomBytes(24).toString("base64url");
  const minutes = remoteMinutes();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const s = await client.query(
      `INSERT INTO remote_sessions (kiosk_id, incident_id, store_id, requested_by, reason, protocol, max_minutes, mfa_checked_at, viewer_token_sha256)
       VALUES ($1, $2, $3, $4, $5, 'vnc', $6, NOW(), $7) RETURNING id`,
      [i.kiosk_id, i.id, i.store_id, user.id, reason, minutes, sha(token)],
    );
    const sessionId = s.rows[0].id;
    const x = await queueRemoteSession(client, { sessionId, kioskId: i.kiosk_id, storeId: i.store_id, incidentId: i.id, userId: user.id, minutes, protocol: "vnc" });
    await client.query(`UPDATE remote_sessions SET execution_id = $2 WHERE id = $1`, [sessionId, x]);
    await addTimeline(client, i.id, "remote_session_requested", { session_id: sessionId, by: user.username, reason, max_minutes: minutes });
    await client.query("COMMIT");
    console.log(`🖥️  [Remote] Session ${sessionId} requested by ${user.username} for kiosk ${i.kiosk_number} (incident ${i.id})`);
    return { session_id: sessionId as number, viewer_token: token, max_minutes: minutes };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Ends a session. Before the agent has the command, the command is cancelled; after that the
 * tunnel is closed and the agent finishes (health check, lock release) and reports.
 */
export async function endRemoteSession(id: number, userId: number | null, reason: string) {
  const r = await pool.query(`SELECT id, status, execution_id, incident_id FROM remote_sessions WHERE id = $1`, [id]);
  const s = r.rows[0];
  if (!s || !OPEN.includes(s.status)) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cancelled = s.status === "requested" && s.execution_id ? await cancelRemoteCommand(client, s.execution_id) : false;
    await client.query(
      `UPDATE remote_sessions SET status = $2, end_reason = COALESCE(end_reason, $3), ended_by = COALESCE(ended_by, $4),
              ended_at = CASE WHEN $2 = 'ended' THEN NOW() ELSE ended_at END
        WHERE id = $1 AND status = ANY($5::text[])`,
      [id, cancelled ? "ended" : "ending", reason, userId, OPEN],
    );
    if (cancelled && s.incident_id) await addTimeline(client, s.incident_id, "remote_session_ended", { session_id: id, status: "ended", reason });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  closeLive(id, reason);
}

export async function sessionView(id: number) {
  const r = await pool.query(
    `SELECT s.id, s.kiosk_id, s.incident_id, s.reason, s.protocol, s.max_minutes, s.status, s.created_at, s.begin_at, s.agent_connected_at,
            s.viewer_connected_at, s.ends_at, s.ended_at, s.end_reason, s.bytes_to_viewer, s.bytes_from_viewer, s.mfa_checked_at,
            s.result->'lock' AS lock, s.result->'payment_check' AS payment_check, s.result->'validation' AS validation,
            u.username AS requested_by, e.username AS ended_by, k.kiosk_number
       FROM remote_sessions s LEFT JOIN users u ON u.id = s.requested_by LEFT JOIN users e ON e.id = s.ended_by
       JOIN kiosks k ON k.id = s.kiosk_id WHERE s.id = $1`,
    [id],
  );
  return r.rows[0] ?? null;
}

export async function sessionsFor(where: { incidentId?: number; kioskId?: number }) {
  const r = await pool.query(
    `SELECT s.id, s.status, s.reason, s.created_at, s.ended_at, s.end_reason, s.max_minutes, u.username AS requested_by
       FROM remote_sessions s LEFT JOIN users u ON u.id = s.requested_by
      WHERE ($1::int IS NULL OR s.incident_id = $1) AND ($2::int IS NULL OR s.kiosk_id = $2)
      ORDER BY s.id DESC LIMIT 10`,
    [where.incidentId ?? null, where.kioskId ?? null],
  );
  return r.rows;
}

// ---------- the relay ----------

interface Live {
  agent?: Duplex;
  viewer?: WebSocket;
  toViewer: Buffer[];
  toAgent: Buffer[];
  bytesToViewer: number;
  bytesFromViewer: number;
  timers: NodeJS.Timeout[];
  closed: boolean;
}

const live = new Map<number, Live>();

function entry(id: number): Live {
  let e = live.get(id);
  if (!e) {
    e = { toViewer: [], toAgent: [], bytesToViewer: 0, bytesFromViewer: 0, timers: [], closed: false };
    live.set(id, e);
  }
  return e;
}

async function flushBytes(id: number, e: Live) {
  await pool.query(`UPDATE remote_sessions SET bytes_to_viewer = $2, bytes_from_viewer = $3 WHERE id = $1`, [id, e.bytesToViewer, e.bytesFromViewer]).catch(() => {});
}

function closeLive(id: number, reason: string) {
  const e = live.get(id);
  if (!e || e.closed) return;
  e.closed = true;
  e.timers.forEach((t) => clearTimeout(t));
  try {
    e.agent?.end();
    e.agent?.destroy();
  } catch {
    /* already gone */
  }
  try {
    e.viewer?.close(1000, reason.slice(0, 100));
  } catch {
    /* already gone */
  }
  live.delete(id);
  void flushBytes(id, e);
}

/** Either side went away (or a limit passed): mark the session ending and close both sides. */
async function finish(id: number, reason: string) {
  const e = live.get(id);
  if (e) await flushBytes(id, e);
  await endRemoteSession(id, null, reason).catch((err) => console.error(`❌ [Remote] Ending session ${id} failed:`, err));
  closeLive(id, reason);
}

function refuse(socket: Duplex, code: number, text: string) {
  try {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } finally {
    socket.destroy();
  }
}

async function agentUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, id: number) {
  if (String(req.headers.upgrade ?? "").toLowerCase() !== "stacklens-tunnel") return refuse(socket, 400, "Bad Request");
  const dev = await authenticateDevice(req.headers.authorization);
  if (!dev) return refuse(socket, 401, "Unauthorized");
  const r = await pool.query(
    `UPDATE remote_sessions SET status = 'active', agent_connected_at = NOW()
      WHERE id = $1 AND kiosk_id = $2 AND status = 'connecting' AND agent_connected_at IS NULL AND ends_at > NOW()
      RETURNING incident_id, ends_at, result`,
    [id, dev.kioskId],
  );
  if (!r.rows[0]) {
    console.warn(`⚠️ [Remote] Tunnel for session ${id} refused (kiosk ${dev.kioskId}: not its session, or not waiting for a tunnel)`);
    return refuse(socket, 409, "Conflict");
  }
  const row = r.rows[0];
  const step = await pool.query(
    `SELECT st.payment_check, st.lock_request_id FROM remote_sessions s JOIN recovery_steps st ON st.execution_id = s.execution_id WHERE s.id = $1`,
    [id],
  );
  if (row.incident_id) {
    const c = await pool.connect();
    try {
      await addTimeline(c, row.incident_id, "remote_session_started", {
        session_id: id, payment: step.rows[0]?.payment_check?.state ?? null, lock_request_id: step.rows[0]?.lock_request_id ?? null,
      });
    } finally {
      c.release();
    }
  }
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: stacklens-tunnel\r\nConnection: Upgrade\r\n\r\n");
  const e = entry(id);
  e.agent = socket;
  (socket as any).setNoDelay?.(true);
  const fromAgent = (d: Buffer) => {
    e.bytesToViewer += d.length;
    if (e.viewer && e.viewer.readyState === 1) e.viewer.send(d, { binary: true });
    else e.toViewer.push(d);
  };
  if (head?.length) fromAgent(head);
  socket.on("data", fromAgent);
  socket.on("close", () => void finish(id, "kiosk_closed_tunnel"));
  socket.on("error", () => void finish(id, "kiosk_closed_tunnel"));
  for (const b of e.toAgent.splice(0)) socket.write(b);
  const ms = Math.max(new Date(row.ends_at).getTime() - Date.now(), 1000);
  e.timers.push(setTimeout(() => void finish(id, "time_limit"), ms));
  e.timers.push(setTimeout(() => { if (!e.viewer) void finish(id, "viewer_never_joined"); }, VIEWER_JOIN_SEC * 1000));
  console.log(`🖥️  [Remote] Session ${id}: kiosk tunnel open`);
}

function viewerToken(req: IncomingMessage): string | null {
  const list = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
  const t = list.find((p) => p.startsWith(TOKEN_PROTOCOL));
  return t ? t.slice(TOKEN_PROTOCOL.length) : null;
}

async function viewerUpgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer, id: number) {
  const token = viewerToken(req);
  if (!token) return refuse(socket, 401, "Unauthorized");
  const row = (await pool.query(`SELECT viewer_token_sha256, status, viewer_token_used_at FROM remote_sessions WHERE id = $1`, [id])).rows[0];
  const a = Buffer.from(row?.viewer_token_sha256 ?? "", "hex");
  const b = Buffer.from(sha(token), "hex");
  if (!row || a.length !== b.length || !timingSafeEqual(a, b)) return refuse(socket, 403, "Forbidden");
  // Single use: one viewer per session, and a token seen once can't join again.
  const claim = await pool.query(
    `UPDATE remote_sessions SET viewer_token_used_at = NOW(), viewer_connected_at = NOW()
      WHERE id = $1 AND viewer_token_used_at IS NULL AND status IN ('requested', 'connecting', 'active') RETURNING id`,
    [id],
  );
  if (!claim.rowCount) return refuse(socket, 409, "Conflict");
  wss.handleUpgrade(req, socket, head, (ws) => {
    const e = entry(id);
    e.viewer = ws;
    for (const d of e.toViewer.splice(0)) ws.send(d, { binary: true });
    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
      e.bytesFromViewer += buf.length;
      if (e.agent && !e.agent.destroyed) e.agent.write(buf);
      else e.toAgent.push(buf);
    });
    ws.on("close", () => void finish(id, "viewer_closed"));
    ws.on("error", () => void finish(id, "viewer_closed"));
    console.log(`🖥️  [Remote] Session ${id}: viewer joined`);
  });
}

let attached = false;

/** Adds the two upgrade paths to the HTTP server, and a sweep that closes ended sessions. */
export function attachRemoteRelay(server: Server) {
  if (attached) return;
  attached = true;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 8 * 1024 * 1024,
    handleProtocols: (protocols) => (protocols.has("binary") ? "binary" : false),
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "").split("?")[0];
    let m = path.match(/^\/api\/agent\/remote\/(\d+)$/);
    if (m) {
      agentUpgrade(req, socket, head, Number(m[1])).catch((err) => {
        console.error("❌ [Remote] Agent tunnel failed:", err);
        refuse(socket, 500, "Internal Server Error");
      });
      return;
    }
    m = path.match(/^\/api\/remote-sessions\/(\d+)\/view$/);
    if (m) {
      viewerUpgrade(wss, req, socket, head, Number(m[1])).catch((err) => {
        console.error("❌ [Remote] Viewer failed:", err);
        refuse(socket, 500, "Internal Server Error");
      });
    }
    // Anything else (for example the dev server's hot reload) is left to its own handler.
  });

  setInterval(async () => {
    try {
      // Sessions that ended without the relay (refused by the kiosk, failed, ended elsewhere): close the viewer.
      for (const [id, e] of Array.from(live.entries())) {
        const r = await pool.query(`SELECT status, end_reason FROM remote_sessions WHERE id = $1`, [id]);
        const st = r.rows[0]?.status;
        if (!st || ["ended", "refused", "failed"].includes(st)) closeLive(id, r.rows[0]?.end_reason ?? "ended");
        else await flushBytes(id, e);
      }
      // A switch turned off by an env change, or a session left open across a restart.
      const st = await remoteState();
      const stale = await pool.query(
        `SELECT id FROM remote_sessions WHERE status = ANY($1::text[])
            AND (NOT $2 OR (status = 'active' AND NOT (id = ANY($3::int[]))) OR ends_at < NOW() - INTERVAL '1 minute')`,
        [OPEN, st.enabled, Array.from(live.keys())],
      );
      for (const row of stale.rows) await finish(row.id, st.enabled ? "relay_lost_session" : "switched_off");
    } catch (err) {
      console.error("❌ [Remote] Sweep failed:", err);
    }
  }, 2000);
  console.log("🖥️  [Remote] Remote desktop relay ready" + (process.env.STACKLENS_REMOTE_DESKTOP === "on" ? "" : " (remote desktop is off)"));
}
