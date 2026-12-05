/**
 * The treasury (spec 7.2, ruling 6): the firms' books. Every movement of
 * money is a `credits` row and a `credits.moved` ledger entry, so the
 * balances can be rebuilt from either alone.
 *
 * Rows and their sign for the firm named in `firm_id` (the `amount` column
 * is always a positive number of credits; the kind gives its direction):
 * - `bid`, `run`: what the firm's model calls cost (debit). They are written
 *   at call time by bids.ts and runs.ts through budget `charge()` (or by the
 *   Anthropic API backend itself), never here: the treasury only settles
 *   them into the ledger as `credits.moved` (one entry per firm, kind and
 *   run each time it settles), so nothing is ever charged twice.
 * - `advance`: ADVANCE_SHARE of the winning bid's price, from the city, when
 *   the work passed inspection and shipped (its PR opened, or it merged by
 *   itself), once per run (credit, Dec 1). Its row names the run, the job
 *   and the inspection.
 * - `pay`: the rest of the winning bid's price (the price less any advance
 *   still held), from the city, when the job merges (credit). The advance
 *   and the pay add up to the price exactly; a merge with no advance on
 *   record pays the advance first, then the rest.
 * - `clawback`: the advance given back, from the firm to the city, when the
 *   PR closes without a merge (or the waiting job is withdrawn), or when the
 *   merge is reverted within SURVIVE_DAYS of it (debit). When the production
 *   deploy fails after a city merge (deploy-watch.ts), the advance and the
 *   pay both come back in one row. The firm may go below zero by it; the
 *   bench and bankruptcy rules apply as usual.
 * - `review-pay`: REVIEWER_SHARE of the job's value, from the city, to the
 *   reviewer's firm, once per inspection (credit). The review and judge
 *   calls themselves are `review` and `judge` rows charged to the city;
 *   an Anthropic API review row carries the reviewer's firm id but is still
 *   the city's cost and never touches the firm's books.
 * - `hire`: the hiring fee, to the city (debit).
 * - `sale`: a dark tower's price, from the buyer to the city (debit); the
 *   bankrupt seller gets nothing.
 * - `refund`: the run charges of a run the engine itself ended (it ended
 *   `crashed` or `killed` with no scar), from the city, once per run
 *   (credit, economy change C). Bid fees and the costs of a run that failed,
 *   was capped or scarred are never refunded.
 * - `correction`: a restatement of past charges under rules changed since
 *   (tools/restate-economy.ts, once), from the city (credit). Its json names
 *   the runs whose charges it gave back (`refundedRuns`), so they are never
 *   refunded again.
 * - `stipend`: STIPEND credits from the city to a benched firm (at or below
 *   BENCH_AT), once per local day (economy change D). Its json names the
 *   `day`, so a restart never pays the same day twice.
 * - `commission`: the fee a firm pays the school to sail a voyage first
 *   (Phase 4 ruling 22), to the city, once, at commissioning (debit). It is
 *   the firm's whole cost: the voyage's own model calls and local minutes
 *   are `school` rows with `firm_id NULL`, like any voyage's, and nothing
 *   is refunded. The row carries `voyageId` in its json and no `run_id`, so
 *   it is never counted among the voyage's own rows.
 * - Stage 7, firms founded from within (shared/founding.ts): `invest`, the
 *   parent's stake, to the new firm (debit); `capital`, the new firm's
 *   founding money, from its parent or the city venture fund (`fund`)
 *   (credit); `dividend`, the founded firm's share of its pay to an investor
 *   (debit); `dividend-in`, that dividend reaching an investing firm
 *   (credit); `levy`, the venture fund's share of an advance or pay
 *   (debit; its rate is FUND.levy, off until Connor says). The fund is no
 *   firm: its balance is the sum of its rows (fundBalance).
 * - Dissolution (spec 2.4, founding.ts `dissolveDue`): `wind-up`, a
 *   dissolving firm's balance paid out (debit), to an investor for its
 *   outstanding stake or to the fund (`part` `stake` or `rest`);
 *   `wind-up-in`, a stake repaid reaching an investing firm (credit). The
 *   firm ends at 0, and no money is made.
 *
 * Pay by cause (Dec 5; Connor chose `cause-floor`): a job is paid by the
 * pay rule its award ran under (economy.ts payRuleOf; today's before the
 * switch, so nothing past is redone), with the shared rules the economy
 * replay runs (shared/economy.ts advancePay, floorTopUp, takeBack):
 * - `today`: everything above.
 * - `cause-floor`: a closed or withdrawn PR, or a revert he marked declined
 *   (merge.reverted `kind`), takes back half the advance, so the firm keeps
 *   a quarter of the price; a revert of broken work or a failed deploy takes
 *   back everything paid; a merge never pays less than the run's cost (its
 *   `run` charges less any refund), the top-up riding on the `pay` row
 *   (`floor`).
 * - `scaled-clawback`: the same without the floor.
 * Takebacks are reckoned on the run's own rows (what it was paid, net of
 * earlier takebacks, and the advance it was paid), so a second decline takes
 * nothing more.
 *
 * Money is summed in integer micro-credits, so 0.1 + 0.2 is 0.3.
 */
import { BANKRUPT_REASON, darkTowers, firm, hire, idleAgents, listFirms, quarters, retireFirm, sellTower, setFirmBooks } from './firms.js';
import { bidById } from './bids.js';
import { job as storedJob, listJobs, transition } from './jobs.js';
import { kill, liveRunIds, run as storedRun } from './runs.js';
import { endTripsOf } from './trips.js';
import { ADVANCE_SHARE, benched, canHire, HIRE_FEE, isBankrupt, REVIEWER_SHARE, salePrice, START_BALANCE, STIPEND } from '../../shared/market-rules.js';
import { localDay } from '../../shared/day.js';
import type { Bid, Inspection, Job, Run } from '../../shared/types.js';
import { openDb } from '../db.js';
import { SPEND_KINDS } from './budget.js';
import { emit, subscribe, type Event } from '../events.js';
import { COMMISSION, SURVIVE_DAYS } from '../../shared/school-rules.js';
import { commissionDue, schoolHired } from '../school/hooks.js';
import { query, record, type LedgerEntry } from '../ledger.js';
import { floorTopUp, PAY_TERMS, takeBack, type RevertKind } from '../../shared/economy.js';
import { payRuleOf } from './economy.js';
import { dividendSplit, FUND, levyOn, type CapitalPart, type DissolutionPart, type Stake } from '../../shared/founding.js';
import { dissolveDue, foundDue } from './founding.js';

export type MoneyKind =
  | 'bid'
  | 'run'
  | 'advance'
  | 'pay'
  | 'clawback'
  | 'review-pay'
  | 'hire'
  | 'sale'
  | 'commission'
  | 'refund'
  | 'correction'
  | 'stipend'
  | 'invest'
  | 'capital'
  | 'dividend'
  | 'dividend-in'
  | 'levy'
  | 'wind-up'
  | 'wind-up-in';

