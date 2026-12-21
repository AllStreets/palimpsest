/**
 * LoRA training and the base model download (Phase 4 Task 25, ruling 24).
 * Every child is a fake spawner and every gate reading a fake (test safety
 * rule 11: no Python, no mlx_lm, no download); the download's proxy is a
 * fake egress, so nothing here reaches the network. Temp home only.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { realSpawner, setSpawner, type SpawnDone, type Spawned, type SpawnLine, type SpawnOpts, type Spawner } from '../engine/exec.js';
import { subscribe } from '../engine/events.js';
import { paths } from '../engine/home.js';
import { entries } from '../engine/ledger.js';
import { hostAllowed, type Egress } from '../engine/market/egress.js';
import type { LoraData, LoraExample, LoraRun, LoraSkip } from '../engine/school/lora.js';
import {
  adapterIntact,
  downloadBase,
  HF_HOSTS,
  loraBaseDir,
  LORA_FAIL_CAP,
  loraRuns,
  countTokens,
  readUsable,
  setEgressStarter,
  setLessonRefs,
  setLoraDataBuilder,
  setTokenCounter,
  VALID_MIN,
  stopDownload,
  trainedAdapter,
  trainLora,
} from '../engine/school/lora.js';
import { schoolView } from '../engine/school/api.js';
import { startSchool } from '../engine/school/tick.js';
import { liveTrains, pauseAll, setGate } from '../engine/school/trainer.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { LORA, LORA_DATA_FORMAT } from '../shared/school-rules.js';
import type { GateState, SchoolSettings } from '../shared/types.js';
import { setUp, tearDown, tempDir } from './guild-fixtures.js';

/** 03:00 local on 12 November 2026: inside the window. */
const NIGHT = new Date(2026, 10, 12, 3, 0).getTime();
const BASE_REPO = 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit';
const KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'HF_TOKEN'];

interface Fake {
  cmd: string;
  args: string[];
  opts: SpawnOpts;
  kills: string[];
  push(line: string): void;
  end(code: number | null, signal?: string | null): void;
}

let spawned: Fake[];
let saved: Record<string, string | undefined>;
let built: Array<{ now: number; check: boolean | undefined }>;
let skips: Partial<Record<LoraSkip, number>> = {};
let examples: number;
let stages: Array<{ stage: string; hosts: string[] }>;
let egressClosed: number;

const fakeSpawner: Spawner = (cmd, args, opts): Spawned => {
  const buffered: SpawnLine[] = [];
  const waiting: Array<(r: IteratorResult<SpawnLine>) => void> = [];
  let closed = false;
  let resolveDone!: (d: SpawnDone) => void;
  const done = new Promise<SpawnDone>((r) => {
    resolveDone = r;
  });
  const f: Fake = {
    cmd,
    args,
    opts,
    kills: [],
    push(line) {
      const w = waiting.shift();
      if (w) w({ value: { stream: 'stdout', line }, done: false });
      else buffered.push({ stream: 'stdout', line });
    },
    end(code, signal = null) {
      if (closed) return;
      closed = true;
      for (const w of waiting.splice(0)) w({ value: undefined, done: true });
      resolveDone({ code, signal });
    },
  };
  spawned.push(f);
  const lines: AsyncIterable<SpawnLine> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const l = buffered.shift();
        if (l) return Promise.resolve({ value: l, done: false });
        if (closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => waiting.push(r));
      },
    }),
  };
  return { pid: 4242, lines, kill: (sig = 'SIGTERM') => f.kills.push(sig), done };
};

/** What the token counter was asked, in order. */
let counted: Array<{ model: string; files: string[] }>;
/** A line holding this is 9000 tokens in the fake tokenizer; any other is 40. */
const LONG = 'LONG-IN-ITS-OWN-TOKENIZER';
/** The base's own tokenizer, faked: no Python and no tokenizer file. */
async function fakeCounter(o: { model: string; files: string[] }): Promise<Array<Array<number | null>>> {
  counted.push({ model: o.model, files: [...o.files] });
  return o.files.map((f) =>
    readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => (l.includes(LONG) ? 9000 : 40)),
  );
}

function ok(): GateState {
  return { kind: 'heavy', ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' };
}

function school(p: Partial<SchoolSettings>): void {
  patchSettings({ school: { ...getSettings().school, ...p } });
}

/** A file standing in for the trainer's Python; never run. */
function fakePython(): string {
  const p = join(tempDir, 'venv', 'bin', 'python');
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, '#!/bin/sh\nexit 99\n');
  chmodSync(p, 0o755);
  return p;
}

/** A whole safetensors file as mlx-lm writes one: two F32 tensors of `n` values, filled with `fill`. */
function safetensors(n: number, fill = 1): Buffer {
  const header = JSON.stringify({ __metadata__: { format: 'mlx' }, 'a.lora_a': { dtype: 'F32', shape: [n], data_offsets: [0, 4 * n] }, 'a.lora_b': { dtype: 'F32', shape: [n, 1], data_offsets: [4 * n, 8 * n] } });
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(Buffer.byteLength(header)));
  const data = Buffer.alloc(8 * n);
  for (let i = 0; i < 2 * n; i++) data.writeFloatLE(fill, 4 * i);
  return Buffer.concat([len, Buffer.from(header), data]);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** The base model as a finished download leaves it: its config on disk and the setting on. */
function baseReady(): void {
  mkdirSync(loraBaseDir(), { recursive: true });
  writeFileSync(join(loraBaseDir(), 'config.json'), '{"model_type":"qwen2"}\n');
  school({ baseModelReady: true });
}

/** A dataset of `examples` chats, written where buildLoraData writes, the newest 10% held for validation. */
async function fakeData(now: number, o: { check?: boolean } = {}): Promise<LoraData> {
  built.push({ now, check: o.check });
  const all: LoraExample[] = Array.from({ length: examples }, (_, i) => ({
    repo: 'acme/widgets',
    ref: `commit:${String(i).padStart(40, '0')}`,
    sha: String(i).padStart(40, '0'),
    at: new Date(NIGHT - (examples - i) * 3_600_000).toISOString(),
    kind: 'source',
    tokens: 40,
    messages: [
      { role: 'system', content: 'Reply with JSON only.' },
      { role: 'user', content: `change ${i}` },
      { role: 'assistant', content: '{"action":"answer","answer":{"edits":[]}}' },
    ],
  }));
  const dir = join(paths().school, 'lora', 'data');
  mkdirSync(dir, { recursive: true });
  const nValid = all.length ? Math.max(1, Math.round(all.length * 0.1)) : 0;
  const line = (e: LoraExample) => `${JSON.stringify({ messages: e.messages })}\n`;
  writeFileSync(join(dir, 'train.jsonl'), all.slice(0, all.length - nValid).map(line).join(''));
  writeFileSync(join(dir, 'valid.jsonl'), all.slice(all.length - nValid).map(line).join(''));
  const skipped = { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0, ...skips };
  const verified = all.length + Object.values(skipped).reduce((a, b) => a + b, 0);
  return { examples: all, skipped, verified, kinds: { source: all.length, tests: 0, explore: 0, lesson: 0 }, split: { changes: 0, parts: 0 }, duplicates: 0, path: join(dir, 'train.jsonl'), validPath: join(dir, 'valid.jsonl'), failed: {} };
}

function fakeEgress(): Egress {
  return {
    port: 54321,
    token: 'tok123',
    setStage(stage, hosts) {
      stages.push({ stage, hosts: [...hosts] });
    },
    onRefused() {
      return () => {};
    },
    async close() {
      egressClosed++;
    },
  };
}

function command(f: Fake): { id: number; cmd: string; args: string[]; start: number; of: number; repo?: string; dir?: string } {
  return JSON.parse(String(f.opts.stdin).trim());
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Ends a lora_train child as school.py would after `step` steps, with `saved` the last step written. */
function finish(f: Fake, step: number, saved: number, o: { stopped?: boolean; ok?: boolean } = {}): void {
  f.push(JSON.stringify({ id: 1, step, of: LORA.iters }));
  f.push(JSON.stringify({ id: 1, saved }));
  if (o.ok === false) f.push(JSON.stringify({ id: 1, ok: false, error: 'MemoryError: out of memory' }));
  else f.push(JSON.stringify({ id: 1, ok: true, step, of: LORA.iters, stopped: o.stopped ?? false, adapter: 'x' }));
  f.end(0);
}

beforeEach(() => {
  setUp('school-lora-train');
  saved = Object.fromEntries(['PALIMPSEST_PYTHON', 'PALIMPSEST_SANDBOX', ...KEYS].map((k) => [k, process.env[k]]));
  process.env.PALIMPSEST_PYTHON = fakePython();
  for (const k of KEYS) process.env[k] = 'secret-value';
  spawned = [];
  built = [];
  // 225 training examples: three passes over them is over LORA.iters, so a run takes the cap's 600 steps
  examples = 250;
  skips = {};
  stages = [];
  egressClosed = 0;
  setSpawner(fakeSpawner);
  setGate(async (kind) => ({ ...ok(), kind }));
  setLoraDataBuilder(fakeData);
  counted = [];
  setTokenCounter(fakeCounter);
  setEgressStarter(async () => fakeEgress());
  school({ enabled: true });
});

afterEach(async () => {
  await pauseAll('the test ended');
  stopDownload();
  for (const f of spawned) f.end(null, 'SIGKILL');
  await flush();
  setGate(null);
  setLoraDataBuilder(null);
  setTokenCounter(null);
  setEgressStarter(null);
  setSpawner(realSpawner);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await tearDown();
});

test('training is refused until the base is downloaded', async () => {
  const r = await trainLora(NIGHT);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, 'The base model is not downloaded');
  assert.equal(spawned.length, 0);
  assert.equal(built.length, 0, 'no data is built for a train that cannot run');

  // the setting alone is not enough: the files must be there
  school({ baseModelReady: true });
  const missing = await trainLora(NIGHT);
  assert.equal(missing.status, 'refused');
  assert.equal(missing.reason, 'The base model is not downloaded');
  assert.equal(spawned.length, 0);
  assert.deepEqual(loraRuns(), []);
});

test('refused under 100 examples with the count', async () => {
  baseReady();
  examples = 99;
  const r = await trainLora(NIGHT);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, '99 of 100 verified changes');
  assert.equal(spawned.length, 0);
  assert.deepEqual(loraRuns(), []);
  assert.deepEqual(built, [{ now: NIGHT, check: true }], 'the data is built with the gated test checks on');

  examples = 0;
  assert.equal((await trainLora(NIGHT)).reason, '0 of 100 verified changes');
});

