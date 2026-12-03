/**
 * Replays every award round since a date under the award rules of Dec 3
 * (spec 2026-12-03, Stage 1), read-only, and reports what would change.
 *
 *   node --no-warnings --import tsx tools/replay-awards.ts <snapshot.db> [--since 2026-12-01]
 *
 * <snapshot.db> is a copy of the live database, taken with
 * `sqlite3 -readonly <live.db> ".backup '<snapshot.db>'"`. The tool never
 * opens it for writing: it copies it into a fresh temporary home and reads
 * the copy there. It refuses the live database itself and the real data home.
 *
 * Each `job.awarded` entry since `--since` (local midnight, default Dec 1) is
 * one round. Its bids are the ones the round considered, at the prices their
 * agents asked (a shaded or countered price is put back to what was asked).
 * The round is then decided again by bids.ts `decide`, with everything read
 * as the ledger stood before the round: the calibration (each agent's own
 * resolved bids, started from its model's record), the record guard (finished
 * runs that ended before the round, with the model's as a prior), the cost
 * estimator (fitted on the runs that ended before it), and the failure cost
 * (the review spend charged before it, at the job's value and attempts then).
 * A round the school weighed is weighed again with the appraisals it recorded.
 *
 * Each round is replayed on its own: when the new rules award a round the
 * old ones did not, or the other way round, the later rounds of that job are
 * still the ones that really ran.
 *
 * It reports the award rate, the winners by agent, the city's EV (every
 * winner valued the new way: its new pass probability, the price it is paid,
 * and the failure cost), what the city would pay, the awards that change,
 * Stage 1's done line (no award to a bid whose chance is more than 0.2 below
 * a rival's within 1.5 EV) and the cost estimator's error on the last 30
 * finished runs against the tier-mean baseline.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { canonical, defaultHome, isRealDataHome } from '../engine/home.js';

const args = process.argv.slice(2);
const src = args.find((a) => !a.startsWith('--'));
const sinceArg = args.includes('--since') ? args[args.indexOf('--since') + 1] : '2026-12-01';
if (!src || !existsSync(src)) {
  console.error('usage: tools/replay-awards.ts <snapshot.db> [--since YYYY-MM-DD]  (snapshot with sqlite3 -readonly <live.db> ".backup \'<snapshot.db>\'")');
  process.exit(2);
}
if (isRealDataHome(dirname(resolve(src))) || canonical(src) === canonical(join(defaultHome(), 'palimpsest.db'))) {
  console.error('refused: that is the live database. Snapshot it first with sqlite3 .backup and pass the copy.');
  process.exit(2);
}
const [y, m, d] = sinceArg.split('-').map(Number);
const since = new Date(y, (m ?? 1) - 1, d ?? 1).toISOString();

const home = mkdtempSync(join(tmpdir(), 'palimpsest-replay-awards-'));
process.env.PALIMPSEST_HOME = home;
copyFileSync(src, join(home, 'palimpsest.db'));

const { calibrated: calibrate, expectedValue } = await import('../shared/market-rules.js');
const { cityFailureCost, decide, expectedCost, guardRecord } = await import('../engine/market/bids.js');
const { backtest, fitEstimator, runCosts } = await import('../engine/market/cost-estimate.js');
const { agentCalibration, reputationLog, resolvedBids } = await import('../engine/market/reputation.js');
const { listAgents } = await import('../engine/market/firms.js');
const { openDb } = await import('../engine/db.js');
const { query } = await import('../engine/ledger.js');
type Bid = import('../shared/types.js').Bid;
type Job = import('../shared/types.js').Job;
type Tier = import('../shared/types.js').Tier;

const agents = listAgents();
const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
const log = reputationLog();
const resolved = resolvedBids(log);
const allRuns = runCosts();

/** The job's value and attempts as the round saw them: the award's own record, else the latest whole job the ledger carried before it. */
function jobAt(jobId: string, entryId: number, data: Record<string, unknown>): { value: number; attempts: number; tier: Tier; repo: string } {
  const now = openDb().prepare('SELECT json FROM jobs WHERE id = ?').get(jobId) as { json: string } | undefined;
  const cur = now ? (JSON.parse(now.json) as Job) : null;
  const row = openDb()
    .prepare("SELECT json FROM ledger WHERE job_id = ? AND id < ? AND kind IN ('job.changed', 'job.posted', 'job.proposed') ORDER BY id DESC LIMIT 1")
    .get(jobId, entryId) as { json: string } | undefined;
  const then = row ? ((JSON.parse(row.json) as { job?: Job }).job ?? null) : null;
  const tier = (data.tier as Tier | undefined) ?? then?.tier ?? cur?.tier ?? 'normal';
  return {
    value: typeof data.value === 'number' ? data.value : (then?.value ?? cur?.value ?? 0),
    attempts: typeof data.attempts === 'number' ? data.attempts : (then?.attempts ?? 0),
    tier,
    repo: then?.repo ?? cur?.repo ?? '',
  };
}

