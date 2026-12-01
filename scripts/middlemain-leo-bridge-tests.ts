import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

// Fake credentials generated per run. None of these may ever appear in a response or log.
const tok = () => randomBytes(32).toString('base64url');
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const readToken = tok();
const nextToken = tok();
const execKey = tok();
const secrets = {
  readToken, nextToken, execKey,
  xai: `xai-${tok()}`,
  memory: `mem_${tok()}`,
  github: `ghp_${randomBytes(24).toString('hex')}`,
  dbPassword: `pw${randomBytes(12).toString('hex')}`,
  urlPassword: `up${randomBytes(12).toString('hex')}`,
  urlToken: `qt${randomBytes(12).toString('hex')}`,
};
const readHashes = `${sha(readToken)}, ${sha(nextToken)}`;

function assertNoSecrets(text: string, where: string): void {
  for (const [name, value] of Object.entries(secrets)) assert.ok(!text.includes(value), `${name} leaked in ${where}`);
  assert.ok(!text.includes(sha(readToken)) && !text.includes(sha(nextToken)), `full token hash leaked in ${where}`);
}

function baseEnv(): NodeJS.ProcessEnv {
  return {
    LEO_BRIDGE_READ_TOKEN_HASH: readHashes,
    LEO_EXECUTIVE_KEY: execKey,
    XAI_API_KEY: secrets.xai,
    LEO_MEMORY_TOKEN: secrets.memory,
    GITHUB_DISPATCH_TOKEN: secrets.github,
    DATABASE_URL: `postgres://leo:${secrets.dbPassword}@db.test.invalid:5432/mm`,
    MEMORY_MACHINE_URL: `https://leo:${secrets.urlPassword}@mm.test.invalid/?token=${secrets.urlToken}`,
    AIS_AND_EARS_URL: 'https://ais.test.invalid',
    RENDER_GIT_COMMIT: 'abcdef1234567890abcdef',
    MIDDLEMAIN_APP_VERSION: '1.3.0',
    MIDDLEMAIN_IOS_BUILD: '5',
    LEO_BRIDGE_RATE_LIMIT_PER_MIN: '40',
    LEO_BRIDGE_IP_LIMIT_PER_MIN: '5000',
  };
}

const testDir = mkdtempSync(join(tmpdir(), 'middlemain-bridge-tests-'));
process.env.MIDDLEMAIN_ROOM_STORE_PATH = join(testDir, 'rooms.json');
process.env.NODE_ENV = 'test';
// Ignore any real credentials present in the developer's shell.
for (const name of ['EXPO_TOKEN', 'RENDER_API_KEY', 'GITHUB_DISPATCH_TOKEN', 'DEBUG_PUBLIC_CHECKS', 'LEO_BRIDGE_ENABLED', 'LEO_MEMORY_MACHINE_URL']) delete process.env[name];
Object.assign(process.env, baseEnv());

const originalFetch = globalThis.fetch;
const pinged: string[] = [];
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://mm.test.invalid/')) { pinged.push(url); return new Response('{"ok":true}', { status: 200 }); }
  if (url.startsWith('https://ais.test.invalid/')) { pinged.push(url); throw new Error(`connect failed ${secrets.github}`); }
  if (url.includes('.test.invalid')) throw new Error('unexpected test host');
  return originalFetch(input, init);
};

const { default: app } = await import('../artifacts/api-server/src/app');
const { logger } = await import('../artifacts/api-server/src/lib/logger');
const { readLogs } = await import('../artifacts/api-server/src/lib/logBuffer');
const server = createServer(app);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise<void>((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections(); });
  rmSync(testDir, { recursive: true, force: true });
});

const auth = (t: string) => ({ authorization: `Bearer ${t}` });
async function get(path: string, headers: Record<string, string> = {}) {
  const response = await originalFetch(base + path, { headers });
  const text = await response.text();
  assertNoSecrets(text, `${path} body`);
  assertNoSecrets(JSON.stringify([...response.headers]), `${path} headers`);
  return { status: response.status, text, json: text ? JSON.parse(text) : null, headers: response.headers };
}
function withEnv(patch: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const saved = Object.fromEntries(Object.keys(patch).map(k => [k, process.env[k]]));
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try { await fn(); } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  };
}
const ENDPOINTS = ['/bridge/status', '/bridge/config', '/bridge/logs', '/bridge/modules'];

