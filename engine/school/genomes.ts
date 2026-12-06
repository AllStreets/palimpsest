/**
 * Genomes v2 and the family tree (the breeding spec, 1.3). A genome is kept
 * in `genomes` as JSON keyed by its id, and its parent edges in `lineage`.
 * Both are written only beside the ledger entry that carries them
 * (`genome.bred` with the genome and its edges; `genome.screened`,
 * `genome.raced`, `genome.graduated` and `genome.retired` with the genome
 * as it then stands), so replay rebuilds them exactly.
 *
 * Generation 0 of each base is one adapter on the current verified set
 * (1.4, operator 1). `seedGenerationZero` breeds it, planned, as soon as its
 * base is on disk: its parent is `base:<id>`, its recipe the base's maxSeq
 * and the school's LoRA settings, and its adapter is filled in when the
 * night that trains it starts (`attachLora`) and ends (`settleLora`). Since
 * Stage 6 the family tree carries each genome's data mix from its LoRA run,
 * and a recipe whose LoRA trained on local passes says so in its `dataMix`.
 */
import { createHash } from 'node:crypto';

import { BASES, baseSpec, type BaseId } from '../../shared/bases.js';
import { LORA } from '../../shared/school-rules.js';
import type { DataMix, FamilyTree, GenomeV2, LineageEdge } from '../../shared/types.js';
import { openDb } from '../db.js';
import { record } from '../ledger.js';
import { canonical } from '../market/replay.js';
import { baseOnDisk, readManifest } from './bases.js';
import { dataMixShares } from './distil.js';
import { GRADUATE_INSTRUCTIONS, loraRuns, mixOfRun } from './lora.js';

export type GenomeBirth = Omit<GenomeV2, 'id' | 'status' | 'screen'> & Partial<Pick<GenomeV2, 'status' | 'screen'>>;

/** The fields a genome's id is the hash of: what it was born as, never what it later became. */
function birthOf(g: GenomeBirth | GenomeV2): unknown {
  const adapter = g.adapter ? { ...g.adapter, loraId: null, sha256: null } : null;
  return { name: g.name, generation: g.generation, parents: g.parents, base: g.base, adapter, recipe: g.recipe, traits: g.traits };
}

/** `g-` and the first 16 hex of the sha256 of its birth fields. */
export function genomeIdOf(g: GenomeBirth | GenomeV2): string {
  return `g-${createHash('sha256').update(canonical(birthOf(g))).digest('hex').slice(0, 16)}`;
}

