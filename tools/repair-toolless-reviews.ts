/**
 * A one-off repair for the two Meridian runs a reviewer failed on Dec 1
 * when it had no tools to read the repo (fixed in 9915c63: a Claude
 * reviewer now reads the head checkout). Anselm Rook refused both with "I
 * could not read the repository" or "I could not run any commands", though
 * every check passed.
 *
 * Usage, with the engine stopped and his OK:
 *
 *   npx tsx tools/repair-toolless-reviews.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/repair-toolless-reviews.ts --apply   (backs the database up, then repairs it)
 *
 * For each run, in one transaction after a full copy of the database
 * (`VACUUM INTO`):
 *
 * - its firm gets back what the run cost (its `run` rows) as one
 *   `correction` from the city, reason `toolless-review`, naming the run in
 *   `refundedRuns` so refunded() sees it;
 * - its job no longer excludes the firm and gets back the attempt the
 *   failure spent, through pardonFirm (a `job.changed` that keeps the job's
 *   status);
 * - a `run.note` says what was done.
 *
 * Nothing else is changed: the run, its inspection, its scar and the
 * reviewer's pay stand as they are. A run already repaired (its note is on
 * the ledger) is left alone, so a second run does nothing. --apply refuses
 * while the engine answers on its port; a dry run only reads.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Inspection, Job, Run } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { enginePort } from '../engine/market/broker.js';
import { job as storedJob, pardonFirm } from '../engine/market/jobs.js';
import { bookCorrection, refunded } from '../engine/market/treasury.js';
import { portAnswers } from './restate-economy.js';

export const REPAIR = 'toolless-review';

/** The runs this repair is for, and the jobs they failed. */
export const TARGETS: ReadonlyArray<{ runId: string; jobId: string }> = [
  { runId: 'run-b8f026e77af7', jobId: 'job-4880bd8acab4' },
  { runId: 'run-92644a8d8b22', jobId: 'job-4e47de5a20a4' },
];

/** What a reviewer with no tools said when it refused. */
const TOOLLESS = /I could not (read the repository|run any commands)/;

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

/** Why a run is not one this repair is for, or null when it is. */
function notOurs(r: Run | null, jobId: string): string | null {
  if (!r) return 'no such run';
  if (r.jobId !== jobId) return `it is for ${r.jobId}, not ${jobId}`;
  if (r.outcome !== 'failed') return `it ended ${r.outcome ?? 'not yet'}, not failed`;
  const i = r.inspectionId ? inspectionOf(r.inspectionId) : null;
  if (!i) return 'it has no inspection';
  const failing = i.checks.filter((c) => c.status === 'fail');
  if (failing.length !== 1 || failing[0].name !== 'review') return 'checks other than the review failed';
  if (!TOOLLESS.test(failing[0].detail)) return 'the reviewer did not say it had no tools';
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
    if (!excluded && refund === 0) {
      skipped.push({ runId: r.id, why: 'nothing left to give back' });
      continue;
    }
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
export function applyRepair(plan: RepairPlan, now: number = Date.now(), backup: string = `${paths().db}.before-toolless-review-repair-${now}`): string {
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
        note: `repaired: the reviewer that failed this run had no tools to read the repo, so ${p.firmId} gets back ${moved ? `the ${moved.amount} credits the run cost` : 'nothing more in credits'}${after ? ', may bid on the job again and has its attempt back' : ''}`,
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
    lines.push(`  refund: ${r.refund > 0 ? `${r.refund} credits from the city to ${r.firmId}, as a toolless-review correction` : 'none, already given back'}`);
    lines.push(
      r.job
        ? `  job ${r.jobId} (${r.job.status}): attempts ${r.job.attempts.from} > ${r.job.attempts.to}; excludedFirms [${r.job.excludedFirms.from.join(', ')}] > [${r.job.excludedFirms.to.join(', ')}]`
        : `  job ${r.jobId}: ${r.firmId} is not excluded, left as it is`,
    );
  }
  for (const s of plan.skipped) lines.push(`run ${s.runId}: left alone, ${s.why}`);
  if (!plan.runs.length) lines.push('Nothing to repair.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const apply = args.includes('--apply');
  if (args.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && args.includes('--dry-run'))) {
    log('Usage: repair-toolless-reviews [--dry-run | --apply]. A dry run is the default.');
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
