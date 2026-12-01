/**
 * The Firms screen's words (screens redesign stage 4, Task 9), kept free of
 * the page so the tests can read them: a firm's row as readouts in place of
 * its gauges and sentences (firmReadouts, benchReadouts), its balance on the
 * screen's rangefinder (balanceModel, balanceAria), the head's figures
 * (firmsFigures), a pin's figure (firmPinFigure) and the stream
 * (streamWords).
 *
 * The bench line, the stipend and the bankrupt hours are the market's own
 * (shared/market-rules.ts), read from there, never copied. A firm's name and
 * motto are untrusted: they are only ever cleaned (board.ts cleanText) and
 * set as text by the page.
 */
import { BENCH_AT, benched, creditsText, STIPEND } from '../../../shared/market-rules.js';
import type { FirmView } from '../../../shared/types.js';
import { cleanText, money, pct } from './board.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';
import { bankruptIn, shortDate } from './story.js';

/** The per-row look key: back to the city, over the firm's quarter. */
export const FLY_THERE = 'Fly there';

const readout = (v: string, k?: string, tone?: Tone): Readout => ({ v, ...(k ? { k } : {}), ...(tone ? { tone } : {}) });
const pad2 = (n: number): string => String(Math.max(0, Math.round(n))).padStart(2, '0');
const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);
const count = (n: number, one: string, many: string): Readout => readout(String(n), n === 1 ? one : many);

/**
 * A firm's row as figures: its three reputation measures, then its people and the floors its agents built. A
 * measure with no record yet is quiet; with no record of any, the three fold into one quiet "no samples". A
 * bankrupt firm counts its agents as retired; its section and its balance's note say bankrupt, so these do not.
 */
export function firmReadouts(f: FirmView, floors: number): Readout[] {
  const out: Readout[] = [];
  const gone = f.status === 'bankrupt';
  const r = f.reputation;
  const cal = finite(r.brier) ? 1 - r.brier : null;
  const measures: Array<[number | null, string]> = [
    [r.passRateAll, 'pass'],
    [cal, 'calibrated'],
    [r.durability, 'durable'],
  ];
  if (measures.every(([v]) => !finite(v))) out.push(readout('no samples', undefined, 'quiet'));
  else for (const [v, k] of measures) out.push(finite(v) ? readout(pct(v), k) : readout('none', k, 'quiet'));
  const working = f.agents.filter((a) => !a.retired).length;
  if (gone) out.push(readout(String(f.agents.length), 'retired'));
  else out.push(count(working, 'agent', 'agents'));
  const built = finite(floors) && floors >= 0 ? Math.round(floors) : 0;
  out.push(count(built, 'floor', 'floors'));
  return out;
}

/**
 * A benched firm's readouts: the bench, and the stipend the city pays it while it sits there. Any other firm has
 * none: its clock is said under its balance (balanceNote).
 */
export function benchReadouts(f: FirmView): Readout[] {
  if (!benched(f)) return [];
  return [readout('benched', undefined, 'benched'), readout(`+${STIPEND} cr`, 'a day')];
}

/**
 * The words under a balance in the list's column, its clock: bankrupt on its day; benched, the clock held with
 * the hours it has left; below zero, the hours to bankrupt. At or above zero, none.
 */
export function balanceNote(f: Pick<FirmView, 'balance' | 'status' | 'negativeSince' | 'benchedSince' | 'bankruptAt'>, now: number = Date.now()): string {
  if (f.status === 'bankrupt') {
    const day = f.bankruptAt ? shortDate(f.bankruptAt) : '';
    return day ? `bankrupt ${day}` : 'bankrupt';
  }
  if (benched(f)) {
    const held = bankruptIn(f.negativeSince, now, f.benchedSince ?? new Date(now).toISOString());
    return held === null ? 'clock held' : `clock held, ${held} h`;
  }
  if (f.balance >= 0) return '';
  const left = bankruptIn(f.negativeSince, now);
  if (left === null) return 'below zero';
  return left === 0 ? 'bankrupt within the hour' : `bankrupt in ${left} h`;
}

