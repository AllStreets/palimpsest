/**
 * The nightly base rotation (the breeding spec, Stage 3): A alone until the
 * rotation's first night, then unfinished LoRAs first and generation 0 of
 * each base on disk; heavy bases make room in Ollama only when no local run
 * is live, and need 20 GB of memory free; A's argv is as it was.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { paths } from '../engine/home.js';
import { baseDir, writeManifest } from '../engine/school/bases.js';
import { generationZero, listGenomes } from '../engine/school/genomes.js';
import { loraArgs, loraBaseDir, setLessonRefs, type LoraTrainResult } from '../engine/school/lora.js';
import { baseStates, lessonLine, nightBase, nightBases, nightLine, parseVmStat, prepareHeavy, ROTATION_FROM, setHeavyDeps, setNightTrainer, trainNight, type BaseState } from '../engine/school/rotation.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import type { BaseId } from '../shared/bases.js';
import { LESSONS_REBUILD_MIN, LORA, LORA_DATA_FORMAT } from '../shared/school-rules.js';
import { setUp, tearDown } from './guild-fixtures.js';

/** 03:00 local on 4 December 2026: the night of Dec 3 to 4, which trains A alone. */
const TONIGHT = new Date(2026, 11, 4, 3, 0).getTime();
/** 03:00 local on 5 December 2026: the rotation's first night. */
const NEXT = new Date(2026, 11, 5, 3, 0).getTime();

const state = (p: Partial<Record<BaseId, Partial<BaseState>>>): Record<BaseId, BaseState> => {
  const out = {} as Record<BaseId, BaseState>;
  for (const id of ['a', 'b', 'c', 'd'] as const) out[id] = { onDisk: false, latest: null, ...p[id] };
  return out;
};

async function onDisk(id: 'b' | 'c' | 'd'): Promise<void> {
  mkdirSync(baseDir(id), { recursive: true });
  writeFileSync(join(baseDir(id), 'config.json'), '{}');
  await writeManifest(id);
}

let calls: Array<{ now: number; base: string | null }>;
let unloaded: string[];

