/**
 * The school's other bases (the breeding spec, Stage 3): the pinned catalog,
 * the manifest beside the weights, and each download through the same fenced
 * download_base as base A, one at a time. No Python runs and nothing is
 * downloaded: the trainer is a fake spawner and the proxy a fake egress.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { realSpawner, setSpawner, type SpawnDone, type Spawned, type SpawnLine, type SpawnOpts, type Spawner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { query } from '../engine/ledger.js';
import type { Egress } from '../engine/market/egress.js';
import { baseDir, baseOnDisk, basesView, downloadBaseOf, readManifest, recordBases, writeManifest } from '../engine/school/bases.js';
import { loraBaseDir, setEgressStarter } from '../engine/school/lora.js';
import { BASES, baseSpec, ROTATION } from '../shared/bases.js';
import { setUp, tearDown, tempDir } from './guild-fixtures.js';

interface Fake {
  opts: SpawnOpts;
  push(line: string): void;
  end(code: number | null): void;
}

let spawned: Fake[];
let savedPython: string | undefined;

const fakeSpawner: Spawner = (_cmd, _args, opts): Spawned => {
  const buffered: SpawnLine[] = [];
  const waiting: Array<(r: IteratorResult<SpawnLine>) => void> = [];
  let closed = false;
  let resolveDone!: (d: SpawnDone) => void;
  const done = new Promise<SpawnDone>((r) => {
    resolveDone = r;
  });
  const f: Fake = {
    opts,
    push(line) {
      const w = waiting.shift();
      if (w) w({ value: { stream: 'stdout', line }, done: false });
      else buffered.push({ stream: 'stdout', line });
    },
    end(code) {
      if (closed) return;
      closed = true;
      for (const w of waiting.splice(0)) w({ value: undefined, done: true });
      resolveDone({ code, signal: null });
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
  return { pid: 4242, lines, kill: () => f.end(null), done };
};

const fakeEgress = (): Egress => ({ port: 54321, token: 'tok', setStage() {}, onRefused: () => () => {}, async close() {} });

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** Finishes a download child as school.py would, leaving `files` in its dir. */
function finish(f: Fake, files: Record<string, string>): void {
  const c = JSON.parse(String(f.opts.stdin).trim()) as { dir: string };
  mkdirSync(c.dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(c.dir, name), text);
  f.push(JSON.stringify({ id: 1, ok: true, dir: c.dir }));
  f.end(0);
}

beforeEach(() => {
  setUp('school-bases');
  savedPython = process.env.PALIMPSEST_PYTHON;
  const p = join(tempDir, 'venv', 'bin', 'python');
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, '#!/bin/sh\nexit 99\n');
  chmodSync(p, 0o755);
  process.env.PALIMPSEST_PYTHON = p;
  spawned = [];
  setSpawner(fakeSpawner);
  setEgressStarter(async () => fakeEgress());
});

afterEach(async () => {
  for (const f of spawned) f.end(null);
  await flush();
  setEgressStarter(null);
  setSpawner(realSpawner);
  if (savedPython === undefined) delete process.env.PALIMPSEST_PYTHON;
  else process.env.PALIMPSEST_PYTHON = savedPython;
  await tearDown();
});

