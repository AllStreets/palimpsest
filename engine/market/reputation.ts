/**
 * A firm's reputation, read from the ledger alone (spec 7.2, ruling 5): pass
 * rate by job size, calibration as a Brier score of stated confidence
 * against outcomes, durability as merges not later reverted, and the
 * firm's overclaim, for its page. The award discounts a bid's confidence by
 * its agent's own overclaim (agentCalibration), not its firm's (Dec 1).
 *
 * What it reads, so later tasks record to match:
 * - `job.awarded` `{ jobId, chosen: Bid | null, ... }`: the bid now holding the job.
 * - a pass: `merge.detected` `{ jobId, size? }`, or `run.ended` with outcome `merged`.
 * - a fail: `inspection.done` `{ inspection: { jobId, passed: false } }`,
 *   `floor.scarred` `{ jobId, size? }`, or `run.ended` with outcome `failed` or `closed`.
 * - `merge.reverted` `{ jobId }`: a merge that did not last; so is
 *   `deploy.failed` `{ jobId, blamed }` (Dec 1), a merge whose production deploy
 *   failed after one that passed (`blamed: false` counts for nothing).
 * A job's award resolves once, on the first outcome after it; a later award
 * of the same job (a retry) resolves again for whichever firm then holds it.
 * Size comes from the outcome's `size` (or its `floor.size`), else from the
 * awarded job's tier (low small, normal medium, high large), else medium.
 */
import { agentOverclaimOf, eraForScore, ERA_ORDER, NEW_AGENT_OVERCLAIM, overclaimOf, poolOfModel, reputationScore, type WorkPool } from '../../shared/market-rules.js';
import type { Agent, Bid, Era, FloorSize, Reputation, ReputationPoint, Tier } from '../../shared/types.js';
import { openDb } from '../db.js';
import { query, refsOf, type LedgerEntry, type LedgerKind } from '../ledger.js';
import { isGraduateAgent, listAgents } from './firms.js';

/** The kinds reputation reads; it asks the ledger's kind index for these alone. `run.note` carries the repairs (RECORD_PARDONS). */
export const REPUTATION_KINDS: readonly LedgerKind[] = ['job.awarded', 'merge.detected', 'floor.scarred', 'inspection.done', 'run.ended', 'merge.reverted', 'deploy.failed', 'run.note'];

/**
 * The repairs (a `run.note`'s `repair`) that took a failed run back from its
 * firm: a reviewer with no tools, a lone local refusal before the second
 * opinion, and the engine's own failures (pnpm that could not start in the
 * sandbox, an expired Claude sign-in). Such a run is no outcome for the firm
 * or its agent, here as in the record guard (bids.ts tierRecord): the repair
 * leaves the ledger's run.ended as it was written, so the calibration must
 * read the note (Dec 3: two such runs were half of Tamsin Hale's record).
 */
export const RECORD_PARDONS = ['toolless-review', 'local-refusal', 'toolchain', 'signin'] as const;

/** The part of the ledger reputation reads, oldest first. */
export function reputationLog(): LedgerEntry[] {
  return query({ kind: REPUTATION_KINDS });
}

export interface Resolved {
  jobId: string;
  firmId: string;
  /** The agent that made the bid; null for an award written without one. */
  agentId: string | null;
  confidence: number;
  passed: boolean;
  size: FloorSize;
  reverted: boolean;
  /** When the outcome landed, and when the merge was reverted (null while it stands), as ledger times and ids. */
  at: string;
  seq: number;
  revertedAt: string | null;
  revertedSeq: number | null;
}

const TIER_SIZE: Record<Tier, FloorSize> = { low: 'small', normal: 'medium', high: 'large' };

type Data = Record<string, unknown>;

function str(x: unknown): string | null {
  return typeof x === 'string' ? x : null;
}

function sizeOf(x: unknown): FloorSize | null {
  return x === 'small' || x === 'medium' || x === 'large' ? x : null;
}

