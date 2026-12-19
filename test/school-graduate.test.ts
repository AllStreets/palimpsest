/**
 * Graduation (Phase 4 Task 27, ruling 25): a trained adapter is raced
 * against its base on the sealed tasks of every arena its data held out,
 * one `sealedRace` per arena and one sealed use each, and graduates only
 * when the paired difference over all those tasks has `lo > 0`.
 *
 * Beagle is real, with its store under the temp school; the arenas are
 * fake ones (no repo, no suite: an answer is right or wrong). Every model
 * call goes through the school's driver to a fake `mlx` backend, so no
 * server and no Python is ever started. The base-alone server of ruling 26
 * is checked against the fake server of the mlx fixtures.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { subscribe, type Event } from '../engine/events.js';
import { paths } from '../engine/home.js';
import { query } from '../engine/ledger.js';
import { liveLeaseCount } from '../engine/market/budget.js';
import { fakeProvider } from '../engine/market/fake-provider.js';
import { hire, quarters } from '../engine/market/firms.js';
import { beginHeavy, ensureServer, GraduatesDown, MLX_BASE, MLX_PROMPT_CACHE_GB, serveBase } from '../engine/market/mlx.js';
import type { CompleteInput, CompleteResult, Usage } from '../engine/market/provider.js';
import { setProvider } from '../engine/market/providers.js';
import { verifyReplay } from '../engine/market/replay.js';
import { dailyTick } from '../engine/market/treasury.js';
import { homeOf } from '../engine/market/trips.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { arenaInfo, toBeagleArena } from '../engine/school/arenas.js';
import type { BeagleArena } from '../engine/school/beagle-api.js';
import { closeBeagle, loadBeagle } from '../engine/school/beagle.js';
import { campusOrigin, ensureCampus } from '../engine/school/campus.js';
import { resetGateCache } from '../engine/school/gate.js';
import { askEvaluation, concurrencyMarker, evaluateAdapter, EVAL_BUDGET_MS, EVAL_RESERVE_MS, raceSettled, setEvalBudget, setEvalWindowEnd, setRaceStall, graduate, graduateDue, graduates, GRADUATE_INSTRUCTIONS, loraBaseDir, loraRuns, oneRunAtATime, restoreBeagleConcurrency, type LoraRun } from '../engine/school/lora.js';
import { buildPlanted } from '../engine/school/arenas.js';
import { installRoster } from '../engine/school/roster.js';
import { pairedCi } from '../engine/school/stats.js';
import { latestLora } from '../engine/school/api.js';
import { startSchool, TRAIN_ORDER } from '../engine/school/tick.js';
import { holdTrain, liveTrains, setGate } from '../engine/school/trainer.js';
import { SEALED_USES } from '../shared/school-rules.js';
import type { ArenaInfo, GateState, Graduate, NetName, Repo, Trip } from '../shared/types.js';
import { FULL, HOUR, setUp, tearDown } from './guild-fixtures.js';
import { installMlx, safetensors, uninstallMlx, baseReady as downloadedBase } from './mlx-fixtures.js';
import { firmWith } from './roster-fixtures.js';

const LORA = 'lora-0000000a';
const LORA_2 = 'lora-0000000b';
const ADAPTER = `mlx:${LORA}`;
const SEALED = ['s1', 's2', 's3'] as const;

let NOW = 0;
let events: Event[] = [];
let unsubscribe: () => void = () => {};
let registered: string[] = [];
/** Who answers right on which sealed task: by model, the task's letter-and-number. */
let right: (model: string, q: string) => boolean = () => false;
/** Runs before an answer; may throw to stand for a call the machine refused. */
let before: (i: CompleteInput, n: number) => Promise<void> = async () => {};
let calls: Array<{ model: string; q: string; runId: string | null }> = [];
/** The system turn of each call, as the model was given it. */
let systems: string[] = [];
let inFlight = 0;
let maxInFlight = 0;

const LOCAL_USAGE: Usage = { weightedTokens: 0, seconds: 2, usd: 0, credits: 0.01 };

function gateState(ok: boolean): GateState {
  return { kind: 'heavy', ok, reason: ok ? null : 'on battery', power: ok ? 'ac' : 'battery', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' };
}

/** The fake mlx backend: the adapter and the base answer by `right`, through the school's driver. */
function mlxBackend(): void {
  setProvider(
    'mlx',
    fakeProvider({
      complete: async (i: CompleteInput): Promise<CompleteResult> => {
        const q = /Task (\S+)/.exec(i.turns.map((t) => t.content).join('\n'))?.[1] ?? '?';
        calls.push({ model: i.model, q, runId: i.runId });
        systems.push(i.system);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await before(i, calls.length);
          await new Promise((r) => setImmediate(r));
          const reply = { action: 'answer', answer: { fix: right(i.model, q) ? 'right' : 'wrong' } };
          return { text: JSON.stringify(reply), json: reply, usage: LOCAL_USAGE };
        } finally {
          inFlight--;
        }
      },
    }),
  );
}

const show = (input: unknown) => `Task ${(input as { q: string }).q}`;

/** A ready arena with four breeding, three race and three sealed tasks, in the school's tables, the ledger and Beagle's store. */
async function fakeArena(id: string, o: { sealedUses?: number; status?: ArenaInfo['status']; tag?: string; tier?: 'easy' } = {}): Promise<ArenaInfo> {
  const b = await loadBeagle();
  const splits = { breeding: ['b1', 'b2', 'b3', 'b4'], race: ['r1', 'r2', 'r3'], sealed: [...SEALED] } as const;
  const rows = (Object.entries(splits) as Array<[keyof typeof splits, readonly string[]]>).flatMap(([split, qs]) => qs.map((q) => ({ id: `${id}:${q}`, split, q })));
  const put = openDb().prepare('INSERT OR REPLACE INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)');
  for (const r of rows) put.run(r.id, id, r.split, null, JSON.stringify({ id: r.id, arena: id, split: r.split, ref: null, input: { q: r.q }, truth: { kind: 'planted', fix: 'right' } }));
  b.store.putArena(id, `${FULL}: planted bugs`);
  b.store.putTasks(id, rows.map((r) => ({ id: r.id, input: { q: r.q, tag: o.tag ?? '' }, truth: { fix: 'right' }, split: r.split })));
  const arena: BeagleArena = {
    ...toBeagleArena({ id, repo: FULL, kind: 'planted' }),
    describe: 'Fix the bug.',
    answer: { type: 'object', required: ['fix'], properties: { fix: { type: 'string' } } },
    tools: [],
    show,
    grade: (a) => ((a as { fix?: string } | null)?.fix === 'right' ? 1 : 0),
    valid: (a) => !!a && typeof a === 'object',
    example: () => '{"fix":"right"}',
    miss: () => 'it answered wrong',
    selfCheck: () => 'Check your answer.',
    brief: show,
    graderTimeoutMs: 5_000,
    maxTurns: 3,
  };
  b.arenas.registerArena(arena);
  registered.push(id);
  const info: ArenaInfo = {
    id,
    repo: FULL,
    kind: 'planted',
    ...(o.tier ? { tier: o.tier } : {}),
    sha: 'a'.repeat(40),
    tasks: { breeding: 4, race: 3, sealed: 3 },
    candidates: 10,
    kept: 10,
    sealedUses: o.sealedUses ?? 0,
    sealedHash: b.race.sealedHash(id),
    builtAt: new Date(NOW - HOUR).toISOString(),
    status: o.status ?? 'ready',
    reason: null,
  };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(info.id, info.repo, JSON.stringify(info));
  (await import('../engine/ledger.js')).record('arena.built', { arena: info });
  return info;
}

/** A trained LoRA as lora.ts leaves one, whose data held out the sealed splits named in `sealedArenas` (arena id to its sealed hash then). */
function trainedLora(id: string, sealedArenas: Record<string, string>, createdAt = new Date(NOW - 2 * HOUR).toISOString()): void {
  const dir = join(paths().school, 'lora', 'adapters', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors());
  const runs = join(paths().school, 'ctl', 'lora');
  mkdirSync(runs, { recursive: true });
  const run: LoraRun = {
    id,
    base: getSettings().school.baseModel,
    status: 'trained',
    reason: null,
    iters: 600,
    saved: 600,
    examples: 120,
    createdAt,
    endedAt: createdAt,
    trains: [],
    resumes: [],
    pauses: [],
    good: 600,
    torn: [],
    optimizerReset: false,
    sealedArenas,
    evaluations: [],
  };
  writeFileSync(join(runs, `${id}.json`), JSON.stringify(run, null, 2));
}

function runOf(id: string): LoraRun {
  const r = loraRuns().find((x) => x.id === id);
  assert.ok(r, `no record for ${id}`);
  return r;
}

async function sealedVoyages(): Promise<Array<{ id: string; arena: string; sealed_hash: string }>> {
  const b = await loadBeagle();
  return b.store.open().prepare("SELECT id, arena, sealed_hash FROM voyages WHERE status = 'sealed' ORDER BY started_at, id").all() as never;
}

async function runsOf(voyage: string): Promise<Array<{ genome: string; task: string; score: number; generation: number }>> {
  const b = await loadBeagle();
  return b.store.open().prepare('SELECT genome, task, score, generation FROM runs WHERE voyage = ? ORDER BY task, genome').all(voyage) as never;
}

