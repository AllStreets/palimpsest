/**
 * The district page's words (Task 40): where each check came from, and which
 * screenshot routes it accepts. Pure functions, no DOM.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/district-words.js';
import { assertVoice, exportedStrings } from './voice.js';

import { isRoute, sourceOf } from '../app/src/ui/district-words.js';
import type { RepoChecks } from '../shared/types.js';

const checks = (o: Partial<RepoChecks> = {}): RepoChecks => ({ test: 'npm test', typecheck: null, lint: null, build: 'npm run build', screenshot: null, preview: null, shots: [], install: 'npm ci', ecosystems: ['npm'], detected: true, ...o });

test('a check says detected, set by you, or none', () => {
  assert.equal(sourceOf(checks(), 'test'), 'detected');
  assert.equal(sourceOf(checks(), 'lint'), 'none');
  assert.equal(sourceOf(checks({ test: 'vitest run', detected: false, setByYou: ['test'] }), 'test'), 'set by you');
  assert.equal(sourceOf(checks({ detected: false, setByYou: ['test'] }), 'build'), 'detected', 'only what he changed is his');
  assert.equal(sourceOf(null, 'test'), 'none');
});

test('a check he emptied says none, not set by you', () => {
  assert.equal(sourceOf(checks({ build: null, detected: false, setByYou: ['build'] }), 'build'), 'none');
  assert.equal(sourceOf(checks({ shots: [], detected: true, setByYou: ['shots'] }), 'shots'), 'none');
  assert.equal(sourceOf(checks({ preview: null, setByYou: ['preview'] }), 'preview'), 'none');
});

test('a route starts with a slash and holds no space, control character or backslash', () => {
  assert.equal(isRoute('/settings'), true);
  assert.equal(isRoute('/'), true);
  assert.equal(isRoute('settings'), false);
  assert.equal(isRoute('/a b'), false);
  assert.equal(isRoute('/a\\b'), false);
  assert.equal(isRoute('/\\evil.example'), false);
  assert.equal(isRoute(`/${'x'.repeat(200)}`), false);
});

test('every string district-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  // Its words: where each check came from.
  for (const f of ['test', 'lint'] as const) words.push(voiceOf.sourceOf(checks(), f), voiceOf.sourceOf(checks({ setByYou: [f] }), f));
  assertVoice(words, 'district-words');
});

// ---------------------------------------------------------------- the page on the screens layer (stage 5, Task 17)

import { CHECK_CAP_FACTOR, CHECK_MAX_MS, CHECK_MS, PROTECTED_RECHECK_MS, PUSH_MODE_NEEDS } from '../shared/market-rules.js';
import type { Floor, Job, Repo } from '../shared/types.js';
import {
  CHECK_CAP_LINE,
  CHECK_CAP_SHORT,
  CHECK_WORDS,
  districtReadouts,
  districtStream,
  haltWords,
  jobGroups,
  jobReadouts,
  protectedMain,
  pushHeld,
  RECHECK_LINE,
  towerTicks,
} from '../app/src/ui/district-words.js';
import * as engineChecks from '../engine/guild/checks.js';
import * as engineShip from '../engine/market/ship.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86_400_000;
const repo = (o: Partial<Repo> = {}): Repo => ({
  fullName: 'tidewater/harbor-ledger',
  private: false,
  defaultBranch: 'main',
  language: 'TypeScript',
  description: 'Berths.',
  connected: true,
  pushMode: false,
  root: 'beauxarts',
  slot: 0,
  status: 'ready',
  error: null,
  connectedAt: null,
  analyzedAt: null,
  market: true,
  label: 'palimpsest',
  checks: checks(),
  halted: null,
  strikes: 0,
  joinedAt: '2026-11-02T10:00:00Z',
  auditedAt: null,
  ...o,
});
const broken = (xs: string[]): void => {
  for (const w of xs) assert.ok(w && !/NaN|null|undefined/.test(w), `a broken figure: "${w}"`);
};

test('the caps the page says are the engine’s own: one place, shared', () => {
  assert.equal(engineChecks.CHECK_MS, CHECK_MS);
  assert.equal(engineChecks.CHECK_CAP_FACTOR, CHECK_CAP_FACTOR);
  assert.equal(engineChecks.CHECK_MAX_MS, CHECK_MAX_MS);
  assert.equal(engineShip.PROTECTED_RECHECK_MS, PROTECTED_RECHECK_MS);
  assert.equal(CHECK_CAP_LINE, "Each check may take 2.5 times as long as it took at this repo's baseline, at least 15 and at most 40 minutes. With no baseline yet, 15 minutes.");
  assert.equal(CHECK_CAP_SHORT, 'cap 2.5 times its baseline');
  assert.match(RECHECK_LINE, /install/);
  assert.match(RECHECK_LINE, /test and the build/);
});

test('the six checks keep their order, install, test and build among them', () => {
  assert.deepEqual(CHECK_WORDS.map(([k]) => k), ['install', 'test', 'typecheck', 'lint', 'build', 'screenshot']);
  for (const [, name, what] of CHECK_WORDS) assert.ok(name && what);
});

test('a protected main: the engine’s sentence, when it was found, and the seven-day recheck', () => {
  assert.equal(protectedMain(repo(), NOW), null);
  const at = new Date(NOW - 2 * DAY).toISOString();
  const p = protectedMain(repo({ protectedBranch: { branch: 'main', at, detail: 'protected branch hook declined' } }), NOW)!;
  assert.equal(p.head, 'main protected');
  assert.equal(p.stale, false);
  assert.match(p.line, /^main is protected, so push mode opens a PR and merges it\. Found 29 November 2026; push mode tries a direct push again from 6 December 2026\.$/);
  assert.equal(p.detail, 'GitHub said: protected branch hook declined.');
  // Past seven days the engine tries a direct push again, and the page says so.
  const old = protectedMain(repo({ protectedBranch: { branch: 'main', at: new Date(NOW - 8 * DAY).toISOString(), detail: '' } }), NOW)!;
  assert.equal(old.stale, true);
  assert.match(old.line, /a direct push again on its next ship/);
  assert.equal(old.detail, '');
  // Another branch than the default is not the default branch's protection.
  assert.equal(protectedMain(repo({ protectedBranch: { branch: 'trunk', at, detail: '' } }), NOW), null);
  assert.equal(protectedMain(repo({ protectedBranch: { branch: 'main', at: 'not a date', detail: '' } }), NOW), null);
});

test('push mode held: the engine’s reason, in a few words', () => {
  assert.equal(pushHeld(repo()), null);
  assert.deepEqual(pushHeld(repo({ checks: checks({ build: null }) })), { short: 'needs a build', why: PUSH_MODE_NEEDS });
  assert.deepEqual(pushHeld(repo({ checks: checks({ test: null }) })), { short: 'needs a test', why: PUSH_MODE_NEEDS });
  assert.deepEqual(pushHeld(repo({ checks: null })), { short: 'needs test, build', why: PUSH_MODE_NEEDS });
  assert.equal(pushHeld(repo({ pushMode: true, checks: checks({ build: null }) })), null, 'a switch already on is never held');
});

test('the head’s figures: halted first, push on, a protected main, strikes, never a broken figure', () => {
  const plain = districtReadouts(repo(), 115, NOW).map((r) => r.v);
  assert.deepEqual(plain, ['115', 'never audited', 'market on']);
  const busy = districtReadouts(repo({ pushMode: true, strikes: 2, auditedAt: new Date(NOW - 3 * DAY).toISOString(), protectedBranch: { branch: 'main', at: new Date(NOW - DAY).toISOString(), detail: '' } }), 3, NOW);
  assert.deepEqual(busy.map((r) => r.v), ['3', 'audited 3d', 'market on', 'push on', 'main protected', '2/3 strikes']);
  assert.equal(busy.find((r) => r.v === '2/3 strikes')?.tone, 'warn');
  const halted = districtReadouts(repo({ halted: { at: new Date(NOW).toISOString(), reason: 'x' }, strikes: 3, market: false }), null, NOW);
  assert.equal(halted[0].v, 'halted');
  assert.equal(halted[0].tone, 'fail');
  assert.ok(!halted.some((r) => /strikes/.test(r.v)), 'a halted repo says halted, not its strikes again');
  assert.deepEqual(districtReadouts(repo({ connected: false }), null, NOW), []);
  broken([...plain, ...busy.map((r) => r.v), ...halted.map((r) => r.v)]);
});

test('halt and strikes in words', () => {
  assert.deepEqual(haltWords(repo(), NOW), { title: 'No strikes', reason: 'Its last inspection passed, or none has run. Three failed inspections in a row halt the repo.' });
  assert.equal(haltWords(repo({ strikes: 2 }), NOW).title, '2 strikes of three');
  assert.match(haltWords(repo({ strikes: 2 }), NOW).reason, /^One more failed inspection/);
  const h = haltWords(repo({ halted: { at: new Date(NOW - 2 * 3_600_000).toISOString(), reason: 'Three failed inspections in a row' } }), NOW);
  assert.equal(h.title, 'Halted 2 hours ago');
  assert.equal(h.reason, 'Three failed inspections in a row. Its jobs wait, and no new ones open, until you resume.');
});

const job = (o: Partial<Job>): Job => ({ id: 'j', repo: 'tidewater/harbor-ledger', source: 'issue', issue: 1, title: 'T', tier: 'normal', value: 60, status: 'open', postedAt: new Date(NOW).toISOString(), ...o }) as Job;

test('its proposals and jobs as Jobs’ groups: waiting on you, under way, done', () => {
  const g = jobGroups([job({ id: 'a', status: 'merged' }), job({ id: 'b', status: 'proposed', source: 'harness', issue: null }), job({ id: 'c', status: 'running' }), job({ id: 'd', status: 'open', postedAt: new Date(NOW + 1000).toISOString() })]);
  assert.deepEqual(g.map((x) => [x.key, x.jobs.map((j) => j.id)]), [
    ['you', ['b']],
    ['live', ['d', 'c']],
    ['done', ['a']],
  ]);
  assert.deepEqual(jobGroups([]), []);
  const r = jobReadouts(job({ status: 'proposed', source: 'harness', issue: null }));
  assert.deepEqual(r.map((x) => x.v), ['waiting on you', 'normal', '60', 'harness']);
  assert.equal(r[0].tone, 'warn');
  assert.deepEqual(jobReadouts(job({ status: 'merged', issue: 214 })).map((x) => x.v), ['merged', 'normal', '60', '#214']);
  assert.equal(jobReadouts(job({ status: 'proposed', source: 'deploy-fix', issue: null })).at(-1)?.v, 'deploy fix');
  assert.equal(jobReadouts(job({ status: 'proposed', source: 'dependency', issue: null })).at(-1)?.v, 'Dependabot');
  broken(r.map((x) => x.v));
});

const floor = (id: string, o: Partial<Floor> = {}): Floor => ({ id, repo: 'tidewater/harbor-ledger', kind: 'pr', refs: [], title: `Floor ${id}`, at: '2026-11-01T00:00:00Z', era: 'stone', size: 'S', lines: 1, claude: false, founding: true, url: null, ...o }) as Floor;

test('the tower as ticks: each floor a tick that names its job, the newest kept when it is tall', () => {
  const earned = (state: 'lit' | 'waiting' | 'scar', jobId: string) => ({ founding: false, earned: { jobId, runId: 'r', agentId: 'a', firmId: 'f', state, reverted: false } }) as Partial<Floor>;
  const t = towerTicks([floor('1'), floor('2', earned('lit', 'job-9')), floor('3', { ...earned('scar', 'job-10'), title: '<b>x</b>' })], 120);
  assert.deepEqual(t.map((x) => [x.state, x.jobId]), [
    ['founding', null],
    ['lit', 'job-9'],
    ['scar', 'job-10'],
  ]);
  assert.equal(t[1].label, 'Floor 2, built for its job, lit');
  assert.equal(t[0].label, 'Floor 1');
  assert.ok(t[2].label.startsWith('<b>x</b>'), 'a title is cleaned and set as text, never markup');
  const tall = towerTicks(Array.from({ length: 300 }, (_, i) => floor(String(i))), 120);
  assert.equal(tall.length, 120);
  assert.equal(tall.at(-1)?.id, '299');
  assert.deepEqual(towerTicks([], 120), []);
});

test('the stream: its short name and its figures', () => {
  assert.deepEqual(districtStream(repo({ pushMode: true }), 4, NOW), ['harbor-ledger', '4', 'never audited', 'market on', 'push on']);
});

test('the page’s words keep his voice', () => {
  const words = exportedStrings(voiceOf);
  const at = new Date(NOW - 2 * DAY).toISOString();
  const p = protectedMain(repo({ protectedBranch: { branch: 'main', at, detail: 'declined -- by a rule' } }), NOW)!;
  words.push(p.head, p.line, p.detail, ...Object.values(haltWords(repo({ strikes: 1 }), NOW)), ...districtReadouts(repo({ pushMode: true, strikes: 1 }), 2, NOW).map((r) => r.v));
  assertVoice(words, 'district-words');
});
