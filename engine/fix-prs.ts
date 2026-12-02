/**
 * The fix PRs his maintenance sessions open outside the market (Dec 1):
 * pull requests on branches named `fix/palimpsest-*` on his connected
 * repos. The Brief lists the open ones under Waiting on you, beside the
 * city's own PRs, and moves one he merged or closed to Handled today.
 *
 * Read only. The city never merges, closes or comments on them, and they
 * are no firm's work: no job, no run, no payment, nothing for the school
 * or the master to learn from. Nothing is written to the ledger here; the
 * answers live in a cache in memory, refilled by the poller.
 *
 * The call volume stays low: at most one `gh pr list` per repo every
 * FIX_POLL_MS (10 minutes), at most FIX_POLL_PER_TICK repos in one
 * scheduler tick, the longest unasked first, so the repos are staggered
 * across ticks. A failed read counts as a read: it waits its 10 minutes
 * too, and the repo keeps what it last read.
 */
import { listRepos } from './repos.js';
import { emit } from './events.js';
import { fixPRs as ghFixPRs, type FixPR } from './github.js';

export type { FixPR };

/** How often one repo's fix PRs are read at most. */
export const FIX_POLL_MS = 10 * 60_000;
/** At most this many repos are read in one tick. */
export const FIX_POLL_PER_TICK = 2;

export interface FixPRDeps {
  /** The GitHub read; by default engine/github.ts's fixPRs. */
  list?: (fullName: string) => Promise<FixPR[]>;
}

/** What each repo's last good read found. */
const found = new Map<string, FixPR[]>();
/** When each repo was last asked, good read or not. */
const asked = new Map<string, number>();

/** The repos the Brief reads fix PRs on: connected and not halted. */
function watched(): string[] {
  return listRepos()
    .filter((r) => r.connected && !r.halted)
    .map((r) => r.fullName);
}

/** The repos one tick reads: those due, never asked first, then the longest unasked, at most FIX_POLL_PER_TICK. */
export function reposToRead(repos: readonly string[], now: number): string[] {
  const last = (r: string): number => asked.get(r) ?? Number.NEGATIVE_INFINITY;
  return repos
    .filter((r) => now - last(r) >= FIX_POLL_MS)
    .sort((a, b) => last(a) - last(b) || a.localeCompare(b))
    .slice(0, FIX_POLL_PER_TICK);
}

const key = (prs: FixPR[]): string => JSON.stringify(prs.map((p) => [p.number, p.state, p.title, p.mergedAt, p.closedAt]));

/**
 * One tick's reads: the due repos, each asked once. A change in what a repo
 * holds emits `brief.fixprs`, so an open Brief reads itself again.
 */
export async function pollFixPRs(now: number = Date.now(), deps: FixPRDeps = {}): Promise<void> {
  const list = deps.list ?? ghFixPRs;
  for (const repo of reposToRead(watched(), now)) {
    asked.set(repo, now);
    try {
      const prs = await list(repo);
      const before = found.get(repo);
      found.set(repo, prs);
      if (!before || key(before) !== key(prs)) emit('brief.fixprs', { repo, open: prs.filter((p) => p.state === 'OPEN').length });
    } catch (err) {
      console.warn(`palimpsest: could not read the fix PRs of ${repo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Every fix PR the cache holds, on the repos still watched (a repo disconnected or halted since drops out). */
export function fixPRsNow(): Array<FixPR & { repo: string }> {
  const out: Array<FixPR & { repo: string }> = [];
  for (const repo of watched()) for (const p of found.get(repo) ?? []) out.push({ ...p, repo });
  return out;
}

/** Empties the cache (tests, and a fresh home). */
export function resetFixPRs(): void {
  found.clear();
  asked.clear();
}
