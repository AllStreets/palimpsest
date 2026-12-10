/**
 * Lessons (Dec 10): planted bugs graded apart from every split, only to
 * teach a LoRA its first read_file call on what a race shows. A tiny JS repo
 * with a real `node --test` suite in a temp bare mirror, the sandbox off
 * (test safety rule 7), a temp data home and Beagle's store under its temp
 * school (rule 13). The gate is a fake; every grade's process group is
 * guarded. Nothing reaches a real repo, GitHub, the network or Beagle's real home.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realSpawner, setSpawner, type Spawner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { getRepo } from '../engine/repos.js';
import { arenaInfo, arenaTasks, buildPlanted, candidatesOf, lessonCandidatesOf, lessonsOf, plantLessons, setArenaGatePoll, setLessonCaps, type PlantedTruth } from '../engine/school/arenas.js';
import { closeBeagle, loadBeagle } from '../engine/school/beagle.js';
import { resetGateCache } from '../engine/school/gate.js';
import { holdTrain, liveTrains, setGate } from '../engine/school/trainer.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import type { GateState, Repo, TrainState } from '../shared/types.js';
import { checks, FULL, makeRepo, setUp, tearDown } from './guild-fixtures.js';
import { guardSpawner, killSpawned } from './spawn-guard.js';

/** 03:00 local on 12 November 2026: inside the default window. */
const NOW = new Date(2026, 10, 12, 3, 0).getTime();

const MATH = ['export function max(a, b) {', '  if (a > b) return a;', '  return b;', '}', '', 'export function isEven(n) {', '  return n % 2 === 0;', '}', ''].join('\n');
const WORDS = ['export function shout(s) {', "  return s.toUpperCase() + '!';", '}', '', 'export function longer(a, b) {', '  if (a.length > b.length) return a;', '  return b;', '}', '', 'export function twice(n) {', '  return n * 2;', '}', ''].join('\n');
const SUITE = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { max, isEven } from '../src/math.js';",
  "import { shout, longer, twice } from '../src/words.js';",
  "test('max', () => { assert.equal(max(3, 1), 3); assert.equal(max(1, 3), 3); });",
  "test('isEven', () => { assert.equal(isEven(4), true); assert.equal(isEven(3), false); });",
  "test('shout', () => { assert.equal(shout('hi'), 'HI!'); });",
  "test('longer', () => { assert.equal(longer('abc', 'a'), 'abc'); assert.equal(longer('a', 'abc'), 'abc'); });",
  "test('twice', () => { assert.equal(twice(3), 6); assert.equal(twice(0), 0); });",
  '',
].join('\n');

let spawns: string[] = [];
const guarded = guardSpawner(realSpawner);
const recording: Spawner = (cmd, args, opts) => {
  spawns.push(opts.cwd ?? '');
  return guarded(cmd, args, opts);
};
/** The run root (under paths().runs) a spawn ran in, or null. */
const rootOf = (cwd: string): string | null => {
  const rel = relative(paths().runs, cwd);
  return rel === '' || rel.startsWith('..') ? null : rel.split(sep)[0];
};

