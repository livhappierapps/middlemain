import { redactText } from "./redact";

export type LogLevelName = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
export interface LogEntry {
  ts: string;
  level: LogLevelName;
  msg: string;
  reqId?: string;
  route?: string;
  method?: string;
  status?: number;
  err?: string;
}

export const LEVELS: Record<LogLevelName, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
const LEVEL_NAMES = Object.fromEntries(Object.entries(LEVELS).map(([k, v]) => [v, k])) as Record<number, LogLevelName>;

export const LOG_BUFFER_CAPACITY = 1_000;
const buffer: LogEntry[] = [];
let droppedSinceBoot = 0;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);
const stripQuery = (url: string) => url.split("?")[0]!.split("#")[0]!;

type Loose = Record<string, unknown>;
const asRecord = (value: unknown): Loose | undefined =>
  value && typeof value === "object" ? (value as Loose) : undefined;

/**
 * Records an allow-listed, redacted summary of one pino log call. Arbitrary
 * objects are never stored: only message text, request id, route, method,
 * status and an error message, each passed through redactText.
 */
export function recordLog(level: number, args: unknown[], bindings?: Loose): void {
  try {
    const first = args[0];
    const obj = asRecord(first) && !(first instanceof Error) ? (first as Loose) : undefined;
    const errObj = first instanceof Error ? first : obj?.err instanceof Error ? (obj.err as Error) : undefined;
    const msgArg = typeof first === "string" ? first : typeof args[1] === "string" ? (args[1] as string) : errObj?.message ?? "";
    const req = asRecord(obj?.req) ?? asRecord(bindings?.req);
    const res = asRecord(obj?.res);
    const audit = asRecord(obj?.bridgeAudit);
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level: LEVEL_NAMES[level] ?? "info",
      msg: clip(redactText(String(msgArg)), 500),
    };
    const reqId = req?.id ?? obj?.reqId;
    if (reqId !== undefined) entry.reqId = clip(redactText(String(reqId)), 64);
    const route = (audit?.path ?? req?.url ?? obj?.route) as unknown;
    if (typeof route === "string") entry.route = clip(redactText(stripQuery(route)), 200);
    const method = (audit?.method ?? req?.method) as unknown;
    if (typeof method === "string") entry.method = clip(method, 10);
    const status = (audit?.status ?? res?.statusCode ?? obj?.status) as unknown;
    if (typeof status === "number") entry.status = status;
    if (errObj) entry.err = clip(redactText(errObj.message), 300);
    buffer.push(entry);
    if (buffer.length > LOG_BUFFER_CAPACITY) {
      buffer.splice(0, buffer.length - LOG_BUFFER_CAPACITY);
      droppedSinceBoot += 1;
    }
  } catch {
    // The log buffer must never break logging.
  }
}

export function readLogs(opts: { minLevel?: LogLevelName; since?: number; limit?: number } = {}): {
  entries: LogEntry[]; droppedSinceBoot: number; capacity: number;
} {
  const min = LEVELS[opts.minLevel ?? "trace"];
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 500));
  const filtered = buffer.filter(e => LEVELS[e.level] >= min && (opts.since === undefined || Date.parse(e.ts) >= opts.since));
  // Re-redact at read time in case secrets were added to env after the entry was recorded.
  const entries = filtered.slice(-limit).map(e => ({
    ...e,
    msg: redactText(e.msg),
    ...(e.err ? { err: redactText(e.err) } : {}),
    ...(e.route ? { route: redactText(e.route) } : {}),
  }));
  return { entries, droppedSinceBoot, capacity: LOG_BUFFER_CAPACITY };
}

/** Test helper. */
export function clearLogs(): void {
  buffer.length = 0;
  droppedSinceBoot = 0;
}
