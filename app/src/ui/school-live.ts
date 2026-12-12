/**
 * The Institute's page in order of what matters, and its map moved only by real work (Dec 4).
 *
 * The order under the map: his ask first (a held sealed race waits for him and nothing else will move it), then
 * what runs now and tonight's gate, then the latest result, then the graduates and the family they came from, then
 * the rest. Pure, for the test.
 *
 * The live state is the running trains, each on the part of the map it moves (a net, the LoRA, the sealed race),
 * read from the view and folded from the engine's events (train.started, train.progress, train.saved,
 * train.ended, train.paused, race.call, race.task, lora.checkpoint). Each event gives at most one pulse: a step, a save, a
 * model call answered, a race run scored. Nothing here invents motion: with no train running the state is empty and the map still.
 */
import { rivalWord } from '../../../shared/school-rules.js';
import type { TrainKind, TrainState } from '../../../shared/types.js';
import type { SchoolView } from '../api.js';
import { SCHOOL_SECTIONS } from '../router.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';

/** The blocks under the map, top to bottom: `held` is his ask, the rest are the sections in the router's order. */
export type SchoolBlock = 'held' | (typeof SCHOOL_SECTIONS)[number];

/** The page's blocks for this view: his ask only when one waits. */
export function schoolBlocks(v: SchoolView): SchoolBlock[] {
  return [...(v.lora?.held ? (['held'] as const) : []), ...SCHOOL_SECTIONS];
}

/** The part of the map a train moves: a named net, the nets (before an event names which), the LoRA, the race, or the bench (an arena build, a voyage). */
export type LiveTarget = `net:${string}` | 'nets' | 'lora' | 'race' | 'bench';

export interface LiveTrain {
  id: string;
  kind: TrainKind;
  target: LiveTarget;
  done: number | null;
  of: number | null;
  /** A race's runs scored of all its runs, as the last race.task said (Dec 5): the race ring moves by these. */
  runs?: { done: number; of: number };
}

export interface LiveState {
  trains: Record<string, LiveTrain>;
  /** True while the local model server is up (the view's reading, or a model call just answered). */
  server: boolean;
  /** The newest LoRA's best checkpoint, as the last lora.checkpoint said it. */
  best: { step: number; valLoss: number } | null;
}

export interface Pulse {
  target: LiveTarget;
  kind: 'step' | 'save' | 'call';
}

const KINDS: readonly TrainKind[] = ['nets', 'lora', 'arena', 'voyage', 'eval'];

