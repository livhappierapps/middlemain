# AI Control via MCP + personal god mode build ("Middlemain Dev")

Two parts, one PR. Neither part changes the existing bridge connectors
(AIs & Ears, Grok, Memory Machine) or the existing `middlemain-council` MCP tools.

---

## Part 1: AI Control via MCP

### What the user sees (Connect tab → "AI CONTROL VIA MCP", below the Memory Bridge)

- Header: **Allow an AI to control parts of this app**
- Five checkboxes, **all off by default** in production, each with a one-line,
  everyday-words helper and the reminder that it can be turned off anytime:

| Checkbox | Permission id | What it lets the AI do |
| --- | --- | --- |
| Read connection status and logs | `read_status` | See whether connections work (names/providers/test status only) and recent AI Control activity. Never keys, tokens, or chats. |
| Open tabs (Connect, Grok Chat, Builds, Logs) | `open_tabs` | Ask the app to open a screen. The app shows a card; the user taps **Open**. |
| Trigger builds (TestFlight / IPA) | `trigger_builds` | Create a *pending* build request. Nothing builds until the user taps **Approve**, and approval only records consent (it never starts EAS by itself). |
| Inject URLs or repo links you paste | `inject_urls` | Hand the user an https link or repo link: **Open / Copy / Not now**. |
| Post in Council rooms | `post_council` | Post in the one Council room linked to the token. |

- Warning (exact): "The AI will only see what you explicitly allow. It cannot access your phone files, camera, or anything outside Middlemain."
- Toggle **Enable AI Control** (off by default). Off = every AI request is refused.
- Toggle **Keep token alive** (off by default). Tokens expire **24 hours** after creation unless this is on.
- Optional: **Link my live Council room** (shown when Council posting is checked), and a display name for the AI.
- Button **Generate Room Token**: the token is shown **once** with the MCP address to paste into the AI's connector settings.
- **Active tokens** list with per-token **Revoke** and a one-tap **Revoke All**.
- **Activity log**: time, what was requested, allowed/refused (+ reason).
- Settings persist locally (`AsyncStorage` key `@middlemain/aiControl`). The app polls the server every 5 s only while AI Control is on and the app is in the foreground.

### MCP tools (endpoint `POST /api/mcp`, `Authorization: Bearer mmai_…`)

Server name `middlemain-ai-control`. Tokens beginning `mmai_` are routed here; Council `mmcp_` tokens keep the original Council tools unchanged.

| Tool | Args | Permission | Effect |
| --- | --- | --- | --- |
| `read_status()` | none | `read_status` | Server uptime/version/xAI configured (yes/no), the app's last reported connection status, recent activity, and what this token may do. |
| `open_tab(name)` | `name`: `connect` \| `grok_chat` \| `builds` \| `logs` | `open_tabs` | Queues a request the app shows. `builds` → Debug screen, `grok_chat` → Bridge chat, `logs` → the Activity log. |
| `trigger_build(target)` | `target`: `ios` \| `android`, optional `note` | `trigger_builds` | Creates a pending request; returns `buildStarted: false`. |
| `inject_url(url)` | `url` (https, no embedded credentials, ≤2,000 chars) | `inject_urls` | Queues a link card. |
| `inject_repo(url)` | `url` on github.com / gitlab.com / bitbucket.org / codeberg.org, `host/owner/repo` | `inject_urls` | Queues a repo link card. |
| `council_post(message)` | `message` (≤8,000 chars) | `post_council` | Posts via the existing Council room logic under the token's display name. |

**Every call** checks, in order: server kill switch `AI_CONTROL_ENABLED=true` → in-app Enable toggle → token live (not revoked/expired) → permission checked in the app → permission in the token's scope. Deny by default. Each call writes one audit entry: time, tool, a sanitized request summary (e.g. `open_tab(connect)`, `inject_url(https://host/path)` with query strings and fragments dropped, `council_post(42 chars)`), allowed/denied, reason. No arguments' secrets, tokens, or message bodies are logged. Rate limit: 60 calls/min per token.

### Token rules

- `mmai_` + 32 random bytes (base64url). Returned once; stored only as a SHA-256 digest; compared in constant time.
- Scoped to the permissions checked when generated. Unchecking a box later blocks that permission for every token immediately.
- 24 h expiry by default; "Keep token alive" removes the expiry.
- Revoke one, or Revoke All. Max 20 live tokens.

### Owner endpoints (all require `X-Executive-Key`, the existing executive-key check; 60 req/min)

`GET /api/ai-control/state` · `PUT /api/ai-control/settings {enabled, allowedPermissions}` ·
`POST /api/ai-control/tokens {permissions, keepAlive, label, councilRoomId}` ·
`POST /api/ai-control/tokens/:id/revoke` · `POST /api/ai-control/tokens/revoke-all` ·
`POST /api/ai-control/app-status` · `POST /api/ai-control/commands/:id {status: shown|dismissed}` ·
`POST /api/ai-control/builds/:id/decision {decision: approved|declined}` (records only; `buildStarted: false`).

### Server env vars (Render, middlemain-api)

| Var | Needed | Notes |
| --- | --- | --- |
| `AI_CONTROL_ENABLED` | `true` to turn the feature on | Server kill switch. Unset/anything else = all AI Control calls refused. |
| `LEO_EXECUTIVE_KEY` | yes (already planned) | Owner auth for the endpoints above; the phone stores it in Settings → Middlemain Executive API. |
| `MIDDLEMAIN_AI_CONTROL_STORE_PATH` | optional | Override the JSON store path (tests use it). |

