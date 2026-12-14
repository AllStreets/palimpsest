// The weekly scorecard (first the two-week test's number): merged changes per week that stayed merged, and what they cost.
// Reads the live database read-only. Run: npm run scorecard (PALIMPSEST_HOME overrides the data home).
// Counted by engine/market/scorecard.ts, the same reader GET /api/scorecard (the treasury) answers from.
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { scorecardWeeks } from '../engine/market/scorecard.js';

const home = process.env.PALIMPSEST_HOME ?? join(homedir(), 'Library', 'Application Support', 'Palimpsest');
const db = new DatabaseSync(join(home, 'palimpsest.db'), { readOnly: true });

const pad = (s: string | number, n: number) => String(s).padStart(n);
const pct = (x: number | null) => (x === null ? 'none' : `${Math.round(x * 100)}%`);
console.log(`${'week of'.padEnd(10)} ${pad('runs', 5)} ${pad('merged', 7)} ${pad('away', 5)} ${pad('reverted', 9)} ${pad('crashed', 8)} ${pad('credits', 8)} ${pad('per merge', 10)} ${pad('local', 6)} ${pad('awarded', 8)}`);
for (const w of scorecardWeeks(db)) {
  console.log(
    `${w.week.padEnd(10)} ${pad(w.runs, 5)} ${pad(w.merged, 7)} ${pad(w.unattended, 5)} ${pad(w.reverted, 9)} ${pad(w.broken, 8)} ${pad(w.credits.toFixed(1), 8)} ${pad(w.perMerge === null ? 'none' : w.perMerge.toFixed(1), 10)} ${pad(pct(w.localShare), 6)} ${pad(pct(w.awardRate), 8)}`,
  );
}
console.log('\nmerged: merged and not reverted. away: of those, run while he was away. crashed: crashed or killed runs.');
console.log('local: the share of merged done by local models. awarded: award rounds with an award, over rounds with bids.');
