/**
 * Self-distillation (the breeding spec's 1.6 and Stage 6): local passes as LoRA data.
 *
 * Sources, as 1.6 names them:
 * - A, verified changes: lora.ts `buildLoraData`, as it was.
 * - B, self-passes: a local genome's own passing runs, as they ran. C, other lineages' arena
 *   traces: the same runs, by a teacher on another base than the student (cross-family
 *   distillation, 1.4 operator 4). Which of B or C a pass is depends only on the student's base.
 * - D, Claude's run transcripts: never. Only a run whose model is a school adapter served
 *   locally (`mlx:<its LoRA id>` in Beagle, `mlx:grad-` in the market, the graduate's LoRA known)
 *   is read at all; any other model, Claude's first, is left out (`not-adapter`).
 *
 * Where a pass comes from:
 * - An arena run in Beagle's store (`<school>/beagle/beagle.db`, read only) that scored
 *   SELF_MIX.pass on a task that is in the breeding split now (`arena_tasks`), in a voyage that
 *   is not a sealed race. A task whose change or planted bug is in a race or sealed split
 *   (`racedRefs`, and the same bug in the same file and line) is left out, so no sealed or race
 *   task can leak. Its genome must be raced the way Beagle's runner holds a single-shape genome
 *   with no worked examples, so its system turn is rebuilt exactly; its trace is the turns.
 * - A graduate's sheltered-lane market run (grad-work.ts) whose transcript was kept
 *   (`writeMarketPass`, since Stage 6: the run log clips each reply) and whose PR merged as the
 *   city shipped it, with nothing taken back since.
 *
 * Every pass is left out when anything in it is something `redact()` would change, or when it
 * is over LORA.maxSeq tokens.
 *
 * The mix (`mixPasses`): the passes may take at most `selfShare` of the set, which starts at
 * SELF_MIX.start and moves linearly to SELF_MIX.end as B holds SELF_MIX.ramp examples. When there
 * are more, B and C are thinned in proportion, each by a seeded draw (the same seed draws the
 * same passes). Verified changes are never thinned to make room: a scarce B leaves A over its
 * weight rather than the set smaller.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { LORA, SELF_MIX } from '../../shared/school-rules.js';
import type { DataMix, Run } from '../../shared/types.js';
import { openDb } from '../db.js';
import { paths } from '../home.js';
import { redact } from '../market/jobs.js';
import { arenaInfo, PLANTED_OPENS, raceTurnSchema, racedRefs, TASK_ASK, toBeagleArena } from './arenas.js';
import { askForSchema } from '../market/provider.js';
import { estimateTokens, graduates, loraRuns, type ChatMessage } from './lora.js';

/** One local pass, as a training chat. */
export interface Pass {
  /** `arena:<beagle run id>` or `market:<run id>`. */
  key: string;
  from: 'arena' | 'market';
  /** The adapter that ran it: its LoRA and the base it is on. */
  teacher: { lora: string; base: string };
  /** The arena task, for an arena pass. */
  task: string | null;
  repo: string;
  at: string;
  tokens: number;
  messages: ChatMessage[];
}

/** Why a run that passed is not a training example. */
export type PassLeft = 'not-adapter' | 'unknown-teacher' | 'not-breeding' | 'raced' | 'shape' | 'no-answer' | 'not-kept' | 'secret' | 'too-long';

export interface PassScan {
  passes: Pass[];
  left: Record<PassLeft, number>;
}

const none = (): Record<PassLeft, number> => ({ 'not-adapter': 0, 'unknown-teacher': 0, 'not-breeding': 0, raced: 0, shape: 0, 'no-answer': 0, 'not-kept': 0, secret: 0, 'too-long': 0 });

/** The share of the set the passes may take, for `b` of the student's own family's passes. */
export function selfShareFor(b: number): number {
  const t = Math.min(1, Math.max(0, b) / SELF_MIX.ramp);
  return Math.round((SELF_MIX.start + (SELF_MIX.end - SELF_MIX.start) * t) * 1e6) / 1e6;
}

/** The sha256 of an example's answer (its last turn): what lora.ts dedupes by. */
export function answerKey(messages: ChatMessage[]): string {
  return createHash('sha256').update(messages[messages.length - 1]?.content ?? '').digest('hex');
}