### Persistence (important on the free Render plan)

State (settings, token hashes, queue, build requests, audit log) is held in memory and written to
`artifacts/api-server/data/ai-control.json`, the same approach as the Council `rooms.json` store.
Render's free instance has an **ephemeral filesystem** and **sleeps after ~15 min idle**; on wake,
restart or redeploy the file is gone. Result: tokens, queued requests and the audit log reset, and the
in-app toggle re-syncs the enable/permission settings the next time the Connect tab loads. The AI must
be given a fresh token afterwards. The panel says so in plain words. Council rooms already behave this way.

Cheapest fix if this becomes annoying: move this store (and `rooms.json`) to a **free Neon Postgres**
database ($0). Render Starter ($7/mo) removes the sleep but **not** the ephemeral disk; a persistent
disk needs a paid instance plus disk storage. Not done in this PR.

---

## Part 2: personal god mode build ("Middlemain Dev")

A build only Liv installs directly. Not for the App Store, TestFlight, or Google Play.

### Flag

`EXPO_PUBLIC_DEV_UNLOCK_ALL=true`, inlined at build time (`constants/buildFlavor.ts`, `GOD_MODE`).
Only the exact string `"true"` turns it on. It is set **only** in the `godmode` EAS profile.
`production`, `preview` and `development` never set it (covered by tests).

When on:
- Pro (yearly tier), Remove Ads, Theme Expansion Pack and Theme Pack 2 all report owned → all themes and backgrounds unlocked.
- No ads (`AdBanner` hidden), no purchase prompts: the paywall screen shows "Everything is unlocked" with no buy buttons; billing banners hidden; `purchasesAvailable` false.
- AI Control: Enable AI Control and all five permissions **pre-checked**. A token is still required; expiry (24 h default), Keep alive, Revoke, Revoke All and the audit log all work as in production. The server kill switch still applies.

When off: behavior is exactly as today.

### Identity (dynamic config, `artifacts/middlemain/app.config.js`)

| | Production (flag off) | God mode (flag on) |
| --- | --- | --- |
| Name | Middlemain | **Middlemain Dev** |
| iOS bundle id | app.middlemain.bridge | **app.middlemain.bridge.dev** |
| Android package | app.middlemain.bridge | **app.middlemain.bridge.dev** |

Without the flag `app.config.js` returns `app.json` untouched (deep-equal test).

### EAS profile `godmode` (eas.json)

`distribution: internal`, `EXPO_PUBLIC_DOMAIN=middlemain-api.onrender.com`,
`EXPO_PUBLIC_GITHUB_APP_CLIENT_ID` (same public client id), `EXPO_PUBLIC_DEV_UNLOCK_ALL=true`,
iOS Release on `sdk-54`, Android `buildType: apk` on `sdk-54`.

### Build steps (IPA Builder)

```bash
git fetch origin && git checkout feat/ai-control-mcp
pnpm install --frozen-lockfile
cd artifacts/middlemain

# Android: sideload APK (new package => new keystore on first build; let EAS generate it.
# Generation needs one interactive run, or run `npx eas credentials -p android` first and pick the godmode profile.)
npx eas build --platform android --profile godmode --no-wait

# iOS: ad hoc IPA for Liv's registered iPhone 13.
# Before the first build: register the App ID app.middlemain.bridge.dev and an ad hoc
# provisioning profile that includes the iPhone 13 UDID (`npx eas device:list` / `npx eas device:create`).
npx eas build --platform ios --profile godmode --no-wait

# Collect artifacts
npx eas build:list --profile godmode --limit 2 --json --non-interactive
curl -L -o Middlemain-Dev.apk "<android buildUrl>"
curl -L -o Middlemain-Dev.ipa "<ios buildUrl>"
```

Never run `eas submit` for this profile. The dev IPA must not go to App Store production.

### Paid-feature notes

- Production iOS: real IAPs via StoreKit (`expo-iap`); TestFlight sandbox purchases are free.
- Android: a sideloaded APK cannot buy through Google Play (no Play listing for this package). The god mode flavor makes that moot for Liv.

---

## Test plan

Automated (in `pnpm run test:middlemain`):
- `scripts/middlemain-ai-control-tests.ts`: owner endpoints reject missing/wrong executive key; off by default; tokens hashed, never echoed, 24 h default and keep-alive; exactly six tools; denials for app toggle, unchecked permission, token scope, and server kill switch; audit records request + allowed/denied and drops query strings; `trigger_build` never starts a build; URL/repo validation; `council_post` reuses the linked room; Council `mmcp_` tools unchanged; Revoke and Revoke All return 401.
- `scripts/middlemain-godmode-flavor-tests.ts`: only `godmode` sets the flag; exact flag parsing; `app.config.js` unchanged without flag; `.dev` ids and "Middlemain Dev" with flag; AI Control defaults (all off in production, all on in god mode); unlocks gated only by the build-time flag.

Manual on device:
1. Production build: Connect → AI Control shows all boxes unchecked and the toggle off; paywall and ads unchanged.
2. God mode build: name "Middlemain Dev" installs beside the store app; all themes/backgrounds selectable; no ads; paywall says Everything is unlocked; AI Control pre-checked.
3. With `AI_CONTROL_ENABLED=true` and the executive key saved: generate a token, add it to an MCP client, call each tool; verify cards (Open/Copy/Not now, Approve/Decline), Activity log entries, Revoke and Revoke All.
