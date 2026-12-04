/**
 * The city treasury (Task 3): what the city may spend of his Claude plan
 * now, and the leases every model call takes before it runs (ruling 28).
 *
 * Windows: his last reading plus what the city has spent since, with a
 * margin that grows by a tenth per hour the reading is stale. Pauses in
 * priority order: stopped (the stop file), hard (either window at the hard
 * stop by a whole, fresh reading plus the city's spend since; the only pause
 * that aborts runs under way), stale (no reading for five hours, past which
 * one probe at a time may still go out to take a fresh reading: probeOpen),
 * cap (a blind window estimated at the hard stop, Dec 2; or the city's share
 * of the five-hour window), night (the weekly night cap while unattended).
 *
 * Pools: `claude` and `local` work slots, an unlimited `api` pool bounded
 * by dollars, and a plan pool (two Claude, one local) for bid-time plan
 * calls, which queue FIFO until their bid window closes. Review and judge
 * calls are sub-leases of their run's work lease.
 *
 * The school (Phase 4 rulings 3 and 4): its model calls are charged `school`
 * and its MLX passes `train`, always to the city (no firm), so they count in
 * every cap the market's own calls do. A school lease is a work lease that
 * yields: on Claude it takes one of `claudeConcurrency`'s slots, is refused
 * while he is using Claude and past `school.claudeCreditsPerDay`; on a local
 * model it starts only when no market run holds the local pool. A school
 * lease that cannot start yet waits FIFO on its pool's school queue until
 * its `waitUntil`.
 */
import { existsSync } from 'node:fs';

import { apiCredits, claudeCredits, CREDIT_PCT, pctFor } from '../../shared/credits.js';
import { localDay } from '../../shared/day.js';
import { CREDITS_PER_USD, poolOfModel, todayCap, windowNowPct } from '../../shared/market-rules.js';
import type { BudgetWindow, ModelRef, TreasuryState, UsageReading } from '../../shared/types.js';
import { openDb } from '../db.js';
import { paths } from '../home.js';
import { getSettings } from '../settings.js';
import {
  cityWeighted,
  interactiveActive,
  isStale,
  latestReading,
  lastProbeAt,
  noteProbeAt,
  sessionReadingAt,
  storedCalibration,
  transcriptTokens,
  windowRates,
} from '../usage.js';
import type { Usage } from './provider.js';
import { claudeAuthHold, resetClaudeAuth } from './claude-auth.js';

/**
 * Credits a bid-time plan call is assumed to cost before it runs (its lease
 * reserves this), and what a Claude or API plan call that threw or was
 * stopped is charged, since what it used of his plan is unknown.
 */
export const PLAN_ESTIMATE = 3;
/**
 * The least a plan call that answered is charged, on any model: it pays its
 * real cost, at least this. Until Dec 1 a Claude plan call paid at least
 * PLAN_ESTIMATE, five times the 0.6 to 0.85 credits a Sonnet bid really used.
 */
export const PLAN_FLOOR = 0.25;
/** The least a local plan call (Ollama or MLX) is charged, answered or not (economy change B): PLAN_FLOOR. */
export const LOCAL_PLAN_FLOOR = PLAN_FLOOR;

/** What one plan call on `model` that did not answer is charged: LOCAL_PLAN_FLOOR on a local model, PLAN_ESTIMATE on Claude and the API. */
export function planFloor(model: ModelRef): number {
  return model.startsWith('ollama:') || model.startsWith('mlx:') ? LOCAL_PLAN_FLOOR : PLAN_ESTIMATE;
}
/** Credits a review call is assumed to cost. */
export const REVIEW_ESTIMATE = 5;
/** Credits a design judge call is assumed to cost. */
export const JUDGE_ESTIMATE = 4;
/** Plan calls at a time per pool, independent of the run slots (ruling 28). */
export const PLAN_POOL = { claude: 2, local: 1 } as const;

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const FIVE_HOURS_MS = 5 * HOUR_MS;
const SEVEN_DAYS_MS = 7 * 24 * HOUR_MS;
const UNATTENDED_MS = 30 * MIN_MS;
/** How long past staleness a resume (`resumeStaleUntil`) can carry the city: a resume never outlives a reading by more than this. */
export const MAX_RESUME_MS = 5 * HOUR_MS;
/** How much the city's unmeasured spend is inflated per hour the reading is stale. */
const STALE_MARGIN_PER_HOUR = 0.1;
/**
 * Past a stale reading one Claude call at a time may go out to take a fresh
 * one (a probe): each claude session reports his plan's windows as it starts
 * (claude.ts readingFromRateLimit). A probe that brought none back is not
 * followed by another for this long.
 */
export const PROBE_RETRY_MS = HOUR_MS;
/** A probe goes only while both windows are estimated this many points or more under the hard stop. */
export const PROBE_HEADROOM_PCT = 10;
/**
 * The credits row kinds that are model spend: the market's calls, the city's
 * own audits (Phase 3), and the school's model calls and MLX passes (Phase 4
 * ruling 3). Every cap, `citySpent`, the spend tables and the report read this list.
 */
export const SPEND_KINDS = ['bid', 'run', 'review', 'judge', 'audit', 'school', 'train'] as const;
export type SpendKind = (typeof SPEND_KINDS)[number];
const SPEND_KIND_SET: ReadonlySet<string> = new Set(SPEND_KINDS);
export function isSpendKind(kind: string): kind is SpendKind {
  return SPEND_KIND_SET.has(kind);
}
/** The kinds the city always pays for itself: a row of these never names a firm (ruling 3, ruling 22). */
const CITY_ONLY: ReadonlySet<SpendKind> = new Set(['school', 'train']);

