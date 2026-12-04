import type { Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "crypto";
import { authService } from "../services/auth-service.js";

/**
 * Deny-by-default access gate for every /api route (kiosk POC, plan §2).
 *
 * - Public routes: sign-in, sign-up, password reset and version info.
 * - Ingest routes: called by POS apps, not people. They need the shared
 *   `X-StackLens-Ingest-Key` header (env STACKLENS_INGEST_KEY) or a signed-in user.
 *   If no key is configured, they accept signed-in users only.
 * - Agent routes (/api/agent/*): passed through; the agent router checks the device key.
 * - Everything else needs a valid user token (`Authorization: Bearer <token>`).
 *
 * Individual routes keep their own checks (admin, permissions) on top of this.
 */

const PUBLIC_PREFIXES = ["/api/auth/"];
// Edge agent routes authenticate the device themselves (enrolment token or device key).
const DEVICE_PREFIXES = ["/api/agent/"];
const PUBLIC_ROUTES = new Set(["GET /api/version", "GET /api/health"]);

const INGEST_ROUTES = new Set([
  "POST /api/analytics/events",
  "POST /api/demo-events",
  "POST /api/info",
  "POST /api/error",
  "POST /api/checkout",
]);

export const INGEST_KEY_HEADER = "x-stacklens-ingest-key";

// Express matches routes case-insensitively and ignores a trailing slash, so the
// gate normalises the same way; otherwise "/API/..." or "/api/info/" could slip past.
function normalisedPath(req: Request): string {
  const p = req.path.toLowerCase();
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

function routeKey(req: Request): string {
  return `${req.method} ${normalisedPath(req)}`;
}

function hasValidIngestKey(req: Request): boolean {
  const expected = process.env.STACKLENS_INGEST_KEY;
  const given = req.get(INGEST_KEY_HEADER);
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function attachUser(req: Request): Promise<boolean> {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) return false;

  // Test mode mirrors the existing requireAuth behaviour in main-routes.
  if (process.env.NODE_ENV === "test") {
    if (!req.user) {
      req.user = { id: 1, email: "test@stacklens.app", username: "testuser", role: "admin" };
    }
    return true;
  }

  const decoded = authService.validateToken(token);
  if (!decoded) return false;
  const user = await authService.getUserById(decoded.userId);
  if (!user) return false;
  req.user = { id: user.id, email: user.email, username: user.username, role: user.role };
  return true;
}

export async function apiAccessGate(req: Request, res: Response, next: NextFunction) {
  const path = normalisedPath(req);
  if (!(path === "/api" || path.startsWith("/api/")) || req.method === "OPTIONS") return next();

  const key = routeKey(req);
  if (
    PUBLIC_ROUTES.has(key) ||
    PUBLIC_PREFIXES.some((p) => path.startsWith(p)) ||
    DEVICE_PREFIXES.some((p) => path.startsWith(p))
  ) {
    return next();
  }

  if (INGEST_ROUTES.has(key) && hasValidIngestKey(req)) return next();

  try {
    if (await attachUser(req)) return next();
  } catch (err) {
    console.error("API access gate error:", err);
  }
  res.status(401).json({ message: "Authentication required" });
}
