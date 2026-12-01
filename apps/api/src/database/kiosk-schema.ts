import { pool } from "./db.js";

/**
 * Tables for the kiosk self-healing POC, phase 1 (docs/kiosk-self-healing-poc-plan.md §4).
 * Idempotent: safe to run on every start. Keep in step with packages/shared/src/postgres-schema.ts.
 * New columns use timestamptz so they don't depend on the database time zone.
 * Phase 2 adds incidents, their timeline, the notification outbox and prediction signals.
 * Tables for phase 3 (playbooks, recovery, approvals) are added with that phase.
 */
const KIOSK_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS customers (
     id SERIAL PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     created_at TIMESTAMPTZ DEFAULT NOW()
   )`,
  `ALTER TABLE stores ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id)`,

  `CREATE TABLE IF NOT EXISTS monitoring_profiles (
     id SERIAL PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     interval_sec INTEGER NOT NULL DEFAULT 15,
     thresholds JSONB NOT NULL DEFAULT '{}'::jsonb,
     watched_processes JSONB NOT NULL DEFAULT '[]'::jsonb,
     printers JSONB NOT NULL DEFAULT '[]'::jsonb,
     app_health_url TEXT,
     app_log_path TEXT,
     created_at TIMESTAMPTZ DEFAULT NOW()
   )`,
  `INSERT INTO monitoring_profiles (name, interval_sec, thresholds)
     VALUES ('default', 15, '{"cpu_pct": 90, "mem_pct": 90, "disk_pct": 90}'::jsonb)
     ON CONFLICT (name) DO NOTHING`,

  `ALTER TABLE kiosks
     ADD COLUMN IF NOT EXISTS device_uid TEXT UNIQUE,
     ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'unknown',
     ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS boot_id TEXT,
     ADD COLUMN IF NOT EXISTS last_live_seq BIGINT,
     ADD COLUMN IF NOT EXISTS clock_offset_ms INTEGER,
     ADD COLUMN IF NOT EXISTS agent_version TEXT,
     ADD COLUMN IF NOT EXISTS hardware JSONB,
     ADD COLUMN IF NOT EXISTS monitoring_profile_id INTEGER REFERENCES monitoring_profiles(id),
     ADD COLUMN IF NOT EXISTS enrolled_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS payment_state TEXT,
     ADD COLUMN IF NOT EXISTS payment_state_source TEXT,
     ADD COLUMN IF NOT EXISTS payment_state_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS app_transaction_state TEXT,
     ADD COLUMN IF NOT EXISTS lock_state TEXT DEFAULT 'none',
     ADD COLUMN IF NOT EXISTS lock_owner_tag TEXT,
     ADD COLUMN IF NOT EXISTS lock_checked_at TIMESTAMPTZ`,

  `CREATE TABLE IF NOT EXISTS enrolment_tokens (
     id SERIAL PRIMARY KEY,
     token_hash TEXT NOT NULL UNIQUE,
     store_id INTEGER NOT NULL REFERENCES stores(id),
     kiosk_number TEXT NOT NULL,
     kiosk_name TEXT,
     monitoring_profile_id INTEGER REFERENCES monitoring_profiles(id),
     created_by INTEGER REFERENCES users(id),
     created_at TIMESTAMPTZ DEFAULT NOW(),
     expires_at TIMESTAMPTZ NOT NULL,
     used_at TIMESTAMPTZ,
     kiosk_id INTEGER REFERENCES kiosks(id)
   )`,

  `CREATE TABLE IF NOT EXISTS device_credentials (
     id SERIAL PRIMARY KEY,
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     key_id TEXT NOT NULL UNIQUE,
     key_hash TEXT NOT NULL,
     created_at TIMESTAMPTZ DEFAULT NOW(),
     last_used_at TIMESTAMPTZ,
     revoked_at TIMESTAMPTZ
   )`,

  // Partitioning by day (plan §3) is deferred: Postgres needs the partition key in every
  // unique index, which would weaken the event_id duplicate check. Retention runs as a delete.
  `CREATE TABLE IF NOT EXISTS telemetry_samples (
     id BIGSERIAL PRIMARY KEY,
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     event_id UUID NOT NULL UNIQUE,
     boot_id TEXT NOT NULL,
     seq BIGINT NOT NULL,
     observed_at TIMESTAMPTZ NOT NULL,
     received_at TIMESTAMPTZ NOT NULL,
     delivery TEXT NOT NULL,
     cpu REAL,
     mem REAL,
     disk REAL,
     net_ok BOOLEAN,
     app_ready BOOLEAN,
     app_health_ms INTEGER,
     payment_state TEXT,
     printer_state TEXT,
     spooler_state TEXT,
     extra JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS telemetry_samples_kiosk_observed_idx ON telemetry_samples (kiosk_id, observed_at)`,

  `CREATE TABLE IF NOT EXISTS device_events (
     id BIGSERIAL PRIMARY KEY,
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     event_id UUID NOT NULL UNIQUE,
     boot_id TEXT NOT NULL,
     seq BIGINT NOT NULL,
     observed_at TIMESTAMPTZ NOT NULL,
     received_at TIMESTAMPTZ NOT NULL,
     delivery TEXT NOT NULL,
     type TEXT NOT NULL,
     severity TEXT,
     payload JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS device_events_kiosk_observed_idx ON device_events (kiosk_id, observed_at)`,

  `CREATE TABLE IF NOT EXISTS processing_jobs (
     id BIGSERIAL PRIMARY KEY,
     event_id UUID NOT NULL,
     kiosk_id INTEGER REFERENCES kiosks(id),
     kind TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending',
     attempts INTEGER NOT NULL DEFAULT 0,
     last_error TEXT,
     created_at TIMESTAMPTZ DEFAULT NOW(),
     updated_at TIMESTAMPTZ DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS processing_jobs_status_idx ON processing_jobs (status, id)`,

  `CREATE TABLE IF NOT EXISTS source_identity_map (
     id SERIAL PRIMARY KEY,
     source_type TEXT NOT NULL,
     external_store TEXT,
     external_kiosk TEXT,
     kiosk_id INTEGER REFERENCES kiosks(id),
     created_by INTEGER REFERENCES users(id),
     created_at TIMESTAMPTZ DEFAULT NOW()
   )`,

  // ---------- phase 2: detection, incidents and alerts ----------
  `CREATE TABLE IF NOT EXISTS incidents (
     id SERIAL PRIMARY KEY,
     scope TEXT NOT NULL DEFAULT 'kiosk',
     kiosk_id INTEGER REFERENCES kiosks(id),
     store_id INTEGER REFERENCES stores(id),
     parent_incident_id INTEGER REFERENCES incidents(id),
     rule_id TEXT NOT NULL,
     type TEXT NOT NULL,
     severity TEXT NOT NULL,
     status TEXT NOT NULL,
     source TEXT NOT NULL DEFAULT 'agent',
     occurred_offline BOOLEAN NOT NULL DEFAULT FALSE,
     title TEXT NOT NULL,
     details JSONB,
     dedup_key TEXT NOT NULL,
     event_count INTEGER NOT NULL DEFAULT 1,
     opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     alert_after TIMESTAMPTZ,
     alerted_at TIMESTAMPTZ,
     last_fault_at TIMESTAMPTZ,
     resolved_at TIMESTAMPTZ,
     resolution TEXT,
     hold_active BOOLEAN NOT NULL DEFAULT FALSE,
     hold_released_by INTEGER REFERENCES users(id),
     hold_released_at TIMESTAMPTZ,
     rca JSONB,
     rca_status TEXT NOT NULL DEFAULT 'pending',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // One unresolved incident per kiosk and fault (or per store and fault class).
  `CREATE UNIQUE INDEX IF NOT EXISTS incidents_active_dedup_idx ON incidents (dedup_key) WHERE resolved_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS incidents_offline_dedup_idx ON incidents (dedup_key) WHERE occurred_offline`,
  `CREATE INDEX IF NOT EXISTS incidents_store_type_idx ON incidents (store_id, type, opened_at)`,
  `CREATE INDEX IF NOT EXISTS incidents_status_idx ON incidents (status, alert_after)`,

  `CREATE TABLE IF NOT EXISTS incident_timeline (
     id BIGSERIAL PRIMARY KEY,
     incident_id INTEGER NOT NULL REFERENCES incidents(id),
     at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     kind TEXT NOT NULL,
     detail JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS incident_timeline_incident_idx ON incident_timeline (incident_id, at)`,

  `CREATE TABLE IF NOT EXISTS notification_outbox (
     id BIGSERIAL PRIMARY KEY,
     incident_id INTEGER NOT NULL REFERENCES incidents(id),
     channel TEXT NOT NULL,
     notification_type TEXT NOT NULL,
     idempotency_key TEXT NOT NULL UNIQUE,
     status TEXT NOT NULL DEFAULT 'pending',
     attempts INTEGER NOT NULL DEFAULT 0,
     ambiguous BOOLEAN NOT NULL DEFAULT FALSE,
     provider_ref TEXT,
     last_error TEXT,
     next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     last_attempt_at TIMESTAMPTZ,
     delivered_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS notification_outbox_due_idx ON notification_outbox (status, next_attempt_at)`,

  `CREATE TABLE IF NOT EXISTS prediction_signals (
     id BIGSERIAL PRIMARY KEY,
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     signal_type TEXT NOT NULL,
     score REAL,
     fired_at TIMESTAMPTZ NOT NULL,
     details JSONB,
     matched_incident_id INTEGER REFERENCES incidents(id),
     lead_time_sec INTEGER,
     outcome TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS prediction_signals_kiosk_idx ON prediction_signals (kiosk_id, fired_at)`,

  // ---------- phase 2: existing inputs (POS API, log watcher, uploads) on the durable pipeline ----------
  // One mapping per external store/kiosk name pair and source type ('any' applies to every source).
  `CREATE UNIQUE INDEX IF NOT EXISTS source_identity_map_key_idx
     ON source_identity_map (source_type, COALESCE(external_store, ''), COALESCE(external_kiosk, ''))`,
  `CREATE TABLE IF NOT EXISTS source_events (
     id BIGSERIAL PRIMARY KEY,
     event_id UUID NOT NULL UNIQUE,
     source_type TEXT NOT NULL,
     external_store TEXT,
     external_kiosk TEXT,
     kiosk_id INTEGER REFERENCES kiosks(id),
     store_id INTEGER REFERENCES stores(id),
     mapping TEXT NOT NULL,
     delivery TEXT NOT NULL,
     type TEXT NOT NULL,
     severity TEXT,
     message TEXT,
     observed_at TIMESTAMPTZ NOT NULL,
     received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     payload JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS source_events_unmapped_idx ON source_events (external_store, external_kiosk) WHERE mapping = 'unmapped'`,
  `CREATE INDEX IF NOT EXISTS source_events_kiosk_idx ON source_events (kiosk_id, received_at)`,
  `CREATE INDEX IF NOT EXISTS source_events_received_idx ON source_events (received_at)`,

  // ---------- phase 3: guarded self-healing (plan §3, §4, §5) ----------
  `ALTER TABLE kiosks
     ADD COLUMN IF NOT EXISTS maintenance_until TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS breaker_open_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS breaker_reason TEXT,
     ADD COLUMN IF NOT EXISTS last_validation JSONB,
     ADD COLUMN IF NOT EXISTS last_validation_at TIMESTAMPTZ`,

  // One playbook per incident type. Every playbook starts in dry run (plan §6 phase 3).
  `CREATE TABLE IF NOT EXISTS playbooks (
     id SERIAL PRIMARY KEY,
     name TEXT NOT NULL,
     incident_type TEXT NOT NULL UNIQUE,
     scenario TEXT,
     action TEXT NOT NULL,
     params JSONB NOT NULL DEFAULT '{}'::jsonb,
     validation JSONB NOT NULL DEFAULT '{}'::jsonb,
     approval_mode TEXT NOT NULL DEFAULT 'approval',
     requires_payment_lock BOOLEAN NOT NULL DEFAULT TRUE,
     correlation_delay_sec INTEGER NOT NULL DEFAULT 90,
     max_attempts INTEGER NOT NULL DEFAULT 1,
     cooldown_sec INTEGER NOT NULL DEFAULT 600,
     result_timeout_sec INTEGER NOT NULL DEFAULT 120,
     approval_timeout_min INTEGER NOT NULL DEFAULT 15,
     payment_retry_sec INTEGER NOT NULL DEFAULT 120,
     enabled BOOLEAN NOT NULL DEFAULT TRUE,
     dry_run BOOLEAN NOT NULL DEFAULT TRUE,
     updated_by INTEGER REFERENCES users(id),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `INSERT INTO playbooks (name, incident_type, scenario, action, params, validation, approval_mode, requires_payment_lock,
                         correlation_delay_sec, result_timeout_sec)
   VALUES
     ('Restart the kiosk app (crash)', 'app_crash', 'S1', 'restart_app', '{"app": "kiosk-app"}', '{"timeout_sec": 60}', 'auto', TRUE, 90, 120),
     ('Restart the kiosk app (not responding)', 'app_freeze', 'S2', 'restart_app', '{"app": "kiosk-app"}', '{"timeout_sec": 60}', 'approval', TRUE, 90, 120),
     ('Restart the print spooler', 'spooler_stopped', 'S4a', 'restart_spooler', '{}', '{"timeout_sec": 90, "test_receipt": true}', 'auto', TRUE, 30, 180),
     ('Printer fault: store staff', 'printer_fault', 'S4b', 'none', '{}', '{}', 'never', FALSE, 0, 120),
     ('Clear stuck print jobs', 'print_jobs_stuck', 'S4c', 'clear_print_queue', '{}', '{"timeout_sec": 90, "test_receipt": true}', 'approval', TRUE, 30, 180)
   ON CONFLICT (incident_type) DO NOTHING`,

  `CREATE TABLE IF NOT EXISTS recovery_executions (
     id SERIAL PRIMARY KEY,
     kind TEXT NOT NULL DEFAULT 'playbook',
     incident_id INTEGER REFERENCES incidents(id),
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     store_id INTEGER REFERENCES stores(id),
     playbook_id INTEGER REFERENCES playbooks(id),
     attempt INTEGER,
     status TEXT NOT NULL,
     skip_reason TEXT,
     requested_by TEXT NOT NULL DEFAULT 'system',
     requested_by_user INTEGER REFERENCES users(id),
     approved_by INTEGER REFERENCES users(id),
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     started_at TIMESTAMPTZ,
     finished_at TIMESTAMPTZ,
     payment_wait_started_at TIMESTAMPTZ,
     result TEXT,
     evidence JSONB,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS recovery_executions_incident_idx ON recovery_executions (incident_id)`,
  `CREATE INDEX IF NOT EXISTS recovery_executions_kiosk_idx ON recovery_executions (kiosk_id, created_at)`,

  // One row per signed command (plan §4 recovery_steps): the full trail of what the agent checked.
  `CREATE TABLE IF NOT EXISTS recovery_steps (
     id BIGSERIAL PRIMARY KEY,
     execution_id INTEGER NOT NULL REFERENCES recovery_executions(id),
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     seq INTEGER NOT NULL DEFAULT 1,
     action TEXT NOT NULL,
     params JSONB NOT NULL DEFAULT '{}'::jsonb,
     status TEXT NOT NULL DEFAULT 'queued',
     not_before TIMESTAMPTZ,
     nonce TEXT UNIQUE,
     issued_at TIMESTAMPTZ,
     expires_at TIMESTAMPTZ,
     payload TEXT,
     signature TEXT,
     sent_at TIMESTAMPTZ,
     claimed_at TIMESTAMPTZ,
     lock_request_id TEXT,
     lock_acquired_at TIMESTAMPTZ,
     lock_released_at TIMESTAMPTZ,
     begin_checked_at TIMESTAMPTZ,
     begin_result TEXT,
     in_flight_at TIMESTAMPTZ,
     go_expires_at TIMESTAMPTZ,
     payment_check JSONB,
     precheck_result JSONB,
     result_deadline TIMESTAMPTZ,
     result TEXT,
     result_received_at TIMESTAMPTZ,
     late BOOLEAN NOT NULL DEFAULT FALSE,
     output JSONB,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS recovery_steps_kiosk_status_idx ON recovery_steps (kiosk_id, status)`,
  // At most one in-flight action per kiosk (plan §3 "When an action is in-flight").
  `CREATE UNIQUE INDEX IF NOT EXISTS recovery_steps_one_in_flight_idx ON recovery_steps (kiosk_id) WHERE status = 'in_flight'`,

  `CREATE TABLE IF NOT EXISTS approvals (
     id SERIAL PRIMARY KEY,
     execution_id INTEGER NOT NULL UNIQUE REFERENCES recovery_executions(id),
     requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     expires_at TIMESTAMPTZ NOT NULL,
     context JSONB,
     decision TEXT,
     decided_by INTEGER REFERENCES users(id),
     decided_at TIMESTAMPTZ,
     reason TEXT
   )`,

  `CREATE TABLE IF NOT EXISTS service_returns (
     id SERIAL PRIMARY KEY,
     kiosk_id INTEGER NOT NULL REFERENCES kiosks(id),
     incident_id INTEGER REFERENCES incidents(id),
     execution_id INTEGER REFERENCES recovery_executions(id),
     released_by TEXT NOT NULL,
     released_by_user INTEGER REFERENCES users(id),
     validation_result JSONB,
     validated_at TIMESTAMPTZ,
     released_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
];

export async function ensureKioskSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const statement of KIOSK_SCHEMA_STATEMENTS) {
      await client.query(statement);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