/** The direction of each kind for the firm named on the row. */
export const FIRM_SIGN: Record<MoneyKind, 1 | -1> = { bid: -1, run: -1, advance: 1, pay: 1, clawback: -1, 'review-pay': 1, hire: -1, sale: -1, commission: -1, refund: 1, correction: 1, stipend: 1, invest: -1, capital: 1, dividend: -1, 'dividend-in': 1, levy: -1, 'wind-up': -1, 'wind-up-in': 1 };
const MONEY_KINDS = Object.keys(FIRM_SIGN) as MoneyKind[];
const COST_KINDS: MoneyKind[] = ['bid', 'run'];
/** How often the engine runs dailyTick. */
export const DAY_MS = 24 * 3600_000;
/** How often the engine runs bankruptcyTick. */
export const HOUR_MS = 3600_000;
/** A dark tower sells only to a firm left with at least this much after paying (ruling 6). */
export const SALE_MARGIN = 100;

const MICRO = 1_000_000;
const toMicro = (credits: number): number => Math.round(credits * MICRO);
const fromMicro = (micro: number): number => micro / MICRO;

/** One movement as the ledger records it. `delta` is signed for `firmId`. */
export interface CreditsMoved {
  kind: MoneyKind;
  firmId: string;
  from: string;
  to: string;
  amount: number;
  delta: number;
  rowIds: number[];
  runId: string | null;
  jobId: string | null;
  inspectionId: string | null;
  agentId: string | null;
  at: string;
  /** A commission's fee (ruling 22): `reason: 'commission'` and the voyage it paid for. A clawback: why the advance came back. */
  reason?: 'commission' | CorrectionReason | ClawbackReason;
  /** A clawback for a revert (Dec 5): the revert's kind, declined or broken (merge.reverted `kind`). */
  revertKind?: RevertKind;
  /** A clawback or pay under a pay rule other than today's (Dec 5): the rule it was reckoned by. */
  payRule?: string;
  /** A merge's pay under the cost floor (Dec 5): the top-up that brought it to the run's cost, in credits. */
  floor?: number;
  voyageId?: string;
  /** A founding's money (Stage 7): the firm it founded. */
  founded?: string;
  /** A restatement's correction: the runs whose charges it gave back. */
  refundedRuns?: string[];
  /** A restatement's correction that started the firm's 72 hours below zero again from its own time. */
  restartClock?: boolean;
}

/**
 * Why an advance was taken back: the PR closed unmerged, the waiting job was
 * withdrawn, the merge was reverted, or the production deploy failed after
 * the merge (Dec 1), which takes back the pay too.
 */
export type ClawbackReason = 'closed' | 'withdrawn' | 'reverted' | 'deploy failed';

/**
 * Why the city booked a correction: the restatement of Nov 19, or the
 * repair of runs failed by a reviewer that had no tools (Dec 1,
 * tools/repair-toolless-reviews.ts), or of runs only a local reviewer
 * refused before such a refusal went to a Claude second opinion (Dec 2,
 * tools/repair-local-refusals.ts).
 */
export type CorrectionReason = 'restatement' | 'toolless-review' | 'local-refusal';

/** What a correction carries on its row and its `credits.moved`. */
export interface RestatementNote {
  reason: CorrectionReason;
  refundedRuns: string[];
  restartClock: boolean;
  window: { from: string; to: string };
  parts: { bids: number; refunds: number };
}

let clock: () => number = () => Date.now();
/** The highest credits row id already settled into the ledger. */
let cursor = 0;
/** Whether `cursor` has been read from the ledger in this process (installTreasury, or the first settle of a tool that never installs it). */
let primed = false;

const iso = (ms: number) => new Date(ms).toISOString();
const msOf = (t: number | Date | string) => (typeof t === 'number' ? t : typeof t === 'string' ? Date.parse(t) : t.getTime());

let depth = 0;
let pending: Array<[string, object]> = [];

/** Emits now, or once the outermost atomic block has written everything. */
function later(type: string, data: object): void {
  if (depth > 0) pending.push([type, data]);
  else emit(type, data);
}

/**
 * Runs `fn` so its rows and ledger entries land together or not at all (a
 * savepoint, so it also nests inside a caller's transaction). Events wait
 * until the outermost block has written; a failure drops them and puts the
 * settle cursor back.
 */
function atomically<T>(fn: () => T): T {
  const db = openDb();
  const savedCursor = cursor;
  db.exec('SAVEPOINT treasury');
  depth++;
  try {
    const out = fn();
    db.exec('RELEASE treasury');
    depth--;
    if (depth === 0) {
      const ready = pending;
      pending = [];
      for (const [type, data] of ready) emit(type, data);
    }
    return out;
  } catch (err) {
    depth--;
    try {
      db.exec('ROLLBACK TO treasury');
      db.exec('RELEASE treasury');
    } catch {
      // the savepoint is already gone
    }
    cursor = savedCursor;
    if (depth === 0) pending = [];
    throw err;
  }
}

/** The highest credits row any `credits.moved` entry names, read through the ledger's kind index. */
function settledThrough(): number {
  const row = openDb()
    .prepare("SELECT MAX(CAST(r.value AS INTEGER)) AS max FROM ledger, json_each(ledger.json, '$.rowIds') AS r WHERE ledger.kind = 'credits.moved' AND r.type = 'integer'")
    .get() as { max: number | bigint | null } | undefined;
  return Number(row?.max ?? 0);
}

function move(m: CreditsMoved): void {
  record('credits.moved', m);
  later('credits.moved', m);
}

/**
 * Records every cost row (`bid`, `run`) written since the last settle as a
 * `credits.moved`, one per firm, kind and run, then brings the stored books
 * up to date. Bids that sat out were charged too, so they settle here as well.
 */
export function settle(now: number = clock()): void {
  // A process that never installed the treasury (a one-time tool) must not settle the ledger's rows a second time.
  if (!primed) {
    cursor = Math.max(cursor, settledThrough());
    primed = true;
  }
  atomically(() => {
    const rows = openDb()
      .prepare('SELECT id, firm_id, run_id, kind, amount FROM credits WHERE id > ? ORDER BY id')
      .all(cursor) as Array<{ id: number | bigint; firm_id: string | null; run_id: string | null; kind: string; amount: number }>;
    const groups = new Map<string, { kind: MoneyKind; firmId: string; runId: string | null; micro: number; rowIds: number[] }>();
    let through = cursor;
    for (const r of rows) {
      const id = Number(r.id);
      if (id > through) through = id;
      if (!r.firm_id || !COST_KINDS.includes(r.kind as MoneyKind)) continue;
      const key = `${r.kind}\u0000${r.firm_id}\u0000${r.run_id ?? ''}`;
      const g = groups.get(key) ?? { kind: r.kind as MoneyKind, firmId: r.firm_id, runId: r.run_id, micro: 0, rowIds: [] };
      g.micro += toMicro(r.amount);
      g.rowIds.push(id);
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      move({
        kind: g.kind,
        firmId: g.firmId,
        from: g.firmId,
        to: 'spent',
        amount: fromMicro(g.micro),
        delta: -fromMicro(g.micro),
        rowIds: g.rowIds,
        runId: g.runId,
        jobId: null,
        inspectionId: null,
        agentId: null,
        at: iso(now),
      });
    }
    // Only once every movement is recorded does the cursor pass those rows.
    cursor = through;
    updateBooks(now);
  });
}