/** Whether a reply is an answer in the arena's shape: `{"action":"answer","answer":{"edits":[...]}}`. */
function isAnswer(text: string): boolean {
  try {
    const j = JSON.parse(text) as { action?: unknown; answer?: { edits?: unknown } };
    return j?.action === 'answer' && Array.isArray(j.answer?.edits);
  } catch {
    return false;
  }
}

/** A training line's messages when its learned last turn is a tool call (`{"action":"read_file",...}`), not an answer; else null. */
function toolCallLine(line: string): Array<{ role?: unknown; content?: unknown }> | null {
  try {
    const m = (JSON.parse(line) as { messages?: Array<{ role?: unknown; content?: unknown }> }).messages;
    const last = Array.isArray(m) ? m[m.length - 1] : undefined;
    if (!Array.isArray(m) || last?.role !== 'assistant' || typeof last.content !== 'string') return null;
    const j = JSON.parse(last.content) as { action?: unknown };
    return typeof j?.action === 'string' && j.action !== 'answer' ? m : null;
  } catch {
    return null;
  }
}

/**
 * Whether a training line is a lesson (lora.ts, Dec 10): its learned last turn is a tool call and its
 * task is a planted bug asked as a race asks it (its user turn opens as `showTask` opens a planted task
 * and ends with TASK_ASK, with or without the schema line).
 * It stands alone: no answer is drawn beside it.
 */
export function isLessonLine(line: string): boolean {
  const m = toolCallLine(line);
  const user = m?.find((x) => x.role === 'user');
  if (typeof user?.content !== 'string' || !user.content.startsWith(PLANTED_OPENS)) return false;
  // and it ends as a race's task ends: TASK_ASK, with or without the schema line the mlx provider appends
  const at = user.content.indexOf(SCHEMA_ASK);
  return (at < 0 ? user.content : user.content.slice(0, at)).endsWith(`\n${TASK_ASK}`);
}

/** The words `askForSchema` puts between a turn and its schema. */
const SCHEMA_ASK = askForSchema('', {}).slice(0, -'{}'.length);

/**
 * Whether a training line is an exploring example (lora.ts, Dec 8): its learned last turn is a tool
 * call (`{"action":"read_file",...}`), not an answer, and it is no lesson (`isLessonLine`). Read from
 * the line itself, so a copy of a set (a shorter base's fit, a mutant's gene) counts them the same way.
 */
export function isExploreLine(line: string): boolean {
  return toolCallLine(line) !== null && !isLessonLine(line);
}

/** Whether a model is a school adapter served here, never Claude's or any other. */
const localAdapter = (model: unknown): model is string => typeof model === 'string' && model.startsWith('mlx:');

/** The checks every pass meets, whatever its source; null when it may train. */
function unfit(messages: ChatMessage[]): PassLeft | null {
  if (messages.length < 3 || messages[messages.length - 1].role !== 'assistant' || !isAnswer(messages[messages.length - 1].content)) return 'no-answer';
  if (messages.some((m) => redact(m.content) !== m.content)) return 'secret';
  if (estimateTokens(messages) > LORA.maxSeq) return 'too-long';
  return null;
}

// ---------------------------------------------------------------- arena passes

/** Beagle's runner's system turn for a genome on an arena (its `system()`), with no worked examples. */
export function beagleSystem(arena: { describe: string; answer: object; tools: Array<{ name: string; describe: string; args: object }> }, instructions: string, tools: readonly string[]): string {
  const own = arena.tools.filter((t) => tools.includes(t.name));
  return [
    arena.describe,
    '',
    instructions,
    '',
    'Reply with JSON only.',
    own.length
      ? `To use a tool, reply {"action": "<tool name>", "args": {...}}. To answer, reply {"action": "answer", "answer": ${JSON.stringify(arena.answer)}}.\nTools:\n${own.map((t) => `- ${t.name}: ${t.describe} Arguments: ${JSON.stringify(t.args)}`).join('\n')}`
      : `Reply {"action": "answer", "answer": ${JSON.stringify(arena.answer)}}.`,
  ].join('\n');
}

/** The keys of every race and sealed task: their refs and shas (`racedRefs`), and each planted bug by repo, file, line and the broken line. */
export function racedKeys(): Set<string> {
  const out = new Set<string>(racedRefs());
  const rows = openDb().prepare("SELECT arena, json FROM arena_tasks WHERE split IN ('race', 'sealed')").all() as Array<{ arena: string; json: string }>;
  for (const r of rows) {
    const k = plantedKey(r.arena, r.json);
    if (k) out.add(k);
  }
  return out;
}