test('the train reads the gate at the time the data build ended, not when the pass began (Dec 3)', async () => {
  // Dec 3: the build's test checks can take hours; a train begun on the pass's start time read the window as open after it closed.
  baseReady();
  const HOURS = 5 * 60 * 60 * 1000;
  const asked: number[] = [];
  setGate(async (kind, now) => {
    asked.push(now);
    return now - NIGHT >= HOURS ? { ...ok(), kind, ok: false, reason: 'outside the training window', inWindow: false } : { ...ok(), kind };
  });
  let spent = 0;
  const realNow = Date.now.bind(Date);
  mock.method(Date, 'now', () => realNow() + spent);
  setLoraDataBuilder(async (now, o) => {
    spent += HOURS;
    return fakeData(now, o);
  });
  let r: Awaited<ReturnType<typeof trainLora>>;
  try {
    r = await trainLora(NIGHT);
  } finally {
    mock.restoreAll();
  }
  assert.equal(r.status, 'waiting', 'the window closed while the data was built');
  assert.equal(r.reason, 'outside the training window');
  assert.equal(spawned.length, 0, 'nothing is spawned outside the window');
  assert.ok(asked.at(-1)! - NIGHT >= HOURS, `the last gate read is after the build: ${asked.map((t) => t - NIGHT).join(', ')}`);
});

test('another base (Stage 3) trains in its own folder at its own sequence, apart from A\'s runs, and is never served', async () => {
  baseReady();
  examples = 150;
  const cDir = join(paths().school, 'lora', 'bases', 'c');
  const C = { id: 'c', dir: cDir, repo: 'mlx-community/Devstral-Small-2-24B-Instruct-2512-4bit', maxSeq: 4096, gb: 15.1 };
  assert.equal((await trainLora(NIGHT, { base: C })).reason, 'The base model is not downloaded', 'C without its files is refused');
  mkdirSync(cDir, { recursive: true });
  writeFileSync(join(cDir, 'config.json'), '{}');
  // one example in five is too long for 4096: it is left out of C's copy, never cut short
  const realData = fakeData;
  setLoraDataBuilder(async (now, o) => {
    const d = await realData(now, o);
    const long = { messages: [{ role: 'user', content: 'x'.repeat(4096 * 3) }] };
    const lines = readFileSync(d.path, 'utf8').split('\n').filter(Boolean);
    writeFileSync(d.path, lines.map((l, i) => (i % 5 === 0 ? JSON.stringify(long) : l)).join('\n') + '\n');
    return d;
  });
  const p = trainLora(NIGHT, { base: C });
  await flush();
  assert.equal(spawned.length, 1);
  const run = loraRuns()[0];
  assert.equal(run.baseId, 'c');
  assert.equal(run.base, C.repo);
  const args = command(spawned[0]).args;
  assert.equal(flag(args, '--model'), cDir);
  assert.equal(flag(args, '--max-seq-length'), '4096');
  const kept = readFileSync(join(paths().school, 'lora', 'adapters', run.id, 'data', 'train.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.ok(kept.every((l) => !l.includes('xxxx')), 'no example over 4096 is kept');
  assert.equal(run.examples, kept.length + 15);
  finish(spawned[0], run.iters, run.iters);
  const done = await p;
  assert.equal(done.status, 'trained');
  // A's train finds no run of its own, and C's adapter is never offered to the graduates' server
  assert.equal(trainedAdapter(), null);
  const a = trainLora(NIGHT);
  await flush();
  assert.equal(spawned.length, 2, 'A starts its own LoRA');
  const aRun = loraRuns().find((r) => r.baseId === undefined)!;
  assert.ok(aRun, 'the run of A carries no baseId, as before');
  assert.equal(flag(command(spawned[1]).args, '--model'), loraBaseDir());
  finish(spawned[1], aRun.iters, aRun.iters);
  await a;
});

test('the argv carries --max-seq-length 8192, the ruling\'s flags, the trainer profile and HF_HUB_OFFLINE', async () => {
  delete process.env.PALIMPSEST_SANDBOX;
  baseReady();
  // 90 training examples: three passes over them are 270 steps, under the cap of 600 (Dec 3)
  examples = LORA.min;
  const p = trainLora(NIGHT);
  await flush();
  assert.equal(spawned.length, 1);
  const f = spawned[0];
  const run = loraRuns()[0];
  assert.ok(run, 'the run is recorded before it trains');
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  const data = join(dir, 'data');

  // the trainer profile wraps school.py
  assert.equal(f.cmd, '/usr/bin/sandbox-exec');
  assert.equal(f.args[0], '-f');
  assert.equal(f.args[1], join(paths().school, 'ctl', 'trainer.sb'));
  assert.ok(f.args[3].endsWith(join('trainer', 'school.py')));

  const c = command(f);
  assert.equal(c.cmd, 'lora_train');
  assert.equal(c.start, 0);
  assert.equal(c.of, 270);
  assert.equal(run.iters, 270);
  assert.equal(run.trainExamples, 90);
  assert.deepEqual(c.args, [
    '--model', loraBaseDir(),
    '--train',
    '--data', data,
    '--fine-tune-type', 'lora',
    '--num-layers', '16',
    '--batch-size', '1',
    '--iters', '270',
    '--learning-rate', '1e-5',
    '--max-seq-length', '8192',
    '--mask-prompt',
    '--grad-checkpoint',
    '--save-every', '50',
    // the validation loss of each save's weights, on at most 25 batches (Dec 3)
    '--steps-per-eval', '50',
    '--val-batches', '25',
    // the loss of every step, so a step that goes NaN stops the train at once (Dec 3)
    '--steps-per-report', '1',
    '--adapter-path', dir,
  ]);

  // the run trains on its own copy of the data, so a resume trains on the same examples
  const train = readFileSync(join(data, 'train.jsonl'), 'utf8').trim().split('\n');
  const valid = readFileSync(join(data, 'valid.jsonl'), 'utf8').trim().split('\n');
  assert.equal(train.length, 90);
  assert.equal(valid.length, 10);
  assert.ok(valid.length >= LORA.batch, 'LORA.min keeps the validation set at least a batch');

  assert.equal(f.opts.env?.HF_HUB_OFFLINE, '1');
  assert.equal(f.opts.clearEnv, true);
  for (const k of [...KEYS, 'HTTPS_PROXY', 'HF_HUB_DISABLE_XET']) assert.equal(f.opts.env?.[k], undefined, k);

  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16));
  finish(f, 270, 270);
  const r = await p;
  assert.equal(r.status, 'trained');
  assert.equal(r.train?.kind, 'lora');
  assert.equal(r.lora?.saved, 270);
  // no validation loss was read (a trainer from before Dec 3): the last checkpoint is served, and says so
  assert.deepEqual(r.lora?.adapter, { step: 270, valLoss: null, chosen: 'last' });
  assert.equal(r.lora?.best, null);
  assert.deepEqual(trainedAdapter(), { id: run.id, path: dir, file: join(dir, 'adapters.safetensors'), base: 'a' });
  // a trained adapter is not trained again
  const again = await trainLora(NIGHT + 60_000);
  assert.equal(again.status, 'trained');
  assert.equal(spawned.length, 1);
});

test('a pause at step 230 resumes with --resume-adapter-file adapters.safetensors and --iters 370 and records optimizerReset', async () => {
  baseReady();
  const first = trainLora(NIGHT);
  await flush();
  const f = spawned[0];
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  // what school.py leaves on disk at a save
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16));
  f.push(JSON.stringify({ id: 1, step: 200, of: 600 }));
  f.push(JSON.stringify({ id: 1, saved: 200 }));
  f.push(JSON.stringify({ id: 1, step: 230, of: 600 }));
  await flush();
  await pauseAll('on battery');
  assert.deepEqual(f.kills, ['SIGTERM']);
  // school.py writes the step it reached on SIGTERM
  finish(f, 230, 230, { stopped: true });
  const paused = await first;
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reason, 'on battery');
  assert.equal(paused.train?.steps?.lost, 0);
  assert.equal(paused.lora?.saved, 230);
  assert.equal(loraRuns()[0].status, 'paused');

  const second = trainLora(NIGHT + 86_400_000);
  await flush();
  assert.equal(spawned.length, 2);
  assert.equal(built.length, 1, 'a resume trains on the data it started with');
  const c = command(spawned[1]);
  assert.equal(flag(c.args, '--resume-adapter-file'), join(dir, 'adapters.safetensors'));
  assert.equal(flag(c.args, '--iters'), '370');
  assert.equal(flag(c.args, '--adapter-path'), dir);
  assert.equal(c.start, 230);
  assert.equal(c.of, 600);

  const started = entries().filter((e) => e.kind === 'train.started');
  assert.equal(started.length, 2);
  assert.deepEqual((started[1].data as { lora?: unknown }).lora, { id: run.id, from: 230, iters: 370, optimizerReset: true });
  assert.deepEqual(loraRuns()[0].resumes, [{ at: new Date(NIGHT + 86_400_000).toISOString(), from: 230, iters: 370, optimizerReset: true }]);
  spawned[1].push(JSON.stringify({ id: 1, step: 240, of: 600 }));
  await flush();
  assert.equal(liveTrains()[0].steps?.optimizerReset, true, 'the resumed train says its optimiser restarted');

  finish(spawned[1], 600, 600);
  const done = await second;
  assert.equal(done.status, 'trained');
  assert.equal(done.train?.steps?.optimizerReset, true);
  assert.equal(done.lora?.optimizerReset, true);
});

test('a paused adapter is never evaluated', async () => {
  baseReady();
  const first = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16));
  spawned[0].push(JSON.stringify({ id: 1, step: 200, of: 600 }));
  spawned[0].push(JSON.stringify({ id: 1, saved: 200 }));
  spawned[0].push(JSON.stringify({ id: 1, step: 230, of: 600 }));
  await flush();
  await pauseAll('he is back');
  // SIGKILL came before school.py could save: the 30 steps since the last save are lost
  spawned[0].end(null, 'SIGKILL');
  const paused = await first;
  assert.equal(paused.status, 'paused');
  assert.equal(paused.train?.steps?.lost, 30);
  assert.equal(paused.lora?.saved, 200);
  assert.ok(existsSync(join(dir, 'adapters.safetensors')), 'the half-trained adapter is on disk');
  assert.equal(trainedAdapter(), null, 'and is never offered for evaluation');

  // a run that exits 0 but answers an error is not trained either
  const second = trainLora(NIGHT + 86_400_000);
  await flush();
  assert.equal(flag(command(spawned[1]).args, '--iters'), '400');
  finish(spawned[1], 600, 600, { ok: false });
  const failed = await second;
  assert.equal(failed.status, 'failed');
  assert.match(failed.reason ?? '', /MemoryError/);
  assert.equal(trainedAdapter(), null);
});

