/**
 * A city grant hire (Dec 2, the engine plan's step 1): Kiln Brothers hire
 * Tamsin Hale, a Claude Sonnet specialist in bug fixes who bids on every
 * tier, paid for by the city. Kiln's own agents are local models with poor
 * records, so on most jobs Sabine Okoro (Meridian) met at most one other
 * Claude bidder; with Tamsin a third firm competes on every tier.
 *
 * It is the path the Dec 1 hires took (Sabine into Meridian, Anselm Rook
 * into Sparrow, each after a database backup): firms.ts hireSeed with a
 * roster seed, on the lowest free plot of the firm's quarter, recorded as
 * `agent.hired` with the full agent. No fee moves and canHire() (a balance
 * above 400) is not asked, since the city pays; unlike Dec 1 the entry
 * now says so, with `fee: 0` and `grant: { by: 'city', reason }`, so the
 * firm's story shows a hire that cost it nothing.
 *
 * Usage, with the engine stopped:
 *
 *   npx tsx tools/grant-hire.ts           (a dry run: prints the plan, writes nothing)
 *   npx tsx tools/grant-hire.ts --apply   (backs the database up, then hires)
 *
 * The Institute's graduate (Dec 2, the engine plan's step 2) is hired the
 * same way into a firm he names, once lora.ts graduate() has made it: its
 * roster seed is the school's (roster.ts schoolRoster), `mlx:grad-...`,
 * low tier only, and its sheltered lane is enforced by the market
 * (bids.ts graduateLaneRefusal, review.ts claudeOnly, ship.ts):
 *
 *   npx tsx tools/grant-hire.ts --graduate grad-qwen25c7-1 --firm sparrow [--apply]
 *
 * A seed already hired, a firm missing or bankrupt, or a quarter with four
 * towers standing is left alone, so a second run does nothing. --apply
 * copies the database first (`VACUUM INTO`) and refuses while the engine
 * answers on its port; a dry run only reads.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDb } from '../engine/db.js';
import { home, paths } from '../engine/home.js';
import { enginePort } from '../engine/market/broker.js';
import { agent, firm, hireSeed, MAX_TOWERS, quarters, ROSTER, type RosterSeed } from '../engine/market/firms.js';
import { balances } from '../engine/market/treasury.js';
import { graduateId, schoolRoster } from '../engine/school/roster.js';
import { portAnswers } from './restate-economy.js';

/** The hires this grant is for. */
export const TARGETS: ReadonlyArray<{ firmId: string; seedId: string; reason: string }> = [
  {
    firmId: 'kiln',
    seedId: 'tamsin-hale',
    reason: "Kiln's agents are local models with poor records; a Claude worker on every tier lets a third firm compete with Meridian's Sabine Okoro",
  },
];

/** Why a graduate is hired on a city grant: the reason its `agent.hired` carries. */
export const GRADUATE_REASON =
  "The Institute's graduate, a local model that beat its base on sealed tasks, works a sheltered lane: low-tier jobs whose scope is tests alone, a Claude review, never push mode";

/** The one hire `--graduate <id> --firm <firmId>` asks for. */
export function graduateTargets(id: string, firmId: string): Array<{ firmId: string; seedId: string; reason: string }> {
  return [{ firmId, seedId: graduateId(id), reason: GRADUATE_REASON }];
}

/** A hand-written roster seed, or one the school made (a graduate or a bred champion). */
function seedOf(id: string): RosterSeed | undefined {
  return ROSTER.find((r) => r.id === id) ?? schoolRoster().find((r) => r.id === id);
}

export interface GrantPlan {
  hires: Array<{ firmId: string; firmName: string; seedId: string; name: string; model: string; specialty: string; bidsOn: string[]; towers: number; balance: number; reason: string }>;
  skipped: Array<{ firmId: string; seedId: string; why: string }>;
}

