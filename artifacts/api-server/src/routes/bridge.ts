import { Router, type IRouter, type Request, type Response } from "express";
import { createBridgeGate, bridgeEnabledFlag, ENABLED_ENV, READ_HASH_ENV } from "../lib/bridgeAuth";
import { readLogs, LEVELS, type LogLevelName } from "../lib/logBuffer";
import { redactText, safeUrl, isSet, SECRET_NAME_PATTERN } from "../lib/redact";
import { hasXaiKey } from "../lib/xaiKey";
import { getCouncilSessionStats } from "./councilRoom";

/**
 * Leo bridge v1, slice 1: read-only. See docs/leo-bridge.md.
 * No command, write, flag or build endpoints live here.
 */
export const BRIDGE_VERSION = 1;
const STARTED_AT = Date.now();
const DEFAULT_TEXT_MODEL = "grok-4.7";

/** Secrets reported as booleans only. Values are never read into a response. */
export const SECRET_ENV_NAMES = [
  "XAI_API_KEY",
  "LEO_EXECUTIVE_KEY",
  "LEO_MEMORY_TOKEN",
  READ_HASH_ENV,
  "EXPO_TOKEN",
  "GITHUB_DISPATCH_TOKEN",
  "RENDER_API_KEY",
  "DATABASE_URL",
] as const;

/** Non-secret env vars exposed by GET /config. URLs are reduced to scheme/host/path. */
const CONFIG_ALLOWLIST: Array<{ name: string; kind: "plain" | "url" }> = [
  { name: "NODE_ENV", kind: "plain" },
  { name: "LOG_LEVEL", kind: "plain" },
  { name: "PORT", kind: "plain" },
  { name: ENABLED_ENV, kind: "plain" },
  { name: "DEBUG_PUBLIC_CHECKS", kind: "plain" },
  { name: "RENDER_SERVICE_NAME", kind: "plain" },
  { name: "RENDER_GIT_BRANCH", kind: "plain" },
  { name: "RENDER_GIT_COMMIT", kind: "plain" },
  { name: "MIDDLEMAIN_APP_VERSION", kind: "plain" },
  { name: "MIDDLEMAIN_IOS_BUILD", kind: "plain" },
  { name: "LEO_MEMORY_MACHINE_URL", kind: "url" },
  { name: "MEMORY_MACHINE_URL", kind: "url" },
  { name: "AIS_AND_EARS_URL", kind: "url" },
];

type Health = "up" | "down" | "unconfigured" | "configured" | "client-only";
interface ModuleState {
  id: string;
  kind: "model" | "memory" | "senses" | "persona" | "internal";
  name: string;
  baseUrl: string | null;
  health: Health;
  latencyMs: number | null;
  lastOkAt: string | null;
  checkedAt: string | null;
  credentials: Record<string, boolean>;
  capabilities: string[];
  note?: string;
}

const PING_TIMEOUT_MS = 800;
const PING_CACHE_MS = 60_000;
const pingCache = new Map<string, { at: number; ok: boolean; latencyMs: number | null; lastOkAt: string | null }>();

/** Health-checks GET <base>/healthz with a short timeout. Cached 60 s. No credentials are sent. */
async function ping(base: string): Promise<{ ok: boolean; latencyMs: number | null; lastOkAt: string | null; checkedAt: string }> {
  const cached = pingCache.get(base);
  if (cached && Date.now() - cached.at < PING_CACHE_MS) return { ...cached, checkedAt: new Date(cached.at).toISOString() };
  const started = Date.now();
  let ok = false;
  try {
    const url = new URL("healthz", base.endsWith("/") ? base : `${base}/`);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("unsupported protocol");
    const response = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
    ok = response.ok;
    await response.body?.cancel().catch(() => undefined);
  } catch {
    ok = false;
  }
  const latencyMs = ok ? Date.now() - started : null;
  const lastOkAt = ok ? new Date().toISOString() : cached?.lastOkAt ?? null;
  pingCache.set(base, { at: started, ok, latencyMs, lastOkAt });
  return { ok, latencyMs, lastOkAt, checkedAt: new Date(started).toISOString() };
}

function originOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try { return new URL(raw).origin; } catch { return null; }
}

async function remoteModule(base: ModuleState, healthBase: string | null): Promise<ModuleState> {
  if (!healthBase) return base;
  const result = await ping(healthBase);
  return { ...base, health: result.ok ? "up" : "down", latencyMs: result.latencyMs, lastOkAt: result.lastOkAt, checkedAt: result.checkedAt };
}

