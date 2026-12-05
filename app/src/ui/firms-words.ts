/**
 * The Firms screen's words (screens redesign stage 4, Task 9), kept free of
 * the page so the tests can read them: a firm's row as readouts in place of
 * its gauges and sentences (firmReadouts, benchReadouts), its balance on the
 * screen's rangefinder (balanceModel, balanceAria), the head's figures
 * (firmsFigures), a pin's figure (firmPinFigure) and the stream
 * (streamWords).
 *
 * The firm's and the agent's pages (stage 5, Task 15) read their rows here
 * too: a round's state and figures (roundState, roundReadouts), a line of the
 * books as the ledger's cells (ledgerCells), a deal (dealReadouts), a person
 * (personReadouts), the agent's head (agentReadouts), a run (runReadouts),
 * its own calibration (calibrationReadouts, calibrationLine) and the
 * reputation's hairline plate (repPlate), drawn only from two points.
 *
 * The bench line, the stipend and the bankrupt hours are the market's own
 * (shared/market-rules.ts), read from there, never copied. A firm's name and
 * motto are untrusted: they are only ever cleaned (board.ts cleanText) and
 * set as text by the page.
 */
import { BENCH_AT, benched, creditsFixed, creditsText, NEW_AGENT_OVERCLAIM, OVERCLAIM_WINDOW, OWN_RECORD_WEIGHT, STIPEND } from '../../../shared/market-rules.js';
import type { Agent, FirmDeal, FirmRound, FirmView, ReputationPoint, RunOutcome } from '../../../shared/types.js';
import { cleanText, money, pct } from './board.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';
import { bankruptIn, shortDate, stepPath } from './story.js';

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
  const gone = f.status !== 'active';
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
 * The words under a balance in the list's column, its clock: bankrupt or dissolved on its day; benched, the clock
 * held with the hours it has left; below zero, the hours to bankrupt. At or above zero, dormant since its day when
 * it is (spec 2.4), else none.
 */
