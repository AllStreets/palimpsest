/**
 * Arenas from planted bugs and from past changes (Phase 4 Tasks 19 and 20,
 * ruling 20). A tiny JS repo
 * with a real `node --test` suite in a temp bare mirror, the sandbox off
 * (test safety rule 7), a temp data home and Beagle's store under its temp
 * school (rule 13). The gate is a fake; the spawner is the real one, wrapped
 * to note what each command ran with. Nothing reaches a real repo, GitHub,
 * the network or Beagle's real home.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { realRunner, realSpawner, setRunner, setSpawner, type Runner, type Spawner } from '../engine/exec.js';
import { mirrorDir } from '../engine/mirror.js';
import { setTestCheck } from '../engine/school/history.js';
import { resetGateCache } from '../engine/school/gate.js';
import { paths } from '../engine/home.js';
import { query, record } from '../engine/ledger.js';
import { unattended } from '../engine/market/budget.js';
import { getRepo } from '../engine/repos.js';
import { arenaInfo as arenaInfoOf, arenaTasks, buildEasy, buildEasyDue, easyRound, EASY_PASS_REASON, setEasyPassMs, buildPast, buildPlanted, easyDue, easyRegion, BUSY_REFUSAL, candidatesOf, failingTests, listArenas, mutantCapMs, namesFile, pastCandidatesOf, pauseStrandedBuilds, racedRefs, resumeArenas, sealedRefs, setArenaGatePoll, setMutantCap, showTask, type Candidate, type PastInput, type PastTruth, type PlantedInput, type PlantedTruth } from '../engine/school/arenas.js';
import { ARENA, EASY } from '../shared/school-rules.js';
import { verifyReplay } from '../engine/market/replay.js';
import { sailVoyage } from '../engine/school/voyages.js';
import type { BeagleArena } from '../engine/school/beagle-api.js';
import { closeBeagle, loadBeagle } from '../engine/school/beagle.js';
import { schoolOff, TURNED_OFF_REASON } from '../engine/school/tick.js';
import { ENGINE_STOPPED_REASON, holdTrain, liveTrains, pauseAll, setGate } from '../engine/school/trainer.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { localCredits } from '../shared/credits.js';
import type { ArenaInfo, GateState, Repo, TrainState } from '../shared/types.js';
import { CHECK_MS } from '../engine/guild/checks.js';
import { checks, FULL, git, makeRepo, setUp, tearDown, tempDir } from './guild-fixtures.js';
import { guardSpawner, killSpawned } from './spawn-guard.js';

/** 03:00 local on 12 November 2026: inside the default window, unattended. */
const NOW = new Date(2026, 10, 12, 3, 0).getTime();

const MATH = [
  'export function max(a, b) {',
  '  if (a > b) return a;',
  '  return b;',
  '}',
  '',
  'export function isEven(n) {',
  '  return n % 2 === 0;',
  '}',
  '',
  '// nothing tests this one, so no bug planted in it is ever caught',
  'export function untested(n) {',
  '  return n > 10;',
  '}',
  '',
].join('\n');

const SUITE = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { max, isEven } from '../src/math.js';",
  "test('max', () => { assert.equal(max(3, 1), 3); assert.equal(max(1, 3), 3); });",
  "test('isEven', () => { assert.equal(isEven(4), true); assert.equal(isEven(3), false); });",
  '',
].join('\n');

const UNTESTED_LINE = 12;

interface Spawn {
  cmd: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Whether the clone it ran in carried the base's install at that moment. */
  installed: boolean;
  maxMs: number | undefined;
}
let spawns: Spawn[] = [];
let onSpawn: ((s: Spawn) => void) | null = null;

/**
 * Every grade runs in its own process group: guarded, so none outlives a test's teardown or this test process (a
 * hanging mutant's grade once ran for 10 hours after the file running it was stopped mid-grade).
 */
const guarded = guardSpawner(realSpawner);
const recording: Spawner = (cmd, args, opts) => {
  const s = { cmd, args, cwd: opts.cwd ?? '', env: { ...(opts.env ?? {}) }, installed: existsSync(join(opts.cwd ?? '', 'installed.txt')), maxMs: opts.maxMs };
  spawns.push(s);
  onSpawn?.(s);
  return guarded(cmd, args, opts);
};

function gateState(ok: boolean, reason: string | null = null): GateState {
  return { kind: 'heavy', ok, reason, power: ok ? 'ac' : 'battery', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' };
}

function tinyRepo(over: Partial<Repo> = {}): Repo {
  makeRepo(checks({ test: 'node --test test/math.test.js', install: 'touch installed.txt' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module', scripts: { test: 'node --test test/math.test.js' } }, null, 2),
    'src/math.js': MATH,
    'test/math.test.js': SUITE,
  });
  const repo = { ...getRepo(FULL)!, ...over };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  return repo;
}

/**
 * Whether a spawn ran in an arena's grading root under this test's data home.
 * Judged from its place under paths().runs, never by a substring of the whole
 * path: when this suite is itself an arena's head grade, the outer run root is
 * named arena-<id>-grade too, and every temp path here sits inside it.
 */
function gradingRootOf(s: Spawn): string | null {
  const rel = relative(paths().runs, s.cwd);
  if (rel === '' || rel.startsWith('..')) return null;
  const top = rel.split(sep)[0];
  return /^arena-.+-grade$/.test(top) ? top : null;
}
const isGrading = (s: Spawn) => gradingRootOf(s) !== null;
const gradingSpawns = (id: string) => spawns.filter((s) => gradingRootOf(s) === `arena-${id}-grade`);
const installSpawns = () => spawns.filter((s) => s.args.join(' ').includes('touch installed.txt'));

beforeEach(() => {
  setUp('school-arenas');
  process.env.BEAGLE_BACKOFF_MS = '0';
  spawns = [];
  onSpawn = null;
  setSpawner(recording);
  setGate(async () => gateState(true));
  // the gate is read between candidates here; the timer that reads it mid-grade is tested on its own
  setArenaGatePoll(10 * 60_000);
  patchSettings({ school: { ...getSettings().school, enabled: true } });
});

afterEach(async () => {
  // A grade a test left running (a build not awaited, a failed assertion mid-build) dies here, with its group.
  killSpawned();
  setRunner(realRunner);
  setTestCheck(null);
  resetGateCache();
  setMutantCap(null);
  setArenaGatePoll(null);
  setGate(null);
  closeBeagle();
  delete process.env.BEAGLE_HOME;
  delete process.env.BEAGLE_BACKOFF_MS;
  await tearDown();
});

test('a mutant the suite passes is dropped, one it fails is kept', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.equal(info.kind, 'planted');
  assert.equal(info.repo, FULL);
  assert.ok(info.candidates > info.kept && info.kept > 0, `${info.kept} of ${info.candidates} kept`);

  const tasks = arenaTasks(info.id);
  assert.equal(tasks.length, info.kept);
  assert.equal(info.tasks.breeding + info.tasks.race + info.tasks.sealed, info.kept);
  const kept = tasks.map((t) => t.truth as PlantedTruth);
  assert.ok(kept.some((m) => m.file === 'src/math.js' && m.line === 2 && m.mutated === '  if (a <= b) return a;'), 'the flipped comparison in max is kept');
  assert.ok(!kept.some((m) => m.line === UNTESTED_LINE), 'no bug in the untested function is kept');
  for (const t of tasks) {
    assert.ok(t.id.startsWith(`${info.id}:`));
    assert.ok(t.truth.failing.length > 0, 'a kept task names the tests it breaks');
    assert.equal(JSON.stringify(t.input).includes((t.truth as PlantedTruth).mutated), false, 'the task never shows the planted line');
    assert.equal(JSON.stringify(t.input).includes(tempDir), false, 'the task never shows a path of this Mac');
  }
  const states = candidatesOf(info.id);
  assert.equal(states.length, info.candidates);
  assert.ok(states.some((c) => c.mutant.line === UNTESTED_LINE && c.state === 'dropped'), 'a bug the suite passes is dropped');
  assert.ok(states.every((c) => c.state !== 'untried'));
  assert.ok(states.every((c) => c.mutant.file === 'src/math.js'), 'nothing is planted in a test file or the manifest');
});

test("kept tasks are in Beagle's store under the arena id with their splits, and the recorded sealedHash is Beagle's sealedHash of that arena", async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');

  const b = await loadBeagle();
  const rows = b.store.open().prepare('SELECT id, split FROM tasks WHERE arena = ? ORDER BY id').all(info.id) as Array<{ id: string; split: string }>;
  const ours = arenaTasks(info.id).map((t) => ({ id: t.id, split: t.split })).sort((x, y) => x.id.localeCompare(y.id));
  assert.deepEqual(rows.map((r) => ({ ...r })), ours);
  for (const r of rows) assert.equal(r.split, b.arenas.splitOf(r.id));
  for (const split of ['breeding', 'race', 'sealed'] as const) assert.equal(arenaTasks(info.id, split).length, info.tasks[split]);
  const arenaRow = b.store.open().prepare('SELECT id FROM arenas WHERE id = ?').get(info.id);
  assert.ok(arenaRow, "the arena is in Beagle's arenas table");

  // Beagle reads an arena's tasks through its registered data; Arena.data is the arena id.
  const stub = { id: info.id, data: info.id, name: 'stub', describe: '', answer: {}, grade: () => 0, tools: [], show: () => '' } as BeagleArena;
  b.arenas.registerArena(stub);
  try {
    assert.equal(info.sealedHash, b.race.sealedHash(info.id));
  } finally {
    b.arenas.unregisterArena(info.id);
  }
  const built = query({ kind: 'arena.built' }).map((e) => (e.data as { arena: ArenaInfo }).arena);
  assert.equal(built.at(-1)?.id, info.id);
  assert.equal(built.at(-1)?.sealedHash, info.sealedHash);
  const row = openDb().prepare('SELECT json FROM arenas WHERE id = ?').get(info.id) as { json: string };
  assert.deepEqual(JSON.parse(row.json), info);
});