/** The job an outcome entry is about, and whether it passed; null for anything that is not an outcome. */
function outcome(e: LedgerEntry): { jobId: string; passed: boolean; size: FloorSize | null } | null {
  const d = (e.data ?? {}) as Data;
  const floorSize = sizeOf(d.size) ?? sizeOf((d.floor as Data | undefined)?.size);
  switch (e.kind) {
    case 'merge.detected': {
      const jobId = str(d.jobId);
      return jobId ? { jobId, passed: true, size: floorSize } : null;
    }
    case 'floor.scarred': {
      const earned = (d.floor as Data | undefined)?.earned as Data | undefined;
      const jobId = str(d.jobId) ?? str(earned?.jobId);
      return jobId ? { jobId, passed: false, size: floorSize } : null;
    }
    case 'inspection.done': {
      const i = (d.inspection ?? d) as Data;
      const jobId = str(i.jobId);
      // An inconclusive inspection (no reviewer could read the change) is no outcome for the firm.
      return jobId && i.passed === false && !i.inconclusive ? { jobId, passed: false, size: floorSize } : null;
    }
    case 'run.ended': {
      const r = (d.run ?? d) as Data;
      const jobId = str(r.jobId);
      if (!jobId) return null;
      // A PR merged with changes (not the city's head, or into another branch) is no outcome for the firm.
      if (r.mergedWithChanges) return null;
      if (r.outcome === 'merged') return { jobId, passed: true, size: floorSize };
      if (r.outcome === 'failed' || r.outcome === 'closed') return { jobId, passed: false, size: floorSize };
      return null;
    }
    default:
      return null;
  }
}

/** Every resolved award in the ledger, oldest first. */
export function resolvedBids(log: LedgerEntry[] = reputationLog()): Resolved[] {
  // The runs a repair took back from their firm (RECORD_PARDONS): whenever the note landed, the run never counted.
  const pardoned = new Set<string>();
  for (const e of log) {
    if (e.kind !== 'run.note') continue;
    const d = (e.data ?? {}) as Data;
    const runId = str(d.runId);
    if (runId && (RECORD_PARDONS as readonly string[]).includes(str(d.repair) ?? '')) pardoned.add(runId);
  }
  const holding = new Map<string, { bid: Bid; tier: Tier | null }>();
  const resolved: Resolved[] = [];
  const merges = new Map<string, Resolved>();
  for (const e of log) {
    const d = (e.data ?? {}) as Data;
    if (e.kind === 'job.awarded') {
      const jobId = str(d.jobId);
      const bid = d.chosen as Bid | null | undefined;
      const tier = ((d.job as Data | undefined)?.tier ?? d.tier ?? null) as Tier | null;
      if (jobId && bid && typeof bid.firmId === 'string') holding.set(jobId, { bid, tier });
      continue;
    }
    // A deploy that was failing before the merge (`blamed: false`) is no mark against it.
    if (e.kind === 'merge.reverted' || e.kind === 'deploy.failed') {
      if (e.kind === 'deploy.failed' && (d as { blamed?: unknown }).blamed === false) continue;
      const merged = merges.get(str(d.jobId) ?? '');
      if (merged && !merged.reverted) {
        merged.reverted = true;
        merged.revertedAt = e.at;
        merged.revertedSeq = e.id;
      }
      continue;
    }
    const o = outcome(e);
    if (!o) continue;
    const runId = refsOf(e.kind, (e.data ?? {}) as object).runId;
    if (runId && pardoned.has(runId)) continue;
    const held = holding.get(o.jobId);
    if (!held) continue;
    holding.delete(o.jobId);
    const r: Resolved = {
      jobId: o.jobId,
      firmId: held.bid.firmId,
      agentId: typeof held.bid.agentId === 'string' ? held.bid.agentId : null,
      confidence: held.bid.confidence,
      passed: o.passed,
      size: o.size ?? (held.tier ? TIER_SIZE[held.tier] : 'medium'),
      reverted: false,
      at: e.at,
      seq: e.id,
      revertedAt: null,
      revertedSeq: null,
    };
    resolved.push(r);
    if (r.passed) merges.set(r.jobId, r);
  }
  return resolved;
}

function tidy(x: number): number {
  return Math.round(x * 1e9) / 1e9;
}

function rate(xs: Resolved[]): number | null {
  return xs.length === 0 ? null : tidy(xs.filter((r) => r.passed).length / xs.length);
}

/** The highest capability among a firm's agents (working ones first; any agent if none is working). */
function firmCapability(firmId: string): Era {
  const agents = listAgents(firmId);
  const pool = agents.some((a) => !a.retired) ? agents.filter((a) => !a.retired) : agents;
  let best = 0;
  for (const a of pool) best = Math.max(best, ERA_ORDER.indexOf(a.capability));
  return pool.length === 0 ? 'stone' : ERA_ORDER[best];
}

/**
 * `firmId`'s reputation from the ledger. A firm with no resolved bids has
 * null rates and the new agent overclaim. `resolved` is resolvedBids(log),
 * passed in by a caller that reads it for more than one firm or agent.
 */
