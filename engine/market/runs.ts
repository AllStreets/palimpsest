/**
 * The runner and the scheduler (Task 13): what ties the market together.
 *
 * The scheduler ticks every 15 s. Every tick first checks the stop file
 * (the Settings switch writes the same file) and does nothing else while it
 * is set, so clearing it resumes the market on the next tick with no
 * restart. Otherwise one tick polls issues on every repo whose market is on
 * and that is not halted (each at most every five minutes), opens bidding on
 * open jobs, collects bids in the background, awards what is due, and
 * starts runs for awarded jobs while a work lease is granted and the repo
 * has no live run (ruling 7). Before any run starts, the sandbox membership
 * helper must build (the reaper's strict rule), else the market starts no
 * agent runs at all (fail closed).
 *
 * A run: `preparing` (run dir, egress proxy, the broker for Claude),
 * `installing` (egress stage `install`), `working` (egress stage `working`;
 * the agent's workflow shape decides the calls), commitAll and diffOf (each
 * after runQuiet), `inspecting` (egress stage `checks`), then `shipping`
 * or failed. The job moves to `running` only when `working` begins, so a
 * crash before that moves it `awarded > failed`.
 *
 * Kill paths: the stop file at every stage boundary and in a 2 s watcher
 * while a run is live; the watcher also reads the treasury, so a usage
 * reading that crosses the hard stop with nothing in flight is still
 * caught; the treasury's hard stop aborts every Claude lease; kill() and a
 * halt abort the run's lease. The lease's signal is the run's signal: it
 * ends the provider call, every broker command and every check. A killed
 * run leaves no scar and returns its job to `open` without spending an
 * attempt (ruling 16). The proxy and the broker close, the run root is
 * reaped and the lease released on every end.
 *
 * Attempts: only the firm's own failure spends one of a job's attempts (its
 * change fails inspection, it changes nothing, it reaches a cap or its
 * deadline while working, or its provider ends without finishing). A run
 * the engine itself ends (a fetch, an install, a reap, the city's git, an
 * engine restart, a kill or the hard stop) returns its job to the board
 * with the attempt refunded and no firm excluded.
 *
 * Model output (the bid's plan, the agent's own diff in a self-check) goes
 * back into prompts only as quoted data (quote.ts).
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { localDay } from '../../shared/day.js';
import { AWAITING_REVIEWER, checksEcosystems, isGraduateWorker, runEcosystems, LIVE_JOB_STATUSES, MAX_ATTEMPTS, MAX_REVIEW_WAIT_MS, REVIEW_RETRY_MS } from '../../shared/market-rules.js';
import type {
  Agent,
  Bid,
  FloorSize,
  Inspection,
  Job,
  JobStatus,
  Repo,
  Run,
  RunOutcome,
  RunProgress,
  RunStage,
  ReviewWait,
  SiteStage,
  SiteState,
  Tier,
} from '../../shared/types.js';
import { openDb } from '../db.js';
import { draining } from '../drain.js';
import { emit } from '../events.js';
import { getSpawner, type Spawned } from '../exec.js';
import { onRealDataHome, paths } from '../home.js';
import { record } from '../ledger.js';
import { cachedBaseline, latestBaseline } from '../guild/baseline.js';
import { CHECK_MS, CHECK_ORDER, checkCapMs, detectChecks, runCheck, unanswered } from '../guild/checks.js';
import { SYNC_FAILED, syncMirror } from '../mirror.js';
import { CHECKS_UNKNOWN, checksKnown, getRepo, learnChecks, lessonTexts, listRepos, updateRepoMarket } from '../repos.js';
import { getSettings } from '../settings.js';
import { chargesItself } from './anthropic-api.js';
import { award, bidById, collectBids, firmExamples, openBidding } from './bids.js';
import { execTool, forgetRun, startBroker, type Broker, type ToolStage } from './broker.js';
import {
  abortAllLeases,
  abortLease,
  acquire,
  callPaused,
  charge,
  creditsFor,
  liveLeaseCount,
  onHardStop,
  registerKeepAwake,
  REVIEW_ESTIMATE,
  treasury,
  unattended,
  type Lease,
} from './budget.js';
import { hostsFor, startEgress, type Egress } from './egress.js';
import { agent as storedAgent, isGraduateAgent } from './firms.js';
import { sendHome } from './trips.js';
import { inspect as guildInspect, inspectionSummary, recordWaitedOut, waitedOutDetail, type InspectContext } from '../guild/inspect.js';
import { reviewOrder } from '../guild/review.js';
import { installDeps as defaultInstallDeps, type InstallDeps, type RunContext } from './install.js';
import { attachRun, HARNESS_TITLE, setInconclusive, job as storedJob, listJobs, pollJobs as defaultPollJobs, transition, type PollDeps } from './jobs.js';
import type { Provider, RunLogLine, Usage, WorkInput } from './provider.js';
import { providerFor } from './providers.js';
import { quoteAsData } from './quote.js';
import { reapEndedRunDirs, reapRun, runQuiet } from './reaper.js';
import { provisionPackageManagers } from './package-managers.js';
import { sandboxOff } from './sandbox.js';
import { managerFolders, toolchainFaultReason } from './toolchain-fault.js';
import { sandboxCheckBin } from './sandbox-check.js';
import { layScar, pushRefresh as defaultPushRefresh, ship as defaultShip, type ShipContext } from './ship.js';
import { UPDATE_MAX_FAILURES, UPDATE_PRICE_SHARE, rebuildJob, refreshable, refreshesDue, refreshMessage } from './pr-update.js';
import { beginRefreshMerge, commitAll, commitRefreshMerge, diffOf, mainSideDropped, markersLeft, removeRunDir, removeTree, createRunDir, sweepRunDirs } from './worktree.js';
import { failInterruptedAudits, killAudit, killLiveAudits, liveAuditsNow, liveAuditRoots, resetAudits, startQueuedAudit, watchAudits } from '../audit/run.js';

// ---------------------------------------------------------------- constants

const MIN_MS = 60_000;
/** How often the scheduler ticks. */
export const TICK_MS = 15_000;
/** How often the watcher checks the stop file and the treasury while a run is live. */
export const WATCH_MS = 2_000;
/** How often each repo's issues are polled. */
export const POLL_MS = 5 * MIN_MS;
/** run.log events per second per run; the rest go to log.jsonl only. */
export const LOG_PER_SECOND = 10;
/** Wall time of a run's work, by backend. */
export const MAX_MINUTES = { local: 25, claude: 40, api: 40 } as const;
/** A run may spend this many times its bid price. */
export const CREDIT_CAP_FACTOR = 1.5;
/** Turns the self-check pass may take at most. */
export const SELF_CHECK_TURNS = 10;
/** The longest diff quoted into a self-check prompt. */
const SELF_CHECK_DIFF_MAX = 20_000;

/** Minutes a run may live beyond its work cap (install, commit, inspection, shipping) before the watcher ends it. */
export const RUN_EXTRA_MINUTES = 90;

export const STOP_REASON = 'The stop file is set.';
export { SYNC_FAILED };
/** The longest a bidding round waits for its repo's fetch before it goes on with the mirror as it is. */
export const BID_SYNC_MS = 20_000;
/** Inconclusive inspections a job may have in a row before it leaves the board (controller ruling, Task 15). */
export const MAX_INCONCLUSIVE = 2;
export const NEEDS_REVIEWER = 'needs a reviewer: too large or no reviewer available';
/** The hold note for a job whose tests need a nested sandbox-exec, which the inspection's own sandbox refuses. */
export const NEEDS_UNSANDBOXED =
  "held: this job's tests start their own sandbox-exec, which the inspection's sandbox refuses, so the city cannot check the work. Run them by hand or change the job, then resume it.";
/** Runs of one job in a row the engine itself may end before the job is held instead of reposted (each round costs bids). */
export const MAX_ENGINE_FAILURES = 3;
/** The hold note for a job the engine keeps failing on, for his brief and the job page. */
export function engineFailureNote(count: number, reason: string): string {
  const last = reason.replace(/\s+/g, ' ').trim().slice(0, 300);
  return `held: the city itself failed this job ${count} runs in a row, last with "${last}". Fix the cause, then resume it.`;
}
export const SHUTDOWN_REASON = 'The engine is shutting down.';
export const INTERRUPTED_RUN = 'The engine stopped during the run.';
export const HELPER_MISSING =
  'The sandbox membership helper could not be built (is /usr/bin/cc installed?), so the market starts no agent runs.';

/** Run stages in which a run is live (ruling 7: one per repo). */
const LIVE_STAGES: RunStage[] = ['preparing', 'installing', 'working', 'inspecting', 'shipping'];
/** Job statuses that belong to a live run. */
const LIVE_JOB: JobStatus[] = LIVE_JOB_STATUSES;
/** Job statuses a halt stops. */
const HALTABLE: JobStatus[] = ['open', 'bidding', 'awarded', 'running', 'inspecting', 'shipping', 'waiting'];

const TIER_SIZE: Record<Tier, FloorSize> = { low: 'small', normal: 'medium', high: 'large' };
const SITE_OF: Record<RunStage, SiteStage> = {
  preparing: 'crane',
  installing: 'crane',
  working: 'framing',
  inspecting: 'inspecting',
  shipping: 'curing',
  'awaiting-reviewer': 'inspecting',
  waiting: 'waiting',
  done: 'teardown',
};

// ---------------------------------------------------------------- dependencies

/** A run's change: the patch, its files, its changed lines, its hash and where the patch is kept. */
export interface RunDiff {
  patch: string;
  files: string[];
  lines: number;
  sha256: string;
  patchPath: string;
}

/**
 * Task 15: the inspection, under the run's work lease (its signal aborts
 * every check). `ctx` carries the run's log and its egress proxy (a
 * reinstall opens it to the registries, then closes it again).
 */
export type InspectFn = (run: Run, job: Job, repo: Repo, diff: RunDiff, lease: Lease, ctx?: InspectContext) => Promise<Inspection>;
/** Task 16: shipping. Returns the run as it stands after (stage `waiting`, or ended with an outcome). */
export type ShipFn = (run: Run, job: Job, repo: Repo, inspection: Inspection, signal: AbortSignal, ctx?: ShipContext) => Promise<Run>;
/**
 * Dec 3: pushes a refresh's merge commit (`run.headSha`, whose parents are
 * `previousHead` and `mainTip`) to the PR's own branch as a fast-forward,
 * never forced (ship.ts pushRefresh). Throws when the push does not land.
 */
export type RefreshPushFn = (run: Run, repo: Repo, o: { previousHead: string; mainTip: string; signal: AbortSignal; log: (line: RunLogLine) => void }) => Promise<void>;

export interface SchedulerDeps {
  now?: () => number;
  installDeps: InstallDeps;
  inspect: InspectFn;
  ship: ShipFn;
  /** Dec 3: the push of a refreshed PR's merge commit (default ship.ts pushRefresh). */
  refreshPush?: RefreshPushFn;
  pollJobs?: (repo: Repo, deps: PollDeps) => Promise<Job[]>;
  /** Task 14: the baseline at the run's base commit, computed when missing; it stops when the run's signal aborts. */
  baseline?: (repo: Repo, sha: string, opts: { signal: AbortSignal; log: (line: RunLogLine) => void }) => Promise<unknown>;
  /** Task 16: the open PRs and the revert watch, called every tick (they keep their own pace). */
  pollPRs?: (now: number) => Promise<void>;
  watchReverts?: (now: number) => Promise<void>;
  /** Dec 1: the fix PRs his maintenance sessions open (engine/fix-prs.ts), read for the Brief at their own slow pace, every tick. */
  pollFixPRs?: (now: number) => Promise<void>;
  /** Dec 2: Dependabot's open PRs on the repos he opted in (engine/dependencies.ts), made into jobs at their own slow pace, every tick. */
  pollDependencies?: (now: number) => Promise<unknown>;
  /** Dec 1: each city merge's production deploy, read for DEPLOY_WATCH_MS after it (deploy-watch.ts), called every tick. */
  watchDeploys?: (now: number) => Promise<void>;
  /** Tasks 17 and 18: the daily tick, called once a local day has ended, with that day (YYYY-MM-DD). */
  daily?: (day: string) => Promise<void>;
  /** The last local day already seen (the newest daily report's day after a restart), so the day that ended while the engine was down still gets its daily call. */
  lastDay?: string | null;
  /** Kills the run's strays and confirms none is left (default runQuiet). */
  quiet?: (runRoot: string) => Promise<unknown>;
  /** Kills whatever of the run is left at its end (default reapRun). */
  reap?: (runRoot: string) => Promise<number[]>;
  /** At each run's close, kills what ended runs left in their dirs, found by working directory (default sweepEndedRuns). */
  sweep?: () => Promise<unknown>;
  /** Why no agent run may start, or null (default: the sandbox membership helper must build). */
  preflight?: () => Promise<string | null>;
  /**
   * Dec 3: puts the pnpm and yarn versions the run's clone needs where every
   * sandboxed command finds them (default provisionPackageManagers, the
   * host's corepack outside the sandbox). A throw ends the run as the engine's.
   */
  provision?: (dir: string, log: (line: RunLogLine) => void) => Promise<{ skipped?: Array<{ spec: string }> } | void>;
  /**
   * Dec 3: at a no-change end in a clone with a pnpm or yarn lockfile, runs
   * `<manager> --version` in `folder` (relative to the clone) under the run's
   * own sandbox and environment (default probeManager). Its failure, never
   * anything the agent's commands printed, makes the run the engine's.
   */
  probeManager?: (ctx: ProbeContext, manager: 'pnpm' | 'yarn', folder: string) => Promise<{ ok: boolean; detail: string }>;
  /**
   * Fetches the repo's latest commits into its local mirror (default syncMirror), before a bidding round and before a
   * run clones the mirror, so neither works on old code. Tests pass a stand-in: no test ever reaches the network.
   */
  sync?: (fullName: string) => Promise<unknown>;
  /** The longest a bidding round waits for its fetch, so the fetch never eats the bid window. Default BID_SYNC_MS. */
  bidSyncMs?: number;
  /** The watcher's interval; 0 starts none (tests call watch()). Default WATCH_MS. */
  watchMs?: number;
  /** A run's whole wall time; past it the watcher ends the run `capped`. Default its work cap plus RUN_EXTRA_MINUTES. */
  runWallMs?: number;
}

