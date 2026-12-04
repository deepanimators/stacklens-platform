# Reference kiosk app

The kiosk app for the kiosk self-healing POC (plan §7). The original demo POS app's source is lost,
so this small app replaces it and **keeps its interface**, so StackLens's existing POS hooks work
unchanged:

- port **4002**, with `GET /api/scenarios` and `POST /api/simulate-error/:id` (StackLens's Real-time
  page calls these through its proxy);
- a log at **`data/pos-application.log`** (relative to where it's started), in the old format
  `2026-11-30 10:30:01 ERROR [Payment] … store=1234 kiosk=1234-01`, read by StackLens's log watcher
  and by the kiosk agent;
- events posted to StackLens **`/api/info`, `/api/error`, `/api/checkout`, `/api/demo-events`** with
  the ingest key, its store and kiosk number, and an `event_id` so a retry isn't saved twice.

It adds what the POC needs: a health check, payments through the mock payment service, a print
action, and debug switches for fault injection. No dependencies; Node 18 or later.

```bash
node services/mock-payment/server.mjs &
STORE_NUMBER=1234 KIOSK_NUMBER=1234-01 STACKLENS_INGEST_KEY=… node services/reference-kiosk/server.mjs
# open http://127.0.0.1:4002
```

| Variable | Default |
|---|---|
| `KIOSK_HOST` / `KIOSK_PORT` | `127.0.0.1` / `4002` |
| `STORE_NUMBER` / `KIOSK_NUMBER` | `STORE-1` / `KIOSK-1` (use the enrolled kiosk's numbers) |
| `STACKLENS_URL` / `STACKLENS_INGEST_KEY` | `http://127.0.0.1:4001` / none |
| `PAYMENT_URL` / `PAYMENT_KIOSK_REF` | `http://127.0.0.1:4010` / `<store>-<kiosk>` |
| `LOG_FILE` | `data/pos-application.log` |
| `PRINTER` | none: receipts go to `data/receipts/` (virtual printer); set a CUPS printer name to print with `lp` |
| `DEBUG_SWITCHES` | on; `0` turns the `/api/debug/*` switches off |

## Routes

| Route | |
|---|---|
| `GET /` | Kiosk screen: items, pay, and a test-controls panel |
| `GET /health` | `{ready, transaction_state, version, uptime_s}`; `503` when not ready. `transaction_state` is the app's own view and only extra evidence; the payment safeguard reads the mock payment service |
| `POST /api/kiosk/checkout` | Pays through the payment service (`423` while the kiosk is locked for maintenance), prints a receipt, posts `/api/checkout` |
| `POST /api/kiosk/print` | Prints a test receipt |
| `POST /api/debug/<switch>` | `crash` (S1), `hang {seconds}` (S2), `not-ready {on}`, `cpu-load {seconds, threads}` and `memory-leak {on, mb_per_sec, max_mb}` (S5), `payment-hold {seconds}` |

The process id is written to `data/reference-kiosk-<port>.pid`, so the fault kit can kill it. For the
agent, watch it with `"watched_processes": ["cmd:reference-kiosk/server.mjs"]`, because its process
name is just `node`.
