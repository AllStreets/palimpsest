/**
 * Stage 7's dry run (spec 2026-12-03, section 2): on a snapshot of the live
 * database, who would found what now and why, or why no one. Read-only.
 *
 *   node --no-warnings --import tsx tools/founding.ts <snapshot.db> [--json]
 *
 * <snapshot.db> is a copy of the live database, taken with
 * `sqlite3 -readonly <live.db> ".backup '<snapshot.db>'"`. The tool copies it
 * into a fresh temporary home and reads the copy; it refuses the live
 * database and the real data home. Nothing is founded: it prints
 * founding.ts `foundingView`, each rule's view in words.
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
  const { foundingView } = await import('../engine/market/founding.js');
  installRoster();
  const view = foundingView(Date.now());
  if (args.includes('--json')) console.log(JSON.stringify(view, null, 2));
  else for (const line of view.lines) console.log(line);
} finally {
  rmSync(home, { recursive: true, force: true });
}