test('bridge fails closed with 503 when no token hash is configured', withEnv({ LEO_BRIDGE_READ_TOKEN_HASH: undefined }, async () => {
  for (const path of ENDPOINTS) {
    const r = await get(path, auth(readToken));
    assert.equal(r.status, 503, path);
    assert.equal(r.json.code, 'bridge_unconfigured');
  }
}));

test('bridge fails closed with 503 when the hash env holds only malformed values', withEnv({ LEO_BRIDGE_READ_TOKEN_HASH: 'not-a-hash, 1234' }, async () => {
  assert.equal((await get('/bridge/status', auth(readToken))).status, 503);
}));

test('LEO_BRIDGE_ENABLED=false kill switch returns 503 even with a valid token', withEnv({ LEO_BRIDGE_ENABLED: 'false' }, async () => {
  for (const path of ENDPOINTS) {
    const r = await get(path, auth(readToken));
    assert.equal(r.status, 503, path);
    assert.equal(r.json.code, 'bridge_disabled');
  }
}));

test('missing, malformed, wrong and executive-key credentials get 401', async () => {
  const cases: Record<string, string>[] = [
    {}, auth(''), auth(tok()), { authorization: readToken }, { authorization: `Basic ${readToken}` },
    auth(sha(readToken)), { 'x-executive-key': execKey }, auth(execKey), auth(`${readToken}x`),
  ];
  for (const path of ENDPOINTS) for (const headers of cases) {
    const r = await get(path, headers);
    assert.equal(r.status, 401, `${path} ${Object.keys(headers)}`);
    assert.match(r.headers.get('www-authenticate') ?? '', /^Bearer/);
  }
  // Query-string tokens are not accepted.
  assert.equal((await get(`/bridge/status?access_token=${readToken}`)).status, 401);
});

test('read-scope token gets 403 on any write method; unauthenticated writes get 401', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const path of ['/bridge/status', '/bridge/commands', '/bridge/flags/x', '/bridge/kill']) {
      const ok = await originalFetch(base + path, { method, headers: { ...auth(readToken), 'content-type': 'application/json' }, body: '{}' });
      const text = await ok.text();
      assertNoSecrets(text, `${method} ${path}`);
      assert.equal(ok.status, 403, `${method} ${path}`);
      assert.equal(JSON.parse(text).code, 'insufficient_scope');
      const anon = await originalFetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(anon.status, 401);
      await anon.text();
    }
  }
});

test('GET /status happy path reports version, server, modules, secret booleans and sessions', async () => {
  const r = await get('/bridge/status', auth(readToken));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('access-control-allow-origin'), null, 'bridge sends no CORS headers');
  const s = r.json;
  assert.deepEqual(s.bridge, { version: 1, enabled: true, scope: 'read' });
  assert.equal(s.app.version, '1.3.0');
  assert.equal(s.app.iosBuildNumber, '5');
  assert.equal(s.server.commit, 'abcdef123456');
  assert.equal(typeof s.server.uptimeSec, 'number');
  assert.equal(s.secrets.XAI_API_KEY, true);
  assert.equal(s.secrets.LEO_EXECUTIVE_KEY, true);
  assert.equal(s.secrets.LEO_BRIDGE_READ_TOKEN_HASH, true);
  assert.equal(s.secrets.EXPO_TOKEN, false);
  for (const v of Object.values(s.secrets)) assert.equal(typeof v, 'boolean');
  const byId = Object.fromEntries(s.modules.map((m: { id: string }) => [m.id, m]));
  assert.equal(byId['memory-machine'].health, 'up');
  assert.equal(byId['ais-and-ears'].health, 'down');
  assert.equal(byId.grok.health, 'configured');
  assert.equal(byId['crash-pad'].health, 'client-only');
  assert.deepEqual(Object.keys(s.sessions).sort(), ['aiStreamsInFlight', 'councilRooms', 'councilRoomsWithClients', 'wsClients']);
  assert.ok(pinged.includes('https://mm.test.invalid/healthz'), 'health ping drops userinfo and query');
  assert.ok(pinged.every(u => !u.includes(secrets.urlPassword) && !u.includes(secrets.urlToken)));
});