type Pool = 'claude' | 'local' | 'api';
type Paused = NonNullable<TreasuryState['paused']>;
export type Busy = { reason: 'busy'; detail: string };
export type Refusal = { ok: false; reason: Paused | Busy };

export interface Lease {
  signal: AbortSignal;
  /** A review or judge call under this lease's slot; checks the caps for its own model. */
  sub(kind: 'review' | 'judge', model: ModelRef, estimate: number): Lease | Refusal;
  release(): void;
}

function round(n: number): number {
  return Math.round(n * 1e9) / 1e9;
}

const poolOf = (model: ModelRef): Pool => poolOfModel(model);

// ---------------------------------------------------------------- SSE clients and unattended (ruling 11)

let sseCount = 0;
let sseLast: number | null = null;

/** The server calls this on every SSE connect and close with the number of clients now connected. */
export function noteSseClients(n: number, now: number = Date.now()): void {
  sseCount = Math.max(0, n);
  sseLast = now;
}

export function sseClientCount(): number {
  return sseCount;
}

/** When a client was last connected (the last connect or close), or null when none has been. */
export function lastSseAt(): number | null {
  return sseLast;
}

/** No app client on the SSE stream for 30 minutes, or local time between 23:00 and 07:00. */
export function unattended(now: number = Date.now()): boolean {
  const hour = new Date(now).getHours();
  if (hour >= 23 || hour < 7) return true;
  if (sseCount > 0) return false;
  return sseLast === null || now - sseLast >= UNATTENDED_MS;
}

// ---------------------------------------------------------------- keep-awake and hard stop hooks

let keepAwakeFn: (() => { on: boolean; held: boolean }) | null = null;

/** Task 13 registers the real keep-awake state here; until then the setting is read and nothing is held. */
export function registerKeepAwake(fn: () => { on: boolean; held: boolean }): void {
  keepAwakeFn = fn;
}

const hardStopListeners: Array<() => void> = [];
let lastHard: 'hard' | 'stopped' | null = null;

/** Called once each time the state enters `hard` or `stopped`, after every affected lease has been aborted. */
export function onHardStop(fn: () => void): void {
  hardStopListeners.push(fn);
}

// ---------------------------------------------------------------- credits

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function localMidnight(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const KIND_LIST = SPEND_KINDS.map((k) => `'${k}'`).join(', ');

/** Credits the city spent on models matching `pattern` since `fromMs`, optionally only unattended ones. */
function spentCredits(fromMs: number, toMs: number, pattern: string, onlyUnattended = false): number {
  const row = openDb()
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS c FROM credits
       WHERE kind IN (${KIND_LIST}) AND at >= ? AND at <= ?
       AND json_extract(json, '$.model') LIKE ?
       ${onlyUnattended ? "AND json_extract(json, '$.unattended') = 1" : ''}`,
    )
    .get(iso(fromMs), iso(toMs), pattern) as { c: number };
  return row.c;
}

function spentUsd(fromMs: number, toMs: number): number {
  const row = openDb()
    .prepare(
      `SELECT COALESCE(SUM(usd), 0) AS u FROM credits
       WHERE kind IN (${KIND_LIST}) AND at >= ? AND at <= ? AND json_extract(json, '$.model') LIKE 'anthropic:%'`,
    )
    .get(iso(fromMs), iso(toMs)) as { u: number };
  return round(row.u);
}

/** The credits a call's usage comes to on `model`'s pool, at the current calibration. */
export function creditsFor(model: ModelRef, usage: Usage): number {
  const pool = poolOf(model);
  if (pool === 'claude') return claudeCredits(usage.weightedTokens, storedCalibration().value);
  if (pool === 'api') return apiCredits(usage.usd);
  return round(usage.credits);
}

/**
 * Writes one credits row for a model call the city paid for and returns its
 * credits (a positive amount spent): Claude by weighted tokens at the
 * current calibration, local models by the provider's own `usage.credits`,
 * the Anthropic API by dollars. `at` defaults to now.
 */
export function charge(o: {
  runId: string | null;
  firmId: string | null;
  model: ModelRef;
  kind: SpendKind;
  usage: Usage;
  unattended: boolean;
  at?: number;
  /** The lease the call ran under: its reserved estimate is replaced by this real spend. */
  lease?: Lease;
  /** A floor on the credits written, for calls whose real usage is unknown or under-reported (bid plan calls). */
  minCredits?: number;
}): number {
  if (CITY_ONLY.has(o.kind) && o.firmId !== null) {
    throw new Error(`a ${o.kind} charge is the city's own and names no firm (got ${o.firmId})`);
  }
  const at = o.at ?? Date.now();
  const leased = o.lease ? recOf.get(o.lease) : undefined;
  if (leased) leased.reserved = 0;
  const pool = poolOf(o.model);
  const tokensPerPct = storedCalibration().value;
  const credits = Math.max(creditsFor(o.model, o.usage), round(o.minCredits ?? 0));
  const usd = pool === 'api' ? o.usage.usd : null;
  openDb()
    .prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      iso(at),
      o.firmId,
      o.runId,
      o.kind,
      credits,
      usd,
      JSON.stringify({
        model: o.model,
        pool,
        kind: o.kind,
        usage: o.usage,
        // A floored charge counts as the tokens it stands for, so the window estimates see it too.
        weightedTokens: pool === 'claude' ? Math.max(o.usage.weightedTokens, round(credits * CREDIT_PCT * tokensPerPct)) : 0,
        tokensPerPct: pool === 'claude' ? tokensPerPct : null,
        credits,
        unattended: o.unattended,
      }),
    );
  // A charge can carry a window over the hard stop.
  noteHard(core(at));
  return credits;
}

