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
import { loraArgs, loraBaseDir, type LoraTrainResult } from '../engine/school/lora.js';
import { nightBase, parseVmStat, prepareHeavy, ROTATION_FROM, setHeavyDeps, setNightTrainer, trainNight, type BaseState } from '../engine/school/rotation.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import type { BaseId } from '../shared/bases.js';
import { LORA } from '../shared/school-rules.js';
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
