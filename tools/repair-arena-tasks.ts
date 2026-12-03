/**
 * A one-off repair for the planted arena planted-allstreets-palimpsest-f6afca
 * (56 tasks, 12 sealed), built on Nov 21 before b323cc3. A build then read
 * the first 64 KB of the suite's ~460 KB of TAP, so every task names no
 * failing test (`failing: []`, shown as "the test runner named none") and
 * shows the cut head's passing tests. With no targets its grade fell back to
 * "the suite passes".
 *
 * Two steps, so the engine is down for seconds, not hours:
 *
 *   npx tsx tools/repair-arena-tasks.ts                          a dry run: the plan, what the build log answers; writes nothing
 *   npx tsx tools/repair-arena-tasks.ts --grade [--sealed-first] grades every task into the progress file; the engine may run
 *   npx tsx tools/repair-arena-tasks.ts --apply                  writes a complete progress file; the engine stopped
 *
 * --grade reads the database read-only and never writes it, Beagle's store
 * or state.json; it writes only <school>/arenas/<id>/repair-progress.json
 * (after each task, so a stopped --grade goes on where it stopped) and its
 * own log beside it. It runs at the lowest priority (nice 19, which every
 * suite it starts inherits). A task's answer comes first from the build's own
 * log (`logResults`): a grade there whose old 64 KB output gives exactly the
 * output the task holds is that task's run, and the whole of its output, when
 * the log kept all of it, gives the failing tests and output as a grade does
 * now. Every other task's bug is planted again in a fresh clone of the arena's
 * base, in the run root `repair-arena-<id>` (no sweep of the engine's touches
 * it; the base is only read), and the suite runs once under the tool profile
 * exactly as a build grades now (`regradePlanted`). --sealed-first grades the
 * sealed tasks before the rest.
 *
 * --apply refuses while the engine answers on its port, and until every task
 * has its grade. It copies the database, Beagle's store and the build state
 * (state.json) beside themselves, then writes the tasks again from the build
 * state (`rewritePlantedTasks`): only `failing` (input and truth) and `output`
 * change; ids, bugs and splits stay. The arena's `sealedHash` becomes Beagle's
 * hash of the new sealed split, so the next LoRA data build holds these tasks
 * out under the hash a sealed race sees (an adapter whose data was built under
 * the old hash is not scored on this arena). `sealedUses` is kept. A task
 * whose suite did not fail again is left as it was and named. A task that
 * already names failing tests is left alone, so a second run does nothing.
 * No GPU is used: the grade is his npm test.
 */
import { appendFileSync, copyFileSync, createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setPriority } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import type { ArenaInfo, Repo } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { enginePort, MAX_RETURN_BYTES } from '../engine/market/broker.js';
import type { RunLogLine } from '../engine/market/provider.js';
import {
  arenaBase,
  candidatesOf,
  clearGradeRoot,
  gradeDirs,
  headMsOf,
  MAX_OUTPUT,
  mutantCapMs,
  regradePlanted,
  rewritePlantedTasks,
  SUITE_OUTPUT_BYTES,
  suiteOutcome,
  type ArenaTask,
  type PlantedTruth,
  type Regraded,
} from '../engine/school/arenas.js';
import { portAnswers } from './restate-economy.js';

export const ARENA = 'planted-allstreets-palimpsest-f6afca';

/** The run root --grade grades in: under the runs dir (execTool's rule), named so no sweep of the engine's matches it. */
export const repairRoot = (id: string): string => `repair-arena-${id}`;

export interface TaskPlan {
  taskId: string;
  key: string;
  split: ArenaTask['split'];
  truth: PlantedTruth;
  /** What the task shows now: the old build's 64 KB output, cut to its tail. */
  output: string;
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
  /** Tasks the progress file already has a grade for. */
  done: number;
}

/** A task's grade in the progress file: from the build's log, or from a run of its own. */
export type Graded = Regraded & { source: 'log' | 'run' };

const arenaDir = (id: string) => join(paths().school, 'arenas', id);
export const progressFile = (id: string) => join(arenaDir(id), 'repair-progress.json');

export function readProgress(id: string): Record<string, Graded> {
  try {
    return JSON.parse(readFileSync(progressFile(id), 'utf8')) as Record<string, Graded>;
  } catch {
    return {};
  }
}