/** What the grant would do, read only. */
export function planGrant(targets: ReadonlyArray<{ firmId: string; seedId: string; reason: string }> = TARGETS): GrantPlan {
  const hires: GrantPlan['hires'] = [];
  const skipped: GrantPlan['skipped'] = [];
  const b = balances();
  for (const t of targets) {
    const seed = seedOf(t.seedId);
    const f = firm(t.firmId);
    const towers = quarters().find((q) => q.firmId === t.firmId)?.towers.length ?? 0;
    const why = !seed
      ? 'no such roster seed'
      : agent(t.seedId)
        ? `already hired, into ${agent(t.seedId)!.firmId}`
        : !f
          ? 'no such firm'
          : f.status !== 'active'
            ? `the firm is ${f.status}`
            : towers >= MAX_TOWERS
              ? `its quarter already stands ${towers} towers`
              : null;
    if (why || !seed || !f) {
      skipped.push({ firmId: t.firmId, seedId: t.seedId, why: why ?? 'no such firm' });
      continue;
    }
    hires.push({ firmId: f.id, firmName: f.name, seedId: seed.id, name: seed.name, model: seed.model, specialty: seed.specialty, bidsOn: [...seed.bidsOn], towers, balance: b[f.id] ?? f.balance, reason: t.reason });
  }
  return { hires, skipped };
}

/** Applies `plan` in one transaction after copying the database to `backup`. Returns the backup's path. */
export function applyGrant(plan: GrantPlan, now: number = Date.now(), backup: string = `${paths().db}.before-grant-hire-${now}`): string {
  const db = openDb();
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const h of plan.hires) {
      const seed = seedOf(h.seedId);
      // hireSeed reads everything again inside the transaction: a seed hired since the plan is left alone.
      if (seed) hireSeed(h.firmId, seed, new Date(now), { grant: { by: 'city', reason: h.reason } });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return backup;
}

export function describe(plan: GrantPlan): string {
  const lines: string[] = [];
  for (const h of plan.hires) {
    lines.push(`${h.firmName} (${h.firmId}) hires ${h.name} (${h.seedId}): ${h.model}, specialist in ${h.specialty}, bids on ${h.bidsOn.join(', ')}`);
    lines.push(`  plot ${h.towers + 1} of 4 in the quarter; a city grant, so no fee: the firm's balance stays ${Math.round(h.balance * 100) / 100}`);
    lines.push(`  recorded as agent.hired with fee 0 and grant { by: city }: ${h.reason}`);
  }
  for (const s of plan.skipped) lines.push(`${s.firmId} / ${s.seedId}: left alone, ${s.why}`);
  if (!plan.hires.length) lines.push('Nothing to hire.');
  return lines.join('\n');
}

export async function main(args: string[] = process.argv.slice(2), log: (s: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const usage = () => {
    log('Usage: grant-hire [--graduate <grad-id> --firm <firm-id>] [--dry-run | --apply]. A dry run is the default.');
    return 2;
  };
  const rest = [...args];
  /** Takes `--name <value>` out of the arguments: undefined when absent, null when it has no value. */
  const take = (name: string): string | null | undefined => {
    const i = rest.indexOf(name);
    if (i < 0) return undefined;
    const v = rest[i + 1];
    rest.splice(i, 2);
    return v && !v.startsWith('--') ? v : null;
  };
  const grad = take('--graduate');
  const firmId = take('--firm');
  const apply = rest.includes('--apply');
  if (rest.some((a) => a !== '--apply' && a !== '--dry-run') || (apply && rest.includes('--dry-run'))) return usage();
  if (grad === null || firmId === null || (grad === undefined) !== (firmId === undefined)) return usage();
  log(`Data home: ${home()}`);
  const plan = planGrant(grad && firmId ? graduateTargets(grad, firmId) : TARGETS);
  log(describe(plan));
  if (!apply) {
    log('\nDry run: nothing written. Run again with --apply, the engine stopped, to hire.');
    return 0;
  }
  if (!plan.hires.length) return 0;
  if (await portAnswers(enginePort())) {
    log(`\nRefused: the engine answers on port ${enginePort()}. Stop it first; it writes the database while it runs.`);
    return 1;
  }
  const backup = applyGrant(plan, now);
  log(`\nHired. The database before the hire is at ${backup}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
