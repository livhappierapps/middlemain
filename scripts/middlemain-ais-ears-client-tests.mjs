import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const aisUrl = new URL('../artifacts/middlemain/context/AisAndEarsContext.tsx', import.meta.url);
const councilUrl = new URL('../artifacts/middlemain/context/CouncilContext.tsx', import.meta.url);
const endpointsUrl = new URL('../artifacts/middlemain/constants/demoEndpoints.ts', import.meta.url);

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `missing ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end >= 0, `missing ${endMarker} after ${startMarker}`);
  return source.slice(start, end);
}

test('Android hearing is gated with an honest error and does not start the recorder', async () => {
  const ais = await readFile(aisUrl, 'utf8');
  const council = await readFile(councilUrl, 'utf8');
  const message = 'Live hearing is not supported on Android yet';

  const startAudio = between(ais, 'const startAudioChunks = useCallback', 'const toggleHearing = useCallback');
  assert.match(startAudio, /if \(Platform\.OS === 'android'\)/);
  assert.match(startAudio, new RegExp(message));
  assert.match(startAudio, /type: 'bridge_error'/);
  assert.ok(
    startAudio.indexOf("Platform.OS === 'android'") < startAudio.indexOf('prepareToRecordAsync'),
    'Android gate must run before the recorder starts',
  );

  assert.match(council, new RegExp(message));
  const startShared = between(council, 'const startSharedAudio = useCallback', 'const restartAudioIfNeeded = useCallback');
  assert.match(startShared, /if \(Platform\.OS === 'android'\)/);
  assert.match(startShared, /hearingOn: false/);
  assert.match(startShared, /sessionError:/);
  assert.ok(startShared.indexOf("Platform.OS === 'android'") < startShared.indexOf('prepareToRecordAsync'));

  const toggle = between(council, 'const toggleHearing = useCallback', 'const toggleCamera = useCallback');
  assert.match(toggle, /if \(Platform\.OS === 'android'\)/);
  assert.ok(toggle.indexOf("Platform.OS === 'android'") < toggle.indexOf('initBridgeSession'));
});

test('bridge reconnect does not reset attempts on open, treats expired sessions as fatal, and waits 90s for a cold start', async () => {
  const ais = await readFile(aisUrl, 'utf8');
  assert.match(ais, /const WS_FATAL_CLOSE_CODES = new Set\(\[4001, 4003, 4503, 1009\]\);/);
  assert.match(ais, /const CONNECT_TIMEOUT_MS = 90_000;/);

  const onopen = between(ais, 'ws.onopen = () => {', 'ws.onmessage =');
  assert.doesNotMatch(onopen, /wsReconnectAttemptsRef\.current = 0/);

  const connect = between(ais, 'const connect = useCallback(async () => {', 'const sendVisionFrame = useCallback');
  assert.match(connect, /wsReconnectAttemptsRef\.current = 0/);
  assert.match(connect, /\$\{domain\}\/api\/healthz/);
  assert.match(connect, /timeoutMs: CONNECT_TIMEOUT_MS, retries: 0/);
  assert.doesNotMatch(connect, /12_000/);
  assert.match(connect, /sessionRef\.current = data/);

  const onclose = between(ais, 'ws.onclose = (ev) => {', 'const disconnect = useCallback');
  assert.match(onclose, /sessionRef\.current\?\.expiresAt/);
  assert.match(onclose, /WS_FATAL_CLOSE_CODES\.has\(ev\.code\) \|\| expired/);
  assert.match(onclose, /Tap Connect to mint a new session/);
  assert.match(onclose, /max reconnect attempts reached/);
});

test('default AIs & Ears host is aisandears.onrender.com, not the hyphenated typo', async () => {
  const endpoints = await readFile(endpointsUrl, 'utf8');
  const ais = await readFile(aisUrl, 'utf8');
  const council = await readFile(councilUrl, 'utf8');
  assert.match(endpoints, /'https:\/\/aisandears\.onrender\.com'/);
  for (const source of [endpoints, ais, council]) {
    assert.doesNotMatch(source, /ais-and-ears\.onrender\.com/);
  }
});
