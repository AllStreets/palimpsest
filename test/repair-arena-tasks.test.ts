/**
 * The one-off repair (tools/repair-arena-tasks.ts) of a planted arena built
 * before a grade read the whole suite: a tiny JS repo with a real
 * `node --test` suite, an arena built in a temp home, its tasks then
 * written back as the old build left them (no failing test named). The
 * build's own grades are real runs of the suite, logged as any build logs
 * them: what --grade reads from that log is checked against what those runs
 * gave. The sandbox is off (test safety rule 7); nothing touches his data
 * home, GitHub, the network or a model.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realRunner, realSpawner, setRunner, setSpawner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import * as arenas from '../engine/school/arenas.js';
import type { ArenaTask, PlantedTruth } from '../engine/school/arenas.js';
import { closeBeagle, loadBeagle } from '../engine/school/beagle.js';
import { resetGateCache } from '../engine/school/gate.js';
import { setGate } from '../engine/school/trainer.js';
import { getRepo } from '../engine/repos.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import type { ArenaInfo, GateState, Repo } from '../shared/types.js';
import { applyRepair, cappedText, gradeTasks, logResults, main, planRepair, progressFile, readProgress, repairRoot } from '../tools/repair-arena-tasks.js';
import { checks, FULL, makeRepo, setUp, tearDown } from './guild-fixtures.js';
import { guardSpawner, killSpawned } from './spawn-guard.js';

const NOW = new Date(2026, 10, 12, 3, 0).getTime();

const MATH = ['export function max(a, b) {', '  if (a > b) return a;', '  return b;', '}', '', 'export function isEven(n) {', '  return n % 2 === 0;', '}', ''].join('\n');
const SUITE = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { max, isEven } from '../src/math.js';",
  "test('max', () => { assert.equal(max(3, 1), 3); assert.equal(max(1, 3), 3); });",
  "test('isEven', () => { assert.equal(isEven(4), true); assert.equal(isEven(3), false); });",
  '',
].join('\n');

const gateState = (ok: boolean): GateState => ({ kind: 'heavy', ok, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' });

let savedPort: string | undefined;
let server: Server | null = null;
beforeEach(() => {
  savedPort = process.env.PALIMPSEST_PORT;
  setUp('repair-arena-tasks');
  // a port nothing answers on: the real engine may be up on 4770
  process.env.PALIMPSEST_PORT = '9';
  process.env.BEAGLE_BACKOFF_MS = '0';
  setSpawner(guardSpawner(realSpawner));
  setGate(async () => gateState(true));
  patchSettings({ school: { ...getSettings().school, enabled: true } });
});
afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  if (savedPort === undefined) delete process.env.PALIMPSEST_PORT;
  else process.env.PALIMPSEST_PORT = savedPort;
  killSpawned();
  await arenas.releaseArenaViews();
  setRunner(realRunner);
  resetGateCache();
  setGate(null);
  closeBeagle();
  delete process.env.BEAGLE_HOME;
  delete process.env.BEAGLE_BACKOFF_MS;
  await tearDown();
});

/** An engine on the port: --grade runs beside it, --apply refuses. */
async function engineUp(): Promise<void> {
  server = createServer(() => {});
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
}

interface Truth {
  failing: string[];
  output: string;
}

/**
 * A ready arena built now, then written back as a build before Dec 3 left it:
 * every task with `failing: []`, its sealed hash Beagle's of those tasks.
 * The tiny suite's output fits in MAX_OUTPUT, so what the old build kept of
 * it (its tail) is what this build kept (all of it). Returns the arena and
 * what the build's real runs gave each task.
 */
