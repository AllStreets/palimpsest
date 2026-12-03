import { LOOKS } from './brief-actions.js';
import { localDay } from './day.js';
import { creditsText } from './market-rules.js';
import type { Brief, BriefAction, BriefItem } from './types.js';

/** The actions that settle a brief item: after one, nothing on the row waits for him. */
export const FINISHING: readonly BriefAction[] = ['accept', 'dismiss', 'retry', 'resume', 'audit', 'grant', 'decline', 'revoke'];

/** Whether he has settled the item (posted, dismissed, retried, or merged or closed its PR on GitHub): a tier changed or a limit set still waits. */
export function briefHandled(item: Pick<BriefItem, 'acted' | 'merged' | 'closed'>): boolean {
  return !!item.merged || !!item.closed || (!!item.acted && FINISHING.includes(item.acted.action));
}

/** Whether `next` should stand as the item's action over `was`: a look (LOOKS) never covers what he did with the item (he may ask why after posting it). */
export function covers(was: BriefItem['acted'], next: BriefAction): boolean {
  return !was || !LOOKS.includes(next) || LOOKS.includes(was.action);
}

/**
 * The item with his action on it at `at`, as the engine answers and the
 * brief shows it from then on: the action stands unless it is a look over an
 * answer, and a finishing action leaves the row nothing more to offer (Dec 2:
 * the Brief shows this at the press, before the engine answers).
 */
export function settle(item: BriefItem, action: BriefAction, at: string): BriefItem {
  const out: BriefItem = { ...item, acted: covers(item.acted, action) ? { action, at } : item.acted };
  if (FINISHING.includes(action)) out.actions = item.actions.filter((a) => !FINISHING.includes(a) && a !== 'tier');
  return out;
}

const DAY_MS = 24 * 3_600_000;

/** When the window began, as the lead says it. */
function sinceWords(since: string, today: string): string {
  const day = localDay(Date.parse(since));
  if (day === today) return 'since this morning';
  const yesterday = localDay(Date.parse(`${today}T12:00:00`) - DAY_MS);
  if (day === yesterday) return 'since yesterday';
  const d = new Date(Date.parse(since));
  return `since ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]}`;
}

/**
 * Two short sentences of at most three counts, as he would say it (audit 2026-11-17): what still waits on him
 * and what merged, then what the city spent. The failed runs, halts and audits are rows of their own below.
 * `merged` is the reports' count (ruling 8), never recounted from the items; `spent` is the window's credits.
 */
export function briefLead(open: number, merged: number, spent: number, since: string, today: string): string {
  const m = merged ? `${merged} merged ${sinceWords(since, today)}` : '';
  const first = open
    ? `${open} ${open === 1 ? 'thing waits' : 'things wait'} on you${m ? `; ${m}` : ''}.`
    : m
      ? `Nothing waits on you; ${m}.`
      : 'Nothing waits on you this morning.';
  const second = spent > 0 ? `The city spent ${creditsText(spent)} credits.` : 'The city made no model calls.';
  return `${first} ${second}`;
}

/**
 * The brief with its waiting count and lead taken from its rows again: what
 * Waiting on you holds that is not settled. The engine builds them so; the
 * Brief calls this after it settles or restores a row in place, so the
 * figures and the lead always say what the rows do.
 */
export function recount(b: Brief): Brief {
  const open = b.sections.waiting.filter((i) => !briefHandled(i)).length;
  return { ...b, counts: { ...b.counts, waiting: open }, lead: briefLead(open, b.counts.merged, b.counts.spent, b.since, b.day) };
}
