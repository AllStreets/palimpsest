/**
 * Baselines (ruling 12) and the harness proposal (ruling 23).
 *
 * "No previously passing test fails" is measured against the repo's own
 * checks at the run's base commit. A baseline is computed once per sha in
 * its own run root, `<home>/runs/baseline-<repoSlug>-<sha7>`, under a tool
 * profile generated for that root: a fresh clone at the sha, the install
 * (egress to the repo's registries only), then every configured check
 * (egress allows nothing). The result is cached in `baselines`; a baseline
 * whose install failed, that was stopped, or that holds a check refused or
 * out of time, is never cached, so a failure of the city's own is never
 * taken for a preexisting one.
 *
 * After the configured checks, the CI steps of the repo's workflows at the
 * sha (ci.ts) run the same way. A baseline cached before CI steps were read
 * has them run once on their own (a fresh clone and install, the CI steps
 * only) and added to it, so its tests are not run again.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import type { CheckResult, Job, Repo } from '../../shared/types.js';
import { openDb } from '../db.js';
import { paths } from '../home.js';
import { record } from '../ledger.js';
import { forgetRun, reapRun } from '../market/broker.js';
import { startEgress, type Egress } from '../market/egress.js';
import { installDeps as defaultInstallDeps, type InstallDeps, type RunContext } from '../market/install.js';
import { proposeHarnessJob } from '../market/jobs.js';
import type { RunLogLine } from '../market/provider.js';
import { createRunDir, engineGit, removeRunDir } from '../market/worktree.js';
import { CHECK_ORDER, checkCapMs, runCheck } from './checks.js';
import { cachedCiSteps, ciCapMs, ciStepsAt, runCiStep } from './ci.js';

/** The run id (and run root name) of `fullName`'s baseline at `sha`. */
export function baselineRunId(fullName: string, sha: string): string {
  return `baseline-${fullName.replace('/', '__')}-${sha.slice(0, 7)}`;
}

/** The cached baseline of `fullName` at `sha`, or null. */
export function cachedBaseline(fullName: string, sha: string): CheckResult[] | null {
  const row = openDb().prepare('SELECT json FROM baselines WHERE repo = ? AND sha = ?').get(fullName, sha) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as CheckResult[]) : null;
}

/**
 * The newest cached baseline of `fullName` at any sha, or null: what sizes a
 * check's time cap (checks.ts checkCapMs) where the run's own base commit has
 * none yet, so a suite that has grown past 15 minutes can still get a baseline.
 */
export function latestBaseline(fullName: string): CheckResult[] | null {
  const row = openDb().prepare('SELECT json FROM baselines WHERE repo = ? ORDER BY rowid DESC LIMIT 1').get(fullName) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as CheckResult[]) : null;
}

/** Forgets every cached baseline of `fullName` (its checks changed, so they no longer say what passed). */
export function clearBaselines(fullName: string): void {
  openDb().prepare('DELETE FROM baselines WHERE repo = ?').run(fullName);
}

export interface BaselineOptions {
  /** The caller's signal (the run's): an abort stops the baseline's commands and caches nothing. */
  signal?: AbortSignal;
  /** Where the baseline's log lines go besides its own `log.jsonl`. */
  log?: (line: RunLogLine) => void;
  /** The install stage (default installDeps). */
  installDeps?: InstallDeps;
}

const inFlight = new Map<string, Promise<CheckResult[]>>();

/** How long after trying a baseline's CI steps the engine leaves them be, whatever came of it. */
export const CI_RETRY_MS = 24 * 60 * 60_000;

/** Notes that `fullName`'s CI steps at `sha` were tried at `at`, so a failed try is not repeated on every baseline call. */
export function markCiTried(fullName: string, sha: string, at: number = Date.now()): void {
  openDb().prepare('INSERT OR REPLACE INTO ci_tried (repo, sha, at) VALUES (?, ?, ?)').run(fullName, sha, at);
}

/**
 * Whether a cached baseline still lacks its CI steps: the workflows at the
 * sha were never read, or they hold steps and the baseline ran none of them
 * (it was cached before CI steps were read, or a run of them was stopped).
 * A try at most once a day: a mirror that cannot be read, or steps that
 * never answer, do not cost a clone and an install on every call.
 */
export function needsCiSteps(repo: Repo, sha: string, cached: CheckResult[], now: number = Date.now()): boolean {
  if (!repo.checks) return false;
  const steps = cachedCiSteps(repo.fullName, sha);
  if (steps !== null && (steps.length === 0 || cached.some((c) => c.name === 'ci'))) return false;
  const tried = openDb().prepare('SELECT at FROM ci_tried WHERE repo = ? AND sha = ?').get(repo.fullName, sha) as { at: number } | undefined;
  return !tried || now - tried.at >= CI_RETRY_MS;
}

class Stopped extends Error {
  constructor() {
    super('The baseline was stopped.');
  }
}

/**
 * The repo's checks at `sha`: the install result, then each configured
 * check in CHECK_ORDER. From the cache when there; else computed on a fresh
 * run root and cached. Rejects when `signal` aborts.
 */