/** Module registry seeded from code (spec §3). Overrides via PUT arrive in a later slice. */
export async function getModules(): Promise<ModuleState[]> {
  // Health pings never carry credentials: userinfo, query and fragment are dropped.
  const clean = (raw: string | null | undefined) => { const u = safeUrl(raw ?? undefined); return u && u !== "invalid-url" ? u : null; };
  const memoryHealthBase = clean(process.env.MEMORY_MACHINE_URL?.trim()) ?? originOf(process.env.LEO_MEMORY_MACHINE_URL);
  const aisBase = clean(process.env.AIS_AND_EARS_URL?.trim());
  const blank = { latencyMs: null, lastOkAt: null, checkedAt: null };
  const [memory, ais] = await Promise.all([
    remoteModule({
      id: "memory-machine", kind: "memory", name: "Memory Machine",
      baseUrl: safeUrl(memoryHealthBase ?? undefined), health: "unconfigured", ...blank,
      credentials: { LEO_MEMORY_TOKEN: isSet("LEO_MEMORY_TOKEN") },
      capabilities: ["memory.search", "memory.recent", "memory.save"],
      ...(memoryHealthBase ? {} : { note: "Set MEMORY_MACHINE_URL (or LEO_MEMORY_MACHINE_URL) once Memory Machine is deployed." }),
    }, memoryHealthBase),
    remoteModule({
      id: "ais-and-ears", kind: "senses", name: "AIs & Ears",
      baseUrl: safeUrl(aisBase ?? undefined), health: "unconfigured", ...blank,
      credentials: {},
      capabilities: ["realtime.token"],
      ...(aisBase ? {} : { note: "Set AIS_AND_EARS_URL to health-check the worker. Event push arrives in a later slice." }),
    }, aisBase),
  ]);
  return [
    {
      id: "grok", kind: "model", name: "Grok (xAI)", baseUrl: "https://api.x.ai", ...blank,
      health: hasXaiKey() ? "configured" : "unconfigured",
      credentials: { XAI_API_KEY: hasXaiKey() },
      capabilities: ["chat"],
      note: "Not pinged, to avoid spending provider quota.",
    },
    memory,
    ais,
    {
      id: "crash-pad", kind: "persona", name: "Crash Pad", baseUrl: null, ...blank,
      health: "client-only", credentials: {}, capabilities: [],
      note: "Client of Memory Machine (craishpad app); no server to call.",
    },
    {
      id: "council-rooms", kind: "internal", name: "Council rooms", baseUrl: null, ...blank,
      health: "up", credentials: {}, capabilities: ["rooms", "ws"],
    },
  ];
}

function secretBooleans(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const name of SECRET_ENV_NAMES) out[name] = name === "XAI_API_KEY" ? hasXaiKey() : isSet(name);
  return out;
}

/** Serializes, then redacts the final JSON text as a last line of defense. */
function sendSafe(res: Response, body: unknown, status = 200): void {
  res.status(status).type("application/json").send(redactText(JSON.stringify(body)));
}

const router: IRouter = Router();
router.use(createBridgeGate());

router.get("/status", async (_req: Request, res: Response) => {
  const modules = await getModules();
  const uptimeSec = Math.round((Date.now() - STARTED_AT) / 1_000);
  const commit = process.env.RENDER_GIT_COMMIT?.trim() || null;
  sendSafe(res, {
    bridge: { version: BRIDGE_VERSION, enabled: bridgeEnabledFlag(), scope: "read" },
    app: {
      version: process.env.MIDDLEMAIN_APP_VERSION?.trim() || null,
      iosBuildNumber: process.env.MIDDLEMAIN_IOS_BUILD?.trim() || null,
      source: process.env.MIDDLEMAIN_APP_VERSION ? "env" : "unset",
      note: "EAS uses remote versioning; app.json is not a reliable source. Live EAS lookup arrives in a later slice.",
    },
    server: {
      commit: commit ? commit.slice(0, 12) : null,
      branch: process.env.RENDER_GIT_BRANCH?.trim() || null,
      service: process.env.RENDER_SERVICE_NAME?.trim() || null,
      nodeVersion: process.version,
      startedAt: new Date(STARTED_AT).toISOString(),
      uptimeSec,
      coldStart: uptimeSec < 120,
    },
    builds: { available: false, reason: "EAS build lookup not wired yet (slice 2)." },
    modules: modules.map(m => ({ id: m.id, kind: m.kind, health: m.health, latencyMs: m.latencyMs, lastOkAt: m.lastOkAt })),
    secrets: secretBooleans(),
    sessions: getCouncilSessionStats(),
  });
});

router.get("/config", (_req: Request, res: Response) => {
  const env: Record<string, string | null> = {};
  for (const { name, kind } of CONFIG_ALLOWLIST) {
    const raw = process.env[name];
    if (SECRET_NAME_PATTERN.test(name)) env[name] = raw ? "set" : "unset";
    else env[name] = kind === "url" ? safeUrl(raw) : raw?.slice(0, 200) ?? null;
  }
  for (const name of SECRET_ENV_NAMES) env[name] = secretBooleans()[name] ? "set" : "unset";
  sendSafe(res, {
    env,
    models: { text: DEFAULT_TEXT_MODEL },
    limits: {
      jsonBody: "400kb",
      grokChatPerMin: 20,
      executivePerMin: 60,
      debugPerMin: 12,
      bridgePerTokenPerMin: Number(process.env.LEO_BRIDGE_RATE_LIMIT_PER_MIN) || 60,
    },
    flags: {},
  });
});

router.get("/logs", (req: Request, res: Response) => {
  const level = typeof req.query.level === "string" ? req.query.level : undefined;
  if (level !== undefined && !(level in LEVELS)) { sendSafe(res, { error: "level must be one of trace|debug|info|warn|error|fatal" }, 400); return; }
  const limitRaw = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
  if (limitRaw !== undefined && (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 500)) {
    sendSafe(res, { error: "limit must be an integer 1-500" }, 400); return;
  }
  const sinceRaw = typeof req.query.since === "string" ? Date.parse(req.query.since) : undefined;
  if (sinceRaw !== undefined && Number.isNaN(sinceRaw)) { sendSafe(res, { error: "since must be an ISO timestamp" }, 400); return; }
  const result = readLogs({ minLevel: level as LogLevelName | undefined, limit: limitRaw, since: sinceRaw });
  sendSafe(res, { ...result, source: "ring-buffer", note: "In-memory; cleared on restart or sleep." });
});

router.get("/modules", async (_req: Request, res: Response) => {
  sendSafe(res, { modules: await getModules() });
});

router.use((_req: Request, res: Response) => { sendSafe(res, { error: "Not found" }, 404); });

export default router;
