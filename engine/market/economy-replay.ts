/**
 * The economy replay (Stage 8, spec 2026-12-03 sections 3.4 and 3.5): every
 * award round and every payment since a day, re-run from the ledger under
 * each award rule crossed with each pay rule (shared/economy.ts), read-only.
 * tools/replay-economy.ts prints it from a snapshot; the Treasury shows it
 * (GET /api/economy) so Connor can choose. Nothing here changes a live price
 * or a live payment.
 *
 * How it reads the past:
 * - A round is a `job.awarded` entry, its bids put back to the prices their
 *   agents asked, each read as the ledger stood before it (the calibration,
 *   the record guard, the cost estimator fitted on the runs that ended
 *   before it, the failure cost), as tools/replay-awards.ts does.
 * - A job's rounds fall into episodes, each ending at a real award (one run
 *   each); rounds after the last real award make a last episode with no run.
 *   Under a rule, the first round of an episode it awards takes the episode.
 * - When the rule's winner is the agent that really did the work, the work's
 *   real outcome is kept (shipped, merged, closed, reverted, its real run
 *   cost) and paid at the rule's price by the rule's pay terms. Otherwise the
 *   work never ran: the winner's firm is charged its expected cost and paid
 *   p x price (expectedPayFlows), and the real run's charges and pay are taken
 *   out. A real award the rule does not make takes out its run and pay too.
 * - Every other movement of money (bid fees, review pay, refunds of other
 *   runs, stipends, pay for work awarded before the window) stays as it was.
 * - From Dec 5 the live market runs one of these rules itself, with the same
 *   shared functions (economy.ts; bids.ts and treasury.ts). A bid a live
 *   rule priced is read back at what its agent asked (`priced.asked`); each
 *   round keeps the rules it ran under (`job.awarded` `economy`, today's
 *   before the first `economy.rules` row), and `simulate(..., { asRecorded })`
 *   pays each real award by the pay rule it ran under, which is how the
 *   ledger's balances are checked once the rules changed. A revert's
 *   takeback carries its kind (declined or broken), from the clawback's
 *   `revertKind` or else the job's `merge.reverted`.
 */
import { MAX_ATTEMPTS, SHADE_MARGIN, START_BALANCE, calibrated as calibrate, expectedValue, type FailureCost } from '../../shared/market-rules.js';
import { localDay } from '../../shared/day.js';
import {
  AWARD_RULES,
  PAY_RULES,
  PAY_TERMS,
  atCost as atCostPrice,
  awardP,
  ev as evOf,
  expectedPayFlows,
  iqr,
  liveRules,
  markupRound,
  markupSettle,
  payFlows,
  secondPrice,
  TODAY_ECONOMY,
  type AwardRuleId,
  type BackReason,
  type EconomyRules,
  type FirmLine,
  type Flow,
  type MarkupBid,
  type Outcome,
  type PayRuleId,
  type RevertKind,
  type RuleResult,
} from '../../shared/economy.js';
import type { Agent, Bid, Job, Tier } from '../../shared/types.js';
import { openDb } from '../db.js';
import { query } from '../ledger.js';
import { cityFailureCost, decide, expectedCost, guardRecord, winBar, type Cost, type GuardRecord } from './bids.js';
import { fitEstimator, runCosts, type Estimator, type FitOptions } from './cost-estimate.js';
import { listAgents, listFirms } from './firms.js';
import { agentCalibration, reputationLog, resolvedBids } from './reputation.js';
import { replayBalances } from './treasury.js';

/** One bid of a round, as asked, with what the award reads about it as the ledger stood then. */
export interface RoundBid {
  bid: Bid;
  cost: Cost;
  guard: GuardRecord;
  appraisal: number | null;
}

