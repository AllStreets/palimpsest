/**
 * The run page's and the inspection page's words (screens redesign stage 5, Task 18): the head's figures and the
 * engine's states in the engine's own words. A change waiting for a reviewer, a check out of its baseline-sized cap,
 * flaky tests, the nested sandbox, the reviewer's model and whether its review may merge a change by itself, and the
 * protected branch's shipping notes. Pure functions, no DOM, so they run in node for their tests.
 *
 * Every string that came from a model, the agent or GitHub is cleaned (cleanText) and is only ever set as text.
 */
import { CHECK_MS, claudeReviewed, MAX_REVIEW_WAIT_MS } from '../../../shared/market-rules.js';
import type { CheckView, InspectionView, Job, LedgerRow, RunOutcome, RunProgress, RunStage, RunView } from '../../../shared/types.js';
import { cleanText, money } from './board.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';
import { clock } from './time-words.js';

const readout = (v: string, k?: string, tone?: Tone): Readout => ({ v, ...(k ? { k } : {}), ...(tone ? { tone } : {}) });
const cents = (n: number): number => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);
const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/** The page's own words. */
export const RUN_WORDS = {
  run: 'Run',
  inspection: 'Inspection',
  readLog: 'Read the log',
  readFile: 'Read',
  seeShots: 'See the shots',
  stop: 'Stop the run',
  stopAsk: 'Stop the run? What it made is thrown away, and the job goes back on the board without spending an attempt.',
  letItWork: 'Let it work',
  theJob: 'The job',
  theRun: 'The run',
  hold: 'Hold',
  log: 'The log',
  logKey: 'What the agent said and did, line by line, as the run wrote it: set as text, never run. Tool calls fold with their result; refusals and the network’s decisions stand on ruled lines.',
  work: 'The work',
  workKey: 'The real counts from the sandbox, and the credits the work has cost against the bid.',
  change: 'The change',
  changeKey: 'The change as a unified patch, a file a row: Read opens the file’s lines, removed marked − and added +, with the line numbers before and after. It is the repo’s own code, shown as text.',
  noChangeLive: 'No change yet. It is committed and shown here when the agent finishes.',
  noChange: 'This run left no change.',
  verdict: 'Inspection',
  verdictKey: 'The guild runs the repo’s checks and another firm reviews the change. A missing check is skipped, never counted as a pass.',
  notInspectedLive: 'Not inspected yet. When the agent finishes, the guild runs the repo’s checks and another firm reviews the change.',
  notInspected: 'This run was not inspected.',
  shipping: 'Shipping',
  shippingKey: 'What the engine wrote down while it shipped the change: push mode, a protected main, and why a pull request waits for you.',
  checks: 'Checks',
  checksKey: 'A change passes only if every check holds: the repo’s own install, tests, type check, lint and build, the scope, a review by another firm, and for a change to the screens a design judgement.',
  reviewer: 'The reviewer',
  reviewerKey: 'An agent from another firm read the change against the issue. Push mode merges a change by itself only past a Claude review.',
  scope: 'Scope',
  scopeKey: 'The paths the job allows, and any changed file outside them.',
  design: 'Design',
  designKey: 'A vision judge scored the screens before and after the change. It passes at 6 or more, and no more than a point below where it was.',
  following: 'Following the live tail',
  notWorking: 'Not working now',
  ended: 'The run has ended',
  tooLong: 'This log is too long to page from its start; it shows its newest lines.',
} as const;

/** The legend over the log in the terminal: each kind of line, by its class. */
export const LOG_LEGEND: ReadonlyArray<readonly [string, string]> = [
  ['k-assistant', 'the agent'],
  ['k-call', 'a tool call, folded with its result'],
  ['k-rule', 'a refusal or a network decision'],
  ['k-stderr', 'errors'],
];

const STAGE_WORD: Record<RunStage, string> = {
  preparing: 'preparing',
  installing: 'installing',
  working: 'working',
  inspecting: 'inspecting',
  shipping: 'shipping',
  'awaiting-reviewer': 'waiting for a reviewer',
  waiting: 'waiting on you',
  done: 'done',
};

const ENDED: Record<Exclude<RunOutcome, null>, [string, Tone]> = {
  merged: ['merged', 'ok'],
  failed: ['failed', 'fail'],
  closed: ['closed', 'quiet'],
  killed: ['stopped', 'quiet'],
  capped: ['capped', 'warn'],
  crashed: ['crashed', 'fail'],
};

