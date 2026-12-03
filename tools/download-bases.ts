/**
 * Downloads the school's other bases (the breeding spec, Stage 3: B, C and D)
 * on Connor's say-so, through the same fenced path as his click
 * (bases.ts downloadBaseOf: the trainer's download_base under its download
 * profile, a per-download egress proxy for the Hugging Face hosts alone,
 * never his login, at the revision shared/bases.ts pins), one at a time, and
 * writes each base's manifest beside its weights. `a` downloads nothing: it
 * writes base A's manifest from the files already on disk, when it has none.
 *
 * It never writes the database, so it may run beside the engine: the engine
 * records `base.downloaded` for each manifest at its next school tick
 * (bases.ts recordBases).
 *
 * Usage (PALIMPSEST_PYTHON names the trainer's Python when this checkout has no venv):
 *
 *   npx tsx tools/download-bases.ts b c d a
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { BASES, type BaseId } from '../shared/bases.js';
import { baseDir, downloadBaseOf, readManifest, writeManifest } from '../engine/school/bases.js';

const ids = process.argv.slice(2) as BaseId[];
if (ids.length === 0 || ids.some((id) => !BASES.some((b) => b.id === id))) {
  console.error('usage: tools/download-bases.ts <a|b|c|d>...');
  process.exit(2);
}

const say = (id: BaseId, status: string, started: number): void => {
  const m = readManifest(id);
  console.log(`${id}: ${status} in ${Math.round((Date.now() - started) / 1000)}s${m ? `; ${m.repo}@${m.revision} ${m.licence}, ${m.files.length} files, tokenizer ${m.tokenizerHash?.slice(0, 12)}` : ''}`);
};

const results = await Promise.all(
  ids.map(async (id) => {
    const started = Date.now();
    if (id === 'a') {
      if (!existsSync(join(baseDir('a'), 'config.json'))) return 'failed';
      if (!readManifest('a')) await writeManifest('a');
      say('a', 'manifest', started);
      return 'ready';
    }
    console.log(`${id}: downloading into ${baseDir(id)}`);
    const r = await downloadBaseOf(id, { record: false });
    say(id, `${r.status}${r.reason ? ` (${r.reason})` : ''}`, started);
    return r.status;
  }),
);
process.exit(results.every((s) => s === 'ready') ? 0 : 1);
