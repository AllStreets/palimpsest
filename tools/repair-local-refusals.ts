/**
 * A one-off repair for the three Meridian runs Wren Sparrow's local review
 * (qwen2.5-coder 7B) failed early on Dec 2, before a local reviewer's
 * refusal of a green change went to a Claude second opinion (be2d7ea).
 * Every check before the review passed on all three, and each refusal was
 * wrong on the diff's own evidence:
 *
 * - run-d8fda1cf0daa (F1PixelCup, job-74c9c78b7d09): "the test's output
 *   exceeded the tool's limit, so I could not see the pass/fail summary";
 *   output it could not see is no verdict under the rule now.
 * - run-3eaa42331400 (AUSPEX, job-211dd0c9f315): "_deriveMapKeyRows ... not
 *   defined in the repository"; the diff exports deriveMapKeyRows itself.
 * - run-fdc13568164c (SMADP, job-f2a54317725c): "does not include tests for
 *   ... filters, batch approve with --yes"; the diff adds those tests.
 *
 * Under today's rule none of these refusals fails a run on its own word, so
 * none should count against Meridian or Sabine Okoro: the firm was kept off
 * each job, its last attempt nearly spent, and the counteroffer's record
 * guard counted the run.
 *
 * Usage, with the engine stopped and his OK:
 *
 *   npx tsx tools/repair-local-refusals.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/repair-local-refusals.ts --apply   (backs the database up, then repairs it)
 *
 * For each run, in one transaction after a full copy of the database
 * (`VACUUM INTO`), as tools/repair-toolless-reviews.ts did on Dec 1:
 *
 * - its firm gets back what the run cost (its `run` rows) as one
 *   `correction` from the city, reason `local-refusal`, naming the run in
 *   `refundedRuns`;
 * - its job no longer excludes the firm and gets back the attempt the
 *   failure spent, through pardonFirm;
 * - a `run.note` with `repair: 'local-refusal'` says what was done, and the
 *   counteroffer's record guard (bids.ts tierRecord) no longer counts the run.
 *
 * The run, its inspection, its scar and the reviewer's pay stand as they
 * are. A run already repaired is left alone, so a second run does nothing.
 * --apply refuses while the engine answers on its port; a dry run only reads.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { claudeReviewed } from '../shared/market-rules.js';
import type { Inspection, Job, Run } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { enginePort } from '../engine/market/broker.js';
import { job as storedJob, pardonFirm } from '../engine/market/jobs.js';
import { bookCorrection, refunded } from '../engine/market/treasury.js';
import { portAnswers } from './restate-economy.js';

export const REPAIR = 'local-refusal';

/** When a local refusal of a green change began to go to a Claude second opinion (be2d7ea). An inspection before it had none to ask. */
export const SECOND_OPINION_SINCE = '2026-12-02T05:58:19.000Z';

/** The runs this repair is for, and the jobs they failed. */
export const TARGETS: ReadonlyArray<{ runId: string; jobId: string }> = [
  { runId: 'run-d8fda1cf0daa', jobId: 'job-74c9c78b7d09' },
  { runId: 'run-3eaa42331400', jobId: 'job-211dd0c9f315' },
  { runId: 'run-fdc13568164c', jobId: 'job-f2a54317725c' },
];

export interface RunRepair {
  runId: string;
  jobId: string;
  firmId: string;
  agentId: string;
  /** Credits to give back; 0 when the run's charges were already given back. */
  refund: number;
  /** The job's attempts and exclusions before and after; null when the firm is no longer excluded. */
  job: { status: string; attempts: { from: number; to: number }; excludedFirms: { from: string[]; to: string[] } } | null;
  window: { from: string; to: string };
}

export interface RepairPlan {
  runs: RunRepair[];
  /** Each target left alone, and why. */
  skipped: Array<{ runId: string; why: string }>;
}