test('a run marked trained whose adapter is not finite is failed and trained again, never kept as done (Dec 4)', async () => {
  baseReady();
  const first = trainLora(NIGHT);
  await flush();
  finish(spawned[0], 600, 600);
  assert.equal((await first).status, 'trained');
  const run = loraRuns()[0];
  // a record from before the finite checks: it says trained, but every weight it serves is NaN
  writeFileSync(join(paths().school, 'lora', 'adapters', run.id, 'adapters.safetensors'), safetensors(16, NaN));
  const next = trainLora(NIGHT + 86_400_000);
  await flush();
  assert.equal(spawned.length, 2, 'a new LoRA trains');
  const old = loraRuns().find((r) => r.id === run.id);
  assert.equal(old?.status, 'failed');
  assert.match(old?.reason ?? '', /not finite/);
  finish(spawned[1], 600, 600);
  assert.equal((await next).status, 'trained');
});

test('after two failed LoRA runs on the same data the next night trains nothing and his Brief says so; new data may try again', async () => {
  baseReady();
  for (let i = 0; i < LORA_FAIL_CAP; i++) {
    const p = trainLora(NIGHT + i * 86_400_000);
    await flush();
    finish(spawned[i], 600, 600, { ok: false });
    assert.equal((await p).status, 'failed');
  }
  assert.equal(new Set(loraRuns().map((r) => r.dataHash)).size, 1, 'both runs trained on the same data');
  assert.ok(loraRuns().every((r) => r.dataFormat === LORA_DATA_FORMAT), 'a new run records the data\'s edit shape (Dec 21)');
  const held = await trainLora(NIGHT + LORA_FAIL_CAP * 86_400_000);
  assert.equal(held.status, 'refused');
  assert.match(held.reason ?? '', /failed 2 times on the same data/);
  assert.equal(spawned.length, LORA_FAIL_CAP, 'nothing was started');
  // the note reaches the Brief once, however many nights it is refused
  await trainLora(NIGHT + (LORA_FAIL_CAP + 1) * 86_400_000);
  const notes = entries().filter((e) => e.kind === 'run.note' && /LoRA/.test(String((e.data as { note?: unknown }).note)));
  assert.equal(notes.length, 1);
  // a new verified change is new data: one more try
  examples = LORA.min + 1;
  const fresh = trainLora(NIGHT + 9 * 86_400_000);
  await flush();
  assert.equal(spawned.length, LORA_FAIL_CAP + 1);
  finish(spawned[LORA_FAIL_CAP], 600, 600, { ok: false });
  assert.equal((await fresh).status, 'failed');
});

test('adapterIntact reads the header and checks every tensor against the file length', () => {
  const p = join(tempDir, 'a.safetensors');
  const whole = safetensors(16);
  writeFileSync(p, whole);
  assert.equal(adapterIntact(p), true);
  for (const cut of [whole.length - 1, whole.length - 64, 40, 7, 0]) {
    writeFileSync(p, whole.subarray(0, cut));
    assert.equal(adapterIntact(p), false, `cut at ${cut}`);
  }
  writeFileSync(p, Buffer.concat([whole, Buffer.from([0])]));
  assert.equal(adapterIntact(p), false, 'a byte too many');
  // a header whose sizes do not match its shapes
  const bad = Buffer.from(whole);
  bad.write('[17]', bad.indexOf('[16]'));
  writeFileSync(p, bad);
  assert.equal(adapterIntact(p), false, 'a shape that does not fit its range');
  assert.equal(adapterIntact(join(tempDir, 'missing.safetensors')), false);
});

test('a torn adapter resumes from the last whole copy and its step, counting the difference as lost', async () => {
  baseReady();
  const first = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  const good = safetensors(16, 2);
  writeFileSync(join(dir, 'adapters.safetensors'), good);
  spawned[0].push(JSON.stringify({ id: 1, step: 200, of: 600 }));
  spawned[0].push(JSON.stringify({ id: 1, saved: 200 }));
  await flush();
  assert.equal(loraRuns()[0].good, 200, 'the whole checkpoint at 200 is copied');
  await pauseAll('on battery');
  // the save at 250 was cut short by the SIGKILL: the file is torn though its saved line came
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 3).subarray(0, 100));
  spawned[0].push(JSON.stringify({ id: 1, step: 250, of: 600 }));
  spawned[0].push(JSON.stringify({ id: 1, saved: 250 }));
  spawned[0].end(null, 'SIGKILL');
  const paused = await first;
  assert.equal(paused.lora?.saved, 250);
  assert.equal(paused.lora?.good, 200, 'a torn checkpoint never becomes the good copy');

  const second = trainLora(NIGHT + 86_400_000);
  await flush();
  const c = command(spawned[1]);
  assert.equal(c.start, 200);
  assert.equal(flag(c.args, '--iters'), '400');
  assert.equal(flag(c.args, '--resume-adapter-file'), join(dir, 'adapters.safetensors'));
  assert.deepEqual(readFileSync(join(dir, 'adapters.safetensors')), good, 'the last whole copy is put back before the resume');
  assert.deepEqual(loraRuns()[0].torn, [{ at: new Date(NIGHT + 86_400_000).toISOString(), saved: 250, from: 200, lost: 50 }]);
  assert.equal(loraRuns()[0].saved, 200);
  finish(spawned[1], 600, 600);
  assert.equal((await second).status, 'trained');
});

test('a loss that is not a number fails the LoRA as diverged, and only a finite checkpoint becomes its good copy (Dec 3)', async () => {
  // lora-66f6304a: finite at step 50, every weight NaN by step 100, and it trained on to 600 and was raced
  baseReady();
  const p = trainLora(NIGHT);
  await flush();
  const f = spawned[0];
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 0.01));
  f.push(JSON.stringify({ id: 1, loss: 1.25, iteration: 50 }));
  f.push(JSON.stringify({ id: 1, step: 50, of: 600 }));
  f.push(JSON.stringify({ id: 1, saved: 50 }));
  await flush();
  assert.equal(loraRuns()[0].good, 50, 'the finite checkpoint at 50 is the good copy');
  // the loss goes NaN at step 73 (JSON has no NaN: school.py writes it as a string)
  f.push(JSON.stringify({ id: 1, loss: 'nan', iteration: 73 }));
  await flush();
  // the trainer stops itself; mlx-lm still writes the weights it ended with, which are NaN
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, NaN));
  f.push(JSON.stringify({ id: 1, saved: 73 }));
  f.push(JSON.stringify({ id: 1, ok: true, step: 73, of: 600, stopped: false, diverged: { iteration: 73, loss: 'nan' }, adapter: 'x' }));
  f.end(0);
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /^diverged: the training loss was nan at step 73/);
  assert.match(r.reason ?? '', /step 50/, 'the reason names the last finite checkpoint');
  const after = loraRuns()[0];
  assert.equal(after.status, 'failed');
  assert.equal(after.good, 50, 'a NaN checkpoint never becomes the good copy');
  assert.deepEqual(after.diverged, { step: 73, loss: 'nan', good: 50 });
  assert.equal(after.lastLoss?.step, 50, 'the last finite loss is kept');
  assert.equal(trainedAdapter(), null);
});

test('a loss that is not a number stops the train from the engine too, so a trainer that does not stop itself cannot run on (Dec 3)', async () => {
  baseReady();
  const p = trainLora(NIGHT);
  await flush();
  const f = spawned[0];
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 0.01));
  f.push(JSON.stringify({ id: 1, loss: 1.25, iteration: 50 }));
  f.push(JSON.stringify({ id: 1, saved: 50 }));
  await flush();
  assert.deepEqual(f.kills, []);
  // a stale school.py (from before d308e2f) reports the NaN loss and goes on training
  f.push(JSON.stringify({ id: 1, loss: 'nan', iteration: 60 }));
  await flush();
  assert.deepEqual(f.kills, ['SIGTERM'], 'the engine stops it at the first loss that is not finite');
  f.push(JSON.stringify({ id: 1, loss: 'nan', iteration: 61 }));
  await flush();
  assert.deepEqual(f.kills, ['SIGTERM'], 'once');
  finish(f, 61, 61, { stopped: true });
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /^diverged: the training loss was nan at step 60/);
  assert.deepEqual(loraRuns()[0].diverged, { step: 60, loss: 'nan', good: 50 });
});

test('a checkpoint that is not finite stops the train and fails it as diverged, even when no loss line came (Dec 3)', async () => {
  baseReady();
  const p = trainLora(NIGHT);
  await flush();
  const f = spawned[0];
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 0.01));
  f.push(JSON.stringify({ id: 1, step: 50, of: 600 }));
  f.push(JSON.stringify({ id: 1, saved: 50 }));
  await flush();
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, Infinity));
  f.push(JSON.stringify({ id: 1, step: 100, of: 600 }));
  f.push(JSON.stringify({ id: 1, saved: 100 }));
  await flush();
  assert.deepEqual(f.kills, ['SIGTERM'], 'the engine stops a train whose checkpoint is not finite');
  finish(f, 101, 101, { stopped: true });
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /^diverged: the checkpoint at step 100 is not finite/);
  assert.deepEqual(loraRuns()[0].diverged, { step: 100, loss: null, good: 50 });
  assert.deepEqual(loraRuns()[0].pauses, [], 'a divergence is not a pause');
  // a failed LoRA is never resumed: the next night starts a new one
  const next = trainLora(NIGHT + 86_400_000);
  await flush();
  assert.equal(command(spawned[1]).start, 0);
  assert.notEqual(loraRuns().at(-1)?.id, run.id);
  finish(spawned[1], 600, 600, { ok: false });
  await next;
});

