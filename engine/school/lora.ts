/**
 * The LoRA dataset (Phase 4 ruling 23, Task 24): his verified past work as
 * fine-tuning examples, in the arena's chat shape.
 *
 * Each verified change (`verifiedChanges`, Task 18) of every connected repo
 * becomes a `source` example, a chat exactly as Beagle's runner would hold
 * it for a racer on a past-change arena (`toBeagleArena`, Task 21):
 *
 * - system: the arena's description, the genome instructions (none here),
 *   "Reply with JSON only." and the tool and answer shapes, as Beagle's
 *   `system()` writes them;
 * - user: what the change was asked to do (its commit or PR message, with
 *   merge subjects and trailers dropped) and the diff of the tests it added
 *   or changed, if any;
 * - for each source file it edits: an assistant `read_file` call and the
 *   user turn with its result, as the arena's read_file returns it (numbered
 *   lines, at most 400 at once);
 * - assistant: `{"action":"answer","answer":{"edits":[...]}}`, the edits
 *   built from the change's hunks by `hunksToEdits`; a source file the
 *   change created is one edit with an empty find and its whole text as
 *   the replace, as the arena's applyEdits creates a file (Dec 2), and is
 *   never read first.
 *
 * Only source files the arena would let a racer edit are in the answer;
 * test files are shown as the tests' diff, never edited, and other files
 * are left out. A file that is a link or a submodule on either side is
 * skipped and never read (git reads blobs by id, never a path in a tree).
 *
 * A change that writes test code (Dec 5) is also a `tests` example: asked
 * as a graduate's test-only market job is (`testsPrompt`: TESTS_DESCRIBE,
 * the test paths as the scope, TESTS_ASK), the source it changed shown as
 * it became, then each test file it changed as it was, and answered with
 * the test edits, applicable by the market's `applyScopedEdits`.
 *
 * A whole source example also gives one `explore` example (Dec 8): the
 * same system and user turns with the repository two levels deep at the
 * change's parent (`layoutOf` over `git ls-tree`, told in the words a race
 * tells a task that names no file, `layoutNote`) and no file shown, its
 * learned last turn the source example's first read_file call, byte for
 * byte, on a path git lists at that parent. With `--mask-prompt` every
 * example taught only an answer with its file already shown, so on Dec 8
 * lora-169dbe1d made no tool call in any of 72 sealed and screen runs and
 * answered into files that do not exist. A part (its request names its
 * files) and a change that only creates files give none. It sits just
 * before its source example, in the same file (train or valid), and is
 * dropped with it as a copy; it is never counted as a verified change.
 *
 * A `lesson` (Dec 10) is a planted bug of a built arena graded apart from
 * every split (arenas.ts `plantLessons`), asked exactly as a race asks a
 * task that names no file (`lessonPrompt`: the racer's system turn, the
 * task as `showTask` shows it with the repository's layout, and the mlx
 * provider's schema line), its learned turn the read_file call on the bug's
 * file. The exploring examples' prompt was a commit's request, so on Dec 9
 * lora-b030972b, trained on 126 of them, made no read_file call in 30
 * sealed runs. Lessons go to train.jsonl only, after the verified training
 * lines; each stands alone, is never counted as a verified change, and is
 * left out when it is over LORA.maxSeq or holds anything redact() would change.
 *
 * Big changes are split, not dropped (Dec 5). Only the files an example
 * shows are sized: a file over LORA.maxFileBytes is left out of it, and a
 * data file or lockfile never shown is no reason at all. A kind of example
 * that does not fit whole (LORA.maxSeq tokens, MAX_EDITS edits), or lost a
 * file to its size, is packed into parts in file order, each as many files
 * as fit, its request the change's own naming them (`partRequest`); a file
 * too long even alone is left out. A source part carries no tests' diff, as
 * a market source fix has none. Two examples with the same answer (a
 * fork's copy, a cherry-pick) train once.
 *
 * A change set aside (no example of either kind), by reason:
 * - `sealed`: its ref, its sha or any commit it brought in
 *   (`git rev-list parent..sha`) is in `racedRefs()`: a task of any race or
 *   sealed split (Task 20, ruling 25; the race split since Dec 5);
 * - `too-large`: every file it would answer for is over LORA.maxFileBytes;
 * - `too-long`: each file is over LORA.maxSeq tokens even alone, or it
 *   would take more than SPLIT_MAX_PARTS parts or SPLIT_MAX_FILES files;
 * - `not-unique`: its hunks cannot be written as find-and-replace edits
 *   (a file removed, a find that stays repeated, or a file the arena's or
 *   the market's applier would refuse to make);
 * - `no-edit`: it changed no source file a racer may edit and no test code;
 * - `secret`: it touches a file that holds credentials by its name
 *   (`secretPath`), or anything in the example is something `redact()`
 *   would change (a token, a key, a path of this Mac). Every example of
 *   the change is dropped rather than redacted, so its edits stay exact.
 *
 * Every git read is on the bare mirror through getRunner() with
 * ENGINE_GIT_FLAGS, argv only, and every sha and blob id is checked as 40
 * hex first. The data is written only under `paths().school/lora/data`:
 * `train.jsonl` and `valid.jsonl`, the newest 10% (rounded, at least one)
 * held for validation.
 *
 * The data contract the trainer reads (Task 25, `mlx_lm.lora --data`):
 * each line of either file is `{"messages":[{"role","content"},...]}`,
 * roles `system`, `user` and `assistant`. With `--mask-prompt`, mlx-lm
 * trains only on the last message (the answer); the read_file turns are
 * context. Lines are oldest first. Nothing in the files names a path of
 * this Mac.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BASES, baseSpec, type BaseId } from '../../shared/bases.js';
import { GATE, LESSONS_REBUILD_MIN, LORA, LORA_DATA_FORMAT, SEALED_USES, VOYAGE } from '../../shared/school-rules.js';
import type { ArenaInfo, ArenaTier, DataMix, Graduate, Interval, Repo, TrainState } from '../../shared/types.js';
import { isTestCode } from '../audit/schema.js';
import { openDb } from '../db.js';
import { emit } from '../events.js';
import { getRunner, getSpawner, type SpawnLine } from '../exec.js';
import { paths } from '../home.js';
import { query, record } from '../ledger.js';
import { creditEntries } from '../market/budget.js';
import { agent as storedAgent } from '../market/firms.js';
import { mirrorDir, mirrorReadEnv } from '../mirror.js';
import { refusedHosts, startEgress, type Egress } from '../market/egress.js';
import { redact } from '../market/jobs.js';
import { askForSchema } from '../market/provider.js';
import type { RunLogLine } from '../market/provider.js';
import { SECRET_PATHS, wrap } from '../market/sandbox.js';
import { getSettings, patchSettings } from '../settings.js';
import { ENGINE_GIT_FLAGS } from '../market/worktree.js';
import { listRepos } from '../repos.js';
import { arenaInfo, creationRefused, layoutNote, layoutOf, lessonsOf, listArenas, protectedReason, raceTurnSchema, racedRefs, registerArenas, repoLayout, scopeRefusal, showTask, tierOf, toBeagleArena, type ArenaEdit, type PlantedInput } from './arenas.js';
import type { BeagleApi, BeagleDriver, BeagleGenome } from './beagle-api.js';
import { loadBeagle, schoolDriver, useDriver } from './beagle.js';
import { answerKey, builtManifestPath, copyManifest, isExploreLine, isLessonLine, lineKey, localPasses, mergedMix, mixOfLines, mixPasses, readManifest, type MixManifest, type PassLeft, type PassLine, type PassScan } from './distil.js';
import { checksNeverFinish, isSourceFile, verifiedChanges, type VerifiedChange } from './history.js';
import { ci, pairedCi } from './stats.js';
import { registerAbort, TURNED_OFF_REASON } from './tick.js';
import { holdTrain, liveTrains, readGate, startTrain, stopTrain } from './trainer.js';
import { TRAINER_DIR, trainerEnv, trainerPython } from './trainer-env.js';

export type LoraSkip = 'sealed' | 'secret' | 'too-large' | 'too-long' | 'not-unique' | 'no-edit';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * What an example's learned turn is: the change's source edits, or its tests (Dec 5, a graduate's
 * test-only lane), or `explore` (Dec 8): the first read_file call a racer makes to find the file, or
 * `lesson` (Dec 10): that call on a planted bug asked exactly as a race asks it.
 */
export type LoraKind = 'source' | 'tests' | 'explore' | 'lesson';

export interface LoraExample {
  repo: string;
  /** History's ref: `pr:<n>`, `commit:<sha>` or `city:<jobId>`. */
  ref: string;
  sha: string;
  at: string;
  kind: LoraKind;
  /** The files this example answers for, when it is one part of a change split because it was too long whole. */
  part?: string[];
  /** A local pass (Stage 6): its own family's (`self`) or another family's (`cross`); absent on a verified change. */
  from?: 'self' | 'cross';
  tokens: number;
  messages: ChatMessage[];
}

export interface LoraData {
  /** Every example, oldest first (train then valid). */
  examples: LoraExample[];
  /** The verified changes that gave no example, by why. */
  skipped: Record<LoraSkip, number>;
  /** Every verified change the build looked at, whether it gave examples or not. */
  verified: number;
  /** The examples by kind. */
  kinds: Record<LoraKind, number>;
  /** The changes split into parts, and the examples those parts are. */
  split: { changes: number; parts: number };
  /** Examples dropped because an earlier one already answers with the very same edits (a fork's or a cherry-pick's copy). */
  duplicates: number;
  /** Where the examples came from (Stage 6): verified changes and the local passes drawn beside them. */
  mix?: DataMix;
  /** The passing local runs that are not examples, by why (Stage 6). */
  passesLeft?: Record<PassLeft, number>;
  /** `train.jsonl`. */
  path: string;
  /** `valid.jsonl`. */
  validPath: string;
  /** Repos whose history could not be read this time, with why. */
  failed: Record<string, string>;
}

const SHA = /^[0-9a-f]{40}$/;
const GIT_MS = 120_000;
/** The arena's read_file shows at most this many lines at once. */
const READ_LINES = 400;
/** The arena's applyEdits takes at most this many edits. */
const MAX_EDITS = 50;
/** The arena caps a past task's test diff at this many characters. */
const MAX_TEST_DIFF = 24_000;
/** The share of the newest examples held for validation. */
const VALID_SHARE = 0.1;
/** Bytes per token, on the low side for a code tokenizer, so the estimate errs long. */
const BYTES_PER_TOKEN = 3;
/** A chat template's own tokens around each message (role markers and separators). */
const TOKENS_PER_MESSAGE = 6;

// ---------------------------------------------------------------- hunks to edits

interface Hunk {
  /** The old range in the before text's lines, [s, e). */
  s: number;
  e: number;
  /** What replaces it. */
  text: string;
}

/** A text's lines, each with its own newline (the last one may have none). */
function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function occurrences(text: string, find: string): number {
  return find === '' ? Infinity : text.split(find).length - 1;
}

interface ParsedHunk {
  start: number;
  count: number;
  newCount: number;
  old: string[];
  neu: string[];
}

/** The hunks of a unified diff of one file, or null when it does not parse. */
function parseHunks(patch: string): ParsedHunk[] | null {
  const out: ParsedHunk[] = [];
  /** The hunk whose lines are being read; null outside a hunk. */
  let cur: ParsedHunk | null = null;
  /** The hunk and side the last line went to, for a "no newline" marker. */
  let last: { h: ParsedHunk; side: 'old' | 'neu' | 'both' } | null = null;
  const strip = (a: string[]) => {
    if (a.length) a[a.length - 1] = a[a.length - 1].replace(/\n$/, '');
  };
  for (const line of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (head) {
      if (cur) return null;
      cur = { start: Number(head[1]), count: head[2] === undefined ? 1 : Number(head[2]), newCount: head[3] === undefined ? 1 : Number(head[3]), old: [], neu: [] };
      out.push(cur);
      last = null;
      if (cur.count === 0 && cur.newCount === 0) cur = null;
      continue;
    }
    if (line.startsWith('\\')) {
      if (last && last.side !== 'neu') strip(last.h.old);
      if (last && last.side !== 'old') strip(last.h.neu);
      continue;
    }
    if (!cur) continue;
    const body = `${line.slice(1)}\n`;
    if (line.startsWith(' ')) {
      cur.old.push(body);
      cur.neu.push(body);
      last = { h: cur, side: 'both' };
    } else if (line.startsWith('-')) {
      cur.old.push(body);
      last = { h: cur, side: 'old' };
    } else if (line.startsWith('+')) {
      cur.neu.push(body);
      last = { h: cur, side: 'neu' };
    } else {
      return null;
    }
    if (cur.old.length > cur.count || cur.neu.length > cur.newCount) return null;
    if (cur.old.length === cur.count && cur.neu.length === cur.newCount) cur = null;
  }
  if (cur) return null;
  return out;
}

/**
 * The find-and-replace edits that turn `before` into what `patch` (a
 * unified diff of that one file) makes of it: each hunk's old lines, widened
 * by the lines around them until the text appears exactly once in `before`,
 * replaced by its new lines. Hunks whose widened ranges overlap become one
 * edit. Applied in order the arena's way (each find exactly once in the
 * text so far, replaced whole), they reproduce the after text; null when
 * they cannot (an empty before text, a patch that does not fit it, or a
 * find that stays repeated).
 */
export function hunksToEdits(before: string, patch: string): Array<{ find: string; replace: string }> | null {
  const hunks = parseHunks(patch);
  const lines = linesOf(before);
  if (!hunks || !hunks.length || !lines.length) return null;
  const join_ = (s: number, e: number) => lines.slice(s, e).join('');

  // Each hunk's place in the before text, checked against its old lines.
  const placed: Hunk[] = [];
  for (const h of hunks) {
    const s = h.count === 0 ? h.start : h.start - 1;
    const e = s + h.count;
    if (s < 0 || e > lines.length || join_(s, e) !== h.old.join('')) return null;
    if (placed.length && s < placed[placed.length - 1].e) return null;
    // Dec 21: the diff's unchanged context lines are not part of the change. Left in, every find carried
    // git's 3 lines a side, and a LoRA trained on them answered with long finds that did not apply.
    let head = 0;
    while (head < h.old.length && head < h.neu.length && h.old[head] === h.neu[head]) head++;
    let tail = 0;
    while (tail < h.old.length - head && tail < h.neu.length - head && h.old[h.old.length - 1 - tail] === h.neu[h.neu.length - 1 - tail]) tail++;
    placed.push({ s: s + head, e: e - tail, text: h.neu.slice(head, h.neu.length - tail).join('') });
  }

  // The after text, from the hunks alone.
  let after = '';
  let at = 0;
  for (const h of placed) {
    after += join_(at, h.s) + h.text;
    at = h.e;
  }
  after += join_(at, lines.length);

  // Widen each hunk's range until its text is unique, then merge overlaps.
  const ranges: Array<{ s: number; e: number; hunks: Hunk[] }> = [];
  for (const h of placed) {
    let s = h.s;
    let e = h.e;
    let up = true;
    while (occurrences(before, join_(s, e)) !== 1) {
      if (s === 0 && e === lines.length) return null;
      if ((up && s > 0) || e === lines.length) s--;
      else e++;
      up = !up;
    }
    ranges.push({ s, e, hunks: [h] });
    // A widened range that reaches back into earlier ones takes them in.
    while (ranges.length > 1 && ranges[ranges.length - 1].s < ranges[ranges.length - 2].e) {
      const b = ranges.pop()!;
      const a = ranges[ranges.length - 1];
      a.s = Math.min(a.s, b.s);
      a.e = Math.max(a.e, b.e);
      a.hunks.push(...b.hunks);
    }
  }

  const edits = ranges.map((r) => {
    let replace = '';
    let i = r.s;
    for (const h of r.hunks) {
      replace += join_(i, h.s) + h.text;
      i = h.e;
    }
    replace += join_(i, r.e);
    return { find: join_(r.s, r.e), replace };
  });

  // Applied in order, as the arena applies them, they must give the after text.
  let text = before;
  for (const e of edits) {
    if (occurrences(text, e.find) !== 1) return null;
    text = text.replace(e.find, () => e.replace);
  }
  return text === after ? edits : null;
}

// ---------------------------------------------------------------- secrets

/** File names that hold credentials, wherever they sit in a repo. */
const SECRET_NAMES = [/^\.env/i, /\.pem$/i, /\.key$/i, /^id_rsa/i, /^credentials/i, /^secrets/i, /\.p12$/i];

/**
 * Whether a repo path names a credentials file: one of SECRET_NAMES, or any
 * of the sandbox's SECRET_PATHS (`.ssh`, `.aws`, `.gnupg`, `.config/gh`,
 * `.npmrc`, `.netrc`, `.git-credentials` and the rest) as its own run of
 * path segments anywhere in it. Case is ignored, as APFS ignores it.
 */