test('grading runs carry no proxy', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');

  // The install ran once, in the arena base, through the install egress.
  const install = installSpawns();
  assert.equal(install.length, 1, 'the dependencies are installed once');
  const installProxy = install[0].env.HTTPS_PROXY ?? '';
  assert.doesNotMatch(installProxy, /@127\.0\.0\.1:9$/, 'the install had its egress proxy');

  // Every grading run (the head's suite, then each mutant's) points at a closed port, with no proxy live.
  const grading = gradingSpawns(info.id);
  assert.equal(grading.length, info.candidates + info.kept + 1, 'the head once, then each candidate once, and each kept one again (Dec 5)');
  for (const s of grading) {
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) {
      assert.match(s.env[k] ?? '', /@127\.0\.0\.1:9$/, `${k} of a grading run is the closed port`);
    }
    assert.ok(s.installed, 'each grading clone carries the base install');
  }
  assert.equal(existsSync(join(paths().runs, `arena-${info.id}`, 'ctl', 'egress.json')), false, 'the install egress is closed and forgotten');
  assert.equal(existsSync(join(paths().runs, `arena-${info.id}-grade`)), false, 'the grading root is cleared');
});

test('a gate loss pauses and resumes the rest', async () => {
  const repo = tinyRepo();
  let calls = 0;
  setGate(async () => (++calls <= 3 ? gateState(true) : gateState(false, 'on battery')));
  const paused = await buildPlanted(repo, NOW);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reason, 'on battery');
  const first = candidatesOf(paused.id);
  const triedFirst = first.filter((c) => c.state !== 'untried').length;
  assert.equal(triedFirst, 2, 'the gate held for the start and two candidates');
  assert.equal(arenaTasks(paused.id).length, 0, 'a paused arena has no tasks yet');
  assert.deepEqual(query({ kind: 'arena.built' }).map((e) => (e.data as { arena: ArenaInfo }).arena.status), ['building', 'paused'], 'the build is recorded as it starts, then its pause');

  const before = spawns.length;
  setGate(async () => gateState(true));
  // The next night's tick resumes it (never starting a new one).
  const resumed = await resumeArenas(NOW + 24 * 60 * 60 * 1000);
  assert.equal(resumed.length, 1);
  const done = resumed[0];
  assert.equal(done.id, paused.id, 'the next night resumes the paused arena');
  assert.equal(done.status, 'ready', done.reason ?? '');
  const second = spawns.slice(before);
  const keptLater = candidatesOf(done.id).filter((c) => c.state === 'kept' && first.find((f) => f.key === c.key)?.state === 'untried').length;
  assert.equal(second.filter((s) => gradingRootOf(s) === `arena-${done.id}-grade`).length, paused.candidates - triedFirst + keptLater, 'only the untried candidates run (a kept one twice)');
  assert.equal(installSpawns().length, 1, 'the install is not run again');
  const states = candidatesOf(done.id);
  for (const c of first.filter((x) => x.state !== 'untried')) {
    assert.equal(states.find((s) => s.key === c.key)?.state, c.state, 'a tried candidate keeps its result');
  }
});

test('turning the school off stops a build, which pauses', async () => {
  const repo = tinyRepo();
  let graded = 0;
  onSpawn = (s) => {
    if (isGrading(s) && ++graded === 2) schoolOff(NOW);
  };
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'paused');
  assert.equal(info.reason, TURNED_OFF_REASON);
  assert.ok(candidatesOf(info.id).some((c) => c.state === 'untried'));
  patchSettings({ school: { ...getSettings().school, enabled: false } });
  assert.deepEqual(await resumeArenas(NOW), [], 'nothing resumes while the Institute is off');
  const off = await buildPlanted(repo, NOW);
  assert.equal(off.status, 'failed');
  assert.match(off.reason ?? '', /Institute is off/);
  assert.equal(arenaInfoOf(info.id)?.status, 'paused', 'a refusal leaves the paused arena as it was');
});

test('a build holds an arena train while it runs: its row says building, and a voyage waits for it', async () => {
  const repo = tinyRepo();
  let seen: TrainState[] | null = null;
  let row: ArenaInfo | undefined;
  let voyage: Promise<unknown> | null = null;
  onSpawn = (s) => {
    if (seen !== null || !isGrading(s)) return;
    seen = liveTrains();
    row = listArenas(FULL)[0];
    voyage = sailVoyage('any-arena', NOW).then(
      () => 'sailed',
      (err: Error) => err.message,
    );
  };
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.deepEqual(((seen as TrainState[] | null) ?? []).map((t) => t.kind), ['arena'], 'the build is a live train of kind arena');
  assert.equal(row?.id, info.id);
  assert.equal(row?.status, 'building', 'the arena is listed as building while it builds');
  assert.equal(await voyage, 'A train is already running', 'a voyage does not sail beside a build');
  assert.deepEqual(liveTrains(), [], 'the train is let go when the build ends');
  const statuses = query({ kind: 'arena.built' }).map((e) => (e.data as { arena: ArenaInfo }).arena.status);
  assert.deepEqual(statuses, ['building', 'ready']);
  assert.deepEqual(verifyReplay().diffs.filter((d) => /^arena/.test(d)), []);
});

test('a build is refused in plain words while another train runs, and pauseAll stops one', async () => {
  const repo = tinyRepo();
  const other: TrainState = { id: 'train-nets', kind: 'nets', status: 'running', reason: null, startedAt: new Date(NOW).toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 };
  const release = holdTrain(other, () => {});
  try {
    const r = await buildPlanted(repo, NOW);
    assert.equal(r.status, 'failed');
    assert.equal(r.reason, BUSY_REFUSAL);
    assert.equal(BUSY_REFUSAL, 'A train is already running; build the arena once it ends');
    assert.equal(spawns.length, 0, 'nothing ran');
    assert.equal(query({ kind: 'arena.built' }).length, 0, 'nothing was recorded');
  } finally {
    release();
  }

  let graded = 0;
  onSpawn = (s) => {
    if (isGrading(s) && ++graded === 2) void pauseAll('the engine is stopping');
  };
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'paused');
  assert.equal(info.reason, 'the engine is stopping');
  assert.ok(candidatesOf(info.id).some((c) => c.state === 'untried'));
  assert.deepEqual(liveTrains(), []);
});

test('a build the engine stopped mid-way is paused at the next start and resumed under its own id', async () => {
  const repo = tinyRepo();
  let calls = 0;
  setGate(async () => (++calls <= 3 ? gateState(true) : gateState(false, 'on battery')));
  const first = await buildPlanted(repo, NOW);
  assert.equal(first.status, 'paused');
  // as an engine that died mid-build leaves it: the state file, and a row that still says building
  const crashed: ArenaInfo = { ...first, status: 'building', reason: null };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(crashed.id, crashed.repo, JSON.stringify(crashed));
  record('arena.built', { arena: crashed });

  const moved = pauseStrandedBuilds(NOW + 1000);
  assert.deepEqual(moved.map((a) => a.id), [first.id]);
  const row = arenaInfoOf(first.id);
  assert.equal(row?.status, 'paused');
  assert.equal(row?.reason, ENGINE_STOPPED_REASON);
  assert.equal(ENGINE_STOPPED_REASON, 'the engine stopped');
  assert.equal((query({ kind: 'arena.built' }).at(-1)?.data as { arena: ArenaInfo }).arena.status, 'paused');
  assert.deepEqual(verifyReplay().diffs.filter((d) => /^arena/.test(d)), []);
  assert.deepEqual(pauseStrandedBuilds(NOW + 2000), [], 'a second start moves nothing');

  setGate(async () => gateState(true));
  const resumed = await resumeArenas(NOW + 24 * 60 * 60 * 1000);
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].id, first.id, 'the stopped build goes on under its own id');
  assert.equal(resumed[0].status, 'ready', resumed[0].reason ?? '');
  assert.equal(listArenas(FULL).length, 1, 'no second arena, no orphaned state');
  assert.equal(installSpawns().length, 1, 'its base was kept');
});

