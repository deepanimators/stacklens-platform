#!/usr/bin/env node
/**
 * Reference kiosk app for the kiosk self-healing POC (plan §7).
 *
 * The original demo POS app's source is lost, so this small app replaces it and keeps its
 * interface, so StackLens's existing POS hooks keep working:
 *   - listens on port 4002 with GET /api/scenarios and POST /api/simulate-error/:id;
 *   - writes its log to data/pos-application.log (watched by StackLens's log watcher and the agent);
 *   - posts events to StackLens /api/info, /api/error, /api/checkout and /api/demo-events,
 *     with the ingest key.
 * It adds what the POC needs:
 *   - GET /health with readiness, the app's own transaction_state (extra evidence only), its
 *     screen_state and version;
 *   - payments through the mock payment service (a separate process, decision D8);
 *   - a print action, and debug switches to inject faults (crash, hang, memory leak, CPU load,
 *     a payment held open, not-ready).
 *
 *   node services/reference-kiosk/server.mjs
 *
 * No dependencies; Node 18 or later.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { SCENARIOS } from "./scenarios.mjs";

// KIOSK_APP_VERSION lets a test rig run kiosks on different versions (plan §6 phase 4).
const VERSION = process.env.KIOSK_APP_VERSION || "1.0.0";
const HERE = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const CFG = {
  host: env.KIOSK_HOST || "127.0.0.1",
  port: Number(env.KIOSK_PORT || env.PORT || 4002),
  store: env.STORE_NUMBER || "STORE-1",
  kiosk: env.KIOSK_NUMBER || "KIOSK-1",
  stacklensUrl: (env.STACKLENS_URL || "http://127.0.0.1:4001").replace(/\/+$/, ""),
  ingestKey: env.STACKLENS_INGEST_KEY || "",
  paymentUrl: (env.PAYMENT_URL || "http://127.0.0.1:4010").replace(/\/+$/, ""),
  paymentToken: env.PAYMENT_TOKEN || "",
  logFile: resolve(env.LOG_FILE || "data/pos-application.log"),
  printer: env.PRINTER || "",
  debug: env.DEBUG_SWITCHES !== "0",
};
CFG.paymentKiosk = env.PAYMENT_KIOSK_REF || `${CFG.store}-${CFG.kiosk}`;
const RUN_DIR = dirname(CFG.logFile);
const PID_FILE = join(RUN_DIR, `reference-kiosk-${CFG.port}.pid`);
const RECEIPT_DIR = join(RUN_DIR, "receipts");

// ---------- log ----------

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Same line format as the old demo: "<time> <LEVEL> [Component] message store=… kiosk=…". */
function log(level, component, message) {
  const line = `${stamp()} ${level.toUpperCase()} [${component}] ${message} store=${CFG.store} kiosk=${CFG.kiosk}`;
  mkdirSync(RUN_DIR, { recursive: true });
  appendFileSync(CFG.logFile, line + "\n");
  console.log(line);
  return line;
}

// ---------- StackLens (old interface; best effort, the agent's log tail is the durable path) ----------

async function postToStackLens(path, body) {
  const payload = { event_id: randomUUID(), storeNumber: CFG.store, kioskNumber: CFG.kiosk, source: "reference-kiosk", timestamp: new Date().toISOString(), ...body };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(`${CFG.stacklensUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(CFG.ingestKey ? { "X-StackLens-Ingest-Key": CFG.ingestKey } : {}) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) return true;
      if (r.status < 500) {
        console.warn(`[stacklens] ${path} refused: ${r.status}`);
        return false;
      }
    } catch (err) {
      if (attempt === 3) console.warn(`[stacklens] ${path} failed: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 500 * attempt));
  }
  return false;
}

// ---------- payment service ----------