export function secretPath(path: string): boolean {
  const segs = path.toLowerCase().split('/');
  const name = segs[segs.length - 1] ?? '';
  if (SECRET_NAMES.some((re) => re.test(name))) return true;
  for (const p of SECRET_PATHS) {
    const want = p.toLowerCase().split('/');
    for (let i = 0; i + want.length <= segs.length; i++) {
      if (want.every((w, j) => segs[i + j] === w)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- tokens

/**
 * The tokens an example takes, estimated on the long side (no tokenizer is
 * loaded in the engine): its UTF-8 bytes over BYTES_PER_TOKEN, plus the
 * chat template's own tokens per message.
 */
export function estimateTokens(messages: ChatMessage[]): number {
  let n = 0;
  for (const m of messages) n += Math.ceil(Buffer.byteLength(m.content, 'utf8') / BYTES_PER_TOKEN) + TOKENS_PER_MESSAGE;
  return n;
}

// ---------------------------------------------------------------- git

async function mirrorGit(repo: Repo, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return getRunner()('git', [...ENGINE_GIT_FLAGS, '-C', mirrorDir(repo.fullName), ...args], { timeoutMs: GIT_MS, env: mirrorReadEnv() });
}

interface RawEntry {
  path: string;
  oldMode: string;
  newMode: string;
  oldBlob: string;
  newBlob: string;
  status: string;
}

const ZERO = '0'.repeat(40);
const REGULAR = new Set(['100644', '100755']);

/** `git diff --raw` between parent and sha: every changed path with its modes and blob ids. */
async function rawDiff(repo: Repo, parent: string, sha: string): Promise<RawEntry[] | null> {
  const r = await mirrorGit(repo, ['diff', '--raw', '-z', '--no-renames', '--no-abbrev', '--no-ext-diff', '--no-textconv', parent, sha]);
  if (r.code !== 0) return null;
  const parts = r.stdout.split('\0');
  const out: RawEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([A-Z])\d*$/.exec(parts[i]);
    if (!m) return null;
    out.push({ oldMode: m[1], newMode: m[2], oldBlob: m[3], newBlob: m[4], status: m[5], path: parts[i + 1] });
  }
  return out;
}

async function blobSize(repo: Repo, blob: string): Promise<number | null> {
  if (!SHA.test(blob) || blob === ZERO) return 0;
  const r = await mirrorGit(repo, ['cat-file', '-s', blob]);
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isFinite(n) ? n : null;
}

/** A blob's text, or null when it cannot be read or is not text. */
async function blobText(repo: Repo, blob: string): Promise<string | null> {
  if (!SHA.test(blob)) return null;
  if (blob === ZERO) return '';
  const r = await mirrorGit(repo, ['cat-file', 'blob', blob]);
  if (r.code !== 0 || r.stdout.includes('\0') || r.stdout.includes('�')) return null;
  return r.stdout;
}

/** The unified diff between two blobs (git diff of blob ids, never a path). */
async function blobDiff(repo: Repo, a: string, b: string): Promise<string | null> {
  if (!SHA.test(a) || !SHA.test(b)) return null;
  const r = await mirrorGit(repo, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U3', a, b]);
  return r.code === 0 || r.code === 1 ? r.stdout : null;
}

/** Every commit the change brought in, or null when it cannot be read. */
async function commitsOf(repo: Repo, c: VerifiedChange): Promise<string[] | null> {
  if (!SHA.test(c.sha)) return null;
  if (!SHA.test(c.parent)) return [c.sha];
  const r = await mirrorGit(repo, ['rev-list', `${c.parent}..${c.sha}`]);
  if (r.code !== 0) return null;
  return r.stdout.split('\n').filter((l) => SHA.test(l));
}

/** What the change was asked to do: its message with merge subjects and trailers dropped. */
async function requestOf(repo: Repo, c: VerifiedChange): Promise<string> {
  const r = await mirrorGit(repo, ['show', '-s', '--format=%B', c.sha]);
  const lines = r.code === 0 ? r.stdout.replace(/\r/g, '').split('\n') : [];
  if (lines.length && /^Merge (pull request|branch|remote-tracking branch) /.test(lines[0])) lines.shift();
  while (lines.length && (lines[lines.length - 1].trim() === '' || /^[A-Za-z][A-Za-z-]*: \S/.test(lines[lines.length - 1]))) lines.pop();
  const text = lines.join('\n').trim();
  return text || 'A change to the source.';
}

/**
 * The repository at `sha` (Dec 8): its tracked files (`git ls-tree -r` in the mirror, as an arena's
 * `repoLayout` reads its pinned commit) and their layout two levels deep (`layoutOf`); null when git
 * cannot read it.
 */
async function treeAt(repo: Repo, sha: string): Promise<{ files: Set<string>; layout: string } | null> {
  if (!SHA.test(sha)) return null;
  const r = await mirrorGit(repo, ['ls-tree', '-r', '-z', '--name-only', sha]);
  if (r.code !== 0) return null;
  const files = r.stdout.split('\0').filter(Boolean);
  return { files: new Set(files), layout: layoutOf(files) };
}

// ---------------------------------------------------------------- one change's examples

/**
 * A racer's read_file call as its turn holds it: the compact JSON Beagle's runner reads and keeps
 * (`schoolDriver` hands back `JSON.stringify` of the parsed reply), the same text on every base,
 * whose own chat template wraps it at a train and at a race alike.
 */
export function readCall(args: { file: string; from?: number; to?: number }): ChatMessage {
  return { role: 'assistant', content: JSON.stringify({ action: 'read_file', args }) };
}

/** The read_file call and result turns for one file, as the arena's read_file answers. */
export function readTurns(file: string, text: string): ChatMessage[] {
  const lines = text.split('\n');
  const out: ChatMessage[] = [];
  for (let from = 1; from <= lines.length; from += READ_LINES) {
    const to = Math.min(lines.length, from + READ_LINES - 1);
    out.push(readCall(from === 1 ? { file } : { file, from, to }));
    const result = { file, of: lines.length, lines: lines.slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join('\n') };
    out.push({ role: 'user', content: `Result of read_file: ${JSON.stringify(result)}` });
  }
  return out;
}

/**
 * The system turn as Beagle's runner writes it, for a genome with every
 * arena tool and no instructions. `describe` replaces the arena's task
 * paragraph (ARENA_DESCRIBE) and nothing else: TESTS_DESCRIBE, for a test
 * example and a graduate's test-only market job alike (`testsPrompt`).
 */
export function editSystem(repo: string, describe?: string): string {
  const arena = toBeagleArena({ id: 'lora', repo, kind: 'past' });
  const tools = arena.tools;
  return [
    describe ?? arena.describe,
    '',
    '',
    '',
    'Reply with JSON only.',
    `To use a tool, reply {"action": "<tool name>", "args": {...}}. To answer, reply {"action": "answer", "answer": ${JSON.stringify(arena.answer)}}.\nTools:\n${tools.map((t) => `- ${t.name}: ${t.describe} Arguments: ${JSON.stringify(t.args)}`).join('\n')}`,
  ].join('\n');
}

/** How a training example's user turn ends. */
export const TRAIN_ASK = 'Make the change to the source.';

export interface EditPromptInput {
  /** The system turn (`editSystem(repo)`). */
  system: string;
  /** The repository's full name. */
  repo: string;
  /** What the change was asked to do. */
  request: string;
  /** The diff of the tests it added or changed, when it has one (cut at MAX_TEST_DIFF). */
  tests?: string;
  /** The paths the work may change (a market job's scope), when it is bounded by one. */
  scope?: readonly string[];
  /** The repository two levels deep (`layoutOf`), told as an arena tells a task that names no file (`layoutNote`), just before the ask. */
  layout?: string;
  /** The last line of the user turn (TRAIN_ASK by default). */
  ask?: string;
  /** The files shown before the answer, each as the arena's read_file turns. */
  reads: Array<{ file: string; text: string }>;
  /**
   * Asked as a race asks (Dec 8): the last user turn ends with the race's turn schema in the mlx provider's
   * words (`askForSchema` over `raceTurnSchema` of every arena tool), as every racer's turn is sent.
   */
  race?: boolean;
}

/**
 * The prompt an edit answer follows (Dec 2): the system turn, the user turn
 * (the repo and the request, the tests' diff, the scope and the ask) and a
 * read_file call and result for each file shown. A LoRA example is this
 * with its answer after it; a graduate's market work (grad-work.ts) is
 * asked with this, so what it was trained on and what it is asked cannot
 * drift apart.
 */
export function editPrompt(o: EditPromptInput): ChatMessage[] {
  const parts = [`A change to ${o.repo} was asked for:`, o.request];
  if (o.tests !== undefined) parts.push('', 'The tests it added or changed:', o.tests.length > MAX_TEST_DIFF ? o.tests.slice(0, MAX_TEST_DIFF) : o.tests);
  if (o.scope) parts.push('', 'The scope (the only paths you may change; new files may be made inside it):', ...(o.scope.length ? o.scope.map((g) => `- ${g}`) : ['- (none: nothing may be changed)']));
  if (o.layout !== undefined) parts.push('', layoutNote(o.layout));
  parts.push('', o.ask ?? TRAIN_ASK);
  const out: ChatMessage[] = [{ role: 'system', content: o.system }, { role: 'user', content: parts.join('\n') }, ...o.reads.flatMap((r) => readTurns(r.file, r.text))];
  if (o.race) {
    const last = out[out.length - 1];
    out[out.length - 1] = { ...last, content: askForSchema(last.content, raceSchema(o.repo)) };
  }
  return out;
}

/** The schema a race names for every turn of a racer with every arena tool (`raceTurnSchema`), as `editSystem` lists those tools. */
function raceSchema(repo: string): object {
  return raceTurnSchema(toBeagleArena({ id: 'lora', repo, kind: 'past' }).tools.map((t) => t.name));
}

/**
 * A lesson's prompt (Dec 10): what a race sends a racer on a planted task of arena `arena` that names no
 * file, byte for byte. The system turn is Beagle's for a genome with every arena tool and no instructions
 * (`editSystem`, as `raceGenome` races), the user turn the task as the arena shows it (`showTask` with
 * the repository two levels deep at the arena's commit, `repoLayout`) and the schema line the mlx
 * provider appends to a race turn's last message (`askForSchema` over `raceTurnSchema`). Null when the
 * task names no file and the layout cannot be read.
 */
export function lessonPrompt(arena: string, input: PlantedInput): ChatMessage[] | null {
  const layout = input.files?.length ? null : repoLayout(arena);
  // a task that names no file is shown the layout in a race: never trained on without it
  if (!input.files?.length && layout === null) return null;
  const shown = showTask(input, layout);
  return [
    { role: 'system', content: editSystem(input.repo) },
    { role: 'user', content: askForSchema(shown, raceSchema(input.repo)) },
  ];
}

/**
 * The lessons of every built planted arena of `repos` (`lessonsOf`) as examples, oldest first: each
 * `lessonPrompt` and the read_file call on its bug's file. One over LORA.maxSeq, one holding anything
 * redact() would change, and the very same example twice are left out.
 */
function lessonExamples(repos: ReadonlySet<string>): LoraExample[] {
  const out: LoraExample[] = [];
  const seen = new Set<string>();
  let lessons: ReturnType<typeof lessonsOf>;
  try {
    lessons = lessonsOf();
  } catch (err) {
    // the lessons never stop the verified set from building
    console.error('palimpsest: the lessons could not be read; the LoRA data is built without them:', err);
    return out;
  }
  for (const l of lessons) {
    if (!repos.has(l.repo)) continue;
    const prompt = lessonPrompt(l.arena, l.input);
    if (!prompt) continue;
    const messages = [...prompt, readCall({ file: l.file })];
    const tokens = estimateTokens(messages);
    if (tokens > LORA.maxSeq || messages.some((m) => redact(m.content) !== m.content)) continue;
    const key = createHash('sha256').update(JSON.stringify(messages)).digest('hex');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ repo: l.repo, ref: `lesson:${l.arena}:${l.key}`, sha: '', at: l.at, kind: 'lesson', tokens, messages });
  }
  return out;
}

/**
 * The task paragraph of a test example's system turn and of a graduate's
 * test-only market job (Dec 5), in place of the arena's (ARENA_DESCRIBE,
 * which says the tests may not be changed); the rest of the turn is the
 * training one, word for word.
 */
export const TESTS_DESCRIBE =
  "A repository needs its tests extended. Your job is to add or extend tests as the change asks, with as small a change as you can. " +
  'You may change only the test files inside the scope, never the source. Answer with find-and-replace edits to those files: each find must be text that appears exactly once in its file, and is replaced whole. ' +
  'To create a new test file, give an empty find and the whole file as the replace. ' +
  "Your change is checked by running the repository's test suite.";
/** How a test example's, and a test-only job's, user turn ends (a source fix ends with TRAIN_ASK). */
export const TESTS_ASK = 'Add or extend the tests, inside the scope.';

/**
 * The prompt a test answer follows (Dec 5): `editPrompt` with TESTS_DESCRIBE
 * as the system turn's task paragraph, the test paths as the scope, no
 * tests' diff and TESTS_ASK. A test example is this with its answer after
 * it, and a graduate's test-only market job (grad-work.ts `marketPrompt`) is
 * asked with it, so the two cannot drift apart.
 */
export function testsPrompt(o: { repo: string; request: string; scope: readonly string[]; reads: Array<{ file: string; text: string }> }): ChatMessage[] {
  return editPrompt({ system: editSystem(o.repo, TESTS_DESCRIBE), repo: o.repo, request: o.request, scope: o.scope, ask: TESTS_ASK, reads: o.reads });
}

/** The most source, or test, files a change's answer may span; a sweep over more is too long, and none is read. */
const SPLIT_MAX_FILES = 40;
/** The most parts one change is split into (Dec 5); a change that needs more is too long. */
const SPLIT_MAX_PARTS = 6;

/** One file's share of an answer: what is shown before it (a file that was there, as it was) and its edits. */
interface Unit {
  file: string;
  read: { file: string; text: string } | null;
  edits: ArenaEdit[];
  /** The file's text after the change. */
  after: string;
}

/** One file of the change as a unit of an answer, or why it cannot be one (`not-unique`), or why it could not be read. */
async function unitOf(repo: Repo, c: VerifiedChange, f: RawEntry, text: (blob: string) => Promise<string | null>): Promise<Unit | { skip: 'not-unique' } | { error: string }> {
  // A file the change created is answered as the arena creates one: an empty find, its whole text the replace.
  if (f.status === 'A' && f.oldMode === '000000' && f.oldBlob === ZERO && f.newBlob !== ZERO) {
    // a name the arena never creates (a runner's shadow, a test by another convention) cannot be answered
    if (creationRefused(f.path)) return { skip: 'not-unique' };
    const after = await text(f.newBlob);
    if (after === null) return { error: `a file of ${c.ref} is not text or could not be read` };
    return { file: f.path, read: null, edits: [{ file: f.path, find: '', replace: after }], after };
  }
  if (f.status !== 'M' || f.oldBlob === ZERO || f.newBlob === ZERO) return { skip: 'not-unique' };
  const before = await text(f.oldBlob);
  const after = await text(f.newBlob);
  const patch = await blobDiff(repo, f.oldBlob, f.newBlob);
  if (before === null || after === null || patch === null) return { error: `a file of ${c.ref} is not text or could not be read` };
  const got = hunksToEdits(before, patch);
  if (!got) return { skip: 'not-unique' };
  let check = before;
  for (const e of got) check = check.replace(e.find, () => e.replace);
  if (check !== after) return { skip: 'not-unique' };
  return { file: f.path, read: { file: f.path, text: before }, edits: got.map((e) => ({ file: f.path, find: e.find, replace: e.replace })), after };
}

/** Every file's unit, in the diff's (path) order, or the first file's reason it cannot be one. */
async function unitsOf(repo: Repo, c: VerifiedChange, files: RawEntry[], text: (blob: string) => Promise<string | null>): Promise<Unit[] | { skip: 'not-unique' } | { error: string }> {
  const out: Unit[] = [];
  for (const f of files) {
    const u = await unitOf(repo, c, f, text);
    if ('skip' in u || 'error' in u) return u;
    out.push(u);
  }
  return out;
}

const answerTurn = (units: Unit[]): ChatMessage => ({ role: 'assistant', content: JSON.stringify({ action: 'answer', answer: { edits: units.flatMap((u) => u.edits) } }) });
const editCount = (units: Unit[]) => units.reduce((n, u) => n + u.edits.length, 0);
const fits = (messages: ChatMessage[], units: Unit[]) => editCount(units) <= MAX_EDITS && estimateTokens(messages) <= LORA.maxSeq;

/** A part's request (Dec 5): the change's own, and which of its files this part answers for. */
export function partRequest(request: string, files: string[]): string {
  return `${request}\n\nThis is one part of that change: its edits to ${files.join(', ')}.`;
}

/**
 * A change's units as examples (Dec 5): whole when nothing was left out
 * and it fits (LORA.maxSeq tokens, MAX_EDITS edits), else split into parts
 * in file order, each part as many files as still fit, its request naming
 * them (`partRequest`). A file too long even alone is left out. `make`
 * builds an example's messages; `part` says the request names the files.
 * Null when it would take more than SPLIT_MAX_PARTS parts.
 */
function pack(units: Unit[], complete: boolean, make: (units: Unit[], part: boolean) => ChatMessage[]): Array<{ messages: ChatMessage[]; files: string[] | null }> | null {
  if (!units.length) return [];
  if (complete) {
    const m = make(units, false);
    if (fits(m, units)) return [{ messages: m, files: null }];
  }
  const out: Array<{ messages: ChatMessage[]; files: string[] | null }> = [];
  let cur: Unit[] = [];
  let curM: ChatMessage[] = [];
  const close = () => {
    if (cur.length) out.push({ messages: curM, files: cur.map((u) => u.file) });
  };
  for (const u of units) {
    const next = [...cur, u];
    const m = make(next, true);
    if (fits(m, next)) {
      cur = next;
      curM = m;
      continue;
    }
    close();
    const alone = make([u], true);
    [cur, curM] = fits(alone, [u]) ? [[u], alone] : [[], []];
    if (out.length > SPLIT_MAX_PARTS) return null;
  }
  close();
  return out.length > SPLIT_MAX_PARTS ? null : out;
}

/** What one verified change gives: its examples, why it gave none, and how many of them are parts of a split. */
export interface ChangeExamples {
  examples: LoraExample[];
  /** Why the change gave no example; null when it gave one or more. */
  skip: LoraSkip | null;
  /** The examples that are parts of the change split, of either kind (0 when none is). */
  parts: number;
}

type Built = ChangeExamples | { error: string };

const none = (skip: LoraSkip): ChangeExamples => ({ examples: [], skip, parts: 0 });

/**
 * One verified change as examples (Dec 5): a `source` example (the change's
 * source edits, asked with its request and the tests' diff) and a `tests`
 * example (its test edits, asked as a graduate's test-only job is,
 * `testsPrompt`, the source it changed shown as it became), each whole when
 * it fits and else split into parts. Sealed, secret and unreadable changes
 * give none, and a secret anywhere in any example keeps all of them out.
 */
async function examplesOf(repo: Repo, c: VerifiedChange, sealed: Set<string>, system: string): Promise<Built> {
  if (!SHA.test(c.sha) || !SHA.test(c.parent)) return { error: `${c.ref} has no readable parent` };
  if (sealed.has(c.ref) || sealed.has(c.sha)) return none('sealed');
  const commits = await commitsOf(repo, c);
  if (!commits) return { error: `the commits of ${c.ref} could not be read` };
  if (commits.some((x) => sealed.has(x))) return none('sealed');
  // A change that touches a credentials file is never read.
  if (c.files.some(secretPath)) return none('secret');

  const raw = await rawDiff(repo, c.parent, c.sha);
  if (!raw) return { error: `the diff of ${c.ref} could not be read` };
  if (raw.some((f) => secretPath(f.path))) return none('secret');
  // Links and submodules on either side are skipped, never read.
  const files = raw.filter((f) => (f.oldMode === '000000' || REGULAR.has(f.oldMode)) && (f.newMode === '000000' || REGULAR.has(f.newMode)));
  const command = repo.checks?.test ?? '';
  const tests = files.filter((f) => protectedReason(f.path, command) === 'the tests may not be changed');
  const sources = files.filter((f) => isSourceFile(f.path) && !protectedReason(f.path, command));
  // The tests a test example may write: test code by name or folder, as a graduate's test-only scope names it (never its data).
  const testWork = tests.filter((f) => isTestCode(f.path));
  // A change with nothing to edit is never an example: it is skipped before any file is sized, since a data
  // refresh of thousands of files would otherwise cost two git reads per file and outlast the night.
  if (!sources.length && !testWork.length) return none('no-edit');
  const srcOk = sources.length > 0 && sources.length <= SPLIT_MAX_FILES;
  const testOk = testWork.length > 0 && testWork.length <= SPLIT_MAX_FILES;
  if (!srcOk && !testOk) return none('too-long');

  // Only the files an example shows are sized (Dec 5): a big lockfile beside the change is left out, not a reason.
  const big = new Set<string>();
  const sizes = new Map<string, number>();
  const shown = srcOk ? [...sources, ...tests] : testWork;
  for (const f of shown) {
    for (const blob of [f.oldBlob, f.newBlob]) {
      const n = await blobSize(repo, blob);
      if (n === null) return { error: `a file of ${c.ref} could not be read` };
      if (n > LORA.maxFileBytes) big.add(f.path);
      if (blob === f.newBlob) sizes.set(f.path, n);
    }
  }
  const texts = new Map<string, string | null>();
  const text = async (blob: string): Promise<string | null> => {
    if (!texts.has(blob)) texts.set(blob, await blobText(repo, blob));
    return texts.get(blob)!;
  };

  // The source example's units, or why there is none.
  let srcUnits: Unit[] = [];
  let srcSkip: LoraSkip | null = null;
  const srcFiles = sources.filter((f) => !big.has(f.path));
  if (!sources.length) srcSkip = 'no-edit';
  else if (sources.length > SPLIT_MAX_FILES) srcSkip = 'too-long';
  else if (!srcFiles.length) srcSkip = 'too-large';
  else {
    const got = await unitsOf(repo, c, srcFiles, text);
    if ('error' in got) return got;
    if ('skip' in got) srcSkip = got.skip;
    else srcUnits = got;
  }
  // The test example's units, or why there is none.
  let testUnits: Unit[] = [];
  let testSkip: LoraSkip | null = null;
  const testFiles = testWork.filter((f) => !big.has(f.path));
  if (!testWork.length) testSkip = 'no-edit';
  else if (testWork.length > SPLIT_MAX_FILES) testSkip = 'too-long';
  else if (!testFiles.length) testSkip = 'too-large';
  // a test the market's applier would refuse (hidden, never in any scope, or a name it never creates) cannot be answered
  else if (testFiles.some((f) => scopeRefusal(f.path, [f.path]))) testSkip = 'not-unique';
  else {
    const got = await unitsOf(repo, c, testFiles, text);
    if ('error' in got) return got;
    if ('skip' in got) testSkip = got.skip;
    else testUnits = got;
  }
  if (!srcUnits.length && !testUnits.length) return none(srcSkip !== 'no-edit' && srcSkip ? srcSkip : (testSkip ?? 'no-edit'));

  const request = await requestOf(repo, c);
  const examples: Array<{ kind: LoraKind; messages: ChatMessage[]; files: string[] | null }> = [];
  /** The exploring example drawn from the whole source example (Dec 8), or null. */
  let explore: ChatMessage[] | null = null;

  if (srcUnits.length) {
    let testsDiff: string | undefined;
    const shownTests = tests.filter((f) => !big.has(f.path));
    if (shownTests.length) {
      let diff = '';
      for (const f of shownTests) {
        const a = f.oldBlob === ZERO ? null : f.oldBlob;
        const b = f.newBlob === ZERO ? null : f.newBlob;
        const before = a ? await text(a) : '';
        const after = b ? await text(b) : '';
        if (before === null || after === null) return { error: `a test file of ${c.ref} is not text or could not be read` };
        diff += testDiff(f.path, before, after, a && b ? await blobDiff(repo, a, b) : null);
      }
      testsDiff = diff;
    }
    // A part is asked as a market source fix is: its request and its files, without the tests' diff.
    const make = (us: Unit[], part: boolean): ChatMessage[] => [
      ...editPrompt({
        system,
        repo: repo.fullName,
        request: part ? partRequest(request, us.map((u) => u.file)) : request,
        ...(!part && testsDiff !== undefined ? { tests: testsDiff } : {}),
        reads: us.flatMap((u) => (u.read ? [u.read] : [])),
        race: true,
      }),
      answerTurn(us),
    ];
    const packed = pack(srcUnits, srcFiles.length === sources.length, make);
    // Dec 8: a whole source example also teaches the first step of finding its file (a part names its files)
    const first = srcUnits.find((u) => u.read)?.read;
    if (packed?.length === 1 && packed[0].files === null && first) {
      const tree = await treeAt(repo, c.parent);
      if (tree?.files.has(first.file)) {
        const messages = [...editPrompt({ system, repo: repo.fullName, request, ...(testsDiff !== undefined ? { tests: testsDiff } : {}), layout: tree.layout, reads: [], race: true }), readCall({ file: first.file })];
        // never at the cost of the change: one that does not fit, or holds anything redact() would touch, is left out alone
        if (estimateTokens(messages) <= LORA.maxSeq && messages.every((m) => redact(m.content) === m.content)) explore = messages;
      }
    }
    for (const p of packed ?? []) examples.push({ kind: 'source', ...p });
  }

  if (testUnits.length) {
    // The source the change made, shown first as a market job shows the files it names; only while the whole fits.
    const srcBytes = srcUnits.reduce((n, u) => n + (sizes.get(u.file) ?? 0), 0);
    const context = srcBytes / BYTES_PER_TOKEN <= LORA.maxSeq ? srcUnits.map((u) => ({ file: u.file, text: u.after })) : [];
    const make = (ctx: boolean) => (us: Unit[], part: boolean): ChatMessage[] => [
      ...testsPrompt({
        repo: repo.fullName,
        request: part ? partRequest(request, us.map((u) => u.file)) : request,
        scope: us.map((u) => u.file),
        reads: [...(ctx ? context : []), ...us.flatMap((u) => (u.read ? [u.read] : []))],
      }),
      answerTurn(us),
    ];
    const complete = testFiles.length === testWork.length;
    const whole = complete && context.length ? make(true)(testUnits, false) : null;
    const packed = whole && fits(whole, testUnits) ? [{ messages: whole, files: null }] : pack(testUnits, complete, make(false));
    for (const p of packed ?? []) examples.push({ kind: 'tests', ...p });
  }

  if (!examples.length) {
    // Nothing fit: the source's reason when it had source to edit, else the tests'.
    const tooBig = (all: number, kept: number) => (kept < all ? 'too-large' : 'too-long');
    if (srcUnits.length) return none(tooBig(sources.length, srcFiles.length));
    return none(srcSkip && srcSkip !== 'no-edit' ? srcSkip : tooBig(testWork.length, testFiles.length));
  }
  // Anything redact() would touch keeps every example of the change out; redacting it would break the edits.
  if (examples.some((e) => e.messages.some((m) => redact(m.content) !== m.content))) return none('secret');
  // the exploring example just before the source example it is drawn from, so the two stay side by side
  if (explore) examples.unshift({ kind: 'explore', messages: explore, files: null });
  return {
    examples: examples.map((e) => ({
      repo: repo.fullName,
      ref: c.ref,
      sha: c.sha,
      at: c.at,
      kind: e.kind,
      ...(e.files ? { part: e.files } : {}),
      tokens: estimateTokens(e.messages),
      messages: e.messages,
    })),
    skip: null,
    parts: examples.filter((e) => e.files).length,
  };
}

/** One verified change's examples, or why it gives none (a dry count of what a build would find, read only). */
export function loraExamplesOf(repo: Repo, c: VerifiedChange, sealed: Set<string> = racedRefs()): Promise<Built> {
  return examplesOf(repo, c, sealed, editSystem(repo.fullName));
}

/** A test file's diff with its own name in the headers (blob diffs name the blobs). */
function testDiff(path: string, before: string, after: string, blobPatch: string | null): string {
  const head = `--- ${before ? `a/${path}` : '/dev/null'}\n+++ ${after ? `b/${path}` : '/dev/null'}\n`;
  if (blobPatch !== null) {
    const at = blobPatch.indexOf('\n@@');
    return head + (at >= 0 ? blobPatch.slice(at + 1) : '');
  }
  const lines = linesOf(before || after);
  const sign = before ? '-' : '+';
  const body = lines.map((l) => `${sign}${l.replace(/\n$/, '')}\n`).join('');
  return `${head}@@ ${before ? `-1,${lines.length} +0,0` : `-0,0 +1,${lines.length}`} @@\n${body}`;
}

// ---------------------------------------------------------------- the dataset

/** Where the dataset is written: `paths().school/lora/data`. */
export function loraDataDir(): string {
  return join(paths().school, 'lora', 'data');
}

/** What the last dataset build found: the examples the trainer would use, and every verified change it looked at. */
export interface LoraUsable {
  /** The examples that would train: the number `trainLora` checks against `LORA.min`. */
  usable: number;
  /** Every verified change the build looked at: the ones that gave examples and the ones set aside. */
  verified: number;
  /** The changes set aside (that gave no example), by why. */
  skipped: Record<LoraSkip, number>;
  /** The examples by kind (Dec 5; absent from a build before it). */
  kinds?: Record<LoraKind, number>;
  /** The changes split into parts and the examples those parts are (Dec 5; absent before it). */
  split?: { changes: number; parts: number };
  /** Examples dropped as copies of an earlier one (Dec 5; absent before it). */
  duplicates?: number;
  /** Where the examples came from (Stage 6; absent before it). */
  sources?: DataMix;
  /** When the build was read. */
  at: string;
}

function usablePath(): string {
  return join(paths().school, 'lora', 'usable.json');
}

/** Stores what a build found, so the school's screen reads the same count the trainer checked. */
export function recordUsable(data: LoraData, now: number, tooLong = 0): LoraUsable {
  const rec: LoraUsable = {
    // examples a base's own tokenizer found over its maxSeq (Dec 7) are left out, counted with the changes too long;
    // exploring examples (Dec 8) and lessons (Dec 10) are never usable examples on their own, and `tooLong` counts answers alone
    usable: data.examples.length - (data.kinds.explore ?? 0) - (data.kinds.lesson ?? 0) - tooLong,
    verified: data.verified,
    skipped: { ...data.skipped, 'too-long': data.skipped['too-long'] + tooLong },
    kinds: { ...data.kinds },
    split: { ...data.split },
    duplicates: data.duplicates,
    ...(data.mix ? { sources: structuredClone(data.mix) } : {}),
    at: new Date(now).toISOString(),
  };
  mkdirSync(join(paths().school, 'lora'), { recursive: true });
  writeAtomic(usablePath(), JSON.stringify(rec));
  return rec;
}

/** The last stored build count, or null before any build (or when the file is unreadable). */
export function readUsable(): LoraUsable | null {
  try {
    const j = JSON.parse(readFileSync(usablePath(), 'utf8')) as LoraUsable;
    if (!Number.isInteger(j.usable) || !Number.isInteger(j.verified) || typeof j.at !== 'string' || !j.skipped) return null;
    return j;
  } catch {
    return null;
  }
}

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/**
 * Builds the LoRA dataset from every connected repo's verified changes
 * (ruling 23): each change's examples in the arena's chat shape
 * (`examplesOf`: its source edits, its test edits, whole or in parts),
 * never one from a sealed set, an example whose edits an earlier one
 * already answers with dropped as a copy, and writes `train.jsonl` and `valid.jsonl` (the newest
 * 10%) under `paths().school/lora/data`. With `check`, history may run its
 * gated test checks first. A repo whose history cannot be read is named in
 * `failed` and adds nothing.
 */
export async function buildLoraData(now: number, o: { check?: boolean; signal?: AbortSignal; base?: string; seed?: number; passes?: PassScan } = {}): Promise<LoraData> {
  const skipped: Record<LoraSkip, number> = { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0 };
  const split = { changes: 0, parts: 0 };
  let verified = 0;
  const failed: Record<string, string> = {};
  let examples: LoraExample[] = [];
  /** The connected repos the build read: their arenas' lessons (Dec 10) are drawn too. */
  const connected = new Set<string>();
  // no race or sealed task's change is in any adapter's data (Dec 5): a voyage's overlap check keeps to the sealed split
  const sealed = racedRefs();
  // One clock for the whole build (Dec 3): every repo's checks read the gate at the time it is, and share one
  // CHECK_BUDGET_MS. A clock begun again per repo let a hung suite's checks hold the LoRA behind them all night.
  const began = Date.now();
  const clock = (): number => now + (Date.now() - began);
  // A repo whose suite never finishes (its last checks all killed at the cap) is read without new checks (Dec 3).
  const hung: string[] = [];
  for (const repo of listRepos()) {
    if (!repo.connected) continue;
    connected.add(repo.fullName);
    let check = o.check === true;
    if (check && checksNeverFinish(repo.fullName, now)) {
      check = false;
      hung.push(repo.fullName);
    }
    let changes: VerifiedChange[];
    try {
      changes = await verifiedChanges(repo, now, { check, signal: o.signal, clock });
    } catch (err) {
      failed[repo.fullName] = (err as Error).message ?? String(err);
      continue;
    }
    const system = editSystem(repo.fullName);
    for (const c of changes) {
      if (o.signal?.aborted) break;
      verified++;
      const got = await examplesOf(repo, c, sealed, system);
      if ('error' in got) {
        failed[repo.fullName] = got.error;
        continue;
      }
      examples.push(...got.examples);
      if (got.skip) skipped[got.skip]++;
      if (got.parts) {
        split.changes++;
        split.parts += got.parts;
      }
    }
  }
  if (hung.length) console.error(`palimpsest: the LoRA data build did not check ${hung.join(', ')}: checks never finish here (tried again after a week)`);
  // Oldest first; a change's own examples keep their order (source, then tests, each in file order): the sort is stable.
  examples.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.sha.localeCompare(b.sha) || a.repo.localeCompare(b.repo));
  // The same edits twice (a fork's copy of a commit, a cherry-pick) train once: the first in this order is kept.
  const answers = new Set<string>();
  const keyOf = (e: LoraExample) => createHash('sha256').update(e.messages[e.messages.length - 1].content).digest('hex');
  const answering = (e: LoraExample) => e.kind !== 'explore';
  const found = examples.filter(answering).length;
  examples = examples.filter((e, i, all) => {
    if (e.kind === 'explore') {
      // An exploring example stands or falls with the source example just after it (Dec 8): its learned
      // turn, a read_file call, is no copy's mark, so a fork's copy of the change is known by that answer.
      const next = all[i + 1];
      return !!next && next.kind === 'source' && next.repo === e.repo && next.ref === e.ref && !answers.has(keyOf(next));
    }
    const key = keyOf(e);
    if (answers.has(key)) return false;
    answers.add(key);
    return true;
  });
  const nAnswers = examples.filter(answering).length;
  const duplicates = found - nAnswers;
  const kinds: Record<LoraKind, number> = { source: 0, tests: 0, explore: 0, lesson: 0 };
  for (const e of examples) kinds[e.kind]++;

  // The newest 10% of the answers are held for validation, as before exploring examples (Dec 8), and each
  // exploring example goes to the file its source example goes to.
  const nValid = nAnswers ? Math.max(1, Math.round(nAnswers * VALID_SHARE)) : 0;
  let cut = examples.length;
  for (let seen = 0; cut > 0 && seen < nValid; ) if (answering(examples[--cut])) seen++;
  if (cut > 0 && examples[cut - 1].kind === 'explore') cut--;
  const train = examples.slice(0, cut);
  const valid = examples.slice(cut);
  // Lessons (Dec 10) train after the verified training lines and are never held for validation: valid.jsonl
  // stays the newest answers, so a set with lessons and one without are judged on the same held-out examples.
  const lessons = lessonExamples(connected);
  kinds.lesson = lessons.length;

  // Stage 6: local passes (B, C) drawn beside the verified set, after its training lines; valid.jsonl stays the
  // newest verified changes, so a set with passes and one without are judged on the same held-out examples.
  // No pass at all leaves both files exactly as they were.
  let scan: PassScan;
  try {
    scan = o.passes ?? localPasses();
  } catch (err) {
    // the passes never stop the verified set from building
    console.error('palimpsest: the local passes could not be read; the LoRA data is verified changes alone:', err);
    scan = { passes: [], left: { 'not-adapter': 0, 'unknown-teacher': 0, 'not-breeding': 0, raced: 0, shape: 0, 'no-answer': 0, 'not-kept': 0, secret: 0, 'too-long': 0 } };
  }
  const fresh = scan.passes.filter((p) => {
    const key = answerKey(p.messages);
    if (answers.has(key)) return false;
    answers.add(key);
    return true;
  });
  const student = o.base ?? 'a';
  // the passes' share is of the verified answers: exploring examples are never counted as verified changes
  const drew = mixPasses({ student, verified: nAnswers, passes: fresh, seed: o.seed ?? 0 });
  const kept = drew.kept;
  const mix: DataMix = { ...drew.mix, ...(kinds.explore ? { explore: kinds.explore } : {}), ...(kinds.lesson ? { lesson: kinds.lesson } : {}) };
  const drawn: LoraExample[] = kept.map((p) => ({
    repo: p.repo,
    ref: p.key,
    sha: '',
    at: p.at,
    kind: p.messages[0]?.content.startsWith(TESTS_DESCRIBE) ? 'tests' : 'source',
    tokens: p.tokens,
    messages: p.messages,
    from: p.teacher.base === student ? 'self' : 'cross',
  }));
  for (const e of drawn) kinds[e.kind]++;

  const dir = loraDataDir();
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'train.jsonl');
  const validPath = join(dir, 'valid.jsonl');
  const line = (e: LoraExample) => JSON.stringify({ messages: e.messages });
  const jsonl = (list: LoraExample[]) => list.map((e) => `${line(e)}\n`).join('');
  writeAtomic(path, jsonl([...train, ...lessons, ...drawn]));
  writeAtomic(validPath, jsonl(valid));
  const lines: Record<string, PassLine> = {};
  kept.forEach((p, i) => {
    lines[lineKey(line(drawn[i]))] = { from: drawn[i].from!, base: p.teacher.base, lora: p.teacher.lora, task: p.task };
  });
  const manifest: MixManifest = { mix, lines };
  try {
    writeAtomic(builtManifestPath(), JSON.stringify(manifest));
  } catch (err) {
    // never fails the build: a set with no manifest reads as all verified
    console.error('palimpsest: the LoRA data mix could not be written:', err);
  }
  return { examples: [...train, ...lessons, ...drawn, ...valid], skipped, verified, kinds, split, duplicates, mix, passesLeft: { ...scan.left }, path, validPath, failed };
}