export interface BalanceModel {
  /** Where the balance's head stands, 0 (the bench line) to 100 (the best balance on screen). */
  pct: number;
  /** Where zero stands on the same scale: the run is drawn from here to the head. */
  zero: number;
  /** Below the bench line, past the scale's foot: the head holds at the foot. */
  below: boolean;
  /** How far apart, on the scale, a tick every TICK_CREDITS credits stands, counted from zero. */
  tick: number;
  marks: Array<{ at: number; label: 'bench' | 'zero' }>;
  tone: Tone;
}

const clamp100 = (v: number): number => Math.max(0, Math.min(100, v));
/** The scale's ruling: a tick every this many credits, from zero, so a hundred reads the same length on every row. */
const TICK_CREDITS = 100;

/**
 * A balance on the screen's rangefinder, a scale from the bench line to the best balance on screen (`best`, the
 * firm's own when not given, and never below zero), so every row shares one scale and its marks stand in one column
 * down the list. Tone: fail when bankrupt whatever the balance, benched at or below the bench line, warn below zero,
 * ok otherwise.
 */
export function balanceModel(balance: number, o: { best?: number; bankrupt?: boolean } = {}): BalanceModel {
  const b = Number.isFinite(balance) ? balance : 0;
  // The far end is the best on screen when given, even for a row past it (a bankrupt firm richer than every active
  // one): that row's head holds at the end, so its zero and its ticks stay in the shared column.
  const hi = Math.max(0, finite(o.best) ? o.best : b);
  const span = hi - BENCH_AT;
  const at = (v: number): number => clamp100(((v - BENCH_AT) / span) * 100);
  const zero = at(0);
  const tone: Tone = o.bankrupt ? 'fail' : benched({ balance: b, status: 'active' }) ? 'benched' : b < 0 ? 'warn' : 'ok';
  return {
    pct: at(b),
    zero,
    below: b < BENCH_AT,
    tick: (TICK_CREDITS / span) * 100,
    marks: [
      { at: 0, label: 'bench' },
      { at: zero, label: 'zero' },
    ],
    tone,
  };
}

/** The rangefinder's reading in words, for the reader: "Balance 353 credits, 503 above the bench line at −150". */
export function balanceAria(f: Pick<FirmView, 'balance' | 'status'>): string {
  const b = Number.isFinite(f.balance) ? f.balance : 0;
  const line = `the bench line at ${creditsText(BENCH_AT)}`;
  const from = b - BENCH_AT;
  const where = from > 0 ? `${creditsText(from)} above ${line}` : from === 0 ? `on ${line}` : `${creditsText(-from)} below ${line}`;
  return `Balance ${creditsText(b)} credits, ${where}${f.status === 'bankrupt' ? ', bankrupt' : ''}`;
}

/**
 * The head's figures: the firms trading (active and off the bench), the benched, the bankrupt (each lit in its tone
 * when there are any) and the credits on the books of the firms still open.
 */
export function firmsFigures(firms: Array<Pick<FirmView, 'status' | 'balance'>>): Array<{ value: string; label: string; tone?: Tone }> {
  const open = firms.filter((f) => f.status === 'active');
  const bench = open.filter((f) => benched(f)).length;
  const gone = firms.length - open.length;
  const held = Math.round(open.reduce((s, f) => s + (Number.isFinite(f.balance) ? f.balance : 0), 0) * 100) / 100;
  return [
    { value: pad2(open.length - bench), label: 'active' },
    { value: pad2(bench), label: 'benched', ...(bench > 0 ? { tone: 'benched' as const } : {}) },
    { value: pad2(gone), label: 'bankrupt', ...(gone > 0 ? { tone: 'fail' as const } : {}) },
    { value: money(held), label: 'credits held' },
  ];
}

/** A pin's figure: the balance in whole credits, "353 cr". */
export function firmPinFigure(f: Pick<FirmView, 'balance'>): string {
  return `${creditsText(Math.round(Number.isFinite(f.balance) ? f.balance : 0))} cr`;
}

/** The most words the stream carries. */
const STREAM_MAX = 24;

/** The stream under the list: each firm's name and its balance, or bankrupt, in the list's order. */
export function streamWords(firms: FirmView[]): string[] {
  return firms
    .flatMap((f) => [cleanText(f.name, 40), f.status === 'bankrupt' ? 'bankrupt' : firmPinFigure(f)])
    .filter((w) => /\w/.test(w))
    .slice(0, STREAM_MAX);
}