/**
 * Writes each firm's balance and, while it is below zero, since when (ruling
 * 6: 72 hours continuously). An active firm at or below BENCH_AT is benched
 * and its clock paused (economy change D): `firm.benched` records when.
 * Off the bench, `firm.unbenched` records its clock moved on by the time
 * benched, so it resumes where it stopped (cleared, if it is above zero).
 */
function updateBooks(now: number): void {
  const b = balances();
  for (const f of listFirms()) {
    const bal = b[f.id] ?? START_BALANCE;
    let negativeSince = bal < 0 ? (f.negativeSince ?? iso(now)) : null;
    let benchedSince = f.benchedSince ?? null;
    const at = iso(now);
    if (benched({ balance: bal, status: f.status })) {
      if (!benchedSince) {
        benchedSince = at;
        record('firm.benched', { firmId: f.id, at, balance: bal, negativeSince });
        later('firm.benched', { firmId: f.id, at });
      }
    } else if (benchedSince) {
      if (negativeSince) negativeSince = iso(Date.parse(negativeSince) + Math.max(0, now - Date.parse(benchedSince)));
      benchedSince = null;
      record('firm.unbenched', { firmId: f.id, at, balance: bal, negativeSince });
      later('firm.unbenched', { firmId: f.id, at });
    }
    setFirmBooks(f.id, bal, negativeSince, benchedSince);
  }
}

/** Writes a money row the treasury itself moves (pay, review-pay, hire, sale) and its ledger entry. */
function transfer(
  o: {
    kind: Exclude<MoneyKind, 'bid' | 'run'>;
    firmId: string;
    micro: number;
    runId?: string | null;
    jobId?: string | null;
    inspectionId?: string | null;
    agentId?: string | null;
    extra?: object;
    note?: { reason: 'commission'; voyageId: string } | RestatementNote | { reason: ClawbackReason; revertKind?: RevertKind; payRule?: string } | { payRule: string; floor?: number } | { founded: string } | { dissolved: string; part: 'stake' | 'rest' };
    /** Who is on the other side, when it is not the city: `fund`, or a firm id (Stage 7). */
    counterparty?: string;
  },
  now: number,
): CreditsMoved | null {
  if (!(o.micro > 0)) return null;
  return atomically(() => {
    // Settle first, so the cursor never passes a cost row that was not yet in the ledger.
    settle(now);
    const credits = fromMicro(o.micro);
    const inbound = FIRM_SIGN[o.kind] > 0;
    const other = o.counterparty ?? 'city';
    const from = inbound ? other : o.firmId;
    const to = inbound ? o.firmId : other;
    const result = openDb()
      .prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        iso(now),
        o.firmId,
        o.runId ?? null,
        o.kind,
        credits,
        null,
        JSON.stringify({ kind: o.kind, from, to, credits, jobId: o.jobId ?? null, inspectionId: o.inspectionId ?? null, agentId: o.agentId ?? null, ...(o.extra ?? {}), ...(o.note ?? {}) }),
      );
    const id = Number(result.lastInsertRowid);
    const m: CreditsMoved = {
      kind: o.kind,
      firmId: o.firmId,
      from,
      to,
      amount: credits,
      delta: inbound ? credits : -credits,
      rowIds: [id],
      runId: o.runId ?? null,
      jobId: o.jobId ?? null,
      inspectionId: o.inspectionId ?? null,
      agentId: o.agentId ?? null,
      at: iso(now),
      ...(o.note ?? {}),
    };
    move(m);
    cursor = Math.max(cursor, id);
    updateBooks(now);
    return m;
  });
}

function hasRow(kind: MoneyKind, key: 'jobId' | 'inspectionId', value: string): boolean {
  return Boolean(openDb().prepare(`SELECT 1 FROM credits WHERE kind = ? AND json_extract(json, '$.${key}') = ? LIMIT 1`).get(kind, value));
}

/** The bid holding a job: its `awardedBid`, else the last award the ledger shows. */
export function winningBid(j: Job): Bid | null {
  if (j.awardedBid) {
    const b = bidById(j.awardedBid);
    if (b) return b;
  }
  let chosen: Bid | null = null;
  for (const e of query({ kind: 'job.awarded', jobId: j.id })) {
    const d = e.data as { chosen?: Bid | null };
    if (d.chosen) chosen = d.chosen;
  }
  return chosen;
}

/** The advance on a price, in micro-credits: ADVANCE_SHARE of it, rounded down, so the rest is never short. */
export function advanceMicro(price: number): number {
  return Math.floor(toMicro(price) * ADVANCE_SHARE);
}

/**
 * What a job's advances still hold (paid less taken back), in micro-credits, and the firm, run, inspection and agent of
 * its last advance. With `withPay`, its pay counts too: what a failed deploy takes back (the advance and the pay).
 */
function heldAdvance(jobId: string, o: { withPay?: boolean } = {}): { micro: number; firmId: string | null; runId: string | null; inspectionId: string | null; agentId: string | null } {
  const kinds = o.withPay ? "('advance', 'pay', 'clawback')" : "('advance', 'clawback')";
  const rows = openDb()
    .prepare(`SELECT firm_id, run_id, kind, amount, json FROM credits WHERE kind IN ${kinds} AND json_extract(json, '$.jobId') = ? ORDER BY id`)
    .all(jobId) as Array<{ firm_id: string | null; run_id: string | null; kind: string; amount: number; json: string }>;
  const out = { micro: 0, firmId: null as string | null, runId: null as string | null, inspectionId: null as string | null, agentId: null as string | null };
  for (const r of rows) {
    out.micro += FIRM_SIGN[r.kind as MoneyKind] * toMicro(r.amount);
    if (r.kind === 'pay' && !out.firmId) {
      // A job paid with no advance on record (an old merge) is still taken back from the firm that was paid.
      const d = JSON.parse(r.json) as { agentId?: string | null };
      out.firmId = r.firm_id;
      out.runId = r.run_id;
      out.agentId = d.agentId ?? null;
    }
    if (r.kind !== 'advance') continue;
    const d = JSON.parse(r.json) as { inspectionId?: string | null; agentId?: string | null };
    out.firmId = r.firm_id;
    out.runId = r.run_id;
    out.inspectionId = d.inspectionId ?? null;
    out.agentId = d.agentId ?? null;
  }
  return out;
}

/** Whether a job's run has had its advance (per run; for a job with no run on record, per job). */
export function advanced(j: Job): boolean {
  return Boolean(
    openDb()
      .prepare("SELECT 1 FROM credits WHERE kind = 'advance' AND json_extract(json, '$.jobId') = ? AND COALESCE(run_id, '') = ? LIMIT 1")
      .get(j.id, j.runId ?? ''),
  );
}