export interface Round {
  id: number;
  at: string;
  jobId: string;
  tier: Tier;
  value: number;
  attempts: number;
  failure: FailureCost;
  bids: RoundBid[];
  /** Whether the award weighed appraisals (every bid has one). */
  school: boolean;
  /** The ledger's winner at the price it was paid. */
  real: { bidId: string; agentId: string; firmId: string; price: number; p: number } | null;
  /** The live rules the round ran under (today's before the first `economy.rules` row). */
  rules: EconomyRules;
}

export interface Episode {
  jobId: string;
  rounds: Round[];
  /** The agent the real award went to, null for an episode with none. */
  realAgent: string | null;
  /** The run the real award started, and what became of it; null when the episode had no real award or its run is not on record. */
  real: (Outcome & { agentId: string; runId: string; price: number }) | null;
  /** The ledger ids of the real award's pay and run-cost movements, taken out of the background. */
  realIds: { pay: number[]; cost: number[] };
  realFlows: { pay: Flow[]; cost: Flow[] };
  /** The pay rule the real award ran under (today's before the switch). */
  realPay: PayRuleId;
}

export interface History {
  since: string;
  end: string;
  rounds: Round[];
  episodes: Episode[];
  /** Every firm's balance at `since`, from the ledger. */
  start: Record<string, number>;
  /** Every real movement in the window, with its ledger id. */
  moves: Array<Flow & { id: number }>;
  /** The firms active at the end (a bankrupt firm's books no longer move). */
  firms: Array<{ id: string; name: string }>;
  /** Every change of the live rules on record (`economy.rules`), in order. */
  ruleChanges: Array<EconomyRules & { at: string }>;
}

const cents = (x: number): number => Math.round(x * 100) / 100;

/** The job's value, attempts, tier and repo as the round saw them (tools/replay-awards.ts jobAt). */
function jobAt(jobId: string, entryId: number, data: Record<string, unknown>): { value: number; attempts: number; tier: Tier; repo: string } {
  const now = openDb().prepare('SELECT json FROM jobs WHERE id = ?').get(jobId) as { json: string } | undefined;
  const cur = now ? (JSON.parse(now.json) as Job) : null;
  const row = openDb()
    .prepare("SELECT json FROM ledger WHERE job_id = ? AND id < ? AND kind IN ('job.changed', 'job.posted', 'job.proposed') ORDER BY id DESC LIMIT 1")
    .get(jobId, entryId) as { json: string } | undefined;
  const then = row ? ((JSON.parse(row.json) as { job?: Job }).job ?? null) : null;
  return {
    value: typeof data.value === 'number' ? data.value : (then?.value ?? cur?.value ?? 0),
    attempts: typeof data.attempts === 'number' ? data.attempts : (then?.attempts ?? 0),
    tier: (data.tier as Tier | undefined) ?? then?.tier ?? cur?.tier ?? 'normal',
    repo: then?.repo ?? cur?.repo ?? '',
  };
}

/** A considered bid as its agent asked it, before a live rule priced it (Dec 5), shading, a counteroffer or the city's repricing of a kept plan. */
function asAsked(b: Bid): Bid {
  const { askedPrice, countered: _c, shadeCost: _s, shadeCostSource: _ss, priced, ...rest } = b;
  void _c;
  void _s;
  void _ss;
  return { ...rest, price: priced?.asked ?? askedPrice ?? b.price };
}

/**
 * Reads the history since `since` (an ISO time) from the open database: the
 * rounds, the episodes and every movement of money. `estimator` picks the
 * cost estimator's fit (FitOptions; per level by default).
 */
