/**
 * The screens redesign's stills tool (Stage 5 Task 3): its engine's keychain
 * is a file inside its own scratch run folder, never his login keychain; it
 * knows School, Treasury and Settings; it writes WebP itself; and the
 * ui-test excuses a deliberate refusal through one helper, which takes out
 * one console line for each refusal the page actually saw.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const uncomment = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('the harness refuses a keychain outside its scratch run folder', async () => {
  const { guardKeychain } = await import('../tools/redesign-harness.js');
  const tmp = '/scratch/redesign/run-1';
  assert.equal(guardKeychain(join(tmp, 'redesign.keychain-db'), tmp), join(tmp, 'redesign.keychain-db'));
  for (const bad of [
    `${process.env.HOME ?? '/Users/x'}/Library/Keychains/login.keychain-db`,
    '/scratch/redesign/run-1-other/redesign.keychain-db',
    join(tmp, '..', 'redesign.keychain-db'),
    tmp,
    'login.keychain-db',
  ]) {
    assert.throws(() => guardKeychain(bad, tmp), /keychain/, `refuses ${bad}`);
  }
});

test('the harness hands its engine that keychain and the sample keychain in front of it', () => {
  const src = uncomment(read('tools/redesign-harness.ts'));
  assert.match(src, /installKeychainStandIn\(\)/, 'the sample keychain stands in front of the spawner');
  assert.match(src, /startServer\(\{\s*port,\s*claudeSettingsPath,\s*keychain\s*\}\)/, 'the engine is named the scratch keychain');
  assert.match(src, /guardKeychain\(/, 'and the guard runs before it starts');
  assert.ok(src.indexOf('installKeychainStandIn()') < src.indexOf('startServer('), 'the stand-in is installed before the engine starts');
});

test('the stills tool knows School, Treasury and Settings, writes WebP and keeps its first close failure', () => {
  const src = uncomment(read('tools/redesign-screens.ts'));
  for (const s of ['school', 'treasury', 'settings']) {
    assert.match(src, new RegExp(`\\b${s}: \\{ hash: '#/${s}'`), `SCREENS has ${s} at #/${s}`);
  }
  assert.match(src, /cwebp/, 'the tool runs cwebp');
  assert.match(src, /'-q',\s*'82'/, 'at quality 82');
  assert.match(src, /rmSync\(png/, 'and removes the PNG');
  for (const still of ['school-net', 'school-voyage', 'school-hover-dome', 'treasury-stale', 'treasury-open', 'treasury-hover-firm', 'settings-caps', 'settings-grant-on', 'settings-api-on', 'settings-stopped']) {
    assert.match(src, new RegExp(`'${still}'`), `it shoots ${still}`);
  }
  const close = /async function closeScreen[\s\S]*?\n\}/.exec(src);
  assert.ok(close, 'closeScreen exists');
  assert.match(close[0], /throw first/, 'closeScreen throws its first failure');
});

class FakePage extends EventEmitter {
  respond(status: number): void {
    this.emit('response', { status: () => status });
  }
}

test('excuseStatus takes out one console line for each refusal the page saw while it ran', async () => {
  const { excuseStatus } = await import('../tools/ui-test.js');
  const page = new FakePage();
  const errors = ['Failed to load resource: the server responded with a status of 409 (Conflict)', 'boom'];
  // A 409 before the call is not excused.
  await excuseStatus(errors, page, 409, async () => {
    page.respond(409);
    errors.push('Failed to load resource: the server responded with a status of 409 (Conflict)');
    page.respond(200);
    page.respond(400);
    errors.push('Failed to load resource: the server responded with a status of 400 (Bad Request)');
  });
  assert.deepEqual(errors, ['Failed to load resource: the server responded with a status of 409 (Conflict)', 'boom', 'Failed to load resource: the server responded with a status of 400 (Bad Request)']);
  assert.equal(page.listenerCount('response'), 0, 'the listener is taken off again');
  // A 409 seen after the call is not counted.
  page.respond(409);
  assert.equal(errors.length, 3);
});

test('excuseStatus takes the listener off even when the call throws', async () => {
  const { excuseStatus } = await import('../tools/ui-test.js');
  const page = new FakePage();
  await assert.rejects(excuseStatus([], page, 409, async () => {
    throw new Error('the check broke');
  }), /the check broke/);
  assert.equal(page.listenerCount('response'), 0);
});

test('every console excusal in the ui-test goes through the helper', () => {
  const src = uncomment(read('tools/ui-test.ts'));
  assert.ok(!/consoleErrors\.findIndex\(\(t\) => \/status of 40/.test(src), 'no copied excusal loop is left');
  assert.match(src, /export async function excuse409\(page: Page, during: \(\) => Promise<unknown>\): Promise<void>/);
  for (const only of ['treasury', 'settings']) {
    assert.match(src, new RegExp(`process\\.env\\.UI_ONLY === '${only}'`), `UI_ONLY=${only} is a mode`);
  }
});
