# Middlemain ↔ Memory Machine (rebuild)

Server-side only, off by default. Connects `middlemain-api` to the rebuilt
Memory Machine API (livhappierapps/memory-machine, `apps/api`).

## Auth

Middlemain has no Clerk on `main`; its server is single-owner (`LEO_EXECUTIVE_KEY`).
So Middlemain talks to Memory Machine with Memory Machine's **service key**
(`x-mm-service-key`), bound on the Memory Machine side to Liv's one Clerk user
(`SERVICE_KEY_CLERK_USER_ID`) and limited by `SERVICE_KEY_SCOPES`. The key lives
only in Render env on both services. It is never in the app, logs, or responses.

Per-user Clerk tokens (PR #4's app sign-in) can come later without changing
the client: it already prefers a Bearer token when one is given.

## Env vars on middlemain-api

| Var | Value |
| --- | --- |
| `MEMORY_MACHINE_ENABLED` | `true` to turn it on (default off) |
| `MEMORY_MACHINE_URL` | Memory Machine API base URL, https, no path |
| `MEMORY_MACHINE_SERVICE_KEY` | secret, same value as Memory Machine's `SERVICE_KEY` |
| `MEMORY_MACHINE_CONTEXT_TIMEOUT_MS` | optional, default `800` (100–3000) |
| `MEMORY_MACHINE_SAVE_CHATS` | optional, `true` to save chats that send a `conversationId` |

`MEMORY_MACHINE_URL` is also what the Leo bridge (PR #6) health-checks.

## Data flow

- **Before each Grok call** (`POST /api/grok/chat`): keywords from the last user
  message → `GET /v1/memories?match=any` (25 candidates, re-ranked locally to 5,
  high-stakes terms boosted) and `GET /v1/profile` (cached 10 min), in parallel.
  Whole thing is capped at the budget (800 ms). Any timeout or error → the
  prompt is sent unchanged and one warning is logged (no memory text in logs).
  Response header `X-Memory-Context: profile=1;memories=3` when on.
- **Saving chats**: if `MEMORY_MACHINE_SAVE_CHATS=true` and the request carries
  `conversationId`, the transcript plus reply is upserted after the response as a
  `conversation` memory with `externalId=chat:<conversationId>`, so a growing chat
  stays one row. The current app doesn't send `conversationId` yet (needs an
  app build), so this is server-ready only.
- **Leo** (`/api/executive/memory/search|save|recent`): uses the rebuilt Memory
  Machine when enabled; otherwise the legacy MCP path (`LEO_MEMORY_TOKEN`) as before.
- **Zip-imported history**: Memory Machine's import turns each exported chat
  into a `conversation` memory, so it shows up in the same search with no extra
  work here. `recent` lists `kind=conversation`.

## Not included (yet)

- PR #4's nightly LLM profile rebuild (spends xAI tokens) and app-side Clerk.
- The app's own Memory Machine card (MCP to the old Replit server) is unchanged.