test('the rotation hash ("next") is accepted too', async () => {
  assert.equal((await get('/bridge/status', auth(nextToken))).status, 200);
  assert.equal((await get('/bridge/status', { authorization: `bearer   ${nextToken}` })).status, 200);
});

test('GET /config is allow-listed and redacted', async () => {
  const r = await get('/bridge/config', auth(readToken));
  assert.equal(r.status, 200);
  const { env } = r.json;
  assert.equal(env.XAI_API_KEY, 'set');
  assert.equal(env.LEO_EXECUTIVE_KEY, 'set');
  assert.equal(env.DATABASE_URL, 'set');
  assert.equal(env.EXPO_TOKEN, 'unset');
  assert.equal(env.MEMORY_MACHINE_URL, 'https://mm.test.invalid');
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(env.PATH, undefined, 'non-allow-listed env is not exposed');
  assert.equal(env.MIDDLEMAIN_ROOM_STORE_PATH, undefined);
  for (const [name, value] of Object.entries(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|HASH|DATABASE_URL/.test(name)) assert.ok(value === 'set' || value === 'unset', name);
  }
  assert.equal(r.json.models.text, 'grok-4.7');
});

test('GET /modules lists the registry with sanitized URLs', async () => {
  const r = await get('/bridge/modules', auth(readToken));
  assert.equal(r.status, 200);
  const ids = r.json.modules.map((m: { id: string }) => m.id);
  assert.deepEqual(ids, ['grok', 'memory-machine', 'ais-and-ears', 'crash-pad', 'council-rooms']);
  const mm = r.json.modules.find((m: { id: string }) => m.id === 'memory-machine');
  assert.equal(mm.baseUrl, 'https://mm.test.invalid');
  assert.deepEqual(mm.credentials, { LEO_MEMORY_TOKEN: true });
});

test('GET /logs returns the ring buffer with secrets redacted and validates params', async () => {
  logger.warn(`provider failed for key ${secrets.xai} and Bearer ${readToken}`);
  logger.error({ err: new Error(`db down ${process.env.DATABASE_URL}`), payload: { token: secrets.memory } }, 'storage failure');
  logger.info({ req: { id: 'r1', url: `/api/x?token=${secrets.urlToken}`, method: 'GET', headers: { authorization: `Bearer ${readToken}` } } }, `exec ${execKey}`);
  const r = await get('/bridge/logs?limit=500', auth(readToken));
  assert.equal(r.status, 200);
  assert.equal(r.json.source, 'ring-buffer');
  const msgs = r.json.entries.map((e: { msg: string }) => e.msg);
  assert.ok(msgs.some((m: string) => m.startsWith('provider failed for key [REDACTED] and Bearer [REDACTED]')));
  assert.ok(msgs.includes('exec [REDACTED]'));
  const failure = r.json.entries.find((e: { msg: string }) => e.msg === 'storage failure');
  assert.ok(failure && failure.level === 'error' && !('payload' in failure));
  assert.ok(r.json.entries.some((e: { msg: string; route?: string }) => e.msg === 'bridge.audit' && e.route === '/api/bridge/status'));
  const warn = await get('/bridge/logs?level=error', auth(readToken));
  assert.ok(warn.json.entries.every((e: { level: string }) => e.level === 'error' || e.level === 'fatal'));
  assert.equal((await get('/bridge/logs?level=loud', auth(readToken))).status, 400);
  assert.equal((await get('/bridge/logs?limit=0', auth(readToken))).status, 400);
  assert.equal((await get('/bridge/logs?since=yesterday', auth(readToken))).status, 400);
  assertNoSecrets(JSON.stringify(readLogs({ limit: 500 })), 'ring buffer');
});

test('every request writes an audit line with a token id, never the token', async () => {
  await get('/bridge/status', auth(readToken));
  await get('/bridge/status', auth(tok()));
  await get('/bridge/status');
  const audits = readLogs({ limit: 500 }).entries.filter(e => e.msg === 'bridge.audit');
  assert.ok(audits.length >= 3);
  assert.ok(audits.some(e => e.status === 200) && audits.some(e => e.status === 401));
});