export function reputation(firmId: string, log: LedgerEntry[] = reputationLog(), resolved: Resolved[] = resolvedBids(log)): Reputation {
  const mine = resolved.filter((r) => r.firmId === firmId);
  const merges = mine.filter((r) => r.passed);
  const brier = mine.length === 0 ? null : tidy(mine.reduce((s, r) => s + (r.confidence - (r.passed ? 1 : 0)) ** 2, 0) / mine.length);
  const durability = merges.length === 0 ? null : tidy(merges.filter((r) => !r.reverted).length / merges.length);
  const passRateAll = rate(mine);
  const score = reputationScore({ passRateAll, brier, durability });
  return {
    firmId,
    passRate: {
      small: rate(mine.filter((r) => r.size === 'small')),
      medium: rate(mine.filter((r) => r.size === 'medium')),
      large: rate(mine.filter((r) => r.size === 'large')),
    },
    passRateAll,
    brier,
    durability,
    overclaim: overclaimOf(mine.map((r) => ({ confidence: r.confidence, passed: r.passed }))),
    score,
    samples: mine.length,
    era: eraForScore(score, firmCapability(firmId)),
  };
}

/**
 * Whose record a new agent starts from (Dec 3, spec 3.2), so it is not judged
 * by its stated chance alone (Juno Pike, qwen3 1.7B at 0 of 1, won a low job
 * at 1 credit at 23:50 on Dec 2):
 * - a graduate of the Institute: its parent, the agents on its base model
 *   (the graduate row's `base`, matched by modelFamily);
 * - an agent bred from agents (`lineage.parents` that are agents): those;
 * - any other agent: every agent on its model (the record guard and the overclaim read the
 *   others' record, the agent's own being counted once as its own); and, for a
 *   model with no record yet, every agent of its kind (`wider`: the city's
 *   local, Claude or API models, market-rules poolOfModel), so a model the
 *   city has never seen work does not start on its stated chance alone.
 * Null when the agent is unknown or a graduate's base has no agent.
 */
export interface StartingPool {
  agentIds: string[];
  from: 'model' | 'parent';
  /** The model, base or parents it is, for the award's words. */
  label: string;
  /** The agents of the same kind, read when `agentIds` have no record. */
  wider?: { agentIds: string[]; label: string };
}

const KIND_WORDS: Record<WorkPool, string> = { local: 'local', claude: 'Claude', api: 'API' };

/** A model's family, for matching a graduate's base to the agents that run it: provider, org, quantisation and "instruct" left out. */
export function modelFamily(model: string): string {
  const bare = model
    .toLowerCase()
    .replace(/^(ollama|mlx|claude|anthropic):/, '')
    .replace(/^[^/]*[/]/, '')
    .replace(/:/g, '-');
  const drop = new Set(['instruct', '4bit', '8bit', 'mlx', 'latest', 'gguf', 'q4_k_m', 'q4_0', 'q5_k_m', 'q8_0', 'fp16']);
  return bare
    .split('-')
    .filter((t) => t && !drop.has(t))
    .join('-');
}

function graduateBase(a: Agent): string | null {
  try {
    const row = openDb()
      .prepare("SELECT json_extract(json, '$.base') AS base FROM graduates WHERE json_extract(json, '$.agentId') = ? OR json_extract(json, '$.model') = ? LIMIT 1")
      .get(a.id, a.model) as { base: string | null } | undefined;
    return row?.base ?? null;
  } catch {
    return null;
  }
}

export function startingPool(agentId: string, agents: readonly Agent[] = listAgents()): StartingPool | null {
  const a = agents.find((x) => x.id === agentId);
  if (!a) return null;
  if (isGraduateAgent(a)) {
    const base = graduateBase(a);
    const fam = base ? modelFamily(base) : null;
    const ids = fam ? agents.filter((x) => !isGraduateAgent(x) && modelFamily(x.model) === fam).map((x) => x.id) : [];
    return ids.length && base ? { agentIds: ids, from: 'parent', label: base } : null;
  }
  const parents = a.lineage.parents.filter((p) => p !== a.id && agents.some((x) => x.id === p));
  if (parents.length) return { agentIds: parents, from: 'parent', label: parents.join(', ') };
  const kind = poolOfModel(a.model);
  return {
    agentIds: agents.filter((x) => x.model === a.model).map((x) => x.id),
    from: 'model',
    label: a.model,
    wider: { agentIds: agents.filter((x) => poolOfModel(x.model) === kind).map((x) => x.id), label: `the city's ${KIND_WORDS[kind]} models` },
  };
}

/**
 * The overclaim a new agent starts from (Dec 3, spec 3.2): the overclaim of
 * the other agents in its starting pool over their last OVERCLAIM_WINDOW
 * resolved bids (startingPool); with none there, the other agents of its kind
 * (`wider`); NEW_AGENT_OVERCLAIM when they have none either.
 */