// ---------------------------------------------------------------- windows

interface Core {
  now: number;
  stopped: boolean;
  /** A window a whole, fresh reading speaks for is at the hard stop: leases abort and the listeners fire. */
  hard: boolean;
  /**
   * A blind window (no whole, fresh reading for it: usage.ts) is estimated at
   * the hard stop. Its estimate counts his transcripts at a rate that may be
   * off, so it only pauses new Claude work, like a cap, and aborts nothing.
   */
  blindOver: boolean;
  stale: boolean;
  reading: UsageReading | null;
  tokensPerPct: number;
  calibrated: boolean;
  samples: number;
  fiveHour: BudgetWindow;
  sevenDay: BudgetWindow;
  nightUsedPct: number;
  /** Five-hour points per five-hour percent of credits at their price: 1 until the readings measure the window. */
  fiveRatio: number;
  /** Weekly points per five-hour percent of credits at their price. */
  weekRatio: number;
  unattended: boolean;
  settings: ReturnType<typeof getSettings>;
  /** The five-hour cap that holds now: today's limit when he set one, else `dayCapPct` (Phase 3 ruling 10). */
  capPct: number;
}

/**
 * One window: his used percent from the reading (zero once the window has
 * reset since), plus the city's Claude tokens since then at `tokensPerPct`,
 * this window's own rate (usage.ts windowRates: measured where the readings
 * measure it), inflated by 10% per hour of staleness. `pctPerWindowPct`
 * turns the city's credits (priced in tenths of a five-hour percent) into
 * this window's points.
 */
function windowOf(
  w: { usedPercentage: number; resetsAt: number } | null,
  reading: UsageReading | null,
  lengthMs: number,
  pctPerWindowPct: number,
  capPct: number,
  tokensPerPct: number,
  now: number,
): BudgetWindow & { blind: boolean } {
  const resetsAtMs = w ? w.resetsAt * 1000 : null;
  const live = w !== null && resetsAtMs !== null && resetsAtMs > now;
  const reset = w !== null && !live;
  const windowStart = live ? (resetsAtMs as number) - lengthMs : now - lengthMs;
  const base = live ? w.usedPercentage : 0;
  let since: number;
  if (reading && live) since = reading.at;
  else if (reading && reset) since = Math.max(reading.at, resetsAtMs as number);
  else since = windowStart;
  const hoursStale = reading ? Math.max(0, (now - reading.at) / HOUR_MS) : 0;
  // When the reading cannot speak for his use (none, stale, or its window reset since), count his own
  // transcripts since then, so the hard stop still sees him while a resume carries the city on.
  const blind = !reading || w === null || reset || now - reading.at > FIVE_HOURS_MS;
  const hisTokens = blind ? transcriptTokens(since, now).weighted : 0;
  const cityTokens = cityWeighted(since, now) + hisTokens;
  const estimatedPct = round(base + (cityTokens / tokensPerPct) * (1 + STALE_MARGIN_PER_HOUR * hoursStale));
  const cityPct = round(pctFor(spentCredits(windowStart, now, 'claude:%')) * pctPerWindowPct);
  return {
    capPct,
    cityPct,
    usedPct: w ? (live ? w.usedPercentage : 0) : null,
    estimatedPct,
    resetsAt: w ? w.resetsAt : null,
    blind,
  };
}

function core(now: number): Core {
  const settings = getSettings();
  const reading = latestReading();
  const cal = storedCalibration();
  const rates = windowRates(cal);
  // The caps read the city's credits at each window's own rate, not at their price (Dec 2): a credit is priced at
  // `tokensPerPct` and stands for tokensPerPct / rate points of the window. With nothing measured the five-hour
  // factor is 1 and the week's is the weekly ratio, as before; credit prices and balances never change here.
  const five = cal.value / rates.fiveHour;
  const week = cal.value / rates.sevenDay;
  const capPct = todayCap(settings, localDay(now));
  const fiveHour = windowOf(reading?.fiveHour ?? null, reading, FIVE_HOURS_MS, five, capPct, rates.fiveHour, now);
  const sevenDay = windowOf(reading?.sevenDay ?? null, reading, SEVEN_DAYS_MS, week, settings.hardStopPct, rates.sevenDay, now);
  const over = (w: BudgetWindow): boolean => w.estimatedPct >= settings.hardStopPct;
  const weekStart =
    reading?.sevenDay && reading.sevenDay.resetsAt * 1000 > now ? reading.sevenDay.resetsAt * 1000 - SEVEN_DAYS_MS : now - SEVEN_DAYS_MS;
  const nightUsedPct = round(pctFor(spentCredits(weekStart, now, 'claude:%', true)) * week);
  const resumeUntil = settings.resumeStaleUntil;
  const resumed =
    resumeUntil !== null &&
    resumeUntil > now &&
    (reading ? now - reading.at < FIVE_HOURS_MS + MAX_RESUME_MS : resumeUntil - now <= MAX_RESUME_MS);
  // A reading missing either window cannot be trusted any more than an old one.
  const unreadable = reading === null || reading.fiveHour === null || reading.sevenDay === null || isStale(reading, now);
  const stale = unreadable && !resumed;
  return {
    now,
    stopped: existsSync(paths().stop),
    // Only a whole, fresh reading (with the city's own spend since it) may be the hard stop that aborts runs.
    hard: (!fiveHour.blind && over(fiveHour)) || (!sevenDay.blind && over(sevenDay)),
    blindOver: (fiveHour.blind && over(fiveHour)) || (sevenDay.blind && over(sevenDay)),
    stale,
    reading,
    tokensPerPct: cal.value,
    calibrated: cal.samples > 0,
    samples: cal.samples,
    fiveHour,
    sevenDay,
    nightUsedPct,
    fiveRatio: five,
    weekRatio: week,
    unattended: unattended(now),
    settings,
    capPct,
  };
}