function schoolDiffs(): string[] {
  return verifyReplay().diffs.filter((d) => /^(graduate|arena|train)\b/.test(d));
}

beforeEach(() => {
  setUp('school-graduate');
  process.env.BEAGLE_BACKOFF_MS = '0';
  NOW = Date.now();
  registered = [];
  calls = [];
  systems = [];
  inFlight = 0;
  maxInFlight = 0;
  right = () => false;
  before = async () => {};
  setGate(async (kind) => ({ ...gateState(true), kind }));
  // the window ends far off: a test of the window's end says so
  setEvalWindowEnd((now) => now + 24 * HOUR);
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  downloadedBase();
  mlxBackend();
  events = [];
  unsubscribe = subscribe((e) => events.push(e));
});

afterEach(async () => {
  unsubscribe();
  setEvalBudget(null);
  setEvalWindowEnd(null);
  setGate(null);
  resetGateCache();
  try {
    const b = await loadBeagle();
    for (const id of registered) b.arenas.unregisterArena(id);
  } catch {
    // never loaded
  }
  closeBeagle();
  delete process.env.BEAGLE_HOME;
  delete process.env.BEAGLE_BACKOFF_MS;
  await tearDown();
});

// ---------------------------------------------------------------- graduating

test('an adapter whose paired interval is above zero graduates as mlx:grad-qwen25c7-1 with root collegiate', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;

  const g = await graduate(LORA, NOW);
  assert.ok(g, JSON.stringify(runOf(LORA).evaluations));
  assert.equal(g.id, 'grad-qwen25c7-1');
  assert.equal(g.model, 'mlx:grad-qwen25c7-1');
  assert.equal(g.base, 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit');
  assert.equal(g.loraId, LORA);
  assert.equal(g.examples, 120);
  assert.deepEqual(g.arenas, ['arena-a']);
  assert.equal(g.at, new Date(NOW).toISOString());
  assert.equal(g.agentId, null);
  assert.deepEqual(g.sealed, { value: 1, lo: 1, hi: 1, n: 3 });
  assert.deepEqual(g.baseSealed, { value: 0, lo: 0, hi: 0, n: 3 });
  assert.deepEqual(g.vsBase, { diff: 1, lo: 1, hi: 1 });
  assert.ok(g.vsBase.lo > 0);
  assert.deepEqual(graduates(), [g]);

  // recorded and emitted once, in the shape the city folds (task-37: id, model, base, agentId, at, vsBase, examples)
  const made = query({ kind: ['graduate.made'] }).map((e) => e.data as { graduate: Graduate });
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].graduate, g);
  const emitted = events.filter((e) => e.type === 'graduate.made').map((e) => (e.data as { graduate: Graduate }).graduate);
  assert.deepEqual(emitted, [g]);
  for (const k of ['id', 'model', 'base', 'agentId', 'at', 'vsBase', 'examples'] as const) assert.ok(k in emitted[0], k);

  // the LoRA's record keeps the evaluation, and a graduated LoRA is not raced again
  const ev = runOf(LORA).evaluations!.at(-1)!;
  assert.equal(ev.status, 'passed');
  assert.equal(ev.graduate, g.id);
  const racesBefore = (await sealedVoyages()).length;
  assert.deepEqual(await graduate(LORA, NOW + 1000), g);
  assert.equal((await sealedVoyages()).length, racesBefore);

  // hired: a roster agent of origin school, on the mlx model, whose tower is collegiate
  firmWith('quill', 1000);
  const uninstall = installRoster({ trusted: () => true });
  try {
    const agent = hire('quill', new Date(NOW));
    assert.ok(agent);
    assert.equal(agent.id, 'grad-qwen25c7-1');
    assert.equal(agent.model, 'mlx:grad-qwen25c7-1');
    assert.equal(agent.lineage.origin, 'school');
    assert.equal(agent.name, 'Ada Quarry');
    assert.match(agent.persona, /1\.00 \[1\.00, 1\.00\]/);
    const tower = quarters().find((q) => q.firmId === 'quill')!.towers.find((t) => t.agentId === agent.id);
    assert.equal(tower?.root, 'collegiate');
    assert.equal(graduates()[0].agentId, 'grad-qwen25c7-1');
  } finally {
    uninstall();
  }

  // a second LoRA that beats its base is the second of its base
  trainedLora(LORA_2, { 'arena-a': a.sealedHash! });
  right = (model) => model === `mlx:${LORA_2}`;
  const g2 = await graduate(LORA_2, NOW + 2000);
  assert.equal(g2?.model, 'mlx:grad-qwen25c7-2');
  assert.deepEqual(schoolDiffs(), []);
});

test("the sealed race asks both genomes with the training's system turn: no instructions between the task paragraph and the reply shape (Dec 5)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  await evaluateAdapter(LORA, NOW);
  assert.ok(systems.length >= 6, `${systems.length} calls`);
  for (const sys of systems) {
    // Beagle writes describe, '', instructions, '', then the reply shape: empty instructions leave three blank lines, as editSystem does
    assert.ok(sys.startsWith('Fix the bug.\n\n\n\nReply with JSON only.'), JSON.stringify(sys.slice(0, 120)));
    assert.equal(sys.includes(GRADUATE_INSTRUCTIONS.trim()), false, "the graduate's persona is not in the race's prompt");
  }
});

test('one spanning zero does not and the reason names the numbers', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  // the adapter wins s1, the base wins s2, both miss s3
  right = (model, q) => (model === ADAPTER ? q === 's1' : q === 's2');

  assert.equal(await graduate(LORA, NOW), null);
  assert.deepEqual(graduates(), []);
  assert.equal(query({ kind: ['graduate.made'] }).length, 0);
  assert.ok(!events.some((e) => e.type === 'graduate.made'));

  const ev = runOf(LORA).evaluations!.at(-1)!;
  const want = pairedCi([1, 0, 0], [0, 1, 0], 1);
  assert.equal(ev.status, 'failed');
  assert.deepEqual(ev.vsBase, want);
  assert.ok(want.lo <= 0 && want.hi > 0, 'the interval spans zero');
  assert.ok(ev.reason?.includes(`${want.diff.toFixed(2)} [${want.lo.toFixed(2)}, ${want.hi.toFixed(2)}]`), ev.reason ?? '');
  assert.match(ev.reason ?? '', /over 3 sealed tasks/);
  assert.match(ev.reason ?? '', /adapter 0\.33 against base 0\.33/);
  assert.equal(ev.graduate, null);
  assert.deepEqual(schoolDiffs(), []);
});

test('a sealed race emits its arenas raced as steps and a pulse per model call answered, never into the ledger', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  const seen: Event[] = [];
  const off = subscribe((e) => {
    if (e.type === 'train.progress' || e.type === 'race.call') seen.push(e);
  });
  try {
    const ev = await evaluateAdapter(LORA, NOW);
    assert.equal(ev.status, 'passed');
  } finally {
    off();
  }
  const progress = seen.filter((e) => e.type === 'train.progress').map((e) => (e.data as { train: { kind: string; steps: { done: number; of: number } } }).train);
  assert.deepEqual(progress.map((t) => [t.kind, t.steps.done, t.steps.of]), [['eval', 0, 1], ['eval', 1, 1]]);
  const callsSeen = seen.filter((e) => e.type === 'race.call');
  assert.equal(callsSeen.length, calls.length, 'one pulse per model call answered');
  assert.ok(callsSeen.every((e) => (e.data as { lora: { id: string } }).lora.id === LORA));
  assert.equal(query({}).filter((e) => (e.kind as string) === 'race.call' || (e.kind as string) === 'train.progress').length, 0);
});

test('only arenas whose sealed tasks its data excluded are used', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  // the adapter's data held out arena-a's split as it stands, and arena-c's split before it was rebuilt
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  await fakeArena('arena-c', { tag: 'rebuilt' });
  const rebuilt = arenaInfo('arena-c')!;
  assert.notEqual(rebuilt.sealedHash, c.sealedHash);
  // arena-b was built after the data: its sealed tasks were never held out of it
  await fakeArena('arena-b');
  right = (model) => model === ADAPTER;

  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'passed');
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a']);
  assert.deepEqual((await sealedVoyages()).map((v) => v.arena), ['arena-a']);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1);
  assert.equal(arenaInfo('arena-b')!.sealedUses, 0);
  assert.equal(arenaInfo('arena-c')!.sealedUses, 0);
  assert.ok(calls.every((x) => x.q.startsWith('s')), 'only sealed tasks were raced');

  // an adapter with no held-out split anywhere is refused before anything races
  trainedLora(LORA_2, {});
  await assert.rejects(evaluateAdapter(LORA_2, NOW), /held out of its data/);
  assert.equal((await sealedVoyages()).length, 1);
});

test('each evaluation adds a sealed use, and the eleventh is refused with "sealed set spent"', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;

  for (let n = 1; n <= SEALED_USES; n++) {
    const ev = await evaluateAdapter(LORA, NOW + n);
    assert.equal(ev.status, 'passed');
    assert.equal(ev.arenas[0].uses, n);
    assert.equal(arenaInfo('arena-a')!.sealedUses, n);
  }
  assert.equal(arenaInfo('arena-a')!.status, 'spent');
  await assert.rejects(evaluateAdapter(LORA, NOW + 11), /sealed set spent/);
  await assert.rejects(graduate(LORA, NOW + 12), /sealed set spent/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, SEALED_USES);
  assert.equal((await sealedVoyages()).length, SEALED_USES);
  assert.equal(liveTrains().length, 0);
  // each use is carried whole by its train's entries, so the arena replays
  assert.deepEqual(schoolDiffs(), []);
});

