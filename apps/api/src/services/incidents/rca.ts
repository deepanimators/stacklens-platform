import { pool } from "../../database/db.js";
import { suggestor } from "../suggestor.js";

/**
 * Attaches the existing RAG/AI suggestor's root-cause suggestion to new incidents (plan §6 phase 2).
 * Advisory only: it never changes a decision (plan §5 rule 11).
 */

const RCA_TIMEOUT_MS = 60_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`RCA timed out after ${ms / 1000} s`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

export async function runNextRca(): Promise<boolean> {
  // Claim one incident; a run that stalled (process restart) is picked up again after 5 minutes.
  const claim = await pool.query(
    `UPDATE incidents SET rca_status = 'running', updated_at = NOW()
      WHERE id = (
        SELECT id FROM incidents
         WHERE status = 'open' AND NOT occurred_offline AND parent_incident_id IS NULL
           AND (rca_status = 'pending' OR (rca_status = 'running' AND updated_at < NOW() - INTERVAL '5 minutes'))
         ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, title, type, severity, details, scope`,
  );
  const inc = claim.rows[0];
  if (!inc) return false;

  try {
    const lines: string[] = inc.details?.recent_lines ?? [];
    const message = lines[0] ?? inc.title;
    const fullText = [inc.title, ...lines, JSON.stringify(inc.details ?? {})].join("\n");
    const suggestion = await withTimeout(
      suggestor.getSuggestion({
        id: 0,
        fileId: null,
        lineNumber: 0,
        timestamp: new Date(),
        severity: inc.severity === "warning" ? "medium" : inc.severity,
        errorType: inc.type,
        message,
        fullText,
        pattern: null,
        resolved: false,
      } as any),
      RCA_TIMEOUT_MS,
    );
    if (suggestion.source === "fallback" && !suggestion.confidence) {
      // The suggestor's generic fallback isn't a suggestion; don't put it in alerts.
      throw new Error("No AI suggestion available (no model, RAG match or AI provider answered)");
    }
    const rca = {
      source: suggestion.source,
      confidence: suggestion.confidence,
      rootCause: suggestion.rootCause,
      resolutionSteps: (suggestion.resolutionSteps ?? []).slice(0, 5),
      preventionMeasures: (suggestion.preventionMeasures ?? []).slice(0, 3),
      priority: suggestion.priority,
      generated_at: new Date().toISOString(),
    };
    await pool.query(`UPDATE incidents SET rca = $2, rca_status = 'done', updated_at = NOW() WHERE id = $1`, [inc.id, rca]);
    await pool.query(`INSERT INTO incident_timeline (incident_id, kind, detail) VALUES ($1, 'rca_attached', $2)`, [
      inc.id,
      { source: rca.source, confidence: rca.confidence },
    ]);
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 300);
    await pool.query(`UPDATE incidents SET rca_status = 'failed', rca = $2, updated_at = NOW() WHERE id = $1`, [inc.id, { error: message }]);
    console.warn(`⚠️ [RCA] Incident ${inc.id}: ${message}`);
  }
  return true;
}

let started = false;

export function startRcaWorker() {
  if (started) return;
  started = true;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      while (await runNextRca()) {
        /* one at a time */
      }
    } catch (err) {
      console.error("❌ [RCA] Cycle failed:", err);
    } finally {
      busy = false;
    }
  }, 3000);
}
