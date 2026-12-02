/**
 * A one-off change of the tiers Anselm Rook bids on (Dec 2, the engine
 * plan's step 1): Sparrow's Claude Sonnet hire of Dec 1 bid on normal and
 * high only, as the roster then said, so on low-tier jobs Sabine Okoro
 * (Meridian) met no Claude bidder and won almost all of them. The roster
 * now lists him for every tier (engine/market/firms.ts ROSTER); this moves
 * the Anselm already hired to match. Nothing else about him changes.
 *
 * Usage, with the engine stopped:
 *
 *   npx tsx tools/retier-agent.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/retier-agent.ts --apply   (backs the database up, then changes it)
 *
 * It goes through firms.ts retierAgent, which saves the agent and records
 * `agent.retiered { agent, from, to, at }`, which replay reads. An agent
 * already on those tiers, retired or missing is left alone, so a second
 * run does nothing. --apply copies the database first (`VACUUM INTO`) and
 * refuses while the engine answers on its port; a dry run only reads.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Tier } from '../shared/types.js';
import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { enginePort } from '../engine/market/broker.js';
import { agent, retierAgent } from '../engine/market/firms.js';
import { portAnswers } from './restate-economy.js';

/** The agents this change is for, and the tiers each should bid on. */
export const TARGETS: ReadonlyArray<{ agentId: string; tiers: Tier[] }> = [{ agentId: 'anselm-rook', tiers: ['low', 'normal', 'high'] }];

export interface RetierPlan {
  changes: Array<{ agentId: string; name: string; firmId: string; model: string; from: Tier[]; to: Tier[] }>;
  skipped: Array<{ agentId: string; why: string }>;
}

const ORDER: Tier[] = ['low', 'normal', 'high'];

/** What the change would do, read only. */
export function planRetier(targets: ReadonlyArray<{ agentId: string; tiers: Tier[] }> = TARGETS): RetierPlan {
  const changes: RetierPlan['changes'] = [];
  const skipped: RetierPlan['skipped'] = [];
  for (const t of targets) {
    const a = agent(t.agentId);
    if (!a) {
      skipped.push({ agentId: t.agentId, why: 'no such agent' });
      continue;
    }
    if (a.retired) {
      skipped.push({ agentId: t.agentId, why: `it is retired (${a.retiredReason ?? 'no reason'})` });
      continue;
    }
    const to = ORDER.filter((x) => t.tiers.includes(x));
    if (to.join() === a.bidsOn.join()) {
      skipped.push({ agentId: t.agentId, why: `it already bids on ${to.join(', ')}` });
      continue;
    }
    changes.push({ agentId: a.id, name: a.name, firmId: a.firmId, model: a.model, from: [...a.bidsOn], to });
  }
  return { changes, skipped };
}

/** Applies `plan` in one transaction after copying the database to `backup`. Returns the backup's path. */
export function applyRetier(plan: RetierPlan, now: number = Date.now(), backup: string = `${paths().db}.before-retier-${now}`): string {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const c of plan.changes) retierAgent(c.agentId, c.to, new Date(now));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return backup;
}

export function describe(plan: RetierPlan): string {
  const lines: string[] = [];
  for (const c of plan.changes) {
    lines.push(`${c.name} (${c.agentId}, ${c.firmId}, ${c.model}): bids on ${c.from.join(', ')} > ${c.to.join(', ')}`);
    lines.push(`  recorded as agent.retiered; nothing else about the agent changes`);
  }
  for (const s of plan.skipped) lines.push(`${s.agentId}: left alone, ${s.why}`);
  if (!plan.changes.length) lines.push('Nothing to change.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const apply = args.includes('--apply');
  if (args.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && args.includes('--dry-run'))) {
    log('Usage: retier-agent [--dry-run | --apply]. A dry run is the default.');
    return 2;
  }
  log(`Data home: ${home()}`);
  const plan = planRetier();
  log(describe(plan));
  if (!apply) {
    log('\nDry run: nothing written. Run again with --apply, the engine stopped, to change it.');
    return 0;
  }
  if (!plan.changes.length) return 0;
  if (await portAnswers(enginePort())) {
    log(`\nRefused: the engine answers on port ${enginePort()}. Stop it first; it writes the database while it runs.`);
    return 1;
  }
  const backup = applyRetier(plan, now);
  log(`\nChanged. The database before the change is at ${backup}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