test('Beagle\'s store holds the evaluation\'s runs, and the hash it used is the arena\'s sealedHash', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model, q) => model === ADAPTER || q === 's3';

  const ev = await evaluateAdapter(LORA, NOW);
  const b = await loadBeagle();
  const [v] = await sealedVoyages();
  assert.equal(ev.arenas[0].hash, a.sealedHash);
  assert.equal(ev.arenas[0].hash, b.race.sealedHash('arena-a'));
  assert.equal(v.sealed_hash, a.sealedHash);
  const runs = await runsOf(v.id);
  assert.equal(runs.length, 2 * SEALED.length);
  assert.ok(runs.every((r) => r.generation === -1));
  assert.deepEqual([...new Set(runs.map((r) => r.genome))].sort(), ['base', LORA]);
  assert.deepEqual([...new Set(runs.map((r) => r.task))], SEALED.map((q) => `arena-a:${q}`));
  assert.deepEqual(runs.filter((r) => r.genome === 'base').map((r) => r.score), [0, 0, 1]);
  assert.deepEqual(ev.sealed, { value: 1, lo: 1, hi: 1, n: 3 });
  assert.equal(ev.baseSealed?.value, 1 / 3);

  // the adapter and the base, one call at a time, each through the driver under the LoRA
  assert.deepEqual([...new Set(calls.map((x) => x.model))].sort(), [MLX_BASE, ADAPTER]);
  assert.equal(maxInFlight, 1);
  assert.ok(calls.every((x) => x.runId === LORA));
  // charged as train, to the city, under the LoRA
  const rows = openDb().prepare('SELECT firm_id, kind FROM credits WHERE run_id = ?').all(LORA) as Array<{ firm_id: string | null; kind: string }>;
  assert.equal(rows.length, calls.length);
  assert.ok(rows.every((r) => r.firm_id === null && r.kind === 'train'));
  assert.equal(liveLeaseCount(), 0);
  // held as one train of kind eval while it raced, and gone after
  // the start, then the arena's use as its first call was made, carrying the arena whole
  const started = query({ kind: ['train.started'] }).map((e) => e.data as { train: { id: string; kind: string }; arenas: ArenaInfo[]; sealedUse?: string });
  assert.deepEqual(started.map((d) => d.train.kind), ['eval', 'eval']);
  assert.equal(started[0].train.id, started[1].train.id);
  assert.deepEqual(started[0].arenas, []);
  assert.equal(started[1].sealedUse, 'arena-a');
  assert.equal(started[1].arenas[0].sealedUses, 1);
  const ended = query({ kind: ['train.ended'] }).map((e) => e.data as { train: { kind: string; status: string } });
  assert.deepEqual(ended.map((d) => [d.train.kind, d.train.status]), [['eval', 'done']]);
  assert.equal(liveTrains().length, 0);
  assert.deepEqual(schoolDiffs(), []);
});

test('a graduate commutes from the campus to its quarter when hired', async () => {
  ensureCampus();
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  const g = await graduate(LORA, NOW);
  assert.ok(g);

  firmWith('quill', 1000);
  openDb().prepare("INSERT INTO jobs (id, repo, status, json) VALUES ('job-1', ?, 'open', '{}')").run(FULL);
  const uninstall = installRoster({ trusted: () => true });
  events = [];
  try {
    dailyTick(NOW + HOUR);
  } finally {
    uninstall();
  }
  const hired = query({ kind: ['agent.hired'] }).map((e) => (e.data as { agent: { id: string; firmId: string; towerIndex: number } }).agent);
  assert.deepEqual(hired.map((x) => x.id), [g.id]);
  const trips = (openDb().prepare('SELECT json FROM trips WHERE agent_id = ?').all(g.id) as Array<{ json: string }>).map((r) => JSON.parse(r.json) as Trip);
  assert.equal(trips.length, 1);
  assert.deepEqual(trips[0].from, campusOrigin());
  assert.deepEqual(trips[0].to, homeOf(hired[0]));
  assert.equal(trips[0].firmId, 'quill');
  // the city hears of the hire before the trip
  const order = events.map((e) => e.type).filter((t) => t === 'agent.hired' || t === 'trip.started');
  assert.deepEqual(order, ['agent.hired', 'trip.started']);
});

// ---------------------------------------------------------------- the server (ruling 26)

test('the base alone is served only for a sealed race, under the same fence, and never beside a heavy train', async () => {
  const mlx = await installMlx();
  // the fence as it is on his Mac: the profile wraps the server (the fake spawner runs nothing)
  delete process.env.PALIMPSEST_SANDBOX;
  try {
    await assert.rejects(ensureServer(MLX_BASE), /only for a graduation's sealed race/);
    assert.equal(mlx.spawned.length, 0);
    const release = serveBase();
    try {
      await ensureServer(MLX_BASE);
      assert.equal(mlx.spawned.length, 1);
      const argv = [mlx.spawned[0].cmd, ...mlx.spawned[0].args];
      assert.equal(argv[0], '/usr/bin/sandbox-exec');
      const profile = argv[argv.indexOf('-f') + 1];
      assert.equal(profile, join(paths().school, 'ctl', 'trainer-serve.sb'));
      const at = argv.indexOf('mlx_lm.server');
      assert.deepEqual(argv.slice(at + 1), ['--model', loraBaseDir(), '--prompt-cache-bytes', `${MLX_PROMPT_CACHE_GB}GB`, '--host', '127.0.0.1', '--port', String(mlx.port)]);
      assert.ok(!argv.includes('--adapter-path'));
      const text = readFileSync(profile, 'utf8');
      assert.match(text, /\(deny network\*\)/);
      assert.equal((text.match(/allow network/g) ?? []).length, 2);
      assert.ok(!/network-outbound/.test(text));
      assert.equal(mlx.spawned[0].opts.clearEnv, true);
      assert.equal(mlx.spawned[0].opts.env?.HF_HUB_OFFLINE, '1');

      // a heavy train takes the machine: the base goes down with it and stays down
      const giveBack = await beginHeavy('an arena build');
      assert.deepEqual(mlx.spawned[0].kills, ['SIGTERM']);
      await assert.rejects(ensureServer(MLX_BASE), (err: unknown) => err instanceof GraduatesDown);
      giveBack();
    } finally {
      release();
    }
    await assert.rejects(ensureServer(MLX_BASE), /only for a graduation's sealed race/);
  } finally {
    await uninstallMlx();
  }
});

test('an evaluation never runs beside a heavy train: refused while one holds the machine, stopped unscored when one takes it', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;

  const giveBack = await beginHeavy('a voyage');
  try {
    await assert.rejects(evaluateAdapter(LORA, NOW), /while a voyage runs/);
  } finally {
    giveBack();
  }
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0, 'a refusal spends nothing');

  // an arena build takes the machine during the race: the refused call is never scored, and the evaluation stops
  let back: (() => void) | null = null;
  before = async (_i, n) => {
    if (n === 2) {
      back = await beginHeavy('an arena build');
      throw new GraduatesDown('an arena build');
    }
  };
  try {
    const ev = await evaluateAdapter(LORA, NOW);
    assert.equal(ev.status, 'stopped');
    assert.match(ev.reason ?? '', /an arena build/);
    assert.match(ev.reason ?? '', /1 of 10 sealed uses/);
    assert.equal(ev.vsBase, null);
    const [v] = await sealedVoyages();
    const runs = await runsOf(v.id);
    assert.equal(runs.length, 1, 'only the call answered before the train was scored');
  } finally {
    (back as (() => void) | null)?.();
  }
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1);
  assert.equal(liveTrains().length, 0);
  const paused = query({ kind: ['train.paused'] }).map((e) => e.data as { train: { kind: string } });
  assert.deepEqual(paused.map((d) => d.train.kind), ['eval']);
  assert.deepEqual(graduates(), []);
  assert.equal(runOf(LORA).evaluations!.at(-1)!.status, 'stopped');
  assert.deepEqual(schoolDiffs(), []);
});

/** A tick hands its later steps the tick's time plus what the pass has taken so far: within a second of it. */
const soon = (at: number) => (t: number): boolean => t >= at && t < at + 1000;

test('the tick scores an adapter before the LoRA trains (Dec 4), once a night, and not while a train runs', async () => {
  const counts = Object.fromEntries(TRAIN_ORDER.map((n) => [n, 0])) as Record<NetName, number>;
  const tried: number[] = [];
  const order: string[] = [];
  const school = startSchool({
    intervalMs: 1e9,
    ask: () => [],
    act: async () => 0,
    labels: () => counts,
    resume: async () => null,
    sail: async () => null,
    lora: async () => {
      order.push('lora');
      return { status: 'trained' };
    },
    graduate: async (now) => {
      order.push('graduate');
      tried.push(now);
      return null;
    },
  });
  try {
    await school.tick(NOW);
    await school.tick(NOW + 60_000);
    assert.deepEqual(tried.map(soon(NOW)), [true]);
    assert.deepEqual(order.slice(0, 2), ['graduate', 'lora'], 'a waiting adapter races before a new train can take the window');
    // a voyage holds a train: the next night's tick scores nothing while it runs
    const unhold = holdTrain({ id: 'train-voyage-x', kind: 'voyage', status: 'running', reason: null, startedAt: new Date(NOW).toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 }, () => {});
    await school.tick(NOW + 24 * HOUR);
    unhold();
    assert.deepEqual(tried.map(soon(NOW)), [true]);
    await school.tick(NOW + 24 * HOUR + 60_000);
    assert.deepEqual(tried.map((t, i) => soon(i === 0 ? NOW : NOW + 24 * HOUR + 60_000)(t)), [true, true]);
  } finally {
    school.stop();
  }
});

