/**
 * Stage 6's dry run (the breeding spec's 1.6): on a snapshot of the live state, the mix tonight's
 * LoRA would train on. Read-only.
 *
 *   node --no-warnings --import tsx tools/lora-mix.ts <snapshot.db> [--beagle <beagle-snapshot.db>]
 *     [--data <dir with train.jsonl and valid.jsonl>] [--verified <n>] [--base a|b|c|d] [--seed <n>] [--json]
 *
 * <snapshot.db> is a copy of the live database (`sqlite3 -readonly <live.db> ".backup '<snapshot.db>'"`),
 * and <beagle-snapshot.db> the same of `<school>/beagle/beagle.db`. The tool copies them into a fresh
 * temporary home with the LoRA run records and the graduates' market transcripts (read from the live
 * school, never written), and reads the copies; it refuses the live database and the real data home.
 * The verified count (A) is the set built last (`--data`, default the live school's lora/data), or
 * `--verified`. It prints the passes found by source, the ones left out and why, the share they may
 * take, the passes drawn and the mix, and whether the set is the verified set alone.
 */
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { canonical, defaultHome, isRealDataHome } from '../engine/home.js';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const valued = new Set(['--beagle', '--data', '--verified', '--base', '--seed']);
const src = args.find((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? ''));
if (!src || !existsSync(src)) {
  console.error('usage: tools/lora-mix.ts <snapshot.db> [--beagle <beagle-snapshot.db>] [--data <dir>] [--verified <n>] [--base a] [--seed 0] [--json]');
  process.exit(2);
}
const live = defaultHome();
const refuse = (p: string) => isRealDataHome(dirname(resolve(p))) || canonical(p) === canonical(join(live, 'palimpsest.db')) || canonical(p) === canonical(join(live, 'school', 'beagle', 'beagle.db'));
const beagle = opt('--beagle');
if (refuse(src) || (beagle && refuse(beagle))) {
  console.error('refused: that is a live database. Snapshot it first with sqlite3 .backup and pass the copy.');
  process.exit(2);
}

const home = mkdtempSync(join(tmpdir(), 'palimpsest-lora-mix-'));
process.env.PALIMPSEST_HOME = home;
copyFileSync(src, join(home, 'palimpsest.db'));
const school = join(home, 'school');
if (beagle) {
  mkdirSync(join(school, 'beagle'), { recursive: true });
  copyFileSync(beagle, join(school, 'beagle', 'beagle.db'));
}
// the LoRA run records and the market transcripts, copied (read) from the live school
for (const rel of [join('ctl', 'lora'), join('lora', 'passes')]) {
  const from = join(live, 'school', rel);
  if (existsSync(from)) cpSync(from, join(school, rel), { recursive: true, filter: (f) => !/\.safetensors$/.test(f) && !/\.json\.before-/.test(f) });
}

try {
  const { localPasses, mixPasses } = await import('../engine/school/distil.js');
  const { answerKey } = await import('../engine/school/distil.js');
  const dataDir = opt('--data') ?? join(live, 'school', 'lora', 'data');
  const lines = (f: string): string[] => (existsSync(join(dataDir, f)) ? readFileSync(join(dataDir, f), 'utf8').split('\n').filter((l) => l.trim()) : []);
  const verifiedLines = [...lines('train.jsonl'), ...lines('valid.jsonl')];
  const verified = opt('--verified') !== undefined ? Number(opt('--verified')) : verifiedLines.length;
  const student = opt('--base') ?? 'a';
  const seed = Number(opt('--seed') ?? 0);
  const scan = localPasses();
  // a pass that answers as a verified example already does trains once (lora.ts)
  const answers = new Set(verifiedLines.map((l) => answerKey((JSON.parse(l) as { messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> }).messages)));
  const fresh = scan.passes.filter((p) => !answers.has(answerKey(p.messages)));
  const { kept, mix } = mixPasses({ student, verified, passes: fresh, seed });
  const bySource = { arena: scan.passes.filter((p) => p.from === 'arena').length, market: scan.passes.filter((p) => p.from === 'market').length };
  if (args.includes('--json')) {
    console.log(JSON.stringify({ student, seed, verified, found: bySource, left: scan.left, copies: scan.passes.length - fresh.length, mix, kept: kept.map((p) => ({ key: p.key, teacher: p.teacher, task: p.task, at: p.at })) }, null, 2));
  } else {
    const left = Object.entries(scan.left).filter(([, n]) => n > 0);
    console.log(`Student base: ${student}. Seed: ${seed}.`);
    console.log(`A, verified changes: ${verified}${opt('--verified') !== undefined ? ' (given)' : ` (the set built last, ${dataDir})`}.`);
    console.log(`Passes found: ${bySource.arena} from arenas' breeding splits, ${bySource.market} from the sheltered lane.`);
    console.log(left.length ? `Passing runs left out: ${left.map(([k, n]) => `${n} ${k}`).join(', ')}.` : 'Passing runs left out: none.');
    if (scan.passes.length !== fresh.length) console.log(`Copies of a verified answer dropped: ${scan.passes.length - fresh.length}.`);
    console.log(`B, own family's passes: ${mix.available?.self ?? 0} found. C, other families': ${mix.available?.cross ?? 0} found.`);
    console.log(`The passes may take ${Math.round((mix.selfShare ?? 0) * 1000) / 10}% of the set (0.3 at the start, 0.6 once B holds 300).`);
    console.log(`Drawn: ${mix.self} B and ${mix.cross} C${Object.keys(mix.crossFrom).length ? ` (${Object.entries(mix.crossFrom).map(([b, n]) => `${n} from base ${b}`).join(', ')})` : ''}.`);
    const total = mix.verified + mix.self + mix.cross;
    console.log(`Tonight's mix: ${mix.verified} verified, ${mix.self} self, ${mix.cross} cross, ${total} in all.`);
    console.log(mix.self + mix.cross === 0 ? 'No pass is drawn, so the set is the verified set alone: the same bytes as without Stage 6.' : `Arena tasks the screen will leave out: ${mix.tasks.join(', ') || 'none'}.`);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