async function payment(method, path, body) {
  const r = await fetch(`${CFG.paymentUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(CFG.paymentToken ? { Authorization: `Bearer ${CFG.paymentToken}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

// ---------- app state and switches ----------

const app = {
  startedAt: Date.now(),
  transaction: null, // { id, amount_cents, started_at }
  notReady: false,
  screen: null, // a forced screen state from the "screen" debug switch, e.g. "error_dialog"
  leak: { timer: null, chunks: [], mb: 0 },
  cpuWorkers: [],
};

// What the customer sees, as the app knows it (plan §6 phase 4). Shown in StackLens, never acted on.
function screenState() {
  if (app.screen) return app.screen;
  if (app.transaction) return "payment";
  if (app.notReady) return "out_of_service";
  return "welcome";
}

function transactionState() {
  return app.transaction ? "in_payment" : "idle";
}

async function runPayment(amountCents, holdMs) {
  if (app.transaction) throw Object.assign(new Error("a payment is already in progress"), { status: 409 });
  let started;
  try {
    started = await payment("POST", `/v1/kiosks/${encodeURIComponent(CFG.paymentKiosk)}/payments`, { amount_cents: amountCents });
  } catch (err) {
    log("error", "Payment", `Payment service unreachable: ${err.message}`);
    postToStackLens("/api/error", { message: `Payment service unreachable: ${err.message}`, code: "PAY_UNREACHABLE" });
    throw Object.assign(new Error("payment service unreachable"), { status: 503 });
  }
  if (started.status === 423) {
    log("info", "Payment", "Payment refused: kiosk is under maintenance");
    throw Object.assign(new Error("This kiosk is temporarily unavailable"), { status: 423 });
  }
  if (started.status !== 201) throw Object.assign(new Error(started.data.error || "payment failed"), { status: 502 });

  const t = started.data.transaction;
  app.transaction = { id: t.id, amount_cents: amountCents, started_at: t.started_at };
  log("info", "Payment", `Payment ${t.id} started (${(amountCents / 100).toFixed(2)})`);
  await new Promise((r) => setTimeout(r, holdMs));
  try {
    const done = await payment("POST", `/v1/payments/${t.id}/complete`);
    if (done.status !== 200) throw new Error(done.data.error || `status ${done.status}`);
    log("info", "Payment", `Payment ${t.id} completed`);
    return t.id;
  } catch (err) {
    log("error", "Payment", `Payment ${t.id} could not be completed: ${err.message}`);
    postToStackLens("/api/error", { message: `Payment ${t.id} could not be completed: ${err.message}`, code: "PAY_COMPLETE_FAILED" });
    throw Object.assign(new Error("payment could not be completed"), { status: 502 });
  } finally {
    app.transaction = null;
  }
}

function printReceipt(text) {
  const body = `${CFG.store} / ${CFG.kiosk}\n${stamp()}\n\n${text}\n`;
  if (!CFG.printer) {
    mkdirSync(RECEIPT_DIR, { recursive: true });
    const file = join(RECEIPT_DIR, `receipt-${Date.now()}.txt`);
    writeFileSync(file, body);
    return Promise.resolve({ printer: "virtual", job: file });
  }
  return new Promise((resolveJob, reject) => {
    const lp = spawn("lp", ["-d", CFG.printer], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    lp.stdout.on("data", (d) => (out += d));
    lp.stderr.on("data", (d) => (err += d));
    lp.on("error", reject);
    lp.on("close", (code) => (code === 0 ? resolveJob({ printer: CFG.printer, job: out.trim() }) : reject(new Error(err.trim() || `lp exited ${code}`))));
    lp.stdin.end(body);
  });
}

// Debug switches (fault injection, plan §7).
const SWITCHES = {
  /** Force what /health reports as the screen state ({"state": "error_dialog"}); {} clears it. */
  screen(body) {
    const state = typeof body.state === "string" && /^[a-z_]{1,32}$/.test(body.state) ? body.state : null;
    app.screen = state;
    return { screen_state: screenState() };
  },
  /** Writes a log line with a test card number and email, to check the agent's redaction (T26). */
  "log-sensitive"() {
    const line = log("error", "Payment", "Card declined for 4111 1111 1111 1111, receipt to test.customer@example.com, cvv=123");
    return { line_written: true, length: line.length };
  },
  /** S1: the process exits. */
  crash() {
    log("fatal", "System", "Debug switch: exiting the kiosk app");
    setTimeout(() => process.exit(1), 100);
    return { crashing: true };
  },
  /** S2: blocks the event loop, so /health stops answering, without using CPU. */
  hang({ seconds = 60 }) {
    const s = Math.min(600, Math.max(1, Number(seconds)));
    log("warn", "System", `Debug switch: hanging for ${s}s`);
    setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000), 100);
    return { hanging_seconds: s };
  },
  /** Health reports ready=false while the process keeps running. */
  "not-ready"({ on = true }) {
    app.notReady = Boolean(on);
    log("warn", "System", `Debug switch: not-ready ${app.notReady ? "on" : "off"}`);
    return { not_ready: app.notReady };
  },
  /** S5: grows memory by mb_per_sec until max_mb, or stops and frees it. */
  "memory-leak"({ on = true, mb_per_sec = 50, max_mb = 1024 }) {
    clearInterval(app.leak.timer);
    app.leak.timer = null;
    if (!on) {
      app.leak.chunks = [];
      app.leak.mb = 0;
      log("info", "System", "Debug switch: memory leak stopped");
      return { leaked_mb: 0 };
    }
    app.leak.timer = setInterval(() => {
      if (app.leak.mb >= max_mb) return;
      app.leak.chunks.push(Buffer.alloc(mb_per_sec * 1024 * 1024, 1));
      app.leak.mb += mb_per_sec;
    }, 1000);
    log("warn", "System", `Debug switch: memory leak on (${mb_per_sec} MB/s up to ${max_mb} MB)`);
    return { mb_per_sec, max_mb };
  },
  /** S5: keeps `threads` cores busy for `seconds`. */
  "cpu-load"({ seconds = 120, threads = 0 }) {
    const n = Math.max(1, Number(threads) || (globalThis.navigator?.hardwareConcurrency ?? 4));
    const ms = Math.min(1800, Math.max(1, Number(seconds))) * 1000;
    for (let i = 0; i < n; i++) {
      const w = new Worker(`const end = Date.now() + ${ms}; while (Date.now() < end) {}`, { eval: true });
      app.cpuWorkers.push(w);
      w.on("exit", () => (app.cpuWorkers = app.cpuWorkers.filter((x) => x !== w)));
    }
    log("warn", "System", `Debug switch: CPU load on ${n} thread(s) for ${ms / 1000}s`);
    return { threads: n, seconds: ms / 1000 };
  },
  /** Starts a payment and keeps it open for `seconds` (payment safeguard tests). */
  "payment-hold"({ seconds = 60, amount_cents = 999 }) {
    const s = Math.min(1800, Math.max(1, Number(seconds)));
    runPayment(Number(amount_cents), s * 1000).catch(() => {});
    return { holding_seconds: s };
  },
};

// ---------- HTTP ----------

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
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

async function handle(req, res) {
  const url = new URL(req.url, "http://kiosk");
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (req.method === "GET" && path === "/") return send(res, 200, readFileSync(join(HERE, "index.html"), "utf8"), "text/html; charset=utf-8");

  if (req.method === "GET" && path === "/health") {
    const ready = !app.notReady;
    return send(res, ready ? 200 : 503, {
      ready,
      transaction_state: transactionState(),
      screen_state: screenState(),
      version: VERSION,
      uptime_s: Math.round((Date.now() - app.startedAt) / 1000),
      store: CFG.store,
      kiosk: CFG.kiosk,
    });
  }

  if (req.method === "GET" && path === "/api/info") {
    return send(res, 200, { store: CFG.store, kiosk: CFG.kiosk, version: VERSION, pid: process.pid, debug_switches: CFG.debug, printer: CFG.printer || "virtual" });
  }

  // Old demo interface.
  if (req.method === "GET" && path === "/api/scenarios") {
    return send(res, 200, { success: true, scenarios: SCENARIOS.map(({ id, name, category, severity }) => ({ id, name, category, severity })) });
  }
  const sim = path.match(/^\/api\/simulate-error\/([\w-]+)$/);
  if (req.method === "POST" && sim) {
    const s = SCENARIOS.find((x) => x.id === sim[1]);
    if (!s) return send(res, 404, { success: false, message: `Unknown scenario ${sim[1]}` });
    const line = log(s.severity, s.category, `${s.message} (code ${s.code})`);
    // The log line reaches StackLens through its log watcher and the kiosk agent; the StackLens
    // proxy that called us records the event itself, so we don't post it again here.
    return send(res, 200, { success: true, message: s.message, scenario: s.id, severity: s.severity, code: s.code, storeNumber: CFG.store, kioskNumber: CFG.kiosk, line });
  }

  if (req.method === "POST" && path === "/api/kiosk/checkout") {
    const body = await readJson(req);
    const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    const totalCents = items.reduce((sum, i) => sum + Math.max(0, Math.round(Number(i.price_cents) || 0)) * Math.max(1, Math.round(Number(i.qty) || 1)), 0);
    if (totalCents <= 0) return send(res, 400, { success: false, message: "Cart is empty" });
    const orderId = `ORD-${Date.now()}`;
    try {
      const transactionId = await runPayment(totalCents, Number(body.hold_ms) || 1500);
      const receipt = await printReceipt(items.map((i) => `${i.qty ?? 1} x ${i.name}`).join("\n") + `\nTOTAL ${(totalCents / 100).toFixed(2)}`).catch((err) => {
        log("error", "Printer", `Receipt print failed: ${err.message}`);
        return null;
      });
      log("info", "Checkout", `Order ${orderId} completed: ${items.length} items`);
      postToStackLens("/api/checkout", { items: items.map((i) => ({ name: i.name, qty: i.qty ?? 1 })), total: totalCents / 100, orderId });
      return send(res, 200, { success: true, orderId, transactionId, receipt });
    } catch (err) {
      if (err.status !== 423) postToStackLens("/api/demo-events", { type: "error_detected", orderId, error: err.message });
      return send(res, err.status || 500, { success: false, orderId, message: err.message });
    }
  }

  if (req.method === "POST" && path === "/api/kiosk/print") {
    const body = await readJson(req);
    try {
      return send(res, 200, { success: true, ...(await printReceipt(String(body.text || "TEST RECEIPT"))) });
    } catch (err) {
      log("error", "Printer", `Print failed: ${err.message}`);
      return send(res, 502, { success: false, message: err.message });
    }
  }

  const sw = path.match(/^\/api\/debug\/([\w-]+)$/);
  if (req.method === "POST" && sw) {
    if (!CFG.debug) return send(res, 403, { success: false, message: "Debug switches are off (DEBUG_SWITCHES=0)" });
    const fn = SWITCHES[sw[1]];
    if (!fn) return send(res, 404, { success: false, message: `Unknown switch ${sw[1]}`, switches: Object.keys(SWITCHES) });
    return send(res, 200, { success: true, switch: sw[1], ...fn(await readJson(req)) });
  }

  return send(res, 404, { success: false, message: "Not found" });
}

// ---------- start ----------

mkdirSync(RUN_DIR, { recursive: true });
writeFileSync(PID_FILE, String(process.pid));
process.on("exit", () => rmSync(PID_FILE, { force: true }));

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (!res.headersSent) send(res, err.status || 500, { success: false, message: err.message || "internal error" });
  });
});
server.listen(CFG.port, CFG.host, () => {
  log("info", "System", `Kiosk app ${VERSION} started on ${CFG.host}:${CFG.port} (pid ${process.pid})`);
  postToStackLens("/api/info", { message: `Kiosk app ${VERSION} started` });
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    log("info", "System", `Kiosk app stopping (${sig})`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