/** Where the run stands, as the head's first figure: a live stage, a change waiting for a reviewer (warn), or how it ended. */
export function runStage(r: RunView): Readout {
  if (r.outcome !== null) {
    const [w, tone] = ENDED[r.outcome] ?? [cleanText(String(r.outcome), 20), 'quiet' as Tone];
    return readout(w, undefined, tone);
  }
  if (r.stage === 'awaiting-reviewer' || r.stage === 'waiting') return readout(STAGE_WORD[r.stage], undefined, 'warn');
  return readout(STAGE_WORD[r.stage] ?? cleanText(String(r.stage), 20), undefined, 'ok');
}

/** A span of minutes as a short figure: "40 min", "3 h". */
function span(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  return mins < 90 ? `${mins} min` : `${Math.round(mins / 60)} h`;
}

/** The head's figures: where it stands, how long it has gone (or ran), and its credits against the bid. */
export function runReadouts(r: RunView, bidPrice: number | null, now = Date.now()): Readout[] {
  const out: Readout[] = [runStage(r)];
  const start = Date.parse(r.startedAt);
  const end = r.outcome !== null && r.endedAt ? Date.parse(r.endedAt) : now;
  if (Number.isFinite(start) && Number.isFinite(end)) out.push(readout(span(end - start), r.outcome !== null && r.endedAt ? 'ran' : 'so far'));
  const spent = cents(r.progress.credits);
  if (bidPrice !== null && Number.isFinite(bidPrice) && bidPrice > 0) out.push(readout(money(spent), `cr of ${money(bidPrice)}`, spent > bidPrice ? 'warn' : undefined));
  else out.push(readout(money(spent), 'cr'));
  return out;
}

/** The real counts from the sandbox, each with its word; refusals warn. */
export function runCounts(p: RunProgress): Readout[] {
  const n = { calls: whole(p.toolCalls), files: whole(p.filesChanged), tests: whole(p.testsRun), turns: whole(p.turns), refused: whole(p.refusals) };
  return [
    readout(String(n.calls), n.calls === 1 ? 'tool call' : 'tool calls'),
    readout(String(n.files), n.files === 1 ? 'file' : 'files'),
    readout(String(n.tests), n.tests === 1 ? 'test run' : 'tests run'),
    readout(String(n.turns), n.turns === 1 ? 'turn' : 'turns'),
    readout(String(n.refused), 'refused', n.refused ? 'warn' : undefined),
  ];
}

/**
 * A change waiting for a reviewer (stage `awaiting-reviewer`): the board's words, since when, the engine's reason
 * (Run.reviewWait), and the day it waits at most (MAX_REVIEW_WAIT_MS). Null for any other run.
 */
export function parkedNote(r: RunView, _now = Date.now()): string | null {
  if (r.outcome !== null || r.stage !== 'awaiting-reviewer') return null;
  const w = r.reviewWait ?? null;
  const since = w ? clock(w.since) : '';
  const why = cleanText(w?.reason ?? '', 300).replace(/[.]$/, '');
  const head = `Checks passed, waiting for a reviewer${since ? ` since ${since}` : ''}${why ? `: ${why}` : ''}.`;
  return `${head} It holds no slot; the review starts when one is free, or the job goes back on the board after ${MAX_REVIEW_WAIT_MS / 3_600_000} hours.`;
}

/** A held job's note, the engine's sentence whole (NEEDS_UNSANDBOXED among them). */
export function runHeld(j: Pick<Job, 'status' | 'haltNote'> | null | undefined): string | null {
  if (!j || j.status !== 'halted') return null;
  return cleanText(j.haltNote ?? '', 600) || null;
}

