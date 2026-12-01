// The one number for the two-week test: merged changes per week that stayed merged, and what they cost.
// Reads the live database read-only. Run: npm run scorecard (PALIMPSEST_HOME overrides the data home).
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = process.env.PALIMPSEST_HOME ?? join(homedir(), 'Library', 'Application Support', 'Palimpsest');
const db = new DatabaseSync(join(home, 'palimpsest.db'), { readOnly: true });

/** Monday of the local week holding `iso`, as YYYY-MM-DD. */
function weekOf(iso: string): string {
  const d = new Date(iso);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface Week { runs: number; merged: number; reverted: number; unattended: number; broken: number; runCr: number; bidCr: number }
const weeks = new Map<string, Week>();
const week = (k: string): Week => {
  let w = weeks.get(k);
  if (!w) weeks.set(k, (w = { runs: 0, merged: 0, reverted: 0, unattended: 0, broken: 0, runCr: 0, bidCr: 0 }));
  return w;
};

const reverted = new Set(
  (db.prepare("SELECT json_extract(json, '$.runId') AS r, json_extract(json, '$.jobId') AS j FROM ledger WHERE kind = 'merge.reverted'").all() as Array<{ r: string | null; j: string | null }>).flatMap((x) => [x.r, x.j].filter((v): v is string => !!v)),
);

for (const row of db.prepare('SELECT json FROM runs').all() as Array<{ json: string }>) {
  const r = JSON.parse(row.json) as { id: string; jobId: string; startedAt?: string; endedAt?: string; outcome?: string; unattended?: boolean; progress?: { credits?: number } };
  const at = r.endedAt ?? r.startedAt;
  if (!at) continue;
  const w = week(weekOf(at));
  w.runs++;
  w.runCr += r.progress?.credits ?? 0;
  if (r.outcome === 'crashed' || r.outcome === 'killed') w.broken++;
  if (r.outcome === 'merged') {
    if (reverted.has(r.id) || reverted.has(r.jobId)) w.reverted++;
    else {
      w.merged++;
      if (r.unattended) w.unattended++;
    }
  }
}
for (const row of db.prepare("SELECT at, json_extract(json, '$.amount') AS a FROM ledger WHERE kind = 'credits.moved' AND json_extract(json, '$.kind') = 'bid'").all() as Array<{ at: string; a: number }>) {
  week(weekOf(row.at)).bidCr += row.a ?? 0;
}

const pad = (s: string | number, n: number) => String(s).padStart(n);
console.log(`${'week of'.padEnd(10)} ${pad('runs', 5)} ${pad('merged', 7)} ${pad('away', 5)} ${pad('reverted', 9)} ${pad('crashed', 8)} ${pad('credits', 8)} ${pad('per merge', 10)}`);
for (const [k, w] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
  const cr = w.runCr + w.bidCr;
  console.log(
    `${k.padEnd(10)} ${pad(w.runs, 5)} ${pad(w.merged, 7)} ${pad(w.unattended, 5)} ${pad(w.reverted, 9)} ${pad(w.broken, 8)} ${pad(cr.toFixed(1), 8)} ${pad(w.merged ? (cr / w.merged).toFixed(1) : 'none', 10)}`,
  );
}
console.log('\nmerged: merged and not reverted. away: of those, run while he was away. crashed: crashed or killed runs.');
