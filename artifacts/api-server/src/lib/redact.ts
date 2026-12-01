import { getXaiKey } from "./xaiKey";

/** Env var names whose values must never appear in bridge output or the log buffer. */
export const SECRET_NAME_PATTERN = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|HASH|PRIVATE|CREDENTIAL|DATABASE_URL|DSN|COOKIE|SESSION/i;

const TOKEN_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]"],
  [/\bxai-[A-Za-z0-9_-]{10,}/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]"],
  [/\bmmcp_[A-Za-z0-9_-]{16,}/g, "[REDACTED]"],
  [/\b(postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s"']+/gi, "$1://[REDACTED]"],
  [/([?&](?:token|key|apikey|api_key|secret|password|access_token)=)[^&\s"']+/gi, "$1[REDACTED]"],
];

function secretValues(): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(process.env)) {
    if (value && value.length >= 8 && SECRET_NAME_PATTERN.test(name)) values.add(value);
  }
  const runtimeXai = getXaiKey();
  if (runtimeXai && runtimeXai.length >= 8) values.add(runtimeXai);
  // Longest first so a secret that contains another is fully removed.
  return [...values].sort((a, b) => b.length - a.length);
}

/** Removes known secret values and common credential shapes from free text. */
export function redactText(input: string): string {
  let out = input;
  for (const value of secretValues()) {
    if (out.includes(value)) out = out.split(value).join("[REDACTED]");
  }
  for (const [pattern, replacement] of TOKEN_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** Keeps only scheme, host and path of a configured URL (drops userinfo, query, fragment). */
export function safeUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return "invalid-url";
  }
}

export function isSet(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}
