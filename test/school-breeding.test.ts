/**
 * Breeding (the breeding spec's Stage 5): mutation within its bounds, the night's plan within the
 * window, the family tree kept true to the LoRA runs, pruning, the nightly step with its plan written
 * before it runs, and the report the morning Brief reads. The operators and the screen are fakes
 * here (no trainer, no Beagle): school-lora-train and school-graduate test the real ones.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData, briefItems } from '../engine/brief.js';
import { paths } from '../engine/home.js';
import { query } from '../engine/ledger.js';
import { verifyReplay } from '../engine/market/replay.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import {
  adoptRuns,
  breedNight,
  crossBirth,
  fitness,
  genesOf,
  isLiving,
  lineFrozen,
  mutantBirth,
  mutate,
  planNight,
  prune,
  raceNight,
  reportDue,
  reportNight,
  setBreedDeps,
  spreadTasks,
  warmStarts,
  windowEnd,
  type Genes,
  type ScreenResult,
} from '../engine/school/breeding.js';
import { breed, genomeIdOf, getGenome, listGenomes, updateGenome } from '../engine/school/genomes.js';
import { loraBaseDir, loraRuns, type LoraRun, type LoraTrainResult } from '../engine/school/lora.js';
import { startSchool } from '../engine/school/tick.js';
import { BREED } from '../shared/school-rules.js';
import type { GenomeV2 } from '../shared/types.js';
import { setUp, tearDown } from './guild-fixtures.js';

/** 03:00 local on 6 December 2026: the night of Dec 5 to 6, which only trains B's generation 0. */
const TONIGHT = new Date(2026, 11, 6, 3, 0).getTime();
/** 01:30 local on 7 December 2026: the first night that breeds (night 2026-12-06). */
const FIRST = new Date(2026, 11, 7, 1, 30).getTime();
const MIN = 60_000;
/** 02:40 the same night: 190 minutes left, so a mutant's train and a screen raced by both do not fit together. */
const LATE = new Date(2026, 11, 7, 2, 40).getTime();

function runsDir(): string {
  return join(paths().school, 'ctl', 'lora');
}

/** A LoRA run's record as lora.ts leaves one, trained unless said otherwise. */
function putRun(id: string, o: Partial<LoraRun> = {}): LoraRun {
  mkdirSync(runsDir(), { recursive: true });
  const run: LoraRun = {
    id,
    base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
    status: 'trained',
    reason: null,
    iters: 300,
    saved: 300,
    examples: 110,
    createdAt: new Date(FIRST - 48 * 60 * MIN).toISOString(),
    endedAt: null,
    trains: [],
    resumes: [],
    pauses: [],
    good: 300,
    torn: [],
    optimizerReset: false,
    sealedArenas: { arena: 'h' },
    evaluations: [],
    dataHash: 'd'.repeat(64),
    ...o,
  };
  writeFileSync(join(runsDir(), `${id}.json`), JSON.stringify(run));
  return run;
}

/** The generation-0 genome adoption makes of a first-line run. */
function root(loraId: string): GenomeV2 {
  putRun(loraId);
  adoptRuns(FIRST);
  return listGenomes().find((g) => g.adapter?.loraId === loraId)!;
}

/** A screened child of `parent`, trained on `loraId`, passed or not. */
function child(parent: GenomeV2, loraId: string, diff: number, passed = diff > 0, seed = 1): GenomeV2 {
  putRun(loraId, { bred: { genome: 'x', how: 'mutate', parents: [parent.adapter!.loraId!] } });
  const m = mutate(genesOf(parent), seed);
  const g = breed({ ...mutantBirth(parent, m, seed, FIRST - 24 * 60 * MIN), status: 'trained' }, 'mutate');
  return updateGenome(g.id, 'genome.screened', { status: passed ? 'screened' : 'trained', adapter: { ...g.adapter!, loraId }, screen: { diff, lo: diff - 0.1, hi: diff + 0.1, tasks: 30, parent: parent.id, passed } })!;
}

let screens: Array<{ child: string; parent: string }>;
let trains: Array<{ genome: string; parentLora: string }>;
let merges: Array<{ genome: string; method: string }>;
let screenAnswer: (child: LoraRun) => ScreenResult;
let plannedBeforeFirstStep: number | null;