/** The rows the plan needs, read with a read-only connection: --grade runs beside the engine and writes nothing there. */
function readRows(arenaId: string): { arena: ArenaInfo | null; tasks: ArenaTask[]; repo: (name: string) => Repo | null } {
  const db = new DatabaseSync(paths().db, { readOnly: true });
  try {
    const a = db.prepare('SELECT json FROM arenas WHERE id = ?').get(arenaId) as { json: string } | undefined;
    const tasks = (db.prepare('SELECT json FROM arena_tasks WHERE arena = ? ORDER BY id').all(arenaId) as Array<{ json: string }>).map((r) => JSON.parse(r.json) as ArenaTask);
    const repos = new Map((db.prepare('SELECT full_name, json FROM repos').all() as Array<{ full_name: string; json: string }>).map((r) => [r.full_name, JSON.parse(r.json) as Repo]));
    return { arena: a ? (JSON.parse(a.json) as ArenaInfo) : null, tasks, repo: (n) => repos.get(n) ?? null };
  } finally {
    db.close();
  }
}

/** What the repair would do, read only (the database opened read-only). `sealedFirst` puts the sealed tasks first. */
export function planRepair(arenaId: string = ARENA, o: { sealedFirst?: boolean } = {}): ArenaRepairPlan {
  const rows = readRows(arenaId);
  const plan: ArenaRepairPlan = { arenaId, arena: rows.arena, repo: null, refused: null, tasks: [], skipped: [], headMs: headMsOf(arenaId), done: 0 };
  const a = plan.arena;
  if (!a) return { ...plan, refused: 'no such arena' };
  if (a.kind !== 'planted') return { ...plan, refused: `it is a ${a.kind} arena, not planted` };
  if (a.status !== 'ready' && a.status !== 'spent') return { ...plan, refused: `it is ${a.status}, not ready or spent` };
  plan.repo = rows.repo(a.repo);
  const test = plan.repo?.checks?.test;
  if (!plan.repo || !test) return { ...plan, refused: `${a.repo} is not connected with a test command` };
  if (!existsSync(join(arenaBase(arenaId), '.git'))) return { ...plan, refused: `its base is gone (${arenaBase(arenaId)}); rebuild the arena instead` };
  const kept = new Map(candidatesOf(arenaId).filter((c) => c.state === 'kept').map((c) => [c.key, c]));
  if (kept.size === 0) return { ...plan, refused: 'its build state has no kept bugs' };
  const progress = readProgress(arenaId);
  for (const t of rows.tasks) {
    const key = t.id.slice(arenaId.length + 1);
    const c = kept.get(key);
    if (t.truth.kind !== 'planted' || t.input.kind !== 'planted') plan.skipped.push({ taskId: t.id, why: 'not a planted task' });
    else if (!c) plan.skipped.push({ taskId: t.id, why: 'its bug is not a kept candidate of the build state' });
    else if (t.input.test !== test) plan.skipped.push({ taskId: t.id, why: `its test command (${t.input.test}) is not the repo's now (${test})` });
    else if (t.truth.failing.length > 0) plan.skipped.push({ taskId: t.id, why: 'it already names its failing tests' });
    else {
      plan.tasks.push({ taskId: t.id, key, split: t.split, truth: t.truth, output: t.input.output });
      if (progress[t.id]) plan.done++;
    }
  }
  if (o.sealedFirst) plan.tasks.sort((x, y) => Number(y.split === 'sealed') - Number(x.split === 'sealed'));
  return plan;
}

// ---------------------------------------------------------------- the build's log

/** A stream's text as execTool returns it: each line and its newline while under `cap` bytes, then the truncation note. */
export function cappedText(lines: string[], cap: number): string {
  let text = '';
  let bytes = 0;
  let dropped = 0;
  for (const line of lines) {
    const piece = `${line}\n`;
    const n = Buffer.byteLength(piece);
    if (bytes + n <= cap) {
      text += piece;
      bytes += n;
    } else dropped += n;
  }
  return dropped ? `${text}[palimpsest] output truncated: ${dropped} more bytes not shown\n` : text;
}

/**
 * The tasks the build's own log answers. The log holds each grade's command
 * (`$ <test>`), every line it wrote to each stream while the run's spool had
 * room, and its exit. A grade that exited non-zero within its time, with no
 * line dropped from the log and no engine note added to its stderr, is
 * matched to a task when the output the old build kept of it (the first
 * 64 KB of each stream, scrubbed, cut to its last MAX_OUTPUT characters) is
 * exactly the task's output, and only one grade and one task match; its
 * whole output is then read as a grade reads it now (`suiteOutcome`).
 */