/** What school.py writes at a save: the checkpoint on disk, then the validation loss read on it (when one was), then its saved line. */
async function save(f: Fake, dir: string, step: number, weights: Buffer, val: number | string | null): Promise<void> {
  writeFileSync(join(dir, 'adapters.safetensors'), weights);
  if (val !== null) f.push(JSON.stringify({ id: 1, val_loss: val, iteration: step }));
  f.push(JSON.stringify({ id: 1, saved: step }));
  // the engine reads the checkpoint as its line comes, before the next save rewrites it
  await flush();
}

test('a LoRA takes min(600, 3 x its training examples) steps (Dec 3)', async () => {
  baseReady();
  examples = 150; // 135 training examples: 405 steps
  const p = trainLora(NIGHT);
  await flush();
  const c = command(spawned[0]);
  assert.equal(flag(c.args, '--iters'), '405');
  assert.equal(c.of, 405);
  assert.equal(loraRuns()[0].iters, 405);
  assert.equal(loraRuns()[0].trainExamples, 135);
  finish(spawned[0], 405, 405);
  assert.equal((await p).status, 'trained');
});

test('a LoRA on 225 training examples takes the cap, 600 steps, not 675 (Dec 3)', async () => {
  baseReady();
  const p = trainLora(NIGHT);
  await flush();
  assert.equal(flag(command(spawned[0]).args, '--iters'), '600');
  assert.equal(loraRuns()[0].trainExamples, 225);
  finish(spawned[0], 600, 600);
  assert.equal((await p).status, 'trained');
});

test('the adapter served and raced is the checkpoint with the lowest validation loss, labelled by its step; the last is kept beside it (Dec 3)', async () => {
  baseReady();
  examples = LORA.min; // 270 steps
  const p = trainLora(NIGHT);
  await flush();
  const f = spawned[0];
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  const checkpoints: unknown[] = [];
  const off = subscribe((e) => {
    if (e.type === 'lora.checkpoint') checkpoints.push(e.data);
  });
  // mlx-lm's speed and memory ride on the loss lines (the spec's 1.8)
  f.push(JSON.stringify({ id: 1, loss: 1.9, iteration: 10, tokens_per_second: 480.5, trained_tokens: 9000, peak_memory: 21.3 }));
  await save(f, dir, 50, safetensors(16, 1), 2.0);
  await save(f, dir, 100, safetensors(16, 2), 1.5);
  off();
  // each checkpoint reaches the school screen with its validation loss and the best so far
  assert.deepEqual(checkpoints, [
    { lora: { id: run.id }, step: 50, valLoss: 2.0, best: { step: 50, valLoss: 2.0 }, of: 270 },
    { lora: { id: run.id }, step: 100, valLoss: 1.5, best: { step: 100, valLoss: 1.5 }, of: 270 },
  ]);
  // a lower loss on a torn checkpoint is never the best: its weights are not whole
  await save(f, dir, 150, safetensors(16, 3).subarray(0, 100), 0.5);
  // (weights that are not finite stop the train as diverged: that is the diverged tests' case)
  await save(f, dir, 200, safetensors(16, 4), 1.6);
  await save(f, dir, 250, safetensors(16, 5), 1.8);
  f.push(JSON.stringify({ id: 1, loss: 1.2, iteration: 260, tokens_per_second: 500, trained_tokens: 20000, peak_memory: 21.1 }));
  await flush();
  assert.deepEqual(loraRuns()[0].best, { step: 100, valLoss: 1.5 }, 'the best so far is recorded as it is found');
  assert.deepEqual(readFileSync(join(paths().school, 'ctl', 'lora', `${run.id}.best.safetensors`)), safetensors(16, 2), 'and copied where the trainer cannot write');
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 6));
  f.push(JSON.stringify({ id: 1, val_loss: 1.9, iteration: 270 }));
  finish(f, 270, 270);
  const r = await p;
  assert.equal(r.status, 'trained');
  const after = loraRuns()[0];
  assert.deepEqual(after.checkpoints, [
    { step: 50, valLoss: 2.0 },
    { step: 100, valLoss: 1.5 },
    { step: 150, valLoss: 0.5 },
    { step: 200, valLoss: 1.6 },
    { step: 250, valLoss: 1.8 },
    { step: 270, valLoss: 1.9 },
  ]);
  assert.deepEqual(after.adapter, { step: 100, valLoss: 1.5, chosen: 'best' });
  const served = trainedAdapter();
  assert.equal(served?.id, run.id);
  assert.deepEqual(readFileSync(served!.file), safetensors(16, 2), 'what is served and raced is the step-100 checkpoint');
  assert.deepEqual(readFileSync(join(dir, 'adapters.last.safetensors')), safetensors(16, 6), 'the last checkpoint is kept beside it');
  assert.deepEqual(after.perf, [{ train: r.train!.id, tokensPerSecond: 500, trainedTokens: 20000, peakMemoryGB: 21.3 }]);
  // the school view carries the newest LoRA whole for the screen: its steps, its best, no race yet; the server down
  const v = await schoolView(NIGHT);
  assert.deepEqual(v.lora.latest, { id: run.id, status: 'trained', reason: null, iters: 270, saved: 270, best: { step: 100, valLoss: 1.5 }, lastLoss: { step: 260, loss: 1.2 }, evaluation: null });
  assert.deepEqual(v.server, { up: false, adapterId: null });
});

test('the best checkpoint and the step cap hold across the 06:00 pause and the next night\'s resume (Dec 3)', async () => {
  baseReady();
  examples = LORA.min; // 270 steps
  const first = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  const f = spawned[0];
  await save(f, dir, 50, safetensors(16, 1), 1.4);
  await save(f, dir, 100, safetensors(16, 2), 1.6);
  f.push(JSON.stringify({ id: 1, step: 120, of: 270 }));
  await flush();
  await pauseAll('outside the training window');
  // the save SIGTERM forces reads no validation loss: the 10 seconds before SIGKILL are not enough
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 7));
  finish(f, 120, 120, { stopped: true });
  const paused = await first;
  assert.equal(paused.status, 'paused');
  assert.deepEqual(paused.lora?.best, { step: 50, valLoss: 1.4 });
  assert.deepEqual(paused.lora?.checkpoints?.at(-1), { step: 120, valLoss: null });

  // more verified changes by the next night change nothing: the run keeps its data and its cap
  examples = 400;
  const second = trainLora(NIGHT + 86_400_000);
  await flush();
  assert.equal(built.length, 1);
  const c = command(spawned[1]);
  assert.equal(c.start, 120);
  assert.equal(c.of, 270);
  assert.equal(flag(c.args, '--iters'), '150');
  await save(spawned[1], dir, 170, safetensors(16, 3), 1.8);
  await save(spawned[1], dir, 220, safetensors(16, 4), 1.5);
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 5));
  spawned[1].push(JSON.stringify({ id: 1, val_loss: 1.7, iteration: 270 }));
  finish(spawned[1], 270, 270);
  const done = await second;
  assert.equal(done.status, 'trained');
  assert.deepEqual(done.lora?.adapter, { step: 50, valLoss: 1.4, chosen: 'best' }, 'last night\'s step 50 is still the best');
  assert.deepEqual(readFileSync(trainedAdapter()!.file), safetensors(16, 1));
});

test('the download env has HF_HUB_DISABLE_XET=1 and an empty HF_TOKEN and its proxy allows only the Hugging Face hosts', async () => {
  const p = downloadBase();
  await flush();
  assert.equal(spawned.length, 1);
  const f = spawned[0];
  const c = command(f);
  assert.equal(c.cmd, 'download_base');
  assert.equal(c.repo, BASE_REPO);
  assert.equal(c.dir, loraBaseDir());

  const env = f.opts.env ?? {};
  assert.equal(f.opts.clearEnv, true);
  assert.equal(env.HF_HUB_DISABLE_XET, '1');
  assert.equal(env.HF_TOKEN, '');
  assert.ok(!('HF_HUB_OFFLINE' in env), 'HF_HUB_OFFLINE is unset for the download alone');
  assert.equal(env.HTTPS_PROXY, 'http://palimpsest:tok123@127.0.0.1:54321');
  for (const k of KEYS.filter((k) => k !== 'HF_TOKEN')) assert.equal(env[k], undefined, k);
  assert.ok(env.HF_HOME?.startsWith(paths().school), 'the hub cache is the Institute, not his');

  assert.deepEqual(HF_HOSTS, ['huggingface.co', 'cdn-lfs.huggingface.co', 'cdn-lfs-us-1.huggingface.co', 'cas-bridge.xethub.hf.co', 'us.aws.cdn.hf.co', 'eu.aws.cdn.hf.co', 'cdn-lfs-eu-1.huggingface.co']);
  assert.deepEqual(stages, [{ stage: 'install', hosts: HF_HOSTS }]);
  for (const host of HF_HOSTS) assert.ok(hostAllowed(host, stages[0].hosts), host);
  for (const host of ['pypi.org', 'api.anthropic.com', 'huggingface.co.evil.example', 'hf.co', 'xethub.hf.co', 'evil.cas-bridge.xethub.hf.co', 'cas-bridge.xethub.hf.co.evil.example', 'cdn.hf.co', 'evil.us.aws.cdn.hf.co', 'us.aws.cdn.hf.co.evil.example']) assert.ok(!hostAllowed(host, stages[0].hosts), host);

  // a second click while it runs starts nothing new
  const twice = downloadBase();
  await flush();
  assert.equal(spawned.length, 1);

  // what snapshot_download leaves, then the answer
  mkdirSync(loraBaseDir(), { recursive: true });
  writeFileSync(join(loraBaseDir(), 'config.json'), '{}\n');
  f.push(JSON.stringify({ id: 1, ok: true, dir: loraBaseDir() }));
  f.end(0);
  const r = await p;
  assert.equal(r.status, 'ready');
  assert.equal((await twice).status, 'ready');
  assert.equal(getSettings().school.baseModelReady, true);
  assert.equal(egressClosed, 1, 'the proxy is closed when the download ends');
  // ready: a later click downloads nothing
  assert.equal((await downloadBase()).status, 'ready');
  assert.equal(spawned.length, 1);
});

test('a failed download leaves the base not ready and says why', async () => {
  const p = downloadBase();
  await flush();
  spawned[0].push(JSON.stringify({ id: 1, ok: false, error: 'HTTPError: 403 Forbidden' }));
  spawned[0].end(0);
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /403/);
  assert.equal(getSettings().school.baseModelReady, false);
  assert.equal(egressClosed, 1);
});

