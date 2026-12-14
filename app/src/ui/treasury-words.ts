/**
 * The treasury screen's view logic (Task 39), kept free of the page so the
 * tests can read it: the calibration line, a pause said in plain words with
 * the one action that clears it, when a window resets, a spend figure, and
 * the daily report's Markdown read into blocks the page builds from text
 * nodes only (its tables included).
 *
 * Screens redesign stage 5, Task 4: the words the rebuilt screen (Task 5)
 * draws from. The head's figures (treasuryFigures), a window on the shared
 * rangefinder with its cap and hard stop marked (windowModel), the week's
 * spend as one beam by payer and by model (spendBeam), a pin's figure
 * (treasuryPinFigure), the stream (streamWords), and the entry kinds and the
 * city's rows moved here from the screen (KIND_WORDS, CITY_ROWS). A firm's
 * name and a model's are untrusted: only ever cleaned (board.ts cleanText)
 * and set as text by the page.
 */
import type { BudgetWindow, ScorecardWeek, SpendPeriod, TreasuryView } from '../../../shared/types.js';
import { scoreWeek } from '../../../shared/scorecard.js';
import { runsHoldingSlots, windowNowPct } from '../../../shared/market-rules.js';
import { resetWords } from './time-words.js';
import { cleanText, githubUrl } from './board.js';
import { inline, type Inline, type Names } from './detail.js';
import { marksModel, type Mark, type Readout } from './os/readout-model.js';
import { subjectKey } from './os/subject.js';
import type { Tone } from './os/tokens.js';
import { figure } from './story.js';

const HOUR = 3_600_000;

const grouped = (n: number): string => Math.round(n).toLocaleString('en-US');

/**
 * The Now block's Running row. A run holds the slot its lease took, so `runs`
 * counts the runs the runner holds slots for and `slots` says the same slots
 * by pool: the two lines come from one count and cannot disagree. Runs on the
 * books with no lease (the sample economy's) are not at work.
 */
export function runningWords(u: TreasuryView['underWay'], c: TreasuryView['concurrency']): { runs: string; slots: string } {
  const w = runsHoldingSlots(u, c);
  const by = [w.claude && `Claude ${w.claude}`, w.local && `local ${w.local}`, w.api && `API ${w.api}`].filter(Boolean).join(', ');
  const runs = w.total === 0 ? 'No run under way.' : `${w.total} ${w.total === 1 ? 'run' : 'runs'} under way: ${by}.`;
  const slots = `Slots the runner holds: Claude ${c.claude} of ${c.claudeMax}, local ${c.local} of ${c.localMax}, API ${c.api}.`;
  return { runs, slots };
}

/** "1% of the window is about 58,000 weighted tokens, measured from 14 pairs." or the assumed figure. */
export function calibrationLine(c: TreasuryView['calibration']): string {
  if (!c.calibrated || c.samples <= 0) return `1% of the window is assumed to be about ${grouped(c.tokensPerPct)} weighted tokens until two readings measure it.`;
  return `1% of the window is about ${grouped(c.tokensPerPct)} weighted tokens, measured from ${c.samples} ${c.samples === 1 ? 'pair' : 'pairs'}.`;
}

export interface PauseWords {
  reason: NonNullable<TreasuryView['paused']>['reason'];
  title: string;
  text: string;
  /** The one action that clears it: resume past a stale reading, or open Settings to turn the stop switch off. */
  action: 'resume' | 'settings' | null;
}

/** Whole hours, rounded down, said as a number of hours. */
function hoursOld(ms: number): string {
  const h = Math.max(0, Math.floor(ms / HOUR));
  return h === 1 ? '1 hour' : `${h} hours`;
}

