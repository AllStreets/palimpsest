/**
 * A one-off repair for the planted arena planted-allstreets-palimpsest-f6afca
 * (56 tasks, 12 sealed), built on Nov 21 before b323cc3. A build then read
 * the first 64 KB of the suite's ~460 KB of TAP, so every task names no
 * failing test (`failing: []`, shown as "the test runner named none") and
 * shows the cut head's passing tests. With no targets its grade fell back to
 * "the suite passes".
 *
 * Each task's bug is planted again in a fresh clone of the arena's own base
 * (still installed at <runs>/arena-<id>/base, at the arena's sha) and the
 * suite is run once under the tool profile, exactly as a build grades now
 * (`regradePlanted`: the whole output, `failingTests`, `failureExcerpt`).
 * The task ids, bugs and splits stay as they are; only `failing` (input and
 * truth) and `output` change. The tasks are written again to `arena_tasks`
 * and Beagle's store from the build state, and the arena's `sealedHash` is
 * Beagle's hash of the new sealed split, so the next LoRA data build holds
 * out these tasks under the hash a sealed race will see. (An adapter whose
 * data was built under the old hash is not scored on this arena: its
 * sealed split changed.) `sealedUses` is kept.
 *
 * Usage, with the engine stopped:
 *
 *   npx tsx tools/repair-arena-tasks.ts           (a dry run: prints the plan, runs and writes nothing)
 *   npx tsx tools/repair-arena-tasks.ts --apply   (re-grades each task, then backs up and writes)
 *
 * --apply refuses while the engine answers on its port, at the start and
 * again before it writes. Each grade's result is kept in
 * <school>/arenas/<id>/repair-progress.json, so a stopped run (Ctrl-C) goes
 * on where it stopped. Before writing it copies the database, Beagle's store
 * and the build state (state.json) beside themselves. A task whose suite does
 * not fail again (it passed, hung or was refused) is left as it was and
 * named. A task that already names failing tests is left alone, so a second
 * run does nothing. No GPU is used: the grade is his npm test.
 */
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import type { ArenaInfo, Repo } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { getRepo } from '../engine/repos.js';
import { enginePort } from '../engine/market/broker.js';
import type { RunLogLine } from '../engine/market/provider.js';
import { arenaBase, arenaInfo, arenaTasks, candidatesOf, clearGradeRoot, headMsOf, mutantCapMs, regradePlanted, rewritePlantedTasks, type ArenaTask, type PlantedTruth, type Regraded } from '../engine/school/arenas.js';
import { portAnswers } from './restate-economy.js';

export const ARENA = 'planted-allstreets-palimpsest-f6afca';

export interface TaskPlan {
  taskId: string;
  key: string;
  split: ArenaTask['split'];
  truth: PlantedTruth;
}

export interface ArenaRepairPlan {
  arenaId: string;
  arena: ArenaInfo | null;
  repo: Repo | null;
  /** Why nothing can be repaired, or null. */
  refused: string | null;
  tasks: TaskPlan[];
  skipped: Array<{ taskId: string; why: string }>;
  headMs: number | null;
  /** Tasks already graded by an earlier --apply that stopped. */
  done: number;
}

const arenaDir = (id: string) => join(paths().school, 'arenas', id);
export const progressFile = (id: string) => join(arenaDir(id), 'repair-progress.json');

function readProgress(id: string): Record<string, Regraded> {
  try {
    return JSON.parse(readFileSync(progressFile(id), 'utf8')) as Record<string, Regraded>;
  } catch {
    return {};
  }
}

