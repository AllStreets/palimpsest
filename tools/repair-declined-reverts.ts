/**
 * A one-off repair for the eight reverts he made on Dec 3 of city merges he
 * judged low-value (nothing broke): F1PixelCup PR #5, AUSPEX #14, beagle
 * #13, SMADP #42 and ONEXUS-Agents #389. The revert watch read each as
 * breakage (it had no other kind then) and halted five repos; he cleared
 * the halts by hand. A revert he marks `Palimpsest: declined` is now its
 * own kind (engine/market/ship.ts `revertKind`), and every revert now also
 * declines the proposal the job came from (engine/school/decisions.ts
 * `resolveProposalRevert`). This gives the eight what the new rules give.
 *
 * Usage, with the engine stopped and his OK:
 *
 *   npx tsx tools/repair-declined-reverts.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/repair-declined-reverts.ts --apply   (backs the database up, then repairs it)
 *
 * In one transaction after a full copy of the database (`VACUUM INTO`), as
 * tools/repair-signin-run.ts did:
 *
 * - each `merge.reverted` row (matched by job and revert sha) gets
 *   `kind: 'declined'`;
 * - the job's proposal key (`propose:readme-gap:<job>`, `propose:harness:<job>`)
 *   gets a `by: 'revert'` decline superseding his accept;
 * - an internal `run.note` with `repair: 'declined-reverts'` says what was done.
 *
 * The clawbacks, the merge-key declines and the reputation hit stand, as
 * they do for a declined revert now. The halts are not touched. A row
 * already marked declined is left alone, so a second run does nothing.
 * --apply refuses while the engine answers on its port; a dry run only reads.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { itemKey, workKind } from '../shared/school-rules.js';
import type { Decision } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { enginePort } from '../engine/market/broker.js';
import { job as storedJob } from '../engine/market/jobs.js';
import { resolveProposalRevert } from '../engine/school/decisions.js';
import { portAnswers } from './restate-economy.js';

export const REPAIR = 'declined-reverts';

export const TARGETS: ReadonlyArray<{ repo: string; jobId: string; revertSha: string }> = [
  { repo: 'AllStreets/beagle', jobId: 'job-c8b94e144812', revertSha: '1a29258232b51daa6349b2b94efec369031afea2' },
  { repo: 'AllStreets/F1PixelCup', jobId: 'job-4c6e0104fa74', revertSha: '6bd97e30ae41abcd4d41f23f3c39adc51b729acf' },
  { repo: 'AllStreets/F1PixelCup', jobId: 'job-74c9c78b7d09', revertSha: '01db583cf4f938794d335dc3c7f414174a920072' },
  { repo: 'AllStreets/AUSPEX', jobId: 'job-3daa84910c0c', revertSha: '34428000a73324581098fe34e23fe79163f4d6ee' },
  { repo: 'AllStreets/AUSPEX', jobId: 'job-15cc4f638c59', revertSha: '34428000a73324581098fe34e23fe79163f4d6ee' },
  { repo: 'AllStreets/SMADP', jobId: 'job-12370dd42b31', revertSha: '8ad40d797143ddafee7a850835fdecaff00e23fc' },
  { repo: 'AllStreets/ONEXUS-Agents', jobId: 'job-ab507db2cc15', revertSha: '22ee4226007775244232b10970d8f1842fa43c5f' },
  { repo: 'AllStreets/ONEXUS-Agents', jobId: 'job-8c4cbdea460f', revertSha: '22ee4226007775244232b10970d8f1842fa43c5f' },
];

export interface RowRepair {
  ledgerId: number;
  jobId: string;
  repo: string;
  title: string;
  runId: string | null;
  /** True when the row's kind is still unmarked or broken. */
  markDeclined: boolean;
  /** The proposal key to decline; null when the job was never proposed or its key is already declined. */
  proposalKey: string | null;
  /** Why no proposal key is declined, when none is. */
  proposalWhy: string | null;
}

export interface RepairPlan {
  rows: RowRepair[];
  skipped: Array<{ jobId: string; why: string }>;
}

type RevertRow = { id: number; data: { jobId?: string; runId?: string; repo?: string; revertSha?: string; kind?: string } };

function revertRow(jobId: string, revertSha: string): RevertRow | null {
  const rows = openDb()
    .prepare("SELECT id, json FROM ledger WHERE kind = 'merge.reverted' AND json_extract(json, '$.jobId') = ? AND json_extract(json, '$.revertSha') = ? ORDER BY id")
    .all(jobId, revertSha) as Array<{ id: number | bigint; json: string }>;
  const row = rows[0];
  return row ? { id: Number(row.id), data: JSON.parse(row.json) as RevertRow['data'] } : null;
}