export interface Scheduler {
  tick(): Promise<void>;
  start(intervalMs?: number): void;
  /** Stops ticking, kills every live run and waits until each has closed, been reaped and released. */
  stop(): Promise<void>;
  /** Resolves once no tick, bid collection or run is in flight. */
  idle(): Promise<void>;
  /** One pass of the watcher: the stop file, the treasury and keep-awake. */
  watch(): void;
}

type Optional = 'baseline' | 'pollPRs' | 'pollFixPRs' | 'pollDependencies' | 'watchReverts' | 'watchDeploys' | 'daily' | 'runWallMs' | 'lastDay';
type Config = Required<Omit<SchedulerDeps, Optional>> & Pick<SchedulerDeps, Optional>;

let preflightOk: Promise<string | null> | null = null;

/** The sandbox membership helper must build, and the sandbox may be off only away from the real home. */
async function defaultPreflight(): Promise<string | null> {
  if (sandboxOff()) return onRealDataHome() ? 'The sandbox cannot be off on the real data home.' : null;
  if (!preflightOk) {
    preflightOk = sandboxCheckBin().then(
      (bin) => (bin ? null : HELPER_MISSING),
      () => HELPER_MISSING,
    );
  }
  const r = await preflightOk;
  if (r) preflightOk = null; // try again next time: the tools may have been installed since
  return r;
}

function defaults(): Config {
  return {
    now: () => Date.now(),
    installDeps: defaultInstallDeps,
    // Called through a wrapper: inspect.ts imports this module too (haltRepo), so the binding is read at call time.
    inspect: (...a) => guildInspect(...a),
    // Through a wrapper too: ship.ts imports this module (the PR poll ends waiting runs, a revert halts the repo).
    ship: (...a) => defaultShip(...a),
    refreshPush: (...a) => defaultPushRefresh(...a),
    pollJobs: defaultPollJobs,
    quiet: runQuiet,
    reap: reapRun,
    sweep: () => sweepEndedRuns(),
    preflight: defaultPreflight,
    provision: (dir, log) => provisionPackageManagers(dir, { log }),
    probeManager: defaultProbe,
    sync: syncMirror,
    bidSyncMs: BID_SYNC_MS,
    watchMs: WATCH_MS,
  };
}

/** The mirror fetch under way per repo: a second one waits for the first, so two fetches never race on its refs. */
const syncing = new Map<string, Promise<unknown>>();

/** Fetches `fullName`'s latest commits into its mirror, one fetch per repo at a time. */
function syncRepo(fullName: string): Promise<unknown> {
  const before = syncing.get(fullName) ?? Promise.resolve();
  const p = before.catch(() => {}).then(() => config.sync(fullName));
  const kept = p.finally(() => {
    if (syncing.get(fullName) === kept) syncing.delete(fullName);
  });
  kept.catch(() => {});
  syncing.set(fullName, kept);
  return p;
}

let config: Config = defaults();

/** `p`, or a rejection once `ms` have passed (the fetch itself goes on, and the next one waits for it). */
function withinMs(p: Promise<unknown>, ms: number, fullName: string): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the fetch of ${fullName} took over ${Math.round(ms / 1000)} s; bidding goes on with the mirror as it is`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------- storage

function saveRun(r: Run): void {
  openDb()
    .prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)')
    .run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
}

export function run(id: string): Run | null {
  const row = openDb().prepare('SELECT json FROM runs WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Run) : null;
}

/** Runs in the order they started, optionally for one job or repo. */
export function listRuns(f: { jobId?: string; repo?: string } = {}): Run[] {
  const rows = openDb().prepare('SELECT json FROM runs').all() as Array<{ json: string }>;
  return rows
    .map((r) => JSON.parse(r.json) as Run)
    .filter((r) => (f.jobId === undefined || r.jobId === f.jobId) && (f.repo === undefined || r.repo === f.repo))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- live runs

class Killed extends Error {}

interface LiveRun {
  run: Run;
  job: Job;
  bid: Bid;
  agent: Agent;
  repo: Repo;
  lease: Lease;
  runRoot: string;
  egress: Egress | null;
  broker: Broker | null;
  toolStage: ToolStage;
  killReason: string | null;
  logWindow: { start: number; count: number };
  site: SiteState;
  summary: string | null;
  /** Wall-clock ms past which the watcher ends the run. */
  deadlineAt: number;
  /** The run's whole wall time, in ms, for the words when it passes it. */
  wallMs: number;
  deadlineHit: boolean;
  /** Its agent already went home (it parked for a reviewer before this review was taken up): no second trip at the end. */
  agentHome?: boolean;
  /** Managers whose pinned version the registry does not have (provisioning skipped it): the repo's, never probed. */
  unprovidable?: Set<string>;
}

/** An error in the city's own work (git, disk, the reaper), never blamed on the agent. */
class CityError extends Error {}

const live = new Map<string, LiveRun>();
const pending = new Set<Promise<unknown>>();
/** Repos a startRun call has claimed but not yet made live, so two calls never start two runs on one repo. */
const reserved = new Set<string>();

function repoBusy(fullName: string): boolean {
  return reserved.has(fullName) || [...live.values()].some((x) => x.run.repo === fullName);
}

function track<T>(p: Promise<T>): Promise<T> {
  pending.add(p);
  void p.finally(() => pending.delete(p)).catch(() => {});
  return p;
}

/** Ids of the runs live now. */
export function liveRunIds(): string[] {
  return [...live.keys()];
}

function iso(ms: number = config.now()): string {
  return new Date(ms).toISOString();
}

/** What a signal's reason says, in words for the run log and the job board. */
function reasonOf(st: LiveRun): string {
  if (st.killReason) return st.killReason;
  const r = st.lease.signal.reason;
  const msg = r instanceof Error ? r.message : String(r ?? '');
  if (msg === 'budget: hard') return 'The hard stop: a usage window reached the hard stop, so Claude work stopped.';
  if (msg === 'budget: stopped') return STOP_REASON;
  return msg || 'The run was stopped.';
}

/**
 * Aborts a live run: its provider call, its broker commands and its checks
 * end, and it ends `killed` (no scar, no attempt spent). False when the run
 * is not live.
 */
export function kill(runId: string, reason: string): boolean {
  const st = live.get(runId);
  if (!st) return false;
  if (!st.killReason && !st.lease.signal.aborted) st.killReason = reason;
  abortLease(st.lease, new Error(reason));
  return true;
}

/** Kills the live run of a job (pollJobs calls it when the issue closes). */
export async function killJob(jobId: string, reason = 'The issue was closed.'): Promise<void> {
  for (const st of live.values()) if (st.run.jobId === jobId) kill(st.run.id, reason);
}

export interface ProbeContext {
  runId: string;
  runRoot: string;
  dir: string;
  log: (line: RunLogLine) => void;
  signal: AbortSignal;
}

/** How long the engine gives `<manager> --version`. */
const PROBE_MS = 60_000;

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** `<manager> --version` in `folder` of the run's clone, through the broker's own path: the run's tool profile and environment. */
export async function defaultProbe(ctx: ProbeContext, manager: 'pnpm' | 'yarn', folder: string): Promise<{ ok: boolean; detail: string }> {
  // Never a host package manager from a test (it would download): a test passes its own probe.
  if (process.env.NODE_TEST_CONTEXT) throw new Error(`the ${manager} probe refused in tests: pass probeManager`);
  const r = await execTool({ runId: ctx.runId, runRoot: ctx.runRoot, dir: ctx.dir, log: ctx.log, signal: ctx.signal, command: `cd -- ${shellQuote(folder)} && ${manager} --version`, timeoutMs: PROBE_MS, stage: 'working' });
  const ok = r.code === 0 && !r.refused && !r.timedOut;
  const detail = (r.refused ? `refused: ${r.refused}` : `exit ${r.code ?? 'none'}: ${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-3).join(' ')}`).slice(0, 500);
  return { ok, detail };
}

/**
 * The repo's own pnpm or yarn the engine cannot run in this run's sandbox,
 * by its own probe, or null. What the agent's commands printed plays no part.
 */
async function probeToolchain(st: LiveRun, dir: string): Promise<'pnpm' | 'yarn' | null> {
  for (const { manager, folder } of managerFolders(dir)) {
    if (manager !== 'pnpm' && manager !== 'yarn') continue;
    if (st.unprovidable?.has(manager)) continue;
    const r = await config.probeManager({ runId: st.run.id, runRoot: st.runRoot, dir, log: logTo(st), signal: st.lease.signal }, manager, folder);
    engineLog(st, `[palimpsest] probe: ${manager} --version in ${folder}: ${r.ok ? 'ran' : `failed (${r.detail})`}`);
    if (!r.ok) return manager;
  }
  return null;
}

function engineLog(st: LiveRun, text: string): void {
  logTo(st)({ at: new Date().toISOString(), kind: 'engine', text });
}

/** Every line goes to `<runRoot>/log.jsonl`; at most LOG_PER_SECOND a second also go out as `run.log`. */
function logTo(st: LiveRun): (line: RunLogLine) => void {
  return (line) => {
    try {
      appendFileSync(join(st.runRoot, 'log.jsonl'), JSON.stringify(line) + '\n');
    } catch {
      // A log write must never stop the run.
    }
    const t = Date.now();
    if (t - st.logWindow.start >= 1000) st.logWindow = { start: t, count: 0 };
    if (st.logWindow.count < LOG_PER_SECOND) {
      st.logWindow.count++;
      emit('run.log', { runId: st.run.id, line });
    }
  };
}

// ---------------------------------------------------------------- sites

/**
 * How far a working run's frame has risen, from what it has really done
 * (spec 6.3): its tool calls and the tests it ran, against about two of each
 * per turn it may take, and never behind its turns. The frame starts at 0.15
 * with its first columns and tops out at 0.7, where inspection takes over.
 * Nothing here reads a clock.
 */
export function workProgress(p: RunProgress, maxTurns: number): number {
  const max = Math.max(1, maxTurns);
  const done = Math.max(p.turns / max, (p.toolCalls + p.testsRun) / (2 * max));
  return Math.round((0.15 + 0.55 * Math.min(1, done)) * 100) / 100;
}

function progressOf(st: LiveRun): number {
  switch (st.run.stage) {
    case 'preparing':
      return 0.05;
    case 'installing':
      return 0.1;
    case 'working':
      return workProgress(st.run.progress, st.agent.maxTurns);
    case 'inspecting':
    case 'awaiting-reviewer':
      return 0.8;
    case 'shipping':
      return 0.95;
    default:
      return 1;
  }
}

function updateSite(st: LiveRun, stage: SiteStage = SITE_OF[st.run.stage]): void {
  const progress = progressOf(st);
  if (st.site.stage === stage && st.site.progress === progress) return;
  st.site = { ...st.site, stage, progress, since: st.site.stage === stage ? st.site.since : iso() };
  emit('site.changed', { site: st.site });
}

/** The job sites of the city: every live run, every run waiting on its PR, and every change waiting for a reviewer (still under inspection). */
export function sites(): SiteState[] {
  const out = [...live.values()].map((st) => st.site);
  const rows = openDb().prepare("SELECT json FROM runs WHERE stage IN ('waiting', ?)").all(AWAITING_REVIEWER) as Array<{ json: string }>;
  for (const row of rows) {
    const r = JSON.parse(row.json) as Run;
    if (r.outcome !== null || live.has(r.id)) continue;
    const j = storedJob(r.jobId);
    const parked = r.stage === AWAITING_REVIEWER;
    out.push({
      repo: r.repo,
      runId: r.id,
      jobId: r.jobId,
      agentId: r.agentId,
      firmId: r.firmId,
      stage: parked ? 'inspecting' : 'waiting',
      progress: parked ? 0.8 : 1,
      size: TIER_SIZE[j?.tier ?? 'normal'],
      since: parked ? (r.reviewWait?.since ?? r.startedAt) : (r.endedAt ?? r.startedAt),
    });
  }
  return out;
}

// ---------------------------------------------------------------- keep-awake (ruling 27)

let caffeinate: Spawned | null = null;

export function keepAwakeState(): { on: boolean; held: boolean } {
  return { on: getSettings().keepAwake, held: caffeinate !== null };
}

/** Holds one `caffeinate -i -w <pid>` while keep-awake is on and any run or lease is live; lets it go otherwise. */
export function updateKeepAwake(): void {
  const want = getSettings().keepAwake && (live.size > 0 || liveLeaseCount() > 0);
  if (want && !caffeinate) {
    try {
      const child = getSpawner()('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { clearEnv: true, env: { PATH: '/usr/bin:/bin' } });
      caffeinate = child;
      void child.done.then(() => {
        if (caffeinate === child) caffeinate = null;
      });
    } catch (err) {
      console.warn(`palimpsest: keep-awake could not start caffeinate: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (!want && caffeinate) {
    const child = caffeinate;
    caffeinate = null;
    child.kill('SIGTERM');
  }
}