export function baseline(repo: Repo, sha: string, opts: BaselineOptions = {}): Promise<CheckResult[]> {
  const cached = cachedBaseline(repo.fullName, sha);
  // A baseline from before CI steps were read gets them once; nothing else of it runs again.
  if (cached && !needsCiSteps(repo, sha, cached)) return Promise.resolve(cached);
  if (opts.signal?.aborted) return Promise.reject(new Stopped());
  const key = `${repo.fullName}@${sha}`;
  const running = inFlight.get(key);
  if (running) {
    // A joiner never inherits another caller's stop: when the first run is stopped and
    // the joiner's own signal is live, it computes the baseline itself.
    return running.catch((err: unknown) => {
      if (err instanceof Stopped && !opts.signal?.aborted) return baseline(repo, sha, opts);
      throw err;
    });
  }
  const p = compute(repo, sha, opts, cached).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function compute(repo: Repo, sha: string, opts: BaselineOptions, kept: CheckResult[] | null = null): Promise<CheckResult[]> {
  const checks = repo.checks;
  if (!checks) return [];
  const signal = opts.signal ?? new AbortController().signal;
  const runId = baselineRunId(repo.fullName, sha);
  const runRoot = join(paths().runs, runId);
  const logFile = join(runRoot, 'log.jsonl');
  const log = (line: RunLogLine) => {
    try {
      appendFileSync(logFile, `${JSON.stringify(line)}\n`);
    } catch {
      // the log is best effort; the results are what is kept
    }
    opts.log?.(line);
  };
  const stopped = () => {
    if (signal.aborted) throw new Stopped();
  };

  // A root left by an engine that stopped part way is cleared first.
  if (existsSync(join(runRoot, 'repo'))) {
    await reapRun(runRoot);
    removeRunDir(runId);
  }
  let egress: Egress | null = null;
  try {
    const { dir } = await createRunDir(repo, runId, `palimpsest/baseline-${sha.slice(0, 7)}`, { signal }).catch((err: unknown) => {
      stopped();
      throw err;
    });
    stopped();
    const co = await engineGit(dir, ['checkout', '--quiet', '--detach', sha]);
    if (co.code !== 0) throw new Error(`The baseline could not check out ${sha.slice(0, 7)}: ${co.stderr.trim()}`);
    log({ at: new Date().toISOString(), kind: 'engine', text: `baseline of ${repo.fullName} at ${sha}` });
    egress = await startEgress(runId, log);
    stopped();

    const ctx: RunContext = { runId, runRoot, dir, log, signal, egress };
    const install = await (opts.installDeps ?? defaultInstallDeps)(ctx, repo);
    stopped();
    const results: CheckResult[] = kept ? kept.filter((c) => c.name !== 'ci') : [install];
    if (!kept) record('check.done', { runId, baseline: true, repo: repo.fullName, sha, check: install });
    // Without its dependencies no check says anything about the repo: nothing is cached.
    if (install.status === 'fail') return kept ?? results;

    egress.setStage('checks', []);
    // Each check's cap comes from the repo's newest baseline at another sha (none: 15 minutes).
    const prior = latestBaseline(repo.fullName);
    for (const name of kept ? [] : CHECK_ORDER) {
      const command = checks[name];
      if (!command) continue;
      // The test check keeps the names that passed, so a later failure of one can be told flaky (inspect.ts).
      const r = await runCheck(ctx, name, command, log, { capMs: checkCapMs(name, prior), keepPassing: true });
      stopped();
      results.push(r);
      const { passingTests: _passing, ...shown } = r;
      record('check.done', { runId, baseline: true, repo: repo.fullName, sha, check: shown });
    }
    // The CI steps of the workflows at this sha. One that never answered is left out, so the head never
    // runs it against nothing; the rest of the baseline is still cached.
    markCiTried(repo.fullName, sha);
    const steps = await ciStepsAt(repo.fullName, sha, checks);
    stopped();
    for (const [i, step] of (steps ?? []).entries()) {
      const was = prior?.find((c) => c.name === 'ci' && c.ciStep?.id === step.id);
      const r = await runCiStep(ctx, step, i, ciCapMs(was), log);
      stopped();
      record('check.done', { runId, baseline: true, repo: repo.fullName, sha, check: r });
      if (!r.inconclusive) results.push(r);
    }
    // A check refused by the guard or ended by its time cap never answered: kept, a later real failure
    // would read as preexisting. Such a baseline is returned for this run and computed again next time.
    if (results.some((r) => r.inconclusive)) return results;
    openDb()
      .prepare('INSERT OR REPLACE INTO baselines (repo, sha, json) VALUES (?, ?, ?)')
      .run(repo.fullName, sha, JSON.stringify(results));
    return results;
  } finally {
    try {
      await egress?.close();
    } catch {
      // best effort; the port registry entry goes with it
    }
    try {
      if (existsSync(runRoot)) await reapRun(runRoot);
    } catch (err) {
      console.warn(`palimpsest: reaping baseline ${runId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    forgetRun(runId);
    removeRunDir(runId);
  }
}

/**
 * Proposes "Add a baseline test and build harness" (ruling 23) when the
 * repo's detected checks have no test or no build command. The proposal
 * waits for his click; the key rule (`HARNESS_KEY`, `keyTaken`) returns the
 * job already posted, dismissed or merged under it, so a re-analysis never
 * doubles it and a merged harness is not proposed again by itself. Null
 * when the repo's market is off, checks are not detected yet or both exist.
 */
export function ensureHarnessProposal(repo: Repo): Job | null {
  // A repo connected with its market off only trains the Institute: no job is ever worked there, so it is
  // offered none (Dec 6: nine private repos he never meant to open each carried a harness proposal).
  // Turning its market on proposes it then (patchRepo).
  if (!repo.market) return null;
  const c = repo.checks;
  if (!c) return null;
  if (c.test && c.build) return null;
  return proposeHarnessJob(repo);
}
