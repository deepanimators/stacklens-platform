#!/usr/bin/env node
/**
 * Mock payment service for the kiosk self-healing POC (plan §7, decision D8).
 *
 * Stands in for the payment terminal or payment backend. It runs as its own process, separate from
 * the kiosk app, and keeps transactions and maintenance locks on disk, so they survive a kiosk app
 * crash and a restart of this service. It never holds card or customer data: only transaction ids,
 * amounts and timestamps.
 *
 *   node services/mock-payment/server.mjs            # 127.0.0.1:4010
 *
 * Environment: MOCK_PAYMENT_HOST, MOCK_PAYMENT_PORT, MOCK_PAYMENT_DATA (state folder),
 * MOCK_PAYMENT_TOKEN (optional bearer token for every route).
 *
 * The /v1 routes are the adapter interface the edge agent uses (payment state, lock, read-back,
 * release); the kiosk app uses the payment routes. /_admin holds the fault switches and is never
 * affected by them. GET / is a status page (status.html): locks, open payments, recent
 * transactions and the fault switches, refreshed every second.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = process.env.MOCK_PAYMENT_HOST || "127.0.0.1";
const PORT = Number(process.env.MOCK_PAYMENT_PORT || 4010);
const TOKEN = process.env.MOCK_PAYMENT_TOKEN || "";
const DATA_DIR = resolve(process.env.MOCK_PAYMENT_DATA || join(dirname(fileURLToPath(import.meta.url)), "data"));
const STATE_FILE = join(DATA_DIR, "state.json");
const STATUS_PAGE = join(dirname(fileURLToPath(import.meta.url)), "status.html");

// ---------- durable state ----------

/** @type {{ transactions: Record<string, any>, locks: Record<string, any> }} */
let state = { transactions: {}, locks: {} };

function loadState() {
  try {
    state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    state.transactions ??= {};
    state.locks ??= {};
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

/** Written and flushed to disk before any reply, so an acknowledged change is never lost. */
function saveState() {
  mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(state, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, STATE_FILE);
}

/** Transactions with a timeout that has passed are closed as timed_out, like a terminal would. */
function expireTransactions() {
  const now = Date.now();
  let changed = false;
  for (const t of Object.values(state.transactions)) {
    if (t.status === "open" && t.timeout_at && Date.parse(t.timeout_at) <= now) {
      t.status = "timed_out";
      t.ended_at = new Date().toISOString();
      changed = true;
    }
  }
  if (changed) saveState();
}

// ---------- fault switches (memory only; a restart clears them) ----------

const NO_FAULTS = { unreachable: false, slow_ms: 0, drop_lock_response: false, readback_unavailable: false };
let faults = { ...NO_FAULTS };

// ---------- helpers ----------

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64 * 1024) throw Object.assign(new Error("body too large"), { status: 413 });
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400 });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const openFor = (kiosk) => Object.values(state.transactions).filter((t) => t.kiosk === kiosk && t.status === "open");
const lockView = (kiosk) => {
  const l = state.locks[kiosk];
  return l ? { held: true, owner_tag: l.owner_tag, acquired_at: l.acquired_at, request_id: l.request_id } : { held: false };
};
const KIOSK = /^[A-Za-z0-9._:-]{1,64}$/;

// ---------- routes ----------

