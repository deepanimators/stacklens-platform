# Agent Instructions

## Repository

`deepanimators/stacklens-platform` is the canonical StackLens repository. There is no separate source
repository to change first or to mirror into: make and verify every change here.

An earlier version of this file had a "mirror rule" that sent changes to a `StackLens-AI` source repo
first and mirrored them into a `stacklens-platform/` folder. That repo no longer exists, so the rule
no longer applies.

## Keep the repository clean

This repository is public. Don't commit:

- generated output, dependencies, build caches, logs, uploads or test reports;
- local databases (`*.db`, `rag.db`), backups or SQL dumps;
- `.env` files, credentials, API keys or tokens;
- customer data, payment details or anything else private.

`PLAN.md` lists what belongs in the runtime and what was deliberately left out.

## Kiosk self-healing POC

The plan and the end-to-end design are in `docs/kiosk-self-healing-poc-plan.md` and
`docs/kiosk-self-healing-solution.md`. In `services/`:

- `edge-agent`: the kiosk agent (Go);
- `reference-kiosk`: the reference kiosk app (Node, no dependencies);
- `mock-payment`: the mock payment service (decision D8; Node, no dependencies);
- `fault-kit`: the fault-injection script.

The Node services sit outside the pnpm workspace on purpose, so they don't change `pnpm-lock.yaml`.

The original demo POS app (`demo-pos-app/`, `pos-demo/`) isn't in this repository and its source is lost.
The POC builds its own reference kiosk app that keeps the old demo's interface (plan §7).

Use pnpm 10 (the version that wrote `node_modules/.modules.yaml`). `pnpm-lock.yaml` must list only the
workspace projects in `pnpm-workspace.yaml`: a lockfile entry for a folder with no `package.json` makes
`pnpm install` create that folder with a stray `node_modules`.
