/**
 * The days the sample economy's three daily reports fall on, newest first: the seed's own clock (the `now` given to
 * seedEconomy), never the clock of the moment a check runs, which a run that crosses midnight has moved on.
 * Mirrors the loop in engine/market/sample-economy.ts that writes them (`now - back * DAY` for back 1, 2, 3).
 */
import { localDay } from '../shared/day.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function seededReportDays(seededAt: number): string[] {
  return [1, 2, 3].map((back) => localDay(seededAt - back * DAY_MS));
}

/** The seeded days the report list lacks (empty when all three are there; later days the engine added are fine). */
export function missingSeededDays(reports: readonly string[], seededAt: number): string[] {
  return seededReportDays(seededAt).filter((d) => !reports.includes(d));
}