beforeEach(() => {
  setUp('school-rotation');
  calls = [];
  unloaded = [];
  setNightTrainer(async (now, o) => {
    calls.push({ now, base: o?.base?.id ?? null });
    return { status: 'refused', reason: 'test', lora: null, train: null } satisfies LoraTrainResult;
  });
  setHeavyDeps({ localLive: () => 0, loaded: async () => ['qwen3-coder:30b'], unload: async (m) => void unloaded.push(m), freeMemoryGB: async () => 40 });
  mkdirSync(loraBaseDir(), { recursive: true });
  writeFileSync(join(loraBaseDir(), 'config.json'), '{}');
  patchSettings({ school: { ...getSettings().school, baseModelReady: true } });
  // A's LoRA trained on an earlier night, so A has no generation 0 still to train
  const runs = join(paths().school, 'ctl', 'lora');
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, 'lora-0000000a.json'), JSON.stringify({ id: 'lora-0000000a', base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit', status: 'trained', createdAt: '2026-12-01T00:00:00.000Z' }));
});

afterEach(async () => {
  setNightTrainer(null);
  setHeavyDeps(null);
  await tearDown();
});

test('until the rotation begins only A trains, whatever else is on disk', () => {
  assert.equal(ROTATION_FROM, '2026-12-04');
  assert.equal(nightBase('2026-12-03', state({ a: { onDisk: true, latest: 'trained' }, b: { onDisk: true }, c: { onDisk: true } })), 'a');
});

test('from then an unfinished LoRA goes on first, then generation 0 of a base on disk in rotation order, else A', () => {
  const n = '2026-12-04';
  assert.equal(nightBase(n, state({ a: { onDisk: true, latest: 'trained' }, b: { onDisk: true }, d: { onDisk: true } })), 'b');
  assert.equal(nightBase(n, state({ a: { onDisk: true, latest: 'trained' }, b: { onDisk: true, latest: 'trained' }, c: { onDisk: true }, d: { onDisk: true } })), 'd', 'D before C');
  assert.equal(nightBase(n, state({ a: { onDisk: true, latest: 'trained' }, b: { onDisk: true, latest: 'trained' }, c: { onDisk: true, latest: 'paused' }, d: { onDisk: true } })), 'c');
  assert.equal(nightBase(n, state({ a: { onDisk: true, latest: 'training' }, b: { onDisk: true } })), 'a');
  assert.equal(nightBase(n, state({ a: { onDisk: true, latest: 'trained' }, c: { onDisk: false } })), 'a', 'a base not on disk is never chosen');
  assert.equal(nightBase(n, state({ a: { onDisk: true, latest: 'trained' } })), 'a');
});

test('tonight trains A exactly as trainLora(now) did, and breeds generation 0 for each base on disk', async () => {
  await onDisk('b');
  await onDisk('c');
  await trainNight(TONIGHT);
  assert.deepEqual(calls, [{ now: TONIGHT, base: null }]);
  assert.deepEqual(unloaded, [], 'nothing is unloaded for A');
  assert.deepEqual(
    listGenomes()
      .map((g) => g.base.id)
      .sort(),
    ['a', 'b', 'c'],
  );
});

test('the next night trains B, after unloading Ollama, with its own folder, size and sequence', async () => {
  await onDisk('b');
  await trainNight(NEXT);
  assert.deepEqual(calls, [{ now: NEXT, base: 'b' }]);
  assert.deepEqual(unloaded, ['qwen3-coder:30b']);
  assert.equal(generationZero('b')?.status, 'planned');
});

test('a heavy base never unloads Ollama while a local run is live, and waits for 20 GB of memory', async () => {
  await onDisk('c');
  setHeavyDeps({ localLive: () => 1, loaded: async () => ['x'], unload: async (m) => void unloaded.push(m), freeMemoryGB: async () => 40 });
  assert.equal(await prepareHeavy(), 'a local job is running');
  assert.deepEqual(unloaded, []);
  const r = await trainNight(NEXT);
  assert.equal(r.status, 'waiting');
  assert.deepEqual(calls, []);
  setHeavyDeps({ localLive: () => 0, loaded: async () => [], unload: async () => {}, freeMemoryGB: async () => 12.5 });
  assert.equal(await prepareHeavy(), 'only 12 GB of memory free, a heavy base needs 20');
  setHeavyDeps({ localLive: () => 0, loaded: async () => [], unload: async () => {}, freeMemoryGB: async () => null });
  assert.equal(await prepareHeavy(), 'could not read the free memory');
});

test('before a heavy base trains, the graduates\' server a race left up is stopped, then the memory is read (Dec 5)', async () => {
  const seen: string[] = [];
  setHeavyDeps({ localLive: () => 0, loaded: async () => [], unload: async () => {}, stopGraduates: async () => void seen.push('stop'), freeMemoryGB: async () => (seen.push('read'), 40) });
  assert.equal(await prepareHeavy(), null);
  assert.deepEqual(seen, ['stop', 'read']);
});

test('D is not heavy: it trains without touching Ollama', async () => {
  await onDisk('d');
  await trainNight(NEXT);
  assert.deepEqual(calls, [{ now: NEXT, base: 'd' }]);
  assert.deepEqual(unloaded, []);
});

test('vm_stat is read as free, inactive, speculative and purgeable pages', () => {
  const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               100000.\nPages active:                             999999.\nPages inactive:                           200000.\nPages speculative:                         50000.\nPages purgeable:                           10000.\n';
  assert.equal(parseVmStat(text), (360000 * 16384) / 1e9);
  assert.equal(parseVmStat('nothing'), null);
});

test('A\'s argv is as it was; C\'s carries its own model and 4096', () => {
  const a = loraArgs({ dir: '/x', iters: 10, resume: false });
  assert.equal(a[a.indexOf('--model') + 1], loraBaseDir());
  assert.equal(a[a.indexOf('--max-seq-length') + 1], String(LORA.maxSeq));
  const c = loraArgs({ dir: '/x', iters: 10, resume: false, model: baseDir('c'), maxSeq: 4096 });
  assert.equal(c[c.indexOf('--model') + 1], baseDir('c'));
  assert.equal(c[c.indexOf('--max-seq-length') + 1], '4096');
  assert.equal(c.length, a.length);
});

const failed = (diverged: boolean) => ({ diverged });
/** The state the night of Dec 6 to 7 left: A and B trained, D's one LoRA diverged, C never trained. */
const DEC7 = { a: { onDisk: true, latest: 'trained' as const }, b: { onDisk: true, latest: 'trained' as const }, c: { onDisk: true }, d: { onDisk: true, failures: [failed(true)] } };

test('the night after a base diverged the rotation moves on to a base that never trained, and the diverged base retries after it (Dec 7)', () => {
  const n = '2026-12-07';
  assert.equal(nightBase(n, state(DEC7)), 'c', 'C has its night before D retries');
  assert.deepEqual(nightBases(n, state(DEC7)), ['c', 'd'], 'D is next in line if C cannot train');
  // once C has its LoRA, D gets its one retry
  assert.equal(nightBase(n, state({ ...DEC7, c: { onDisk: true, latest: 'trained' } })), 'd');
});

/** D's failures: the strike on Dec 6, the failed retry on Dec 8, on data `h`. */
const SAT = { onDisk: true, failures: [{ diverged: true, at: '2026-12-06T03:00:00.000Z', dataHash: 'h0' }, { diverged: false, at: '2026-12-08T03:00:00.000Z', dataHash: 'h' }], newest: '2026-12-08T03:00:00.000Z' };

test('a base whose retry failed sits out at the end of the line, on new data only, until every base before it has had a turn since (Dec 7)', () => {
  const n = '2026-12-09';
  // C still waits for its first LoRA: D may go only after it, and only on data it has not failed on
  assert.deepEqual(nightLine(n, state({ ...DEC7, d: SAT })), [
    { id: 'c', notOn: null },
    { id: 'd', notOn: 'h' },
  ]);
  // C made a LoRA after D's last failure (it failed once, so it is still in line): D's turn is back on any data
  assert.deepEqual(nightLine(n, state({ ...DEC7, c: { onDisk: true, failures: [failed(false)], newest: '2026-12-08T04:00:00.000Z' }, d: SAT })), [
    { id: 'c', notOn: null },
    { id: 'd', notOn: null },
  ]);
  // C's LoRA before D's failure is not a turn since it
  assert.deepEqual(nightLine(n, state({ ...DEC7, c: { onDisk: true, failures: [failed(false)], newest: '2026-12-07T04:00:00.000Z' }, d: SAT }))[1], { id: 'd', notOn: 'h' });
  // with nothing else waiting it has its turn back at once, rather than the night going to nothing
  assert.deepEqual(nightLine(n, state({ ...DEC7, c: { onDisk: true, latest: 'trained' }, d: SAT })), [{ id: 'd', notOn: null }]);
  assert.equal(nightBase(n, state({ ...DEC7, c: { onDisk: true, latest: 'trained' }, d: SAT })), 'd');
});

test('a base that sat out is offered the night on new data, and trainNight passes the data it may not train on', async () => {
  await onDisk('c');
  await onDisk('d');
  const runs = join(paths().school, 'ctl', 'lora');
  const put = (id: string, o: object) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, base: 'x', baseId: 'd', status: 'failed', ...o }));
  put('lora-000000d1', { diverged: { step: 141, loss: 'nan', good: 0 }, dataHash: 'h0', createdAt: '2026-12-06T03:00:00.000Z' });
  put('lora-000000d2', { diverged: { step: 90, loss: 'nan', good: 0 }, dataHash: 'h1', createdAt: '2026-12-08T03:00:00.000Z' });
  const seen: Array<{ base: string | null; notOn?: string }> = [];
  setNightTrainer(async (now, o) => {
    seen.push({ base: o?.base?.id ?? null, ...(o?.notOn ? { notOn: o.notOn } : {}) });
    return { status: 'refused', reason: 'test', lora: null, train: null };
  });
  await trainNight(NEXT);
  assert.deepEqual(seen, [{ base: 'c' }, { base: 'd', notOn: 'h1' }]);
});

