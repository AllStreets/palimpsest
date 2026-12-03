/**
 * The one-off repair (tools/repair-arena-tasks.ts) of a planted arena built
 * before a grade read the whole suite: a tiny JS repo with a real
 * `node --test` suite, an arena built in a temp home, its tasks then
 * written back as the old build left them (no failing test named, a cut
 * output). The sandbox is off (test safety rule 7); nothing touches his data
 * home, GitHub, the network or a model.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realRunner, realSpawner, setRunner, setSpawner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import * as arenas from '../engine/school/arenas.js';
import type { PlantedTruth } from '../engine/school/arenas.js';
import { closeBeagle, loadBeagle } from '../engine/school/beagle.js';
import { resetGateCache } from '../engine/school/gate.js';
import { setGate } from '../engine/school/trainer.js';
import { getRepo } from '../engine/repos.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import type { ArenaInfo, GateState, Repo } from '../shared/types.js';
import { applyRepair, main, planRepair, progressFile } from '../tools/repair-arena-tasks.js';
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

/**
 * A ready arena built now, then written back as a build before Dec 3 left it:
 * every task with `failing: []` and a cut output, its sealed hash Beagle's of
 * those tasks. Returns the arena and the failing names the real build parsed, by task.
 */
async function brokenArena(): Promise<{ info: ArenaInfo; repo: Repo; truthFailing: Map<string, string[]> }> {
  makeRepo(checks({ test: 'node --test test/math.test.js', install: 'touch installed.txt' }), {
    'package.json': JSON.stringify({ name: 'widgets', type: 'module' }, null, 2),
    'src/math.js': MATH,
    'test/math.test.js': SUITE,
  });
  const repo = getRepo(FULL)!;
  const built = await arenas.buildPlanted(repo, NOW);
  assert.equal(built.status, 'ready', built.reason ?? '');
  const truthFailing = new Map(arenas.arenaTasks(built.id).map((t) => [t.id, (t.truth as PlantedTruth).failing]));
  assert.ok([...truthFailing.values()].every((f) => f.length > 0), 'the build now names failing tests');
  const stateFile = join(paths().school, 'arenas', built.id, 'state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { candidates: Array<{ state: string; failing: string[]; output: string }> };
  for (const c of state.candidates) if (c.state === 'kept') Object.assign(c, { failing: [], output: 'ok 1 - a passing test at the head of the output' });
  writeFileSync(stateFile, JSON.stringify(state));
  const { sealedHash } = await arenas.rewritePlantedTasks(built.id, repo, new Map());
  const info: ArenaInfo = { ...built, sealedHash, sealedUses: 1 };
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify(info), info.id);
  assert.ok(arenas.arenaTasks(info.id).every((t) => t.input.failing.length === 0));
  return { info, repo, truthFailing };
}

test('a dry run plans every task that names no failing test, and runs and writes nothing', async () => {
  const { info } = await brokenArena();
  const lines: string[] = [];
  assert.equal(await main([], (s) => lines.push(s), { arenaId: info.id }), 0);
  const plan = planRepair(info.id);
  assert.equal(plan.refused, null);
  assert.equal(plan.tasks.length, arenas.arenaTasks(info.id).length);
  assert.match(lines.join('\n'), /Dry run: nothing run or written/);
  assert.equal(existsSync(progressFile(info.id)), false);
  assert.ok(!existsSync(join(paths().runs, `arena-${info.id}-grade`)), 'no grade ran');
  assert.ok(arenas.arenaTasks(info.id).every((t) => t.input.failing.length === 0));
});