test('/api/debug requires the bridge token or the executive key and fails closed', async () => {
  const anon = await get('/debug/build-status');
  assert.equal(anon.status, 401);
  const wrong = await originalFetch(base + '/debug/typecheck', { method: 'POST', headers: { 'content-type': 'application/json', 'x-executive-key': tok() }, body: '{"code":"1","mode":"typescript"}' });
  assert.equal(wrong.status, 401); await wrong.text();
  const anonPreflight = await originalFetch(base + '/debug/repository-preflight', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(anonPreflight.status, 401); await anonPreflight.text();
  for (const headers of [auth(readToken), { 'x-executive-key': execKey }]) {
    const ok = await originalFetch(base + '/debug/typecheck', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ code: 'const v: string = 1;', mode: 'typescript' }) });
    const text = await ok.text();
    assertNoSecrets(text, 'debug typecheck');
    assert.equal(ok.status, 200);
  }
});

test('/api/debug returns 503 when neither credential is configured', withEnv({ LEO_BRIDGE_READ_TOKEN_HASH: undefined, LEO_EXECUTIVE_KEY: undefined }, async () => {
  assert.equal((await get('/debug/build-status', auth(readToken))).status, 503);
  const r = await originalFetch(base + '/debug/typecheck', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 503); await r.text();
}));

test('DEBUG_PUBLIC_CHECKS=true reopens only the two app source checks', withEnv({ DEBUG_PUBLIC_CHECKS: 'true' }, async () => {
  const r = await originalFetch(base + '/debug/typecheck', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'const v = 1;', mode: 'typescript' }) });
  assert.equal(r.status, 200); await r.text();
  assert.equal((await get('/debug/build-status')).status, 401);
}));

test('non-bridge routes keep their CORS behavior', async () => {
  const r = await originalFetch(base + '/healthz', { headers: { origin: 'https://example.com' } });
  assert.equal(r.headers.get('access-control-allow-origin'), '*'); await r.text();
});

test('per-token rate limit returns 429 with Retry-After', async () => {
  let limited: Response | null = null;
  for (let i = 0; i < 60 && !limited; i++) {
    const r = await originalFetch(base + '/bridge/config', { headers: auth(nextToken) });
    await r.text();
    if (r.status === 429) limited = r;
  }
  assert.ok(limited, 'expected a 429');
  assert.ok(Number(limited!.headers.get('retry-after')) >= 1);
  // A different token has its own bucket.
  assert.notEqual((await get('/bridge/config', auth(readToken))).status, 429);
});

test('production JSON logs from a real server process never contain secrets', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['--import', 'tsx', join(here, '../artifacts/api-server/src/index.ts')], {
    cwd: here,
    env: { ...process.env, ...baseEnv(), NODE_ENV: 'production', PORT: String(port), LOG_LEVEL: 'info',
      MEMORY_MACHINE_URL: '', AIS_AND_EARS_URL: '', MIDDLEMAIN_ROOM_STORE_PATH: join(testDir, 'child-rooms.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  try {
    const deadline = Date.now() + 20_000;
    while (!output.includes('Server listening')) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`server did not start: ${output.slice(0, 500)}`);
      await new Promise(r => setTimeout(r, 100));
    }
    const url = `http://127.0.0.1:${port}/api`;
    const calls: Array<[string, RequestInit]> = [
      ['/bridge/status', { headers: auth(readToken) }],
      ['/bridge/config', { headers: auth(readToken) }],
      ['/bridge/logs', { headers: auth(readToken) }],
      ['/bridge/modules', { headers: auth(readToken) }],
      [`/bridge/status?token=${secrets.urlToken}`, { headers: auth(execKey) }],
      ['/bridge/status', { method: 'POST', headers: auth(readToken) }],
      ['/debug/build-status', { headers: { 'x-executive-key': tok() } }],
      ['/executive/status', { headers: { 'x-executive-key': execKey } }],
    ];
    for (const [path, init] of calls) {
      const r = await originalFetch(url + path, init);
      assertNoSecrets(await r.text(), `child ${path}`);
    }
    await new Promise(r => setTimeout(r, 300));
    assert.match(output, /bridge\.audit/);
    assertNoSecrets(output, 'server stdout/stderr');
  } finally {
    child.kill('SIGTERM');
  }
});
