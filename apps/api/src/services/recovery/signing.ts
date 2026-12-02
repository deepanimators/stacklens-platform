import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "crypto";
import fs from "fs";
import path from "path";

/**
 * Ed25519 command signing (plan §3 "Signed, expiring, single-use commands").
 *
 * The private key comes from STACKLENS_COMMAND_SIGNING_KEY (a PKCS#8 PEM, or its base64), or from
 * the key file (STACKLENS_COMMAND_KEY_FILE, default data/keys/command-signing-ed25519.pem). If
 * neither exists, a key is generated and written to the key file (mode 0600). Agents pin the
 * public key at enrolment.
 */

let privateKey: KeyObject | null = null;
let publicKeyRaw: string | null = null;

function keyFile(): string {
  return path.resolve(process.env.STACKLENS_COMMAND_KEY_FILE || "data/keys/command-signing-ed25519.pem");
}

function loadKey(): KeyObject {
  if (privateKey) return privateKey;
  const fromEnv = process.env.STACKLENS_COMMAND_SIGNING_KEY?.trim();
  if (fromEnv) {
    const pem = fromEnv.includes("BEGIN") ? fromEnv : Buffer.from(fromEnv, "base64").toString("utf8");
    privateKey = createPrivateKey(pem);
  } else {
    const file = keyFile();
    if (fs.existsSync(file)) {
      privateKey = createPrivateKey(fs.readFileSync(file, "utf8"));
    } else {
      const { privateKey: generated } = generateKeyPairSync("ed25519");
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, generated.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
      console.log(`🔑 [Recovery] Generated a command signing key in ${file}`);
      privateKey = generated;
    }
  }
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Command signing key must be Ed25519");
  return privateKey;
}

/** The raw 32-byte public key, base64. Agents pin this at enrolment. */
export function commandPublicKey(): string {
  if (publicKeyRaw) return publicKeyRaw;
  const spki = createPublicKey(loadKey()).export({ type: "spki", format: "der" });
  publicKeyRaw = Buffer.from(spki.subarray(spki.length - 32)).toString("base64");
  return publicKeyRaw;
}

export interface CommandBody {
  v: 1;
  command_id: number;
  device_uid: string;
  action: string;
  params: Record<string, unknown>;
  /** The detection check the agent re-runs before acting (the incident type). */
  check: string | null;
  requires_payment_lock: boolean;
  validation: Record<string, unknown>;
  issued_at: string;
  expires_at: string;
  nonce: string;
}

/** First 16 characters of a base64 public key: how agents and the UI name a key. */
export const keyFingerprint = (raw: string) => raw.slice(0, 16);

// ---------- rotation (plan §6 phase 4, hardening) ----------

/**
 * A signed handover: the old key signs the new public key, so an agent that pinned the old key can
 * switch to the new one without trusting anything else. Handovers are kept as a chain, so an agent
 * that missed several rotations can follow them in order.
 */
export interface KeyHandover {
  payload: string; // base64 JSON: { v, kind, old_public_key, new_public_key, issued_at }
  signature: string; // by the old key, over the payload bytes
}

function handoverFile(): string {
  return keyFile().replace(/\.pem$/, "") + "-handovers.json";
}

let handovers: KeyHandover[] | null = null;

export function commandKeyHandovers(): KeyHandover[] {
  if (handovers) return handovers;
  try {
    handovers = JSON.parse(fs.readFileSync(handoverFile(), "utf8")) as KeyHandover[];
  } catch {
    handovers = [];
  }
  return handovers;
}

function writeAtomic(file: string, data: string) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Generates a new signing key, keeps the old one as `<file>.prev.pem`, and appends a handover signed
 * by the old key. Not available when the key comes from STACKLENS_COMMAND_SIGNING_KEY: rotate it there.
 */
export function rotateCommandKey(): { old_fp: string; new_fp: string } {
  if (process.env.STACKLENS_COMMAND_SIGNING_KEY?.trim()) {
    throw Object.assign(new Error("The signing key comes from STACKLENS_COMMAND_SIGNING_KEY; rotate it there"), { status: 409 });
  }
  const oldKey = loadKey();
  const oldPub = commandPublicKey();
  const { privateKey: next } = generateKeyPairSync("ed25519");
  const spki = createPublicKey(next).export({ type: "spki", format: "der" });
  const newPub = Buffer.from(spki.subarray(spki.length - 32)).toString("base64");
  const body = { v: 1, kind: "command_key_handover", old_public_key: oldPub, new_public_key: newPub, issued_at: new Date().toISOString() };
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  const h: KeyHandover = { payload: bytes.toString("base64"), signature: sign(null, bytes, oldKey).toString("base64") };
  const file = keyFile();
  writeAtomic(`${file.replace(/\.pem$/, "")}.prev.pem`, String(oldKey.export({ type: "pkcs8", format: "pem" })));
  writeAtomic(handoverFile(), JSON.stringify([...commandKeyHandovers(), h], null, 2));
  writeAtomic(file, String(next.export({ type: "pkcs8", format: "pem" })));
  privateKey = next;
  publicKeyRaw = newPub;
  handovers = null;
  return { old_fp: keyFingerprint(oldPub), new_fp: keyFingerprint(newPub) };
}

/** Signs the exact payload bytes, so the agent never has to re-serialise JSON to verify. */
export function signCommand(body: CommandBody): { payload: string; signature: string } {
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  return { payload: bytes.toString("base64"), signature: sign(null, bytes, loadKey()).toString("base64") };
}
