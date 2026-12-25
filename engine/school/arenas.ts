/**
 * Arenas (Phase 4 ruling 20, Decision 8): races built from his own repos.
 * The build half: planted bugs (Task 19) and past changes (Task 20). The
 * race half (ruling 21, Task 21): `toBeagleArena()` turns a built arena into
 * a Beagle arena whose tools and grade run his own suite in fresh clones of
 * the arena base, and `registerArenas()` registers every ready one.
 *
 * A planted-bug arena is built only on his click, only for a connected repo
 * with the market on and a test command, and only while the heavy gate
 * holds. The build:
 *
 * 1. clones the repo's head into an arena base (`<runs>/arena-<id>/base`)
 *    and installs its dependencies there once, through the install egress
 *    (the repo's registries only); the egress is then closed and forgotten,
 *    so nothing after it has a proxy to reach;
 * 2. runs the repo's test command at the head in a fresh APFS clone of the
 *    base (the grading root, `<runs>/arena-<id>-grade`), with no proxy:
 *    it must pass (planted bugs only);
 * 3. plants up to ARENA.mutants one-line bugs in source files that are not
 *    tests (`mutate()`), and grades each in a fresh clone the same way: a
 *    bug the suite catches (a non-zero exit) is kept, one it passes (or one
 *    whose suite outlasts the mutant cap, `mutantCapMs`) is dropped; a bug
 *    whose file is a link or resolves outside the clone is never written
 *    (skipped); at most ARENA.keepPlanted kept;
 * 4. writes the kept bugs as tasks to `arena_tasks` and to Beagle's store
 *    (`putArena`, `putTasks`, with `Arena.data` the arena id), split by
 *    Beagle's `splitOf()`, and records `arena.built` with Beagle's
 *    `sealedHash` of the arena.
 *
 * A past-change arena (`buildPast`) is built the same way, with step 3
 * taken from his verified history (`verifiedChanges()`, ruling 23): each
 * change that touched source and tests (a rebase-merged PR whose parent is
 * the PR's own commit, not the branch before it, is skipped) is graded
 * twice in fresh clones of the base, read only from the mirror's objects:
 * at its parent with the change's test files applied (it must fail) and at
 * the change (it must pass). At most ARENA.keepPast kept. The head need
 * not pass: the grading cap comes from the first candidate run that passed
 * in full. A change whose parent or self has other dependency manifests or
 * lockfiles than the head is skipped with that reason, since the base
 * carries the head's install. Its task shows
 * the change's test diff and the failure, never the fix; `arena_tasks.ref`
 * is the PR number or the sha.
 *
 * Since Dec 5 (the breeding spec's Stage 4, arenas with power; `BuildState.version`
 * 2) a planted bug is kept only when a second grade fails the very same
 * tests, half the planted tasks name the bug's file (`namesFile`), every
 * task records how many tests ran so Vitest and pytest grades can see a
 * target pass (`scoreOf`), and a head suite within `ARENA.fastHeadMs`
 * widens the caps to `ARENA.fastMutants` tried and `ARENA.fastKeep` kept.
 * The one arena before it (Palimpsest's own, ~3,000 tests) scored the base
 * and a trained adapter 0 of 12 each, so it told them apart not at all.
 *
 * Every command runs through `execTool()` under the tool profile. A build
 * holds a train of kind `arena` (`holdTrain`) and is refused while any other
 * train runs, so the school runs one train at a time. It is recorded
 * `building` as it starts. The gate is read before each candidate and every
 * `GATE.pollMs` while a grade runs; a gate loss (or a gate that cannot be
 * read), the school turned off or `pauseAll` stops the grade in flight and
 * pauses the build (`arena.built` with status `paused`), and the next build
 * of that repo, or `resumeArenas()` on a later night, tries only the
 * candidates not yet tried. A build an engine crash left `building` is
 * paused at the next start (`pauseStrandedBuilds`). The wall time of each session is charged as
 * local `school` credits to the city.
 *
 * Since Dec 18 a planted arena may be of the easy exam tier (`ArenaInfo.tier`
 * `easy`; absent is hard, as every arena before): `buildEasy` builds it as
 * `buildPlanted` does, with its own seed and never on a line a task of the
 * repo's arenas holds, and each task names the broken file and shows
 * `EASY.window` numbered lines around the bug (`easyRegion`). Across 57
 * sealed hard tasks the 7B and 8B bases solved about one and every LoRA none,
 * so no adapter could show a paired win; the tick builds an easy arena with
 * no click for each repo with a hard one (`buildEasyDue`), and a LoRA whose
 * data held one out is judged on the easy tier (lora.ts `tierArenas`).
 *
 * What a build has tried lives in `<school>/arenas/<id>/state.json`; its
 * log in `<school>/arenas/<id>/log.jsonl`.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, lstatSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, normalize, posix, sep } from 'node:path';

import { localCredits } from '../../shared/credits.js';
import { denied, globRegex, poolOfModel } from '../../shared/market-rules.js';
import { ARENA, arenaRefusal, BUSY_REFUSAL, EASY, GATE, LESSONS, RACE_REFUSAL } from '../../shared/school-rules.js';
import type { ArenaInfo, ArenaTier, ModelRef, Repo, TrainState } from '../../shared/types.js';
import { openDb } from '../db.js';
import { getRunner } from '../exec.js';
import { paths } from '../home.js';
import { record } from '../ledger.js';
import { mirrorDir, mirrorReadEnv, syncMirror } from '../mirror.js';
import { charge, unattended } from '../market/budget.js';
import { CHECK_MS, parseNodeFailingTests } from '../guild/checks.js';
import { execFileTool, execTool, forgetRun, MAX_RETURN_BYTES, reapRun, type FileOp } from '../market/broker.js';
import { listAgents, toGenome } from '../market/firms.js';
import { startEgress, type Egress } from '../market/egress.js';
import { DEPENDENCY_FILES, installDeps, type RunContext } from '../market/install.js';
import { redact } from '../market/jobs.js';
import type { RunLogLine } from '../market/provider.js';
import { BASE_SCRATCH } from '../market/sandbox.js';
import { controlFiles, createBaseDir, engineGit, ENGINE_GIT_FLAGS, recordGitConfig, removeOwned, STALE_MARK } from '../market/worktree.js';
import { getRepo, listRepos } from '../repos.js';
import { getSettings } from '../settings.js';
import type { BeagleApi, BeagleArena, BeagleGenome, BeagleSplit, BeagleToolSpec } from './beagle-api.js';
import { loadBeagle } from './beagle.js';
import { isSourceFile, verifiedChanges, type VerifiedChange } from './history.js';
import { isTestFile } from '../audit/schema.js';
import { mutable, mutate, shuffled, type Mutant } from './mutants.js';
import { nightOf, registerAbort, TURNED_OFF_REASON } from './tick.js';
import { ENGINE_STOPPED_REASON, holdTrain, liveTrains, readGate, takeMachine } from './trainer.js';

/** What a planted task shows the agent: which tests fail and how, never where the bug is. */
export interface PlantedInput {
  kind: 'planted';
  repo: string;
  test: string;
  failing: string[];
  output: string;
  /**
   * The file the broken line is in, on the easier half of a build's tasks
   * since Dec 5 (`namesFile`): the task names the file, never the line.
   * Absent on the other half and on every task built before.
   */
  files?: string[];
  /**
   * On a task of the easy tier (Dec 18, `easyRegion`): `EASY.window` numbered lines of the broken file as
   * they are now, the bug among them at a seeded place. Absent on every hard task.
   */
  region?: EasyRegion;
}

/** The lines an easy task shows (Dec 18): `from` to `to`, 1-based and inclusive, each as `<n> | <line>`. */
export interface EasyRegion {
  from: number;
  to: number;
  text: string;
}

/** What a planted task's grade knows: the bug, and the tests it broke. */
export interface PlantedTruth extends Mutant {
  kind: 'planted';
  failing: string[];
  /**
   * How many tests ran (passed or failed) with the bug planted, by the
   * runner's own summary (`suiteCounts`); since Dec 5. A grade whose suite
   * runs at least as many and fails none of the targets sees the targets
   * pass, for runners that name no passing test (Vitest, pytest): `scoreOf`.
   */
  ran?: number;
}

/** What a past task shows the agent: the change's test diff and how it fails at the parent, never the fix. */
export interface PastInput {
  kind: 'past';
  repo: string;
  test: string;
  /** `git diff parent sha` of the change's test files. */
  tests: string;
  failing: string[];
  output: string;
}

/** What a past task's grade knows: the change, its files, and the fix (the change's diff of its other files). */
export interface PastTruth {
  kind: 'past';
  /** The verified ref: `pr:<n>`, `city:<jobId>` or `commit:<sha>`. */
  ref: string;
  sha: string;
  parent: string;
  testFiles: string[];
  sourceFiles: string[];
  failing: string[];
  fix: string;
  /** Every commit the change brought in (`git rev-list parent..sha`): a merge's inner commits with it. */
  commits: string[];
  /** How many tests ran at the parent with the change's tests (`PlantedTruth.ran`); since Dec 5. */
  ran?: number;
}

export interface ArenaTask {
  id: string;
  arena: string;
  split: BeagleSplit;
  /** The PR number or sha a past change came from (Task 20); null for a planted bug. */
  ref: string | null;
  input: PlantedInput | PastInput;
  truth: PlantedTruth | PastTruth;
}

/** `skipped`: the bug could not be planted safely (its file is a link, or resolves outside the clone). */
export type CandidateState = 'untried' | 'kept' | 'dropped' | 'skipped';

export interface Candidate {
  /** Stable within the arena: a hash of the file, line and planted text. */
  key: string;
  mutant: Mutant;
  state: CandidateState;
  failing: string[];
  output: string;
  /** How many tests ran with the bug planted (`suiteCounts`), on a kept candidate of a build since Dec 5. */
  ran?: number;
}

/** A verified change tried as a past task. */
export interface PastCandidate {
  key: string;
  change: VerifiedChange;
  testFiles: string[];
  sourceFiles: string[];
  /** The diffs, read from the base's objects when the change is planted as a candidate. */
  tests: string;
  fix: string;
  /** `git rev-list parent..sha`, 40 hex only. */
  commits?: string[];
  state: CandidateState;
  /** Why a candidate was skipped without grading (its dependencies moved), or null. */
  reason?: string | null;
  failing: string[];
  output: string;
  /** How many tests ran at the parent with its tests (`suiteCounts`), on a kept candidate of a build since Dec 5. */
  ran?: number;
}

interface BuildState {
  /** Absent in a planted build from before Task 20. */
  kind?: ArenaInfo['kind'];
  id: string;
  repo: string;
  sha: string | null;
  installed: boolean;
  headPassed: boolean;
  /**
   * The wall time of a full passing suite run, which sets each grade's cap:
   * the head's for planted bugs; for past changes, the first candidate run
   * that passed (the head is never required to pass). Null before one ran.
   */
  headMs?: number | null;
  candidates: Candidate[] | null;
  past?: PastCandidate[] | null;
  startedAt: string;
  /**
   * 2 for a build started since Dec 5 (Stage 4, arenas with power): its
   * kept planted bugs are each graded twice and kept only when both runs
   * fail the same tests (a flaky test is never a task's target); half its
   * planted tasks name the bug's file (`namesFile`); each task carries how
   * many tests ran (`ran`); and a planted build on a fast head suite
   * (`ARENA.fastHeadMs`) widens its caps to `ARENA.fastMutants` and
   * `ARENA.fastKeep`. Absent on a build from before, which resumes as it began.
   */
  version?: 2;
  /** The most bugs a planted build of version 2 plants, set when the head passes. */
  mutants?: number;
  /** The most bugs a planted build of version 2 keeps, set when the head passes. */
  keep?: number;
  /** `easy` on a build of the easy tier (Dec 18); absent on a hard one and every build before. */
  tier?: 'easy';
}

/** An arena's tier: `easy`, or `hard` when it carries none (every arena before Dec 18). */
export function tierOf(a: { tier?: ArenaTier } | null | undefined): ArenaTier {
  return a?.tier === 'easy' ? 'easy' : 'hard';
}

/** The model a build's wall time is charged under: local, sized 0 GB (no model runs). */
export const ARENA_BUILD_MODEL: ModelRef = 'mlx:arena-build';

/**
 * Each mutant's grade is cut at max(floor, factor x the head suite's wall
 * time) plus slack, never past CHECK_MS: a planted bug that makes the suite
 * hang is dropped quickly. Races grade at the full CHECK_MS (ruling 21).
 */
const MUTANT_CAP = { floorMs: 60_000, factor: 5, slackMs: 10_000 };
const MUTANT_CAP_DEFAULT = { ...MUTANT_CAP };

/** Replaces the mutant cap's floor and slack (tests); null restores them. */
export function setMutantCap(o: { floorMs: number; slackMs: number } | null): void {
  Object.assign(MUTANT_CAP, o ?? MUTANT_CAP_DEFAULT);
}

/** How long one mutant's grade may run, from the head suite's wall time. */
export function mutantCapMs(headMs: number | null | undefined): number {
  const base = Math.max(MUTANT_CAP.floorMs, MUTANT_CAP.factor * (headMs ?? 0));
  return Math.min(CHECK_MS, base + MUTANT_CAP.slackMs);
}

/** A diff a past task keeps (its test diff, its fix): at most this many characters. */
const MAX_DIFF = 24_000;

/** Source files larger than this are not mutated (a generated or vendored file, most likely). */
const MAX_SOURCE_BYTES = 200_000;
/** The test output a task keeps: its failures (`failureExcerpt`), else its tail. */
export const MAX_OUTPUT = 4_000;
/**
 * The bytes of a suite's output a grade reads its test names from (Dec 3). His
 * palimpsest suite writes about 460 KB of TAP; at the tool's 64 KB the failures
 * came after the cut, so no planted task named a failing test, each showed only
 * passing ones, and a grade could never see a target pass.
 */
export const SUITE_OUTPUT_BYTES = 16 * 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/;

/** The one build running now, if any. */
let live: { id: string; repo: string } | null = null;

/** Why a build is refused while another train holds the machine (shared with the district page). */
export { BUSY_REFUSAL };

/** How often a build reads the gate while a grade runs (GATE.pollMs; tests shorten it). */
let gatePollMs: number = GATE.pollMs;

/** Replaces how often a build reads the gate mid-grade (tests); null restores GATE.pollMs. */
export function setArenaGatePoll(ms: number | null): void {
  gatePollMs = ms ?? GATE.pollMs;
}

// ---------------------------------------------------------------- where things live

/** The run id (and run root name) of an arena's base: `<runs>/arena-<id>/base` holds the head with its install. */
export function arenaRunId(id: string): string {
  return `arena-${id}`;
}

/** The arena base: the head with its dependencies installed, which every grading clone is cloned from. */
export function arenaBase(id: string): string {
  return join(paths().runs, arenaRunId(id), 'base');
}

const gradeRunId = (id: string) => `arena-${id}-grade`;
const arenaDir = (id: string) => join(paths().school, 'arenas', id);
const stateFile = (id: string) => join(arenaDir(id), 'state.json');

function readState(id: string): BuildState | null {
  try {
    return JSON.parse(readFileSync(stateFile(id), 'utf8')) as BuildState;
  } catch {
    return null;
  }
}

function writeState(s: BuildState): void {
  mkdirSync(arenaDir(s.id), { recursive: true });
  writeFileSync(stateFile(s.id), JSON.stringify(s));
}

/** What a build has tried so far, candidate by candidate (empty before its candidates are planted). */
export function candidatesOf(id: string): Candidate[] {
  return readState(id)?.candidates ?? [];
}

/** What a past-change build has tried so far, change by change. */
export function pastCandidatesOf(id: string): PastCandidate[] {
  return readState(id)?.past ?? [];
}

/**
 * Every ref and sha in any sealed split (ruling 25): a LoRA example from one
 * of these changes would let the adapter see a sealed answer. For each
 * sealed past task: the task's ref (the PR number or sha), history's ref
 * (`pr:<n>`, `commit:<sha>`, `city:<jobId>`), the change's sha, and every
 * commit it brought in (a merge's inner commits too).
 */
export function sealedRefs(): Set<string> {
  return refsOfSplits(['sealed']);
}

/**
 * Every ref and sha in any race or sealed split (Dec 5): what no adapter's
 * data may hold, since a LoRA trained on a race task's change would be
 * screened and raced on an answer it saw. Used only by the LoRA's data
 * (`buildLoraData`); a voyage's overlap check stays on `sealedRefs`, since
 * its own races are the race split.
 */
export function racedRefs(): Set<string> {
  return refsOfSplits(['race', 'sealed']);
}

function refsOfSplits(splits: string[]): Set<string> {
  const out = new Set<string>();
  const rows = openDb()
    .prepare(`SELECT ref, json FROM arena_tasks WHERE split IN (${splits.map(() => '?').join(', ')})`)
    .all(...splits) as Array<{ ref: string | null; json: string }>;
  const add = (v: unknown) => {
    if (typeof v === 'string' && v) out.add(v);
  };
  for (const r of rows) {
    add(r.ref);
    try {
      const truth = (JSON.parse(r.json) as { truth?: { ref?: unknown; sha?: unknown; commits?: unknown } }).truth;
      add(truth?.ref);
      add(truth?.sha);
      if (Array.isArray(truth?.commits)) for (const c of truth.commits) add(c);
    } catch {
      // a row that does not parse names nothing more
    }
  }
  return out;
}

// ---------------------------------------------------------------- reading