test('the catalog pins B, C and D to a revision sha and an open licence, and C trains at 4096', () => {
  assert.deepEqual(
    BASES.map((b) => b.id),
    ['a', 'b', 'c', 'd'],
  );
  for (const id of ['b', 'c', 'd'] as const) {
    const b = baseSpec(id)!;
    assert.match(b.revision ?? '', /^[0-9a-f]{40}$/, id);
    assert.ok(b.repo.startsWith('mlx-community/'), id);
    assert.ok(b.licence === 'apache-2.0' || b.licence === 'mit', id);
  }
  assert.equal(baseSpec('a')!.repo, 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit');
  assert.equal(baseSpec('c')!.maxSeq, 4096);
  assert.equal(baseSpec('c')!.tools, 'mistral');
  assert.equal(baseSpec('a')!.maxSeq, 8192);
  assert.equal(ROTATION[0], 'a', 'A stays first');
  assert.equal(baseSpec('z'), null);
});

test('A stays where it lived and the others sit beside it', () => {
  assert.equal(baseDir('a'), loraBaseDir());
  assert.equal(baseDir('c'), join(paths().school, 'lora', 'bases', 'c'));
});

test('the manifest lists each regular file with its sha256 and the tokenizer hash, and skips dot files', async () => {
  const dir = baseDir('d');
  mkdirSync(join(dir, '.cache'), { recursive: true });
  writeFileSync(join(dir, 'config.json'), '{}');
  writeFileSync(join(dir, 'tokenizer.json'), '{"t":1}');
  writeFileSync(join(dir, '.hidden'), 'x');
  const m = await writeManifest('d', Date.UTC(2026, 11, 3));
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  assert.deepEqual(m.files, [
    { name: 'config.json', bytes: 2, sha256: sha('{}') },
    { name: 'tokenizer.json', bytes: 7, sha256: sha('{"t":1}') },
  ]);
  assert.equal(m.tokenizerHash, sha('{"t":1}'));
  assert.equal(m.repo, 'mlx-community/Seed-Coder-8B-Instruct-6bit');
  assert.equal(m.licence, 'mit');
  assert.equal(m.revision, baseSpec('d')!.revision);
  assert.deepEqual(readManifest('d'), m);
  assert.equal(baseOnDisk('d'), true);
});

test('a base with its config but no manifest (a download cut off) is not on disk', () => {
  mkdirSync(baseDir('b'), { recursive: true });
  writeFileSync(join(baseDir('b'), 'config.json'), '{}');
  assert.equal(baseOnDisk('b'), false);
  assert.equal(basesView().find((b) => b.id === 'b')!.onDisk, false);
});

test('a base downloads at its pinned revision into its own folder, writes its manifest and records base.downloaded once', async () => {
  const p = downloadBaseOf('b');
  await flush();
  assert.equal(spawned.length, 1);
  const c = JSON.parse(String(spawned[0].opts.stdin).trim()) as Record<string, unknown>;
  assert.equal(c.cmd, 'download_base');
  assert.equal(c.repo, 'mlx-community/Qwen2.5-Coder-14B-Instruct-4bit');
  assert.equal(c.revision, baseSpec('b')!.revision);
  assert.equal(c.dir, baseDir('b'));
  assert.equal(spawned[0].opts.env?.HF_TOKEN, '');
  finish(spawned[0], { 'config.json': '{}', 'tokenizer.json': '{}' });
  assert.equal((await p).status, 'ready');
  assert.equal(readManifest('b')?.revision, baseSpec('b')!.revision);
  const rows = query({ kind: 'base.downloaded' });
  assert.equal(rows.length, 1);
  assert.equal((rows[0].data as { base: string }).base, 'b');
  // on disk: a second click downloads nothing, and nothing is recorded twice
  assert.equal((await downloadBaseOf('b')).status, 'ready');
  assert.deepEqual(recordBases(), []);
  assert.equal(spawned.length, 1);
});

test('two downloads run one after the other, never side by side', async () => {
  const b = downloadBaseOf('b');
  const c = downloadBaseOf('c');
  await flush();
  assert.equal(spawned.length, 1, 'C waits for B: both would write the same download profile');
  finish(spawned[0], { 'config.json': '{}' });
  assert.equal((await b).status, 'ready');
  await flush();
  assert.equal(spawned.length, 2);
  assert.equal((JSON.parse(String(spawned[1].opts.stdin).trim()) as { dir: string }).dir, baseDir('c'));
  finish(spawned[1], { 'config.json': '{}', 'tekken.json': '{}' });
  assert.equal((await c).status, 'ready');
});

test('a failed download leaves no manifest and records nothing', async () => {
  const p = downloadBaseOf('c');
  await flush();
  spawned[0].push(JSON.stringify({ id: 1, ok: false, error: 'HTTPError: 404' }));
  spawned[0].end(0);
  const r = await p;
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /404/);
  assert.equal(readManifest('c'), null);
  assert.equal(query({ kind: 'base.downloaded' }).length, 0);
});

test('A is never downloaded here, and a base fetched by the tool is recorded at the next tick', async () => {
  assert.equal((await downloadBaseOf('a')).status, 'failed');
  const p = downloadBaseOf('d', { record: false });
  await flush();
  finish(spawned[0], { 'config.json': '{}' });
  assert.equal((await p).status, 'ready');
  assert.equal(query({ kind: 'base.downloaded' }).length, 0, 'the tool never writes the database');
  assert.deepEqual(recordBases(), ['d']);
  assert.deepEqual(recordBases(), []);
  assert.ok(readFileSync(join(baseDir('d'), 'manifest.json'), 'utf8').includes('"licence": "mit"'));
});
