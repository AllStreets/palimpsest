/**
 * Stage 7's dry run (spec 2026-12-03, section 2): on a snapshot of the live
 * database, who would found what now and why, or why no one. Read-only.
 *
 *   node --no-warnings --import tsx tools/founding.ts <snapshot.db> [--json]
 *
 * <snapshot.db> is a copy of the live database, taken with
 * `sqlite3 -readonly <live.db> ".backup '<snapshot.db>'"`. The tool copies it
 * into a fresh temporary home and reads the copy; it refuses the live
 * database and the real data home. Nothing is founded or dissolved: it
 * prints founding.ts `foundingView`, each rule's view in words, then each
 * firm's dormancy (spec 2.4, `dormancy`): active, dormant since when, or
 * when it would dissolve and where its balance would go.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { canonical, defaultHome, isRealDataHome } from '../engine/home.js';

const args = process.argv.slice(2);
const src = args.find((a) => !a.startsWith('--'));
if (!src || !existsSync(src)) {
  console.error('usage: tools/founding.ts <snapshot.db> [--json]  (snapshot with sqlite3 -readonly <live.db> ".backup \'<snapshot.db>\'")');
  process.exit(2);
}
if (isRealDataHome(dirname(resolve(src))) || canonical(src) === canonical(join(defaultHome(), 'palimpsest.db'))) {
  console.error('refused: that is the live database. Snapshot it first with sqlite3 .backup and pass the copy.');
  process.exit(2);
}

const home = mkdtempSync(join(tmpdir(), 'palimpsest-founding-'));
process.env.PALIMPSEST_HOME = home;
copyFileSync(src, join(home, 'palimpsest.db'));

try {
  const { installRoster } = await import('../engine/school/roster.js');
  const { dormancy, foundingView } = await import('../engine/market/founding.js');
  installRoster();
  const now = Date.now();
  const view = foundingView(now);
  const dorm = dormancy(now);
  if (args.includes('--json')) console.log(JSON.stringify({ ...view, dormancy: dorm }, null, 2));
  else {
    for (const line of view.lines) console.log(line);
    console.log('');
    console.log(dorm.market.quiet ? 'Dormancy: no firm bid in 14 days, so the market is quiet and no firm is judged.' : `Dormancy: the market has bid without a 14-day gap since ${dorm.market.resumedAt?.slice(0, 10) ?? 'never'}.`);
    for (const d of dorm.firms) console.log(d.line);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