const SLOW_SUITE = "import { test } from 'node:test';\ntest('slow', async () => { await new Promise((r) => setTimeout(r, 120_000)); });\n";

test('a gate that fails mid-grade stops the build within the poll, not at the grade\'s end', async () => {
  makeRepo(checks({ test: 'node --test test/slow.test.js' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module' }),
    'src/math.js': MATH,
    'test/slow.test.js': SLOW_SUITE,
  });
  setArenaGatePoll(100);
  let closed: (() => Promise<GateState>) | null = null;
  setGate(async (kind) => (closed ? closed() : { ...gateState(true), kind }));
  onSpawn = (s) => {
    if (isGrading(s)) closed = async () => gateState(false, 'on battery');
  };
  const t0 = Date.now();
  const info = await buildPlanted(getRepo(FULL)!, NOW);
  assert.equal(info.status, 'paused');
  assert.equal(info.reason, 'on battery');
  assert.ok(Date.now() - t0 < 60_000, 'the head suite was not waited out');

  // a gate that cannot be read stops it too
  closed = null;
  onSpawn = (s) => {
    if (isGrading(s)) closed = async () => Promise.reject(new Error('pmset fell over'));
  };
  const t1 = Date.now();
  const again = await buildPlanted(getRepo(FULL)!, NOW);
  assert.equal(again.id, info.id, 'the paused build was resumed');
  assert.equal(again.status, 'paused');
  assert.equal(again.reason, 'the gate could not be read: pmset fell over');
  assert.ok(Date.now() - t1 < 60_000);
  assert.deepEqual(liveTrains(), []);
});

test('a market-off repo is refused', async () => {
  const off = tinyRepo({ market: false });
  const r = await buildPlanted(off, NOW);
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /market is off/);

  const noTest = { ...off, market: true, checks: checks({ test: null }) };
  const r2 = await buildPlanted(noTest, NOW);
  assert.equal(r2.status, 'failed');
  assert.match(r2.reason ?? '', /no test command/);

  assert.equal(spawns.length, 0, 'nothing ran');
  assert.equal(query({ kind: 'arena.built' }).length, 0);
  assert.equal((openDb().prepare('SELECT COUNT(*) AS n FROM arenas').get() as { n: number }).n, 0);
});

test('charged as local school credits', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const rows = openDb().prepare('SELECT firm_id, run_id, kind, amount, json FROM credits WHERE run_id = ?').all(info.id) as Array<{ firm_id: string | null; run_id: string; kind: string; amount: number; json: string }>;
  assert.equal(rows.length, 1);
  const row = rows[0];
  const json = JSON.parse(row.json) as { pool: string; usage: { seconds: number }; unattended: boolean };
  assert.equal(row.kind, 'school');
  assert.equal(row.firm_id, null);
  assert.equal(json.pool, 'local');
  assert.ok(json.usage.seconds > 0);
  assert.equal(row.amount, localCredits(json.usage.seconds, 0));
  assert.ok(row.amount > 0);
  assert.equal(json.unattended, unattended(NOW));
});

test('the arena base keeps its planted bugs out of it', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  const base = join(paths().runs, `arena-${info.id}`, 'base');
  assert.equal(readFileSync(join(base, 'src', 'math.js'), 'utf8'), MATH, 'the base stays at the head');
  assert.ok(existsSync(join(base, 'installed.txt')), 'the base keeps its install for grading');
});

// ---------------------------------------------------------------- fix round 1

/** The tiny repo with two tracked links in src: one to an absolute path, one up and out by ../. */
function linkedRepo(): { repo: Repo; abs: string; up: string } {
  const repo = tinyRepo();
  const abs = join(tempDir, 'victim-abs.js');
  const up = join(tempDir, 'home', 'victim-up.js');
  writeFileSync(abs, MATH);
  writeFileSync(up, MATH);
  const work = join(tempDir, 'work', FULL.replace('/', '__'));
  symlinkSync(abs, join(work, 'src', 'abs.js'));
  // From src/ in any clone under <home>/runs/<root>/<clone>, four levels up is the temp home.
  symlinkSync('../../../../victim-up.js', join(work, 'src', 'up.js'));
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'links');
  return { repo, abs, up };
}

const linkBug = (file: string): Candidate => ({
  key: `link-${file.replace(/\W/g, '')}`,
  mutant: { file, line: 2, original: '  if (a > b) return a;', mutated: '  if (a <= b) return a;', op: 'comparison' },
  state: 'untried',
  failing: [],
  output: '',
});

test('a tracked link is never planted in, and nothing outside the clone changes', async () => {
  const { repo, abs, up } = linkedRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const files = new Set(candidatesOf(info.id).map((c) => c.mutant.file));
  assert.ok(!files.has('src/abs.js') && !files.has('src/up.js'), `a link was a candidate: ${[...files]}`);
  assert.equal(readFileSync(abs, 'utf8'), MATH);
  assert.equal(readFileSync(up, 'utf8'), MATH);
});

test('a planted bug whose file is a link is skipped, and nothing is written through it', async () => {
  const { repo, abs, up } = linkedRepo();
  let calls = 0;
  setGate(async () => (++calls <= 1 ? gateState(true) : gateState(false, 'on battery')));
  const paused = await buildPlanted(repo, NOW);
  assert.equal(paused.status, 'paused');
  // Bugs aimed at the links, as a candidate list from before the links were refused would hold them.
  const file = join(paths().school, 'arenas', paused.id, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8')) as { candidates: Candidate[] };
  state.candidates = [linkBug('src/abs.js'), linkBug('src/up.js'), ...state.candidates];
  writeFileSync(file, JSON.stringify(state));

  setGate(async () => gateState(true));
  const [done] = await resumeArenas(NOW);
  assert.equal(done.status, 'ready', done.reason ?? '');
  const states = candidatesOf(done.id);
  for (const key of ['link-srcabsjs', 'link-srcupjs']) assert.equal(states.find((c) => c.key === key)?.state, 'skipped', key);
  assert.equal(readFileSync(abs, 'utf8'), MATH, 'the absolute link target is untouched');
  assert.equal(readFileSync(up, 'utf8'), MATH, 'the ../ link target is untouched');
});

test('a mutant whose suite hangs is dropped at the mutant cap, not after 15 minutes', async () => {
  makeRepo(checks({ test: 'node --test test/count.test.js' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module' }),
    'src/count.js': ['export function countdown(n) {', '  let k = 0;', '  while (n !== 0) {', '    n -= 1;', '    k += 1;', '  }', '  return k;', '}', ''].join('\n'),
    'test/count.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { countdown } from '../src/count.js';\ntest('countdown', () => { assert.equal(countdown(3), 3); });\n",
  });
  setMutantCap({ floorMs: 2_000, slackMs: 1_000 });
  const t0 = Date.now();
  const info = await buildPlanted(getRepo(FULL)!, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(Date.now() - t0 < 120_000, 'the build did not wait out a hang');

  const hang = candidatesOf(info.id).find((c) => c.mutant.mutated === '    n -= 2;');
  assert.ok(hang, 'the hanging bug was a candidate');
  assert.equal(hang.state, 'dropped', 'a suite that never ends does not keep its bug');

  const grading = gradingSpawns(info.id);
  assert.equal(grading[0].maxMs, CHECK_MS, 'the head suite has the full check time');
  const caps = new Set(grading.slice(1).map((g) => g.maxMs));
  assert.equal(caps.size, 1);
  const cap = [...caps][0] ?? 0;
  assert.ok(cap >= 3_000 && cap < 60_000, `cap ${cap}`);
  assert.equal(mutantCapMs(null), 3_000);
  setMutantCap(null);
  assert.equal(mutantCapMs(1_000), 70_000, 'the real floor is 60 s, plus 10 s of slack');
  assert.equal(mutantCapMs(20_000), 110_000, 'five times a slower head suite, plus slack');
  assert.equal(mutantCapMs(10 * 60_000), CHECK_MS, 'never past the full check time');
});

// ---------------------------------------------------------------- Task 20: past changes

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const FIX = join(import.meta.dirname, 'fixtures', 'pmset');
const fx = (name: string): string => readFileSync(join(FIX, `${name}.txt`), 'utf8');

/** His fix: before it, max returned the smaller; the fix and its new test come in one commit. */
const BUGGY = 'export function max(a, b) {\n  return a < b ? a : b;\n}\n';
const FIXED = 'export function max(a, b) {\n  return a > b ? a : b;\n}\n';
const FIXED_LINE = 'return a > b ? a : b;';
const OLD_TEST = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { max } from '../src/math.js';\ntest('max of equals', () => { assert.equal(max(2, 2), 2); });\n";
const NEW_TEST = OLD_TEST + "test('max of unequals', () => { assert.equal(max(3, 1), 3); });\n";

let prs: object[] = [];
let calls: Array<{ cmd: string; args: string[] }> = [];

/** git and the gate's probes, noted; gh answers only `pr list`. Nothing else is expected. */
const pastRunner: Runner = async (cmd, args, opts) => {
  const base = cmd.split('/').pop() ?? cmd;
  calls.push({ cmd: base, args: [...args] });
  const ok = (stdout: string) => ({ stdout, stderr: '', code: 0 });
  if (base === 'gh') return args[0] === 'pr' && args[1] === 'list' ? ok(JSON.stringify(prs)) : { stdout: '', stderr: 'unexpected gh', code: 1 };
  if (base === 'pmset' && args.join(' ') === '-g batt') return ok(fx('batt-ac'));
  if (base === 'pmset' && args.join(' ') === '-g therm') return ok(fx('therm-none'));
  if (base === 'pmset' && args.join(' ') === '-g') return ok(fx('g-automatic'));
  if (base === 'ioreg') return ok(`+-o IOHIDSystem\n    | {\n    |   "HIDIdleTime" = ${3600n * 1_000_000_000n}\n    | }\n`);
  if (base === 'df') return ok(`Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s5 971298980 636638860 ${Math.round(300e9 / 1024)} 68% 1 1 0% /System/Volumes/Data\n`);
  if (base === 'git') return realRunner(cmd, args, opts);
  return { stdout: '', stderr: `unexpected ${base}`, code: 1 };
};

/** git in `cwd` with the author and committer dates given. */
function gitDated(cwd: string, author: string, committer: string, ...args: string[]): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: author, GIT_COMMITTER_DATE: committer },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function commitAt(work: string, author: string, committer: string, files: Record<string, string>, message: string): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name)), { recursive: true });
    writeFileSync(join(work, name), text);
  }
  gitDated(work, author, committer, 'add', '.');
  gitDated(work, author, committer, 'commit', '-q', '-m', message);
  return gitDated(work, author, committer, 'rev-parse', 'HEAD');
}