/** The latest inspection of a run, from `inspection.done`, when it passed; null otherwise. */
export function passedInspection(runId: string): Inspection | null {
  const [e] = query({ kind: 'inspection.done', runId, last: true });
  const i = (e?.data as { inspection?: Inspection } | undefined)?.inspection;
  return i && i.runId === runId && i.passed && !i.inconclusive ? i : null;
}

/**
 * The advance (Dec 1): when a job's work passed inspection and shipped (its
 * PR opened, or it merged by itself), the winning firm is paid
 * ADVANCE_SHARE of its price by the city at once, so it does not carry its
 * run costs alone while the PR waits on him. Once per run; nothing to a
 * bankrupt firm, nothing on a job already paid at merge, nothing for a PR
 * merged with someone else's changes.
 */
export function payAdvance(j: Job, now: number = clock()): CreditsMoved | null {
  if (advanced(j) || hasRow('pay', 'jobId', j.id)) return null;
  if (j.runId && storedRun(j.runId)?.mergedWithChanges) return null;
  const bid = winningBid(j);
  if (!bid) return null;
  // A bankrupt or dissolved firm is paid nothing more.
  if (firm(bid.firmId)?.status !== 'active') return null;
  const insp = j.runId ? passedInspection(j.runId) : null;
  return atomically(() => {
    const m = transfer(
      { kind: 'advance', firmId: bid.firmId, micro: advanceMicro(bid.price), jobId: j.id, runId: j.runId, inspectionId: insp?.id ?? null, agentId: bid.agentId, extra: { bidId: bid.id, price: bid.price } },
      now,
    );
    afterPaid(m, now);
    return m;
  });
}

/**
 * Takes back what a job's advance still holds, from the firm to the city,
 * as one `clawback` row and its `credits.moved` naming why; for a failed
 * deploy, the advance and the pay both. The firm may go below zero by it.
 * Nothing when nothing is held (never paid, or already taken back).
 */
export function clawBack(jobId: string, reason: ClawbackReason, now: number = clock(), revertKind?: RevertKind): CreditsMoved | null {
  const run = runBooks(jobId);
  const rule = run ? payRuleOf(jobId, run.bidId) : 'today';
  const kindNote = reason === 'reverted' ? { revertKind: revertKind ?? ('broken' as const) } : {};
  if (rule !== 'today' && run) {
    // By cause (Dec 5): the shared rule on the run's own rows, what it was paid and the advance it was paid.
    const back = toMicro(takeBack(PAY_TERMS[rule], { reason, kind: revertKind }, fromMicro(run.paid), fromMicro(run.advance)));
    if (back <= 0 || !run.firmId) return null;
    return transfer({ kind: 'clawback', firmId: run.firmId, micro: Math.min(back, run.paid), jobId, runId: run.runId, inspectionId: run.inspectionId, agentId: run.agentId, note: { reason, ...kindNote, payRule: rule } }, now);
  }
  // Today's: a failed deploy takes back what the job paid in all, the advance and the pay; every other reason the advance alone.
  const held = heldAdvance(jobId, { withPay: reason === 'deploy failed' });
  if (held.micro <= 0 || !held.firmId) return null;
  return transfer({ kind: 'clawback', firmId: held.firmId, micro: held.micro, jobId, runId: held.runId, inspectionId: held.inspectionId, agentId: held.agentId, note: { reason, ...kindNote } }, now);
}

/**
 * The books of a job's last paid run (the run of its last advance, or of its
 * pay when it had none): the firm, the winning bid, what the run was paid
 * net of takebacks and the advance it was paid, in micro-credits. Null when
 * the job was never paid.
 */
function runBooks(jobId: string): { runId: string | null; firmId: string | null; bidId: string | null; inspectionId: string | null; agentId: string | null; paid: number; advance: number } | null {
  const rows = openDb()
    .prepare("SELECT firm_id, run_id, kind, amount, json FROM credits WHERE kind IN ('advance', 'pay', 'clawback') AND json_extract(json, '$.jobId') = ? ORDER BY id")
    .all(jobId) as Array<{ firm_id: string | null; run_id: string | null; kind: string; amount: number; json: string }>;
  const last = [...rows].reverse().find((r) => r.kind === 'advance' || r.kind === 'pay');
  if (!last) return null;
  const runId = last.run_id;
  const d = JSON.parse(last.json) as { bidId?: string | null; inspectionId?: string | null; agentId?: string | null };
  let paid = 0;
  let advance = 0;
  let inspectionId: string | null = d.inspectionId ?? null;
  for (const r of rows) {
    if ((r.run_id ?? null) !== (runId ?? null)) continue;
    paid += FIRM_SIGN[r.kind as MoneyKind] * toMicro(r.amount);
    if (r.kind === 'advance') {
      advance += toMicro(r.amount);
      inspectionId = (JSON.parse(r.json) as { inspectionId?: string | null }).inspectionId ?? inspectionId;
    }
  }
  return { runId, firmId: last.firm_id, bidId: d.bidId ?? null, inspectionId, agentId: d.agentId ?? null, paid, advance };
}

/** What a run cost its firm: its `run` charges less any refund, in micro-credits (the cost floor's measure, as the economy replay's). */
function runCostMicro(runId: string | null | undefined): number {
  if (!runId) return 0;
  const rows = openDb().prepare("SELECT kind, amount FROM credits WHERE run_id = ? AND kind IN ('run', 'refund')").all(runId) as Array<{ kind: string; amount: number }>;
  return rows.reduce((s, r) => s + (r.kind === 'run' ? 1 : -1) * toMicro(r.amount), 0);
}

/** When the city paid a job's merge: its `pay` row's time, or null. */
function paidAt(jobId: string): number | null {
  const row = openDb().prepare("SELECT at FROM credits WHERE kind = 'pay' AND json_extract(json, '$.jobId') = ? ORDER BY id LIMIT 1").get(jobId) as { at: string } | undefined;
  return row ? Date.parse(row.at) : null;
}

/** A merge reverted within SURVIVE_DAYS of its payment (the window the durability net counts) gives its advance back. */
function clawBackReverted(d: Record<string, unknown>, now: number): void {
  const jobId = typeof d.jobId === 'string' ? d.jobId : null;
  if (!jobId) return;
  const at = typeof d.at === 'string' && Number.isFinite(Date.parse(d.at)) ? Date.parse(d.at) : now;
  const merged = paidAt(jobId);
  if (merged === null || at - merged > SURVIVE_DAYS * DAY_MS) return;
  // Dec 3: a revert he marked declined says he did not want it; any other is broken work. Pay by cause reads which.
  clawBack(jobId, 'reverted', now, d.kind === 'declined' ? 'declined' : 'broken');
}

/**
 * On merge the winning firm is paid the rest of its price by the city, once
 * per job: the advance first when it was never paid (push mode, a school
 * merge), then the price less the advance it holds, so the two add up to
 * the price. A PR merged with someone else's changes never reaches `merged`.
 */
