/**
 * Keeping a waiting PR mergeable (Dec 3).
 *
 * When several firms work on one repo, their PRs often touch the same
 * files: once one merges, the others show "This branch has conflicts" on
 * GitHub. He should never be shown a conflicting PR, so the city brings it
 * up to date itself:
 *
 * 1. The PR poll (ship.ts pollPRs) reads GitHub's `mergeable` on every
 *    waiting city PR, on its usual pace and promptly after any merge into
 *    the repo's default branch. `CONFLICTING` marks the run `refresh:
 *    updating` and records `pr.conflict`; `MERGEABLE` clears the mark.
 * 2. Once merges on the repo have settled (UPDATE_SETTLE_MS since the
 *    conflict was seen and since the last merge), the scheduler makes the waiting run live again for a refresh
 *    (runs.ts refreshLifecycle), one at a time per repo like any run. The
 *    engine merges the default branch into the PR's head in a fresh clone.
 *    A clean merge whose checks pass is pushed at once. A conflict (or a
 *    clean merge whose checks fail) goes back to the firm and agent that
 *    built it, as a short "rebuild against main" pass: the conflict, the
 *    job's scope and acceptance, and the rule that both sides' intended
 *    behaviour stays. Its result goes through the normal inspection.
 * 3. The merge commit (parents: the PR's head, then the default branch's
 *    tip; the job's trailer on it) is pushed to the same `palimpsest/<jobId>`
 *    branch as a fast-forward, never forced (`pr.refreshed`).
 *
 * The conflict is not the firm's failure: a refresh never spends one of the
 * job's attempts, lays no scar, never moves the job off `waiting` and never
 * ends the run. A refresh that fails (`pr.refresh.failed`) is tried again
 * after UPDATE_RETRY_MS; after UPDATE_MAX_FAILURES failures, or when
 * someone else has committed to the PR's branch, the row says plainly that
 * it needs him. Dependency PRs are left out: they have their own refresh.
 */
import { UPDATE_MAX_FAILURES, prUpdateWords } from '../../shared/market-rules.js';
import type { Job, PrRefresh, Run } from '../../shared/types.js';
import { record } from '../ledger.js';
import { isDependencyJob, job as storedJob } from './jobs.js';
import { quoteAsData } from './quote.js';
import { listRuns, run as storedRun, updateRun } from './runs.js';

/** How long after the last merge into a repo's default branch its conflicting PRs wait before a refresh starts, so a run of merges settles first. */
export const UPDATE_SETTLE_MS = 2 * 60_000;
/** How long after a failed refresh the next try waits. */
export const UPDATE_RETRY_MS = 10 * 60_000;
/** Failed refreshes before the row says the PR needs him (shared, so his screens say it too). */
export { UPDATE_MAX_FAILURES, prUpdateWords };
/** A refresh's share of the bid's price: the most the firm's rebuild may spend is this times the price, times the usual credit cap factor. */
export const UPDATE_PRICE_SHARE = 0.5;
/** How long after a merge into a repo its waiting PRs are asked about at the fresh pace, however long they have waited. */
export const MAIN_MOVED_HOT_MS = 10 * 60_000;

const iso = (ms: number) => new Date(ms).toISOString();

// ---------------------------------------------------------------- the default branch moving

const mainMoved = new Map<string, number>();

/** A merge into `repo`'s default branch was seen at `now` (his, or the city's). */
export function noteMainMoved(repo: string, now: number): void {
  mainMoved.set(repo, Math.max(now, mainMoved.get(repo) ?? Number.NEGATIVE_INFINITY));
}

/** When a merge into `repo`'s default branch was last seen in this engine's life, or null. */
export function mainMovedAt(repo: string): number | null {
  return mainMoved.get(repo) ?? null;
}

/** Forgets what was seen (tests). */
export function resetPrUpdate(): void {
  mainMoved.clear();
}

// ---------------------------------------------------------------- the mark on the run

/** Whether a job's PR is the city's to refresh here: not a dependency PR, which has its own refresh. */
export function refreshable(j: Pick<Job, 'source'> | null): boolean {
  return !!j && !isDependencyJob(j);
}

/**
 * What GitHub said of a waiting PR's mergeability, at the poll. CONFLICTING
 * marks it `updating` (once; a mark already there, `needs-you` too, stays as
 * it is); MERGEABLE clears any mark; UNKNOWN changes nothing.
 */