test('only the download command\'s profile carries the proxy port; lora_train\'s has no outbound allow', async () => {
  delete process.env.PALIMPSEST_SANDBOX;
  const d = downloadBase();
  await flush();
  const dl = spawned[0];
  assert.equal(dl.cmd, '/usr/bin/sandbox-exec');
  const dlProfile = readFileSync(dl.args[1], 'utf8');
  assert.match(dlProfile, /\(allow network-outbound \(remote ip "localhost:54321"\)\)/);
  assert.equal(dlProfile.match(/allow network/g)?.length, 1, 'one outbound allow and no bind');
  mkdirSync(loraBaseDir(), { recursive: true });
  writeFileSync(join(loraBaseDir(), 'config.json'), '{}\n');
  dl.push(JSON.stringify({ id: 1, ok: true }));
  dl.end(0);
  assert.equal((await d).status, 'ready');

  const t = trainLora(NIGHT);
  await flush();
  const tr = spawned[1];
  assert.notEqual(tr.args[1], dl.args[1], 'the two profiles are separate files, so neither launch reads the other\'s');
  const trProfile = readFileSync(tr.args[1], 'utf8');
  assert.match(trProfile, /\(deny network\*\)/);
  assert.doesNotMatch(trProfile, /network-outbound/);
  assert.doesNotMatch(trProfile, /allow network/);
  assert.equal(tr.opts.env?.HTTPS_PROXY, undefined);
  finish(tr, 600, 600);
  assert.equal((await t).status, 'trained');
});

test('the nightly tick trains a LoRA once the base is ready, and tries a refused one once a night', async () => {
  const calls: number[] = [];
  let answer: { status: string } = { status: 'refused' };
  const s = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => ({ ...ok(), kind }),
    labels: () => ({ 'appraiser-pass': 0, 'appraiser-cost': 0, router: 0, durability: 0, triage: 0, taste: 0, master: 0 }),
    ask: () => [],
    act: async () => 0,
    resume: async () => null,
    sail: async () => null,
    lora: async (now) => {
      calls.push(now);
      return answer;
    },
  });
  try {
    await s.tick(NIGHT);
    assert.deepEqual(calls, [], 'no base, no try');
    baseReady();
    await s.tick(NIGHT + 600_000);
    assert.equal(calls.length, 1);
    // the tick hands the step its time plus what the pass has taken so far: within a second
    assert.ok(calls[0] >= NIGHT + 600_000 && calls[0] < NIGHT + 601_000);
    await s.tick(NIGHT + 1_200_000);
    assert.equal(calls.length, 1, 'a refusal is not tried again tonight');
    await s.tick(NIGHT + 86_400_000);
    assert.equal(calls.length, 2, 'the next night tries again');
    answer = { status: 'paused' };
    await s.tick(NIGHT + 86_400_000 + 600_000);
    assert.equal(calls.length, 2, 'the refusal holds for that night');
    await s.tick(NIGHT + 2 * 86_400_000);
    await s.tick(NIGHT + 2 * 86_400_000 + 600_000);
    assert.equal(calls.length, 4, 'a paused LoRA is resumed at a later tick the same night');
  } finally {
    s.stop();
  }
});

test('the LoRA and its sealed race come before the voyage, so a voyage that takes the whole window never starves them (Dec 2)', async () => {
  const order: string[] = [];
  const s = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => ({ ...ok(), kind }),
    labels: () => ({ 'appraiser-pass': 0, 'appraiser-cost': 0, router: 0, durability: 0, triage: 0, taste: 0, master: 0 }),
    ask: () => [],
    act: async () => 0,
    resume: async () => {
      order.push('resume');
      return null;
    },
    sail: async () => {
      order.push('sail');
      return null;
    },
    lora: async () => {
      order.push('lora');
      return { status: 'refused' };
    },
    graduate: async () => {
      order.push('graduate');
      return null;
    },
  });
  try {
    baseReady();
    await s.tick(NIGHT);
    assert.deepEqual(order, ['resume', 'graduate', 'lora', 'sail']);
  } finally {
    s.stop();
  }
});

test('the school view counts the examples trainLora would use, from the same build, and says when it was read', async () => {
  baseReady();
  examples = 25;
  skips = { 'no-edit': 50, 'not-unique': 22 };
  const now = NIGHT;
  const r = await trainLora(now);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, '25 of 100 verified changes');
  const l = (await schoolView(now)).lora;
  assert.equal(l.examples, 25, 'the screen counts what the trainer counts');
  assert.equal(l.verified, 97);
  assert.equal(l.skipped['no-edit'], 50);
  assert.equal(l.skipped['not-unique'], 22);
  assert.deepEqual(l.mix, { source: 25, tests: 0, explore: 0, lesson: 0, splitChanges: 0, parts: 0, duplicates: 0 }, 'what the examples are, from the same build');
  assert.equal(l.readAt, new Date(now).toISOString());
  assert.equal(l.stale, true, 'no connected repo has 97 verified changes now, so the stored count is older than the history');
});

// ---------------------------------------------------------------- Stage 5: bred children

/** The first line's LoRA, trained to the end on LORA.min examples (90 to train), as breeding's parent. */
async function trainedParent(): Promise<string> {
  baseReady();
  examples = LORA.min;
  const p = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  writeFileSync(join(paths().school, 'lora', 'adapters', run.id, 'adapters.safetensors'), safetensors(16));
  finish(spawned.at(-1)!, 270, 270);
  assert.equal((await p).status, 'trained');
  return run.id;
}

test('a mutant trains its own run on its parent\'s data with its genes, and the first line never takes it for its own (Stage 5)', async () => {
  const parent = await trainedParent();
  const child = { genome: 'g-00000000000000c1', parentLora: parent, lr: 3e-5, layers: 8, rank: 16, epochs: 1, testsShare: null, warm: false, seed: 5 };
  const p = trainLora(NIGHT, { child });
  await flush();
  assert.equal(spawned.length, 2);
  assert.equal(built.length, 1, 'no data is built for a child: it trains on its parent\'s copy');
  const run = loraRuns().find((r) => r.bred?.genome === child.genome)!;
  assert.ok(run);
  const c = command(spawned[1]) as ReturnType<typeof command> & { lora_parameters?: unknown };
  assert.equal(flag(c.args, '--learning-rate'), '3e-5');
  assert.equal(flag(c.args, '--num-layers'), '8');
  assert.equal(flag(c.args, '--iters'), '90', 'one epoch over 90 examples');
  assert.equal(flag(c.args, '--seed'), '5');
  assert.equal(flag(c.args, '--resume-adapter-file'), undefined, 'rank 16 does not line up with its parent: no warm start');
  assert.deepEqual(c.lora_parameters, { rank: 16, scale: 20, dropout: 0 });
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  assert.equal(readFileSync(join(dir, 'data', 'train.jsonl'), 'utf8'), readFileSync(join(paths().school, 'lora', 'adapters', parent, 'data', 'train.jsonl'), 'utf8'));
  assert.deepEqual(run.sealedArenas, loraRuns().find((r) => r.id === parent)!.sealedArenas);
  assert.equal(run.bred?.how, 'mutate');
  assert.deepEqual(run.bred?.parents, [parent]);

  // while the child trains, the first line's adapter is still its trained parent, and no second train starts
  assert.equal(trainedAdapter()?.id, parent);
  assert.equal((await trainLora(NIGHT + 1000)).status, 'waiting');
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 2));
  finish(spawned[1], 90, 90);
  const r = await p;
  assert.equal(r.status, 'trained');
  assert.equal(r.lora?.id, run.id);
  assert.equal(trainedAdapter()?.id, parent, 'the first line\'s newest is its own, never a bred child');
  // asked again it answers the run it made
  const again = await trainLora(NIGHT + 2000, { child });
  assert.equal(again.lora?.id, run.id);
  assert.equal(spawned.length, 2);
});

test('a mutant with its parent\'s rank and layers starts from its parent\'s adapter, and its data mix thins the tests (Stage 5)', async () => {
  const parent = await trainedParent();
  const child = { genome: 'g-00000000000000c2', parentLora: parent, lr: 1e-4, layers: 16, rank: 8, epochs: 2, testsShare: 0, warm: true, seed: 0 };
  const p = trainLora(NIGHT, { child });
  await flush();
  const run = loraRuns().find((r) => r.bred?.genome === child.genome)!;
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  const c = command(spawned[1]);
  assert.equal(flag(c.args, '--resume-adapter-file'), join(dir, 'warm.safetensors'));
  assert.deepEqual(readFileSync(join(dir, 'warm.safetensors')), readFileSync(join(paths().school, 'lora', 'adapters', parent, 'adapters.safetensors')));
  assert.equal(run.bred?.warmFrom, parent);
  spawned[1].end(1);
  await p;

  const { mixLines, isTestsLine, TESTS_DESCRIBE } = await import('../engine/school/lora.js');
  const t = (i: number) => JSON.stringify({ messages: [{ role: 'system', content: `${TESTS_DESCRIBE} more` }, { role: 'user', content: `t${i}` }] });
  const s = (i: number) => JSON.stringify({ messages: [{ role: 'system', content: 'Fix it.' }, { role: 'user', content: `s${i}` }] });
  const lines = [s(0), t(0), s(1), t(1), s(2), t(2), t(3), t(4)];
  assert.deepEqual(mixLines(lines, null), lines);
  assert.deepEqual(mixLines(lines, 0), [s(0), s(1), s(2)]);
  const half = mixLines(lines, 0.5);
  assert.equal(half.filter(isTestsLine).length, 3, 'tests thinned to the share, evenly');
  assert.equal(half.filter((l) => !isTestsLine(l)).length, 3);
  assert.equal(mixLines([s(0), s(1), t(0)], 0.5).length, 2, 'source thinned when tests are under their share');
});