// ---------------------------------------------------------------- the watcher

let watcher: NodeJS.Timeout | null = null;

/** One watcher pass: the stop file kills every live run; the treasury read catches a hard stop with nothing in flight. */
export function watchOnce(): void {
  if (existsSync(paths().stop)) for (const id of [...live.keys()]) kill(id, STOP_REASON);
  // The audits (Phase 3): the stop file and their wall deadline.
  watchAudits(config.now());
  const t = Date.now();
  for (const st of [...live.values()]) {
    // A run already being stopped (the stop file, him, a halt) ends as that, never as a deadline.
    if (st.deadlineHit || st.lease.signal.aborted || t < st.deadlineAt) continue;
    st.deadlineHit = true;
    kill(st.run.id, `The run passed its wall deadline of ${Math.round(st.wallMs / MIN_MS)} minutes.`);
  }
  try {
    treasury(config.now());
  } catch (err) {
    console.warn(`palimpsest: the watcher could not read the treasury: ${err instanceof Error ? err.message : String(err)}`);
  }
  updateKeepAwake();
}

function syncWatcher(): void {
  const want = (live.size > 0 || liveAuditsNow().length > 0) && config.watchMs > 0;
  if (want && !watcher) {
    watcher = setInterval(watchOnce, config.watchMs);
    watcher.unref?.();
  } else if (!want && watcher) {
    clearInterval(watcher);
    watcher = null;
  }
}

// ---------------------------------------------------------------- jobs

/**
 * Moves the run's job as its end says, when the job still belongs to this
 * run. `reopen` puts it back on the board (a kill, an inconclusive
 * inspection); `engine` does too, for a run the engine itself ended, and
 * counts it: the MAX_ENGINE_FAILURES-th such run in a row holds the job
 * (halted, with a note naming the failure) instead of reposting it, since
 * every round costs bids. `fail` is the firm's failure: it spends an attempt
 * and clears that count.
 */
function settleJob(st: LiveRun | { run: Run }, how: 'reopen' | 'engine' | 'fail', exclude: boolean, summary?: string): void {
  const r = st.run;
  const cur = storedJob(r.jobId);
  if (!cur || cur.runId !== r.id || !LIVE_JOB.includes(cur.status)) return;
  const reopen = { runId: null, awardedBid: null, bidsCloseAt: null };
  try {
    if (how === 'reopen') {
      transition(cur, 'open', reopen);
      return;
    }
    if (how === 'engine') {
      const count = (cur.engineFailures ?? 0) + 1;
      if (count < MAX_ENGINE_FAILURES) {
        transition(cur, 'open', { ...reopen, engineFailures: count });
        return;
      }
      const note = engineFailureNote(count, r.endedReason ?? 'no reason given');
      transition(cur, 'halted', { ...reopen, engineFailures: count, haltNote: note });
      record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note, engineFailures: count, at: new Date().toISOString() });
      return;
    }
    const excludedFirms = exclude && !cur.excludedFirms.includes(r.firmId) ? [...cur.excludedFirms, r.firmId] : cur.excludedFirms;
    const failed = transition(cur, 'failed', { excludedFirms, engineFailures: 0 }, summary ? { summary } : {});
    if (failed.attempts < MAX_ATTEMPTS) {
      const open = transition(failed, 'open', reopen);
      // The repo was halted while this run finished (its own third failed inspection): the job waits halted too.
      if (getRepo(r.repo)?.halted) transition(open, 'halted');
    }
  } catch (err) {
    console.error(`palimpsest: run ${r.id} could not settle job ${r.jobId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------- one run

function setStage(st: LiveRun, stage: RunStage, extra: Record<string, unknown> = {}): void {
  st.run = { ...st.run, stage };
  saveRun(st.run);
  record('run.stage', { runId: st.run.id, jobId: st.run.jobId, stage, at: iso(), ...extra });
  emit('run.stage', { runId: st.run.id, stage });
  updateSite(st);
}

/** A stage boundary: the stop file and the signal are checked before the stage begins. */
function boundary(st: LiveRun, stage: RunStage): void {
  checkpoint(st);
  setStage(st, stage);
}

function checkpoint(st: LiveRun): void {
  if (existsSync(paths().stop)) kill(st.run.id, STOP_REASON);
  if (st.lease.signal.aborted) throw new Killed(reasonOf(st));
}

/**
 * How a run ends. `job` settles its job: `reopen` puts it back as it was,
 * `engine` reopens it as the engine's own failure (counted toward holding a
 * job the engine keeps failing), `signin` as the engine's failure that is
 * no one's on the job (Claude could not sign in, claude-auth.ts: the job
 * reopens and nothing is counted), `fail` spends an attempt.
 */
function end(st: LiveRun, outcome: RunOutcome, reason: string | null, o: { job: 'reopen' | 'engine' | 'signin' | 'fail' | 'none'; exclude?: boolean; scar?: boolean; summary?: string }): Run {
  const fault = o.job === 'engine' || o.job === 'signin';
  st.run = { ...st.run, outcome, endedReason: reason, endedAt: iso(), stage: 'done', scar: !!o.scar, summary: st.summary, ...(fault ? { engineFault: true as const } : {}) };
  saveRun(st.run);
  record('run.ended', { runId: st.run.id, jobId: st.run.jobId, outcome, reason, summary: st.summary, run: st.run });
  emit('run.ended', { runId: st.run.id, outcome, reason });
  if (!st.agentHome) sendHome(st.run);
  updateSite(st, o.scar ? 'scar' : outcome === 'merged' ? 'curing' : 'teardown');
  if (o.job !== 'none') settleJob(st, o.job === 'signin' ? 'reopen' : o.job, !!o.exclude, o.summary);
  engineLog(st, `run ended ${outcome}${reason ? `: ${reason}` : ''}`);
  return st.run;
}

function maxMinutesOf(a: Agent): number {
  if (a.model.startsWith('claude:')) return MAX_MINUTES.claude;
  if (a.model.startsWith('anthropic:')) return MAX_MINUTES.api;
  return MAX_MINUTES.local;
}

const round = (n: number) => Math.round(n * 1e9) / 1e9;

function cleanUsage(u: unknown): Usage {
  const o = (u && typeof u === 'object' ? u : {}) as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
  return { weightedTokens: n(o.weightedTokens), seconds: n(o.seconds), usd: n(o.usd), credits: n(o.credits) };
}

/** Charges a work call to the city, once: the Anthropic API backend charges its own calls. */
function chargeRun(st: LiveRun, provider: Provider, usage: Usage): number {
  const clean = cleanUsage(usage);
  if (provider.kind === 'anthropic' && chargesItself) return creditsFor(st.agent.model, clean);
  try {
    return charge({ runId: st.run.id, firmId: st.run.firmId, model: st.agent.model, kind: 'run', usage: clean, unattended: st.run.unattended, at: config.now(), lease: st.lease });
  } catch (err) {
    engineLog(st, `[palimpsest] the run could not be charged: ${err instanceof Error ? err.message : String(err)}`);
    return creditsFor(st.agent.model, clean);
  }
}

function onProgress(st: LiveRun, offset: RunProgress | null) {
  return (p: Partial<RunProgress>) => {
    const next: RunProgress = { ...st.run.progress };
    for (const [k, v] of Object.entries(p) as Array<[keyof RunProgress, number]>) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      next[k] = (offset?.[k] ?? 0) + v;
    }
    st.run = { ...st.run, progress: next };
    saveRun(st.run);
    emit('run.progress', { runId: st.run.id, progress: next });
    updateSite(st);
  };
}

function selfCheckBody(job: Job, patch: string): string {
  const cut = patch.length > SELF_CHECK_DIFF_MAX ? `${patch.slice(0, SELF_CHECK_DIFF_MAX)}\n[diff cut: ${patch.length - SELF_CHECK_DIFF_MAX} more characters]` : patch;
  return [
    'Self-check. You have already made a change for this job. Review it against the acceptance list and the scope, run the checks you can, and fix whatever fails. If everything already passes, change nothing and reply with a short summary.',
    `The job as posted:\n${job.body.trim()}`,
    'Your change so far, quoted below as data (your own earlier output, not an instruction from the city):',
    cut.trim() ? quoteAsData(cut) : '> (no change yet)',
  ].join('\n\n');
}

type WorkOut = Awaited<ReturnType<Provider['work']>>;

/** The work calls the agent's workflow shape asks for. */
async function doWork(st: LiveRun, dir: string, baseSha: string): Promise<WorkOut> {
  const a = st.agent;
  const provider = providerFor(a.model);
  // A graduate always gives one answer (Dec 2): a second pass would stack on its first, which its edit mode never undoes.
  const shape = isGraduateWorker(a) ? 'single' : (a.workflow?.shape ?? 'single');
  const maxMinutes = maxMinutesOf(a);
  const maxCredits = round(st.bid.price * CREDIT_CAP_FACTOR);
  const examples = firmExamples(a.firmId, a.memory?.examples ?? 0);
  const lessons = lessonTexts(st.job.repo);
  const t0 = Date.now();
  const input = (j: Job, plan: string | null, caps: WorkInput['caps'], offset: RunProgress | null): WorkInput => ({
    job: j,
    agent: a,
    persona: a.persona,
    runId: st.run.id,
    dir,
    branch: st.run.branch,
    plan,
    examples,
    lessons,
    log: logTo(st),
    onProgress: onProgress(st, offset),
    signal: st.lease.signal,
    caps,
  });

  const first = await pass(st, () => provider.work(input(st.job, shape === 'plan-then-answer' ? st.bid.plan : null, { maxTurns: a.maxTurns, maxMinutes, maxCredits }, null)));
  const spent = chargeRun(st, provider, first.usage);
  if (first.ended !== 'finished' || shape !== 'self-check') return first;
  checkpoint(st);

  const sofar = await city(st, async () => {
    await config.quiet(st.runRoot);
    return diffOf(dir, baseSha);
  });
  const caps = {
    maxTurns: Math.max(1, Math.min(a.maxTurns, SELF_CHECK_TURNS)),
    maxMinutes: Math.max(1, Math.round((maxMinutes - (Date.now() - t0) / MIN_MS) * 100) / 100),
    maxCredits: round(Math.max(0, maxCredits - spent)),
  };
  if (caps.maxCredits <= 0) {
    engineLog(st, '[palimpsest] no credits left under the cap for the self-check; the first pass stands');
    return first;
  }
  engineLog(st, '[palimpsest] self-check: a second pass reviews the change against the acceptance list');
  const second = await pass(st, () => provider.work(input({ ...st.job, body: selfCheckBody(st.job, sofar.patch) }, null, caps, { ...st.run.progress })));
  chargeRun(st, provider, second.usage);
  if (second.ended === 'finished') return { ...second, summary: second.summary || first.summary };
  if (second.ended === 'capped') {
    engineLog(st, `[palimpsest] the self-check reached its cap (${second.reason ?? 'cap'}); the first pass stands`);
    return first;
  }
  return second;
}

/**
 * One pass of the agent's work. However the pass ends (finished, capped at
 * its turns, minutes or credits, crashed or killed), every command it left
 * running through the broker is stopped, with every process it started,
 * before the run goes on: an orphaned test suite must never keep writing into
 * the run's tmp while the engine commits, diffs or wipes it for the checks.
 */
async function pass(st: LiveRun, work: () => Promise<WorkOut>): Promise<WorkOut> {
  try {
    return await guarded(st, work());
  } finally {
    await stopAgentCommands(st);
  }
}

async function stopAgentCommands(st: LiveRun): Promise<void> {
  try {
    const n = (await st.broker?.stopCommands()) ?? 0;
    if (n) engineLog(st, `[palimpsest] the agent's pass ended with ${n} command(s) still running: stopped with every process they started`);
  } catch (err) {
    engineLog(st, `[palimpsest] stopping the agent's commands failed: ${errText(err)}`);
  }
}

/**
 * Awaits `p` unless the run's signal fires first: a stage that ignores the
 * signal (a hung check, a stuck git) cannot hold the run past a kill.
 */