function plantedKey(arena: string, json: string): string | null {
  try {
    const t = JSON.parse(json) as { input?: { repo?: unknown }; truth?: { kind?: unknown; file?: unknown; line?: unknown; mutated?: unknown } };
    if (t.truth?.kind !== 'planted') return null;
    return `planted:${String(t.input?.repo ?? arenaInfo(arena)?.repo ?? arena)}:${String(t.truth.file)}:${String(t.truth.line)}:${String(t.truth.mutated)}`;
  } catch {
    return null;
  }
}

/** Whether a breeding task is also, by its change or its bug, a race or sealed task. */
function isRaced(arena: string, json: string, raced: Set<string>): boolean {
  const k = plantedKey(arena, json);
  if (k && raced.has(k)) return true;
  try {
    const truth = (JSON.parse(json) as { ref?: unknown; truth?: { ref?: unknown; sha?: unknown; commits?: unknown } }).truth;
    const refs = [truth?.ref, truth?.sha, ...(Array.isArray(truth?.commits) ? truth.commits : [])];
    return refs.some((x) => typeof x === 'string' && raced.has(x));
  } catch {
    return true;
  }
}

/** Beagle's store, where the school keeps it, or null when it was never made. */
function beagleDbPath(): string {
  return join(paths().school, 'beagle', 'beagle.db');
}

interface BeagleRunRow {
  id: string;
  genome: string;
  task: string;
  trace: string;
  at: string;
  arena: string;
  body: string | null;
}

/** Every arena pass that may train, and why each other passing run may not. */
export function arenaPasses(raced: Set<string> = racedKeys()): PassScan {
  const left = none();
  const passes: Pass[] = [];
  const file = beagleDbPath();
  if (!existsSync(file)) return { passes, left };
  const breeding = new Map<string, { arena: string; json: string }>();
  for (const r of openDb().prepare("SELECT id, arena, json FROM arena_tasks WHERE split = 'breeding'").all() as Array<{ id: string; arena: string; json: string }>) breeding.set(r.id, { arena: r.arena, json: r.json });
  const runs = new Map(loraRuns().map((r) => [r.id, r]));
  let rows: BeagleRunRow[];
  let db: DatabaseSync | null = null;
  try {
    // an unreadable store drops the arena passes alone, never the market's
    db = new DatabaseSync(file, { readOnly: true });
    rows = db
      .prepare(
        `SELECT r.id AS id, r.genome AS genome, r.task AS task, r.trace AS trace, r.at AS at, v.arena AS arena, g.body AS body
           FROM runs r JOIN voyages v ON v.id = r.voyage
           LEFT JOIN genomes g ON g.voyage = r.voyage AND g.generation = r.generation AND g.id = r.genome
          WHERE r.status = 'done' AND r.score >= ? AND r.generation >= 0 AND v.status != 'sealed'
          ORDER BY r.at, r.id`,
      )
      .all(SELF_MIX.pass) as unknown as BeagleRunRow[];
  } catch {
    return { passes, left };
  } finally {
    db?.close();
  }
  for (const r of rows) {
    let g: { model?: unknown; instructions?: unknown; tools?: unknown; workflow?: { shape?: unknown }; memory?: { examples?: unknown } } | null = null;
    try {
      g = r.body ? JSON.parse(r.body) : null;
    } catch {
      g = null;
    }
    // Only a school adapter served here: Claude's runs (and a baseline's, a starter's on another model) never train.
    if (!g || !localAdapter(g.model) || r.genome.startsWith('baseline:')) {
      left['not-adapter']++;
      continue;
    }
    const teacher = runs.get(r.genome);
    if (!teacher || g.model !== `mlx:${teacher.id}`) {
      left['unknown-teacher']++;
      continue;
    }
    const task = breeding.get(r.task);
    if (!task || task.arena !== r.arena) {
      left['not-breeding']++;
      continue;
    }
    if (isRaced(task.arena, task.json, raced)) {
      left.raced++;
      continue;
    }
    const info = arenaInfo(task.arena);
    if (!info || g.workflow?.shape !== 'single' || Number(g.memory?.examples ?? 0) !== 0 || typeof g.instructions !== 'string' || !Array.isArray(g.tools)) {
      left.shape++;
      continue;
    }
    let steps: Array<{ kind?: unknown; input?: unknown; output?: unknown }>;
    try {
      steps = JSON.parse(r.trace) as typeof steps;
    } catch {
      left['no-answer']++;
      continue;
    }
    const messages: ChatMessage[] = [{ role: 'system', content: beagleSystem(toBeagleArena(info), g.instructions, g.tools as string[]) }];
    for (const s of Array.isArray(steps) ? steps : []) {
      if (s.kind !== 'model') continue;
      messages.push({ role: 'user', content: String(s.input ?? '') }, { role: 'assistant', content: String(s.output ?? '') });
    }
    // Beagle keeps each turn as it holds it; the mlx provider sent the last one asking for the turn's schema (Dec 8)
    const ask = messages.length - 2;
    if (ask > 0 && messages[ask].role === 'user') messages[ask] = { role: 'user', content: askForSchema(messages[ask].content, raceTurnSchema(g.tools as string[])) };
    const why = unfit(messages);
    if (why) {
      left[why]++;
      continue;
    }
    passes.push({ key: `arena:${r.id}`, from: 'arena', teacher: { lora: teacher.id, base: teacher.baseId ?? 'a' }, task: r.task, repo: info.repo, at: r.at, tokens: estimateTokens(messages), messages });
  }
  return { passes, left };
}