export function startingOverclaim(agentId: string, resolved: Resolved[], agents?: readonly Agent[]): { overclaim: number; from: StartingPool['from'] | 'kind' | null; samples: number } {
  const pool = startingPool(agentId, agents);
  if (!pool) return { overclaim: NEW_AGENT_OVERCLAIM, from: null, samples: 0 };
  // Its own bids are weighed apart (agentOverclaimOf), so the start is the others' record alone.
  const others = (ids: readonly string[]) => {
    const set = new Set(ids);
    return resolved.filter((r) => r.agentId !== null && r.agentId !== agentId && set.has(r.agentId));
  };
  const theirs = others(pool.agentIds);
  const wider = theirs.length === 0 && pool.wider ? others(pool.wider.agentIds) : [];
  const used = theirs.length ? theirs : wider;
  if (used.length === 0) return { overclaim: NEW_AGENT_OVERCLAIM, from: null, samples: 0 };
  return { overclaim: overclaimOf(used.map((r) => ({ confidence: r.confidence, passed: r.passed }))), from: theirs.length ? pool.from : 'kind', samples: used.length };
}

/**
 * The overclaim the award trims `agentId`'s bids by: the mean of (confidence
 * - outcome) over its own last OVERCLAIM_WINDOW resolved bids, weighed
 * with its starting overclaim as OWN_RECORD_WEIGHT more bids until it has a
 * full window (agentOverclaimOf). The start is its model's record, or its
 * parent's for a graduate, or for a model with none its kind's
 * (startingOverclaim, Dec 3), and the generic NEW_AGENT_OVERCLAIM only when
 * none has one. A new agent is still not
 * charged its firm's record. `resolved` as for reputation().
 */
export function agentCalibration(
  agentId: string,
  log: LedgerEntry[] = reputationLog(),
  resolved: Resolved[] = resolvedBids(log),
  agents?: readonly Agent[],
): { agentId: string; overclaim: number; samples: number; start?: { overclaim: number; from: StartingPool['from'] | 'kind'; samples: number } } {
  const mine = resolved.filter((r) => r.agentId === agentId);
  const start = startingOverclaim(agentId, resolved, agents);
  const overclaim = agentOverclaimOf(mine, start.overclaim);
  return start.from
    ? { agentId, overclaim, samples: mine.length, start: { overclaim: start.overclaim, from: start.from, samples: start.samples } }
    : { agentId, overclaim, samples: mine.length };
}

/** The era an agent builds in now: its firm's score, capped by what its model can reach. */
export function eraFor(a: Agent, log: LedgerEntry[] = reputationLog()): Era {
  return eraForScore(reputation(a.firmId, log).score, a.capability);
}

/** The most points of a firm's reputation line its page is sent (the newest). */
export const LINE_POINTS = 300;

/**
 * `firmId`'s reputation as it stood after each of its resolved bids and
 * each revert of one of its merges, in ledger order: the page's line. The
 * last point is the reputation now. Kept to the newest `limit` points, in
 * one pass with running sums. Empty for a firm with no resolved bids.
 */
export function reputationLine(firmId: string, log: LedgerEntry[] = reputationLog(), limit = LINE_POINTS): ReputationPoint[] {
  const mine = resolvedBids(log).filter((r) => r.firmId === firmId);
  const moments: Array<{ seq: number; at: string; event: ReputationPoint['event']; r: Resolved }> = [
    ...mine.map((r) => ({ seq: r.seq, at: r.at, event: r.passed ? ('pass' as const) : ('fail' as const), r })),
    ...mine.flatMap((r) => (r.revertedSeq !== null ? [{ seq: r.revertedSeq, at: r.revertedAt ?? r.at, event: 'revert' as const, r }] : [])),
  ].sort((a, b) => a.seq - b.seq);
  let n = 0;
  let passed = 0;
  let brierSum = 0;
  let merges = 0;
  let reverted = 0;
  const out: ReputationPoint[] = [];
  for (const m of moments) {
    if (m.event === 'revert') reverted++;
    else {
      n++;
      brierSum += (m.r.confidence - (m.r.passed ? 1 : 0)) ** 2;
      if (m.r.passed) {
        passed++;
        merges++;
      }
    }
    const brier = tidy(brierSum / n);
    const durability = merges === 0 ? null : tidy((merges - reverted) / merges);
    const passRate = tidy(passed / n);
    out.push({ at: m.at, event: m.event, score: reputationScore({ passRateAll: passRate, brier, durability }), passRate, calibration: tidy(1 - brier), durability, samples: n });
  }
  return out.slice(-limit);
}