export function noteMergeable(r0: Run, mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN', now: number): void {
  const r = storedRun(r0.id);
  if (!r || r.stage !== 'waiting' || r.outcome !== null || !r.prNumber) return;
  if (!refreshable(storedJob(r.jobId))) return;
  const base = { runId: r.id, jobId: r.jobId, repo: r.repo, pr: r.prNumber, prUrl: r.prUrl, at: iso(now) };
  if (mergeable === 'CONFLICTING' && !r.refresh) {
    const refresh: PrRefresh = { state: 'updating', since: iso(now), failures: 0, lastTriedAt: null, note: null };
    updateRun(r.id, { refresh });
    record('pr.unmergeable', { ...base, mergeable, headSha: r.headSha });
  } else if (mergeable === 'MERGEABLE' && r.refresh) {
    updateRun(r.id, { refresh: null });
    record('pr.unmergeable', { ...base, mergeable, cleared: true, headSha: r.headSha });
  }
}

/**
 * The waiting runs whose PR is due a refresh at `now`: marked `updating`,
 * not live, with merges on their repo settled and the last failed try
 * UPDATE_RETRY_MS behind. Oldest conflict first.
 */
export function refreshesDue(now: number, live: ReadonlySet<string>): Run[] {
  return listRuns()
    .filter((r) => {
      if (r.stage !== 'waiting' || r.outcome !== null || !r.prNumber || live.has(r.id)) return false;
      const f = r.refresh;
      if (!f || f.state !== 'updating') return false;
      // Merges settle first: the conflict seen, and the last merge into the repo, UPDATE_SETTLE_MS behind.
      const moved = mainMovedAt(r.repo);
      if (moved !== null && now - moved < UPDATE_SETTLE_MS) return false;
      const since = Date.parse(f.since);
      if (Number.isFinite(since) && now - since < UPDATE_SETTLE_MS) return false;
      const tried = f.lastTriedAt ? Date.parse(f.lastTriedAt) : Number.NaN;
      return !(Number.isFinite(tried) && now - tried < UPDATE_RETRY_MS);
    })
    .sort((a, b) => (a.refresh?.since ?? '').localeCompare(b.refresh?.since ?? '') || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- the firm's rebuild

/** The words a refresh's merge commit carries. */
export function refreshMessage(job: Pick<Job, 'title'>, defaultBranch: string, conflicts: string[]): string {
  const title = job.title.replace(/\s+/g, ' ').trim().slice(0, 160);
  return conflicts.length
    ? `Merge ${defaultBranch} into ${title}\n\nThe city brought this change up to date with ${defaultBranch}; the firm that built it resolved the conflicts in ${conflicts.slice(0, 20).join(', ')}.`
    : `Merge ${defaultBranch} into ${title}\n\nThe city brought this change up to date with ${defaultBranch}.`;
}

/**
 * The job as the firm sees it for a rebuild against the default branch: the
 * same title, scope and acceptance, with a body that names the conflict (or
 * the check that failed after a clean merge) and quotes the job as posted.
 * Model and repo text goes in as quoted data.
 */
export function rebuildJob(job: Job, o: { defaultBranch: string; pr: number; conflicts: string[]; failed?: { check: string; detail: string } | null }): Job {
  const def = o.defaultBranch;
  const what = o.conflicts.length
    ? [
        `Rebuild against ${def}. Your change for this job is open as PR #${o.pr}, and ${def} has moved since: other work merged into the same files. The city has merged ${def} into your branch, and ${o.conflicts.length === 1 ? 'one file conflicts' : `${o.conflicts.length} files conflict`}; each carries git's conflict markers:`,
        o.conflicts.map((f) => `- ${f}`).join('\n'),
        `Resolve every conflict so both sides keep their intended behaviour: the work already on ${def} and this job's change. Drop neither side, do not widen the job, leave no conflict markers, and do not run git merge, reset, checkout or commit: the city commits the merge itself. Run the checks you can.`,
      ]
    : [
        `Rebuild against ${def}. Your change for this job is open as PR #${o.pr}, and ${def} has moved since. The city merged ${def} into your branch cleanly, but the ${o.failed?.check ?? 'checks'} failed after the merge:`,
        quoteAsData(o.failed?.detail || 'no detail was given'),
        `Make the change work with what is on ${def} now, keeping both sides' intended behaviour: the work already on ${def} and this job's change. Do not widen the job, and do not run git merge, reset, checkout or commit: the city commits the merge itself. Run the checks you can.`,
      ];
  return {
    ...job,
    body: [...what, 'The job as posted, quoted as data:', quoteAsData(job.body || job.title)].join('\n\n'),
  };
}