export function arenaInfo(id: string): ArenaInfo | null {
  const row = openDb().prepare('SELECT json FROM arenas WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as ArenaInfo) : null;
}

export function listArenas(repo?: string): ArenaInfo[] {
  const rows = (repo === undefined
    ? openDb().prepare('SELECT json FROM arenas').all()
    : openDb().prepare('SELECT json FROM arenas WHERE repo = ?').all(repo)) as Array<{ json: string }>;
  return rows.map((r) => JSON.parse(r.json) as ArenaInfo).sort((a, b) => a.builtAt.localeCompare(b.builtAt) || a.id.localeCompare(b.id));
}

/** An arena's tasks, of one split or all, in id order. */
export function arenaTasks(id: string, split?: BeagleSplit): ArenaTask[] {
  const rows = (split === undefined
    ? openDb().prepare('SELECT json FROM arena_tasks WHERE arena = ? ORDER BY id').all(id)
    : openDb().prepare('SELECT json FROM arena_tasks WHERE arena = ? AND split = ? ORDER BY id').all(id, split)) as Array<{ json: string }>;
  return rows.map((r) => JSON.parse(r.json) as ArenaTask);
}

/** Writes the arena's row and records it whole (`arena.built`), so the ledger replays it. */
function putInfo(info: ArenaInfo): ArenaInfo {
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(info.id, info.repo, JSON.stringify(info));
  record('arena.built', { arena: info });
  return info;
}

/** The live counts of a building arena, written over its row after each grade. Not a ledger event: the steps record the whole row. */
function putProgress(info: ArenaInfo): void {
  openDb().prepare('UPDATE arenas SET json = ? WHERE id = ?').run(JSON.stringify(info), info.id);
}

// ---------------------------------------------------------------- refusals

/** Why `repo` cannot have an arena built now, or null. */
export function refusal(repo: Repo): string | null {
  return arenaRefusal(repo, getSettings().school.enabled);
}

function refused(repo: Repo, reason: string, now: number, kind: ArenaInfo['kind'] = 'planted', tier: ArenaTier = 'hard'): ArenaInfo {
  return {
    id: '',
    repo: repo.fullName,
    kind,
    ...(tier === 'easy' ? { tier } : {}),
    sha: '',
    tasks: { breeding: 0, race: 0, sealed: 0 },
    candidates: 0,
    kept: 0,
    sealedUses: 0,
    sealedHash: null,
    builtAt: new Date(now).toISOString(),
    status: 'failed',
    reason,
  };
}

// ---------------------------------------------------------------- grading

/** Removes a run root the build made, after killing anything still running in it. */
async function clearRoot(runId: string): Promise<void> {
  const root = join(paths().runs, runId);
  if (!existsSync(root)) return;
  try {
    await reapRun(root);
  } catch {
    // best effort
  }
  forgetRun(runId);
  removeOwned(root);
}

/** The control files a tool command's environment names, empty and read-only, as createRunDir makes them. */
function controlFilesFor(runId: string): void {
  const ctl = controlFiles(runId);
  for (const f of [ctl.gitconfig, ctl.npmrc]) {
    if (existsSync(f)) continue;
    writeFileSync(f, '', { mode: 0o444 });
    chmodSync(f, 0o444);
  }
}

/**
 * The names of the tests that failed, at most 50, each once in the order first seen.
 * Node's TAP and spec output go through the guild's parseNodeFailingTests, so the arena
 * and the test check agree on a name: no suites, no TODO or SKIP tests, no timings.
 * The lines of Jest (`✕`), Vitest (`×`), pytest (`FAILED path::name`) and Go
 * (`--- FAIL: name`) are read here, and node spec `✖` lines only when the output has
 * no `failing tests:` summary (older node), leaving out TODO, SKIP and suites (`▶`).
 */
export function failingTests(output: string): string[] {
  const text = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = text.split('\n');
  const out = new Set(parseNodeFailingTests(text));
  const summary = lines.some((l) => /^✖ failing tests:\s*$/.test(l));
  const suites = new Set(lines.map((l) => /^\s*▶ (.+?)\s*$/.exec(l)?.[1]).filter((s) => s !== undefined));
  // Vitest names each failure in full once, with its file (` FAIL  file > suite > test`, or
  // ` FAIL  file [ file ]` for a file that failed as a whole); its `×` lines leave out the file
  // (and from Vitest 4, the suites), so where the FAIL lines are, they are the names.
  const vitest = lines.map(vitestFailure).filter((n): n is string => n !== null);
  for (const n of vitest) out.add(n);
  for (const line of lines) {
    const mark = /^\s*([✖✕×])\s+(.+?)\s*$/.exec(line);
    if (mark && vitest.length) continue;
    if (mark) {
      if (mark[1] === '✖' && summary) continue;
      if (/\s#\s*(?:TODO|SKIP)\b/i.test(mark[2])) continue;
      const name = mark[2].replace(/\s+\(?\d[\d.]*\s*m?s\)?$/, '').trim();
      if (!name || /^(failing tests:|tests? failed)/i.test(name)) continue;
      if (mark[1] === '✖' && suites.has(name)) continue;
      out.add(name);
      continue;
    }
    const m = /^FAILED\s+(\S+)/.exec(line) ?? /^--- FAIL: (\S+)/.exec(line);
    if (m) out.add(m[1]);
  }
  return [...out].slice(0, 50);
}

/** A Vitest failure line's full name (`file > suite > test`, or the file for a file that failed as a whole), or null. */
function vitestFailure(line: string): string | null {
  const t = /^\s*FAIL\s+(\S+)\s+>\s+(.+?)\s*$/.exec(line);
  if (t) return `${t[1]} > ${t[2]}`;
  const f = /^\s*FAIL\s+(\S+)\s+\[\s*(\S+)\s*\]\s*$/.exec(line);
  return f ? f[1] : null;
}

/**
 * How many tests passed and failed, by the runner's own last summary: node's
 * `# pass` / `# fail` (or `ℹ pass` / `ℹ fail`), Vitest's `Tests  1 failed |
 * 9 passed (10)`, Jest's `Tests: 1 failed, 9 passed, 10 total` and pytest's
 * `=== 1 failed, 9 passed in 0.1s ===`. Null when it printed none. Skipped
 * and todo tests are not counted.
 */
export function suiteCounts(output: string): { passed: number; failed: number } | null {
  const text = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  let last: { passed: number; failed: number } | null = null;
  let node: { passed: number | null; failed: number | null } = { passed: null, failed: null };
  const num = (s: string, word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(s)?.[1] ?? 0);
  for (const line of text.split('\n')) {
    const n = /^\s*(?:#|ℹ)\s+(pass|fail)\s+(\d+)\s*$/.exec(line);
    if (n) {
      node = { ...node, [n[1] === 'pass' ? 'passed' : 'failed']: Number(n[2]) };
      if (node.passed !== null && node.failed !== null) {
        last = { passed: node.passed, failed: node.failed };
        node = { passed: null, failed: null };
      }
      continue;
    }
    if (/^\s*Tests\s+.*\(\d+\)\s*$/.test(line) || /^\s*Tests:\s+.*\d+ total\s*$/.test(line) || /^=+ .*\b\d+ (passed|failed)\b.* in [\d.]+s.*=+\s*$/.test(line)) {
      // pytest counts a test that errored apart from the failed ones: both are failures here
      last = { passed: num(line, 'passed'), failed: num(line, 'failed') + (line.startsWith('=') ? num(line, 'error') : 0) };
    }
  }
  return last;
}

interface Graded {
  /** The bug was not planted: its file is a link or resolves outside the clone. */
  skipped: boolean;
  /** The command's wall time. */
  ms: number;
  /** The suite exited non-zero: it caught the bug. */
  failed: boolean;
  /** It passed (exit 0). */
  passed: boolean;
  aborted: boolean;
  /** What a task shows: the failures, at most MAX_OUTPUT characters. */
  output: string;
  /** The whole output with no path of this Mac in it, that test names are read from; absent when the suite did not run. */
  raw?: string;
}

/**
 * Runs the repo's test command in a fresh clone of the arena base, with
 * `mutant` planted when given. No egress runs for the grading root, so its
 * children's proxy is a closed port: grading has no network.
 */
/** What a grade does to its fresh clone before the suite runs: null when ready, else why it was not set up (skipped). */
type Prepare = (dir: string) => Promise<string | null>;

/** Plants `mutant` in the clone, never through a link. */
const plantIn = (mutant: Mutant): Prepare => async (dir) => {
  const p = insideClone(dir, mutant.file);
  if (!p) return `${mutant.file} is a link or lies outside the clone; nothing was written`;
  const lines = readFileSync(p, 'utf8').split('\n');
  if (lines[mutant.line - 1] !== mutant.original) return `${mutant.file}:${mutant.line} is not the line this bug was planted in`;
  lines[mutant.line - 1] = mutant.mutated;
  writeFileSync(p, lines.join('\n'));
  return null;
};

/** A grade's run root and its clone: the build's own (`arena-<id>-grade`), or another run root's under the runs dir. */
export function gradeDirs(id: string, runId: string = gradeRunId(id)): { runId: string; runRoot: string; dir: string } {
  const runRoot = join(paths().runs, runId);
  return { runId, runRoot, dir: join(runRoot, 'repo') };
}

/**
 * What a grade reads from a suite's output: the whole of it with no path of
 * this Mac in it (`raw`), the failing test names, and what a task shows.
 */
export function suiteOutcome(stdout: string, stderr: string, dirs: string[]): { raw: string; failing: string[]; output: string } {
  const raw = scrub(`${stdout}\n${stderr}`, dirs, Infinity);
  return { raw, failing: failingTests(raw), output: failureExcerpt(raw, MAX_OUTPUT) };
}

async function grade(id: string, repo: Repo, prepare: Prepare | null, timeoutMs: number, signal: AbortSignal, log: (l: RunLogLine) => void, rootId: string = gradeRunId(id)): Promise<Graded> {
  const { runId, runRoot, dir } = gradeDirs(id, rootId);
  // The root is made once per session; each grade gets a fresh clone (execTool reaps after every command).
  for (const d of ['tmp', 'ctmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  controlFilesFor(runId);
  // A clone the last grade left that cannot be removed is never copied over: this grade is skipped.
  if (!removeOwned(dir)) return { skipped: true, failed: false, passed: false, aborted: false, ms: 0, output: 'the last grade\'s clone could not be removed' };
  // An APFS clone of each file where the disk can; links stay links, never pointed back at the base.
  cpSync(arenaBase(id), dir, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
  // No code has run in this clone yet: its .git/config is the base's, recorded so engine git trusts it.
  recordGitConfig(dir);
  try {
    if (prepare) {
      const why = await prepare(dir);
      if (why) return { skipped: true, failed: false, passed: false, aborted: false, ms: 0, output: why };
    }
    const t0 = Date.now();
    const r = await execTool({ runId, runRoot, dir, command: repo.checks?.test ?? '', timeoutMs, stage: 'checks', signal, log, outCap: SUITE_OUTPUT_BYTES });
    const ms = Date.now() - t0;
    const aborted = signal.aborted;
    // A suite cut at its cap may exit non-zero on the SIGTERM: that is a hang, never a catch.
    if (ms >= timeoutMs || r.stderr.includes('[palimpsest] timed out after')) {
      return { skipped: false, ms, failed: false, passed: false, aborted, output: `the suite ran past ${Math.round(timeoutMs / 1000)} s` };
    }
    const { raw, output } = suiteOutcome(r.stdout, r.stderr, [dir, runRoot]);
    return { skipped: false, ms, failed: !aborted && r.refused === null && r.code !== null && r.code !== 0, passed: !aborted && r.refused === null && r.code === 0, aborted, output, raw };
  } finally {
    removeOwned(dir);
  }
}

/**
 * The path of `file` in `dir` when it is a regular file (not a link) that
 * resolves inside `dir`, link-free all the way; else null.
 */
function insideClone(dir: string, file: string): string | null {
  const p = join(dir, file);
  try {
    if (!lstatSync(p).isFile()) return null;
    // The on-disk spelling: APFS ignores case, so `Test/x.js` would open `test/x.js`.
    const root = realpathSync.native(dir);
    const real = realpathSync.native(p);
    return real.startsWith(root + sep) && real === join(root, file) ? p : null;
  } catch {
    return null;
  }
}

/**
 * What of a test run a model is shown, at most `max` characters: all of it when
 * it fits; else each failing
 * TAP test (`not ok`) with its diagnostics (the error, expected and actual, the
 * stack with its file and line) and the run's counts, from the start; when the
 * output holds no TAP failure (node spec, Jest, pytest, Go print their failures
 * last), its tail.
 */
export function failureExcerpt(text: string, max: number): string {
  // an output that fits is shown whole: nothing of it is lost
  if (text.length <= max) return text;
  const lines = text.split('\n');
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - /.exec(lines[i]);
    if (!m || /\s#\s*(?:TODO|SKIP)\b/i.test(lines[i])) continue;
    const block = [lines[i]];
    // its YAML block, `---` to `...` at its own indent
    if (lines[i + 1]?.trimEnd() === `${m[1]}  ---`) {
      for (let j = i + 1; j < lines.length; j++) {
        block.push(lines[j]);
        if (lines[j].trimEnd() === `${m[1]}  ...`) break;
      }
    }
    blocks.push(block.join('\n'));
  }
  if (blocks.length === 0) return text.length > max ? text.slice(-max) : text;
  const counts = lines.filter((l) => /^# (tests|suites|pass|fail|cancelled|skipped|todo) \d+\s*$/.test(l));
  const out = [...blocks, ...counts].join('\n');
  return out.length > max ? out.slice(0, max) : out;
}

/** Test output with no path of this Mac in it, cut to `max` characters by `failureExcerpt`. */
function scrub(text: string, dirs: string[], max = MAX_OUTPUT): string {
  let s = text;
  for (const d of dirs) {
    const forms = new Set([d, `/private${d}`]);
    try {
      forms.add(realpathSync(d));
    } catch {
      // already removed
    }
    for (const f of [...forms].sort((a, b) => b.length - a.length)) s = s.split(f).join('.');
  }
  s = redact(s).trim();
  return failureExcerpt(s, max);
}

// ---------------------------------------------------------------- the base

/** The head of the repo's default branch in the mirror (after a sync). */
async function headSha(repo: Repo): Promise<string> {
  await syncMirror(repo.fullName);
  const r = await getRunner()('git', [...ENGINE_GIT_FLAGS, '-C', mirrorDir(repo.fullName), 'rev-parse', `refs/heads/${repo.defaultBranch}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
  const sha = r.stdout.trim();
  if (r.code !== 0 || !SHA.test(sha)) throw new Error(`could not read the head of ${repo.fullName}: ${r.stderr.trim()}`);
  return sha;
}

/**
 * The arena base at `sha` with its dependencies installed, through the
 * install egress, which is closed and forgotten after. Null when it is
 * ready; else why not.
 */
async function prepareBase(id: string, repo: Repo, sha: string, signal: AbortSignal, log: (l: RunLogLine) => void): Promise<string | null> {
  const runId = arenaRunId(id);
  await clearRoot(runId);
  const runRoot = join(paths().runs, runId);
  const dir = await createBaseDir(repo, runId, sha);
  for (const d of [BASE_SCRATCH.home, BASE_SCRATCH.cache, BASE_SCRATCH.tmp, 'tmp', 'home', 'cache']) mkdirSync(join(runRoot, d), { recursive: true });
  controlFilesFor(runId);
  let egress: Egress | null = null;
  try {
    egress = await startEgress(runId, log);
    const ctx: RunContext = { runId, runRoot, dir, log, signal, egress, side: 'base' };
    const r = await installDeps(ctx, repo);
    if (signal.aborted) return 'aborted';
    if (r.status === 'fail') return `the install failed: ${r.detail}`;
    return null;
  } finally {
    try {
      await egress?.close();
    } catch {
      // best effort
    }
    // Forgotten, so no later command of this run root is pointed at a proxy.
    for (const f of ['egress.json', 'egress.token']) rmSync(join(runRoot, 'ctl', f), { force: true });
    try {
      await reapRun(runRoot);
    } catch {
      // best effort
    }
    forgetRun(runId);
  }
}

/** The files tracked at an arena's base, sorted. */
async function trackedFiles(id: string, sha: string): Promise<string[]> {
  const ls = await engineGit(arenaBase(id), ['ls-files', '-z']);
  if (ls.code !== 0) throw new Error(`could not list the files at ${sha.slice(0, 7)}: ${ls.stderr.trim()}`);
  return ls.stdout.split('\0').filter(Boolean).sort();
}

/** What an easy build's seed is turned by (Dec 18). */
const EASY_SALT = 0x5eed_ea5e;

/**
 * Every planted-bug candidate at the base, at most `max` (ARENA.mutants), in an order seeded by the head;
 * only in the files of `only` when it is given (lessons: the files the suite reaches).
 */
async function plant(id: string, sha: string, command: string, max: number = ARENA.mutants, only?: ReadonlySet<string>, seen?: { unread: number }, easy?: { lines: ReadonlySet<string>; round?: number }): Promise<Candidate[]> {
  const base = arenaBase(id);
  // an easy build (Dec 18) draws in its own order, so it is not the hard build's first bugs over again; a
  // repo's second easy build (Dec 25, `easyRound`) is turned again, so it does not grade the first's misses anew
  const seed = (parseInt(sha.slice(0, 8), 16) ^ (easy ? EASY_SALT : 0) ^ Math.imul(easy?.round ?? 0, 0x9e3779b1)) >>> 0;
  const all: Mutant[] = [];
  for (const file of await trackedFiles(id, sha)) {
    if (only && !only.has(file)) continue;
    // A racer may not edit test files or their configuration, so no bug is planted there.
    if (!mutable(file) || protectedReason(file, command)) continue;
    const p = join(base, file);
    let text: string;
    try {
      // Never a link: a bug is planted only in a regular file that stays inside the clone.
      const st = lstatSync(p);
      if (!st.isFile() || st.size > MAX_SOURCE_BYTES || !insideClone(base, file)) continue;
      text = readFileSync(p, 'utf8');
    } catch {
      // perhaps for a moment: a lesson draw that met one is never taken as the last
      if (seen) seen.unread++;
      continue;
    }
    if (text.includes('\0')) continue;
    // an easy build never plants on a line a task of the repo's arenas already holds (`lessonBars`)
    all.push(...mutate(file, text, max, seed).filter((m) => !easy?.lines.has(`${m.file}\n${m.line}`)));
  }
  return shuffled(all, seed)
    .slice(0, max)
    .map((mutant) => ({
      key: createHash('sha1').update(`${mutant.file}\n${mutant.line}\n${mutant.mutated}`).digest('hex').slice(0, 12),
      mutant,
      state: 'untried' as const,
      failing: [],
      output: '',
    }));
}

// ---------------------------------------------------------------- past changes

/** git on the mirror, as the engine reads it (hardened flags, argv only). */
async function mirrorGit(repo: Repo, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return getRunner()('git', [...ENGINE_GIT_FLAGS, '-C', mirrorDir(repo.fullName), ...args], { timeoutMs: 120_000, env: mirrorReadEnv() });
}

/** A commit's parents and committer time (seconds), from the mirror. */
async function commitOf(repo: Repo, sha: string): Promise<{ parents: string[]; ct: number } | null> {
  if (!SHA.test(sha)) return null;
  const r = await mirrorGit(repo, ['show', '-s', '--format=%P%x1f%ct', sha]);
  if (r.code !== 0) return null;
  const [parents, ct] = r.stdout.trim().split('\x1f');
  return { parents: (parents ?? '').split(' ').filter((p) => SHA.test(p)), ct: Number(ct) };
}

/**
 * Whether a PR's change is the last commit of a rebase merge: one parent,
 * and that parent itself a one-parent commit written in the same second (a
 * rebase merge writes every rebased commit at once). Its parent is then the
 * PR's own commit, not the branch before the PR, so the task base would
 * already hold part of the PR (ruling 20). A merge commit or a squash, whose
 * parent is the branch, is not.
 */
async function rebasedPR(repo: Repo, c: VerifiedChange): Promise<boolean> {
  if (c.kind !== 'pr') return false;
  const me = await commitOf(repo, c.sha);
  if (!me || me.parents.length !== 1) return false;
  const parent = await commitOf(repo, me.parents[0]);
  if (!parent) return true;
  return parent.parents.length === 1 && parent.ct === me.ct;
}

/** The task ref of a verified change: a PR's number, else its sha. */
function refOf(c: VerifiedChange): string {
  return c.kind === 'pr' ? c.ref.slice('pr:'.length) : c.sha;
}

/**
 * His verified changes that touched source and tests, newest first, each
 * with its test diff and fix read from the base's objects. A rebase-merged
 * PR, a change whose test files are links (mode 120000) or absent at the
 * change, and one whose parent is not 40 hex are left out.
 */
async function plantPast(id: string, repo: Repo, head: string, now: number, signal: AbortSignal): Promise<PastCandidate[]> {
  const base = arenaBase(id);
  const changes = await verifiedChanges(repo, now, { check: true, signal });
  const out: PastCandidate[] = [];
  for (const c of [...changes].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.sha.localeCompare(b.sha))) {
    if (!SHA.test(c.sha) || !SHA.test(c.parent) || !c.touchesTests) continue;
    const sourceFiles = c.files.filter(isSourceFile);
    const tests = c.files.filter(isTestFile);
    if (sourceFiles.length === 0 || tests.length === 0) continue;
    // A fix a racer could not make (it touches test configuration or a runner file) is no task.
    if (sourceFiles.some((f) => protectedReason(f, repo.checks?.test ?? ''))) continue;
    if (await rebasedPR(repo, c)) continue;
    // Only test files the change leaves as regular files: never a link, never one it deleted.
    const tree = await engineGit(base, ['ls-tree', c.sha, '--', ...tests]);
    if (tree.code !== 0) continue;
    const modes = new Map(tree.stdout.split('\n').filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 1), l.split(' ')[0]]));
    const testFiles = tests.filter((f) => modes.get(f) === '100644' || modes.get(f) === '100755');
    if (testFiles.length !== tests.length) continue;
    const testDiff = await engineGit(base, ['diff', '--no-ext-diff', '--no-textconv', c.parent, c.sha, '--', ...testFiles]);
    const fixDiff = await engineGit(base, ['diff', '--no-ext-diff', '--no-textconv', c.parent, c.sha, '--', ...sourceFiles]);
    if (testDiff.code !== 0 || fixDiff.code !== 0) continue;
    // The base carries the head's install: a change whose parent or self has other manifests or lockfiles is not graded on it.
    const moved = await movedDeps(base, head, [c.parent, c.sha]);
    const revs = await engineGit(base, ['rev-list', `${c.parent}..${c.sha}`]);
    if (revs.code !== 0) continue;
    const commits = revs.stdout.split('\n').map((l) => l.trim()).filter((l) => SHA.test(l));
    if (!commits.includes(c.sha)) continue;
    out.push({
      key: c.sha.slice(0, 12),
      change: c,
      testFiles,
      sourceFiles,
      tests: testDiff.stdout.slice(0, MAX_DIFF),
      fix: fixDiff.stdout.slice(0, MAX_DIFF),
      commits,
      state: moved.length ? 'skipped' : 'untried',
      reason: moved.length ? `Its dependencies differ from the head's (${moved.join(', ')}), whose install the arena grades on` : null,
      failing: [],
      output: '',
    });
  }
  return out;
}

/** The dependency manifests and lockfiles that differ between `head` and any of `shas`, from the base's objects. */
async function movedDeps(base: string, head: string, shas: string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const sha of shas) {
    if (sha === head) continue;
    const d = await engineGit(base, ['diff', '--no-ext-diff', '--name-only', '-z', sha, head]);
    if (d.code !== 0) return ['the diff could not be read'];
    for (const f of d.stdout.split('\0').filter(Boolean)) if (DEPENDENCY_FILES.has(f.split('/').pop() ?? f)) out.add(f);
  }
  return [...out].sort();
}

/** The task base: the change's parent with the change's test files applied, all from the clone's own objects. */
const atParentWithTests = (c: PastCandidate): Prepare => (dir) => pastTaskTree(dir, { parent: c.change.parent, sha: c.change.sha, testFiles: c.testFiles });

/**
 * Turns a fresh clone of the arena base into a past task's working tree:
 * the change's parent with the change's test files applied, then the
 * clone's `.git` removed, so no object of the fix (nor any later commit)
 * can be reached from the task's directory by any tool. Task 21 makes each
 * task directory the same way. Null when ready, else why not.
 */
export async function pastTaskTree(dir: string, t: Pick<PastTruth, 'parent' | 'sha' | 'testFiles'>): Promise<string | null> {
  if (!SHA.test(t.parent) || !SHA.test(t.sha)) return 'the change names no commit';
  const co = await engineGit(dir, ['checkout', '--quiet', '--force', '--detach', t.parent]);
  if (co.code !== 0) return `could not check out ${t.parent.slice(0, 7)}: ${co.stderr.trim()}`;
  const tests = await engineGit(dir, ['checkout', t.sha, '--', ...t.testFiles]);
  if (tests.code !== 0) return `could not apply the tests of ${t.sha.slice(0, 7)}: ${tests.stderr.trim()}`;
  for (const f of t.testFiles) if (!insideClone(dir, f)) return `${f} is a link or lies outside the clone`;
  // The history goes: the tree is the parent's state and the tests, in one fresh commit with nothing behind it.
  return freshHistory(dir);
}

/** The committer of a task copy's one commit. */
const TASK_IDENTITY = ['-c', 'user.name=Palimpsest', '-c', 'user.email=arena@palimpsest.invalid'];

/**
 * Replaces the clone's history with one fresh commit of its tracked files
 * as they stand now (the task's state): the old `.git` is removed whole, so
 * no object of the head, the fix or any later commit is left, and a repo
 * whose tests need git still has one. Null when done, else why not.
 */
async function freshHistory(dir: string): Promise<string | null> {
  const ls = await engineGit(dir, ['ls-files', '-z']);
  if (ls.code !== 0) return `could not list the task's files: ${ls.stderr.trim()}`;
  const files = ls.stdout.split('\0').filter(Boolean);
  // Removed whole or not at all: nothing of the old history is ever set aside inside the task's tree.
  if (!removeOwned(join(dir, '.git')) || existsSync(join(dir, '.git'))) return 'the clone history could not be removed';
  if (readdirSync(dir).some((e) => e.startsWith(`.git${STALE_MARK}`))) return 'an old copy of the clone history is still in the task\'s tree';
  const init = await getRunner()('git', [...ENGINE_GIT_FLAGS, '-C', dir, 'init', '--quiet'], { timeoutMs: 60_000 });
  if (init.code !== 0) return `could not start the task's history: ${init.stderr.trim()}`;
  recordGitConfig(dir);
  for (let i = 0; i < files.length; i += 500) {
    const add = await engineGit(dir, ['--literal-pathspecs', 'add', '--force', '--', ...files.slice(i, i + 500).filter((f) => existsSync(join(dir, f)) || isLink(join(dir, f)))]);
    if (add.code !== 0) return `could not record the task's files: ${add.stderr.trim()}`;
  }
  const commit = await engineGit(dir, [...TASK_IDENTITY, 'commit', '--quiet', '--no-verify', '--no-gpg-sign', '--allow-empty', '-m', 'The task']);
  if (commit.code !== 0) return `could not commit the task's files: ${commit.stderr.trim()}`;
  return null;
}

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The change itself. */
const atChange = (c: PastCandidate): Prepare => async (dir) => {
  const co = await engineGit(dir, ['checkout', '--quiet', '--force', '--detach', c.change.sha]);
  return co.code === 0 ? null : `could not check out ${c.change.sha.slice(0, 7)}: ${co.stderr.trim()}`;
};

// ---------------------------------------------------------------- Beagle

/**
 * Beagle's `sealedHash` of the arena, with the real arena registered
 * (`toBeagleArena`): Beagle reads the sealed split through `Arena.data`,
 * which is the arena id.
 */
function sealedHashOf(b: BeagleApi, info: Pick<ArenaInfo, 'id' | 'repo' | 'kind' | 'tier'>): string {
  registerOne(b, info);
  return b.race.sealedHash(info.id);
}

/** Writes the kept bugs as tasks, to `arena_tasks` and to Beagle's store; returns the counts by split and Beagle's sealed hash. */
async function writeTasks(id: string, repo: Repo, kept: Candidate[], past: PastCandidate[], v2 = false, tier: ArenaTier = 'hard'): Promise<{ counts: ArenaInfo['tasks']; sealedHash: string }> {
  const b = await loadBeagle();
  const test = repo.checks?.test ?? '';
  // a build since Dec 5 names the bug's file on half its tasks and says how many tests ran; one from before is written as it was
  const ran = (n: number | undefined) => (v2 && typeof n === 'number' && n > 0 ? { ran: n } : {});
  // an easy task (Dec 18) names the file and shows the lines around the bug, read from the arena base
  const texts = new Map<string, string | null>();
  const textOf = (file: string): string | null => {
    if (!texts.has(file)) {
      let t: string | null = null;
      try {
        const p = join(arenaBase(id), file);
        if (lstatSync(p).isFile() && insideClone(arenaBase(id), file)) t = readFileSync(p, 'utf8');
      } catch {
        t = null;
      }
      texts.set(file, t);
    }
    return texts.get(file) ?? null;
  };
  const easyOf = (taskId: string, c: Candidate): Pick<PlantedInput, 'files' | 'region'> => {
    const text = textOf(c.mutant.file);
    const region = text === null ? null : easyRegion(text, c.mutant, taskId);
    return { files: [c.mutant.file], ...(region ? { region } : {}) };
  };
  const planted: ArenaTask[] = kept.map((c) => {
    const taskId = `${id}:${c.key}`;
    return {
      id: taskId,
      arena: id,
      split: b.arenas.splitOf(taskId),
      ref: null,
      input: { kind: 'planted', repo: repo.fullName, test, failing: c.failing, output: c.output, ...(tier === 'easy' ? easyOf(taskId, c) : v2 && namesFile(taskId) ? { files: [c.mutant.file] } : {}) },
      truth: { kind: 'planted', ...c.mutant, failing: c.failing, ...ran(c.ran) },
    };
  });
  const fromPast: ArenaTask[] = past.map((c) => {
    const taskId = `${id}:${c.key}`;
    return {
      id: taskId,
      arena: id,
      split: b.arenas.splitOf(taskId),
      ref: refOf(c.change),
      input: { kind: 'past', repo: repo.fullName, test, tests: c.tests, failing: c.failing, output: c.output },
      truth: { kind: 'past', ref: c.change.ref, sha: c.change.sha, parent: c.change.parent, testFiles: c.testFiles, sourceFiles: c.sourceFiles, failing: c.failing, fix: c.fix, commits: c.commits ?? [c.change.sha], ...ran(c.ran) },
    };
  });
  const tasks = [...planted, ...fromPast];
  const db = openDb();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM arena_tasks WHERE arena = ?').run(id);
    const put = db.prepare('INSERT OR REPLACE INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)');
    for (const t of tasks) put.run(t.id, id, t.split, t.ref, JSON.stringify(t));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const kind: ArenaInfo['kind'] = past.length ? 'past' : 'planted';
  b.store.putArena(id, `${repo.fullName}: ${arenaName({ kind, tier })}`);
  b.store.putTasks(id, tasks.map((t) => ({ id: t.id, input: t.input, truth: t.truth, split: t.split })));
  const counts = { breeding: 0, race: 0, sealed: 0 };
  for (const t of tasks) counts[t.split]++;
  return { counts, sealedHash: sealedHashOf(b, { id, repo: repo.fullName, kind, ...(tier === 'easy' ? { tier } : {}) }) };
}

// ---------------------------------------------------------------- the build

function newId(repo: Repo, kind: ArenaInfo['kind'], tier: ArenaTier = 'hard'): string {
  const slug = repo.fullName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return `${tier === 'easy' ? 'easy' : kind}-${slug}-${randomUUID().slice(0, 6)}`;
}

const kindOf = (s: BuildState): ArenaInfo['kind'] => s.kind ?? 'planted';

/** How many tests a grade's run passed and failed, by the runner's summary, or undefined when it printed none. */
function testsRun(raw: string | undefined): number | undefined {
  const c = raw === undefined ? null : suiteCounts(raw);
  return c ? c.passed + c.failed : undefined;
}

/** Whether two runs named the same failing tests, in any order. */
function sameNames(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

function infoOf(s: BuildState, status: ArenaInfo['status'], reason: string | null, at: number, extra: Partial<ArenaInfo> = {}): ArenaInfo {
  const c: Array<{ state: CandidateState }> = kindOf(s) === 'past' ? (s.past ?? []) : (s.candidates ?? []);
  return {
    id: s.id,
    repo: s.repo,
    kind: kindOf(s),
    ...(s.tier === 'easy' ? { tier: 'easy' as const } : {}),
    sha: s.sha ?? '',
    tasks: { breeding: 0, race: 0, sealed: 0 },
    candidates: c.length,
    kept: c.filter((x) => x.state === 'kept').length,
    graded: c.filter((x) => x.state !== 'untried').length,
    untried: c.filter((x) => x.state === 'untried').length,
    sealedUses: 0,
    sealedHash: null,
    builtAt: new Date(at).toISOString(),
    status,
    reason,
    ...extra,
  };
}

/** The paused arena of `repo` of this kind, if it has one. */
function pausedOf(fullName: string, kind: ArenaInfo['kind'], tier: ArenaTier = 'hard'): BuildState | null {
  for (const a of listArenas(fullName)) {
    if (a.kind === kind && tierOf(a) === tier && a.status === 'paused') return readState(a.id);
  }
  return null;
}

/**
 * Builds (or resumes) a planted-bug arena from `repo` (ruling 20): only for
 * a connected, market-on repo with a test command, only while the heavy
 * gate holds. Refused with the reason, recording nothing, when the repo
 * does not qualify or another build is running. A gate loss or the school
 * turned off pauses it, recorded; the next call for the repo resumes the
 * paused arena with only the candidates not yet tried.
 */
export function buildPlanted(repo: Repo, now: number, o: { signal?: AbortSignal } = {}): Promise<ArenaInfo> {
  return build('planted', repo, now, o);
}

/**
 * Builds (or resumes) a past-change arena from `repo` (ruling 20): his
 * verified changes that touched source and tests, kept when the change's
 * tests fail at its parent and pass at the change; at most ARENA.keepPast.
 * Everything is read from the mirror; nothing else is fetched. Refused,
 * gated, paused and resumed as `buildPlanted` is.
 */
export function buildPast(repo: Repo, now: number, o: { signal?: AbortSignal } = {}): Promise<ArenaInfo> {
  return build('past', repo, now, o);
}

/**
 * Builds (or resumes) a planted arena of the easy tier (Dec 18) from `repo`: graded, kept, split and sealed
 * as `buildPlanted`'s, with its own seed and never on a line a task of the repo's arenas holds; each task
 * names the broken file and shows the lines around the bug (`easyRegion`). Refused, gated, paused and
 * resumed as `buildPlanted` is, apart from the hard tier's paused builds.
 */
export function buildEasy(repo: Repo, now: number, o: { signal?: AbortSignal } = {}): Promise<ArenaInfo> {
  return build('planted', repo, now, o, 'easy');
}

/**
 * The repos an easy arena is due for (Dec 18), by name: those an arena could be built from now with a
 * hard planted arena ready or spent, no easy arena building or paused, fewer than `EASY.perRepo` ready
 * (Dec 25), and none that failed within `EASY.retryMs`. A spent easy arena is built again.
 */
export function easyDue(now: number): Repo[] {
  const out: Repo[] = [];
  for (const repo of arenaRepos().sort((a, b) => a.fullName.localeCompare(b.fullName))) {
    const arenas = listArenas(repo.fullName);
    const hard = arenas.some((a) => a.kind === 'planted' && tierOf(a) === 'hard' && (a.status === 'ready' || a.status === 'spent'));
    if (!hard) continue;
    const easy = arenas.filter((a) => tierOf(a) === 'easy');
    if (easy.some((a) => a.status === 'building' || a.status === 'paused')) continue;
    if (easy.filter((a) => a.status === 'ready').length >= EASY.perRepo) continue;
    // the failures since the newest hard planted arena and the newest easy one that did not fail: after
    // EASY.maxFailures in a row the repo waits for a new hard arena; before, each waits EASY.retryMs
    const since = arenas
      .filter((a) => a.kind === 'planted' && (tierOf(a) === 'hard' ? a.status === 'ready' || a.status === 'spent' : a.status !== 'failed'))
      .reduce((m, a) => (a.builtAt > m ? a.builtAt : m), '');
    const failed = easy.filter((a) => a.status === 'failed' && a.builtAt > since);
    if (failed.length >= EASY.maxFailures) continue;
    if (failed.some((a) => now - Date.parse(a.builtAt) < EASY.retryMs)) continue;
    out.push(repo);
  }
  return out;
}

/**
 * The tick's easy arenas (Dec 18), with no click: builds one for each repo `easyDue` names, one after
 * another, each while the heavy gate holds and no other build or train runs, then resumes any paused easy
 * build (`resumeArenas(now, 'easy')`) with the pass's time left. New builds go first (Dec 25): a paused
 * build of a slow suite (palimpsest's, about 8 hours) took every pass, so no other repo's arena was built
 * while it lasted; a repo with a build in flight is never due, so new builds cannot hold the resumes off
 * for long. A build the gate or the pass's time pauses ends the pass, and the next call goes on with it. The tick calls it after the night's sealed race and before the lessons and
 * the LoRA (Dec 19), so the LoRA's data holds the new easy arenas out.
 * Returns the arenas it resumed or built.
 */
export async function buildEasyDue(now: number): Promise<ArenaInfo[]> {
  const began = Date.now();
  if (live || liveTrains().length > 0) return [];
  // the pass's time (Dec 19): a rehearsal found palimpsest's easy build grading 120 bugs at about 4 minutes
  // each, most of a night; past easyPassMs the build in flight pauses with its grades kept, the lessons and
  // the LoRA run, and a later pass (that night once the LoRA is done, or the next) goes on with it
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(EASY_PASS_REASON), easyPassMs);
  timer.unref?.();
  try {
    const out: ArenaInfo[] = [];
    for (const repo of easyDue(now + (Date.now() - began))) {
      if (live || liveTrains().length > 0 || ctl.signal.aborted) return out;
      const g = await readGate('heavy', now + (Date.now() - began));
      if (!g.ok) return out;
      const info = await buildEasy(repo, now + (Date.now() - began), { signal: ctl.signal });
      if (!info.id) break;
      out.push(info);
      if (info.status === 'paused') return out;
    }
    if (ctl.signal.aborted || live || liveTrains().length > 0) return out;
    return [...out, ...(await resumeArenas(now + (Date.now() - began), 'easy', { signal: ctl.signal }))];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How many easy arenas of `repo` other than `id` were built before (Dec 25), failed ones apart: 0 for its
 * first, which draws as every easy build did before, and 1 for its second, whose draw is turned by it.
 */
export function easyRound(repo: string, id: string): number {
  return listArenas(repo).filter((a) => a.id !== id && tierOf(a) === 'easy' && a.status !== 'failed').length;
}

/** Why an easy build paused at the end of its pass's time (Dec 19). */
export const EASY_PASS_REASON = "The easy exams' time for this pass is up; the build goes on in a later pass with its grades kept";
let easyPassMs: number = EASY.passMs;
/** Replaces the easy slot's time per pass (tests); null restores EASY.passMs. */
export function setEasyPassMs(ms: number | null): void {
  easyPassMs = ms ?? EASY.passMs;
}

async function build(kind: ArenaInfo['kind'], repo: Repo, now: number, o: { signal?: AbortSignal }, tier: ArenaTier = 'hard'): Promise<ArenaInfo> {
  // a graduation's sealed race holds the graduates' server: a build would take the machine from under it
  if (liveTrains().some((t) => t.kind === 'eval')) return refused(repo, RACE_REFUSAL, now, kind, tier);
  const why = refusal(repo);
  if (why) return refused(repo, why, now, kind, tier);
  if (live) return refused(repo, live.id.startsWith('lessons-') ? `Lessons for the LoRA are being planted (${live.repo}); build the arena once they end` : `An arena is already being built (${live.repo})`, now, kind, tier);
  // one train at a time (the school's rule): a build waits for the nets, a LoRA or a voyage, as they wait for it
  if (liveTrains().length > 0) return refused(repo, BUSY_REFUSAL, now, kind, tier);

  const state: BuildState = pausedOf(repo.fullName, kind, tier) ?? {
    kind,
    id: newId(repo, kind, tier),
    ...(tier === 'easy' ? { tier } : {}),
    repo: repo.fullName,
    sha: null,
    installed: false,
    headPassed: false,
    candidates: null,
    past: null,
    startedAt: new Date(now).toISOString(),
    version: 2,
  };
  live = { id: state.id, repo: repo.fullName };
  const started = Date.now();
  const at = () => now + (Date.now() - started);
  const ctl = new AbortController();
  // the build is a train of kind arena: liveTrains() sees it, so the nets, a LoRA, a voyage and the tick wait,
  // and pauseAll (the stop file, the engine stopping) stops it as it stops any train
  const train: TrainState = { id: `train-arena-${randomUUID().slice(0, 8)}`, kind: 'arena', status: 'running', reason: null, startedAt: new Date(now).toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 };
  const unhold = holdTrain(train, (reason) => ctl.abort(reason));
  const unregister = registerAbort(() => ctl.abort(TURNED_OFF_REASON));
  const onOuter = () => ctl.abort(o.signal?.reason ?? 'stopped');
  o.signal?.addEventListener('abort', onOuter, { once: true });
  // an outer signal that ended before the build began (an easy pass's time ran out during a gate read) stops it at once
  if (o.signal?.aborted) onOuter();
  const signal = ctl.signal;
  // the gate re-read every GATE.pollMs while a grade runs: closed or unreadable, the grade in flight is stopped
  const checkGate = async () => {
    if (signal.aborted) return;
    try {
      const g = await readGate('heavy', at());
      if (!g.ok && !signal.aborted) ctl.abort(g.reason ?? 'the gate closed');
    } catch (err) {
      if (!signal.aborted) ctl.abort(`the gate could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const gateTimer = setInterval(() => void checkGate(), gatePollMs);
  gateTimer.unref?.();
  const logFile = join(arenaDir(state.id), 'log.jsonl');
  mkdirSync(arenaDir(state.id), { recursive: true });
  const log = (line: RunLogLine) => {
    try {
      appendFileSync(logFile, `${JSON.stringify(line)}\n`);
    } catch {
      // best effort
    }
  };
  let worked = false;
  let giveBack: () => void = () => {};
  const stopReason = () => (typeof signal.reason === 'string' ? signal.reason : TURNED_OFF_REASON);
  const pause = async (reason: string) => {
    writeState(state);
    await clearRoot(gradeRunId(state.id));
    return putInfo(infoOf(state, 'paused', reason, at()));
  };
  const fail = async (reason: string) => {
    writeState(state);
    await clearRoot(gradeRunId(state.id));
    await clearRoot(arenaRunId(state.id));
    return putInfo(infoOf(state, 'failed', reason, at()));
  };

  /** Step 3 for past changes: each change graded at its parent with its tests, then at itself. */
  const buildPastTasks = async (): Promise<ArenaInfo> => {
    if (!state.past) {
      state.past = await plantPast(state.id, repo, state.sha ?? '', now, signal);
      if (signal.aborted) return await pause(stopReason());
      writeState(state);
      putProgress(infoOf(state, 'building', null, now));
    }
    // Until one candidate's suite has passed in full, a grade has the whole check time; after, the cap.
    const cap = () => (state.headMs == null ? CHECK_MS : mutantCapMs(state.headMs));
    const measure = (g: { passed: boolean; ms: number }) => {
      if (g.passed && state.headMs == null) state.headMs = g.ms;
    };
    for (const c of state.past) {
      if (c.state !== 'untried') continue;
      if (state.past.filter((x) => x.state === 'kept').length >= ARENA.keepPast) break;
      if (signal.aborted) return await pause(stopReason());
      const g0 = await readGate('heavy', at());
      if (!g0.ok) return await pause(g0.reason ?? 'the gate closed');
      const before = await grade(state.id, repo, atParentWithTests(c), cap(), signal, log);
      if (before.aborted) return await pause(stopReason());
      measure(before);
      if (before.skipped || !before.failed) {
        c.state = before.skipped ? 'skipped' : 'dropped';
        writeState(state);
        putProgress(infoOf(state, 'building', null, now));
        continue;
      }
      const after = await grade(state.id, repo, atChange(c), cap(), signal, log);
      if (after.aborted) return await pause(stopReason());
      measure(after);
      c.state = after.skipped ? 'skipped' : after.passed ? 'kept' : 'dropped';
      c.failing = c.state === 'kept' ? failingTests(before.raw ?? before.output) : [];
      c.output = c.state === 'kept' ? before.output : '';
      if (c.state === 'kept' && state.version === 2) c.ran = testsRun(before.raw);
      writeState(state);
      putProgress(infoOf(state, 'building', null, now));
    }
    await clearRoot(gradeRunId(state.id));
    const kept = state.past.filter((x) => x.state === 'kept');
    if (kept.length === 0) return await fail('None of his verified changes has a test that fails before it and passes after');
    const { counts, sealedHash } = await writeTasks(state.id, repo, [], kept, state.version === 2);
    writeState(state);
    return putInfo(infoOf(state, 'ready', null, at(), { tasks: counts, sealedHash }));
  };

  try {
    // the row says building from the start, so the screens show it and a crash leaves something to pause and resume
    writeState(state);
    putInfo(infoOf(state, 'building', null, now));
    const first = await readGate('heavy', at());
    if (!first.ok) return await pause(first.reason ?? 'the gate closed');
    // the build is a heavy train: the graduates' server (ruling 26) ends its calls, stops, and stays down until it ends
    giveBack = await takeMachine('an arena build');
    worked = true;
    // A grading root an earlier session left (the engine stopped mid-grade) goes first.
    await clearRoot(gradeRunId(state.id));

    if (!state.sha) state.sha = await headSha(repo);
    if (!state.installed || !existsSync(arenaBase(state.id))) {
      const bad = await prepareBase(state.id, repo, state.sha, signal, log);
      if (signal.aborted) return await pause(stopReason());
      if (bad) return await fail(bad);
      state.installed = true;
      writeState(state);
    }
    // Past changes grade at their own parents: the head need not pass (the cap comes from a candidate run).
    if (kind === 'past') return await buildPastTasks();
    if (!state.headPassed) {
      const g = await grade(state.id, repo, null, CHECK_MS, signal, log);
      if (g.aborted) return await pause(stopReason());
      if (!g.passed) return await fail(`The tests do not pass at the head (${state.sha.slice(0, 7)}), so a failing task cannot be told apart`);
      state.headPassed = true;
      state.headMs = g.ms;
      writeState(state);
    }
    // a version 2 build on a fast head suite tries and keeps more: a small repo's arena gets the tasks to tell models apart
    if (state.version === 2 && state.mutants === undefined) {
      const fast = (state.headMs ?? Infinity) <= ARENA.fastHeadMs;
      state.mutants = fast ? ARENA.fastMutants : ARENA.mutants;
      state.keep = fast ? ARENA.fastKeep : ARENA.keepPlanted;
      writeState(state);
    }
    const keepCap = state.keep ?? ARENA.keepPlanted;
    if (!state.candidates) {
      // an easy build (Dec 18) never plants on a line a task of the repo's arenas holds, so no easy task is a bug another split already showed
      const easy = state.tier === 'easy' ? { lines: lessonBars(repo.fullName).lines, round: easyRound(repo.fullName, state.id) } : undefined;
      state.candidates = await plant(state.id, state.sha, repo.checks?.test ?? '', state.mutants ?? ARENA.mutants, undefined, undefined, easy);
      writeState(state);
      putProgress(infoOf(state, 'building', null, now));
    }

    for (const c of state.candidates) {
      if (c.state !== 'untried') continue;
      if (state.candidates.filter((x) => x.state === 'kept').length >= keepCap) break;
      if (signal.aborted) return await pause(stopReason());
      const g0 = await readGate('heavy', at());
      if (!g0.ok) return await pause(g0.reason ?? 'the gate closed');
      const g = await grade(state.id, repo, plantIn(c.mutant), mutantCapMs(state.headMs), signal, log);
      if (g.aborted) return await pause(stopReason());
      let caught = g.failed;
      if (caught && state.version === 2) {
        // graded again: a bug is kept only when a second run fails the very same tests, so a flaky test is never a target
        const again = await grade(state.id, repo, plantIn(c.mutant), mutantCapMs(state.headMs), signal, log);
        if (again.aborted) return await pause(stopReason());
        caught = again.failed && sameNames(failingTests(again.raw ?? again.output), failingTests(g.raw ?? g.output));
      }
      c.state = g.skipped ? 'skipped' : caught ? 'kept' : 'dropped';
      c.failing = caught ? failingTests(g.raw ?? g.output) : [];
      c.output = caught ? g.output : '';
      if (caught && state.version === 2) c.ran = testsRun(g.raw);
      writeState(state);
      putProgress(infoOf(state, 'building', null, now));
    }

    await clearRoot(gradeRunId(state.id));
    const kept = state.candidates.filter((x) => x.state === 'kept');
    if (kept.length === 0) return await fail('None of the planted bugs made the tests fail');
    const { counts, sealedHash } = await writeTasks(state.id, repo, kept, [], state.version === 2, tierOf(state));
    writeState(state);
    return putInfo(infoOf(state, 'ready', null, at(), { tasks: counts, sealedHash }));
  } catch (err) {
    return await fail(`The build failed: ${(err as Error).message}`);
  } finally {
    if (worked) {
      const seconds = Math.round(((Date.now() - started) / 1000) * 1000) / 1000;
      charge({
        runId: state.id,
        firmId: null,
        model: ARENA_BUILD_MODEL,
        kind: 'school',
        usage: { weightedTokens: 0, seconds, usd: 0, credits: localCredits(seconds, 0) },
        unattended: unattended(now),
        at: at(),
      });
    }
    giveBack();
    clearInterval(gateTimer);
    o.signal?.removeEventListener('abort', onOuter);
    unregister();
    unhold();
    live = null;
  }
}

// ---------------------------------------------------------------- repair (tools/repair-arena-tasks.ts)

/** A kept planted bug graded again: its failing tests and what its task shows, or why that could not be read. */
export type Regraded = { ok: true; ms: number; failing: string[]; output: string } | { ok: false; ms: number; why: string };

/**
 * One kept planted bug of a ready arena graded again exactly as a build grades
 * it now (whole-suite output, `failingTests`, `failureExcerpt`): a fresh clone
 * of the arena base, the bug planted, the repo's test command under the tool
 * profile with no network, cut at `mutantCapMs(headMs)`. For arenas built
 * before the grade read the whole suite (Dec 3), whose tasks name no failing
 * test. Not ok when the suite did not fail (it passed, hung, was refused or stopped).
 */
export async function regradePlanted(id: string, repo: Repo, mutant: Mutant, headMs: number | null | undefined, signal: AbortSignal, log: (l: RunLogLine) => void, rootId?: string): Promise<Regraded> {
  const g = await grade(id, repo, plantIn(mutant), mutantCapMs(headMs), signal, log, rootId);
  if (g.aborted) return { ok: false, ms: g.ms, why: 'stopped' };
  if (g.skipped) return { ok: false, ms: g.ms, why: g.output };
  if (!g.failed) return { ok: false, ms: g.ms, why: g.passed ? 'the suite passed with the bug planted' : g.output || 'the suite did not run' };
  return { ok: true, ms: g.ms, failing: failingTests(g.raw ?? g.output), output: g.output };
}

/** Removes the grading root `regradePlanted` left (the build's own, or `rootId`). */
export async function clearGradeRoot(id: string, rootId: string = gradeRunId(id)): Promise<void> {
  await clearRoot(rootId);
}

/** The build state's headMs of an arena (each grade's cap), or null. */
export function headMsOf(id: string): number | null {
  return readState(id)?.headMs ?? null;
}

/**
 * Puts `fill` (candidate key to failing tests and output) on the kept
 * candidates of a planted arena's build state and writes its tasks again from
 * them, to `arena_tasks` and Beagle's store, as the build wrote them; returns
 * the counts and Beagle's new sealed hash. The arena's row is the caller's.
 */
export async function rewritePlantedTasks(id: string, repo: Repo, fill: ReadonlyMap<string, { failing: string[]; output: string }>): Promise<{ counts: ArenaInfo['tasks']; sealedHash: string }> {
  const state = readState(id);
  if (!state || kindOf(state) !== 'planted' || !state.candidates) throw new Error(`${id} has no planted build state`);
  for (const c of state.candidates) {
    const f = fill.get(c.key);
    if (c.state !== 'kept' || !f) continue;
    c.failing = f.failing;
    c.output = f.output;
  }
  writeState(state);
  return writeTasks(id, repo, state.candidates.filter((c) => c.state === 'kept'), [], state.version === 2, tierOf(state));
}

/**
 * At engine start: a build the last engine was running when it stopped can
 * never report again. Its `building` row becomes `paused` with
 * `ENGINE_STOPPED_REASON` (recorded), so `resumeArenas` goes on with it under
 * its own id, its state and base kept. Returns the arenas it moved.
 */
export function pauseStrandedBuilds(now: number = Date.now()): ArenaInfo[] {
  const out: ArenaInfo[] = [];
  for (const a of listArenas()) {
    if (a.status !== 'building' || live?.id === a.id) continue;
    out.push(putInfo({ ...a, status: 'paused', reason: ENGINE_STOPPED_REASON, builtAt: new Date(now).toISOString() }));
  }
  return out;
}

/**
 * Resumes each paused arena (planted or past) whose repo still qualifies, one after
 * another, each while the heavy gate holds (a later night's work; never a
 * new arena, which only his click builds). Returns the arenas it moved.
 */
export async function resumeArenas(now: number, tier: ArenaTier = 'hard', o: { signal?: AbortSignal } = {}): Promise<ArenaInfo[]> {
  const out: ArenaInfo[] = [];
  const began = Date.now();
  for (const a of listArenas()) {
    // only the tier asked for (Dec 18): the tick's early resume is the hard tier's, and a paused easy build goes
    // on in the easy tier's own slot (`buildEasyDue`), which the tick reaches after the night's sealed race
    if (a.status !== 'paused' || tierOf(a) !== tier || live || o.signal?.aborted) continue;
    const repo = getRepo(a.repo);
    if (!repo || refusal(repo)) continue;
    // each build can run for hours: the gate is read at the time the next one would start, not when the pass began
    const g = await readGate('heavy', now + (Date.now() - began));
    if (!g.ok) break;
    out.push(await build(a.kind, repo, now, { signal: o.signal }, tierOf(a)));
  }
  return out;
}

// ---------------------------------------------------------------- lessons (Dec 10)

/**
 * A lesson (Dec 10): a planted bug graded like a build's, kept apart from every split, whose only use is a
 * LoRA example (lora.ts `lessonExamples`) that asks exactly as a race asks a task naming no file and
 * learns the first read_file call on the bug's file. On Dec 9 lora-b030972b, trained on 126 exploring
 * examples whose prompt was a commit's request, scored 0 of 30 with no read_file call at all.
 */
export interface Lesson {
  arena: string;
  repo: string;
  /** The candidate's key in the arena's lesson state. */
  key: string;
  /** The file the broken line is in: what the learned read_file call reads. */
  file: string;
  /** What a race would show for it: a planted task that names no file. */
  input: PlantedInput;
  /** When it was graded. */
  at: string;
}

interface LessonState {
  arena: string;
  /** The arena's pinned commit the lessons were planted at. */
  sha: string;
  candidates: Array<Candidate & { at?: string }>;
  /** The grading time spent on this arena's lessons, by night (`nightOf`): only the current night is kept. */
  spent?: Record<string, number>;
  /** Set when a draw (Dec 13) found no candidate not yet tried in a file the suite reaches: nothing more is drawn at this commit. */
  exhausted?: boolean;
}

const LESSON_CAPS_DEFAULT = { ...LESSONS };
/** The most draws of lessons one arena gets in one call (Dec 13): a draw whose every candidate is graded in no time never loops on. */
export const LESSON_DRAWS_PER_CALL = 3;
type LessonGrade = (id: string, repo: Repo, mutant: Mutant, timeoutMs: number, signal: AbortSignal, log: (l: RunLogLine) => void, rootId: string) => Promise<Graded>;
const realLessonGrade: LessonGrade = (id, repo, mutant, timeoutMs, signal, log, rootId) => grade(id, repo, plantIn(mutant), timeoutMs, signal, log, rootId);
let lessonGrade: LessonGrade = realLessonGrade;

/** Replaces how a lesson is graded (tests); null restores the real grade. */
export function setLessonGrade(fn: ((mutant: Mutant) => Promise<{ skipped: boolean; failed: boolean; aborted: boolean; output: string }>) | null): void {
  lessonGrade = fn ? async (_i, _r, m) => ({ passed: false, ms: 0, ...(await fn(m)) }) : realLessonGrade;
}
let lessonCaps: { perArena: number; tries: number; nightMs: number } = { ...LESSONS };

/** Replaces the lesson caps (tests); null restores LESSONS. */
export function setLessonCaps(o: { perArena: number; tries: number; nightMs: number } | null): void {
  lessonCaps = { ...(o ?? LESSON_CAPS_DEFAULT) };
}

const lessonFile = (id: string) => join(arenaDir(id), 'lessons.json');
/** The lessons' own grading root: never the build's, and never one a race's scratch sweep or a repair takes. */
const lessonRunId = (id: string) => `arena-${id}-lesson`;

/** An arena's lesson state; null when it has none yet; `unreadable` when the file is there and cannot be read, never to be planted over. */
function readLessons(id: string): LessonState | null | 'unreadable' {
  let text: string;
  try {
    text = readFileSync(lessonFile(id), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable';
  }
  try {
    const s = JSON.parse(text) as LessonState;
    return s && Array.isArray(s.candidates) && typeof s.sha === 'string' ? s : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** The lesson state when it can be read, else null (none, or unreadable). */
function lessonState(id: string): LessonState | null {
  const s = readLessons(id);
  return s === 'unreadable' ? null : s;
}

/** Written whole or not at all: a temp file renamed over the last. */
function writeLessons(s: LessonState): void {
  mkdirSync(arenaDir(s.arena), { recursive: true });
  const tmp = `${lessonFile(s.arena)}.tmp`;
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, lessonFile(s.arena));
}

/** Every lesson candidate of an arena, tried or not (empty before any was planted). */
export function lessonCandidatesOf(id: string): Candidate[] {
  return lessonState(id)?.candidates ?? [];
}

/**
 * What no lesson of `repo` may hold, from every task of every arena of the repo, of any split (sealed,
 * race and breeding, which screens race on): the file any planted task's bug is in and every source file
 * a past task's fix changed, so no race, screen or voyage scores a first read the adapter was taught on
 * that very file; and the line of each planted bug.
 */
function lessonBars(repo: string): { lines: Set<string>; files: Set<string> } {
  const lines = new Set<string>();
  const files = new Set<string>();
  const rows = openDb().prepare('SELECT t.split AS split, t.json AS json FROM arena_tasks t JOIN arenas a ON a.id = t.arena WHERE a.repo = ?').all(repo) as Array<{ split: string; json: string }>;
  for (const r of rows) {
    try {
      const truth = (JSON.parse(r.json) as { truth?: Partial<PlantedTruth> & Partial<PastTruth> }).truth;
      if (truth?.kind === 'planted' && typeof truth.file === 'string') {
        lines.add(`${truth.file}\n${truth.line}`);
        files.add(truth.file);
      }
      if (truth?.kind === 'past' && Array.isArray(truth.sourceFiles)) for (const f of truth.sourceFiles) if (typeof f === 'string') files.add(f);
    } catch {
      // a row that does not parse bars nothing more
    }
  }
  return { lines, files };
}

/** Scripts whose imports `suiteReach` follows. */
const REACH_JS = /\.(?:[mc]?[jt]sx?)$/i;
const REACH_PY = /\.py$/i;
/** The most test files `suiteReach` starts from, and the most files it follows from them, so a huge repo cannot hold the lessons up. */
const REACH_MAX_ROOTS = 20_000;
const REACH_MAX_FILES = 5000;

/**
 * The tracked files a repo's tests can reach (Dec 13), from every test file (`protectedReason`) that is
 * JS, TS or Python: relative `import`, `export ... from`, `import()` and `require()` of JS and TS (a `.js`
 * specifier may name its `.ts`, a bare one its extension or `index`), Python's `import` and `from ...
 * import`, followed through every file reached; and, in a test file only, a quoted path or a `join(...)`
 * of quoted parts that names a tracked file (a suite that loads `js/forge.js` into a vm, or reads
 * `r3d/vegas.js`). Null when no test file is one it can read, so a suite of another language is not
 * taken to reach nothing, and null when there are more test files than `REACH_MAX_ROOTS` or more files
 * reached than `REACH_MAX_FILES` follows: a reach cut short is unknown, never taken as all there is. Lessons are drawn only from what it reaches (Dec 13): on Dec 12 every
 * lesson of ember (0 of 40) and all but two of f1pixelcup's were planted in files no test touches,
 * so the suite passed with the bug in.
 */
export function suiteReach(base: string, files: readonly string[], command: string): Set<string> | null {
  const tracked = new Set(files);
  const roots = files.filter((f) => (REACH_JS.test(f) || REACH_PY.test(f)) && protectedReason(f, command) !== null);
  if (!roots.length || roots.length > REACH_MAX_ROOTS) return null;
  const read = (f: string): string | null => {
    try {
      const p = join(base, f);
      const st = lstatSync(p);
      if (!st.isFile() || st.size > MAX_SOURCE_BYTES) return null;
      const text = readFileSync(p, 'utf8');
      return text.includes('\0') ? null : text;
    } catch {
      return null;
    }
  };
  /** A tracked file `spec` names from `dir`, trying `.ts` for `.js`, and an extension or index when it has none. */
  const resolve = (dir: string, spec: string, guess: boolean): string | null => {
    const raw = posix.normalize(posix.join(dir, spec));
    if (raw === '.' || raw.startsWith('../') || raw === '..' || raw.startsWith('/')) return null;
    const tries = [raw];
    const ext = /\.[mc]?jsx?$/.exec(raw);
    if (ext) for (const e of ['.ts', '.tsx', '.mts', '.cts']) tries.push(raw.slice(0, -ext[0].length) + e);
    if (guess) for (const e of ['.js', '.ts', '.mjs', '.cjs', '.jsx', '.tsx', '.mts', '.cts']) tries.push(raw + e, `${raw}/index${e}`);
    return tries.find((t) => tracked.has(t)) ?? null;
  };
  const pyModule = (dir: string, mod: string): string[] => {
    const dots = /^\.*/.exec(mod)![0].length;
    const rest = mod.slice(dots).split('.').filter(Boolean).join('/');
    let bases: string[];
    if (dots) {
      let d = dir;
      for (let i = 1; i < dots; i++) d = posix.dirname(d);
      bases = [d === '.' ? '' : d];
    } else bases = ['', dir, 'src'];
    const out: string[] = [];
    for (const b of bases) {
      const p = rest ? posix.join(b, rest) : b;
      for (const t of [`${p}.py`, posix.join(p, '__init__.py')]) if (tracked.has(t.replace(/^\.\//, ''))) out.push(t.replace(/^\.\//, ''));
    }
    return out;
  };
  const reached = new Set<string>(roots);
  const queue = [...roots];
  const isRoot = new Set(roots);
  /** Files followed that no test is: the roots are bounded on their own, so many tests never starve the imports. */
  let followed = 0;
  while (queue.length) {
    const f = queue.shift()!;
    if (!isRoot.has(f) && ++followed > REACH_MAX_FILES) return null;
    const text = read(f);
    if (text === null) continue;
    const dir = posix.dirname(f) === '.' ? '' : posix.dirname(f);
    const found: string[] = [];
    if (REACH_JS.test(f)) {
      for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g)) {
        if (!m[2].startsWith('.')) continue;
        const r = resolve(dir, m[2], true);
        if (r) found.push(r);
      }
    } else {
      for (const m of text.matchAll(/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+([\w., \t()]+)/gm)) {
        found.push(...pyModule(dir, m[1]));
        for (const name of m[2].replace(/[()]/g, '').split(',')) {
          const n = name.trim().split(/\s+/)[0];
          if (/^\w+$/.test(n)) found.push(...pyModule(dir, m[1].endsWith('.') ? `${m[1]}${n}` : `${m[1]}.${n}`));
        }
      }
      for (const m of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) {
        for (const part of m[1].split(',')) {
          const n = part.trim().split(/\s+/)[0];
          if (n) found.push(...pyModule(dir, n));
        }
      }
    }
    if (isRoot.has(f)) {
      // a path the test names whole, from its folder or the repo's root
      for (const m of text.matchAll(/(['"`])([^'"`\n$]{1,300})\1/g)) {
        if (!/[./]/.test(m[2])) continue;
        const r = resolve(dir, m[2], false) ?? resolve('', m[2], false);
        if (r) found.push(r);
      }
      // a path the test joins from quoted parts: path.join(__dirname, '..', 'r3d', 'vegas.js')
      for (const m of text.matchAll(/\bjoin\s*\(([^()]*)\)/g)) {
        const parts = [...m[1].matchAll(/(['"`])([^'"`\n$]+)\1/g)].map((x) => x[2]);
        if (parts.length < 2) continue;
        const spec = parts.join('/');
        const r = resolve(dir, spec, false) ?? resolve('', spec, false);
        if (r) found.push(r);
      }
    }
    for (const r of found) {
      if (reached.has(r)) continue;
      reached.add(r);
      queue.push(r);
    }
  }
  return reached;
}

const barred = (bars: { lines: Set<string>; files: Set<string> }, m: Mutant) => bars.lines.has(`${m.file}\n${m.line}`) || bars.files.has(m.file);

/** What one draw of lessons found (Dec 13). */
interface LessonDraw {
  /** New candidates, at most `LESSONS.tries`, never a key the build or an earlier draw planted. */
  fresh: Candidate[];
  /** Plantable files no task of the repo's arenas holds. */
  free: number;
  /** Of those, the files the suite reaches (`suiteReach`) or a planted bug was caught in; null when the reach is unknown. */
  reached: number | null;
  /** Files that could not be read this time: a draw that met one is never the last. */
  unread: number;
}

/**
 * Draws fresh lesson candidates for an arena (Dec 13): only in plantable files no task bars and the suite
 * can catch a bug in, that is files `suiteReach` finds or files a planted bug, of the build or a lesson,
 * was caught in; never a key the build or the lessons tried. Files a bug was caught in come first, then
 * files never tried, then files whose every tried bug the suite missed.
 */
async function drawLessons(info: ArenaInfo, repo: Repo, state: BuildState, s: LessonState, bars: ReturnType<typeof lessonBars>): Promise<LessonDraw> {
  const command = repo.checks?.test ?? '';
  const files = await trackedFiles(info.id, info.sha);
  const history = new Map<string, { tried: number; kept: number }>();
  for (const c of [...state.candidates!, ...s.candidates]) {
    if (c.state === 'untried') continue;
    const h = history.get(c.mutant.file) ?? { tried: 0, kept: 0 };
    h.tried++;
    if (c.state === 'kept') h.kept++;
    history.set(c.mutant.file, h);
  }
  const free = files.filter((f) => mutable(f) && !protectedReason(f, command) && !bars.files.has(f));
  const reach = suiteReach(arenaBase(info.id), files, command);
  const only = new Set(free.filter((f) => !reach || reach.has(f) || (history.get(f)?.kept ?? 0) > 0));
  const rank = (f: string) => {
    const h = history.get(f);
    return !h ? 1 : h.kept > 0 ? 0 : 2;
  };
  const keys = new Set([...state.candidates!, ...s.candidates].map((c) => c.key));
  const seen = { unread: 0 };
  const fresh = only.size ? (await plant(info.id, info.sha, command, 1_000_000, only, seen)).filter((c) => !keys.has(c.key) && !barred(bars, c.mutant)) : [];
  // a stable sort: the seeded order holds within each rank
  fresh.sort((a, b) => rank(a.mutant.file) - rank(b.mutant.file));
  return { fresh: fresh.slice(0, lessonCaps.tries), free: free.length, reached: reach ? only.size : null, unread: seen.unread };
}

/** The planted arenas lessons are drawn from: built (ready or spent) at a commit their build state still holds. */
function lessonArenas(): ArenaInfo[] {
  // never the easy tier (Dec 18): its tasks bar their files from lessons as every task does, and the night's lesson time stays the hard tier's
  return listArenas().filter((a) => a.kind === 'planted' && tierOf(a) === 'hard' && (a.status === 'ready' || a.status === 'spent') && SHA.test(a.sha));
}

/**
 * The kept lessons of one arena or of every planted arena, each read again against `lessonBars` (a later
 * build's task on its line, or a file sealed since, takes it out), oldest first.
 */
export function lessonsOf(id?: string): Lesson[] {
  const out: Lesson[] = [];
  const bars = new Map<string, ReturnType<typeof lessonBars>>();
  for (const a of lessonArenas()) {
    if (id !== undefined && a.id !== id) continue;
    const s = lessonState(a.id);
    if (!s || s.sha !== a.sha) continue;
    if (!bars.has(a.repo)) bars.set(a.repo, lessonBars(a.repo));
    const bar = bars.get(a.repo)!;
    // the test command as the arena's own tasks show it (a race shows what the build stored), else the repo's
    const shown = (openDb().prepare('SELECT json FROM arena_tasks WHERE arena = ? ORDER BY id LIMIT 1').get(a.id) as { json: string } | undefined)?.json;
    let test = getRepo(a.repo)?.checks?.test ?? '';
    try {
      const t = shown ? (JSON.parse(shown) as { input?: { test?: unknown } }).input?.test : undefined;
      if (typeof t === 'string') test = t;
    } catch {
      // the repo's command
    }
    for (const c of s.candidates) {
      if (c.state !== 'kept' || barred(bar, c.mutant)) continue;
      out.push({ arena: a.id, repo: a.repo, key: c.key, file: c.mutant.file, input: { kind: 'planted', repo: a.repo, test, failing: c.failing, output: c.output }, at: c.at ?? a.builtAt });
    }
  }
  return out.sort((x, y) => x.at.localeCompare(y.at) || x.arena.localeCompare(y.arena) || x.key.localeCompare(y.key));
}

export interface PlantLessonsResult {
  /**
   * `done`: every arena had what it could, or the night's time for lessons is spent; `waiting`: the gate or a
   * train stopped it, to go on at a later tick; `refused`: nothing may be planted now; `failed`: it broke.
   */
  status: 'done' | 'waiting' | 'refused' | 'failed';
  reason: string | null;
  /** Lessons kept by this call. */
  planted: number;
}

/**
 * Plants and grades lessons (Dec 10) for each built planted arena whose repo still qualifies
 * (`refusal`), as a build grades a bug: a fresh clone of the arena base, the bug planted, the repo's
 * test command under the tool profile with no network, cut at the arena's mutant cap. Its candidates
 * come from `plant` over the base (`drawLessons`), only in files the suite reaches (Dec 13), never a key
 * the build or an earlier draw planted and never a file any task of the repo's arenas is in, of any split
 * (`lessonBars`); each is graded once, in the lessons' own root, and kept when the suite fails. At most
 * `LESSONS.perArena` kept per arena, drawn `LESSONS.tries` at a time until a draw finds nothing new, and
 * `LESSONS.nightMs` of grading a night over every call (kept by night in each lessons.json). Its train
 * and the build slot are taken before its first gate read, so nothing starts in between. Nothing here touches `arena_tasks`,
 * Beagle's store or any sealed hash: lessons live in `<school>/arenas/<id>/lessons.json`.
 *
 * Run by the school's tick, behind the heavy gate (read before each grade and every GATE.pollMs while
 * one runs), holding a train of kind `arena`, so it waits for every other train as a build does.
 */
export async function plantLessons(now: number, o: { signal?: AbortSignal } = {}): Promise<PlantLessonsResult> {
  const out: PlantLessonsResult = { status: 'done', reason: null, planted: 0 };
  if (!getSettings().school.enabled) return { ...out, status: 'refused', reason: 'The Institute is off' };
  if (live) return { ...out, status: 'waiting', reason: `An arena is being built (${live.repo})` };
  if (liveTrains().length > 0) return { ...out, status: 'waiting', reason: BUSY_REFUSAL };
  const night = nightOf(now);
  const work: Array<{ info: ArenaInfo; repo: Repo; state: BuildState }> = [];
  /** The time already spent grading lessons tonight, over every arena. */
  let spentBefore = 0;
  for (const a of lessonArenas()) {
    const s = readLessons(a.id);
    if (s === 'unreadable') {
      // never planted over: what it holds may be lessons already graded
      console.error(`palimpsest: the lessons of ${a.id} could not be read; none are planted for it until the file is fixed or removed`);
      continue;
    }
    if (s) spentBefore += s.spent?.[night] ?? 0;
    const repo = getRepo(a.repo);
    const state = readState(a.id);
    if (!repo || refusal(repo) || !state || state.sha !== a.sha || !state.candidates || !existsSync(arenaBase(a.id))) continue;
    const ok = s && s.sha === a.sha;
    // a dry arena is drawn again (Dec 13) until a draw finds nothing new
    if (ok && (s.candidates.filter((c) => c.state === 'kept').length >= lessonCaps.perArena || (s.exhausted && !s.candidates.some((c) => c.state === 'untried')))) continue;
    work.push({ info: a, repo, state });
  }
  if (!work.length) return out;
  if (spentBefore >= lessonCaps.nightMs) return { ...out, reason: "the night's time for lessons is spent" };
  // The fastest suites first (Dec 12): on Dec 11 palimpsest's arena, the oldest, came first with a 314 s suite and took
  // the whole night's time for 5 lessons, while ember's (0.4 s) and f1pixelcup's (3.4 s) would each have had their 20
  // in minutes and got none. A suite never timed goes last.
  work.sort((x, y) => (x.state.headMs ?? Infinity) - (y.state.headMs ?? Infinity) || x.info.id.localeCompare(y.info.id));

  // Held before the first await (the gate read): a build or a train that would start meanwhile sees it and waits.
  live = { id: `lessons-${work[0].info.id}`, repo: work[0].info.repo };
  const started = Date.now();
  const at = () => now + (Date.now() - started);
  const ctl = new AbortController();
  const train: TrainState = { id: `train-arena-${randomUUID().slice(0, 8)}`, kind: 'arena', status: 'running', reason: null, startedAt: new Date(now).toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 };
  const unhold = holdTrain(train, (reason) => ctl.abort(reason));
  const unregister = registerAbort(() => ctl.abort(TURNED_OFF_REASON));
  const onOuter = () => ctl.abort(o.signal?.reason ?? 'stopped');
  o.signal?.addEventListener('abort', onOuter, { once: true });
  const signal = ctl.signal;
  const checkGate = async () => {
    if (signal.aborted) return;
    try {
      const g = await readGate('heavy', at());
      if (!g.ok && !signal.aborted) ctl.abort(g.reason ?? 'the gate closed');
    } catch (err) {
      if (!signal.aborted) ctl.abort(`the gate could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  let gateTimer: ReturnType<typeof setInterval> | null = null;
  const stopReason = () => (typeof signal.reason === 'string' ? signal.reason : TURNED_OFF_REASON);
  let giveBack: () => void = () => {};
  let worked = false;
  /** Grading time spent by this call. */
  let spentNow = 0;
  /** Repos whose every plantable file holds a task, so nothing could be planted for them. */
  const barren: string[] = [];
  /** Repos whose every file their tests reach holds a task, though other files are free. */
  const unreached: string[] = [];
  /** Repos whose free files the tests reach have no line a new bug could be planted in. */
  const unplantable: string[] = [];
  try {
    const first = await readGate('heavy', at());
    if (!first.ok) return { ...out, status: 'waiting', reason: first.reason ?? 'the gate closed' };
    gateTimer = setInterval(() => void checkGate(), gatePollMs);
    gateTimer.unref?.();
    giveBack = await takeMachine('lessons for the LoRA');
    worked = true;
    for (const { info, repo, state } of work) {
      const rootId = lessonRunId(info.id);
      await clearRoot(rootId);
      const bars = lessonBars(info.repo);
      const read = readLessons(info.id);
      if (read === 'unreadable') continue;
      let s: LessonState = read && read.sha === info.sha ? read : { arena: info.id, sha: info.sha, candidates: [], spent: {} };
      if (s !== read) writeLessons(s);
      const log = (line: RunLogLine) => {
        try {
          appendFileSync(join(arenaDir(info.id), 'lessons.log.jsonl'), `${JSON.stringify(line)}\n`);
        } catch {
          // best effort
        }
      };
      const kept = () => s.candidates.filter((x) => x.state === 'kept').length;
      try {
        let draws = 0;
        while (kept() < lessonCaps.perArena) {
          if (!s.candidates.some((c) => c.state === 'untried')) {
            if (s.exhausted) break;
            // at most a few draws an arena a call: the rest waits for a later call
            if (draws >= LESSON_DRAWS_PER_CALL) break;
            if (signal.aborted) return { ...out, status: 'waiting', reason: stopReason() };
            // a draw is never made once the night's time is spent, by this arena or another
            if (spentBefore + spentNow >= lessonCaps.nightMs) return { ...out, reason: "the night's time for lessons is spent" };
            draws++;
            // fresh candidates (Dec 13): the first pool, or another once every one drawn is tried; its time is the night's
            const t0 = Date.now();
            const d = await drawLessons(info, repo, state, s, bars);
            const ms = Math.max(1, Date.now() - t0);
            spentNow += ms;
            s.spent = { [night]: (s.spent?.[night] ?? 0) + ms };
            s.candidates.push(...d.fresh);
            // a file that could not be read may be read next time, and a reach cut short is not all there is
            if (!d.fresh.length && d.unread === 0) s.exhausted = true;
            writeLessons(s);
            if (!d.fresh.length) {
              if (s.candidates.length || !s.exhausted) break;
              if (d.free === 0) {
                barren.push(info.repo);
                console.error(`palimpsest: no lesson could be planted for ${info.id}: every file a bug could be planted in holds a task of ${info.repo}'s arenas`);
              } else if (d.reached === 0) {
                unreached.push(info.repo);
                console.error(`palimpsest: no lesson could be planted for ${info.id}: every file ${info.repo}'s tests import or read holds a task of its arenas, and the ${d.free} files left free are ones no test reaches, where the suite would pass with the bug in`);
              } else {
                unplantable.push(info.repo);
                console.error(`palimpsest: no lesson could be planted for ${info.id}: the ${d.reached ?? d.free} free files ${info.repo}'s tests reach have no line a new bug could be planted in`);
              }
              break;
            }
          }
          for (const c of s.candidates) {
            if (c.state !== 'untried') continue;
            if (kept() >= lessonCaps.perArena) break;
            if (signal.aborted) return { ...out, status: 'waiting', reason: stopReason() };
            // the night's time over every call and arena: the rest waits for the next night, never a later tick of this one
            if (spentBefore + spentNow >= lessonCaps.nightMs) return { ...out, reason: "the night's time for lessons is spent" };
            const g0 = await readGate('heavy', at());
            if (!g0.ok) return { ...out, status: 'waiting', reason: g0.reason ?? 'the gate closed' };
            // a line a task took since the pool was planted is never graded
            if (barred(bars, c.mutant)) {
              c.state = 'skipped';
              writeLessons(s);
              continue;
            }
            const t0 = Date.now();
            const g = await lessonGrade(info.id, repo, c.mutant, mutantCapMs(state.headMs), signal, log, rootId);
            const ms = Math.max(1, Date.now() - t0);
            spentNow += ms;
            s.spent = { [night]: (s.spent?.[night] ?? 0) + ms };
            if (g.aborted) {
              writeLessons(s);
              return { ...out, status: 'waiting', reason: stopReason() };
            }
            c.state = g.skipped ? 'skipped' : g.failed ? 'kept' : 'dropped';
            c.failing = c.state === 'kept' ? failingTests(g.raw ?? g.output) : [];
            c.output = c.state === 'kept' ? g.output : '';
            c.at = new Date(at()).toISOString();
            if (c.state === 'kept') out.planted++;
            writeLessons(s);
          }
        }
        if (kept() < lessonCaps.perArena && s.exhausted && s.candidates.length) {
          console.error(`palimpsest: the lessons of ${info.id} ran dry with ${kept()} of ${lessonCaps.perArena} kept (${s.candidates.length} tried): no file the suite reaches has a bug left to plant`);
        }
      } finally {
        await clearRoot(rootId);
      }
    }
    if (barren.length && !out.planted) out.reason = `No lesson could be planted for ${[...new Set(barren)].join(', ')}: every file a bug could be planted in holds a task of its arenas`;
    else if (unreached.length && !out.planted) out.reason = `No lesson could be planted for ${[...new Set(unreached)].join(', ')}: every file its tests import or read holds a task of its arenas`;
    else if (unplantable.length && !out.planted) out.reason = `No lesson could be planted for ${[...new Set(unplantable)].join(', ')}: the free files its tests reach have no line a new bug could be planted in`;
    return out;
  } catch (err) {
    return { ...out, status: 'failed', reason: `The lessons failed: ${(err as Error).message}` };
  } finally {
    if (worked) {
      const seconds = Math.round(((Date.now() - started) / 1000) * 1000) / 1000;
      charge({
        runId: `lessons-${train.id}`,
        firmId: null,
        model: ARENA_BUILD_MODEL,
        kind: 'school',
        usage: { weightedTokens: 0, seconds, usd: 0, credits: localCredits(seconds, 0) },
        unattended: unattended(now),
        at: at(),
      });
    }
    giveBack();
    if (gateTimer) clearInterval(gateTimer);
    o.signal?.removeEventListener('abort', onOuter);
    unregister();
    unhold();
    live = null;
  }
}

/** The repos an arena could be built from now (connected, market on, with a test command). */
export function arenaRepos(): Repo[] {
  return listRepos().filter((r) => refusal(r) === null);
}

// ---------------------------------------------------------------- racing (ruling 21)

/** The turns a racing agent gets on an arena task (ruling 21). */
export const ARENA_MAX_TURNS = 24;
/** The most any one tool call returns to a racer (the broker's own per-stream cap, 64 KB); past it, the tail is kept. */
export const ARENA_TOOL_OUTPUT = MAX_RETURN_BYTES;
/** The arena's tools, by Beagle's names. */
export const ARENA_TOOLS = ['read_file', 'list_files', 'search', 'run_tests'] as const;
/** A Palimpsest agent's tool as the arena's: edit and write have none here, since the answer is the edit. */
const TOOL_OF: Record<string, (typeof ARENA_TOOLS)[number]> = { read: 'read_file', glob: 'list_files', grep: 'search', run: 'run_tests' };
/** The most lines read_file returns in one call. */
const READ_LINES = 400;
/** At most this many edits in one answer. */
const MAX_EDITS = 50;
/**
 * The grade's suite is cut this long before Beagle's grader timeout
 * (`graderTimeoutMs`, CHECK_MS), so a hanging suite is killed and scored 0
 * by the grade itself, with its clone removed, rather than left running
 * after Beagle gives up on the grade.
 */
const GRADE_MARGIN_MS = 30_000;

export interface ArenaEdit {
  file: string;
  find: string;
  replace: string;
}

/** The arenas this process registered with Beagle. */
const registered = new Set<string>();

/** The task trees the read tools look at, one per task, kept for a race's later turns. */
const views = new Map<string, Promise<Scratch | { error: string }>>();
/** Every scratch run root this process has open (views, run_tests, grades). */
const liveScratch = new Set<string>();
let exitHook = false;

interface Scratch {
  runId: string;
  runRoot: string;
  dir: string;
}

const noLog = (_l: RunLogLine) => {};

/** An arena task by its id. */
function taskById(id: string): ArenaTask | null {
  const row = openDb().prepare('SELECT json FROM arena_tasks WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as ArenaTask) : null;
}

/**
 * A fresh scratch clone of the arena base, under its own run root, made into
 * the task's tree: a planted bug planted (never through a link), or a past
 * change's parent with its tests applied (`pastTaskTree`). In both the
 * clone's history is replaced by one fresh commit of the task's state
 * (`freshHistory`), so nothing can reach the head or the fix.
 */
async function scratchFor(arenaId: string, truth: PlantedTruth | PastTruth, purpose: 'view' | 'try' | 'grade'): Promise<Scratch | { error: string }> {
  const base = arenaBase(arenaId);
  if (!existsSync(base)) return { error: 'This arena has no base any more; it must be built again' };
  const runId = `arena-${arenaId}-${purpose}-${randomUUID().slice(0, 8)}`;
  const runRoot = join(paths().runs, runId);
  liveScratch.add(runId);
  try {
    for (const d of ['tmp', 'ctmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
    controlFilesFor(runId);
    const dir = join(runRoot, 'repo');
    cpSync(base, dir, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
    // No code has run in this clone yet: its .git/config is the base's.
    recordGitConfig(dir);
    const why = truth.kind === 'past' ? await pastTaskTree(dir, truth) : await plantedTaskTree(dir, truth);
    if (why) {
      await dropScratch(runId);
      return { error: noLocalPaths(why) };
    }
    return { runId, runRoot, dir };
  } catch (err) {
    await dropScratch(runId);
    return { error: noLocalPaths(`the task's copy could not be made: ${(err as Error).message}`) };
  }
}

/** The planted bug's tree: the bug written in (only into a regular file inside the clone), then one fresh commit of it as its whole history. */
async function plantedTaskTree(dir: string, truth: Mutant): Promise<string | null> {
  const why = await plantIn(truth)(dir);
  if (why) return why;
  return freshHistory(dir);
}

async function dropScratch(runId: string): Promise<void> {
  await clearRoot(runId);
  liveScratch.delete(runId);
}

/**
 * A path a racer named, as a clean path relative to the clone, or null when
 * it is absolute, climbs out (`..`), or names `.git`.
 */
function relPath(path: unknown): string | null {
  if (path === undefined || path === null || path === '') return '.';
  if (typeof path !== 'string' || path.includes('\0') || isAbsolute(path)) return null;
  const n = normalize(path).replace(/\/+$/, '');
  if (n === '.' || n === '') return '.';
  if (n === '..' || n.startsWith(`..${sep}`)) return null;
  if (n.split('/').some((p) => p.toLowerCase() === '.git')) return null;
  return n;
}

/**
 * Whether `rel` lies under the clone with no link anywhere on the way: each
 * component is lstat-ed (a symlink refuses), and the realpath must be the
 * clone's realpath joined with `rel`. `want` names what it must be.
 */
function underClone(dir: string, rel: string, want: 'file' | 'dir' | 'any'): boolean {
  try {
    // The on-disk spelling, so a path in another case (APFS ignores case) is refused.
    const root = realpathSync.native(dir);
    if (rel === '.') return want !== 'file';
    let at = dir;
    for (const part of rel.split('/')) {
      at = join(at, part);
      if (lstatSync(at).isSymbolicLink()) return false;
    }
    const st = lstatSync(at);
    if (want === 'file' && !st.isFile()) return false;
    if (want === 'dir' && !st.isDirectory()) return false;
    if (want === 'any' && !st.isFile() && !st.isDirectory()) return false;
    return realpathSync.native(at) === join(root, rel);
  } catch {
    return false;
  }
}

const OUTSIDE = "The path is a link, lies outside the task's copy, or is not there; file tools never follow a link.";

/** Folders whose files are tests or test support, at any depth, compared lower-cased (APFS ignores case). */
const ARENA_TEST_FOLDERS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'e2e', '__mocks__', 'fixtures']);
/** Test configuration and runner files, by lower-cased name. */
const TEST_CONFIG = [
  /^conftest\.py$/,
  /\.config\.[^.]+$/,
  /^\.[^/]*rc(\.[^.]+)?$/,
  /^(mocharc|nycrc|c8rc|avarc|jestrc|vitestrc|karmarc|babelrc|swcrc|eslintrc|prettierrc|stylelintrc|npmrc|yarnrc|pnpmrc|coveragerc|pylintrc|flake8rc)(\.[^.]+)?$/,
  /^setuptests\./,
  /^test-setup\./,
  /^(jest|vitest|karma)\./,
  /\.sh$/,
  /^package\.json$/,
  /^(pytest|tox)\.ini$/,
  /^makefile$/,
];
const TESTS_REFUSED = 'the tests may not be changed';
const CONFIG_REFUSED = 'test configuration and runner files may not be changed';

/** The repo paths a test command names (`node --test test/a.js`, `sh scripts/check.sh`), relative and lower-cased; only a file named whole is protected by it, never a folder's contents. */
function commandPaths(command: string): string[] {
  const out: string[] = [];
  for (const raw of command.split(/[\s;&|()]+/)) {
    let tok = raw.replace(/^['"]|['"]$/g, '');
    if (!tok || tok.startsWith('-') && !tok.includes('=')) continue;
    if (tok.includes('=')) tok = tok.slice(tok.indexOf('=') + 1);
    const rel = relPath(tok);
    if (rel && rel !== '.' && /[/.]/.test(rel)) out.push(rel.toLowerCase());
  }
  return out;
}

/**
 * Why a racer may not edit `rel` (ruling 21), or null: a test file or a
 * file in a test folder (its setup files with it), test configuration or a
 * runner file (setup only by a test setup name: `setupTests.*`,
 * `test-setup.*`, `jest.setup.*`, `vitest.setup.*`), or a file the
 * declared test command names (never a whole folder it names). Every
 * comparison is on the path lower-cased, since APFS ignores case.
 */
export function protectedReason(rel: string, command: string): string | null {
  const lower = rel.toLowerCase();
  const parts = lower.split('/');
  const name = parts[parts.length - 1];
  if (isTestFile(rel) || isTestFile(lower) || parts.slice(0, -1).some((p) => ARENA_TEST_FOLDERS.has(p))) return TESTS_REFUSED;
  if (TEST_CONFIG.some((re) => re.test(name))) return CONFIG_REFUSED;
  for (const c of commandPaths(command)) if (lower === c) return CONFIG_REFUSED;
  return null;
}

/**
 * Applies an answer's edits to a scratch clone (ruling 21): source files
 * only, never a test file, test configuration or a file the test command
 * names (`protectedReason`), never through a link, outside the clone or in
 * another case than the file's own, and each `find` exactly once in its
 * file. An empty `find` creates a new source file whose whole text is the
 * `replace` (`createSource`, Dec 2), never over a file that is there. Null
 * when all applied, else why not (and the clone is thrown away by the caller).
 */
export function applyEdits(dir: string, edits: unknown, command: string): string | null {
  return applyEditsWith(dir, edits, (file) => protectedReason(file, command) ?? (isSourceFile(file) ? null : `${file} is not a source file; only source files may be edited`));
}

/**
 * What `applyEditsWith` wrote, to undo it (`rollbackEdits`): each file's
 * text before (null for a file it created), and each folder it made.
 */
export interface EditJournal {
  files: Array<{ file: string; before: string | null }>;
  dirs: string[];
}

export function newJournal(): EditJournal {
  return { files: [], dirs: [] };
}

/**
 * Why a graduate's market work may not change `file` (Dec 2), or null: the
 * allowed set is the job's scope, test files included; never a hidden file
 * or folder (any part starting with a dot), never a path `denied()` keeps
 * out of every scope, and nothing at all under an empty scope.
 */
export function scopeRefusal(file: string, scope: readonly string[]): string | null {
  if (file.split('/').some((p) => p.startsWith('.'))) return `${file} is hidden or lies in a hidden folder; it is never changed here`;
  const deny = denied(file);
  if (deny) return `${file} is never in scope (${deny})`;
  if (!scope.length || !scope.some((g) => globRegex(g).test(file))) return `${file} is outside the job's scope`;
  return null;
}

/**
 * Applies an answer's edits to a graduate's market clone (Dec 2) by the
 * arena's rules (no link, no climb out, no other case, each find exactly
 * once, an empty find creating a new file under `createSource`'s rules and
 * deny-list), with the allowed set the job's scope (`scopeRefusal`) in
 * place of "source files that are not tests". Every write is journaled,
 * for the caller to undo. Null when all applied, else why not.
 */
export function applyScopedEdits(dir: string, edits: unknown, scope: readonly string[], journal: EditJournal): string | null {
  return applyEditsWith(dir, edits, (file) => scopeRefusal(file, scope), journal);
}

/** The arena's applier with what may be changed as a parameter: `allow` says why a file may not be, or null. */
function applyEditsWith(dir: string, edits: unknown, allow: (file: string) => string | null, journal?: EditJournal): string | null {
  if (!Array.isArray(edits)) return 'edits must be a list';
  if (edits.length > MAX_EDITS) return `at most ${MAX_EDITS} edits`;
  for (const e of edits as Array<Partial<ArenaEdit> | null>) {
    if (!e || typeof e !== 'object' || typeof e.file !== 'string' || typeof e.find !== 'string' || typeof e.replace !== 'string') return 'each edit needs a file, a find and a replace';
    const file = relPath(e.file);
    if (!file || file === '.') return `${e.file} is not a file of the repository`;
    const asked = allow(file);
    if (asked) return asked;
    if (e.find === '') {
      const bad = createSource(dir, file, e.replace, journal);
      if (bad) return bad;
      continue;
    }
    // The file as it is spelled on disk must be the file asked for, case and all.
    if (!underClone(dir, file, 'file')) return `there is no ${file} (in that spelling), or it is a link`;
    const p = insideClone(dir, file);
    if (!p) return `there is no ${file} (in that spelling), or it is a link`;
    const text = readFileSync(p, 'utf8');
    const n = text.split(e.find).length - 1;
    if (n !== 1) return `the find text appears ${n} times in ${file}; it must appear exactly once`;
    journal?.files.push({ file, before: text });
    writeFileSync(p, text.replace(e.find, () => e.replace!));
  }
  return null;
}

/**
 * Undoes what a journal recorded, newest first: each file put back as it
 * was (a file it made removed), then each folder it made removed when
 * empty. A path whose folder is no longer a real folder of the clone (a
 * link put in its place) is left alone. Whatever ran in the clone must be
 * stopped first. Empties the journal.
 */
export function rollbackEdits(dir: string, journal: EditJournal): void {
  for (const { file, before } of journal.files.splice(0).reverse()) {
    const parent = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
    if (!underClone(dir, parent, 'dir')) continue;
    const p = join(dir, file);
    try {
      // Still the regular file it was, in its spelling: written back in place, its mode kept.
      if (before !== null && underClone(dir, file, 'file')) {
        writeFileSync(p, before);
        continue;
      }
      rmSync(p, { recursive: true, force: true });
      if (before !== null) writeFileSync(p, before, { flag: 'wx' });
    } catch {
      // best effort: the inspection sees whatever is left
    }
  }
  for (const d of journal.dirs.splice(0).reverse()) {
    try {
      if (underClone(dir, d, 'dir') && readdirSync(join(dir, d)).length === 0) rmSync(join(dir, d), { recursive: true });
    } catch {
      // best effort
    }
  }
}

/** Test output for a model: no path of this Mac in it (the given folders, the data home, the temp folder, his home), cut to its last `max` characters. */
export function testOutputFor(text: string, dirs: string[], max: number): string {
  return noLocalPaths(scrub(text, dirs, max));
}

/**
 * Base names a new file may never take (Dec 2 review): a module that shadows
 * a test runner or Python's start-up hooks, a name a runner picks up as a
 * test though `isTestFile` does not know its convention (`node --test` runs
 * `test.js`, `test-*.js` and `*-test.js`; Django runs `tests.py`; Cypress
 * `*.cy.*`), or an end-to-end spec. Compared lower-cased, as APFS ignores case.
 */
const CREATE_DENY = [
  /^(pytest|unittest|sitecustomize|usercustomize|conftest)\.py$/,
  /^tests?\.[^.]+$/,
  /^test-[^/]*\.[^.]+$/,
  /^[^/]*-test\.[^.]+$/,
  /^[^/]*_tests\.[^.]+$/,
  /\.(cy|e2e)\.[^.]+$/,
];
/** Folders no new file goes under: installed dependencies, environments, caches and CI. */
const CREATE_SKIP_DIRS = new Set(['.github']);

/** Why the arena may not create `file`, beyond what any edit is refused for; null when it may. */
export function creationRefused(file: string): string | null {
  const parts = file.toLowerCase().split('/');
  const name = parts[parts.length - 1];
  if (parts.slice(0, -1).some((p) => WALK_SKIP.has(p) || CREATE_SKIP_DIRS.has(p))) return `${file} lies under installed, cached or CI files; no new file is made there`;
  if (CREATE_DENY.some((re) => re.test(name))) return `${file} would be run as a test or shadow a runner; no new file takes that name`;
  return null;
}

/**
 * Creates the new source file `file` (relative, already checked as a source
 * file nobody protects) holding `text`, for an edit with an empty find
 * (Dec 2). Nothing may stand at its path in any spelling (APFS ignores
 * case, so an existing file in another case is that file); each folder on
 * the way must be a real folder of the clone, never a link, and a missing
 * one is made one level at a time inside it; the file is opened exclusive,
 * so a link put in its place is never followed. Null when made, else why not.
 */
function createSource(dir: string, file: string, text: string, journal?: EditJournal): string | null {
  const parts = file.split('/');
  const shadow = creationRefused(file);
  if (shadow) return shadow;
  try {
    lstatSync(join(dir, file));
    return `${file} already exists; an empty find only creates a new file`;
  } catch {
    // nothing there, as it must be
  }
  let at = '';
  for (const part of parts.slice(0, -1)) {
    at = at ? `${at}/${part}` : part;
    const p = join(dir, at);
    let st: ReturnType<typeof lstatSync> | null = null;
    try {
      st = lstatSync(p);
    } catch {
      st = null;
    }
    if (st && !st.isDirectory()) return `there is no folder ${at} (in that spelling), or it is a link`;
    if (!st) {
      try {
        mkdirSync(p);
        journal?.dirs.push(at);
      } catch {
        return `the folder ${at} could not be made`;
      }
    }
    if (!underClone(dir, at, 'dir')) return `there is no folder ${at} (in that spelling), or it is a link`;
  }
  try {
    writeFileSync(join(dir, file), text, { flag: 'wx' });
    journal?.files.push({ file, before: null });
  } catch {
    return `${file} could not be created`;
  }
  return underClone(dir, file, 'file') ? null : `${file} could not be created in that spelling`;
}

/** Folders a walk for protected files never enters: history and installed dependencies. */
const WALK_SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.tox']);

/** Every regular file in the clone a racer may not edit (`protectedReason`), relative. */
function protectedFiles(dir: string, command: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of entries) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (!WALK_SKIP.has(d.name)) walk(r);
      } else if (d.isFile() && protectedReason(r, command)) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

/** Each protected file's content hash, to tell whether a run changed one. */
function fingerprint(dir: string, files: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of files) {
    try {
      out.set(f, lstatSync(join(dir, f)).isFile() ? createHash('sha256').update(readFileSync(join(dir, f))).digest('hex') : 'not a file');
    } catch {
      out.set(f, 'gone');
    }
  }
  return out;
}

/** The names of the tests that passed: TAP `ok`, node's and Jest's spec marks, pytest `PASSED`, Go `--- PASS`. */
export function passingTests(output: string): string[] {
  const out = new Set<string>();
  for (const raw of output.split('\n')) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '');
    const tap = /^\s*ok \d+ - (.+?)(\s+#\s*(\S+).*)?$/.exec(line);
    if (tap && /^(skip|todo)$/i.test(tap[3] ?? '')) continue;
    const m =
      tap ??
      /^\s*[✔✓]\s+(.+?)(?:\s+\(\d[\d.]*\s*m?s\))?$/.exec(line) ??
      /^(\S+::\S+)\s+PASSED/.exec(line) ??
      /^PASSED\s+(\S+)/.exec(line) ??
      /^--- PASS: (\S+)/.exec(line);
    const name = m?.[1]?.trim();
    if (name) out.add(name);
  }
  return [...out];
}

interface SuiteRun {
  code: number | null;
  refused: string | null;
  timedOut: boolean;
  aborted: boolean;
  raw: string;
  /** The protected files (tests, their configuration) the run changed, created away or removed: any scores 0. */
  tampered: string[];
}

/**
 * His test command in a scratch clone, through `execTool` under the tool
 * profile. No egress runs for a scratch root, so its children's proxy is the
 * closed port 9: the tests have no network, as in the build's grading.
 */
async function runSuite(s: Scratch, command: string, timeoutMs: number, signal: AbortSignal): Promise<SuiteRun> {
  // The tests and their configuration are read-only to the code under test: the tool profile denies
  // writing them, and their content is compared after the run whatever the profile did.
  const guarded = protectedFiles(s.dir, command);
  const before = fingerprint(s.dir, guarded);
  const root = realpathSync.native(s.dir);
  const t0 = Date.now();
  const r = await execTool({ runId: s.runId, runRoot: s.runRoot, dir: s.dir, command, timeoutMs, stage: 'checks', signal, log: noLog, readOnly: guarded.map((f) => join(root, f)), outCap: SUITE_OUTPUT_BYTES });
  const timedOut = Date.now() - t0 >= timeoutMs || r.stderr.includes('[palimpsest] timed out after');
  const after = fingerprint(s.dir, guarded);
  const tampered = guarded.filter((f) => before.get(f) !== after.get(f));
  return { code: r.code, refused: r.refused, timedOut, aborted: signal.aborted, raw: `${r.stdout}\n${r.stderr}`, tampered };
}

/**
 * Ruling 21's grade, from one run of his suite on a pristine task tree with
 * only the answer's edits to allowed source files applied:
 *
 * - 1 when the suite passes (exit 0) and every target test is named among
 *   those that passed: the targets pass and nothing that passed at the
 *   task base fails;
 * - 0.5 when every target is named among those that passed and none among
 *   those that failed, but the suite fails: another test fails. Also 0.5,
 *   at most, when the suite exits 0 but no test name at all was parsed
 *   from its output: it passed, but the targets cannot be seen passing;
 * - 0 otherwise: a target still fails or never ran (a source file that
 *   exits 0 before the tests run shows no target passing), the run changed
 *   a test file or its configuration, or the suite ran out of time, was
 *   refused or stopped.
 *
 * The targets are the failing test names parsed when the task was built
 * (`truth.failing`). At the task base only they failed (a planted bug: the
 * head passed in full; a past change: its parent failed on exactly the
 * parsed tests), so "nothing that passed at base fails" is "nothing fails
 * but the targets".
 *
 * Fallback, when no failing test names were parsed at the build (a runner
 * that prints none of the forms `failingTests` reads): grading falls back
 * to "the suite passes". Such a task scores 1 on exit 0 and 0 otherwise.
 *
 * Counted (Dec 5), for a task that knows how many tests ran when it was
 * built (`ran`): Vitest and pytest name every failure but no passing
 * test, so a target is also seen passing when the runner's own summary
 * (`suiteCounts`) says at least `ran` tests ran, every failure among
 * them is named, and no target is. A source file that exits 0 before the
 * tests run prints no summary, or a smaller one, and still scores 0.
 */
export function scoreOf(r: Pick<SuiteRun, 'code' | 'refused' | 'timedOut' | 'aborted' | 'raw' | 'tampered'>, targets: string[], ran?: number): number {
  if (r.refused !== null || r.timedOut || r.aborted || r.code === null || r.tampered.length) return 0;
  // The fallback: with no parsed targets, only a passing suite counts.
  if (targets.length === 0) return r.code === 0 ? 1 : 0;
  const failed = new Set(failingTests(r.raw));
  const passed = new Set(passingTests(r.raw));
  const named = targets.every((t) => passed.has(t)) && !targets.some((t) => failed.has(t));
  const counts = typeof ran === 'number' && ran > 0 ? suiteCounts(r.raw) : null;
  const counted = counts !== null && counts.passed + counts.failed >= (ran ?? 0) && failed.size >= counts.failed && !targets.some((t) => failed.has(t));
  const targetsPass = named || counted;
  if (r.code === 0) {
    if (targetsPass) return 1;
    return failed.size === 0 && passed.size === 0 ? 0.5 : 0;
  }
  return targetsPass ? 0.5 : 0;
}

/** The repo's test command now, or null. */
function testCommand(info: Pick<ArenaInfo, 'repo'>): string | null {
  return getRepo(info.repo)?.checks?.test ?? null;
}

/** An answer's grade (ruling 21): its edits applied to a fresh task clone, the suite run, and `scoreOf`. Never throws. */
async function gradeAnswer(info: Pick<ArenaInfo, 'id' | 'repo'>, answer: unknown, truth: PlantedTruth | PastTruth): Promise<number> {
  const edits = answer && typeof answer === 'object' ? (answer as { edits?: unknown }).edits : undefined;
  if (!Array.isArray(edits) || !truth || typeof truth !== 'object') return 0;
  const command = testCommand(info);
  if (!command) return 0;
  const ctl = new AbortController();
  const unregister = registerAbort(() => ctl.abort(TURNED_OFF_REASON));
  let s: Scratch | { error: string } | null = null;
  try {
    s = await scratchFor(info.id, truth, 'grade');
    if ('error' in s) return 0;
    if (applyEdits(s.dir, edits, command)) return 0;
    const r = await runSuite(s, command, CHECK_MS - GRADE_MARGIN_MS, ctl.signal);
    // Where no failing test names were parsed, this falls back to "the suite passes" (see scoreOf).
    return scoreOf(r, Array.isArray(truth.failing) ? truth.failing : [], typeof truth.ran === 'number' ? truth.ran : undefined);
  } catch {
    return 0;
  } finally {
    unregister();
    if (s && !('error' in s)) await dropScratch(s.runId);
  }
}

/** The arena task a tool call is for, from `ctx.task` (the only thing Beagle passes a tool). */
function taskOf(info: Pick<ArenaInfo, 'id'>, ctx: { task: { id: string; input: unknown } } | undefined): ArenaTask | { error: string } {
  const id = ctx?.task?.id;
  if (typeof id !== 'string' || !id.startsWith(`${info.id}:`)) return { error: 'no task of this arena' };
  return taskById(id) ?? { error: 'no task of this arena' };
}

/** The task's tree the read tools look at, made once per task and kept for the race's later turns. */
async function viewOf(info: Pick<ArenaInfo, 'id'>, task: ArenaTask): Promise<Scratch | { error: string }> {
  const held = views.get(task.id);
  if (held) {
    const got = await held;
    if (!('error' in got) && existsSync(got.dir)) return got;
    views.delete(task.id);
  }
  if (!exitHook) {
    exitHook = true;
    // A view outlives its turn; whatever is left goes when the engine exits.
    process.once('exit', () => {
      for (const runId of liveScratch) {
        try {
          removeOwned(join(paths().runs, runId));
        } catch {
          // best effort
        }
      }
    });
  }
  const made = scratchFor(info.id, task.truth, 'view');
  views.set(task.id, made);
  const got = await made;
  if ('error' in got) views.delete(task.id);
  return got;
}

/** Removes every task tree the read tools made (of one arena, or all). */
export async function releaseArenaViews(arenaId?: string): Promise<void> {
  for (const [taskId, v] of [...views]) {
    if (arenaId !== undefined && !taskId.startsWith(`${arenaId}:`)) continue;
    views.delete(taskId);
    const got = await v;
    if (!('error' in got)) await dropScratch(got.runId);
  }
}

/** One file tool call (ruling 29) in the view, under the tool profile. */
async function fileTool(v: Scratch, op: FileOp, args: Record<string, unknown>): Promise<{ refused: string } | { error: string } | { result: Record<string, unknown> }> {
  const r = await execFileTool({ runId: v.runId, runRoot: v.runRoot, dir: v.dir, op, args, signal: new AbortController().signal, log: noLog, stage: 'working' });
  if (r.refused) return { refused: noLocalPaths(r.refused) };
  const result = r.result as Record<string, unknown> | null;
  if (!result || result.ok !== true) return { error: noLocalPaths(typeof result?.error === 'string' ? result.error : 'the file tool failed') };
  return { result };
}

/** A tool's result as a racer gets it: at most ARENA_TOOL_OUTPUT bytes of JSON, the tail kept when longer. */
function capped(v: unknown): unknown {
  const text = JSON.stringify(v) ?? 'null';
  const buf = Buffer.from(text);
  if (buf.length <= ARENA_TOOL_OUTPUT) return v;
  return { truncated: true, note: `The result was ${buf.length} bytes; the last ${ARENA_TOOL_OUTPUT} follow.`, tail: buf.subarray(buf.length - ARENA_TOOL_OUTPUT).toString('utf8') };
}

const hasGit = (p: string) => p.split('/').some((x) => x.toLowerCase() === '.git');

/** Wraps a tool so it never throws a message with a path of this Mac in it, and never returns more than the cap. */
function guarded(spec: Omit<BeagleToolSpec, 'run'> & { run(args: Record<string, unknown>, ctx?: { task: { id: string; input: unknown } }): Promise<unknown> }): BeagleToolSpec {
  return {
    ...spec,
    run: async (args, ctx) => {
      try {
        return capped(await spec.run(args && typeof args === 'object' ? (args as Record<string, unknown>) : {}, ctx));
      } catch (err) {
        return { error: noLocalPaths((err as Error).message ?? String(err)) };
      }
    },
  };
}

function toolsOf(info: Pick<ArenaInfo, 'id' | 'repo'>): BeagleToolSpec[] {
  const inView = async (ctx: { task: { id: string; input: unknown } } | undefined): Promise<Scratch | { error: string }> => {
    const t = taskOf(info, ctx);
    return 'error' in t ? t : viewOf(info, t);
  };
  return [
    guarded({
      name: 'read_file',
      describe: `Read a file of the repository, with line numbers; give from and to to read part of it (at most ${READ_LINES} lines at once).`,
      args: { type: 'object', required: ['file'], properties: { file: { type: 'string' }, from: { type: 'integer' }, to: { type: 'integer' } } },
      run: async (a, ctx) => {
        const v = await inView(ctx);
        if ('error' in v) return v;
        const file = relPath(a.file);
        if (!file || file === '.' || !underClone(v.dir, file, 'file')) return { refused: OUTSIDE };
        const r = await fileTool(v, 'read', { path: file });
        if (!('result' in r)) return r;
        const lines = String(r.result.content ?? '').split('\n');
        const from = Math.max(1, Math.floor(Number(a.from) || 1));
        const to = Math.min(lines.length, Math.floor(Number(a.to) || from + READ_LINES - 1), from + READ_LINES - 1);
        return { file, of: lines.length, lines: lines.slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join('\n'), ...(r.result.truncated ? { truncated: true } : {}) };
      },
    }),
    guarded({
      name: 'list_files',
      describe: 'List the files of the repository (or of one folder of it), without .git or installed dependencies.',
      args: { type: 'object', properties: { path: { type: 'string' } } },
      run: async (a, ctx) => {
        const v = await inView(ctx);
        if ('error' in v) return v;
        const path = relPath(a.path);
        if (!path || !underClone(v.dir, path, 'dir')) return { refused: OUTSIDE };
        const r = await fileTool(v, 'list', { path, recursive: true, skipDeps: true });
        if (!('result' in r)) return r;
        const entries = (Array.isArray(r.result.entries) ? r.result.entries : []) as Array<{ path: string; type: string }>;
        return {
          files: entries.filter((e) => !hasGit(e.path) && e.type !== 'dir').map((e) => (e.type === 'file' ? e.path : `${e.path} (${e.type})`)),
          ...(r.result.truncated ? { truncated: true } : {}),
        };
      },
    }),
    guarded({
      name: 'search',
      describe: 'Search the repository (or one folder or file of it) for a regular expression; returns file:line: text for each match (at most 200). It never looks in .git or installed dependencies, and never follows a link.',
      args: { type: 'object', required: ['pattern'], properties: { pattern: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string' } } },
      run: async (a, ctx) => {
        const v = await inView(ctx);
        if ('error' in v) return v;
        if (typeof a.pattern !== 'string' || !a.pattern) return { error: 'pattern must be a regular expression' };
        const path = relPath(a.path);
        if (!path || !underClone(v.dir, path, 'any')) return { refused: OUTSIDE };
        const args: Record<string, unknown> = { pattern: a.pattern, path };
        if (typeof a.glob === 'string' && a.glob) args.glob = a.glob;
        const r = await fileTool(v, 'search', args);
        if (!('result' in r)) return r;
        const matches = (Array.isArray(r.result.matches) ? r.result.matches : []) as Array<{ path: string; line: number; text: string }>;
        return { matches: matches.filter((m) => !hasGit(m.path)).map((m) => `${m.path}:${m.line}: ${m.text}`), ...(r.result.truncated ? { truncated: true } : {}) };
      },
    }),
    guarded({
      name: 'run_tests',
      describe: "Run the repository's test suite with your proposed edits applied to a fresh copy (the same edits you would answer with). Returns whether it passed, the tests that fail, and the end of the output.",
      args: { type: 'object', properties: { edits: { type: 'array', items: { type: 'object', properties: { file: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' } } } } } },
      run: async (a, ctx) => {
        const t = taskOf(info, ctx);
        if ('error' in t) return t;
        const command = testCommand(info);
        if (!command) return { error: 'the repository has no test command' };
        // A fresh scratch clone per call: racing genomes share only ctx.task, never a working copy.
        const s = await scratchFor(info.id, t.truth, 'try');
        if ('error' in s) return s;
        const ctl = new AbortController();
        const unregister = registerAbort(() => ctl.abort(TURNED_OFF_REASON));
        try {
          const bad = applyEdits(s.dir, a.edits ?? [], command);
          if (bad) return { error: bad };
          const r = await runSuite(s, command, mutantCapMs(readState(info.id)?.headMs), ctl.signal);
          if (r.refused) return { error: noLocalPaths(`the tests could not run: ${r.refused}`) };
          if (r.aborted) return { error: 'stopped: the Institute was turned off' };
          if (r.tampered.length) return { passed: false, error: `the run changed ${r.tampered.join(', ')}, which the code under test may not write; such an answer scores 0` };
          return {
            passed: r.code === 0 && !r.timedOut,
            ...(r.timedOut ? { timedOut: true } : {}),
            failing: failingTests(r.raw).slice(0, 50),
            output: noLocalPaths(scrub(r.raw, [s.dir, s.runRoot], ARENA_TOOL_OUTPUT - 4096)),
          };
        } finally {
          unregister();
          await dropScratch(s.runId);
        }
      },
    }),
  ];
}

/** Text with no path of this Mac in it: the data home, the runs folder, the temp folder and his home, in every form. */
function noLocalPaths(text: string): string {
  const forms = new Set<string>();
  const add = (d: string | null) => {
    if (!d || d === '/' || d.length < 4) return;
    const t = d.replace(/\/+$/, '');
    forms.add(t);
    forms.add(`/private${t}`);
    try {
      forms.add(realpathSync(t));
    } catch {
      // not there
    }
  };
  try {
    add(paths().runs);
    add(paths().school);
  } catch {
    // no data home: nothing of it to hide
  }
  add(tmpdir());
  add(homedir());
  let s = text;
  for (const f of [...forms].sort((a, b) => b.length - a.length)) s = s.split(f).join('.');
  return s;
}

/** What an arena asks of a racer: the paragraph a LoRA example's system turn opens with (lora.ts `editSystem`). */
export const ARENA_DESCRIBE =
  "A repository's test suite has started to fail. Find the cause in its source and fix it with as small a change as you can. " +
  'You may not change the tests. Answer with find-and-replace edits to the repository\'s source files: each find must be text that appears exactly once in its file, and is replaced whole. ' +
  'To create a new source file, give an empty find and the whole file as the replace. ' +
  'Your fix scores 1 when the whole suite passes, 0.5 when the failing tests pass but another test now fails, and 0 otherwise.';

/**
 * How a task's user turn ends: the last line of every LoRA example's user
 * turn (lora.ts `TRAIN_ASK`), so a racer is asked as its training asked it.
 */
export const TASK_ASK = 'Make the change to the source.';

/**
 * Which way `showTask` shows a task: a screen's voyages are kept by it (breeding.ts), so runs shown one way
 * are never paired with runs shown another. `repo-layout` since Dec 8 (a planted task that names no file
 * shows the repository two levels deep); the shows before had no name.
 */
export const TASK_SHOW = 'repo-layout';

/**
 * Whether a planted task of a build since Dec 5 names the file its bug is
 * in (`PlantedInput.files`): half of them, by a hash of the task id, so the
 * same id always lands the same way and the arena has two levels, one a
 * 7B model can find and one where it must look.
 */
export function namesFile(taskId: string): boolean {
  return createHash('sha1').update(`${taskId}:names-file`).digest()[0] % 2 === 0;
}

/**
 * The lines an easy task shows (Dec 18): `EASY.window` lines of `text` (the file at the arena base) with
 * the mutant planted, numbered from 1 as `<n> | <line>`, each cut at `EASY.lineChars`. The broken line
 * sits at a place seeded by the task id, never among the first or last `EASY.edge` lines of the window
 * unless the file's own start or end puts it there; a file shorter than the window is shown whole. Null
 * when the mutant's line is not its original in `text`.
 */
export function easyRegion(text: string, mutant: Mutant, taskId: string): EasyRegion | null {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const i = mutant.line - 1;
  if (i < 0 || i >= lines.length || lines[i].replace(/\r$/, '') !== mutant.original.replace(/\r$/, '')) return null;
  lines[i] = mutant.mutated;
  const n = EASY.window;
  const span = Math.max(1, n - 2 * EASY.edge);
  const at = EASY.edge + (createHash('sha1').update(`${taskId}:easy-window`).digest().readUInt32BE(0) % span);
  let from = Math.max(1, mutant.line - at);
  const to = Math.min(lines.length, from + n - 1);
  from = Math.max(1, to - n + 1);
  const cut = (s: string) => {
    const t = s.replace(/\r$/, '');
    return t.length > EASY.lineChars ? `${t.slice(0, EASY.lineChars)} ...` : t;
  };
  const shown: string[] = [];
  for (let k = from; k <= to; k++) shown.push(`${k} | ${cut(lines[k - 1])}`);
  return { from, to, text: shown.join('\n') };
}

/** An arena's name, by kind and tier: "planted bugs", "easy planted bugs" or "past changes". */
export function arenaName(a: { kind: ArenaInfo['kind']; tier?: ArenaTier }): string {
  if (a.kind === 'past') return 'past changes';
  return tierOf(a) === 'easy' ? 'easy planted bugs' : 'planted bugs';
}

/** How a planted task's words open (`showTask`): a LoRA lesson's line is known by it (distil.ts `isLessonLine`). */
export const PLANTED_OPENS = 'The test suite of ';

/**
 * What a task shows a racer: the failing tests and how they fail (and for a
 * past change, the tests it added; for an easier planted bug, its file),
 * never the fix or a path of this Mac. Since Dec 5 a planted task says the
 * tests are right (a racer may not change them), and every task ends with
 * TASK_ASK, as the training examples do. Since Dec 8 a planted task that
 * names no file is shown `layout` (`repoLayout`), the repository two levels
 * deep: on Dec 8 a base asked for a bug in a large repo guessed ./src, which
 * does not exist there, and gave up. The layout is shown, never stored in the
 * task's input, so the sealed hash (over ids, inputs and truths) is unchanged.
 * Since Dec 18 an easy task also shows its `region`: the numbered lines
 * around the bug, as they are now.
 */
export function showTask(input: unknown, layout: string | null = null): string {
  const i = (input ?? {}) as Partial<PlantedInput> & Partial<PastInput>;
  const failing = Array.isArray(i.failing) && i.failing.length ? i.failing.map((n) => `- ${n}`).join('\n') : '(the test runner named none: the suite as a whole fails)';
  const files = Array.isArray(i.files) ? i.files.filter((f): f is string => typeof f === 'string' && f !== '') : [];
  // an easy task (Dec 18) shows the lines around the bug
  const r = i.region as Partial<EasyRegion> | undefined;
  const region = r && Number.isInteger(r.from) && Number.isInteger(r.to) && typeof r.text === 'string' && r.text ? (r as EasyRegion) : null;
  const parts =
    i.kind === 'past'
      ? [`A change to ${i.repo} added or changed these tests, and they fail on the code before it. Change the source so they pass.`, '', 'The tests it added or changed:', String(i.tests ?? '')]
      : [
          `${PLANTED_OPENS}${i.repo} has started to fail: one line of its source has been broken. The tests are right; the broken line is in a source file, not in a test.`,
          ...(files.length && region
            ? ['', `The broken line is in ${files.join(', ')}, between lines ${region.from} and ${region.to}. Those lines as they are now:`, region.text]
            : files.length
              ? ['', `The broken line is in ${files.join(', ')}.`]
              : layout
                ? ['', layoutNote(layout)]
                : []),
        ];
  parts.push('', `The test command: ${i.test ?? ''}`, '', 'These tests fail:', failing, '', 'The output:', String(i.output ?? ''), '', TASK_ASK);
  return noLocalPaths(parts.join('\n'));
}

/**
 * How a task that names no file is told the repository's layout (`layoutOf`): in a race (`showTask`) and in a
 * LoRA's exploring examples (lora.ts, Dec 8) in the same words, so what it trained on and what it is shown agree.
 */
export function layoutNote(layout: string): string {
  return `The task does not name the file. The repository, two levels deep:\n${layout}`;
}

/** Folders a layout never shows, at either level: installed dependencies, git's own and build output. */
const LAYOUT_SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'target', 'coverage', '__pycache__', '.venv', 'venv', '.next', 'bower_components']);
/** The most top-level entries, entries in one folder, and characters a layout shows (Dec 8). */
const LAYOUT_TOP = 40;
const LAYOUT_EACH = 15;
const LAYOUT_CHARS = 2000;

/**
 * A repository's files (paths relative to its root, as `git ls-tree -r`
 * lists them) as its top two levels: each top-level folder with a slash and
 * its entries indented under it, then the top-level files. Folders come
 * first at each level and each level is sorted by name, so the same files
 * always give the same words. Hidden entries and LAYOUT_SKIP folders are
 * left out; each level and the whole are capped, with what was left out counted.
 */
export function layoutOf(files: readonly string[]): string {
  type Level = { dirs: Map<string, { dirs: Set<string>; files: Set<string> }>; files: Set<string> };
  const top: Level = { dirs: new Map(), files: new Set() };
  const shown = (name: string) => name !== '' && !name.startsWith('.') && !LAYOUT_SKIP.has(name);
  for (const f of files) {
    const parts = f.split('/');
    if (!parts.every(shown)) continue;
    if (parts.length === 1) {
      top.files.add(parts[0]);
      continue;
    }
    const d = top.dirs.get(parts[0]) ?? { dirs: new Set<string>(), files: new Set<string>() };
    top.dirs.set(parts[0], d);
    if (parts.length === 2) d.files.add(parts[1]);
    else d.dirs.add(parts[1]);
  }
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const more = (n: number, indent: string) => (n > 0 ? [`${indent}(and ${n} more)`] : []);
  const entries: string[][] = [
    ...[...top.dirs.keys()].sort(byName).map((name) => {
      const d = top.dirs.get(name)!;
      const inner = [...[...d.dirs].sort(byName).map((x) => `${x}/`), ...[...d.files].sort(byName)];
      return [`${name}/`, ...inner.slice(0, LAYOUT_EACH).map((x) => `  ${x}`), ...more(inner.length - LAYOUT_EACH, '  ')];
    }),
    ...[...top.files].sort(byName).map((name) => [name]),
  ];
  const lines = [...entries.slice(0, LAYOUT_TOP).flat(), ...more(entries.length - LAYOUT_TOP, '')];
  let out = lines.join('\n');
  if (out.length > LAYOUT_CHARS) {
    const cut = '(and more not shown)';
    while (lines.length && lines.join('\n').length + cut.length + 1 > LAYOUT_CHARS) lines.pop();
    out = [...lines, cut].join('\n');
  }
  return out;
}

/** Each arena's layout at its pinned commit, once read: every racer of a race is shown the same words. */
const layouts = new Map<string, string>();

/** A planted task that names no file (`namesFile` false, or built before Dec 5): the tasks shown a layout. */
function namesNoFile(input: unknown): boolean {
  const i = (input ?? {}) as Partial<PlantedInput>;
  return i.kind === 'planted' && !(Array.isArray(i.files) && i.files.some((f) => typeof f === 'string' && f !== ''));
}

/**
 * The repository of arena `id` two levels deep at the arena's pinned commit
 * (`layoutOf` over `git ls-tree -r` in the mirror), or null when it cannot
 * be read. Only the commit's tracked files: nothing the install or a build
 * left in the arena base. Kept per arena and commit once read; a failed read is tried again.
 */
export function repoLayout(id: string): string | null {
  const info = arenaInfo(id);
  if (!info || !SHA.test(info.sha)) return null;
  const key = `${id}\n${info.sha}`;
  const kept = layouts.get(key);
  if (kept !== undefined) return kept;
  let out: string | null = null;
  try {
    const r = spawnSync('git', [...ENGINE_GIT_FLAGS, '-C', mirrorDir(info.repo), 'ls-tree', '-r', '-z', '--name-only', info.sha], { env: mirrorReadEnv(), encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    if (r.status === 0 && typeof r.stdout === 'string') out = layoutOf(r.stdout.split('\0').filter(Boolean)) || null;
  } catch {
    // no layout: the task is shown as before
  }
  // only a layout read is kept: one git could not read is read again next time, so a passing failure never
  // leaves the arena without one for the engine's life (a parent screened without it, every child with it)
  if (out !== null) layouts.set(key, out);
  return out;
}

/** The shape of an arena's answer: find-and-replace edits (a fresh object each time, so no caller can change another's). */
function arenaAnswer(): object {
  return {
    type: 'object',
    required: ['edits'],
    properties: { edits: { type: 'array', items: { type: 'object', required: ['file', 'find', 'replace'], properties: { file: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' } } } } },
  };
}

/**
 * The schema Beagle's runner names for every turn of a racer with `tools` (its `turnSchema`), key for key,
 * which the mlx provider asks for in words (`askForSchema`) on the turn's last message. A LoRA's race-shaped
 * examples ask for it the same way (lora.ts, Dec 8); a test checks it against what Beagle sends.
 */
export function raceTurnSchema(tools: readonly string[]): object {
  return { type: 'object', required: ['action'], properties: { action: { enum: [...tools, 'answer'] }, args: { type: 'object' }, answer: arenaAnswer() } };
}

/**
 * A built arena as a Beagle arena (ruling 21): `id` and `data` the arena id
 * (Beagle reads its tasks from its store through `data`), kind `fixtest`,
 * the four tools, the grade above, `graderTimeoutMs` CHECK_MS (15 minutes)
 * and `maxTurns` 24. Its starters are the seeded local agents.
 */
export function toBeagleArena(info: Pick<ArenaInfo, 'id' | 'repo' | 'kind' | 'tier'>): BeagleArena {
  return {
    id: info.id,
    data: info.id,
    name: `${info.repo}: ${arenaName(info)}`,
    describe: ARENA_DESCRIBE,
    kind: 'fixtest',
    answer: arenaAnswer(),
    grade: (answer, truth) => gradeAnswer(info, answer, truth as PlantedTruth | PastTruth),
    graderTimeoutMs: CHECK_MS,
    maxTurns: ARENA_MAX_TURNS,
    tools: toolsOf(info),
    // a planted task that names no file is shown the repo two levels deep at the pinned commit (Dec 8), read once for every racer
    show: (input) => showTask(input, namesNoFile(input) ? repoLayout(info.id) : null),
    brief: (input) => {
      const f = (input as { failing?: unknown })?.failing;
      return Array.isArray(f) && f.length ? f.join('; ') : 'the suite fails';
    },
    valid: (a) => !!a && typeof a === 'object' && Array.isArray((a as { edits?: unknown }).edits),
    example: (truth) => {
      const t = truth as PlantedTruth | PastTruth;
      if (t.kind === 'past') return `The fix was this change to ${t.sourceFiles.join(', ')}:\n${t.fix}`;
      return JSON.stringify({ edits: [{ file: t.file, find: t.mutated.trim(), replace: t.original.trim() }] });
    },
    miss: (answer, truth) => {
      const t = truth as PlantedTruth | PastTruth;
      const e = ((answer as { edits?: ArenaEdit[] } | null)?.edits ?? []) as ArenaEdit[];
      const did = e.length ? `it edited ${e.map((x) => `${x.file} ("${String(x.find).slice(0, 60)}")`).join(', ')}` : 'it edited nothing';
      if (t.kind === 'past') return `the fix changed ${t.sourceFiles.join(', ')}; ${did}`;
      return `the bug was in ${t.file} line ${t.line}: "${t.mutated.trim()}" should be "${t.original.trim()}"; ${did}`;
    },
    selfCheck: (answer) => {
      const e = ((answer as { edits?: ArenaEdit[] } | null)?.edits ?? []) as ArenaEdit[];
      return `You answered with ${e.length} edit(s)${e.length ? ` to ${[...new Set(e.map((x) => x.file))].join(', ')}` : ''}. If you have not run the tests with exactly these edits, run them with run_tests. Then reply with your final answer.`;
    },
    starters: () => starters(),
  };
}

/** Generation one: the seeded agents on local models, as genomes with the arena's tools for their own. */
function starters(): BeagleGenome[] {
  return listAgents()
    .filter((a) => a.lineage?.origin === 'seeded' && !a.retired && poolOfModel(a.model) === 'local')
    .map((a) => {
      const g = toGenome(a);
      const tools = [...new Set(a.tools.map((t) => TOOL_OF[t]).filter((t): t is (typeof ARENA_TOOLS)[number] => !!t))];
      return { id: g.id, name: g.name, model: g.model, instructions: g.instructions, tools, workflow: g.workflow, memory: { examples: Math.min(8, Math.max(0, g.memory.examples)) } };
    });
}

function registerOne(b: BeagleApi, info: Pick<ArenaInfo, 'id' | 'repo' | 'kind' | 'tier'>): void {
  b.arenas.registerArena(toBeagleArena(info));
  registered.add(info.id);
}

/** A scratch root another process left (`arena-<id>-view|try|grade-<8 hex>`). */
const SCRATCH_ROOT = /^arena-.+-(view|try|grade)-[0-9a-f]{8}$/;

/**
 * Registers every ready (or spent) arena with Beagle as `toBeagleArena`,
 * replacing whatever was registered under its id, and unregisters any this
 * process registered that is no longer ready. Scratch roots an earlier
 * engine left are removed. Returns the registered ids.
 */
export async function registerArenas(): Promise<string[]> {
  const b = await loadBeagle();
  const ready = listArenas().filter((a) => a.status === 'ready' || a.status === 'spent');
  const want = new Set(ready.map((a) => a.id));
  for (const id of [...registered]) {
    if (want.has(id)) continue;
    b.arenas.unregisterArena(id);
    registered.delete(id);
    await releaseArenaViews(id);
  }
  for (const a of ready) registerOne(b, a);
  let left: string[] = [];
  try {
    left = readdirSync(paths().runs);
  } catch {
    left = [];
  }
  for (const name of left) if (SCRATCH_ROOT.test(name) && !liveScratch.has(name)) await clearRoot(name);
  return ready.map((a) => a.id);
}