/**
 * Whether a Claude call may go out past a stale reading to take a fresh one
 * (the stale pause otherwise holds every Claude call until he next opens
 * Claude Code, which is exactly while he is away). All of these must hold:
 * - one of the city's own sessions has given a reading before, so the CLI
 *   is known to report his plan (claude.ts readingFromRateLimit);
 * - it is a plan call (`probe`): a bid's short, tool-less call, never a run,
 *   a school lease, a review or a judge, so nothing long goes out blind;
 * - no other Claude call is out, so at most one call runs without a reading;
 * - no probe went out in the last PROBE_RETRY_MS (one that brought a reading
 *   back has already ended the pause); the time is kept on disk
 *   (usage.ts lastProbeAt), so a restart does not send another;
 * - both windows, as estimated from the last reading plus the city's spend
 *   and his own transcripts since, inflated per hour of staleness, stay
 *   PROBE_HEADROOM_PCT under the hard stop with this call added.
 * The city cap, the night cap and the hard stop still apply after this.
 */
function probeOpen(pool: Pool, estimate: number, c: Core, probe: boolean): boolean {
  if (!probe || pool !== 'claude' || c.reading === null || sessionReadingAt() === null) return false;
  for (const r of live) if (r.pool === 'claude') return false;
  const last = lastProbeAt();
  if (last !== null && c.now - last < PROBE_RETRY_MS) return false;
  const limit = c.settings.hardStopPct - PROBE_HEADROOM_PCT;
  const five = c.fiveHour.estimatedPct + CREDIT_PCT * estimate * c.fiveRatio;
  const week = c.sevenDay.estimatedPct + CREDIT_PCT * estimate * c.weekRatio;
  return five < limit && week < limit;
}

/** Notes a Claude lease granted past a stale reading: it is the probe. */
function noteProbe(pool: Pool, c: Core, now: number): void {
  if (c.stale && pool === 'claude') noteProbeAt(now);
}

/**
 * Claude's sign-in hold (claude-auth.ts), as a soft pause: after a session
 * that could not sign in, new Claude work waits; nothing under way stops.
 * After a real logout, once the retry wait has passed, one Claude call at a
 * time may go out to see whether he has signed in again.
 */
function authHeld(now: number): Paused | null {
  const hold = claudeAuthHold(now);
  if (!hold) return null;
  if (hold.signIn && now >= hold.until) {
    let out = false;
    for (const r of live) if (r.pool === 'claude') out = true;
    if (!out) return null;
  }
  return { reason: 'cap', detail: hold.detail };
}

/**
 * Why a call on `pool` costing `estimate` credits may not start now, or
 * null. `probe`: the call is a plan call, which alone may go out past a
 * stale reading (probeOpen).
 */
function gate(pool: Pool, estimate: number, c: Core, probe = false): Paused | null {
  if (c.stopped) return { reason: 'stopped', detail: 'The stop switch is on.' };
  if (pool === 'api') {
    const api = c.settings.anthropicApi;
    if (!api.enabled) return { reason: 'cap', detail: 'The Anthropic API backend is off.' };
    const spent = spentUsd(localMidnight(c.now), c.now);
    if (spent + (reservedCredits('api') + estimate) / CREDITS_PER_USD > api.dailyUsd + 1e-9) {
      return { reason: 'cap', detail: `API spend today is $${spent.toFixed(2)} of the $${api.dailyUsd} daily limit.` };
    }
    return null;
  }
  if (c.hard) {
    return {
      reason: 'hard',
      detail: `A window is estimated at ${Math.max(c.fiveHour.estimatedPct, c.sevenDay.estimatedPct).toFixed(1)}%, at or above the ${c.settings.hardStopPct}% hard stop.`,
    };
  }
  if (pool === 'local') return null;
  const auth = authHeld(c.now);
  if (auth) return auth;
  if (c.stale && !probeOpen(pool, estimate, c, probe)) {
    return {
      reason: 'stale',
      detail: c.reading ? 'The last usage reading is more than five hours old.' : 'No usage reading yet.',
    };
  }
  if (c.blindOver) {
    const blindPct = Math.max(c.fiveHour.blind ? c.fiveHour.estimatedPct : 0, c.sevenDay.blind ? c.sevenDay.estimatedPct : 0);
    return {
      reason: 'cap',
      detail: `A window is estimated at ${blindPct.toFixed(1)}% without a whole reading to go on, at or above the ${c.settings.hardStopPct}% hard stop, so no new Claude work starts until a reading comes; nothing under way is stopped.`,
    };
  }
  const reserved = reservedCredits('claude');
  if (c.fiveHour.cityPct + CREDIT_PCT * (reserved + estimate) * c.fiveRatio > c.capPct + 1e-9) {
    return {
      reason: 'cap',
      detail: `The city has spent ${c.fiveHour.cityPct.toFixed(1)}% of this window; the cap is ${c.capPct}%.`,
    };
  }
  if (c.unattended && c.nightUsedPct + pctFor(reserved) * c.weekRatio >= c.settings.nightCapPct - 1e-9) {
    return {
      reason: 'night',
      detail: `Unattended Claude use this week is ${c.nightUsedPct.toFixed(1)}% of the ${c.settings.nightCapPct}% night cap.`,
    };
  }
  return null;
}

