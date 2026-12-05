/**
 * A one-off for the advance (Dec 1): jobs that were already waiting on his
 * merge when the advance began never heard their PR open under the new
 * rule, so their firms carry the run costs with nothing paid. This pays
 * each such job's advance (half its winning bid, from the city) as the
 * engine now would have when its PR opened.
 *
 * A job is due when it is waiting on its PR (or halted while waiting), its
 * run's latest inspection passed, its winning bid is on record, its firm is
 * not bankrupt, and no advance or pay is on its books yet. Each advance is
 * one `advance` row and its `credits.moved` naming the run, the job and the
 * inspection, written by the treasury's own payAdvance(), so a second run
 * of this tool, or the engine later, never pays it again; the merge then
 * pays only the rest.
 *
 * Usage, with the engine stopped and running the code that pays advances
 * (an engine on the older code would pay the whole price at merge on top of
 * the advance):
 *
 *   npx tsx tools/pay-advances.ts            (a dry run: prints what it would pay, writes nothing)
 *   npx tsx tools/pay-advances.ts --dry-run  (the same)
 *   npx tsx tools/pay-advances.ts --apply    (copies the database aside, then pays)
 *
 * It reads PALIMPSEST_HOME for the data home and PALIMPSEST_PORT for the
 * engine's port, and refuses to apply while anything answers on that port.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { creditsFixed } from '../shared/market-rules.js';
import type { Job } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { enginePort } from '../engine/market/broker.js';
import { firm, listFirms } from '../engine/market/firms.js';
import { listJobs } from '../engine/market/jobs.js';
import { advanced, advanceMicro, balances, passedInspection, payAdvance, winningBid } from '../engine/market/treasury.js';
import { portAnswers } from './restate-economy.js';

const MICRO = 1_000_000;

export interface AdvanceLine {
  jobId: string;
  title: string;
  repo: string;
  runId: string | null;
  firmId: string | null;
  price: number | null;
  advance: number;
  inspectionId: string | null;
  /** Null when the advance is due; otherwise why it is not paid. */
  skip: string | null;
}

export interface AdvancePlan {
  lines: AdvanceLine[];
  /** Per firm: its balance now, what it would be paid and its balance after. */
  firms: Array<{ firmId: string; name: string; before: number; advance: number; after: number }>;
}

function hasPay(jobId: string): boolean {
  return Boolean(openDb().prepare("SELECT 1 FROM credits WHERE kind = 'pay' AND json_extract(json, '$.jobId') = ? LIMIT 1").get(jobId));
}

function lineFor(j: Job): AdvanceLine {
  const base = { jobId: j.id, title: j.title, repo: j.repo, runId: j.runId, firmId: null, price: null, advance: 0, inspectionId: null };
  const bid = winningBid(j);
  if (!bid) return { ...base, skip: 'no winning bid on record' };
  const withBid = { ...base, firmId: bid.firmId, price: bid.price };
  if (!j.runId) return { ...withBid, skip: 'no run on record' };
  const insp = passedInspection(j.runId);
  if (!insp) return { ...withBid, skip: 'its latest inspection did not pass' };
  const line = { ...withBid, inspectionId: insp.id };
  if (advanced(j)) return { ...line, skip: 'already paid its advance' };
  if (hasPay(j.id)) return { ...line, skip: 'already paid at merge' };
  const status = firm(bid.firmId)?.status;
  if (status && status !== 'active') return { ...line, skip: `its firm is ${status}` };
  return { ...line, advance: advanceMicro(bid.price) / MICRO, skip: null };
}

/** Every job waiting on its PR (or halted while waiting), and the advance each is due. Reads only. */
export function planAdvances(): AdvancePlan {
  const jobs = listJobs({ status: ['waiting', 'halted'] }).filter((j) => j.status === 'waiting' || j.haltedFrom === 'waiting');
  const lines = jobs.map(lineFor);
  const bal = balances();
  const due = new Map<string, number>();
  for (const l of lines) if (!l.skip && l.firmId) due.set(l.firmId, (due.get(l.firmId) ?? 0) + Math.round(l.advance * MICRO));
  const firms = listFirms()
    .filter((f) => due.has(f.id))
    .map((f) => {
      const before = bal[f.id] ?? 0;
      const micro = due.get(f.id) ?? 0;
      return { firmId: f.id, name: f.name, before, advance: micro / MICRO, after: (Math.round(before * MICRO) + micro) / MICRO };
    });
  return { lines, firms };
}

/** The plan in words and a table. */
export function describeAdvances(plan: AdvancePlan): string {
  const out: string[] = [];
  const due = plan.lines.filter((l) => !l.skip);
  out.push(`${plan.lines.length} job${plan.lines.length === 1 ? '' : 's'} waiting on a PR; ${due.length} due an advance.`, '');
  for (const l of plan.lines) {
    const what = l.skip ? `skipped: ${l.skip}` : `advance ${creditsFixed(l.advance)} of ${creditsFixed(l.price ?? 0)} to ${l.firmId}`;
    out.push(`${l.jobId}  ${l.repo}  "${l.title.slice(0, 60)}"  run ${l.runId ?? 'none'}, inspection ${l.inspectionId ?? 'none'}: ${what}`);
  }
  if (plan.firms.length) {
    out.push('', `${'firm'.padEnd(16)}${'before'.padStart(12)}${'advance'.padStart(12)}${'after'.padStart(12)}`);
    for (const f of plan.firms) out.push(`${f.name.slice(0, 15).padEnd(16)}${creditsFixed(f.before).padStart(12)}${('+' + creditsFixed(f.advance)).padStart(12)}${creditsFixed(f.after).padStart(12)}`);
  }
  return out.join('\n');
}

/** Pays every due advance after a full copy of the database to `backup`, in one transaction. Returns how many were paid. */
export function applyAdvances(now: number = Date.now(), backup: string = `${paths().db}.before-advances-${now}`): { paid: number; backup: string } {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  const jobs = listJobs({ status: ['waiting', 'halted'] }).filter((j) => j.status === 'waiting' || j.haltedFrom === 'waiting');
  let paid = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const j of jobs) {
      if (lineFor(j).skip) continue;
      if (payAdvance(j, now)) paid++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { paid, backup };
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const apply = args.includes('--apply');
  const unknown = args.filter((a) => a !== '--apply' && a !== '--dry-run');
  if (unknown.length || (apply && args.includes('--dry-run'))) {
    log('Usage: pay-advances [--dry-run | --apply]. A dry run is the default.');
    return 2;
  }
  if (apply && (await portAnswers(enginePort()))) {
    log(`Refused: the engine answers on port ${enginePort()}. Stop it first.`);
    return 1;
  }
  log(`Data home: ${home()}`);
  const plan = planAdvances();
  log(describeAdvances(plan));
  if (!apply) {
    log('\nDry run: nothing written. Run again with --apply, the engine stopped, to pay the advances.');
    return 0;
  }
  const { paid, backup } = applyAdvances(now);
  const after = balances();
  log(`\nPaid ${paid} advance${paid === 1 ? '' : 's'}. The database before it is at ${backup}.`);
  for (const f of plan.firms) log(`${f.name}: ${creditsFixed(after[f.firmId] ?? 0)} credits now.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
