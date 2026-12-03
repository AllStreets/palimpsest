/**
 * The two-week test's scorecard (two-week engine plan, step 3): per week, the
 * runs, the merges kept, those run while he was away, the reverted, the
 * crashed, the credits and the credits per merge, then the share of kept
 * merges local models did, the award rate, and the commonest reasons runs
 * failed. One reader for both `npm run scorecard` (tools/scorecard.ts, on a
 * read-only connection) and GET /api/scorecard (the treasury), so the two can
 * never show different numbers. It only reads.
 */
import type { DatabaseSync } from 'node:sqlite';

import { awardRate, failureReasons, isLocalModel, localShare, rankReasons, scoreWeek, type AwardRound } from '../../shared/scorecard.js';
import type { CheckName, CheckResult, ScorecardView, ScorecardWeek } from '../../shared/types.js';

interface RunRow {
  id: string;
  jobId: string;
  model?: string;
  startedAt?: string;
  endedAt?: string | null;
  outcome?: string | null;
  endedReason?: string | null;
  engineFault?: boolean;
  unattended?: boolean;
  inspectionId?: string | null;
  progress?: { credits?: number };
}

interface Tally {
  runs: number;
  merged: number;
  unattended: number;
  reverted: number;
  broken: number;
  runCr: number;
  bidCr: number;
  localMerged: number;
  rounds: AwardRound[];
  reasons: string[];
}

/** Counts every week the database has a run, a bid charge or an award round in, oldest first. */
export function scorecardWeeks(db: DatabaseSync): ScorecardWeek[] {
  const weeks = new Map<string, Tally>();
  const week = (k: string): Tally => {
    let w = weeks.get(k);
    if (!w) weeks.set(k, (w = { runs: 0, merged: 0, unattended: 0, reverted: 0, broken: 0, runCr: 0, bidCr: 0, localMerged: 0, rounds: [], reasons: [] }));
    return w;
  };

  const reverted = new Set(
    (db.prepare("SELECT json_extract(json, '$.runId') AS r, json_extract(json, '$.jobId') AS j FROM ledger WHERE kind = 'merge.reverted'").all() as Array<{ r: string | null; j: string | null }>).flatMap((x) =>
      [x.r, x.j].filter((v): v is string => !!v),
    ),
  );
  const checksOf = db.prepare('SELECT json FROM inspections WHERE id = ?');
  const failedChecks = (r: RunRow): CheckName[] => {
    if (r.outcome !== 'failed' || !r.inspectionId) return [];
    const row = checksOf.get(r.inspectionId) as { json: string } | undefined;
    if (!row) return [];
    try {
      const checks = (JSON.parse(row.json) as { checks?: CheckResult[] }).checks ?? [];
      return checks.filter((c) => c.status === 'fail').map((c) => c.name);
    } catch {
      return [];
    }
  };

  for (const row of db.prepare('SELECT json FROM runs').all() as Array<{ json: string }>) {
    const r = JSON.parse(row.json) as RunRow;
    const at = r.endedAt ?? r.startedAt;
    if (!at) continue;
    const w = week(scoreWeek(at));
    w.runs++;
    w.runCr += r.progress?.credits ?? 0;
    if (r.outcome === 'crashed' || r.outcome === 'killed') w.broken++;
    if (r.outcome === 'merged') {
      if (reverted.has(r.id) || reverted.has(r.jobId)) w.reverted++;
      else {
        w.merged++;
        if (r.unattended) w.unattended++;
        if (isLocalModel(r.model)) w.localMerged++;
      }
    }
    w.reasons.push(...failureReasons({ outcome: r.outcome ?? null, endedReason: r.endedReason ?? null, engineFault: !!r.engineFault }, failedChecks(r)));
  }
  for (const row of db.prepare("SELECT at, json_extract(json, '$.amount') AS a FROM ledger WHERE kind = 'credits.moved' AND json_extract(json, '$.kind') = 'bid'").all() as Array<{ at: string; a: number | null }>) {
    week(scoreWeek(row.at)).bidCr += row.a ?? 0;
  }
  for (const row of db.prepare("SELECT at, json_array_length(json, '$.considered') AS c, json_extract(json, '$.chosen.id') AS chosen FROM ledger WHERE kind = 'job.awarded'").all() as Array<{ at: string; c: number | null; chosen: string | null }>) {
    week(scoreWeek(row.at)).rounds.push({ considered: Array.from({ length: row.c ?? 0 }), chosen: row.chosen });
  }

  return [...weeks]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, w]) => {
      const credits = w.runCr + w.bidCr;
      const award = awardRate(w.rounds);
      return {
        week: k,
        runs: w.runs,
        merged: w.merged,
        unattended: w.unattended,
        reverted: w.reverted,
        broken: w.broken,
        credits,
        perMerge: w.merged ? credits / w.merged : null,
        localMerged: w.localMerged,
        localShare: localShare(w.merged, w.localMerged),
        rounds: award.rounds,
        awarded: award.awarded,
        awardRate: award.rate,
        failures: rankReasons(w.reasons),
      };
    });
}

/** The scorecard as GET /api/scorecard sends it. */
export function scorecard(db: DatabaseSync, now = Date.now()): ScorecardView {
  return { weeks: scorecardWeeks(db), at: new Date(now).toISOString() };
}

/** The scorecard is counted at most once a minute; a run's end clears it (api.ts). */
export const SCORECARD_TTL_MS = 60_000;
