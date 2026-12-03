/**
 * A one-off repair for the Dependabot runs on AllStreets/ONEXUS-Agents that
 * ended "The run finished without changing anything" on Dec 3 because pnpm
 * could not start inside the sandbox: the node toolchain's pnpm is a
 * corepack shim, corepack died reading the package.json in his home (EPERM
 * under the tool profile) or could not download pnpm, so site/pnpm-lock.yaml
 * could not be regenerated and every agent reverted its manifest edit. The
 * runner read each as the firm's failure: an attempt spent and the firm kept
 * off the job, until both jobs failed for good. The engine now provisions
 * pnpm and yarn itself (engine/market/package-managers.ts), and a no-change
 * run ends as the engine's when the engine's own probe of the repo's manager
 * fails in the run's sandbox (runs.ts probeToolchain); this gives back what
 * the old rule took. These runs predate the probe, so the evidence here is
 * their logs' real corepack crash (EPERM on ~/package.json, the refused
 * download), which the probe would have hit too; he reads the plan first.
 *
 * Usage, with the engine stopped and his OK:
 *
 *   npx tsx tools/repair-toolchain-runs.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/repair-toolchain-runs.ts --apply   (backs the database up, then repairs it)
 *
 * Each target must still look the part, or it is left alone: it ended
 * `failed` with no change and no scar, its repo at its base commit holds a
 * pnpm or yarn lockfile, and its own log has a command's output showing that
 * manager could not start. In one transaction after a full copy of the
 * database (`VACUUM INTO`):
 *
 * - the run ends as the engine's, as the new rule ends it: `crashed`,
 *   `engineFault`, with the new rule's reason;
 * - the firm gets back what the run cost (refundEngineFault), once;
 * - its job gets back the attempt and no longer excludes the firm (pardonFirm);
 * - a job left `failed` with attempts to spare goes back on the board, open
 *   (or halted, as the runner would, when its repo is halted);
 * - a `run.note` with `repair: 'toolchain'` says what was done.
 *
 * run-e19107979c30 (Meridian, the same astro job) is not a target: it did
 * change something (site/package.json alone, the lockfile untouched) and
 * failed its review for it, which is a genuine verdict on that change.
 *
 * A run already repaired is left alone, so a second run does nothing.
 * --apply refuses while the engine answers on its port; a dry run only reads.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAX_ATTEMPTS } from '../shared/market-rules.js';
import type { Job, JobStatus, Run, RunLogLine } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { getRepo } from '../engine/repos.js';
import { enginePort } from '../engine/market/broker.js';
import { job as storedJob, pardonFirm, transition } from '../engine/market/jobs.js';
import { missingManager, toolchainFaultReason, type PackageManager } from '../engine/market/toolchain-fault.js';
import { refunded, refundEngineFault } from '../engine/market/treasury.js';
import { portAnswers } from './restate-economy.js';

export const REPAIR = 'toolchain';

export const NO_CHANGE = 'The run finished without changing anything.';

/**
 * The three runs of Dec 3 at 05:13 to 05:17Z on the two jobs that failed for
 * good, and the two of the same failure three hours earlier on the
 * @astrojs/check job (00:06 to 00:09Z), which failed for good the same way.
 */
export const TARGETS: ReadonlyArray<{ runId: string; jobId: string }> = [
  { runId: 'run-f94957c4210e', jobId: 'job-f3809e53abb1' },
  { runId: 'run-34cc3dfe96b1', jobId: 'job-f3809e53abb1' },
  { runId: 'run-5926382dcdfe', jobId: 'job-2c28c17691b5' },
  { runId: 'run-f4d970ff6871', jobId: 'job-d9ae606aee7e' },
  { runId: 'run-6007b3782979', jobId: 'job-d9ae606aee7e' },
];

export interface RunRepair {
  runId: string;
  jobId: string;
  firmId: string;
  agentId: string;
  manager: PackageManager;
  /** Credits to give back; 0 when the run's charges were already given back. */
  refund: number;
}

export interface JobRepair {
  jobId: string;
  title: string;
  status: { from: JobStatus; to: JobStatus };
  attempts: { from: number; to: number };
  excludedFirms: { from: string[]; to: string[] };
}