beforeEach(() => {
  setUp('school-breeding');
  patchSettings({ school: { ...getSettings().school, enabled: true, baseModelReady: true } });
  mkdirSync(loraBaseDir(), { recursive: true });
  writeFileSync(join(loraBaseDir(), 'config.json'), '{}');
  screens = [];
  trains = [];
  merges = [];
  plannedBeforeFirstStep = null;
  screenAnswer = () => ({ status: 'done', reason: null, diff: 0.1, lo: -0.02, hi: 0.22, tasks: 30 });
  const seen = (): void => {
    plannedBeforeFirstStep ??= query({ kind: 'breeding.planned' }).length;
  };
  let n = 0;
  setBreedDeps({
    screenTasks: async () => 30,
    screenedBefore: async () => false,
    screen: async (c, p) => {
      seen();
      screens.push({ child: c.id, parent: p.id });
      return screenAnswer(c);
    },
    train: async (_now, o) => {
      seen();
      trains.push({ genome: o.child.genome, parentLora: o.child.parentLora });
      const run = putRun(`lora-c0000${String(++n).padStart(3, '0')}`, { bred: { genome: o.child.genome, how: 'mutate', parents: [o.child.parentLora] } });
      return { status: 'trained', reason: null, lora: run, train: null } satisfies LoraTrainResult;
    },
    merge: async (c) => {
      seen();
      merges.push({ genome: c.genome, method: c.method });
      const run = putRun(`lora-e0000${String(++n).padStart(3, '0')}`, { bred: { genome: c.genome, how: 'cross', parents: c.parents } });
      return { status: 'trained', reason: null, lora: run, train: null } satisfies LoraTrainResult;
    },
  });
});

afterEach(async () => {
  setBreedDeps(null);
  await tearDown();
});

// ---------------------------------------------------------------- mutation

test('a mutation changes one or two genes, each to another value within the bounds, the same way for the same seed', () => {
  const parent: Genes = { lr: 1e-5, rank: 8, layers: 16, epochs: 3, testsShare: null };
  const counts = new Set<number>();
  for (let seed = 0; seed < 200; seed++) {
    const m = mutate(parent, seed);
    counts.add(m.changed.length);
    assert.ok(m.changed.length >= 1 && m.changed.length <= 2, `seed ${seed}`);
    for (const gene of m.changed) assert.notEqual(m.genes[gene], parent[gene], `${gene} changed`);
    for (const gene of ['lr', 'rank', 'layers', 'epochs', 'testsShare'] as const) {
      if (!m.changed.includes(gene)) assert.equal(m.genes[gene], parent[gene], `${gene} kept`);
    }
    assert.ok((BREED.lrs as readonly number[]).includes(m.genes.lr));
    assert.ok((BREED.ranks as readonly number[]).includes(m.genes.rank));
    assert.ok((BREED.layers as readonly number[]).includes(m.genes.layers));
    assert.ok((BREED.epochs as readonly number[]).includes(m.genes.epochs));
    assert.ok((BREED.testsShares as readonly (number | null)[]).includes(m.genes.testsShare));
    assert.deepEqual(mutate(parent, seed), m);
  }
  assert.deepEqual([...counts].sort(), [1, 2]);
  // data with one kind of example only (lora-5ac98074's, built before the test examples): its mix is never a gene
  for (let seed = 0; seed < 200; seed++) assert.ok(!mutate(parent, seed, false).changed.includes('testsShare'), `seed ${seed}`);
  assert.equal(warmStarts(parent, { ...parent, lr: 1e-4 }), true);
  assert.equal(warmStarts(parent, { ...parent, rank: 16 }), false);
  assert.equal(warmStarts(parent, { ...parent, layers: -1 }), false);
});

test('Dec 12: no learning rate a child of base A diverged at is bred again: the bounds stop at 1e-5, the only rate above 5e-6 every A child trained at, and a base whose bred child diverged mutates only below that rate', () => {
  // on base A, 1e-4 went NaN at step 23 (lora-a421a933, Dec 11), 3e-5 went NaN at step 250 (lora-509f0896) and ended
  // at 6.77 against its parent's 0.67 (lora-10b91996); 1e-5 trained every time
  assert.deepEqual([...BREED.lrs], [5e-6, 7e-6, 1e-5]);
  assert.ok((BREED.lrs as readonly number[]).includes(1e-5));
  assert.ok(Math.max(...BREED.lrs) <= 1e-5, 'nothing above 1e-5, where every child of A diverged');
  const parent: Genes = { lr: 1e-5, rank: 8, layers: 16, epochs: 3, testsShare: null };
  let lrChanged = 0;
  for (let seed = 0; seed < 200; seed++) {
    const m = mutate(parent, seed, true, 7e-6);
    if (m.changed.includes('lr')) {
      lrChanged++;
      assert.ok(m.genes.lr < 7e-6, `seed ${seed}: lr ${m.genes.lr}`);
    }
    assert.ok(m.changed.length >= 1, 'another gene changes when the rate cannot');
  }
  assert.ok(lrChanged > 0);

  // the plan reads the ceiling from the base's own bred children that diverged, and the step keeps it for the night's breeding
  const r = root('lora-0000a001');
  putRun('lora-0000d001', { status: 'failed', reason: 'diverged: the training loss was nan at step 23', diverged: { step: 23, loss: 'nan', good: 0 }, bred: { genome: 'g-x1', how: 'mutate', parents: [r.adapter!.loraId!], lr: 7e-6 } });
  putRun('lora-0000d002', { status: 'failed', reason: 'diverged', diverged: { step: 5, loss: 'nan', good: 0 }, baseId: 'b', bred: { genome: 'g-x2', how: 'mutate', parents: ['lora-0000b001'], lr: 5e-6 } });
  const input = { night: '2026-12-06', now: FIRST, genomes: listGenomes(), runs: loraRuns(), screenTasks: 50, screenedBefore: () => true, windowEnd: FIRST + 400 * MIN };
  for (let k = 0; k < 30; k++) {
    const night = `2026-12-${String(6 + k).padStart(2, '0')}`;
    const plan = planNight({ ...input, night });
    const step = plan.steps.find((s) => s.kind === 'mutate')!;
    assert.equal(step.lrBelow, 7e-6, "A's ceiling; B's child is another base's");
    const m = mutate(genesOf(r), step.seed!, step.mixable ?? true, step.lrBelow);
    // the parent's own rate trained, so a child that keeps it may; a rate it changes to stays under the ceiling
    if (m.changed.includes('lr')) assert.ok(m.genes.lr < 7e-6, `${night}: lr ${m.genes.lr}`);
    else assert.equal(m.genes.lr, genesOf(r).lr);
  }
});