interface PastWorld {
  repo: Repo;
  fix: string;
  fixParent: string;
  tidy: string;
  r1: string;
  r2: string;
  /** PR 11, merged with a merge commit, and the one commit on its branch. */
  merge: string;
  side: string;
}

/**
 * His history: a buggy max with a test that misses it (100 days ago); his
 * fix with the test that catches it (60); a tidy-up whose new test already
 * passed before it (50); and PR 9, rebase-merged as two commits written in
 * the same second (40), whose last commit's parent is the PR's own first
 * commit, not the branch before the PR.
 */
function pastWorld(o: { redHead?: boolean; movedDeps?: boolean } = {}): PastWorld {
  const repo = tinyRepo();
  const fresh = { ...repo, checks: checks({ test: 'node --test' }) };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(fresh.fullName, JSON.stringify(fresh));
  const work = join(tempDir, 'past-work');
  mkdirSync(work, { recursive: true });
  gitDated(work, ago(100), ago(100), 'init', '-q', '-b', 'main');
  const first = commitAt(work, ago(100), ago(100), { 'package.json': JSON.stringify({ name: 'widgets', type: 'module' }), 'src/math.js': BUGGY, 'test/math.test.js': OLD_TEST }, 'first');
  const fix = commitAt(work, ago(60), ago(60), { 'src/math.js': FIXED, 'test/math.test.js': NEW_TEST }, 'Fix max for unequal numbers');
  // Between the fix and the tidy-up, his manifest moved: the fix's parent no longer has the head's dependencies.
  if (o.movedDeps) commitAt(work, ago(55), ago(55), { 'package.json': JSON.stringify({ name: 'widgets', type: 'module', version: '1.1.0' }) }, 'Bump the version');
  const tidy = commitAt(work, ago(50), ago(50), { 'src/math.js': `// the larger of two\n${FIXED}`, 'test/same.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { max } from '../src/math.js';\ntest('max of fours', () => { assert.equal(max(4, 4), 4); });\n" }, 'Say what max does');
  const r1 = commitAt(work, ago(45), ago(40), { 'src/even.js': 'export const isEven = (n) => n % 2 === 0;\n', 'test/even.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isEven } from '../src/even.js';\ntest('even', () => { assert.equal(isEven(4), true); });\n" }, 'Add isEven');
  const r2 = commitAt(work, ago(44), ago(40), { 'src/even.js': 'export const isEven = (n) => n % 2 === 0;\nexport const isOdd = (n) => !isEven(n);\n', 'test/odd.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isOdd } from '../src/even.js';\ntest('odd', () => { assert.equal(isOdd(3), true); });\n" }, 'Add isOdd');
  // PR 11: a branch with one commit adding half() and its test, merged with --no-ff.
  gitDated(work, ago(36), ago(36), 'checkout', '-q', '-b', 'feat');
  const side = commitAt(work, ago(36), ago(36), { 'src/half.js': 'export const half = (n) => n / 2;\n', 'test/half.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { half } from '../src/half.js';\ntest('half', () => { assert.equal(half(8), 4); });\n" }, 'Add half');
  gitDated(work, ago(35), ago(35), 'checkout', '-q', 'main');
  gitDated(work, ago(35), ago(35), 'merge', '-q', '--no-ff', '-m', 'Merge pull request #11 from acme/feat', 'feat');
  const merge = gitDated(work, ago(35), ago(35), 'rev-parse', 'HEAD');
  // A test that fails at the head (too new to be verified, and no source touched).
  if (o.redHead) commitAt(work, ago(10), ago(10), { 'test/red.test.js': "import { test } from 'node:test';\ntest('red', () => { throw new Error('red'); });\n" }, 'A red test');
  // The mirror is his history alone (the planted fixture's mirror is replaced).
  spawnSync('rm', ['-rf', mirrorDir(FULL)]);
  const r = spawnSync('git', ['clone', '-q', '--bare', work, mirrorDir(FULL)], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  assert.equal(r.status, 0, r.stderr);
  prs = [
    { number: 11, title: 'Add half', mergedAt: ago(35), mergeCommit: { oid: merge }, url: `https://github.com/${FULL}/pull/11`, headRefName: 'feat' },
    { number: 9, title: 'Even and odd', mergedAt: ago(40), mergeCommit: { oid: r2 }, url: `https://github.com/${FULL}/pull/9`, headRefName: 'even' },
  ];
  return { repo: getRepo(FULL)!, fix, fixParent: first, tidy, r1, r2, merge, side };
}

function pastSetUp(): void {
  calls = [];
  setRunner(pastRunner);
  resetGateCache();
  patchSettings({ school: { ...getSettings().school, enabled: true, commitsAsWork: true } });
  // His commits' own tests passed at each commit (the history's test check, faked).
  setTestCheck(async () => ({ passed: true, detail: 'passed' }));
}

test('a verified commit with a test that fails at its parent becomes a task', async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.equal(info.kind, 'past');
  const tasks = arenaTasks(info.id);
  const t = tasks.find((x) => x.ref === w.fix);
  assert.ok(t, `the fix is a task: ${tasks.map((x) => x.ref)}`);
  const truth = t.truth as PastTruth;
  assert.equal(truth.sha, w.fix);
  assert.equal(truth.parent, w.fixParent);
  assert.deepEqual(truth.testFiles, ['test/math.test.js']);
  assert.deepEqual(truth.sourceFiles, ['src/math.js']);
  assert.ok(truth.failing.some((n) => /max of unequals/.test(n)), `failing: ${truth.failing}`);
  assert.ok(info.kept <= 40);
});

test('one whose test already passed at its parent does not', async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(!arenaTasks(info.id).some((x) => x.ref === w.tidy));
  assert.equal(pastCandidatesOf(info.id).find((c) => c.change.sha === w.tidy)?.state, 'dropped');
});

test('a rebase-merged PR whose first parent is not on the base is skipped', async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(!arenaTasks(info.id).some((x) => x.ref === '9' || (x.truth as PastTruth).sha === w.r2), 'PR 9 is no task');
  assert.ok(!pastCandidatesOf(info.id).some((c) => c.change.sha === w.r2), 'PR 9 is not even a candidate');
  // Its first commit, his own on the branch, stands as a commit of his.
  assert.ok(arenaTasks(info.id).some((x) => x.ref === w.r1));
});

test('its task shows the failing test, not the fix', async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  const t = arenaTasks(info.id).find((x) => x.ref === w.fix)!;
  const input = t.input as PastInput;
  const shown = JSON.stringify(input);
  assert.match(input.tests, /max of unequals/, 'the new test is shown');
  assert.ok(!shown.includes(FIXED_LINE), 'the fix is never shown');
  assert.ok(!shown.includes(w.fix), 'nor the sha of the fix');
  assert.ok(!shown.includes(tempDir), 'nor a path of this Mac');
  assert.ok((t.truth as PastTruth).fix.includes(FIXED_LINE), 'the truth keeps the fix');
  for (const x of arenaTasks(info.id)) assert.ok(x.input.output.length <= 4_000, 'the output kept is its tail, at most 4,000 characters');
});

test('sealedRefs names the sealed tasks', async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  const sealed = arenaTasks(info.id, 'sealed');
  const open = arenaTasks(info.id).filter((x) => x.split !== 'sealed');
  // One more sealed task, of another arena, as a past build would write it.
  openDb()
    .prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run('other:pr12', 'other', 'sealed', '12', JSON.stringify({ id: 'other:pr12', arena: 'other', split: 'sealed', ref: '12', input: {}, truth: { kind: 'past', sha: 'a'.repeat(40) } }));
  const refs = sealedRefs();
  assert.ok(refs.has('12') && refs.has('a'.repeat(40)));
  const want = new Set<string>(['12', 'a'.repeat(40)]);
  for (const t of sealed) {
    const truth = t.truth as PastTruth;
    for (const v of [t.ref!, truth.ref, truth.sha, ...truth.commits]) {
      assert.ok(refs.has(v), `${v} of a sealed task is named`);
      want.add(v);
    }
  }
  for (const t of open) assert.ok(!refs.has((t.truth as PastTruth).sha), `${t.ref} is not sealed`);
  assert.deepEqual([...refs].sort(), [...want].sort(), 'nothing else is named');
});

test('racedRefs names the race and sealed tasks, sealedRefs only the sealed ones, neither a breeding task (Dec 5)', async () => {
  pastSetUp();
  const put = openDb().prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)');
  for (const [split, ref, sha] of [['sealed', '21', 'a'.repeat(40)], ['race', '22', 'b'.repeat(40)], ['breeding', '23', 'c'.repeat(40)]] as const) {
    put.run(`other:pr${ref}`, 'other', split, ref, JSON.stringify({ id: `other:pr${ref}`, arena: 'other', split, ref, input: {}, truth: { kind: 'past', ref: `pr:${ref}`, sha, commits: [sha] } }));
  }
  assert.deepEqual([...sealedRefs()].sort(), ['21', 'a'.repeat(40), 'pr:21'].sort());
  assert.deepEqual([...racedRefs()].sort(), ['21', '22', 'a'.repeat(40), 'b'.repeat(40), 'pr:21', 'pr:22'].sort());
});

test("a sealed merge-commit PR seals its inner commits and history's ref", async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const t = arenaTasks(info.id).find((x) => x.ref === '11');
  assert.ok(t, 'PR 11 is a task');
  const truth = t.truth as PastTruth;
  assert.equal(truth.ref, 'pr:11');
  assert.deepEqual([...truth.commits].sort(), [w.merge, w.side].sort(), 'the merge and the commit on its branch');
  // Sealed (whatever split it drew), it seals every commit it brought in.
  openDb().prepare("UPDATE arena_tasks SET split = 'sealed' WHERE id = ?").run(t.id);
  const refs = sealedRefs();
  for (const v of ['11', 'pr:11', w.merge, w.side]) assert.ok(refs.has(v), `${v} is sealed`);
});

test('a past task directory holds no object of the fix', async () => {
  pastSetUp();
  const w = pastWorld();
  const seen: Array<{ git: boolean; commits: string; fixObject: boolean }> = [];
  onSpawn = (sp) => {
    if (!isGrading(sp)) return;
    let math = '';
    let test = '';
    try {
      math = readFileSync(join(sp.cwd, 'src', 'math.js'), 'utf8');
      test = readFileSync(join(sp.cwd, 'test', 'math.test.js'), 'utf8');
    } catch {
      return;
    }
    if (math !== BUGGY || test !== NEW_TEST) return;
    // The fix's task directory, as its suite runs: git may look nowhere above it.
    const r = spawnSync('git', ['-C', sp.cwd, 'cat-file', '-e', `${w.fix}^{commit}`], { env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: dirname(sp.cwd) } });
    const count = spawnSync('git', ['-C', sp.cwd, 'rev-list', '--count', 'HEAD'], { env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: dirname(sp.cwd) }, encoding: 'utf8' });
    seen.push({ git: existsSync(join(sp.cwd, '.git')), commits: String(count.stdout).trim(), fixObject: r.status === 0 });
  };
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(arenaTasks(info.id).some((x) => x.ref === w.fix));
  assert.equal(seen.length, 1, 'the fix was graded at its task base once');
  // A fresh one-commit history of the task state: git works there, and the fix is still out of reach.
  assert.deepEqual(seen[0], { git: true, commits: '1', fixObject: false });
});