// ---------------------------------------------------------------- fix round 1

test('a sealed use is spent only by a race that began: a stop before the second arena leaves it untouched, and replay equals the table', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  right = (model) => model === ADAPTER;
  // the stop file is set during arena-a's last call: its race finishes, and arena-c's never begins
  before = async (_i, n) => {
    if (n === 2 * SEALED.length) writeFileSync(paths().stop, '');
  };
  const ev = await evaluateAdapter(LORA, NOW);
  rmSync(paths().stop, { force: true });
  assert.equal(ev.status, 'stopped');
  assert.match(ev.reason ?? '', /stop file/);
  assert.match(ev.reason ?? '', /arena-a: 1 of 10 sealed uses/);
  assert.doesNotMatch(ev.reason ?? '', /arena-c/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1);
  assert.equal(arenaInfo('arena-c')!.sealedUses, 0);
  assert.deepEqual((await sealedVoyages()).map((v) => v.arena), ['arena-a']);
  // the use and its entry were written together
  const uses = query({ kind: ['train.started'] }).map((e) => e.data as { sealedUse?: string; arenas: ArenaInfo[] }).filter((d) => d.sealedUse);
  assert.deepEqual(uses.map((d) => [d.sealedUse, d.arenas[0].sealedUses]), [['arena-a', 1]]);
  assert.deepEqual(schoolDiffs(), []);
});

test('an abort before any call spends nothing', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  writeFileSync(paths().stop, '');
  try {
    const ev = await evaluateAdapter(LORA, NOW);
    assert.equal(ev.status, 'stopped');
    assert.match(ev.reason ?? '', /no sealed use was spent/);
  } finally {
    rmSync(paths().stop, { force: true });
  }
  assert.equal(calls.length, 0);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  assert.deepEqual(await sealedVoyages(), []);
  assert.deepEqual(schoolDiffs(), []);
});

test('a call that runs out of time is the racer\'s miss on that task, not a stop: the race goes on and is scored (Dec 9)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  // the adapter writes a whole file on s1 and never finishes it in time
  before = async (i) => {
    if (i.model === ADAPTER && /Task s1\b/.test(i.turns.map((t) => t.content).join('\n'))) throw new Error('the mlx call ran out of time');
  };
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'failed');
  assert.doesNotMatch(ev.reason ?? '', /stopped/);
  assert.ok(ev.sealed, 'scored');
  assert.equal(ev.arenas[0].tasks, SEALED.length);
  const b = await loadBeagle();
  const rows = b.store.open().prepare('SELECT task, status, score FROM runs WHERE genome = ? ORDER BY task').all(LORA) as { task: string; status: string; score: number }[];
  assert.deepEqual(rows.map((r) => [r.status, r.score]), [['no-answer', 0], ['done', 1], ['done', 1]]);
});

test('a call the machine could not answer still stops the race unscored', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  before = async (_i, n) => {
    if (n === 2) throw new Error('the mlx server failed to start');
  };
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'stopped');
  assert.match(ev.reason ?? '', /^the mlx server failed to start\. The sealed race stopped before it finished/);
});

test('an adapter whose weights went NaN in training is refused before any call: nothing raced, nothing spent', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  const file = join(paths().school, 'lora', 'adapters', LORA, 'adapters.safetensors');
  const nan = safetensors();
  nan.writeFloatLE(Number.NaN, nan.length - 4);
  writeFileSync(file, nan);
  await assert.rejects(evaluateAdapter(LORA, NOW), /not finite numbers/);
  assert.equal(await graduateDue(NOW), null, 'the tick logs the refusal and races nothing');
  assert.equal(calls.length, 0);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  assert.deepEqual(await sealedVoyages(), []);
  assert.deepEqual(liveTrains(), []);
  // an infinity is refused the same way
  const inf = safetensors();
  inf.writeFloatLE(Number.POSITIVE_INFINITY, inf.length - 8);
  writeFileSync(file, inf);
  await assert.rejects(evaluateAdapter(LORA, NOW), /not finite numbers/);
});

test('after two stopped races the tick stops retrying until he asks', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  writeFileSync(paths().stop, '');
  assert.equal(await graduateDue(NOW), null);
  assert.equal(await graduateDue(NOW + 1), null);
  assert.equal(runOf(LORA).evaluations!.length, 2);
  rmSync(paths().stop, { force: true });
  // the third night: not raced, and the record says why in plain words
  assert.equal(await graduateDue(NOW + 2), null);
  assert.equal(runOf(LORA).evaluations!.length, 2);
  assert.match(runOf(LORA).evaluationHeld ?? '', /stopped 2 times before it finished.*until he asks/);
  assert.equal(await graduateDue(NOW + 3), null);
  assert.equal(calls.length, 0);
  // he asks: it is raced again, and graduates
  askEvaluation(LORA, NOW + 4);
  assert.equal(runOf(LORA).evaluationHeld, null);
  const g = await graduateDue(NOW + 5);
  assert.equal(g?.model, 'mlx:grad-qwen25c7-1');
});

test('an arena build click is refused while a graduation race runs', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  let clicked: ArenaInfo | null = null;
  before = async (_i, n) => {
    if (n === 1) clicked = await buildPlanted({ fullName: FULL } as Repo, NOW);
  };
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'passed');
  const got = clicked as ArenaInfo | null;
  assert.equal(got?.status, 'failed');
  assert.equal(got?.reason, 'A graduation race is running; build the arena once it ends');
  assert.equal(query({ kind: ['arena.built'] }).length, 1, 'only the fixture\'s arena was recorded');
});

test('Beagle\'s concurrency a race set aside is put back after it, and at engine start after a crash', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  const b = await loadBeagle();
  const setting = () => (b.store.open().prepare("SELECT value FROM settings WHERE key = 'concurrency'").get() as { value: string } | undefined)?.value ?? null;
  b.store.open().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('concurrency', '3')").run();
  await evaluateAdapter(LORA, NOW);
  assert.equal(setting(), '3');
  assert.equal(existsSync(concurrencyMarker()), false);

  // an engine that stopped mid-race never ran its restore
  oneRunAtATime(b);
  assert.equal(setting(), '1');
  assert.equal(existsSync(concurrencyMarker()), true);
  assert.equal(await restoreBeagleConcurrency(), true);
  assert.equal(setting(), '3');
  assert.equal(existsSync(concurrencyMarker()), false);
  assert.equal(await restoreBeagleConcurrency(), false);
});

// ---------------------------------------------------------------- Stage 5: a bred child races its parent

/** A bred child's LoRA run on top of `trainedLora`: what breeding.ts makes, with its parent's run first. */
function bredLora(id: string, parent: string, sealedArenas: Record<string, string>): void {
  trainedLora(id, sealedArenas);
  const file = join(paths().school, 'ctl', 'lora', `${id}.json`);
  const run = JSON.parse(readFileSync(file, 'utf8')) as LoraRun;
  run.bred = { genome: `g-${id.slice(5)}00000000`, how: 'mutate', parents: [parent], lr: 3e-5, layers: 16, rank: 8, epochs: 2, testsShare: null, warmFrom: parent, seed: 1 };
  writeFileSync(file, JSON.stringify(run, null, 2));
}

test('a bred child races its parent adapter, never the base, and graduates only when the interval against the parent is above zero (Stage 5)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === `mlx:${LORA_2}`;
  const g = await graduate(LORA_2, NOW, { against: LORA });
  assert.ok(g, JSON.stringify(runOf(LORA_2).evaluations));
  assert.equal(g.against, LORA);
  assert.equal(g.genomeId, `g-${LORA_2.slice(5)}00000000`);
  assert.deepEqual(g.vsBase, { diff: 1, lo: 1, hi: 1 });
  assert.equal(g.agentId, null, 'graduating hires no one: a firm hires it only with his grant');
  assert.equal(runOf(LORA_2).evaluations!.at(-1)!.against, LORA);
  const models = new Set(calls.map((c) => c.model));
  assert.deepEqual([...models].sort(), [`mlx:${LORA}`, `mlx:${LORA_2}`]);
  assert.ok(!models.has(MLX_BASE), 'the base alone is never served for a child');
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1, 'one sealed use, as every graduation race');
  assert.deepEqual(schoolDiffs(), []);
});

test('a child that only ties its parent is not graduated, and its reason names the parent (Stage 5)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  right = () => true;
  assert.equal(await graduate(LORA_2, NOW, { against: LORA }), null);
  const ev = runOf(LORA_2).evaluations!.at(-1)!;
  assert.equal(ev.status, 'failed');
  assert.match(ev.reason ?? '', /did not beat its parent/);
  assert.match(ev.reason ?? '', /against parent 1\.00/);
});

