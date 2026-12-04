import { pool } from "../../database/db.js";
import { thresholdsFrom } from "./rules.js";

/**
 * S5 per-device baselines (plan §6 phase 4): mean and standard deviation of each kiosk's CPU and
 * memory over its own live samples (7 days by default). A baseline is used only once it's warm:
 * at least 24 hours of data and 20 samples. Replayed samples are history and aren't included.
 */
export async function computeBaselines(kioskId?: number): Promise<number> {
  const kiosks = await pool.query(
    `SELECT k.id, mp.thresholds FROM kiosks k LEFT JOIN monitoring_profiles mp ON mp.id = k.monitoring_profile_id
      WHERE k.device_uid IS NOT NULL ${kioskId ? "AND k.id = $1" : ""}`,
    kioskId ? [kioskId] : [],
  );
  let n = 0;
  for (const k of kiosks.rows) {
    const t = thresholdsFrom(k.thresholds);
    const r = await pool.query(
      `SELECT AVG(cpu) AS cpu_mean, STDDEV_SAMP(cpu) AS cpu_sd, COUNT(cpu)::int AS cpu_n,
              AVG(mem) AS mem_mean, STDDEV_SAMP(mem) AS mem_sd, COUNT(mem)::int AS mem_n,
              MIN(observed_at) AS first_at, MAX(observed_at) AS last_at
         FROM telemetry_samples
        WHERE kiosk_id = $1 AND delivery = 'live' AND observed_at > NOW() - make_interval(days => $2)`,
      [k.id, t.baseline_days],
    );
    const s = r.rows[0];
    const spanHours = s.first_at && s.last_at ? (new Date(s.last_at).getTime() - new Date(s.first_at).getTime()) / 3_600_000 : 0;
    for (const m of ["cpu", "mem"] as const) {
      const count = Number(s[`${m}_n`] ?? 0);
      if (count < 2) continue;
      const warm = spanHours >= t.baseline_warmup_hours && count >= 20;
      await pool.query(
        `INSERT INTO kiosk_baselines (kiosk_id, metric, mean, sd, n, first_at, last_at, warm, computed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (kiosk_id, metric) DO UPDATE
           SET mean = EXCLUDED.mean, sd = EXCLUDED.sd, n = EXCLUDED.n, first_at = EXCLUDED.first_at,
               last_at = EXCLUDED.last_at, warm = EXCLUDED.warm, computed_at = NOW()`,
        [k.id, m, Number(s[`${m}_mean`]), Number(s[`${m}_sd`] ?? 0), count, s.first_at, s.last_at, warm],
      );
      n++;
    }
  }
  return n;
}

let started = false;

export function startBaselineJob() {
  if (started) return;
  started = true;
  const run = () => computeBaselines().catch((e) => console.error("❌ [Baselines] Recompute failed:", e));
  setTimeout(run, 30_000);
  setInterval(run, 10 * 60_000);
}