/** Why the city is not starting Claude work, in plain words, and what clears it; null when it is not paused. */
export function pauseWords(paused: TreasuryView['paused'], reading: TreasuryView['reading'], now: number): PauseWords | null {
  if (!paused) return null;
  const detail = paused.detail.trim();
  switch (paused.reason) {
    case 'stale':
      return {
        reason: 'stale',
        title: reading ? `Paused: your last usage reading is ${hoursOld(now - reading.at)} old` : 'Paused: no usage reading yet',
        text: `Without a fresh reading the city cannot see how much of your plan is left, so it starts no Claude work. Local models carry on. A reading arrives with your next Claude Code reply; or resume anyway, for up to five hours, and the city counts your own use from your transcripts meanwhile.`,
        action: 'resume',
      };
    case 'stopped':
      return { reason: 'stopped', title: 'Stopped: the stop switch is on', text: 'No model call starts and every live run was ended. Turn the switch off in Settings to let the city work again.', action: 'settings' };
    case 'hard':
      return { reason: 'hard', title: 'Paused at the hard stop', text: `${detail} Claude work waits until the window resets; local models wait too.`, action: null };
    case 'cap':
      return { reason: 'cap', title: 'Paused: the city has reached its cap', text: `${detail} It starts again as the window moves on.`, action: null };
    case 'night':
      return { reason: 'night', title: 'Paused for the night', text: `${detail} It carries on when you are back, or when the week resets.`, action: null };
    default:
      return { reason: paused.reason, title: 'Paused', text: detail, action: null };
  }
}

export { resetWords };

/**
 * A window's headline figure on the treasury: the same windowNowPct the brief and Settings show (audit
 * 2026-11-17), so one plan reads one number; unread when nothing has read it, or it reset since the reading.
 */
export function meterFigure(w: Pick<BudgetWindow, 'usedPct' | 'estimatedPct' | 'resetsAt'>, now: number): { text: string; note: string; unread: boolean } {
  if (w.resetsAt !== null && w.resetsAt * 1000 <= now) return { text: 'unread', note: 'It reset after your last reading, and nothing has read it since.', unread: true };
  const pct = windowNowPct(w);
  if (pct === null) return { text: 'unread', note: 'No reading of this window yet.', unread: true };
  return { text: `${pct}%`, note: w.usedPct === null ? 'used now, by the city’s own count' : 'used now', unread: false };
}

/** A spend figure: two decimals with a thousands comma, and nothing set as a quiet dot. */
export function spendFigure(n: number): string {
  return Math.abs(n) < 0.005 ? '·' : figure(n);
}

// ---------------------------------------------------------------- the screen's words (stage 5)

/** A credits entry's kind, as an entry names it. */
export const KIND_WORDS: Record<string, string> = { bid: 'Bid', run: 'Run', review: 'Review', judge: 'Design check', audit: 'Audit', school: 'Institute call', train: 'Training' };

/** The city's own calls, a row each by kind, in the budget's order (engine/market/budget.ts SPEND_KINDS). */
export const CITY_ROWS: Record<string, string> = {
  review: 'Reviews',
  judge: 'Design checks',
  audit: 'Audits',
  school: 'Institute calls',
  train: 'Training',
};

/** The longest a payer's or a model's name runs on the beam. */
const NAME_MAX = 40;
/** The city's kinds the school makes stand on the campus's clock tower. */
const SCHOOL_KINDS = new Set(['school', 'train']);

const finiteOr0 = (n: number | null | undefined): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);