export function balanceNote(f: Pick<FirmView, 'balance' | 'status' | 'negativeSince' | 'benchedSince' | 'bankruptAt' | 'dissolvedAt' | 'dormantSince'>, now: number = Date.now()): string {
  if (f.status === 'bankrupt') {
    const day = f.bankruptAt ? shortDate(f.bankruptAt) : '';
    return day ? `bankrupt ${day}` : 'bankrupt';
  }
  if (f.status === 'dissolved') {
    const day = f.dissolvedAt ? shortDate(f.dissolvedAt) : '';
    return day ? `dissolved ${day}` : 'dissolved';
  }
  if (benched(f)) {
    const held = bankruptIn(f.negativeSince, now, f.benchedSince ?? new Date(now).toISOString());
    return held === null ? 'clock held' : `clock held, ${held} h`;
  }
  if (f.balance >= 0) return f.dormantSince ? `dormant since ${shortDate(f.dormantSince)}` : '';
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
export function balanceAria(f: Pick<FirmView, 'balance' | 'status' | 'dormantSince'>): string {
  const b = Number.isFinite(f.balance) ? f.balance : 0;
  const line = `the bench line at ${creditsText(BENCH_AT)}`;
  const from = b - BENCH_AT;
  const where = from > 0 ? `${creditsText(from)} above ${line}` : from === 0 ? `on ${line}` : `${creditsText(-from)} below ${line}`;
  const state = f.status === 'active' ? (f.dormantSince ? ', dormant' : '') : `, ${f.status}`;
  return `Balance ${creditsText(b)} credits, ${where}${state}`;
}

/**
 * The head's figures: the firms trading (active and off the bench), the benched, the bankrupt (each lit in its tone
 * when there are any) and the credits on the books of the firms still open. The dormant and the dissolved (spec 2.4)
 * stand before the credits only when there are any; a dormant firm is not counted active.
 */
export function firmsFigures(firms: Array<Pick<FirmView, 'status' | 'balance'> & { dormantSince?: string | null }>): Array<{ value: string; label: string; tone?: Tone }> {
  const open = firms.filter((f) => f.status === 'active');
  const bench = open.filter((f) => benched(f)).length;
  const dormant = open.filter((f) => !benched(f) && f.dormantSince).length;
  const gone = firms.filter((f) => f.status === 'bankrupt').length;
  const dissolved = firms.filter((f) => f.status === 'dissolved').length;
  const held = Math.round(open.reduce((s, f) => s + (Number.isFinite(f.balance) ? f.balance : 0), 0) * 100) / 100;
  return [
    { value: pad2(open.length - bench - dormant), label: 'active' },
    { value: pad2(bench), label: 'benched', ...(bench > 0 ? { tone: 'benched' as const } : {}) },
    { value: pad2(gone), label: 'bankrupt', ...(gone > 0 ? { tone: 'fail' as const } : {}) },
    ...(dormant > 0 ? [{ value: pad2(dormant), label: 'dormant', tone: 'quiet' as const }] : []),
    ...(dissolved > 0 ? [{ value: pad2(dissolved), label: 'dissolved' }] : []),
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
    .flatMap((f) => [cleanText(f.name, 40), f.status !== 'active' ? f.status : f.dormantSince ? 'dormant' : firmPinFigure(f)])
    .filter((w) => /\w/.test(w))
    .slice(0, STREAM_MAX);
}

// ---------------------------------------------------------------- the firm's and the agent's pages (stage 5, Task 15)

/** A signed amount for the books: a true minus going out, a plus coming in, and a bare 0.00 for nothing. */
export function signedCredits(n: number): string {
  const v = Number.isFinite(n) ? n : 0;
  if (Math.round(v * 100) === 0) return '0.00';
  return v < 0 ? creditsFixed(v) : `+${creditsFixed(v)}`;
}

/** What the firm's balance did since it opened: "+229.88 since it opened with 300.00", or level. */
export function sinceOpened(balance: number, opening: number): string {
  const b = Number.isFinite(balance) ? balance : 0;
  const o = Number.isFinite(opening) ? opening : 0;
  const change = Math.round((b - o) * 100) / 100;
  return `${change === 0 ? 'Level' : signedCredits(change)} since it opened with ${creditsFixed(o)}.`;
}

export type RoundState = 'won' | 'lost' | 'unawarded';

/** A round won, lost to another firm's bid, or unawarded: nobody's bid was worth its price, which is no loss. */
export function roundState(r: Pick<FirmRound, 'won' | 'winner'>): RoundState {
  return r.won ? 'won' : r.winner ? 'lost' : 'unawarded';
}

const ROUND_OUTCOME: Record<string, string> = { merged: 'merged', failed: 'failed', closed: 'closed', killed: 'stopped', capped: 'capped', crashed: 'crashed', live: 'at work' };

/**
 * A round as figures: its expected value, then for a lost round the winner's, and the job's worth. A won round
 * adds what became of the work. A lost round's winner is set in the warn tone, since that is the figure that beat it.
 */
export function roundReadouts(r: Pick<FirmRound, 'won' | 'winner' | 'value' | 'bid' | 'outcome'>): Readout[] {
  const ev = (b: { ev: number } | null | undefined): string => money(b && Number.isFinite(b.ev) ? b.ev : 0);
  const out: Readout[] = [readout(ev(r.bid), 'its value')];
  if (!r.won && r.winner) out.push(readout(ev(r.winner), 'the winner', 'warn'));
  out.push(readout(`${money(Number.isFinite(r.value) ? r.value : 0)} cr`, 'the job'));
  if (r.won) out.push(r.outcome ? readout(ROUND_OUTCOME[r.outcome] ?? String(r.outcome), undefined, r.outcome === 'merged' ? 'ok' : r.outcome === 'live' ? undefined : 'warn') : readout('not started', undefined, 'quiet'));
  return out;
}

/** A line of the ledger as its cells: in or out, signed, and the balance it left, warn below zero. */
export function ledgerCells(delta: number, balance: number): { amt: string; bal: string; out: boolean; tone?: Tone } {
  const d = Number.isFinite(delta) ? delta : 0;
  const b = Number.isFinite(balance) ? balance : 0;
  return { amt: signedCredits(d), bal: creditsFixed(b), out: Math.round(d * 100) < 0, ...(b < 0 ? { tone: 'warn' as const } : {}) };
}

/** A deal's kind as the row's key word. */
export const DEAL_WORDS: Readonly<Record<FirmDeal['kind'], string>> = Object.freeze({ hired: 'hired', bought: 'tower bought', sold: 'tower sold' });

/** A deal as a figure: its price in credits. What it was stands in the row's meta line (DEAL_WORDS), not again here. */
export function dealReadouts(x: Pick<FirmDeal, 'kind' | 'price'>): Readout[] {
  return [readout(`${money(Number.isFinite(x.price) ? x.price : 0)} cr`, x.kind === 'sold' ? 'its price' : 'paid')];
}

const SHAPE_SHORT: Record<string, string> = { single: 'single pass', 'plan-then-answer': 'plans first', 'self-check': 'checks itself', vote: 'votes' };

/** A person on the firm's page: its workflow, the floors its tower holds, and when it was hired, or retired. */
export function personReadouts(a: Pick<Agent, 'workflow' | 'lineage' | 'retired'>, floors: number): Readout[] {
  const out: Readout[] = [];
  if (a.retired) out.push(readout('retired', undefined, 'quiet'));
  out.push(readout(SHAPE_SHORT[a.workflow.shape] ?? String(a.workflow.shape)));
  const n = Number.isFinite(floors) && floors > 0 ? Math.round(floors) : 0;
  out.push(count(n, 'floor', 'floors'));
  if (a.lineage.origin === 'roster') out.push(readout(shortDate(a.lineage.at), 'hired'));
  return out;
}

const TIER_SHORT: Record<string, string> = { low: 'low', normal: 'normal', high: 'high' };

/**
 * The agent's head: its model, the tiers it bids on, and its record of runs merged of runs ended. With no run
 * ended, "no runs" in the quiet tone; a run at work counts once it ends.
 */
export function agentReadouts(a: Pick<Agent, 'model' | 'bidsOn' | 'retired'>, runs: Array<{ outcome: RunOutcome | undefined }>): Readout[] {
  const out: Readout[] = [];
  if (a.retired) out.push(readout('retired', undefined, 'quiet'));
  out.push(readout(cleanText(String(a.model ?? ''), 60) || 'no model', 'model'));
  const tiers = (a.bidsOn ?? []).map((t) => TIER_SHORT[t] ?? String(t));
  out.push(tiers.length ? readout(tiers.join(' and '), tiers.length === 1 ? 'tier' : 'tiers') : readout('none', 'tiers', 'quiet'));
  const ended = runs.filter((r) => !!r.outcome);
  const merged = ended.filter((r) => r.outcome === 'merged').length;
  out.push(ended.length ? readout(`${merged}/${ended.length}`, 'merged') : readout('no runs', undefined, 'quiet'));
  const live = runs.length - ended.length;
  if (live > 0) out.push(readout(String(live), 'at work'));
  return out;
}

const RUN_OUTCOME: Record<string, string> = { merged: 'merged', failed: 'failed inspection', closed: 'closed', killed: 'stopped', capped: 'stopped at its cap', crashed: 'crashed' };

/** A run's outcome as the row's key word, "at work" while it runs. */
export function runState(outcome: RunOutcome | undefined): string {
  return outcome ? (RUN_OUTCOME[outcome] ?? String(outcome)) : 'at work';
}

/** A run as figures: the credits it cost its firm, its tool calls and the files it changed. */
export function runReadouts(p: { credits: number; toolCalls: number; filesChanged: number }): Readout[] {
  const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
  return [readout(money(Number.isFinite(p.credits) ? Math.round(p.credits * 100) / 100 : 0), 'cr'), count(whole(p.toolCalls), 'tool call', 'tool calls'), count(whole(p.filesChanged), 'file', 'files')];
}

/** What the city reckons when an agent with this overclaim says 80% sure, in whole percent. */
export function reckoned(overclaim: number, said = 0.8): number {
  const o = Number.isFinite(overclaim) ? overclaim : NEW_AGENT_OVERCLAIM;
  return Math.round(said * (1 - o) * 100);
}

/**
 * The agent's own calibration as figures: its bids resolved, what its 80% reads as, and the trim. With no record
 * at all (no calibration from the engine), one quiet "no record".
 */
export function calibrationReadouts(c: { overclaim: number; samples: number } | null | undefined): Readout[] {
  if (!c) return [readout('no record', undefined, 'quiet')];
  const n = Number.isFinite(c.samples) && c.samples > 0 ? Math.round(c.samples) : 0;
  const o = n === 0 ? NEW_AGENT_OVERCLAIM : Number.isFinite(c.overclaim) ? c.overclaim : NEW_AGENT_OVERCLAIM;
  const trim = Math.round(o * 100);
  return [count(n, 'bid resolved', 'bids resolved'), readout(`${reckoned(o)}%`, 'for its 80%'), readout(trim > 0 ? `${trim} pts` : 'none', 'trim', trim > 0 ? 'warn' : 'ok')];
}

/**
 * The agent's own calibration in a sentence, the agent page's since the per-agent calibration (Dec 1): its own
 * record trims its bids, never its firm's. `first` is its first name, `firm` its firm's name, both cleaned.
 */
export function calibrationLine(first: string, firm: string, c: { overclaim: number; samples: number } | null | undefined): string {
  if (!c) return `${first} has no record.`;
  if (!(c.samples > 0)) return `${first} has no bids resolved yet, so every claim is trimmed by ${Math.round(NEW_AGENT_OVERCLAIM * 100)}% until the record says otherwise. ${firm}’s record is not charged to ${first}.`;
  const o = Number.isFinite(c.overclaim) ? c.overclaim : NEW_AGENT_OVERCLAIM;
  const samples = Math.round(c.samples);
  const said = `${first} has had ${samples} ${samples === 1 ? 'bid' : 'bids'} resolved. When ${first} says 80% sure, the city reckons ${reckoned(o)}%`;
  const why = o > 0 ? `, a trim of ${Math.round(o * 100)} points` : `, since ${first}’s record bears out what is claimed`;
  const until = samples < OVERCLAIM_WINDOW ? ` Until there are ${OVERCLAIM_WINDOW}, the record is weighed with a new agent’s ${Math.round(NEW_AGENT_OVERCLAIM * 100)}% trim, counted as ${OWN_RECORD_WEIGHT} more bids.` : '';
  return `${said}${why}.${until}`;
}

/** The firm's trim in a sentence: its agents' claims against its record, and that each agent is trimmed by its own. */
export function firmTrimLine(overclaim: number): string {
  return `${Number.isFinite(overclaim) && overclaim > 0 ? `Its agents have claimed ${pct(overclaim)} more than their record shows.` : 'Its agents’ claims are borne out by its record.'} Each agent’s bids are trimmed by that agent’s own record, not the firm’s.`;
}

/** The era each reputation score builds in, from the score each begins at: the plate's rules. */
export const ERA_RULES: ReadonlyArray<readonly [number, string]> = Object.freeze([
  [0.8, 'Sci-fi'],
  [0.65, 'Titanium'],
  [0.5, 'Glass'],
  [0.35, 'Brick'],
] as const);

/** The era a score builds in, by ERA_RULES, Stone below them all. */
export function eraOf(score: number): string {
  return ERA_RULES.find(([v]) => score >= v)?.[1] ?? 'Stone';
}

export interface RepPlate {
  w: number;
  h: number;
  /** The step line: the middle score before its first resolved bid, then each score as it fell. */
  d: string;
  /** Each resolved bid along the base, by where it fell and what it was. */
  ticks: Array<{ x: number; event: ReputationPoint['event'] }>;
  /** The era rules across the plate, each at its height. */
  eras: Array<{ y: number; name: string }>;
  /** The score now, where it stands, and the era it builds in. */
  now: { score: number; y: number; era: string };
  from: string;
  to: string;
  ended: boolean;
}

/** The plate's floor: no score is drawn below it, so the eras that matter have the height. */
const PLATE_FLOOR = 0.3;

/**
 * The reputation's hairline plate, from two resolved bids or more; with fewer there is no line to draw, and null.
 * It runs from the firm's founding to now, or to its bankruptcy; every term counts at its middle (0.5) before the
 * first resolved bid. Every coordinate is finite.
 */
export function repPlate(points: ReputationPoint[], o: { created: string; endedAt: string | null; now: number; w?: number; h?: number }): RepPlate | null {
  const pts = points.filter((p) => Number.isFinite(Date.parse(p.at)) && Number.isFinite(p.score));
  if (pts.length < 2) return null;
  const w = o.w ?? 560;
  const h = o.h ?? 92;
  const first = Date.parse(pts[0].at);
  const created = Date.parse(o.created);
  const t0 = Number.isFinite(created) ? Math.min(created, first) : first;
  const end = o.endedAt && Number.isFinite(Date.parse(o.endedAt)) ? Date.parse(o.endedAt) : o.now;
  const t1 = Math.max(end, Date.parse(pts.at(-1)!.at), t0 + 1);
  const box = { w, h, t0, t1, v0: PLATE_FLOOR, v1: 1 };
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  const x = (t: number): number => r1(((t - t0) / (t1 - t0)) * w);
  const y = (v: number): number => r1(h - ((Math.max(PLATE_FLOOR, Math.min(1, v)) - PLATE_FLOOR) / (1 - PLATE_FLOOR)) * h);
  const line = [{ t: t0, v: 0.5 }, ...pts.map((p) => ({ t: Date.parse(p.at), v: Math.max(PLATE_FLOOR, Math.min(1, p.score)) }))];
  const score = pts.at(-1)!.score;
  return {
    w,
    h,
    d: stepPath(line, box),
    ticks: pts.map((p) => ({ x: x(Date.parse(p.at)), event: p.event })),
    eras: ERA_RULES.map(([v, name]) => ({ y: y(v), name })),
    now: { score, y: y(score), era: eraOf(score) },
    from: shortDate(new Date(t0).toISOString()),
    to: o.endedAt ? `bankrupt ${shortDate(o.endedAt)}` : 'now',
    ended: !!o.endedAt,
  };
}