test('nothing is fetched beyond the mirror', async () => {
  pastSetUp();
  const w = pastWorld();
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const gh = calls.filter((c) => c.cmd === 'gh');
  assert.ok(gh.every((c) => c.args[0] === 'pr' && c.args[1] === 'list'), 'gh only lists merged PRs');
  const fetches = calls.filter((c) => c.cmd === 'git' && c.args.some((a) => ['fetch', 'clone', 'pull', 'ls-remote', 'remote'].includes(a)));
  assert.ok(fetches.length > 0, 'the mirror was synced');
  for (const f of fetches) {
    assert.ok(f.args.includes('fetch') && f.args.includes(mirrorDir(FULL)), `only the mirror fetches: ${f.args.join(' ')}`);
  }
  // No clone the build made ever fetched: no FETCH_HEAD, and its origin is the mirror.
  const base = join(paths().runs, `arena-${info.id}`, 'base');
  assert.equal(existsSync(join(base, '.git', 'FETCH_HEAD')), false);
  // Every spawned command was the repo's own test, in a clone of the build.
  for (const s of spawns) assert.ok(s.cwd.startsWith(paths().runs), s.cwd);
});

// ---------------------------------------------------------------- Task 20 fix round 1

test('a red head still builds a past arena, its cap measured from a candidate run', async () => {
  pastSetUp();
  const w = pastWorld({ redHead: true });
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(arenaTasks(info.id).some((x) => x.ref === w.fix), 'the fix is a task though the head is red');
  const grading = gradingSpawns(info.id);
  assert.equal(grading[0].maxMs, CHECK_MS, 'before any candidate passed, a grade has the whole check time');
  const capped = grading.filter((g) => (g.maxMs ?? 0) < CHECK_MS);
  assert.ok(capped.length > 0, 'once a candidate passed, the rest are capped');
  for (const g of capped) assert.ok((g.maxMs ?? 0) >= 60_000, `cap ${g.maxMs}`);
  // The planted arena keeps its rule: a red head fails it.
  const planted = await buildPlanted(w.repo, NOW);
  assert.equal(planted.status, 'failed');
  assert.match(planted.reason ?? '', /do not pass at the head/);
});