// ---------------------------------------------------------------- market passes

/** Where a graduate's market transcripts are kept: `<school>/lora/passes`. */
export function passesDir(): string {
  return join(paths().school, 'lora', 'passes');
}

/** A graduate's market transcript, as grad-work.ts kept it. */
export interface MarketTranscript {
  runId: string;
  model: string;
  at: string;
  /** The prompt and every turn up to and including the answer that was kept. */
  messages: ChatMessage[];
}

/**
 * Keeps a graduate's market transcript (grad-work.ts, when an answer applied): the run log clips
 * each reply, so this is the only whole copy. Only a graduate's model is kept; it is read as a
 * pass only once its PR merged (`marketPasses`).
 */
export function writeMarketPass(t: MarketTranscript): void {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(t.runId) || !t.model.startsWith('mlx:grad-')) return;
  const dir = passesDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${t.runId}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(t));
  renameSync(`${file}.tmp`, file);
}

/** Every market pass that may train, and why each other kept transcript may not. */
export function marketPasses(raced: Set<string> = racedKeys()): PassScan {
  const left = none();
  const passes: Pass[] = [];
  let names: string[];
  try {
    names = readdirSync(passesDir()).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return { passes, left };
  }
  const grads = graduates();
  const runs = new Map(loraRuns().map((r) => [r.id, r]));
  const db = openDb();
  for (const n of names) {
    let t: MarketTranscript;
    try {
      t = JSON.parse(readFileSync(join(passesDir(), n), 'utf8')) as MarketTranscript;
    } catch {
      continue;
    }
    if (!t || typeof t.runId !== 'string' || !Array.isArray(t.messages) || `${t.runId}.json` !== n) continue;
    const row = db.prepare('SELECT json FROM runs WHERE id = ?').get(t.runId) as { json: string } | undefined;
    const run = row ? (JSON.parse(row.json) as Run) : null;
    if (!run) {
      left['not-kept']++;
      continue;
    }
    // The run's own model decides, never the transcript's word: only a graduate's adapter, never Claude.
    if (!run.model.startsWith('mlx:grad-') || run.model !== t.model) {
      left['not-adapter']++;
      continue;
    }
    const grad = grads.find((g) => g.model === run.model);
    const teacher = grad ? runs.get(grad.loraId) : undefined;
    if (!teacher) {
      left['unknown-teacher']++;
      continue;
    }
    const clawed = db.prepare("SELECT 1 FROM credits WHERE kind = 'clawback' AND json_extract(json, '$.jobId') = ? LIMIT 1").get(run.jobId);
    if (run.outcome !== 'merged' || run.mergedWithChanges || run.hisChanges || clawed) {
      left['not-kept']++;
      continue;
    }
    // a race or sealed task's change (its job, its PR, its head or merge) is never trained on, read now, so a task
    // sealed after the transcript was kept still keeps it out
    const refs = [`city:${run.jobId}`, run.prNumber !== null ? `pr:${run.prNumber}` : null, run.headSha, run.mergeSha, run.mergeSha ? `commit:${run.mergeSha}` : null, run.headSha ? `commit:${run.headSha}` : null];
    if (refs.some((x) => typeof x === 'string' && raced.has(x))) {
      left.raced++;
      continue;
    }
    const messages = t.messages.map((m) => ({ role: m.role, content: String(m.content) }));
    const why = unfit(messages);
    if (why) {
      left[why]++;
      continue;
    }
    passes.push({ key: `market:${run.id}`, from: 'market', teacher: { lora: teacher.id, base: teacher.baseId ?? 'a' }, task: null, repo: run.repo, at: run.endedAt ?? t.at, tokens: estimateTokens(messages), messages });
  }
  return { passes, left };
}

