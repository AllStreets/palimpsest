/**
 * The closed list of ledger entry kinds. `record()` refuses anything else,
 * so replay (Task 18) can rely on knowing every kind it will meet.
 */
export const LEDGER_KINDS = [
  // Phase 1
  'repo.analyzed',
  'repo.connected',
  'repo.disconnected',
  'repo.error',
  'repo.patched',
  'usage.hook.installed',
  'engine.stopped',
  'engine.resumed',
  // Phase 2: the market
  'firm.seeded',
  'agent.seeded',
  'agent.hired',
  'agent.retired',
  'agent.revived',
  // Nov 19: a seeded agent moved to another model (remodelAgents).
  'agent.remodelled',
  // Dec 2: a working agent's tiers set again (retierAgent, tools/retier-agent.ts).
  'agent.retiered',
  'job.proposed',
  'job.posted',
  'job.changed',
  'bid.placed',
  'job.awarded',
  'run.started',
  'run.stage',
  'run.refused',
  'run.diff',
  'run.ended',
  'check.done',
  'inspection.done',
  'pr.opened',
  'pushed',
  'merge.detected',
  'merge.reverted',
  'floor.laid',
  'floor.lit',
  'floor.removed',
  'floor.scarred',
  'credits.moved',
  'firm.bankrupt',
  // Nov 19, economy change D: a firm at or below -150 benched (its clock paused), and off the bench again.
  'firm.benched',
  'firm.unbenched',
  'tower.sold',
  'repo.halted',
  'repo.resumed',
  'trip.started',
  'trip.ended',
  'report.written',
  'api.key.set',
  'api.key.removed',
  'run.note',
  // Phase 3: the audit, the brief and milestones
  'audit.started',
  'audit.stage',
  'audit.ended',
  'brief.opened',
  'brief.action',
  'milestone.reached',
  // Phase 5 Task 32: a reached milestone's row patched (the spire passed on, a ribbon's or lights' end moved).
  'milestone.changed',
  // Phase 4: the school, its arenas, voyages and training, the nets, his decisions and earned autonomy
  'school.enabled',
  'arena.built',
  // Task 28 fix round 1: an arena build he asked for that the engine refused as it started, with the reason (no table).
  'arena.refused',
  'voyage.started',
  'voyage.commissioned',
  'voyage.generation',
  'voyage.ended',
  'train.started',
  'train.paused',
  'train.ended',
  'net.trained',
  'net.promoted',
  'master.predicted',
  'decision.resolved',
  'autonomy.asked',
  'autonomy.granted',
  'autonomy.declined',
  'autonomy.suspended',
  'autonomy.revoked',
  'autonomy.acted',
  'graduate.made',
  'merge.followup',
  // Nov 20: the budget opened up (its caps changed through Settings), so cooling jobs reopen at their next tick.
  'budget.opened',
  // Dec 1: a city merge's production deploy, read from GitHub's deployment statuses, and a lesson a repo taught the city.
  'deploy.ok',
  'deploy.failed',
  'repo.lesson',
  // Dec 2: the city merges its own PR only once GitHub's checks on it pass; it waits for them, or holds the PR for him.
  'merge.queued',
  'merge.held',
  // Dec 3: a waiting PR that conflicts with the default branch, and the city's refresh of it (pr-update.ts).
  'pr.unmergeable',
  'pr.update.started',
  'pr.updated',
  'pr.update.failed',
  // Dec 3: the breeding spec's Stage 3: a base downloaded at its pinned revision, and a genome's life in the family tree.
  'base.downloaded',
  'genome.bred',
  'genome.trained',
  'genome.screened',
  'genome.raced',
  'genome.graduated',
  'genome.retired',
  // Dec 3: a waiting dependency PR that another merge left conflicting (a rewritten lockfile): refreshed onto its
  // base by the city with a merge commit, or left for him with why it could not be.
  'pr.refreshed',
  'pr.conflicted',
  // Dec 5: the breeding spec's Stage 5: the night's breeding plan, written before it runs, and what came of it.
  'breeding.planned',
  'breeding.reported',
  // Dec 5: the award rule and pay rule the market runs from here on (engine/market/economy.ts), recorded as the engine starts with them.
  'economy.rules',
  // Dec 5: the breeding spec's Stage 7: a firm founded from within, by spin-off or charter, with its capital's sources.
  'firm.founded',
  // Dec 5: the breeding spec's 2.4: a firm dormant 30 days with a positive balance dissolved, with where its money and people went.
  'firm.dissolved',
  // Dec 6: a market-on repo's default branch read red by GitHub's checks (with why, in plain words), and green again after.
  'main-ci.red',
  'main-ci.green',
] as const;

export type LedgerKind = (typeof LEDGER_KINDS)[number];

const KNOWN: ReadonlySet<string> = new Set(LEDGER_KINDS);

export function isLedgerKind(kind: string): kind is LedgerKind {
  return KNOWN.has(kind);
}
