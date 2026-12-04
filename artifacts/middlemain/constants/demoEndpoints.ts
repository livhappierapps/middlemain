/**
 * Default endpoints for the companion apps. Override at build time with
 * EXPO_PUBLIC_AIS_AND_EARS_URL / EXPO_PUBLIC_MEMORY_MACHINE_URL.
 * Secrets (bridge key, MCP token) are never bundled: users enter them and
 * they are kept in device secure storage.
 */
const strip = (u: string) => u.trim().replace(/\/+$/, '');

export const DEFAULT_AIS_AND_EARS_URL = strip(
  process.env.EXPO_PUBLIC_AIS_AND_EARS_URL || 'https://aisandears.onrender.com',
);

/**
 * The one Memory Machine config value in the app: EXPO_PUBLIC_MEMORY_MACHINE_URL
 * (full MCP endpoint, e.g. https://<host>/api/mcp). There is deliberately NO
 * default host: until the new independent Memory Machine is live this is empty
 * and the app shows a "not configured" state. Users can still paste a URL in
 * Settings. To go live, set it in eas.json "env" (see docs/replit-severance.md).
 */
export const DEFAULT_MEMORY_MACHINE_URL = strip(process.env.EXPO_PUBLIC_MEMORY_MACHINE_URL || '');

export const MEMORY_MACHINE_CONFIGURED = DEFAULT_MEMORY_MACHINE_URL.length > 0;

/**
 * Saved settings written by older builds may hold the retired Replit host
 * (build 5 persisted the old default). Those hosts are gone, so treat them as
 * unset instead of connecting to a dead address.
 */
export const isRetiredReplitUrl = (u: string | null | undefined): boolean =>
  /(^|\.)(replit\.app|replit\.dev|repl\.co)(\/|:|$)/i.test(
    (u ?? '').trim().replace(/^[a-z]+:\/\//i, ''),
  );
