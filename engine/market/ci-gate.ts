/**
 * The gate before every merge the city makes by itself (push mode, its own
 * PR on a protected default branch, the school's self-merge): GitHub's
 * check runs and commit statuses on the change's head (github.ts
 * headChecks). The audit of the city's first 50 merges found SMADP merged on
 * red CI: the engine never read them.
 *
 * - red (a failure, an error, an action required, a cancelled run): no
 *   merge, the PR is held for him. A check that fails on the PR's head and
 *   fails by the same name on the base branch's latest commit too is
 *   preexisting (SMADP PR #38, a Makefile change red only because main was
 *   red): it does not block, and the merge notes it. Only a check that passes
 *   on main, runs there still, or is not there blocks; and when main's checks
 *   cannot be read, every red check blocks;
 * - pending: the merge waits and is tried again on a later tick, at most
 *   CI_WAIT_MS from when the change went up, then held for him;
 * - none yet, in a repo that has workflows or a Vercel config: waits up to
 *   CI_GRACE_MS for them to report, as pending does;
 * - green, or none in a repo that runs none: the merge may go ahead.
 *
 * A read that fails is a wait, never a merge. His own merges are never gated.
 */
import { branchTip, headChecks } from '../github.js';
import { getRunner } from '../exec.js';
import { cachedHasWorkflows, workflowFiles } from '../guild/ci.js';
import { mirrorDir, mirrorReadEnv } from '../mirror.js';

/** How long the city waits for checks that are still running before it leaves the PR to him. */
export const CI_WAIT_MS = 30 * 60_000;
/** How long a repo that runs checks is given for its first ones to report on a change. */
export const CI_GRACE_MS = 5 * 60_000;

export interface CiGate {
  verdict: 'merge' | 'wait' | 'hold';
  /** Why it waits or holds, in plain words; null for a merge. */
  why: string | null;
  /** For a merge past checks that fail on the base branch too: which, in plain words, for the PR's notes. */
  note?: string | null;
}

/** Check names as the gate says them: at most six, then how many more (main-ci.ts says them so too). */
export const list = (xs: string[]): string => (xs.length > 6 ? `${xs.slice(0, 6).join(', ')} and ${xs.length - 6} more` : xs.join(', '));

/**
 * Whether checks should be expected on a change to `fullName` based at
 * `baseSha`: it has workflow files or a `vercel.json` there. A read that
 * fails says yes, so a change is never merged before checks that may come.
 */
export async function expectsChecks(fullName: string, baseSha: string): Promise<boolean> {
  try {
    const cached = cachedHasWorkflows(fullName, baseSha);
    if (cached === true) return true;
    if (cached === null && (await workflowFiles(fullName, baseSha)).length > 0) return true;
    const r = await getRunner()('git', ['-C', mirrorDir(fullName), 'cat-file', '-e', `${baseSha}:vercel.json`], { timeoutMs: 60_000, env: mirrorReadEnv() });
    return r.code === 0;
  } catch {
    return true;
  }
}

/**
 * The gate for merging `sha` on `fullName` at `now`, for a change that went
 * up at `since`, in a repo that `expects` checks (expectsChecks).
 */
export async function ciGate(fullName: string, sha: string, o: { since: number; now: number; expects: boolean; branch?: string | null }): Promise<CiGate> {
  const waited = o.now - o.since;
  const short = sha.slice(0, 7);
  let read;
  try {
    read = await headChecks(fullName, sha);
  } catch (err) {
    const why = `GitHub's checks on ${short} could not be read (${(err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 160)})`;
    return waited >= CI_WAIT_MS ? { verdict: 'hold', why: `${why} for 30 minutes, so the city does not merge it` } : { verdict: 'wait', why };
  }
  // Each failing check against the same check on the base branch's latest commit: failing there too, it is not the change's.
  let failing = read.failing;
  let onMain: string[] = [];
  if (failing.length && o.branch) {
    try {
      const tip = await branchTip(fullName, o.branch);
      if (tip !== sha) {
        const base = new Set((await headChecks(fullName, tip)).failing);
        onMain = failing.filter((n) => base.has(n));
        failing = failing.filter((n) => !base.has(n));
      }
    } catch {
      onMain = [];
      failing = read.failing;
    }
  }
  if (failing.length) return { verdict: 'hold', why: `CI failed on ${short} (${list(failing)}), so the city does not merge it` };
  const note = onMain.length ? `fails on ${o.branch} too: ${list(onMain)}` : null;
  if (read.pending.length) {
    return waited >= CI_WAIT_MS
      ? { verdict: 'hold', why: `CI was still running on ${short} after 30 minutes (${list(read.pending)}), so the city does not merge it` }
      : { verdict: 'wait', why: `CI is still running on ${short} (${list(read.pending)})` };
  }
  if (o.expects && waited < CI_GRACE_MS) return { verdict: 'wait', why: `the checks on ${short} may not all have reported yet` };
  return { verdict: 'merge', why: null, ...(note ? { note } : {}) };
}