async function brokenArena(): Promise<{ info: ArenaInfo; repo: Repo; truth: Map<string, Truth> }> {
  makeRepo(checks({ test: 'node --test test/math.test.js', install: 'touch installed.txt' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module' }, null, 2),
    'src/math.js': MATH,
    'test/math.test.js': SUITE,
  });
  const repo = getRepo(FULL)!;
  const built = await arenas.buildPlanted(repo, NOW);
  assert.equal(built.status, 'ready', built.reason ?? '');
  const truth = new Map(arenas.arenaTasks(built.id).map((t) => [t.id, { failing: (t.truth as PlantedTruth).failing, output: t.input.output }]));
  assert.ok(truth.size >= 2, 'at least two real runs to check the log against');
  for (const t of truth.values()) {
    assert.ok(t.failing.length > 0, 'the build now names failing tests');
    assert.ok(t.output.length <= arenas.MAX_OUTPUT, 'the fixture output fits, so the old kept output is the same');
  }
  const stateFile = join(paths().school, 'arenas', built.id, 'state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { candidates: Array<{ state: string; failing: string[] }> };
  for (const c of state.candidates) if (c.state === 'kept') c.failing = [];
  writeFileSync(stateFile, JSON.stringify(state));
  const { sealedHash } = await arenas.rewritePlantedTasks(built.id, repo, new Map());
  const info: ArenaInfo = { ...built, sealedHash, sealedUses: 1 };
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify(info), info.id);
  assert.ok(arenas.arenaTasks(info.id).every((t) => t.input.failing.length === 0));
  return { info, repo, truth };
}

/** Everything --grade must leave alone: the arena's rows, its tasks, the build state and Beagle's store. */
async function snapshot(id: string): Promise<string> {
  const b = await loadBeagle();
  return JSON.stringify({
    arena: openDb().prepare('SELECT json FROM arenas WHERE id = ?').get(id),
    tasks: openDb().prepare('SELECT * FROM arena_tasks WHERE arena = ? ORDER BY id').all(id),
    state: readFileSync(join(paths().school, 'arenas', id, 'state.json'), 'utf8'),
    beagle: b.store.open().prepare('SELECT id, split, input, truth FROM tasks WHERE arena = ? ORDER BY id').all(id),
  });
}

test("the build's log gives exactly the failing tests and output the build's real runs gave", async () => {
  const { info, truth } = await brokenArena();
  const got = await logResults(info.id, planRepair(info.id).tasks);
  assert.equal(got.size, truth.size, 'the log answers every task');
  for (const [id, r] of got) {
    assert.ok(r.ok);
    assert.deepEqual({ failing: r.failing, output: r.output }, truth.get(id), `${id} from its own run in the log`);
  }
});

test('a dry run says what the log answers, and runs and writes nothing', async () => {
  const { info, truth } = await brokenArena();
  const before = await snapshot(info.id);
  const lines: string[] = [];
  assert.equal(await main([], (s) => lines.push(s), { arenaId: info.id }), 0);
  assert.match(lines.join('\n'), new RegExp(`answered by the build's log: ${truth.size}`));
  assert.match(lines.join('\n'), /Dry run: nothing run or written/);
  assert.equal(existsSync(progressFile(info.id)), false);
  assert.equal(await snapshot(info.id), before);
});

test('--grade runs beside the engine and writes only its progress; --apply then writes it in one go', async () => {
  const { info, truth } = await brokenArena();
  await engineUp();
  const before = await snapshot(info.id);
  const lines: string[] = [];
  assert.equal(await main(['--grade'], (s) => lines.push(s), { arenaId: info.id }), 0, lines.join('\n'));
  assert.match(lines.join('\n'), new RegExp(`${truth.size} from the build's log, 0 graded by a run`));
  assert.equal(await snapshot(info.id), before, 'the database, the build state and Beagle\'s store are untouched');
  const progress = readProgress(info.id);
  assert.equal(Object.keys(progress).length, truth.size);
  assert.ok(Object.values(progress).every((p) => p.source === 'log'));

  // the engine still up: --apply refuses and writes nothing
  assert.equal(await main(['--apply'], (s) => lines.push(s), { arenaId: info.id }), 1);
  assert.match(lines.join('\n'), /Refused: the engine answers/);
  assert.equal(await snapshot(info.id), before);

  // the engine stopped
  process.env.PALIMPSEST_PORT = '9';
  assert.equal(await main(['--apply'], (s) => lines.push(s), { arenaId: info.id, now: 1234 }), 0, lines.join('\n'));
  const tasks = arenas.arenaTasks(info.id);
  for (const t of tasks) {
    assert.deepEqual({ failing: t.input.failing, output: t.input.output }, truth.get(t.id));
    assert.deepEqual((t.truth as PlantedTruth).failing, truth.get(t.id)!.failing);
  }
  const after = arenas.arenaInfo(info.id)!;
  const b = await loadBeagle();
  assert.equal(after.sealedHash, b.race.sealedHash(info.id), "the arena's sealed hash is Beagle's of the repaired tasks");
  if (after.tasks.sealed > 0) assert.notEqual(after.sealedHash, info.sealedHash, 'a sealed task changed, so its hash did');
  assert.equal(after.sealedUses, 1, 'sealed uses are kept');
  assert.equal(after.status, 'ready');
  const stored = b.store.open().prepare('SELECT id, input FROM tasks WHERE arena = ?').all(info.id) as Array<{ id: string; input: string }>;
  for (const r of stored) assert.deepEqual((JSON.parse(r.input) as { failing: string[] }).failing, truth.get(r.id)!.failing, "Beagle's store has the repair");
  const state = JSON.parse(readFileSync(join(paths().school, 'arenas', info.id, 'state.json'), 'utf8')) as { candidates: Array<{ key: string; state: string; failing: string[] }> };
  for (const c of state.candidates.filter((x) => x.state === 'kept')) assert.deepEqual(c.failing, truth.get(`${info.id}:${c.key}`)!.failing, 'the build state agrees');
  for (const f of [`${paths().db}.before-arena-repair-1234`, join(paths().school, 'beagle', 'beagle.db.before-arena-repair-1234'), join(paths().school, 'arenas', info.id, 'state.json.before-arena-repair-1234')]) {
    assert.ok(existsSync(f), `backed up ${f}`);
  }
  assert.equal(existsSync(progressFile(info.id)), false, 'the progress file is gone once written');
  const built = openDb().prepare("SELECT json FROM ledger WHERE kind = 'arena.built' ORDER BY id DESC LIMIT 1").get() as { json: string };
  assert.equal((JSON.parse(built.json) as { arena: ArenaInfo }).arena.sealedHash, after.sealedHash, 'the ledger replays the new hash');
  assert.equal(planRepair(info.id).tasks.length, 0, 'a second run finds nothing to do');
});

test('a task the log cannot answer is graded by a run of its own, in a run root no sweep of the engine touches', async () => {
  const { info, truth } = await brokenArena();
  renameSync(join(paths().school, 'arenas', info.id, 'log.jsonl'), join(paths().school, 'arenas', info.id, 'log.jsonl.gone'));
  let roots: string[] = [];
  const r = await gradeTasks(planRepair(info.id), {
    log: () => {
      roots = [...roots, ...['arena-' + info.id + '-grade', repairRoot(info.id)].filter((d) => existsSync(join(paths().runs, d)))];
    },
  });
  assert.deepEqual(r, { fromLog: 0, fromRuns: truth.size, stopped: false });
  assert.ok(roots.every((d) => d === repairRoot(info.id)), 'every grade ran in the repair root, never the build\'s');
  assert.ok(!/^(arena-|verify-)/.test(repairRoot(info.id)) && !repairRoot(info.id).includes('.stale-'));
  assert.equal(existsSync(join(paths().runs, repairRoot(info.id))), false, 'the repair root is removed after');
  for (const [id, p] of Object.entries(readProgress(info.id))) {
    assert.equal(p.source, 'run');
    assert.ok(p.ok);
    assert.deepEqual(p.failing, truth.get(id)!.failing, 'a re-run names the same failing tests as the build\'s run');
  }
});

test('a stopped --grade keeps its grades and the next goes on; --apply refuses until every task has one', async () => {
  const { info, truth } = await brokenArena();
  rmSync(join(paths().school, 'arenas', info.id, 'log.jsonl'));
  const ctl = new AbortController();
  let n = 0;
  const r = await gradeTasks(planRepair(info.id), {
    signal: ctl.signal,
    log: () => {
      if (++n === 1) ctl.abort();
    },
  });
  assert.equal(r.stopped, true);
  assert.equal(Object.keys(readProgress(info.id)).length, 1);
  const lines: string[] = [];
  assert.equal(await main(['--apply'], (s) => lines.push(s), { arenaId: info.id }), 1);
  assert.match(lines.join('\n'), new RegExp(`${truth.size - 1} of ${truth.size} task\\(s\\) have no grade yet; run --grade first`));
  assert.ok(arenas.arenaTasks(info.id).every((t) => t.input.failing.length === 0), 'nothing written');
  const again = planRepair(info.id);
  assert.equal(again.done, 1);
  const r2 = await gradeTasks(again);
  assert.deepEqual(r2, { fromLog: 0, fromRuns: truth.size - 1, stopped: false });
  assert.equal((await applyRepair(planRepair(info.id), { now: 5 })).refused, null);
  for (const t of arenas.arenaTasks(info.id)) assert.deepEqual(t.input.failing, truth.get(t.id)!.failing);
});

test('--sealed-first grades the sealed tasks first', async () => {
  const { info } = await brokenArena();
  // mark the last task sealed in the database the plan reads
  const last = arenas.arenaTasks(info.id).at(-1)!;
  const sealed: ArenaTask = { ...last, split: 'sealed' };
  openDb().prepare('UPDATE arena_tasks SET split = ?, json = ? WHERE id = ?').run('sealed', JSON.stringify(sealed), last.id);
  const order = planRepair(info.id, { sealedFirst: true }).tasks;
  const n = order.filter((t) => t.split === 'sealed').length;
  assert.ok(order.slice(0, n).every((t) => t.split === 'sealed') && order.slice(0, n).some((t) => t.taskId === last.id), 'every sealed task comes before the rest');
  assert.ok(n < order.length, 'the fixture has tasks that are not sealed');
  const lines: string[] = [];
  assert.equal(await main(['--apply', '--sealed-first'], (s) => lines.push(s), { arenaId: info.id }), 2, '--sealed-first goes with --grade');
});

test("the old build's 64 KB cut of a stream is read back from the log as execTool made it", () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `ok ${i + 1} - a passing test with a name long enough`);
  const text = cappedText(lines, 64 * 1024);
  assert.ok(Buffer.byteLength(text) < 64 * 1024 + 100);
  assert.match(text, /\[palimpsest\] output truncated: \d+ more bytes not shown\n$/);
  assert.equal(cappedText(['a', 'b'], 1024), 'a\nb\n');
});

test('an arena that is missing, or whose base is gone, is refused', async () => {
  assert.match(planRepair('planted-nope').refused ?? '', /no such arena/);
  const { info } = await brokenArena();
  rmSync(arenas.arenaBase(info.id), { recursive: true, force: true });
  assert.match(planRepair(info.id).refused ?? '', /base is gone/);
});
