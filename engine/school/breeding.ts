/**
 * Breeding (the breeding spec, 1.4, 1.5, 1.8 and Stage 5): the school makes children from its own
 * trained adapters, screens them against their parents, races the screened ones for graduation and
 * prunes the weak, one night at a time.
 *
 * - Operators. A cross (`cross`) merges the two fittest living genomes of one base, linear, TIES and
 *   DARE (trainer/breed.py through `mergeLoras`), never across bases. A mutant (`mutate`) retrains the
 *   fittest with one or two recipe genes changed within `BREED`'s bounds, on its parent's own data
 *   (mixed by its gene), warm-started from the parent's adapter when its rank and layers are the
 *   parent's (`trainLora`'s `child`).
 * - Screen. The child and its first parent race the same planted race and breeding tasks (at most
 *   `BREED.screenTasks`; a planted bug is never in any adapter's data, and the sealed split is never
 *   touched) through Beagle, on one screen voyage per arena and task set, so a parent's runs are
 *   raced once and reused for every child it has. Paired per task; a child passes with
 *   `lo > BREED.screenLo` and `diff > 0`, and is recorded `genome.screened` either way.
 * - Graduate. As today (lora.ts `graduate`): at most one sealed race a night, before the train. The
 *   first line's adapter goes first, racing the base; when none is due, the best screened child races
 *   its first parent, one sealed use per arena, and graduates only when the paired interval sits above
 *   zero. A graduate is hired only by his grant, as every graduate is.
 * - Pruning. A child that fails its screen is retired; a line with no screened improvement over
 *   `BREED.frozenAfter` generations is frozen (never bred from, its weaker genomes retired); at most
 *   `BREED.maxLiving` genomes live, `BREED.perFamily` lines a family. A retired adapter stays on disk.
 * - The night. From night `BREED.from` the tick runs `breedNight` after the night's LoRA: the plan
 *   (every step and its estimated minutes, only what fits the window) is written to the ledger as
 *   `breeding.planned` before its first step, and the steps run in order. Every step is idempotent (a
 *   child's id is the hash of its birth), so a later tick the same night carries on where a gate
 *   stopped it. `breeding.reported` says what came of it: written when the plan is done, or by the
 *   first tick after the window closes (`reportDue`, which waits on no gate), and the Brief reads it.
 * - Only bases the graduates' server can serve are bred (`BREEDABLE`): a child that could never be
 *   screened or raced is not made.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { baseSpec, type BaseId } from '../../shared/bases.js';
import { BREED, GATE, inWindow } from '../../shared/school-rules.js';
import type { GenomeV2, Graduate, TrainState } from '../../shared/types.js';
import { emit } from '../events.js';
import { paths } from '../home.js';
import { query, record } from '../ledger.js';
import { getSettings } from '../settings.js';
import { listArenas, registerArenas, TASK_SHOW } from './arenas.js';
import { breed, genomeIdOf, getGenome, listGenomes, recipeWithMix, updateGenome, type GenomeBirth } from './genomes.js';
import {
  countedStops,
  dataMixable,
  EVAL_RETRIES,
  firstLineDue,
  graduate,
  graduateDue,
  GRADUATE_INSTRUCTIONS,
  LORA_SCALE,
  NO_RACE,
  loraRuns,
  mergeLoras,
  mixOfRun,
  oneRunAtATime,
  raceGenome,
  raceSettled,
  overBound,
  raceWatch,
  trainLora,
  EvaluationRefused,
  type ChildMerge,
  onBase,
  type ChildTrain,
  type LoraRun,
  type LoraTrainResult,
} from './lora.js';
import { pairedCi } from './stats.js';
import { nightOf, registerAbort, TURNED_OFF_REASON } from './tick.js';
import { holdTrain, liveTrains, readGate } from './trainer.js';

/** The bases a child may be bred on: base A alone for now (a first-line adapter of any base is raced, lora.ts `dueAdapters`). */
export const BREEDABLE: readonly BaseId[] = ['a'];

type Method = 'linear' | 'ties' | 'dare';
const METHODS: readonly Method[] = ['linear', 'ties', 'dare'];

// ---------------------------------------------------------------- genomes as breeding reads them

/** A genome that may be bred from, screened or raced: trained (or screened, graduated) with its LoRA. */
export function isLiving(g: GenomeV2): boolean {
  return (g.status === 'trained' || g.status === 'screened' || g.status === 'graduated') && !!g.adapter?.loraId;
}

/** Whether `g` was bred from genomes (a cross or a mutant), not trained from a base. */
export function isChild(g: GenomeV2): boolean {
  return g.parents.some((p) => !p.startsWith('base:'));
}

/**
 * Fitness for breeding (1.5): the screen's gains along its line, 0 for a genome trained from a base.
 * A child that has not passed a screen has none (null) and is not bred from. The market record takes
 * over once genomes work (5 finished runs); none does yet.
 */
export function fitness(g: GenomeV2, all: ReadonlyMap<string, GenomeV2>, seen: Set<string> = new Set()): number | null {
  if (!isChild(g)) return 0;
  if (!g.screen?.passed || seen.has(g.id)) return null;
  seen.add(g.id);
  const parent = all.get(g.screen.parent ?? g.parents[0]);
  const up = parent ? fitness(parent, all, seen) : 0;
  return (up ?? 0) + g.screen.diff;
}

/** A line's root: the genome trained from a base that `g` descends from by first parents. */
export function rootOf(g: GenomeV2, all: ReadonlyMap<string, GenomeV2>): string {
  let cur = g;
  for (let i = 0; i < 64 && isChild(cur); i++) {
    const p = all.get(cur.parents[0]);
    if (!p) break;
    cur = p;
  }
  return cur.id;
}

/**
 * Whether the line of `root` is frozen (1.5): its children reach `BREED.frozenAfter` generations past
 * its last screened improvement (the root's own generation when no child ever passed).
 */
export function lineFrozen(root: string, genomes: readonly GenomeV2[]): boolean {
  const all = new Map(genomes.map((g) => [g.id, g]));
  const line = genomes.filter((g) => rootOf(g, all) === root);
  const rootGen = all.get(root)?.generation ?? 0;
  const screened = line.filter((g) => isChild(g) && g.screen);
  if (screened.length === 0) return false;
  const last = Math.max(...screened.map((g) => g.generation));
  const improved = Math.max(rootGen, ...screened.filter((g) => g.screen?.passed).map((g) => g.generation));
  return last - improved >= BREED.frozenAfter;
}

// ---------------------------------------------------------------- mutation (1.4, operator 2)

/** The genes a mutation may change, in a fixed order. */
export const GENES = ['lr', 'rank', 'layers', 'epochs', 'testsShare'] as const;
export type Gene = (typeof GENES)[number];

export interface Genes {
  lr: number;
  rank: number;
  layers: number;
  epochs: number;
  testsShare: number | null;
}