test('a cross runs merge_adapters over its parents behind the heavy gate and is trained only on a whole, finite file, held out where both were (Stage 5)', async () => {
  const p1 = await trainedParent();
  const { mergeLoras, commonSealed } = await import('../engine/school/lora.js');
  // a second trained parent by hand, its data held out of a second arena too
  const p2 = 'lora-000000b2';
  const runs = join(paths().school, 'ctl', 'lora');
  const first = loraRuns().find((r) => r.id === p1)!;
  writeFileSync(join(runs, `${p2}.json`), JSON.stringify({ ...first, id: p2, sealedArenas: { ...first.sealedArenas, other: 'h' } }));
  mkdirSync(join(paths().school, 'lora', 'adapters', p2), { recursive: true });
  writeFileSync(join(paths().school, 'lora', 'adapters', p2, 'adapters.safetensors'), safetensors(16, 3));
  assert.deepEqual(commonSealed([{ sealedArenas: { x: '1', y: '2' } }, { sealedArenas: { x: '1', y: '3' } }]), { x: '1' });

  const p = mergeLoras({ genome: 'g-00000000000000c3', parents: [p1, p2], weights: [0.5, 0.5], method: 'ties', density: 0.5, seed: 9 }, NIGHT);
  await flush();
  const f = spawned.at(-1)!;
  const c = JSON.parse(String(f.opts.stdin).trim()) as { cmd: string; method: string; parents: Array<{ dir: string; weight: number }>; out: string; density: number };
  assert.equal(c.cmd, 'merge_adapters');
  assert.equal(c.method, 'ties');
  assert.equal(c.density, 0.5);
  assert.deepEqual(c.parents.map((x) => x.dir), [p1, p2].map((id) => join(paths().school, 'lora', 'adapters', id)));
  const run = loraRuns().find((r) => r.bred?.genome === 'g-00000000000000c3')!;
  assert.equal(c.out, join(paths().school, 'lora', 'adapters', run.id));
  writeFileSync(join(c.out, 'adapters.safetensors'), safetensors(16, 0.5));
  f.push(JSON.stringify({ id: 1, ok: true, method: 'ties', rank: 8, modules: 1, sha256: 'ab'.repeat(32), seconds: 1.5, stopped: false }));
  f.end(0);
  const r = await p;
  assert.equal(r.status, 'trained', r.reason ?? '');
  assert.equal(r.lora?.bred?.how, 'cross');
  assert.deepEqual(r.lora?.bred?.merge, { method: 'ties', weights: [0.5, 0.5], density: 0.5, rank: 8, sha256: 'ab'.repeat(32), seconds: 1.5 });
  assert.deepEqual(r.lora?.sealedArenas, first.sealedArenas, 'only the splits held out of both parents');
  assert.equal(trainedAdapter(run.id)?.id, run.id);
  assert.equal(trainedAdapter()?.id, p1);

  // a cross asked again answers the run it made; one that wrote no finite file fails
  assert.equal((await mergeLoras({ genome: 'g-00000000000000c3', parents: [p1, p2], weights: [0.5, 0.5], method: 'ties', density: 0.5, seed: 9 }, NIGHT)).lora?.id, run.id);
  const q = mergeLoras({ genome: 'g-00000000000000c4', parents: [p1, p2], weights: [0.5, 0.5], method: 'dare', density: 0.5, seed: 9 }, NIGHT);
  await flush();
  const g = spawned.at(-1)!;
  const out = (JSON.parse(String(g.opts.stdin).trim()) as { out: string }).out;
  writeFileSync(join(out, 'adapters.safetensors'), safetensors(16, NaN));
  g.push(JSON.stringify({ id: 1, ok: true, rank: 8, stopped: false }));
  g.end(0);
  assert.equal((await q).status, 'failed');
});

test('before any build the view has no read time and counts no examples', async () => {
  const l = (await schoolView(NIGHT)).lora;
  assert.equal(l.examples, 0);
  assert.equal(l.readAt, null);
  assert.equal(l.verified, null);
  assert.equal(l.mix, null);
});

test('Stage 6: a LoRA records the mix of its own copy of the data, a mutant counts the lines it kept, and the manifests stay out of the data folder', async () => {
  baseReady();
  examples = LORA.min + 2;
  // the built set's manifest names two of its training lines as passes: one of A's own family, one of C's
  const line = (i: number) => JSON.stringify({ messages: [{ role: 'system', content: 'Reply with JSON only.' }, { role: 'user', content: `change ${i}` }, { role: 'assistant', content: '{"action":"answer","answer":{"edits":[]}}' }] });
  const { lineKey } = await import('../engine/school/distil.js');
  writeFileSync(
    join(paths().school, 'lora', 'mix.json'),
    JSON.stringify({ mix: { verified: 100, self: 1, cross: 1, crossFrom: { c: 1 }, tasks: ['t1', 't2'], available: { self: 1, cross: 1 }, selfShare: 0.301 }, lines: { [lineKey(line(3))]: { from: 'self', base: 'a', lora: 'lora-0000000a', task: 't1' }, [lineKey(line(4))]: { from: 'cross', base: 'c', lora: 'lora-0000000c', task: 't2' } } }),
  );
  const p = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  assert.deepEqual(run.mix, { verified: 100, self: 1, cross: 1, crossFrom: { c: 1 }, tasks: ['t1', 't2'], available: { self: 1, cross: 1 }, selfShare: 0.301 });
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  assert.deepEqual(readdirSync(join(dir, 'data')).sort(), ['train.jsonl', 'valid.jsonl'], 'the trainer\'s data folder holds its two files alone');
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16));
  finish(spawned.at(-1)!, run.iters, run.iters);
  assert.equal((await p).status, 'trained');

  const child = { genome: 'g-00000000000000c6', parentLora: run.id, lr: 3e-5, layers: 8, rank: 16, epochs: 1, testsShare: null, warm: false, seed: 5 };
  const c = trainLora(NIGHT, { child });
  await flush();
  const kid = loraRuns().find((r) => r.bred?.genome === child.genome)!;
  assert.deepEqual({ verified: kid.mix?.verified, self: kid.mix?.self, cross: kid.mix?.cross, tasks: kid.mix?.tasks }, { verified: 100, self: 1, cross: 1, tasks: ['t1', 't2'] });
  spawned.at(-1)!.end(1);
  await c;
});

test('Stage 6: LORA.min counts verified changes alone, so 40 verified beside 60 passes is not trained; the draw takes the seed it is given', async () => {
  baseReady();
  examples = LORA.min;
  const line = (i: number) => JSON.stringify({ messages: [{ role: 'system', content: 'Reply with JSON only.' }, { role: 'user', content: `change ${i}` }, { role: 'assistant', content: '{"action":"answer","answer":{"edits":[]}}' }] });
  const { lineKey } = await import('../engine/school/distil.js');
  const lines: Record<string, object> = {};
  for (let i = 0; i < 60; i++) lines[lineKey(line(i))] = { from: 'self', base: 'a', lora: 'lora-0000000a', task: null };
  writeFileSync(join(paths().school, 'lora', 'mix.json'), JSON.stringify({ mix: { verified: 40, self: 60, cross: 0, crossFrom: {}, tasks: [] }, lines }));
  let seen: number | undefined;
  setLoraDataBuilder(async (now, o) => {
    seen = (o as { seed?: number }).seed;
    return fakeData(now, o);
  });
  const r = await trainLora(NIGHT, { seed: 9 });
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, `40 of ${LORA.min} verified changes, beside 60 local passes`);
  assert.equal(seen, 9);
  assert.equal(loraRuns().length, 0);
});

test('Dec 8: exploring examples are never counted as verified changes: 40 answers beside 60 first steps is not trained', async () => {
  baseReady();
  examples = LORA.min;
  setLoraDataBuilder(async (now, o) => {
    const d = await fakeData(now, o);
    // 60 of the training lines learn a read_file call instead of an answer
    const lines = readFileSync(d.path, 'utf8').split('\n').filter(Boolean);
    const out = lines.map((l, i) => (i < 60 ? l.replace('{\\"action\\":\\"answer\\",\\"answer\\":{\\"edits\\":[]}}', '{\\"action\\":\\"read_file\\",\\"args\\":{\\"file\\":\\"src/a.ts\\"}}') : l));
    assert.equal(out.filter((l) => l.includes('read_file')).length, 60);
    writeFileSync(d.path, out.map((l) => `${l}\n`).join(''));
    return d;
  });
  const r = await trainLora(NIGHT);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, `40 of ${LORA.min} verified changes, beside 60 first steps to find the file`);
  assert.equal(loraRuns().length, 0);
});

/** fakeData with the lines `long` picks (train first, then valid, by index) made long in the base's own tokenizer. */
function longData(long: { train?: (i: number) => boolean; valid?: (i: number) => boolean }, what = LONG): void {
  setLoraDataBuilder(async (now, o) => {
    const d = await fakeData(now, o);
    const mark = (file: string, pick?: (i: number) => boolean) => {
      if (!pick) return;
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      writeFileSync(file, lines.map((l, i) => (pick(i) ? l.replace('Reply with JSON only.', `Reply with JSON only. ${what}`) : l)).join('\n') + '\n');
    };
    mark(d.path, long.train);
    mark(d.validPath, long.valid);
    return d;
  });
}

test('an example over the base\'s maxSeq in its own tokenizer is left out before the train, and counted as too long (Dec 7)', async () => {
  // lora-f5ea2277 on Seed Coder: four prompts were over 8192 in its tokenizer though the byte estimate fit them; cut at 8192 they had no answer token and the loss went 0/0 at step 141
  baseReady();
  longData({ train: (i) => i % 50 === 0, valid: (i) => i === 3 });
  const p = trainLora(NIGHT);
  await flush();
  assert.equal(spawned.length, 1, 'the train starts on what fits');
  assert.deepEqual(counted, [{ model: loraBaseDir(), files: counted[0].files }], 'counted once, in this base\'s own folder');
  assert.equal(counted[0].files.length, 2);
  const run = loraRuns()[0];
  const data = (f: string) => readFileSync(join(paths().school, 'lora', 'adapters', run.id, 'data', f), 'utf8').split('\n').filter(Boolean);
  assert.equal(data('train.jsonl').length, 225 - 5);
  assert.equal(data('valid.jsonl').length, 25 - 1);
  assert.ok([...data('train.jsonl'), ...data('valid.jsonl')].every((l) => !l.includes(LONG)), 'nothing over 8192 is trained on');
  assert.equal(run.examples, 244);
  const usable = readUsable()!;
  assert.equal(usable.usable, 244);
  assert.equal(usable.skipped['too-long'], 6, 'the six count with the changes too long to train on');
  finish(spawned[0], run.iters, run.iters);
  await p;
});

test('nothing over the length leaves the data as it was built (Dec 7)', async () => {
  baseReady();
  const p = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  assert.equal(run.examples, 250);
  assert.equal(readUsable()!.skipped['too-long'], 0);
  finish(spawned[0], run.iters, run.iters);
  await p;
});

