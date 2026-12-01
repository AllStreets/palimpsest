/**
 * Settings' action contract (screens redesign stage 5, Task 9): the fixture
 * recorded from the old screen holds every write Settings can send, so Task
 * 11's rebuild is held to all of them. Each row of Task 10's weight table
 * names its call here, and the fixture must carry it under one of its four
 * keys (settings, school, autonomy, market).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { SETTINGS_WEIGHT } from '../app/src/ui/settings-words.js';

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

const fixture = JSON.parse(readFileSync(new URL('../tools/fixtures/settings-act-calls.json', import.meta.url), 'utf8')) as Record<string, Call[]>;
const all = Object.values(fixture).flat();
const patches = all.filter((c) => c.method === 'PATCH' && c.path === '/api/settings').map((c) => c.body);
const autonomy = (move: string) => all.filter((c) => c.method === 'POST' && c.path.startsWith('/api/autonomy/') && c.path.endsWith(`/${move}`));

/** Task 10's table, row by row: the control, and whether the fixture carries its call. */
const TABLE: Array<[string, () => boolean]> = [
  ['apiEnabled', () => patches.some((b) => typeof (b.anthropicApi as { enabled?: unknown } | undefined)?.enabled === 'boolean')],
  ['apiDaily', () => patches.some((b) => typeof (b.anthropicApi as { dailyUsd?: unknown } | undefined)?.dailyUsd === 'number')],
  ['keyStore', () => all.some((c) => c.method === 'POST' && c.path === '/api/providers/anthropic/key')],
  ['keyRemove', () => all.some((c) => c.method === 'DELETE' && c.path === '/api/providers/anthropic/key')],
  ['hook', () => all.some((c) => c.path === '/api/usage/hook/install') && all.some((c) => c.path === '/api/usage/hook/uninstall')],
  ...(['keepAwake', 'dayCapPct', 'nightCapPct', 'hardStopPct', 'claudeConcurrency', 'localConcurrency', 'bidWindowSec', 'auditOnConnect', 'auditModel', 'auditMaxCredits', 'quality'] as const).map(
    (k): [string, () => boolean] => [k, () => patches.some((b) => k in b)],
  ),
  ['schoolEnabled', () => patches.some((b) => 'enabled' in ((b.school as object | undefined) ?? {}))],
  ...(['window', 'idleMinutes', 'allowLowPower', 'designer', 'understudy', 'commitsAsWork'] as const).map(
    (k): [string, () => boolean] => [`schoolOther.${k}`, () => patches.some((b) => k in ((b.school as object | undefined) ?? {}))],
  ),
  ['schoolCredits', () => patches.some((b) => 'claudeCreditsPerDay' in ((b.school as object | undefined) ?? {}))],
  ['trainNow', () => all.some((c) => c.method === 'POST' && c.path === '/api/school/train-now')],
  ['stopTraining', () => all.some((c) => c.method === 'DELETE' && c.path === '/api/school/train-now')],
  ['downloadBase', () => all.some((c) => c.method === 'POST' && c.path === '/api/school/download-base')],
  ['grant', () => autonomy('grant').some((c) => Object.keys(c.body).length === 0)],
  ['regrant', () => autonomy('grant').some((c) => c.body.fromSettings === true)],
  ['decline', () => autonomy('decline').length > 0],
  ['revoke', () => autonomy('revoke').length > 0],
  ['kill', () => all.some((c) => c.method === 'POST' && c.path === '/api/stop' && c.body.on === true) && all.some((c) => c.path === '/api/stop' && c.body.on === false)],
];

test("the fixture holds one key per script that writes from Settings, the market's included", () => {
  assert.deepEqual(Object.keys(fixture).sort(), ['autonomy', 'market', 'school', 'settings']);
  for (const [k, calls] of Object.entries(fixture)) assert.ok(calls.length > 0, `${k} has calls`);
});

test("every control in Task 10's table has its call in the fixture", () => {
  const missing = TABLE.filter(([, has]) => !has()).map(([name]) => name);
  assert.deepEqual(missing, []);
});

test('no key the page stored is in the fixture, only its shape', () => {
  const text = JSON.stringify(fixture);
  assert.ok(!/sk-ant-/.test(text), 'no API key in the fixture');
  for (const c of all.filter((x) => x.path === '/api/providers/anthropic/key' && x.method === 'POST')) assert.deepEqual(c.body, { key: '(the key as typed)' });
});

test('every write the fixture holds goes to a route Settings owns', () => {
  const owned = /^\/api\/(settings|stop|usage\/hook\/(install|uninstall)|providers\/anthropic\/key|school\/(train-now|download-base)|autonomy\/[^/]+\/[^/]+\/[^/]+\/(grant|decline|revoke))$/;
  for (const c of all) assert.match(c.path, owned, `${c.method} ${c.path}`);
});

test('every weighted control in SETTINGS_WEIGHT names a call the fixture holds, and every call row has a weight', () => {
  // School hours, idle wait, Low Power, designer, understudy and commits as work share one weight (schoolOther).
  const rows = new Set(TABLE.map(([name]) => name.split('.')[0]));
  const weighted = Object.keys(SETTINGS_WEIGHT);
  assert.deepEqual(weighted.filter((c) => !rows.has(c)), [], 'a weight with no fixture call');
  assert.deepEqual([...rows].filter((r) => !weighted.includes(r)), [], 'a fixture call with no weight');
  for (const c of weighted) assert.ok(TABLE.filter(([name]) => name.split('.')[0] === c).every(([, has]) => has()), `${c}'s call is in the fixture`);
});