/** A seeded generator in [0, 1) (mulberry32): the same seed always mutates the same way. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed from words (a night and a parent): 31 bits of their sha256. */
export function seedOf(...words: string[]): number {
  return createHash('sha256').update(words.join('\n')).digest().readUInt32BE(0) >>> 1;
}

/** A genome's genes as it trains: its recipe's lr, epochs and mix, its adapter's rank and layers (mlx-lm's rank 8 when unset). */
export function genesOf(g: GenomeV2): Genes {
  return { lr: g.recipe?.lr ?? 1e-5, rank: g.adapter?.rank ?? 8, layers: g.adapter?.layers ?? 16, epochs: g.recipe?.epochs ?? 3, testsShare: g.recipe?.testsShare ?? null };
}

const BOUNDS: { [K in Gene]: readonly Genes[K][] } = { lr: BREED.lrs, rank: BREED.ranks, layers: BREED.layers, epochs: BREED.epochs, testsShare: BREED.testsShares };

/**
 * The learning rate no child of base `base` is bred at or above (Dec 12): the lowest rate any of its
 * bred children diverged at (a loss or a checkpoint that was not finite, or a best validation loss
 * over its bound), or null when none has. Read from the LoRA runs, so the history sets it.
 */
export function lrCeiling(runs: readonly LoraRun[], base: BaseId): number | null {
  const rates = runs
    .filter((r) => r.bred && onBase(r, base) && typeof r.bred.lr === 'number' && (r.diverged || /^diverged\b/.test(r.reason ?? '')))
    .map((r) => r.bred!.lr!);
  return rates.length ? Math.min(...rates) : null;
}

/**
 * One or two genes of `parent` changed, each to another value within its bounds (1.4). Without
 * `mixable` (the parent's data holds no test-writing examples, or only those) the data mix is not
 * a gene it can change, since no share of it could be met. With `lrBelow` (`lrCeiling`, Dec 12) the
 * learning rate only changes to a rate under it.
 */
export function mutate(parent: Genes, seed: number, mixable = true, lrBelow: number | null = null): { genes: Genes; changed: Gene[] } {
  const r = rng(seed);
  const count = r() < 0.5 ? 1 : 2;
  const pool: Gene[] = GENES.filter((g) => mixable || g !== 'testsShare');
  const changed: Gene[] = [];
  const genes: Genes = { ...parent };
  while (changed.length < count && pool.length) {
    const gene = pool.splice(Math.floor(r() * pool.length), 1)[0];
    const options = (BOUNDS[gene] as readonly (number | null)[]).filter((v) => v !== parent[gene] && (gene !== 'lr' || lrBelow === null || (v as number) < lrBelow));
    if (!options.length) continue;
    (genes as unknown as Record<Gene, number | null>)[gene] = options[Math.floor(r() * options.length)];
    changed.push(gene);
  }
  return { genes, changed: changed.sort((a, b) => GENES.indexOf(a) - GENES.indexOf(b)) };
}

/** How a gene reads in a child's name and the Brief. */
export function geneWords(gene: Gene, v: number | null): string {
  if (gene === 'lr') return `lr ${Number(v).toExponential(0)}`;
  if (gene === 'rank') return `rank ${v}`;
  if (gene === 'layers') return v === -1 ? 'every layer' : `${v} layers`;
  if (gene === 'epochs') return `${v} ${v === 1 ? 'epoch' : 'epochs'}`;
  return v === null ? 'the data as built' : `${Math.round(Number(v) * 100)}% test examples`;
}

/** Whether a child with these genes may start from its parent's adapter: same rank and layers, so the tensors line up. */
export function warmStarts(parent: Genes, child: Genes): boolean {
  return parent.rank === child.rank && parent.layers === child.layers;
}

/** A mutant's birth (operator 2): one generation on, its genes in its recipe and adapter, its parent's base and traits. */
export function mutantBirth(parent: GenomeV2, m: { genes: Genes; changed: Gene[] }, seed: number, now: number): GenomeBirth {
  const label = baseSpec(parent.base.id)?.label ?? parent.base.id;
  const warm = warmStarts(genesOf(parent), m.genes);
  return {
    name: `${label} gen ${parent.generation + 1}, ${m.changed.map((g) => geneWords(g, m.genes[g])).join(', ')}`,
    generation: parent.generation + 1,
    parents: [parent.id],
    base: { ...parent.base },
    adapter: { method: 'lora', rank: m.genes.rank, scale: LORA_SCALE, layers: m.genes.layers, targetModules: null, made: { kind: 'trained' }, loraId: null, sha256: null },
    recipe: {
      dataMix: { ...(parent.recipe?.dataMix ?? { verified: 1 }) },
      repoWeights: { ...(parent.recipe?.repoWeights ?? {}) },
      format: parent.recipe?.format ?? 'arena',
      epochs: m.genes.epochs,
      lr: m.genes.lr,
      maxSeq: parent.recipe?.maxSeq ?? baseSpec(parent.base.id)?.maxSeq ?? 8192,
      seed,
      dataHash: null,
      testsShare: m.genes.testsShare,
      warmFrom: warm ? (parent.adapter?.loraId ?? null) : null,
      mutated: [...m.changed],
    },
    traits: { ...parent.traits },
    bornAt: new Date(now).toISOString(),
  };
}

/** A cross's birth (operator 3): its parents (the fittest first) of one base, its method and equal weights, no recipe of its own. */
export function crossBirth(parents: GenomeV2[], method: Method, now: number): GenomeBirth {
  if (parents.length < 2 || new Set(parents.map((p) => p.base.id)).size !== 1) throw new Error('A cross takes two or three parents of one base');
  const first = parents[0];
  const label = baseSpec(first.base.id)?.label ?? first.base.id;
  const ranks = parents.map((p) => genesOf(p).rank);
  const weights = parents.map(() => Math.round((1 / parents.length) * 1e6) / 1e6);
  return {
    name: `${label} gen ${Math.max(...parents.map((p) => p.generation)) + 1}, ${method} of ${parents.map((p) => p.id.slice(2, 8)).join(' and ')}`,
    generation: Math.max(...parents.map((p) => p.generation)) + 1,
    parents: parents.map((p) => p.id),
    base: { ...first.base },
    adapter: {
      method: 'lora',
      rank: method === 'linear' ? ranks.reduce((a, b) => a + b, 0) : Math.max(...ranks),
      scale: LORA_SCALE,
      layers: genesOf(first).layers,
      targetModules: null,
      made: { kind: 'merged', merge: { method, parents: parents.map((p) => p.id), weights, ...(method === 'linear' ? {} : { density: BREED.density }) } },
      loraId: null,
      sha256: null,
    },
    recipe: null,
    traits: { ...first.traits },
    bornAt: new Date(now).toISOString(),
  };
}

// ---------------------------------------------------------------- the night's plan (1.8)