/** A considered bid as its agent asked it, before shading or a counteroffer. */
function asAsked(b: Bid): Bid {
  const { askedPrice, countered: _c, shadeCost: _s, shadeCostSource: _ss, ...rest } = b;
  void _c;
  void _s;
  void _ss;
  return { ...rest, price: askedPrice ?? b.price };
}

interface Round {
  at: string;
  jobId: string;
  tier: Tier;
  value: number;
  F: number;
  bids: number;
  old: { agentId: string; price: number; p: number; ev: number; newEv: number } | null;
  neu: { agentId: string; price: number; p: number; ev: number; countered: boolean; cost: number; setByCity: boolean } | null;
  oldViolation: string | null;
  newViolation: string | null;
}

const rounds: Round[] = [];
let estimatorMemo: { n: number; est: ReturnType<typeof fitEstimator> } | null = null;
for (const e of query({ kind: 'job.awarded' })) {
  if (e.at < since) continue;
  const data = (e.data ?? {}) as Record<string, unknown>;
  const jobId = String(data.jobId ?? '');
  const considered = Array.isArray(data.considered) ? (data.considered as Bid[]) : [];
  const j = jobAt(jobId, e.id, data);
  const before = e.at;
  const fail = cityFailureCost({ value: j.value, attempts: j.attempts }, before);
  const runsBefore = allRuns.filter((r) => r.endedAt < before);
  if (!estimatorMemo || estimatorMemo.n !== runsBefore.length) estimatorMemo = { n: runsBefore.length, est: fitEstimator(runsBefore) };
  const est = estimatorMemo.est;
  const res = resolved.filter((r) => r.seq < e.id);
  const logBefore = log.filter((x) => x.id < e.id);
  const bids = considered.map(asAsked).map((b) => ({ ...b, calibrated: calibrate(b.confidence, agentCalibration(b.agentId, logBefore, res, agents).overclaim) }));
  const appraisals = (data.appraisals ?? null) as Record<string, number | null> | null;
  const job = { id: jobId, value: j.value, attempts: j.attempts, tier: j.tier, repo: j.repo };
  const guards = new Map<string, ReturnType<typeof guardRecord>>();
  const decision = decide(job, bids, {
    failure: fail,
    cost: (b) => expectedCost(job, b, est),
    guard: (id) => guards.get(id) ?? (guards.set(id, guardRecord(id, j.tier, before, agents)), guards.get(id)!),
    appraise: (b) => (appraisals ? (appraisals[b.id] ?? null) : null),
  });
  const pNew = (id: string) => decision.weighedRanked.find((w) => w.bid.id === id)?.p ?? bids.find((b) => b.id === id)?.calibrated ?? 0;
  const chosenOld = (data.chosen ?? null) as Bid | null;
  const oldP = chosenOld ? (appraisals && appraisals[chosenOld.id] != null ? (chosenOld.calibrated + (appraisals[chosenOld.id] as number)) / 2 : chosenOld.calibrated) : 0;
  const old = chosenOld
    ? { agentId: chosenOld.agentId, price: chosenOld.price, p: oldP, ev: chosenOld.ev, newEv: expectedValue(pNew(chosenOld.id), j.value, chosenOld.price, fail.credits) }
    : null;
  const c = decision.chosen;
  const neu = c
    ? { agentId: c.agentId, price: c.price, p: pNew(c.id), ev: expectedValue(pNew(c.id), j.value, c.price, fail.credits), countered: !!c.countered, cost: expectedCost(job, c, est).cost, setByCity: c.askedPrice !== undefined }
    : null;

  // Stage 1's done line: the winner's chance is more than 0.2 below a rival's whose EV is within 1.5 of the winner's.
  const oldBarred = new Set(((data.satOut ?? []) as Array<{ agentId: string; reason: string }>).filter((s) => s.reason.startsWith('could not win')).map((s) => s.agentId));
  const violation = (winnerId: string | null, rows: Array<{ id: string; agentId: string; p: number; ev: number }>, barred: (agentId: string, id: string) => boolean): string | null => {
    const w = rows.find((r) => r.id === winnerId);
    if (!w) return null;
    const r = rows.find((x) => x.id !== w.id && !barred(x.agentId, x.id) && x.p - w.p > 0.2 && x.ev >= w.ev - 1.5);
    return r ? `${nameOf(w.agentId)} (p ${w.p.toFixed(2)}, EV ${w.ev.toFixed(2)}) over ${nameOf(r.agentId)} (p ${r.p.toFixed(2)}, EV ${r.ev.toFixed(2)})` : null;
  };
  const oldRows = considered.map((b) => ({ id: b.id, agentId: b.agentId, p: appraisals && appraisals[b.id] != null ? (b.calibrated + (appraisals[b.id] as number)) / 2 : b.calibrated, ev: b.ev }));
  const newRows = decision.weighedRanked.map((w) => ({ id: w.bid.id, agentId: w.bid.agentId, p: w.p, ev: w.ev }));
  rounds.push({
    at: e.at,
    jobId,
    tier: j.tier,
    value: j.value,
    F: fail.credits,
    bids: considered.length,
    old,
    neu,
    oldViolation: violation(chosenOld?.id ?? null, oldRows, (a) => oldBarred.has(a)),
    newViolation: violation(c?.id ?? null, newRows, (_a, id) => decision.barred.has(id)),
  });
}

