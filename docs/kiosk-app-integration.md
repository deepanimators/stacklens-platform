# Kiosk app requirements for the StackLens agent

What a kiosk app must do so the StackLens edge agent (`services/edge-agent`) can follow its log, tell
whether it's healthy, and restart it safely on a Windows kiosk. The reference kiosk app
(`services/reference-kiosk`) does all of this and can be used as an example.

The agent runs on the same machine as the app. It reads the app's log file, calls a health URL on
loopback, and watches the app's process. The app never talks to the agent directly.

## 1. Log file

The agent follows one log file in real time. It starts at the end of the file (it doesn't read old
lines) and sends every new line that looks like an error to StackLens, where it can open an incident.

**File**
- One **fixed path** for the file being written, for example `C:\Kiosk\logs\app.log`. The name must
  not change while the app runs. Dated names (`app-20261204.log`) aren't supported for the active
  file: the agent follows one path.
- Rotation by renaming the full file away (`app.log` → `app.log.1`) and starting a new `app.log`, or
  by truncating it, is fine. Configure the logging library accordingly. For example, NLog
  `archiveFileName` with a fixed `fileName`, or log4net `RollingFileAppender` with `staticLogFileName=true`.
- Open the file so other processes can read it while the app writes (`FileShare.Read` or wider; the
  usual default for logging libraries).
- **UTF-8** text (with or without a BOM). Not UTF-16 / "Unicode", which .NET's `Encoding.Unicode`
  produces: the agent can't match error words in it.
- Flush each line when it's written (auto-flush). A line sitting in a buffer for minutes is detected
  late.

**Lines**
- One event per line, ending in `\n` or `\r\n`.
- Format: `<timestamp> <LEVEL> [<Component>] <message> store=<store> kiosk=<kiosk>`. Example:

  ```text
  2026-12-04 10:30:01 ERROR [Payment] Terminal did not answer in 30 s (code PAY_TIMEOUT) store=1234 kiosk=1234-01
  ```

  - timestamp: local time `yyyy-MM-dd HH:mm:ss` (or ISO 8601 with offset);
  - level: `DEBUG`, `INFO`, `WARN`, `ERROR` or `FATAL`;
  - a stable error code, such as `(code PAY_TIMEOUT)`, so StackLens can group repeats and match
    playbooks.
- **What counts as an error:** a line containing the whole word `error`, `fatal`, `exception`,
  `panic` or `critical` (any case). So:
  - every real failure must be logged at `ERROR` or `FATAL`, with the exception type on that line;
  - normal lines must **not** contain those words. For example, write `failures=0` instead of
    `error count: 0`; otherwise they raise false incidents.
- **Exceptions:** put the exception type, message and error code on the first line. Stack trace lines
  (`   at Kiosk.Checkout…`) aren't sent unless they contain one of the words above, so the first line
  must make sense on its own.
- At most 1,000 characters of a line are sent; keep the important part at the start.
- At most 20 error lines a second are sent; a storm of repeats is cut.

**Private data**
- Don't log card numbers, track data, CVV, PINs, customer email addresses or phone numbers. The agent
  redacts these before a line leaves the kiosk, but it's a safety net, not a licence.

## 2. Health check

- `GET http://127.0.0.1:<port>/health` on **loopback only** (not reachable from the store network).
- Answers within **3 seconds** (the agent's timeout).
- `200` with JSON when the app can serve customers, `503` (or `"ready": false`) when it can't:

  ```json
  { "ready": true, "transaction_state": "idle", "screen_state": "welcome", "version": "2.4.0" }
  ```

  | Field | Meaning |
  |---|---|
  | `ready` | Required. `false` when the app is up but can't take orders (lost database, configuration error). |
  | `transaction_state` | `idle` or `in_progress`. Shown in StackLens only; the payment check always uses the payment source. |
  | `screen_state` | Optional: what the customer sees (`welcome`, `menu`, `payment`, `error_dialog`). |
  | `version` | Optional: the app version, used to compare kiosks. |

- **A frozen app must stop answering, or answer `ready: false`.** StackLens detects a freeze when
  the process is running but health doesn't answer. If health runs on its own thread while the UI
  thread is hung, report `ready: false` when the UI thread hasn't checked in for 10 seconds.

## 3. Process and restart

- One process with a **fixed executable name**, for example `KioskApp.exe`. The agent watches for it;
  a missing process is treated as a crash.
- The app must be restartable without a person:
  - as a **Windows service** (the agent runs `Restart-Service`), or
  - under **Shell Launcher** (or another supervisor) that starts it again when it exits (the agent
    ends the process).
- After a restart the app must come back to a ready state by itself: no dialog to click, no sign-in
  prompt. It must recover or cancel any order that was in progress.
- Ending the process mustn't corrupt its data (write files atomically; use a transactional store).

## 4. Payments

- The payment terminal or payment backend is the source of truth for whether a payment is open, not
  the app.
- Before starting a payment the app asks the payment source. While StackLens holds the **maintenance
  lock** for the kiosk, the payment source refuses new payments; the app must then show a
  "temporarily unavailable" screen rather than an error.
- In the POC the payment source is the mock payment service (`services/mock-payment`), which shows the
  API the real adapter will follow.

## 5. Printer

- Print receipts through the Windows print spooler, to a printer with a stable name (for example
  `Receipt Printer`). The agent watches that printer's queue and can restart the spooler.

## 6. Remote desktop

Nothing is needed in the app. The kiosk image needs a VNC server (for example TightVNC or UltraVNC as
a service) that shares the console session and listens on `127.0.0.1:5900` only. Only the agent
connects to it, and only for a session a technician requested in StackLens.

## Checklist

| # | Requirement |
|---|---|
| 1 | Log at a fixed path, UTF-8, one event per line, flushed per line |
| 2 | Rotation by rename or truncate, never by changing the active file's name |
| 3 | Lines: timestamp, level, `[Component]`, message with an error code |
| 4 | Real failures at ERROR/FATAL; no error words in normal lines |
| 5 | Exception type and message on the first line |
| 6 | No card or personal data in the log |
| 7 | `GET /health` on 127.0.0.1, answers within 3 s, `ready` false when it can't serve or the UI is hung |
| 8 | Fixed executable name; restarts as a service or under Shell Launcher; ready again with no clicks |
| 9 | Asks the payment source before each payment; shows "temporarily unavailable" while locked |
| 10 | Prints through the spooler to a stably named printer |