test("trainedAdapter without an id never offers a bred child, so the first line's graduation never races one (Stage 5)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! }, new Date(NOW - 3 * HOUR).toISOString());
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  const { trainedAdapter, firstLineDue } = await import('../engine/school/lora.js');
  assert.equal(trainedAdapter()?.id, LORA);
  assert.equal(trainedAdapter(LORA_2)?.id, LORA_2, 'by its own id it is offered, for its screen and race');
  assert.equal(firstLineDue(), LORA);
});

// ---------------------------------------------------------------- Dec 7: an adapter on any base races its own base

const LORA_B = 'lora-0000000c';
const REPO_B = 'mlx-community/Qwen2.5-Coder-14B-Instruct-4bit';

/** Base `id` whole on disk, as `downloadBaseOf` leaves it: its config and its manifest. */
function otherBase(id: 'b' | 'c' | 'd'): string {
  const dir = join(paths().school, 'lora', 'bases', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), '{"model_type":"qwen2"}\n');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, repo: REPO_B, files: [] }));
  return dir;
}

/** Moves a LoRA's record onto base `baseId`, as trainLora writes a record of another base. */
function onBaseB(id: string, baseId: 'b' | 'c' | 'd' = 'b'): void {
  const file = join(paths().school, 'ctl', 'lora', `${id}.json`);
  const run = JSON.parse(readFileSync(file, 'utf8')) as LoraRun;
  writeFileSync(file, JSON.stringify({ ...run, baseId, base: REPO_B }, null, 2));
}

/** A finished race on a LoRA's record: it is not due again. */
function raced(id: string): void {
  const file = join(paths().school, 'ctl', 'lora', `${id}.json`);
  const run = JSON.parse(readFileSync(file, 'utf8')) as LoraRun;
  const ev = { at: new Date(NOW - HOUR).toISOString(), status: 'failed', reason: 'it did not beat its base', train: 'train-eval-x', arenas: [], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null };
  writeFileSync(file, JSON.stringify({ ...run, evaluations: [ev] }, null, 2));
}

let prepared = 0;
function heavyDeps(freeGB: number): Promise<void> {
  prepared = 0;
  return import('../engine/school/rotation.js').then(({ setHeavyDeps }) =>
    setHeavyDeps({ localLive: () => 0, loaded: async () => [], unload: async () => {}, freeMemoryGB: async () => freeGB, stopGraduates: async () => void prepared++ }),
  );
}

async function noHeavyDeps(): Promise<void> {
  (await import('../engine/school/rotation.js')).setHeavyDeps(null);
}

/** console.error's lines while `fn` runs. */
async function errorsOf<T>(fn: () => Promise<T>): Promise<{ out: T; said: string[] }> {
  const said: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(' '));
  try {
    return { out: await fn(), said };
  } finally {
    console.error = was;
  }
}

test("an adapter trained on base B races B alone, after the heavy base's preparation, and graduates as grad-qwen25c14-1 (Dec 7)", async () => {
  const a = await fakeArena('arena-a');
  otherBase('b');
  trainedLora(LORA_B, { 'arena-a': a.sealedHash! });
  onBaseB(LORA_B);
  await heavyDeps(64);
  try {
    const { trainedAdapter, firstLineDue } = await import('../engine/school/lora.js');
    assert.equal(trainedAdapter(LORA_B)?.id, LORA_B, 'by its id, an adapter of any base is offered');
    assert.equal(firstLineDue(), LORA_B);
    right = (model) => model === `mlx:${LORA_B}`;
    const g = await graduateDue(NOW);
    assert.ok(g, JSON.stringify(runOf(LORA_B).evaluations));
    assert.equal(g.id, 'grad-qwen25c14-1');
    assert.equal(g.base, REPO_B);
    assert.deepEqual([...new Set(calls.map((c) => c.model))].sort(), ['mlx:base-b', `mlx:${LORA_B}`]);
    assert.ok(!calls.some((c) => c.model === MLX_BASE), "A's base never stands in for B's");
    assert.equal(prepared, 1, "a heavy base's race makes room first, as its train does");
    assert.equal(arenaInfo('arena-a')!.sealedUses, 1);
  } finally {
    await noHeavyDeps();
  }
});

test('a heavy base that cannot have its memory is not raced: a logged refusal, nothing spent (Dec 7)', async () => {
  const a = await fakeArena('arena-a');
  otherBase('b');
  trainedLora(LORA_B, { 'arena-a': a.sealedHash! });
  onBaseB(LORA_B);
  await heavyDeps(6);
  try {
    await assert.rejects(evaluateAdapter(LORA_B, NOW), /only 6 GB of memory free/);
    const { out, said } = await errorsOf(() => graduateDue(NOW));
    assert.equal(out, null);
    assert.ok(said.some((s) => s.includes(`${LORA_B} was not scored`) && /memory free/.test(s)), said.join('\n'));
    assert.equal(calls.length, 0);
    assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
    assert.deepEqual(runOf(LORA_B).evaluations, []);
  } finally {
    await noHeavyDeps();
  }
});

test("an adapter whose base is not on disk is not offered, and base A's race needs no heavy preparation (Dec 7)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA_B, { 'arena-a': a.sealedHash! });
  onBaseB(LORA_B);
  const { firstLineDue } = await import('../engine/school/lora.js');
  assert.equal(firstLineDue(), null, "B's folder is not there");
  await heavyDeps(1);
  try {
    trainedLora(LORA, { 'arena-a': a.sealedHash! }, new Date(NOW - 5 * HOUR).toISOString());
    right = (model) => model === ADAPTER;
    const g = await graduateDue(NOW);
    assert.equal(g?.id, 'grad-qwen25c7-1');
    assert.equal(prepared, 0);
    assert.deepEqual([...new Set(calls.map((c) => c.model))].sort(), [ADAPTER, MLX_BASE].sort());
  } finally {
    await noHeavyDeps();
  }
});

test("every base's newest adapter is due, the newest by train end races first, and a night races one (Dec 7)", async () => {
  const a = await fakeArena('arena-a');
  otherBase('b');
  await heavyDeps(64);
  try {
    const { firstLineDue } = await import('../engine/school/lora.js');
    // A's adapter already raced to the end: B's, older, is still due and is not hidden by it
    trainedLora(LORA_B, { 'arena-a': a.sealedHash! }, new Date(NOW - 6 * HOUR).toISOString());
    onBaseB(LORA_B);
    trainedLora(LORA, { 'arena-a': a.sealedHash! }, new Date(NOW - 2 * HOUR).toISOString());
    raced(LORA);
    assert.equal(firstLineDue(), LORA_B);

    // both due: A's ended later, so A's races tonight, and only it
    trainedLora(LORA_2, { 'arena-a': a.sealedHash! }, new Date(NOW - 1 * HOUR).toISOString());
    assert.equal(firstLineDue(), LORA_2);
    right = () => false;
    assert.equal(await graduateDue(NOW), null);
    assert.equal(runOf(LORA_2).evaluations!.length, 1);
    assert.deepEqual(runOf(LORA_B).evaluations, [], 'one sealed race a night');
    assert.equal((await sealedVoyages()).length, 1);
    // the next night B's is the one due
    assert.equal(firstLineDue(), LORA_B);
  } finally {
    await noHeavyDeps();
  }
});

test("a newest adapter refused tonight never starves an older one of another base: the refusal is logged and the next due is raced, one race a night (Dec 7)", async () => {
  const a = await fakeArena('arena-a');
  otherBase('b');
  // B's is the newest, but its heavy base cannot have its memory tonight
  trainedLora(LORA, { 'arena-a': a.sealedHash! }, new Date(NOW - 6 * HOUR).toISOString());
  trainedLora(LORA_B, { 'arena-a': a.sealedHash! }, new Date(NOW - 1 * HOUR).toISOString());
  onBaseB(LORA_B);
  await heavyDeps(6);
  try {
    const { firstLineDue } = await import('../engine/school/lora.js');
    assert.equal(firstLineDue(), LORA_B);
    right = (model) => model === ADAPTER;
    const { out, said } = await errorsOf(() => graduateDue(NOW));
    assert.equal(out?.id, 'grad-qwen25c7-1');
    assert.ok(said.some((s) => s.includes(`${LORA_B} was not scored`) && /memory free/.test(s)), said.join('\n'));
    assert.deepEqual(runOf(LORA_B).evaluations, []);
    assert.equal((await sealedVoyages()).length, 1, 'one sealed race a night');
  } finally {
    await noHeavyDeps();
  }
});

test('a night with no adapter due says so in one line (Dec 7)', async () => {
  const { out, said } = await errorsOf(() => graduateDue(NOW));
  assert.equal(out, null);
  assert.equal(said.filter((s) => /no adapter is due a race/.test(s)).length, 1, said.join('\n'));
});

