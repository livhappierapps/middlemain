import { logger } from "./logger";
import { createMemoryClient, type MemoryClient } from "./memory/client";
import { injectMemoryContext, type InjectResult } from "./memory/inject";

/**
 * Middlemain ↔ Memory Machine (livhappierapps/memory-machine), server side only.
 *
 * Off by default. Turn on with env vars on middlemain-api:
 *   MEMORY_MACHINE_ENABLED=true
 *   MEMORY_MACHINE_URL=https://<memory-machine-api>.onrender.com   (base URL, no path)
 *   MEMORY_MACHINE_SERVICE_KEY=<secret, same value as SERVICE_KEY on Memory Machine>
 * Optional:
 *   MEMORY_MACHINE_CONTEXT_TIMEOUT_MS=800   (pre-call budget, 100–3000)
 *   MEMORY_MACHINE_SAVE_CHATS=true          (save chats that carry a conversationId)
 *
 * The service key never leaves this server: it is not logged, not returned by
 * any route, and not sent to the app.
 */
export interface MemoryMachineConfig {
  enabled: boolean;
  url: string | null;
  serviceKey: string | null;
  timeoutMs: number;
  saveChats: boolean;
  /** Why it is off, when it is. Never contains secret values. */
  reason?: "disabled" | "url_missing" | "url_invalid" | "service_key_missing";
}

const truthy = (v: string | undefined) => /^(1|true|yes|on)$/i.test(v?.trim() ?? "");

export function normalizeMemoryUrl(raw: string | undefined, production: boolean): string | null | "invalid" {
  const v = raw?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.username || u.password || u.search || u.hash) return "invalid";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local && !production)) return "invalid";
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return "invalid";
  }
}

export function getMemoryMachineConfig(env: NodeJS.ProcessEnv = process.env): MemoryMachineConfig {
  const production = env["NODE_ENV"] === "production";
  const rawTimeout = Number(env["MEMORY_MACHINE_CONTEXT_TIMEOUT_MS"]);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(Math.max(Math.trunc(rawTimeout), 100), 3000) : 800;
  const url = normalizeMemoryUrl(env["MEMORY_MACHINE_URL"], production);
  const serviceKey = env["MEMORY_MACHINE_SERVICE_KEY"]?.trim() || null;
  const base = { timeoutMs, saveChats: truthy(env["MEMORY_MACHINE_SAVE_CHATS"]) };
  const off = (reason: MemoryMachineConfig["reason"]): MemoryMachineConfig => ({
    enabled: false,
    url: url === "invalid" ? null : url,
    serviceKey: null,
    ...base,
    saveChats: false,
    reason,
  });
  if (!truthy(env["MEMORY_MACHINE_ENABLED"])) return off("disabled");
  if (url === null) return off("url_missing");
  if (url === "invalid") return off("url_invalid");
  if (!serviceKey) return off("service_key_missing");
  return { enabled: true, url, serviceKey, ...base };
}

/** Safe, secret-free summary for status endpoints. */
export function memoryMachineStatus(env: NodeJS.ProcessEnv = process.env) {
  const c = getMemoryMachineConfig(env);
  return {
    enabled: c.enabled,
    url: c.url,
    serviceKeySet: !!env["MEMORY_MACHINE_SERVICE_KEY"]?.trim(),
    contextTimeoutMs: c.timeoutMs,
    saveChats: c.enabled && c.saveChats,
    ...(c.reason ? { reason: c.reason } : {}),
  };
}

export function memoryMachineClient(cfg: MemoryMachineConfig, fetchImpl?: typeof fetch, timeoutMs?: number): MemoryClient | null {
  if (!cfg.enabled || !cfg.url || !cfg.serviceKey) return null;
  return createMemoryClient({ baseUrl: cfg.url, serviceKey: cfg.serviceKey, fetch: fetchImpl, timeoutMs: timeoutMs ?? cfg.timeoutMs });
}

const reasonOf = (err: unknown) =>
  err && typeof err === "object" && "status" in err ? `http_${(err as { status: number }).status}` : err instanceof Error ? err.message.slice(0, 80) : "error";

/**
 * Pre-call hook for Grok chat: appends the standing profile and "Relevant
 * memories" (ranked, incl. zip-imported conversations) to the system prompt.
 * Never throws and never waits longer than the budget (default 800 ms); on any
 * problem it returns the prompt unchanged and logs one quiet warning.
 */
export async function withMemoryContext(
  systemPrompt: string,
  userText: string,
  opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {},
): Promise<InjectResult> {
  const cfg = getMemoryMachineConfig(opts.env);
  const client = memoryMachineClient(cfg, opts.fetch);
  if (!client || !userText.trim()) {
    return { systemPrompt, memories: [], profileIncluded: false, skipped: client ? "empty" : "not_configured" };
  }
  return injectMemoryContext(systemPrompt, userText, {
    client,
    timeoutMs: cfg.timeoutMs,
    serviceKey: cfg.serviceKey ?? undefined,
    baseUrl: cfg.url ?? undefined,
    onError: (stage, err) => logger.warn({ stage, reason: reasonOf(err) }, "Memory context skipped"),
  });
}

/** Text of the latest user turn (string or multimodal text parts). */
export function lastUserText(messages: { role: string; content: unknown }[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content.slice(0, 4000);
    if (Array.isArray(m.content)) {
      return m.content
        .map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : ""))
        .join(" ")
        .slice(0, 4000);
    }
    return "";
  }
  return "";
}

export const CONVERSATION_ID_RE = /^[\w.:-]{1,100}$/;

function transcriptOf(messages: { role: string; content: unknown }[], reply: string | null): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = typeof m.content === "string" ? m.content : lastUserText([{ role: "user", content: m.content }]);
    if (text.trim()) lines.push(`${m.role}: ${text.trim()}`);
  }
  if (reply?.trim()) lines.push(`assistant: ${reply.trim()}`);
  // Keep the newest part if a chat gets very long (API caps body at 1 MB).
  const joined = lines.join("\n\n");
  return joined.length > 200_000 ? joined.slice(joined.length - 200_000) : joined;
}

/**
 * Save (upsert) a Middlemain chat as a Memory Machine "conversation" memory.
 * Same conversationId → same memory row, so each new turn updates it.
 * Fire-and-forget: resolves to false on any failure, never throws.
 */
export async function saveConversation(
  input: { conversationId: string; messages: { role: string; content: unknown }[]; reply?: string | null; model?: string },
  opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {},
): Promise<boolean> {
  try {
    const cfg = getMemoryMachineConfig(opts.env);
    if (!cfg.enabled || !cfg.saveChats || !CONVERSATION_ID_RE.test(input.conversationId)) return false;
    const body = transcriptOf(input.messages, input.reply ?? null);
    if (!body) return false;
    const first = lastUserText(input.messages.filter((m) => m.role === "user").slice(0, 1)).replace(/\s+/g, " ").trim();
    const title = `Middlemain chat: ${first.slice(0, 80) || input.conversationId}`.slice(0, 200);
    const client = memoryMachineClient(cfg, opts.fetch, 5000)!;
    await client.saveMemory({
      title,
      body,
      kind: "conversation",
      externalId: `chat:${input.conversationId}`,
      source: "middlemain",
      tags: ["middlemain"],
      metadata: { app: "middlemain", ...(input.model ? { model: input.model.slice(0, 100) } : {}) },
      occurredAt: new Date().toISOString(),
    });
    return true;
  } catch (err) {
    logger.warn({ reason: reasonOf(err) }, "Memory save skipped");
    return false;
  }
}
