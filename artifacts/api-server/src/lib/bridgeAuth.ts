import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { logger } from "./logger";

/**
 * Leo bridge machine auth (spec §1). Render env stores only SHA-256 hex hashes
 * of bearer tokens, comma-separated for rotation ("current,next").
 */
export const READ_HASH_ENV = "LEO_BRIDGE_READ_TOKEN_HASH";
export const ENABLED_ENV = "LEO_BRIDGE_ENABLED";

const HEX64 = /^[0-9a-f]{64}$/;

export function parseHashList(raw: string | undefined): Buffer[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map(v => v.trim().toLowerCase().replace(/^sha256:/, ""))
    .filter(v => HEX64.test(v))
    .map(v => Buffer.from(v, "hex"));
}

export function bearerToken(req: Request): string | null {
  const match = req.header("authorization")?.match(/^Bearer\s+([^\s,]+)\s*$/i);
  return match?.[1] ?? null;
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest();

/**
 * Returns a non-secret token id ("read:<first 8 hex of hash>") when the token
 * matches one of the hashes. Compares against every hash with timingSafeEqual
 * and no early exit.
 */
export function matchToken(token: string | null, hashes: Buffer[]): string | null {
  if (!token || hashes.length === 0) return null;
  const digest = sha256(token);
  let matched: Buffer | null = null;
  for (const hash of hashes) {
    if (hash.length === digest.length && timingSafeEqual(hash, digest) && !matched) matched = hash;
  }
  return matched ? matched.toString("hex").slice(0, 8) : null;
}

export function bridgeEnabledFlag(): boolean {
  const raw = process.env[ENABLED_ENV]?.trim().toLowerCase();
  return !(raw === "false" || raw === "0" || raw === "off" || raw === "no");
}

/** Fixed-window limiter keyed by an arbitrary id (token id or socket address). */
export function createKeyedLimiter(limit: number, windowMs = 60_000, maxKeys = 1_000) {
  const windows = new Map<string, { count: number; until: number }>();
  return (key: string): { ok: true } | { ok: false; retryAfterSec: number } => {
    const now = Date.now();
    for (const [k, entry] of windows) if (entry.until <= now) windows.delete(k);
    let entry = windows.get(key);
    if (!entry) {
      if (windows.size >= maxKeys) return { ok: false, retryAfterSec: Math.ceil(windowMs / 1_000) };
      entry = { count: 0, until: now + windowMs };
      windows.set(key, entry);
    }
    if (entry.count >= limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entry.until - now) / 1_000)) };
    entry.count += 1;
    return { ok: true };
  };
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 10_000 ? n : fallback;
}

export interface BridgeAuthLocals { bridgeTokenId?: string }

/**
 * Bridge gate, in order: kill switch / unconfigured → 503; per-IP limiter →
 * 429; missing or wrong token → 401; non-GET with read scope → 403;
 * per-token limiter → 429. Writes one audit log line per request (never
 * headers, bodies, query strings or tokens).
 */
export function createBridgeGate(): RequestHandler {
  const perToken = createKeyedLimiter(positiveInt(process.env.LEO_BRIDGE_RATE_LIMIT_PER_MIN, 60));
  const perIp = createKeyedLimiter(positiveInt(process.env.LEO_BRIDGE_IP_LIMIT_PER_MIN, 120));
  return (req, res, next) => {
    const started = Date.now();
    const locals = res.locals as BridgeAuthLocals;
    res.once("finish", () => {
      logger.info({
        bridgeAudit: {
          tokenId: locals.bridgeTokenId ? `read:${locals.bridgeTokenId}` : bearerToken(req) ? "invalid" : "anonymous",
          method: req.method,
          path: `${req.baseUrl}${req.path}`,
          status: res.statusCode,
          ms: Date.now() - started,
        },
      }, "bridge.audit");
    });
    res.setHeader("Cache-Control", "no-store");

    if (!bridgeEnabledFlag()) { res.status(503).json({ error: "Bridge is disabled", code: "bridge_disabled" }); return; }
    const hashes = parseHashList(process.env[READ_HASH_ENV]);
    if (hashes.length === 0) { res.status(503).json({ error: "Bridge auth is not configured", code: "bridge_unconfigured" }); return; }

    const ipCheck = perIp(req.socket.remoteAddress ?? "unknown");
    if (!ipCheck.ok) return tooMany(res, ipCheck.retryAfterSec);

    const tokenId = matchToken(bearerToken(req), hashes);
    if (!tokenId) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="leo-bridge"');
      res.status(401).json({ error: "Bridge authorization required", code: "unauthorized" });
      return;
    }
    locals.bridgeTokenId = tokenId;

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("WWW-Authenticate", 'Bearer realm="leo-bridge", error="insufficient_scope", scope="command"');
      res.status(403).json({ error: "This token has read scope only", code: "insufficient_scope" });
      return;
    }

    const tokenCheck = perToken(tokenId);
    if (!tokenCheck.ok) return tooMany(res, tokenCheck.retryAfterSec);
    next();
  };
}

function tooMany(res: Response, retryAfterSec: number): void {
  res.setHeader("Retry-After", String(retryAfterSec));
  res.status(429).json({ error: "Too many requests", code: "rate_limited" });
}

/**
 * Owner/Leo-only gate for /api/debug. Accepts the bridge read token
 * (Authorization: Bearer) or the existing X-Executive-Key. Fails closed (503)
 * when neither credential is configured on the server.
 *
 * DEBUG_PUBLIC_CHECKS=true is an explicit opt-out that keeps the two
 * source-check routes the shipped app calls anonymously (POST /typecheck,
 * POST /repository-preflight) open; build-status stays protected.
 */
export const requireDebugAuth: RequestHandler = (req, res, next) => {
  const publicChecks = process.env.DEBUG_PUBLIC_CHECKS?.trim().toLowerCase() === "true";
  if (publicChecks && req.method === "POST" && (req.path === "/typecheck" || req.path === "/repository-preflight")) {
    next();
    return;
  }
  const hashes = parseHashList(process.env[READ_HASH_ENV]);
  const execKey = process.env.LEO_EXECUTIVE_KEY;
  if (hashes.length === 0 && !execKey) {
    res.status(503).json({ error: "Debug authorization is not configured" });
    return;
  }
  if (matchToken(bearerToken(req), hashes)) { next(); return; }
  const provided = req.header("x-executive-key");
  if (execKey && provided && timingSafeEqual(sha256(provided), sha256(execKey))) { next(); return; }
  res.status(401).json({ error: "Owner authorization required" });
};
