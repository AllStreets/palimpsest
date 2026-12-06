/**
 * The main CI watch (Dec 6): each market-on repo's default branch, read from
 * GitHub's checks on a slow pace, and said plainly on the Brief while it is
 * red.
 *
 * AllStreets/loom's GitHub CI had been broken on main for weeks and nobody
 * knew: GitHub retired the macos-14 runner, so every run was cancelled
 * before it started (its check runs' annotation: "The configuration
 * 'macos-14-arm64-us-default' is not supported"). He found out only when a
 * city PR showed "4 cancelled checks" and he could not tell why. The city
 * gates its own merges on GitHub's checks (ci-gate.ts) and watches Vercel
 * after its merges (deploy-watch.ts), but nothing read a default branch by
 * itself.
 *
 * Every scheduler tick, at most MAIN_CI_PER_TICK repos are read, each at
 * most every MAIN_CI_EVERY_MS (the first reads MAIN_CI_FIRST_MS after the
 * engine starts): connected, market on, and with workflow files at the
 * default branch's tip in the mirror. A read takes the tip (branchTip) and
 * its checks (headChecks), read only. Red, each failing check run's
 * annotations say why:
 * - "configuration '...' is not supported": `runner-retired`, the machine
 *   type GitHub no longer runs, named;
 * - anything else: `failing`, the failing checks named (and a retired runner
 *   named too when only some checks were cancelled by it).
 * A run that asks for a person (action_required) or is stale is not red here,
 * though the merge gate still holds on it.
 * `main-ci.red { repo, sha, branch, failing, reason: { kind, words, runners } }`
 * is recorded once per (repo, sha, kind), however often that sha is read;
 * `main-ci.green { repo, sha, why }` once when a repo last read red reads
 * green, or has no workflows or no checks any more.
 * A read GitHub cannot answer records nothing and is tried again after
 * MAIN_CI_RETRY_MS; an annotation it cannot answer leaves that run's reason
 * unknown and the red is still recorded. The scheduler runs the watch in the
 * background, one read in flight at most, so a slow read never holds a tick. The Brief (brief.ts) shows a row per repo whose latest
 * entry is red, until it reads green.
 */
import type { Repo } from '../../shared/types.js';
import { emit } from '../events.js';
import { getRunner } from '../exec.js';
import { branchTip, checkAnnotations, failedRuns, headChecks } from '../github.js';
import { cachedHasWorkflows, workflowFiles } from '../guild/ci.js';
import { query, record, type LedgerEntry } from '../ledger.js';
import { mirrorDir, mirrorReadEnv, syncMirror } from '../mirror.js';
import { listRepos } from '../repos.js';
import { list } from './ci-gate.js';

/** How often each repo's default branch is read. */
export const MAIN_CI_EVERY_MS = 6 * 3_600_000;
/** How long after the engine starts the first reads come, so a restart's own work goes first. */
export const MAIN_CI_FIRST_MS = 2 * 60_000;
/** How soon a read GitHub could not answer, or checks still running, is tried again. */
export const MAIN_CI_RETRY_MS = 30 * 60_000;
/** Repos read in one tick at most: each read is a few gh calls, and the tick serves runs too. */
export const MAIN_CI_PER_TICK = 1;
/** Failing check runs whose annotations are read at most, per read. */
const MAX_ANNOTATED = 10;

const SHA = /^[0-9a-f]{40}$/;

export type MainCiKind = 'runner-retired' | 'failing';

/** The data a `main-ci.red` carries. */
export interface MainCiRed {
  repo: string;
  sha: string;
  branch: string;
  failing: string[];
  reason: { kind: MainCiKind; words: string; runners?: string[] };
  at: string;
}

/** When each repo may be read next. */
const nextRead = new Map<string, number>();
/** Whether each repo has workflow files at its latest read sha, from the mirror: one entry per repo. */
const workflowsAt = new Map<string, { sha: string; has: boolean }>();
let startedAt: number | null = null;

/** Forgets every repo's pace and the engine's start (tests). */
export function resetMainCi(): void {
  nextRead.clear();
  workflowsAt.clear();
  startedAt = null;
}

/** The repos the watch reads: connected and market on. */
export function watchedRepos(): Repo[] {
  return listRepos().filter((r) => r.connected && r.market);
}

