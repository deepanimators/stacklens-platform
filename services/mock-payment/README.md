# Mock payment service

Stands in for the payment terminal or payment backend in the kiosk self-healing POC (plan §7,
decision D8). The edge agent reads the payment state and takes the maintenance lock through it; the
reference kiosk app takes payments through it.

It is a fair stand-in only if it behaves like an independent source, so it:

- runs as its **own process**, separate from the kiosk app;
- keeps transactions and locks **on disk** (`data/state.json`, flushed before every reply), so an
  open payment is still reported after the kiosk app crashes or this service restarts;
- holds **no card or customer data**: only transaction ids, amounts and timestamps.

```bash
node services/mock-payment/server.mjs      # http://127.0.0.1:4010
```

| Variable | Default | |
|---|---|---|
| `MOCK_PAYMENT_HOST` / `MOCK_PAYMENT_PORT` | `127.0.0.1` / `4010` | |
| `MOCK_PAYMENT_DATA` | `services/mock-payment/data` | state folder (git-ignored) |
| `MOCK_PAYMENT_TOKEN` | none | if set, every request needs `Authorization: Bearer <token>` |

## Status page

Open the service's root address (for example `http://127.0.0.1:4010/`) in a browser. It shows, refreshed every second:

- each kiosk's **maintenance lock** (who holds it and for how long) and **open payments**, with
  Complete and Abort buttons;
- the last 20 transactions;
- the **fault switches**, with buttons to turn them on and off.

There's no button to release a lock: only its owner can, which is the safeguard StackLens relies
on (use Return to service in StackLens). With `MOCK_PAYMENT_TOKEN` set, the page loads but can't
read the state.

## Adapter interface (used by the agent)

| Call | Route | Notes |
|---|---|---|
| Payment state | `GET /v1/kiosks/:kiosk/payment-state` | `state` is `idle` or `in_progress`, with the open transactions and `read_at` |
| Take the lock | `PUT /v1/kiosks/:kiosk/lock` `{owner_tag, request_id}` | Idempotent for the same owner tag; another owner's lock → `409` |
| Read the lock back | `GET /v1/kiosks/:kiosk/lock` | `{held, owner_tag, acquired_at}` |
| Release the lock | `DELETE /v1/kiosks/:kiosk/lock?owner_tag=…` | Only the owner can release it; another owner → `409` |

While a lock is held, new payments for that kiosk are refused with `423`.

## Payments (used by the kiosk app)

`POST /v1/kiosks/:kiosk/payments {amount_cents, timeout_ms?}` starts one;
`POST /v1/payments/:id/complete` or `/abort` ends it. A payment the app never finishes stays open
(until `timeout_ms`, if given), which is what the payment safeguard has to see.

## Fault switches (tests T6, T24)

`/_admin` routes are never affected by the switches. Switches live in memory; a restart clears them.

| Switch | Effect |
|---|---|
| `unreachable` | `/v1` requests are dropped without a reply |
| `slow_ms` | every `/v1` reply waits this long |
| `drop_lock_response` | a lock request is applied, then its reply is dropped |
| `readback_unavailable` | reading the lock back answers `503` |

```bash
curl -X POST localhost:4010/_admin/faults -d '{"readback_unavailable": true}'
curl -X POST localhost:4010/_admin/reset            # clear switches (?state=1 also clears payments and locks)
curl localhost:4010/_admin/state
```

The fault kit (`services/fault-kit`) wraps these as `payment-fault`.