function payMerge(j: Job, now: number): void {
  if (hasRow('pay', 'jobId', j.id)) return;
  if (j.runId && storedRun(j.runId)?.mergedWithChanges) return;
  const bid = winningBid(j);
  if (!bid) {
    console.warn(`palimpsest: ${j.id} merged with no winning bid on record; nothing paid`);
    return;
  }
  const winner = firm(bid.firmId);
  if (winner && winner.status !== 'active') {
    // The work merged and its floors stand, but the firm is gone: nobody is paid the rest.
    if (alreadyNoted(j.id)) return;
    const unpaid = fromMicro(toMicro(bid.price) - Math.max(0, heldAdvance(j.id).micro));
    const note =
      winner.status === 'dissolved'
        ? `merged after ${winner.name} dissolved itself: nobody was paid ${unpaid} credits`
        : `merged after ${winner.name} went bankrupt: nobody was paid ${unpaid} credits (the firm is dissolved)`;
    const data = { runId: j.runId, jobId: j.id, repo: j.repo, firmId: winner.id, note, unpaid, at: iso(now) };
    record('run.note', data);
    later('run.note', data);
    return;
  }
  atomically(() => {
    payAdvance(j, now);
    // The price less the advance it holds; under a rule with the cost floor (Dec 5), topped up to the run's cost.
    const rule = payRuleOf(j.id, bid.id);
    const top = rule === 'today' ? 0 : toMicro(floorTopUp(PAY_TERMS[rule], bid.price, fromMicro(runCostMicro(j.runId))));
    const rest = toMicro(bid.price) - Math.max(0, heldAdvance(j.id).micro) + top;
    const note = rule === 'today' ? undefined : { payRule: rule, ...(top > 0 ? { floor: fromMicro(top) } : {}) };
    afterPaid(transfer({ kind: 'pay', firmId: bid.firmId, micro: rest, jobId: j.id, runId: j.runId, agentId: bid.agentId, extra: { bidId: bid.id, price: bid.price }, note }, now), now);
  });
}

function alreadyNoted(jobId: string): boolean {
  return query({ kind: 'run.note', jobId }).some((e) => (e.data as { unpaid?: unknown }).unpaid !== undefined);
}

/** The reviewer's firm is paid REVIEWER_SHARE of the job's value by the city, once per inspection; nobody is paid when no reviewer read it. */
function payReviewer(insp: Inspection, now: number): void {
  if (!insp?.id || !insp.reviewerFirmId || !insp.reviewerAgentId) return;
  if (hasRow('review-pay', 'inspectionId', insp.id)) return;
  const value = storedJob(insp.jobId)?.value;
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  const micro = Math.round(value * REVIEWER_SHARE * MICRO);
  transfer({ kind: 'review-pay', firmId: insp.reviewerFirmId, micro, jobId: insp.jobId, runId: insp.runId, inspectionId: insp.id, agentId: insp.reviewerAgentId }, now);
}

/** A run the engine ended, not the firm: it ended crashed or killed and laid no scar. */
export function engineFault(r: Pick<Run, 'outcome' | 'scar'> | null | undefined): boolean {
  return !!r && (r.outcome === 'crashed' || r.outcome === 'killed') && !r.scar;
}

/** Whether a run's charges have been given back: by a refund row, or by a restatement's correction that names it. */
export function refunded(runId: string): boolean {
  return Boolean(
    openDb()
      .prepare(
        `SELECT 1 FROM credits WHERE (kind = 'refund' AND run_id = ?)
           OR (kind = 'correction' AND EXISTS (SELECT 1 FROM json_each(credits.json, '$.refundedRuns') AS r WHERE r.value = ?)) LIMIT 1`,
      )
      .get(runId, runId),
  );
}

/**
 * Gives a run's charges back to its firm when the engine ended it (economy
 * change C): every `run` row of the run, from the city, as one `refund` row
 * and its `credits.moved`. Once per run; nothing for any other ending.
 */
export function refundEngineFault(runId: string, now: number = clock()): CreditsMoved | null {
  const r = storedRun(runId);
  if (!r || !engineFault(r) || refunded(runId)) return null;
  const row = openDb()
    .prepare("SELECT COALESCE(SUM(CAST(ROUND(amount * 1000000) AS INTEGER)), 0) AS micro FROM credits WHERE run_id = ? AND firm_id = ? AND kind = 'run'")
    .get(runId, r.firmId) as { micro: number | bigint };
  return transfer({ kind: 'refund', firmId: r.firmId, micro: Number(row.micro), runId, jobId: r.jobId, agentId: r.agentId, extra: { outcome: r.outcome } }, now);
}

/**
 * A restatement's correction (tools/restate-economy.ts): `credits` move from
 * the city to the firm as one `correction` row and its `credits.moved`.
 * With `restartClock` and the firm still below zero after it, its 72 hours
 * start again from `now`. Null when there is nothing to move.
 */
export function bookCorrection(firmId: string, credits: number, note: RestatementNote, now: number = clock(), about: { jobId?: string; agentId?: string } = {}): CreditsMoved | null {
  return atomically(() => {
    const m = transfer({ kind: 'correction', firmId, micro: toMicro(credits), note, jobId: about.jobId ?? null, agentId: about.agentId ?? null }, now);
    if (note.restartClock) restartNegativeClock(firmId, now);
    return m;
  });
}

/** Starts a firm's 72 hours below zero again from `now`, while it is below zero; a benched firm's pause starts again with it. */
export function restartNegativeClock(firmId: string, now: number = clock()): void {
  const bal = balances()[firmId];
  if (typeof bal === 'number' && bal < 0) setFirmBooks(firmId, bal, iso(now), firm(firmId)?.benchedSince ? iso(now) : null);
}

/** Whether a firm has had its stipend for a local day. */
function stipendPaid(firmId: string, day: string): boolean {
  return Boolean(openDb().prepare("SELECT 1 FROM credits WHERE kind = 'stipend' AND firm_id = ? AND json_extract(json, '$.day') = ? LIMIT 1").get(firmId, day));
}

/**
 * Pays every benched firm its STIPEND for the local day of `now`, once
 * (economy change D): a `stipend` row naming the day and its `credits.moved`.
 * The hourly tick calls it, so a restart or a later tick that day pays nothing more.
 */
export function payStipends(now: number = clock()): void {
  const day = localDay(now);
  for (const f of listFirms()) {
    if (!benched(f) || stipendPaid(f.id, day)) continue;
    transfer({ kind: 'stipend', firmId: f.id, micro: toMicro(STIPEND), extra: { day } }, now);
  }
}

/** How far back the start of the treasury looks for engine-ended runs it did not hear end (an engine restart fails its live runs before it listens). */
const REFUND_SWEEP_MS = 24 * 3600_000;

/** Refunds every engine-ended run of the last day not yet refunded; older ones are the restatement's (tools/restate-economy.ts). */
function sweepRefunds(now: number): void {
  const since = iso(now - REFUND_SWEEP_MS);
  const rows = openDb()
    .prepare("SELECT id FROM runs WHERE json_extract(json, '$.outcome') IN ('crashed', 'killed') AND json_extract(json, '$.endedAt') >= ?")
    .all(since) as Array<{ id: string }>;
  for (const { id } of rows) refundEngineFault(id, now);
}