export interface PlanStep {
  kind: 'cross' | 'mutate' | 'screen';
  /** The child's genome id (a cross's or mutant's is known before it is bred: the hash of its birth). */
  child: string;
  name: string;
  /** Genome ids. */
  parents: string[];
  method?: Method;
  genes?: Gene[];
  /** A mutant's seed: its genes and its train's order follow from it. */
  seed?: number;
  /** Whether its parent's data could be mixed (it holds both kinds of example): the genes the seed could change. */
  mixable?: boolean;
  /** The rate its learning rate stays under (`lrCeiling`, Dec 12), kept so the night breeds the child it planned. */
  lrBelow?: number;
  /** The estimate it was planned with. */
  minutes: number;
}

export interface NightPlan {
  night: string;
  at: string;
  base: BaseId | null;
  /** Minutes left in the window when it was planned (less the margin), and the minutes it planned. */
  minutes: { left: number; planned: number };
  steps: PlanStep[];
  /** Steps it left out, and why. */
  skipped: Array<{ name: string; why: string }>;
  /** Why it plans nothing, or null. */
  why: string | null;
}

export interface PlanInput {
  night: string;
  now: number;
  /** When the window (or Train now) ends; the plan fills what is left of it. */
  windowEnd: number;
  genomes: readonly GenomeV2[];
  /** LoRA runs, for which adapters are trained and the parents' runs a screen would reuse. */
  runs: readonly LoraRun[];
  /** The planted race and breeding tasks a screen can use, before the cap. */
  screenTasks: number;
  /** Whether a parent's LoRA has already raced the screen tasks (its runs are reused, not raced again). */
  screenedBefore: (loraId: string) => boolean;
  /** Whether a LoRA's data holds both source and test-writing examples, so its mix can be changed; all can when absent. */
  mixable?: (loraId: string) => boolean;
}

/** Breeds the plan's children only when it may: a minute estimate per step from 1.8, trains by their epochs. */
function trainMinutes(base: BaseId, epochs: number): number {
  return Math.ceil((BREED.minutes.train[base] * epochs) / 3);
}

/**
 * The night's plan (1.8): on the first breedable base with a living genome and an unfrozen line,
 * the children already trained but unscreened are screened first, then up to three crosses of the
 * two fittest living genomes (when there are two), one mutant of the fittest, and screens of tonight's
 * children, at most two screens in all; each step only when its estimate fits what is left of the
 * window. Pure: the same input plans the same night.
 */
export function planNight(i: PlanInput): NightPlan {
  const plan: NightPlan = { night: i.night, at: new Date(i.now).toISOString(), base: null, minutes: { left: 0, planned: 0 }, steps: [], skipped: [], why: null };
  const left = Math.max(0, Math.floor((i.windowEnd - i.now) / 60_000) - BREED.minutes.margin);
  plan.minutes.left = left;
  const all = new Map(i.genomes.map((g) => [g.id, g]));
  const trained = new Set(i.runs.filter((r) => r.status === 'trained').map((r) => r.id));
  const alive = i.genomes.filter((g) => isLiving(g) && trained.has(g.adapter!.loraId!));
  const tasks = Math.min(BREED.screenTasks, i.screenTasks);
  const fits = (s: PlanStep): boolean => {
    if (plan.minutes.planned + s.minutes > left) {
      plan.skipped.push({ name: s.name, why: `${s.minutes} minutes do not fit the ${left - plan.minutes.planned} left in the window` });
      return false;
    }
    plan.steps.push(s);
    plan.minutes.planned += s.minutes;
    return true;
  };
  const screenMinutes = (child: GenomeV2): number => {
    const parentLora = all.get(child.parents[0])?.adapter?.loraId ?? null;
    const racers = parentLora && i.screenedBefore(parentLora) ? 1 : 2;
    return tasks * BREED.minutes.task * racers;
  };
  const base = BREEDABLE.find((b) => alive.some((g) => g.base.id === b && !lineFrozen(rootOf(g, all), i.genomes)));
  if (!base) {
    plan.why = alive.some((g) => BREEDABLE.includes(g.base.id)) ? 'Every breedable line is frozen' : "No trained adapter on a base the graduates' server can serve";
    return plan;
  }
  plan.base = base;
  if (left <= 0) {
    plan.why = 'No time is left in the window';
    return plan;
  }
  let screens = 0;
  const screen = (g: GenomeV2): void => {
    if (screens >= 2) return;
    if (tasks === 0) {
      plan.skipped.push({ name: g.name, why: 'no planted race or breeding task to screen it on' });
      return;
    }
    if (fits({ kind: 'screen', child: g.id, name: g.name, parents: g.parents, minutes: screenMinutes(g) })) screens++;
  };
  const mine = alive.filter((g) => g.base.id === base);
  // a child an earlier night began and a gate paused (its LoRA run paused or training) goes on first, from its checkpoint
  const runsById = new Map(i.runs.map((r) => [r.id, r]));
  for (const g of i.genomes.filter((x) => x.base.id === base && isChild(x) && (x.status === 'planned' || x.status === 'training'))) {
    const run = g.adapter?.loraId ? runsById.get(g.adapter.loraId) : undefined;
    if (run && run.status !== 'paused' && run.status !== 'training') continue;
    const merged = g.adapter?.made.kind === 'merged';
    const left = run && run.iters > 0 ? Math.max(0.1, 1 - run.saved / run.iters) : 1;
    fits({ kind: merged ? 'cross' : 'mutate', child: g.id, name: g.name, parents: g.parents, ...(merged ? { method: g.adapter!.made.merge!.method } : {}), minutes: merged ? BREED.minutes.merge : Math.ceil(trainMinutes(base, g.recipe?.epochs ?? 3) * left) });
  }
  // children trained on an earlier night and never screened go next
  for (const g of mine.filter((x) => isChild(x) && !x.screen).sort((a, b) => b.bornAt.localeCompare(a.bornAt))) screen(g);
  const parents = mine
    .map((g) => ({ g, f: fitness(g, all) }))
    .filter((x): x is { g: GenomeV2; f: number } => x.f !== null && !lineFrozen(rootOf(x.g, all), i.genomes))
    .sort((a, b) => b.f - a.f || b.g.bornAt.localeCompare(a.g.bornAt))
    .map((x) => x.g);
  const tonight: GenomeV2[] = [];
  // a cross needs parents whose tensors line up: the fittest, and the next fittest that adapts the same layers
  const mate = parents.slice(1).find((p) => genesOf(p).layers === genesOf(parents[0]).layers);
  if (parents.length >= 2 && !mate) plan.skipped.push({ name: 'a cross', why: 'no second genome adapts the same layers as the fittest, so their tensors do not line up' });
  if (mate) {
    const pair = [parents[0], mate];
    for (const method of METHODS) {
      const birth = crossBirth(pair, method, i.now);
      const id = genomeIdOf(birth);
      if (all.has(id)) continue;
      if (fits({ kind: 'cross', child: id, name: birth.name, parents: birth.parents, method, minutes: BREED.minutes.merge })) tonight.push({ ...birth, id, status: 'planned', screen: null });
    }
  }
  if (parents.length >= 1) {
    const p = parents[0];
    for (let k = 0; k < 8; k++) {
      const seed = seedOf(i.night, p.id, String(k));
      const mixable = i.mixable ? i.mixable(p.adapter!.loraId!) : true;
      const lrBelow = lrCeiling(i.runs, p.base.id);
      const m = mutate(genesOf(p), seed, mixable, lrBelow);
      const birth = mutantBirth(p, m, seed, i.now);
      const id = genomeIdOf(birth);
      if (all.has(id)) continue;
      if (fits({ kind: 'mutate', child: id, name: birth.name, parents: birth.parents, genes: m.changed, seed, mixable, ...(lrBelow !== null ? { lrBelow } : {}), minutes: trainMinutes(base, m.genes.epochs) })) tonight.push({ ...birth, id, status: 'planned', screen: null });
      break;
    }
  }
  for (const g of tonight) screen(g);
  if (plan.steps.length === 0 && !plan.why) plan.why = plan.skipped.length ? 'Nothing fits what is left of the window' : 'Nothing to breed or screen';
  return plan;
}