test('--apply grades each task again, fills its failing tests and output, and recomputes the sealed hash as Beagle has it', async () => {
  const { info, truthFailing } = await brokenArena();
  const lines: string[] = [];
  assert.equal(await main(['--apply'], (s) => lines.push(s), { arenaId: info.id, now: 1234 }), 0, lines.join('\n'));
  const tasks = arenas.arenaTasks(info.id);
  for (const t of tasks) {
    assert.deepEqual(t.input.failing, truthFailing.get(t.id), `${t.id} names the tests the build parses now`);
    assert.deepEqual((t.truth as PlantedTruth).failing, truthFailing.get(t.id));
    assert.match(t.input.output, /not ok/);
  }
  const after = arenas.arenaInfo(info.id)!;
  const b = await loadBeagle();
  assert.equal(after.sealedHash, b.race.sealedHash(info.id), "the arena's sealed hash is Beagle's of the repaired tasks");
  if (after.tasks.sealed > 0) assert.notEqual(after.sealedHash, info.sealedHash, 'a sealed task changed, so its hash did');
  assert.equal(after.sealedUses, 1, 'sealed uses are kept');
  assert.equal(after.status, 'ready');
  const stored = b.store.open().prepare('SELECT id, input FROM tasks WHERE arena = ?').all(info.id) as Array<{ id: string; input: string }>;
  for (const r of stored) assert.deepEqual((JSON.parse(r.input) as { failing: string[] }).failing, truthFailing.get(r.id), "Beagle's store has the repair");
  const state = JSON.parse(readFileSync(join(paths().school, 'arenas', info.id, 'state.json'), 'utf8')) as { candidates: Array<{ key: string; state: string; failing: string[] }> };
  for (const c of state.candidates.filter((x) => x.state === 'kept')) assert.deepEqual(c.failing, truthFailing.get(`${info.id}:${c.key}`), 'the build state agrees');
  for (const f of [`${paths().db}.before-arena-repair-1234`, join(paths().school, 'beagle', 'beagle.db.before-arena-repair-1234'), join(paths().school, 'arenas', info.id, 'state.json.before-arena-repair-1234')]) {
    assert.ok(existsSync(f), `backed up ${f}`);
  }
  assert.equal(existsSync(progressFile(info.id)), false, 'the progress file is gone once written');
  const built = openDb().prepare("SELECT json FROM ledger WHERE kind = 'arena.built' ORDER BY id DESC LIMIT 1").get() as { json: string };
  assert.equal((JSON.parse(built.json) as { arena: ArenaInfo }).arena.sealedHash, after.sealedHash, 'the ledger replays the new hash');
  // a second run finds nothing to do
  assert.equal(planRepair(info.id).tasks.length, 0);
});

test('a stopped --apply writes nothing and keeps its grades; the next goes on from there', async () => {
  const { info, truthFailing } = await brokenArena();
  const plan = planRepair(info.id);
  const ctl = new AbortController();
  let graded = 0;
  const r = await applyRepair(plan, {
    signal: ctl.signal,
    log: () => {
      if (++graded === 1) ctl.abort();
    },
  });
  assert.equal(r.stopped, true);
  assert.ok(arenas.arenaTasks(info.id).every((t) => t.input.failing.length === 0), 'nothing written');
  assert.equal(arenas.arenaInfo(info.id)!.sealedHash, info.sealedHash);
  assert.equal(Object.keys(JSON.parse(readFileSync(progressFile(info.id), 'utf8')) as object).length, 1);
  const again = planRepair(info.id);
  assert.equal(again.done, 1);
  const r2 = await applyRepair(again, { now: 99 });
  assert.equal(r2.stopped, false);
  for (const t of arenas.arenaTasks(info.id)) assert.deepEqual(t.input.failing, truthFailing.get(t.id));
});

test('--apply refuses while the engine answers on its port, and grades nothing', async () => {
  const { info } = await brokenArena();
  server = createServer(() => {});
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
  const lines: string[] = [];
  assert.equal(await main(['--apply'], (s) => lines.push(s), { arenaId: info.id }), 1);
  assert.match(lines.join('\n'), /Refused: the engine answers/);
  assert.equal(existsSync(progressFile(info.id)), false);
});

test('an arena that is missing, or whose base is gone, is refused', async () => {
  assert.match(planRepair('planted-nope').refused ?? '', /no such arena/);
  const { info } = await brokenArena();
  const { rmSync } = await import('node:fs');
  rmSync(arenas.arenaBase(info.id), { recursive: true, force: true });
  assert.match(planRepair(info.id).refused ?? '', /base is gone/);
});