function targetOf(kind: TrainKind, net: unknown): LiveTarget {
  if (kind === 'nets') return typeof net === 'string' && /^[a-z-]{1,40}$/.test(net) ? `net:${net}` : 'nets';
  if (kind === 'lora') return 'lora';
  if (kind === 'eval') return 'race';
  return 'bench';
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** The running trains in the view, keeping the net an earlier event named for one still running. */
export function liveFromView(v: SchoolView, before: LiveState | null = null): LiveState {
  const trains: Record<string, LiveTrain> = {};
  for (const t of v.trains ?? []) {
    if (t.status !== 'running') continue;
    const was = before?.trains[t.id];
    const target = was && was.target !== 'nets' ? was.target : targetOf(t.kind, null);
    trains[t.id] = { id: t.id, kind: t.kind, target, done: t.steps?.done ?? was?.done ?? null, of: t.steps?.of ?? was?.of ?? null, ...(was?.runs ? { runs: was.runs } : {}) };
  }
  return { trains, server: !!v.server?.up, best: v.lora?.latest?.best ?? null };
}

/** Folds one engine event into the state; returns the same state and no pulse for anything it does not move. */
export function applyLive(s: LiveState, e: { type: string; data: unknown }): { state: LiveState; pulse: Pulse | null } {
  const none = { state: s, pulse: null };
  const d = e.data && typeof e.data === 'object' ? (e.data as Record<string, unknown>) : null;
  if (!d) return none;
  if (e.type === 'lora.checkpoint') {
    const b = d.best as { step?: unknown; valLoss?: unknown } | null;
    const step = num(b?.step);
    const valLoss = num(b?.valLoss);
    return { state: { ...s, best: step !== null && valLoss !== null ? { step, valLoss } : s.best }, pulse: null };
  }
  const t = d.train && typeof d.train === 'object' ? (d.train as Record<string, unknown>) : null;
  if (!t || typeof t.id !== 'string' || !KINDS.includes(t.kind as TrainKind)) return none;
  const id = t.id;
  const kind = t.kind as TrainKind;
  if (e.type === 'race.call') return { state: { ...s, server: true }, pulse: { target: 'race', kind: 'call' } };
  if (e.type === 'race.task') {
    const tk = d.tasks && typeof d.tasks === 'object' ? (d.tasks as Record<string, unknown>) : null;
    const done = num(tk?.done);
    const of = num(tk?.of);
    if (done === null || of === null) return none;
    const was = s.trains[id] ?? { id, kind, target: targetOf(kind, null), done: null, of: null };
    return { state: { ...s, server: true, trains: { ...s.trains, [id]: { ...was, runs: { done, of } } } }, pulse: { target: 'race', kind: 'step' } };
  }
  if (e.type === 'train.ended' || e.type === 'train.paused') {
    if (!s.trains[id]) return none;
    const { [id]: _gone, ...rest } = s.trains;
    return { state: { ...s, trains: rest }, pulse: null };
  }
  if (e.type !== 'train.started' && e.type !== 'train.progress' && e.type !== 'train.saved') return none;
  const was = s.trains[id];
  const named = targetOf(kind, d.net);
  const target = named !== 'nets' ? named : (was?.target ?? named);
  const steps = t.steps && typeof t.steps === 'object' ? (t.steps as Record<string, unknown>) : null;
  const next: LiveTrain = { id, kind, target, done: num(steps?.done) ?? was?.done ?? null, of: num(steps?.of) ?? was?.of ?? null, ...(was?.runs ? { runs: was.runs } : {}) };
  const state = { ...s, trains: { ...s.trains, [id]: next } };
  if (e.type === 'train.progress') return { state, pulse: { target, kind: 'step' } };
  if (e.type === 'train.saved') return { state, pulse: { target, kind: 'save' } };
  return { state, pulse: null };
}

/** The race ring and its words (Dec 5): the runs scored once one is, else the arenas raced. */
export function raceRing(t: LiveTrain): { done: number | null; of: number | null; words: string } {
  if (t.runs) return { done: t.runs.done, of: t.runs.of, words: `sealed race, ${t.runs.done} of ${t.runs.of} runs scored` };
  return { done: t.done, of: t.of, words: t.done !== null && t.of !== null ? `sealed race, ${t.done} of ${t.of} arenas` : 'sealed race' };
}

/** The view with the live steps and the best checkpoint laid over it, so the rows say what the map shows. */
export function withLive(v: SchoolView, s: LiveState): SchoolView {
  const trains = v.trains.map((t) => {
    const l = s.trains[t.id];
    if (!l || l.done === null || l.of === null) return t;
    const steps: TrainState['steps'] = { lost: 0, optimizerReset: false, ...(t.steps ?? {}), done: l.done, of: l.of };
    return { ...t, steps };
  });
  const latest = v.lora?.latest ? { ...v.lora.latest, best: s.best ?? v.lora.latest.best } : (v.lora?.latest ?? null);
  return { ...v, trains, lora: { ...v.lora, latest } };
}

const two = (x: number): string => x.toFixed(2);

/** The LoRA's figures under Now: its steps while it trains (or the arenas raced while it races), then its best validation loss. */
export function loraNowReadouts(l: SchoolView['lora']['latest'], running: TrainState | null): Readout[] {
  if (!l) return [];
  const out: Readout[] = [];
  if (running?.kind === 'eval' && running.steps) out.push({ v: `${running.steps.done}/${running.steps.of}`, k: 'arenas raced', tone: 'ok' });
  else if (running?.kind === 'lora' && running.steps) out.push({ v: `${running.steps.done}/${running.steps.of}`, k: 'steps', tone: 'ok' });
  else out.push({ v: `${l.saved}/${l.iters}`, k: 'steps saved' });
  if (l.best) out.push({ v: two(l.best.valLoss), k: `best validation loss, step ${l.best.step}` });
  return out;
}

export interface ResultRow {
  title: string;
  tone: Tone;
  at: string | null;
  lora: string;
  reads: Readout[];
  line: string;
}

const sentence = (s: string): string => {
  const t = s.trim();
  if (!t) return t;
  const up = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(up) ? up : `${up}.`;
};

const RACE_TITLE = { passed: 'Sealed race won', failed: 'Sealed race lost', stopped: 'Sealed race stopped', inconclusive: 'Sealed race inconclusive', partial: 'Sealed race goes on another night' } as const;

/** The latest result: the newest LoRA's last sealed race, or its failed train; honest about losses and stops. */
export function latestRows(v: SchoolView): ResultRow[] {
  const l = v.lora?.latest;
  if (!l) return [];
  const ev = l.evaluation;
  if (ev) {
    const tone: Tone = ev.status === 'passed' ? 'ok' : ev.status === 'failed' ? 'fail' : 'warn';
    const reads: Readout[] = [];
    // an inconclusive race (Dec 8) is 0 against 0: its difference is shown, but neither as a win nor a loss
    if (ev.vsBase) reads.push({ v: two(ev.vsBase.diff), k: `against its ${rivalWord(ev)}, ${two(ev.vsBase.lo)} to ${two(ev.vsBase.hi)}`, tone: ev.status === 'passed' ? 'ok' : ev.status === 'inconclusive' || ev.status === 'partial' ? 'warn' : 'fail' });
    if (ev.tasks > 0) reads.push({ v: String(ev.tasks), k: 'sealed tasks scored' });
    const line = ev.reason ? sentence(ev.reason) : `${ev.loraId} beat its ${rivalWord(ev)} on the sealed race${ev.graduate ? ' and graduated' : ''}.`;
    return [{ title: RACE_TITLE[ev.status], tone, at: ev.at, lora: ev.loraId, reads, line }];
  }
  if (l.status === 'failed') return [{ title: 'LoRA train failed', tone: 'fail', at: null, lora: l.id, reads: [{ v: `${l.saved}/${l.iters}`, k: 'steps saved' }], line: sentence(l.reason ?? 'The train failed') }];
  return [];
}