async function handle(req, res) {
  const url = new URL(req.url, "http://mock");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const parts = path.split("/").filter(Boolean);

  // The status page itself holds no data; it reads /_admin/state, which needs the token if one is set.
  if (req.method === "GET" && path === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(readFileSync(STATUS_PAGE, "utf8"));
  }

  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { error: "unauthorized" });

  if (path === "/health") return send(res, 200, { ok: true });

  // Admin routes ignore the fault switches, so a test can always turn them off.
  if (parts[0] === "_admin") {
    if (req.method === "GET" && parts[1] === "state") return send(res, 200, { ...state, faults });
    if (req.method === "POST" && parts[1] === "faults") {
      const body = await readJson(req);
      for (const key of Object.keys(NO_FAULTS)) if (key in body) faults[key] = key === "slow_ms" ? Math.max(0, Number(body[key]) || 0) : Boolean(body[key]);
      console.log(`[mock-payment] faults: ${JSON.stringify(faults)}`);
      return send(res, 200, { faults });
    }
    if (req.method === "POST" && parts[1] === "reset") {
      faults = { ...NO_FAULTS };
      if (url.searchParams.get("state") === "1") {
        state = { transactions: {}, locks: {} };
        saveState();
      }
      return send(res, 200, { faults, state_cleared: url.searchParams.get("state") === "1" });
    }
    return send(res, 404, { error: "not found" });
  }

  if (parts[0] !== "v1") return send(res, 404, { error: "not found" });

  if (faults.unreachable) {
    req.socket.destroy();
    return;
  }
  if (faults.slow_ms) await sleep(faults.slow_ms);
  expireTransactions();

  // /v1/kiosks/:kiosk/...
  if (parts[1] === "kiosks" && parts[2]) {
    const kiosk = decodeURIComponent(parts[2]);
    if (!KIOSK.test(kiosk)) return send(res, 400, { error: "invalid kiosk reference" });
    const what = parts[3];

    if (what === "payment-state" && req.method === "GET") {
      const open = openFor(kiosk);
      return send(res, 200, {
        kiosk,
        state: open.length ? "in_progress" : "idle",
        open_transactions: open.map((t) => ({ id: t.id, started_at: t.started_at, amount_cents: t.amount_cents })),
        read_at: new Date().toISOString(),
      });
    }

    if (what === "payments" && req.method === "POST") {
      const body = await readJson(req);
      const lock = state.locks[kiosk];
      if (lock) return send(res, 423, { error: "kiosk_locked", message: "Kiosk is temporarily unavailable", owner_tag: lock.owner_tag });
      const amount = Math.round(Number(body.amount_cents));
      if (!Number.isFinite(amount) || amount <= 0) return send(res, 400, { error: "amount_cents must be a positive integer" });
      const t = {
        id: randomUUID(),
        kiosk,
        amount_cents: amount,
        status: "open",
        started_at: new Date().toISOString(),
        timeout_at: body.timeout_ms ? new Date(Date.now() + Number(body.timeout_ms)).toISOString() : null,
        ended_at: null,
      };
      state.transactions[t.id] = t;
      saveState();
      return send(res, 201, { transaction: t });
    }

    if (what === "lock") {
      if (req.method === "PUT") {
        const body = await readJson(req);
        const ownerTag = String(body.owner_tag || "");
        if (!ownerTag) return send(res, 400, { error: "owner_tag is required" });
        const current = state.locks[kiosk];
        if (current && current.owner_tag !== ownerTag) {
          return send(res, 409, { error: "held_by_other", owner_tag: current.owner_tag, acquired_at: current.acquired_at });
        }
        // Idempotent for the same owner tag: a retry after a lost reply gets the same lock back.
        if (!current) {
          state.locks[kiosk] = { owner_tag: ownerTag, request_id: body.request_id ?? null, acquired_at: new Date().toISOString() };
          saveState();
        }
        if (faults.drop_lock_response) {
          console.log(`[mock-payment] lock for ${kiosk} applied; dropping the response (fault switch)`);
          req.socket.destroy();
          return;
        }
        return send(res, 200, lockView(kiosk));
      }
      if (req.method === "GET") {
        if (faults.readback_unavailable) return send(res, 503, { error: "lock read-back unavailable (fault switch)" });
        return send(res, 200, lockView(kiosk));
      }
      if (req.method === "DELETE") {
        const ownerTag = url.searchParams.get("owner_tag") || "";
        const current = state.locks[kiosk];
        if (!current) return send(res, 200, { released: false, held: false });
        // A lock set by someone else (for example store staff) is never released by another owner.
        if (current.owner_tag !== ownerTag) return send(res, 409, { error: "held_by_other", owner_tag: current.owner_tag });
        delete state.locks[kiosk];
        saveState();
        return send(res, 200, { released: true, held: false });
      }
    }
    return send(res, 404, { error: "not found" });
  }

  // /v1/payments/:id/complete|abort
  if (parts[1] === "payments" && parts[2] && req.method === "POST" && (parts[3] === "complete" || parts[3] === "abort")) {
    const t = state.transactions[parts[2]];
    if (!t) return send(res, 404, { error: "unknown transaction" });
    if (t.status !== "open") return send(res, 409, { error: `transaction is ${t.status}`, transaction: t });
    t.status = parts[3] === "complete" ? "completed" : "aborted";
    t.ended_at = new Date().toISOString();
    saveState();
    return send(res, 200, { transaction: t });
  }
  if (parts[1] === "payments" && parts[2] && req.method === "GET") {
    const t = state.transactions[parts[2]];
    return t ? send(res, 200, { transaction: t }) : send(res, 404, { error: "unknown transaction" });
  }

  return send(res, 404, { error: "not found" });
}

loadState();
const server = createServer((req, res) => {
  const started = Date.now();
  handle(req, res)
    .catch((err) => {
      if (!res.headersSent && !req.socket.destroyed) send(res, err.status || 500, { error: err.message || "internal error" });
    })
    .finally(() => {
      // The status page polls every second; don't fill the log with it.
      if (!["/health", "/", "/_admin/state"].includes(req.url)) console.log(`[mock-payment] ${req.method} ${req.url} → ${res.statusCode}${req.socket.destroyed && !res.writableEnded ? " (dropped)" : ""} ${Date.now() - started}ms`);
    });
});
server.listen(PORT, HOST, () => {
  const open = Object.values(state.transactions).filter((t) => t.status === "open").length;
  console.log(`[mock-payment] listening on http://${HOST}:${PORT} · state ${STATE_FILE} · ${open} open transaction(s), ${Object.keys(state.locks).length} lock(s)`);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
