/**
 * The deploy watch (Dec 1): after a city change merges, its production
 * deploy is read from GitHub until it ends.
 *
 * Job job-f871c5a6bf29 merged a build script Vercel could not run on
 * AllStreets/F1PixelCup, and every production deploy after it failed while
 * the city counted the job a success. Vercel writes each deploy to GitHub as
 * a deployment of the commit with statuses (environment `Production` or
 * `Preview`, state success, failure or error, and a description naming the
 * `vercel inspect` command for the build log), so the city reads those.
 *
 * Every scheduler tick, each city run that ended merged in the last
 * DEPLOY_WATCH_MS (push mode, the city's own PR merge, or his merge of a
 * city PR with only his own commits on top) is watched, on a repo that
 * deploys to Vercel (vercel.json, .vercel or .vercelignore at the merge, or
 * Vercel deployments on GitHub). A run merged with anyone else's changes is
 * not, and his merges of his own commits never are: they are no run. Only
 * Production deployments Vercel itself made count. Reads back off while
 * nothing has ended (1, 2, then every 4 minutes), and each read lists the
 * sha's deployments and reads the newest one's status alone. Then:
 * - success: `deploy.ok`, and the watch of that merge ends;
 * - failure or error: read again after DEPLOY_CONFIRM_MS, so a redeploy or a
 *   passing error can clear it. Still failing, `deploy.failed { repo, sha,
 *   runId, jobId, description, blamed }` is recorded and a high-tier fix job
 *   is proposed (opened at once in push mode). The merge is blamed only when
 *   the Production deploy before it (its parent's, else the repo's last one
 *   before it) had passed: then a scar is laid on the job's floor as a failed
 *   inspection lays one, the firm's advance and pay are taken back ('deploy
 *   failed'), the merge counts as not lasting in reputation and the
 *   durability net, and a plain lesson is left on the repo. A build that was
 *   already failing, or a deploy before it that cannot be read, blames no one.
 * What a failure moves is settled again each tick for a day (settleFailures):
 * every step is idempotent, so one that threw is done on a later tick.
 */
import type { Job, Run } from '../../shared/types.js';
import { emit } from '../events.js';
import { getRunner } from '../exec.js';
import { latestProduction, productionBefore, TERMINAL_STATES, type DeployStatus } from '../github.js';
import { deployBuild, deployLesson, deploysViaGitHub, parseIgnore, scriptsOf, vercelSignals } from '../guild/deploy.js';
import { query, record, type LedgerEntry } from '../ledger.js';
import { mirrorDir, mirrorReadEnv, syncMirror } from '../mirror.js';
import { addRepoLesson, earnedFloors, getRepo } from '../repos.js';
import { job as storedJob, postDeployFix } from './jobs.js';
import { listRuns, run as storedRun } from './runs.js';
import { layScar, repoFloorId, repoTowerId } from './ship.js';
import { clawBack } from './treasury.js';

export { isProduction } from '../github.js';

/** How long after a city merge its deploy is watched. */
export const DEPLOY_WATCH_MS = 20 * 60_000;
/** How long a failure must stand before the city acts on it: a redeploy or a passing Vercel error may clear it. */
export const DEPLOY_CONFIRM_MS = 3 * 60_000;
/** The waits between reads while nothing has ended: 1, 2, then every 4 minutes. */
export const DEPLOY_BACKOFF_MS = [60_000, 2 * 60_000, 4 * 60_000] as const;
/** How long a recorded failure's follow-through is settled again on each tick. */
export const SETTLE_MS = 24 * 3600_000;
/** The reason a failed deploy's clawback carries. */
export const DEPLOY_FAILED = 'deploy failed' as const;

const SHA = /^[0-9a-f]{40}$/;

/** Per watched run: when it may be read next, how many reads found nothing ended, and when a failure was first seen. */
interface WatchState {
  next: number;
  waits: number;
  failSeenAt: number | null;
  /** The deployment whose failure `failSeenAt` dates: a different deployment's failure starts its own 3 minutes. */
  failId?: number | null;
}
const states = new Map<string, WatchState>();
/** Runs whose lesson step has run in this process (the lesson may already stand, so no new `repo.lesson` says so). */
const lessonDone = new Set<string>();

/** Forgets every watch's pace and first-seen failure (tests). */
export function resetDeployWatch(): void {
  states.clear();
  lessonDone.clear();
}

/** The data a `deploy.failed` carries. */
export interface DeployFailed {
  repo: string;
  sha: string;
  runId: string;
  jobId: string;
  deploymentId: number;
  environment: string;
  description: string;
  url: string | null;
  /** Whether the merge broke a deploy that had passed (false: it was failing before, or that could not be read). */
  blamed: boolean;
  /** The Production deploy before it, as it was read. */
  previous: { sha: string; state: string } | null;
  at: string;
}

/** Whether a `deploy.failed` blames its merge; one written before blame existed did. */
export function blamed(e: Pick<LedgerEntry, 'data'>): boolean {
  return (e.data as { blamed?: unknown } | null)?.blamed !== false;
}

