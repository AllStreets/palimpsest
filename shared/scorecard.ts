/**
 * The two-week test's scorecard, the pure part (two-week engine plan, step 3):
 * the week a moment falls in, which models are local, the local share and the
 * award rate, and the category a failed run's reason falls in. The engine's
 * reader (engine/market/scorecard.ts) and `npm run scorecard` both count with
 * these, and the treasury reads this week's key from here, so no two of them
 * can disagree on a week or a share.
 */
import { weekOf } from './tour.js';
import type { CheckName, ModelRef } from './types.js';

/** The Monday (YYYY-MM-DD, local) of the week holding `at`, an ISO time or a moment in ms. */
export function scoreWeek(at: string | number): string {
  return weekOf(typeof at === 'number' ? at : Date.parse(at)).week;
}

/** A local model runs on this Mac (Ollama or MLX): not Claude through his plan, not the Anthropic API. */
export function isLocalModel(model: ModelRef | string | null | undefined): boolean {
  return typeof model === 'string' && (model.startsWith('ollama:') || model.startsWith('mlx:'));
}

/** The share of the week's kept merges done by local models, 0 to 1; null with no merge to share. */
export function localShare(merged: number, localMerged: number): number | null {
  if (!(merged > 0)) return null;
  return Math.min(1, Math.max(0, localMerged) / merged);
}

/** One award round as the ledger keeps it (a job.awarded row): the bids it weighed and the one it chose. */
export interface AwardRound {
  considered?: unknown[] | null;
  chosen?: unknown | null;
}

/**
 * The award rate over some rounds: the rounds with an award over the rounds
 * with bids. A round that drew no bid is not counted either way; with no round
 * that drew one, the rate is null.
 */
export function awardRate(rounds: AwardRound[]): { rounds: number; awarded: number; rate: number | null } {
  let withBids = 0;
  let awarded = 0;
  for (const r of rounds) {
    const bid = (Array.isArray(r.considered) && r.considered.length > 0) || !!r.chosen;
    if (!bid) continue;
    withBids++;
    if (r.chosen) awarded++;
  }
  return { rounds: withBids, awarded, rate: withBids ? awarded / withBids : null };
}

/** The categories a run's ended reason falls in, besides an inspection check by name (`check:<name>`). */
export const REASON_KINDS = ['inconclusive', 'reviewer', 'sync', 'setup', 'install', 'no-change', 'capped', 'hard-stop', 'stopped', 'killed', 'sign-in', 'provider', 'engine', 'crashed', 'inspection', 'other'] as const;
export type ReasonKind = (typeof REASON_KINDS)[number] | `check:${CheckName}`;

/** Read by start, so a detail after the colon (a model's words, a path) never makes a category of its own. */
const REASON_STARTS: Array<[RegExp, ReasonKind]> = [
  [/^The inspection could not reach a verdict/i, 'inconclusive'],
  [/^needs a reviewer|waited for a reviewer/i, 'reviewer'],
  [/^Could not fetch the repo/i, 'sync'],
  [/build and test commands are not known/i, 'setup'],
  [/^The install failed/i, 'install'],
  [/^The run finished without changing anything/i, 'no-change'],
  [/^The hard stop/i, 'hard-stop'],
  [/^The stop file is set|^The engine is shutting down|^The engine stopped during the run/i, 'stopped'],
  [/could not sign in/i, 'sign-in'],
  [/^The provider (crashed|stopped)/i, 'provider'],
  [/^The change failed inspection/i, 'inspection'],
];

/** The run as the scorecard reads it: how it ended and why. */
export interface EndedRun {
  outcome: string | null;
  endedReason: string | null;
  engineFault?: boolean;
}

/**
 * The reasons one ended run failed, as categories: each check its inspection
 * failed, by name, else the category its ended reason falls in. A merged run,
 * a run still going, and a run whose issue was closed did not fail: none.
 */
export function failureReasons(run: EndedRun, failedChecks: CheckName[] = []): ReasonKind[] {
  if (!run.outcome || run.outcome === 'merged' || run.outcome === 'closed') return [];
  if (failedChecks.length) return [...new Set(failedChecks)].map((c) => `check:${c}` as ReasonKind);
  const why = run.endedReason ?? '';
  for (const [re, kind] of REASON_STARTS) if (re.test(why)) return [kind];
  if (run.outcome === 'capped') return ['capped'];
  if (run.outcome === 'killed') return ['killed'];
  if (run.engineFault) return ['engine'];
  if (run.outcome === 'crashed') return ['crashed'];
  return ['other'];
}

/** The most failure reasons a week carries, the commonest first. */
export const TOP_REASONS = 5;

/** Counts reasons into a ranked list, the commonest first and ties by name, at most `top`. */
export function rankReasons(reasons: Iterable<string>, top = TOP_REASONS): Array<{ reason: string; n: number }> {
  const counts = new Map<string, number>();
  for (const r of reasons) counts.set(r, (counts.get(r) ?? 0) + 1);
  return [...counts]
    .map(([reason, n]) => ({ reason, n }))
    .sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason))
    .slice(0, top);
}