// ---------------------------------------------------------------- training (ruling 24)

/** Where the base model is downloaded to, and read from: `paths().school/lora/base`. */
export function loraBaseDir(): string {
  return join(paths().school, 'lora', 'base');
}

/** One LoRA's own folder: its adapter checkpoints and the copy of the data it trains on. */
function adapterDir(id: string): string {
  return join(paths().school, 'lora', 'adapters', id);
}

/** Where each LoRA's record is kept: under the school's ctl, which the trainer profile denies the trainer writing. */
function runsDir(): string {
  return join(paths().school, 'ctl', 'lora');
}

/** The checkpoint mlx-lm rewrites at each save and at the end, and that a resume loads. */
const ADAPTER_FILE = 'adapters.safetensors';

/** Bytes per element of each safetensors dtype. */
const DTYPE_BYTES: Record<string, number> = { BOOL: 1, U8: 1, I8: 1, F8_E4M3: 1, F8_E5M2: 1, I16: 2, U16: 2, F16: 2, BF16: 2, I32: 4, U32: 4, F32: 4, I64: 8, U64: 8, F64: 8 };
/** A header bigger than this is not one mlx-lm wrote. */
const MAX_HEADER = 100 * 1024 * 1024;

/**
 * Whether `path` is a whole safetensors file: an 8-byte little-endian
 * header length, a JSON header whose every tensor's size (dtype times
 * shape) is its byte range, the ranges packed from 0 with no gap or
 * overlap, and the file exactly as long as header and data. A write cut
 * short (mlx-lm writes the checkpoint in place) fails it.
 */
export function adapterIntact(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return false;
  }
  try {
    const size = fstatSync(fd).size;
    if (size < 8) return false;
    const lenBuf = Buffer.alloc(8);
    if (readSync(fd, lenBuf, 0, 8, 0) !== 8) return false;
    const n = lenBuf.readBigUInt64LE(0);
    if (n === 0n || n > BigInt(MAX_HEADER) || 8n + n > BigInt(size)) return false;
    const head = Buffer.alloc(Number(n));
    if (readSync(fd, head, 0, head.length, 8) !== head.length) return false;
    let header: unknown;
    try {
      header = JSON.parse(head.toString('utf8'));
    } catch {
      return false;
    }
    if (!header || typeof header !== 'object' || Array.isArray(header)) return false;
    const ranges: Array<[number, number]> = [];
    for (const [name, t] of Object.entries(header as Record<string, unknown>)) {
      if (name === '__metadata__') continue;
      const d = t as { dtype?: unknown; shape?: unknown; data_offsets?: unknown };
      const bytes = typeof d?.dtype === 'string' ? DTYPE_BYTES[d.dtype] : undefined;
      if (!bytes || !Array.isArray(d.shape) || !Array.isArray(d.data_offsets) || d.data_offsets.length !== 2) return false;
      if (!d.shape.every((x) => Number.isSafeInteger(x) && x >= 0)) return false;
      const [a, b] = d.data_offsets as unknown[];
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || (a as number) < 0 || (b as number) < (a as number)) return false;
      const want = (d.shape as number[]).reduce((p, x) => p * x, 1) * bytes;
      if ((b as number) - (a as number) !== want) return false;
      ranges.push([a as number, b as number]);
    }
    ranges.sort((x, y) => x[0] - y[0]);
    let end = 0;
    for (const [a, b] of ranges) {
      if (a !== end) return false;
      end = b;
    }
    return 8 + Number(n) + end === size;
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether every F32, F16 and BF16 weight of an intact adapter is a finite
 * number. A train that diverged (lora-66f6304a went NaN between steps 50 and
 * 150) saves weights that make the model write "!!!!" to its token cap: such
 * an adapter is never raced, since every call would run to its cap and no
 * sealed task could be scored. False when the file is not intact.
 */
export function adapterFinite(path: string): boolean {
  if (!adapterIntact(path)) return false;
  const buf = readFileSync(path);
  const n = Number(buf.readBigUInt64LE(0));
  const header = JSON.parse(buf.subarray(8, 8 + n).toString('utf8')) as Record<string, { dtype?: string; data_offsets?: [number, number] }>;
  const base = 8 + n;
  for (const [name, t] of Object.entries(header)) {
    if (name === '__metadata__' || !t.data_offsets) continue;
    const [a, b] = t.data_offsets;
    if (t.dtype === 'F32') {
      for (let i = base + a; i < base + b; i += 4) if ((buf.readUInt32LE(i) & 0x7f800000) === 0x7f800000) return false;
    } else if (t.dtype === 'BF16') {
      for (let i = base + a; i < base + b; i += 2) if ((buf.readUInt16LE(i) & 0x7f80) === 0x7f80) return false;
    } else if (t.dtype === 'F16') {
      for (let i = base + a; i < base + b; i += 2) if ((buf.readUInt16LE(i) & 0x7c00) === 0x7c00) return false;
    }
  }
  return true;
}

/** The engine's copy of a LoRA's last whole checkpoint, under ctl where the trainer cannot write. */
function goodCopy(id: string): string {
  return join(runsDir(), `${id}.good.safetensors`);
}

/** The engine's copy of a LoRA's checkpoint with the lowest validation loss (Dec 3), beside its good copy. */
function bestCopy(id: string): string {
  return join(runsDir(), `${id}.best.safetensors`);
}

/** Where a trained LoRA's last checkpoint is kept once the best one is put in `adapters.safetensors` to be served. */
const LAST_FILE = 'adapters.last.safetensors';

/** Copies `from` to `to` through a temporary file, so `to` is never half written; false when the copy is not whole. */
function copyWhole(from: string, to: string): boolean {
  const tmp = `${to}.tmp`;
  copyFileSync(from, tmp);
  if (!adapterIntact(tmp)) return false;
  renameSync(tmp, to);
  return true;
}
const LORA_ID = /^lora-[0-9a-f]{8}$/;

/**
 * One LoRA, from its first train to its last: what is on disk, every pause
 * and every resume. Written by the engine alone, so a crash of the engine
 * or the trainer leaves the last saved step known.
 */
export interface LoraRun {
  id: string;
  /** The base model's repo, as it was when this LoRA started. */
  base: string;
  /** Which of the school's bases (shared/bases.ts) it trains on (Stage 3); absent on a record from before, which is base A. */
  baseId?: string;
  /** `trained` only once every step is saved and the trainer answered ok: only then may it be evaluated. */
  status: 'training' | 'paused' | 'trained' | 'failed';
  reason: string | null;
  /** The steps a whole run takes: min(`LORA.iters`, `LORA.epochs` x `trainExamples`) since Dec 3, fixed when the run starts. */
  iters: number;
  /** The examples in its train.jsonl (Dec 3); absent on a record from before. */
  trainExamples?: number;
  /**
   * Every checkpoint saved, oldest first, with the validation loss read on
   * its weights (Dec 3): null when none was read (the save a pause forces,
   * or a trainer from before). A step saved again after a torn resume is
   * listed once, as it was last saved.
   */
  checkpoints?: Array<{ step: number; valLoss: number | string | null }>;
  /** The whole, finite checkpoint with the lowest finite validation loss so far, kept as the engine's copy (`bestCopy`); null before one. */
  best?: { step: number; valLoss: number } | null;
  /**
   * What `adapters.safetensors` holds once the LoRA is trained, which is what
   * is served and raced: the best checkpoint, or the last (`chosen: 'last'`)
   * when no validation loss was read. A last checkpoint that is not the best
   * is kept beside it as `adapters.last.safetensors`.
   */
  adapter?: { step: number; valLoss: number | null; chosen: 'best' | 'last' } | null;
  /** Each train's speed and peak memory as mlx-lm reported them (the spec's 1.8), one entry a train that reported any. */
  perf?: Array<{ train: string; tokensPerSecond: number | null; trainedTokens: number | null; peakMemoryGB: number | null }>;
  /** The last step written to `adapters.safetensors`, from the trainer's `{"saved": step}` lines. */
  saved: number;
  examples: number;
  createdAt: string;
  endedAt: string | null;
  /** The trains (trainer.ts) this LoRA ran in, in order. */
  trains: string[];
  /** Every resume: weights only, so the optimiser state and the batch order restarted. */
  resumes: Array<{ at: string; from: number; iters: number; optimizerReset: true }>;
  pauses: Array<{ at: string; train: string; reason: string | null; done: number; saved: number; lost: number }>;
  /** The step of the engine's copy of the last whole checkpoint (`goodCopy`), or 0 when there is none. */
  good: number;
  /** Each resume that found `adapters.safetensors` torn and went back to the last whole copy, with the steps that cost. */
  torn: Array<{ at: string; saved: number; from: number; lost: number }>;
  /** True once any resume happened: the result is not the same as an uninterrupted run, and the card says so. */
  optimizerReset: boolean;
  /**
   * The sealed splits its data was built without (ruling 25): each arena whose
   * sealed tasks were in `sealedRefs()` when the data was built, with its
   * sealed hash then. Only these arenas, unchanged, may score it (Task 27).
   */
  sealedArenas?: Record<string, string>;
  /** Every sealed race it was scored in against its base, oldest first (Task 27). */
  evaluations?: LoraEvaluation[];
  /** Why the tick no longer races it on its own (two races stopped before they finished), until he asks; null otherwise. */
  evaluationHeld?: string | null;
  /** When he last asked for it to be raced again: only stops after this count towards the hold. */
  evaluationAskedAt?: string | null;
  /** The sha256 of the train and valid files it was built on (Dec 2): failed runs on the same data are capped. */
  dataHash?: string;
  /** The shape of its data's edits (Dec 21, `LORA_DATA_FORMAT`); absent on a run built before it, shape 1. */
  dataFormat?: number;
  /** The last finite training loss the trainer reported, and its step (Dec 3). */
  lastLoss?: { step: number; loss: number } | null;
  /**
   * Set when the train diverged (Dec 3): the step the loss stopped being a
   * finite number (or the checkpoint that was not finite, `loss` null) and
   * `good`, the step of the last finite checkpoint, kept as the engine's
   * good copy (0 when there is none). Such a LoRA is failed, never raced.
   */
  diverged?: { step: number; loss: string | null; good: number; bound?: number } | null;
  /**
   * A bred child (Stage 5, breeding.ts): the genome it holds, how it was made and from which
   * parents' LoRA runs. A bred run is never the first line's: the rotation, the first line's
   * `trainLora(now)` and `trainedAdapter()` without an id leave it alone.
   */
  bred?: BredRun;
  /**
   * Where its training examples came from (Stage 6): verified changes, its own family's passes and
   * other families' (`distil.ts`), counted on its own copy of the data; a cross's is its parents'
   * summed. Absent on a run from before, whose data was all verified changes.
   */
  mix?: DataMix;
  /**
   * The lessons its data holds (Dec 12), as `lesson:<arena>:<key>`: those the build drew that the fit to the
   * base's length and tokenizer kept. A first-line LoRA whose base has `LESSONS_REBUILD_MIN` kept lessons it
   * has not seen is built again (`lessonRebuildDue`). Absent on a run from before.
   */
  lessonsSeen?: string[];
  /**
   * The lessons its build drew (Dec 12), kept or not: one the base's fit always drops is never counted unseen
   * again, so it cannot bring the base's data to be built night after night for a lesson it will never keep.
   */
  lessonsDrawn?: string[];
}

