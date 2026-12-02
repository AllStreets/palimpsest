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
 * city PR, with or without his own commits on top) has its merge sha's
 * deployments read, at most every DEPLOY_POLL_MS. Only runs are ever
 * watched, so his merges of his own commits never are. The newest
 * Production deployment decides:
 * - success: `deploy.ok`, and the watch of that merge ends;
 * - failure or error: `deploy.failed { repo, sha, runId, jobId,
 *   description }`, a scar on the job's floor as a failed inspection lays,
 *   the firm's advance and pay taken back ('deploy failed'), the merge
 *   counted as not lasting in the firm's reputation and the durability net
 *   (both read `deploy.failed`), a high-tier fix job proposed on the repo
 *   (opened at once in push mode) and a plain lesson left on the repo that
 *   every later plan and work prompt reads.
 * Anything else (pending, building, no deployment yet) is read again next
 * time, until the window ends.
 */
import type { Job, Repo, Run } from '../../shared/types.js';
import { emit } from '../events.js';
import { getRunner } from '../exec.js';
import { deploymentStatuses, type DeployStatus } from '../github.js';
import { deployBuild, deployLesson, parseIgnore, scriptsOf } from '../guild/deploy.js';
import { query, record } from '../ledger.js';
import { mirrorDir, mirrorReadEnv, syncMirror } from '../mirror.js';
import { addRepoLesson, earnedFloors, getRepo } from '../repos.js';
import { job as storedJob, postDeployFix } from './jobs.js';
import { listRuns } from './runs.js';
import { layScar, repoFloorId, repoTowerId } from './ship.js';
import { clawBack } from './treasury.js';

/** How long after a city merge its deploy is watched. */
export const DEPLOY_WATCH_MS = 20 * 60_000;
/** How often one merge's deployments are read. */
export const DEPLOY_POLL_MS = 60_000;
/** The reason a failed deploy's clawback carries. */
export const DEPLOY_FAILED = 'deploy failed' as const;

const SHA = /^[0-9a-f]{40}$/;
const lastRead = new Map<string, number>();

/** Forgets when each merge was last read (tests). */
export function resetDeployWatch(): void {
  lastRead.clear();
}

/** A Production deployment, as Vercel names its environment (`Production`, or `Production – <project>`). */
export function isProduction(d: Pick<DeployStatus, 'environment'>): boolean {
  return /^production\b/i.test(d.environment.trim());
}

/** Whether a run's deploy already has its outcome on the ledger. */
function settled(runId: string): boolean {
  return query({ kind: ['deploy.ok', 'deploy.failed'], runId }).length > 0;
}

/**
 * The city merges whose deploy is still watched at `now`: runs that ended
 * merged (never one merged with someone else's changes) within
 * DEPLOY_WATCH_MS, with a merge sha, whose deploy has no outcome yet.
 */
export function watchedMerges(now: number): Run[] {
  return listRuns().filter((r) => {
    if (r.outcome !== 'merged' || r.mergedWithChanges || !r.mergeSha || !SHA.test(r.mergeSha) || !r.endedAt) return false;
    const ended = Date.parse(r.endedAt);
    if (!Number.isFinite(ended) || now < ended || now - ended > DEPLOY_WATCH_MS) return false;
    return !settled(r.id);
  });
}

/** Every watched merge's deploy, each read at most every DEPLOY_POLL_MS; the scheduler calls it every tick. */
export async function watchDeploys(now: number = Date.now()): Promise<void> {
  for (const r of watchedMerges(now)) {
    if (now - (lastRead.get(r.id) ?? -Infinity) < DEPLOY_POLL_MS) continue;
    lastRead.set(r.id, now);
    try {
      await readDeploy(r, now);
    } catch (err) {
      console.warn(`palimpsest: could not read the deploy of ${r.repo} at ${r.mergeSha?.slice(0, 7)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export type DeployRead = 'ok' | 'failed' | 'pending' | 'none';

/** One read of a merged run's deploy, acting on its outcome (see the top of this file). */
export async function readDeploy(r: Run, now: number = Date.now()): Promise<DeployRead> {
  const sha = r.mergeSha;
  if (!sha || !SHA.test(sha) || settled(r.id)) return 'none';
  const prod = (await deploymentStatuses(r.repo, sha)).filter(isProduction);
  if (!prod.length) return 'none';
  // deploymentStatuses gives them newest first: a redeploy of the same sha decides over an older try.
  const d = prod[0];
  const base = { repo: r.repo, sha, runId: r.id, jobId: r.jobId, deploymentId: d.deploymentId, environment: d.environment, description: d.description, url: d.url, at: new Date(now).toISOString() };
  if (d.state === 'success') {
    record('deploy.ok', base);
    emit('deploy.ok', base);
    return 'ok';
  }
  if (d.state === 'failure' || d.state === 'error') {
    await deployFailed(r, d, base, now);
    return 'failed';
  }
  return 'pending';
}

/** The build Vercel ran at `sha` and its .vercelignore, read from the mirror, for the lesson; empty when the mirror cannot say. */
async function buildAt(fullName: string, sha: string): Promise<{ pkg: string | null; vercel: string | null; ignore: string | null; names: string[] }> {
  const out = { pkg: null as string | null, vercel: null as string | null, ignore: null as string | null, names: [] as string[] };
  try {
    await syncMirror(fullName);
  } catch {
    // the mirror as it is may still hold the merge
  }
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

/** The lesson the failed deploy leaves (guild/deploy.ts deployLesson), from the merge as the mirror holds it. */
export async function lessonFor(r: Run, job: Pick<Job, 'title'>): Promise<string> {
  let at = { pkg: null as string | null, vercel: null as string | null, ignore: null as string | null, names: [] as string[] };
  try {
    at = await buildAt(r.repo, r.mergeSha as string);
  } catch {
    // the general lesson stands
  }
  return deployLesson({ title: job.title, build: deployBuild(at.names, at.pkg, at.vercel), scripts: scriptsOf(at.pkg), ignore: parseIgnore(at.ignore) });
}

/** One step of the failure, logged and passed over when it throws, so the rest still happen. */
async function step(what: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`palimpsest: after a failed deploy, ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function deployFailed(r: Run, d: DeployStatus, data: Record<string, unknown>, now: number): Promise<void> {
  // The ledger first: it ends the watch of this merge, and reputation and the durability net read it.
  record('deploy.failed', data);
  emit('deploy.failed', data);
  const job = storedJob(r.jobId);
  const repo: Repo | null = getRepo(r.repo);
  if (!job) return;
  await step('the scar', () => {
    const lit = earnedFloors(repoTowerId(r.repo)).find((f) => f.id === repoFloorId(r.repo, job.id));
    layScar(r, job, lit?.lines ?? 0, {
      id: `${r.repo}#deploy-scar-${r.id}`,
      title: `Deploy failed: ${job.title}`,
      refs: [(r.mergeSha as string).slice(0, 7)],
      url: d.url,
    });
  });
  await step('the clawback', () => clawBack(job.id, DEPLOY_FAILED, now));
  if (!repo) return;
  await step('the fix job', () => postDeployFix({ repo, failed: job, sha: r.mergeSha as string, description: d.description, url: d.url }));
  await step('the lesson', async () => {
    addRepoLesson(r.repo, await lessonFor(r, job), { runId: r.id, jobId: job.id, sha: r.mergeSha as string }, now);
  });
}