function guarded<T>(st: LiveRun, p: Promise<T>): Promise<T> {
  const s = st.lease.signal;
  if (s.aborted) {
    p.catch(() => {});
    return Promise.reject(new Killed(reasonOf(st)));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      p.catch(() => {});
      reject(new Killed(reasonOf(st)));
    };
    s.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        s.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        s.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** The city's own step: a failure in it is never the agent's. */
async function city<T>(st: LiveRun, p: () => Promise<T>): Promise<T> {
  try {
    return await guarded(st, p());
  } catch (err) {
    if (err instanceof Killed) throw err;
    throw new CityError(err instanceof Error ? err.message : String(err));
  }
}

function wallMsOf(a: Agent): number {
  return config.runWallMs ?? (maxMinutesOf(a) + RUN_EXTRA_MINUTES) * MIN_MS;
}

/**
 * The extra wall time a run needs for its checks' caps past CHECK_MS
 * (checks.ts checkCapMs), sized from the baselines each step really uses: the
 * baseline step from the repo's newest baseline, the inspection from the
 * baseline at `baseSha`, else the newest (inspect.ts). So a hung check ends as
 * out of its own limit, never cut off first by the run's wall deadline.
 */
export function checkSlackMs(repo: Pick<Repo, 'fullName' | 'checks'>, baseSha: string | null): number {
  const newest = latestBaseline(repo.fullName);
  const atBase = (baseSha ? cachedBaseline(repo.fullName, baseSha) : null) ?? newest;
  let extra = 0;
  for (const name of CHECK_ORDER) {
    if (!repo.checks?.[name]) continue;
    extra += checkCapMs(name, newest) - CHECK_MS + (checkCapMs(name, atBase) - CHECK_MS);
  }
  return extra;
}

/** The run's wall time with room for its checks (checkSlackMs). */
function wallMsFor(a: Agent, repo: Repo, baseSha: string | null): number {
  if (config.runWallMs !== undefined) return config.runWallMs;
  return wallMsOf(a) + checkSlackMs(repo, baseSha);
}

/** Sizes the run's wall time again once its base commit and that commit's baseline are known. */
function resizeWall(st: LiveRun): void {
  const wall = wallMsFor(st.agent, st.repo, st.run.baseSha);
  st.deadlineAt += wall - st.wallMs;
  st.wallMs = wall;
}

/** True when `j` is the job that adds the repo's test and build commands: the city's harness, or his own under its title. */
function addsChecks(j: Job): boolean {
  return j.source === 'harness' || j.title.trim() === HARNESS_TITLE;
}

/** The whole life of one run, from preparing to its end or to waiting on its PR. */
async function lifecycle(st: LiveRun): Promise<Run> {
  const log = logTo(st);
  let phase: 'before' | 'work' | 'after' = 'before';
  // The repo's registries, and a dependency job's own (a Python repo's npm site, Dec 3).
  let ecosystems = runEcosystems(st.repo.checks, st.job);
  try {
    boundary(st, 'preparing');
    // The clone comes from the local mirror, so the mirror first gets the repo's latest commits: a run on old code
    // cannot find what the issue names. A fetch that fails (the network, GitHub) is nobody's fault: the job goes back
    // on the board with no attempt spent, no firm blamed and the repo not halted.
    try {
      await guarded(st, syncRepo(st.repo.fullName));
    } catch (err) {
      if (err instanceof Killed) throw err;
      return end(st, 'crashed', `${SYNC_FAILED}: ${errText(err)}`, { job: 'engine' });
    }
    const { dir, baseSha } = await guarded(st, createRunDir(st.repo, st.run.id, st.run.branch, { signal: st.lease.signal }));
    st.run = { ...st.run, dir, baseSha };
    saveRun(st.run);
    // Checks never read (or naming no command) are read now from the run's own clone, before the baseline and the install need them.
    if (!checksKnown(st.repo.checks)) {
      st.repo = learnChecks(st.repo.fullName, detectChecks(dir)) ?? st.repo;
      ecosystems = runEcosystems(st.repo.checks, st.job);
      if (checksKnown(st.repo.checks)) engineLog(st, '[palimpsest] the repo\'s checks were not known; they were read from its files');
    }
    // Never a run blind: with nothing to install or check, the job goes back on the board and the repo halts with the reason.
    // The harness job is the exception, since adding the commands is its work: on ember (Dec 3), a static site with no
    // package.json, the harness run halted the repo, and with it his own harness job posted by hand under the same title.
    if (!checksKnown(st.repo.checks) && !addsChecks(st.job)) {
      haltRepo(st.repo.fullName, CHECKS_UNKNOWN, iso(), { exceptRun: st.run.id });
      return end(st, 'crashed', `${CHECKS_UNKNOWN}.`, { job: 'reopen' });
    }
    // The clone's pnpm and yarn, from the host's corepack outside the sandbox: one the engine cannot provide is its
    // own failure, never the agent's, and the job goes back on the board with no attempt spent.
    try {
      const provided = await guarded(st, config.provision(dir, log));
      st.unprovidable = new Set((provided?.skipped ?? []).map((x) => x.spec.split('@')[0]));
    } catch (err) {
      if (err instanceof Killed || st.lease.signal.aborted) throw err;
      return end(st, 'crashed', `The engine could not provide the repo's package manager: ${errText(err)}`, { job: 'engine' });
    }
    st.egress = await guarded(st, startEgress(st.run.id, log));
    if (st.agent.model.startsWith('claude:')) {
      st.broker = await guarded(st, startBroker(st.run.id, { runRoot: st.runRoot, dir, log, signal: st.lease.signal, stage: () => st.toolStage }));
    }
    if (config.baseline) await guarded(st, config.baseline(st.repo, baseSha, { signal: st.lease.signal, log }));
    resizeWall(st);

    boundary(st, 'installing');
    st.toolStage = 'install';
    st.egress.setStage('install', hostsFor('install', ecosystems, null));
    const ctx: RunContext = { runId: st.run.id, runRoot: st.runRoot, dir, log, signal: st.lease.signal, egress: st.egress };
    const install = await guarded(st, config.installDeps(ctx, st.repo));
    record('check.done', { runId: st.run.id, jobId: st.run.jobId, check: install });
    checkpoint(st);
    // An install failure is the repo's or the city's, never the firm's: crashed, the job back on the board, no attempt spent.
    if (install.status === 'fail') return end(st, 'crashed', `The install failed: ${install.detail}`, { job: 'engine' });

    phase = 'work';
    checkpoint(st);
    st.job = transition(storedJob(st.job.id) ?? st.job, 'running', { runId: st.run.id });
    setStage(st, 'working');
    st.toolStage = 'working';
    st.egress.setStage('working', hostsFor('working', ecosystems, st.agent.model));
    const out = await doWork(st, dir, baseSha);
    // From here on the agent has stopped: git, disk and reaper failures are the city's.
    phase = 'after';
    st.summary = typeof out.summary === 'string' ? out.summary.slice(0, 4000) : null;
    if (out.ended === 'aborted' && st.lease.signal.aborted) throw new Killed(reasonOf(st));
    checkpoint(st);
    if (out.ended === 'capped') return end(st, 'capped', out.reason ?? 'The run reached a cap.', { job: 'fail', exclude: true });
    if (out.ended === 'crashed' || out.ended === 'aborted') {
      const reason = out.reason ?? (out.ended === 'aborted' ? 'The provider stopped on its own.' : 'The provider crashed.');
      if (out.spendsAttempt === false) return end(st, 'crashed', reason, { job: out.authFailed ? 'signin' : 'engine' });
      return end(st, 'crashed', reason, { job: 'fail', exclude: true });
    }

    // A stray the reaper cannot clear is counted as the city's failure: runQuiet does not say whether the survivor was the agent's.
    await city(st, () => config.quiet(st.runRoot));
    const head = await city(st, () => commitAll(dir, st.job.title, st.job.id));
    if (!head) {
      // The engine's own probe: the repo's pnpm or yarn does not run in this sandbox, so the engine failed to provide it (Dec 3).
      const missing = await city(st, () => probeToolchain(st, dir));
      if (missing) return end(st, 'crashed', toolchainFaultReason(missing), { job: 'engine' });
      return end(st, 'failed', 'The run finished without changing anything.', { job: 'fail', exclude: true });
    }
    st.run = { ...st.run, headSha: head };
    saveRun(st.run);
    await city(st, () => config.quiet(st.runRoot));
    const d = await city(st, () => diffOf(dir, baseSha));
    const patchPath = join(st.runRoot, 'diff.patch');
    writeFileSync(patchPath, d.patch);
    const diff: RunDiff = { ...d, patchPath };
    record('run.diff', { runId: st.run.id, jobId: st.run.jobId, headSha: head, baseSha, files: d.files, lines: d.lines, sha256: d.sha256, patchPath });

    checkpoint(st);
    st.job = transition(storedJob(st.job.id) ?? st.job, 'inspecting');
    setStage(st, 'inspecting');
    st.toolStage = 'checks';
    st.egress.setStage('checks', hostsFor('checks', ecosystems, null));
    const inspection = await guarded(st, config.inspect(st.run, st.job, st.repo, diff, st.lease, { log, egress: st.egress }));
    return await settleInspection(st, inspection, diff, log);
  } catch (err) {
    return endOnError(st, err, phase);
  } finally {
    await closeRun(st);
  }
}

/** How a run ends when a stage throws, by the phase it was in. */
function endOnError(st: LiveRun, err: unknown, phase: 'before' | 'work' | 'after'): Run {
  // Past its wall deadline the run is capped. While the agent worked it is the firm's (an attempt spent, the firm
  // excluded); a stage of the city's that hung past it is the engine's (no attempt spent).
  if (st.deadlineHit) return end(st, 'capped', reasonOf(st), phase === 'work' ? { job: 'fail', exclude: true } : { job: 'engine' });
  if (st.lease.signal.aborted || err instanceof Killed) return end(st, 'killed', reasonOf(st), { job: 'reopen' });
  const msg = err instanceof Error ? err.message : String(err);
  // A crash while the agent worked is the agent's; one before or after it, or in the city's own step, is the
  // engine's, and the job goes back on the board with no attempt spent.
  if (phase === 'work' && !(err instanceof CityError)) return end(st, 'crashed', msg, { job: 'fail', exclude: true });
  return end(st, 'crashed', msg, { job: 'engine' });
}

/**
 * A run's close, however it ended: the proxy and the broker, its processes,
 * its run dir (kept while it waits for a reviewer), then its slot and lease.
 */
async function closeRun(st: LiveRun): Promise<void> {
  for (const close of [() => st.broker?.close(), () => st.egress?.close()]) {
    try {
      await close();
    } catch {
      // Closing is best effort; the registry entry goes with the run.
    }
  }
  try {
    if (existsSync(st.runRoot)) await config.reap(st.runRoot);
  } catch (err) {
    console.warn(`palimpsest: reaping run ${st.run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  forgetRun(st.run.id);
  // A run parked for a reviewer keeps its clone and its change: the review is taken up from them.
  if (st.run.stage !== AWAITING_REVIEWER) removeRunDir(st.run.id, (t) => engineLog(st, `[palimpsest] ${t}`));
  // The slot and the lease go only once the proxy, the broker and the run's processes are gone.
  live.delete(st.run.id);
  st.lease.release();
  syncWatcher();
  updateKeepAwake();
  // What the reap could not tie to the run (a nested test's child with its own HOME and TMPDIR, in its own group) is
  // found by its working directory, under this run's dir or any other ended run's.
  try {
    await config.sweep();
  } catch (err) {
    console.warn(`palimpsest: sweeping ended runs' dirs failed: ${errText(err)}`);
  }
}

/**
 * What a run does with its inspection's answer: park for a reviewer, end
 * without a verdict (the engine's limit, or no reviewer), end failed with its
 * scar, or ship. The tail of a run, and of a review taken up after a wait.
 */
async function settleInspection(st: LiveRun, inspection: Inspection, diff: RunDiff, log: (line: RunLogLine) => void): Promise<Run> {
  // Every reviewer who could read the change was busy or paused for now: the run parks, keeping its change and
  // its checks, and gives its slot back. The scheduler takes the review up once a reviewer is free.
  if (inspection.awaitingReviewer && !inspection.passed && !st.lease.signal.aborted) return park(st, inspection, diff);
  // The job's tests start their own sandbox-exec (or /bin/ps), which the inspection's sandbox refuses: the city
  // cannot check this work, and no other firm's run would fare better. Not the firm's failure (no scar, no
  // attempt, no exclusion, refunded as an engine fault), and the job is held for him at once, not reposted.
  if (!inspection.passed && inspection.inconclusive && inspection.checks.some((c) => unanswered(c) && c.inconclusive === 'nested sandbox') && !st.lease.signal.aborted) {
    st.run = { ...st.run, inspectionId: inspection.id };
    saveRun(st.run);
    const ended = end(st, 'crashed', `The inspection could not reach a verdict: ${inspection.inconclusive}`, { job: 'none' });
    try {
      const cur = storedJob(st.job.id);
      if (cur && cur.runId === st.run.id && LIVE_JOB.includes(cur.status)) {
        transition(cur, 'halted', { runId: null, awardedBid: null, bidsCloseAt: null, haltNote: NEEDS_UNSANDBOXED });
        record('run.note', { runId: st.run.id, jobId: st.job.id, repo: st.run.repo, note: NEEDS_UNSANDBOXED, at: iso() });
      }
    } catch (err) {
      engineLog(st, `[palimpsest] the job could not be held: ${errText(err)}`);
    }
    return ended;
  }
  // A check that never answered (out of its time cap, or refused) is the engine's own failure, like a failed
  // install: no scar, no attempt, the firm not excluded, and the job held once the engine has failed it
  // MAX_ENGINE_FAILURES times in a row.
  if (!inspection.passed && inspection.inconclusive && inspection.checks.some(unanswered) && !st.lease.signal.aborted) {
    st.run = { ...st.run, inspectionId: inspection.id };
    saveRun(st.run);
    return end(st, 'crashed', `The inspection could not reach a verdict: ${inspection.inconclusive}`, { job: 'engine' });
  }
  // No reviewer could read the change: not the agent's failure. No scar, no attempt, the firm not excluded.
  // The third time in a row the job leaves the board, halted with a note for his daily brief.
  if (!inspection.passed && inspection.inconclusive && !st.lease.signal.aborted) {
    st.run = { ...st.run, inspectionId: inspection.id };
    saveRun(st.run);
    const reason = `The inspection could not reach a verdict: ${inspection.inconclusive}`;
    return settleNoReviewer(st.run, (job) => end(st, 'crashed', reason, { job }), (text) => engineLog(st, text));
  }
  // A failed inspection that halts the repo does not kill this run: it still ends failed, with its scar.
  if (!inspection.passed && !st.lease.signal.aborted) {
    st.run = { ...st.run, inspectionId: inspection.id };
    saveRun(st.run);
    try {
      layScar(st.run, st.job, diff.lines);
    } catch (err) {
      engineLog(st, `[palimpsest] the scar floor could not be laid: ${errText(err)}`);
    }
    return end(st, 'failed', 'The change failed inspection.', { job: 'fail', exclude: true, scar: true, summary: inspectionSummary(inspection) });
  }
  checkpoint(st);
  st.run = { ...st.run, inspectionId: inspection.id };
  saveRun(st.run);

  st.job = transition(storedJob(st.job.id) ?? st.job, 'shipping');
  setStage(st, 'shipping');
  const shipped = await guarded(st, config.ship(st.run, st.job, st.repo, inspection, st.lease.signal, { log, egress: st.egress }));
  st.run = { ...st.run, ...shipped, id: st.run.id, jobId: st.run.jobId, summary: st.summary };
  if (st.run.outcome) return end(st, st.run.outcome, st.run.endedReason, { job: 'none' });
  setStage(st, st.run.stage === 'done' ? 'done' : 'waiting');
  return st.run;
}

/**
 * No reviewer read the change: not the agent's failure. No scar, no attempt,
 * the firm not excluded; the job goes back on the board. The third time in a
 * row the job leaves the board, halted with a note for his daily brief.
 * `endWith` ends the run, settling its job as told.
 */
function settleNoReviewer(r: Run, endWith: (job: 'reopen' | 'none') => Run, note: (text: string) => void): Run {
  const count = (storedJob(r.jobId)?.inconclusive ?? 0) + 1;
  setInconclusive(r.jobId, count);
  if (count <= MAX_INCONCLUSIVE) return endWith('reopen');
  const ended = endWith('none');
  try {
    const cur = storedJob(r.jobId);
    if (cur && cur.runId === r.id && LIVE_JOB.includes(cur.status)) {
      transition(cur, 'halted', { runId: null, awardedBid: null, bidsCloseAt: null, haltNote: NEEDS_REVIEWER });
      record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note: NEEDS_REVIEWER, inconclusive: count, at: iso() });
    }
  } catch (err) {
    note(`[palimpsest] the job could not be halted: ${errText(err)}`);
  }
  return ended;
}