export function readHistory(since: string, estimator: FitOptions = {}): History {
  const agents: Agent[] = listAgents();
  const log = reputationLog();
  const resolved = resolvedBids(log);
  const allRuns = runCosts();
  const end = (openDb().prepare('SELECT MAX(at) AS at FROM ledger').get() as { at: string | null }).at ?? since;
  const rounds: Round[] = [];
  let memo: { n: number; est: Estimator | null } | null = null;
  for (const e of query({ kind: 'job.awarded' })) {
    if (e.at < since) continue;
    const data = (e.data ?? {}) as Record<string, unknown>;
    const jobId = String(data.jobId ?? '');
    const considered = Array.isArray(data.considered) ? (data.considered as Bid[]) : [];
    const j = jobAt(jobId, e.id, data);
    const failure = cityFailureCost({ value: j.value, attempts: j.attempts }, e.at);
    const runsBefore = allRuns.filter((r) => r.endedAt < e.at);
    if (!memo || memo.n !== runsBefore.length) memo = { n: runsBefore.length, est: fitEstimator(runsBefore, estimator) };
    const est = memo.est;
    const res = resolved.filter((r) => r.seq < e.id);
    const logBefore = log.filter((x) => x.id < e.id);
    const appraisals = (data.appraisals ?? null) as Record<string, number | null> | null;
    const job = { id: jobId, value: j.value, attempts: j.attempts, tier: j.tier, repo: j.repo };
    const guards = new Map<string, GuardRecord>();
    const bids: RoundBid[] = considered.map(asAsked).map((b0) => {
      const bid = { ...b0, calibrated: calibrate(b0.confidence, agentCalibration(b0.agentId, logBefore, res, agents).overclaim) };
      if (!guards.has(bid.agentId)) guards.set(bid.agentId, guardRecord(bid.agentId, j.tier, e.at, agents));
      return { bid, cost: expectedCost(job, bid, est), guard: guards.get(bid.agentId)!, appraisal: appraisals ? (appraisals[bid.id] ?? null) : null };
    });
    const school = bids.length > 0 && bids.every((b) => b.appraisal !== null);
    const chosen = (data.chosen ?? null) as Bid | null;
    const chosenAppraisal = chosen && appraisals ? (appraisals[chosen.id] ?? null) : null;
    rounds.push({
      id: e.id,
      at: e.at,
      jobId,
      tier: j.tier,
      value: j.value,
      attempts: j.attempts,
      failure,
      bids,
      school,
      real: chosen ? { bidId: chosen.id, agentId: chosen.agentId, firmId: chosen.firmId, price: chosen.price, p: chosenAppraisal !== null ? (chosen.calibrated + chosenAppraisal) / 2 : chosen.calibrated } : null,
      rules: liveRules(data.economy) ?? TODAY_ECONOMY,
    });
  }

  // Every movement in the window, and the runs' own movements.
  const moves: History['moves'] = [];
  const byRun = new Map<string, Array<{ id: number; kind: string; at: string; delta: number; firmId: string; reason?: string; revertKind?: RevertKind }>>();
  // A revert's kind (Dec 3): the clawback names it from Dec 5; before, the job's merge.reverted does (unmarked is broken).
  const revertKinds = new Map<string, RevertKind>();
  for (const e of query({ kind: 'merge.reverted' })) {
    const d = e.data as { jobId?: string; runId?: string; kind?: string };
    const k: RevertKind = d.kind === 'declined' ? 'declined' : 'broken';
    if (d.runId) revertKinds.set(`run:${d.runId}`, k);
    if (d.jobId) revertKinds.set(`job:${d.jobId}`, k);
  }
  for (const e of query({ kind: 'credits.moved' })) {
    if (e.at < since) continue;
    const m = e.data as { kind: string; firmId: string; delta: number; runId: string | null; jobId?: string | null; reason?: string; revertKind?: RevertKind; at?: string };
    if (!m.firmId || typeof m.delta !== 'number') continue;
    const at = e.at;
    const kind = m.kind === 'run' || m.kind === 'refund' ? 'cost' : 'pay';
    moves.push({ id: e.id, at, firmId: m.firmId, delta: m.delta, kind });
    if (m.runId) {
      const list = byRun.get(m.runId) ?? [];
      const revertKind = m.reason === 'reverted' ? (m.revertKind ?? revertKinds.get(`run:${m.runId}`) ?? (m.jobId ? revertKinds.get(`job:${m.jobId}`) : undefined) ?? 'broken') : undefined;
      list.push({ id: e.id, kind: m.kind, at, delta: m.delta, firmId: m.firmId, reason: m.reason, ...(revertKind ? { revertKind } : {}) });
      byRun.set(m.runId, list);
    }
  }
  const runOfBid = new Map<string, { id: string; agentId: string; firmId: string }>();
  for (const r of openDb().prepare("SELECT id, json_extract(json, '$.bidId') AS bidId, json_extract(json, '$.agentId') AS agentId, json_extract(json, '$.firmId') AS firmId FROM runs").all() as Array<{ id: string; bidId: string | null; agentId: string; firmId: string }>) {
    if (r.bidId) runOfBid.set(r.bidId, { id: r.id, agentId: r.agentId, firmId: r.firmId });
  }

  // Episodes: each job's rounds, cut at its real awards.
  const byJob = new Map<string, Round[]>();
  for (const r of rounds) byJob.set(r.jobId, [...(byJob.get(r.jobId) ?? []), r]);
  const episodes: Episode[] = [];
  for (const [jobId, rs] of byJob) {
    let cur: Round[] = [];
    const close = (realRound: Round | null): void => {
      if (cur.length === 0) return;
      const ep: Episode = { jobId, rounds: cur, realAgent: realRound?.real?.agentId ?? null, real: null, realIds: { pay: [], cost: [] }, realFlows: { pay: [], cost: [] }, realPay: realRound?.rules.pay ?? 'today' };
      const run = realRound?.real ? runOfBid.get(realRound.real.bidId) : undefined;
      if (realRound?.real && run) {
        const mv = byRun.get(run.id) ?? [];
        const payMv = mv.filter((x) => x.kind === 'advance' || x.kind === 'pay' || x.kind === 'clawback');
        const costMv = mv.filter((x) => x.kind === 'run' || x.kind === 'refund');
        ep.realIds = { pay: payMv.map((x) => x.id), cost: costMv.map((x) => x.id) };
        ep.realFlows = {
          pay: payMv.map((x) => ({ at: x.at, firmId: x.firmId, delta: x.delta, kind: 'pay' as const })),
          cost: costMv.map((x) => ({ at: x.at, firmId: x.firmId, delta: x.delta, kind: 'cost' as const })),
        };
        ep.real = {
          runId: run.id,
          agentId: realRound.real.agentId,
          firmId: realRound.real.firmId,
          price: realRound.real.price,
          cost: cents(-costMv.reduce((s, x) => s + x.delta, 0)),
          shippedAt: payMv.find((x) => x.kind === 'advance')?.at ?? null,
          mergedAt: payMv.find((x) => x.kind === 'pay')?.at ?? null,
          backs: payMv.filter((x) => x.kind === 'clawback').map((x) => ({ reason: (x.reason ?? 'closed') as BackReason, at: x.at, ...(x.revertKind ? { kind: x.revertKind } : {}) })),
        };
      }
      episodes.push(ep);
      cur = [];
    };
    for (const r of rs) {
      cur.push(r);
      if (r.real) close(r);
    }
    close(null);
  }
  const start = replayBalances(query({ kind: ['firm.seeded', 'firm.founded', 'credits.moved'] }).filter((e) => e.at < since));
  // A firm founded within the window (Stage 7) opens at 0; its capital is among the moves.
  for (const e of query({ kind: 'firm.founded' })) {
    const id = (e.data as { firm?: { id?: string } }).firm?.id;
    if (id && e.at >= since) start[id] ??= 0;
  }
  const firms = listFirms().filter((f) => f.status === 'active').map((f) => ({ id: f.id, name: f.name }));
  for (const f of firms) start[f.id] ??= START_BALANCE;
  const ruleChanges = query({ kind: 'economy.rules' }).flatMap((e) => {
    const r = liveRules(e.data);
    return r ? [{ ...r, at: e.at }] : [];
  });
  return { since, end, rounds, episodes, start, moves, firms, ruleChanges };
}

