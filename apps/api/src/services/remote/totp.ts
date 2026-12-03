import { createHmac, randomBytes } from "crypto";
import { pool } from "../../database/db.js";

/**
 * Authenticator codes (TOTP, RFC 6238: SHA-1, 6 digits, 30 s) for the step-up check before a remote
 * desktop session (plan §6 phase 4d, D10; PCI DSS v4.0 requirement 8.4.3). A code works once: the
 * last accepted time step is stored and nothing at or before it is accepted again.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SEC = 30;
const ISSUER = "StackLens";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let j = 0; j < clean.length; j++) {
    const c = clean[j];
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error("bad base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpAt(secret: string, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

/** The time step a code matches (now, or one step either side), or null. */
function matchCounter(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const c = Math.floor(now / 1000 / STEP_SEC);
  for (const d of [0, -1, 1]) if (totpAt(secret, c + d) === code) return c + d;
  return null;
}

export async function mfaStatus(userId: number) {
  const r = await pool.query(`SELECT confirmed_at FROM user_mfa WHERE user_id = $1`, [userId]);
  return { enrolled: !!r.rows[0]?.confirmed_at };
}

/** Starts (or restarts) enrolment: a new secret, unconfirmed until a code from it is checked. */
export async function startEnrolment(userId: number, username: string) {
  const st = await mfaStatus(userId);
  if (st.enrolled) return null;
  const secret = base32Encode(randomBytes(20));
  await pool.query(
    `INSERT INTO user_mfa (user_id, secret) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, confirmed_at = NULL, last_counter = NULL, created_at = NOW()`,
    [userId, secret],
  );
  const label = encodeURIComponent(`${ISSUER}:${username}`);
  return { secret, otpauth_uri: `otpauth://totp/${label}?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=${STEP_SEC}` };
}

/**
 * Checks a code and uses it up. For an unconfirmed secret, a good code confirms enrolment.
 * Returns why it failed, or null.
 */
export async function useCode(userId: number, code: string, opts: { confirming?: boolean } = {}): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(`SELECT secret, confirmed_at, last_counter FROM user_mfa WHERE user_id = $1 FOR UPDATE`, [userId]);
    const row = r.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return "not_enrolled";
    }
    if (!opts.confirming && !row.confirmed_at) {
      await client.query("ROLLBACK");
      return "not_enrolled";
    }
    const counter = matchCounter(row.secret, String(code ?? "").trim());
    if (counter === null) {
      await client.query("ROLLBACK");
      return "wrong_code";
    }
    if (row.last_counter !== null && counter <= Number(row.last_counter)) {
      await client.query("ROLLBACK");
      return "code_already_used";
    }
    await client.query(`UPDATE user_mfa SET last_counter = $2, confirmed_at = COALESCE(confirmed_at, NOW()) WHERE user_id = $1`, [userId, counter]);
    await client.query("COMMIT");
    return null;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
