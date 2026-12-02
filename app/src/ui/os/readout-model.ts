/**
 * The pure models under the screens' instruments (readout.ts): a window's use
 * along its scale, a run of decisions as ticks, and verdicts as shares of one
 * bar. No DOM, so they run in node.
 */
import type { Tone } from './tokens.js';

/** One figure and its short key: '4.10' and 'credits'. An empty `v` is not shown. */
export interface Readout {
  v: string;
  k?: string;
  tone?: Tone;
}

const clamp100 = (v: number): number => Math.max(0, Math.min(100, v));
const finite = (v: number | null): v is number => v !== null && Number.isFinite(v);

/**
 * A window's use as a rangefinder reads it: the lit run and the head along a
 * 0 to 100 scale, the cap standing on it, and the whole reading in words for
 * the reader ("five-hour window 45%, limit 50%"). A window not read has no run
 * and no head. At or past its cap it is over, and the words say so.
 */
export function rangeModel(window: string, pct: number | null, cap: number | null): { run: number; head: number | null; cap: number | null; over: boolean; label: string } {
  const read = finite(pct);
  const capped = finite(cap);
  const run = read ? clamp100(pct) : 0;
  const words = `${window} window ${read ? `${Math.round(pct)}%` : 'not read'}${capped ? `, limit ${Math.round(cap)}%` : ''}`;
  const over = read && capped && pct >= cap;
  return { run, head: read ? run : null, cap: capped ? clamp100(cap) : null, over, label: over ? `${words}, over the limit` : words };
}

/**
 * A run of `of` decisions as ticks, `on` of them agreed. Only counts are known,
 * so the misses are drawn together at the newest end. `on` is held to 0..of.
 */
export function tickModel(on: number, of: number): Array<'on' | 'off'> {
  const n = Math.max(0, Math.floor(of) || 0);
  const lit = Math.max(0, Math.min(n, Math.floor(on) || 0));
  return Array.from({ length: n }, (_, i) => (i < lit ? 'on' : 'off'));
}

/** Each part's share of the whole, the parts with none dropped. All zero is no bar: []. */
export function segmentModel(parts: Array<{ key: string; n: number }>): Array<{ key: string; n: number; share: number }> {
  const kept = parts.filter((p) => Number.isFinite(p.n) && p.n > 0);
  const total = kept.reduce((s, p) => s + p.n, 0);
  return total > 0 ? kept.map((p) => ({ key: p.key, n: p.n, share: p.n / total })) : [];
}

/** What a mark on a scale is: a cap the city keeps to, a hard stop, or a limit he set. */
export type MarkKind = 'cap' | 'stop' | 'limit';

/** One mark standing on a 0 to 100 scale, with its short label: { at: 85, label: 'hard stop 85%', kind: 'stop' }. */
export interface Mark {
  at: number;
  label: string;
  kind: MarkKind;
}

/**
 * The marks standing on a scale (stage 5 preflight F5), shared by Treasury's
 * windows and Settings' governor: an unset or unreadable mark is dropped (the
 * seven-day window has no cap today, so its cap is null), the rest are held to
 * 0..100 and set in order along the scale.
 */
export function marksModel(marks: Array<{ at: number | null | undefined; label: string; kind: MarkKind }>): Mark[] {
  return marks
    .filter((m): m is { at: number; label: string; kind: MarkKind } => typeof m.at === 'number' && Number.isFinite(m.at))
    .map((m) => ({ at: clamp100(m.at), label: m.label, kind: m.kind }))
    .sort((a, b) => a.at - b.at);
}