/** Whether a run's deploy already has its outcome on the ledger. */
function settled(runId: string): boolean {
  return query({ kind: ['deploy.ok', 'deploy.failed'], runId }).length > 0;
}

/**
 * The city merges whose deploy is still watched at `now`: runs that ended
 * merged (never one merged with someone else's changes) within
 * DEPLOY_WATCH_MS, or a little after while a failure waits to be confirmed,
 * with a merge sha, whose deploy has no outcome yet.
 */
export function watchedMerges(now: number): Run[] {
  return listRuns().filter((r) => {
    if (r.outcome !== 'merged' || r.mergedWithChanges || !r.mergeSha || !SHA.test(r.mergeSha) || !r.endedAt) return false;
    const ended = Date.parse(r.endedAt);
    if (!Number.isFinite(ended) || now < ended) return false;
    const limit = DEPLOY_WATCH_MS + (states.get(r.id)?.failSeenAt != null ? DEPLOY_CONFIRM_MS + DEPLOY_BACKOFF_MS[0] : 0);
    if (now - ended > limit) return false;
    return !settled(r.id);
  });
}

/** Whether the repo deploys to Vercel: its files at the merge, else GitHub (cached per repo). */
async function deploysToVercel(fullName: string, sha: string): Promise<boolean> {
  try {
    const ls = await getRunner()('git', ['-C', mirrorDir(fullName), 'ls-tree', '-z', '--name-only', sha], { timeoutMs: 60_000, env: mirrorReadEnv() });
    if (ls.code === 0 && vercelSignals(ls.stdout.split('\0').filter(Boolean))) return true;
  } catch {
    // GitHub may still say
  }
  return deploysViaGitHub(fullName);
}

/** Every watched merge's deploy at its own pace, then the follow-through of recent failures; the scheduler calls it every tick. */
export async function watchDeploys(now: number = Date.now()): Promise<void> {
  for (const r of watchedMerges(now)) {
    const st = states.get(r.id);
    if (st && now < st.next) continue;
    try {
      if (!st && !(await deploysToVercel(r.repo, r.mergeSha as string))) {
        // Not a Vercel repo: read once to know, then left alone for the rest of its window.
        states.set(r.id, { next: Number.POSITIVE_INFINITY, waits: 0, failSeenAt: null });
        continue;
      }
      await readDeploy(r, now);
    } catch (err) {
      console.warn(`palimpsest: could not read the deploy of ${r.repo} at ${r.mergeSha?.slice(0, 7)}: ${err instanceof Error ? err.message : String(err)}`);
      waitMore(r.id, now);
    }
  }
  await settleFailures(now);
}

function waitMore(runId: string, now: number): void {
  const st = states.get(runId) ?? { next: 0, waits: 0, failSeenAt: null };
  st.next = now + DEPLOY_BACKOFF_MS[Math.min(st.waits, DEPLOY_BACKOFF_MS.length - 1)];
  st.waits++;
  states.set(runId, st);
}

export type DeployRead = 'ok' | 'failed' | 'failing' | 'pending' | 'none';

/**
 * One read of a merged run's deploy. `failing` is a failure seen but not
 * yet acted on (it waits DEPLOY_CONFIRM_MS); `failed` is acted on.
 */
export async function readDeploy(r: Run, now: number = Date.now()): Promise<DeployRead> {
  const sha = r.mergeSha;
  if (!sha || !SHA.test(sha) || settled(r.id)) return 'none';
  const d = await latestProduction(r.repo, sha);
  const st = states.get(r.id) ?? { next: 0, waits: 0, failSeenAt: null };
  states.set(r.id, st);
  if (!d || !TERMINAL_STATES.has(d.state)) {
    waitMore(r.id, now);
    return d ? 'pending' : 'none';
  }
  const base = { repo: r.repo, sha, runId: r.id, jobId: r.jobId, deploymentId: d.deploymentId, environment: d.environment, description: d.description, url: d.url, at: new Date(now).toISOString() };
  if (d.state === 'success') {
    record('deploy.ok', base);
    emit('deploy.ok', base);
    states.delete(r.id);
    return 'ok';
  }
  // A redeploy that fails is a new failure: it stands its own 3 minutes.
  if (st.failId !== d.deploymentId) {
    st.failSeenAt = null;
    st.failId = d.deploymentId;
  }
  if (st.failSeenAt === null || now - st.failSeenAt < DEPLOY_CONFIRM_MS) {
    if (st.failSeenAt === null) st.failSeenAt = now;
    st.next = st.failSeenAt + DEPLOY_CONFIRM_MS;
    return 'failing';
  }
  const previous = await deployBefore(r.repo, sha, d);
  const data: DeployFailed = { ...base, blamed: previous?.state === 'success', previous: previous ? { sha: previous.sha, state: previous.state } : null };
  // The ledger first: it ends the watch of this merge, and reputation and the durability net read it.
  record('deploy.failed', data);
  emit('deploy.failed', data);
  states.delete(r.id);
  await settleFailure(data, now);
  return 'failed';
}