// ---------------------------------------------------------------- leases

interface LeaseRec {
  pool: Pool;
  kind: 'plan' | 'work' | 'school' | 'review' | 'judge';
  /** Whether this lease holds a work slot in its pool (a work lease, or a sub-lease in another pool than its run). */
  holdsWork: boolean;
  controller: AbortController;
  children: Set<LeaseRec>;
  parent: LeaseRec | null;
  released: boolean;
  /** Credits held against the caps until the call is charged or released. */
  reserved: number;
  /** The injected clock at grant, and the wall clock then, so later checks advance the injected clock. */
  now0: number;
  real0: number;
}

interface Waiter {
  pool: Pool;
  estimate: number;
  waitUntil: number;
  now0: number;
  real0: number;
  timer: NodeJS.Timeout;
  resolve: (r: { ok: true; lease: Lease } | Refusal) => void;
}

const live = new Set<LeaseRec>();
const recOf = new WeakMap<Lease, LeaseRec>();

/** Credits reserved by live leases on `pool`: calls granted but not yet charged. */
function reservedCredits(pool: Pool): number {
  let n = 0;
  for (const r of live) if (r.pool === pool) n += r.reserved;
  return n;
}
const queues: Record<Pool, Waiter[]> = { claude: [], local: [], api: [] };
/** School leases waiting for a work slot, FIFO per pool (ruling 4). */
const schoolQueues: Record<Pool, Waiter[]> = { claude: [], local: [], api: [] };

function clockOf(x: { now0: number; real0: number }): number {
  return x.now0 + (Date.now() - x.real0);
}

function workCount(pool: Pool): number {
  let n = 0;
  for (const r of live) if (r.pool === pool && r.holdsWork) n++;
  return n;
}

/** The root lease a lease belongs to (itself for a run, plan or school lease). */
function rootOf(rec: LeaseRec): LeaseRec {
  let r = rec;
  while (r.parent) r = r.parent;
  return r;
}

// ---------------------------------------------------------------- the school's claim on the local slot

/** Live claims by the school on the local slot (its training window; see tick.ts). */
const schoolClaims = new Set<symbol>();

const CLAIMED: Refusal = {
  ok: false,
  reason: { reason: 'busy', detail: 'The Institute holds the local slot in its training window, so this local run waits its turn.' },
};

/**
 * The school takes the local slot first inside its training window: while
 * any claim is held, no new market work (a run, an audit, or a reviewer or
 * judge in the local pool) is granted a local slot. A run already in flight
 * is never aborted, and the school's own leases are granted as before.
 * Returns the function that lets the slot go; calling it twice is harmless.
 */
export function claimLocalForSchool(): () => void {
  const key = Symbol('school claim');
  schoolClaims.add(key);
  return () => {
    schoolClaims.delete(key);
  };
}

/** Whether the school holds a claim on the local slot now. */
export function localClaimedBySchool(): boolean {
  return schoolClaims.size > 0;
}

/**
 * Work slots on `pool` held now by the market's own runs (and their reviews
 * and design checks), never by the school's leases: the real work the
 * training gate yields to (ruling 6) and a local school lease waits behind.
 */
export function liveWork(pool: Pool): number {
  let n = 0;
  for (const r of live) if (r.pool === pool && r.holdsWork && rootOf(r).kind !== 'school') n++;
  return n;
}

function planCount(pool: Pool): number {
  let n = 0;
  for (const r of live) if (r.pool === pool && r.kind === 'plan') n++;
  return n;
}

function workMax(pool: Pool, c: Core, now: number): number {
  if (pool === 'claude') return interactiveActive(now) ? 1 : c.settings.claudeConcurrency;
  if (pool === 'local') return c.settings.localConcurrency;
  return Number.POSITIVE_INFINITY;
}

function planMax(pool: Pool): number {
  if (pool === 'api') return Number.POSITIVE_INFINITY;
  return PLAN_POOL[pool];
}

function release(rec: LeaseRec): void {
  if (rec.released) return;
  rec.released = true;
  live.delete(rec);
  for (const child of rec.children) release(child);
  rec.parent?.children.delete(rec);
  if (rec.kind === 'plan') drain(rec.pool);
  // A freed work slot (a run's, a sub-lease's in another pool, or the school's own) may let a school lease start.
  if (rec.holdsWork) drainSchool(rec.pool);
}

/** Grants `rec` under the state `c` its gate was checked against (a Claude lease granted past a stale reading is the probe). */
function grant(rec: LeaseRec, c: Core): Lease {
  noteProbe(rec.pool, c, rec.now0);
  live.add(rec);
  const lease: Lease = {
    signal: rec.controller.signal,
    sub: (kind, model, estimate) => sub(rec, kind, model, estimate),
    release: () => release(rec),
  };
  recOf.set(lease, rec);
  return lease;
}