test("a mutant's genes are in its genome, and its id is fixed by its birth", () => {
  const r = root('lora-0000a001');
  const m = { genes: { ...genesOf(r), lr: 3e-5, rank: 16 }, changed: ['lr', 'rank'] as const };
  const birth = mutantBirth(r, { genes: m.genes, changed: [...m.changed] }, 7, FIRST);
  assert.equal(birth.generation, 1);
  assert.deepEqual(birth.parents, [r.id]);
  assert.equal(birth.recipe?.lr, 3e-5);
  assert.equal(birth.adapter?.rank, 16);
  assert.deepEqual(birth.recipe?.mutated, ['lr', 'rank']);
  assert.equal(birth.recipe?.warmFrom, null, 'rank 16 does not start from a rank-8 parent');
  assert.match(birth.name, /gen 1, lr 3e-5, rank 16$/);
  assert.equal(genomeIdOf(birth), genomeIdOf(mutantBirth(r, { genes: m.genes, changed: [...m.changed] }, 7, FIRST + 1000)), 'the time it was born at is not its id');
  const cross = crossBirth([r, r], 'ties', FIRST);
  assert.equal(cross.adapter?.made.kind, 'merged');
  assert.deepEqual(cross.adapter?.made.merge, { method: 'ties', parents: [r.id, r.id], weights: [0.5, 0.5], density: 0.5 });
  assert.equal(cross.recipe, null);
  assert.throws(() => crossBirth([r], 'linear', FIRST));
  assert.throws(() => crossBirth([r, { ...r, base: { ...r.base, id: 'b' } }], 'linear', FIRST), /one base/);
});

// ---------------------------------------------------------------- the family tree and fitness

test("adoption fails a genome whose LoRA failed and makes a generation-0 genome of a trained first-line LoRA that has none", () => {
  putRun('lora-0000f001', { status: 'failed', reason: 'NaN' });
  const zero = breed(
    {
      name: 'Qwen2.5 Coder 7B gen 0',
      generation: 0,
      parents: ['base:a'],
      base: { id: 'a', family: 'qwen2.5-coder', repo: 'r', revision: null, params: 7, licence: 'apache-2.0', tokenizerHash: null },
      adapter: { method: 'lora', rank: null, scale: null, layers: 16, targetModules: null, made: { kind: 'trained' }, loraId: 'lora-0000f001', sha256: null },
      recipe: { dataMix: { verified: 1 }, repoWeights: {}, format: 'arena', epochs: 3, lr: 1e-5, maxSeq: 8192, seed: 0, dataHash: null },
      traits: { instructions: '', tools: [], workflow: 'single', memory: 0, maxTurns: 0, temperature: 0 },
      bornAt: new Date(FIRST - 72 * 60 * MIN).toISOString(),
      status: 'trained',
    },
    'train',
  );
  putRun('lora-0000a001');
  putRun('lora-0000b001', { baseId: 'b', status: 'paused' });
  putRun('lora-0000c001', { bred: { genome: 'g-x', how: 'mutate', parents: ['lora-0000a001'] } });
  adoptRuns(FIRST);
  assert.equal(getGenome(zero.id)?.status, 'failed', 'its LoRA is NaN: it is never bred from');
  const adopted = listGenomes().filter((g) => g.adapter?.loraId === 'lora-0000a001');
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].status, 'trained');
  assert.equal(adopted[0].generation, 0);
  assert.deepEqual(adopted[0].parents, ['base:a']);
  assert.ok(!listGenomes().some((g) => g.adapter?.loraId === 'lora-0000b001' || g.adapter?.loraId === 'lora-0000c001'), 'neither a paused run nor a bred one is adopted');
  adoptRuns(FIRST + 1000);
  assert.equal(listGenomes().filter((g) => g.adapter?.loraId === 'lora-0000a001').length, 1, 'adopted once');
  assert.deepEqual(verifyReplay().diffs.filter((d) => /genome|lineage/.test(d)), []);
});

