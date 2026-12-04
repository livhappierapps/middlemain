# Replit severance: Memory Machine config and remaining ties

This note belongs to the `chore/replit-severance` change. It covers the one
Memory Machine setting and what is deliberately left for later steps.

## Memory Machine: one config value, no default host

The old Memory Machine ran on Replit and is gone. There is no live replacement
yet, so nothing in Middlemain points at one. Every Memory Machine link now reads
a single value:

| Where | Setting | Unset behaviour |
| --- | --- | --- |
| api-server (`routes/executive.ts`) | `MEMORY_MACHINE_URL` env var on `middlemain-api` | Memory calls are skipped (`available: false, skipped: true`). `GET /api/executive/status` returns `memoryMachineUrl: null` and `memoryMachineConfigured: false`. |
| app (`constants/demoEndpoints.ts`) | `EXPO_PUBLIC_MEMORY_MACHINE_URL` | The Memory Machine card shows "Not configured yet" and Connect says so. Users can still paste a URL by hand. |

`LEO_MEMORY_MACHINE_URL` is still read on the server as a legacy alias only.
`MEMORY_MACHINE_URL` wins when both are set. The URL may be a bare origin
(`https://host`), in which case `/api/mcp` is appended, or a full MCP URL.

### The one-line change once the new host is live

- Server: set `MEMORY_MACHINE_URL=https://<new-host>` on the `middlemain-api` Render service.
- App: add `"EXPO_PUBLIC_MEMORY_MACHINE_URL": "https://<new-host>/api/mcp"` to the `env` block of the
  `production` (and `preview`) profile in `artifacts/middlemain/eas.json`. The app needs a new build.

Tokens (`LEO_MEMORY_TOKEN` on the server, the MCP token in the app) are unchanged.

Saved settings from older builds may hold the retired Replit address. The app
now treats any `*.replit.app`, `*.replit.dev` or `*.repl.co` saved URL as unset.

## Other addresses changed

| Was | Now |
| --- | --- |
| `eas.json` preview `EXPO_PUBLIC_DOMAIN=middle-ma-in.replit.app` | `middlemain-api.onrender.com` (same as production) |
| `debug.ts` build-status ran in `/home/runner/workspace/...` | Needs `EAS_PROJECT_DIR`; returns 503 "not configured" when unset |
| `scripts/build.js` took its domain from `REPLIT_*` / `REPL_ID` | Only `EXPO_PUBLIC_DOMAIN`; exits with a clear message when unset |
| Placeholders `your-repl.replit.dev`, `your-ais-and-ears.replit.app`, `your-memory-machine.replit.app` | Render addresses, or "Not configured yet" for Memory Machine |

## Left in place on purpose

- `.replit`, `.replit-artifact/`, `replit.md`, `replit.nix`, `@replit/*` Vite plugins and the
  `dev` script in `artifacts/middlemain/package.json`. These run the Replit dev workflow, not a
  hard-coded address. Remove them when the Replit workspace is retired.
- The Replit connector and account settings.
- AIs & Ears reconnect logic and Android code (separate PR).
