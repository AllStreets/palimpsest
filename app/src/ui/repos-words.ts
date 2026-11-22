/**
 * The Repos screen's words and what it keeps between events, as plain
 * functions the tests reach without a page.
 *
 * Screens redesign stage 4, Task 7: the cut words the rebuilt screen (Task
 * 8) sets live here too: a row's readouts in place of its status sentence
 * (repoReadouts), the head's figures (reposFigures), a pin's figure
 * (repoPinFigure) and the stream (streamWords), read from the repo's own
 * fields, never from its description. A repo's name came from GitHub, so it
 * is only ever cleaned (board.ts cleanText) and set as text by the page.
 */
import type { Repo } from '../../../shared/types.js';
import { cleanText } from './board.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';

/** Repo events after which a reason the engine gave for refusing push mode no longer describes the repo. */
const PUSH_WHY_STALE = new Set(['repo.connected', 'repo.disconnected', 'repo.analyzed', 'repo.patched']);

/**
 * Drops the push-mode reasons an event makes stale: its repo's when the repo
 * reconnects, re-analyses or changes, and every one when the stream comes
 * back after missing events.
 */
export function forgetPushWhy(why: Map<string, string>, e: { type: string; data: unknown }): void {
  if (e.type === 'engine.reconnected') {
    why.clear();
    return;
  }
  if (!PUSH_WHY_STALE.has(e.type)) return;
  const fullName = (e.data as { repo?: { fullName?: unknown } } | null)?.repo?.fullName;
  if (typeof fullName === 'string') why.delete(fullName);
}

/**
 * The running head's Repos count: the number when repos are connected; on a
 * fresh home a figure held unseen, so the count keeps its room and Settings
 * and Find stand where they always do.
 */
export function repoCount(n: number): { text: string; shown: boolean } {
  return n > 0 ? { text: String(n), shown: true } : { text: '0', shown: false };
}

// ---------------------------------------------------------------- the root (audit 2026-11-17)

/** The Root control's label, beside Market and Push mode. */
export const ROOT_LABEL = 'Tower root';

/** Under it, what a root is and what choosing one does. */
export const ROOT_NOTE = "the base style of this repo's tower, the storeys its floors rise from; choosing one rebuilds the tower in it";

/** One glyph's accessible name and hover title: "Beaux-Arts root". */
export function rootChoiceName(styleName: string): string {
  return `${styleName} root`;
}

// ---------------------------------------------------------------- the words today's screen says (moved from repos.ts)

/** The engine's analysis steps, in order, as the Repos screen says them. */
export const STEPS: Array<[string, string]> = [
  ['mirror', 'Cloning history'],
  ['log', 'Reading history'],
  ['prs', 'Reading pull requests'],
  ['floors', 'Laying out floors'],
];

/** What push mode does, beside its switch. */
export const PUSH_NOTE = 'merges to main after inspection; needs a test and a build command';

/** What the market switch does on a repo, with its label. */
export function marketNote(label: string): string {
  return `issues labelled ${label} post jobs`;
}

// ---------------------------------------------------------------- the cut words (Task 8 sets them)

const readout = (v: string, k?: string, tone?: Tone): Readout => ({ v, ...(k ? { k } : {}), ...(tone ? { tone } : {}) });
const pad2 = (n: number): string => String(Math.max(0, Math.round(n))).padStart(2, '0');
const floorsKey = (n: number): string => (n === 1 ? 'floor' : 'floors');
/** A ready tower with no merged changes yet: its root alone (Task 8 ruling). */
const ROOT_ONLY = 'root only';
const counted = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** How long ago, as a figure: now, 5m, 3h, 3d. */
function shortAgo(ms: number, now: number): string {
  const m = Math.floor(Math.max(0, now - ms) / 60_000);
  if (!Number.isFinite(m)) return '';
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** The repo's short name: kumo for hoshi/kumo, cleaned, as GitHub gave it. */
const shortName = (fullName: string): string => cleanText(fullName.split('/')[1] ?? fullName, 80);

/**
 * A connected repo's row as figures: halted first (fail), then its state.
 * Analyzing reads its step of four once a step is heard (warn); an error
 * reads error (fail); ready reads its floors, when the city has counted
 * them, and when its README was last audited. An unconnected repo has none.
 * `step` is the last analysis step heard (the screen keeps it; the repo does
 * not), and `now` dates the audit.
 */
export function repoReadouts(r: Repo, floors: number | null, step = '', now: number = Date.now()): Readout[] {
  if (!r.connected) return [];
  const out: Readout[] = [];
  if (r.halted) out.push(readout('halted', undefined, 'fail'));
  if (r.status === 'analyzing') {
    const at = STEPS.findIndex(([k]) => k === step);
    out.push(readout(at >= 0 ? `analyzing ${at + 1}/${STEPS.length}` : 'analyzing', undefined, 'warn'));
  } else if (r.status === 'error') {
    out.push(readout('error', undefined, 'fail'));
  } else if (r.status === 'ready') {
    // A tower with no floors yet stands on its root alone: that is normal, so it says so quietly, never "0 floors".
    if (floors === 0) out.push(readout(ROOT_ONLY, undefined, 'quiet'));
    else if (counted(floors)) out.push(readout(String(floors), floorsKey(floors)));
    const at = r.auditedAt ? Date.parse(r.auditedAt) : NaN;
    const when = Number.isFinite(at) ? shortAgo(at, now) : '';
    out.push(when ? readout(`audited ${when}`) : readout('never audited', undefined, 'quiet'));
  } else {
    out.push(readout('waiting', undefined, 'quiet'));
  }
  return out;
}

/**
 * The head's figures: the repos in the city (of the ones gh can see, once
 * it has said), the markets on, push mode on, and the halted (lit when any
 * is). Only connected repos count.
 */
export function reposFigures(repos: Repo[], available: number): Array<{ value: string; label: string; tone?: Tone | 'hot' }> {
  const on = repos.filter((r) => r.connected);
  const halted = on.filter((r) => r.halted).length;
  const seen = Math.max(available, on.length);
  return [
    { value: pad2(on.length), label: available > 0 ? `in the city, of ${seen}` : 'in the city' },
    { value: pad2(on.filter((r) => r.market).length), label: 'market on' },
    { value: pad2(on.filter((r) => r.pushMode).length), label: 'push on' },
    { value: pad2(halted), label: 'halted', ...(halted > 0 ? { tone: 'hot' as const } : {}) },
  ];
}

/** A pin's figure, short: halted, or the state, or the floors once ready and counted. An unconnected repo has no pin, and no figure. */
export function repoPinFigure(r: Repo, floors: number | null): string {
  if (!r.connected) return '';
  if (r.halted) return 'halted';
  if (r.status !== 'ready') return r.status === 'idle' ? 'waiting' : r.status;
  if (floors === 0) return ROOT_ONLY;
  return counted(floors) ? `${floors} ${floorsKey(floors)}` : 'ready';
}

/** The most words the stream carries. */
const STREAM_MAX = 24;

/** The stream under the list: each connected repo's short name and its readouts, in slot order. */
export function streamWords(repos: Repo[], floors: ReadonlyMap<string, number> = new Map(), now: number = Date.now()): string[] {
  return repos
    .filter((r) => r.connected)
    .sort((a, b) => a.slot - b.slot)
    .flatMap((r) => [shortName(r.fullName), ...repoReadouts(r, floors.get(r.fullName) ?? null, '', now).map((x) => x.v)])
    .filter((w) => /\w/.test(w))
    .slice(0, STREAM_MAX);
}
