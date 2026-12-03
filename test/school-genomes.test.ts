/**
 * Genomes v2 and the family tree (the breeding spec, 1.3, Stage 3): ids from
 * birth fields, the genomes and lineage tables written beside their ledger
 * entries, replayed exactly, and generation 0 seeded once per base on disk.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { query } from '../engine/ledger.js';
import { verifyReplay } from '../engine/market/replay.js';
import { baseDir, writeManifest } from '../engine/school/bases.js';
import { attachLora, breed, familyTree, generationZero, genomeIdOf, getGenome, lineageEdges, listGenomes, seedGenerationZero, settleLora, updateGenome, type GenomeBirth } from '../engine/school/genomes.js';
import { setUp, tearDown } from './guild-fixtures.js';

const NOW = Date.UTC(2026, 11, 3, 18);

function birth(p: Partial<GenomeBirth> = {}): GenomeBirth {
  return {
    name: 'Qwen2.5 Coder 7B gen 0',
    generation: 0,
    parents: ['base:a'],
    base: { id: 'a', family: 'qwen2.5-coder', repo: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit', revision: null, params: 7, licence: 'apache-2.0', tokenizerHash: null },
    adapter: { method: 'lora', rank: null, scale: null, layers: 16, targetModules: null, made: { kind: 'trained' }, loraId: null, sha256: null },
    recipe: { dataMix: { verified: 1 }, repoWeights: {}, format: 'arena', epochs: 3, lr: 1e-5, maxSeq: 8192, seed: 0, dataHash: null },
    traits: { instructions: 'x', tools: [], workflow: 'single', memory: 0, maxTurns: 0, temperature: 0 },
    bornAt: new Date(NOW).toISOString(),
    ...p,
  };
}

async function onDisk(id: 'b' | 'c' | 'd'): Promise<void> {
  mkdirSync(baseDir(id), { recursive: true });
  writeFileSync(join(baseDir(id), 'config.json'), '{}');
  writeFileSync(join(baseDir(id), 'tokenizer.json'), '{}');
  await writeManifest(id, NOW);
}

beforeEach(() => setUp('school-genomes'));
afterEach(async () => {
  await tearDown();
});

test('a genome id is the hash of its birth fields: stable, changed by any of them, never by what it later became', () => {
  const a = genomeIdOf(birth());
  assert.match(a, /^g-[0-9a-f]{16}$/);
  assert.equal(genomeIdOf(birth()), a);
  assert.notEqual(genomeIdOf(birth({ generation: 1 })), a);
  assert.notEqual(genomeIdOf(birth({ recipe: { ...birth().recipe!, lr: 3e-5 } })), a);
  assert.equal(genomeIdOf({ ...birth(), adapter: { ...birth().adapter!, loraId: 'lora-12345678', sha256: 'f'.repeat(64) } }), a);
});

test('breeding writes the genome, its edges and genome.bred once, and replay rebuilds both tables', () => {
  const g = breed(birth(), 'train');
  assert.equal(g.status, 'planned');
  assert.deepEqual(getGenome(g.id), g);
  assert.deepEqual(lineageEdges(), [{ child: g.id, parent: 'base:a', how: 'train', at: g.bornAt }]);
  assert.equal(breed(birth(), 'train').id, g.id);
  assert.equal(query({ kind: 'genome.bred' }).length, 1, 'a genome bred again writes nothing');
  const child = breed(birth({ name: 'child', generation: 1, parents: [g.id] }), 'mutate');
  attachLora(child.id, 'lora-abcdef12');
  settleLora(child.id, { trained: true, sha256: 'a'.repeat(64), dataHash: 'b'.repeat(64) });
  updateGenome(g.id, 'genome.retired', { status: 'retired' });
  assert.equal(getGenome(child.id)?.status, 'trained');
  assert.equal(getGenome(child.id)?.adapter?.loraId, 'lora-abcdef12');
  assert.equal(getGenome(child.id)?.recipe?.dataHash, 'b'.repeat(64));
  const r = verifyReplay();
  assert.deepEqual(r.diffs, []);
});

test('generation 0 is seeded once for each base on disk, never for one without its manifest', async () => {
  assert.deepEqual(seedGenerationZero(NOW, false), []);
  const a = seedGenerationZero(NOW, true);
  assert.deepEqual(
    a.map((g) => g.base.id),
    ['a'],
  );
  mkdirSync(baseDir('c'), { recursive: true });
  writeFileSync(join(baseDir('c'), 'config.json'), '{}');
  assert.deepEqual(seedGenerationZero(NOW, true), [], 'C has no manifest yet');
  await onDisk('c');
  await onDisk('d');
  const more = seedGenerationZero(NOW + 1000, true);
  assert.deepEqual(
    more.map((g) => g.base.id),
    ['c', 'd'],
  );
  const c = generationZero('c')!;
  assert.equal(c.recipe?.maxSeq, 4096);
  assert.equal(c.base.repo, 'mlx-community/Devstral-Small-2-24B-Instruct-2512-4bit');
  assert.match(c.base.revision ?? '', /^[0-9a-f]{40}$/);
  assert.ok(c.base.tokenizerHash);
  assert.deepEqual(c.parents, ['base:c']);
  assert.deepEqual(seedGenerationZero(NOW + 2000, true), []);
  assert.equal(listGenomes().length, 3);

  const tree = familyTree(true);
  assert.deepEqual(
    tree.bases.map((b) => [b.id, b.onDisk]),
    [
      ['a', true],
      ['b', false],
      ['c', true],
      ['d', true],
    ],
  );
  const tc = tree.genomes.find((g) => g.base === 'c')!;
  assert.deepEqual(tc.parents, [{ id: 'base:c', how: 'train' }]);
  assert.equal(tc.recipe?.maxSeq, 4096);
  assert.deepEqual(verifyReplay().diffs, []);
});