// ---------------------------------------------------------------- adopting the LoRA runs

/**
 * Keeps the family tree true to the LoRA runs before a night breeds: a genome whose LoRA failed is
 * failed (A's generation 0 points at lora-66f6304a, whose weights were NaN); a first-line LoRA that
 * trained with no genome (a retrain of a base) becomes a generation-0 genome of its base, trained.
 * Answers the genomes it changed.
 */
export function adoptRuns(now: number): GenomeV2[] {
  const runs = new Map(loraRuns().map((r) => [r.id, r]));
  const out: GenomeV2[] = [];
  const genomes = listGenomes();
  for (const g of genomes) {
    const id = g.adapter?.loraId;
    const run = id ? runs.get(id) : undefined;
    if (!run || g.status === 'retired' || g.status === 'failed') continue;
    // a run recorded trained before the Dec 8 guard whose best validation loss is over its bound fails its
    // genome as a diverged train would, its record left as it is: it is never screened, raced or bred from
    const over = run.status === 'trained' && g.status !== 'graduated' ? overBound(run) : null;
    if (over) console.error(`palimpsest: ${g.name} fails without a screen or race: ${run.id} ${over}`);
    if (run.status === 'failed' || over) {
      const u = updateGenome(g.id, 'genome.trained', { status: 'failed' });
      if (u) out.push(u);
    } else if (run.status === 'trained' && (g.status === 'planned' || g.status === 'training')) {
      const u = updateGenome(g.id, 'genome.trained', { status: 'trained', ...(g.recipe ? { recipe: recipeWithMix({ ...g.recipe, dataHash: run.dataHash ?? null }, run.mix) } : {}), ...(g.adapter && run.bred?.merge?.sha256 ? { adapter: { ...g.adapter, sha256: run.bred.merge.sha256 } } : {}) });
      if (u) out.push(u);
    }
  }
  const held = new Set(genomes.map((g) => g.adapter?.loraId).filter(Boolean));
  for (const run of runs.values()) {
    if (run.bred || run.status !== 'trained' || held.has(run.id) || overBound(run)) continue;
    const spec = baseSpec(run.baseId ?? 'a');
    if (!spec) continue;
    const zero = genomes.find((g) => g.base.id === spec.id && g.generation === 0);
    const g = breed(
      {
        name: `${spec.label} gen 0, ${run.id}`,
        generation: 0,
        parents: [`base:${spec.id}`],
        base: zero ? { ...zero.base } : { id: spec.id, family: spec.family, repo: spec.repo, revision: spec.revision, params: spec.params, licence: spec.licence, tokenizerHash: null },
        adapter: { method: 'lora', rank: 8, scale: LORA_SCALE, layers: 16, targetModules: null, made: { kind: 'trained' }, loraId: run.id, sha256: null },
        recipe: recipeWithMix({ dataMix: { verified: 1 }, repoWeights: {}, format: 'arena', epochs: 3, lr: 1e-5, maxSeq: spec.maxSeq, seed: 0, dataHash: run.dataHash ?? null }, run.mix),
        traits: { instructions: GRADUATE_INSTRUCTIONS, tools: [], workflow: 'single', memory: 0, maxTurns: 0, temperature: 0 },
        bornAt: run.createdAt,
        status: 'trained',
      },
      'train',
    );
    out.push(g);
  }
  return out;
}

// ---------------------------------------------------------------- pruning (1.5)

/** Retires `g` with why, unless it is already retired or graduated. */
function retire(g: GenomeV2, why: string): GenomeV2 | null {
  if (g.status === 'retired' || g.status === 'graduated') return null;
  return updateGenome(g.id, 'genome.retired', { status: 'retired', retired: why });
}

/**
 * Pruning (1.5): a child that failed its screen is retired; a frozen line keeps only its fittest
 * living genome; past `BREED.perFamily` lines a family, the weakest lines are retired; past
 * `BREED.maxLiving` living genomes, the least fit. A graduate is never retired here. Answers the retired.
 */
export function prune(): GenomeV2[] {
  const out: GenomeV2[] = [];
  const push = (g: GenomeV2 | null): void => {
    if (g) out.push(g);
  };
  for (const g of listGenomes()) {
    if (isChild(g) && g.screen && !g.screen.passed && isLiving(g)) push(retire(g, `Its screen did not beat its parent (${g.screen.diff.toFixed(2)} [${g.screen.lo.toFixed(2)}, ${g.screen.hi.toFixed(2)}] over ${g.screen.tasks ?? 0} tasks)`));
  }
  let genomes = listGenomes();
  let all = new Map(genomes.map((g) => [g.id, g]));
  const score = (g: GenomeV2): number => fitness(g, all) ?? -1;
  const roots = [...new Set(genomes.filter(isLiving).map((g) => rootOf(g, all)))];
  for (const root of roots) {
    if (!lineFrozen(root, genomes)) continue;
    const line = genomes.filter((g) => isLiving(g) && rootOf(g, all) === root).sort((a, b) => score(b) - score(a));
    for (const g of line.slice(1)) push(retire(g, `Its line has had no screened improvement over ${BREED.frozenAfter} generations, so it is frozen and keeps only its fittest`));
  }
  genomes = listGenomes();
  all = new Map(genomes.map((g) => [g.id, g]));
  const families = new Set(genomes.map((g) => g.base.family));
  for (const fam of families) {
    const lines = [...new Set(genomes.filter((g) => isLiving(g) && g.base.family === fam).map((g) => rootOf(g, all)))]
      .map((root) => ({ root, best: Math.max(...genomes.filter((g) => isLiving(g) && rootOf(g, all) === root).map(score)) }))
      .sort((a, b) => b.best - a.best);
    for (const l of lines.slice(BREED.perFamily)) {
      for (const g of genomes.filter((x) => isLiving(x) && rootOf(x, all) === l.root)) push(retire(g, `Its family keeps its ${BREED.perFamily} strongest lines, and this line is not one of them`));
    }
  }
  genomes = listGenomes();
  all = new Map(genomes.map((g) => [g.id, g]));
  const living = genomes.filter(isLiving).sort((a, b) => score(b) - score(a) || b.bornAt.localeCompare(a.bornAt));
  for (const g of living.slice(BREED.maxLiving)) push(retire(g, `At most ${BREED.maxLiving} genomes live at once, and it is among the least fit`));
  return out;
}