/** The short name of a runner configuration: macos-14 for 'macos-14-arm64-us-default', else the configuration itself. */
export function runnerLabel(configuration: string): string {
  const m = /^(macos|ubuntu|windows)-(\d+(?:\.\d+)?|latest)\b/i.exec(configuration.trim());
  return (m ? `${m[1]}-${m[2]}` : configuration.trim()).slice(0, 60);
}

const RETIRED = /configuration '([^']+)' is not supported/i;

/** A failing check run as classify reads it: its annotations' messages, or null when they could not be read. */
export interface ReadRun {
  name: string;
  conclusion: string;
  messages: string[] | null;
}

/**
 * Why a red default branch is red, in plain words. A run counts as cancelled
 * by a retired runner only when GitHub cancelled it and its annotations say
 * the configuration is not supported. Only when every failing check is such
 * a run do the words say every check is cancelled before it starts; a mix
 * names the failing checks and adds a sentence naming the retired runner. A
 * run whose annotations could not be read is a reason unknown: its check is
 * still named, so a red main is never hidden.
 */
export function classify(failing: string[], runs: ReadRun[]): MainCiRed['reason'] {
  const retired = runs.filter((r) => r.conclusion === 'cancelled' && (r.messages ?? []).some((m) => RETIRED.test(m)));
  const runners = [...new Set(retired.flatMap((r) => (r.messages ?? []).map((m) => RETIRED.exec(m)?.[1]).filter((c): c is string => !!c)).map(runnerLabel))];
  const named = runners.join(', ');
  const left = [...failing];
  for (const r of retired) {
    const i = left.indexOf(r.name);
    if (i >= 0) left.splice(i, 1);
  }
  if (runners.length && failing.length > 0 && left.length === 0) {
    return {
      kind: 'runner-retired',
      words: `GitHub no longer runs this repo's CI machine type (${named}), so every check is cancelled before it starts. The workflow's runs-on needs a newer one.`,
      runners,
    };
  }
  const words = `${failing.length === 1 ? 'This check fails' : 'These checks fail'}: ${list(failing)}.`;
  if (!runners.length) return { kind: 'failing', words };
  return { kind: 'failing', words: `${words} GitHub no longer runs the CI machine type (${named}) some of them need, so those are cancelled before they start.`, runners };
}

/** The latest red or green entry of `repo`, or null when the watch never read it red. */
export function mainCiState(repo: string): LedgerEntry | null {
  return query({ kind: ['main-ci.red', 'main-ci.green'] }).filter((e) => (e.data as { repo?: unknown }).repo === repo).at(-1) ?? null;
}

/** The repos whose default branch last read red, each with that entry's data. */
export function redRepos(): MainCiRed[] {
  const latest = new Map<string, LedgerEntry>();
  for (const e of query({ kind: ['main-ci.red', 'main-ci.green'] })) {
    const repo = (e.data as { repo?: unknown }).repo;
    if (typeof repo === 'string') latest.set(repo, e);
  }
  return [...latest.values()].filter((e) => e.kind === 'main-ci.red').map((e) => e.data as MainCiRed);
}

/** Whether a red of this kind at this sha is already on the ledger. */
function recorded(repo: string, sha: string, kind: MainCiKind): boolean {
  return query({ kind: 'main-ci.red' }).some((e) => {
    const d = e.data as Partial<MainCiRed>;
    return d.repo === repo && d.sha === sha && d.reason?.kind === kind;
  });
}

/**
 * The tip of the repo's default branch in the mirror after a fetch, and
 * whether it has workflow files there: null when the mirror cannot say (the
 * read waits). No gh call is made here, so a repo with no workflows is never
 * read on GitHub.
 */