export async function logResults(arenaId: string, tasks: TaskPlan[]): Promise<Map<string, Regraded>> {
  const want = new Map<string, string[]>();
  for (const t of tasks) want.set(t.output, [...(want.get(t.output) ?? []), t.taskId]);
  const found = new Map<string, Regraded[]>();
  const file = join(arenaDir(arenaId), 'log.jsonl');
  if (!existsSync(file) || want.size === 0) return new Map();
  const { runRoot, dir } = gradeDirs(arenaId);
  const dirs = [dir, runRoot];
  type Seg = { at: number; timeoutMs: number; out: string[]; err: string[]; spoiled: boolean };
  let seg: Seg | null = null;
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const raw of rl) {
    let l: RunLogLine;
    try {
      l = JSON.parse(raw) as RunLogLine;
    } catch {
      continue;
    }
    const data = (l.data ?? {}) as { stream?: unknown; stage?: unknown; timeoutMs?: unknown; exit?: { code?: unknown; stage?: unknown } };
    if (l.kind === 'tool' && typeof data.stream === 'string') {
      if (seg) (data.stream === 'stdout' ? seg.out : seg.err).push(l.text);
      continue;
    }
    if (l.kind === 'tool' && l.text.startsWith('$ ')) {
      // a grade the engine never saw end (it stopped mid-grade) is dropped with its lines
      seg = data.stage === 'checks' ? { at: Date.parse(l.at), timeoutMs: Number(data.timeoutMs), out: [], err: [], spoiled: false } : null;
      continue;
    }
    if (!seg) continue;
    if (l.kind === 'engine' && data.exit && typeof data.exit === 'object') {
      const s = seg;
      seg = null;
      const code = data.exit.code;
      const ms = Date.parse(l.at) - s.at;
      if (s.spoiled || typeof code !== 'number' || code === 0 || !(ms < s.timeoutMs)) continue;
      const old = suiteOutcome(cappedText(s.out, MAX_RETURN_BYTES), cappedText(s.err, MAX_RETURN_BYTES), dirs).raw;
      const kept = old.length > MAX_OUTPUT ? old.slice(-MAX_OUTPUT) : old;
      if (!want.has(kept)) continue;
      const now = suiteOutcome(cappedText(s.out, SUITE_OUTPUT_BYTES), cappedText(s.err, SUITE_OUTPUT_BYTES), dirs);
      found.set(kept, [...(found.get(kept) ?? []), { ok: true, ms, failing: now.failing, output: now.output }]);
      continue;
    }
    // a spool that filled drops lines from the log; a process left running adds a note to stderr the log does not hold
    if (l.kind === 'engine' && /^\[palimpsest\] (\d+ bytes of output dropped|\d+ process\(es\) the command started could not be stopped)/.test(l.text)) seg.spoiled = true;
  }
  const out = new Map<string, Regraded>();
  for (const [kept, ids] of want) {
    const runs = found.get(kept) ?? [];
    if (ids.length === 1 && runs.length === 1) out.set(ids[0], runs[0]);
  }
  return out;
}

// ---------------------------------------------------------------- --grade

/**
 * Grades every planned task not yet in the progress file: from the build's
 * log where it answers, else by a run of its own in `repairRoot`. Writes only
 * the progress file and the repair log. Returns how many came from each, and
 * whether it was stopped before the end.
 */
