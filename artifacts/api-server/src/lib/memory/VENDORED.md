# Memory Machine client (server-side only)

Ported from Middlemain PR #4 (`feature/memory-context-injection`), not rebased:
`client.ts`, `inject.ts`, `block.ts`, `rank.ts`, `types.ts`. It mirrors the
private `packages/api-client` in livhappierapps/memory-machine, plus hard
per-request timeouts. PR #4's LLM profile rebuild (`profile.ts`) and the app-side
Clerk sign-in were left out on purpose: the first spends xAI tokens, the second
needs an app build.

Auth is the Memory Machine service key (`x-mm-service-key`), read from the
`MEMORY_MACHINE_SERVICE_KEY` env var on middlemain-api. It never goes to the app.