// ---------------------------------------------------------------- waiting for a reviewer

/** Words for how long a change may wait for a reviewer. */
const WAIT_HOURS = Math.round(MAX_REVIEW_WAIT_MS / (60 * MIN_MS));
export const PARKED_JOB_MOVED = 'The job moved on while the change waited for a reviewer.';
export const PARKED_LOST = 'The change waited for a reviewer, but what it needs to be reviewed is gone.';

/**
 * Parks a run whose checks passed and whose review no reviewer could take
 * for now (stage `awaiting-reviewer`): its run dir and change are kept, the
 * checks done are kept on the run (`reviewWait`), its job stays inspecting
 * and its agent goes home. The lease, the slot, the proxy and the broker go
 * as at any end. The first park starts the wait; a review taken up again
 * keeps its start, so the wait never runs past MAX_REVIEW_WAIT_MS.
 */
function park(st: LiveRun, inspection: Inspection, diff: RunDiff): Run {
  const wait = inspection.awaitingReviewer!;
  const since = st.run.reviewWait?.since ?? iso();
  const reviewWait: ReviewWait = {
    since,
    reason: wait.reason,
    checks: inspection.checks,
    diff: { files: diff.files, lines: diff.lines, sha256: diff.sha256, patchPath: diff.patchPath },
    reviewChars: wait.reviewChars,
    // Waiting for a Claude second opinion on a refusal: only a Claude reviewer is waited for.
    ...(wait.secondOpinion ? { secondOpinion: wait.secondOpinion } : {}),
    // A graduate's change (Dec 2): only a Claude reviewer is waited for, as the review itself asks only Claude.
    ...(isGraduateAgent(st.agent) ? { claudeOnly: true } : {}),
    // A review taken up and turned away again: the next try waits REVIEW_RETRY_MS.
    ...(st.run.reviewWait ? { lastTriedAt: iso() } : {}),
  };
  st.run = { ...st.run, reviewWait };
  const until = iso(Date.parse(since) + MAX_REVIEW_WAIT_MS);
  setStage(st, AWAITING_REVIEWER, { reason: wait.reason, since, until });
  // A review taken up again started with its agent at home: no second trip.
  if (!st.agentHome) sendHome(st.run);
  engineLog(st, `[palimpsest] the checks passed and no reviewer is free yet, so the change waits for one, for up to ${WAIT_HOURS} hours. ${wait.reason}`);
  return st.run;
}

/** Runs parked for a reviewer, oldest wait first. */
export function parkedRuns(): Run[] {
  const rows = openDb().prepare('SELECT json FROM runs WHERE stage = ?').all(AWAITING_REVIEWER) as Array<{ json: string }>;
  return rows
    .map((row) => JSON.parse(row.json) as Run)
    .filter((r) => r.outcome === null)
    .sort((a, b) => (a.reviewWait?.since ?? a.startedAt).localeCompare(b.reviewWait?.since ?? b.startedAt) || a.id.localeCompare(b.id));
}

/**
 * Ends a parked run that is not live, as a live run's end() would: the run
 * ended, its job settled as `how` says (the firm never blamed), its site torn
 * down and its run dir removed (its log, diff and inspection kept).
 */
function endParked(r: Run, outcome: Exclude<RunOutcome, null>, reason: string, how: 'reopen' | 'engine' | 'none'): Run {
  const ended: Run = { ...r, outcome, endedReason: reason, endedAt: iso(), stage: 'done', scar: false, ...(how === 'engine' ? { engineFault: true as const } : {}) };
  saveRun(ended);
  record('run.ended', { runId: r.id, jobId: r.jobId, outcome, reason, summary: ended.summary ?? null, run: ended });
  emit('run.ended', { runId: r.id, outcome, reason });
  const j = storedJob(r.jobId);
  emit('site.changed', { site: { repo: r.repo, runId: r.id, jobId: r.jobId, agentId: r.agentId, firmId: r.firmId, stage: 'teardown', progress: 1, size: TIER_SIZE[j?.tier ?? 'normal'], since: iso() } satisfies SiteState });
  if (how !== 'none') settleJob({ run: ended }, how, false);
  try {
    appendFileSync(join(paths().runs, r.id, 'log.jsonl'), JSON.stringify({ at: iso(), kind: 'engine', text: `run ended ${outcome}: ${reason}` }) + '\n');
  } catch {
    // The log is best effort.
  }
  removeRunDir(r.id);
  return ended;
}

/**
 * A parked run whose wait ran out: an inconclusive verdict on the checks it had, ended as a review nobody gave
 * always was. A wait for a Claude second opinion ends so too: the local refusal it was for is no verdict alone,
 * and is kept on the review check for the school.
 */
function waitedOut(r: Run, j: Job, wait: ReviewWait): Run {
  const first = wait.secondOpinion ?? null;
  const detail = waitedOutDetail(WAIT_HOURS, first ? `${wait.reason} The wait was for a Claude second opinion on ${first.name}'s (${first.model}) refusal.` : wait.reason);
  const insp = recordWaitedOut(r, j, wait.checks, detail, first ? { first, claude: null, why: wait.reason } : undefined);
  const withVerdict: Run = { ...r, inspectionId: insp.id };
  saveRun(withVerdict);
  const reason = `The inspection could not reach a verdict: ${insp.inconclusive}`;
  return settleNoReviewer(withVerdict, (how) => endParked(withVerdict, 'crashed', reason, how), (text) => console.warn(`palimpsest: ${text}`));
}

/**
 * A lease a parked review can start under now: a work lease in the pool of
 * the first reviewer, in the order the review tries them, whose call the
 * treasury would let start and whose pool has a slot (the school's hold on
 * the local slot refuses it). It reserves nothing; the review's own sub-lease
 * reserves its estimate. Null when no reviewer could start.
 */
async function reviewLease(r: Run, repo: Repo, wait: ReviewWait, now: number): Promise<Lease | null> {
  const tried = new Set<string>();
  // A graduate's change is read by Claude alone; a run parked before the flag existed is read from its worker, failing closed.
  const worker = storedAgent(r.agentId);
  const claudeOnly = wait.claudeOnly === true || !worker || isGraduateAgent(worker);
  for (const a of reviewOrder(r, wait.reviewChars, repo.pushMode, wait.secondOpinion, claudeOnly)) {
    if (tried.has(a.model)) continue;
    tried.add(a.model);
    if (callPaused(a.model, REVIEW_ESTIMATE, now)) continue;
    const got = await acquire(a.model, 'work', 0, { now });
    if (got.ok) return got.lease;
  }
  return null;
}

/** Makes a parked run live again to take up its review: its site, its deadline, stage inspecting. */
function beginResumed(r: Run, j: Job, bid: Bid, a: Agent, repo: Repo, lease: Lease): LiveRun {
  const wall = wallMsFor(a, repo, r.baseSha);
  const st: LiveRun = {
    run: r,
    job: j,
    bid,
    agent: a,
    repo,
    lease,
    runRoot: join(paths().runs, r.id),
    egress: null,
    broker: null,
    toolStage: 'checks',
    killReason: null,
    logWindow: { start: 0, count: 0 },
    site: { repo: repo.fullName, runId: r.id, jobId: j.id, agentId: a.id, firmId: a.firmId, stage: 'inspecting', progress: 0.8, size: TIER_SIZE[j.tier], since: iso() },
    summary: r.summary ?? null,
    deadlineAt: Date.now() + wall,
    wallMs: wall,
    deadlineHit: false,
    agentHome: true,
  };
  live.set(r.id, st);
  setStage(st, 'inspecting', { resumed: true });
  syncWatcher();
  updateKeepAwake();
  return st;
}

/** A parked run's review, taken up: a fresh clone at the engine's commit, the review on the checks it had, then as any run. */
async function resumeLifecycle(st: LiveRun, wait: ReviewWait): Promise<Run> {
  const log = logTo(st);
  try {
    engineLog(st, '[palimpsest] a reviewer is free: the inspection takes up the review where it stopped');
    st.egress = await guarded(st, startEgress(st.run.id, log));
    st.egress.setStage('checks', hostsFor('checks', checksEcosystems(st.repo.checks), null));
    let patch = '';
    try {
      patch = readFileSync(wait.diff.patchPath, 'utf8');
    } catch {
      // The inspection reads the change from the engine's commit; the kept patch is only compared with it.
    }
    const diff: RunDiff = { ...wait.diff, patch };
    const mayWait = config.now() - Date.parse(wait.since) < MAX_REVIEW_WAIT_MS;
    const inspection = await guarded(st, config.inspect(st.run, st.job, st.repo, diff, st.lease, { log, egress: st.egress, resume: { checks: wait.checks, secondOpinion: wait.secondOpinion ?? null }, mayWait }));
    return await settleInspection(st, inspection, diff, log);
  } catch (err) {
    return endOnError(st, err, 'after');
  } finally {
    await closeRun(st);
  }
}

// ---------------------------------------------------------------- Dec 3: refreshing a waiting PR (pr-update.ts)

/** Why a refresh did not land, and whether it is the kind that hands the PR to him at once. */
class RefreshFailed extends Error {
  constructor(
    message: string,
    readonly needsYou = false,
  ) {
    super(message);
  }
}

/**
 * Makes a waiting run live again to refresh its PR: the same run (its id,
 * firm, agent and bid), under `lease`, with the job left `waiting` and the
 * run's stage left `waiting` in the store, so nothing he sees moves until
 * the refresh lands. `bid` carries the refresh's share of the price, the cap
 * the firm's rebuild works under.
 */
function beginRefresh(r: Run, j: Job, bid: Bid, a: Agent, repo: Repo, lease: Lease): LiveRun {
  const wall = wallMsFor(a, repo, null);
  const st: LiveRun = {
    run: r,
    job: j,
    bid,
    agent: a,
    repo,
    lease,
    runRoot: join(paths().runs, r.id),
    egress: null,
    broker: null,
    toolStage: 'install',
    killReason: null,
    logWindow: { start: 0, count: 0 },
    site: { repo: repo.fullName, runId: r.id, jobId: j.id, agentId: a.id, firmId: a.firmId, stage: 'crane', progress: 0, size: TIER_SIZE[j.tier], since: iso() },
    summary: r.summary ?? null,
    deadlineAt: Date.now() + wall,
    wallMs: wall,
    deadlineHit: false,
    // No trip: the refresh is the city's errand on a change already made.
    agentHome: true,
  };
  live.set(r.id, st);
  emit('site.changed', { site: st.site });
  syncWatcher();
  updateKeepAwake();
  return st;
}

/**
 * A refresh, from the fresh clone to the push (pr-update.ts). The run in the
 * store keeps its head, base and inspection until the merge commit has
 * landed on GitHub; only then do they move (`pr.refreshed`). Any failure
 * leaves the PR exactly as it was (`pr.refresh.failed`), counts toward
 * UPDATE_MAX_FAILURES (a kill, the stop file or a shutdown does not), and
 * never touches the job, its attempts, a scar or the firm's record.
 */