export async function gradeTasks(plan: ArenaRepairPlan, o: { signal?: AbortSignal; log?: (s: string) => void } = {}): Promise<{ fromLog: number; fromRuns: number; stopped: boolean }> {
  const say = o.log ?? (() => {});
  const signal = o.signal ?? new AbortController().signal;
  const res = { fromLog: 0, fromRuns: 0, stopped: false };
  if (plan.refused || !plan.repo) return res;
  const id = plan.arenaId;
  const progress = readProgress(id);
  const save = () => writeFileSync(progressFile(id), JSON.stringify(progress));
  const left = () => plan.tasks.filter((t) => !progress[t.taskId]);

  const logged = await logResults(id, left());
  for (const t of left()) {
    const r = logged.get(t.taskId);
    if (!r) continue;
    progress[t.taskId] = { ...r, source: 'log' };
    res.fromLog++;
    say(`${t.taskId} (${t.split}): from the build's log, ${r.ok ? `${r.failing.length} failing test(s)` : ''}`);
  }
  if (res.fromLog) save();

  const logFile = join(arenaDir(id), 'repair-log.jsonl');
  const log = (l: RunLogLine) => {
    try {
      appendFileSync(logFile, `${JSON.stringify(l)}\n`);
    } catch {
      // best effort
    }
  };
  const todo = left();
  try {
    for (const [i, t] of todo.entries()) {
      if (signal.aborted) break;
      const { kind: _kind, failing: _failing, ...mutant } = t.truth;
      const r = await regradePlanted(id, plan.repo, mutant, plan.headMs, signal, log, repairRoot(id));
      if (!r.ok && r.why === 'stopped') break;
      progress[t.taskId] = { ...r, source: 'run' };
      res.fromRuns++;
      save();
      say(`${i + 1}/${todo.length} ${t.taskId} (${t.split}): ${r.ok ? `${r.failing.length} failing test(s)` : `left as it was: ${r.why}`}, ${Math.round(r.ms / 1000)} s`);
    }
  } finally {
    await clearGradeRoot(id, repairRoot(id));
  }
  res.stopped = left().length > 0;
  return res;
}

// ---------------------------------------------------------------- --apply

function backupSqlite(file: string, to: string): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

export interface Applied {
  /** Why nothing was written, or null. */
  refused: string | null;
  filled: Array<{ taskId: string; split: string; failing: number }>;
  left: Array<{ taskId: string; why: string }>;
  sealedHash: { from: string | null; to: string | null };
  backups: string[];
}

/** Writes a complete progress file: backs up, rewrites the tasks, puts the new sealed hash on the arena. Seconds. */
export async function applyRepair(plan: ArenaRepairPlan, o: { now?: number } = {}): Promise<Applied> {
  const now = o.now ?? Date.now();
  const out: Applied = { refused: null, filled: [], left: [], sealedHash: { from: plan.arena?.sealedHash ?? null, to: null }, backups: [] };
  if (plan.refused || !plan.arena || !plan.repo) return { ...out, refused: plan.refused ?? 'no arena' };
  const id = plan.arenaId;
  const progress = readProgress(id);
  const missing = plan.tasks.filter((t) => !progress[t.taskId]);
  if (missing.length) return { ...out, refused: `${missing.length} of ${plan.tasks.length} task(s) have no grade yet; run --grade first` };

  const fill = new Map<string, { failing: string[]; output: string }>();
  for (const t of plan.tasks) {
    const r = progress[t.taskId];
    if (r.ok) {
      fill.set(t.key, { failing: r.failing, output: r.output });
      out.filled.push({ taskId: t.taskId, split: t.split, failing: r.failing.length });
    } else out.left.push({ taskId: t.taskId, why: r.why });
  }
  if (fill.size === 0) return out;

  const dbBackup = `${paths().db}.before-arena-repair-${now}`;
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

  const { counts, sealedHash } = await rewritePlantedTasks(id, plan.repo, fill);
  const row = openDb().prepare('SELECT json FROM arenas WHERE id = ?').get(id) as { json: string } | undefined;
  const cur = row ? (JSON.parse(row.json) as ArenaInfo) : plan.arena;
  const info: ArenaInfo = { ...cur, tasks: counts, sealedHash };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(info.id, info.repo, JSON.stringify(info));
  record('arena.built', { arena: info, repair: 'failing-tests', was: { sealedHash: cur.sealedHash } });
  out.sealedHash.to = sealedHash;
  rmSync(progressFile(id), { force: true });
  return out;
}

// ---------------------------------------------------------------- the command