function newRec(
  pool: Pool,
  kind: LeaseRec['kind'],
  holdsWork: boolean,
  now: number,
  parent: LeaseRec | null,
  estimate: number,
): LeaseRec {
  return {
    pool,
    kind,
    holdsWork,
    controller: new AbortController(),
    children: new Set(),
    parent,
    released: false,
    reserved: Math.max(0, estimate),
    now0: now,
    real0: Date.now(),
  };
}

/** The pool a run's slot lives in: the root work lease's pool. */
function rootPool(rec: LeaseRec): Pool {
  let r = rec;
  while (r.parent) r = r.parent;
  return r.pool;
}

function sub(parent: LeaseRec, kind: 'review' | 'judge', model: ModelRef, estimate: number): Lease | Refusal {
  if (parent.released) return { ok: false, reason: { reason: 'busy', detail: 'The run lease was already released.' } };
  const now = clockOf(parent);
  const c = core(now);
  noteHard(c);
  const pool = poolOf(model);
  const paused = gate(pool, estimate, c);
  if (paused) return { ok: false, reason: paused };
  const otherPool = pool !== rootPool(parent);
  if (otherPool && pool === 'local' && localClaimedBySchool()) return CLAIMED;
  if (otherPool && workCount(pool) >= workMax(pool, c, now)) {
    return { ok: false, reason: { reason: 'busy', detail: `Every ${pool} slot is taken.` } };
  }
  const rec = newRec(pool, kind, otherPool, now, parent, estimate);
  parent.children.add(rec);
  // A sub-lease ends with its run.
  if (parent.controller.signal.aborted) rec.controller.abort(parent.controller.signal.reason);
  else parent.controller.signal.addEventListener('abort', () => rec.controller.abort(parent.controller.signal.reason), { once: true });
  return grant(rec, c);
}

/** Grants queued plan calls in FIFO order while their pool has a free plan slot. */
function drain(pool: Pool): void {
  const q = queues[pool];
  while (q.length > 0 && planCount(pool) < planMax(pool)) {
    const w = q.shift() as Waiter;
    clearTimeout(w.timer);
    const now = clockOf(w);
    const c = core(now);
    noteHard(c);
    const paused = gate(pool, w.estimate, c, true);
    if (paused) {
      w.resolve({ ok: false, reason: paused });
      continue;
    }
    w.resolve({ ok: true, lease: grant(newRec(pool, 'plan', false, now, null, w.estimate), c) });
  }
}

/** Aborts the leases a hard stop or the stop switch ends, refuses their queued calls, then tells the listeners. */
function noteHard(c: Core): void {
  const state = c.stopped ? 'stopped' : c.hard ? 'hard' : null;
  if (state === lastHard) return;
  lastHard = state;
  if (state === null) return;
  const affected = (pool: Pool): boolean => state === 'stopped' || pool === 'claude';
  for (const rec of live) {
    if (affected(rec.pool) && !rec.controller.signal.aborted) rec.controller.abort(new Error(`budget: ${state}`));
  }
  const reason: Paused =
    state === 'stopped'
      ? { reason: 'stopped', detail: 'The stop switch is on.' }
      : { reason: 'hard', detail: `A window reached the ${c.settings.hardStopPct}% hard stop.` };
  for (const pool of Object.keys(queues) as Pool[]) {
    if (!affected(pool)) continue;
    for (const w of [...queues[pool].splice(0), ...schoolQueues[pool].splice(0)]) {
      clearTimeout(w.timer);
      w.resolve({ ok: false, reason });
    }
  }
  for (const fn of hardStopListeners) {
    try {
      fn();
    } catch {
      // One listener's failure must not keep the others from running.
    }
  }
}

/**
 * Asks for a lease before a model call (ruling 28). Claude models obey every
 * pause; local models obey `stopped` and `hard`; `anthropic:` models obey
 * `stopped` and the dollar cap. A `work` lease is `busy` at once when its
 * pool is full. A `plan` lease waits in its pool's FIFO queue until a slot
 * frees or `waitUntil` passes, then is `busy`.
 */
export function acquire(
  model: ModelRef,
  kind: 'plan' | 'work' | 'school',
  estimate: number,
  opts: { now?: number; waitUntil?: number } = {},
): Promise<{ ok: true; lease: Lease } | Refusal> {
  const now = opts.now ?? Date.now();
  const c = core(now);
  noteHard(c);
  const pool = poolOf(model);
  // The school's own calls on the local pool (a sealed race, a voyage's local entrants) spend no Claude usage, so the
  // hard stop, which guards Claude windows, does not hold them; the stop switch still does. A local market run is still
  // held, since its review and inspection call Claude (Dec 4: the week reached 90% at night and the sealed race waited
  // on a reset two days away).
  const paused = kind === 'school' && pool === 'local' ? (c.stopped ? gate(pool, estimate, c) : null) : gate(pool, estimate, c, kind === 'plan');
  if (paused) return Promise.resolve({ ok: false, reason: paused });

  if (kind === 'school') return acquireSchool(pool, estimate, now, c, opts.waitUntil);

  if (kind === 'work') {
    if (pool === 'local' && localClaimedBySchool()) return Promise.resolve(CLAIMED);
    if (workCount(pool) >= workMax(pool, c, now)) {
      return Promise.resolve({ ok: false, reason: { reason: 'busy', detail: `Every ${pool} run slot is taken.` } });
    }
    return Promise.resolve({ ok: true, lease: grant(newRec(pool, 'work', true, now, null, estimate), c) });
  }

  if (queues[pool].length === 0 && planCount(pool) < planMax(pool)) {
    return Promise.resolve({ ok: true, lease: grant(newRec(pool, 'plan', false, now, null, estimate), c) });
  }
  const waitUntil = opts.waitUntil;
  if (waitUntil === undefined || waitUntil <= now) {
    return Promise.resolve({ ok: false, reason: { reason: 'busy', detail: 'No plan slot before the window closed.' } });
  }
  return new Promise((resolve) => {
    const w: Waiter = {
      pool,
      estimate,
      waitUntil,
      now0: now,
      real0: Date.now(),
      resolve,
      timer: setTimeout(() => {
        const i = queues[pool].indexOf(w);
        if (i >= 0) queues[pool].splice(i, 1);
        resolve({ ok: false, reason: { reason: 'busy', detail: 'No plan slot before the window closed.' } });
      }, waitUntil - now),
    };
    queues[pool].push(w);
  });
}

