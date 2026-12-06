/**
 * The night's base (the breeding spec, 1.2 and Stage 3): which of the
 * school's bases the LoRA step trains tonight, and the heavy bases' preparation.
 *
 * - Until night `ROTATION_FROM` only base A trains, exactly as before: the
 *   night of Dec 3 to 4 retrains and races A, untouched.
 * - From then a base whose LoRA is unfinished (training or paused) goes on
 *   first; else the first base in `ROTATION` that is on disk (A by its
 *   config, the others by config and manifest) and has no LoRA yet, which
 *   is generation 0's first night; else A, as before.
 * - A heavy base (B, C) trains only after Ollama's loaded models are
 *   unloaded (`keep_alive: 0`), which is done only when no local market run
 *   is live, and only with 20 GB of memory free (`vm_stat`). The heavy gate
 *   (`readGate('heavy')`, 20 GB of free disk among the rest) still applies
 *   inside `trainLora`.
 *
 * One LoRA a night, as before (tick.ts keeps one LoRA step a night).
 */
import { BASES, baseSpec, ROTATION, type BaseId } from '../../shared/bases.js';
import { GATE } from '../../shared/school-rules.js';
import { getRunner } from '../exec.js';
import { liveWork } from '../market/budget.js';
import { ollamaBase } from '../market/ollama.js';
import { baseDir, baseOnDisk, recordBases } from './bases.js';
import { attachLora, generationZero, seedGenerationZero, settleLora } from './genomes.js';
import { baseReady, loraRuns, onBase, trainLora, type LoraRun, type LoraTrainResult } from './lora.js';
import { nightOf } from './tick.js';

/** The first night (nightOf, local) the bases rotate; before it only A trains. */
export const ROTATION_FROM = '2026-12-04';

export interface BaseState {
  onDisk: boolean;
  /** Its newest LoRA that did not fail, or null when it has none. */
  latest: LoraRun['status'] | null;
}

/** The base night `night` trains, from each base's state. */
export function nightBase(night: string, state: Record<BaseId, BaseState>): BaseId {
  if (night < ROTATION_FROM) return 'a';
  const ready = ROTATION.filter((id) => state[id]?.onDisk);
  const unfinished = ready.find((id) => state[id].latest === 'training' || state[id].latest === 'paused');
  if (unfinished) return unfinished;
  return ready.find((id) => state[id].latest === null) ?? 'a';
}

/** Each base's state as the disk and the LoRA records hold it now. */
export function baseStates(): Record<BaseId, BaseState> {
  const runs = loraRuns();
  const out = {} as Record<BaseId, BaseState>;
  for (const b of BASES) {
    // a bred child's run (Stage 5) is breeding.ts's, never the rotation's: it never holds a base's night
    const latest = runs.filter((r) => r.status !== 'failed' && onBase(r, b.id) && !r.bred).at(-1) ?? null;
    out[b.id] = { onDisk: b.id === 'a' ? baseReady() : baseOnDisk(b.id), latest: latest?.status ?? null };
  }
  return out;
}

// ---------------------------------------------------------------- before a heavy train

export interface HeavyDeps {
  /** Local market runs live now. */
  localLive: () => number;
  /** The models Ollama holds in memory. */
  loaded: () => Promise<string[]>;
  unload: (model: string) => Promise<void>;
  /** Free memory in GB, or null when it cannot be read. */
  freeMemoryGB: () => Promise<number | null>;
  /** Stops the graduates' mlx server (a sealed race's base and adapter) so its memory is free. */
  stopGraduates: () => Promise<void>;
}

/** `vm_stat`'s free, inactive, speculative and purgeable pages, in GB: what a train can have without swapping. */
export function parseVmStat(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  const pages = (name: string): number => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0);
  const free = pages('free') + pages('inactive') + pages('speculative') + pages('purgeable');
  return (free * Number(size[1])) / 1e9;
}