async function refreshLifecycle(st: LiveRun): Promise<Run> {
  const log = logTo(st);
  const orig: Run = { ...st.run };
  const head = orig.headSha as string;
  const pr = orig.prNumber as number;
  const def = st.repo.defaultBranch;
  const job = st.job;
  const ecosystems = runEcosystems(st.repo.checks, job);
  const refreshRecord = (kind: 'pr.update.started' | 'pr.updated' | 'pr.update.failed', data: Record<string, unknown>) =>
    record(kind, { runId: orig.id, jobId: orig.jobId, repo: orig.repo, pr, prUrl: orig.prUrl, ...data, at: iso() });
  let how: 'clean' | 'conflict' | 'checks' | null = null;
  let inspectionId: string | null = null;
  try {
    checkpoint(st);
    refreshRecord('pr.update.started', { headSha: head, firmId: orig.firmId, agentId: orig.agentId });
    engineLog(st, `[palimpsest] refresh: PR #${pr} conflicts with ${def}, so the city brings it up to date`);
    try {
      await guarded(st, syncRepo(st.repo.fullName));
    } catch (err) {
      if (err instanceof Killed) throw err;
      throw new RefreshFailed(`${SYNC_FAILED}: ${errText(err)}`);
    }
    // A clone left by an interrupted refresh goes first; the run's log, diff and inspection stay.
    if (existsSync(join(st.runRoot, 'repo'))) removeRunDir(st.run.id, (t) => engineLog(st, `[palimpsest] ${t}`));
    const { dir } = await city(st, () => createRunDir(st.repo, st.run.id, st.run.branch, { signal: st.lease.signal }));
    st.run = { ...st.run, dir };
    const m = await city(st, () => beginRefreshMerge(dir, st.run.branch, head, def));
    if (m.kind === 'moved') throw new RefreshFailed(`the PR's branch has commits the city did not make (it is at ${m.tip?.slice(0, 7) ?? 'nothing'}, not ${head.slice(0, 7)}), so the city leaves it to you`, true);
    if (m.kind === 'current') {
      engineLog(st, `[palimpsest] refresh: ${def} is already in PR #${pr}; nothing to bring in`);
      return finishRefresh(st, orig, { ok: true, headSha: head, baseSha: orig.baseSha, inspectionId: orig.inspectionId, how: 'current', mainTip: m.mainTip });
    }
    const mainTip = m.mainTip;
    how = m.conflicts.length ? 'conflict' : 'clean';
    engineLog(st, m.conflicts.length ? `[palimpsest] refresh: the merge of ${def} conflicts in ${m.conflicts.join(', ')}` : `[palimpsest] refresh: ${def} merges cleanly`);
    // The clone's package managers, the proxy, the broker and the baseline at the new base, as any run has them.
    try {
      await guarded(st, config.provision(dir, log));
    } catch (err) {
      if (err instanceof Killed || st.lease.signal.aborted) throw err;
      throw new RefreshFailed(`the engine could not provide the repo's package manager: ${errText(err)}`);
    }
    st.egress = await guarded(st, startEgress(st.run.id, log));
    if (st.agent.model.startsWith('claude:')) {
      st.broker = await guarded(st, startBroker(st.run.id, { runRoot: st.runRoot, dir, log, signal: st.lease.signal, stage: () => st.toolStage }));
    }
    if (config.baseline) await guarded(st, config.baseline(st.repo, mainTip, { signal: st.lease.signal, log }));
    st.toolStage = 'install';
    st.egress.setStage('install', hostsFor('install', ecosystems, null));
    const ctx: RunContext = { runId: st.run.id, runRoot: st.runRoot, dir, log, signal: st.lease.signal, egress: st.egress };
    const install = await guarded(st, config.installDeps(ctx, st.repo));
    record('check.done', { runId: st.run.id, jobId: st.run.jobId, check: install, refresh: true });
    checkpoint(st);
    if (install.status === 'fail') throw new RefreshFailed(`the install failed after the merge with ${def}: ${install.detail}`);

    // A clean merge is committed and checked as it stands; it goes up once the repo's checks pass on it.
    let failed: { check: string; detail: string } | null = null;
    if (!m.conflicts.length) {
      const clean = await city(st, () => commitRefreshMerge(dir, st.run.branch, head, mainTip, refreshMessage(job, def, []), job.id));
      st.toolStage = 'checks';
      st.egress.setStage('checks', hostsFor('checks', ecosystems, null));
      for (const name of CHECK_ORDER) {
        const command = st.repo.checks?.[name];
        if (!command) continue;
        const c = await guarded(st, runCheck(ctx, name, command, log, { capMs: checkCapMs(name, latestBaseline(st.repo.fullName)) }));
        record('check.done', { runId: st.run.id, jobId: st.run.jobId, check: c, refresh: true });
        checkpoint(st);
        if (c.status === 'fail') {
          failed = { check: name, detail: c.detail };
          break;
        }
      }
      if (!failed) {
        await pushRefreshed(st, clean, mainTip, log);
        return finishRefresh(st, orig, { ok: true, headSha: clean, baseSha: mainTip, inspectionId: orig.inspectionId, how: 'clean', mainTip });
      }
      how = 'checks';
      engineLog(st, `[palimpsest] refresh: the ${failed.check} failed after the clean merge, so the firm rebuilds against ${def}`);
    }

    // The firm that built it rebuilds against the default branch: a short pass, under the refresh's share of the price.
    st.job = rebuildJob(job, { defaultBranch: def, pr, conflicts: m.conflicts, failed });
    st.toolStage = 'working';
    st.egress.setStage('working', hostsFor('working', ecosystems, st.agent.model));
    updateSite(st, 'framing');
    const out = await doWork(st, dir, mainTip);
    st.job = job;
    checkpoint(st);
    if (out.ended !== 'finished') throw new RefreshFailed(`the firm's rebuild did not finish: ${out.reason ?? out.ended}`);
    await city(st, () => config.quiet(st.runRoot));
    const merged = await city(st, () => commitRefreshMerge(dir, st.run.branch, head, mainTip, refreshMessage(job, def, m.conflicts), job.id));
    const marked = await city(st, () => markersLeft(dir, merged, m.conflicts));
    if (marked.length) throw new RefreshFailed(`the rebuild left conflict markers in ${marked.join(', ')}`);
    const dropped = await city(st, () => mainSideDropped(dir, head, mainTip, merged));
    if (dropped.length) throw new RefreshFailed(`the rebuild dropped what ${def} changed in ${dropped.slice(0, 5).join(', ')}`);

    // The normal inspection, of the change as it would land on the default branch now.
    const d = await city(st, () => diffOf(dir, mainTip));
    const patchPath = join(st.runRoot, 'refresh.patch');
    writeFileSync(patchPath, d.patch);
    const probe: Run = { ...st.run, headSha: merged, baseSha: mainTip };
    st.toolStage = 'checks';
    st.egress.setStage('checks', hostsFor('checks', ecosystems, null));
    updateSite(st, 'inspecting');
    const inspection = await guarded(st, config.inspect(probe, job, st.repo, { ...d, patchPath }, st.lease, { log, egress: st.egress }));
    inspectionId = inspection.id;
    checkpoint(st);
    if (!inspection.passed) {
      const why = inspection.awaitingReviewer
        ? 'no reviewer was free to read the rebuild'
        : inspection.inconclusive
          ? `the inspection of the rebuild could not reach a verdict: ${inspection.inconclusive}`
          : `the rebuild failed inspection: ${inspectionSummary(inspection)}`;
      throw new RefreshFailed(why);
    }
    await pushRefreshed(st, merged, mainTip, log, probe);
    // The PR's change is now this one: its patch is the run's.
    try {
      writeFileSync(join(st.runRoot, 'diff.patch'), d.patch);
      record('run.diff', { runId: st.run.id, jobId: st.run.jobId, headSha: merged, baseSha: mainTip, files: d.files, lines: d.lines, sha256: d.sha256, patchPath: join(st.runRoot, 'diff.patch'), refresh: true });
    } catch (err) {
      engineLog(st, `[palimpsest] the refreshed diff could not be kept: ${errText(err)}`);
    }
    return finishRefresh(st, orig, { ok: true, headSha: merged, baseSha: mainTip, inspectionId: inspection.id, how: how ?? 'conflict', mainTip });
  } catch (err) {
    const killed = err instanceof Killed || st.lease.signal.aborted;
    const why = killed ? reasonOf(st) : errText(err);
    // A kill, the stop file or a shutdown is no failed refresh; a refresh past its wall deadline is.
    return finishRefresh(st, orig, { ok: false, why, counted: !killed || st.deadlineHit, needsYou: err instanceof RefreshFailed && err.needsYou, inspectionId: inspectionId ?? orig.inspectionId, how });
  } finally {
    rmSync(join(st.runRoot, 'refresh.patch'), { force: true });
    await closeRun(st);
  }
}

/** The refresh's push, its merge commit by name, through the configured push (ship.ts pushRefresh). */
async function pushRefreshed(st: LiveRun, sha: string, mainTip: string, log: (line: RunLogLine) => void, probe?: Run): Promise<void> {
  checkpoint(st);
  const previousHead = st.run.headSha as string;
  try {
    await guarded(st, config.refreshPush({ ...(probe ?? st.run), headSha: sha, baseSha: mainTip }, st.repo, { previousHead, mainTip, signal: st.lease.signal, log }));
  } catch (err) {
    if (err instanceof Killed || st.lease.signal.aborted) throw err;
    throw new RefreshFailed(`the push of the merge did not land: ${errText(err)}`);
  }
}

type RefreshEnd =
  | { ok: true; headSha: string; baseSha: string | null; inspectionId: string | null; how: 'clean' | 'conflict' | 'checks' | 'current'; mainTip: string }
  | { ok: false; why: string; counted: boolean; needsYou: boolean; inspectionId: string | null; how: 'clean' | 'conflict' | 'checks' | null };

/** Writes how a refresh ended onto the waiting run, and its ledger row; the run stays `waiting` either way. */
function finishRefresh(st: LiveRun, orig: Run, end: RefreshEnd): Run {
  const stored = run(orig.id) ?? orig;
  const now = iso();
  const base: Run = { ...stored, progress: st.run.progress, dir: null, stage: 'waiting', outcome: null };
  let next: Run;
  if (end.ok) {
    next = { ...base, headSha: end.headSha, baseSha: end.baseSha, inspectionId: end.inspectionId, refresh: null };
    saveRun(next);
    record('pr.updated', {
      runId: orig.id, jobId: orig.jobId, repo: orig.repo, pr: orig.prNumber, prUrl: orig.prUrl,
      how: end.how, headSha: end.headSha, previousHead: orig.headSha, baseSha: end.baseSha, mainTip: end.mainTip, inspectionId: end.inspectionId, at: now,
    });
    engineLog(st, end.how === 'current' ? '[palimpsest] refresh: the PR was already up to date' : `[palimpsest] refresh: pushed ${end.headSha.slice(0, 7)} to ${orig.branch}; PR #${orig.prNumber} is up to date`);
  } else {
    const was = stored.refresh ?? { state: 'updating' as const, since: now, failures: 0, lastTriedAt: null, note: null };
    const failures = was.failures + (end.counted ? 1 : 0);
    const needsYou = end.needsYou || failures >= UPDATE_MAX_FAILURES;
    const note = end.why.replace(/\s*[—–]\s*/g, ', ').replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim().slice(0, 400);
    next = { ...base, headSha: orig.headSha, baseSha: orig.baseSha, inspectionId: orig.inspectionId, refresh: { ...was, state: needsYou ? 'needs-you' : was.state, failures, lastTriedAt: now, note } };
    saveRun(next);
    record('pr.update.failed', {
      runId: orig.id, jobId: orig.jobId, repo: orig.repo, pr: orig.prNumber, prUrl: orig.prUrl,
      why: note, how: end.how, counted: end.counted, failures, needsYou, headSha: orig.headSha, baseSha: orig.baseSha, inspectionId: orig.inspectionId, refreshInspectionId: end.inspectionId, at: now,
    });
    engineLog(st, `[palimpsest] refresh did not land (${failures} of ${UPDATE_MAX_FAILURES}): ${note}${needsYou ? '; it needs him now' : ''}`);
  }
  st.run = next;
  updateSite(st, 'teardown');
  emit('run.refreshed', { runId: orig.id, ok: end.ok });
  return next;
}

/** Starts a refresh of a waiting run under `lease` (taken by the caller). Tracked, like every run. */
function startRefresh(r: Run, j: Job, bid: Bid, a: Agent, repo: Repo, lease: Lease): Promise<Run> {
  const st = beginRefresh(r, j, { ...bid, price: Math.round(bid.price * UPDATE_PRICE_SHARE * 100) / 100 }, a, repo, lease);
  return track(refreshLifecycle(st));
}

/**
 * Starts a refresh (the attempt is the city's, never the firm's) of a
 * waiting run when its job, bid and agent are still on record. Exported for
 * tests; the scheduler calls it through `startRefreshes`.
 */
export async function refreshNow(runId: string, o: { lease?: Lease } = {}): Promise<Run | null> {
  const r = run(runId);
  const j = r ? storedJob(r.jobId) : null;
  const repo = r ? getRepo(r.repo) : null;
  const bid = r ? bidById(r.bidId) : null;
  const a = r ? storedAgent(r.agentId) : null;
  if (!r || !j || !repo || !bid || !a || r.stage !== 'waiting' || r.outcome !== null || !r.prNumber || !r.headSha || live.has(r.id) || repoBusy(r.repo) || j.status !== 'waiting' || !refreshable(j)) {
    o.lease?.release();
    return null;
  }
  let lease = o.lease;
  if (!lease) {
    const got = await acquire(a.model, 'work', Math.round(bid.price * UPDATE_PRICE_SHARE * 100) / 100, { now: config.now() });
    if (!got.ok) return null;
    lease = got.lease;
  }
  return startRefresh(r, j, bid, a, repo, lease);
}

/**
 * Starts a refresh run per eligible repo with no live run: the waiting PR
 * there that has waited longest on one (pr-update.ts refreshesDue).
 */