test('a change whose dependencies differ from the head is skipped with the reason', async () => {
  pastSetUp();
  const w = pastWorld({ movedDeps: true });
  const info = await buildPast(w.repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const fix = pastCandidatesOf(info.id).find((c) => c.change.sha === w.fix);
  assert.equal(fix?.state, 'skipped');
  assert.match(fix?.reason ?? '', /dependencies differ from the head's \(package\.json\)/);
  assert.ok(!arenaTasks(info.id).some((x) => x.ref === w.fix), 'it is graded on nothing');
  assert.equal(gradingSpawns(info.id).filter((g) => g.cwd.includes(w.fix)).length, 0);
  // A change whose parent has the head's dependencies is still graded and kept.
  assert.ok(arenaTasks(info.id).some((x) => x.ref === w.r1));
});

test('the arena row keeps up with the grading: its kept count matches the build state after each grade', async () => {
  const repo = tinyRepo();
  const seen: Array<{ kept: number; graded: number; untried: number; candidates: number; status: string }> = [];
  let before = 0;
  onSpawn = (s) => {
    if (!isGrading(s)) return;
    // each grading spawn starts after the last candidate's grade was written
    const row = listArenas(FULL)[0];
    if (row) seen.push({ kept: row.kept, graded: row.graded ?? -1, untried: row.untried ?? -1, candidates: row.candidates, status: row.status });
    before++;
  };
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(before > 3);
  const states = candidatesOf(info.id);
  // the planted candidates are known after the head grade; every later spawn is one candidate's grade
  const withCandidates = seen.filter((r) => r.candidates > 0);
  assert.ok(withCandidates.length >= states.length, 'a row was read at the start of each candidate grade');
  const keptSeen = withCandidates.map((r) => r.kept);
  assert.deepEqual(keptSeen, [...keptSeen].sort((a, b) => a - b), 'kept only climbs');
  for (const r of withCandidates) assert.equal(r.graded + r.untried, r.candidates, 'graded and untried add up to the candidates');
  // a kept candidate is graded twice (Dec 5): its second run reads the row its first did
  const expected = states.flatMap((c, i) => (c.state === 'kept' ? [i, i] : [i]));
  assert.deepEqual(withCandidates.map((r) => r.graded), expected, 'the row counted every candidate graded before this one');
  assert.equal(info.kept, states.filter((c) => c.state === 'kept').length);
  assert.equal(info.graded, states.length);
  assert.equal(info.untried, 0);
  assert.equal(arenaInfoOf(info.id)?.graded, states.length);
  // the progress rows are not ledger events: the ledger still holds the whole arena at each step
  assert.deepEqual(query({ kind: 'arena.built' }).map((e) => (e.data as { arena: ArenaInfo }).arena.status), ['building', 'ready']);
  assert.deepEqual(verifyReplay().diffs.filter((d) => /^arena/.test(d)), []);
});

// ---------------------------------------------------------------- arenas with power (Stage 4, Dec 5)

/** A build's state file, as the build left it. */
function stateOf(id: string): { version?: number; mutants?: number; keep?: number; headMs?: number } {
  return JSON.parse(readFileSync(join(paths().school, 'arenas', id, 'state.json'), 'utf8'));
}

test('a build since Dec 5 names the bug\'s file on half its tasks (by namesFile), never the line, and says how many tests ran', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const tasks = arenaTasks(info.id);
  assert.ok(tasks.length > 2, `${tasks.length} tasks`);
  for (const t of tasks) {
    const input = t.input as PlantedInput;
    const truth = t.truth as PlantedTruth;
    if (namesFile(t.id)) assert.deepEqual(input.files, [truth.file], 'an easier task names the file');
    else assert.equal('files' in input, false, 'a harder task names nothing');
    assert.equal(JSON.stringify(input).includes(truth.mutated), false, 'never the planted line');
    assert.equal(truth.ran, 2, 'both tests ran with the bug planted');
  }
  // its show says so in words, and the grade scores the right fix 1 on it
  const named = tasks.find((t) => namesFile(t.id));
  if (named) assert.match(showTask(named.input), /The broken line is in src\/math\.js\./);
});

test("a task that names no file is shown the repository two levels deep at the arena's pinned commit, the same for every racer, and its sealed hash is unchanged (Dec 8)", async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const { toBeagleArena } = await import('../engine/school/arenas.js');
  const arena = toBeagleArena(info);
  const tasks = arenaTasks(info.id);
  const hidden = tasks.find((t) => !namesFile(t.id));
  const named = tasks.find((t) => namesFile(t.id));
  assert.ok(hidden, 'a task that names no file');
  const shown = arena.show(hidden.input);
  assert.match(shown, /The repository, two levels deep:\nsrc\/\n {2}math\.js\ntest\/\n {2}math\.test\.js\n/);
  // untracked files (installed.txt from the install) are not of the commit
  assert.doesNotMatch(shown, /installed\.txt|node_modules/);
  assert.equal(arena.show(hidden.input), shown, 'the base and the adapter are shown the same words');
  if (named) assert.doesNotMatch(arena.show(named.input), /two levels deep/);
  // the layout is shown, never stored: the task's input, and so the sealed hash, are as built
  assert.doesNotMatch(JSON.stringify(hidden.input), /two levels deep/);
  assert.equal(arenaInfoOf(info.id)?.sealedHash, info.sealedHash);
});

test('a layout git could not read is read again next time, never kept as none (Dec 8)', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const { toBeagleArena } = await import('../engine/school/arenas.js');
  const { mirrorDir } = await import('../engine/mirror.js');
  const hidden = arenaTasks(info.id).find((t) => !namesFile(t.id));
  assert.ok(hidden);
  const mirror = mirrorDir(repo.fullName);
  renameSync(mirror, `${mirror}.away`);
  const arena = toBeagleArena(info);
  try {
    assert.doesNotMatch(arena.show(hidden.input), /two levels deep/, 'git failed: the task is shown as before');
  } finally {
    renameSync(`${mirror}.away`, mirror);
  }
  assert.match(arena.show(hidden.input), /The repository, two levels deep:\nsrc\//, 'read again once git can');
});

