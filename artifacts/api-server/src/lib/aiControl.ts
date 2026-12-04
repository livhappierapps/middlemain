/**
 * AI Control via MCP — owner-consented, permission-gated control of parts of
 * the Middlemain app by an outside AI.
 *
 * Safety model (deny by default):
 *   - The server kill switch AI_CONTROL_ENABLED must be exactly "true".
 *   - The owner's in-app "Enable AI Control" toggle must be on.
 *   - The permission must be checked in the app (global allow-list) AND be in
 *     the token's own scope.
 *   - The token must exist, be unrevoked and unexpired.
 * Tokens are random, returned once, and stored only as SHA-256 digests.
 * Every tool call is written to the audit log (time, tool, allowed/denied,
 * short reason) — never arguments, tokens, or secrets.
 *
 * The server cannot drive the phone. "Open tab" and "inject URL" queue a
 * command that the app shows the user; "trigger build" only creates a pending
 * request the owner must approve in the app. Approval never starts a build on
 * its own.
 *
 * Persistence: a JSON file next to the Council room store. On Render's free
 * plan the disk is ephemeral, so tokens, settings and the audit log reset on
 * every restart or redeploy (the app shows this and lets the owner re-enable).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { logger } from "./logger";
import { workspaceRoot } from "./workspacePaths";

export const AI_CONTROL_PERMISSIONS = [
  "read_status",
  "open_tabs",
  "trigger_builds",
  "inject_urls",
  "post_council",
] as const;
export type AiControlPermission = (typeof AI_CONTROL_PERMISSIONS)[number];

export const AI_CONTROL_TABS = ["connect", "grok_chat", "builds", "logs"] as const;
export type AiControlTab = (typeof AI_CONTROL_TABS)[number];

export interface AiControlToken {
  id: string;
  label: string;
  tokenHash: string;
  permissions: AiControlPermission[];
  councilRoomId: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface AiControlAuditEntry {
  at: string;
  tokenId: string | null;
  tool: string;
  /** Short, sanitized summary of what was asked for, e.g. open_tab(connect). */
  request: string;
  outcome: "allowed" | "denied";
  reason?: string;
}

export interface AiControlCommand {
  id: string;
  tokenId: string;
  type: "open_tab" | "inject_url" | "inject_repo";
  tab?: AiControlTab;
  url?: string;
  label?: string;
  createdAt: string;
  status: "pending" | "shown" | "dismissed";
}

export interface AiControlBuildRequest {
  id: string;
  tokenId: string;
  target: "ios" | "android";
  note: string;
  createdAt: string;
  status: "pending" | "approved" | "declined";
  decidedAt: string | null;
}

export interface AiControlAppStatus {
  reportedAt: string;
  appVersion?: string;
  platform?: string;
  connections: { name: string; provider: string; status: string; active: boolean }[];
  bridge?: string;
  memoryMachine?: string;
}

interface AiControlState {
  enabled: boolean;
  allowedPermissions: AiControlPermission[];
  tokens: AiControlToken[];
  audit: AiControlAuditEntry[];
  commands: AiControlCommand[];
  buildRequests: AiControlBuildRequest[];
  appStatus: AiControlAppStatus | null;
}

const MAX_AUDIT = 500;
const MAX_COMMANDS = 50;
const MAX_BUILD_REQUESTS = 50;
const MAX_TOKENS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^mmai_[A-Za-z0-9_-]{43}$/;

function storePath(): string {
  return process.env.MIDDLEMAIN_AI_CONTROL_STORE_PATH
    ? path.resolve(process.env.MIDDLEMAIN_AI_CONTROL_STORE_PATH)
    : path.join(workspaceRoot(), "artifacts", "api-server", "data", "ai-control.json");
}

function emptyState(): AiControlState {
  return { enabled: false, allowedPermissions: [], tokens: [], audit: [], commands: [], buildRequests: [], appStatus: null };
}