async function workflowsAtTip(r: Repo): Promise<{ sha: string; has: boolean } | null> {
  try {
    await syncMirror(r.fullName);
  } catch {
    // the mirror as it is may still say
  }
  const rev = await getRunner()('git', ['-C', mirrorDir(r.fullName), 'rev-parse', '--verify', '--quiet', `refs/heads/${r.defaultBranch}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
  const sha = rev.stdout.trim();
  if (rev.code !== 0 || !SHA.test(sha)) return null;
  const mem = workflowsAt.get(r.fullName);
  const known = mem?.sha === sha ? mem.has : cachedHasWorkflows(r.fullName, sha);
  const has = known ?? (await workflowFiles(r.fullName, sha)).length > 0;
  // Only the latest sha per repo is kept.
  workflowsAt.set(r.fullName, { sha, has });
  return { sha, has };
}

/** A conclusion that fails the merge gate but is not red for this watch: it asks for a person, or is out of date. */
const NOT_RED = new Set(['action_required', 'stale']);

/** Clears a repo last read red, once: its checks pass, or it has none to read any more. */
function clear(r: Repo, sha: string, at: string, why: 'green' | 'no-workflows' | 'no-checks'): void {
  if (mainCiState(r.fullName)?.kind !== 'main-ci.red') return;
  const data = { repo: r.fullName, sha, branch: r.defaultBranch, why, at };
  record('main-ci.green', data);
  emit('main-ci.green', data);
}

export type MainCiRead = 'red' | 'green' | 'pending' | 'none' | 'skipped';

/**
 * One read of `r`'s default branch: `skipped` when it has no workflow files,
 * else the checks' state, with a red recorded (once per sha and kind). A
 * repo last read red that now reads green, skipped or none is cleared once
 * (`main-ci.green`). Throws when the tip, the checks or the failing runs
 * cannot be read (nothing is recorded then); an annotation that cannot be
 * read only leaves its run's reason unknown.
 */
export async function readMainCi(r: Repo, now: number = Date.now()): Promise<MainCiRead> {
  const tip = await workflowsAtTip(r);
  if (tip === null) throw new Error(`the mirror could not name the tip of ${r.defaultBranch}`);
  const at = new Date(now).toISOString();
  if (!tip.has) {
    clear(r, tip.sha, at, 'no-workflows');
    return 'skipped';
  }
  const sha = await branchTip(r.fullName, r.defaultBranch);
  const checks = await headChecks(r.fullName, sha);
  if (checks.state === 'none') {
    clear(r, sha, at, 'no-checks');
    return 'none';
  }
  let failing: string[] = [];
  let runs: Awaited<ReturnType<typeof failedRuns>> = [];
  if (checks.state === 'red') {
    runs = await failedRuns(r.fullName, sha);
    // headChecks names the failing runs and statuses; the statuses are what is left once every failed run is taken out.
    const statuses = [...checks.failing];
    for (const run of runs) {
      const i = statuses.indexOf(run.name);
      if (i >= 0) statuses.splice(i, 1);
    }
    runs = runs.filter((run) => !NOT_RED.has(run.conclusion));
    failing = [...runs.map((run) => run.name), ...statuses];
  }
  if (!failing.length) {
    if (checks.pending.length) return 'pending';
    clear(r, sha, at, 'green');
    return 'green';
  }
  const read: ReadRun[] = [];
  for (const run of runs.slice(0, MAX_ANNOTATED)) {
    let messages: string[] | null;
    try {
      messages = (await checkAnnotations(r.fullName, run.id)).map((a) => a.message);
    } catch (err) {
      // A 403 or 404 that never goes away must not hide a red main: the run's reason is unknown, its check still named.
      console.warn(`palimpsest: could not read the annotations of ${r.fullName}'s check ${run.name}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
      messages = null;
    }
    read.push({ name: run.name, conclusion: run.conclusion, messages });
  }
  const reason = classify(failing, read);
  if (recorded(r.fullName, sha, reason.kind)) return 'red';
  const data: MainCiRed = { repo: r.fullName, sha, branch: r.defaultBranch, failing, reason, at };
  record('main-ci.red', data);
  emit('main-ci.red', data);
  return 'red';
}

/** The watch's tick: the most overdue watched repos that are due, read at their own pace. The scheduler calls it every tick. */
export async function watchMainCi(now: number = Date.now()): Promise<void> {
  if (startedAt === null) startedAt = now;
  if (now < startedAt + MAIN_CI_FIRST_MS) return;
  const due = watchedRepos()
    .filter((r) => now >= (nextRead.get(r.fullName) ?? 0))
    .sort((a, b) => (nextRead.get(a.fullName) ?? 0) - (nextRead.get(b.fullName) ?? 0))
    .slice(0, MAIN_CI_PER_TICK);
  for (const r of due) {
    // Set before the read, so a read that throws is not tried again every tick.
    nextRead.set(r.fullName, now + MAIN_CI_RETRY_MS);
    try {
      const read = await readMainCi(r, now);
      if (read !== 'pending') nextRead.set(r.fullName, now + MAIN_CI_EVERY_MS);
    } catch (err) {
      console.warn(`palimpsest: could not read GitHub's checks on ${r.fullName}'s ${r.defaultBranch}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    }
  }
}