// ---------------------------------------------------------------- the school's lease (ruling 4)

/** Why a school lease on `pool` may never start now, whatever frees up: his own Claude use, or the school's daily Claude allowance. */
function schoolRefused(pool: Pool, estimate: number, c: Core, now: number): Refusal | null {
  if (pool !== 'claude') return null;
  if (interactiveActive(now)) {
    return { ok: false, reason: { reason: 'busy', detail: 'You are using Claude, so the Institute waits and the one Claude slot stays the market\'s.' } };
  }
  const allowance = c.settings.school.claudeCreditsPerDay;
  const spent = schoolClaudeSpent(localDay(now), now) + reservedSchool('claude');
  if (spent + estimate > allowance + 1e-9) {
    return {
      ok: false,
      reason: { reason: 'cap', detail: `The Institute has spent ${round(spent)} of its ${allowance} credits a day on Claude.` },
    };
  }
  return null;
}

/** Credits reserved by live school leases on `pool`, not yet charged. */
function reservedSchool(pool: Pool): number {
  let n = 0;
  for (const r of live) if (r.pool === pool && r.kind === 'school') n += r.reserved;
  return n;
}

/** Whether a school lease on `pool` may take a work slot now: a free Claude slot, or a local pool no one holds. */
function schoolSlotFree(pool: Pool, c: Core, now: number): boolean {
  if (pool === 'local') return workCount('local') === 0;
  return workCount(pool) < workMax(pool, c, now);
}

function acquireSchool(pool: Pool, estimate: number, now: number, c: Core, waitUntil: number | undefined): Promise<{ ok: true; lease: Lease } | Refusal> {
  const refused = schoolRefused(pool, estimate, c, now);
  if (refused) return Promise.resolve(refused);
  if (schoolQueues[pool].length === 0 && schoolSlotFree(pool, c, now)) {
    return Promise.resolve({ ok: true, lease: grant(newRec(pool, 'school', true, now, null, estimate), c) });
  }
  const busy: Refusal = {
    ok: false,
    reason: { reason: 'busy', detail: pool === 'local' ? 'A market run holds the local model, so the Institute waits.' : `No ${pool} slot was free for the Institute.` },
  };
  if (waitUntil === undefined || waitUntil <= now) return Promise.resolve(busy);
  return new Promise((resolve) => {
    const w: Waiter = {
      pool,
      estimate,
      waitUntil,
      now0: now,
      real0: Date.now(),
      resolve,
      timer: setTimeout(() => {
        const i = schoolQueues[pool].indexOf(w);
        if (i >= 0) schoolQueues[pool].splice(i, 1);
        resolve({ ok: false, reason: { reason: 'busy', detail: `No ${pool} slot came free for the Institute before it stopped waiting.` } });
      }, waitUntil - now),
    };
    schoolQueues[pool].push(w);
  });
}

/** Grants queued school leases in FIFO order while their pool has a slot the school may take, rechecking every cap at grant. */
function drainSchool(pool: Pool): void {
  const q = schoolQueues[pool];
  while (q.length > 0) {
    const w = q[0];
    const now = clockOf(w);
    const c = core(now);
    noteHard(c);
    if (q[0] !== w) continue;
    const paused = pool === 'local' && !c.stopped ? null : gate(pool, w.estimate, c);
    const refused = paused ? ({ ok: false, reason: paused } as Refusal) : schoolRefused(pool, w.estimate, c, now);
    if (refused) {
      q.shift();
      clearTimeout(w.timer);
      w.resolve(refused);
      continue;
    }
    if (!schoolSlotFree(pool, c, now)) return;
    q.shift();
    clearTimeout(w.timer);
    w.resolve({ ok: true, lease: grant(newRec(pool, 'school', true, now, null, w.estimate), c) });
  }
}