/** What the repair would do, read only. */
export function planRepair(arenaId: string = ARENA): ArenaRepairPlan {
  const plan: ArenaRepairPlan = { arenaId, arena: arenaInfo(arenaId), repo: null, refused: null, tasks: [], skipped: [], headMs: headMsOf(arenaId), done: 0 };
  const a = plan.arena;
  if (!a) return { ...plan, refused: 'no such arena' };
  if (a.kind !== 'planted') return { ...plan, refused: `it is a ${a.kind} arena, not planted` };
  if (a.status !== 'ready' && a.status !== 'spent') return { ...plan, refused: `it is ${a.status}, not ready or spent` };
  plan.repo = getRepo(a.repo);
  const test = plan.repo?.checks?.test;
  if (!plan.repo || !test) return { ...plan, refused: `${a.repo} is not connected with a test command` };
  if (!existsSync(join(arenaBase(arenaId), '.git'))) return { ...plan, refused: `its base is gone (${arenaBase(arenaId)}); rebuild the arena instead` };
  const kept = new Map(candidatesOf(arenaId).filter((c) => c.state === 'kept').map((c) => [c.key, c]));
  if (kept.size === 0) return { ...plan, refused: 'its build state has no kept bugs' };
  const progress = readProgress(arenaId);
  for (const t of arenaTasks(arenaId)) {
    const key = t.id.slice(arenaId.length + 1);
    const c = kept.get(key);
    if (t.truth.kind !== 'planted' || t.input.kind !== 'planted') plan.skipped.push({ taskId: t.id, why: 'not a planted task' });
    else if (!c) plan.skipped.push({ taskId: t.id, why: 'its bug is not a kept candidate of the build state' });
    else if (t.input.test !== test) plan.skipped.push({ taskId: t.id, why: `its test command (${t.input.test}) is not the repo's now (${test})` });
    else if (t.truth.failing.length > 0) plan.skipped.push({ taskId: t.id, why: 'it already names its failing tests' });
    else {
      plan.tasks.push({ taskId: t.id, key, split: t.split, truth: t.truth });
      if (progress[t.id]) plan.done++;
    }
  }
  return plan;
}

function backupSqlite(file: string, to: string): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

export interface Applied {
  stopped: boolean;
  filled: Array<{ taskId: string; split: string; failing: number }>;
  left: Array<{ taskId: string; why: string }>;
  sealedHash: { from: string | null; to: string | null };
  backups: string[];
}

/**
 * Grades each planned task again (resuming from the progress file), then,
 * unless stopped or `beforeWrite` says no, backs up and writes. `beforeWrite`
 * returns why not to write (the engine came up), or null.
 */
export async function applyRepair(
  plan: ArenaRepairPlan,
  o: { signal?: AbortSignal; log?: (s: string) => void; now?: number; beforeWrite?: () => Promise<string | null> } = {},
): Promise<Applied> {
  const say = o.log ?? (() => {});
  const now = o.now ?? Date.now();
  const signal = o.signal ?? new AbortController().signal;
  const out: Applied = { stopped: false, filled: [], left: [], sealedHash: { from: plan.arena?.sealedHash ?? null, to: null }, backups: [] };
  if (plan.refused || !plan.arena || !plan.repo || plan.tasks.length === 0) return out;
  const id = plan.arenaId;
  const repo = plan.repo;
  const logFile = join(arenaDir(id), 'repair-log.jsonl');
  const log = (l: RunLogLine) => {
    try {
      appendFileSync(logFile, `${JSON.stringify(l)}\n`);
    } catch {
      // best effort
    }
  };
  const progress = readProgress(id);
  try {
    for (const [i, t] of plan.tasks.entries()) {
      if (progress[t.taskId]) continue;
      if (signal.aborted) break;
      const { kind: _kind, failing: _failing, ...mutant } = t.truth;
      const r = await regradePlanted(id, repo, mutant, plan.headMs, signal, log);
      if (!r.ok && r.why === 'stopped') break;
      progress[t.taskId] = r;
      writeFileSync(progressFile(id), JSON.stringify(progress));
      say(`${i + 1}/${plan.tasks.length} ${t.taskId} (${t.split}): ${r.ok ? `${r.failing.length} failing test(s)` : `left as it was: ${r.why}`}, ${Math.round(r.ms / 1000)} s`);
    }
  } finally {
    await clearGradeRoot(id);
  }
  if (signal.aborted || plan.tasks.some((t) => !progress[t.taskId])) {
    out.stopped = true;
    return out;
  }
  const no = o.beforeWrite ? await o.beforeWrite() : null;
  if (no) {
    out.stopped = true;
    out.left.push({ taskId: '*', why: no });
    return out;
  }

  const fill = new Map<string, { failing: string[]; output: string }>();
  for (const t of plan.tasks) {
    const r = progress[t.taskId];
    if (r.ok) {
      fill.set(t.key, { failing: r.failing, output: r.output });
      out.filled.push({ taskId: t.taskId, split: t.split, failing: r.failing.length });
    } else out.left.push({ taskId: t.taskId, why: r.why });
  }
  if (fill.size === 0) return out;

  const db = paths().db;
  const dbBackup = `${db}.before-arena-repair-${now}`;
  openDb().exec(`VACUUM INTO '${dbBackup.replace(/'/g, "''")}'`);
  out.backups.push(dbBackup);
  const beagleDb = join(paths().school, 'beagle', 'beagle.db');
  if (existsSync(beagleDb)) {
    const to = `${beagleDb}.before-arena-repair-${now}`;
    backupSqlite(beagleDb, to);
    out.backups.push(to);
  }
  const state = join(arenaDir(id), 'state.json');
  const stateBackup = `${state}.before-arena-repair-${now}`;
  copyFileSync(state, stateBackup);
  out.backups.push(stateBackup);

  const { counts, sealedHash } = await rewritePlantedTasks(id, repo, fill);
  const cur = arenaInfo(id) ?? plan.arena;
  const info: ArenaInfo = { ...cur, tasks: counts, sealedHash };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(info.id, info.repo, JSON.stringify(info));
  record('arena.built', { arena: info, repair: 'failing-tests', was: { sealedHash: cur.sealedHash } });
  out.sealedHash.to = sealedHash;
  rmSync(progressFile(id), { force: true });
  return out;
}