/** What a rule chose in one round. */
export interface Pick {
  bidId: string;
  agentId: string;
  firmId: string;
  price: number;
  p: number;
  ev: number;
  cost: Cost;
  /** The done line (Stage 1): the winner's chance is more than 0.2 below an unbarred rival's whose EV is within 1.5. */
  doneLine: boolean;
}

/** The pass probability the award ranks a bid on: with the appraiser weighed in when every bid has an appraisal (shared awardP, as the live award). */
function pOf(r: Round, b: RoundBid): number {
  return awardP(b.bid.calibrated, b.appraisal, r.school);
}

function doneLine(r: Round, winnerId: string, price: (b: RoundBid) => number): boolean {
  const lastAttempt = r.attempts >= MAX_ATTEMPTS - 1;
  const rows = r.bids.map((b) => ({ b, p: pOf(r, b), ev: evOf(pOf(r, b), r.value, price(b), r.failure.credits), barred: winBar(r, b.bid, lastAttempt, b.guard) !== null }));
  const w = rows.find((x) => x.b.bid.id === winnerId);
  if (!w) return false;
  return rows.some((x) => x !== w && !x.barred && x.p - w.p > 0.2 && x.ev >= w.ev - 1.5);
}

/** Today's award (bids.ts decide) on the round's bids at `prices`, read with the round's own context. */
function decideAt(r: Round, prices: Map<string, number>): Pick | null {
  const byId = new Map(r.bids.map((b) => [b.bid.id, b]));
  const bids = r.bids.map((b) => ({ ...b.bid, price: prices.get(b.bid.id) ?? b.bid.price }));
  const d = decide(r, bids, {
    failure: r.failure,
    cost: (b) => byId.get(b.id)!.cost,
    guard: (agentId) => r.bids.find((b) => b.bid.agentId === agentId)!.guard,
    appraise: (b) => (r.school ? byId.get(b.id)!.appraisal : null),
  });
  const c = d.chosen;
  if (!c) return null;
  const w = d.weighedRanked.find((x) => x.bid.id === c.id);
  const p = w?.p ?? c.calibrated;
  return { bidId: c.id, agentId: c.agentId, firmId: c.firmId, price: c.price, p, ev: expectedValue(p, r.value, c.price, r.failure.credits), cost: byId.get(c.id)!.cost, doneLine: doneLine(r, c.id, (b) => (b.bid.id === c.id ? c.price : (prices.get(b.bid.id) ?? b.bid.price))) };
}