test('a base that trains shorter is counted against its own maxSeq (Dec 7)', async () => {
  baseReady();
  const cDir = join(paths().school, 'lora', 'bases', 'c');
  mkdirSync(cDir, { recursive: true });
  writeFileSync(join(cDir, 'config.json'), '{}');
  const C = { id: 'c', dir: cDir, repo: 'mlx-community/Devstral-Small-2-24B-Instruct-2512-4bit', maxSeq: 4096, gb: 15.1 };
  // 5000 tokens: inside A's 8192, over C's 4096
  const prior = fakeCounter;
  setTokenCounter(async (o) => (await prior(o)).map((c, fi) => c.map((n, i) => (fi === 0 && i < 7 ? 5000 : n))));
  const p = trainLora(NIGHT, { base: C });
  await flush();
  assert.equal(counted[0].model, cDir);
  const run = loraRuns()[0];
  assert.equal(run.examples, 243);
  finish(spawned[0], run.iters, run.iters);
  await p;
});

/**
 * fakeData with an exploring example (Dec 8) just before each answer `explore` picks (train first, then valid,
 * by the answer's index), as buildLoraData writes one, and the answers `long` picks made long.
 */
function exploreData(explore: { train?: (i: number) => boolean; valid?: (i: number) => boolean }, long: { train?: (i: number) => boolean; valid?: (i: number) => boolean } = {}, after?: (d: LoraData) => void): void {
  setLoraDataBuilder(async (now, o) => {
    const d = await fakeData(now, o);
    let added = 0;
    const rewrite = (file: string, pick?: (i: number) => boolean, longPick?: (i: number) => boolean) => {
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      const out: string[] = [];
      lines.forEach((l, i) => {
        if (pick?.(i)) {
          out.push(JSON.stringify({ messages: [{ role: 'system', content: 'Reply with JSON only.' }, { role: 'user', content: `find ${i}` }, { role: 'assistant', content: '{"action":"read_file","args":{"file":"src/a.ts"}}' }] }));
          added++;
        }
        out.push(longPick?.(i) ? l.replace('Reply with JSON only.', `Reply with JSON only. ${LONG}`) : l);
      });
      writeFileSync(file, out.map((x) => `${x}\n`).join(''));
    };
    rewrite(d.path, explore.train, long.train);
    rewrite(d.validPath, explore.valid, long.valid);
    const extra: LoraExample[] = Array.from({ length: added }, () => ({ ...d.examples[0], kind: 'explore' }));
    after?.(d);
    return { ...d, examples: [...d.examples, ...extra], kinds: { ...d.kinds, explore: added } };
  });
}

test('Dec 8: exploring examples never count toward the minimum, the validation minimum or the usable count', async () => {
  baseReady();
  examples = 99;
  exploreData({ train: (i) => i < 30 });
  let r = await trainLora(NIGHT);
  assert.equal(r.reason, `99 of ${LORA.min} verified changes`, 'the 30 exploring examples are not verified changes');
  assert.equal(readUsable()!.usable, 99);
  examples = 250;
  // nine validation answers fit, beside their exploring examples
  exploreData({ valid: () => true }, { valid: (i) => i < 16 });
  r = await trainLora(NIGHT);
  assert.equal(r.reason, `9 of ${VALID_MIN} validation examples fit 8192 tokens in the base's own tokenizer`);
  assert.equal(spawned.length, 0);
});

test('Dec 8: an answer too long in the base\'s tokenizer takes its exploring example out with it, counted once as too long', async () => {
  baseReady();
  examples = 250;
  exploreData({ train: (i) => i < 20 }, { train: (i) => i < 5 });
  const p = trainLora(NIGHT);
  await flush();
  assert.equal(spawned.length, 1);
  const run = loraRuns()[0];
  const lines = readFileSync(join(paths().school, 'lora', 'adapters', run.id, 'data', 'train.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 225 + 20 - 5 - 5, 'the five long answers and their five exploring examples are left out');
  assert.equal(lines.filter((l) => l.includes('read_file')).length, 15);
  assert.ok(!lines.includes(lines.find((l) => l.includes('"find 0"')) ?? '\0'));
  assert.equal(run.examples, 245, 'answers alone');
  const usable = readUsable()!;
  assert.equal(usable.usable, 245);
  assert.equal(usable.skipped['too-long'], 5, 'an exploring example dropped with its answer is not counted again');
  finish(spawned[0], run.iters, run.iters);
  await p;
});

test('Dec 8: a base that trains shorter drops an exploring example with its answer too', async () => {
  baseReady();
  const cDir = join(paths().school, 'lora', 'bases', 'c');
  mkdirSync(cDir, { recursive: true });
  writeFileSync(join(cDir, 'config.json'), '{"model_type":"mistral3"}\n');
  const C = { id: 'c', dir: cDir, repo: 'mlx-community/Devstral-Small-2-24B-Instruct-2512-4bit', maxSeq: 4096, gb: 15.1 };
  examples = 250;
  exploreData({ train: (i) => i < 10 }, {}, (d) => {
    // the first three answers estimate over 4096 tokens; their exploring examples are short
    const lines = readFileSync(d.path, 'utf8').split('\n').filter(Boolean);
    let seen = 0;
    writeFileSync(d.path, lines.map((l) => (l.includes('read_file') || seen++ >= 3 ? l : l.replace('Reply with JSON only.', `Reply with JSON only. ${'x'.repeat(13_000)}`))).map((l) => `${l}\n`).join(''));
  });
  const p = trainLora(NIGHT, { base: C });
  await flush();
  const run = loraRuns()[0];
  const lines = readFileSync(join(paths().school, 'lora', 'adapters', run.id, 'data', 'train.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.filter((l) => l.includes('read_file')).length, 7, 'the three long answers took their exploring examples');
  assert.equal(run.examples, 247);
  finish(spawned[0], run.iters, run.iters);
  await p;
});

test('when what fits leaves fewer than the minimum, or too few to validate on, the train is refused as before (Dec 7)', async () => {
  baseReady();
  examples = 105;
  longData({ train: (i) => i < 6 });
  let r = await trainLora(NIGHT);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, `99 of ${LORA.min} verified changes fit 8192 tokens in the base's own tokenizer`);
  examples = 250;
  longData({ valid: (i) => i < 16 });
  r = await trainLora(NIGHT);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, `9 of ${VALID_MIN} validation examples fit 8192 tokens in the base's own tokenizer`);
  assert.equal(spawned.length, 0);
  assert.deepEqual(loraRuns(), []);
});

test('a base the rotation sat out is refused on the data it last failed on, and trains on other data (Dec 7)', async () => {
  baseReady();
  const p = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  finish(spawned[0], 10, 0, { ok: false });
  assert.equal((await p).status, 'failed');
  const r = await trainLora(NIGHT, { notOn: run.dataHash! });
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, 'Its LoRA failed after its retry, and its data has not changed since');
  assert.equal(spawned.length, 1);
  const q = trainLora(NIGHT, { notOn: 'another' });
  await flush();
  assert.equal(spawned.length, 2, 'other data trains');
  spawned[1].end(1);
  await q;
});

test('a count that fails refuses the night rather than train blind (Dec 7)', async () => {
  baseReady();
  setTokenCounter(async () => {
    throw new Error('the trainer exited 1 without an answer');
  });
  const r = await trainLora(NIGHT);
  assert.equal(r.status, 'refused');
  assert.equal(r.reason, "The examples could not be counted in the base's own tokenizer: the trainer exited 1 without an answer");
  setTokenCounter(async () => [[1, 2], [3]]);
  assert.match((await trainLora(NIGHT)).reason ?? '', /the count has 2 lines, the file 225/);
  assert.equal(spawned.length, 0);
  assert.deepEqual(loraRuns(), []);
});

test('countTokens asks school.py\'s count_tokens in the trainer\'s sandbox and reads its answer (Dec 7)', async () => {
  const p = countTokens({ model: '/m', files: ['/a/train.jsonl', '/a/valid.jsonl'] });
  await flush();
  assert.equal(spawned.length, 1);
  const req = JSON.parse(String(spawned[0].opts.stdin).trim());
  assert.deepEqual(req, { id: 1, cmd: 'count_tokens', model: '/m', files: ['/a/train.jsonl', '/a/valid.jsonl'] });
  assert.equal(spawned[0].opts.env?.HF_HUB_OFFLINE, '1');
  assert.equal(spawned[0].opts.clearEnv, true);
  spawned[0].push('not json');
  spawned[0].push(JSON.stringify({ id: 1, ok: true, counts: [[10, null], [7]] }));
  spawned[0].end(0);
  assert.deepEqual(await p, [[10, null], [7]]);

  const q = countTokens({ model: '/m', files: ['/a'] });
  await flush();
  spawned[1].push(JSON.stringify({ id: 1, ok: false, error: 'OSError: no tokenizer' }));
  spawned[1].end(0);
  await assert.rejects(q, /OSError: no tokenizer/);

  const s = countTokens({ model: '/m', files: ['/a'] });
  await flush();
  spawned[2].push(JSON.stringify({ id: 1, ok: true, counts: [[-1]] }));
  spawned[2].end(0);
  await assert.rejects(s, /one list of numbers per file/);
});

// ---------------------------------------------------------------- a loss far above sane is diverged (Dec 8)

test('a LoRA whose best validation loss is over 3.0 is failed as diverged, never served or raced (Dec 8)', async () => {
  // lora-10b91996: its validation loss went from 7.89 at step 50 to a best of 6.77, and it was recorded trained
  baseReady();
  examples = LORA.min; // 270 steps
  const p = trainLora(NIGHT);
  await flush();
  const f = spawned[0];
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  await save(f, dir, 50, safetensors(16, 1), 7.886);
  await save(f, dir, 100, safetensors(16, 2), 6.769);
  writeFileSync(join(dir, 'adapters.safetensors'), safetensors(16, 3));
  f.push(JSON.stringify({ id: 1, val_loss: 6.9, iteration: 270 }));
  finish(f, 270, 270);
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /^diverged: its best validation loss was 6\.77 at step 100, over the bound of 3\.00/);
  const after = loraRuns()[0];
  assert.equal(after.status, 'failed');
  assert.deepEqual(after.diverged, { step: 100, loss: '6.769', good: 270, bound: 3 });
  assert.equal(trainedAdapter(), null, 'a diverged LoRA is never offered to be served or raced');
});