test('a bug caught only by a flaky test is never kept: each kept bug fails the same tests twice', async () => {
  const counter = join(tempDir, 'flaky-runs');
  makeRepo(checks({ test: 'node --test test/math.test.js' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module' }),
    'src/math.js': MATH,
    // fails on the second run of the suite only (the first candidate's first grade): a test that flakes
    'test/math.test.js': `${SUITE}import { existsSync, readFileSync, writeFileSync } from 'node:fs';\ntest('flaky', () => { const n = existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, 'utf8')) : 0; writeFileSync(${JSON.stringify(counter)}, String(n + 1)); assert.notEqual(n, 1); });\n`,
  });
  const info = await buildPlanted(getRepo(FULL)!, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.ok(Number(readFileSync(counter, 'utf8')) >= 3, 'the suite ran for the head and more than one grade');
  const states = candidatesOf(info.id);
  const firstGraded = states.find((c) => c.state !== 'untried' && c.state !== 'skipped');
  assert.ok(firstGraded);
  assert.equal(firstGraded.state, 'dropped', 'the grade the flake failed is not confirmed by the second run');
  for (const t of arenaTasks(info.id)) assert.equal(t.truth.failing.includes('flaky'), false, 'no task targets the flaky test');
  assert.ok(info.kept > 0, 'the bugs the real tests catch are still kept');
});

test('a fast head suite widens the caps to ARENA.fastMutants and ARENA.fastKeep; a slow one keeps the old caps', async () => {
  const repo = tinyRepo();
  const info = await buildPlanted(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  const s = stateOf(info.id);
  assert.equal(s.version, 2);
  assert.ok((s.headMs ?? Infinity) <= ARENA.fastHeadMs);
  assert.equal(s.mutants, ARENA.fastMutants);
  assert.equal(s.keep, ARENA.fastKeep);
  assert.ok(ARENA.fastKeep >= 150 && ARENA.fastMutants > ARENA.fastKeep, 'enough to reach the Stage 4 counts on a few repos');
});

// ---------------------------------------------------------------- failingTests

// Captured from node v22 `node --test` on: describe('suite A') with a failing
// 'inner fails' and a passing 'inner ok', a failing test marked todo, a skipped
// test and a failing 'top fail' (stack lines trimmed).
const NODE_SPEC = [
  '▶ suite A',
  '  ✖ inner fails (0.203334ms)',
  '  ✔ inner ok (0.038958ms)',
  '✖ suite A (0.553417ms)',
  '✖ todo one (0.063125ms) # TODO',
  '﹣ skipped one (0.026875ms) # SKIP',
  '✖ top fail (0.066458ms)',
  'ℹ tests 5',
  'ℹ suites 1',
  'ℹ pass 1',
  'ℹ fail 2',
  'ℹ cancelled 0',
  'ℹ skipped 1',
  'ℹ todo 1',
  'ℹ duration_ms 35.303125',
  '',
  '✖ failing tests:',
  '',
  'test at s.test.mjs:2:29',
  '✖ inner fails (0.203334ms)',
  '  Error: x',
  '      at TestContext.<anonymous> (file:///tmp/s.test.mjs:2:63)',
  '',
  'test at s.test.mjs:3:1',
  '✖ todo one (0.063125ms) # TODO',
  '  Error: t',
  '      at TestContext.<anonymous> (file:///tmp/s.test.mjs:3:48)',
  '',
  'test at s.test.mjs:5:1',
  '✖ top fail (0.066458ms)',
  '  Error: y',
  '      at TestContext.<anonymous> (file:///tmp/s.test.mjs:5:32)',
  '',
].join('\n');

const NODE_TAP = [
  'TAP version 13',
  '# Subtest: suite A',
  '    # Subtest: inner fails',
  '    not ok 1 - inner fails',
  '      ---',
  '      duration_ms: 0.199',
  "      type: 'test'",
  "      location: '/tmp/s.test.mjs:2:29'",
  "      failureType: 'testCodeFailure'",
  "      error: 'x'",
  "      code: 'ERR_TEST_FAILURE'",
  '      stack: |-',
  '        TestContext.<anonymous> (file:///tmp/s.test.mjs:2:63)',
  '      ...',
  '    # Subtest: inner ok',
  '    ok 2 - inner ok',
  '      ---',
  '      duration_ms: 0.03875',
  "      type: 'test'",
  '      ...',
  '    1..2',
  'not ok 1 - suite A',
  '  ---',
  '  duration_ms: 0.54675',
  "  type: 'suite'",
  "  location: '/tmp/s.test.mjs:2:1'",
  "  failureType: 'subtestsFailed'",
  "  error: '1 subtest failed'",
  "  code: 'ERR_TEST_FAILURE'",
  '  ...',
  '# Subtest: todo one',
  'not ok 2 - todo one # TODO',
  '  ---',
  '  duration_ms: 0.0625',
  "  type: 'test'",
  "  failureType: 'testCodeFailure'",
  "  error: 't'",
  '  ...',
  '# Subtest: skipped one',
  'ok 3 - skipped one # SKIP',
  '  ---',
  '  duration_ms: 0.02675',
  "  type: 'test'",
  '  ...',
  '# Subtest: top fail',
  'not ok 4 - top fail',
  '  ---',
  '  duration_ms: 0.065958',
  "  type: 'test'",
  "  failureType: 'testCodeFailure'",
  "  error: 'y'",
  '  ...',
  '1..4',
  '# tests 5',
  '# suites 1',
  '# pass 1',
  '# fail 2',
  '# skipped 1',
  '# todo 1',
  '',
].join('\n');

test('failingTests reads node spec from its failing tests summary: no suite, no TODO, no timings', () => {
  assert.deepEqual(failingTests(NODE_SPEC), ['inner fails', 'top fail']);
  assert.deepEqual(failingTests(`\x1b[31m${NODE_SPEC.replace(/✖/g, '\x1b[31m✖\x1b[39m')}`), ['inner fails', 'top fail'], 'colour codes change nothing');
});

test('failingTests reads node TAP leaving out suites and TODO and SKIP tests', () => {
  assert.deepEqual(failingTests(NODE_TAP), ['inner fails', 'top fail']);
});

test('failingTests reads node spec without a summary, leaving out suites, TODO and SKIP', () => {
  const body = NODE_SPEC.slice(0, NODE_SPEC.indexOf('ℹ tests'));
  assert.deepEqual(failingTests(body), ['inner fails', 'top fail']);
});

test('failingTests still reads Jest, Vitest, pytest and Go', () => {
  const jest = ['FAIL src/sum.test.js', '  sum', '    ✓ adds (2 ms)', '    ✕ subtracts (5 ms)', '    ✕ divides', '', 'Tests:       2 failed, 1 passed, 3 total'].join('\n');
  assert.deepEqual(failingTests(jest), ['subtracts', 'divides']);
  const vitest = [' ❯ src/sum.test.ts (3 tests | 1 failed) 4ms', '   × sum > subtracts 2ms', '   ✓ sum > adds', ' Tests  1 failed | 2 passed (3)'].join('\n');
  assert.deepEqual(failingTests(vitest), ['sum > subtracts']);
  const pytest = ['FAILED tests/test_sum.py::test_sub - assert 1 == 2', 'FAILED tests/test_sum.py::test_div', 'FAILED tests/test_sum.py::test_sub - again', '===== 2 failed, 3 passed in 0.31s ====='].join('\n');
  assert.deepEqual(failingTests(pytest), ['tests/test_sum.py::test_sub', 'tests/test_sum.py::test_div']);
  const go = ['=== RUN   TestAdd', '--- FAIL: TestAdd (0.00s)', '    --- FAIL: TestAdd/zero (0.00s)', '--- PASS: TestSub (0.00s)', '--- FAIL: TestDiv (0.01s)', 'FAIL'].join('\n');
  assert.deepEqual(failingTests(go), ['TestAdd', 'TestDiv']);
  assert.deepEqual(failingTests('all green\n# tests 3\n# pass 3\n'), []);
});

test('failingTests keeps at most 50 names, each once in first-seen order', () => {
  const lines = Array.from({ length: 60 }, (_, i) => `--- FAIL: Test${i} (0.00s)`);
  const names = failingTests([...lines, ...lines].join('\n'));
  assert.equal(names.length, 50);
  assert.deepEqual(names, Array.from({ length: 50 }, (_, i) => `Test${i}`));
});

// ---------------------------------------------------------------- the easy tier (Dec 18)

const LONG = Array.from({ length: 60 }, (_, i) => `const v${i + 1} = ${i + 1};`).join('\n');

test('easyRegion: a seeded window of EASY.window numbered lines with the bug planted, never at its edges', () => {
  const mutant = { file: 'src/x.js', line: 30, original: 'const v30 = 30;', mutated: 'const v30 = 31;', op: 'off-by-one' as const };
  const r = easyRegion(LONG, mutant, 'easy-a:k1');
  assert.ok(r);
  assert.equal(r.to - r.from + 1, EASY.window);
  assert.ok(r.from + EASY.edge <= 30 && 30 <= r.to - EASY.edge, `line 30 inside ${r.from}..${r.to}, not at an edge`);
  const lines = r.text.split('\n');
  assert.equal(lines.length, EASY.window);
  assert.match(lines[30 - r.from], /^30 \| const v30 = 31;$/, 'the window shows the line as it is now, bug planted');
  assert.ok(!r.text.includes('const v30 = 30;'), 'never the original line');
  assert.deepEqual(easyRegion(LONG, mutant, 'easy-a:k1'), r, 'the same task id gives the same window');
  const places = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((k) => easyRegion(LONG, mutant, `easy-a:${k}`)!.from));
  assert.ok(places.size > 1, 'the bug is not always at the same place in its window');
  // near the top of a file the window starts at line 1 and still holds the bug
  const top = easyRegion(LONG, { ...mutant, line: 2, original: 'const v2 = 2;', mutated: 'const v2 = 3;' }, 'easy-a:k2')!;
  assert.equal(top.from, 1);
  assert.equal(top.to, EASY.window);
  // a short file is shown whole
  const short = easyRegion(MATH, { file: 'src/math.js', line: 2, original: '  if (a > b) return a;', mutated: '  if (a <= b) return a;', op: 'comparison' }, 'easy-a:k3')!;
  assert.equal(short.from, 1);
  assert.equal(short.to, MATH.split('\n').length - 1, 'its last line, not the empty one after the final newline');
  // a line that is not the mutant's original: no window
  assert.equal(easyRegion(LONG, { ...mutant, original: 'something else' }, 'easy-a:k1'), null);
});

test('easyRegion reads a CRLF file: the line is matched without its carriage return and none is shown', () => {
  const crlf = `${LONG.split('\n').join('\r\n')}\r\n`;
  const mutant = { file: 'src/x.js', line: 30, original: 'const v30 = 30;', mutated: 'const v30 = 31;', op: 'off-by-one' as const };
  const r = easyRegion(crlf, mutant, 'easy-a:k1');
  assert.ok(r);
  assert.deepEqual(r, easyRegion(LONG, mutant, 'easy-a:k1'), 'the same window as the LF file');
  assert.equal(r.text.includes('\r'), false);
  // a mutant read with its carriage return matches too
  assert.ok(easyRegion(crlf, { ...mutant, original: 'const v30 = 30;\r', mutated: 'const v30 = 31;\r' }, 'easy-a:k1'));
  assert.equal(easyRegion(crlf, { ...mutant, original: 'const v30 = 30;\r', mutated: 'const v30 = 31;\r' }, 'easy-a:k1')!.text.includes('\r'), false);
});

test('showTask of an easy task names the file and shows its lines; a hard one shows none', () => {
  const input: PlantedInput = { kind: 'planted', repo: FULL, test: 'npm test', failing: ['max'], output: 'boom', files: ['src/math.js'], region: { from: 1, to: 3, text: '1 | a\n2 | b\n3 | c' } };
  const shown = showTask(input);
  assert.match(shown, /The broken line is in src\/math\.js, between lines 1 and 3\. Those lines as they are now:\n1 \| a\n2 \| b\n3 \| c\n/);
  const hard = showTask({ ...input, region: undefined });
  assert.doesNotMatch(hard, /between lines/);
  assert.match(hard, /The broken line is in src\/math\.js\./);
});

test('an easy arena: tier easy, its own id, and every task names the file and shows the lines with the bug', async () => {
  const repo = tinyRepo();
  const info = await buildEasy(repo, NOW);
  assert.equal(info.status, 'ready', info.reason ?? '');
  assert.equal(info.kind, 'planted');
  assert.equal(info.tier, 'easy');
  assert.match(info.id, /^easy-/);
  assert.equal(arenaInfoOf(info.id)?.tier, 'easy', 'the stored row carries the tier');
  const built = query({ kind: 'arena.built' }).map((e) => (e.data as { arena: ArenaInfo }).arena);
  assert.ok(built.every((a) => a.tier === 'easy'), 'every recorded row of it carries the tier');
  const tasks = arenaTasks(info.id);
  assert.ok(tasks.length > 0);
  for (const t of tasks) {
    const i = t.input as PlantedInput;
    const m = t.truth as PlantedTruth;
    assert.deepEqual(i.files, [m.file]);
    assert.ok(i.region && i.region.from <= m.line && m.line <= i.region.to);
    assert.ok(i.region.text.includes(m.mutated.trim()), 'the window shows the broken line as it is now');
    assert.equal(i.region.text.includes(tempDir), false);
  }
  const b = await loadBeagle();
  assert.equal(info.sealedHash, b.race.sealedHash(info.id));
  // a hard build after it is a new hard arena, never the easy one
  const hard = await buildPlanted(repo, NOW + 1000);
  assert.notEqual(hard.id, info.id);
  assert.equal(hard.tier, undefined, 'a hard arena carries no tier, as before');
  assert.ok(arenaTasks(hard.id).every((t) => !(t.input as PlantedInput).region));
  assert.deepEqual(verifyReplay().diffs.filter((d) => /^arena/.test(d)), []);
});

/** A hard planted arena's row alone (no tasks), built at `at`: what makes a repo due an easy arena. */
function hardRow(id: string, at: number): ArenaInfo {
  const info: ArenaInfo = { id, repo: FULL, kind: 'planted', sha: 'a'.repeat(40), tasks: { breeding: 1, race: 1, sealed: 1 }, candidates: 3, kept: 3, sealedUses: 0, sealedHash: 'h', builtAt: new Date(at).toISOString(), status: 'ready', reason: null };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(info.id, info.repo, JSON.stringify(info));
  return info;
}

test("an easy build never plants on a line a task of the repo's arenas holds", async () => {
  const repo = tinyRepo();
  const hard = await buildPlanted(repo, NOW);
  assert.equal(hard.status, 'ready', hard.reason ?? '');
  const held = new Set(arenaTasks(hard.id).map((t) => `${(t.truth as PlantedTruth).file}\n${(t.truth as PlantedTruth).line}`));
  assert.ok(held.size > 0);
  const easy = await buildEasy(repo, NOW + 1000);
  assert.equal(easy.tier, 'easy');
  const tried = candidatesOf(easy.id);
  assert.ok(tried.length > 0, 'some line was left to plant on');
  for (const c of tried) assert.ok(!held.has(`${c.mutant.file}\n${c.mutant.line}`), `line ${c.mutant.line} holds a task already`);
});

test("a paused easy build is resumed only in the easy tier's slot (buildEasyDue), never by the tick's early resumeArenas", async () => {
  const repo = tinyRepo();
  assert.ok(repo);
  hardRow('planted-fake-1', NOW - 1000);
  let calls = 0;
  setGate(async () => (++calls <= 2 ? gateState(true) : gateState(false, 'on battery')));
  const [paused] = await buildEasyDue(NOW);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.tier, 'easy');
  assert.deepEqual(easyDue(NOW + 1000), [], 'a paused easy arena is not built anew');
  setGate(async () => gateState(true));
  assert.deepEqual(await resumeArenas(NOW + 1000), [], 'the early resume leaves the easy build for its own slot');
  assert.equal(arenaInfoOf(paused.id)?.status, 'paused');
  const resumed = await buildEasyDue(NOW + 2000);
  assert.deepEqual(resumed.map((a) => [a.id, a.tier, a.status]), [[paused.id, 'easy', 'ready']]);
  // Dec 25: a repo stands at up to EASY.perRepo ready easy arenas
  assert.equal(EASY.perRepo, 2);
  assert.deepEqual(easyDue(NOW + 3000).map((r) => r.fullName), [FULL], 'one ready easy arena: a second is due');
  const second: ArenaInfo = { ...arenaInfoOf(paused.id)!, id: 'easy-fake-2', builtAt: new Date(NOW + 2500).toISOString() };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(second.id, second.repo, JSON.stringify(second));
  assert.deepEqual(easyDue(NOW + 3000), [], 'two ready easy arenas: no third');
  // the first easy build draws as before; a second is turned by its round
  assert.equal(easyRound(FULL, paused.id), 1);
  assert.equal(easyRound(FULL, 'easy-new'), 2);
  openDb().prepare('DELETE FROM arenas WHERE id = ?').run(second.id);
  assert.equal(easyRound(FULL, paused.id), 0);
  // a spent easy arena is built again
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify({ ...arenaInfoOf(paused.id)!, status: 'spent' }), paused.id);
  assert.deepEqual(easyDue(NOW + 4000).map((r) => r.fullName), [FULL]);
});