// ---------------------------------------------------------------- the report

const fmt = (x: number) => (Math.round(x * 100) / 100).toFixed(2);
const local = (iso: string) => {
  const t = new Date(iso);
  return `${t.toLocaleDateString('en-GB', { month: 'short', day: 'numeric' })} ${t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};
const withBids = rounds.filter((r) => r.bids > 0);
const awardedOld = rounds.filter((r) => r.old);
const awardedNew = rounds.filter((r) => r.neu);
const out: string[] = [];
out.push(`Award replay since ${since} (local ${sinceArg}), under the rules of Dec 3`);
out.push(`rounds: ${rounds.length} (${withBids.length} with bids)`);
out.push(`award rate:   before ${awardedOld.length}/${rounds.length} (${fmt((100 * awardedOld.length) / Math.max(1, rounds.length))}%)   after ${awardedNew.length}/${rounds.length} (${fmt((100 * awardedNew.length) / Math.max(1, rounds.length))}%)`);
out.push(`  of rounds with bids: before ${fmt((100 * awardedOld.length) / Math.max(1, withBids.length))}%   after ${fmt((100 * awardedNew.length) / Math.max(1, withBids.length))}%`);
const byTier = (t: Tier) => rounds.filter((r) => r.tier === t);
for (const t of ['low', 'normal', 'high'] as Tier[]) {
  const rs = byTier(t);
  if (rs.length) out.push(`  ${t}: before ${rs.filter((r) => r.old).length}/${rs.length}   after ${rs.filter((r) => r.neu).length}/${rs.length}`);
}
const evOld = awardedOld.reduce((s, r) => s + r.old!.newEv, 0);
const evOldAsRecorded = awardedOld.reduce((s, r) => s + r.old!.ev, 0);
const evNew = awardedNew.reduce((s, r) => s + r.neu!.ev, 0);
out.push(`city EV, every winner valued the new way (p x V - price - (1 - p) x F):`);
out.push(`  before ${fmt(evOld)} over ${awardedOld.length} awards (${fmt(evOld / Math.max(1, awardedOld.length))} each; ${fmt(evOldAsRecorded)} as recorded under the old rule)`);
out.push(`  after  ${fmt(evNew)} over ${awardedNew.length} awards (${fmt(evNew / Math.max(1, awardedNew.length))} each)`);
out.push(`  negative-EV awards before: ${awardedOld.filter((r) => r.old!.newEv <= 0).length}   after: ${awardedNew.filter((r) => r.neu!.ev <= 0).length}`);
out.push(`paid to firms: before ${fmt(awardedOld.reduce((s, r) => s + r.old!.price, 0))}   after ${fmt(awardedNew.reduce((s, r) => s + r.neu!.price, 0))} (counteroffers after: ${awardedNew.filter((r) => r.neu!.countered).length})`);
const below = awardedNew.filter((r) => r.neu!.price < r.neu!.cost);
out.push(`paid below the firm's cost estimate after: ${below.length} (at a price the city set: ${below.filter((r) => r.neu!.setByCity).length}; the rest at the firm's own asked price)`);
const medianF = (rs: Round[]) => fmt([...rs.map((r) => r.F)].sort((a, b) => a - b)[Math.floor(rs.length / 2)] ?? 0);
out.push(`failure cost F, median by tier: ${(['low', 'normal', 'high'] as Tier[]).filter((t) => byTier(t).length).map((t) => `${t} ${medianF(byTier(t))}`).join(', ')}`);

const winners = new Map<string, { before: number; after: number }>();
for (const r of rounds) {
  if (r.old) winners.set(r.old.agentId, { before: (winners.get(r.old.agentId)?.before ?? 0) + 1, after: winners.get(r.old.agentId)?.after ?? 0 });
  if (r.neu) winners.set(r.neu.agentId, { before: winners.get(r.neu.agentId)?.before ?? 0, after: (winners.get(r.neu.agentId)?.after ?? 0) + 1 });
}
out.push('winners by agent (before -> after):');
for (const [id, w] of [...winners].sort((a, b) => b[1].before - a[1].before || b[1].after - a[1].after)) out.push(`  ${nameOf(id).padEnd(16)} ${String(w.before).padStart(3)} -> ${String(w.after).padStart(3)}`);

const changed = rounds.filter((r) => (r.old?.agentId ?? null) !== (r.neu?.agentId ?? null) || (r.old && r.neu && Math.abs(r.old.price - r.neu.price) > 1e-9));
out.push(`awards that change: ${changed.length} (winner changes ${changed.filter((r) => (r.old?.agentId ?? null) !== (r.neu?.agentId ?? null)).length}, price only ${changed.filter((r) => (r.old?.agentId ?? null) === (r.neu?.agentId ?? null)).length})`);
for (const r of changed) {
  const o = r.old ? `${nameOf(r.old.agentId)} at ${fmt(r.old.price)} (p ${fmt(r.old.p)}, EV now ${fmt(r.old.newEv)})` : 'no award';
  const n = r.neu ? `${nameOf(r.neu.agentId)} at ${fmt(r.neu.price)}${r.neu.countered ? ' by counteroffer' : ''} (p ${fmt(r.neu.p)}, EV ${fmt(r.neu.ev)})` : 'no award';
  out.push(`  ${local(r.at)} ${r.jobId} ${r.tier} V${r.value} F${fmt(r.F)}: ${o} -> ${n}`);
}
const ov = rounds.filter((r) => r.oldViolation);
const nv = rounds.filter((r) => r.newViolation);
out.push(`done line, awards to a chance more than 0.2 below a rival's within 1.5 EV: before ${ov.length}, after ${nv.length}`);
for (const r of ov) out.push(`  before ${local(r.at)} ${r.jobId}: ${r.oldViolation}`);
for (const r of nv) out.push(`  after  ${local(r.at)} ${r.jobId}: ${r.newViolation}`);
const bt = backtest(allRuns, 30);
out.push(`cost estimator on the last ${bt.n} finished runs (each from the runs before it), MAE in log1p credits: estimator ${bt.mae}, tier mean ${bt.baselineMae}`);
const live = fitEstimator(allRuns);
if (live) out.push(`  fitted on all ${live.n} runs: k ${live.k}, 80th-percentile residual ${fmt(live.q80)}`);
console.log(out.join('\n'));
rmSync(home, { recursive: true, force: true });