test('a bred child whose best validation loss is over twice its parent\'s is failed as diverged (Dec 8)', async () => {
  baseReady();
  examples = LORA.min;
  const pp = trainLora(NIGHT);
  await flush();
  const parent = loraRuns()[0];
  const pdir = join(paths().school, 'lora', 'adapters', parent.id);
  await save(spawned[0], pdir, 50, safetensors(16, 1), 0.667);
  writeFileSync(join(pdir, 'adapters.safetensors'), safetensors(16, 1));
  finish(spawned[0], 270, 270);
  assert.equal((await pp).status, 'trained');
  const child = { genome: 'g-00000000000000d8', parentLora: parent.id, lr: 3e-5, layers: 16, rank: 8, epochs: 1, testsShare: null, warm: true, seed: 1 };
  const p = trainLora(NIGHT + 1000, { child });
  await flush();
  const run = loraRuns().find((r) => r.bred?.genome === child.genome)!;
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  // 1.5 is under 3.0, but over 1.334, twice its parent's 0.667
  await save(spawned[1], dir, 50, safetensors(16, 2), 1.5);
  finish(spawned[1], 90, 90);
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /^diverged: its best validation loss was 1\.50 at step 50, over the bound of 1\.33 \(twice its parent's best, 0\.67\)/);
  assert.equal(loraRuns().find((x) => x.id === run.id)?.diverged?.bound, 1.334);
  assert.equal(trainedAdapter(run.id), null);
  assert.equal(trainedAdapter()?.id, parent.id, 'the parent is untouched');
});

test('a LoRA whose best validation loss is under the bound is trained as before (Dec 8)', async () => {
  baseReady();
  examples = LORA.min;
  const p = trainLora(NIGHT);
  await flush();
  const run = loraRuns()[0];
  const dir = join(paths().school, 'lora', 'adapters', run.id);
  await save(spawned[0], dir, 50, safetensors(16, 1), 2.9);
  finish(spawned[0], 270, 270);
  assert.equal((await p).status, 'trained');
  assert.equal(loraRuns()[0].diverged ?? null, null);
});

test("Dec 10: lessons stand alone: kept at the end of the set with no answer after them, never counted as answers, and one too long in the base's tokenizer is left out without counting as a change too long", async () => {
  baseReady();
  examples = 250;
  setLoraDataBuilder(async (now, o) => {
    const d = await fakeData(now, o);
    const lesson = (i: number, long: boolean) =>
      JSON.stringify({ messages: [{ role: 'system', content: `Reply with JSON only.${long ? ` ${LONG}` : ''}` }, { role: 'user', content: `The test suite of acme/widgets has started to fail: lesson ${i}\n\nMake the change to the source.` }, { role: 'assistant', content: '{"action":"read_file","args":{"file":"src/a.ts"}}' }] });
    const lines = readFileSync(d.path, 'utf8').split('\n').filter(Boolean);
    // ten lessons after the last training answer (none follows them), two of them long
    writeFileSync(d.path, [...lines, ...Array.from({ length: 10 }, (_, i) => lesson(i, i < 2))].map((l) => `${l}\n`).join(''));
    const extra: LoraExample[] = Array.from({ length: 10 }, () => ({ ...d.examples[0], kind: 'lesson' }));
    return { ...d, examples: [...d.examples, ...extra], kinds: { ...d.kinds, lesson: 10 } };
  });
  const p = trainLora(NIGHT);
  await flush();
  assert.equal(spawned.length, 1);
  const run = loraRuns()[0];
  const lines = readFileSync(join(paths().school, 'lora', 'adapters', run.id, 'data', 'train.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.filter((l) => l.includes('lesson ')).length, 8, 'the eight that fit are kept, with no answer after them');
  assert.equal(lines.length, 225 + 8);
  assert.equal(run.examples, 250, 'answers alone');
  const usable = readUsable()!;
  assert.equal(usable.usable, 250);
  assert.equal(usable.skipped['too-long'], 0, 'a lesson left out is no change too long');
  assert.equal(run.mix?.lesson, 8);
  finish(spawned[0], run.iters, run.iters);
  await p;
});

test("Dec 12: ten or more lessons a raced base's LoRA has not seen build its data again; it records only the lessons the data kept; never while its LoRA is unraced or held", async () => {
  baseReady();
  let refs: string[] = [];
  setLessonRefs(() => refs);
  // the build draws every lesson standing; one whose ref ends in "long" is too long in the base's tokenizer, and one
  // ending in "gone" is dropped by lessonExamples before the data (over maxSeq, redacted, a copy)
  setLoraDataBuilder(async (now, o) => {
    const d = await fakeData(now, o);
    const lessons: LoraExample[] = refs.filter((ref) => !ref.endsWith('gone')).map((ref, i) => ({
      repo: 'acme/widgets',
      ref,
      sha: '',
      at: new Date(NIGHT).toISOString(),
      kind: 'lesson',
      tokens: 40,
      messages: [
        { role: 'system', content: `Reply with JSON only.${ref.endsWith('long') ? ` ${LONG}` : ''}` },
        { role: 'user', content: `The test suite of acme/widgets has started to fail: lesson ${i}\n\nMake the change to the source.` },
        { role: 'assistant', content: '{"action":"read_file","args":{"file":"src/a.ts"}}' },
      ],
    }));
    const lines = readFileSync(d.path, 'utf8').split('\n').filter(Boolean);
    writeFileSync(d.path, [...lines, ...lessons.map((e) => JSON.stringify({ messages: e.messages }))].map((l) => `${l}\n`).join(''));
    return { ...d, examples: [...d.examples, ...lessons], kinds: { ...d.kinds, lesson: lessons.length } };
  });
  const raced = (id: string, o: Partial<LoraRun> = {}) => {
    const file = join(paths().school, 'ctl', 'lora', `${id}.json`);
    const rec = JSON.parse(readFileSync(file, 'utf8')) as LoraRun;
    writeFileSync(file, JSON.stringify({ ...rec, evaluations: [{ at: new Date(NIGHT).toISOString(), status: 'failed', reason: 'x', train: 'train-eval-x', arenas: [], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null }], ...o }));
  };
  try {
    const first = trainLora(NIGHT);
    await flush();
    finish(spawned[0], 600, 600);
    assert.equal((await first).status, 'trained');
    const id1 = loraRuns()[0].id;
    assert.deepEqual(loraRuns()[0].lessonsSeen, []);

    // twelve lessons, two of them too long: while its LoRA is unraced nothing is built
    refs = [...Array.from({ length: 10 }, (_, i) => `lesson:planted-a:k${i}`), 'lesson:planted-a:k10-long', 'lesson:planted-a:k11-long', 'lesson:planted-a:k12-gone'];
    assert.equal((await trainLora(NIGHT + 86_400_000)).status, 'trained');
    assert.equal(built.length, 1, 'an unraced LoRA is raced before its base is rebuilt');

    // held: nothing either
    raced(id1, { evaluationHeld: 'held' });
    assert.equal((await trainLora(NIGHT + 2 * 86_400_000)).status, 'trained');
    assert.equal(built.length, 1, 'a held LoRA is not rebuilt past');

    // raced and settled: built again, and it saw only the ten the data kept
    raced(id1, { evaluationHeld: null });
    const second = trainLora(NIGHT + 3 * 86_400_000);
    await flush();
    assert.equal(built.length, 2, 'the data is built again');
    assert.equal(spawned.length, 2, 'a new LoRA trains');
    const run2 = loraRuns()[1];
    assert.deepEqual(run2.lessonsSeen, refs.slice(0, 10), 'the two the tokenizer dropped and the one never drawn are not seen');
    finish(spawned[1], 600, 600);
    assert.equal((await second).status, 'trained');
    raced(run2.id);

    assert.deepEqual([...run2.lessonsDrawn!].sort(), [...refs].sort(), 'every lesson standing at the build counts as drawn, the one lessonExamples dropped too');
    // the two the fit drops were drawn: they never count again, so nine new lessons are under the minimum
    refs = [...refs, ...Array.from({ length: 9 }, (_, i) => `lesson:planted-a:n${i}`)];
    assert.equal((await trainLora(NIGHT + 4 * 86_400_000)).status, 'trained');
    assert.equal(built.length, 2, 'nine unseen is under the minimum; the two dropped are not unseen');
    refs = [...refs, 'lesson:planted-a:n9'];
    const third = trainLora(NIGHT + 5 * 86_400_000);
    await flush();
    assert.equal(built.length, 3);
    finish(spawned[2], 600, 600);
    assert.equal((await third).status, 'trained');
  } finally {
    setLessonRefs(null);
  }
});

test('Dec 21: a raced LoRA built on an older edit shape builds its data again, and trains; one on the new shape does not', async () => {
  baseReady();
  const first = trainLora(NIGHT);
  await flush();
  finish(spawned[0], 600, 600);
  assert.equal((await first).status, 'trained');
  const id1 = loraRuns()[0].id;
  const file = join(paths().school, 'ctl', 'lora', `${id1}.json`);
  const { dataFormat: _, ...old } = JSON.parse(readFileSync(file, 'utf8')) as LoraRun;
  const evaluations = [{ at: new Date(NIGHT).toISOString(), status: 'failed', reason: 'x', train: 'train-eval-x', arenas: [], sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null }];

  // unraced on the old shape: raced first, nothing built
  writeFileSync(file, JSON.stringify(old));
  assert.equal((await trainLora(NIGHT + 86_400_000)).status, 'trained');
  assert.equal(built.length, 1);

  // raced and settled on the old shape: built again, and a new LoRA trains on the new shape
  writeFileSync(file, JSON.stringify({ ...old, evaluations }));
  const second = trainLora(NIGHT + 2 * 86_400_000);
  await flush();
  assert.equal(built.length, 2, 'the data is built again');
  assert.equal(spawned.length, 2, 'a new LoRA trains');
  assert.equal(loraRuns()[1].dataFormat, LORA_DATA_FORMAT);
  finish(spawned[1], 600, 600);
  assert.equal((await second).status, 'trained');

  // that one raced too: on the new shape, nothing more
  const file2 = join(paths().school, 'ctl', 'lora', `${loraRuns()[1].id}.json`);
  writeFileSync(file2, JSON.stringify({ ...(JSON.parse(readFileSync(file2, 'utf8')) as LoraRun), evaluations }));
  assert.equal((await trainLora(NIGHT + 3 * 86_400_000)).status, 'trained');
  assert.equal(built.length, 2);
});