// ---------------------------------------------------------------- the screen (1.5)

export interface ScreenResult {
  status: 'done' | 'stopped' | 'refused';
  reason: string | null;
  /** The paired difference child minus parent per task, over the tasks both finished. */
  diff: number;
  lo: number;
  hi: number;
  tasks: number;
}

/** Races `child` and `parent` (LoRA ids) on the screen tasks; the real one is Beagle's (`beagleScreen`). */
export type Screener = (child: LoraRun, parent: LoraRun, now: number) => Promise<ScreenResult>;

/** Where each arena's screen voyage is kept: `<school>/ctl/screens.json`, by arena and task set. */
function screensFile(): string {
  return join(paths().school, 'ctl', 'screens.json');
}

function screenVoyages(): Record<string, string> {
  try {
    const d = JSON.parse(readFileSync(screensFile(), 'utf8')) as unknown;
    return d && typeof d === 'object' ? (d as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function putScreenVoyage(key: string, voyage: string): void {
  const all = { ...screenVoyages(), [key]: voyage };
  mkdirSync(join(screensFile(), '..'), { recursive: true });
  writeFileSync(screensFile(), JSON.stringify(all, null, 2) + '\n');
}

/** The planted arenas a screen races on: built, ready or spent (their sealed split is never used here). */
function screenArenas(): string[] {
  return listArenas()
    .filter((a) => a.kind === 'planted' && (a.status === 'ready' || a.status === 'spent'))
    .map((a) => a.id)
    .sort();
}

/** How many planted race and breeding tasks a screen may use now, from the school's own arena tasks. */
export async function screenTaskCount(): Promise<number> {
  const ids = new Set(screenArenas());
  let n = 0;
  for (const a of listArenas()) if (ids.has(a.id)) n += a.tasks.race + a.tasks.breeding;
  return Math.min(n, BREED.screenTasks);
}

/** Whether `lora` has raced any screen voyage's tasks already (its runs are reused). */
async function screenedBefore(lora: string): Promise<boolean> {
  const ids = Object.values(screenVoyages());
  if (!ids.length) return false;
  try {
    const b = await (await import('./beagle.js')).loadBeagle();
    const row = b.store.open().prepare(`SELECT COUNT(*) AS n FROM runs WHERE genome = ? AND voyage IN (${ids.map(() => '?').join(', ')})`).get(lora, ...ids) as { n: number };
    return row.n > 0;
  } catch {
    return false;
  }
}

/**
 * The screen's tasks less every task whose pass is in the child's or the parent's data (Stage 6, the
 * spec's 1.5: "the breeding split's tasks the child's data never saw"), so neither is scored on a task
 * it trained on. Their order is kept.
 */
export function unseenTasks<T extends { id: string }>(rows: readonly T[], child: Pick<LoraRun, 'mix' | 'examples'>, parent: Pick<LoraRun, 'mix' | 'examples'>): T[] {
  const seen = new Set([...mixOfRun(child).tasks, ...mixOfRun(parent).tasks]);
  return rows.filter((r) => !seen.has(r.id));
}

/**
 * At most `room` of the arenas' tasks, taken round-robin (Dec 7): each arena's first task, then each
 * one's second, and so on, so every arena with a task is in the screen; on Dec 6 the arenas were taken
 * whole in id order and ember had 29 of the 30. Each arena's own order is kept (race first, then
 * breeding, by id), and so is the arenas' order; an arena left with no task is left out.
 */
export function spreadTasks<T>(arenas: ReadonlyArray<{ arena: string; tasks: readonly T[] }>, room: number): Array<{ arena: string; tasks: T[] }> {
  const taken = arenas.map(() => 0);
  let left = Math.max(0, Math.floor(room));
  for (let depth = 0; left > 0; depth++) {
    let any = false;
    for (let i = 0; i < arenas.length && left > 0; i++) {
      if (depth < arenas[i].tasks.length) {
        taken[i]++;
        left--;
        any = true;
      }
    }
    if (!any) break;
  }
  return arenas.map((a, i) => ({ arena: a.arena, tasks: a.tasks.slice(0, taken[i]) })).filter((a) => a.tasks.length > 0);
}

/**
 * The real screen: the child and its parent, served in turn by the graduates' server behind the
 * heavy gate (a train of kind `eval`, as a sealed race holds it), race the planted arenas' race and
 * breeding tasks (race first, then breeding, by id, at most `BREED.screenTasks` spread round-robin over the arenas, `spreadTasks`) in one Beagle voyage
 * per arena and task set, generation 0, so a parent's runs are reused. The stop file, the switch, a
 * heavy train or the gate stop it; Beagle keeps the runs done, so the next night goes on from them.
 * Every call is charged `train` to the city under the child's LoRA. The sealed split is never read.
 */
export const beagleScreen: Screener = async (child, parent, now) => {
  const mlx = await import('../market/mlx.js');
  const { loadBeagle, schoolDriver, useDriver } = await import('./beagle.js');
  const refused = (reason: string): ScreenResult => ({ status: 'refused', reason, diff: 0, lo: 0, hi: 0, tasks: 0 });
  if (!getSettings().school.enabled) return refused('The Institute is off');
  if (mlx.heavyRunning()) return refused(`${mlx.heavyRunning()} holds the machine`);
  if (liveTrains().length > 0) return refused('A train is already running');
  const g = await readGate('heavy', now);
  if (!g.ok) return { ...refused(g.reason ?? 'the gate closed'), status: 'stopped' };
  const b = await loadBeagle();
  const arenas = screenArenas();
  if (arenas.some((a) => !b.arenas.arenaIds().includes(a))) await registerArenas();
  const db = b.store.open();
  const each: Array<{ arena: string; tasks: Array<{ id: string; input: string; truth: string | null }> }> = [];
  for (const a of arenas) {
    if (!b.arenas.arenaIds().includes(a)) continue;
    const rows = db
      .prepare("SELECT id, input, truth FROM tasks WHERE arena = ? AND split IN ('race', 'breeding') ORDER BY CASE split WHEN 'race' THEN 0 ELSE 1 END, id")
      .all(b.arenas.dataOf(a)) as Array<{ id: string; input: string; truth: string | null }>;
    each.push({ arena: a, tasks: unseenTasks(rows, child, parent) });
  }
  const plan = spreadTasks(each, BREED.screenTasks);
  if (!plan.length) return refused('No planted race or breeding task to screen on');

  const t0 = Date.now();
  const clock = () => now + (Date.now() - t0);
  const ctl = new AbortController();
  const train: TrainState = { id: `train-eval-${randomUUID().slice(0, 8)}`, kind: 'eval', status: 'running', reason: null, startedAt: new Date(now).toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 };
  const unhold = holdTrain(train, (reason) => ctl.abort(reason));
  const unregister = registerAbort(() => ctl.abort(TURNED_OFF_REASON));
  const restore = oneRunAtATime(b);
  // no call answered and no run scored for the watch's length stops the screen (Dec 5); a stopped screen goes on the next night
  const watch = raceWatch();
  const inner = schoolDriver({ voyageId: child.id, designer: getSettings().school.designer, signal: ctl.signal, now: clock, kind: 'train' });
  useDriver(async (provider, name, turns, call) => {
    const reply = await inner(provider, name, turns, call);
    watch.touch();
    return reply;
  });
  const reasonOf = (s: AbortSignal): string => (s.reason instanceof Error ? s.reason.message : String(s.reason ?? 'stopped'));
  const checkNow = (): boolean => {
    if (ctl.signal.aborted) return true;
    if (existsSync(paths().stop)) ctl.abort('The stop file is set.');
    else if (!getSettings().school.enabled) ctl.abort(TURNED_OFF_REASON);
    else if (mlx.heavyRunning()) ctl.abort(`${mlx.heavyRunning()} took the machine`);
    return ctl.signal.aborted;
  };
  let lastGate = Date.now();
  const timer = setInterval(() => {
    if (checkNow()) return;
    if (watch.stalled()) {
      ctl.abort(watch.reason);
      return;
    }
    if (Date.now() - lastGate >= GATE.pollMs) {
      lastGate = Date.now();
      void readGate('heavy', clock()).then(
        (gs) => {
          if (!gs.ok && !ctl.signal.aborted) ctl.abort(gs.reason ?? 'the gate closed');
        },
        () => undefined,
      );
    }
  }, watch.pollMs);
  timer.unref?.();
  /** Every run of the screen, the parent's reused ones included, for the school's map (shown, never recorded). */
  const runCount = { all: plan.reduce((n, p) => n + 2 * p.tasks.length, 0), before: 0 };
  const lora = { id: child.id };
  const mine: number[] = [];
  const theirs: number[] = [];
  let stop: string | null = null;
  try {
    for (const p of plan) {
      if (checkNow()) {
        stop = reasonOf(ctl.signal);
        break;
      }
      // keyed by how tasks are shown too (Dec 8): a parent's runs from before a task that names no file showed the
      // repo layout were shown other words, and a child is never paired against them
      const key = `${p.arena}:${createHash('sha256').update(`${TASK_SHOW}\n${p.tasks.map((t) => t.id).join('\n')}`).digest('hex').slice(0, 12)}`;
      let voyage = screenVoyages()[key];
      if (!voyage) {
        voyage = b.race.startVoyage(p.arena, { concurrency: 1, population: 2, generations: 1, raceTasks: p.tasks.length, localAgents: true, localOnly: true, seed: 1 }).id;
        putScreenVoyage(key, voyage);
      }
      const tools = b.arenas.getArena(p.arena).tools.map((t) => t.name);
      const r = await b.race.race(voyage, 0, [raceGenome(child.id, `mlx:${child.id}`, tools), raceGenome(parent.id, `mlx:${parent.id}`, tools)], {
        baselines: false,
        tasks: p.tasks,
        signal: ctl.signal,
        onEvent: (e) => {
          if (e.type !== 'run') return;
          watch.touch();
          // runs reused from before are counted as done, so the ring starts where the screen does
          const done = runCount.before + (b.store.open().prepare('SELECT COUNT(*) AS n FROM runs WHERE voyage = ? AND generation = 0 AND genome IN (?, ?)').get(voyage, child.id, parent.id) as { n: number }).n;
          emit('race.task', { lora, train: { id: train.id, kind: train.kind }, arena: p.arena, genome: e.genome, task: e.task, score: e.score, tasks: { done, of: runCount.all } });
        },
      });
      runCount.before += 2 * p.tasks.length;
      if (!r.complete) {
        stop = ctl.signal.aborted ? reasonOf(ctl.signal) : (r.reason ?? 'the screen stopped');
        break;
      }
      const runs = db.prepare('SELECT genome, task, score FROM runs WHERE voyage = ? AND generation = 0 AND genome IN (?, ?)').all(voyage, child.id, parent.id) as Array<{ genome: string; task: string; score: number }>;
      for (const t of p.tasks) {
        const c = runs.find((x) => x.genome === child.id && x.task === t.id);
        const q = runs.find((x) => x.genome === parent.id && x.task === t.id);
        if (c && q) {
          mine.push(c.score);
          theirs.push(q.score);
        }
      }
    }
  } catch (err) {
    stop = ctl.signal.aborted ? reasonOf(ctl.signal) : err instanceof Error ? err.message : String(err);
  } finally {
    clearInterval(timer);
    unregister();
    useDriver(null);
    restore();
    unhold();
  }
  if (stop !== null) return { status: 'stopped', reason: stop, diff: 0, lo: 0, hi: 0, tasks: mine.length };
  if (!mine.length) return refused('No screen task was finished by both the child and its parent');
  const d = pairedCi(mine, theirs, 1);
  return { status: 'done', reason: null, ...d, tasks: mine.length };
};

// ---------------------------------------------------------------- the night

export interface BreedDeps {
  merge: (c: ChildMerge, now: number) => Promise<LoraTrainResult>;
  train: (now: number, o: { child: ChildTrain }) => Promise<LoraTrainResult>;
  screen: Screener;
  /** The planted tasks a screen may use. */
  screenTasks: () => Promise<number>;
  screenedBefore: (lora: string) => Promise<boolean>;
  /** Whether a LoRA's own copy of its data holds both kinds of example. */
  mixable: (lora: string) => boolean;
}

const realDeps: BreedDeps = { merge: mergeLoras, train: (now, o) => trainLora(now, o), screen: beagleScreen, screenTasks: screenTaskCount, screenedBefore, mixable: dataMixable };
let deps: BreedDeps = realDeps;

/** Replaces some of the operators and the screen over the ones installed now (tests), or `null` for the real ones. */
export function setBreedDeps(d: Partial<BreedDeps> | null): void {
  deps = d ? { ...deps, ...d } : realDeps;
}

/** When the training window (or Train now) that `now` falls in ends; `now` itself when it is in neither. */
export function windowEnd(now: number): number {
  const s = getSettings().school;
  const until = s.trainNowUntil ? Date.parse(s.trainNowUntil) : NaN;
  const trainNow = Number.isFinite(until) && until > now ? until : now;
  if (!inWindow(s.window, now)) return trainNow;
  const [h, m] = s.window.to.split(':').map(Number);
  const d = new Date(now);
  let end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();
  if (end <= now) end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, h, m).getTime();
  return Math.max(end, trainNow);
}

/** The plan recorded for `night`, or null. */
export function planOf(night: string): NightPlan | null {
  const e = query({ kind: 'breeding.planned' }).filter((x) => (x.data as { plan?: NightPlan }).plan?.night === night).at(-1);
  return e ? ((e.data as { plan: NightPlan }).plan ?? null) : null;
}

/** The report recorded for `night`, or null. */
export function reportOf(night: string): BreedingReport | null {
  const e = query({ kind: 'breeding.reported' }).filter((x) => (x.data as { report?: BreedingReport }).report?.night === night).at(-1);
  return e ? ((e.data as { report: BreedingReport }).report ?? null) : null;
}

const runOf = (genome: GenomeV2 | null): LoraRun | null => (genome?.adapter?.loraId ? (loraRuns().find((r) => r.id === genome.adapter!.loraId) ?? null) : null);

/** Breeds a planned child's genome, the same as the planner's (`breed` answers the one already bred). */
function birthFor(step: PlanStep, now: number): GenomeV2 | null {
  const had = getGenome(step.child);
  if (had) return had;
  const parents = step.parents.map((p) => getGenome(p));
  if (parents.some((p) => !p)) return null;
  const ps = parents as GenomeV2[];
  if (step.kind === 'cross' && step.method) {
    const g = breed(crossBirth(ps, step.method, now), 'cross');
    return g.id === step.child ? g : null;
  }
  if (step.kind === 'mutate' && step.seed !== undefined) {
    const birth = mutantBirth(ps[0], mutate(genesOf(ps[0]), step.seed, step.mixable ?? true, step.lrBelow ?? null), step.seed, now);
    if (genomeIdOf(birth) === step.child) return breed(birth, 'mutate');
  }
  return null;
}

type StepOutcome = 'done' | 'waiting' | 'failed';

async function runStep(step: PlanStep, now: number): Promise<StepOutcome> {
  if (step.kind === 'screen') {
    const g = getGenome(step.child);
    if (!g) return 'failed';
    if (g.screen || !isLiving(g)) return 'done';
    const child = runOf(g);
    const parentGenome = getGenome(g.parents[0]);
    const parent = runOf(parentGenome);
    if (!child || child.status !== 'trained' || !parent || parent.status !== 'trained') return 'failed';
    // a child or parent over its validation-loss bound (Dec 8) spends no screen
    const over = overBound(child) ? `${child.id} ${overBound(child)}` : overBound(parent) ? `its parent ${parent.id} ${overBound(parent)}` : null;
    if (over) {
      console.error(`palimpsest: ${g.name} was not screened: ${over}`);
      return 'failed';
    }
    const r = await deps.screen(child, parent, now);
    if (r.status === 'stopped') return 'waiting';
    if (r.status === 'refused') {
      console.error(`palimpsest: ${g.name} was not screened: ${r.reason}`);
      return 'failed';
    }
    const passed = r.lo > BREED.screenLo && r.diff > 0;
    updateGenome(g.id, 'genome.screened', { status: passed ? 'screened' : g.status, screen: { diff: r.diff, lo: r.lo, hi: r.hi, tasks: r.tasks, parent: parentGenome!.id, passed } });
    return 'done';
  }
  const g = birthFor(step, now);
  if (!g) return 'failed';
  if (g.status === 'trained' || g.status === 'screened' || g.status === 'failed' || g.status === 'retired' || g.status === 'graduated') return 'done';
  const parentRuns = g.parents.map((p) => runOf(getGenome(p)));
  if (parentRuns.some((r) => !r || r.status !== 'trained')) {
    updateGenome(g.id, 'genome.trained', { status: 'failed' });
    return 'failed';
  }
  let r: LoraTrainResult;
  if (step.kind === 'cross') {
    const merge = g.adapter!.made.merge!;
    r = await deps.merge({ genome: g.id, parents: parentRuns.map((x) => x!.id), weights: merge.weights, method: merge.method, density: merge.density ?? null, seed: seedOf(g.id) }, now);
  } else {
    const genes = genesOf(g);
    r = await deps.train(now, { child: { genome: g.id, parentLora: parentRuns[0]!.id, lr: genes.lr, layers: genes.layers, rank: genes.rank, epochs: genes.epochs, testsShare: genes.testsShare, warm: !!g.recipe?.warmFrom, seed: g.recipe?.seed ?? 0 } });
  }
  if (r.lora && g.adapter && g.adapter.loraId !== r.lora.id) updateGenome(g.id, 'genome.trained', { status: 'training', adapter: { ...g.adapter, loraId: r.lora.id } });
  if (r.status === 'waiting' || r.status === 'paused') return 'waiting';
  const now0 = getGenome(g.id)!;
  if (r.status === 'trained' && r.lora) {
    updateGenome(g.id, 'genome.trained', {
      status: 'trained',
      adapter: { ...now0.adapter!, loraId: r.lora.id, sha256: r.lora.bred?.merge?.sha256 ?? null },
      ...(now0.recipe ? { recipe: recipeWithMix({ ...now0.recipe, dataHash: r.lora.dataHash ?? null }, r.lora.mix) } : {}),
    });
    return 'done';
  }
  updateGenome(g.id, 'genome.trained', { status: 'failed' });
  console.error(`palimpsest: ${g.name} was not made: ${r.reason ?? r.status}`);
  return 'failed';
}

export interface BreedNightResult {
  status: 'off' | 'planned' | 'waiting' | 'done';
  plan: NightPlan | null;
}

/**
 * The tick's breeding step (Stage 5), from night `BREED.from` on, after the night's LoRA: the family
 * tree kept true to the LoRA runs, pruned, tonight's plan written to the ledger (once) and its steps
 * run in order. A step a gate or a pause stopped answers `waiting`, and a later tick tonight goes on;
 * a step that failed is passed over. When every step is done the night is reported.
 */
export async function breedNight(now: number = Date.now()): Promise<BreedNightResult> {
  const night = nightOf(now);
  if (night < BREED.from || !getSettings().school.enabled) return { status: 'off', plan: null };
  adoptRuns(now);
  prune();
  let plan = planOf(night);
  if (!plan) {
    const n = await deps.screenTasks();
    const runs = loraRuns();
    const genomes = listGenomes();
    const parentLoras = genomes.map((g) => g.adapter?.loraId).filter((x): x is string => !!x);
    const before = new Set<string>();
    for (const l of parentLoras) if (await deps.screenedBefore(l)) before.add(l);
    plan = planNight({ night, now, windowEnd: windowEnd(now), genomes, runs, screenTasks: n, screenedBefore: (l) => before.has(l), mixable: deps.mixable });
    record('breeding.planned', { plan });
  }
  const began = Date.now();
  for (const step of plan.steps) {
    if (!getSettings().school.enabled) return { status: 'waiting', plan };
    const outcome = await runStep(step, now + (Date.now() - began));
    if (outcome === 'waiting') return { status: 'waiting', plan };
  }
  prune();
  if (!reportOf(night)) record('breeding.reported', { report: reportNight(plan) });
  return { status: 'done', plan };
}

// ---------------------------------------------------------------- the race (graduation)

/**
 * The tick's graduation step (ruling 25 and Stage 5), at most one sealed race a night: the first
 * line's adapter when one is due (lora.ts `graduateDue`, against the base, as before); else the best
 * screened child of a breedable base, against its first parent's adapter. The genome is recorded
 * `genome.raced`, and `genome.graduated` when it graduates.
 */
export async function raceNight(now: number = Date.now()): Promise<Graduate | null> {
  if (firstLineDue() !== null || nightOf(now) < BREED.from) return graduateDue(now);
  const runs = new Map(loraRuns().map((r) => [r.id, r]));
  const candidates = listGenomes()
    .filter((g) => g.status === 'screened' && g.screen?.passed && BREEDABLE.includes(g.base.id) && g.adapter?.loraId)
    .filter((g) => {
      const run = runs.get(g.adapter!.loraId!);
      if (!run || run.status !== 'trained' || run.evaluationHeld || overBound(run)) return false;
      const evs = run.evaluations ?? [];
      return !raceSettled(run) && countedStops(evs) < EVAL_RETRIES;
    })
    .sort((a, b) => b.screen!.diff - a.screen!.diff || b.screen!.lo - a.screen!.lo);
  const g = candidates[0];
  if (!g) {
    console.error(`${NO_RACE}, and no screened child waits for one`);
    return null;
  }
  const run = runs.get(g.adapter!.loraId!)!;
  const parent = runOf(getGenome(g.screen?.parent ?? g.parents[0]));
  if (!parent) {
    console.error(`palimpsest: ${g.name} was not raced: its parent has no adapter record`);
    return null;
  }
  try {
    const grad = await graduate(run.id, now, { against: parent.id });
    const after = loraRuns().find((r) => r.id === run.id);
    if (grad) updateGenome(g.id, 'genome.graduated', { status: 'graduated' });
    else if ((after?.evaluations ?? []).some((e) => e.status !== 'stopped')) updateGenome(g.id, 'genome.raced', {});
    return grad;
  } catch (err) {
    if (!(err instanceof EvaluationRefused)) throw err;
    console.error(`palimpsest: ${g.name} was not raced: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------- the report (the morning Brief)

export interface BreedingReport {
  night: string;
  base: BaseId | null;
  children: Array<{ genome: string; name: string; how: PlanStep['kind']; parent: string | null; status: GenomeV2['status'] | 'not made'; screen: GenomeV2['screen'] }>;
  /** The child that beat its parent by the most, or null. */
  best: { genome: string; name: string; parent: string; parentName: string; diff: number; lo: number; hi: number; tasks: number } | null;
  sentence: string;
}

const two = (x: number): string => x.toFixed(2);

/** What came of a night's plan, read from the genomes as they stand: which child beat its parent and by how much, or that none did. */
export function reportNight(plan: NightPlan): BreedingReport {
  const ids = [...new Set(plan.steps.map((s) => s.child))];
  const made = plan.steps.filter((s) => s.kind !== 'screen').map((s) => s.child);
  const children = ids.map((id) => {
    const g = getGenome(id);
    const step = plan.steps.find((s) => s.child === id && s.kind !== 'screen') ?? plan.steps.find((s) => s.child === id)!;
    return { genome: id, name: g?.name ?? step.name, how: step.kind, parent: g?.screen?.parent ?? step.parents[0] ?? null, status: g?.status ?? ('not made' as const), screen: g?.screen ?? null };
  });
  const screened = children.filter((c) => c.screen);
  const winners = screened.filter((c) => c.screen!.passed).sort((a, b) => b.screen!.diff - a.screen!.diff);
  const w = winners[0];
  const parentName = (id: string | null): string => (id ? (getGenome(id)?.name ?? id) : 'its parent');
  const best = w ? { genome: w.genome, name: w.name, parent: w.parent!, parentName: parentName(w.parent), diff: w.screen!.diff, lo: w.screen!.lo, hi: w.screen!.hi, tasks: w.screen!.tasks ?? 0 } : null;
  const label = plan.base ? (baseSpec(plan.base)?.label ?? plan.base) : null;
  let sentence: string;
  if (plan.steps.length === 0) {
    sentence = `No breeding last night: ${plan.why ?? 'nothing was planned'}.`;
  } else {
    const bred = made.filter((id) => {
      const s = getGenome(id)?.status;
      return s && s !== 'planned' && s !== 'training' && s !== 'failed';
    }).length;
    const head = `Last night's breeding on ${label}: ${bred} of ${made.length} ${made.length === 1 ? 'child' : 'children'} made, ${screened.length} screened.`;
    if (best) {
      sentence = `${head} ${best.name} beat its parent ${best.parentName} by ${two(best.diff)} (interval ${two(best.lo)} to ${two(best.hi)}) on ${best.tasks} screen tasks.`;
    } else if (screened.length) {
      const top = [...screened].sort((a, b) => b.screen!.diff - a.screen!.diff)[0];
      sentence = `${head} None beat its parent; the closest was ${top.name} at ${two(top.screen!.diff)} (interval ${two(top.screen!.lo)} to ${two(top.screen!.hi)}) on ${top.screen!.tasks ?? 0} tasks.`;
    } else {
      sentence = `${head} None was screened before the window closed, so none beat its parent yet.`;
    }
  }
  return { night: plan.night, base: plan.base, children, best, sentence };
}

/**
 * Writes the report of a planned night that has none, once its window has closed (or the night has
 * passed): the tick calls it before the gate, so a window that closed mid-step is still reported by
 * the morning. Answers what it wrote.
 */
export function reportDue(now: number = Date.now()): BreedingReport | null {
  const s = getSettings().school;
  const trainNow = s.trainNowUntil ? Date.parse(s.trainNowUntil) > now : false;
  const open = inWindow(s.window, now) || trainNow;
  for (const e of query({ kind: 'breeding.planned' })) {
    const plan = (e.data as { plan?: NightPlan }).plan;
    if (!plan || reportOf(plan.night)) continue;
    if (plan.night === nightOf(now) && open) continue;
    const report = reportNight(plan);
    record('breeding.reported', { report });
    return report;
  }
  return null;
}