/** Credits the school spent on Claude in the local day `day` (YYYY-MM-DD), up to `now`: what `school.claudeCreditsPerDay` caps. */
export function schoolClaudeSpent(day: string, now: number = Date.now()): number {
  const [y, m, d] = day.split('-').map(Number);
  const from = new Date(y, m - 1, d).getTime();
  const to = Math.min(new Date(y, m - 1, d + 1).getTime() - 1, now);
  const row = openDb()
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS c FROM credits
       WHERE kind = 'school' AND at >= ? AND at <= ? AND json_extract(json, '$.model') LIKE 'claude:%'`,
    )
    .get(iso(from), iso(to)) as { c: number };
  return round(row.c);
}

/** One credits row as `creditEntries(runId)` reads it. */
export interface RunCredit {
  id: number;
  at: string;
  kind: string;
  firmId: string | null;
  model: string;
  credits: number;
  usd: number | null;
  unattended: boolean;
}

/** Every credits row charged under `runId` (a run, a voyage, a net version or a LoRA), oldest first: what a run cost (Task 8's cost label). */
export function creditEntries(runId: string): RunCredit[] {
  const rows = openDb()
    .prepare(
      `SELECT id, at, kind, firm_id AS firmId, COALESCE(json_extract(json, '$.model'), '') AS model, amount AS credits, usd,
         json_extract(json, '$.unattended') AS unattended
       FROM credits WHERE run_id = ? AND kind IN (${KIND_LIST}) ORDER BY at, id`,
    )
    .all(runId) as Array<Omit<RunCredit, 'unattended' | 'id'> & { id: number | bigint; unattended: number | null }>;
  return rows.map((r) => ({ ...r, id: Number(r.id), model: r.model || 'unknown', unattended: r.unattended === 1 }));
}

/**
 * Why a call on `model` costing `estimate` credits may not start now, or
 * null: the same gate acquire() and Lease.sub() apply, without taking a
 * lease (the reviewer pick reads it before the review takes its sub-lease).
 * `kind` 'plan' asks for a bid's plan call, which alone may go out past a
 * stale reading.
 */
export function callPaused(model: ModelRef, estimate: number, now: number = Date.now(), kind?: 'plan'): Paused | null {
  const c = core(now);
  noteHard(c);
  return gate(poolOf(model), estimate, c, kind === 'plan');
}

/**
 * Aborts a lease and every sub-lease under it (the runner's kill: the stop
 * file, him, a halt). The slot stays held until the holder releases it.
 */
export function abortLease(lease: Lease, reason: Error): void {
  const rec = recOf.get(lease);
  if (rec && !rec.controller.signal.aborted) rec.controller.abort(reason);
}

/**
 * Aborts every live lease (runs, plan, review and judge calls) and refuses
 * every queued plan call: the engine is shutting down.
 */
export function abortAllLeases(reason: Error): void {
  for (const rec of live) if (!rec.controller.signal.aborted) rec.controller.abort(reason);
  for (const pool of Object.keys(queues) as Pool[]) {
    for (const w of [...queues[pool].splice(0), ...schoolQueues[pool].splice(0)]) {
      clearTimeout(w.timer);
      w.resolve({ ok: false, reason: { reason: 'stopped', detail: reason.message } });
    }
  }
}

/** Leases live now (runs, plan calls and sub-leases), for keep-awake. */
export function liveLeaseCount(): number {
  return live.size;
}

// ---------------------------------------------------------------- the treasury

/** The treasury as the screen and the scheduler see it. Entering `hard` or `stopped` here aborts leases and fires `onHardStop`. */
/**
 * His plan's two windows as they stand now, whole: the one figure the brief,
 * Settings and the treasury show for the same moment (shared windowNowPct).
 */
export function planNow(now: number = Date.now()): { fiveHour: number | null; sevenDay: number | null } {
  const t = treasury(now);
  return { fiveHour: windowNowPct(t.fiveHour), sevenDay: windowNowPct(t.sevenDay) };
}

export function treasury(now: number = Date.now()): TreasuryState {
  const c = core(now);
  noteHard(c);
  const active = interactiveActive(now);
  // A bid's plan call: the one call that may still go out past a stale reading, so a probe that may go shows no pause.
  const paused = gate('claude', PLAN_ESTIMATE, c, true);
  const api = c.settings.anthropicApi;
  const keepAwake = keepAwakeFn ? keepAwakeFn() : { on: c.settings.keepAwake, held: false };
  return {
    tokensPerPct: c.tokensPerPct,
    calibrated: c.calibrated,
    samples: c.samples,
    fiveHour: c.fiveHour,
    sevenDay: c.sevenDay,
    night: { capPct: c.settings.nightCapPct, usedPct: c.nightUsedPct, unattended: c.unattended },
    interactiveActive: active,
    paused,
    concurrency: {
      claude: workCount('claude'),
      local: workCount('local'),
      api: workCount('api'),
      claudeMax: active ? 1 : c.settings.claudeConcurrency,
      localMax: c.settings.localConcurrency,
    },
    api: { enabled: api.enabled, spentUsdToday: spentUsd(localMidnight(now), now), dailyUsd: api.dailyUsd },
    keepAwake,
    citySpent: {
      today: round(spentCredits(localMidnight(now), now, '%')),
      week: round(spentCredits(now - SEVEN_DAYS_MS, now, '%')),
    },
    todayCapPct: c.settings.todayCapPct?.day === localDay(now) ? { day: c.settings.todayCapPct.day, pct: c.capPct } : null,
  };
}

/** Clears every lease, queue, listener and counter. For tests. */
export function resetBudget(): void {
  for (const pool of Object.keys(queues) as Pool[]) {
    for (const w of [...queues[pool].splice(0), ...schoolQueues[pool].splice(0)]) clearTimeout(w.timer);
  }
  live.clear();
  schoolClaims.clear();
  hardStopListeners.length = 0;
  lastHard = null;
  keepAwakeFn = null;
  sseCount = 0;
  sseLast = null;
  resetClaudeAuth();
}