function gateState(ok: boolean, reason: string | null = null): GateState {
  return { kind: 'heavy', ok, reason, power: ok ? 'ac' : 'battery', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' };
}

function tinyRepo(): Repo {
  makeRepo(checks({ test: 'node --test test/all.test.js', install: 'true' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module' }, null, 2),
    'src/math.js': MATH,
    'src/words.js': WORDS,
    'test/all.test.js': SUITE,
  });
  return getRepo(FULL)!;
}

const stateFile = (id: string) => join(paths().school, 'arenas', id, 'state.json');

/**
 * A built arena whose build is made to have planted only in src/math.js (its state and tasks of
 * src/words.js taken out), as a build that tried a share of a big repo's bugs leaves the rest
 * unplanted. `sealWords` keeps one task of src/words.js, written to the sealed split.
 */
async function arena(sealWords = false): Promise<{ id: string; repo: Repo }> {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const state = JSON.parse(readFileSync(stateFile(info.id), 'utf8')) as { candidates: Array<{ mutant: { file: string }; state: string }> };
  state.candidates = state.candidates.filter((c) => c.mutant.file !== 'src/words.js');
  writeFileSync(stateFile(info.id), JSON.stringify(state));
  const words = arenaTasks(info.id).filter((t) => (t.truth as PlantedTruth).file === 'src/words.js');
  assert.ok(words.length > 0, 'the build kept bugs in src/words.js');
  const db = openDb();
  for (const [i, t] of words.entries()) {
    if (sealWords && i === 0) db.prepare("UPDATE arena_tasks SET split = 'sealed', json = ? WHERE id = ?").run(JSON.stringify({ ...t, split: 'sealed' }), t.id);
    else db.prepare('DELETE FROM arena_tasks WHERE id = ?').run(t.id);
  }
  spawns = [];
  return { id: info.id, repo };
}

beforeEach(() => {
  setUp('school-arena-lessons');
  process.env.BEAGLE_BACKOFF_MS = '0';
  spawns = [];
  setSpawner(recording);
  setGate(async () => gateState(true));
  setArenaGatePoll(10 * 60_000);
  patchSettings({ school: { ...getSettings().school, enabled: true } });
});

afterEach(async () => {
  killSpawned();
  resetGateCache();
  setArenaGatePoll(null);
  setLessonCaps(null);
  setGate(null);
  closeBeagle();
  delete process.env.BEAGLE_HOME;
  delete process.env.BEAGLE_BACKOFF_MS;
  await tearDown();
});

test('Dec 10: lessons are fresh planted bugs on lines no task holds, graded once each in their own root, stored apart: the tasks, Beagle\'s store and the sealed hash are unchanged', async () => {
  const { id } = await arena();
  const b = await loadBeagle();
  const tasksBefore = JSON.stringify(arenaTasks(id));
  const storeBefore = JSON.stringify(b.store.open().prepare('SELECT id, split, input, truth FROM tasks WHERE arena = ? ORDER BY id').all(id));
  const hashBefore = arenaInfo(id)!.sealedHash;
  const infoBefore = JSON.stringify(arenaInfo(id));
  const built = candidatesOf(id);

  const r = await plantLessons(NOW);
  assert.equal(r.status, 'done', r.reason ?? '');
  const lessons = lessonsOf(id);
  assert.ok(lessons.length > 0, 'some lessons are kept');
  assert.equal(r.planted, lessons.length);
  const tried = lessonCandidatesOf(id);
  assert.ok(tried.length >= lessons.length);

  // fresh: never a key the build planted, never a line any task's bug is on
  const keys = new Set(built.map((c) => c.key));
  const lines = new Set(arenaTasks(id).map((t) => `${(t.truth as PlantedTruth).file}\n${(t.truth as PlantedTruth).line}`));
  for (const c of tried) {
    assert.ok(!keys.has(c.key), `${c.key} was planted by the build`);
    assert.ok(!lines.has(`${c.mutant.file}\n${c.mutant.line}`), `${c.mutant.file}:${c.mutant.line} is a task's line`);
  }
  for (const l of lessons) {
    assert.equal(l.arena, id);
    assert.equal(l.repo, FULL);
    assert.equal(l.input.kind, 'planted');
    assert.equal(l.input.files, undefined, 'a lesson names no file: it is shown the layout, as a race shows a task that names none');
    assert.ok(l.input.failing.length > 0, 'it names the tests that fail');
    assert.ok(l.input.output.length > 0);
    assert.ok(!JSON.stringify(l.input).includes(paths().runs), 'no path of this Mac');
    assert.ok(tried.some((c) => c.key === l.key && c.state === 'kept' && c.mutant.file === l.file));
  }
  // graded once each, in the lessons' own root, which is cleared after
  const graded = spawns.filter((c) => rootOf(c) === `arena-${id}-lesson`);
  assert.equal(graded.length, tried.filter((c) => c.state !== 'untried').length, 'each candidate graded once');
  assert.ok(!spawns.some((c) => rootOf(c) === `arena-${id}-grade`), "the build's grading root is not used");
  assert.equal(existsSync(join(paths().runs, `arena-${id}-lesson`)), false, 'the lessons\' root is cleared');

  // nothing a race, a screen or a voyage reads has moved
  assert.equal(JSON.stringify(arenaTasks(id)), tasksBefore);
  assert.equal(JSON.stringify(b.store.open().prepare('SELECT id, split, input, truth FROM tasks WHERE arena = ? ORDER BY id').all(id)), storeBefore);
  assert.equal(arenaInfo(id)!.sealedHash, hashBefore);
  assert.equal(JSON.stringify(arenaInfo(id)), infoBefore);
  assert.equal(b.race.sealedHash(id), hashBefore, "Beagle's own sealed hash is the one recorded");
  const splits = openDb().prepare('SELECT DISTINCT split FROM arena_tasks').all() as Array<{ split: string }>;
  assert.ok(splits.every((s) => ['breeding', 'race', 'sealed'].includes(s.split)));
  assert.deepEqual(liveTrains(), [], 'its train has ended');

  // a second night has nothing left to try
  spawns = [];
  const again = await plantLessons(NOW + 86_400_000);
  assert.equal(again.planted, 0);
  assert.equal(spawns.length, 0);
  assert.deepEqual(lessonsOf(id), lessons);
});

test('Dec 10: no lesson is in a file a sealed task\'s bug is in', async () => {
  const { id } = await arena(true);
  const sealed = arenaTasks(id, 'sealed').map((t) => (t.truth as PlantedTruth).file);
  assert.ok(sealed.includes('src/words.js'));
  await plantLessons(NOW);
  assert.ok(lessonCandidatesOf(id).every((c) => !sealed.includes(c.mutant.file)), 'never planted in a sealed file');
  assert.deepEqual(lessonsOf(id), []);
});

test('Dec 10: a lesson whose line a task holds by the time it is read, or whose file is sealed since, is never read as a lesson', async () => {
  const { id } = await arena();
  await plantLessons(NOW);
  const lessons = lessonsOf(id);
  assert.ok(lessons.length >= 1);
  const one = lessonCandidatesOf(id).find((c) => c.key === lessons[0].key)!;
  // a rebuild's task on the same line
  openDb()
    .prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run(`${id}:zzz`, id, 'race', null, JSON.stringify({ id: `${id}:zzz`, arena: id, split: 'race', ref: null, input: {}, truth: { kind: 'planted', ...one.mutant, failing: [] } }));
  assert.ok(!lessonsOf(id).some((l) => l.key === one.key));
  openDb()
    .prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run(`${id}:yyy`, id, 'sealed', null, JSON.stringify({ id: `${id}:yyy`, arena: id, split: 'sealed', ref: null, input: {}, truth: { kind: 'planted', file: 'src/words.js', line: 999, original: 'x', mutated: 'y', failing: [] } }));
  assert.deepEqual(lessonsOf(id).filter((l) => l.file === 'src/words.js'), []);
});

test('Dec 10: at most the cap of lessons per arena, from at most the cap of tries', async () => {
  const { id } = await arena();
  setLessonCaps({ perArena: 1, tries: 3, nightMs: 60 * 60_000 });
  await plantLessons(NOW);
  assert.equal(lessonsOf(id).length, 1);
  assert.ok(lessonCandidatesOf(id).length <= 3);
});

test('Dec 10: the gate closed plants nothing and says why; another train holding the machine is waited for', async () => {
  const { id } = await arena();
  setGate(async () => gateState(false, 'on battery'));
  let r = await plantLessons(NOW);
  assert.equal(r.status, 'waiting');
  assert.equal(r.reason, 'on battery');
  assert.equal(spawns.length, 0);
  assert.deepEqual(lessonsOf(id), []);

  setGate(async () => gateState(true));
  const t: TrainState = { id: 'train-x', kind: 'lora', status: 'running', reason: null, startedAt: new Date(NOW).toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 };
  const unhold = holdTrain(t, () => {});
  try {
    r = await plantLessons(NOW);
    assert.equal(r.status, 'waiting');
    assert.equal(spawns.length, 0);
  } finally {
    unhold();
  }
  r = await plantLessons(NOW);
  assert.equal(r.status, 'done');
  assert.ok(lessonsOf(id).length > 0);
});

test('Dec 10: the school off plants nothing', async () => {
  const { id } = await arena();
  patchSettings({ school: { ...getSettings().school, enabled: false } });
  const r = await plantLessons(NOW);
  assert.equal(r.planted, 0);
  assert.equal(spawns.length, 0);
  assert.deepEqual(lessonsOf(id), []);
});

test("Dec 10: the night's time for lessons spent stops the grading until the next night, never a later tick of this one", async () => {
  const { id } = await arena();
  setLessonCaps({ perArena: 20, tries: 40, nightMs: 0 });
  const r = await plantLessons(NOW);
  assert.equal(r.status, 'done', 'done for the night');
  assert.equal(r.reason, "the night's time for lessons is spent");
  assert.equal(r.planted, 0);
  assert.ok(lessonCandidatesOf(id).length > 0, 'its candidates are planted, to grade another night');
  assert.ok(lessonCandidatesOf(id).every((c) => c.state === 'untried'));
  assert.deepEqual(liveTrains(), []);
});