test('fitness adds the screened gains along a line; an unscreened child has none, and a line with no gain for three generations is frozen', () => {
  const r = root('lora-0000a001');
  const c1 = child(r, 'lora-0000a002', 0.1, true, 1);
  const c2 = child(c1, 'lora-0000a003', 0.05, true, 2);
  const all = new Map(listGenomes().map((g) => [g.id, g]));
  assert.equal(fitness(r, all), 0);
  assert.ok(Math.abs(fitness(c2, all)! - 0.15) < 1e-9);
  assert.equal(fitness({ ...c2, screen: null }, all), null);
  assert.equal(lineFrozen(r.id, listGenomes()), false);
  let p = c2;
  for (let i = 0; i < 3; i++) p = child(p, `lora-0000a10${i}`, -0.1, false, 10 + i);
  assert.equal(lineFrozen(r.id, listGenomes()), true);
});

// ---------------------------------------------------------------- the plan

test('one living genome: a mutant and its screen, each only when it fits the window', () => {
  const r = root('lora-0000a001');
  const input = { night: '2026-12-06', now: FIRST, genomes: listGenomes(), runs: loraRuns(), screenTasks: 50, screenedBefore: () => false };
  // 01:30 to 06:00 is 270 minutes, less the margin
  const plan = planNight({ ...input, windowEnd: FIRST + 200 * MIN });
  assert.equal(plan.base, 'a');
  assert.equal(plan.minutes.left, 190);
  assert.deepEqual(plan.steps.map((s) => s.kind), ['mutate']);
  assert.deepEqual(plan.steps[0].parents, [r.id]);
  assert.equal(plan.skipped.length, 1, 'the screen of 30 tasks by child and parent, 180 minutes, does not fit after the train');
  assert.match(plan.skipped[0].why, /do not fit/);
  assert.ok(plan.minutes.planned <= plan.minutes.left);
  // when the parent's screen runs stand, the screen is the child's alone and fits
  const reuse = planNight({ ...input, windowEnd: FIRST + 200 * MIN, screenedBefore: () => true });
  assert.deepEqual(reuse.steps.map((s) => s.kind), ['mutate', 'screen']);
  assert.equal(reuse.steps[1].minutes, 30 * BREED.minutes.task);
  assert.deepEqual(planNight({ ...input, windowEnd: FIRST + 200 * MIN }), plan, 'the same input plans the same night');
});

test('two living genomes: crosses of both by linear, TIES and DARE, a mutant of the fittest, and at most two screens', () => {
  const r = root('lora-0000a001');
  const c1 = child(r, 'lora-0000a002', 0.1);
  const plan = planNight({ night: '2026-12-08', now: FIRST, windowEnd: FIRST + 300 * MIN, genomes: listGenomes(), runs: loraRuns(), screenTasks: 30, screenedBefore: () => true });
  assert.deepEqual(plan.steps.map((s) => `${s.kind}${s.method ? `:${s.method}` : ''}`), ['cross:linear', 'cross:ties', 'cross:dare', 'mutate', 'screen', 'screen']);
  for (const s of plan.steps.filter((x) => x.kind === 'cross')) assert.deepEqual(s.parents, [c1.id, r.id], 'the fittest first');
  assert.deepEqual(plan.steps.find((s) => s.kind === 'mutate')?.parents, [c1.id]);
  const tight = planNight({ night: '2026-12-08', now: FIRST, windowEnd: FIRST + 30 * MIN, genomes: listGenomes(), runs: loraRuns(), screenTasks: 30, screenedBefore: () => true });
  assert.deepEqual(tight.steps.map((s) => s.kind), ['cross', 'cross', 'cross']);
  assert.ok(tight.skipped.some((s) => /do not fit/.test(s.why)));
});

test('parents whose adapted layers differ are never crossed', () => {
  const r = root('lora-0000a001');
  putRun('lora-0000a009', { bred: { genome: 'x', how: 'mutate', parents: ['lora-0000a001'] } });
  const m = { genes: { ...genesOf(r), layers: 8 }, changed: ['layers' as const] };
  const g = breed({ ...mutantBirth(r, m, 3, FIRST), status: 'trained' }, 'mutate');
  updateGenome(g.id, 'genome.screened', { status: 'screened', adapter: { ...g.adapter!, loraId: 'lora-0000a009' }, screen: { diff: 0.2, lo: 0.05, hi: 0.3, tasks: 30, parent: r.id, passed: true } });
  const plan = planNight({ night: '2026-12-08', now: FIRST, windowEnd: FIRST + 300 * MIN, genomes: listGenomes(), runs: loraRuns(), screenTasks: 30, screenedBefore: () => true });
  assert.ok(!plan.steps.some((s) => s.kind === 'cross'));
  assert.ok(plan.skipped.some((s) => /do not line up/.test(s.why)));
});