export function describe(plan: ArenaRepairPlan, fromLog: number | null = null): string {
  const lines: string[] = [`arena ${plan.arenaId}${plan.arena ? ` (${plan.arena.repo} at ${plan.arena.sha.slice(0, 7)}, ${plan.arena.status}, sealed hash ${plan.arena.sealedHash?.slice(0, 12) ?? 'none'})` : ''}:`];
  if (plan.refused) return [...lines, `  refused: ${plan.refused}`].join('\n');
  const bySplit = (s: string) => plan.tasks.filter((t) => t.split === s).length;
  lines.push(`  to grade: ${plan.tasks.length} task(s) (breeding ${bySplit('breeding')}, race ${bySplit('race')}, sealed ${bySplit('sealed')}), running "${plan.repo?.checks?.test}"`);
  if (plan.done) lines.push(`  already in the progress file: ${plan.done}`);
  if (fromLog !== null) lines.push(`  answered by the build's log: ${fromLog}`);
  const runs = plan.tasks.length - plan.done - (fromLog ?? 0);
  const each = plan.headMs ?? 0;
  const cap = mutantCapMs(plan.headMs);
  lines.push(`  --grade (the engine may run): ${runs} suite run(s), about ${Math.round((runs * each) / 60_000)} min at the head suite's ${Math.round(each / 1000)} s each, at most ${Math.round((runs * cap) / 60_000)} min at the ${Math.round(cap / 1000)} s cap`);
  lines.push("  --apply (the engine stopped): the failing tests and output written to each task (arena_tasks, Beagle's store, state.json) and the sealed hash recomputed, in seconds");
  for (const s of plan.skipped) lines.push(`  ${s.taskId}: left alone, ${s.why}`);
  if (!plan.tasks.length) lines.push('  Nothing to repair.');
  return lines.join('\n');
}

const USAGE = 'Usage: repair-arena-tasks [--dry-run | --grade [--sealed-first] | --apply]. A dry run is the default.';

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, o: { now?: number; signal?: AbortSignal; arenaId?: string } = {}): Promise<number> {
  const modes = args.filter((a) => a === '--dry-run' || a === '--grade' || a === '--apply');
  const sealedFirst = args.includes('--sealed-first');
  if (args.some((a) => !['--dry-run', '--grade', '--apply', '--sealed-first'].includes(a)) || modes.length > 1 || (sealedFirst && modes[0] !== '--grade' && modes.length)) {
    log(USAGE);
    return 2;
  }
  const mode = modes[0] ?? '--dry-run';
  log(`Data home: ${home()}`);
  const plan = planRepair(o.arenaId, { sealedFirst });

  if (mode === '--dry-run') {
    const left = plan.tasks.filter((t) => !readProgress(plan.arenaId)[t.taskId]);
    log(describe(plan, plan.refused ? null : (await logResults(plan.arenaId, left)).size));
    log('\nDry run: nothing run or written. --grade next (the engine may run), then --apply with the engine stopped.');
    return 0;
  }

  if (mode === '--grade') {
    log(describe(plan));
    if (plan.refused) return 1;
    try {
      // the lowest priority, which every suite it starts inherits: the engine and his Mac come first
      setPriority(19);
    } catch {
      // best effort
    }
    const ctl = new AbortController();
    o.signal?.addEventListener('abort', () => ctl.abort(), { once: true });
    const onInt = () => {
      log('\nStopping: the grade in flight is killed; the next --grade goes on from here.');
      ctl.abort();
    };
    process.once('SIGINT', onInt);
    try {
      const r = await gradeTasks(plan, { signal: ctl.signal, log });
      log(`\n${r.fromLog} from the build's log, ${r.fromRuns} graded by a run. Kept in ${progressFile(plan.arenaId)}.`);
      if (r.stopped) {
        log('Stopped before the end: run --grade again to go on.');
        return 1;
      }
      log('Every task has its grade: stop the engine and run --apply.');
      return 0;
    } finally {
      process.removeListener('SIGINT', onInt);
    }
  }

  log(describe(plan));
  if (plan.refused) return 1;
  if (!plan.tasks.length) return 0;
  if (await portAnswers(enginePort())) {
    log(`\nRefused: the engine answers on port ${enginePort()}. Stop it first; it races and trains on this arena.`);
    return 1;
  }
  const r = await applyRepair(plan, { now: o.now });
  if (r.refused) {
    log(`\nRefused: ${r.refused}. Nothing was written.`);
    return 1;
  }
  for (const l of r.left) log(`${l.taskId}: left as it was, ${l.why}`);
  log(`\nRepaired ${r.filled.length} task(s) (${r.filled.filter((f) => f.split === 'sealed').length} sealed); ${r.left.length} left as they were.`);
  log(`Sealed hash: ${r.sealedHash.from ?? 'none'} > ${r.sealedHash.to ?? 'unchanged'}`);
  if (r.backups.length) log(`Backups:\n  ${r.backups.join('\n  ')}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
