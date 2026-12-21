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
 * - A struck base waits its turn and has one retry (Dec 7). A base is struck
 *   when its LoRAs since its last one that did not fail (its own, never a
 *   bred child's) hold a divergence or reach `LORA_FAIL_CAP` failures. It
 *   then goes after every base on disk that has no LoRA and is not struck,
 *   so the night after D diverged C trains, and D retries once C has had its
 *   turn. A failure after that retry sits it out, at the end of the line:
 *   it has a turn again once every other base in the line before it has
 *   made a LoRA since that failure (at once when none is waiting), or
 *   sooner on data other than the data it last failed on, whichever comes
 *   first; each failure after that starts the wait again. One ordinary
 *   failure is not a strike: it
 *   is tried again the next night, as before. (On Dec 6 D's LoRA went NaN at
 *   step 141; without this D took every night and C never trained.)
 * - The night tries the bases in that order and stops at the first that
 *   does not refuse: a heavy base short of memory, or a base `trainLora`
 *   refuses (too few examples fit, the same data failed twice), passes the
 *   night to the next in line rather than leave it untrained. A `waiting`
 *   from `trainLora` itself (the gate, the switch, a train already running)
 *   holds for every base, so it ends the night. When every one refuses, the
 *   first one's answer is the night's.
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
import { baseReady, formatRebuildDue, lessonRebuildDue, LORA_FAIL_CAP, loraRuns, onBase, trainLora, type LoraRun, type LoraTrainResult } from './lora.js';
import { nightOf } from './tick.js';

/** The first night (nightOf, local) the bases rotate; before it only A trains. */
export const ROTATION_FROM = '2026-12-04';

export interface BaseState {
  onDisk: boolean;
  /** Its newest LoRA that did not fail, or null when it has none. */
  latest: LoraRun['status'] | null;
  /**
   * Its own LoRAs that failed since its last that did not, oldest first: whether each diverged,
   * when it was made and the data it failed on (absent: none).
   */
  failures?: Array<{ diverged: boolean; at?: string; dataHash?: string | null }>;
  /** When its newest own LoRA was made, whatever became of it (absent or null: it has none). */
  newest?: string | null;
}

/**
 * Where a base stands after its failures: `fresh` when none is a strike,
 * `retry` when it is struck and has its one retry left, `out` when that
 * retry failed too. The strike is the first failure that diverged or that
 * brought the count to `LORA_FAIL_CAP`; every failure after it is the retry's.
 */
export function standing(failures: ReadonlyArray<{ diverged: boolean }> = []): 'fresh' | 'retry' | 'out' {
  const strike = failures.findIndex((f, i) => f.diverged || i + 1 >= LORA_FAIL_CAP);
  if (strike < 0) return 'fresh';
  return failures.length - 1 > strike ? 'out' : 'retry';
}

/** A place in the night's line: the base, and for a base that sat out, the data it may not train on again (null: any). */
export interface NightTurn {
  id: BaseId;
  notOn: string | null;
}

/**
 * The night's line, in the order it is tried: unfinished LoRAs, then bases
 * with no LoRA and no strike in rotation order, then struck bases on their
 * one retry, then bases that sat out. A base that sat out has its turn back
 * once every other base in the line before it has made a LoRA since its
 * last failure; until then it is tried only on data other than the data it
 * last failed on (`notOn`, which `trainLora` refuses, passing the night on).
 * Empty when none has anything to train.
 */
export function nightLine(night: string, state: Record<BaseId, BaseState>): NightTurn[] {
  if (night < ROTATION_FROM) return [{ id: 'a', notOn: null }];
  const ready = ROTATION.filter((id) => state[id]?.onDisk);
  const unfinished = ready.filter((id) => state[id].latest === 'training' || state[id].latest === 'paused');
  const untrained = ready.filter((id) => state[id].latest === null);
  const of = (s: 'fresh' | 'retry' | 'out') => untrained.filter((id) => standing(state[id].failures) === s);
  const ahead = [...unfinished, ...of('fresh'), ...of('retry')];
  const sat = of('out').map((id) => {
    const last = state[id].failures!.at(-1)!;
    const turned = ahead.every((o) => (state[o].newest ?? '') > (last.at ?? ''));
    return { id, notOn: turned ? null : (last.dataHash ?? null) };
  });
  return [...ahead.map((id) => ({ id, notOn: null })), ...sat];
}

/** The bases night `night` may train, in the order it tries them (`nightLine`'s). */
export function nightBases(night: string, state: Record<BaseId, BaseState>): BaseId[] {
  return nightLine(night, state).map((t) => t.id);
}

/** The base night `night` trains first, from each base's state: A when none has anything to train, as before. */
export function nightBase(night: string, state: Record<BaseId, BaseState>): BaseId {
  return nightBases(night, state)[0] ?? 'a';
}

/** Each base's state as the disk and the LoRA records hold it now. */
export function baseStates(): Record<BaseId, BaseState> {
  const runs = loraRuns();
  const out = {} as Record<BaseId, BaseState>;
  for (const b of BASES) {
    // a bred child's run (Stage 5) is breeding.ts's, never the rotation's: it never holds a base's night
    const own = runs.filter((r) => onBase(r, b.id) && !r.bred);
    const latest = own.filter((r) => r.status !== 'failed').at(-1) ?? null;
    const since = latest ? own.slice(own.indexOf(latest) + 1) : own;
    const failures = since.filter((r) => r.status === 'failed').map((r) => ({ diverged: !!r.diverged, at: r.createdAt, dataHash: r.dataHash ?? null }));
    out[b.id] = { onDisk: b.id === 'a' ? baseReady() : baseOnDisk(b.id), latest: latest?.status ?? null, failures, newest: own.at(-1)?.createdAt ?? null };
  }
  return out;
}

/**
 * The base a night with lessons nobody has trained on rebuilds first (Dec 12): D, Seed Coder, whose
 * explore-trained LoRA (lora-79263150) made a read_file call in 8 of its 8 sealed runs on Dec 11, while
 * A's LoRAs never have.
 */
export const LESSONS_FIRST: BaseId = 'd';

/**
 * The bases on disk whose newest first-line LoRA is due a rebuild for its lessons or its data's edit shape (lora.ts `lessonRebuildDue`, `formatRebuildDue`:
 * at least LESSONS_REBUILD_MIN it has not seen, its race settled and not held), `LESSONS_FIRST` first and then
 * in rotation order: the line a night tries when every base has a trained LoRA (Dec 12). Empty when none is due.
 */
export function lessonLine(): BaseId[] {
  const runs = loraRuns();
  const stale = ROTATION.filter((id) => {
    if (!(id === 'a' ? baseReady() : baseOnDisk(id))) return false;
    const latest = runs.filter((r) => onBase(r, id) && !r.bred && r.status !== 'failed').at(-1);
    return latest?.status === 'trained' && (lessonRebuildDue(latest) || formatRebuildDue(latest));
  });
  return [...stale.filter((id) => id === LESSONS_FIRST), ...stale.filter((id) => id !== LESSONS_FIRST)];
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
 * for each base on disk, then tonight's bases tried in `nightBases` order
 * until one does not refuse (A when none has anything to train). Base A is
 * trained as `trainLora(now)` always was.
 */
export async function trainNight(now: number = Date.now()): Promise<LoraTrainResult> {
  keepTree(() => {
    recordBases();
    seedGenerationZero(now, baseReady());
  });
  let line = nightLine(nightOf(now), baseStates());
  const plain = ({ passed: _, ...r }: LoraTrainResult & { passed: boolean }): LoraTrainResult => r;
  // every base trained: lessons none has learned rebuild a base, D first (Dec 12); else A, as before
  if (line.length === 0 && nightOf(now) >= ROTATION_FROM) line = lessonLine().map((id) => ({ id, notOn: null }));
  if (line.length === 0) return plain(await trainBase('a', now, null));
  let first: LoraTrainResult | null = null;
  for (const { id, notOn } of line) {
    const r = await trainBase(id, now, notOn);
    // only a refusal of this base passes the night on: a waiting trainLora (the gate, the switch) holds for every base
    if (!r.passed) return plain(r);
    first ??= plain(r);
  }
  return first!;
}

/** Trains base `id` tonight; `passed` when it refused this base alone, so the next in line may have the night. */
async function trainBase(id: BaseId, now: number, notOn: string | null): Promise<LoraTrainResult & { passed: boolean }> {
  let r: LoraTrainResult;
  // the passes beside the verified set are drawn by its generation 0's recipe seed (Stage 6), 0 when it has none
  const seed = generationZero(id)?.recipe?.seed ?? 0;
  const extra = { ...(seed ? { seed } : {}), ...(notOn ? { notOn } : {}) };
  if (id === 'a') {
    r = await trainer(now, Object.keys(extra).length ? extra : undefined);
  } else {
    const spec = baseSpec(id)!;
    if (spec.heavy) {
      const why = await prepareHeavy();
      if (why) return { status: 'waiting', reason: why, lora: null, train: null, passed: true };
    }
    r = await trainer(now, { base: { id, dir: baseDir(id), repo: spec.repo, maxSeq: spec.maxSeq, gb: spec.gb }, ...extra });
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
  return { ...r, passed: r.status === 'refused' };
}