/** How a bred child's LoRA run was made (Stage 5). */
export interface BredRun {
  genome: string;
  how: 'mutate' | 'cross';
  /** The parents' LoRA runs, the first the one it is screened and raced against. */
  parents: string[];
  /** A mutant's genes, as it trains. */
  lr?: number;
  layers?: number;
  rank?: number;
  epochs?: number;
  testsShare?: number | null;
  /** The parent run whose adapter it started from, or null. */
  warmFrom?: string | null;
  seed?: number;
  /** A cross's method, weights and density, and what the trainer answered. */
  merge?: { method: 'linear' | 'ties' | 'dare'; weights: number[]; density: number | null; rank: number | null; sha256: string | null; seconds: number | null };
}

/** The spec a bred mutant trains from (breeding.ts): its genome, its parent's run and its genes. */
export interface ChildTrain {
  genome: string;
  parentLora: string;
  lr: number;
  layers: number;
  rank: number;
  epochs: number;
  testsShare: number | null;
  /** Warm start from the parent's adapter (only when rank and layers are the parent's). */
  warm: boolean;
  seed: number;
}

/**
 * The highest best validation loss a finished LoRA may have and still count as trained (Dec 8).
 * Every healthy LoRA so far, on every base, has had a best between 0.49 and 0.67, and its first
 * checkpoint at step 50 was already under 0.67: an instruct coder model reads its own repo's code
 * at well under 1.5 nats a token before any training. A best over 3.0 (a perplexity over 20) is
 * worse than the untrained base by a wide margin, so the train broke the model rather than taught
 * it: lora-10b91996, a mutant of A at lr 3e-5, started at 7.89 and ended with a best of 6.77 against
 * its parent's 0.667, and was recorded trained. The guard before caught only a loss that was NaN.
 */
export const VAL_LOSS_CEILING = 3.0;

/**
 * The bound a LoRA's best validation loss is held to: VAL_LOSS_CEILING, or for a bred child whose
 * first parent has a best, twice that parent's best when lower. The child trains on its parent's own
 * data and validation split (often warm from its adapter), so the two losses are read on the same
 * examples, and a child at over twice its parent's loss did not learn what its parent did.
 */
function valLossBound(run: LoraRun): { bound: number; parent: number | null } {
  const parentId = run.bred?.parents[0];
  const parent = parentId ? (loraRuns().find((r) => r.id === parentId)?.best?.valLoss ?? null) : null;
  if (typeof parent === 'number' && Number.isFinite(parent) && parent > 0 && 2 * parent < VAL_LOSS_CEILING) return { bound: 2 * parent, parent };
  return { bound: VAL_LOSS_CEILING, parent: null };
}

/**
 * Why a LoRA recorded trained is not one (Dec 8): its best validation loss is over `valLossBound`, or
 * null. A train that ends so is failed as diverged; one recorded trained before that guard (lora-10b91996)
 * keeps its record as it is, and this is read wherever an adapter is offered, screened or raced instead.
 */
