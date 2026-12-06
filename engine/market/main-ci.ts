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
 * - anything else: `failing`, the failing checks named.
 * `main-ci.red { repo, sha, branch, failing, reason: { kind, words, runners } }`
 * is recorded once per (repo, sha, kind), however often that sha is read;
 * `main-ci.green { repo, sha }` once when a repo last read red reads green.
 * A read GitHub cannot answer records nothing and is tried again after
 * MAIN_CI_RETRY_MS. The Brief (brief.ts) shows a row per repo whose latest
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
/** Whether a repo has workflow files at a sha, as read from the mirror. */
const workflowsAt = new Map<string, boolean>();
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

/** Why a red default branch is red, in plain words, from its failing checks and their annotations' messages. */
export function classify(failing: string[], messages: string[]): MainCiRed['reason'] {
  const runners = [...new Set(messages.map((m) => RETIRED.exec(m)?.[1]).filter((c): c is string => !!c).map(runnerLabel))];
  if (runners.length) {
    const named = runners.join(', ');
    return {
      kind: 'runner-retired',
      words: `GitHub no longer runs this repo's CI machine type (${named}), so every check is cancelled before it starts. The workflow's runs-on needs a newer one.`,
      runners,
    };
  }
  return { kind: 'failing', words: `${failing.length === 1 ? 'This check fails' : 'These checks fail'}: ${list(failing)}.` };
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
 * Whether the repo has workflow files at its default branch, read from the
 * mirror after a fetch: null when the mirror cannot say (the read waits).
 * No gh call is made here, so a repo with no workflows is never read on GitHub.
 */
async function hasWorkflows(r: Repo): Promise<boolean | null> {
  try {
    await syncMirror(r.fullName);
  } catch {
    // the mirror as it is may still say
  }
  const rev = await getRunner()('git', ['-C', mirrorDir(r.fullName), 'rev-parse', '--verify', '--quiet', `refs/heads/${r.defaultBranch}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
  const sha = rev.stdout.trim();
  if (rev.code !== 0 || !SHA.test(sha)) return null;
  const key = `${r.fullName}@${sha}`;
  const known = workflowsAt.get(key) ?? cachedHasWorkflows(r.fullName, sha);
  if (known !== null && known !== undefined) return known;
  const has = (await workflowFiles(r.fullName, sha)).length > 0;
  workflowsAt.set(key, has);
  return has;
}

export type MainCiRead = 'red' | 'green' | 'pending' | 'none' | 'skipped';

/**
 * One read of `r`'s default branch: `skipped` when it has no workflow files,
 * else the checks' state, with a red recorded
 * (once per sha and kind) or a green after a red. Throws when GitHub cannot
 * be read; nothing is recorded then.
 */
export async function readMainCi(r: Repo, now: number = Date.now()): Promise<MainCiRead> {
  const has = await hasWorkflows(r);
  if (has === null) throw new Error(`the mirror could not name the tip of ${r.defaultBranch}`);
  if (!has) return 'skipped';
  const sha = await branchTip(r.fullName, r.defaultBranch);
  const checks = await headChecks(r.fullName, sha);
  const at = new Date(now).toISOString();
  if (checks.state === 'green') {
    if (mainCiState(r.fullName)?.kind === 'main-ci.red') {
      const data = { repo: r.fullName, sha, branch: r.defaultBranch, at };
      record('main-ci.green', data);
      emit('main-ci.green', data);
    }
    return 'green';
  }
  if (checks.state !== 'red') return checks.state;
  // Every annotation read before anything is recorded: a read that fails halfway records nothing.
  const messages: string[] = [];
  for (const run of (await failedRuns(r.fullName, sha)).slice(0, MAX_ANNOTATED)) {
    for (const a of await checkAnnotations(r.fullName, run.id)) messages.push(a.message);
  }
  const reason = classify(checks.failing, messages);
  if (recorded(r.fullName, sha, reason.kind)) return 'red';
  const data: MainCiRed = { repo: r.fullName, sha, branch: r.defaultBranch, failing: checks.failing, reason, at };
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