test("the screen races child and parent on the planted race and breeding tasks only, pairs them, and reuses the parent's runs (Stage 5)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  const { beagleScreen } = await import('../engine/school/breeding.js');
  // the child gets the race tasks right, the parent only r1; neither the breeding ones
  right = (model, q) => (model === `mlx:${LORA_2}` ? q.startsWith('r') : q === 'r1');
  const r = await beagleScreen(runOf(LORA_2), runOf(LORA), NOW);
  assert.equal(r.status, 'done', r.reason ?? '');
  assert.equal(r.tasks, 7, 'three race and four breeding tasks');
  assert.deepEqual({ diff: r.diff, lo: r.lo, hi: r.hi }, pairedCi([1, 1, 1, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0], 1));
  assert.ok(!calls.some((c) => (SEALED as readonly string[]).includes(c.q)), 'no sealed task is ever shown to a screen');
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0, 'a screen spends no sealed use');
  const parentCalls = calls.filter((c) => c.model === `mlx:${LORA}`).length;

  // a second child of the same parent: the parent's runs stand, only the child races
  const LORA_3 = 'lora-0000000c';
  bredLora(LORA_3, LORA, { 'arena-a': a.sealedHash! });
  const r2 = await beagleScreen(runOf(LORA_3), runOf(LORA), NOW + 1000);
  assert.equal(r2.status, 'done');
  assert.equal(calls.filter((c) => c.model === `mlx:${LORA}`).length, parentCalls, "the parent's screen runs are reused");
  assert.equal(liveTrains().length, 0);
});

test("a parent's screen runs from before tasks showed the repo layout are not reused, so a child is never paired against runs shown other words (Dec 8)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  const { beagleScreen } = await import('../engine/school/breeding.js');
  const { createHash } = await import('node:crypto');
  right = () => false;
  assert.equal((await beagleScreen(runOf(LORA_2), runOf(LORA), NOW)).status, 'done');
  // the screen's voyage as a build before Dec 8 kept it: keyed by its tasks alone
  const file = join(paths().school, 'ctl', 'screens.json');
  const voyage = Object.values(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>)[0];
  const ids = ['r1', 'r2', 'r3', 'b1', 'b2', 'b3', 'b4'].map((q) => `arena-a:${q}`);
  writeFileSync(file, JSON.stringify({ [`arena-a:${createHash('sha256').update(ids.join('\n')).digest('hex').slice(0, 12)}`]: voyage }));
  const parentCalls = calls.filter((c) => c.model === `mlx:${LORA}`).length;
  const LORA_3 = 'lora-0000000c';
  bredLora(LORA_3, LORA, { 'arena-a': a.sealedHash! });
  assert.equal((await beagleScreen(runOf(LORA_3), runOf(LORA), NOW + 1000)).status, 'done');
  assert.ok(calls.filter((c) => c.model === `mlx:${LORA}`).length > parentCalls, 'the parent races the tasks again as they are shown now');
});

// ---------------------------------------------------------------- a race that hangs (Dec 5)

/** Every call refused as a limit, and Beagle told to wait ten minutes before it tries again: the Dec 4 hang. */
async function hangOnLimits(): Promise<void> {
  const b = await loadBeagle();
  process.env.BEAGLE_BACKOFF_MS = '600000';
  before = async () => {
    throw new b.models.LimitError('the city held this call');
  };
}

test('a sealed race that makes no progress is stopped by the engine with a plain reason, and the stop never counts against the adapter (Dec 5)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  await hangOnLimits();
  setRaceStall(300);
  try {
    const t0 = Date.now();
    const ev = await evaluateAdapter(LORA, NOW);
    assert.ok(Date.now() - t0 < 10_000, 'it fails fast');
    assert.equal(ev.status, 'stopped');
    assert.equal(ev.cause, 'engine');
    assert.match(ev.reason ?? '', /^The race made no progress for 0\.3 seconds\./);
    assert.match(ev.reason ?? '', /does not count against the adapter/);
    assert.equal(liveTrains().length, 0);
    // two more nights hang the same way: the engine's own stops never hold it
    for (const n of [1, 2]) assert.equal(await graduateDue(NOW + n), null);
    const evs = runOf(LORA).evaluations!;
    assert.equal(evs.length, 3);
    assert.ok(evs.every((e) => e.status === 'stopped' && e.cause === 'engine'));
    assert.equal(runOf(LORA).evaluationHeld ?? null, null, 'not held: the hang was the engine, not the adapter');
    // the machine answers again: it is raced, and graduates
    before = async () => {};
    process.env.BEAGLE_BACKOFF_MS = '0';
    const g = await graduateDue(NOW + 3);
    assert.equal(g?.model, 'mlx:grad-qwen25c7-1');
  } finally {
    setRaceStall(null);
  }
});

test('a slow race that keeps answering is never stopped as a hang (Dec 5)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model) => model === ADAPTER;
  // each call takes a third of the watch, the race as a whole twice it
  before = () => new Promise((r) => setTimeout(r, 100));
  setRaceStall(300);
  try {
    const ev = await evaluateAdapter(LORA, NOW);
    assert.equal(ev.status, 'passed', ev.reason ?? '');
    assert.equal(ev.cause, undefined);
  } finally {
    setRaceStall(null);
  }
});

test('a sealed race emits race.task per run scored, with its genome, score and the runs done of all, never into the ledger (Dec 5)', async () => {
  const a = await fakeArena('arena-a');
  const b2 = await fakeArena('arena-b');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-b': b2.sealedHash! });
  right = (model) => model === ADAPTER;
  const seen: Event[] = [];
  const off = subscribe((e) => {
    if (e.type === 'race.task') seen.push(e);
  });
  try {
    const ev = await evaluateAdapter(LORA, NOW);
    assert.equal(ev.status, 'passed', ev.reason ?? '');
  } finally {
    off();
  }
  type T = { lora: { id: string }; train: { id: string; kind: string }; arena: string; genome: string; task: string; score: number; tasks: { done: number; of: number } };
  const ds = seen.map((e) => e.data as T);
  assert.equal(ds.length, 12, 'three sealed tasks, two genomes, two arenas');
  assert.deepEqual(ds.map((d) => d.tasks.done), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'the ring advances one run at a time');
  assert.ok(ds.every((d) => d.tasks.of === 12 && d.lora.id === LORA && d.train.kind === 'eval'));
  assert.deepEqual([...new Set(ds.map((d) => d.arena))], ['arena-a', 'arena-b']);
  for (const d of ds) assert.equal(d.score, d.genome === LORA ? 1 : 0, `${d.genome} on ${d.task}`);
  assert.deepEqual([...new Set(ds.map((d) => d.genome))].sort(), ['base', LORA].sort());
  assert.equal(query({}).filter((e) => (e.kind as string) === 'race.task').length, 0);
});

test('a screen that makes no progress stops with the same plain reason, and a screen that runs emits race.task per run (Dec 5)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  const { beagleScreen } = await import('../engine/school/breeding.js');
  await hangOnLimits();
  setRaceStall(300);
  try {
    const r = await beagleScreen(runOf(LORA_2), runOf(LORA), NOW);
    assert.equal(r.status, 'stopped');
    assert.match(r.reason ?? '', /^The race made no progress for 0\.3 seconds/);
    assert.equal(liveTrains().length, 0);
  } finally {
    setRaceStall(null);
  }
  before = async () => {};
  process.env.BEAGLE_BACKOFF_MS = '0';
  right = (model, q) => model === `mlx:${LORA_2}` && q.startsWith('r');
  const seen: Event[] = [];
  const off = subscribe((e) => {
    if (e.type === 'race.task') seen.push(e);
  });
  try {
    const r = await beagleScreen(runOf(LORA_2), runOf(LORA), NOW + 1000);
    assert.equal(r.status, 'done', r.reason ?? '');
  } finally {
    off();
  }
  const ds = seen.map((e) => e.data as { genome: string; tasks: { done: number; of: number } });
  assert.equal(ds.length, 14, 'seven tasks, two genomes');
  assert.equal(ds.at(-1)!.tasks.done, 14);
  assert.ok(ds.every((d) => d.tasks.of === 14));
});

// ---------------------------------------------------------------- a 0 against 0 race is inconclusive (Dec 8)

test('a race where neither the adapter nor its base solves any sealed task is inconclusive, not lost, and is not run again on the same arena (Dec 8)', async () => {
  // lora-169dbe1d: 0.00 against 0.00 over 12 sealed tasks, recorded as "did not beat its base"
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = () => false;
  const { firstLineDue } = await import('../engine/school/lora.js');
  assert.equal(firstLineDue(), LORA);

  assert.equal(await graduate(LORA, NOW), null);
  const ev = runOf(LORA).evaluations!.at(-1)!;
  assert.equal(ev.status, 'inconclusive');
  assert.match(ev.reason ?? '', /^Neither the adapter nor its base solved any sealed task; the exam could not tell them apart/);
  assert.doesNotMatch(ev.reason ?? '', /did not beat/);
  assert.deepEqual(ev.vsBase, { diff: 0, lo: 0, hi: 0 });
  assert.equal(ev.arenas[0].tasks, 3);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1, 'the race spent its use');

  // it may race again, but never on the arena that could not tell them apart: nothing is due, nothing more is spent
  assert.equal(firstLineDue(), null);
  assert.equal(await graduateDue(NOW + 24 * HOUR), null);
  await assert.rejects(evaluateAdapter(LORA, NOW + 25 * HOUR), /could not tell them apart/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1);
  assert.equal((await sealedVoyages()).length, 1);
  assert.deepEqual(schoolDiffs(), []);
});