test('an ordinary failure is tried again the next night as before, until the failures reach the cap', () => {
  const n = '2026-12-07';
  const s = (f: Array<{ diverged: boolean }>) => state({ ...DEC7, d: { onDisk: true, failures: f } });
  assert.equal(nightBase(n, s([failed(false)])), 'd', 'one ordinary failure: D before C, as before');
  assert.deepEqual(nightBases(n, s([failed(false), failed(false)])), ['c', 'd'], 'two reach the cap: D waits behind C, then has one retry');
  assert.deepEqual(nightBases(n, s([failed(false), failed(false), failed(false)])), ['c', 'd'], 'the retry failed too: D sits out at the end of the line');
  // with nothing failed the order is the rotation's, as it was
  assert.deepEqual(nightBases(n, state({ a: { onDisk: true, latest: 'trained' }, b: { onDisk: true }, c: { onDisk: true }, d: { onDisk: true } })), ['b', 'd', 'c']);
});

test('baseStates counts a base\'s own failures since its last LoRA that did not fail, and which diverged', () => {
  const runs = join(paths().school, 'ctl', 'lora');
  const put = (id: string, o: object) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, base: 'x', ...o }));
  put('lora-000000d1', { baseId: 'd', status: 'failed', reason: 'the trainer stopped', createdAt: '2026-12-05T00:00:00.000Z' });
  put('lora-000000d2', { baseId: 'd', status: 'failed', diverged: { step: 141, loss: 'nan', good: 0 }, createdAt: '2026-12-06T00:00:00.000Z' });
  put('lora-000000d3', { baseId: 'd', status: 'failed', bred: { genome: 'g', how: 'mutate', parents: [] }, createdAt: '2026-12-06T01:00:00.000Z' });
  put('lora-000000b1', { baseId: 'b', status: 'failed', createdAt: '2026-12-04T00:00:00.000Z' });
  put('lora-000000b2', { baseId: 'b', status: 'trained', createdAt: '2026-12-05T00:00:00.000Z' });
  const st = baseStates();
  assert.equal(st.d.latest, null);
  assert.deepEqual(
    st.d.failures,
    [
      { diverged: false, at: '2026-12-05T00:00:00.000Z', dataHash: null },
      { diverged: true, at: '2026-12-06T00:00:00.000Z', dataHash: null },
    ],
    'a bred child\'s failure is not the base\'s',
  );
  assert.equal(st.d.newest, '2026-12-06T00:00:00.000Z', 'nor is its LoRA the base\'s newest');
  assert.deepEqual(st.b.failures, [], 'a failure before a trained LoRA no longer counts');
  assert.equal(st.b.newest, '2026-12-05T00:00:00.000Z');
  assert.deepEqual(st.a.failures, []);
});