export function overBound(run: LoraRun): string | null {
  const best = run.best;
  if (!best || typeof best.valLoss !== 'number' || !Number.isFinite(best.valLoss)) return null;
  const { bound, parent } = valLossBound(run);
  if (best.valLoss <= bound) return null;
  return `its best validation loss was ${best.valLoss.toFixed(2)} at step ${best.step}, over the bound of ${bound.toFixed(2)}${parent !== null ? ` (twice its parent's best, ${parent.toFixed(2)})` : ''}; the train made the model worse, not better`;
}

/** A loss as school.py writes it: a number, or "nan", "inf" or "-inf" (JSON has no NaN). */
function lossOf(x: unknown): { finite: true; loss: number } | { finite: false; loss: string } | null {
  if (typeof x === 'number') return Number.isFinite(x) ? { finite: true, loss: x } : { finite: false, loss: String(x) };
  if (typeof x === 'string' && /^-?(nan|inf(inity)?)$/i.test(x.trim())) return { finite: false, loss: x.trim().toLowerCase() };
  return null;
}

function writeRun(run: LoraRun): void {
  mkdirSync(runsDir(), { recursive: true });
  writeAtomic(join(runsDir(), `${run.id}.json`), JSON.stringify(run, null, 2) + '\n');
}

/** Every LoRA recorded, oldest first. */
export function loraRuns(): LoraRun[] {
  let names: string[];
  try {
    names = readdirSync(runsDir());
  } catch {
    return [];
  }
  const out: LoraRun[] = [];
  for (const n of names) {
    if (!n.endsWith('.json') || !LORA_ID.test(n.slice(0, -5))) continue;
    try {
      const r = JSON.parse(readFileSync(join(runsDir(), n), 'utf8')) as LoraRun;
      if (r && r.id === n.slice(0, -5)) out.push(r);
    } catch {
      // a record that cannot be read is left out, never guessed at
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * The newest fully trained adapter, or null; with `id`, that LoRA alone, and
 * only when it is trained. A paused, training or failed LoRA is never
 * offered, whatever its `adapters.safetensors` holds: a half-trained adapter
 * is never evaluated (Review Focus 1) nor served (ruling 26).
 *
 * By its id, an adapter of any base is offered (Dec 7): the graduates'
 * server and the sealed race serve each adapter over its own base
 * (`base`). Without an id, the newest of base `base`'s first line (A's
 * unless named; Stage 5): a bred child is offered only by its own id, once
 * breeding.ts screened it.
 */
export function trainedAdapter(id?: string, base: BaseId = 'a'): { id: string; path: string; file: string; base: BaseId } | null {
  // a run recorded trained before the Dec 8 guard with its best validation loss over the bound is never offered (`overBound`)
  const run = loraRuns().filter((r) => r.status === 'trained' && (id === undefined ? onBase(r, base) && !r.bred : r.id === id) && !overBound(r)).at(-1);
  if (!run) return null;
  const path = adapterDir(run.id);
  const file = join(path, ADAPTER_FILE);
  return adapterIntact(file) ? { id: run.id, path, file, base: baseIdOf(run) } : null;
}

/** The base a run trains on, as shared/bases.ts names it: A for a record from before Stage 3, or one naming no known base. */
export function baseIdOf(run: Pick<LoraRun, 'baseId'>): BaseId {
  return baseSpec(run.baseId ?? 'a')?.id ?? 'a';
}

/** Where base `id`'s weights live: A where it always lived (`loraBaseDir()`), the others in `school/lora/bases/<id>` (bases.ts `baseDir`). */
export function baseFolder(id: BaseId): string {
  return id === 'a' ? loraBaseDir() : join(paths().school, 'lora', 'bases', id);
}

/** Whether base `id` may be served: A as `baseReady()`; another when its config and its manifest are there (bases.ts `baseOnDisk`). */
export function baseReadyOf(id: BaseId): boolean {
  if (id === 'a') return baseReady();
  const dir = baseFolder(id);
  if (!existsSync(join(dir, 'config.json'))) return false;
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { id?: unknown; repo?: unknown };
    return !!m && m.id === id && typeof m.repo === 'string';
  } catch {
    return false;
  }
}

/** Whether `run` trains on base `id`: a record from before Stage 3 has no baseId and is base A's. */
export function onBase(run: Pick<LoraRun, 'baseId'>, id: string): boolean {
  return (run.baseId ?? 'a') === id;
}

/** The base is ready when the setting says so and its files are there. */
export function baseReady(): boolean {
  return getSettings().school.baseModelReady === true && existsSync(join(loraBaseDir(), 'config.json'));
}

/** Ruling 24's argv for `mlx_lm.lora`, as `lora_train` passes it on: the full run, or the remaining steps from the checkpoint. */
export function loraArgs(o: { dir: string; iters: number; resume: boolean; model?: string; maxSeq?: number; lr?: number; layers?: number; warm?: string | null; seed?: number }): string[] {
  const args = [
    '--model', o.model ?? loraBaseDir(),
    '--train',
    '--data', join(o.dir, 'data'),
    '--fine-tune-type', 'lora',
    '--num-layers', String(o.layers ?? LORA.layers),
    '--batch-size', String(LORA.batch),
    '--iters', String(o.iters),
    '--learning-rate', (o.lr ?? LORA.lr).toExponential(),
    '--max-seq-length', String(o.maxSeq ?? LORA.maxSeq),
    '--mask-prompt',
    '--grad-checkpoint',
    '--save-every', String(LORA.saveEvery),
    // school.py reads the validation loss on the weights each save writes, on at most LORA.valBatches batches (Dec 3)
    '--steps-per-eval', String(LORA.saveEvery),
    '--val-batches', String(LORA.valBatches),
    // the loss of every step: school.py stops on the first that is not finite (Dec 3)
    '--steps-per-report', '1',
    '--adapter-path', o.dir,
  ];
  if (o.resume) args.push('--resume-adapter-file', join(o.dir, ADAPTER_FILE));
  // a bred mutant's first train starts from its parent's adapter (Stage 5, warm start); a resume loads its own
  else if (o.warm) args.push('--resume-adapter-file', o.warm);
  if (o.seed !== undefined) args.push('--seed', String(o.seed));
  return args;
}

/**
 * Puts a just-trained LoRA's best checkpoint (Dec 3) in `adapters.safetensors`,
 * which is what `trainedAdapter` offers to be served and raced, and keeps the
 * last checkpoint beside it as `adapters.last.safetensors`. With no best (no
 * validation loss was read) or a best copy that is not whole and finite, the
 * last stays, labelled `chosen: 'last'`. Either way `run.adapter` says which step it is.
 */
function serveBest(run: LoraRun, dir: string): void {
  const file = join(dir, ADAPTER_FILE);
  const valAt = (step: number): number | null => {
    const v = (run.checkpoints ?? []).find((c) => c.step === step)?.valLoss;
    return typeof v === 'number' ? v : null;
  };
  const best = run.best ?? null;
  if (best && adapterFinite(bestCopy(run.id))) {
    try {
      if (best.step !== run.saved) {
        copyFileSync(file, join(dir, LAST_FILE));
        if (!copyWhole(bestCopy(run.id), file)) throw new Error('the copy of the best checkpoint is not whole');
      }
      run.adapter = { step: best.step, valLoss: best.valLoss, chosen: 'best' };
      return;
    } catch (err) {
      console.error(`palimpsest: ${run.id}'s best checkpoint (step ${best.step}) could not be put in place; its last is served:`, err);
      if (existsSync(join(dir, LAST_FILE)) && !adapterIntact(file)) copyFileSync(join(dir, LAST_FILE), file);
    }
  }
  run.adapter = { step: run.saved, valLoss: valAt(run.saved), chosen: 'last' };
}

/** LoRA runs that may fail on the same data before the tick stops trying it (Dec 2): a late failure must not take every night. */
export const LORA_FAIL_CAP = 2;

/** The sha256 of a dataset's train and valid files: the same verified changes give the same hash. */
function dataHashOf(data: Pick<LoraData, 'path' | 'validPath'>): string {
  return createHash('sha256').update(readFileSync(data.path)).update('\0').update(readFileSync(data.validPath)).digest('hex');
}

type DataBuilder = (now: number, o: { check?: boolean; signal?: AbortSignal; base?: string; seed?: number }) => Promise<LoraData>;
let dataBuilder: DataBuilder = buildLoraData;

/** Installs the dataset builder for tests, or `null` for `buildLoraData`. */
export function setLoraDataBuilder(fn: DataBuilder | null): void {
  dataBuilder = fn ?? buildLoraData;
}

/**
 * The tokens each line of each file is in base `model`'s own tokenizer and chat template, as mlx-lm
 * makes them for a train (null for a line it could not read), in file and line order, counting only
 * lines that are not blank.
 */
export type TokenCounter = (o: { model: string; files: string[] }) => Promise<Array<Array<number | null>>>;

/** How long the count may take before the train is refused for it. */
const COUNT_MS = 10 * 60_000;

/**
 * `school.py`'s `count_tokens`, in the trainer's sandbox and environment as a train runs, but
 * outside the gate and the ledger: it loads the tokenizer alone, never the weights. Throws with
 * the trainer's own words when it cannot answer.
 */
export async function countTokens(o: { model: string; files: string[] }): Promise<Array<Array<number | null>>> {
  const python = trainerPython();
  if (!python) throw new Error('the trainer is not set up on this Mac');
  const school = paths().school;
  const tmp = join(school, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const argv = wrap([python, join(TRAINER_DIR, 'school.py')], 'trainer', { school, tmp });
  const child = getSpawner()(argv[0], argv.slice(1), {
    cwd: tmp,
    env: { ...trainerEnv(), HOME: tmp, TMPDIR: tmp },
    clearEnv: true,
    stdin: `${JSON.stringify({ id: 1, cmd: 'count_tokens', model: o.model, files: o.files })}\n`,
    maxMs: COUNT_MS,
  });
  let reply: { ok?: unknown; error?: unknown; counts?: unknown } | null = null;
  for await (const l of child.lines) {
    if (l.stream !== 'stdout') continue;
    try {
      const d = JSON.parse(l.line) as { id?: unknown; ok?: unknown };
      if (d && d.id === 1 && typeof d.ok === 'boolean') reply = d;
    } catch {
      // a line that is not JSON is not the answer
    }
  }
  const done = await child.done;
  if (!reply) throw new Error(done.timedOut ? 'the count took too long' : done.error ? `the trainer could not start: ${done.error}` : `the trainer exited ${done.code} without an answer`);
  if (reply.ok !== true) throw new Error(typeof reply.error === 'string' ? reply.error : 'the trainer refused the count');
  const counts = reply.counts;
  const isCount = (n: unknown) => n === null || (Number.isInteger(n) && (n as number) >= 0);
  if (!Array.isArray(counts) || counts.length !== o.files.length || !counts.every((c) => Array.isArray(c) && c.every(isCount))) throw new Error('the count was not one list of numbers per file');
  return counts as Array<Array<number | null>>;
}

let tokenCounter: TokenCounter = countTokens;

/** Installs the token counter for tests, or `null` for `countTokens`. */
export function setTokenCounter(fn: TokenCounter | null): void {
  tokenCounter = fn ?? countTokens;
}

/**
 * Keeps the lines of `from` whose count is known and at most `maxSeq` (Dec 7): mlx-lm cuts a longer
 * example at `maxSeq`, and one whose prompt alone reaches it is left with no answer token, so its
 * loss is 0/0 and every weight is NaN after that step (lora-f5ea2277 on Seed Coder, step 141).
 * An exploring example goes with its answer (`keepPaired`). Returns how many answers were kept.
 */
function keepCounted(from: string, to: string, counts: Array<number | null>, maxSeq: number): number {
  const lines = readFileSync(from, 'utf8').split('\n').filter((l) => l.trim());
  if (counts.length !== lines.length) throw new Error(`the count has ${counts.length} lines, the file ${lines.length}`);
  return keepPaired(lines, (_, i) => counts[i] !== null && (counts[i] as number) <= maxSeq, to);
}

/**
 * Writes to `to` the lines `fits` keeps (Dec 8), an exploring example only while the answer just after it,
 * the source example it was drawn from (buildLoraData keeps the two side by side), is kept too: an answer
 * left out takes its exploring example with it. Returns how many answers were kept, exploring examples
 * never counted.
 */
function keepPaired(lines: string[], fits: (line: string, i: number) => boolean, to: string): number {
  const explore = lines.map(isExploreLine);
  // a lesson (Dec 10) stands alone: kept while it fits, never an answer, and never an answer's exploring example
  const lesson = lines.map(isLessonLine);
  const ok = lines.map((l, i) => fits(l, i));
  for (let i = lines.length - 1; i >= 0; i--) if (explore[i] && !(i + 1 < lines.length && !explore[i + 1] && !lesson[i + 1] && ok[i + 1])) ok[i] = false;
  const kept = lines.filter((_, i) => ok[i]);
  writeFileSync(to, kept.map((l) => `${l}\n`).join(''));
  return lines.filter((_, i) => ok[i] && !explore[i] && !lesson[i]).length;
}

/** The answers of a data file: its lines that are not exploring examples (Dec 8) or lessons (Dec 10). */
function answerLines(file: string): number {
  return readLines(file).filter((l) => !isExploreLine(l) && !isLessonLine(l)).length;
}
/** The fewest validation examples a train starts with: LORA.min's 10% (the newest tenth is held for validation). */
export const VALID_MIN = Math.ceil(LORA.min / 10);

export interface LoraTrainResult {
  /** `refused`: no base or too few examples; `waiting`: the gate or the switch said no, nothing started. */
  status: 'refused' | 'waiting' | 'paused' | 'trained' | 'failed';
  reason: string | null;
  lora: LoraRun | null;
  train: TrainState | null;
}

let training = false;

/** The lessons a data build would draw now (Dec 12), as `lesson:<arena>:<key>`: every kept lesson of a connected repo's arenas. */
function currentLessonRefs(): string[] {
  try {
    const connected = new Set(listRepos().filter((r) => r.connected).map((r) => r.fullName));
    return lessonsOf()
      .filter((l) => connected.has(l.repo))
      .map((l) => `lesson:${l.arena}:${l.key}`);
  } catch (err) {
    console.error('palimpsest: the lessons could not be read to see whether the LoRA data is behind them:', err);
    return [];
  }
}

let lessonRefs: () => string[] = currentLessonRefs;

/** Replaces how the lessons standing now are read (tests), or `null` for the arenas' own. */
export function setLessonRefs(fn: (() => string[]) | null): void {
  lessonRefs = fn ?? currentLessonRefs;
}

/**
 * The lessons standing now that `run`'s data was built without (Dec 12): on Dec 11 five lessons were
 * kept, but A's first-line LoRA was trained on Dec 4 and the last data build was Dec 9, and a base with
 * a trained LoRA never built its data again, so no lesson ever reached a train. A run from before
 * records none: one whose own data holds no lesson line saw none, and one that holds some cannot be
 * told apart, so it is left as it is.
 */
export function lessonsUnseen(run: LoraRun): string[] {
  let seen = run.lessonsDrawn ?? run.lessonsSeen;
  if (!seen) {
    const lines = [join(adapterDir(run.id), 'data', 'train.jsonl'), join(adapterDir(run.id), 'data', 'valid.jsonl')].flatMap((f) => {
      try {
        return readLines(f);
      } catch {
        // no copy of its data: it trained on none that can be read
        return [];
      }
    });
    if (lines.some(isLessonLine)) return [];
    seen = [];
  }
  const had = new Set(seen);
  return lessonRefs().filter((r) => !had.has(r));
}

/**
 * Whether the night builds `run`'s base's data again for its lessons (Dec 12): at least LESSONS_REBUILD_MIN
 * kept lessons it has not seen, and only once its race is settled, never while it is unraced, due or held,
 * so a LoRA is always raced before its base trains past it.
 */
export function lessonRebuildDue(run: LoraRun): boolean {
  if (run.status !== 'trained' || run.bred || run.evaluationHeld || !raceSettled(run)) return false;
  return lessonsUnseen(run).length >= LESSONS_REBUILD_MIN;
}

/**
 * Whether the night builds `run`'s base's data again because its data has an older edit shape (Dec 21,
 * `LORA_DATA_FORMAT`): as lessonRebuildDue, only once its race is settled, never while it is unraced, due or held.
 */
export function formatRebuildDue(run: LoraRun): boolean {
  if (run.status !== 'trained' || run.bred || run.evaluationHeld || !raceSettled(run)) return false;
  return (run.dataFormat ?? 1) < LORA_DATA_FORMAT;
}

/**
 * Another of the school's bases to train instead of A (Stage 3, rotation.ts): its folder, the longest
 * sequence it trains at (examples over it are left out of its copy of the data, never cut short),
 * its size for the local credits and its repo for the record.
 */
export interface LoraBase {
  id: string;
  dir: string;
  repo: string;
  maxSeq: number;
  gb: number;
}

/** A LoRA's mix (Stage 6): its own, or for a run from before, all its examples verified changes. */
export function mixOfRun(run: Pick<LoraRun, 'mix' | 'examples'>): DataMix {
  return run.mix ?? { verified: run.examples, self: 0, cross: 0, crossFrom: {}, tasks: [] };
}

/** A LoRA's own mix manifest (Stage 6), beside its data folder, never in it. */
const MIX_FILE = 'mix.json';

/** Every non-empty line of a jsonl file. */
function readLines(file: string): string[] {
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
}

/** Every line of a LoRA folder's own train and valid files. */
function dataLines(dir: string): string[] {
  return ['train.jsonl', 'valid.jsonl'].flatMap((f) => readFileSync(join(dir, 'data', f), 'utf8').split('\n').filter((l) => l.trim()));
}

/** Keeps the lines of a chat jsonl whose estimated tokens fit `maxSeq`, an exploring example with its answer (`keepPaired`); returns how many answers were kept. */
function fitLines(from: string, to: string, maxSeq: number): number {
  const fits = (l: string) => {
    try {
      return estimateTokens((JSON.parse(l) as { messages: ChatMessage[] }).messages) <= maxSeq;
    } catch {
      return false;
    }
  };
  return keepPaired(readLines(from), fits, to);
}

/** mlx-lm's LoRA scale (its default, which every adapter here was trained at). */
export const LORA_SCALE = 20;
/** A bred mutant's copy of its parent's adapter, which its first train starts from (warm start). */
const WARM_FILE = 'warm.safetensors';

/** Whether a training line is a test-writing example (Dec 5): its system turn opens with TESTS_DESCRIBE. */
export function isTestsLine(line: string): boolean {
  try {
    const m = (JSON.parse(line) as { messages?: ChatMessage[] }).messages;
    return Array.isArray(m) && typeof m[0]?.content === 'string' && m[0].content.startsWith(TESTS_DESCRIBE);
  } catch {
    return false;
  }
}

/** Whether LoRA `id`'s own copy of its training data holds both source and test-writing examples (Stage 5): only then can its mix change. */
export function dataMixable(id: string): boolean {
  try {
    const lines = readFileSync(join(adapterDir(id), 'data', 'train.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
    return lines.some(isTestsLine) && !lines.every(isTestsLine);
  } catch {
    return false;
  }
}

/** `n` of `items`, evenly spaced, in their order (all of them when n is at least their number). */
function spread<T>(items: T[], n: number): T[] {
  if (n >= items.length) return items;
  if (n <= 0) return [];
  return Array.from({ length: n }, (_, i) => items[Math.floor((i * items.length) / n)]);
}

/**
 * The data mix gene (Stage 5): the training lines with the test-writing share `share` (null keeps
 * them all). The kind over its share is thinned, evenly through the file; nothing is ever repeated.
 */
export function mixLines(lines: string[], share: number | null): string[] {
  if (share === null) return lines;
  const tests = lines.filter(isTestsLine);
  const source = lines.filter((l) => !isTestsLine(l));
  let keepTests = tests;
  let keepSource = source;
  if (share <= 0) keepTests = [];
  else if (share >= 1) keepSource = [];
  else if (tests.length / Math.max(1, lines.length) > share) keepTests = spread(tests, Math.floor((share * source.length) / (1 - share)));
  else keepSource = spread(source, Math.floor((tests.length * (1 - share)) / share));
  const kept = new Set([...keepTests, ...keepSource]);
  return lines.filter((l) => kept.has(l));
}

/**
 * A bred mutant's LoRA run, made (Stage 5): its parent's own copy of the data, mixed by its gene,
 * the parent's held-out sealed splits (the data is a part of the parent's, so the same splits stay
 * held out), its iterations from its epochs, and the parent's adapter copied in for a warm start.
 */
function startChild(c: ChildTrain, now: number, other: LoraBase | null): { run: LoraRun } | { refused: string } {
  const parent = runById(c.parentLora);
  if (!parent || parent.status !== 'trained') return { refused: `Its parent ${c.parentLora} is not a trained LoRA` };
  const from = join(adapterDir(parent.id), 'data');
  if (!existsSync(join(from, 'train.jsonl')) || !existsSync(join(from, 'valid.jsonl'))) return { refused: `Its parent ${parent.id} has no copy of its data` };
  const lines = readFileSync(join(from, 'train.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
  if (c.testsShare !== null && c.testsShare > 0 && c.testsShare < 1 && (!lines.some(isTestsLine) || lines.every(isTestsLine))) {
    return { refused: `Its parent's data holds only one kind of example, so a ${Math.round(c.testsShare * 100)}% share of test examples cannot be met` };
  }
  const train = mixLines(lines, c.testsShare);
  if (train.length < 10) return { refused: `Its data mix leaves ${train.length} training examples, under 10` };
  const id = `lora-${randomUUID().slice(0, 8)}`;
  const dir = adapterDir(id);
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'train.jsonl'), train.map((l) => `${l}\n`).join(''));
  copyFileSync(join(from, 'valid.jsonl'), join(dir, 'data', 'valid.jsonl'));
  if (c.warm) copyFileSync(join(adapterDir(parent.id), ADAPTER_FILE), join(dir, WARM_FILE));
  const valid = readFileSync(join(dir, 'data', 'valid.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).length;
  // the passes its gene kept of its parent's (Stage 6); a parent from before has no manifest, so all are verified
  const mix = copyManifest(readManifest(join(adapterDir(parent.id), MIX_FILE)), dataLines(dir), join(dir, MIX_FILE));
  const run: LoraRun = {
    id,
    base: parent.base,
    ...(other ? { baseId: other.id } : parent.baseId ? { baseId: parent.baseId } : {}),
    status: 'training',
    reason: null,
    iters: Math.max(1, Math.min(LORA.iters, c.epochs * train.length)),
    trainExamples: train.length,
    saved: 0,
    examples: train.length + valid,
    createdAt: new Date(now).toISOString(),
    endedAt: null,
    trains: [],
    resumes: [],
    pauses: [],
    good: 0,
    torn: [],
    optimizerReset: false,
    sealedArenas: { ...(parent.sealedArenas ?? {}) },
    evaluations: [],
    dataHash: dataHashOf({ path: join(dir, 'data', 'train.jsonl'), validPath: join(dir, 'data', 'valid.jsonl') }),
    checkpoints: [],
    best: null,
    perf: [],
    bred: { genome: c.genome, how: 'mutate', parents: [parent.id], lr: c.lr, layers: c.layers, rank: c.rank, epochs: c.epochs, testsShare: c.testsShare, warmFrom: c.warm ? parent.id : null, seed: c.seed },
    mix,
  };
  writeRun(run);
  return { run };
}

/**
 * Trains the school's LoRA (ruling 24) one night's stretch at a time,
 * behind the heavy gate. Refused without the base model, or under
 * `LORA.min` examples ("n of 100 verified changes"). A new LoRA builds the
 * dataset with history's gated test checks on (`check: true`) and keeps its
 * own copy of it, so every resume trains on the same examples. A LoRA that
 * a pause stopped resumes from `adapters.safetensors` with `--iters` the
 * remaining steps; that loads the weights only, so the optimiser state and
 * the batch order restart, and the resume is recorded with
 * `optimizerReset: true`. It is `trained` only when every step is saved and
 * the trainer answered ok; a trained LoRA is not trained again.
 */
export async function trainLora(now: number = Date.now(), o: { base?: LoraBase; child?: ChildTrain; seed?: number; notOn?: string } = {}): Promise<LoraTrainResult> {
  const answer = (status: LoraTrainResult['status'], reason: string | null, lora: LoraRun | null = null, train: TrainState | null = null): LoraTrainResult => ({ status, reason, lora, train });
  // base A unless rotation.ts names another (Stage 3); A's path is as it was
  const other = o.base && o.base.id !== 'a' ? o.base : null;
  const baseId = other?.id ?? 'a';
  // a bred mutant (Stage 5) trains its own run on its parent's data; the first line's path below is as it was
  const child = o.child ?? null;
  if (other ? !existsSync(join(other.dir, 'config.json')) : !baseReady()) return answer('refused', 'The base model is not downloaded');
  if (training) return answer('waiting', 'a LoRA is already training');
  training = true;
  // The data build can take hours (its test checks): what follows it reads the gate at the time it is (Dec 3).
  const began = Date.now();
  const at = (): number => now + (Date.now() - began);
  try {
    let run = child
      ? (loraRuns().find((r) => r.bred?.genome === child.genome && r.status !== 'failed') ?? null)
      : (loraRuns().filter((r) => r.status !== 'failed' && onBase(r, baseId) && !r.bred).at(-1) ?? null);
    if (child && !run) {
      const failed = loraRuns().find((r) => r.bred?.genome === child.genome);
      if (failed) return answer('refused', `The child's LoRA failed (${failed.id}): ${failed.reason ?? 'no reason given'}. A bred child is not trained twice`, failed);
    }
    // A run kept as trained whose adapter is not finite (from before the finite checks, Dec 3) is a failure, never a
    // finished LoRA: left as it was, every later night skipped training on it (Dec 4).
    if (run?.status === 'trained') {
      const file = join(adapterDir(run.id), ADAPTER_FILE);
      if (existsSync(file) && !adapterFinite(file)) {
        run.status = 'failed';
        run.reason = 'Its adapter is not finite: its weights hold NaN or Inf, so it was never a trained LoRA';
        writeRun(run);
        run = null;
      }
    }
    // a first-line LoRA whose base has lessons planted since its data was built is built again (Dec 12); a bred child never is
    if (run?.status === 'trained' && (child || !(lessonRebuildDue(run) || formatRebuildDue(run)))) return answer('trained', null, run);
    // nothing is built or started for a train the switch or the gate would refuse now
    if (!getSettings().school.enabled) return answer('waiting', 'the Institute is off', run);
    if (!trainerPython()) return answer('failed', 'The trainer is not set up on this Mac', run);
    const g = await readGate('heavy', now);
    if (!g.ok) return answer('waiting', g.reason ?? 'the gate closed', run);

    if (!run && child) {
      const made = startChild(child, now, other);
      if ('refused' in made) return answer('refused', made.refused);
      run = made.run;
    }
    if (run?.status === 'trained') run = null;
    if (!run) {
      // the sealed splits the data is about to be built without: only these may ever score this adapter
      const sealedArenas = heldOutSplits();
      // the passes are drawn by the genome's recipe seed (0 when it has none)
      let data = await dataBuilder(now, { check: true, base: baseId, seed: o.seed ?? 0 });
      let n = recordUsable(data, now).usable;
      if (other && other.maxSeq < LORA.maxSeq) {
        // a base that trains shorter (C at 4096) keeps only the examples that fit, never one cut short
        const fit = join(paths().school, 'tmp', `fit-${other.id}`);
        mkdirSync(fit, { recursive: true });
        const train = fitLines(data.path, join(fit, 'train.jsonl'), other.maxSeq);
        const valid = fitLines(data.validPath, join(fit, 'valid.jsonl'), other.maxSeq);
        n = train + valid;
        data = { ...data, path: join(fit, 'train.jsonl'), validPath: join(fit, 'valid.jsonl') };
        if (n < LORA.min) return answer('refused', `${n} of ${LORA.min} verified changes fit ${other.maxSeq} tokens`);
      }
      // Every example counted in this base's own tokenizer (Dec 7): the byte estimate above is not its tokenizer,
      // and an example over its maxSeq is left out, never cut short (cut, its answer can vanish and the loss is 0/0).
      if (n >= LORA.min) {
        const maxSeq = other?.maxSeq ?? LORA.maxSeq;
        let counts: Array<Array<number | null>>;
        try {
          counts = await tokenCounter({ model: other?.dir ?? loraBaseDir(), files: [data.path, data.validPath] });
        } catch (err) {
          return answer('refused', `The examples could not be counted in the base's own tokenizer: ${err instanceof Error ? err.message : String(err)}`);
        }
        const fit = join(paths().school, 'tmp', `tokens-${baseId}`);
        mkdirSync(fit, { recursive: true });
        // answers alone (Dec 8): an exploring example left out with its answer is not another change too long
        const before = answerLines(data.path) + answerLines(data.validPath);
        let train: number;
        let valid: number;
        try {
          train = keepCounted(data.path, join(fit, 'train.jsonl'), counts[0], maxSeq);
          valid = keepCounted(data.validPath, join(fit, 'valid.jsonl'), counts[1], maxSeq);
        } catch (err) {
          return answer('refused', `The examples could not be counted in the base's own tokenizer: ${err instanceof Error ? err.message : String(err)}`);
        }
        const dropped = before - (train + valid);
        // a lesson (Dec 10) stands alone, so one can be left out with no answer beside it: any line left out trains on what fits
        const lessonsIn = (f: string) => readLines(f).filter(isLessonLine).length;
        if (dropped === 0 && lessonsIn(join(fit, 'train.jsonl')) + lessonsIn(join(fit, 'valid.jsonl')) < lessonsIn(data.path) + lessonsIn(data.validPath)) {
          data = { ...data, path: join(fit, 'train.jsonl'), validPath: join(fit, 'valid.jsonl') };
        }
        if (dropped > 0) {
          n -= dropped;
          data = { ...data, path: join(fit, 'train.jsonl'), validPath: join(fit, 'valid.jsonl') };
          // the school's screen counts them with the changes too long to train on
          recordUsable(data, now, dropped);
          if (n < LORA.min) return answer('refused', `${n} of ${LORA.min} verified changes fit ${maxSeq} tokens in the base's own tokenizer`);
          if (valid < VALID_MIN) return answer('refused', `${valid} of ${VALID_MIN} validation examples fit ${maxSeq} tokens in the base's own tokenizer`);
        }
      }
      // LORA.min also keeps valid.jsonl (the newest 10%) at 10 or more, never under the batch mlx-lm needs
      if (n < LORA.min) return answer('refused', `${n} of ${LORA.min} verified changes`);
      // and it counts verified changes alone (Stage 6): passes, and exploring examples (Dec 8), never make a thin set trainable
      const counted = mixOfLines([...readLines(data.path), ...readLines(data.validPath)], readManifest(builtManifestPath()));
      const verifiedN = counted.verified;
      if (verifiedN < LORA.min) {
        const passes = counted.self + counted.cross;
        const explored = counted.explore ?? 0;
        const lessoned = counted.lesson ?? 0;
        const beside = [
          ...(passes || (!explored && !lessoned) ? [`${passes} local passes`] : []),
          ...(explored ? [`${explored} first steps to find the file`] : []),
          ...(lessoned ? [`${lessoned} ${lessoned === 1 ? 'lesson' : 'lessons'} on a planted bug`] : []),
        ];
        return answer('refused', `${verifiedN} of ${LORA.min} verified changes, beside ${beside.join(' and ')}`);
      }
      const dataHash = dataHashOf(data);
      // the lessons its data holds (Dec 12): those drawn that the fit kept, never one it dropped
      const kept = new Set([...readLines(data.path), ...readLines(data.validPath)]);
      const lessonsSeen = data.examples.filter((e) => e.kind === 'lesson' && kept.has(JSON.stringify({ messages: e.messages }))).map((e) => e.ref);
      // every lesson standing when it was built, as well as those drawn: one lessonExamples dropped before the data (no prompt, too long, redacted, a copy) is never unseen again
      const lessonsDrawn = [...new Set([...lessonRefs(), ...data.examples.filter((e) => e.kind === 'lesson').map((e) => e.ref)])];
      // a base the rotation sat out (rotation.ts, Dec 7) trains early only on data other than what it last failed on
      if (o.notOn && o.notOn === dataHash) return answer('refused', 'Its LoRA failed after its retry, and its data has not changed since');
      const failures = loraRuns().filter((r) => r.status === 'failed' && r.dataHash === dataHash && onBase(r, baseId) && !r.bred);
      if (failures.length >= LORA_FAIL_CAP) {
        const last = failures.at(-1)!;
        const why = `The LoRA failed ${failures.length} times on the same data, last: ${last.reason ?? 'no reason given'}. The Institute does not train it again until the data changes`;
        // his Brief hears it once per dataset, however many nights it is refused
        if (!query({ kind: 'run.note' }).some((e) => (e.data as { loraData?: unknown }).loraData === dataHash)) {
          record('run.note', { note: why, loraData: dataHash, at: new Date(now).toISOString() });
        }
        return answer('refused', why);
      }
      // three passes over the training examples, at most LORA.iters steps (Dec 3): fixed now, so every resume keeps it
      const trainExamples = readFileSync(data.path, 'utf8').split('\n').filter((l) => l.trim()).length;
      run = {
        id: `lora-${randomUUID().slice(0, 8)}`,
        base: other?.repo ?? getSettings().school.baseModel,
        ...(other ? { baseId: other.id } : {}),
        status: 'training',
        reason: null,
        iters: Math.max(1, Math.min(LORA.iters, LORA.epochs * trainExamples)),
        trainExamples,
        saved: 0,
        examples: n,
        createdAt: new Date(now).toISOString(),
        endedAt: null,
        trains: [],
        resumes: [],
        pauses: [],
        good: 0,
        torn: [],
        optimizerReset: false,
        sealedArenas,
        evaluations: [],
        dataHash,
        dataFormat: LORA_DATA_FORMAT,
        checkpoints: [],
        best: null,
        perf: [],
        lessonsSeen,
        lessonsDrawn,
      };
      const dir = adapterDir(run.id);
      mkdirSync(join(dir, 'data'), { recursive: true });
      copyFileSync(data.path, join(dir, 'data', 'train.jsonl'));
      copyFileSync(data.validPath, join(dir, 'data', 'valid.jsonl'));
      // its mix (Stage 6), counted on the copy it trains on, so a shorter base's fit counts only what it kept
      run.mix = copyManifest(readManifest(builtManifestPath()), dataLines(dir), join(dir, MIX_FILE));
      writeRun(run);
    }
    const dir = adapterDir(run.id);
    // Records from before the last-good copy existed
    run.good ??= 0;
    run.torn ??= [];
    // and from before the validation loss was read at each save (Dec 3)
    run.checkpoints ??= [];
    run.best ??= null;
    run.perf ??= [];
    // A checkpoint is resumed from only when it is whole and finite. A torn one goes back to the engine's last
    // good copy and its step, the difference counted as lost; with no good copy it starts again from 0.
    if (run.saved > 0 && !adapterFinite(join(dir, ADAPTER_FILE))) {
      const back = run.good > 0 && run.good <= run.saved && adapterFinite(goodCopy(run.id)) ? run.good : 0;
      if (back > 0) copyFileSync(goodCopy(run.id), join(dir, ADAPTER_FILE));
      run.torn.push({ at: new Date(now).toISOString(), saved: run.saved, from: back, lost: run.saved - back });
      run.saved = back;
      writeRun(run);
    }
    const from = Math.min(run.saved, run.iters);
    const iters = run.iters - from;
    const startAt = at();
    const resumed = from > 0;
    const before = { status: run.status, reason: run.reason, resumes: [...run.resumes], optimizerReset: run.optimizerReset };
    const resume = { at: new Date(now).toISOString(), from, iters, optimizerReset: true as const };
    if (resumed) {
      run.resumes.push(resume);
      run.optimizerReset = true;
    }
    run.status = 'training';
    run.reason = null;
    writeRun(run);

    const current = run;
    let reply: { ok: boolean; error?: string } | null = null;
    // The first sign the train diverged (Dec 3): a loss that is not a number, or a checkpoint that is not finite.
    let diverged: { step: number; loss: string | null; why: string } | null = null;
    const diverge = (step: number, loss: string | null, why: string): void => {
      if (diverged) return;
      diverged = { step, loss, why };
      // school.py stops itself on a loss that is not finite, and the engine stops the train too, so a
      // trainer that does not (a stale school.py) never runs on; a checkpoint that is not finite is stopped here alone
      const t = liveTrains().find((x) => x.kind === 'lora' && x.status === 'running');
      if (t) stopTrain(t.id, `diverged: ${why}`);
    };
    // the last validation loss read, waiting for its checkpoint's saved line; and this train's speed and memory
    let lastVal: { step: number; loss: number | string } | null = null;
    let perf: { tokensPerSecond: number | null; trainedTokens: number | null; peakMemoryGB: number | null } | null = null;
    const onLine = (line: SpawnLine) => {
      if (line.stream !== 'stdout' || !line.line.startsWith('{')) return;
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(line.line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!d || typeof d !== 'object') return;
      const iteration = typeof d.iteration === 'number' && Number.isInteger(d.iteration) ? d.iteration : null;
      const loss = lossOf(d.loss);
      if (loss && iteration !== null) {
        if (loss.finite) current.lastLoss = { step: iteration, loss: loss.loss };
        else diverge(iteration, loss.loss, `the training loss was ${loss.loss} at step ${iteration}`);
        // the train's speed and memory so far, as mlx-lm reports them (the spec's 1.8)
        const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
        const tps = num(d.tokens_per_second);
        const toks = num(d.trained_tokens);
        const peak = num(d.peak_memory);
        if (tps !== null || toks !== null || peak !== null) {
          perf = {
            tokensPerSecond: tps ?? perf?.tokensPerSecond ?? null,
            trainedTokens: toks ?? perf?.trainedTokens ?? null,
            peakMemoryGB: peak === null ? (perf?.peakMemoryGB ?? null) : Math.max(peak, perf?.peakMemoryGB ?? peak),
          };
        }
      }
      const valLoss = lossOf(d.val_loss);
      if (valLoss && iteration !== null) {
        // school.py reads it on a save's weights just before that save's line: the two are paired there
        lastVal = { step: iteration, loss: valLoss.loss };
        if (!valLoss.finite) diverge(iteration, valLoss.loss, `the validation loss was ${valLoss.loss} at step ${iteration}`);
      }
      const said = d.diverged as { iteration?: unknown; loss?: unknown } | undefined;
      if (said && typeof said === 'object' && typeof said.iteration === 'number') {
        const l = lossOf(said.loss);
        diverge(said.iteration, l && !l.finite ? l.loss : 'nan', `the training loss was ${l && !l.finite ? l.loss : 'nan'} at step ${said.iteration}`);
      }
      if (typeof d.saved === 'number' && Number.isInteger(d.saved) && d.saved > current.saved) {
        current.saved = Math.min(d.saved, current.iters);
        // the checkpoint was written before its saved line: a whole, finite one becomes the last good copy
        const file = join(dir, ADAPTER_FILE);
        const finite = adapterFinite(file);
        // a torn one is a pause's doing (the resume handles it); a whole one that is not finite is a divergence
        if (!finite && adapterIntact(file)) diverge(d.saved, null, `the checkpoint at step ${d.saved} is not finite`);
        // the validation loss read on this checkpoint's weights, when one came just before it
        const val = lastVal && lastVal.step === d.saved ? lastVal.loss : null;
        lastVal = null;
        const step = current.saved;
        current.checkpoints = [...(current.checkpoints ?? []).filter((c) => c.step !== step), { step, valLoss: val }];
        if (!diverged && finite) {
          try {
            mkdirSync(runsDir(), { recursive: true });
            if (copyWhole(file, goodCopy(current.id))) current.good = step;
            // a whole, finite checkpoint with a finite validation loss under the best so far becomes the best (Dec 3)
            if (typeof val === 'number' && (!current.best || val < current.best.valLoss) && copyWhole(file, bestCopy(current.id))) {
              current.best = { step, valLoss: val };
            }
          } catch (err) {
            console.error('palimpsest: the LoRA checkpoint could not be copied:', err);
          }
        }
        writeRun(current);
        // the checkpoint as the school screen shows it: its step, the validation loss read on it, the best so far
        emit('lora.checkpoint', { lora: { id: current.id }, step, valLoss: val, best: current.best ? { ...current.best } : null, of: current.iters });
      }
      if (typeof d.ok === 'boolean') reply = { ok: d.ok, error: typeof d.error === 'string' ? d.error : undefined };
    };
    const state = await startTrain({
      kind: 'lora',
      gate: 'heavy',
      command: {
        id: 1,
        cmd: 'lora_train',
        args: loraArgs({
          dir,
          iters,
          resume: resumed,
          ...(other ? { model: other.dir, maxSeq: other.maxSeq } : {}),
          ...(run.bred ? { lr: run.bred.lr, layers: run.bred.layers, seed: run.bred.seed, warm: !resumed && run.bred.warmFrom ? join(dir, WARM_FILE) : null } : {}),
        }),
        start: from,
        of: run.iters,
        ...(run.bred?.rank !== undefined ? { lora_parameters: { rank: run.bred.rank, scale: LORA_SCALE, dropout: 0 } } : {}),
      },
      gb: other?.gb ?? LORA.gb,
      onLine,
      now: startAt,
      resumeFrom: from,
      extra: { lora: { id: run.id, from, iters, optimizerReset: resumed } },
    });

    if (state.status === 'waiting' || (state.status === 'failed' && state.endedAt === null)) {
      // nothing started: the run is as it was
      Object.assign(run, before);
      writeRun(run);
      return answer(state.status, state.reason, run, state);
    }
    run.trains.push(state.id);
    run.endedAt = state.endedAt;
    const seen = perf as { tokensPerSecond: number | null; trainedTokens: number | null; peakMemoryGB: number | null } | null;
    if (seen) (run.perf ??= []).push({ train: state.id, ...seen });
    const got = reply as { ok: boolean; error?: string } | null;
    const div = diverged as { step: number; loss: string | null; why: string } | null;
    if (div) {
      // never trained on, resumed or raced; its last finite checkpoint stays as the good copy, labelled by its step
      run.status = 'failed';
      run.diverged = { step: div.step, loss: div.loss, good: run.good };
      run.reason = `diverged: ${div.why}; ${run.good > 0 ? `the last finite checkpoint is step ${run.good}` : 'no checkpoint before it was finite'}`;
    } else if (state.status === 'paused') {
      run.status = 'paused';
      run.reason = state.reason;
      run.pauses.push({ at: state.endedAt ?? new Date().toISOString(), train: state.id, reason: state.reason, done: state.steps?.done ?? run.saved, saved: run.saved, lost: state.steps?.lost ?? 0 });
    } else if (state.status === 'done' && got?.ok === true && run.saved >= run.iters && run.best && overBound(run)) {
      // finished, but its best validation loss is far above sane (Dec 8): failed as diverged, so the rotation
      // strikes it, breeding fails its genome, and no screen or sealed race is spent on it
      const best = run.best;
      run.status = 'failed';
      run.diverged = { step: best.step, loss: String(best.valLoss), good: run.good, bound: valLossBound(run).bound };
      run.reason = `diverged: ${overBound(run)}`;
    } else if (state.status === 'done' && got?.ok === true && run.saved >= run.iters) {
      run.status = 'trained';
      serveBest(run, dir);
    } else {
      run.status = 'failed';
      run.reason = got?.ok === false ? `the trainer answered: ${got.error ?? 'an error'}` : state.reason ?? `the trainer stopped at step ${run.saved} of ${run.iters} without finishing`;
    }
    writeRun(run);
    return answer(run.status, run.reason, run, state);
  } finally {
    training = false;
  }
}

// ---------------------------------------------------------------- crossing (Stage 5)

/** A cross the breeding loop asks for: its genome, its parents' LoRA runs (the first is the one it is screened against), how. */
export interface ChildMerge {
  genome: string;
  parents: string[];
  weights: number[];
  method: 'linear' | 'ties' | 'dare';
  density: number | null;
  seed: number;
}

/**
 * The sealed splits a cross may be scored on: those every parent's data was built without, with the
 * same sealed hash in each (the child holds what each parent learned, so only a split held out of all
 * of them is still unseen).
 */
export function commonSealed(parents: Array<Pick<LoraRun, 'sealedArenas'>>): Record<string, string> {
  const [first, ...rest] = parents;
  const out: Record<string, string> = {};
  for (const [arena, hash] of Object.entries(first?.sealedArenas ?? {})) {
    if (rest.every((p) => p.sealedArenas?.[arena] === hash)) out[arena] = hash;
  }
  return out;
}

/**
 * Crosses trained LoRAs of one base into a child adapter (the breeding spec 1.4, operator 3), as a
 * LoRA run of its own: the trainer's `merge_adapters` behind the heavy gate, the parents read in
 * place, the child written to its own folder. It is `trained` once the trainer answered ok and the
 * file is whole and finite; then it may be screened, served and raced like any trained LoRA, on the
 * sealed splits held out of every parent (`commonSealed`). A cross is made once: asked again, it
 * answers the run it made.
 */
export async function mergeLoras(c: ChildMerge, now: number = Date.now()): Promise<LoraTrainResult> {
  const answer = (status: LoraTrainResult['status'], reason: string | null, lora: LoraRun | null = null, train: TrainState | null = null): LoraTrainResult => ({ status, reason, lora, train });
  const had = loraRuns().find((r) => r.bred?.genome === c.genome);
  if (had?.status === 'trained' || had?.status === 'failed') return answer(had.status, had.reason, had);
  const parents = c.parents.map((id) => runById(id));
  if (parents.length < 2 || parents.some((p) => !p || p.status !== 'trained' || !adapterIntact(join(adapterDir(p.id), ADAPTER_FILE)))) {
    return answer('refused', 'Every parent of a cross is a trained LoRA with a whole adapter');
  }
  const ps = parents as LoraRun[];
  if (new Set(ps.map((p) => p.baseId ?? 'a')).size !== 1) return answer('refused', 'Adapters are crossed only within one base');
  if (training) return answer('waiting', 'a LoRA is already training');
  if (!getSettings().school.enabled) return answer('waiting', 'the Institute is off');
  if (!trainerPython()) return answer('failed', 'The trainer is not set up on this Mac');
  training = true;
  try {
    const run: LoraRun = had ?? {
      id: `lora-${randomUUID().slice(0, 8)}`,
      base: ps[0].base,
      ...(ps[0].baseId ? { baseId: ps[0].baseId } : {}),
      status: 'training',
      reason: null,
      iters: 0,
      trainExamples: Math.max(...ps.map((p) => p.trainExamples ?? 0)),
      saved: 0,
      examples: Math.max(...ps.map((p) => p.examples)),
      createdAt: new Date(now).toISOString(),
      endedAt: null,
      trains: [],
      resumes: [],
      pauses: [],
      good: 0,
      torn: [],
      optimizerReset: false,
      sealedArenas: commonSealed(ps),
      evaluations: [],
      checkpoints: [],
      best: null,
      perf: [],
      bred: { genome: c.genome, how: 'cross', parents: ps.map((p) => p.id), merge: { method: c.method, weights: [...c.weights], density: c.density, rank: null, sha256: null, seconds: null } },
      mix: mergedMix(ps.map(mixOfRun)),
    };
    const dir = adapterDir(run.id);
    mkdirSync(dir, { recursive: true });
    writeRun(run);
    let reply: { ok: boolean; error?: string; rank?: number; sha256?: string; seconds?: number; stopped?: boolean } | null = null;
    const state = await startTrain({
      kind: 'lora',
      gate: 'heavy',
      command: {
        id: 1,
        cmd: 'merge_adapters',
        method: c.method,
        parents: ps.map((p, i) => ({ dir: adapterDir(p.id), weight: c.weights[i] })),
        ...(c.density !== null ? { density: c.density } : {}),
        seed: c.seed,
        out: dir,
      },
      gb: LORA.gb,
      now,
      onLine: (line) => {
        if (line.stream !== 'stdout' || !line.line.startsWith('{')) return;
        try {
          const d = JSON.parse(line.line) as Record<string, unknown>;
          if (typeof d.ok === 'boolean') reply = d as unknown as typeof reply;
        } catch {
          // not the answer
        }
      },
      extra: { lora: { id: run.id, merge: c.method } },
    });
    if (state.status === 'waiting' || (state.status === 'failed' && state.endedAt === null)) {
      return answer(state.status, state.reason, run, state);
    }
    run.trains.push(state.id);
    run.endedAt = state.endedAt;
    const got = reply as { ok: boolean; error?: string; rank?: number; sha256?: string; seconds?: number; stopped?: boolean } | null;
    const file = join(dir, ADAPTER_FILE);
    if (state.status === 'paused' || got?.stopped) {
      run.status = 'paused';
      run.reason = state.reason ?? 'the merge was stopped before it finished';
    } else if (state.status === 'done' && got?.ok === true && adapterFinite(file)) {
      run.status = 'trained';
      run.adapter = { step: 0, valLoss: null, chosen: 'last' };
      run.bred!.merge = { ...run.bred!.merge!, rank: got.rank ?? null, sha256: got.sha256 ?? null, seconds: got.seconds ?? null };
    } else {
      run.status = 'failed';
      run.reason = got?.ok === false ? `the trainer answered: ${got.error ?? 'an error'}` : (state.reason ?? 'the merge did not write a whole, finite adapter');
    }
    writeRun(run);
    return answer(run.status, run.reason, run, state);
  } finally {
    training = false;
  }
}

// ---------------------------------------------------------------- the base model download (Decision 6)

/**
 * The hosts the download's proxy allows, and no others, each exact. With the xet transfer off the Hub
 * still serves a xet-stored file by redirecting to its own bridge, `cas-bridge.xethub.hf.co`.
 */
export const HF_HOSTS: readonly string[] = ['huggingface.co', 'cdn-lfs.huggingface.co', 'cdn-lfs-us-1.huggingface.co', 'cas-bridge.xethub.hf.co', 'us.aws.cdn.hf.co', 'eu.aws.cdn.hf.co', 'cdn-lfs-eu-1.huggingface.co'];
const HF_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

type EgressStarter = (runId: string, log: (line: RunLogLine) => void) => Promise<Egress>;
let egressStarter: EgressStarter = (runId, log) => startEgress(runId, log);

/** Installs the download's proxy for tests (a fake), or `null` for the real `startEgress`. */
export function setEgressStarter(fn: EgressStarter | null): void {
  egressStarter = fn ?? ((runId, log) => startEgress(runId, log));
}

export interface DownloadResult {
  status: 'ready' | 'failed';
  reason: string | null;
}

let download: { promise: Promise<DownloadResult>; kill: (() => void) | null } | null = null;

/** Stops a download in progress (the engine stopping); it resumes from its partial files at the next click. */
export function stopDownload(): void {
  download?.kill?.();
}

/**
 * Downloads the base model, on his click only (Decision 6): `school.py
 * download_base`, which runs `snapshot_download` into `loraBaseDir()`. It
 * runs under its own trainer profile whose one network exception is the
 * loopback port of a per-download egress proxy allowing only `HF_HOSTS`,
 * with `HTTPS_PROXY` pointing at it, `HF_HUB_DISABLE_XET=1`, an empty
 * `HF_TOKEN` (his login is never sent) and `HF_HUB_OFFLINE` unset. Sets
 * `baseModelReady` when the files are there. A second click while it runs
 * waits on the same download.
 */
export function downloadBase(): Promise<DownloadResult> {
  if (baseReady()) return Promise.resolve({ status: 'ready', reason: null });
  if (download) return download.promise;
  const entry: { promise: Promise<DownloadResult>; kill: (() => void) | null } = { promise: Promise.resolve({ status: 'failed', reason: null }), kill: null };
  entry.promise = runDownload((kill) => {
    entry.kill = kill;
  }).finally(() => {
    if (download === entry) download = null;
  });
  download = entry;
  return entry.promise;
}

async function runDownload(onKill: (kill: () => void) => void): Promise<DownloadResult> {
  const got = await fetchModel({ repo: getSettings().school.baseModel, revision: null, dir: loraBaseDir() }, onKill);
  if (got.status === 'ready') patchSettings({ school: { ...getSettings().school, baseModelReady: true } });
  return got;
}

/**
 * One fenced download of `repo` (at `revision`, a commit sha, when given) into `dir`: the trainer's
 * `download_base` under its download profile, through a per-download egress proxy allowing only
 * `HF_HOSTS`, never with his login. Shared by base A's click and the other bases' (bases.ts).
 */
export async function fetchModel(o: { repo: string; revision: string | null; dir: string }, onKill: (kill: () => void) => void): Promise<DownloadResult> {
  const failed = (reason: string): DownloadResult => ({ status: 'failed', reason });
  const python = trainerPython();
  if (!python) return failed('The trainer is not set up on this Mac');
  const repo = o.repo;
  if (!HF_REPO.test(repo) || repo.includes('..')) return failed(`not a model name: ${repo}`);
  if (o.revision !== null && !SHA.test(o.revision)) return failed(`not a revision: ${o.revision}`);
  const school = paths().school;
  const tmp = join(school, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const runId = `download-base-${randomUUID().slice(0, 8)}`;
  let egress: Egress | null = null;
  try {
    // what the proxy refused is read back with refusedHosts for the reason below
    egress = await egressStarter(runId, () => {});
    egress.setStage('install', [...HF_HOSTS]);
    const argv = wrap([python, join(TRAINER_DIR, 'school.py')], 'trainer', { school, tmp, proxyPort: egress.port, name: 'trainer-download.sb' }, () => {});
    const env: Record<string, string> = { ...trainerEnv() };
    delete env.HF_HUB_OFFLINE;
    Object.assign(env, {
      HOME: tmp,
      TMPDIR: tmp,
      HF_HOME: join(school, 'lora', 'hf'),
      HF_HUB_DISABLE_XET: '1',
      HF_TOKEN: '',
      HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
      HF_HUB_DISABLE_TELEMETRY: '1',
      HTTPS_PROXY: `http://palimpsest:${egress.token}@127.0.0.1:${egress.port}`,
    });
    const child = getSpawner()(argv[0], argv.slice(1), {
      cwd: tmp,
      env,
      clearEnv: true,
      stdin: JSON.stringify({ id: 1, cmd: 'download_base', repo, dir: o.dir, ...(o.revision ? { revision: o.revision } : {}) }) + '\n',
      killGraceMs: GATE.killGraceMs,
    });
    onKill(() => child.kill('SIGTERM'));
    let reply: { ok: boolean; error?: string } | null = null;
    for await (const line of child.lines) {
      if (line.stream !== 'stdout' || !line.line.startsWith('{')) continue;
      try {
        const d = JSON.parse(line.line) as Record<string, unknown>;
        if (d && typeof d.ok === 'boolean') reply = { ok: d.ok, error: typeof d.error === 'string' ? d.error : undefined };
      } catch {
        // not one of ours
      }
    }
    const done = await child.done;
    const got = reply as { ok: boolean; error?: string } | null;
    if (got?.ok === true && done.code === 0 && existsSync(join(o.dir, 'config.json'))) return { status: 'ready', reason: null };
    const refused = refusedHosts(runId);
    const why = got?.ok === false ? (got.error ?? 'an error') : done.error ? `it could not start: ${done.error}` : done.signal ? `it was stopped by ${done.signal}` : `it exited ${done.code}`;
    return failed(`The base model did not download: ${why}${refused.length ? ` (the proxy refused ${refused.join(', ')})` : ''}`);
  } catch (err) {
    return failed(`The base model did not download: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    try {
      await egress?.close();
    } catch {
      // best effort
    }
    // its token and port are forgotten with it
    rmSync(join(paths().runs, runId), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- graduation (ruling 25, Task 27)

/** The base genome's id in a sealed race: the base model alone (`mlx:base`). */
export const BASE_GENOME = 'base';
/** Instructions a graduate is given, and both sides of its sealed race: its training is in its adapter, so they are plain. */
export const GRADUATE_INSTRUCTIONS =
  'You work on his repositories. Read the task and the files it names, find the smallest change that does what it asks, make it, and run the checks before you answer. Say plainly what you changed and why.\n';
/** Sealed races of one LoRA that may stop before the tick holds it until he asks again. */
export const EVAL_RETRIES = 2;
/** How often a sealed race reads the stop file and the switch; the gate is read every `GATE.pollMs`. */
const EVAL_POLL_MS = 2_000;
/**
 * How long a sealed race or a screen may go with no model call answered and
 * no run scored before the engine stops it (Dec 5): three times a slow honest
 * call (CALL_MAX_MS, 5 min). On Dec 4 a race whose calls were refused as
 * limits sat for hours while Beagle waited them out.
 */
export const RACE_STALL_MS = 15 * 60_000;
let raceStallMs = RACE_STALL_MS;

/** Sets the watch's length (tests), or puts back `RACE_STALL_MS` with `null`. */
export function setRaceStall(ms: number | null): void {
  raceStallMs = ms ?? RACE_STALL_MS;
}

/**
 * How long a night's sealed races may take (Dec 12): another arena's race begins only when the time
 * since the evaluation began and the longest arena raced in it so far fit inside this, and the
 * evaluation is scored on the arenas raced to the end; the first arena always races. On Dec 12 one evaluation of Devstral's lora-00d58f2f raced three arenas
 * one after another for 4 h 20 m (about 50, 80 and 120 minutes), the window's 01:00 to 05:25, and the
 * night's lessons, LoRA and breeding never ran. An arena's race under way is never cut by it.
 */
export const EVAL_BUDGET_MS = 90 * 60_000;
let evalBudgetMs = EVAL_BUDGET_MS;

/** Sets the evaluation's time for starting arenas (tests), or puts back `EVAL_BUDGET_MS` with `null`. */
export function setEvalBudget(ms: number | null): void {
  evalBudgetMs = ms ?? EVAL_BUDGET_MS;
}

/**
 * What a night keeps of its window after its sealed races (Dec 12): 30 minutes of lessons and D's data
 * build and train (11 and 92 minutes on Dec 9, train-0799179b's 600 steps in 5527 s), with room to spare.
 * The sealed races' time is EVAL_BUDGET_MS or the window less this, whichever is shorter.
 */
export const EVAL_RESERVE_MS = 140 * 60_000;
/** When the night's window ends (tests), or null for the school's window (breeding.ts `windowEnd`). */
let evalWindowEnd: ((now: number) => number) | null = null;

/** Sets when the window ends for the sealed races (tests), or `null` for the school's own window. */
export function setEvalWindowEnd(fn: ((now: number) => number) | null): void {
  evalWindowEnd = fn;
}

/** Minutes, rounded, for a reason. */
const minutesOf = (ms: number): number => Math.round(ms / 60_000);

/** The plain words for a race the watch stopped. */
export function raceStallReason(ms: number = raceStallMs): string {
  const span = ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 100) / 10} seconds`;
  return `The race made no progress for ${span}`;
}

/**
 * A race's progress watch: `touch` on every model call answered and every run
 * scored; `stalled` once none came for the watch's length. `pollMs` is how
 * often to look, never longer than `EVAL_POLL_MS`.
 */
export function raceWatch(): { touch(): void; stalled(): boolean; reason: string; pollMs: number } {
  const ms = raceStallMs;
  let last = Date.now();
  return {
    touch: () => {
      last = Date.now();
    },
    stalled: () => Date.now() - last >= ms,
    reason: raceStallReason(ms),
    pollMs: Math.max(25, Math.min(EVAL_POLL_MS, Math.floor(ms / 4))),
  };
}

/**
 * The stopped races that count against an adapter (Dec 5): not one the
 * engine stopped itself (`cause: 'engine'`, a race that made no progress),
 * only those since he last asked for it to be raced (`asked`, an ISO time).
 */
export function countedStops(evs: LoraEvaluation[], asked = ''): number {
  return evs.filter((e) => e.status === 'stopped' && e.cause !== 'engine' && e.at > asked).length;
}

/** One sealed race of an adapter against its base: what it raced, what it cost and what came of it. */
export interface LoraEvaluation {
  at: string;
  /**
   * `passed`: the paired interval sits above zero; `failed`: it does not; `stopped`: the race did not finish;
   * `inconclusive` (Dec 8): neither side solved any sealed task, so the exam could not tell them apart. An
   * inconclusive race is neither a win nor a loss: the adapter may race again, on an arena it has not raced.
   */
  status: 'passed' | 'failed' | 'stopped' | 'inconclusive' | 'partial';
  reason: string | null;
  /** The train (kind `eval`) the race held. */
  train: string;
  /**
   * Each arena raced: the sealed hash Beagle used, the arena's sealed uses after this one, and the tasks both
   * sides finished (0 when the hash had changed); since Dec 12 also how long its race took and the paired
   * scores of its tasks, so a partial race is judged with the arenas raced on a later night.
   */
  arenas: Array<{ id: string; hash: string | null; uses: number; tasks: number; ms?: number; scores?: { mine: number[]; theirs: number[] } }>;
  sealed: Interval | null;
  baseSealed: Interval | null;
  vsBase: { diff: number; lo: number; hi: number } | null;
  credits: number;
  /** The graduate it made, once `graduate()` made one. */
  graduate: string | null;
  /**
   * What it raced (Stage 5): `base`, or a bred child's parent, by its LoRA id. `baseSealed` and
   * `vsBase` are then the parent's score and the paired difference against the parent. Absent on a
   * record from before, which raced the base.
   */
  against?: string;
  /** `engine`: a stop the engine made itself (the race made no progress), which never counts against the adapter (Dec 5). */
  cause?: 'engine';
  /**
   * Why it raced fewer arenas than it might have (Dec 12): it was significantly behind its rival (the
   * paired interval wholly below zero), which fails it at once, or the night's time for sealed races
   * was spent, which leaves it `partial`. Absent when it raced every one.
   */
  cut?: string;
  /** Every arena it was judged over (Dec 12): those raced tonight and those of the partial races before. */
  judgedOn?: string[];
  /** The exam tier it was judged on (Dec 18): `easy` when its data held out an easy arena, else `hard`. Absent on a record from before. */
  tier?: ArenaTier;
}

/** An adapter that cannot be scored now, and why; nothing was raced or spent. */
export class EvaluationRefused extends Error {
  override name = 'EvaluationRefused';
}

/** The arenas whose sealed splits stand in the school now, with their hashes: what a new LoRA's data is built without. */
function heldOutSplits(): Record<string, string> {
  const withSealed = new Set((openDb().prepare("SELECT DISTINCT arena FROM arena_tasks WHERE split = 'sealed'").all() as Array<{ arena: string }>).map((r) => r.arena));
  const out: Record<string, string> = {};
  for (const a of listArenas()) {
    if (a.sealedHash && withSealed.has(a.id) && (a.status === 'ready' || a.status === 'spent')) out[a.id] = a.sealedHash;
  }
  return out;
}

function putArena(info: ArenaInfo): void {
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(info.id, info.repo, JSON.stringify(info));
}

function runById(id: string): LoraRun | null {
  return loraRuns().find((r) => r.id === id) ?? null;
}

/** Puts `ev` on the LoRA's record, read afresh, replacing an evaluation of the same train. */
function keepEvaluation(id: string, ev: LoraEvaluation): void {
  const run = runById(id);
  if (!run) return;
  run.evaluations = [...(run.evaluations ?? []).filter((e) => e.train !== ev.train), ev];
  writeRun(run);
}

const iso = (ms: number) => new Date(ms).toISOString();
const two = (x: number) => x.toFixed(2);
const reasonOf = (s: AbortSignal): string => (s.reason instanceof Error ? s.reason.message : String(s.reason ?? 'stopped'));
const usesLine = (arenas: ArenaInfo[]) => arenas.map((a) => `${a.id}: ${a.sealedUses} of ${SEALED_USES} sealed uses`).join('; ');

/**
 * The arenas `run` may be scored on (ruling 25): those whose sealed split
 * its data was built without and that still hold that split unchanged
 * (`sealedHash` as recorded), ready or spent. Throws `EvaluationRefused`
 * when there are none, or when every one of them is spent.
 */
function scoringArenas(run: LoraRun): ArenaInfo[] {
  const eligible = tierArenas(run);
  if (eligible.length === 0 && runTier(run) === 'easy') {
    throw new EvaluationRefused("Its data held out the easy exam tier, and no easy arena it held out still stands unchanged, so there is nothing sealed to score it on; it is never raced on the hard tier in their place");
  }
  if (eligible.length === 0) throw new EvaluationRefused("No arena's sealed tasks were held out of its data and still stand unchanged, so there is nothing sealed to score it on");
  const usable = eligible.filter((a) => a.status !== 'spent' && a.sealedUses < SEALED_USES);
  if (usable.length === 0) {
    throw new EvaluationRefused(`sealed set spent: ${usesLine(eligible)}; no adapter is scored on a spent split until he rebuilds the arena`);
  }
  // an arena whose sealed split could not tell it from its rival (Dec 8) is never raced again by it: the same
  // tasks would spend another sealed use for the same 0 against 0, night after night
  const told = untold(run);
  const fresh = usable.filter((a) => !told.has(`${a.id}\n${a.sealedHash}`));
  if (fresh.length === 0) {
    throw new EvaluationRefused(`Neither it nor its rival solved any sealed task of ${usable.map((a) => a.id).join(', ')}, so the exam could not tell them apart there; it is not raced on those tasks again and waits for an arena it has not raced`);
  }
  return fresh;
}

/**
 * The arenas `run`'s data held out that still stand unchanged (ready or spent), of the tier it is judged on
 * (`runTier`, Dec 18). An adapter judged on the easy tier is never raced on the hard one, even once its easy
 * arenas are spent, told nothing, changed or gone: `scoringArenas` then refuses it.
 */
function tierArenas(run: LoraRun): ArenaInfo[] {
  const held = run.sealedArenas ?? {};
  const tier = runTier(run);
  return Object.keys(held)
    .sort()
    .map((id) => arenaInfo(id))
    .filter((a): a is ArenaInfo => a !== null && (a.status === 'ready' || a.status === 'spent') && a.sealedHash !== null && a.sealedHash === held[a.id] && tierOf(a) === tier);
}

/**
 * The tier `run` is judged on (Dec 18), fixed by the data it was built without: the easy tier when its
 * `sealedArenas` names an easy arena (by the arena's row, or its `easy-` id when the row is gone), else
 * the hard tier, as every adapter was judged before. A tier an earlier evaluation recorded is kept.
 */
export function runTier(run: Pick<LoraRun, 'sealedArenas' | 'evaluations'>): ArenaTier {
  const recorded = (run.evaluations ?? []).find((e) => e.tier)?.tier;
  if (recorded) return recorded;
  return Object.keys(run.sealedArenas ?? {}).some((id) => id.startsWith('easy-') || tierOf(arenaInfo(id)) === 'easy') ? 'easy' : 'hard';
}

/**
 * Each arena and sealed hash `run` is not raced on again, as `id\nhash`: those an inconclusive race was
 * scored on (Dec 8), and those a partial race raced (Dec 12), which wait to be judged with the rest.
 */
function untold(run: LoraRun): Set<string> {
  return new Set((run.evaluations ?? []).filter((e) => e.status === 'inconclusive' || e.status === 'partial').flatMap((e) => e.arenas.filter((a) => a.tasks > 0).map((a) => `${a.id}\n${a.hash}`)));
}

/** `run`'s partial races since its last inconclusive one (Dec 12): their arenas are judged with the next race's. */
function pendingPartials(run: LoraRun): LoraEvaluation[] {
  const evs = run.evaluations ?? [];
  let from = 0;
  evs.forEach((e, i) => {
    if (e.status === 'inconclusive') from = i + 1;
  });
  return evs.slice(from).filter((e) => e.status === 'partial');
}

/**
 * The arenas of `run`'s pending partial races, with their paired scores (Dec 12): only those whose sealed
 * split still stands as it was raced; an arena rebuilt since has other sealed tasks, so its old scores go.
 */
function pendingScores(run: LoraRun): Array<{ id: string; mine: number[]; theirs: number[] }> {
  return pendingPartials(run).flatMap((e) =>
    e.arenas.filter((a) => a.tasks > 0 && a.scores && a.hash !== null && arenaInfo(a.id)?.sealedHash === a.hash).map((a) => ({ id: a.id, mine: [...a.scores!.mine], theirs: [...a.scores!.theirs] })),
  );
}

/**
 * Whether `run`'s sealed races are over (Dec 8): it has a scored one (passed or failed), or an inconclusive
 * one and no arena it may be scored on that it has not raced. A stopped race settles nothing.
 */
export function raceSettled(run: LoraRun): boolean {
  const evs = run.evaluations ?? [];
  if (evs.some((e) => e.status === 'passed' || e.status === 'failed')) return true;
  // a partial race (Dec 12) waits to be judged with the arenas it did not reach
  if (pendingPartials(run).length > 0) return false;
  if (!evs.some((e) => e.status === 'inconclusive')) return false;
  try {
    scoringArenas(run);
    return false;
  } catch {
    return true;
  }
}

/** Where the concurrency a sealed race set aside is kept until it is put back: `<school>/ctl/beagle-concurrency.json`. */
export function concurrencyMarker(): string {
  return join(paths().school, 'ctl', 'beagle-concurrency.json');
}

function putConcurrencyBack(b: BeagleApi, previous: string | null): void {
  if (previous !== null) b.store.open().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('concurrency', ?)").run(previous);
  else b.store.open().prepare("DELETE FROM settings WHERE key = 'concurrency'").run();
  rmSync(concurrencyMarker(), { force: true });
}

function markedConcurrency(): { previous: string | null } | null {
  try {
    const d = JSON.parse(readFileSync(concurrencyMarker(), 'utf8')) as { previous?: unknown };
    return { previous: typeof d.previous === 'string' ? d.previous : null };
  } catch {
    return null;
  }
}

/**
 * Sets Beagle's concurrency to one run at a time for a sealed race, so the
 * one server swaps between adapter and base per run, not per turn; returns
 * the restore. What it set aside is written under ctl first, so an engine
 * that stops mid-race has it put back at the next start
 * (`restoreBeagleConcurrency`).
 */
export function oneRunAtATime(b: BeagleApi): () => void {
  const row = b.store.open().prepare("SELECT value FROM settings WHERE key = 'concurrency'").get() as { value: string } | undefined;
  // a marker an earlier crash left holds the value from before that race: it stays the one to put back
  const previous = markedConcurrency()?.previous ?? row?.value ?? null;
  mkdirSync(join(concurrencyMarker(), '..'), { recursive: true });
  writeAtomic(concurrencyMarker(), JSON.stringify({ previous }) + '\n');
  b.store.open().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('concurrency', ?)").run(JSON.stringify(VOYAGE.concurrency));
  return () => {
    try {
      putConcurrencyBack(b, previous);
    } catch (err) {
      console.error("palimpsest: Beagle's concurrency could not be put back:", err);
    }
  };
}

/** At engine start: puts back the Beagle concurrency a sealed race set aside when the engine stopped mid-race. Answers whether there was one. */
export async function restoreBeagleConcurrency(): Promise<boolean> {
  const mark = markedConcurrency();
  if (!mark) {
    rmSync(concurrencyMarker(), { force: true });
    return false;
  }
  putConcurrencyBack(await loadBeagle(), mark.previous);
  return true;
}

/**
 * The instructions of both genomes in a sealed race: none, so Beagle's
 * system turn is the training's (`editSystem`, which leaves the instructions
 * empty) and a graduate's market turn (grad-work.ts) word for word. Until
 * Dec 5 they were GRADUATE_INSTRUCTIONS, whose "Say plainly what you changed"
 * the adapter never saw in training and which pulls against "Reply with JSON only."
 */
export const RACE_INSTRUCTIONS = '';

export function raceGenome(id: string, model: string, tools: string[]): BeagleGenome {
  return { id, name: id === BASE_GENOME ? 'The base model' : `Adapter ${id}`, model, instructions: RACE_INSTRUCTIONS, tools: [...tools], workflow: { shape: 'single' }, memory: { examples: 0 } };
}

function trainCredits(loraId: string): number {
  return Math.round(creditEntries(loraId).filter((r) => r.kind === 'train').reduce((n, r) => n + r.credits, 0) * 1e6) / 1e6;
}

function putTrain(kind: 'train.started' | 'train.paused' | 'train.ended', t: TrainState, extra: object): void {
  openDb().prepare('INSERT OR REPLACE INTO trains (id, kind, status, json) VALUES (?, ?, ?, ?)').run(t.id, t.kind, t.status, JSON.stringify(t));
  const data = { train: structuredClone(t), ...extra };
  record(kind, data);
  emit(kind, structuredClone(data));
}

let evaluating = false;

/** What `mine` against `theirs` says (ruling 25, Dec 8): passed, failed or inconclusive, with its intervals and reason. */
function verdict(mine: number[], theirs: number[], changed: string[], oppWord: string): Pick<LoraEvaluation, 'status' | 'reason' | 'sealed' | 'baseSealed' | 'vsBase'> {
  if (mine.length === 0) {
    return {
      status: 'failed',
      reason: changed.length ? `The sealed tasks of ${changed.join(', ')} changed since its data was built, so nothing was scored` : `No sealed task was finished by both the adapter and its ${oppWord}`,
      sealed: null,
      baseSealed: null,
      vsBase: null,
    };
  }
  const sealed = ci(mine, 1);
  const baseSealed = ci(theirs, 1);
  const vsBase = pairedCi(mine, theirs, 1);
  const won = vsBase.lo > 0;
  // 0 against 0 on every task (Dec 8): the exam said nothing about either, so it is no loss
  const blank = mine.every((x) => x === 0) && theirs.every((x) => x === 0);
  return {
    status: won ? 'passed' : blank ? 'inconclusive' : 'failed',
    reason: won
      ? null
      : blank
        ? `Neither the adapter nor its ${oppWord} solved any sealed task; the exam could not tell them apart (0 of ${mine.length} each), so this race counts neither for nor against it, and it may race again on an arena it has not raced`
        : `The adapter did not beat its ${oppWord} on the sealed tasks: the paired difference was ${two(vsBase.diff)} [${two(vsBase.lo)}, ${two(vsBase.hi)}] over ${mine.length} sealed tasks (adapter ${two(sealed.value)} against ${oppWord} ${two(baseSealed.value)}), and it graduates only when the whole interval is above zero`,
    sealed,
    baseSealed,
    vsBase,
  };
}

/** How long arena `id`'s last sealed race took for an adapter of base `base` (Dec 12), or null when none is known. */
function lastArenaMs(id: string, base: string): number | null {
  let best: { at: string; ms: number } | null = null;
  for (const r of loraRuns()) {
    if (!onBase(r, base)) continue;
    for (const e of r.evaluations ?? []) {
      for (const a of e.arenas) {
        if (a.id === id && typeof a.ms === 'number' && (!best || e.at > best.at)) best = { at: e.at, ms: a.ms };
      }
    }
  }
  return best?.ms ?? null;
}

/**
 * Scores a trained adapter against its base (ruling 25): one `sealedRace()`
 * per arena whose sealed split its data was built without (unchanged since,
 * and not spent), the adapter genome against the base genome with the same
 * single-shape instructions. Each race spends one sealed use of its arena,
 * as its first model call is made (the row and its ledger entry in one
 * write); a race stopped before that spends nothing. The tenth use spends
 * the split, and an arena with none left refuses with "sealed set spent".
 *
 * It holds the graduates' server, not the machine: the adapter and the base
 * alone (`mlx:base`, ruling 26's fence) are served in turn behind the heavy
 * gate, as a train of kind `eval` that every other train waits for. It is
 * refused while a heavy train holds the machine, and a heavy train that
 * takes it during the race stops it: a call the machine refused is never
 * scored. The stop file, the switch, a gate loss or a failed call stop it
 * the same way. Every call is charged `train` to the city under the LoRA.
 *
 * Throws `EvaluationRefused` (nothing raced, nothing spent) when it cannot
 * start; otherwise resolves with the evaluation, also kept on the LoRA's
 * record. It graduates nothing: `graduate()` does.
 */
export async function evaluateAdapter(loraId: string, now: number = Date.now(), o: { against?: string } = {}): Promise<LoraEvaluation> {
  if (evaluating) throw new EvaluationRefused('An adapter is already being scored');
  evaluating = true;
  try {
    return await evaluate(loraId, now, o.against ?? null);
  } finally {
    evaluating = false;
  }
}

async function evaluate(loraId: string, now: number, against: string | null): Promise<LoraEvaluation> {
  const mlx = await import('../market/mlx.js');
  const canStart = (): void => {
    if (!getSettings().school.enabled) throw new EvaluationRefused('The Institute is off');
    const down = mlx.heavyRunning();
    if (down) throw new EvaluationRefused(`The adapter is not scored while ${down} runs: the graduates' server stays down until it ends`);
    if (liveTrains().length > 0) throw new EvaluationRefused('A train is already running');
  };
  canStart();
  const run = runById(loraId);
  const trained = run ? trainedAdapter(loraId) : null;
  const over = run?.status === 'trained' ? overBound(run) : null;
  if (over) throw new EvaluationRefused(`${loraId} is not raced and no sealed use is spent: ${over}`);
  if (!run || !trained) throw new EvaluationRefused(`${loraId} is not a trained adapter, so it is not scored`);
  if (!adapterFinite(trained.file)) throw new EvaluationRefused(`${loraId}'s weights are not finite numbers (its train diverged), so it is not raced and no sealed use is spent`);
  // a bred child races its parent adapter (Stage 5), which must be as servable as the child
  if (against !== null) {
    const opp = against === loraId ? null : trainedAdapter(against);
    if (!opp || !adapterFinite(opp.file)) throw new EvaluationRefused(`${against}, the parent it races, is not a trained adapter with finite weights, so nothing is raced and no sealed use is spent`);
    if (opp.base !== trained.base) throw new EvaluationRefused(`${against}, the parent it races, is on another base, so nothing is raced and no sealed use is spent`);
  }
  const oppId = against ?? BASE_GENOME;
  const oppWord = against === null ? 'base' : 'parent';
  // each adapter races over its own base (Dec 7): base A as always, another base from its own folder
  const baseId = trained.base;
  if (!baseReadyOf(baseId)) throw new EvaluationRefused(baseId === 'a' ? 'The base model is not downloaded' : `Base ${baseId.toUpperCase()} (${baseSpec(baseId)?.label ?? baseId}) is not on disk`);
  // the exam tier it is judged on (Dec 18): the easy tier when its data held out an easy arena
  const tier: ArenaTier = runTier(run);
  // a partial race (Dec 12) whose arenas left are all raced, spent or rebuilt is judged now over what it raced
  const prior = pendingScores(run);
  let left: ArenaInfo[];
  try {
    left = scoringArenas(run);
  } catch (err) {
    if (!(err instanceof EvaluationRefused) || prior.length === 0) throw err;
    left = [];
  }
  /** Judges the partial races' arenas with no race tonight (Dec 12): nothing is left that it may race. */
  const judgeNow = (why: string): LoraEvaluation => {
    const v = verdict(prior.flatMap((x) => x.mine), prior.flatMap((x) => x.theirs), [], oppWord);
    const judgedOn = [...new Set(prior.map((x) => x.id))];
    const ev: LoraEvaluation = { at: iso(now), ...v, train: `judged-${randomUUID().slice(0, 8)}`, arenas: [], credits: 0, graduate: null, judgedOn, tier, ...(against !== null ? { against } : {}) };
    if (ev.status !== 'passed') ev.reason = `${ev.reason}. Judged over ${judgedOn.join(', ')}, raced on earlier nights: ${why}`;
    keepEvaluation(loraId, ev);
    return structuredClone(ev);
  };
  if (left.length === 0) return judgeNow('no arena is left to race');
  // the night's time for sealed races (Dec 12): EVAL_BUDGET_MS, or the window less what the lessons and a LoRA train need
  const windowEndsAt = evalWindowEnd ? evalWindowEnd(now) : (await import('./breeding.js')).windowEnd(now);
  const budget = Math.min(evalBudgetMs, windowEndsAt - now - EVAL_RESERVE_MS);
  if (budget <= 0) {
    throw new EvaluationRefused(
      `No sealed race starts tonight: ${minutesOf(Math.max(0, windowEndsAt - now))} minutes are left of the window, and ${minutesOf(EVAL_RESERVE_MS)} are kept for the lessons and a LoRA train; it waits for the next night`,
    );
  }
  // the first arena always races once it starts, so a night whose window cannot hold its own last race is refused (Dec 12)
  const firstMs = lastArenaMs(left[0].id, baseId);
  if (firstMs !== null && firstMs > budget) {
    throw new EvaluationRefused(
      `No sealed race starts tonight: ${left[0].id} took ${minutesOf(firstMs)} minutes when it was last raced, and ${minutesOf(budget)} are left for sealed races tonight before the lessons and a LoRA train; it waits for the next night`,
    );
  }
  const g = await readGate('heavy', now);
  if (!g.ok) throw new EvaluationRefused(g.reason ?? 'the gate closed');
  canStart();
  // a heavy base (B, C) is raced only once there is room for it, as its train is (rotation.ts `prepareHeavy`)
  if (baseSpec(baseId)?.heavy) {
    const why = await (await import('./rotation.js')).prepareHeavy();
    if (why) throw new EvaluationRefused(`Base ${baseId.toUpperCase()} is not raced now: ${why}`);
    canStart();
  }

  const b = await loadBeagle();
  const usable = scoringArenas(run);
  if (usable.some((a) => !b.arenas.arenaIds().includes(a.id))) await registerArenas();
  const held = run.sealedArenas ?? {};
  const raced = usable.filter((a) => b.arenas.arenaIds().includes(a.id) && b.race.sealedHash(a.id) === held[a.id]);
  if (raced.length === 0) {
    // a partial race waiting on arenas it can no longer race is judged over what it raced (Dec 12), never refused every night
    if (prior.length > 0) return judgeNow("no arena left to race holds the same sealed split in Beagle's store");
    throw new EvaluationRefused("No arena it may be scored on holds the same sealed split in Beagle's store");
  }
  canStart();

  const t0 = Date.now();
  const clock = () => now + (Date.now() - t0);
  const ctl = new AbortController();
  const train: TrainState = { id: `train-eval-${randomUUID().slice(0, 8)}`, kind: 'eval', status: 'running', reason: null, startedAt: iso(now), endedAt: null, seconds: 0, steps: null, credits: 0 };
  const lora = { id: loraId };
  /** No call answered and no run scored for the watch's length stops the race as the engine's own stop (Dec 5). */
  const watch = raceWatch();
  let stalled = false;
  /** The arenas whose use this evaluation spent, as the table holds them after it. */
  const spent: ArenaInfo[] = [];
  /** The arena whose race is under way and has not yet spent its use: its first model call spends it. */
  let unspent: ArenaInfo | null = null;
  /**
   * Spends one sealed use of `a` (ruling 25), the row and its ledger entry in
   * one write, so the table and the replay always agree. Called as the race's
   * first model call is made: from then on the sealed tasks may have been shown.
   */
  const spendUse = (a: ArenaInfo): void => {
    const db = openDb();
    db.exec('SAVEPOINT sealed_use');
    try {
      const fresh = arenaInfo(a.id) ?? a;
      const uses = fresh.sealedUses + 1;
      const next: ArenaInfo = { ...fresh, sealedUses: uses, status: uses >= SEALED_USES ? 'spent' : fresh.status };
      putArena(next);
      // the train as it runs, carrying the arena whole: replay folds it as it folds every school entry's arenas
      record('train.started', { train: structuredClone(train), lora, arenas: [structuredClone(next)], sealedUse: next.id });
      db.exec('RELEASE sealed_use');
      spent.push(next);
    } catch (err) {
      db.exec('ROLLBACK TO sealed_use');
      db.exec('RELEASE sealed_use');
      throw err;
    }
  };
  const unhold = holdTrain(train, (reason) => ctl.abort(reason));
  const unregister = registerAbort(() => ctl.abort(TURNED_OFF_REASON));
  // the base alone is served only when the base is what it races
  const releaseBase = against === null ? mlx.serveBase(baseId) : () => {};
  const restore = oneRunAtATime(b);
  const creditsBefore = trainCredits(loraId);
  const inner = schoolDriver({ voyageId: loraId, designer: getSettings().school.designer, signal: ctl.signal, now: clock, kind: 'train' });
  const driver: BeagleDriver = async (provider, name, turns, call) => {
    // a race stopped before its first call spends nothing
    if (ctl.signal.aborted) throw new Error(reasonOf(ctl.signal));
    if (unspent) {
      const a = unspent;
      unspent = null;
      spendUse(a);
    }
    try {
      const reply = await inner(provider, name, turns, call);
      watch.touch();
      // each model call answered in the race, as the school screen's pulse on the adapter (shown, never recorded)
      emit('race.call', { lora, train: { id: train.id, kind: train.kind } });
      return reply;
    } catch (err) {
      // a call the machine could not answer (a heavy train took it, the server failed) is never scored as the model's miss;
      // a call that ran out of time is: the racer wrote past the time a call has (Dec 9: Devstral, writing a whole file from nothing,
      // ran one call past five minutes and its race was stopped unscored), and Beagle scores that one task a no-answer and goes on
      if (!(err instanceof b.models.LimitError) && !mlx.ranOutOfTime(err) && !ctl.signal.aborted) ctl.abort(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };
  useDriver(driver);
  /** The stop file, the switch and a heavy train, read without waiting: any of them stops the evaluation. */
  const checkNow = (): boolean => {
    if (ctl.signal.aborted) return true;
    if (existsSync(paths().stop)) ctl.abort('The stop file is set.');
    else if (!getSettings().school.enabled) ctl.abort(TURNED_OFF_REASON);
    else if (mlx.heavyRunning()) ctl.abort(`${mlx.heavyRunning()} took the machine`);
    return ctl.signal.aborted;
  };
  /**
   * The runs of the sealed race under way, read from Beagle's store (Beagle's `sealedRace` has no per-run
   * callback): each new one is a `race.task` for the school's map (shown, never recorded) and progress for
   * the watch. Read only, one small query a poll.
   */
  const store = b.store.open();
  const runsOf = { all: 0, done: 0 };
  for (const a of raced) {
    runsOf.all += 2 * (store.prepare("SELECT COUNT(*) AS n FROM tasks WHERE arena = ? AND split = 'sealed'").get(b.arenas.dataOf(a.id)) as { n: number }).n;
  }
  let racing: { arena: string; known: Set<string>; voyage: string | null; seen: Set<string> } | null = null;
  const sealedVoyagesOf = (arena: string): string[] => (store.prepare("SELECT id FROM voyages WHERE status = 'sealed' AND arena = ?").all(arena) as Array<{ id: string }>).map((r) => r.id);
  const readRuns = (): void => {
    const r = racing;
    if (!r) return;
    try {
      r.voyage ??= sealedVoyagesOf(r.arena).find((id) => !r.known.has(id)) ?? null;
      if (!r.voyage) return;
      const rows = store.prepare('SELECT genome, task, score FROM runs WHERE voyage = ? AND generation = -1 ORDER BY at, rowid').all(r.voyage) as Array<{ genome: string; task: string; score: number }>;
      for (const x of rows) {
        const key = `${x.genome}\n${x.task}`;
        if (r.seen.has(key)) continue;
        r.seen.add(key);
        runsOf.done++;
        watch.touch();
        emit('race.task', { lora, train: { id: train.id, kind: train.kind }, arena: r.arena, genome: x.genome, task: x.task, score: x.score, tasks: { done: runsOf.done, of: runsOf.all } });
      }
    } catch (err) {
      // the map's steps are a reading, never a reason to stop the race
      console.error("palimpsest: the sealed race's runs could not be read:", err);
    }
  };
  let lastGate = Date.now();
  const timer = setInterval(() => {
    if (checkNow()) return;
    readRuns();
    if (watch.stalled()) {
      stalled = true;
      ctl.abort(watch.reason);
      return;
    }
    if (Date.now() - lastGate >= GATE.pollMs) {
      lastGate = Date.now();
      void readGate('heavy', clock()).then(
        (gs) => {
          if (!gs.ok && !ctl.signal.aborted) ctl.abort(gs.reason ?? 'the gate closed');
        },
        (err: unknown) => {
          if (!ctl.signal.aborted) ctl.abort(`the gate could not be read: ${err instanceof Error ? err.message : String(err)}`);
        },
      );
    }
  }, watch.pollMs);
  timer.unref?.();

  const arenas: LoraEvaluation['arenas'] = [];
  const mine: number[] = [];
  const theirs: number[] = [];
  const changed: string[] = [];
  let stop: string | null = null;
  const usesOf = (id: string) => spent.find((x) => x.id === id)?.sealedUses ?? arenaInfo(id)?.sealedUses ?? 0;
  /** The arenas raced to the end so far, of those it may be scored on: the race's steps, shown live on the school screen. */
  let racedDone = 0;
  /** Why it stopped short of the arenas it might have raced (Dec 12). */
  let cut: string | null = null;
  /** Whether that was a significant loss (final) rather than the night's time (partial). */
  let lost = false;
  /** The longest an arena raced in this evaluation took (Dec 12): what the next one is expected to take when its own last race is not known. */
  let longest = 0;
  /** What its partial races before tonight raced (Dec 12), judged with tonight's arenas. */
  const priorMine = prior.flatMap((x) => x.mine);
  const priorTheirs = prior.flatMap((x) => x.theirs);
  /** The arenas after `i` that this evaluation did not race, in words. */
  const notRaced = (i: number): string => {
    const rest = raced.slice(i).map((x) => x.id);
    return `${rest.join(', ')} ${rest.length === 1 ? 'was' : 'were'} not raced`;
  };
  const raced1 = (by = 1): void => {
    racedDone += by;
    train.steps = { done: racedDone, of: raced.length, lost: 0, optimizerReset: false };
    emit('train.progress', { lora, train: { id: train.id, kind: train.kind, steps: { ...train.steps } } });
  };
  try {
    putTrain('train.started', train, { lora, arenas: [] });
    raced1(0);
    for (const [i, a] of raced.entries()) {
      // read between races too: a stop that comes before an arena's race leaves its uses untouched
      if (checkNow()) {
        stop = reasonOf(ctl.signal);
        break;
      }
      const finished = arenas.map((x) => x.id);
      if (finished.length > 0) {
        // significantly behind its rival over everything raced (Dec 12): the paired interval wholly below zero fails it at
        // once, and no further sealed use is spent on it. A deficit that is not significant races on.
        const allMine = [...priorMine, ...mine];
        const allTheirs = [...priorTheirs, ...theirs];
        if (allMine.length > 0 && pairedCi(allMine, allTheirs, 1).hi < 0) {
          cut = `It was significantly behind its ${oppWord} after ${[...new Set([...prior.map((x) => x.id), ...finished])].join(', ')}, so ${notRaced(i)} and no further sealed use was spent on it`;
          lost = true;
          break;
        }
        // the night's time for sealed races (Dec 12): the rest of the window is the lessons' and the LoRA's. Another arena
        // starts only when it would end inside that time, by its own last race when one is known, else the longest raced
        // tonight: an arena under way is never cut, and on Dec 12 Devstral's arenas took up to 120 minutes
        const elapsed = Date.now() - t0;
        const own = lastArenaMs(a.id, baseId);
        if (elapsed + (own ?? longest) > budget) {
          const why = own !== null ? `${a.id} took ${minutesOf(own)} minutes when it was last raced` : `its longest arena took ${minutesOf(longest)}`;
          cut = `The night's time for sealed races (${minutesOf(budget)} minutes) was spent after ${finished.join(', ')} (${minutesOf(elapsed)} minutes in, and ${why}, so another would end past it); ${notRaced(i)}, so the night keeps its time for the lessons and the LoRA, and the rest race on a later night`;
          break;
        }
      }
      const fresh = arenaInfo(a.id) ?? a;
      if (fresh.status === 'spent' || fresh.sealedUses >= SEALED_USES) continue;
      const tools = b.arenas.getArena(a.id).tools.map((t) => t.name);
      unspent = fresh;
      racing = { arena: a.id, known: new Set(sealedVoyagesOf(a.id)), voyage: null, seen: new Set() };
      let r: Awaited<ReturnType<typeof b.race.sealedRace>>;
      const arenaBegan = Date.now();
      try {
        r = await b.race.sealedRace(a.id, [raceGenome(loraId, `mlx:${loraId}`, tools), against === null ? raceGenome(BASE_GENOME, mlx.baseRef(baseId), tools) : raceGenome(against, `mlx:${against}`, tools)], { signal: ctl.signal, seed: 1 });
      } finally {
        unspent = null;
        // the last runs of the race, read before the next one begins
        readRuns();
        racing = null;
      }
      const took = Date.now() - arenaBegan;
      longest = Math.max(longest, took);
      const ours = r.perTask[loraId] ?? {};
      const base = r.perTask[oppId] ?? {};
      const tasks = Object.keys(ours).filter((t) => t in base).sort();
      if (!r.complete) {
        arenas.push({ id: a.id, hash: r.hash, uses: usesOf(a.id), tasks: 0 });
        stop = ctl.signal.aborted ? reasonOf(ctl.signal) : (r.reason ?? 'the sealed race stopped');
        break;
      }
      // a split that changed since the data was built without it is not the one held out: it scores nothing
      if (r.hash !== held[a.id] || r.hash !== a.sealedHash) {
        changed.push(a.id);
        arenas.push({ id: a.id, hash: r.hash, uses: usesOf(a.id), tasks: 0 });
        raced1();
        continue;
      }
      arenas.push({ id: a.id, hash: r.hash, uses: usesOf(a.id), tasks: tasks.length, ms: took, scores: { mine: tasks.map((t) => ours[t]), theirs: tasks.map((t) => base[t]) } });
      for (const t of tasks) {
        mine.push(ours[t]);
        theirs.push(base[t]);
      }
      raced1();
    }
  } catch (err) {
    stop = ctl.signal.aborted ? reasonOf(ctl.signal) : err instanceof Error ? err.message : String(err);
  } finally {
    clearInterval(timer);
    unregister();
    useDriver(null);
    releaseBase();
    restore();
  }
  const extra = { lora, arenas: spent.map((a) => structuredClone(arenaInfo(a.id) ?? a)) };

  const end = clock();
  const ev: LoraEvaluation = { at: iso(now), status: 'stopped', reason: null, train: train.id, arenas, sealed: null, baseSealed: null, vsBase: null, credits: 0, graduate: null, tier, ...(against !== null ? { against } : {}) };
  if (cut !== null && stop === null) {
    ev.cut = cut;
    // its steps are the arenas it raced
    train.steps = { done: racedDone, of: racedDone, lost: 0, optimizerReset: false };
  }
  if (stop !== null) {
    ev.reason = spent.length
      ? `${stop}. The sealed race stopped before it finished, and the uses its races began are spent (${usesLine(spent)}); it is not scored`
      : `${stop}. The sealed race stopped before its first call, so no sealed use was spent; it is not scored`;
    if (stalled) {
      ev.cause = 'engine';
      ev.reason += '. The engine stopped it, so this stop does not count against the adapter';
    }
  } else {
    // judged over tonight's arenas and those of its partial races before (Dec 12)
    const allMine = [...priorMine, ...mine];
    const allTheirs = [...priorTheirs, ...theirs];
    Object.assign(ev, verdict(allMine, allTheirs, changed, oppWord));
    if (prior.length) ev.judgedOn = [...new Set([...prior.map((x) => x.id), ...arenas.filter((x) => x.tasks > 0).map((x) => x.id)])];
    if (cut !== null && !lost) {
      // the night's time left arenas unraced: never a pass or a final loss, so the rest race on a later night
      ev.status = 'partial';
      const so = allMine.length ? ` So far the paired difference is ${two(ev.vsBase!.diff)} [${two(ev.vsBase!.lo)}, ${two(ev.vsBase!.hi)}] over ${allMine.length} sealed tasks; it is judged once every arena is raced` : '';
      ev.reason = `${cut}.${so}`;
    } else if (cut !== null) {
      ev.reason = `${ev.reason}. ${cut}`;
    }
  }
  ev.credits = Math.round((trainCredits(loraId) - creditsBefore) * 1e6) / 1e6;

  train.status = ev.status === 'stopped' ? 'paused' : 'done';
  train.reason = ev.status === 'stopped' ? stop : null;
  train.endedAt = iso(end);
  train.seconds = Math.max(0, Math.round((Date.now() - t0) / 1000));
  train.credits = ev.credits;
  if (train.status === 'paused') putTrain('train.paused', train, { ...extra, reason: train.reason, lost: 0 });
  else putTrain('train.ended', train, extra);
  unhold();
  keepEvaluation(loraId, ev);
  return structuredClone(ev);
}

/**
 * The short name of a base model for its graduates' names: the model's own
 * name, its version's dots dropped, each later word's first letter and its
 * size in billions, without the instruct, chat and quantization words.
 * `mlx-community/Qwen2.5-Coder-7B-Instruct-4bit` is `qwen25c7`.
 */
export function baseShort(repo: string): string {
  const name = (repo.split('/').pop() ?? repo).toLowerCase();
  const [first, ...rest] = name.split(/[-_]+/).filter(Boolean);
  let out = (first ?? '').replace(/[^a-z0-9]/g, '');
  for (const t of rest) {
    if (/^(instruct|chat|it|base|hf|mlx|gguf)$/.test(t) || /^\d+bits?$/.test(t) || /^q\d/.test(t) || /^(fp|bf)\d+$/.test(t)) continue;
    const size = /^(\d+(?:\.\d+)?)b$/.exec(t);
    out += size ? size[1].replace('.', '') : (t.replace(/[^a-z0-9]/g, '')[0] ?? '');
  }
  return out.slice(0, 24) || 'base';
}

/** Every graduate, oldest first; `agentId` is the agent it was hired as, once a firm has hired it. */
export function graduates(): Graduate[] {
  const rows = openDb().prepare('SELECT json FROM graduates').all() as Array<{ json: string }>;
  const out: Graduate[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.json) as Graduate);
    } catch {
      // a row that cannot be read is left out, never guessed at
    }
  }
  return out
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .map((g) => ({ ...g, agentId: storedAgent(g.id) ? g.id : (g.agentId ?? null) }));
}

/**
 * Graduates the LoRA `loraId` (ruling 25) when its sealed race against its
 * base (`evaluateAdapter`) puts the paired interval above zero: it becomes
 * `mlx:grad-<base short>-<n>`, a roster agent of origin `school` whose tower
 * is collegiate, stored and recorded as `graduate.made { graduate, arenas }`
 * and emitted as `graduate.made { graduate }` for the city. Null when it did
 * not beat its base (the evaluation on its record says why, with the
 * numbers) or the race stopped. A LoRA that already graduated answers its
 * graduate and is not raced again. Throws `EvaluationRefused` as
 * `evaluateAdapter` does.
 */
export async function graduate(loraId: string, now: number = Date.now(), o: { against?: string } = {}): Promise<Graduate | null> {
  const already = graduates().find((g) => g.loraId === loraId);
  if (already) return already;
  const ev = await evaluateAdapter(loraId, now, o);
  const run = runById(loraId);
  if (ev.status !== 'passed' || !ev.sealed || !ev.baseSealed || !ev.vsBase || !run) return null;
  const short = baseShort(run.base);
  const prefix = `grad-${short}-`;
  const n = 1 + graduates().reduce((m, g) => (g.id.startsWith(prefix) ? Math.max(m, Number(g.id.slice(prefix.length)) || 0) : m), 0);
  const id = `${prefix}${n}`;
  const used = ev.judgedOn ?? ev.arenas.filter((a) => a.tasks > 0).map((a) => a.id);
  const g: Graduate = {
    id,
    model: `mlx:${id}`,
    base: run.base,
    loraId,
    ...(run.bred ? { genomeId: run.bred.genome } : {}),
    ...(o.against ? { against: o.against } : {}),
    sealed: ev.sealed,
    baseSealed: ev.baseSealed,
    vsBase: ev.vsBase,
    examples: run.examples,
    arenas: used,
    at: iso(now),
    agentId: null,
  };
  openDb().prepare('INSERT OR REPLACE INTO graduates (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
  keepEvaluation(loraId, { ...ev, graduate: g.id });
  const arenas = used.map((a) => arenaInfo(a)).filter((a): a is ArenaInfo => a !== null);
  record('graduate.made', { graduate: structuredClone(g), arenas });
  emit('graduate.made', { graduate: structuredClone(g) });
  return structuredClone(g);
}

/**
 * The first line's LoRAs that are due a sealed race, the one to race first
 * first: of each base on disk (A as before, whatever its files), the newest
 * trained adapter that is not bred, has not graduated, has no settled race (`raceSettled`: an inconclusive one leaves it due while an arena it has not raced stands)
 * and is not held; then the newest by the end of its train (Dec 7: on Dec 6
 * base B's 14B adapter was never raced, as only A's newest was read).
 */
export function dueAdapters(): string[] {
  const done = new Set(graduates().map((g) => g.loraId));
  const due: Array<{ id: string; end: string; order: number }> = [];
  BASES.forEach((b, order) => {
    if (b.id !== 'a' && !baseReadyOf(b.id)) return;
    const t = trainedAdapter(undefined, b.id);
    if (!t || done.has(t.id)) return;
    const run = runById(t.id);
    if (!run || raceSettled(run) || run.evaluationHeld) return;
    due.push({ id: t.id, end: run.endedAt ?? run.createdAt, order });
  });
  return due.sort((x, y) => y.end.localeCompare(x.end) || x.order - y.order).map((d) => d.id);
}

/**
 * The first line's LoRA the tick would race tonight (`graduateDue`), or null when there is none
 * (`dueAdapters`' first). Stage 5's breeding races a screened child only when this is null, so a
 * night races at most once.
 */
export function firstLineDue(): string | null {
  return dueAdapters()[0] ?? null;
}

/** Said when a night races nothing, so a night with no race never passes in silence (Dec 7). */
export const NO_RACE = 'palimpsest: no sealed race tonight: no adapter is due a race';

/**
 * The tick's graduation: the first adapter `dueAdapters` names is raced once
 * against its own base (`graduate`), and at most one a night. A race that
 * stopped may be run again on a later night; a scored one never is. One
 * stopped too often is held (until he asks), and one refused tonight is
 * logged, and the next due is raced instead (a refusal races and spends
 * nothing). Null when nothing graduated; nothing due is logged too.
 */
export async function graduateDue(now: number = Date.now()): Promise<Graduate | null> {
  let refused = 0;
  for (const id of dueAdapters()) {
    const run = runById(id);
    if (!run) continue;
    const asked = run.evaluationAskedAt ?? '';
    const stops = countedStops(run.evaluations ?? [], asked);
    if (stops >= EVAL_RETRIES) {
      run.evaluationHeld = `Its sealed race stopped ${stops} times before it finished, so the Institute does not race it again on its own until he asks`;
      writeRun(run);
      continue;
    }
    try {
      return await graduate(id, now);
    } catch (err) {
      if (!(err instanceof EvaluationRefused)) throw err;
      // a refusal raced nothing and spent nothing: the next due is tried, so a newest refused every night never starves the rest
      console.error(`palimpsest: ${id} was not scored: ${err.message}`);
      refused++;
    }
  }
  if (refused === 0) console.error(NO_RACE);
  return null;
}

/** He asks for a held LoRA to be raced again (the school screen's route): the hold is lifted and the stops so far no longer count. */
export function askEvaluation(loraId: string, now: number = Date.now()): LoraRun | null {
  const run = runById(loraId);
  if (!run) return null;
  run.evaluationHeld = null;
  run.evaluationAskedAt = iso(now);
  writeRun(run);
  return run;
}