test('an inconclusive adapter is due again once an arena it may be scored on and has not raced stands, and races that arena alone (Dec 8)', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c', { status: 'paused' });
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  right = () => false;
  const { firstLineDue } = await import('../engine/school/lora.js');
  assert.equal((await evaluateAdapter(LORA, NOW)).status, 'inconclusive');
  assert.equal(firstLineDue(), null);
  // arena-c, held out of its data, stands ready now
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify({ ...arenaInfo('arena-c')!, status: 'ready' }), 'arena-c');
  assert.equal(firstLineDue(), LORA);
  right = (model) => model === ADAPTER;
  const g = await graduate(LORA, NOW + 24 * HOUR);
  assert.ok(g);
  assert.deepEqual(g.arenas, ['arena-c']);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1, 'the arena that could not tell them apart is not raced again');
  assert.equal(arenaInfo('arena-c')!.sealedUses, 1);
});

/** Sets a LoRA record's best validation loss, as a train before the Dec 8 guard left it (status trained). */
function bestOf(id: string, valLoss: number): void {
  const file = join(paths().school, 'ctl', 'lora', `${id}.json`);
  const run = JSON.parse(readFileSync(file, 'utf8')) as LoraRun;
  run.best = { step: 450, valLoss };
  writeFileSync(file, JSON.stringify(run, null, 2));
}

test('a LoRA recorded trained before the guard with its best validation loss over the bound is never due, served or raced, and nothing is spent (Dec 8)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bestOf(LORA, 6.769);
  const { firstLineDue, trainedAdapter } = await import('../engine/school/lora.js');
  assert.equal(firstLineDue(), null);
  assert.equal(trainedAdapter(LORA), null, 'never offered to be served or raced');
  await assert.rejects(evaluateAdapter(LORA, NOW), /its best validation loss was 6\.77 at step 450, over the bound of 3\.00/);
  const { said } = await errorsOf(() => graduateDue(NOW));
  assert.ok(said.some((s) => /no adapter is due a race/.test(s)), said.join('\n'));
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  assert.equal((await sealedVoyages()).length, 0);
  assert.equal(runOf(LORA).status, 'trained', 'its record on disk is left as it is');
});

test("lora-10b91996's case: a bred child recorded trained at over twice its parent's best is not raced against its parent (Dec 8)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  bestOf(LORA, 0.667);
  bredLora(LORA_2, LORA, { 'arena-a': a.sealedHash! });
  bestOf(LORA_2, 1.5);
  await assert.rejects(evaluateAdapter(LORA_2, NOW, { against: LORA }), /over the bound of 1\.33 \(twice its parent's best, 0\.67\)/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  // the parent, under its bound, is raced as before
  right = (model) => model === ADAPTER;
  assert.equal((await evaluateAdapter(LORA, NOW)).status, 'passed');
});

test('a race where only some tasks are solved is scored as before, even when the interval spans zero (Dec 8)', async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  right = (model, q) => model !== ADAPTER && q === 's1';
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'failed');
  assert.match(ev.reason ?? '', /did not beat its base/);
});

// ---------------------------------------------------------------- Dec 12: one night's eval leaves room for the rest

const slowCalls = (ms: number) => {
  before = async () => {
    await new Promise((r) => setTimeout(r, ms));
  };
};

test('an adapter significantly behind its base after an arena is failed at once over what it raced, and no further sealed use is spent on it (Dec 12)', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  // the base solves every sealed task and the adapter none: the paired interval sits wholly below zero
  right = (model) => model !== ADAPTER;
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'failed');
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a']);
  assert.ok(ev.vsBase && ev.vsBase.hi < 0, JSON.stringify(ev.vsBase));
  assert.equal(arenaInfo('arena-c')!.sealedUses, 0, 'arena-c is never raced');
  assert.match(ev.cut ?? '', /significantly behind its base after arena-a/);
  assert.match(ev.reason ?? '', /did not beat its base/);
  assert.ok(raceSettled(runOf(LORA)), 'a significant loss settles it');
  assert.equal(await graduateDue(NOW + 24 * HOUR), null);
  assert.equal(arenaInfo('arena-c')!.sealedUses, 0);
  assert.deepEqual(schoolDiffs(), []);
});

test('a deficit that is not significant never ends the race: the next arena is raced and the adapter is judged over both (Dec 12)', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  // Dec 12's shape: the base solves one task an arena, the adapter none
  right = (model, q) => model !== ADAPTER && q === 's1';
  const ev = await evaluateAdapter(LORA, NOW);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a', 'arena-c']);
  assert.equal(ev.cut, undefined);
  assert.equal(ev.status, 'failed');
  assert.equal(ev.sealed?.n, 6, 'judged over both arenas');
});

test('an adapter level with or ahead of its base races every arena it may be scored on, as before (Dec 12)', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  right = (model, q) => model === ADAPTER || q === 's1';
  const ev = await evaluateAdapter(LORA, NOW);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a', 'arena-c']);
  assert.equal(ev.cut, undefined);
  assert.equal(ev.status, 'passed');
});

test("a race the night's time cuts with arenas left is never passed or failed: it is partial, races the rest on a later night, and is judged then over every arena raced (Dec 12)", async () => {
  assert.equal(EVAL_BUDGET_MS, 90 * 60_000);
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  right = (model) => model === ADAPTER;
  // each call 60 ms: arena-a takes over a third of a second, and another as long would end past the budget
  slowCalls(60);
  setEvalBudget(600);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'partial', 'winning so far is no pass while an arena is unraced');
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a']);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1, 'the arena raced spends its use');
  assert.equal(arenaInfo('arena-c')!.sealedUses, 0);
  assert.match(ev.cut ?? '', /time for sealed races/);
  assert.match(ev.reason ?? '', /arena-c was not raced/);
  assert.equal(raceSettled(runOf(LORA)), false, 'a partial race settles nothing');
  assert.equal(graduates().length, 0);

  // the next night races arena-c alone and judges over both
  before = async () => {};
  setEvalBudget(null);
  const g = await graduate(LORA, NOW + 24 * HOUR);
  const last = runOf(LORA).evaluations!.at(-1)!;
  assert.deepEqual(last.arenas.map((x) => x.id), ['arena-c']);
  assert.equal(last.status, 'passed');
  assert.equal(last.sealed?.n, 6, 'judged over arena-a and arena-c');
  assert.ok(g, 'it graduates on both');
  assert.deepEqual(g.arenas, ['arena-a', 'arena-c']);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1, 'arena-a is not raced again');
  assert.deepEqual(schoolDiffs(), []);
});

test('a partial race where neither side solves anything is judged inconclusive once every arena is raced (Dec 12)', async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  slowCalls(60);
  setEvalBudget(600);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'partial');
  before = async () => {};
  setEvalBudget(null);
  const again = await evaluateAdapter(LORA, NOW + 24 * HOUR);
  assert.deepEqual(again.arenas.map((x) => x.id), ['arena-c']);
  assert.equal(again.status, 'inconclusive');
  assert.ok(raceSettled(runOf(LORA)), 'no arena left to race');
});

test("the next arena's time is read from its own last race when there is one, else the longest raced tonight (Dec 12)", async () => {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  // another adapter of the same base raced arena-c before, for 40 minutes
  trainedLora(LORA_2, { 'arena-c': c.sealedHash! });
  const runs = join(paths().school, 'ctl', 'lora');
  const other = JSON.parse(readFileSync(join(runs, `${LORA_2}.json`), 'utf8')) as LoraRun;
  other.evaluations = [{ at: new Date(NOW - 48 * HOUR).toISOString(), status: 'failed', reason: 'x', train: 'train-eval-old', arenas: [{ id: 'arena-c', hash: c.sealedHash, uses: 1, tasks: 3, ms: 40 * 60_000 }], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null }];
  writeFileSync(join(runs, `${LORA_2}.json`), JSON.stringify(other));
  right = (model) => model === ADAPTER;
  // arena-a is quick tonight, and 30 minutes are left of the budget: arena-c's own 40 does not fit
  setEvalBudget(30 * 60_000);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a']);
  assert.equal(ev.status, 'partial');
  assert.match(ev.cut ?? '', /arena-c took 40 minutes when it was last raced/);
});

test("the night's time for sealed races ends 140 minutes before the window does, for the lessons and a D train; with none left no race starts (Dec 12)", async () => {
  assert.equal(EVAL_RESERVE_MS, 140 * 60_000);
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  right = (model) => model === ADAPTER;
  // 04:00 with the window ending at 06:00: 120 minutes left, under the reserve
  setEvalWindowEnd((now) => now + 120 * 60_000);
  await assert.rejects(evaluateAdapter(LORA, NOW), (e: Error) => {
    assert.match(e.message, /120 minutes are left of the window, and 140 are kept for the lessons and a LoRA train/);
    return true;
  });
  assert.equal(calls.length, 0);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  assert.equal(liveTrains().length, 0);

  // 145 minutes left: five for sealed races, so the first arena races and the second waits
  setEvalWindowEnd((now) => now + 145 * 60_000);
  slowCalls(5);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.ok(ev.arenas.length >= 1);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 1);
});

// ---------------------------------------------------------------- Dec 12: the re-review

/** A partial race of LORA on arena-a (the night's time cut it before arena-c). */
async function partialOnA(): Promise<{ a: ArenaInfo; c: ArenaInfo }> {
  const a = await fakeArena('arena-a');
  const c = await fakeArena('arena-c');
  trainedLora(LORA, { 'arena-a': a.sealedHash!, 'arena-c': c.sealedHash! });
  right = (model) => model === ADAPTER;
  slowCalls(60);
  setEvalBudget(600);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'partial');
  before = async () => {};
  setEvalBudget(null);
  return { a, c };
}