test('no plan breeds what cannot be raced or a frozen line, nor when the window is over', () => {
  putRun('lora-0000b001', { baseId: 'b' });
  adoptRuns(FIRST);
  const none = planNight({ night: '2026-12-06', now: FIRST, windowEnd: FIRST + 200 * MIN, genomes: listGenomes(), runs: loraRuns(), screenTasks: 30, screenedBefore: () => false });
  assert.equal(none.base, null);
  assert.deepEqual(none.steps, []);
  assert.match(none.why ?? '', /graduates' server/);
  root('lora-0000a001');
  const late = planNight({ night: '2026-12-06', now: FIRST, windowEnd: FIRST + 5 * MIN, genomes: listGenomes(), runs: loraRuns(), screenTasks: 30, screenedBefore: () => false });
  assert.deepEqual(late.steps, []);
  assert.equal(late.why, 'No time is left in the window');
});

test('the window end is the configured end of the window the time falls in, or Train now', () => {
  assert.equal(windowEnd(FIRST), new Date(2026, 11, 7, 6, 0).getTime());
  assert.equal(windowEnd(new Date(2026, 11, 7, 12, 0).getTime()), new Date(2026, 11, 7, 12, 0).getTime(), 'outside the window nothing is left');
});

// ---------------------------------------------------------------- pruning

test('pruning retires a child that failed its screen, and keeps at most twelve living', () => {
  const r = root('lora-0000a001');
  const bad = child(r, 'lora-0000a002', -0.2, false, 1);
  const retired = prune();
  assert.deepEqual(retired.map((g) => g.id), [bad.id]);
  assert.equal(getGenome(bad.id)?.status, 'retired');
  assert.match(getGenome(bad.id)?.retired ?? '', /did not beat its parent/);
  assert.ok(isLiving(getGenome(r.id)!));
  for (let i = 0; i < 13; i++) child(r, `lora-0000b${String(i).padStart(3, '0')}`, 0.01 * (i + 1), true, 100 + i);
  prune();
  assert.equal(listGenomes().filter(isLiving).length, BREED.maxLiving);
});

// ---------------------------------------------------------------- the night

test('tonight (Dec 5 to 6) breeds nothing and writes nothing: B trains its generation 0 as the rotation decides', async () => {
  putRun('lora-0000a001');
  const before = listGenomes().length;
  const r = await breedNight(TONIGHT);
  assert.equal(r.status, 'off');
  assert.equal(query({ kind: ['breeding.planned', 'breeding.reported'] }).length, 0);
  assert.equal(listGenomes().length, before, 'not even adoption runs before the first breeding night');
  assert.equal(reportDue(TONIGHT + 5 * 60 * MIN), null);
  assert.ok(BREED.from > '2026-12-05');
});

test('the first breeding night writes its plan before its first step, makes a mutant, and reports when the window closes', async () => {
  const r0 = root('lora-0000a001');
  const r = await breedNight(LATE);
  assert.equal(r.status, 'done');
  assert.equal(plannedBeforeFirstStep, 1, 'the plan is in the ledger before any step runs');
  assert.equal(trains.length, 1);
  assert.equal(trains[0].parentLora, 'lora-0000a001');
  const mutant = getGenome(trains[0].genome)!;
  assert.equal(mutant.status, 'trained');
  assert.deepEqual(mutant.parents, [r0.id]);
  assert.ok(mutant.adapter?.loraId?.startsWith('lora-c'));
  assert.equal(screens.length, 0, 'its screen does not fit after the train');
  const reported = query({ kind: 'breeding.reported' });
  assert.equal(reported.length, 1);
  const sentence = (reported[0].data as { report: { sentence: string } }).report.sentence;
  assert.match(sentence, /1 of 1 child made, 0 screened/);
  assert.match(sentence, /None was screened/);
  // the same night again: the plan stands, nothing is made twice
  await breedNight(LATE + 10 * MIN);
  assert.equal(trains.length, 1);
  assert.equal(query({ kind: 'breeding.planned' }).length, 1);
  assert.deepEqual(verifyReplay().diffs.filter((d) => /genome|lineage/.test(d)), []);
});

test('the next night screens the mutant against its parent, then the Brief says which child beat its parent and by how much', async () => {
  root('lora-0000a001');
  await breedNight(LATE);
  const next = LATE + 24 * 60 * MIN;
  screenAnswer = () => ({ status: 'done', reason: null, diff: 0.1, lo: -0.02, hi: 0.22, tasks: 30 });
  const r = await breedNight(next);
  assert.equal(r.status, 'done');
  assert.equal(screens[0].parent, 'lora-0000a001');
  const mutant = getGenome(trains[0].genome)!;
  assert.equal(mutant.status, 'screened');
  assert.deepEqual(mutant.screen, { diff: 0.1, lo: -0.02, hi: 0.22, tasks: 30, parent: listGenomes().find((g) => g.adapter?.loraId === 'lora-0000a001')!.id, passed: true });
  const report = query({ kind: 'breeding.reported' }).map((e) => (e.data as { report: { night: string; sentence: string; best: { diff: number } | null } }).report).find((x) => x.night === '2026-12-07')!;
  assert.equal(report.best?.diff, 0.1);
  assert.match(report.sentence, /beat its parent .+ by 0\.10 \(interval -0\.02 to 0\.22\) on 30 screen tasks/);
  // the ledger stamps entries with the wall clock, so the Brief is read at the wall clock
  const items = briefItems(briefData(Date.now()));
  const item = items.find((i) => i.title === "Last night's breeding" && i.text === report.sentence);
  assert.ok(item, JSON.stringify(items.map((i) => i.title)));
  assert.equal(item.kind, 'note');
  assert.doesNotMatch(item.text, /—|--/);
});

test('a child whose LoRA was recorded trained with its best validation loss over twice its parent\'s is failed, never screened (Dec 8)', async () => {
  root('lora-0000a001');
  putRun('lora-0000a001', { best: { step: 300, valLoss: 0.667 } });
  await breedNight(LATE);
  // the mutant's train ends as lora-10b91996's did, before the guard: trained, its best 6.77
  const mutantRun = loraRuns().find((r) => r.bred?.genome === trains[0].genome)!;
  putRun(mutantRun.id, { ...mutantRun, best: { step: 450, valLoss: 6.769 } });
  const errs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void errs.push(a.map(String).join(' '));
  try {
    await breedNight(LATE + 24 * 60 * MIN);
  } finally {
    console.error = orig;
  }
  assert.deepEqual(screens, [], 'no screen is spent on it');
  assert.equal(getGenome(trains[0].genome)?.status, 'failed');
  assert.ok(errs.some((e) => /best validation loss was 6\.77 at step 450, over the bound of 1\.33/.test(e)), errs.join('\n'));
  assert.equal(loraRuns().find((r) => r.id === mutantRun.id)?.status, 'trained', 'its record is left as it is');
});

test('a child that does not beat its parent is reported so, and retired', async () => {
  root('lora-0000a001');
  await breedNight(LATE);
  screenAnswer = () => ({ status: 'done', reason: null, diff: -0.05, lo: -0.2, hi: 0.1, tasks: 30 });
  await breedNight(LATE + 24 * 60 * MIN);
  const mutant = getGenome(trains[0].genome)!;
  assert.equal(mutant.status, 'retired');
  const report = reportNight(query({ kind: 'breeding.planned' }).map((e) => (e.data as { plan: Parameters<typeof reportNight>[0] }).plan).at(-1)!);
  assert.equal(report.best, null);
  assert.match(report.sentence, /None beat its parent; the closest was .+ at -0\.05/);
});

test('a screen the gate stops waits for a later tick, and the night is reported once the window has closed', async () => {
  root('lora-0000a001');
  await breedNight(LATE);
  screenAnswer = () => ({ status: 'stopped', reason: 'outside the training window', diff: 0, lo: 0, hi: 0, tasks: 4 });
  const next = LATE + 24 * 60 * MIN;
  assert.equal((await breedNight(next)).status, 'waiting');
  assert.equal(query({ kind: 'breeding.reported' }).length, 1, 'only the first night is reported so far');
  assert.equal(reportDue(next + 60 * MIN), null, 'the window is still open');
  const morning = new Date(2026, 11, 8, 7, 0).getTime();
  const rep = reportDue(morning);
  assert.ok(rep);
  assert.match(rep.sentence, /None was screened before the window closed/);
  assert.equal(reportDue(morning + MIN), null, 'reported once');
});

test('with two living genomes a night crosses them three ways, mutates the fittest, screens two children and reports the best', async () => {
  const r = root('lora-0000a001');
  const c1 = child(r, 'lora-0000a002', 0.1);
  setBreedDeps({
    screenTasks: async () => 30,
    screenedBefore: async () => true,
    screen: async (c, p) => {
      screens.push({ child: c.id, parent: p.id });
      return screens.length === 1 ? { status: 'done', reason: null, diff: 0.07, lo: 0.01, hi: 0.13, tasks: 30 } : { status: 'done', reason: null, diff: -0.03, lo: -0.1, hi: 0.04, tasks: 30 };
    },
    merge: async (c) => {
      merges.push({ genome: c.genome, method: c.method });
      const run = putRun(`lora-e00000${merges.length}0`, { bred: { genome: c.genome, how: 'cross', parents: c.parents } });
      return { status: 'trained', reason: null, lora: run, train: null } satisfies LoraTrainResult;
    },
  });
  // 01:05: the whole window, so two screens of 90 minutes fit after the crosses and the train
  const out = await breedNight(new Date(2026, 11, 7, 1, 5).getTime());
  assert.equal(out.status, 'done');
  assert.deepEqual(merges.map((m) => m.method), ['linear', 'ties', 'dare']);
  assert.equal(trains.length, 1);
  assert.equal(screens.length, 2);
  assert.deepEqual(screens.map((s) => s.parent), ['lora-0000a002', 'lora-0000a002'], 'a cross is screened against its fittest parent');
  const crosses = listGenomes().filter((g) => g.adapter?.made.kind === 'merged');
  assert.equal(crosses.length, 3);
  for (const g of crosses) assert.deepEqual(g.parents, [c1.id, r.id]);
  const report = query({ kind: 'breeding.reported' }).map((e) => (e.data as { report: { sentence: string; best: { name: string } | null } }).report).at(-1)!;
  assert.match(report.sentence, /4 of 4 children made, 2 screened/);
  assert.match(report.sentence, /linear of .+ beat its parent .+ by 0\.07 \(interval 0\.01 to 0\.13\)/);
  assert.equal(listGenomes().filter((g) => g.status === 'retired').length, 1, 'the cross that lost is retired');
  assert.deepEqual(verifyReplay().diffs.filter((d) => /genome|lineage/.test(d)), []);
});

test("a mutant's train the window paused goes on first the next night, from its own run", async () => {
  root('lora-0000a001');
  let pausedRun: LoraRun | null = null;
  setBreedDeps({
    screenTasks: async () => 30,
    screenedBefore: async () => false,
    train: async (_now, o) => {
      trains.push({ genome: o.child.genome, parentLora: o.child.parentLora });
      if (!pausedRun) {
        pausedRun = putRun('lora-c00000f1', { status: 'paused', iters: 200, saved: 150, bred: { genome: o.child.genome, how: 'mutate', parents: [o.child.parentLora] } });
        return { status: 'paused', reason: 'outside the training window', lora: pausedRun, train: null } satisfies LoraTrainResult;
      }
      const run = putRun('lora-c00000f1', { bred: { genome: o.child.genome, how: 'mutate', parents: [o.child.parentLora] } });
      return { status: 'trained', reason: null, lora: run, train: null } satisfies LoraTrainResult;
    },
  });
  assert.equal((await breedNight(LATE)).status, 'waiting');
  const genome = trains[0].genome;
  assert.equal(getGenome(genome)?.status, 'training');
  const next = await breedNight(LATE + 24 * 60 * MIN);
  assert.equal(next.plan?.steps[0].child, genome, 'the paused child is the first step');
  assert.equal(next.plan?.steps[0].minutes, Math.ceil(BREED.minutes.train.a * (genesOf(getGenome(genome)!).epochs / 3) * 0.25), 'only what is left of it');
  assert.equal(trains[1].genome, genome);
  assert.equal(getGenome(genome)?.status, 'trained');
});

test('the race step races the first line as before until breeding begins, and races nothing when no screened child waits', async () => {
  // no first-line adapter due and no screened child: nothing is raced, nothing recorded
  assert.equal(await raceNight(FIRST), null);
  assert.equal(query({ kind: ['train.started', 'graduate.made'] }).length, 0);
});

test('a night with nothing to race says why in one line, never silently (Dec 7)', async () => {
  const said: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '));
  try {
    assert.equal(await raceNight(FIRST), null);
  } finally {
    console.error = was;
  }
  assert.equal(said.filter((s) => /no sealed race tonight/.test(s)).length, 1, said.join('\n'));
});

test('the tick reports before the gate and breeds after the LoRA, once the LoRA is settled', async () => {
  const order: string[] = [];
  const s = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => ({ kind, ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' }),
    labels: () => ({}) as never,
    ask: () => [],
    act: async () => 0,
    mine: async () => undefined,
    resume: async () => undefined,
    graduate: async () => void order.push('graduate'),
    lora: async () => {
      order.push('lora');
      return { status: 'trained' };
    },
    breed: async () => {
      order.push('breed');
      return { status: 'done' };
    },
    report: async () => void order.push('report'),
    sail: async () => void order.push('sail'),
  });
  try {
    await s.tick(FIRST);
    assert.deepEqual(order, ['report', 'graduate', 'lora', 'breed', 'sail']);
    order.length = 0;
    await s.tick(FIRST + 10 * MIN);
    assert.deepEqual(order, ['report', 'sail'], 'each once a night');
  } finally {
    s.stop();
  }
  // a LoRA the gate stopped holds the breeding back to a later tick
  const order2: string[] = [];
  const s2 = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => ({ kind, ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' }),
    labels: () => ({}) as never,
    ask: () => [],
    act: async () => 0,
    mine: async () => undefined,
    resume: async () => undefined,
    graduate: async () => undefined,
    lora: async () => ({ status: 'waiting' }),
    breed: async () => {
      order2.push('breed');
      return { status: 'done' };
    },
    report: async () => undefined,
    sail: async () => undefined,
  });
  try {
    await s2.tick(FIRST);
    assert.deepEqual(order2, []);
  } finally {
    s2.stop();
  }
});

test('no voyage sails before the night\'s LoRA and breeding are settled, since a voyage holds the train until the window closes (Dec 6)', async () => {
  const order: string[] = [];
  let loraStatus = 'waiting';
  let breedStatus = 'waiting';
  const s = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => ({ kind, ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' }),
    labels: () => ({}) as never,
    ask: () => [],
    act: async () => 0,
    mine: async () => undefined,
    resume: async () => undefined,
    graduate: async () => undefined,
    lora: async () => {
      order.push('lora');
      return { status: loraStatus };
    },
    breed: async () => {
      order.push('breed');
      return { status: breedStatus };
    },
    report: async () => undefined,
    sail: async () => void order.push('sail'),
  });
  try {
    await s.tick(FIRST);
    assert.deepEqual(order, ['lora'], 'a LoRA the gate held back holds the voyage back too');
    order.length = 0;
    loraStatus = 'trained';
    await s.tick(FIRST + 10 * MIN);
    assert.deepEqual(order, ['lora', 'breed'], 'a breeding step still waiting holds it back');
    order.length = 0;
    breedStatus = 'done';
    await s.tick(FIRST + 20 * MIN);
    assert.deepEqual(order, ['breed', 'sail'], 'then it sails');
  } finally {
    s.stop();
  }
});

// ---------------------------------------------------------------- Dec 7: the screen's tasks spread over the arenas

test('the screen takes its tasks round-robin over the arenas, each arena in its own order, so the first arena by id no longer takes nearly all of them (Dec 7)', () => {
  const tasks = (arena: string, race: number, breeding: number) => [
    ...Array.from({ length: race }, (_, i) => `${arena}-race-${String(i).padStart(2, '0')}`),
    ...Array.from({ length: breeding }, (_, i) => `${arena}-breed-${String(i).padStart(2, '0')}`),
  ];
  // Dec 6: ember alone had 29 tasks and came first by id
  const arenas = [
    { arena: 'ember', tasks: tasks('ember', 10, 19) },
    { arena: 'fjord', tasks: tasks('fjord', 3, 4) },
    { arena: 'grove', tasks: tasks('grove', 2, 1) },
    { arena: 'heath', tasks: [] as string[] },
    { arena: 'isle', tasks: tasks('isle', 5, 5) },
  ];
  const plan = spreadTasks(arenas, 30);
  assert.equal(plan.reduce((n, p) => n + p.tasks.length, 0), 30);
  assert.deepEqual(plan.map((p) => p.arena), ['ember', 'fjord', 'grove', 'isle'], 'every arena with a task is in, in id order; an empty one is left out');
  const by = Object.fromEntries(plan.map((p) => [p.arena, p.tasks]));
  // grove has only 3 and fjord 7: they are taken whole, the rest shared evenly by ember and isle
  assert.deepEqual(by.grove, tasks('grove', 2, 1));
  assert.deepEqual(by.fjord, tasks('fjord', 3, 4));
  assert.equal(by.ember.length, 10);
  assert.equal(by.isle.length, 10);
  // each arena's own order: race first, then breeding, by id
  assert.deepEqual(by.ember, tasks('ember', 10, 19).slice(0, 10));
  assert.deepEqual(by.isle, tasks('isle', 5, 5));

  // fewer than the room: everything, unchanged
  assert.deepEqual(spreadTasks([{ arena: 'a', tasks: ['1', '2'] }, { arena: 'b', tasks: ['3'] }], 30), [{ arena: 'a', tasks: ['1', '2'] }, { arena: 'b', tasks: ['3'] }]);
  // a room smaller than the arenas: the first arenas by id get one each
  assert.deepEqual(spreadTasks([{ arena: 'a', tasks: ['1', '2'] }, { arena: 'b', tasks: ['3'] }, { arena: 'c', tasks: ['4'] }], 2), [{ arena: 'a', tasks: ['1'] }, { arena: 'b', tasks: ['3'] }]);
  assert.deepEqual(spreadTasks([{ arena: 'a', tasks: ['1'] }], 0), []);
  assert.deepEqual(spreadTasks([], 30), []);
});

test("Dec 10: the night's lessons are planted after the sealed race and before the LoRA, so its data has them; a gate that stops them tries again at a later tick", async () => {
  const order: string[] = [];
  let lessonStatus = 'waiting';
  const s = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => ({ kind, ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' }),
    labels: () => ({}) as never,
    ask: () => [],
    act: async () => 0,
    mine: async () => undefined,
    resume: async () => void order.push('resume'),
    graduate: async () => void order.push('graduate'),
    lessons: async () => {
      order.push('lessons');
      return { status: lessonStatus };
    },
    lora: async () => {
      order.push('lora');
      return { status: 'waiting' };
    },
    breed: async () => ({ status: 'done' }),
    report: async () => undefined,
    sail: async () => undefined,
  });
  try {
    await s.tick(FIRST);
    assert.deepEqual(order, ['resume', 'graduate', 'lessons', 'lora']);
    order.length = 0;
    lessonStatus = 'done';
    await s.tick(FIRST + 10 * MIN);
    assert.deepEqual(order, ['resume', 'lessons', 'lora'], 'a stopped planting goes on at the next tick');
    order.length = 0;
    await s.tick(FIRST + 20 * MIN);
    assert.deepEqual(order, ['resume', 'lora'], 'once a night');
  } finally {
    s.stop();
  }
});