/** A percentage of a window: whole when it is whole, else one decimal. */
function pctOf(n: number): string {
  const r = Math.round(n * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}%`;
}

/** The figure a window reads now (windowNowPct), or null when nothing has read it or it reset since the reading. */
function windowNow(w: BudgetWindow, now: number): number | null {
  return meterFigure(w, now).unread ? null : windowNowPct(w);
}

/**
 * A window on the shared rangefinder (preflight F5): the figure now, the cap
 * (read from the window's own capPct unless given; null for the seven-day
 * window, which has no cap today), the hard stop as a mark, and the whole
 * reading in words. Tone: quiet unread, fail at or past the hard stop, warn at
 * or past the cap, ok under both.
 */
export function windowModel(w: BudgetWindow, hardStopPct: number, now: number, cap: number | null = w.capPct): { pct: number | null; cap: number | null; stop: number; tone: Tone; label: string; marks: Mark[] } {
  const pct = windowNow(w, now);
  const capped = typeof cap === 'number' && Number.isFinite(cap) ? cap : null;
  const stop = finiteOr0(hardStopPct);
  const tone: Tone = pct === null ? 'quiet' : pct >= stop ? 'fail' : capped !== null && pct >= capped ? 'warn' : 'ok';
  const read = pct === null ? 'not read' : `${pct}% now`;
  const against = capped === null ? '' : tone === 'warn' || tone === 'fail' ? `, over the ${pctOf(capped)} cap` : `, under the ${pctOf(capped)} cap`;
  const label = `${read}${against}, hard stop at ${pctOf(stop)}${tone === 'fail' ? ', reached' : ''}, ${resetWords(w.resetsAt, now)}`;
  return { pct, cap: capped, stop, tone, label, marks: marksModel([{ at: stop, label: `hard stop ${pctOf(stop)}`, kind: 'stop' }]) };
}

/**
 * The head's figures, in order: the five-hour window, the seven-day window, the
 * credits spent today and over the last 7 days, and the runs under way (those
 * holding a slot, as the Running row counts them). A window at or past the hard
 * stop is hot: it wants him now.
 */
export function treasuryFigures(v: TreasuryView, now: number): Array<{ value: string; label: string; tone?: Tone | 'hot' }> {
  const win = (w: BudgetWindow, label: string) => {
    const shown = meterFigure(w, now);
    const pct = windowNow(w, now);
    return { value: shown.text, label, ...(pct !== null && pct >= v.hardStopPct ? { tone: 'hot' as const } : shown.unread ? { tone: 'quiet' as const } : {}) };
  };
  const held = runsHoldingSlots(v.underWay, v.concurrency).total;
  return [
    win(v.fiveHour, 'five-hour window'),
    win(v.sevenDay, 'seven-day window'),
    { value: spendFigure(finiteOr0(v.spend.today.total)), label: 'spent today' },
    { value: spendFigure(finiteOr0(v.spend.week.total)), label: 'spent, last 7 days' },
    { value: String(finiteOr0(held)), label: 'under way' },
  ];
}

export interface SpendBeam {
  total: number;
  /** Who was charged: each firm (standing on its quarter), then the city's own kinds (the school's on the campus clock). */
  payers: Array<{ key: string; label: string; n: number; at: string | null }>;
  /** The same credits by the model that made the calls. */
  models: Array<{ key: string; label: string; n: number }>;
}

/**
 * A period's spend as one beam, cut two ways: by payer and by model, each
 * summing to the period's total. The firms' rows are the firms charged; the
 * city's own calls are its null row in `firms`, which `city` splits by kind,
 * so that row is left out and the kinds stand in its place (preflight F11).
 * Null under two payers, or with nothing spent: one payer is no beam.
 */
export function spendBeam(p: SpendPeriod, names: Names): SpendBeam | null {
  const total = finiteOr0(p.total);
  const payers = beamPayers(p, names);
  if (total <= 0 || payers.length < 2) return null;
  const models = p.models.filter((m) => finiteOr0(m.credits) > 0).map((m) => ({ key: m.model, label: cleanText(m.model, NAME_MAX), n: m.credits }));
  return { total, payers, models };
}

/**
 * The payers of a period in the beam's order, whether or not there are enough
 * to draw a beam (Task 5: a row stands for each, under two payers too): each
 * firm charged, then the city's own kinds, the firms' null row left out.
 */
export function beamPayers(p: SpendPeriod, names: Names): SpendBeam['payers'] {
  return [
    ...p.firms
      .filter((f): f is typeof f & { firmId: string } => f.firmId !== null && finiteOr0(f.credits) > 0)
      .map((f) => {
        const key = subjectKey({ kind: 'firm', firmId: f.firmId });
        return { key, label: cleanText(names.firm(f.firmId), NAME_MAX) || cleanText(f.firmId, NAME_MAX), n: f.credits, at: key };
      }),
    ...(p.city ?? [])
      .filter((c) => finiteOr0(c.credits) > 0)
      .map((c) => ({ key: `kind:${c.kind}`, label: CITY_ROWS[c.kind] ?? cleanText(c.kind, NAME_MAX), n: c.credits, at: SCHOOL_KINDS.has(c.kind) ? subjectKey({ kind: 'campus', part: 'clock' }) : null })),
  ];
}

/** Why no beam is drawn: nothing spent, or one payer alone (one payer is no split). */
export function noBeamWords(p: SpendPeriod, names: Names, period: 'today' | 'week'): string {
  const when = period === 'today' ? 'today' : 'in the last 7 days';
  const payers = beamPayers(p, names);
  if (finiteOr0(p.total) <= 0 || payers.length === 0) return `Nothing spent ${when}.`;
  return `Only ${payers[0].label} spent ${when}, so there is no split to draw.`;
}

/**
 * The open rows whose entries must be read for `period` now (task 5 review): those with nothing cached under it,
 * not even a read in flight. A period switched with a row open reads its entries at once, never waiting for the
 * half-minute read. The cache is keyed `${period}|${payer key}`.
 */
export function entriesToRead(open: Iterable<string>, cache: { has(k: string): boolean }, period: 'today' | 'week'): string[] {
  return [...open].filter((k) => !cache.has(`${period}|${k}`));
}

/** Hours trained, as a figure: "35 h 44 min", "12 min". */
export function trainedFigure(seconds: number): string {
  const s = Math.max(0, Math.floor(finiteOr0(seconds)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}

/**
 * Now, as one readout row (Task 5): the runner's slots, the night cap, the
 * API's dollars today, the school's training this week and keep awake. Each
 * carries the key the screen marks it with.
 */
export function nowReadouts(v: Pick<TreasuryView, 'concurrency' | 'night' | 'api' | 'school' | 'keepAwake' | 'interactiveActive'>): Array<Readout & { key: string }> {
  const c = v.concurrency;
  const n = v.night;
  const out: Array<Readout & { key: string }> = [
    { key: 'claude', v: `${finiteOr0(c.claude)}/${finiteOr0(c.claudeMax)}`, k: 'Claude slots' },
    { key: 'local', v: `${finiteOr0(c.local)}/${finiteOr0(c.localMax)}`, k: 'local slots' },
    { key: 'apiruns', v: String(finiteOr0(c.api)), k: 'API runs' },
    { key: 'night', v: `${pctOf(finiteOr0(n.usedPct))}/${pctOf(finiteOr0(n.capPct))}`, k: n.unattended ? 'night cap, on now' : 'night cap', ...(finiteOr0(n.usedPct) >= finiteOr0(n.capPct) ? { tone: 'warn' as const } : {}) },
    v.api.enabled ? { key: 'api', v: `$${finiteOr0(v.api.spentUsdToday).toFixed(2)}/$${finiteOr0(v.api.dailyUsd).toFixed(2)}`, k: 'API today' } : { key: 'api', v: 'off', k: 'API', tone: 'quiet' },
  ];
  const sch = v.school;
  if (sch) out.push(sch.enabled || sch.trainedSeconds > 0 ? { key: 'school', v: trainedFigure(sch.trainedSeconds), k: sch.enabled ? 'trained this week' : 'trained, IMJ off' } : { key: 'school', v: 'off', k: 'IMJ', tone: 'quiet' });
  const k = v.keepAwake;
  out.push({ key: 'awake', v: k.on ? (k.held ? 'holding' : 'on') : 'off', k: 'keep awake', ...(k.on ? {} : { tone: 'quiet' as const }) });
  if (v.interactiveActive) out.push({ key: 'interactive', v: 'busy', k: 'your Claude Code, one city run', tone: 'warn' });
  return out;
}

/**
 * A pause as the head's fail readout: its word (Paused, Stopped) and the rest
 * of its title as the key; the full sentence waits behind a hover.
 */
export function pauseReadout(p: PauseWords): { v: string; k: string; why: string } {
  const at = p.title.indexOf(': ');
  if (at >= 0) return { v: p.title.slice(0, at), k: p.title.slice(at + 2), why: p.text };
  const words = p.title.split(' ');
  return { v: words[0], k: words.slice(1).join(' '), why: p.text };
}

/** A pin's figure: what the city spent today, "12.40 cr today". */
export function treasuryPinFigure(credits: number): string {
  return `${figure(finiteOr0(credits))} cr today`;
}

/** The most words the stream carries. */
const STREAM_MAX = 24;

/** The stream under the screen: the two windows now, then each payer this week and its credits, the beam's order. */
export function streamWords(v: TreasuryView, names: Names): string[] {
  const now = (w: BudgetWindow, name: string): string => {
    const pct = windowNowPct(w);
    return pct === null ? `${name} unread` : `${name} ${pct}%`;
  };
  const beam = spendBeam(v.spend.week, names);
  return [now(v.fiveHour, 'Five-hour'), now(v.sevenDay, 'Seven-day'), ...(beam?.payers ?? []).flatMap((p) => [p.label, `${figure(p.n)} cr`])].filter((w) => /\w/.test(w)).slice(0, STREAM_MAX);
}

// ---------------------------------------------------------------- the report

export type ReportSpan = Inline | { kind: 'break'; text: '' };

export type ReportBlock =
  | { kind: 'heading'; level: number; inline: ReportSpan[] }
  | { kind: 'para'; inline: ReportSpan[] }
  | { kind: 'list'; items: ReportSpan[][] }
  | { kind: 'table'; head: string[]; rows: string[][]; numeric: boolean[] };

const URL = /https:\/\/github\.com\/[^\s)]+/g;
const NUMERIC = /^[−-]?[\d,]+(?:\.\d+)?%?$|^\$[\d,]+(?:\.\d+)?$|^·$/;

/** Text as the page may set it: tags taken out, then inline Markdown with a bare GitHub address made a link. */
function spans(src: string): ReportSpan[] {
  const out: ReportSpan[] = [];
  for (const s of inline(src.replace(/<[^>]*>/g, ' '))) {
    if (s.kind !== 'text') {
      out.push(s);
      continue;
    }
    let at = 0;
    for (const m of s.text.matchAll(URL)) {
      const href = githubUrl(m[0]);
      if (!href) continue;
      if (m.index > at) out.push({ kind: 'text', text: s.text.slice(at, m.index) });
      out.push({ kind: 'link', text: m[0].replace(/^https:\/\/github\.com\//, ''), href });
      at = m.index + m[0].length;
    }
    if (at < s.text.length) out.push({ kind: 'text', text: s.text.slice(at) });
  }
  return out;
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim().replace(/<[^>]*>/g, ''));

const REPORT_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The days the report picker offers, oldest first so the newest sits at the right end: the latest `n` of the
 * days with a report, whatever order they come in (the engine sends them newest first).
 */
export function reportDays(reports: readonly string[], n: number): string[] {
  const sorted = [...new Set(reports.filter((d) => REPORT_DAY.test(d)))].sort();
  return n > 0 ? sorted.slice(-n) : [];
}

/** The day the report opens on: the most recent day with a report, or null before the first. */
export function latestReportDay(reports: readonly string[]): string | null {
  return reportDays(reports, 1)[0] ?? null;
}

/** The daily report's Markdown (written by the engine, its outside text already plain) as blocks. */
export function reportBlocks(md: string): ReportBlock[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: ReportBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ kind: 'heading', level: h[1].length, inline: spans(h[2]) });
      i++;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(cells(lines[i]));
        i++;
      }
      const [head = [], ...body] = rows;
      const numeric = head.map((_, c) => c > 0 && body.length > 0 && body.every((r) => NUMERIC.test(r[c] ?? '')));
      out.push({ kind: 'table', head, rows: body, numeric });
      continue;
    }
    if (/^- /.test(line)) {
      const items: ReportSpan[][] = [];
      while (i < lines.length && (/^- /.test(lines[i]) || (/^ {2}\S/.test(lines[i]) && items.length))) {
        if (/^- /.test(lines[i])) items.push(spans(lines[i].slice(2)));
        else items[items.length - 1].push({ kind: 'break', text: '' }, ...spans(lines[i].trim()));
        i++;
      }
      out.push({ kind: 'list', items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|- |\s*\|)/.test(lines[i])) para.push(lines[i++]);
    const inl = spans(para.join(' '));
    if (inl.length) out.push({ kind: 'para', inline: inl });
  }
  return out;
}

// ---------------------------------------------------------------- the weekly scorecard (two-week engine plan, step 3; the two-week test ended Dec 14 and the scorecard stays as the weekly measure)

/** The scorecard's section in the treasury. */
export const SCORE_TITLE = 'Weekly scorecard';

/** How many weeks the trend draws, the newest at the right. */
export const SCORE_WEEKS = 8;

/** A failure reason's words (shared/scorecard.ts ReasonKind); a check is named by its check. */
export const REASON_WORDS: Record<string, string> = {
  inconclusive: 'Inspection reached no verdict',
  reviewer: 'No reviewer could take it',
  sync: 'Could not fetch the repo',
  setup: 'Build and test commands unknown',
  install: 'Install failed',
  'no-change': 'Finished without a change',
  capped: 'Ran into a cap',
  'hard-stop': 'Hit the hard stop',
  stopped: 'Engine or stop switch stopped it',
  killed: 'Stopped before it finished',
  'sign-in': 'Claude could not sign in',
  provider: 'The model stopped or crashed',
  engine: 'The engine failed',
  crashed: 'Crashed mid-run',
  inspection: 'Failed inspection',
  other: 'Other',
};

const CHECK_WORDS: Record<string, string> = {
  install: 'install',
  test: 'tests',
  typecheck: 'typecheck',
  lint: 'lint',
  build: 'build',
  deploy: 'deploy',
  ci: 'CI',
  review: 'review',
  scope: 'scope',
  design: 'design',
};

/** A failure reason in words: a failed check as "Failed the tests check", a category from REASON_WORDS. An unknown key is cleaned, never trusted. */
export function reasonWords(reason: string): string {
  if (reason.startsWith('check:')) {
    const name = reason.slice(6);
    return `Failed the ${CHECK_WORDS[name] ?? cleanText(name, 24)} check`;
  }
  return REASON_WORDS[reason] ?? cleanText(reason, 40);
}

/** This week's row, or null when the books hold nothing yet this week. */
export function scoreThisWeek(weeks: ScorecardWeek[], now: number): ScorecardWeek | null {
  const k = scoreWeek(now);
  return weeks.find((w) => w.week === k) ?? null;
}

const shareWord = (x: number | null | undefined): string => (x === null || x === undefined || !Number.isFinite(x) ? 'none' : `${Math.round(x * 100)}%`);
const quietIf = (none: boolean): { tone?: Tone } => (none ? { tone: 'quiet' } : {});

/**
 * This week's four figures: merged and kept, credits per merge, the local
 * share and the award rate. "none" where there is nothing to divide by.
 */
export function scoreReadouts(w: ScorecardWeek | null): Array<Readout & { key: string }> {
  const merged = w?.merged ?? 0;
  const per = w?.perMerge ?? null;
  const rounds = w?.rounds ?? 0;
  return [
    { key: 'merged', v: String(merged), k: 'merged and kept', ...quietIf(merged === 0) },
    { key: 'per-merge', v: per === null ? 'none' : figure(per), k: 'credits per merge', ...quietIf(per === null) },
    { key: 'local', v: shareWord(w?.localShare), k: 'by local models', ...quietIf(w?.localShare == null) },
    { key: 'award', v: shareWord(w?.awardRate), k: rounds > 0 ? `of ${rounds} ${rounds === 1 ? 'round' : 'rounds'} awarded` : 'of rounds awarded', ...quietIf(w?.awardRate == null) },
  ];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A week's Monday as its label: "16 Nov". */
export function weekLabel(week: string): string {
  const [, m, d] = week.split('-').map(Number);
  return `${d} ${MONTHS[m - 1] ?? ''}`.trim();
}

export interface TrendWeek {
  week: string;
  label: string;
  merged: number;
  perMerge: number | null;
  current: boolean;
}

/**
 * The trend's weeks: the last SCORE_WEEKS Mondays up to this one, each with
 * its merges and its credits per merge, a week with no row as nothing merged.
 * Each scale's top is the largest figure shown, at least 1.
 */
export function scoreTrend(weeks: ScorecardWeek[], now: number, count = SCORE_WEEKS): { weeks: TrendWeek[]; maxMerged: number; maxPerMerge: number } {
  const byWeek = new Map(weeks.map((w) => [w.week, w]));
  const current = scoreWeek(now);
  const [y, m, d] = current.split('-').map(Number);
  const out: TrendWeek[] = [];
  for (let i = count - 1; i >= 0; i--) {
    // Noon, so a clock change cannot move the day.
    const k = scoreWeek(new Date(y, m - 1, d - 7 * i, 12).getTime());
    const w = byWeek.get(k);
    out.push({ week: k, label: weekLabel(k), merged: w?.merged ?? 0, perMerge: w?.perMerge ?? null, current: k === current });
  }
  return {
    weeks: out,
    maxMerged: Math.max(1, ...out.map((w) => w.merged)),
    maxPerMerge: Math.max(1, ...out.map((w) => w.perMerge ?? 0)),
  };
}

/** The trend said whole, for a reader: each week's merges and its credits per merge. */
export function trendLabel(t: ReturnType<typeof scoreTrend>): string {
  return `Merged and kept per week, and credits per merge: ${t.weeks.map((w) => `week of ${w.label}, ${w.merged} merged, ${w.perMerge === null ? 'no merge to cost' : `${figure(w.perMerge)} credits each`}`).join('; ')}.`;
}

/** What the failure list says with nothing to rank. */
export const NO_FAILURES = 'No run has failed this week.';
/** What the section says before the engine answers, and when it cannot. */
export const SCORE_READING = 'Reading the scorecard.';
export const SCORE_UNREAD = 'The engine did not answer for the scorecard.';