function onEvent(e: Event): void {
  const now = clock();
  const d = e.data as Record<string, unknown>;
  switch (e.type) {
    case 'bid.placed':
    case 'bid.satOut':
      // The cost rows are already written: settle them into the ledger, never charge again.
      settle(now);
      return;
    case 'run.ended':
      settle(now);
      if (typeof d.runId === 'string') refundEngineFault(d.runId, now);
      return;
    case 'job.changed': {
      const j = d.job as Job | undefined;
      if (j?.status === 'waiting') payAdvance(j, now);
      else if (j?.status === 'merged') payMerge(j, now);
      else if (j && (j.status === 'closed' || j.status === 'withdrawn')) clawBack(j.id, j.status, now);
      return;
    }
    case 'merge.reverted':
      clawBackReverted(d, now);
      return;
    case 'inspection.done':
      payReviewer(d.inspection as Inspection, now);
      return;
    default:
  }
}

/**
 * Subscribes the treasury to the event bus and returns the unsubscribe.
 * `now` is the clock its rows and books are stamped with (tests inject it).
 */
export function installTreasury(o: { now?: () => number; levy?: number } = {}): () => void {
  clock = o.now ?? (() => Date.now());
  levyShare = o.levy ?? FUND.levy;
  cursor = settledThrough();
  primed = true;
  try {
    sweepRefunds(clock());
  } catch (err) {
    console.error(`palimpsest: the treasury could not refund the runs the engine ended: ${err instanceof Error ? err.message : String(err)}`);
  }
  const off = subscribe((e) => {
    try {
      onEvent(e);
    } catch (err) {
      console.error(`palimpsest: the treasury could not book ${e.type}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return off;
}

/** The SQL sign of each money kind for the firm on the row, as FIRM_SIGN has it. */
const SIGN_SQL = `CASE c.kind ${MONEY_KINDS.map((k) => `WHEN '${k}' THEN ${FIRM_SIGN[k]}`).join(' ')} ELSE 0 END`;
const KIND_SQL = MONEY_KINDS.map((k) => `'${k}'`).join(', ');

/** Every firm's opening, from its first `firm.seeded` entry (or `firm.founded`, which opens at 0 before its capital), read in one pass through the ledger's kind index. */
function openings(): Map<string, number> {
  const rows = openDb()
    .prepare("SELECT json_extract(json, '$.firm.id') AS firm, json_extract(json, '$.firm.balance') AS balance FROM ledger WHERE kind IN ('firm.seeded', 'firm.founded') ORDER BY id")
    .all() as Array<{ firm: string | null; balance: number | null }>;
  const out = new Map<string, number>();
  for (const r of rows) if (r.firm && typeof r.balance === 'number' && !out.has(r.firm)) out.set(r.firm, r.balance);
  return out;
}

/**
 * Every firm's balance, rebuilt from the credits rows and each firm's seeded
 * balance (the start balance for a firm with no seed on record), as replay
 * does: one signed sum per firm in integer micro-credits, so it stays exact.
 */
export function balances(): Record<string, number> {
  const seeded = openings();
  const rows = openDb()
    .prepare(
      `SELECT f.id AS firm, COALESCE(SUM(${SIGN_SQL} * CAST(ROUND(c.amount * 1000000) AS INTEGER)), 0) AS micro
       FROM firms f LEFT JOIN credits c ON c.firm_id = f.id AND c.kind IN (${KIND_SQL})
       GROUP BY f.id`,
    )
    .all() as Array<{ firm: string; micro: number | bigint }>;
  const out: Record<string, number> = {};
  for (const r of rows) out[r.firm] = fromMicro(toMicro(seeded.get(r.firm) ?? START_BALANCE) + Number(r.micro));
  return out;
}

/**
 * Since when a firm has been below zero by its rows (charges not yet
 * settled included): the time of the row that took it below zero this
 * time, or null when it stands at or above zero. Stable across reads.
 */
export function negativeSinceOf(firmId: string): string | null {
  const opening = openings().get(firmId) ?? START_BALANCE;
  const rows = openDb()
    .prepare(`SELECT c.at AS at, ${SIGN_SQL} * CAST(ROUND(c.amount * 1000000) AS INTEGER) AS micro FROM credits c WHERE c.firm_id = ? AND c.kind IN (${KIND_SQL}) ORDER BY c.id`)
    .all(firmId) as Array<{ at: string; micro: number | bigint }>;
  let micro = toMicro(opening);
  let since: string | null = null;
  for (const r of rows) {
    const was = micro;
    micro += Number(r.micro);
    if (micro < 0 && was >= 0) since = r.at;
    else if (micro >= 0) since = null;
  }
  return micro < 0 ? since : null;
}

/** Every firm's balance, rebuilt from the ledger alone: each firm's seeded balance plus its `credits.moved` deltas. */
export function replayBalances(log: LedgerEntry[]): Record<string, number> {
  const micro: Record<string, number> = {};
  for (const e of log) {
    if (e.kind === 'firm.seeded' || e.kind === 'firm.founded') {
      const f = (e.data as { firm?: { id?: string; balance?: number } }).firm;
      if (f?.id) micro[f.id] = toMicro(typeof f.balance === 'number' ? f.balance : START_BALANCE);
    } else if (e.kind === 'credits.moved') {
      const m = e.data as CreditsMoved;
      if (!m.firmId) continue;
      micro[m.firmId] = (micro[m.firmId] ?? toMicro(START_BALANCE)) + toMicro(m.delta);
    }
  }
  return Object.fromEntries(Object.entries(micro).map(([k, v]) => [k, fromMicro(v)]));
}

/** Ends every live trip of a firm's people (its agents just retired); the events wait for the atomic block. */
function endTrips(firmId: string, now: number): void {
  endTripsOf({ firmId }, BANKRUPT_REASON, now, later);
}

/** Firms with a run in a live stage right now. */
export function liveFirmIds(): Set<string> {
  const out = new Set<string>();
  for (const id of liveRunIds()) {
    const r = storedRun(id);
    if (r) out.add(r.firmId);
  }
  return out;
}

/**
 * Declares a firm bankrupt: its agents retire and their towers go dark,
 * its people's trips end, its live runs are killed (they end `killed`, so
 * their jobs return to the board without spending an attempt) and its
 * awarded jobs that had not started go back on the board. A waiting PR is
 * left open: if he merges it, the floors still go up but nobody is paid.
 */
function declareBankrupt(firmId: string, now: number): void {
  atomically(() => {
    retireFirm(firmId, new Date(now));
    endTrips(firmId, now);
    for (const j of listJobs({ status: 'awarded' })) {
      const b = j.awardedBid ? bidById(j.awardedBid) : null;
      if (b?.firmId !== firmId) continue;
      if (j.runId && liveRunIds().includes(j.runId)) continue;
      transition(j, 'open', { awardedBid: null, bidsCloseAt: null });
    }
    later('firm.bankrupt', { firmId, at: iso(now) });
  });
  const reason = `${firm(firmId)?.name ?? firmId} went bankrupt.`;
  for (const id of liveRunIds()) if (storedRun(id)?.firmId === firmId) kill(id, reason);
}

/**
 * The hourly pass: settles the cost rows, pays the day's stipends to the
 * benched, and declares bankrupt every active firm that has been below zero
 * for 72 hours without a break (ruling 6), time on the bench not counted.
 */
export function bankruptcyTick(now: number | Date = clock()): void {
  const t = msOf(now);
  settle(t);
  payStipends(t);
  for (const f of listFirms()) {
    if (f.status !== 'active' || benched(f) || !isBankrupt(f.negativeSince, t, f.benchedSince ?? null)) continue;
    declareBankrupt(f.id, t);
  }
}

/**
 * The once-a-day pass (ruling 6): settles the cost rows, sells every dark
 * tower of a firm that went bankrupt on an earlier tick and has no run left
 * live to the richest active firm holding its price plus SALE_MARGIN
 * (re-clad in the buyer's root on its plot), then lets each active firm
 * that canHire() hire one specialist for HIRE_FEE, then asks the school's
 * roster for the day's commission (none with nothing installed).
 */
export function dailyTick(now: number | Date = clock(), opts: { sales?: boolean } = {}): void {
  const t = msOf(now);
  settle(t);
  if (opts.sales !== false) sellDarkTowers(t);
  hireSpecialists(t);
  // Phase 4 ruling 22: where the school's roster is installed and the router trusted, one firm may commission a voyage.
  commissionDue(t);
  // Spec 2.4: a firm dormant 30 days with a positive balance dissolves, before any founding (it frees a place).
  try {
    dissolveDue(t);
  } catch (err) {
    console.error(`palimpsest: the dissolution check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Stage 7: at most one firm founded a week, by spin-off or charter, when the rules truly hold.
  try {
    foundDue(t);
  } catch (err) {
    console.error(`palimpsest: the founding check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The daily tick's sales (ruling 6): every dark tower of a firm that went
 * bankrupt before `now` and has no run left live goes to the richest active
 * firm that holds its price plus SALE_MARGIN. The sample economy can hold
 * them back and sell them live, so a capture sees the re-clad.
 */
export function sellDarkTowers(now: number | Date = clock()): void {
  const t = msOf(now);
  // Sales: towers that went dark on an earlier tick, of firms with no run still winding down.
  for (const tower of darkTowers(liveFirmIds())) {
    const seller = firm(tower.firmId);
    const wentDark = seller?.bankruptAt ?? seller?.dissolvedAt ?? null;
    if (!wentDark || Date.parse(wentDark) >= t) continue;
    const price = salePrice(tower.floors);
    const b = balances();
    const richest = listFirms()
      .filter((f) => f.status === 'active')
      .sort((x, y) => (b[y.id] ?? 0) - (b[x.id] ?? 0) || x.slot - y.slot)[0];
    if (!richest || (b[richest.id] ?? 0) < price + SALE_MARGIN) continue;
    atomically(() => {
      // sellTower records tower.sold with the price; the treasury only moves the money, in the same write.
      const sold = sellTower(tower.agentId, richest.id, price);
      if (!sold) return;
      transfer({ kind: 'sale', firmId: richest.id, micro: toMicro(price), agentId: tower.agentId, extra: { seller: tower.firmId } }, t);
      later('tower.sold', { from: tower.firmId, to: richest.id, price, agentId: tower.agentId });
    });
  }
}

/**
 * A commission's fee (Phase 4 ruling 22): COMMISSION.fee moves from the
 * firm to the city, recorded as `credits.moved { from: firmId, to: 'city',
 * amount, reason: 'commission', voyageId }`. `then` runs in the same write
 * (the voyage is stored and its `voyage.commissioned` recorded there) and
 * returns the events to emit once everything has landed, after the
 * `credits.moved`. All or nothing: a throw in `then` leaves no fee.
 */
export function payCommission(firmId: string, voyageId: string, now: number, then: () => Array<[string, object]>): CreditsMoved {
  return atomically(() => {
    const m = transfer({ kind: 'commission', firmId, micro: toMicro(COMMISSION.fee), note: { reason: 'commission', voyageId } }, now);
    if (!m) throw new Error('the commission moved nothing');
    for (const [type, data] of then()) later(type, data);
    return m;
  });
}

/** The daily tick's hiring: one specialist per firm per tick. */
function hireSpecialists(t: number): void {
  const openJobs = (openDb().prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('open', 'bidding')").get() as { n: number }).n;
  for (const f of listFirms()) {
    const b = balances();
    const towers = quarters().find((q) => q.firmId === f.id)?.towers.length ?? 0;
    if (!canHire(b[f.id] ?? 0, openJobs, idleAgents(f.id).length, towers, f.status)) continue;
    atomically(() => {
      const a = hire(f.id, new Date(t));
      if (!a) return;
      transfer({ kind: 'hire', firmId: f.id, micro: toMicro(HIRE_FEE), agentId: a.id }, t);
      later('agent.hired', { agent: a });
      // a graduate's first trip leaves the campus for its quarter, heard after the hire (ruling 28)
      schoolHired(a, t, later);
    });
  }
}

export interface CityDay {
  from: string;
  to: string;
  /** What the city spent on model calls, by kind (bids and runs are charged to the firms; audits, the school and training are the city's own). */
  spent: { bid: number; run: number; review: number; judge: number; audit: number; school: number; train: number; total: number };
  /** What the city paid out to firms: the rest at merge, the advances, less the advances taken back, and the reviewers' share. */
  paid: { pay: number; advance: number; clawback: number; reviewPay: number; total: number };
  /** What firms paid the city. */
  received: { hire: number; sale: number; commission: number; total: number };
  /** received minus paid, in credits. */
  net: number;
  /** Each firm's net change from its rows in the range. */
  firms: Record<string, number>;
}

/** The city's books between `dayStart` (inclusive) and `dayEnd` (exclusive), for the daily report. */
export function cityLedger(dayStart: string | number | Date, dayEnd: string | number | Date): CityDay {
  const from = iso(msOf(dayStart));
  const to = iso(msOf(dayEnd));
  const rows = openDb().prepare('SELECT firm_id, kind, amount FROM credits WHERE at >= ? AND at < ?').all(from, to) as Array<{ firm_id: string | null; kind: string; amount: number }>;
  const sum: Record<string, number> = {};
  const firms: Record<string, number> = {};
  for (const r of rows) {
    sum[r.kind] = (sum[r.kind] ?? 0) + toMicro(r.amount);
    if (r.firm_id && r.kind in FIRM_SIGN) firms[r.firm_id] = (firms[r.firm_id] ?? 0) + FIRM_SIGN[r.kind as MoneyKind] * toMicro(r.amount);
  }
  const s = (k: string) => sum[k] ?? 0;
  const spentTotal = SPEND_KINDS.reduce((t, k) => t + s(k), 0);
  const paidTotal = s('pay') + s('advance') - s('clawback') + s('review-pay');
  const receivedTotal = s('hire') + s('sale') + s('commission');
  return {
    from,
    to,
    spent: {
      bid: fromMicro(s('bid')),
      run: fromMicro(s('run')),
      review: fromMicro(s('review')),
      judge: fromMicro(s('judge')),
      audit: fromMicro(s('audit')),
      school: fromMicro(s('school')),
      train: fromMicro(s('train')),
      total: fromMicro(spentTotal),
    },
    paid: { pay: fromMicro(s('pay')), advance: fromMicro(s('advance')), clawback: fromMicro(s('clawback')), reviewPay: fromMicro(s('review-pay')), total: fromMicro(paidTotal) },
    received: { hire: fromMicro(s('hire')), sale: fromMicro(s('sale')), commission: fromMicro(s('commission')), total: fromMicro(receivedTotal) },
    net: fromMicro(receivedTotal - paidTotal),
    firms: Object.fromEntries(Object.entries(firms).map(([k, v]) => [k, fromMicro(v)])),
  };
}

// ---------------------------------------------------------------- Stage 7: the venture fund, capital, dividends and the levy

/** The levy's rate this process runs (FUND.levy unless installTreasury says otherwise). */
let levyShare: number = FUND.levy;

/** Runs `fn` in the treasury's write, so its rows and entries land together or not at all; events wait for the end. */
export function treasuryWrite<T>(fn: () => T): T {
  return atomically(fn);
}

/** Emits once the treasury's outermost write has landed. */
export function treasuryAnnounce(type: string, data: object): void {
  later(type, data);
}

/**
 * The city venture fund's balance (spec 2.2), from its rows: every hire fee,
 * tower sale and commission fee, every levy, every dividend paid to it and
 * every dissolved firm's payout to it (2.4), less the capital it put into
 * new firms.
 */
export function fundBalance(): number {
  const row = openDb()
    .prepare(
      `SELECT COALESCE(SUM(CASE
         WHEN kind IN ('hire', 'sale', 'commission', 'levy') THEN 1
         WHEN kind IN ('dividend', 'wind-up') AND json_extract(json, '$.to') = 'fund' THEN 1
         WHEN kind = 'capital' AND json_extract(json, '$.from') = 'fund' THEN -1
         ELSE 0 END * CAST(ROUND(amount * 1000000) AS INTEGER)), 0) AS micro FROM credits`,
    )
    .get() as { micro: number | bigint };
  return fromMicro(Number(row.micro));
}

/**
 * A founding's capital (spec 2.2), in the caller's write: from the fund, one
 * `capital` row on the new firm; from a parent, its `invest` row and the new
 * firm's `capital` row. No money is made: every credit leaves a firm or the
 * fund, and the fund never pays more than it holds.
 */
export function bookCapital(firmId: string, parts: readonly CapitalPart[], now: number): CreditsMoved[] {
  return atomically(() => {
    const out: CreditsMoved[] = [];
    for (const p of parts) {
      const micro = toMicro(p.amount);
      if (p.from === 'fund') {
        if (toMicro(fundBalance()) < micro) throw new Error(`the venture fund holds ${fundBalance()} credits, under ${p.amount}`);
      } else {
        const m = transfer({ kind: 'invest', firmId: p.from, micro, counterparty: firmId, note: { founded: firmId } }, now);
        if (m) out.push(m);
      }
      const c = transfer({ kind: 'capital', firmId, micro, counterparty: p.from, note: { founded: firmId } }, now);
      if (c) out.push(c);
    }
    return out;
  });
}

/** A founded firm's investors (its `capital` rows) and what each has had back in dividends. */
export function stakesOf(firmId: string): Stake[] {
  const rows = openDb().prepare("SELECT kind, amount, json FROM credits WHERE firm_id = ? AND kind IN ('capital', 'dividend') ORDER BY id").all(firmId) as Array<{ kind: string; amount: number; json: string }>;
  const by = new Map<string, { stake: number; returned: number }>();
  for (const r of rows) {
    const d = JSON.parse(r.json) as { from?: string; to?: string };
    const who = r.kind === 'capital' ? d.from : d.to;
    if (!who) continue;
    const s = by.get(who) ?? { stake: 0, returned: 0 };
    if (r.kind === 'capital') s.stake = fromMicro(toMicro(s.stake) + toMicro(r.amount));
    else s.returned = fromMicro(toMicro(s.returned) + toMicro(r.amount));
    by.set(who, s);
  }
  return [...by.entries()].map(([investor, s]) => ({ investor, ...s }));
}

/** What a run has kept so far: its advances and pay, less takebacks and levies, in micro-credits; `exceptRow` left out. */
function keptMicro(runId: string, exceptRow: number): number {
  const rows = openDb().prepare("SELECT id, kind, amount FROM credits WHERE run_id = ? AND kind IN ('advance', 'pay', 'clawback', 'levy')").all(runId) as Array<{ id: number | bigint; kind: string; amount: number }>;
  return rows.reduce((s, r) => (Number(r.id) === exceptRow ? s : s + FIRM_SIGN[r.kind as MoneyKind] * toMicro(r.amount)), 0);
}

/** After an advance or pay: the levy into the fund (when it is on), then a founded firm's dividends to its investors. */
function afterPaid(m: CreditsMoved | null, now: number): void {
  if (!m || (m.kind !== 'advance' && m.kind !== 'pay')) return;
  if (levyShare > 0 && m.runId) {
    const levy = levyOn(m.amount, fromMicro(keptMicro(m.runId, m.rowIds[0])), fromMicro(runCostMicro(m.runId)), levyShare);
    transfer({ kind: 'levy', firmId: m.firmId, micro: toMicro(levy), runId: m.runId, jobId: m.jobId, agentId: m.agentId, counterparty: 'fund' }, now);
  }
  const stakes = stakesOf(m.firmId);
  if (stakes.length === 0) return;
  for (const d of dividendSplit(m.amount, stakes)) {
    // A bankrupt investor's stake is settled as lost: it is paid nothing more.
    if (d.investor !== 'fund' && firm(d.investor)?.status !== 'active') continue;
    transfer({ kind: 'dividend', firmId: m.firmId, micro: toMicro(d.amount), runId: m.runId, jobId: m.jobId, counterparty: d.investor, note: { founded: m.firmId } }, now);
    if (d.investor !== 'fund') transfer({ kind: 'dividend-in', firmId: d.investor, micro: toMicro(d.amount), counterparty: m.firmId, note: { founded: m.firmId } }, now);
  }
}

/**
 * A dissolving firm's payout (spec 2.4), in the caller's write: one
 * `wind-up` row on the firm per part, to an investor for its stake or to
 * the fund, and a `wind-up-in` row on each investing firm. Every credit
 * leaves the dissolving firm: no money is made.
 */
export function bookDissolution(firmId: string, parts: readonly DissolutionPart[], now: number): CreditsMoved[] {
  return atomically(() => {
    const out: CreditsMoved[] = [];
    for (const p of parts) {
      const micro = toMicro(p.amount);
      const m = transfer({ kind: 'wind-up', firmId, micro, counterparty: p.to, note: { dissolved: firmId, part: p.part } }, now);
      if (m) out.push(m);
      if (p.to !== 'fund') {
        const i = transfer({ kind: 'wind-up-in', firmId: p.to, micro, counterparty: firmId, note: { dissolved: firmId, part: p.part } }, now);
        if (i) out.push(i);
      }
    }
    return out;
  });
}
