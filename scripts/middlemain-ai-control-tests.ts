import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const key = randomUUID();
const testDir = mkdtempSync(join(tmpdir(), 'middlemain-ai-control-tests-'));
process.env.MIDDLEMAIN_ROOM_STORE_PATH = join(testDir, 'rooms.json');
process.env.MIDDLEMAIN_AI_CONTROL_STORE_PATH = join(testDir, 'ai-control.json');
process.env.LEO_EXECUTIVE_KEY = key;
process.env.NODE_ENV = 'test';
process.env.AI_CONTROL_ENABLED = 'true';
const { default: app } = await import('../artifacts/api-server/src/app');
const server = createServer(app);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api`;
const owner = { 'content-type': 'application/json', 'x-executive-key': key };
after(async () => {
  await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); });
  rmSync(testDir, { recursive: true, force: true });
});

let rpcId = 0;
async function mcp(token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await fetch(base + '/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const text = await response.text();
  if (response.status !== 200) return { status: response.status, body: text };
  const dataLine = text.split('\n').find(line => line.startsWith('data:'));
  return { status: 200, body: JSON.parse(dataLine ? dataLine.slice(5) : text) };
}
async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const result = await mcp(token, 'tools/call', { name, arguments: args });
  assert.equal(result.status, 200, String(result.body));
  return result.body.result as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
}
async function setSettings(enabled: boolean, allowedPermissions: string[]) {
  const response = await fetch(base + '/ai-control/settings', { method: 'PUT', headers: owner, body: JSON.stringify({ enabled, allowedPermissions }) });
  assert.equal(response.status, 200);
}
async function newToken(body: Record<string, unknown>) {
  const response = await fetch(base + '/ai-control/tokens', { method: 'POST', headers: owner, body: JSON.stringify(body) });
  assert.equal(response.status, 201);
  return response.json() as Promise<{ token: string; record: { id: string; expiresAt: string | null; permissions: string[] } }>;
}
const ALL = ['read_status', 'open_tabs', 'trigger_builds', 'inject_urls', 'post_council'];

test('owner endpoints require the executive key', async () => {
  for (const [method, path] of [['GET', '/ai-control/state'], ['PUT', '/ai-control/settings'], ['POST', '/ai-control/tokens'], ['POST', '/ai-control/tokens/revoke-all']]) {
    for (const headers of [{ 'content-type': 'application/json' }, { 'content-type': 'application/json', 'x-executive-key': 'nope' }]) {
      const response = await fetch(base + path, { method, headers, body: method === 'GET' ? undefined : '{}' });
      assert.equal(response.status, 401, `${method} ${path}`);
    }
  }
});

test('AI Control is off by default and tokens are hashed, scoped, and expire in 24h by default', async () => {
  const state = await (await fetch(base + '/ai-control/state', { headers: owner })).json();
  assert.equal(state.enabled, false);
  assert.deepEqual(state.allowedPermissions, []);
  const empty = await fetch(base + '/ai-control/tokens', { method: 'POST', headers: owner, body: JSON.stringify({ permissions: [] }) });
  assert.equal(empty.status, 400);
  const { token, record } = await newToken({ permissions: ['read_status'] });
  assert.match(token, /^mmai_[A-Za-z0-9_-]{43}$/);
  assert.ok(record.expiresAt);
  const hours = (Date.parse(record.expiresAt!) - Date.now()) / 3_600_000;
  assert.ok(hours > 23.9 && hours <= 24);
  const kept = await newToken({ permissions: ['read_status'], keepAlive: true });
  assert.equal(kept.record.expiresAt, null);
  const stored = readFileSync(process.env.MIDDLEMAIN_AI_CONTROL_STORE_PATH!, 'utf8');
  assert.ok(!stored.includes(token) && !stored.includes(kept.token));
  const listed = JSON.stringify(await (await fetch(base + '/ai-control/state', { headers: owner })).json());
  assert.ok(!listed.includes(token) && !listed.includes('tokenHash'));
  // Disabled in app: every tool denied.
  const denied = await callTool(token, 'read_status');
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /turned off in the app/);
});

test('tool list has exactly the six named tools and each checks permission, deny by default', async () => {
  const { token } = await newToken({ permissions: ['read_status', 'open_tabs'] });
  const list = await mcp(token, 'tools/list');
  const names = (list.body.result.tools as { name: string }[]).map(tool => tool.name).sort();
  assert.deepEqual(names, ['council_post', 'inject_repo', 'inject_url', 'open_tab', 'read_status', 'trigger_build']);

  await setSettings(true, ['read_status']);
  assert.equal((await callTool(token, 'read_status')).isError === true, false);
  const notInApp = await callTool(token, 'open_tab', { name: 'connect' });
  assert.equal(notInApp.isError, true);
  assert.match(notInApp.content[0].text, /not allowed this in the app/);

  await setSettings(true, ALL);
  assert.equal((await callTool(token, 'open_tab', { name: 'connect' })).isError === true, false);
  const notInToken = await callTool(token, 'trigger_build', { target: 'ios' });
  assert.match(notInToken.content[0].text, /not given this permission/);

  process.env.AI_CONTROL_ENABLED = 'false';
  assert.match((await callTool(token, 'read_status')).content[0].text, /switched off on the server/);
  process.env.AI_CONTROL_ENABLED = 'true';

  const state = await (await fetch(base + '/ai-control/state', { headers: owner })).json();
  const requests = state.audit.map((entry: { request: string; outcome: string }) => `${entry.request}:${entry.outcome}`);
  assert.ok(requests.includes('open_tab(connect):allowed'));
  assert.ok(requests.includes('open_tab(connect):denied'));
  assert.ok(requests.includes('trigger_build(ios):denied'));
  assert.equal(state.pendingCommands.filter((c: { type: string }) => c.type === 'open_tab').length, 1);
});

test('trigger_build only queues a request; links are validated; audit hides query strings', async () => {
  await setSettings(true, ALL);
  const { token } = await newToken({ permissions: ['trigger_builds', 'inject_urls'] });
  const build = await callTool(token, 'trigger_build', { target: 'android', note: 'test' });
  assert.equal(build.structuredContent?.buildStarted, false);
  const requestId = build.structuredContent?.requestId as string;
  const decided = await fetch(base + `/ai-control/builds/${requestId}/decision`, { method: 'POST', headers: owner, body: JSON.stringify({ decision: 'approved' }) });
  assert.equal((await decided.json()).buildStarted, false);

  assert.equal((await callTool(token, 'inject_url', { url: 'http://example.com/x' })).isError === true, true);
  assert.equal((await callTool(token, 'inject_url', { url: 'https://user:pw@example.com/' })).isError === true, true);
  assert.equal((await callTool(token, 'inject_url', { url: 'https://example.com/doc?secret=abc123' })).isError === true, false);
  assert.equal((await callTool(token, 'inject_repo', { url: 'https://example.com/a/b' })).isError === true, true);
  assert.equal((await callTool(token, 'inject_repo', { url: 'https://github.com/livhappierapps/middlemain' })).isError === true, false);
  const state = JSON.stringify(await (await fetch(base + '/ai-control/state', { headers: owner })).json());
  assert.ok(state.includes('inject_url(https://example.com/doc)'));
  const auditOnly = JSON.stringify((JSON.parse(state) as { audit: unknown[] }).audit);
  assert.ok(!auditOnly.includes('secret=abc123'));
});

test('council_post reuses the linked room; revoke and Revoke All cut access', async () => {
  await setSettings(true, ALL);
  const room = await (await fetch(base + '/council/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'AI room' }) })).json();
  const unlinked = await newToken({ permissions: ['post_council'] });
  assert.match((await callTool(unlinked.token, 'council_post', { message: 'hi' })).content[0].text, /No Council room/);
  const linked = await newToken({ permissions: ['post_council'], councilRoomId: room.roomId, label: 'Leo' });
  const posted = await callTool(linked.token, 'council_post', { message: 'hello council' });
  assert.equal(posted.structuredContent?.participantName, 'Leo');
  const history = await (await fetch(base + `/council/rooms/${room.roomId}`)).json();
  assert.ok(JSON.stringify(history).includes('hello council'));

  // Existing Council MCP tokens still use the original tools.
  const councilList = await mcp(room.mcpAccessToken, 'tools/list');
  assert.ok((councilList.body.result.tools as { name: string }[]).some(tool => tool.name === 'middlemain_send_council_message'));

  await fetch(base + `/ai-control/tokens/${linked.record.id}/revoke`, { method: 'POST', headers: owner, body: '{}' });
  assert.equal((await mcp(linked.token, 'tools/list')).status, 401);
  const revokedAll = await (await fetch(base + '/ai-control/tokens/revoke-all', { method: 'POST', headers: owner, body: '{}' })).json();
  assert.ok(revokedAll.revoked >= 1);
  assert.equal((await mcp(unlinked.token, 'tools/list')).status, 401);
  const state = await (await fetch(base + '/ai-control/state', { headers: owner })).json();
  assert.ok(state.tokens.every((t: { active: boolean }) => !t.active));
});