/** "29 s", "1 min 3 s": a check's time. */
export function took(ms: number): string {
  if (!(ms > 0)) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

/**
 * Why a check never gave an answer, in the engine's own words (checks.ts unansweredWhy): out of its cap, sized from
 * the repo's baseline (limitMs; an older row had CHECK_MS), refused, or a nested sandbox the inspection's refuses.
 */
function unanswered(c: CheckView): string | null {
  if (!c.inconclusive) return null;
  if (c.inconclusive === 'nested sandbox') return `The ${c.name} check could not run tests that start their own sandbox-exec, which the inspection's sandbox refuses`;
  return c.inconclusive === 'timed out' ? `The ${c.name} check ran out of its ${Math.round((c.limitMs ?? CHECK_MS) / 60_000)} minute limit` : `The ${c.name} check was refused`;
}

/** The flaky tests of a test check, named (inspect.ts markFlaky's flakyTests), else the engine's words in its detail. */
export function flaky(c: CheckView): string | null {
  if (c.name !== 'test') return null;
  const listed = Array.isArray(c.flakyTests) ? c.flakyTests.map((x) => cleanText(x, 80)).filter(Boolean) : [];
  if (listed.length) return `flaky: passed on a second run: ${listed.length > 3 ? `${listed.slice(0, 3).join(', ')} and ${listed.length - 3} more` : listed.join(', ')}`;
  return /\(flaky: passed on a second run\)/.test(c.detail ?? '') ? 'flaky: passed on a second run' : null;
}

/** The lines a check carries under its headline: why it never answered, and its flaky tests. */
export function checkNotes(c: CheckView): Array<{ text: string; tone: Tone }> {
  const out: Array<{ text: string; tone: Tone }> = [];
  const why = unanswered(c);
  if (why) out.push({ text: why, tone: 'warn' });
  const f = flaky(c);
  if (f) out.push({ text: f, tone: 'warn' });
  return out;
}

/** A check's figures: its time, its tests, and the states that say it never answered or was flaky. */
export function checkReadouts(c: CheckView): Readout[] {
  const out: Readout[] = [];
  const t = took(c.durationMs);
  if (t) out.push(readout(t));
  if (typeof c.testsRun === 'number' && Number.isFinite(c.testsRun)) out.push(readout(String(whole(c.testsRun)), c.testsRun === 1 ? 'test' : 'tests'));
  if (c.inconclusive === 'timed out') out.push(readout('out of time', undefined, 'warn'));
  else if (c.inconclusive) out.push(readout('inconclusive', undefined, 'warn'));
  if (flaky(c)) out.push(readout('flaky', undefined, 'warn'));
  return out;
}

/** The status of a check as a tone: a pass ok, a fail in its ink, the rest quiet. */
export function checkTone(c: CheckView): Tone {
  if (c.inconclusive) return 'warn';
  return c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'fail' : 'quiet';
}

/**
 * The reviewer's model and what it allows, in the engine's words (ship.ts): only a Claude review may be the gate a
 * change merges itself past. No review on record, nothing is said.
 */
export function reviewerWords(i: InspectionView): { reads: Readout[]; line: string | null } {
  if (!i.checks.some((c) => c.name === 'review')) return { reads: [], line: null };
  const model = cleanText(i.reviewerModel ?? '', 60);
  const named = model || 'a model not on record';
  if (claudeReviewed(i.reviewerModel)) return { reads: [readout(model, 'its model'), readout('may merge by itself', undefined, 'ok')], line: `reviewed by ${named}, a Claude model; a Claude review can merge a change by itself` };
  return {
    reads: [readout(model || 'not on record', 'its model'), readout('opens a PR', undefined, 'warn')],
    line: `reviewed by ${named}, not a Claude model; only a Claude review can merge a change by itself, so this change goes up as a PR and waits for you`,
  };
}

/** The inspection's head: its verdict, the checks passed of all, the time they took, and what it cost the city. */
export function inspectionReadouts(i: InspectionView): Readout[] {
  const passed = i.checks.filter((c) => c.status === 'pass').length;
  const verdict = i.inconclusive ? readout('inconclusive', undefined, 'warn') : i.passed ? readout('passed', undefined, 'ok') : readout('failed', undefined, 'fail');
  const out = [verdict, readout(`${passed} of ${i.checks.length}`, 'checks passed')];
  const t = took(i.checks.reduce((n, c) => n + (Number.isFinite(c.durationMs) && c.durationMs > 0 ? c.durationMs : 0), 0));
  if (t) out.push(readout(t, 'took'));
  if (Number.isFinite(i.cost) && i.cost > 0) out.push(readout(money(cents(i.cost)), 'cr'));
  return out;
}

export type ShipKind = 'protected' | 'merged' | 'moved' | 'review' | 'note';

/**
 * The engine's notes on this run's shipping (`run.note` rows, ship.ts), word for word and cleaned: a protected main,
 * the PR the city merged itself, the PR waiting because main moved, a review that could not merge a change itself.
 */
export function shipNotes(ledger: LedgerRow[], runId: string): Array<{ kind: ShipKind; text: string; tone: Tone }> {
  const out: Array<{ kind: ShipKind; text: string; tone: Tone }> = [];
  for (const row of ledger) {
    if (row.kind !== 'run.note') continue;
    const d = (row.data ?? {}) as { runId?: unknown; note?: unknown; text?: unknown };
    if (d.runId !== runId) continue;
    const text = cleanText(d.note ?? d.text, 400);
    if (!text) continue;
    const kind: ShipKind = /^merged PR #\d+ by itself/.test(text)
      ? 'merged'
      : /moved since the checks ran/.test(text)
        ? 'moved'
        : /not a Claude model/.test(text)
          ? 'review'
          : /is protected, so push mode opens a PR/.test(text)
            ? 'protected'
            : 'note';
    out.push({ kind, text, tone: kind === 'merged' ? 'ok' : kind === 'moved' || kind === 'review' ? 'warn' : 'quiet' });
  }
  return out;
}

/** The run's stages, as its rail reads them. */
export const RUN_STAGES = ['preparing', 'installing', 'working', 'inspecting', 'shipping'] as const;
type RailStage = (typeof RUN_STAGES)[number];

export interface RunRail {
  stages: Array<{ key: RailStage; word: string; state: 'done' | 'now' | 'ahead'; when: string; at: string | null }>;
  /** The tone of the stage it stands or stopped at, or null while it simply works. */
  tone: Tone | null;
  /** Whether work moves at the stage it stands at (a parked change does not). */
  moving: boolean;
  /** The rail for a screen reader. */
  aria: string;
}

const RAIL_AT: Partial<Record<RunStage, number>> = { preparing: 0, installing: 1, working: 2, inspecting: 3, 'awaiting-reviewer': 3, shipping: 4, waiting: 4 };
const END_TONE: Record<Exclude<RunOutcome, null>, Tone> = { merged: 'ok', failed: 'fail', crashed: 'fail', closed: 'quiet', killed: 'quiet', capped: 'warn' };

/**
 * The run's five stages, each with the time it was reached (the run's own `run.stage` rows), the one it stands at
 * lit, a stop in its tone. A merged run lived them all. With no row on record, the run's own stage says how far it got.
 */
export function runRail(r: RunView, ledger: LedgerRow[]): RunRail {
  const reached = new Map<number, string>();
  reached.set(0, r.startedAt);
  for (const row of ledger) {
    if (row.kind !== 'run.stage') continue;
    const d = (row.data ?? {}) as { runId?: unknown; stage?: unknown };
    if (d.runId !== r.id) continue;
    const i = RAIL_AT[d.stage as RunStage];
    if (i !== undefined && !reached.has(i)) reached.set(i, row.at);
  }
  let at = Math.max(...reached.keys(), RAIL_AT[r.stage] ?? -1);
  if (r.outcome !== null && at < 2) at = r.inspectionId ? 3 : r.outcome === 'merged' || r.outcome === 'closed' ? 4 : Math.max(at, 2);
  else if (r.outcome !== null && r.inspectionId && at < 3) at = 3;
  const allDone = r.outcome === 'merged';
  const stages = RUN_STAGES.map((key, i) => {
    const t = reached.get(i) ?? null;
    const state: 'done' | 'now' | 'ahead' = allDone || i < at ? 'done' : i === at ? 'now' : 'ahead';
    return { key, word: key, state, when: state === 'ahead' || !t ? '' : clock(t), at: state === 'ahead' ? null : t };
  });
  const parked = r.outcome === null && r.stage === 'awaiting-reviewer';
  const tone: Tone | null = r.outcome !== null ? (END_TONE[r.outcome] ?? 'quiet') : parked || r.stage === 'waiting' ? 'warn' : null;
  const lived = stages.filter((s) => s.state !== 'ahead').map((s) => `${s.word}${s.when ? ` at ${s.when}` : ''}`);
  return { stages, tone, moving: r.outcome === null && !parked && r.stage !== 'waiting' && r.stage !== 'done', aria: `The run's stages: ${lived.join(', ')}; ${runStage(r).v}` };
}
