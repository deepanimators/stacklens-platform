# Agent Instructions

## StackLens Platform Mirror Rule

For any application/platform change in this repository, implement and verify the change in the source repo first, then mirror the same required runtime changes into `stacklens-platform/`.

The source repo remains canonical. `stacklens-platform/` is the clean runnable platform folder and must stay aligned with source changes while still excluding generated output, dependencies, logs, uploads, local databases, test reports, backups, and other non-runtime artifacts.

When modifying platform code, update both locations before reporting completion.
