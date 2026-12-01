/**
 * Removes card data, personal data and secrets from free text (plan §6 phase 4).
 *
 * The edge agent redacts before anything leaves the kiosk (services/edge-agent/diagnostics.go uses
 * the same patterns). This is the server's second line: text from other inputs (POS API, log
 * watcher, uploads) and anything shown in an incident, an alert or an AI brief goes through it.
 */
const RULES: Array<[RegExp, string]> = [
  [/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|cvv2?|cvc|pin)\b(\s*[:=]\s*)("[^"]*"|\S+)/gi, "$1$2[redacted]"],
  [/%B\d{12,19}\^[^?]*\?/g, "[card]"],
  [/;\d{12,19}=\d+\?/g, "[card]"],
  // 13–19 digits, optionally grouped by spaces or dashes; masked whether or not the Luhn check passes.
  [/\b\d(?:[ -]?\d){12,18}\b/g, "[card]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\+\d[\d ()-]{7,}\d/g, "[phone]"],
];

export function redactText(s: string): string {
  let out = s;
  for (const [re, by] of RULES) out = out.replace(re, by);
  return out;
}

/** Redacts every string inside a JSON-like value. */
export function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redactText(v) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x)) as unknown as T;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = redactDeep(x);
    return out as T;
  }
  return v;
}