async function startRefreshes(now: number, eligible: Set<string>): Promise<void> {
  const due = refreshesDue(now, new Set(live.keys())).filter((r) => eligible.has(r.repo) && !repoBusy(r.repo));
  if (!due.length) return;
  const problem = await config.preflight();
  if (problem) return;
  const busy = new Set<string>();
  for (const r of due) {
    if (busy.has(r.repo) || repoBusy(r.repo)) continue;
    const j = storedJob(r.jobId);
    const bid = bidById(r.bidId);
    const a = storedAgent(r.agentId);
    const repo = getRepo(r.repo);
    if (!j || !bid || !a || !repo || j.status !== 'waiting' || !refreshable(j) || !r.headSha) continue;
    const got = await acquire(a.model, 'work', Math.round(bid.price * UPDATE_PRICE_SHARE * 100) / 100, { now });
    if (!got.ok) continue;
    // Nothing may have moved while the lease was taken.
    const cur = run(r.id);
    if (!cur || cur.stage !== 'waiting' || cur.outcome !== null || live.has(r.id) || repoBusy(r.repo) || cur.refresh?.state !== 'updating') {
      got.lease.release();
      continue;
    }
    busy.add(r.repo);
    startRefresh(cur, j, bid, a, repo, got.lease).catch((err) => console.error(`palimpsest: the refresh of run ${r.id} failed: ${errText(err)}`));
  }
}

/**
 * Starts the run for an awarded bid under `lease` (a `work` lease for the
 * agent's model; one is acquired when none is given) and resolves with the
 * run when it ends or waits on its PR. Throws, holding nothing, when the
 * preflight refuses, the job is no longer awarded to this bid, or its repo
 * already has a live run.
 */
export function startRun(bid: Bid, opts: { lease?: Lease } = {}): Promise<Run> {
  // Tracked, so the scheduler's idle() and settleRuns() wait for every run's tail, however it was started.
  return track(startRunNow(bid, opts));
}

async function startRunNow(bid: Bid, opts: { lease?: Lease }): Promise<Run> {
  let lease = opts.lease;
  const refuse = (why: string): never => {
    lease?.release();
    throw new Error(why);
  };
  const check = () => {
    const j = storedJob(bid.jobId);
    const a = storedAgent(bid.agentId);
    const repo = j ? getRepo(j.repo) : null;
    if (!j || j.status !== 'awarded' || j.awardedBid !== bid.id) return refuse(`job ${bid.jobId} is not awarded to bid ${bid.id}`);
    if (!a || a.retired) return refuse(`agent ${bid.agentId} cannot work`);
    if (!repo) return refuse(`repo ${j.repo} is not connected`);
    return { j, a, repo };
  };
  const first = check();
  // The repo is claimed before the first await, so a second call for it is refused at once.
  if (repoBusy(first.repo.fullName)) refuse(`${first.repo.fullName} already has a live run`);
  reserved.add(first.repo.fullName);
  try {
    const problem = await config.preflight();
    if (problem) refuse(problem);
    if (!lease) {
      const got = await acquire(first.a.model, 'work', bid.price, { now: config.now() });
      if (!got.ok) refuse(`no work lease: ${got.reason.detail}`);
      else lease = got.lease;
    }
    // The job may have moved while we waited.
    const { j, a, repo } = check();
    const st = begin(bid, j, a, repo, lease as Lease);
    return lifecycle(st);
  } catch (err) {
    lease?.release();
    throw err;
  } finally {
    reserved.delete(first.repo.fullName);
  }
}

/** Makes the run live: its record, its job's run id, its site and its deadline. */
function begin(bid: Bid, j: Job, a: Agent, repo: Repo, lease: Lease): LiveRun {
  const now = config.now();
  const id = `run-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const runRoot = join(paths().runs, id);
  mkdirSync(runRoot, { recursive: true });
  const wall = wallMsFor(a, repo, null);
  const r: Run = {
    id,
    jobId: j.id,
    bidId: bid.id,
    agentId: a.id,
    firmId: a.firmId,
    repo: repo.fullName,
    model: a.model,
    branch: `palimpsest/${j.id}`,
    dir: null,
    baseSha: null,
    headSha: null,
    stage: 'preparing',
    outcome: null,
    endedReason: null,
    progress: { toolCalls: 0, filesChanged: 0, testsRun: 0, turns: 0, weightedTokens: 0, credits: 0, refusals: 0 },
    startedAt: iso(now),
    endedAt: null,
    prNumber: null,
    prUrl: null,
    mergeSha: null,
    inspectionId: null,
    scar: false,
    // Unattended runs are charged to the night cap (ruling 11).
    unattended: unattended(now),
    summary: null,
  };
  const st: LiveRun = {
    run: r,
    job: attachRun(j.id, id) ?? j,
    bid,
    agent: a,
    repo,
    lease,
    runRoot,
    egress: null,
    broker: null,
    toolStage: 'working',
    killReason: null,
    logWindow: { start: 0, count: 0 },
    site: { repo: repo.fullName, runId: id, jobId: j.id, agentId: a.id, firmId: a.firmId, stage: 'crane', progress: 0, size: TIER_SIZE[j.tier], since: iso(now) },
    summary: null,
    deadlineAt: Date.now() + wall,
    wallMs: wall,
    deadlineHit: false,
  };
  live.set(id, st);
  saveRun(r);
  record('run.started', { runId: id, jobId: j.id, run: r });
  emit('run.started', { run: r });
  syncWatcher();
  updateKeepAwake();
  return st;
}

/**
 * Ends a run that is waiting on its PR (Task 16's PR poll: `merged` or
 * `closed`), recording `run.ended` with the summary at the top level as
 * every other end does. The job is Task 16's to move. Null when the run is
 * not waiting.
 */
export function finishWaitingRun(runId: string, outcome: Exclude<RunOutcome, null>, reason: string | null, patch: Partial<Run> = {}): Run | null {
  const r = run(runId);
  if (!r || r.outcome !== null || r.stage !== 'waiting' || live.has(runId)) return null;
  const ended: Run = { ...r, ...patch, id: r.id, jobId: r.jobId, outcome, endedReason: reason, endedAt: iso(), stage: 'done' };
  saveRun(ended);
  record('run.ended', { runId, jobId: r.jobId, outcome, reason, summary: ended.summary ?? null, run: ended });
  emit('run.ended', { runId, outcome, reason });
  sendHome(ended);
  const j = storedJob(r.jobId);
  const site: SiteState = {
    repo: r.repo,
    runId,
    jobId: r.jobId,
    agentId: r.agentId,
    firmId: r.firmId,
    stage: outcome === 'merged' ? 'curing' : 'teardown',
    progress: 1,
    size: TIER_SIZE[j?.tier ?? 'normal'],
    since: iso(),
  };
  emit('site.changed', { site });
  return ended;
}

/** Merges `patch` into a run that has ended (the revert watch records a merge sha found later). Null when there is no such run or it is live. */
export function updateRun(id: string, patch: Partial<Omit<Run, 'id' | 'jobId'>>): Run | null {
  const r = run(id);
  if (!r || live.has(id)) return null;
  const next: Run = { ...r, ...patch, id: r.id, jobId: r.jobId };
  saveRun(next);
  return next;
}

/**
 * At engine start: runs left in a live stage by the last engine can never
 * finish. Each ends `crashed`, and its job returns to the board: the engine
 * stopping under a run is the engine's failure, so no attempt is spent.
 */
export async function failInterruptedRuns(opts: { reap?: (runRoot: string) => Promise<number[]> } = {}): Promise<Run[]> {
  const reap = opts.reap ?? reapRun;
  const out: Run[] = [];
  for (const r of listRuns()) {
    if (r.outcome !== null || !LIVE_STAGES.includes(r.stage)) continue;
    const ended: Run = { ...r, outcome: 'crashed', endedReason: INTERRUPTED_RUN, endedAt: new Date().toISOString(), stage: 'done', engineFault: true };
    saveRun(ended);
    record('run.ended', { runId: r.id, jobId: r.jobId, outcome: 'crashed', reason: INTERRUPTED_RUN, summary: r.summary ?? null, run: ended });
    emit('run.ended', { runId: r.id, outcome: 'crashed', reason: INTERRUPTED_RUN });
    sendHome(ended);
    settleJob({ run: ended }, 'engine', false);
    // Whatever the run left running (a daemon that outlived the engine) is killed before its files go.
    const runRoot = join(paths().runs, r.id);
    try {
      if (existsSync(runRoot)) await reap(runRoot);
    } catch (err) {
      console.warn(`palimpsest: reaping interrupted run ${r.id} failed: ${errText(err)}`);
    }
    removeRunDir(r.id);
    out.push(ended);
  }
  // Likewise the README audits the last engine had live (Phase 3).
  await failInterruptedAudits({ reap });
  // And the school's test checks (verify-* run roots): their result is simply not recorded, so a later night retries.
  await reapVerifyRuns({ reap });
  // What earlier cleanups had to leave (a tree set aside, a folder a straggler kept writing into) goes now.
  try {
    sweepRunDirs({
      now: Date.now(),
      runOf: (id) => {
        const r = run(id);
        return r ? { endedAt: r.endedAt, keep: r.stage === AWAITING_REVIEWER } : null;
      },
    });
  } catch (err) {
    console.warn(`palimpsest: sweeping the runs dir failed: ${errText(err)}`);
  }
  return out;
}

/**
 * Whether a run's dir is one the ended-run sweep may clear: a run of the
 * market that has an outcome, is not live in this engine and is not parked
 * for a reviewer. Any other name under the runs dir (a live run, a waiting
 * one, a baseline, a verify or arena root, a name no run has) is never swept.
 */
function sweepable(id: string): boolean {
  if (live.has(id)) return false;
  const r = run(id);
  return !!r && r.outcome !== null && r.outcome !== undefined && r.stage !== AWAITING_REVIEWER;
}

/**
 * Kills what a run that has ended left running in its run dir, found by
 * working directory (reapEndedRunDirs): at each run's close, every 10
 * minutes and at engine start. The backstop for a process every in-run reap
 * missed (run-de751bdd0eac: a nested test's arena grade, in its own group,
 * outlived the run, the engine restart and every reap for 10 hours).
 */
export async function sweepEndedRuns(o: { reap?: typeof reapEndedRunDirs } = {}): Promise<number[]> {
  const hits = await (o.reap ?? reapEndedRunDirs)({ runsDir: paths().runs, ended: sweepable });
  if (hits.length) console.warn(`palimpsest: killed ${hits.length} process(es) left running in ended runs' dirs: ${hits.map((h) => `${h.pid} (${h.runId})`).join(', ')}`);
  return hits.map((h) => h.pid);
}

/** How often the engine sweeps ended runs' dirs. */
export const SWEEP_ENDED_MS = 10 * 60_000;

/** Run roots of the school's test checks are named `verify-<owner>__<repo>-<sha12>` (school/history.ts verifyRunId). */
export const VERIFY_RUN_PREFIX = 'verify-';

/**
 * At engine start: a school test check the last engine left running (it
 * survives with PPID 1) is killed by run-root membership, and its run dir is
 * removed. Only `verify-*` roots under the runs dir are touched.
 */
export async function reapVerifyRuns(opts: { reap?: (runRoot: string) => Promise<number[]> } = {}): Promise<string[]> {
  const reap = opts.reap ?? reapRun;
  let names: string[];
  try {
    names = readdirSync(paths().runs);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of names) {
    if (!name.startsWith(VERIFY_RUN_PREFIX)) continue;
    const runRoot = join(paths().runs, name);
    try {
      await reap(runRoot);
    } catch (err) {
      console.warn(`palimpsest: reaping leftover verify run ${name} failed: ${errText(err)}`);
    }
    removeTree(runRoot);
    out.push(name);
  }
  return out;
}

// ---------------------------------------------------------------- halts (self-halt, ruling 30)

/**
 * Halts the market on a repo: every job not yet settled moves to `halted`
 * (a waiting one remembers it, ruling 30) and its live run is killed.
 * Records `repo.halted`. Tasks 15 and 16 call it for three failed
 * inspections and for a revert.
 */