function isPermission(value: unknown): value is AiControlPermission {
  return typeof value === "string" && (AI_CONTROL_PERMISSIONS as readonly string[]).includes(value);
}

function loadState(): AiControlState {
  const file = storePath();
  if (!fs.existsSync(file)) return emptyState();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<AiControlState>;
    return {
      enabled: parsed.enabled === true,
      allowedPermissions: (parsed.allowedPermissions ?? []).filter(isPermission),
      tokens: Array.isArray(parsed.tokens) ? parsed.tokens : [],
      audit: Array.isArray(parsed.audit) ? parsed.audit : [],
      commands: Array.isArray(parsed.commands) ? parsed.commands : [],
      buildRequests: Array.isArray(parsed.buildRequests) ? parsed.buildRequests : [],
      appStatus: parsed.appStatus ?? null,
    };
  } catch (err) {
    // Fail closed: an unreadable store means AI Control starts disabled.
    logger.warn({ err }, "AI Control store unreadable; starting disabled");
    return emptyState();
  }
}

let state: AiControlState | null = null;
function current(): AiControlState {
  if (!state) state = loadState();
  return state;
}

function save(): void {
  const file = storePath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(current(), null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    logger.warn({ err }, "AI Control store could not be saved; keeping in-memory state");
  }
}

/** Test hook: drop the cached state so the next call reloads from disk. */
export function resetAiControlForTests(): void {
  state = null;
}

