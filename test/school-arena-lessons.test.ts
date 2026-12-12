/**
 * Lessons (Dec 10): planted bugs graded apart from every split, only to
 * teach a LoRA its first read_file call on what a race shows. A tiny JS repo
 * with a real `node --test` suite in a temp bare mirror, the sandbox off
 * (test safety rule 7), a temp data home and Beagle's store under its temp
 * school (rule 13). The gate is a fake; every grade's process group is
 * guarded. Nothing reaches a real repo, GitHub, the network or Beagle's real home.
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realSpawner, setSpawner, type Spawner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { getRepo } from '../engine/repos.js';
import { arenaBase, arenaInfo, arenaTasks, buildPlanted, candidatesOf, lessonCandidatesOf, lessonsOf, plantLessons, setArenaGatePoll, setLessonCaps, type PlantedTruth } from '../engine/school/arenas.js';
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
 * unplanted. `keepWords` keeps one task of src/words.js, written to that split.
 */
async function arena(keepWords: 'sealed' | 'race' | 'breeding' | null = null): Promise<{ id: string; repo: Repo }> {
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
    if (keepWords && i === 0) db.prepare('UPDATE arena_tasks SET split = ?, json = ? WHERE id = ?').run(keepWords, JSON.stringify({ ...t, split: keepWords }), t.id);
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

  // fresh: never a key the build planted, never in a file any task's bug is in, of any split
  const keys = new Set(built.map((c) => c.key));
  const files = new Set(arenaTasks(id).map((t) => (t.truth as PlantedTruth).file));
  assert.ok(files.has('src/math.js'));
  for (const c of tried) {
    assert.ok(!keys.has(c.key), `${c.key} was planted by the build`);
    assert.ok(!files.has(c.mutant.file), `${c.mutant.file} is a task's file`);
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

for (const split of ['sealed', 'race', 'breeding'] as const) {
  test(`Dec 10: no lesson is in a file a ${split} task's bug is in; with no file left the result says so plainly`, async () => {
    const { id } = await arena(split);
    assert.ok(arenaTasks(id, split).some((t) => (t.truth as PlantedTruth).file === 'src/words.js'));
    const r = await plantLessons(NOW);
    assert.deepEqual(lessonCandidatesOf(id), [], 'every source file holds a task, so nothing is planted');
    assert.deepEqual(lessonsOf(id), []);
    assert.equal(r.planted, 0);
    assert.equal(r.reason, `No lesson could be planted for ${FULL}: every file a bug could be planted in holds a task of its arenas`);
    assert.equal(spawns.filter((c) => rootOf(c) === `arena-${id}-lesson`).length, 0);
  });
}

test('Dec 10: a lesson whose file a task holds by the time it is read, of any split, is never read as a lesson', async () => {
  const { id } = await arena();
  await plantLessons(NOW);
  const lessons = lessonsOf(id);
  assert.ok(lessons.length >= 1);
  assert.ok(lessons.every((l) => l.file === 'src/words.js'));
  // a rebuild's breeding task in the same file, on another line
  openDb()
    .prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run(`${id}:zzz`, id, 'breeding', null, JSON.stringify({ id: `${id}:zzz`, arena: id, split: 'breeding', ref: null, input: {}, truth: { kind: 'planted', file: 'src/words.js', line: 999, original: 'x', mutated: 'y', failing: [] } }));
  assert.deepEqual(lessonsOf(id), []);
});

test("Dec 10: a past task's source files, of any split, are barred too", async () => {
  const { id } = await arena();
  openDb()
    .prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run(`${id}:past`, id, 'race', 'abc', JSON.stringify({ id: `${id}:past`, arena: id, split: 'race', ref: 'abc', input: {}, truth: { kind: 'past', ref: 'commit:abc', sha: 'abc', parent: '', testFiles: [], sourceFiles: ['src/words.js'], failing: [], fix: '', commits: [] } }));
  await plantLessons(NOW);
  assert.deepEqual(lessonCandidatesOf(id), []);
});

test('Dec 10: at most the cap of lessons per arena, from at most the cap of tries', async () => {
  const { id } = await arena();
  setLessonCaps({ perArena: 1, tries: 3, nightMs: 60 * 60_000 });
  await plantLessons(NOW);
  assert.equal(lessonsOf(id).length, 1);
  assert.ok(lessonCandidatesOf(id).length <= 3);
});

test('Dec 10: its train is held from before the first gate read: a build or a train that would start while the gate is read sees it and waits', async () => {
  const { id, repo } = await arena();
  const seen: string[][] = [];
  let built: { status: string; reason: string | null } | null = null;
  let first = true;
  setGate(async () => {
    if (first) {
      first = false;
      seen.push(liveTrains().map((t) => t.kind));
      const b = await buildPlanted(repo, NOW);
      built = { status: b.status, reason: b.reason };
    }
    return gateState(true);
  });
  const r = await plantLessons(NOW);
  assert.equal(r.status, 'done', r.reason ?? '');
  assert.deepEqual(seen, [['arena']], 'the lessons\' train is live while the gate is read');
  assert.equal(built!.status, 'failed');
  assert.match(built!.reason ?? '', /Lessons for the LoRA are being planted|train is already running/);
  assert.ok(lessonsOf(id).length > 0);
  assert.deepEqual(liveTrains(), []);
});

test('Dec 10: a gate closed at the first read releases the train and the build slot', async () => {
  const { repo } = await arena();
  setGate(async () => gateState(false, 'on battery'));
  const r = await plantLessons(NOW);
  assert.equal(r.status, 'waiting');
  assert.deepEqual(liveTrains(), []);
  setGate(async () => gateState(true));
  const b = await buildPlanted(repo, NOW);
  assert.equal(b.status, 'ready', 'a build is not refused afterwards');
});

test("Dec 10: the night's time is the night's, not each call's: a stop and a retry the same night do not get it again, the next night does", async () => {
  const { id } = await arena();
  setLessonCaps({ perArena: 20, tries: 40, nightMs: 1 });
  const r1 = await plantLessons(NOW);
  const graded1 = lessonCandidatesOf(id).filter((c) => c.state !== 'untried').length;
  assert.equal(graded1, 1, 'one grade spends the millisecond');
  assert.equal(r1.reason, "the night's time for lessons is spent");
  spawns = [];
  const r2 = await plantLessons(NOW + 20 * 60_000);
  assert.equal(r2.reason, "the night's time for lessons is spent");
  assert.equal(spawns.length, 0, 'nothing graded again tonight');
  await plantLessons(NOW + 24 * 3_600_000);
  assert.equal(lessonCandidatesOf(id).filter((c) => c.state !== 'untried').length, 2, 'the next night grades one more');
});

test('Dec 10: an unreadable lessons file is never planted over', async () => {
  const { id } = await arena();
  const file = join(paths().school, 'arenas', id, 'lessons.json');
  writeFileSync(file, '{not json');
  const was = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '));
  try {
    await plantLessons(NOW);
  } finally {
    console.error = was;
  }
  assert.equal(readFileSync(file, 'utf8'), '{not json');
  assert.equal(spawns.length, 0);
  assert.ok(said.some((l) => l.includes(id) && /could not be read/.test(l)), said.join('\n'));
  assert.deepEqual(lessonsOf(id), []);
});

test('Dec 10: a pool that runs dry is said in the log', async () => {
  const { id } = await arena();
  const was = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '));
  try {
    await plantLessons(NOW);
  } finally {
    console.error = was;
  }
  const kept = lessonsOf(id).length;
  assert.ok(kept < 20);
  assert.ok(said.some((l) => l.includes(id) && l.includes(`ran dry with ${kept} of 20 kept`)), said.join('\n'));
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
  assert.ok(lessonCandidatesOf(id).every((c) => c.state === 'untried'), 'nothing graded');
  assert.equal(spawns.length, 0);
  assert.deepEqual(liveTrains(), []);
});

test("Dec 12: the night's time goes to the arenas with the fastest suites first, so a slow suite never takes it all", async () => {
  const { id: fast } = await arena();
  // a second arena of the same repo, built earlier, whose suite takes five minutes (palimpsest's took 314 s on Dec 11,
  // and as the oldest arena it took the whole 30 minutes: ember's 0.4 s and f1pixelcup's 3.4 s suites got none)
  const slow = `${fast}-slow`;
  const info = arenaInfo(fast)!;
  openDb().prepare('INSERT INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(slow, info.repo, JSON.stringify({ ...info, id: slow, builtAt: new Date(NOW - 86_400_000).toISOString() }));
  const state = JSON.parse(readFileSync(stateFile(fast), 'utf8')) as { id: string; headMs?: number | null };
  mkdirSync(join(paths().school, 'arenas', slow), { recursive: true });
  writeFileSync(stateFile(slow), JSON.stringify({ ...state, id: slow, headMs: 314_000 }));
  writeFileSync(stateFile(fast), JSON.stringify({ ...state, headMs: 400 }));
  cpSync(arenaBase(fast), arenaBase(slow), { recursive: true, verbatimSymlinks: true });
  // one grade's time: only the first arena tried is graded tonight
  setLessonCaps({ perArena: 20, tries: 40, nightMs: 1 });
  await plantLessons(NOW);
  assert.equal(lessonCandidatesOf(fast).filter((c) => c.state !== 'untried').length, 1, 'the fast suite is graded first');
  assert.equal(lessonCandidatesOf(slow).filter((c) => c.state !== 'untried').length, 0, 'the slow suite waits');
  assert.equal(spawns.filter((c) => rootOf(c) === `arena-${slow}-lesson`).length, 0);
});
