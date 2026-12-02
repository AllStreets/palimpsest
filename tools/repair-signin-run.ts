/**
 * A one-off repair for run-07818832c569 (SMADP, job-1870da5f7727), which
 * ended crashed on Dec 2 at 19:39:50Z with "claude ended with success":
 * Claude's OAuth token expired mid-session (two api_retry lines with
 * error_status 401, then "Failed to authenticate. API Error: 401 OAuth
 * access token has expired"), a refresh race while his other sessions on
 * the same login kept working. The runner read it as the firm's crash, so
 * the job spent an attempt and Meridian was kept off it. A sign-in failure
 * is now the engine's (engine/market/claude-auth.ts); this gives back what
 * the old rule took.
 *
 * Usage, with the engine stopped and his OK:
 *
 *   npx tsx tools/repair-signin-run.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/repair-signin-run.ts --apply   (backs the database up, then repairs it)
 *
 * In one transaction after a full copy of the database (`VACUUM INTO`), as
 * tools/repair-local-refusals.ts did:
 *
 * - the run is marked the engine's fault (`engineFault`), as a sign-in
 *   failure now ends;
 * - its job no longer excludes the firm and gets back the attempt the
 *   crash spent, through pardonFirm;
 * - the firm gets back what the run cost, unless it was already refunded
 *   (an engine-fault refund, refundEngineFault);
 * - a `run.note` with `repair: 'signin'` says what was done.
 *
 * A run already repaired is left alone, so a second run does nothing.
 * --apply refuses while the engine answers on its port; a dry run only reads.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Job, Run } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { enginePort } from '../engine/market/broker.js';
import { job as storedJob, pardonFirm } from '../engine/market/jobs.js';
import { refunded, refundEngineFault } from '../engine/market/treasury.js';
import { portAnswers } from './restate-economy.js';

export const REPAIR = 'signin';

export const TARGETS: ReadonlyArray<{ runId: string; jobId: string }> = [{ runId: 'run-07818832c569', jobId: 'job-1870da5f7727' }];

/** What the CLI said when its login failed. */
const MARKERS = ['Failed to authenticate', 'OAuth access token has expired'];

export interface RunRepair {
  runId: string;
  jobId: string;
  firmId: string;
  agentId: string;
  /** Credits to give back; 0 when the run's charges were already given back. */
  refund: number;
  /** The job's attempts and exclusions before and after; null when the firm is no longer excluded. */
  job: { status: string; attempts: { from: number; to: number }; excludedFirms: { from: string[]; to: string[] } } | null;
}

export interface RepairPlan {
  runs: RunRepair[];
  skipped: Array<{ runId: string; why: string }>;
}

function runOf(id: string): Run | null {
  const row = openDb().prepare('SELECT json FROM runs WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Run) : null;
}

/** Whether this repair's note for the run is on the ledger. */
export function repaired(runId: string): boolean {
  return Boolean(openDb().prepare("SELECT 1 FROM ledger WHERE kind = 'run.note' AND run_id = ? AND json_extract(json, '$.repair') = ? LIMIT 1").get(runId, REPAIR));
}

function runCostMicro(r: Run): number {
  const row = openDb()
    .prepare("SELECT COALESCE(SUM(CAST(ROUND(amount * 1000000) AS INTEGER)), 0) AS micro FROM credits WHERE run_id = ? AND firm_id = ? AND kind = 'run'")
    .get(r.id, r.firmId) as { micro: number | bigint };
  return Number(row.micro);
}

/** Why a run is not one this repair is for, or null: it crashed, laid no scar, and its summary is the CLI's sign-in failure. */
function notOurs(r: Run | null, jobId: string): string | null {
  if (!r) return 'no such run';
  if (r.jobId !== jobId) return `it is for ${r.jobId}, not ${jobId}`;
  if (r.outcome !== 'crashed') return `it ended ${r.outcome ?? 'not yet'}, not crashed`;
  if (r.scar) return 'it laid a scar';
  if (!MARKERS.some((m) => (r.summary ?? '').includes(m))) return 'it did not end on a sign-in failure';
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
    runs.push({
      runId: r.id,
      jobId: t.jobId,
      firmId: r.firmId,
      agentId: r.agentId,
      refund: refunded(r.id) ? 0 : runCostMicro(r) / 1_000_000,
      job:
        j && excluded
          ? { status: j.status, attempts: { from: j.attempts, to: Math.max(0, j.attempts - 1) }, excludedFirms: { from: j.excludedFirms, to: j.excludedFirms.filter((f) => f !== r.firmId) } }
          : null,
    });
  }
  return { runs, skipped };
}

/** Applies `plan` in one transaction after copying the database to `backup`. Returns the backup's path. */
export function applyRepair(plan: RepairPlan, now: number = Date.now(), backup: string = `${paths().db}.before-signin-repair-${now}`): string {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  const at = new Date(now).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const p of plan.runs) {
      if (repaired(p.runId)) continue;
      const r = runOf(p.runId);
      if (!r) continue;
      if (!r.engineFault) {
        const marked: Run = { ...r, engineFault: true };
        db.prepare('UPDATE runs SET json = ? WHERE id = ?').run(JSON.stringify(marked), r.id);
      }
      const moved = refunded(p.runId) ? null : refundEngineFault(p.runId, now);
      const before: Job | null = storedJob(p.jobId);
      const after = pardonFirm(p.jobId, p.firmId);
      record('run.note', {
        runId: p.runId,
        jobId: p.jobId,
        firmId: p.firmId,
        note: `repaired: Claude could not sign in (its login token expired mid-session), which is the city's failure, not ${p.firmId}'s, so ${after ? `${p.firmId} may bid on the job again and the job has its attempt back` : 'the job is left as it is'}${moved ? `, and ${p.firmId} gets back the ${moved.amount} credits the run cost` : ''}`,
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
    lines.push('  run: marked the engine\'s fault, as a sign-in failure now ends');
    lines.push(`  refund: ${r.refund > 0 ? `${r.refund} credits from the city to ${r.firmId}` : 'none, already given back'}`);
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
    log('Usage: repair-signin-run [--dry-run | --apply]. A dry run is the default.');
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