function genId(): string {
  return randomBytes(9).toString("base64url");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isAiControlToken(token: string): boolean {
  return token.startsWith("mmai_");
}

export function serverKillSwitchOn(): boolean {
  return process.env.AI_CONTROL_ENABLED === "true";
}

function isExpired(token: AiControlToken, now = Date.now()): boolean {
  return token.expiresAt !== null && Date.parse(token.expiresAt) <= now;
}

export function publicToken(token: AiControlToken) {
  const { tokenHash: _hash, ...rest } = token;
  return { ...rest, expired: isExpired(token), active: !token.revokedAt && !isExpired(token) };
}

// ─── Owner operations (callers must already have passed checkExecutiveKey) ───

export function getOwnerState() {
  const s = current();
  return {
    serverEnabled: serverKillSwitchOn(),
    enabled: s.enabled,
    allowedPermissions: s.allowedPermissions,
    tokens: s.tokens.map(publicToken),
    pendingCommands: s.commands.filter((c) => c.status === "pending"),
    buildRequests: s.buildRequests.slice(-20),
    audit: s.audit.slice(-100).reverse(),
    persistence: "ephemeral-file" as const,
  };
}

export function updateSettings(input: { enabled?: unknown; allowedPermissions?: unknown }): void {
  const s = current();
  if (typeof input.enabled === "boolean") s.enabled = input.enabled;
  if (Array.isArray(input.allowedPermissions)) {
    s.allowedPermissions = Array.from(new Set(input.allowedPermissions.filter(isPermission)));
  }
  save();
}

export function createToken(input: {
  permissions: unknown;
  keepAlive?: unknown;
  label?: unknown;
  councilRoomId?: unknown;
}): { token: string; record: ReturnType<typeof publicToken> } | { error: string } {
  const s = current();
  const permissions = Array.isArray(input.permissions)
    ? Array.from(new Set(input.permissions.filter(isPermission)))
    : [];
  if (permissions.length === 0) return { error: "Choose at least one permission before generating a token." };
  if (s.tokens.filter((t) => !t.revokedAt && !isExpired(t)).length >= MAX_TOKENS) {
    return { error: "Too many active tokens. Revoke one first." };
  }
  const label = typeof input.label === "string" && input.label.trim()
    ? input.label.trim().slice(0, 40)
    : "AI connector";
  const councilRoomId = typeof input.councilRoomId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(input.councilRoomId)
    ? input.councilRoomId
    : null;
  const raw = `mmai_${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  const record: AiControlToken = {
    id: genId(),
    label,
    tokenHash: hashToken(raw),
    permissions,
    councilRoomId,
    createdAt: now.toISOString(),
    // 24h expiry by default; only an explicit "keep alive" choice removes it.
    expiresAt: input.keepAlive === true ? null : new Date(now.getTime() + DAY_MS).toISOString(),
    revokedAt: null,
    lastUsedAt: null,
  };
  // Drop long-dead tokens so the file stays small.
  s.tokens = s.tokens.filter((t) => !(t.revokedAt || isExpired(t)) || Date.now() - Date.parse(t.createdAt) < 7 * DAY_MS);
  s.tokens.push(record);
  save();
  return { token: raw, record: publicToken(record) };
}

export function revokeToken(id: string): boolean {
  const token = current().tokens.find((t) => t.id === id);
  if (!token) return false;
  if (!token.revokedAt) token.revokedAt = new Date().toISOString();
  save();
  return true;
}

export function revokeAllTokens(): number {
  const now = new Date().toISOString();
  let count = 0;
  for (const token of current().tokens) {
    if (!token.revokedAt) { token.revokedAt = now; count += 1; }
  }
  save();
  return count;
}

export function setAppStatus(input: unknown): void {
  const value = (input ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max = 80) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const connections = Array.isArray(value.connections)
    ? value.connections.slice(0, 20).map((c) => {
        const item = (c ?? {}) as Record<string, unknown>;
        return {
          name: str(item.name, 60) ?? "",
          provider: str(item.provider, 30) ?? "",
          status: str(item.status, 30) ?? "",
          active: item.active === true,
        };
      })
    : [];
  current().appStatus = {
    reportedAt: new Date().toISOString(),
    appVersion: str(value.appVersion, 30),
    platform: str(value.platform, 20),
    connections,
    bridge: str(value.bridge, 40),
    memoryMachine: str(value.memoryMachine, 40),
  };
  save();
}

export function markCommand(id: string, status: "shown" | "dismissed"): boolean {
  const command = current().commands.find((c) => c.id === id);
  if (!command) return false;
  command.status = status;
  save();
  return true;
}

export function decideBuildRequest(id: string, decision: "approved" | "declined"): AiControlBuildRequest | null {
  const request = current().buildRequests.find((r) => r.id === id);
  if (!request || request.status !== "pending") return null;
  request.status = decision;
  request.decidedAt = new Date().toISOString();
  save();
  return request;
}

// ─── AI-side checks ───────────────────────────────────────────────────────────

/** Resolve a bearer token to its live record, or null. Constant-time compare. */
export function resolveToken(raw: string): AiControlToken | null {
  if (!TOKEN_PATTERN.test(raw)) return null;
  const candidate = Buffer.from(hashToken(raw), "hex");
  for (const token of current().tokens) {
    if (!/^[a-f0-9]{64}$/.test(token.tokenHash)) continue;
    if (timingSafeEqual(candidate, Buffer.from(token.tokenHash, "hex"))) {
      if (token.revokedAt || isExpired(token)) return null;
      return token;
    }
  }
  return null;
}

function audit(tokenId: string | null, tool: string, request: string, outcome: "allowed" | "denied", reason?: string): void {
  const s = current();
  s.audit = [...s.audit.slice(-(MAX_AUDIT - 1)), {
    at: new Date().toISOString(), tokenId, tool, request: request.slice(0, 160), outcome, ...(reason ? { reason } : {}),
  }];
}

/** Describe a URL for the audit log without query strings or fragments (they can carry secrets). */
export function describeUrlForAudit(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 120);
  } catch {
    return "(invalid url)";
  }
}

/**
 * Gate every tool call. Returns null when allowed, or a friendly denial reason.
 * Always writes one audit entry.
 */
export function authorizeTool(tokenId: string, tool: string, permission: AiControlPermission | null, request = `${tool}()`): string | null {
  const s = current();
  const token = s.tokens.find((t) => t.id === tokenId);
  let reason: string | null = null;
  if (!serverKillSwitchOn()) reason = "AI Control is switched off on the server.";
  else if (!s.enabled) reason = "AI Control is turned off in the app.";
  else if (!token || token.revokedAt || isExpired(token)) reason = "This token was revoked or has expired.";
  else if (permission && !s.allowedPermissions.includes(permission)) reason = "The owner has not allowed this in the app.";
  else if (permission && !token.permissions.includes(permission)) reason = "This token was not given this permission.";
  if (token && !reason) token.lastUsedAt = new Date().toISOString();
  audit(tokenId, tool, request, reason ? "denied" : "allowed", reason ?? undefined);
  save();
  return reason;
}

export function recordUnauthenticated(tool: string): void {
  audit(null, tool, `${tool}()`, "denied", "Missing or invalid token.");
  save();
}

export function permissionSummary(tokenId: string) {
  const s = current();
  const token = s.tokens.find((t) => t.id === tokenId);
  const live = serverKillSwitchOn() && s.enabled;
  return {
    aiControlEnabled: live,
    permissions: AI_CONTROL_PERMISSIONS.map((p) => ({
      permission: p,
      allowed: live && !!token && token.permissions.includes(p) && s.allowedPermissions.includes(p),
    })),
    councilRoomLinked: !!token?.councilRoomId,
    expiresAt: token?.expiresAt ?? null,
  };
}

export function readStatus() {
  const s = current();
  return {
    server: {
      uptimeSeconds: Math.round(process.uptime()),
      appVersion: process.env.MIDDLEMAIN_APP_VERSION ?? null,
      xaiConfigured: !!process.env.XAI_API_KEY,
      memoryMachineEnabled: process.env.MEMORY_MACHINE_ENABLED === "true",
    },
    app: s.appStatus,
    recentActivity: s.audit.slice(-20).reverse().map(({ at, request, outcome }) => ({ at, request, outcome })),
  };
}

export function queueCommand(tokenId: string, input: { type: "open_tab"; tab: AiControlTab } | { type: "inject_url" | "inject_repo"; url: string; label?: string }): AiControlCommand {
  const s = current();
  const command: AiControlCommand = {
    id: genId(),
    tokenId,
    createdAt: new Date().toISOString(),
    status: "pending",
    ...(input.type === "open_tab"
      ? { type: "open_tab" as const, tab: input.tab }
      : { type: input.type, url: input.url, label: input.label }),
  };
  s.commands = [...s.commands.slice(-(MAX_COMMANDS - 1)), command];
  save();
  return command;
}

export function queueBuildRequest(tokenId: string, target: "ios" | "android", note: string): AiControlBuildRequest {
  const s = current();
  const request: AiControlBuildRequest = {
    id: genId(),
    tokenId,
    target,
    note,
    createdAt: new Date().toISOString(),
    status: "pending",
    decidedAt: null,
  };
  s.buildRequests = [...s.buildRequests.slice(-(MAX_BUILD_REQUESTS - 1)), request];
  save();
  return request;
}

export function getTokenCouncilRoom(tokenId: string): string | null {
  return current().tokens.find((t) => t.id === tokenId)?.councilRoomId ?? null;
}

/** Only https links (or http on localhost) up to 2,000 characters, no credentials. */
export function validateInjectedUrl(value: string): string | null {
  if (value.length > 2_000) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url.toString();
    return null;
  } catch {
    return null;
  }
}

const REPO_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"]);

/** An https repository URL on a known code host, shaped like host/owner/repo. */
export function validateRepoUrl(value: string): string | null {
  const safe = validateInjectedUrl(value);
  if (!safe) return null;
  const url = new URL(safe);
  if (!REPO_HOSTS.has(url.hostname.toLowerCase())) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  return safe;
}
