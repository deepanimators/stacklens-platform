# Fault-injection kit

Injects the POC scenarios (plan §7 "Fault injection") on a kiosk or on a dev machine running the
reference kiosk app. One script, no dependencies:

```bash
node services/fault-kit/inject.mjs            # list commands
```

| Command | Scenario | What it does |
|---|---|---|
| `s1` | S1 crash | Kills the kiosk app process (`--pid`, `--pidfile`, or the pid from the app) |
| `s2 [--seconds 90] [--suspend]` | S2 freeze | Hangs the app with its debug switch, or suspends the process (Linux, macOS) |
| `s3 [--seconds 180]` | S3 network | Cuts the agent's connection through `net-proxy` (below); `--os` prints the commands for a real kiosk |
| `s4a [--run] [--restore]` | S4a spooler | Stops (or starts) the print spooler: `net stop spooler` or `systemctl stop cups` |
| `s4b --printer NAME [--run] [--restore]` | S4b printer | `cupsdisable` / `cupsenable`; on Windows it tells you what to do physically |
| `s4c --printer NAME [--jobs 3] [--run]` | S4c stuck jobs | Queues jobs on a printer whose device can't take them |
| `s5 --cpu [--seconds 300]`, `s5 --mem [--mb 2048]`, `s5 --mem-stop` | S5 | CPU load or memory growth in the reference app |
| `app-error [--scenario fatal-crash]` | app error | Writes a scenario error to the app log |
| `payment-hold [--seconds 120]` | payment safeguard | Starts a payment and keeps it open |
| `payment-fault --unreachable \| --slow MS \| --drop-lock \| --no-readback \| --reset` | T6, T24 | Mock payment service fault switches |
| `net-proxy --listen 4401 --target 127.0.0.1:4001` | S3 setup | TCP proxy the agent uses as its server address, so `s3` can cut it |

Commands that change the operating system (`s4a`, `s4b`, `s4c`) only print what they would run
unless you add `--run`; they need admin rights. macOS starts CUPS again on demand, so run S4a on a
Windows or Linux kiosk.

Common options: `--app http://127.0.0.1:4002`, `--payment http://127.0.0.1:4010`,
`--proxy-control http://127.0.0.1:4499`.

## S3 on a dev machine

```bash
node services/fault-kit/inject.mjs net-proxy --listen 4401 --target 127.0.0.1:4001 &
stacklens-agent enroll --server http://127.0.0.1:4401 --token slk_enr_…
node services/fault-kit/inject.mjs s3 --seconds 120
```
