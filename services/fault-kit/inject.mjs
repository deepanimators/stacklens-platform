#!/usr/bin/env node
/**
 * Fault-injection kit for the kiosk self-healing POC (plan §7 "Fault injection").
 * Run it on the kiosk (or the dev machine running the reference kiosk app). No dependencies.
 *
 *   node services/fault-kit/inject.mjs <command> [options]
 *
 * Commands
 *   s1                         Kill the kiosk app process (kill -9 / taskkill /F)            S1
 *   s2 [--seconds 90] [--suspend]
 *                              Hang the app: debug switch, or suspend the process (Unix)       S2
 *   s3 [--seconds 180]         Cut the network between agent and StackLens via net-proxy      S3
 *   s4a [--run] [--restore]    Stop (or start again) the print spooler                        S4a
 *   s4b --printer NAME [--run] [--restore]
 *                              Take the printer offline (or back online)                      S4b
 *   s4c --printer NAME [--jobs 3] [--run]
 *                              Queue jobs on a printer that can't take them                   S4c
 *   s5 --cpu [--seconds 300] | --mem [--mb 2048] | --mem-stop
 *                              CPU load or memory growth in the reference app                 S5
 *   app-error [--scenario fatal-crash]
 *                              Write a scenario error to the app log                          app_error
 *   payment-hold [--seconds 120]
 *                              Start a payment and keep it open (payment safeguard tests)
 *   payment-fault --unreachable | --slow MS | --drop-lock | --no-readback | --reset
 *                              Fault switches on the mock payment service (T6, T24)
 *   net-proxy --listen 4401 --target 127.0.0.1:4001 [--control 4499]
 *                              Run the TCP proxy the agent talks through, so s3 can cut it
 *   run --kiosk NUMBER [--scenarios s1,s2,s5] [--rounds 10] [--gap 300] [--log poc-run.jsonl]
 *       [--restart-cmd "systemctl start kiosk-app"] [--s2-seconds 90] [--s3-seconds 120]
 *       [--s5-mb 1024] [--s5-rate 100]
 *                              The POC run (plan §6 phase 4): inject each scenario in turn, one
 *                              every --gap seconds, and log each injection as a JSON line for
 *                              report.mjs. Printer scenarios need --printer and --run as above.
 *
 * Common options: --app http://127.0.0.1:4002  --payment http://127.0.0.1:4010
 *                 --pidfile data/reference-kiosk-4002.pid  --proxy-control http://127.0.0.1:4499
 *
 * Commands that change the operating system (s4a, s4b, s4c) print what they would run; add --run
 * to run them (they need admin rights).
 */
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer, connect } from "node:net";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { platform } from "node:os";

const [, , command, ...rest] = process.argv;
const opts = {};
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (!a.startsWith("--")) continue;
  const key = a.slice(2);
  const next = rest[i + 1];
  if (next === undefined || next.startsWith("--")) opts[key] = true;
  else {
    opts[key] = next;
    i++;
  }
}
const APP = String(opts.app || "http://127.0.0.1:4002").replace(/\/+$/, "");
const PAYMENT = String(opts.payment || "http://127.0.0.1:4010").replace(/\/+$/, "");
const PROXY_CONTROL = String(opts["proxy-control"] || "http://127.0.0.1:4499").replace(/\/+$/, "");
const OS = platform();

let RUNNING = false; // inside `run`, a failed injection is logged and the run goes on

function die(msg) {
  if (RUNNING) throw new Error(msg);
  console.error(`✗ ${msg}`);
  process.exit(1);
}

async function post(url, body = {}) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) die(`${url} answered ${r.status}: ${JSON.stringify(data)}`);
  return data;
}

async function appPid() {
  if (opts.pid) return Number(opts.pid);
  if (opts.pidfile) return Number(readFileSync(String(opts.pidfile), "utf8").trim());
  try {
    const r = await fetch(`${APP}/api/info`, { signal: AbortSignal.timeout(3000) });
    return (await r.json()).pid;
  } catch {
    die("can't find the kiosk app's process id: pass --pid or --pidfile");
  }
}

/** Shows an OS command, and runs it only with --run. */
function osCommand(description, cmd, args) {
  console.log(`${description}:\n  ${[cmd, ...args].join(" ")}`);
  if (!opts.run) {
    console.log("(not run: add --run to run it; it needs admin rights)");
    return;
  }
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: OS === "win32" });
  if (r.status !== 0) die(`${cmd} exited ${r.status}`);
  console.log("✓ done");
}

