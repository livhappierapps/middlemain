import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Middlemain ↔ rebuilt Memory Machine (feature-flagged, server-side only).
const key = randomUUID();
const SERVICE_KEY = `svc_${randomUUID()}${randomUUID()}`;
const testDir = mkdtempSync(join(tmpdir(), 'middlemain-mm-tests-'));
process.env.MIDDLEMAIN_ROOM_STORE_PATH = join(testDir, 'rooms.json');
process.env.LEO_EXECUTIVE_KEY = key;
process.env.XAI_API_KEY = randomUUID();
process.env.NODE_ENV = 'test';
for (const k of ['MEMORY_MACHINE_ENABLED', 'MEMORY_MACHINE_URL', 'MEMORY_MACHINE_SERVICE_KEY', 'MEMORY_MACHINE_SAVE_CHATS', 'MEMORY_MACHINE_CONTEXT_TIMEOUT_MS', 'LEO_MEMORY_TOKEN']) delete process.env[k];

const MM = 'https://mm.test';
type Mode = 'ok' | 'hang' | 'error';
let mode: Mode = 'ok';
let streamXai = false;
let xaiBodies: any[] = [];
let mmRequests: { path: string; svc: string | null; auth: string | null; method: string; body: any }[] = [];

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input: any, init?: any) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin === 'https://api.x.ai') {
    xaiBodies.push(JSON.parse(String(init?.body)));
    if (streamXai) {
      const sse = 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'mock reply' } }] }), { headers: { 'content-type': 'application/json' } });
  }
  if (url.origin === MM) {
    const h = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    mmRequests.push({ path: url.pathname + url.search, svc: h.get('x-mm-service-key'), auth: h.get('authorization'), method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (mode === 'hang') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    if (mode === 'error') return new Response('{"error":"internal"}', { status: 500 });
    if (url.pathname === '/v1/profile') return Response.json({ body: 'Liv builds Middlemain. Neon pink pairs with turquoise.', metadata: { builtAt: '2026-12-01T00:00:00Z' } });
    if (url.pathname === '/v1/memories' && method === 'POST') return Response.json({ id: 'm1', title: JSON.parse(String(init.body)).title }, { status: 201 });
    if (url.pathname === '/v1/memories') {
      return Response.json({ items: [
        { id: '1', kind: 'conversation', title: 'ChatGPT: TestFlight build 5 plan', body: 'build 5 went to TestFlight on Nov 30', occurredAt: '2026-11-30T16:35:00Z', createdAt: new Date().toISOString() },
      ] });
    }
    return new Response('{}', { status: 404 });
  }
  return originalFetch(input, init);
};

const mm = await import('../artifacts/api-server/src/lib/memoryMachine');
const { replyFromSse } = await import('../artifacts/api-server/src/routes/grok');
const { clearProfileCache } = await import('../artifacts/api-server/src/lib/memory/inject');
const { default: app } = await import('../artifacts/api-server/src/app');
const server = createServer(app);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api`;
after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise<void>((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections(); });
  rmSync(testDir, { recursive: true, force: true });
});

const enable = (extra: Record<string, string> = {}) => {
  process.env.MEMORY_MACHINE_ENABLED = 'true';
  process.env.MEMORY_MACHINE_URL = MM;
  process.env.MEMORY_MACHINE_SERVICE_KEY = SERVICE_KEY;
  Object.assign(process.env, extra);
};
beforeEach(() => {
  clearProfileCache();
  mode = 'ok'; streamXai = false; xaiBodies = []; mmRequests = [];
  for (const k of ['MEMORY_MACHINE_ENABLED', 'MEMORY_MACHINE_URL', 'MEMORY_MACHINE_SERVICE_KEY', 'MEMORY_MACHINE_SAVE_CHATS', 'MEMORY_MACHINE_CONTEXT_TIMEOUT_MS']) delete process.env[k];
});

const chat = (body: Record<string, unknown>) => fetch(`${base}/grok/chat`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-executive-key': key },
  body: JSON.stringify({ stream: false, messages: [{ role: 'user', content: 'When did build 5 hit TestFlight?' }], ...body }),
});
const settle = () => new Promise(r => setTimeout(r, 30));

test('config: off by default, needs flag + https URL + service key; never exposes the key', () => {
  assert.equal(mm.getMemoryMachineConfig({}).enabled, false);
  assert.equal(mm.getMemoryMachineConfig({}).reason, 'disabled');
  assert.equal(mm.getMemoryMachineConfig({ MEMORY_MACHINE_ENABLED: 'true' }).reason, 'url_missing');
  assert.equal(mm.getMemoryMachineConfig({ MEMORY_MACHINE_ENABLED: 'true', MEMORY_MACHINE_URL: 'http://mm.example.com' }).reason, 'url_invalid');
  assert.equal(mm.getMemoryMachineConfig({ MEMORY_MACHINE_ENABLED: 'true', MEMORY_MACHINE_URL: 'https://u:p@mm.example.com' }).reason, 'url_invalid');
  assert.equal(mm.getMemoryMachineConfig({ MEMORY_MACHINE_ENABLED: 'true', MEMORY_MACHINE_URL: 'https://mm.example.com/' }).reason, 'service_key_missing');
  const on = mm.getMemoryMachineConfig({ MEMORY_MACHINE_ENABLED: 'true', MEMORY_MACHINE_URL: 'https://mm.example.com/', MEMORY_MACHINE_SERVICE_KEY: SERVICE_KEY });
  assert.equal(on.enabled, true);
  assert.equal(on.url, 'https://mm.example.com');
  assert.equal(on.timeoutMs, 800);
  assert.equal(mm.getMemoryMachineConfig({ MEMORY_MACHINE_CONTEXT_TIMEOUT_MS: '99999' }).timeoutMs, 3000);
  const status = mm.memoryMachineStatus({ MEMORY_MACHINE_ENABLED: 'true', MEMORY_MACHINE_URL: 'https://mm.example.com', MEMORY_MACHINE_SERVICE_KEY: SERVICE_KEY });
  assert.equal(status.serviceKeySet, true);
  assert.ok(!JSON.stringify(status).includes(SERVICE_KEY));
});

test('flag off: chat is untouched and Memory Machine is never called', async () => {
  process.env.MEMORY_MACHINE_URL = MM;
  process.env.MEMORY_MACHINE_SERVICE_KEY = SERVICE_KEY;
  const res = await chat({ systemPrompt: 'Base prompt.' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-memory-context'), null);
  assert.equal(mmRequests.length, 0);
  assert.equal(xaiBodies[0].messages[0].content, 'Base prompt.');
});

test('flag on: injects profile + ranked memories using the service key only', async () => {
  enable();
  const res = await chat({ systemPrompt: 'Base prompt.' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-memory-context'), 'profile=1;memories=1');
  const sys = xaiBodies[0].messages[0].content as string;
  assert.ok(sys.startsWith('Base prompt.'));
  assert.match(sys, /About the user/);
  assert.match(sys, /Relevant memories/);
  assert.match(sys, /TestFlight build 5 plan/);
  assert.ok(mmRequests.every(r => r.svc === SERVICE_KEY && r.auth === null));
  const search = mmRequests.find(r => r.path.startsWith('/v1/memories'))!;
  assert.match(search.path, /match=any/);
  // The key never leaks into the reply.
  assert.ok(!(await res.text()).includes(SERVICE_KEY));
});

test('flag on: a hanging Memory Machine is cut off at the budget and chat still answers', async () => {
  enable({ MEMORY_MACHINE_CONTEXT_TIMEOUT_MS: '150' });
  mode = 'hang';
  const t0 = Date.now();
  const res = await chat({ systemPrompt: 'Base prompt.' });
  const elapsed = Date.now() - t0;
  assert.equal(res.status, 200);
  assert.ok(elapsed < 1500, `took ${elapsed}ms`);
  assert.equal(xaiBodies[0].messages[0].content, 'Base prompt.');
  assert.equal(res.headers.get('x-memory-context'), 'profile=0;memories=0');
});

test('flag on: Memory Machine 500s fall back quietly', async () => {
  enable();
  mode = 'error';
  const res = await chat({});
  assert.equal(res.status, 200);
  assert.equal(xaiBodies[0].messages[0].content, 'You are a helpful AI development assistant.');
});

test('saving chats: only with MEMORY_MACHINE_SAVE_CHATS and a conversationId; upserts by chat id', async () => {
  enable();
  await chat({ conversationId: 'abc-123' });
  await settle();
  assert.equal(mmRequests.filter(r => r.method === 'POST').length, 0, 'save is a separate opt-in');

  enable({ MEMORY_MACHINE_SAVE_CHATS: 'true' });
  mmRequests = [];
  await chat({});
  await settle();
  assert.equal(mmRequests.filter(r => r.method === 'POST').length, 0, 'no conversationId, no save');

  await chat({ conversationId: 'abc-123' });
  await settle();
  const post = mmRequests.find(r => r.method === 'POST')!;
  assert.ok(post);
  assert.equal(post.path, '/v1/memories');
  assert.equal(post.svc, SERVICE_KEY);
  assert.equal(post.body.kind, 'conversation');
  assert.equal(post.body.externalId, 'chat:abc-123');
  assert.equal(post.body.source, 'middlemain');
  assert.match(post.body.body, /user: When did build 5 hit TestFlight\?/);
  assert.match(post.body.body, /assistant: mock reply/);
});

test('saving chats: streamed replies are reassembled from SSE', async () => {
  enable({ MEMORY_MACHINE_SAVE_CHATS: 'true' });
  streamXai = true;
  const res = await chat({ stream: true, conversationId: 'stream-1' });
  assert.equal(res.status, 200);
  await res.text();
  await settle();
  const post = mmRequests.find(r => r.method === 'POST')!;
  assert.match(post.body.body, /assistant: Hello$/);
  assert.equal(replyFromSse('data: {"choices":[{"delta":{"content":"a"}}]}\ndata: nope\ndata: [DONE]\n'), 'a');
});

test('bad conversationId is rejected before any upstream call', async () => {
  enable({ MEMORY_MACHINE_SAVE_CHATS: 'true' });
  const res = await chat({ conversationId: 'has spaces and / slashes' });
  assert.equal(res.status, 400);
  assert.equal(xaiBodies.length, 0);
  assert.equal(mmRequests.length, 0);
});

test('executive memory routes use the rebuilt Memory Machine when enabled', async () => {
  enable();
  const post = (path: string, body: unknown) => fetch(`${base}/executive/memory/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-executive-key': key }, body: JSON.stringify(body),
  });
  const s = await post('search', { query: 'build 5' });
  assert.equal(s.status, 200);
  const sj = await s.json() as { result: string; items: unknown[] };
  assert.match(sj.result, /TestFlight build 5 plan/);
  const r = await post('recent', { limit: 3 });
  assert.equal(r.status, 200);
  assert.ok(mmRequests.some(q => q.path.includes('kind=conversation') && q.path.includes('limit=3')));
  const sv = await post('save', { title: 'Note', content: 'Leo note', tags: ['leo'] });
  assert.equal(sv.status, 200);
  assert.equal(((await sv.json()) as { saved: boolean }).saved, true);
  const saved = mmRequests.find(q => q.method === 'POST')!;
  assert.equal(saved.body.kind, 'note');
  assert.equal(saved.body.source, 'middlemain-leo');

  const st = await fetch(`${base}/executive/status`, { headers: { 'x-executive-key': key } });
  const stj = await st.json() as { memoryMachine: { enabled: boolean; serviceKeySet: boolean } };
  assert.equal(stj.memoryMachine.enabled, true);
  assert.ok(!JSON.stringify(stj).includes(SERVICE_KEY));
});

test('executive memory routes keep the legacy behaviour when disabled', async () => {
  const res = await fetch(`${base}/executive/memory/search`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-executive-key': key }, body: JSON.stringify({ query: 'x' }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { result: '', available: false, skipped: true });
  assert.equal(mmRequests.length, 0);
});