function secondPriceAt(r: Round, prices: Map<string, number>): Pick | null {
  const lastAttempt = r.attempts >= MAX_ATTEMPTS - 1;
  const rows = r.bids.map((b) => ({ id: b.bid.id, price: prices.get(b.bid.id) ?? b.bid.price, p: pOf(r, b), barred: winBar(r, b.bid, lastAttempt, b.guard) !== null, at: b.bid.at }));
  const w = secondPrice(rows, r.value, r.failure.credits, SHADE_MARGIN);
  if (!w) return null;
  const b = r.bids.find((x) => x.bid.id === w.id)!;
  return { bidId: w.id, agentId: b.bid.agentId, firmId: b.bid.firmId, price: w.price, p: w.p, ev: w.ev, cost: b.cost, doneLine: doneLine(r, w.id, (x) => (x.bid.id === w.id ? w.price : (prices.get(x.bid.id) ?? x.bid.price))) };
}

/** The price a bid asks at its firm's expected cost (shared atCost, as the live second price at cost). */
function atCost(b: RoundBid): number {
  return atCostPrice(b.cost.cost);
}

/** Runs one award rule over every round, in order: what it picks in each (null for no award). */
export function pickAll(h: History, rule: AwardRuleId): Map<number, Pick | null> {
  const out = new Map<number, Pick | null>();
  const markup = new Map<string, number>();
  for (const r of h.rounds) {
    const asked = new Map(r.bids.map((b) => [b.bid.id, b.bid.price]));
    let pick: Pick | null = null;
    if (rule === 'ledger') {
      const real = r.real;
      const b = real ? r.bids.find((x) => x.bid.id === real.bidId) : undefined;
      pick = real
        ? { bidId: real.bidId, agentId: real.agentId, firmId: real.firmId, price: real.price, p: real.p, ev: evOf(real.p, r.value, real.price, r.failure.credits), cost: b?.cost ?? { cost: 0, source: 'default', words: '', estimate: null }, doneLine: b ? doneLine(r, real.bidId, (x) => (x.bid.id === real.bidId ? real.price : x.bid.price)) : false }
        : null;
    } else if (rule === 'today') pick = decideAt(r, asked);
    else if (rule === 'second-price') pick = secondPriceAt(r, asked);
    else if (rule === 'second-price-at-cost') pick = secondPriceAt(r, new Map(r.bids.map((b) => [b.bid.id, atCost(b)])));
    else {
      // The markup rule (shared markupRound and markupSettle, as the live award): each agent's m starts at the markup its first ask in the window shows over its cost.
      const rows: MarkupBid[] = r.bids.map((b) => ({ id: b.bid.id, agentId: b.bid.agentId, asked: b.bid.price, cost: b.cost.cost, p: pOf(r, b) }));
      const prices = markupRound(markup, rows, rule === 'markup-covered');
      pick = decideAt(r, prices);
      markupSettle(markup, rows, prices, pick ? { agentId: pick.agentId, price: pick.price } : null);
    }
    out.set(r.id, pick);
  }
  return out;
}