test("Dec 25: an easy pass builds a due repo's new arena before it resumes another repo's paused build", async () => {
  const repo = tinyRepo();
  assert.ok(repo);
  hardRow('planted-fake-1', NOW - 1000);
  // another repo's easy build, paused: before Dec 25 it took the whole pass
  const other: ArenaInfo = { id: 'easy-other-paused', repo: 'someone/slow', kind: 'planted', tier: 'easy', sha: 'b'.repeat(40), tasks: { breeding: 0, race: 0, sealed: 0 }, candidates: 0, kept: 0, sealedUses: 0, sealedHash: null, builtAt: new Date(NOW - 500).toISOString(), status: 'paused', reason: EASY_PASS_REASON };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(other.id, other.repo, JSON.stringify(other));
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(other.repo, JSON.stringify({ ...repo, fullName: other.repo }));
  setGate(async () => gateState(true));
  const out = await buildEasyDue(NOW);
  assert.deepEqual(out.map((a) => a.repo), [FULL, other.repo], 'both ran: the new build, then the resume');
  assert.equal(out[0].repo, FULL, 'the due repo is built first');
  assert.equal(out[0].tier, 'easy');
  assert.equal(out[0].status, 'ready', out[0].reason ?? '');
});

test("an easy pass that runs past its time pauses the build with its grades kept, and a later pass goes on with it (Dec 19)", async (t) => {
  const repo = tinyRepo();
  assert.ok(repo);
  hardRow('planted-fake-1', NOW - 1000);
  setGate(async () => gateState(true));
  t.after(() => setEasyPassMs(null));
  setEasyPassMs(1);
  const [paused] = await buildEasyDue(NOW);
  assert.equal(paused.tier, 'easy');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reason, EASY_PASS_REASON);
  assert.deepEqual(easyDue(NOW + 1000), [], 'a paused easy arena is not built anew');
  // a pass whose time is already up resumes nothing
  const again = await buildEasyDue(NOW + 1000);
  assert.ok(again.every((a) => a.status === 'paused'), 'still paused, never failed');
  assert.equal(arenaInfoOf(paused.id)?.status, 'paused');
  setEasyPassMs(null);
  const resumed = await buildEasyDue(NOW + 2000);
  assert.deepEqual(resumed.map((a) => [a.id, a.tier, a.status]), [[paused.id, 'easy', 'ready']]);
});

test('buildEasyDue: none for a repo without a hard arena, behind the gate, and after two failures it waits for a new hard arena', async () => {
  const repo = tinyRepo();
  assert.deepEqual(easyDue(NOW).map((r) => r.fullName), [], 'no hard arena yet: nothing is due');
  // a hard arena that kept every bug the suite catches: no caught line is left, so each easy build fails
  const hard = await buildPlanted(repo, NOW);
  assert.equal(hard.status, 'ready', hard.reason ?? '');
  assert.deepEqual(easyDue(NOW).map((r) => r.fullName), [FULL]);
  setGate(async () => gateState(false, 'on battery'));
  assert.deepEqual(await buildEasyDue(NOW), [], 'behind the heavy gate');
  setGate(async () => gateState(true));
  // a minute on: a build's times run on from its `now` by its own wall time, so the hard one's ends a few seconds after NOW
  const first = await buildEasyDue(NOW + 60_000);
  assert.deepEqual(first.map((a) => [a.tier, a.status]), [['easy', 'failed']]);
  assert.deepEqual(easyDue(NOW + 120_000), [], 'a failed one waits');
  const later = NOW + EASY.retryMs + 10 * 60_000;
  assert.deepEqual(easyDue(later).map((r) => r.fullName), [FULL], 'and is tried again after EASY.retryMs');
  const second = await buildEasyDue(later);
  assert.deepEqual(second.map((a) => [a.tier, a.status]), [['easy', 'failed']]);
  assert.deepEqual(easyDue(later + 2 * EASY.retryMs), [], 'two failures in a row: no more tries until a new hard arena');
  hardRow('planted-fake-2', later + 2 * EASY.retryMs);
  assert.deepEqual(easyDue(later + 2 * EASY.retryMs + 1000).map((r) => r.fullName), [FULL], 'a new hard arena of the repo is tried again');
});