test('a heavy base that must wait does not cost the night: the next base in line trains (Dec 7)', async () => {
  await onDisk('c');
  await onDisk('d');
  const runs = join(paths().school, 'ctl', 'lora');
  writeFileSync(join(runs, 'lora-000000d0.json'), JSON.stringify({ id: 'lora-000000d0', base: 'x', baseId: 'd', status: 'failed', diverged: { step: 141, loss: 'nan', good: 0 }, reason: 'diverged', createdAt: '2026-12-06T00:00:00.000Z' }));
  setHeavyDeps({ localLive: () => 0, loaded: async () => [], unload: async () => {}, freeMemoryGB: async () => 8 });
  await trainNight(NEXT);
  assert.deepEqual(calls, [{ now: NEXT, base: 'd' }], 'C waits for memory, so D has its retry');
});

test('Dec 12: with every base trained and raced, ten or more lessons they have not seen rebuild D first (its explore-trained LoRA read a file in 8 of 8 sealed runs), then the others in rotation order', async () => {
  await onDisk('c');
  await onDisk('d');
  const runs = join(paths().school, 'ctl', 'lora');
  const raced = [{ at: '2026-12-10T07:00:00.000Z', status: 'failed', reason: 'x', train: 'train-eval-x', arenas: [], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null }];
  const put = (id: string, o: object) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, base: 'x', status: 'trained', createdAt: '2026-12-09T00:00:00.000Z', evaluations: raced, dataFormat: LORA_DATA_FORMAT, ...o }));
  put('lora-0000000a', { base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit', createdAt: '2026-12-01T00:00:00.000Z' });
  put('lora-000000c1', { baseId: 'c' });
  put('lora-000000d1', { baseId: 'd' });
  const ten = Array.from({ length: LESSONS_REBUILD_MIN }, (_, i) => `lesson:planted-x:k${i}`);
  try {
    // no lessons: the line is empty and the night falls to A, as before
    setLessonRefs(() => []);
    await trainNight(NEXT);
    assert.deepEqual(calls.map((c) => c.base), [null]);

    // fewer than ten unseen: no rebuild
    calls = [];
    setLessonRefs(() => ten.slice(1));
    await trainNight(NEXT);
    assert.deepEqual(calls.map((c) => c.base), [null], 'nine lessons are not enough');

    // ten none of them saw: D first, then A and C in rotation order, each refusal passing the night on
    calls = [];
    setLessonRefs(() => ten);
    await trainNight(NEXT);
    assert.deepEqual(calls.map((c) => c.base), ['d', null, 'c']);

    // D built with them already: A and C
    calls = [];
    put('lora-000000d1', { baseId: 'd', lessonsSeen: ten });
    await trainNight(NEXT);
    assert.deepEqual(calls.map((c) => c.base), [null, 'c']);

    // C's newest unraced, and A's in its hold: neither is rebuilt, and the night falls to A as before
    calls = [];
    put('lora-000000c1', { baseId: 'c', evaluations: [] });
    put('lora-0000000a', { base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit', createdAt: '2026-12-01T00:00:00.000Z', evaluations: [], evaluationHeld: 'held' });
    assert.deepEqual(lessonLine(), []);
  } finally {
    setLessonRefs(null);
  }
});

test('Dec 21: a raced LoRA built on an older edit shape is rebuilt; one unraced, held or already on the new shape is not', async () => {
  await onDisk('c');
  await onDisk('d');
  setLessonRefs(() => []);
  const runs = join(paths().school, 'ctl', 'lora');
  const raced = [{ at: '2026-12-21T07:00:00.000Z', status: 'failed', reason: 'x', train: 'train-eval-x', arenas: [], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null }];
  const put = (id: string, o: object) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, base: 'x', status: 'trained', createdAt: '2026-12-20T00:00:00.000Z', evaluations: raced, ...o }));
  try {
    // A on the new shape, C held, D unraced, all on the old shape but A: none is due
    put('lora-0000000a', { base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit', createdAt: '2026-12-01T00:00:00.000Z', dataFormat: LORA_DATA_FORMAT });
    put('lora-000000c1', { baseId: 'c', evaluationHeld: 'held' });
    put('lora-000000d1', { baseId: 'd', evaluations: [] });
    assert.deepEqual(lessonLine(), []);
    // D raced and settled on the old shape (no dataFormat): due
    put('lora-000000d1', { baseId: 'd' });
    assert.deepEqual(lessonLine(), ['d']);
    // rebuilt on the new shape: no longer due
    put('lora-000000d1', { baseId: 'd', dataFormat: LORA_DATA_FORMAT });
    assert.deepEqual(lessonLine(), []);
  } finally {
    setLessonRefs(null);
  }
});

test('a refused base passes the night to the next in line; a closed gate ends it', async () => {
  await onDisk('c');
  await onDisk('d');
  setNightTrainer(async (now, o) => {
    calls.push({ now, base: o?.base?.id ?? null });
    return o?.base?.id === 'd' ? { status: 'refused', reason: 'too few fit', lora: null, train: null } : { status: 'waiting', reason: 'the gate closed', lora: null, train: null };
  });
  // B is not on disk and A has its LoRA: D, then C
  const r = await trainNight(NEXT);
  assert.deepEqual(calls.map((c) => c.base), ['d', 'c']);
  assert.equal(r.status, 'waiting');
  assert.equal(r.reason, 'the gate closed');
  calls = [];
  setNightTrainer(async (now, o) => {
    calls.push({ now, base: o?.base?.id ?? null });
    return { status: 'refused', reason: `no ${o?.base?.id}`, lora: null, train: null };
  });
  const all = await trainNight(NEXT);
  assert.deepEqual(calls.map((c) => c.base), ['d', 'c'], 'A is not tried: it has nothing to train');
  assert.equal(all.status, 'refused');
  assert.equal(all.reason, 'no d', 'the first in line says why');
});