/** Every local pass, oldest first. */
export function localPasses(): PassScan {
  // the race and sealed tasks, read once as the set is built
  const raced = racedKeys();
  const a = arenaPasses(raced);
  const m = marketPasses(raced);
  const left = none();
  for (const k of Object.keys(left) as PassLeft[]) left[k] = a.left[k] + m.left[k];
  const passes = [...a.passes, ...m.passes].sort((x, y) => x.at.localeCompare(y.at) || x.key.localeCompare(y.key));
  return { passes, left };
}

// ---------------------------------------------------------------- the mix

/** A seeded generator (mulberry32): the same seed, the same draws. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `k` of `items` drawn by `seed`, in their own order. */
function draw<T>(items: T[], k: number, seed: number): T[] {
  if (k >= items.length) return items;
  if (k <= 0) return [];
  const next = rng(seed);
  const order = items.map((_, i) => ({ i, r: next() })).sort((a, b) => a.r - b.r || a.i - b.i);
  const keep = new Set(order.slice(0, k).map((x) => x.i));
  return items.filter((_, i) => keep.has(i));
}

/**
 * The passes a student on base `student` trains on beside `verified` verified examples, and the
 * mix it makes. B is the student's own family's passes, C every other family's. With no passes,
 * nothing is drawn and the mix is all verified.
 */
export function mixPasses(o: { student: string; verified: number; passes: readonly Pass[]; seed: number }): { kept: Pass[]; mix: DataMix } {
  const self = o.passes.filter((p) => p.teacher.base === o.student);
  const cross = o.passes.filter((p) => p.teacher.base !== o.student);
  const share = selfShareFor(self.length);
  const total = self.length + cross.length;
  const cap = share >= 1 ? total : Math.floor((share * o.verified) / (1 - share));
  let keepSelf = self.length;
  let keepCross = cross.length;
  if (total > cap) {
    keepSelf = Math.min(self.length, Math.round((cap * self.length) / total));
    keepCross = Math.min(cross.length, cap - keepSelf);
  }
  const kept = [...draw(self, keepSelf, o.seed), ...draw(cross, keepCross, o.seed + 1)].sort((x, y) => x.at.localeCompare(y.at) || x.key.localeCompare(y.key));
  return { kept, mix: { ...mixOf(o.verified, kept, o.student), available: { self: self.length, cross: cross.length }, selfShare: share } };
}

/** The mix of `verified` verified examples and the passes `kept`, for a student on base `student`. */
function mixOf(verified: number, kept: readonly Pick<Pass, 'teacher' | 'task'>[], student: string): DataMix {
  return mixFromLines(verified, kept.map((p) => ({ from: p.teacher.base === student ? 'self' : 'cross', base: p.teacher.base, task: p.task })));
}

/** One training line that is a pass, as a set's manifest keeps it (by the line's sha256). */
export interface PassLine {
  from: 'self' | 'cross';
  base: string;
  lora: string;
  task: string | null;
}

function mixFromLines(verified: number, lines: ReadonlyArray<Pick<PassLine, 'from' | 'base' | 'task'>>): DataMix {
  const crossFrom: Record<string, number> = {};
  let self = 0;
  let cross = 0;
  const tasks = new Set<string>();
  for (const l of lines) {
    if (l.from === 'self') self++;
    else {
      cross++;
      crossFrom[l.base] = (crossFrom[l.base] ?? 0) + 1;
    }
    if (l.task) tasks.add(l.task);
  }
  return { verified, self, cross, crossFrom, tasks: [...tasks].sort() };
}