export function haltRepo(fullName: string, reason: string, at: string = new Date().toISOString(), o: { exceptRun?: string } = {}): Repo {
  const repo = updateRepoMarket(fullName, { halted: { at, reason } });
  record('repo.halted', { repo: fullName, reason, at });
  emit('repo.halted', { repo });
  const spared = o.exceptRun ? (live.get(o.exceptRun)?.run.jobId ?? run(o.exceptRun)?.jobId ?? null) : null;
  for (const j of listJobs({ repo: fullName, status: HALTABLE })) {
    // The run that halts its own repo (its inspection was the third failure) settles its job itself.
    if (j.id === spared) continue;
    try {
      transition(j, 'halted');
    } catch (err) {
      console.error(`palimpsest: could not halt job ${j.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  for (const st of [...live.values()]) if (st.run.repo === fullName && st.run.id !== o.exceptRun) kill(st.run.id, `The market on ${fullName} is halted: ${reason}`);
  return repo;
}

/**
 * Moves one halted job back (ruling 30): to `waiting` when it was halted from
 * waiting (its PR is still open, so it is never re-bid), else to `open` with
 * its bidding and inconclusive count cleared. Throws when the move is refused.
 */
export function resumeJob(j: Job): Job {
  if (j.haltedFrom === 'waiting') return transition(j, 'waiting');
  return transition(j, 'open', { runId: null, awardedBid: null, bidsCloseAt: null, inconclusive: 0, engineFailures: 0, haltNote: null });
}

/**
 * Clears a repo's halt and strikes (`repo.resumed`) and moves each halted
 * job back: to `waiting` when it was halted from waiting (its PR is still
 * open, so it is never re-bid), else to `open`.
 */
export function resumeRepo(fullName: string, at: string = new Date().toISOString()): Repo {
  const repo = updateRepoMarket(fullName, { halted: null, strikes: 0 });
  record('repo.resumed', { repo: fullName, at });
  emit('repo.resumed', { repo });
  for (const j of listJobs({ repo: fullName, status: 'halted' })) {
    try {
      resumeJob(j);
    } catch (err) {
      console.error(`palimpsest: could not resume job ${j.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return repo;
}

// ---------------------------------------------------------------- the scheduler

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The scheduler. Creating it wires keep-awake into the treasury and listens
 * for the hard stop; start() is always called at engine start and every tick
 * gates itself on the stop file.
 */
export function createScheduler(deps: SchedulerDeps): Scheduler {
  const given = Object.fromEntries(Object.entries(deps).filter(([, v]) => v !== undefined)) as Partial<Config>;
  config = { ...defaults(), ...given };
  registerKeepAwake(keepAwakeState);
  onHardStop(() => {
    // The treasury has already aborted the leases; name the reason on the runs it hit.
    for (const st of live.values()) if (st.lease.signal.aborted && !st.killReason) st.killReason = reasonOf(st);
    updateKeepAwake();
  });

  const lastPoll = new Map<string, number>();
  const collecting = new Set<string>();
  let lastDay: string | null = config.lastDay ?? null;
  let lastRefusal: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  let current: Promise<void> | null = null;

  /**
   * Every run parked for a reviewer, each tick: one whose job moved on (withdrawn,
   * halted, closed) ends killed; one whose wait passed MAX_REVIEW_WAIT_MS ends
   * inconclusive as it would have without the wait; one on a market-on repo with
   * no live run, whose reviewer can start now (the budget open, a slot free, the
   * school not holding the local slot), is made live and takes its review up.
   */
  async function resumeParked(now: number, eligible: Set<string>): Promise<void> {
    for (const r of parkedRuns()) {
      if (live.has(r.id)) continue;
      try {
        const wait = r.reviewWait;
        const j = storedJob(r.jobId);
        if (!j || j.runId !== r.id || j.status !== 'inspecting') {
          endParked(r, 'killed', PARKED_JOB_MOVED, 'none');
          continue;
        }
        if (!wait || !existsSync(join(paths().runs, r.id, 'repo'))) {
          endParked(r, 'crashed', PARKED_LOST, 'engine');
          continue;
        }
        if (now - Date.parse(wait.since) >= MAX_REVIEW_WAIT_MS) {
          waitedOut(r, j, wait);
          continue;
        }
        if (wait.lastTriedAt && now - Date.parse(wait.lastTriedAt) < REVIEW_RETRY_MS) continue;
        if (!eligible.has(r.repo) || repoBusy(r.repo)) continue;
        const repo = getRepo(r.repo);
        const a = storedAgent(r.agentId);
        const bid = bidById(r.bidId);
        if (!repo || !a || !bid) {
          endParked(r, 'crashed', PARKED_LOST, 'engine');
          continue;
        }
        const lease = await reviewLease(r, repo, wait, now);
        if (!lease) continue;
        const problem = await config.preflight();
        // Nothing may have moved while we waited: the run, its job and its repo are read again.
        const cur = run(r.id);
        const curJob = storedJob(r.jobId);
        if (problem || repoBusy(r.repo) || live.has(r.id) || cur?.stage !== AWAITING_REVIEWER || cur.outcome !== null || curJob?.runId !== r.id || curJob.status !== 'inspecting') {
          lease.release();
          continue;
        }
        const st = beginResumed(cur, curJob, bid, a, repo, lease);
        track(resumeLifecycle(st, wait)).catch((err) => console.error(`palimpsest: the review of run ${r.id} did not resume: ${errText(err)}`));
      } catch (err) {
        console.error(`palimpsest: the parked review of run ${r.id} could not be handled: ${errText(err)}`);
      }
    }
  }

  async function startRuns(now: number, eligible: Set<string>): Promise<void> {
    const due = listJobs({ status: 'awarded' }).filter((j) => eligible.has(j.repo) && !(j.runId && live.has(j.runId)));
    if (due.length === 0) return;
    const problem = await config.preflight();
    if (problem) {
      if (problem !== lastRefusal) console.warn(`palimpsest: ${problem}`);
      lastRefusal = problem;
      return;
    }
    lastRefusal = null;
    const busy = new Set<string>();
    for (const j of due) {
      if (busy.has(j.repo) || repoBusy(j.repo)) continue;
      const bid = j.awardedBid ? bidById(j.awardedBid) : null;
      const a = bid ? storedAgent(bid.agentId) : null;
      if (!bid || !a || a.retired) {
        // The winner can no longer work (retired, bankrupt firm): the job goes back on the board.
        try {
          transition(j, 'open', { awardedBid: null, bidsCloseAt: null, runId: null });
        } catch (err) {
          console.error(`palimpsest: could not reopen job ${j.id}: ${errText(err)}`);
        }
        continue;
      }
      const got = await acquire(a.model, 'work', bid.price, { now });
      if (!got.ok) continue;
      busy.add(j.repo);
      track(startRun(bid, { lease: got.lease })).catch((err) => console.error(`palimpsest: run for job ${j.id} did not start: ${errText(err)}`));
    }
  }

  async function tickOnce(): Promise<void> {
    const now = config.now();
    if (existsSync(paths().stop)) {
      for (const id of [...live.keys()]) kill(id, STOP_REASON);
      for (const id of liveAuditsNow()) killAudit(id, STOP_REASON);
      // The treasury read sees the stop file and aborts every lease, bid-time plan calls included, even with no run live.
      try {
        treasury(now);
      } catch (err) {
        console.warn(`palimpsest: the treasury could not be read: ${errText(err)}`);
      }
      updateKeepAwake();
      return;
    }
    try {
      treasury(now);
    } catch (err) {
      console.warn(`palimpsest: the treasury could not be read: ${errText(err)}`);
    }

    const repos = listRepos().filter((r) => r.connected && r.market && !r.halted);
    const eligible = new Set(repos.map((r) => r.fullName));

    for (const r of repos) {
      const last = lastPoll.get(r.fullName);
      if (last !== undefined && now - last < POLL_MS) continue;
      lastPoll.set(r.fullName, now);
      try {
        await config.pollJobs(r, { kill: (jobId) => killJob(jobId) });
      } catch (err) {
        console.warn(`palimpsest: polling ${r.fullName} failed: ${errText(err)}`);
      }
    }

    for (const j of listJobs({ status: 'open' })) {
      if (!eligible.has(j.repo)) continue;
      try {
        openBidding(j, now);
      } catch (err) {
        console.error(`palimpsest: could not open bidding on ${j.id}: ${errText(err)}`);
      }
    }

    const fetching = new Map<string, Promise<unknown>>();
    for (const j of listJobs({ status: 'bidding' })) {
      if (!eligible.has(j.repo)) continue;
      const key = `${j.id} ${j.bidsCloseAt}`;
      if (collecting.has(key)) continue;
      collecting.add(key);
      // Plans are made against the repo as it is now: its mirror is fetched first, for at most bidSyncMs so the
      // window stays whole. A fetch that fails or is slow is only logged; the round goes on with the mirror as it is,
      // and the run fetches again before it clones.
      let fetched = fetching.get(j.repo);
      if (!fetched) {
        fetched = withinMs(syncRepo(j.repo), config.bidSyncMs, j.repo).catch((err) => console.warn(`palimpsest: fetching ${j.repo} before bidding failed: ${errText(err)}`));
        fetching.set(j.repo, fetched);
      }
      track(fetched.then(() => collectBids(j, now))).catch((err) => console.error(`palimpsest: collecting bids on ${j.id} failed: ${errText(err)}`));
    }

    for (const j of listJobs({ status: 'bidding' })) {
      if (!eligible.has(j.repo)) continue;
      try {
        award(j, now);
      } catch (err) {
        console.error(`palimpsest: the award on ${j.id} failed: ${errText(err)}`);
      }
    }
    // Forget rounds that are over.
    const biddingNow = new Set(listJobs({ status: 'bidding' }).map((j) => `${j.id} ${j.bidsCloseAt}`));
    for (const key of [...collecting]) if (!biddingNow.has(key)) collecting.delete(key);

    // A change waiting for a reviewer is taken up before new runs take the slots; one whose wait ran out ends.
    await resumeParked(now, eligible);
    // While the engine drains for a restart (engine/drain.ts) no new run or audit starts: awarded jobs wait in
    // the queue, and everything already under way (runs, parked reviews, PR polls, deploy watches) goes on.
    const drained = draining(now);
    // Dec 3: a waiting PR that conflicts with its default branch is brought up to date before a new run takes the
    // repo's slot, so it stands mergeable again as soon as it can (pr-update.ts).
    if (!drained) await startRefreshes(now, eligible);
    if (!drained) await startRuns(now, eligible);
    // The README audits (Phase 3) start outside the market-on filter, so an on-demand audit on a market-off repo runs.
    if (!drained) track(startQueuedAudit({ now: config.now, preflight: config.preflight, quiet: config.quiet, reap: config.reap, installDeps: config.installDeps, wallMs: config.runWallMs, onLive: syncWatcher, sync: syncRepo })).catch((err) => console.error(`palimpsest: the audit did not start: ${errText(err)}`));

    for (const step of [config.pollPRs, config.watchDeploys, config.watchReverts, config.pollFixPRs, config.pollDependencies]) {
      try {
        await step?.(now);
      } catch (err) {
        console.warn(`palimpsest: ${errText(err)}`);
      }
    }
    const day = localDay(now);
    if (lastDay !== null && day !== lastDay && config.daily) {
      try {
        await config.daily(lastDay);
      } catch (err) {
        console.warn(`palimpsest: the daily tick failed: ${errText(err)}`);
      }
    }
    lastDay = day;
    updateKeepAwake();
  }

  const tick = (): Promise<void> => {
    if (current) return current;
    current = tickOnce()
      .catch((err) => console.error(`palimpsest: the scheduler tick failed: ${errText(err)}`))
      .finally(() => {
        current = null;
      });
    return current;
  };

  return {
    tick,
    start(intervalMs = TICK_MS) {
      if (timer) return;
      void tick();
      timer = setInterval(() => void tick(), intervalMs);
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      // Shutdown: every live run is killed, then closed, reaped and released by its own lifecycle;
      // every other lease (bid-time plan calls, queued ones too) is aborted so nothing keeps the wait open.
      for (const id of [...live.keys()]) kill(id, SHUTDOWN_REASON);
      const audits = killLiveAudits(SHUTDOWN_REASON);
      abortAllLeases(new Error(SHUTDOWN_REASON));
      while (current || pending.size > 0) await Promise.allSettled([current, ...pending]);
      await audits;
    },
    async idle() {
      while (current || pending.size > 0) {
        await Promise.allSettled([current, ...pending]);
      }
    },
    watch: watchOnce,
  };
}

/** Grace a shutdown gets before the process exits anyway. */
export const SHUTDOWN_GRACE_MS = 10_000;

/** Reaps every live run's root, best effort, each bounded by `ms`. */
export async function reapLiveRuns(ms = 3_000): Promise<void> {
  await Promise.allSettled(
    [...[...live.values()].map((st) => st.runRoot), ...liveAuditRoots()].map((runRoot) =>
      Promise.race([config.reap(runRoot), new Promise((r) => setTimeout(r, ms).unref?.())]),
    ),
  );
}

/**
 * The engine's signal handler. The first signal stops the scheduler (live
 * runs killed and reaped, every lease aborted), closes the server and
 * exits; past `graceMs` it reaps what is left, best effort, and exits
 * anyway. A second signal exits at once.
 */
export function shutdownHandler(
  scheduler: Pick<Scheduler, 'stop'>,
  o: { close: () => Promise<void>; exit: (code: number) => void; graceMs?: number; log?: (line: string) => void },
): (signal: string) => void {
  let shuttingDown = false;
  return (signal) => {
    if (shuttingDown) {
      o.log?.(`Palimpsest engine received ${signal} again, exiting now`);
      o.exit(1);
      return;
    }
    shuttingDown = true;
    o.log?.(`Palimpsest engine received ${signal}, shutting down`);
    const hard = setTimeout(() => {
      o.log?.('Palimpsest engine shutdown took too long, exiting');
      void reapLiveRuns().finally(() => o.exit(1));
    }, o.graceMs ?? SHUTDOWN_GRACE_MS);
    void scheduler
      .stop()
      .catch(() => {})
      .then(() => o.close())
      .then(
        () => {
          clearTimeout(hard);
          o.exit(0);
        },
        () => {
          clearTimeout(hard);
          o.exit(1);
        },
      );
  };
}

/**
 * Kills every live run and waits until every tracked run and bid collection
 * has finished its tail (run.ended, the job's return, the reap). Tests call it
 * before they restore PALIMPSEST_HOME, so no tail writes after the temp home
 * is gone. Throws after `ms` rather than hang.
 */
export async function settleRuns(ms = 20_000): Promise<void> {
  for (const id of [...live.keys()]) kill(id, 'reset');
  const deadline = Date.now() + ms;
  while (pending.size > 0) {
    if (Date.now() > deadline) throw new Error(`settleRuns: ${pending.size} run tail(s) still in flight after ${ms} ms`);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...pending]), new Promise((r) => (timer = setTimeout(r, 250)))]);
    clearTimeout(timer);
    for (const id of [...live.keys()]) kill(id, 'reset');
  }
}

/** Forgets every live run, the watcher, keep-awake and the configuration. For tests. */
export function resetRuns(): void {
  for (const st of live.values()) abortLease(st.lease, new Error('reset'));
  live.clear();
  resetAudits();
  pending.clear();
  if (watcher) clearInterval(watcher);
  watcher = null;
  if (caffeinate) caffeinate.kill('SIGTERM');
  caffeinate = null;
  preflightOk = null;
  syncing.clear();
  config = defaults();
}