export function describe(plan: ArenaRepairPlan): string {
  const lines: string[] = [`arena ${plan.arenaId}${plan.arena ? ` (${plan.arena.repo} at ${plan.arena.sha.slice(0, 7)}, ${plan.arena.status}, sealed hash ${plan.arena.sealedHash?.slice(0, 12) ?? 'none'})` : ''}:`];
  if (plan.refused) return [...lines, `  refused: ${plan.refused}`].join('\n');
  const bySplit = (s: string) => plan.tasks.filter((t) => t.split === s).length;
  lines.push(`  to grade again: ${plan.tasks.length} task(s) (breeding ${bySplit('breeding')}, race ${bySplit('race')}, sealed ${bySplit('sealed')}), each with its bug planted in a fresh clone of the base, running "${plan.repo?.checks?.test}"`);
  if (plan.done) lines.push(`  already graded by a stopped --apply: ${plan.done}`);
  const left = plan.tasks.length - plan.done;
  const each = plan.headMs ?? 0;
  lines.push(`  time: about ${Math.round((left * each) / 60_000)} min at the head suite's ${Math.round(each / 1000)} s each, at most ${Math.round((left * mutantCapMs(plan.headMs)) / 60_000)} min at the ${Math.round(mutantCapMs(plan.headMs) / 1000)} s cap`);
  lines.push('  then: the failing tests and output written to each task (arena_tasks, Beagle\'s store, state.json), and the arena\'s sealed hash recomputed');
  for (const s of plan.skipped) lines.push(`  ${s.taskId}: left alone, ${s.why}`);
  if (!plan.tasks.length) lines.push('  Nothing to repair.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, o: { now?: number; signal?: AbortSignal; arenaId?: string } = {}): Promise<number> {
  const apply = args.includes('--apply');
  if (args.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && args.includes('--dry-run'))) {
    log('Usage: repair-arena-tasks [--dry-run | --apply]. A dry run is the default.');
    return 2;
  }
  log(`Data home: ${home()}`);
  const plan = planRepair(o.arenaId);
  log(describe(plan));
  if (!apply) {
    log('\nDry run: nothing run or written. Run again with --apply, the engine stopped, to repair.');
    return 0;
  }
  if (plan.refused) return 1;
  if (!plan.tasks.length) return 0;
  const engineUp = async () => ((await portAnswers(enginePort())) ? `the engine answers on port ${enginePort()}` : null);
  if (await engineUp()) {
    log(`\nRefused: the engine answers on port ${enginePort()}. Stop it first; it races and trains on this arena.`);
    return 1;
  }
  const ctl = new AbortController();
  o.signal?.addEventListener('abort', () => ctl.abort(), { once: true });
  const onInt = () => {
    log('\nStopping after the grade in flight is killed; the next --apply goes on from here.');
    ctl.abort();
  };
  process.once('SIGINT', onInt);
  try {
    const r = await applyRepair(plan, { signal: ctl.signal, log, now: o.now, beforeWrite: engineUp });
    if (r.stopped) {
      log(`\nStopped before writing${r.left[0]?.taskId === '*' ? `: ${r.left[0].why}` : ''}. Nothing in the database changed; the grades so far are kept in ${progressFile(plan.arenaId)}.`);
      return 1;
    }
    for (const l of r.left) log(`${l.taskId}: left as it was, ${l.why}`);
    log(`\nRepaired ${r.filled.length} task(s) (${r.filled.filter((f) => f.split === 'sealed').length} sealed); ${r.left.length} left as they were.`);
    log(`Sealed hash: ${r.sealedHash.from ?? 'none'} > ${r.sealedHash.to ?? 'unchanged'}`);
    if (r.backups.length) log(`Backups:\n  ${r.backups.join('\n  ')}`);
    return 0;
  } finally {
    process.removeListener('SIGINT', onInt);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