/** The parent commit of `sha` in the mirror (its first parent), or null. */
async function parentOf(fullName: string, sha: string): Promise<string | null> {
  try {
    await syncMirror(fullName);
  } catch {
    // the mirror as it is may hold the merge
  }
  const r = await getRunner()('git', ['-C', mirrorDir(fullName), 'rev-parse', '--verify', '--quiet', `${sha}^1`], { timeoutMs: 60_000, env: mirrorReadEnv() });
  const p = r.stdout.trim();
  return r.code === 0 && SHA.test(p) ? p : null;
}

/** The Production deploy before the merge: its parent's, else the repo's last one before it. Null when none can be read. */
async function deployBefore(fullName: string, sha: string, d: DeployStatus): Promise<DeployStatus | null> {
  try {
    const parent = await parentOf(fullName, sha);
    const own = parent ? await latestProduction(fullName, parent) : null;
    if (own && TERMINAL_STATES.has(own.state)) return own;
    return await productionBefore(fullName, d.createdAt, sha);
  } catch {
    return null;
  }
}

/** The build Vercel ran at `sha` and its .vercelignore, read from the mirror, for the lesson; empty when the mirror cannot say. */
async function buildAt(fullName: string, sha: string): Promise<{ pkg: string | null; vercel: string | null; ignore: string | null; names: string[] }> {
  const out = { pkg: null as string | null, vercel: null as string | null, ignore: null as string | null, names: [] as string[] };
  const runner = getRunner();
  const dir = mirrorDir(fullName);
  const ls = await runner('git', ['-C', dir, 'ls-tree', '-z', '--name-only', sha], { timeoutMs: 60_000, env: mirrorReadEnv() });
  if (ls.code !== 0) return out;
  out.names = ls.stdout.split('\0').filter(Boolean);
  const show = async (name: string) => {
    if (!out.names.includes(name)) return null;
    const r = await runner('git', ['-C', dir, 'show', `${sha}:${name}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
    return r.code === 0 && r.stdout.length <= 1024 * 1024 ? r.stdout : null;
  };
  out.pkg = await show('package.json');
  out.vercel = await show('vercel.json');
  out.ignore = await show('.vercelignore');
  return out;
}

/** The lesson a blamed failure leaves (guild/deploy.ts deployLesson), from the merge as the mirror holds it. Never a job's title. */
export async function lessonFor(fullName: string, sha: string): Promise<string> {
  let at = { pkg: null as string | null, vercel: null as string | null, ignore: null as string | null, names: [] as string[] };
  try {
    at = await buildAt(fullName, sha);
  } catch {
    // the general lesson stands
  }
  return deployLesson({ sha, build: deployBuild(at.names, at.pkg, at.vercel), scripts: scriptsOf(at.pkg), ignore: parseIgnore(at.ignore) });
}

/** One step of the follow-through, logged and passed over when it throws, so the rest still happen and the next tick tries again. */
async function step(what: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`palimpsest: after a failed deploy, ${what} failed (tried again next tick): ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Whether a lesson from this run is already on the ledger. */
function lessonLeft(runId: string): boolean {
  return query({ kind: 'repo.lesson' }).some((e) => (e.data as { lesson?: { from?: { runId?: unknown } | null } }).lesson?.from?.runId === runId);
}

/**
 * What a recorded failure moves, each step idempotent: the fix job (always;
 * once per sha), and for a blamed merge the scar (once per run), the
 * clawback (only what the job still holds) and the lesson (once per run).
 */
async function settleFailure(f: DeployFailed, now: number): Promise<void> {
  const job: Job | null = storedJob(f.jobId);
  const r: Run | null = storedRun(f.runId);
  const repo = getRepo(f.repo);
  if (!job || !r) return;
  if (repo) await step('the fix job', () => postDeployFix({ repo, failed: job, sha: f.sha, description: f.description, url: f.url }));
  if (!f.blamed) return;
  await step('the scar', () => {
    const id = `${f.repo}#deploy-scar-${r.id}`;
    const tower = earnedFloors(repoTowerId(f.repo));
    if (tower.some((x) => x.id === id)) return;
    const lit = tower.find((x) => x.id === repoFloorId(f.repo, job.id));
    layScar(r, job, lit?.lines ?? 0, { id, title: `Deploy failed: ${job.title}`, refs: [f.sha.slice(0, 7)], url: f.url });
  });
  await step('the clawback', () => clawBack(job.id, DEPLOY_FAILED, now));
  if (!lessonDone.has(r.id) && !lessonLeft(r.id)) {
    await step('the lesson', async () => {
      addRepoLesson(f.repo, await lessonFor(f.repo, f.sha), { runId: r.id, jobId: job.id, sha: f.sha }, now);
      lessonDone.add(r.id);
    });
  }
}

/** Settles again every failure of the last SETTLE_MS, so a step that threw is done on a later tick. */
export async function settleFailures(now: number = Date.now()): Promise<void> {
  for (const e of query({ kind: 'deploy.failed', from: new Date(now - SETTLE_MS).toISOString() })) {
    const f = e.data as DeployFailed;
    if (typeof f?.runId !== 'string' || typeof f.jobId !== 'string') continue;
    await settleFailure({ ...f, blamed: blamed(e) }, now);
  }
}