export function getGenome(id: string): GenomeV2 | null {
  const row = openDb().prepare('SELECT json FROM genomes WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as GenomeV2) : null;
}

/** Every genome, oldest first. */
export function listGenomes(): GenomeV2[] {
  return (openDb().prepare('SELECT json FROM genomes').all() as Array<{ json: string }>)
    .map((r) => JSON.parse(r.json) as GenomeV2)
    .sort((a, b) => a.bornAt.localeCompare(b.bornAt) || a.id.localeCompare(b.id));
}

export function lineageEdges(): LineageEdge[] {
  return (openDb().prepare('SELECT child, parent, how, at FROM lineage ORDER BY at, child, parent').all() as Array<{ child: string; parent: string; how: LineageEdge['how']; at: string }>).map((r) => ({ ...r }));
}

function put(g: GenomeV2): void {
  openDb().prepare('INSERT OR REPLACE INTO genomes (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
}

/**
 * Breeds a genome: its id from its birth fields, its row, an edge to each
 * parent by `how`, and `genome.bred`. A genome already bred is returned as
 * it stands, and nothing is written twice.
 */
export function breed(birth: GenomeBirth, how: LineageEdge['how']): GenomeV2 {
  const id = genomeIdOf(birth);
  const had = getGenome(id);
  if (had) return had;
  const g: GenomeV2 = { ...birth, id, status: birth.status ?? 'planned', screen: birth.screen ?? null };
  const edges: LineageEdge[] = g.parents.map((parent) => ({ child: id, parent, how, at: g.bornAt }));
  const db = openDb();
  db.exec('BEGIN');
  try {
    put(g);
    const ins = db.prepare('INSERT OR REPLACE INTO lineage (child, parent, how, at) VALUES (?, ?, ?, ?)');
    for (const e of edges) ins.run(e.child, e.parent, e.how, e.at);
    record('genome.bred', { genome: g, edges });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return g;
}

type LifeKind = 'genome.trained' | 'genome.screened' | 'genome.raced' | 'genome.graduated' | 'genome.retired';

/** Changes a genome's living fields (never its id or birth) and records it whole under `kind`. */
export function updateGenome(id: string, kind: LifeKind, patch: Partial<Pick<GenomeV2, 'status' | 'screen' | 'adapter' | 'recipe' | 'retired'>>): GenomeV2 | null {
  const had = getGenome(id);
  if (!had) return null;
  const g: GenomeV2 = { ...had, ...patch, id: had.id };
  const db = openDb();
  db.exec('BEGIN');
  try {
    put(g);
    record(kind, { genome: g });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return g;
}

/** The generation-0 genome of base `id`, or null when none has been bred. */
export function generationZero(id: BaseId): GenomeV2 | null {
  return listGenomes().find((g) => g.base.id === id && g.generation === 0) ?? null;
}

/** Whether base `id` may be bred from: A when its config is there, the others when their manifest is too. */
function onDisk(id: BaseId, aReady: boolean): boolean {
  return id === 'a' ? aReady : baseOnDisk(id);
}

/**
 * Breeds generation 0 for each base on disk that has none: planned, its
 * parent `base:<id>`, its recipe the base's maxSeq and the school's LoRA
 * settings on the verified set. Returns the genomes bred now.
 */
export function seedGenerationZero(now: number, aReady: boolean): GenomeV2[] {
  const out: GenomeV2[] = [];
  for (const spec of BASES) {
    if (!onDisk(spec.id, aReady) || generationZero(spec.id)) continue;
    const m = readManifest(spec.id);
    const g = breed(
      {
        name: `${spec.label} gen 0`,
        generation: 0,
        parents: [`base:${spec.id}`],
        base: { id: spec.id, family: spec.family, repo: spec.repo, revision: m?.revision ?? spec.revision, params: spec.params, licence: spec.licence, tokenizerHash: m?.tokenizerHash ?? null },
        adapter: { method: 'lora', rank: null, scale: null, layers: LORA.layers, targetModules: null, made: { kind: 'trained' }, loraId: null, sha256: null },
        recipe: { dataMix: { verified: 1 }, repoWeights: {}, format: 'arena', epochs: LORA.epochs, lr: LORA.lr, maxSeq: spec.maxSeq, seed: 0, dataHash: null },
        traits: { instructions: GRADUATE_INSTRUCTIONS, tools: [], workflow: 'single', memory: 0, maxTurns: 0, temperature: 0 },
        bornAt: new Date(now).toISOString(),
      },
      'train',
    );
    out.push(g);
  }
  return out;
}

/** A genome's adapter as the night that trains it began it: the LoRA run that holds it. */
export function attachLora(id: string, loraId: string): GenomeV2 | null {
  const g = getGenome(id);
  if (!g?.adapter || g.adapter.loraId === loraId) return g;
  return updateGenome(id, 'genome.trained', { status: 'training', adapter: { ...g.adapter, loraId } });
}

/**
 * A recipe with its data mix gene the shares its LoRA actually trained on (Stage 6), when any of
 * its examples were local passes; a set of verified changes alone leaves the recipe as it was.
 */
export function recipeWithMix(recipe: NonNullable<GenomeV2['recipe']>, mix: DataMix | null | undefined): NonNullable<GenomeV2['recipe']> {
  const shares = dataMixShares(mix);
  return shares ? { ...recipe, dataMix: shares } : recipe;
}

/** A genome's adapter once its LoRA ended: trained with the served file's hash, or failed; its recipe's mix as it trained (Stage 6). */
export function settleLora(id: string, o: { trained: boolean; sha256: string | null; dataHash: string | null; mix?: DataMix | null }): GenomeV2 | null {
  const g = getGenome(id);
  if (!g?.adapter || !g.recipe) return g;
  return updateGenome(id, 'genome.trained', { status: o.trained ? 'trained' : 'failed', adapter: { ...g.adapter, sha256: o.sha256 }, recipe: recipeWithMix({ ...g.recipe, dataHash: o.dataHash }, o.mix) });
}

/** The family tree as the agent page shows it: each base, then each genome with its parents and recipe. */
export function familyTree(aReady: boolean): FamilyTree {
  const edges = lineageEdges();
  const runs = new Map(loraRuns().map((r) => [r.id, r]));
  return {
    bases: BASES.map((b) => ({ id: b.id, label: b.label, repo: b.repo, revision: readManifest(b.id)?.revision ?? baseSpec(b.id)!.revision, licence: b.licence, onDisk: onDisk(b.id, aReady) })),
    genomes: listGenomes().map((g) => ({
      id: g.id,
      name: g.name,
      generation: g.generation,
      base: g.base.id,
      status: g.status,
      parents: edges.filter((e) => e.child === g.id).map((e) => ({ id: e.parent, how: e.how })),
      recipe: g.recipe,
      loraId: g.adapter?.loraId ?? null,
      screen: g.screen,
      mix: g.adapter?.loraId && runs.has(g.adapter.loraId) ? mixOfRun(runs.get(g.adapter.loraId)!) : null,
    })),
  };
}
