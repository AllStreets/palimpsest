/**
 * The Repos screen's push-mode reason (P2 Task 21 minor): a reason the
 * engine gave for refusing push mode stands only until the repo it was about
 * changes, or the stream comes back after missing events.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/repos-words.js';
import { assertVoice, exportedStrings } from './voice.js';

import { forgetPushWhy } from '../app/src/ui/repos-words.js';
import type { Repo } from '../shared/types.js';

const repo = (fullName: string) => ({ fullName });

test('a push-mode reason is forgotten when its repo reconnects, re-analyses or changes, and all of them when the stream comes back', () => {
  const why = new Map([
    ['acme/one', 'The repo has no build command.'],
    ['acme/two', 'The repo has no test command.'],
  ]);
  forgetPushWhy(why, { type: 'repo.analyzing', data: { repo: repo('acme/one') } });
  assert.equal(why.size, 2, 'a step changes nothing the reason was about');
  for (const type of ['repo.connected', 'repo.disconnected', 'repo.analyzed', 'repo.patched']) {
    why.set('acme/one', 'stale');
    forgetPushWhy(why, { type, data: { repo: repo('acme/one') } });
    assert.equal(why.has('acme/one'), false, `${type} kept the reason`);
    assert.equal(why.has('acme/two'), true, `${type} dropped another repo's reason`);
  }
  why.set('acme/one', 'stale');
  forgetPushWhy(why, { type: 'engine.reconnected', data: null });
  assert.equal(why.size, 0);
});

test('the Repos count keeps its room when there is nothing to count, so the head never shifts', async () => {
  const { repoCount } = await import('../app/src/ui/repos-words.js');
  assert.deepEqual(repoCount(6), { text: '6', shown: true });
  assert.deepEqual(repoCount(12), { text: '12', shown: true });
  // A fresh home: the count is held, unseen, at the width of one figure, so Settings and Find stand where they always do.
  assert.deepEqual(repoCount(0), { text: '0', shown: false });
  assert.deepEqual(repoCount(-1), { text: '0', shown: false });
});

test('the Root control says in plain words what a root is and that choosing one changes the tower (audit 2026-11-17)', async () => {
  const { ROOT_LABEL, ROOT_NOTE, rootChoiceName } = await import('../app/src/ui/repos-words.js');
  assert.equal(ROOT_LABEL, 'Tower root');
  assert.match(ROOT_NOTE, /base style of this repo's tower/);
  assert.match(ROOT_NOTE, /choosing one rebuilds the tower/i);
  // Each glyph's accessible name says what it is; the radio's checked state says which is chosen.
  assert.equal(rootChoiceName('Beaux-Arts'), 'Beaux-Arts root');
  assert.equal(rootChoiceName('Chicago school'), 'Chicago school root');
});

// ---------------------------------------------------------------- screens redesign stage 4, Task 7

const NOW = Date.parse('2026-11-21T12:00:00Z');
const DAY = 86_400_000;

function aRepo(fullName: string, over: Partial<Repo> = {}): Repo {
  return {
    fullName,
    private: false,
    defaultBranch: 'main',
    language: 'TypeScript',
    description: null,
    connected: true,
    pushMode: false,
    root: 'beauxarts',
    slot: 0,
    status: 'ready',
    error: null,
    connectedAt: '2026-11-01T00:00:00Z',
    analyzedAt: '2026-11-01T00:00:00Z',
    market: false,
    label: 'palimpsest',
    checks: null,
    halted: null,
    strikes: 0,
    joinedAt: '2026-11-01T00:00:00Z',
    auditedAt: null,
    ...over,
  };
}

test('a ready repo reads its floors and when it was audited', async () => {
  const { repoReadouts } = await import('../app/src/ui/repos-words.js');
  const r = aRepo('hoshi/kumo', { auditedAt: new Date(NOW - 3 * DAY).toISOString() });
  assert.deepEqual(repoReadouts(r, 18, '', NOW), [{ v: '18', k: 'floors' }, { v: 'audited 3d' }]);
  assert.deepEqual(repoReadouts(r, 1, '', NOW)[0], { v: '1', k: 'floor' });
  assert.deepEqual(repoReadouts(aRepo('hoshi/kumo'), 4, '', NOW)[1], { v: 'never audited', tone: 'quiet' });
});

test('a halted repo says so first, as a failure', async () => {
  const { repoReadouts } = await import('../app/src/ui/repos-words.js');
  const r = aRepo('hoshi/kumo', { halted: { at: new Date(NOW - 3_600_000).toISOString(), reason: 'Three failed inspections' } });
  assert.deepEqual(repoReadouts(r, 18, '', NOW)[0], { v: 'halted', tone: 'fail' });
});

test('an analyzing repo reads its step of four, as a warning', async () => {
  const { repoReadouts, STEPS } = await import('../app/src/ui/repos-words.js');
  assert.equal(STEPS.length, 4);
  const r = aRepo('hoshi/kumo', { status: 'analyzing' });
  assert.deepEqual(repoReadouts(r, null, 'log', NOW), [{ v: 'analyzing 2/4', tone: 'warn' }]);
  assert.deepEqual(repoReadouts(r, 12, 'floors', NOW), [{ v: 'analyzing 4/4', tone: 'warn' }]);
  // Before the first step is heard, the step is not guessed.
  assert.deepEqual(repoReadouts(r, null, '', NOW), [{ v: 'analyzing', tone: 'warn' }]);
  assert.deepEqual(repoReadouts(aRepo('hoshi/kumo', { status: 'error', error: 'gh failed' }), null, '', NOW), [{ v: 'error', tone: 'fail' }]);
});

test('an unconnected repo has no floors readout, nor any other', async () => {
  const { repoReadouts, repoPinFigure } = await import('../app/src/ui/repos-words.js');
  const r = aRepo('hoshi/kumo', { connected: false, auditedAt: new Date(NOW - DAY).toISOString() });
  const said = repoReadouts(r, 18, '', NOW);
  assert.equal(said.some((x) => x.k === 'floors' || x.k === 'floor'), false);
  assert.deepEqual(said, []);
  assert.equal(repoPinFigure(r, 18), '');
});

test('a floor count not read yet never prints null', async () => {
  const { repoReadouts, repoPinFigure, streamWords } = await import('../app/src/ui/repos-words.js');
  const r = aRepo('hoshi/kumo');
  const said = repoReadouts(r, null, '', NOW);
  assert.equal(said.some((x) => /null|undefined|NaN/.test(`${x.v} ${x.k ?? ''}`)), false, JSON.stringify(said));
  assert.equal(said.some((x) => x.k === 'floors'), false);
  assert.doesNotMatch(repoPinFigure(r, null), /null|undefined|NaN/);
  assert.equal(streamWords([r], new Map(), NOW).some((w) => /null|undefined|NaN/.test(w)), false);
});

test('the head figures: in the city, market on, push on, halted (lit above 0)', async () => {
  const { reposFigures } = await import('../app/src/ui/repos-words.js');
  const repos = [
    aRepo('a/one', { market: true, pushMode: true }),
    aRepo('a/two', { market: true, halted: { at: new Date(NOW).toISOString(), reason: 'x' } }),
    aRepo('a/three'),
    aRepo('a/off', { connected: false, market: true, pushMode: true }),
  ];
  assert.deepEqual(reposFigures(repos, 11), [
    { value: '03', label: 'in the city, of 11' },
    { value: '02', label: 'market on' },
    { value: '01', label: 'push on' },
    { value: '01', label: 'halted', tone: 'hot' },
  ]);
  const calm = reposFigures([aRepo('a/one')], 0);
  assert.deepEqual(calm[0], { value: '01', label: 'in the city' });
  assert.deepEqual(calm[3], { value: '00', label: 'halted' });
});

test("a pin's figure is the repo's state, or its floors once ready", async () => {
  const { repoPinFigure } = await import('../app/src/ui/repos-words.js');
  assert.equal(repoPinFigure(aRepo('a/one'), 18), '18 floors');
  assert.equal(repoPinFigure(aRepo('a/one'), 1), '1 floor');
  assert.equal(repoPinFigure(aRepo('a/one'), null), 'ready');
  assert.equal(repoPinFigure(aRepo('a/one', { status: 'analyzing' }), null), 'analyzing');
  assert.equal(repoPinFigure(aRepo('a/one', { status: 'error' }), null), 'error');
  assert.equal(repoPinFigure(aRepo('a/one', { halted: { at: new Date(NOW).toISOString(), reason: 'x' } }), 18), 'halted');
});

test('the stream carries the connected repos and their figures, in slot order, short and clean', async () => {
  const { streamWords } = await import('../app/src/ui/repos-words.js');
  const repos = [aRepo('a/two', { slot: 1 }), aRepo('a/one', { slot: 0 }), aRepo('a/off', { connected: false })];
  assert.deepEqual(streamWords(repos, new Map([['a/one', 18], ['a/two', 4]]), NOW), ['one', '18', 'never audited', 'two', '4', 'never audited']);
  const hostile = aRepo('evil/‮abc<img onerror=x>', { slot: 0 });
  for (const w of streamWords([hostile], new Map(), NOW)) assert.doesNotMatch(w, /‮/);
  const many = Array.from({ length: 30 }, (_, i) => aRepo(`a/r${i}`, { slot: i }));
  assert.ok(streamWords(many, new Map(), NOW).length <= 24);
});

test('the words moved from the screen still say what they said', async () => {
  const { PUSH_NOTE, marketNote, STEPS } = await import('../app/src/ui/repos-words.js');
  assert.equal(PUSH_NOTE, 'merges to main after inspection; needs a test and a build command');
  assert.equal(marketNote('palimpsest'), 'issues labelled palimpsest post jobs');
  assert.deepEqual(STEPS, [
    ['mirror', 'Cloning history'],
    ['log', 'Reading history'],
    ['prs', 'Reading pull requests'],
    ['floors', 'Laying out floors'],
  ]);
});

test('no word on the Repos screen carries an em dash, a double hyphen or an emoji', async () => {
  const w = await import('../app/src/ui/repos-words.js');
  const said: string[] = [w.PUSH_NOTE, w.marketNote('palimpsest'), w.ROOT_LABEL, w.ROOT_NOTE, w.rootChoiceName('Gothic'), ...w.STEPS.flat()];
  const states: Array<Partial<Repo>> = [
    {},
    { status: 'analyzing' },
    { status: 'error' },
    { status: 'idle' },
    { connected: false },
    { auditedAt: new Date(NOW - 50_000).toISOString() },
    { auditedAt: new Date(NOW - 5 * 3_600_000).toISOString() },
    { halted: { at: new Date(NOW).toISOString(), reason: 'x' }, market: true, pushMode: true },
  ];
  for (const s of states) {
    const r = aRepo('a/one', s);
    for (const step of ['', ...w.STEPS.map(([k]) => k)]) for (const x of w.repoReadouts(r, 3, step, NOW)) said.push(x.v, x.k ?? '');
    said.push(w.repoPinFigure(r, 3), w.repoPinFigure(r, null));
  }
  for (const f of w.reposFigures(states.map((s, i) => aRepo(`a/r${i}`, s)), 20)) said.push(f.value, f.label);
  said.push(...w.streamWords(states.map((s, i) => aRepo(`a/r${i}`, { ...s, slot: i })), new Map(), NOW));
  assertVoice(said, 'repos-words');
});

// ---------------------------------------------------------------- screens redesign stage 4, Task 8

test('a ready repo with no floors yet reads root only, quietly, never a bare 0 floors', async () => {
  const { repoReadouts, repoPinFigure, streamWords } = await import('../app/src/ui/repos-words.js');
  const r = aRepo('a/fresh', { auditedAt: null });
  assert.deepEqual(repoReadouts(r, 0, '', NOW), [{ v: 'root only', tone: 'quiet' }, { v: 'never audited', tone: 'quiet' }]);
  assert.equal(repoPinFigure(r, 0), 'root only');
  assert.equal(streamWords([r], new Map([['a/fresh', 0]]), NOW).includes('0'), false);
  // One floor is a floor, as before.
  assert.deepEqual(repoReadouts(r, 1, '', NOW)[0], { v: '1', k: 'floor' });
});

test('every string repos-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  assertVoice(words, 'repos-words');
});