export interface RepairPlan {
  runs: RunRepair[];
  jobs: JobRepair[];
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

const LOCKFILES: Record<string, PackageManager> = { 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm' };

/** The package managers of the repo at the run's base commit, read from its mirror (git ls-tree, read only); null when it cannot be read. */
export function managersAt(repo: string, sha: string | null): PackageManager[] | null {
  if (!sha) return null;
  const mirror = mirrorDir(repo);
  if (!existsSync(mirror)) return null;
  const r = spawnSync('git', ['--git-dir', mirror, 'ls-tree', '-r', '--name-only', sha], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent' }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const found = new Set<PackageManager>();
  for (const path of r.stdout.split('\n')) {
    if (path.split('/').includes('node_modules')) continue;
    const m = LOCKFILES[basename(path)];
    if (m) found.add(m);
  }
  return (['npm', 'pnpm', 'yarn'] as const).filter((m) => found.has(m));
}

/** The manager the run's own log shows could not start, among `managers`, or null; null too when there is no log. */
export function missingInLog(runId: string, managers: PackageManager[]): PackageManager | null {
  const path = join(paths().runs, runId, 'log.jsonl');
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let line: RunLogLine;
    try {
      line = JSON.parse(raw) as RunLogLine;
    } catch {
      continue;
    }
    const m = missingManager(line, managers);
    if (m) return m;
  }
  return null;
}

/** Why a run is not one this repair is for, or null with the manager it could not start. */
function check(r: Run | null, jobId: string): { why: string } | { manager: PackageManager } {
  if (!r) return { why: 'no such run' };
  if (r.jobId !== jobId) return { why: `it is for ${r.jobId}, not ${jobId}` };
  if (r.outcome !== 'failed') return { why: `it ended ${r.outcome ?? 'not yet'}, not failed` };
  if (r.endedReason !== NO_CHANGE) return { why: `it did not end with no change (${r.endedReason ?? 'no reason'})` };
  if (r.scar || r.headSha) return { why: 'it made a change' };
  const managers = managersAt(r.repo, r.baseSha);
  if (!managers) return { why: `its repo could not be read at ${r.baseSha ?? 'no base commit'}` };
  if (!managers.some((m) => m === 'pnpm' || m === 'yarn')) return { why: 'its repo uses neither pnpm nor yarn' };
  const manager = missingInLog(r.id, managers);
  if (!manager) return { why: "its log shows no command that could not start the repo's package manager" };
  return { manager };
}

/** What the repair would change, read only. */
export function planRepair(targets: ReadonlyArray<{ runId: string; jobId: string }> = TARGETS): RepairPlan {
  const runs: RunRepair[] = [];
  const skipped: RepairPlan['skipped'] = [];
  for (const t of targets) {
    const r = runOf(t.runId);
    const c = check(r, t.jobId);
    if ('why' in c || !r) {
      skipped.push({ runId: t.runId, why: 'why' in c ? c.why : 'no such run' });
      continue;
    }
    if (repaired(r.id)) {
      skipped.push({ runId: r.id, why: 'already repaired' });
      continue;
    }
    runs.push({ runId: r.id, jobId: t.jobId, firmId: r.firmId, agentId: r.agentId, manager: c.manager, refund: refunded(r.id) ? 0 : runCostMicro(r) / 1_000_000 });
  }
  const jobs: JobRepair[] = [];
  for (const jobId of [...new Set(runs.map((r) => r.jobId))]) {
    const j = storedJob(jobId);
    if (!j) continue;
    let attempts = j.attempts;
    let excluded = [...j.excludedFirms];
    for (const r of runs.filter((x) => x.jobId === jobId)) {
      if (!excluded.includes(r.firmId)) continue;
      excluded = excluded.filter((f) => f !== r.firmId);
      attempts = Math.max(0, attempts - 1);
    }
    const reopens = j.status === 'failed' && attempts < MAX_ATTEMPTS;
    const to: JobStatus = reopens ? (getRepo(j.repo)?.halted ? 'halted' : 'open') : j.status;
    jobs.push({ jobId, title: j.title, status: { from: j.status, to }, attempts: { from: j.attempts, to: attempts }, excludedFirms: { from: j.excludedFirms, to: excluded } });
  }
  return { runs, jobs, skipped };
}

/** Applies `plan` in one transaction after copying the database to `backup`. Returns the backup's path. */
export function applyRepair(plan: RepairPlan, now: number = Date.now(), backup: string = `${paths().db}.before-toolchain-repair-${now}`): string {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  const at = new Date(now).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const p of plan.runs) {
      if (repaired(p.runId)) continue;
      const r = runOf(p.runId);
      if (!r) continue;
      const reason = toolchainFaultReason(p.manager);
      const marked: Run = { ...r, outcome: 'crashed', endedReason: reason, engineFault: true };
      db.prepare('UPDATE runs SET json = ? WHERE id = ?').run(JSON.stringify(marked), r.id);
      const moved = refunded(p.runId) ? null : refundEngineFault(p.runId, now);
      const before: Job | null = storedJob(p.jobId);
      const after = pardonFirm(p.jobId, p.firmId);
      record('run.note', {
        runId: p.runId,
        jobId: p.jobId,
        firmId: p.firmId,
        note: `repaired: the run changed nothing because ${p.manager}, the repo's own package manager, could not start in the sandbox, which is the city's failure, not ${p.firmId}'s; it now ends as the engine's, ${after ? `${p.firmId} may bid on the job again and the job has its attempt back` : 'the job is left as it is'}${moved ? `, and ${p.firmId} gets back the ${moved.amount} credits the run cost` : ''}`,
        repair: REPAIR,
        was: { outcome: r.outcome, endedReason: r.endedReason },
        refunded: moved?.amount ?? 0,
        job: before && after ? { attempts: { from: before.attempts, to: after.attempts }, excludedFirms: { from: before.excludedFirms, to: after.excludedFirms } } : null,
        at,
      });
    }
    for (const jr of plan.jobs) {
      const cur = storedJob(jr.jobId);
      if (!cur || cur.status !== 'failed' || cur.attempts >= MAX_ATTEMPTS) continue;
      const open = transition(cur, 'open', { runId: null, awardedBid: null, bidsCloseAt: null, closedAt: null });
      if (getRepo(open.repo)?.halted) transition(open, 'halted');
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
    lines.push(`  run: failed > crashed, marked the engine's fault (${r.manager} could not start in the sandbox)`);
    lines.push(`  refund: ${r.refund > 0 ? `${r.refund} credits from the city to ${r.firmId}` : 'none, already given back'}`);
  }
  for (const j of plan.jobs) {
    lines.push(`job ${j.jobId} (${j.title}):`);
    lines.push(`  status ${j.status.from} > ${j.status.to}; attempts ${j.attempts.from} > ${j.attempts.to}; excludedFirms [${j.excludedFirms.from.join(', ')}] > [${j.excludedFirms.to.join(', ')}]`);
  }
  for (const s of plan.skipped) lines.push(`run ${s.runId}: left alone, ${s.why}`);
  if (!plan.runs.length) lines.push('Nothing to repair.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const apply = args.includes('--apply');
  if (args.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && args.includes('--dry-run'))) {
    log('Usage: repair-toolchain-runs [--dry-run | --apply]. A dry run is the default.');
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