function latestDecision(key: string): Decision | null {
  const row = openDb().prepare('SELECT json FROM decisions WHERE key = ? ORDER BY rowid DESC LIMIT 1').get(key) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Decision) : null;
}

/** The proposal key a revert of this job declines, or why there is none. */
function proposalOf(jobId: string): { key: string | null; why: string | null } {
  const j = storedJob(jobId);
  if (!j) return { key: null, why: 'the job is not in the store' };
  const kind = workKind(j, null);
  if (!kind.startsWith('propose:')) return { key: null, why: 'the job was never proposed' };
  const key = itemKey(kind, jobId);
  const latest = latestDecision(key);
  if (!latest) return { key: null, why: `${key} has no decision of his` };
  if (!latest.approved) return { key: null, why: `${key} is already declined` };
  return { key, why: null };
}

/** What the repair would change, read only. */
export function planRepair(targets: ReadonlyArray<{ repo: string; jobId: string; revertSha: string }> = TARGETS): RepairPlan {
  const rows: RowRepair[] = [];
  const skipped: RepairPlan['skipped'] = [];
  for (const t of targets) {
    const row = revertRow(t.jobId, t.revertSha);
    if (!row) {
      skipped.push({ jobId: t.jobId, why: `no merge.reverted row for revert ${t.revertSha.slice(0, 7)}` });
      continue;
    }
    const markDeclined = row.data.kind !== 'declined';
    const p = proposalOf(t.jobId);
    if (!markDeclined && !p.key) {
      skipped.push({ jobId: t.jobId, why: 'already marked declined' });
      continue;
    }
    rows.push({
      ledgerId: row.id,
      jobId: t.jobId,
      repo: row.data.repo ?? t.repo,
      title: storedJob(t.jobId)?.title ?? t.jobId,
      runId: row.data.runId ?? null,
      markDeclined,
      proposalKey: p.key,
      proposalWhy: p.why,
    });
  }
  return { rows, skipped };
}

/** Applies `plan` in one transaction after copying the database to `backup`. Returns the backup's path. */
export function applyRepair(plan: RepairPlan, now: number = Date.now(), backup: string = `${paths().db}.before-declined-reverts-${now}`): string {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  const at = new Date(now).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const p of plan.rows) {
      const marked = p.markDeclined && db.prepare("UPDATE ledger SET json = json_set(json, '$.kind', 'declined') WHERE id = ? AND kind = 'merge.reverted' AND json_extract(json, '$.kind') IS NOT 'declined'").run(p.ledgerId).changes > 0;
      const j = p.proposalKey ? storedJob(p.jobId) : null;
      const declined = j ? resolveProposalRevert(j, now) : null;
      if (!marked && !declined) continue;
      record('run.note', {
        runId: p.runId,
        jobId: p.jobId,
        repo: p.repo,
        note: `repaired: his revert of "${p.title}" was a decline, not breakage${marked ? ', so the revert is marked declined' : ''}${declined ? `, and ${declined.key} is declined` : ''}`,
        repair: REPAIR,
        ledgerId: p.ledgerId,
        proposalKey: declined?.key ?? null,
        internal: true,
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
  for (const r of plan.rows) {
    lines.push(`${r.repo} ${r.jobId} "${r.title}" (ledger row ${r.ledgerId}):`);
    lines.push(`  revert: ${r.markDeclined ? 'mark declined' : 'already marked declined'}`);
    lines.push(`  proposal: ${r.proposalKey ? `decline ${r.proposalKey} (by revert), superseding his accept` : `nothing, ${r.proposalWhy}`}`);
  }
  for (const s of plan.skipped) lines.push(`${s.jobId}: left alone, ${s.why}`);
  if (!plan.rows.length) lines.push('Nothing to repair.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const apply = args.includes('--apply');
  if (args.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && args.includes('--dry-run'))) {
    log('Usage: repair-declined-reverts [--dry-run | --apply]. A dry run is the default.');
    return 2;
  }
  log(`Data home: ${home()}`);
  const plan = planRepair();
  log(describe(plan));
  if (!apply) {
    log('\nDry run: nothing written. Run again with --apply, the engine stopped, to repair.');
    return 0;
  }
  if (!plan.rows.length) return 0;
  if (await portAnswers(enginePort())) {
    log(`\nRefused: the engine answers on port ${enginePort()}. Stop it first; it keeps jobs and the books in memory.`);
    return 1;
  }
  const backup = applyRepair(plan, now);
  log(`\nRepaired. The database before the repair is at ${backup}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
