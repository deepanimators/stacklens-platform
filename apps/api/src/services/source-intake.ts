import { createHash, randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { pool } from "../database/db.js";

/**
 * Durable intake for the inputs that aren't the edge agent: the POS event API, the server log
 * watcher, simulations and file uploads (plan §3 "Existing inputs use the same pipeline").
 *
 * - The event and its processing job are saved in one transaction before the sender gets a reply.
 * - A sender that passes `event_id` can retry safely: a known id is acknowledged without a new row.
 * - Store and kiosk come from `source_identity_map`, or an exact match with an enrolled kiosk's
 *   store and kiosk number. Anything else is saved as `unmapped` and listed for an admin to map;
 *   the app never guesses from `source` (an app name or file path).
 * - These inputs aren't authenticated by a device key, so they can raise alerts but never trigger
 *   a recovery action (plan §5 rule 14).
 */

export type SourceType = "pos_api" | "log_watcher" | "simulation" | "upload";
export const SOURCE_TYPES: SourceType[] = ["pos_api", "log_watcher", "simulation", "upload"];

/** Events older than this when they arrive are history only, like the agent's replayed items. */
const CURRENT_WINDOW_MS = 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER = new Set(["", "unknown", "null", "undefined", "n/a", "-"]);

export interface SourceEventInput {
  sourceType: SourceType;
  /** Sender's id for repeat-safe retries; one is generated if missing or invalid. */
  eventId?: unknown;
  externalStore?: unknown;
  externalKiosk?: unknown;
  type: string;
  severity?: string | null;
  message?: string | null;
  observedAt?: unknown;
  payload?: unknown;
  /** Always history only (uploaded files describe the past). */
  historyOnly?: boolean;
}

export interface SourceEventResult {
  eventId: string;
  duplicate: boolean;
  mapping: "mapped" | "unmapped";
  kioskId: number | null;
  delivery: "current" | "history";
}

function clean(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().slice(0, 100);
  return PLACEHOLDER.has(s.toLowerCase()) ? null : s;
}

/** Event types the rule engine acts on; everything else is stored for history and analytics. */
export function isActionableType(type: string): boolean {
  return type === "error";
}

export async function resolveSourceIdentity(
  client: PoolClient,
  sourceType: string,
  store: string | null,
  kiosk: string | null,
): Promise<{ kioskId: number; storeId: number | null } | null> {
  if (!store && !kiosk) return null;
  const mapped = await client.query(
    `SELECT m.kiosk_id, k.store_id FROM source_identity_map m JOIN kiosks k ON k.id = m.kiosk_id
      WHERE m.source_type IN ($1, 'any') AND COALESCE(m.external_store, '') = $2 AND COALESCE(m.external_kiosk, '') = $3
      ORDER BY (m.source_type = $1) DESC LIMIT 1`,
    [sourceType, store ?? "", kiosk ?? ""],
  );
  if (mapped.rows[0]) return { kioskId: mapped.rows[0].kiosk_id, storeId: mapped.rows[0].store_id };
  if (!store || !kiosk) return null;
  const exact = await client.query(
    `SELECT k.id, k.store_id FROM kiosks k JOIN stores s ON s.id = k.store_id
      WHERE s.store_number = $1 AND k.kiosk_number = $2 AND k.device_uid IS NOT NULL`,
    [store, kiosk],
  );
  return exact.rows.length === 1 ? { kioskId: exact.rows[0].id, storeId: exact.rows[0].store_id } : null;
}

export async function recordSourceEvent(input: SourceEventInput): Promise<SourceEventResult> {
  const eventId = typeof input.eventId === "string" && UUID_RE.test(input.eventId) ? input.eventId.toLowerCase() : randomUUID();
  const store = clean(input.externalStore);
  const kiosk = clean(input.externalKiosk);
  const received = new Date();
  const parsed = input.observedAt ? new Date(String(input.observedAt)) : received;
  const observed = Number.isNaN(parsed.getTime()) ? received : parsed;
  const delivery: "current" | "history" =
    input.historyOnly || Math.abs(received.getTime() - observed.getTime()) > CURRENT_WINDOW_MS ? "history" : "current";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const identity = await resolveSourceIdentity(client, input.sourceType, store, kiosk);
    const mapping = identity ? "mapped" : "unmapped";
    const ins = await client.query(
      `INSERT INTO source_events (event_id, source_type, external_store, external_kiosk, kiosk_id, store_id, mapping,
                                  delivery, type, severity, message, observed_at, received_at, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (event_id) DO NOTHING RETURNING id`,
      [
        eventId, input.sourceType, store, kiosk, identity?.kioskId ?? null, identity?.storeId ?? null, mapping,
        delivery, input.type.slice(0, 40), input.severity?.toLowerCase().slice(0, 20) ?? null,
        input.message?.slice(0, 2000) ?? null, observed, received, input.payload ?? null,
      ],
    );
    const duplicate = ins.rowCount === 0;
    if (!duplicate && identity && delivery === "current" && isActionableType(input.type)) {
      await client.query(`INSERT INTO processing_jobs (event_id, kiosk_id, kind) VALUES ($1, $2, 'source_event')`, [
        eventId,
        identity.kioskId,
      ]);
    }
    await client.query("COMMIT");
    return { eventId, duplicate, mapping, kioskId: identity?.kioskId ?? null, delivery };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** A stable UUID for one log line (file, line number, text), so re-reading a file never duplicates it. */
export function logLineEventId(file: string, lineNumber: unknown, line: string): string {
  const h = createHash("sha256").update(`${file}\n${lineNumber ?? ""}\n${line}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Pulls "store=… kiosk=…" out of a log line (the format the POS demo and reference app write). */
export function identityFromLogLine(line: string): { store: string | null; kiosk: string | null } {
  const store = line.match(/\bstore(?:_?(?:id|number))?[=:]\s*([A-Za-z0-9._-]+)/i)?.[1] ?? null;
  const kiosk = line.match(/\bkiosk(?:_?(?:id|number))?[=:]\s*([A-Za-z0-9._-]+)/i)?.[1] ?? null;
  return { store, kiosk };
}

/**
 * Maps an external store/kiosk pair to an enrolled kiosk and attaches the events already saved as
 * unmapped. Those stay history: mapping never opens incidents for past events.
 */
export async function mapSource(
  sourceType: string,
  externalStore: string | null,
  externalKiosk: string | null,
  kioskId: number,
  userId: number | null,
): Promise<{ mappingId: number; eventsAttached: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const kiosk = await client.query(`SELECT id, store_id FROM kiosks WHERE id = $1`, [kioskId]);
    if (!kiosk.rows[0]) throw Object.assign(new Error("Unknown kiosk"), { status: 404 });
    const m = await client.query(
      `INSERT INTO source_identity_map (source_type, external_store, external_kiosk, kiosk_id, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (source_type, COALESCE(external_store, ''), COALESCE(external_kiosk, ''))
       DO UPDATE SET kiosk_id = EXCLUDED.kiosk_id, created_by = EXCLUDED.created_by, created_at = NOW()
       RETURNING id`,
      [sourceType, externalStore, externalKiosk, kioskId, userId],
    );
    const attached = await client.query(
      `UPDATE source_events SET kiosk_id = $1, store_id = $2, mapping = 'mapped'
        WHERE mapping = 'unmapped' AND ($3 = 'any' OR source_type = $3)
          AND COALESCE(external_store, '') = COALESCE($4, '') AND COALESCE(external_kiosk, '') = COALESCE($5, '')`,
      [kioskId, kiosk.rows[0].store_id, sourceType, externalStore, externalKiosk],
    );
    await client.query("COMMIT");
    return { mappingId: m.rows[0].id, eventsAttached: attached.rowCount ?? 0 };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