const COMMANDS = {
  async s1() {
    const pid = await appPid();
    if (OS === "win32") execFileSync("taskkill", ["/F", "/PID", String(pid)]);
    else process.kill(pid, "SIGKILL");
    console.log(`✓ S1: killed kiosk app process ${pid}`);
  },

  async s2() {
    const seconds = Number(opts.seconds || 90);
    if (opts.suspend) {
      if (OS === "win32") die("--suspend works on Linux and macOS; use the debug switch on Windows");
      const pid = await appPid();
      process.kill(pid, "SIGSTOP");
      console.log(`✓ S2: suspended process ${pid} for ${seconds}s`);
      setTimeout(() => {
        process.kill(pid, "SIGCONT");
        console.log(`✓ resumed process ${pid}`);
      }, seconds * 1000);
      return;
    }
    await post(`${APP}/api/debug/hang`, { seconds });
    console.log(`✓ S2: kiosk app hangs for ${seconds}s`);
  },

  async s3() {
    const seconds = Number(opts.seconds || 180);
    if (opts.os) {
      console.log(`On a real kiosk, cut the network for ${seconds}s with one of:
  Windows: netsh interface set interface "Ethernet" admin=disable   (then admin=enable)
  Linux:   sudo ip link set eth0 down                               (then up)
  macOS:   sudo networksetup -setnetworkserviceenabled "Ethernet" off  (then on)`);
      return;
    }
    const r = await post(`${PROXY_CONTROL}/block`, { seconds });
    console.log(`✓ S3: network between agent and StackLens cut for ${seconds}s (until ${r.until})`);
  },

  async s4a() {
    const start = !!opts.restore;
    if (OS === "win32") osCommand(start ? "Start the print spooler" : "Stop the print spooler", "net", [start ? "start" : "stop", "spooler"]);
    else if (OS === "linux") osCommand(start ? "Start CUPS" : "Stop CUPS", "sudo", ["systemctl", start ? "start" : "stop", "cups"]);
    else {
      console.log("macOS starts CUPS again on demand, so a stopped spooler can't be held there. Run S4a on a Windows or Linux kiosk.");
    }
  },

  async s4b() {
    const printer = opts.printer || die("--printer NAME is required");
    const online = !!opts.restore;
    if (OS === "win32") {
      console.log(`Take "${printer}" ${online ? "back online" : "offline"}: ${online ? "close the cover, add paper or plug the USB cable back in" : "open the cover, remove the paper or pull the USB cable"}.`);
      return;
    }
    osCommand(online ? `Enable printer ${printer}` : `Disable printer ${printer}`, online ? "cupsenable" : "cupsdisable", [String(printer)]);
  },

  async s4c() {
    const printer = opts.printer || die("--printer NAME is required");
    const jobs = Number(opts.jobs || 3);
    if (OS === "win32") {
      console.log(`Pause "${printer}" in Printers & scanners, print ${jobs} test pages, then resume it while the printer stays disconnected, so the jobs stay in the queue with the spooler running.`);
      return;
    }
    console.log(`Use a printer whose device can't take jobs, so CUPS keeps them queued while the spooler runs. For a virtual test printer:
  sudo lpadmin -p ${printer} -E -v socket://127.0.0.1:9 -m raw`);
    for (let i = 1; i <= jobs; i++) osCommand(`Queue test job ${i}`, "lp", ["-d", String(printer), "-t", `stacklens-s4c-${i}`, "/etc/hosts"]);
  },

  async s5() {
    if (opts["mem-stop"]) {
      await post(`${APP}/api/debug/memory-leak`, { on: false });
      return console.log("✓ S5: memory released");
    }
    if (opts.mem) {
      const max = Number(opts.mb || 2048);
      await post(`${APP}/api/debug/memory-leak`, { on: true, mb_per_sec: Number(opts.rate || 100), max_mb: max });
      return console.log(`✓ S5: kiosk app grows to ${max} MB (stop with: s5 --mem-stop)`);
    }
    const seconds = Number(opts.seconds || 300);
    const r = await post(`${APP}/api/debug/cpu-load`, { seconds, threads: Number(opts.threads || 0) });
    console.log(`✓ S5: CPU load on ${r.threads} thread(s) for ${seconds}s`);
  },

  async "app-error"() {
    const scenario = String(opts.scenario || "fatal-crash");
    const r = await post(`${APP}/api/simulate-error/${scenario}`);
    console.log(`✓ app error written: ${r.line}`);
  },

  async "payment-hold"() {
    const seconds = Number(opts.seconds || 120);
    await post(`${APP}/api/debug/payment-hold`, { seconds });
    console.log(`✓ payment held open for ${seconds}s`);
  },

  async "payment-fault"() {
    if (opts.reset) {
      await post(`${PAYMENT}/_admin/reset`);
      return console.log("✓ mock payment faults cleared");
    }
    const faults = {};
    if (opts.unreachable) faults.unreachable = true;
    if (opts.slow) faults.slow_ms = Number(opts.slow);
    if (opts["drop-lock"]) faults.drop_lock_response = true;
    if (opts["no-readback"]) faults.readback_unavailable = true;
    if (Object.keys(faults).length === 0) die("choose --unreachable, --slow MS, --drop-lock, --no-readback or --reset");
    const r = await post(`${PAYMENT}/_admin/faults`, faults);
    console.log(`✓ mock payment faults: ${JSON.stringify(r.faults)}`);
  },

  /** A TCP proxy the agent uses as its server address; s3 blocks it to simulate a network cut. */
  async run() {
    const kiosk = opts.kiosk ? String(opts.kiosk) : die("--kiosk is required (the kiosk number in StackLens)");
    const scenarios = String(opts.scenarios || "s1,s2").split(",").map((x) => x.trim()).filter(Boolean);
    const rounds = Number(opts.rounds || 10);
    const gap = Number(opts.gap || 300);
    const logFile = String(opts.log || "poc-run.jsonl");
    const SCENARIO = { s1: "S1", s2: "S2", s3: "S3", s4a: "S4a", s4b: "S4b", s4c: "S4c", s5: "S5" };
    for (const sc of scenarios) if (!SCENARIO[sc]) die(`unknown scenario ${sc}; use ${Object.keys(SCENARIO).join(", ")}`);
    const { appendFileSync } = await import("node:fs");
    const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
    const healthy = async () => {
      try {
        return (await fetch(`${APP}/health`, { signal: AbortSignal.timeout(3000) })).ok;
      } catch {
        return false;
      }
    };
    console.log(`POC run: kiosk ${kiosk}, ${rounds} round(s) of ${scenarios.join(", ")}, one every ${gap}s, log ${logFile}`);
    RUNNING = true;
    for (let round = 1; round <= rounds; round++) {
      for (const sc of scenarios) {
        // Start from a working app: in dry run nothing restarts it, and an injection into a dead app proves nothing.
        if (!(await healthy()) && opts["restart-cmd"]) {
          spawnSync(String(opts["restart-cmd"]), { shell: true, stdio: "inherit" });
          for (let i = 0; i < 30 && !(await healthy()); i++) await sleep(1);
        }
        const entry = { at: new Date().toISOString(), round, scenario: SCENARIO[sc], command: sc, kiosk, store: opts.store ? String(opts.store) : null };
        try {
          if (sc === "s2") opts.seconds = opts["s2-seconds"] || 90;
          if (sc === "s3") opts.seconds = opts["s3-seconds"] || 120;
          if (sc === "s5") {
            opts.mem = true;
            opts.mb = opts["s5-mb"] || 1024;
            opts.rate = opts["s5-rate"] || 100; // MB per second; a slow rate exercises the memory-climbing warning
          }
          await COMMANDS[sc]();
          entry.ok = true;
        } catch (err) {
          entry.ok = false;
          entry.error = String(err.message || err);
          console.error(`✗ ${sc}: ${entry.error}`);
        }
        appendFileSync(logFile, JSON.stringify(entry) + "\n");
        await sleep(gap);
        if (sc === "s5") {
          opts.mem = false;
          opts["mem-stop"] = true;
          await COMMANDS.s5().catch(() => {});
          opts["mem-stop"] = false;
        }
      }
    }
    RUNNING = false;
    console.log(`✓ POC run finished; make the report with: node services/fault-kit/report.mjs --log ${logFile}`);
  },

  async "net-proxy"() {
    const listen = Number(opts.listen || 4401);
    const [host, port] = String(opts.target || "127.0.0.1:4001").split(":");
    const controlPort = Number(opts.control || 4499);
    let blockedUntil = 0;
    const open = new Set();
    const blocked = () => Date.now() < blockedUntil;

    createTcpServer((client) => {
      if (blocked()) return client.destroy();
      const upstream = connect(Number(port), host);
      const pair = { client, upstream };
      open.add(pair);
      const close = () => {
        client.destroy();
        upstream.destroy();
        open.delete(pair);
      };
      client.on("error", close).on("close", close);
      upstream.on("error", close).on("close", close);
      client.pipe(upstream).pipe(client);
    }).listen(listen, "127.0.0.1", () => console.log(`net-proxy: 127.0.0.1:${listen} → ${host}:${port}; control on 127.0.0.1:${controlPort}`));

    createHttpServer(async (req, res) => {
      const reply = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "POST" && req.url === "/block") {
        let raw = "";
        for await (const c of req) raw += c;
        const seconds = Number(JSON.parse(raw || "{}").seconds || 180);
        blockedUntil = Date.now() + seconds * 1000;
        for (const p of open) {
          p.client.destroy();
          p.upstream.destroy();
        }
        open.clear();
        console.log(`net-proxy: blocked for ${seconds}s`);
        return reply(200, { blocked: true, until: new Date(blockedUntil).toISOString() });
      }
      if (req.method === "POST" && req.url === "/unblock") {
        blockedUntil = 0;
        console.log("net-proxy: unblocked");
        return reply(200, { blocked: false });
      }
      if (req.method === "GET") return reply(200, { blocked: blocked(), until: blocked() ? new Date(blockedUntil).toISOString() : null, connections: open.size });
      reply(404, { error: "not found" });
    }).listen(controlPort, "127.0.0.1");
  },
};

if (!command || !COMMANDS[command]) {
  const doc = readFileSync(new URL(import.meta.url), "utf8").split("*/")[0];
  console.log(doc.replace(/^#!.*\n\/\*\*\n?/, "").replace(/^ \* ?/gm, ""));
  process.exit(command ? 1 : 0);
}
await COMMANDS[command]();
