# Leo bridge (v1, slice 1: read-only)

Machine API that lets Leo read Middlemain's live state. Lives in `artifacts/api-server`
(`src/routes/bridge.ts`, `src/lib/bridgeAuth.ts`, `src/lib/logBuffer.ts`, `src/lib/redact.ts`).
There are **no command, write, flag or build endpoints** in this slice.

## Endpoints (all `GET`, `Authorization: Bearer <token>`)

| Path | Returns |
|---|---|
| `/api/bridge/status` | bridge version/enabled, app version + iOS build (from env), server commit/branch/uptime/cold start, module health, secret **booleans**, council session counts |
| `/api/bridge/config` | allow-listed env (URLs reduced to scheme/host/path; secrets shown only as `set`/`unset`), default model, rate limits |
| `/api/bridge/logs?level=warn&limit=200&since=<ISO>` | in-memory ring buffer (last 1,000 entries, redacted; lost on restart/sleep) |
| `/api/bridge/modules` | module registry: grok, memory-machine, ais-and-ears, crash-pad, council-rooms, with health (`/healthz` ping, 800 ms timeout, cached 60 s, never sends credentials) |

Responses: `401` missing/wrong token · `403` read token on a non-GET method · `429` rate limited
(`Retry-After`) · `503` bridge disabled or not configured (fails closed) · `Cache-Control: no-store`, no CORS headers.
Every request writes one `bridge.audit` log line (`read:<8-char hash prefix>`/`invalid`/`anonymous`, method, path, status, ms) — never tokens, headers, bodies or query strings.

`/api/debug/*` now requires the bridge read token (`Authorization: Bearer`) **or** the existing `X-Executive-Key`;
it returns `503` when neither is configured.

## Environment variables (Render → middlemain-api → Environment)

| Var | Required | Value |
|---|---|---|
| `LEO_BRIDGE_READ_TOKEN_HASH` | yes, to enable | SHA-256 hex of Leo's read token. Comma-separate two hashes during rotation (`current,next`). |
| `LEO_BRIDGE_ENABLED` | no | `false` = kill switch (bridge returns 503). Default on when a hash is set. |
| `LEO_BRIDGE_RATE_LIMIT_PER_MIN` | no | per-token limit, default `60` |
| `LEO_BRIDGE_IP_LIMIT_PER_MIN` | no | per-connection pre-auth limit, default `120` |
| `MIDDLEMAIN_APP_VERSION`, `MIDDLEMAIN_IOS_BUILD` | no | e.g. `1.3.0`, `5` — shown in `/status` (EAS uses remote versioning, so `app.json` is not trusted) |
| `MEMORY_MACHINE_URL`, `AIS_AND_EARS_URL` | no | module base URLs for health pings (falls back to the origin of `LEO_MEMORY_MACHINE_URL`) |
| `DEBUG_PUBLIC_CHECKS` | no | `true` re-opens anonymous `POST /api/debug/typecheck` and `/api/debug/repository-preflight` (used by the shipped app's Debug screen and repo check, which don't send a key). `build-status` stays protected. |

Commit and branch come from Render's built-in `RENDER_GIT_COMMIT` / `RENDER_GIT_BRANCH`.

## Make a token and its hash

Run on your own computer (prints the token for Leo and the hash for Render; nothing is stored):

```sh
node -e "const c=require('crypto');const t=c.randomBytes(32).toString('base64url');console.log('TOKEN (give to Leo): '+t);console.log('HASH (Render LEO_BRIDGE_READ_TOKEN_HASH): '+c.createHash('sha256').update(t).digest('hex'))"
```

Put only the **hash** on Render. Give the **token** to Leo through a private channel; never commit it.
Rotate: generate a new pair → set `oldhash,newhash` → switch Leo to the new token → set `newhash` alone.

Check it: `curl -H "Authorization: Bearer $TOKEN" https://middlemain-api.onrender.com/api/bridge/status`

## Tests

`pnpm test:bridge` (runs `scripts/middlemain-leo-bridge-tests.ts` + the existing API security tests).
Covers 401/403/429/503, kill switch, rotation, config allow-list, log redaction, debug auth, and a real
production-mode server process whose stdout is scanned for every fake secret.