function runOf(id: string): Run | null {
  const row = openDb().prepare('SELECT json FROM runs WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Run) : null;
}

function inspectionOf(id: string): Inspection | null {
  const row = openDb().prepare('SELECT json FROM inspections WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Inspection) : null;
}

/** Whether this repair's note for the run is on the ledger. */
export function repaired(runId: string): boolean {
  return Boolean(openDb().prepare("SELECT 1 FROM ledger WHERE kind = 'run.note' AND run_id = ? AND json_extract(json, '$.repair') = ? LIMIT 1").get(runId, REPAIR));
}

/** What the run cost its firm, in micro-credits: its `run` rows. */
function runCostMicro(r: Run): number {
  const row = openDb()
    .prepare("SELECT COALESCE(SUM(CAST(ROUND(amount * 1000000) AS INTEGER)), 0) AS micro FROM credits WHERE run_id = ? AND firm_id = ? AND kind = 'run'")
    .get(r.id, r.firmId) as { micro: number | bigint };
  return Number(row.micro);
}

/**
 * Why a run is not one this repair is for, or null when it is: it failed,
 * only its review failed, a local model refused it, no second opinion was
 * asked, and it was inspected before a refusal like that went to one.
 */
function notOurs(r: Run | null, jobId: string): string | null {
  if (!r) return 'no such run';
  if (r.jobId !== jobId) return `it is for ${r.jobId}, not ${jobId}`;
  if (r.outcome !== 'failed') return `it ended ${r.outcome ?? 'not yet'}, not failed`;
  const i = r.inspectionId ? inspectionOf(r.inspectionId) : null;
  if (!i) return 'it has no inspection';
  const failing = i.checks.filter((c) => c.status === 'fail');
  if (failing.length !== 1 || failing[0].name !== 'review') return 'checks other than the review failed';
  if (!i.reviewerModel || claudeReviewed(i.reviewerModel)) return 'a Claude reviewer refused it';
  if (failing[0].secondOpinion) return 'a second opinion was asked';
  if (!(i.at < SECOND_OPINION_SINCE)) return 'it was inspected after a local refusal went to a Claude second opinion';
  return null;
}

/** What the repair would change, read only. */
export function planRepair(targets: ReadonlyArray<{ runId: string; jobId: string }> = TARGETS): RepairPlan {
  const runs: RunRepair[] = [];
  const skipped: RepairPlan['skipped'] = [];
  for (const t of targets) {
    const r = runOf(t.runId);
    const why = notOurs(r, t.jobId);
    if (why || !r) {
      skipped.push({ runId: t.runId, why: why ?? 'no such run' });
      continue;
    }
    if (repaired(r.id)) {
      skipped.push({ runId: r.id, why: 'already repaired' });
      continue;
    }
    const j = storedJob(t.jobId);
    const excluded = j?.excludedFirms.includes(r.firmId) ?? false;
    const refund = refunded(r.id) ? 0 : runCostMicro(r) / 1_000_000;
    runs.push({
      runId: r.id,
      jobId: t.jobId,
      firmId: r.firmId,
      agentId: r.agentId,
      refund,
      job:
        j && excluded
          ? { status: j.status, attempts: { from: j.attempts, to: Math.max(0, j.attempts - 1) }, excludedFirms: { from: j.excludedFirms, to: j.excludedFirms.filter((f) => f !== r.firmId) } }
          : null,
      window: { from: r.startedAt, to: r.endedAt ?? r.startedAt },
    });
  }
  return { runs, skipped };
}

/** Applies `plan` in one transaction after copying the database to `backup`. Returns the backup's path. */
export function applyRepair(plan: RepairPlan, now: number = Date.now(), backup: string = `${paths().db}.before-local-refusal-repair-${now}`): string {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  const at = new Date(now).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const p of plan.runs) {
      // Read again inside the transaction: a run repaired since the plan is left alone.
      if (repaired(p.runId)) continue;
      let moved = null;
      if (p.refund > 0 && !refunded(p.runId)) {
        moved = bookCorrection(p.firmId, p.refund, { reason: REPAIR, refundedRuns: [p.runId], restartClock: false, window: p.window, parts: { bids: 0, refunds: p.refund } }, now, { jobId: p.jobId, agentId: p.agentId });
      }
      const before: Job | null = storedJob(p.jobId);
      const after = pardonFirm(p.jobId, p.firmId);
      record('run.note', {
        runId: p.runId,
        jobId: p.jobId,
        firmId: p.firmId,
        note: `repaired: the change passed every check and only a local reviewer refused it, before such a refusal went to a Claude second opinion, so ${p.firmId} gets back ${moved ? `the ${moved.amount} credits the run cost` : 'nothing more in credits'}${after ? ', may bid on the job again and has its attempt back' : ''}, and the run no longer counts against its agent's record`,
        repair: REPAIR,
        refunded: moved?.amount ?? 0,
        job: before && after ? { attempts: { from: before.attempts, to: after.attempts }, excludedFirms: { from: before.excludedFirms, to: after.excludedFirms } } : null,
        at,
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return backup;
}

export function describe(plan: RepairPlan): string {
  const lines: string[] = [];
  for (const r of plan.runs) {
    lines.push(`run ${r.runId} (${r.firmId}, ${r.agentId}, job ${r.jobId}):`);
    lines.push(`  refund: ${r.refund > 0 ? `${r.refund} credits from the city to ${r.firmId}, as a local-refusal correction` : 'none, already given back'}`);
    lines.push(
      r.job
        ? `  job ${r.jobId} (${r.job.status}): attempts ${r.job.attempts.from} > ${r.job.attempts.to}; excludedFirms [${r.job.excludedFirms.from.join(', ')}] > [${r.job.excludedFirms.to.join(', ')}]`
        : `  job ${r.jobId}: ${r.firmId} is not excluded, left as it is`,
    );
    lines.push(`  record: the run no longer counts against ${r.agentId} on the job's tier`);
  }
  for (const s of plan.skipped) lines.push(`run ${s.runId}: left alone, ${s.why}`);
  if (!plan.runs.length) lines.push('Nothing to repair.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const apply = args.includes('--apply');
  if (args.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && args.includes('--dry-run'))) {
    log('Usage: repair-local-refusals [--dry-run | --apply]. A dry run is the default.');
    return 2;
  }
  log(`Data home: ${home()}`);
  const plan = planRepair();
  log(describe(plan));
  if (!apply) {
    log('\nDry run: nothing written. Run again with --apply, the engine stopped, to repair.');
    return 0;
  }
  if (!plan.runs.length) return 0;
  if (await portAnswers(enginePort())) {
    log(`\nRefused: the engine answers on port ${enginePort()}. Stop it first; it keeps jobs and the books in memory.`);
    return 1;
  }
  const backup = applyRepair(plan, now);
  log(`\nRepaired. The database before the repair is at ${backup}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