/** The balance lines of every firm from `start` and the flows (held flows are not in the balance). */
function firmLines(h: History, flows: Flow[]): FirmLine[] {
  const sorted = flows.filter((f) => f.kind !== 'held').sort((a, b) => a.at.localeCompare(b.at));
  const lastDay = localDay(Date.parse(h.end));
  const out: FirmLine[] = [];
  for (const f of h.firms) {
    let bal = h.start[f.id] ?? 0;
    let low = bal;
    let below = 0;
    let lastAt = Date.parse(h.since);
    const days: FirmLine['days'] = [];
    let day = localDay(Date.parse(h.since));
    const closeDay = (upTo: string): void => {
      while (day < upTo) {
        days.push({ day, balance: cents(bal) });
        const next = new Date(`${day}T12:00:00`);
        next.setDate(next.getDate() + 1);
        day = localDay(next.getTime());
      }
    };
    for (const x of sorted) {
      if (x.firmId !== f.id) continue;
      const t = Date.parse(x.at);
      closeDay(localDay(t));
      if (bal < 0) below += t - lastAt;
      lastAt = t;
      bal += x.delta;
      low = Math.min(low, bal);
    }
    if (bal < 0) below += Date.parse(h.end) - lastAt;
    closeDay(lastDay);
    days.push({ day: lastDay, balance: cents(bal) });
    const held = flows.filter((x) => x.kind === 'held' && x.firmId === f.id).reduce((s, x) => s + x.delta, 0);
    out.push({ firmId: f.id, name: f.name, start: cents(h.start[f.id] ?? 0), days, end: cents(bal), low: cents(low), hoursBelowZero: Math.round((below / 3_600_000) * 10) / 10, held: cents(held) });
  }
  return out;
}

/**
 * One award rule crossed with one pay rule, over the history. `picks` is
 * pickAll's for the award rule. `asRecorded` pays each real award by the
 * pay rule it ran under instead (`ledger` with it is what happened, to the
 * cent, across a change of the live rules).
 */