test("a night whose window cannot hold the first arena's own last race is refused before anything is spent (Dec 12)", async () => {
  const a = await fakeArena('arena-a');
  trainedLora(LORA, { 'arena-a': a.sealedHash! });
  // another adapter of the same base raced arena-a for 40 minutes; 30 are left after the reserve
  trainedLora(LORA_2, { 'arena-a': a.sealedHash! });
  const runs = join(paths().school, 'ctl', 'lora');
  const other = JSON.parse(readFileSync(join(runs, `${LORA_2}.json`), 'utf8')) as LoraRun;
  other.evaluations = [{ at: new Date(NOW - 48 * HOUR).toISOString(), status: 'failed', reason: 'x', train: 'train-eval-old', arenas: [{ id: 'arena-a', hash: a.sealedHash, uses: 1, tasks: 3, ms: 40 * 60_000 }], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null }];
  writeFileSync(join(runs, `${LORA_2}.json`), JSON.stringify(other));
  setEvalWindowEnd((now) => now + EVAL_RESERVE_MS + 30 * 60_000);
  await assert.rejects(evaluateAdapter(LORA, NOW), /arena-a took 40 minutes when it was last raced, and 30 are left for sealed races tonight/);
  assert.equal(calls.length, 0);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  // with 50 left it races
  setEvalWindowEnd((now) => now + EVAL_RESERVE_MS + 50 * 60_000);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a']);
});

test("a partial race's scores on an arena rebuilt since are dropped: it is judged on arenas whose sealed tasks still stand (Dec 12)", async () => {
  await partialOnA();
  // arena-a is rebuilt: its sealed tasks are new, and the scores on the old ones are not this split's
  await fakeArena('arena-a', { tag: 'rebuilt' });
  const ev = await evaluateAdapter(LORA, NOW + 24 * HOUR);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-c']);
  assert.equal(ev.sealed?.n, 3, 'arena-a\'s old scores are not pooled');
  assert.equal(ev.judgedOn, undefined);
});

test("a partial race whose arenas left are not held in Beagle's store is judged over what it raced, never refused night after night (Dec 12)", async () => {
  await partialOnA();
  // arena-c's split in Beagle's store no longer matches the one its data held out
  const b = await loadBeagle();
  b.store.putTasks(b.arenas.dataOf('arena-c'), [{ id: 'arena-c:s9', input: { q: 's9', tag: 'moved' }, truth: { fix: 'right' }, split: 'sealed' }]);
  assert.notEqual(b.race.sealedHash('arena-c'), arenaInfo('arena-c')!.sealedHash);
  const ev = await evaluateAdapter(LORA, NOW + 24 * HOUR);
  assert.deepEqual(ev.arenas, []);
  assert.deepEqual(ev.judgedOn, ['arena-a']);
  assert.equal(ev.status, 'passed');
  assert.equal(ev.sealed?.n, 3);
  assert.equal(arenaInfo('arena-c')!.sealedUses, 0);
});

test('a race judged with nothing left to race shows the tasks it was judged on, on the school screen and in its graduate (Dec 12)', async () => {
  await partialOnA();
  // arena-c is spent by other races: nothing is left to race, so it is judged over arena-a
  const c = arenaInfo('arena-c')!;
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify({ ...c, sealedUses: SEALED_USES, status: 'spent' }), 'arena-c');
  const g = await graduate(LORA, NOW + 24 * HOUR);
  const ev = runOf(LORA).evaluations!.at(-1)!;
  assert.deepEqual(ev.arenas, []);
  assert.equal(ev.status, 'passed');
  assert.ok(g);
  assert.deepEqual(g.arenas, ['arena-a']);
  assert.equal(g.sealed.n, 3);
  const shown = latestLora()!.evaluation!;
  assert.equal(shown.tasks, 3, 'the screen counts the tasks it was judged on');
});

// ---------------------------------------------------------------- the easy tier (Dec 18)

test('with an easy arena held out of its data, the adapter is raced and judged on the easy tier alone; the hard tier is left untouched (Dec 18)', async () => {
  const hard = await fakeArena('arena-a');
  const easy = await fakeArena('easy-a', { tier: 'easy' });
  trainedLora(LORA, { 'arena-a': hard.sealedHash!, 'easy-a': easy.sealedHash! });
  right = () => false;
  const ev = await evaluateAdapter(LORA, NOW);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['easy-a'], 'only the easy arena is raced');
  assert.equal(ev.tier, 'easy');
  assert.equal(ev.status, 'inconclusive');
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0, 'the hard tier spends no use');
  assert.equal(arenaInfo('easy-a')!.sealedUses, 1);
  // told apart nowhere on the easy tier, it is not raced on the hard one: it waits for an easy arena it has not raced
  await assert.rejects(evaluateAdapter(LORA, NOW + HOUR), /could not tell them apart/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  assert.equal(raceSettled(runOf(LORA)), true);
  assert.deepEqual(schoolDiffs(), []);
});

test('an easy-tier win graduates; an adapter with no easy arena held out races the hard tier as before (Dec 18)', async () => {
  const hard = await fakeArena('arena-a');
  const easy = await fakeArena('easy-a', { tier: 'easy' });
  trainedLora(LORA, { 'arena-a': hard.sealedHash!, 'easy-a': easy.sealedHash! });
  right = (model) => model === ADAPTER;
  const g = await graduate(LORA, NOW);
  assert.ok(g);
  assert.deepEqual(g.arenas, ['easy-a']);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
  // trained before the easy arena was built: its data held out the hard tier alone
  trainedLora(LORA_2, { 'arena-a': hard.sealedHash! });
  right = () => false;
  const ev = await evaluateAdapter(LORA_2, NOW + HOUR);
  assert.deepEqual(ev.arenas.map((x) => x.id), ['arena-a']);
  assert.equal(ev.tier, 'hard');
});

test("a run's tier is fixed by the data it was built without: an easy arena it held out that changed is refused, never raced on the hard tier (Dec 18)", async () => {
  const hard = await fakeArena('arena-a');
  const easy = await fakeArena('easy-a', { tier: 'easy' });
  trainedLora(LORA, { 'arena-a': hard.sealedHash!, 'easy-a': easy.sealedHash! });
  // the easy arena's sealed split changes after the data was built
  await fakeArena('easy-a', { tier: 'easy', tag: 'rebuilt' });
  right = (model) => model === ADAPTER;
  await assert.rejects(evaluateAdapter(LORA, NOW), /easy exam tier/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0, 'the hard tier is never raced in its place');
  // its row gone altogether: the id still says it was easy
  openDb().prepare('DELETE FROM arenas WHERE id = ?').run('easy-a');
  await assert.rejects(evaluateAdapter(LORA, NOW), /easy exam tier/);
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
});

test('a partial easy race whose easy arenas left changed is judged on the easy tier, its record saying easy (Dec 18)', async () => {
  const hard = await fakeArena('arena-a');
  const e1 = await fakeArena('easy-a', { tier: 'easy' });
  const e2 = await fakeArena('easy-b', { tier: 'easy' });
  trainedLora(LORA, { 'arena-a': hard.sealedHash!, 'easy-a': e1.sealedHash!, 'easy-b': e2.sealedHash! });
  right = (model) => model === ADAPTER;
  slowCalls(60);
  setEvalBudget(600);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'partial');
  assert.deepEqual(ev.arenas.map((x) => x.id), ['easy-a']);
  await fakeArena('easy-b', { tier: 'easy', tag: 'rebuilt' });
  before = async () => {};
  setEvalBudget(null);
  const last = await evaluateAdapter(LORA, NOW + 24 * HOUR);
  assert.deepEqual(last.arenas, []);
  assert.deepEqual(last.judgedOn, ['easy-a']);
  assert.equal(last.tier, 'easy');
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0);
});

test('a partial race on the easy tier is judged on the easy tier, never finished on the hard one (Dec 18)', async () => {
  const hard = await fakeArena('arena-a');
  const e1 = await fakeArena('easy-a', { tier: 'easy' });
  const e2 = await fakeArena('easy-b', { tier: 'easy' });
  trainedLora(LORA, { 'arena-a': hard.sealedHash!, 'easy-a': e1.sealedHash!, 'easy-b': e2.sealedHash! });
  right = (model) => model === ADAPTER;
  slowCalls(60);
  setEvalBudget(600);
  const ev = await evaluateAdapter(LORA, NOW);
  assert.equal(ev.status, 'partial');
  assert.deepEqual(ev.arenas.map((x) => x.id), ['easy-a']);
  // easy-b is spent before the next night: nothing easy is left to race, so it is judged over easy-a alone
  const spent = arenaInfo('easy-b')!;
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify({ ...spent, status: 'spent', sealedUses: SEALED_USES }), spent.id);
  before = async () => {};
  setEvalBudget(null);
  const last = await evaluateAdapter(LORA, NOW + 24 * HOUR);
  assert.deepEqual(last.arenas, [], 'nothing raced tonight');
  assert.deepEqual(last.judgedOn, ['easy-a']);
  assert.equal(last.status, 'passed');
  assert.equal(arenaInfo('arena-a')!.sealedUses, 0, 'the hard tier is never raced to finish an easy verdict');
});