const realHeavy: HeavyDeps = {
  localLive: () => liveWork('local'),
  async loaded() {
    const res = await fetch(`${ollamaBase()}/api/ps`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return [];
    const body = (await res.json()) as { models?: Array<{ name?: unknown; model?: unknown }> };
    return (body.models ?? []).map((m) => String(m.model ?? m.name ?? '')).filter(Boolean);
  },
  async unload(model) {
    await fetch(`${ollamaBase()}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(30_000) });
  },
  async freeMemoryGB() {
    const r = await getRunner()('vm_stat', [], { timeoutMs: 5_000 });
    return r.code === 0 ? parseVmStat(r.stdout) : null;
  },
  async stopGraduates() {
    await (await import('../market/mlx.js')).stopServer({ drain: true });
  },
};

let heavyDeps: HeavyDeps = realHeavy;

/** Replaces how Ollama and the memory are read (tests), or `null` for the real ones. */
export function setHeavyDeps(d: Partial<HeavyDeps> | null): void {
  heavyDeps = d ? { ...realHeavy, ...d } : realHeavy;
}

/**
 * Makes room for a heavy train: with no local run live, unloads every model
 * Ollama holds; then needs `GATE.minFreeGB` of memory free. Null when it may
 * train, else why not. Never unloads while a local run is live.
 */
export async function prepareHeavy(): Promise<string | null> {
  if (heavyDeps.localLive() > 0) return 'a local job is running';
  try {
    for (const m of await heavyDeps.loaded()) await heavyDeps.unload(m);
  } catch (err) {
    console.error('palimpsest: Ollama\'s models could not be unloaded before a heavy train:', err);
  }
  // A sealed race just before (Dec 5) leaves the graduates' server holding the 7B base for its idle minutes.
  try {
    await heavyDeps.stopGraduates();
  } catch (err) {
    console.error('palimpsest: the graduates\' server could not be stopped before a heavy train:', err);
  }
  const free = await heavyDeps.freeMemoryGB();
  if (free === null) return 'could not read the free memory';
  return free >= GATE.minFreeGB ? null : `only ${Math.floor(free)} GB of memory free, a heavy base needs ${GATE.minFreeGB}`;
}

// ---------------------------------------------------------------- the night's LoRA

type Trainer = (now: number, o?: Parameters<typeof trainLora>[1]) => Promise<LoraTrainResult>;
let trainer: Trainer = trainLora;

/** Replaces the LoRA train (tests), or `null` for lora.ts's. */
export function setNightTrainer(fn: Trainer | null): void {
  trainer = fn ?? trainLora;
}

/** Keeps the family tree beside the night: never lets its bookkeeping stop a train. */
function keepTree(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error('palimpsest: the family tree could not be kept:', err);
  }
}

/**
 * The tick's LoRA step: the bases' manifests recorded and generation 0 bred
 * for each base on disk, then tonight's base trained. Base A is trained as
 * `trainLora(now)` always was.
 */
export async function trainNight(now: number = Date.now()): Promise<LoraTrainResult> {
  keepTree(() => {
    recordBases();
    seedGenerationZero(now, baseReady());
  });
  const id = nightBase(nightOf(now), baseStates());
  let r: LoraTrainResult;
  // the passes beside the verified set are drawn by its generation 0's recipe seed (Stage 6), 0 when it has none
  const seed = generationZero(id)?.recipe?.seed ?? 0;
  if (id === 'a') {
    r = await trainer(now, seed ? { seed } : undefined);
  } else {
    const spec = baseSpec(id)!;
    if (spec.heavy) {
      const why = await prepareHeavy();
      if (why) return { status: 'waiting', reason: why, lora: null, train: null };
    }
    r = await trainer(now, { base: { id, dir: baseDir(id), repo: spec.repo, maxSeq: spec.maxSeq, gb: spec.gb }, ...(seed ? { seed } : {}) });
  }
  const run = r.lora;
  if (run) {
    keepTree(() => {
      const g = generationZero(id);
      if (!g?.adapter) return;
      if (g.adapter.loraId === null && g.status === 'planned') attachLora(g.id, run.id);
      const now0 = generationZero(id);
      if (now0?.adapter?.loraId === run.id && now0.status === 'training' && (run.status === 'trained' || run.status === 'failed')) {
        settleLora(now0.id, { trained: run.status === 'trained', sha256: null, dataHash: run.dataHash ?? null, mix: run.mix ?? null });
      }
    });
  }
  return r;
}