export function simulate(h: History, award: AwardRuleId, pay: PayRuleId, picks: Map<number, Pick | null> = pickAll(h, award), opts: { asRecorded?: boolean } = {}): RuleResult {
  const removed = new Set<number>();
  for (const ep of h.episodes) for (const id of [...ep.realIds.pay, ...ep.realIds.cost]) removed.add(id);
  const flows: Flow[] = h.moves.filter((m) => !removed.has(m.id)).map(({ id: _id, ...f }) => f);
  let spend = 0;
  let value = 0;
  let counterfactual = 0;
  let jobsAwarded = 0;
  let badValue = 0;
  let belowCost = 0;
  const est = { n: 0, overP80: 0, absSum: 0 };
  const lows: Array<{ day: string; price: number }> = [];
  for (const ep of h.episodes) {
    const first = ep.rounds.find((r) => picks.get(r.id));
    if (!first) continue;
    const pick = picks.get(first.id)!;
    const terms = PAY_TERMS[opts.asRecorded ? ep.realPay : pay];
    jobsAwarded++;
    if (pick.ev <= 0 || pick.doneLine) badValue++;
    if (pick.price < pick.cost.cost - 1e-9) belowCost++;
    if (first.tier === 'low') lows.push({ day: localDay(Date.parse(first.at)), price: pick.price });
    let payFl: Flow[];
    if (!ep.real && ep.realAgent === pick.agentId) {
      // The same agent's award, its run not on record (it never started, or is under way): the ledger's own movements stand.
      payFl = [];
    } else if (ep.real && ep.real.agentId === pick.agentId) {
      payFl = payFlows(terms, pick.price, { ...ep.real, firmId: pick.firmId }, h.end);
      flows.push(...ep.realFlows.cost);
      const broken = ep.real.backs.some((b) => b.reason === 'reverted' || b.reason === 'deploy failed');
      if (ep.real.mergedAt && !broken) value += first.value;
      if (pick.cost.estimate) {
        est.n++;
        if (ep.real.cost > pick.cost.estimate.p80 + 1e-9) est.overP80++;
        est.absSum += Math.abs(pick.cost.estimate.mean - ep.real.cost);
      }
    } else {
      counterfactual++;
      payFl = expectedPayFlows(terms, pick.firmId, pick.price, pick.p, pick.cost.cost, first.at, h.end);
      flows.push({ at: first.at, firmId: pick.firmId, delta: -cents(pick.cost.cost), kind: 'cost' });
      value += pick.p * first.value;
    }
    flows.push(...payFl);
    spend += payFl.filter((f) => f.kind === 'pay').reduce((s, f) => s + f.delta, 0);
  }
  const held = flows.filter((f) => f.kind === 'held').reduce((s, f) => s + f.delta, 0);
  const withBids = h.rounds.filter((r) => r.bids.length > 0);
  const days = [...new Set(lows.map((l) => l.day))].sort();
  return {
    award,
    pay,
    spend: cents(spend),
    held: cents(held),
    value: cents(value),
    rounds: withBids.length,
    roundsAwarded: withBids.filter((r) => picks.get(r.id)).length,
    jobs: h.episodes.length,
    jobsAwarded,
    counterfactual,
    lowPrices: iqr(lows.map((l) => l.price)),
    lowByDay: days.map((day) => {
      const xs = lows.filter((l) => l.day === day).map((l) => l.price);
      const q = iqr(xs);
      return { day, n: xs.length, iqr: q?.iqr ?? null, median: q?.median ?? (xs.length === 1 ? xs[0] : null) };
    }),
    badValue,
    belowCost,
    estimate: { n: est.n, overP80: est.overP80, meanAbs: est.n ? cents(est.absSum / est.n) : 0 },
    firms: firmLines(h, flows),
  };
}

/** Every award rule crossed with every pay rule. */
export function simulateAll(h: History): RuleResult[] {
  const out: RuleResult[] = [];
  for (const a of AWARD_RULES) {
    const picks = pickAll(h, a);
    for (const p of PAY_RULES) out.push(simulate(h, a, p, picks));
  }
  return out;
}