/**
 * A set's manifest: the mix it was built with and which lines are passes. The built set's is
 * `<school>/lora/mix.json`, a LoRA's own copy's `<its adapter folder>/mix.json`; never inside a
 * data folder, so the trainer's `--data` folder holds its two files alone.
 */
export interface MixManifest {
  mix: DataMix;
  lines: Record<string, PassLine>;
}

export const lineKey = (line: string): string => createHash('sha256').update(line).digest('hex');

/** The built set's manifest. */
export function builtManifestPath(): string {
  return join(paths().school, 'lora', 'mix.json');
}

/** The manifest at `file`, or one that names no pass (a set from before Stage 6 is all verified). */
export function readManifest(file: string): MixManifest {
  try {
    const m = JSON.parse(readFileSync(file, 'utf8')) as MixManifest;
    if (m && m.mix && m.lines && typeof m.lines === 'object') return m;
  } catch {
    // no manifest: every line is verified
  }
  return { mix: { verified: 0, self: 0, cross: 0, crossFrom: {}, tasks: [] }, lines: {} };
}

/**
 * The mix of a set's lines (train and valid) by its manifest: a line it names is a pass, every
 * other line verified, but an exploring example (`isExploreLine`, Dec 8) is counted as `explore`
 * and a lesson (`isLessonLine`, Dec 10) as `lesson`, never as a verified change. A copy that kept fewer lines (a shorter base's fit, a mutant's
 * gene) counts only what it kept.
 */
export function mixOfLines(lines: readonly string[], manifest: MixManifest): DataMix {
  const passes: PassLine[] = [];
  let verified = 0;
  let explore = 0;
  let lesson = 0;
  for (const l of lines) {
    const p = manifest.lines[lineKey(l)];
    if (p) passes.push(p);
    else if (isLessonLine(l)) lesson++;
    else if (isExploreLine(l)) explore++;
    else verified++;
  }
  const out = mixFromLines(verified, passes);
  return { ...out, ...(explore ? { explore } : {}), ...(lesson ? { lesson } : {}), ...(manifest.mix.available ? { available: { ...manifest.mix.available } } : {}), ...(manifest.mix.selfShare !== undefined ? { selfShare: manifest.mix.selfShare } : {}) };
}

/** Writes a manifest for the lines `kept` of `from` to `file` (a copy of a set), and answers the copy's mix. */
export function copyManifest(from: MixManifest, kept: readonly string[], file: string): DataMix {
  const lines: Record<string, PassLine> = {};
  for (const l of kept) {
    const k = lineKey(l);
    if (from.lines[k]) lines[k] = from.lines[k];
  }
  const mix = mixOfLines(kept, from);
  writeFileSync(file, JSON.stringify({ mix, lines }));
  return mix;
}

/** A cross's mix: its parents' summed and their tasks joined, marked merged. */
export function mergedMix(parents: ReadonlyArray<DataMix | null | undefined>): DataMix {
  const crossFrom: Record<string, number> = {};
  const tasks = new Set<string>();
  let verified = 0;
  let self = 0;
  let cross = 0;
  let explore = 0;
  let lesson = 0;
  for (const p of parents) {
    if (!p) continue;
    verified += p.verified;
    self += p.self;
    cross += p.cross;
    explore += p.explore ?? 0;
    lesson += p.lesson ?? 0;
    for (const [b, n] of Object.entries(p.crossFrom)) crossFrom[b] = (crossFrom[b] ?? 0) + n;
    for (const t of p.tasks) tasks.add(t);
  }
  return { verified, self, cross, crossFrom, tasks: [...tasks].sort(), ...(explore ? { explore } : {}), ...(lesson ? { lesson } : {}), merged: true };
}

/** The recipe's data mix gene as shares (the spec's 1.3 `dataMix`), or null when the set is all verified. */
export function dataMixShares(mix: DataMix | null | undefined): Record<string, number> | null {
  if (!mix || mix.self + mix.cross <= 0) return null;
  const t = mix.verified + mix.self + mix.cross;
  const r = (n: number) => Math.round((n / t) * 1000) / 1000;
  return { verified: r(mix.verified), selfPass: r(mix.self), arenaTrace: r(mix.cross) };
}
