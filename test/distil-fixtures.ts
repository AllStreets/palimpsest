/**
 * Stage 6's fixtures: a Beagle store in the temp home's school with the tables the passes are read
 * from, arena rows and tasks, LoRA run records and a graduate, all written straight to disk.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { toBeagleArena } from '../engine/school/arenas.js';
import { beagleSystem } from '../engine/school/distil.js';
import { raceGenome } from '../engine/school/lora.js';

export const ARENA_TOOLS = ['read_file', 'list_files', 'search', 'run_tests'];

function beagleDb(): DatabaseSync {
  const dir = join(paths().school, 'beagle');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'beagle.db'));
  db.exec(`
    create table if not exists voyages (id text primary key, arena text not null, started_at text not null, sealed_hash text not null, settings text not null, status text not null);
    create table if not exists genomes (id text not null, voyage text, generation integer not null, parent_ids text not null, body text not null, reason text, primary key (voyage, generation, id));
    create table if not exists runs (id text primary key, voyage text not null, generation integer not null, genome text not null, task text not null, answer text, score real, trace text not null, usd real not null, ms integer not null, status text not null, at text not null);
  `);
  return db;
}

/** An arena row (planted) on `repo`, as arenas.ts keeps it. */
export function putArena(id: string, repo = 'acme/widgets'): void {
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(id, repo, JSON.stringify({ id, repo, kind: 'planted', status: 'ready', builtAt: '2026-12-01T00:00:00.000Z', tasks: { breeding: 0, race: 0, sealed: 0 } }));
}

/** A planted task of `split`, its bug in `file` at `line`. */
export function putTask(id: string, arena: string, split: 'breeding' | 'race' | 'sealed', bug: { file: string; line: number; mutated: string } = { file: 'src/a.ts', line: 1, mutated: id }, repo = 'acme/widgets'): void {
  openDb()
    .prepare('INSERT OR REPLACE INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run(id, arena, split, null, JSON.stringify({ id, arena, split, ref: null, input: { kind: 'planted', repo, test: 'npm test', failing: [], output: '' }, truth: { kind: 'planted', failing: [], original: 'x', op: 'flip', ...bug } }));
}

/** A LoRA run record on `base` (only what the passes read). */
export function putLora(id: string, base = 'a'): void {
  const dir = join(paths().school, 'ctl', 'lora');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${id}.json`),
    JSON.stringify({ id, base: `repo-${base}`, baseId: base, status: 'trained', reason: null, iters: 1, saved: 1, examples: 1, createdAt: '2026-12-01T00:00:00.000Z', endedAt: null, trains: [], resumes: [], pauses: [], good: 0, torn: [], optimizerReset: false }),
  );
}

/** A graduate of LoRA `loraId`, model `mlx:<id>`. */
export function putGraduate(id: string, loraId: string): void {
  openDb().prepare('INSERT OR REPLACE INTO graduates (id, json) VALUES (?, ?)').run(id, JSON.stringify({ id, model: `mlx:${id}`, base: 'repo-a', loraId, sealed: { value: 1, lo: 1, hi: 1 }, baseSealed: { value: 0, lo: 0, hi: 0 }, vsBase: { diff: 1, lo: 1, hi: 1 }, examples: 1, arenas: [], at: '2026-12-01T00:00:00.000Z', agentId: id }));
}

/** An answer in the arena's shape. */
export const answer = (find: string, replace: string, file = 'src/a.ts') => JSON.stringify({ action: 'answer', answer: { edits: [{ file, find, replace }] } });

let n = 0;

/**
 * A finished run in Beagle's store: `genome` (a LoRA id, raced as `raceGenome` holds it unless
 * `model` or `body` say otherwise) on `task`, scoring `score`, its trace a read then the answer.
 */
export function putRun(o: { arena: string; task: string; genome: string; model?: string; score?: number; voyageStatus?: string; generation?: number; at?: string; reply?: string; body?: object }): { system: string; user: string; read: string; result: string; reply: string } {
  const db = beagleDb();
  const voyage = `v-${o.arena}-${o.voyageStatus ?? 'racing'}`;
  db.prepare('insert or ignore into voyages (id, arena, started_at, sealed_hash, settings, status) values (?, ?, ?, ?, ?, ?)').run(voyage, o.arena, '2026-12-01T00:00:00.000Z', 'h', '{}', o.voyageStatus ?? 'racing');
  const gen = o.generation ?? 0;
  const body = o.body ?? { ...raceGenome(o.genome, o.model ?? `mlx:${o.genome}`, ARENA_TOOLS) };
  db.prepare('insert or ignore into genomes (id, voyage, generation, parent_ids, body, reason) values (?, ?, ?, ?, ?, ?)').run(o.genome, voyage, gen, '[]', JSON.stringify(body), null);
  const user = `Task ${o.task}: the suite fails.\n\nMake the change to the source.`;
  const read = JSON.stringify({ action: 'read_file', args: { file: 'src/a.ts' } });
  const result = `Result of read_file: ${JSON.stringify({ file: 'src/a.ts', of: 1, lines: '1: x' })}`;
  const reply = o.reply ?? answer('x', `y${o.task}`);
  const trace = [
    { kind: 'model', input: user, output: read, usd: 0, ms: 1 },
    { kind: 'tool', input: { name: 'read_file', args: { file: 'src/a.ts' } }, output: { file: 'src/a.ts' }, usd: 0, ms: 1 },
    { kind: 'model', input: result, output: reply, usd: 0, ms: 1 },
  ];
  n++;
  db.prepare('insert into runs (id, voyage, generation, genome, task, answer, score, trace, usd, ms, status, at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    `run-${n}-${o.task}-${o.genome}`,
    voyage,
    gen,
    o.genome,
    o.task,
    '{}',
    o.score ?? 1,
    JSON.stringify(trace),
    0,
    3,
    'done',
    o.at ?? `2026-12-0${1 + (n % 8)}T0${n % 10}:00:00.000Z`,
  );
  db.close();
  return { system: beagleSystem(toBeagleArena({ id: o.arena, repo: 'acme/widgets', kind: 'planted' }), '', ARENA_TOOLS), user, read, result, reply };
}
