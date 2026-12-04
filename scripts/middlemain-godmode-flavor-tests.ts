import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isGodModeFlag } from '../artifacts/middlemain/constants/buildFlavor';
import { defaultAiControlSettings, parseAiControlSettings, AI_CONTROL_PERMISSIONS, AI_CONTROL_WARNING } from '../artifacts/middlemain/utils/aiControl';

const require = createRequire(import.meta.url);
const easPath = new URL('../artifacts/middlemain/eas.json', import.meta.url);
const eas = JSON.parse(readFileSync(easPath, 'utf8'));
const appJson = JSON.parse(readFileSync(new URL('../artifacts/middlemain/app.json', import.meta.url), 'utf8'));
const appConfig = require('../artifacts/middlemain/app.config.js') as (ctx: { config: Record<string, any> }) => Record<string, any>;

function withFlag<T>(value: string | undefined, fn: () => T): T {
  const previous = process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL;
  if (value === undefined) delete process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL; else process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL = value;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL; else process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL = previous;
  }
}

test('only the godmode profile sets DEV_UNLOCK_ALL; production is untouched', () => {
  for (const [name, profile] of Object.entries(eas.build) as [string, { env?: Record<string, string> }][]) {
    if (name === 'godmode') continue;
    assert.equal(profile.env?.EXPO_PUBLIC_DEV_UNLOCK_ALL, undefined, name);
  }
  const god = eas.build.godmode;
  assert.equal(god.env.EXPO_PUBLIC_DEV_UNLOCK_ALL, 'true');
  assert.equal(god.env.EXPO_PUBLIC_DOMAIN, 'middlemain-api.onrender.com');
  assert.equal(god.distribution, 'internal');
  assert.equal(god.android.buildType, 'apk');
  assert.equal(eas.build.production.env.EXPO_PUBLIC_DOMAIN, 'middlemain-api.onrender.com');
  assert.equal(eas.build.production.android.buildType, 'app-bundle');
});

test('flag parsing is exact: only the string "true" turns god mode on', () => {
  for (const value of [undefined, '', 'false', '0', 'TRUE', '1', 'yes']) assert.equal(isGodModeFlag(value), false, String(value));
  assert.equal(isGodModeFlag('true'), true);
});

test('app.config.js returns app.json unchanged without the flag', () => {
  for (const value of [undefined, 'false', '']) {
    const config = structuredClone(appJson.expo);
    const result = withFlag(value, () => appConfig({ config }));
    assert.deepEqual(result, appJson.expo);
  }
});

test('god mode config is "Middlemain Dev" with .dev bundle id and package', () => {
  const result = withFlag('true', () => appConfig({ config: structuredClone(appJson.expo) }));
  assert.equal(result.name, 'Middlemain Dev');
  assert.equal(result.ios.bundleIdentifier, `${appJson.expo.ios.bundleIdentifier}.dev`);
  assert.equal(result.android.package, `${appJson.expo.android.package}.dev`);
  assert.equal(result.version, appJson.expo.version);
});

test('AI Control defaults: production everything off; god mode pre-checks everything', () => {
  const prod = defaultAiControlSettings(false);
  assert.equal(prod.enabled, false);
  assert.equal(prod.keepAlive, false);
  assert.ok(AI_CONTROL_PERMISSIONS.every(p => prod.permissions[p] === false));
  const god = defaultAiControlSettings(true);
  assert.equal(god.enabled, true);
  assert.equal(god.keepAlive, false);
  assert.ok(AI_CONTROL_PERMISSIONS.every(p => god.permissions[p] === true));
  assert.deepEqual(parseAiControlSettings('not json', false), prod);
  assert.equal(parseAiControlSettings(JSON.stringify({ permissions: { open_tabs: true } }), false).permissions.open_tabs, true);
  assert.equal(AI_CONTROL_WARNING, 'The AI will only see what you explicitly allow. It cannot access your phone files, camera, or anything outside Middlemain.');
});

test('purchase unlocks are gated only by GOD_MODE, never by a runtime switch', () => {
  const source = readFileSync(new URL('../artifacts/middlemain/context/PurchaseContext.tsx', import.meta.url), 'utf8');
  assert.match(source, /import \{ GOD_MODE \} from '@\/constants\/buildFlavor'/);
  assert.match(source, /hasRemovedAds: GOD_MODE \|\| isPro \|\| owned\.has\(REMOVE_ADS_SKU\)/);
  assert.doesNotMatch(source, /EXPO_PUBLIC_DEV_UNLOCK_ALL|AsyncStorage\.getItem\([^)]*unlock/i);
  const flavor = readFileSync(new URL('../artifacts/middlemain/constants/buildFlavor.ts', import.meta.url), 'utf8');
  assert.match(flavor, /isGodModeFlag\(process\.env\.EXPO_PUBLIC_DEV_UNLOCK_ALL\)/);
});
