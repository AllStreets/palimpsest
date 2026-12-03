/**
 * Refreshing a stale dependency PR (Dec 3).
 *
 * Two ONEXUS-Agents dependency PRs (#386 astro, #387 @tailwindcss/vite, both
 * in /site) went stale while they waited on him: another dependency merge
 * rewrote site/pnpm-lock.yaml, and GitHub showed both as conflicting. They
 * were fixed by hand: main merged into the branch, main's lockfile taken, the
 * package.json bump laid on again, the lockfile regenerated with the pnpm the
 * repo's CI runs (pnpm 9 from pnpm/action-setup; pnpm 11 wrote a lockfile CI
 * refused with ERR_PNPM_LOCKFILE_CONFIG_MISMATCH), a frozen install checked,
 * and a plain merge commit pushed. This does the same, by itself:
 *
 * - When: the PR poll finds a waiting city PR of a dependency job that GitHub
 *   calls CONFLICTING (its head still the city's), and, at once, the other
 *   waiting dependency PRs on the same repo and lockfile whenever one of them
 *   merges. One refresh at a time, never on a halted repo, never on coranto,
 *   never while the stop file is set.
 * - Only lockfiles: the default branch is merged into the PR's head in a fresh
 *   clone of the mirror. Every conflicted file must be a lockfile of the
 *   update's directories (or the root's, for a workspace) or the manifest the
 *   update bumps, and the manifest's own change must be only the version lines
 *   of the packages it bumps. Anything else is left as it is, and said so.
 * - The lockfile is main's, regenerated over the reapplied bump with the
 *   package manager the repo's CI uses when its workflows name one (the
 *   `version` of pnpm/action-setup), else the manifest's `packageManager`,
 *   else what the lockfile itself was written by (pm-shim.cjs). Then a frozen
 *   install must pass. Both run in the run's sandbox with its egress proxy
 *   open to the npm registry (and the HTTPS hosts the lockfiles name) only.
 * - Before it can show as ready again: the change against the default branch
 *   must stay inside the job's scope, the repo's install and its checks run
 *   as the push-mode recheck runs them (a check failing on the baseline too
 *   is not the refresh's), and HEAD must still be the merge.
 * - Shipped as a merge commit on top of the PR's head, pushed to the city's
 *   own branch as a fast-forward. Never forced: a branch that moved is left.
 * - Recorded as `pr.refreshed` (the run's head becomes the merge, so his merge
 *   of it is still the city's work) or `pr.conflicted` (why, for his brief and
 *   the job's page). A pair of head and default branch tip that could not be
 *   refreshed is tried again only after REFRESH_RETRY_MS; a PR is refreshed at
 *   most REFRESH_MAX times.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import type { CheckResult, Job, Repo, Run } from '../../shared/types.js';
import { latestBaseline } from '../guild/baseline.js';
import { CHECK_ORDER, checkCapMs, runCheck } from '../guild/checks.js';
import { scopeCheck } from '../guild/inspect.js';
import { paths } from '../home.js';
import { query, record } from '../ledger.js';
import { getRunner } from '../exec.js';
import { mirrorDir, mirrorReadEnv, syncMirror } from '../mirror.js';
import { getRepo } from '../repos.js';
import { execTool } from './broker.js';
import { hostsFor, startEgress, type Egress } from './egress.js';
import { installDeps as defaultInstallDeps, INSTALL_MS, type InstallDeps, type RunContext } from './install.js';
import { isCoranto, isDependencyJob, job as storedJob, plain, redact } from './jobs.js';
import { lockSources, refusalText } from './lock-sources.js';
import { provisionPackageManagers, shim } from './package-managers.js';
import type { RunLogLine } from './provider.js';
import { reapRun } from './reaper.js';
import { listRuns, liveRunIds, run as storedRun, updateRun } from './runs.js';
import { pushCityBranch, setRefreshHooks } from './ship.js';
import { createRunDir, engineGit, removeRunDir } from './worktree.js';

/** A head and default-branch tip that could not be refreshed is tried again after this long. */
export const REFRESH_RETRY_MS = 6 * 3_600_000;
/** A PR is refreshed at most this many times; past that it waits for him. */
export const REFRESH_MAX = 3;

/** The lockfiles a refresh regenerates, and the manager each belongs to. bun's binary lockfile is not one. */
export const REFRESH_LOCKFILES: Readonly<Record<string, 'pnpm' | 'npm' | 'yarn'>> = {
  'pnpm-lock.yaml': 'pnpm',
  'package-lock.json': 'npm',
  'yarn.lock': 'yarn',
};

/** The words his brief and the job's page give a PR the city could not refresh. */
export const COULD_NOT_REFRESH = 'conflicts with main; the city could not refresh it';

const SHA = /^[0-9a-f]{40}$/;
const SAFE = ['-c', 'core.attributesFile=/dev/null'];
const AUTHOR = ['-c', 'user.name=Palimpsest', '-c', 'user.email=palimpsest@local', '-c', 'commit.gpgSign=false'];
const NPM_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
const iso = (ms: number = Date.now()) => new Date(ms).toISOString();
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---------------------------------------------------------------- the CI's package manager

/** What the repo's CI says about pnpm: the exact version to run, and where that was read. */
export interface CiPnpm {
  version: string;
  from: string;
}

/**
 * The pnpm version the repo's CI runs, from the `version` input of a
 * pnpm/action-setup step in its workflow files, or null when none names one
 * (the action then reads `packageManager`, which the shim reads too). A major
 * alone (`9`, `9.x`, `9.15`) is the version the engine provisions for it; an
 * exact `x.y.z` is taken as it is. Expressions and `latest` are not read.
 */
export function ciPnpmVersion(workflows: ReadonlyArray<{ file: string; text: string }>): CiPnpm | null {
  for (const w of [...workflows].sort((a, b) => a.file.localeCompare(b.file))) {
    const lines = w.text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*(?:-\s+)?)uses:\s*['"]?pnpm\/action-setup@/.exec(lines[i]);
      if (!m) continue;
      const indent = m[1].length;
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (!line.trim() || /^\s*#/.test(line)) continue;
        if (line.length - line.trimStart().length < indent) break;
        const v = /^\s*version:\s*['"]?([0-9][0-9A-Za-z.]*)['"]?\s*(?:#.*)?$/.exec(line)?.[1];
        if (!v) continue;
        const exact = /^\d+\.\d+\.\d+$/.test(v) ? v : null;
        const major = /^(\d+)(?:\.(?:x|\d+))?(?:\.x)?$/.exec(v)?.[1];
        const version = exact ?? (major ? shim.PNPM_BY_MAJOR[Number(major)] : undefined);
        if (version) return { version, from: `pnpm/action-setup in ${w.file}` };
      }
    }
  }
  return null;
}

/** The workflow files of a clone, read as text (`.github/workflows/*.yml` and `*.yaml`). */
function workflowsOf(dir: string): Array<{ file: string; text: string }> {
  const wf = join(dir, '.github', 'workflows');
  let names: string[] = [];
  try {
    names = readdirSync(wf).filter((n) => /\.ya?ml$/.test(n)).slice(0, 50);
  } catch {
    return [];
  }
  const out: Array<{ file: string; text: string }> = [];
  for (const n of names) {
    try {
      out.push({ file: `.github/workflows/${n}`, text: readFileSync(join(wf, n), 'utf8').slice(0, 200_000) });
    } catch {
      // unreadable: not this one
    }
  }
  return out;
}

// ---------------------------------------------------------------- the manifest

type Json = Record<string, unknown>;

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as Json).sort().map((k) => [k, sortKeys((v as Json)[k])]));
  return v;
}

/** The manifest without the given packages in its dependency fields: what must be the same on both sides. */
function without(m: Json, packages: readonly string[]): Json {
  const out: Json = { ...m };
  for (const f of NPM_FIELDS) {
    const deps = m[f];
    if (!deps || typeof deps !== 'object') continue;
    const kept = { ...(deps as Json) };
    for (const p of packages) delete kept[p];
    out[f] = kept;
  }
  return out;
}

function parse(text: string): Json | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * The default branch's manifest with the PR's bump laid on again: `theirs`
 * (main's) with each bumped package's spec set to the one `ours` (the PR's)
 * has. Refused, with why, when the PR's own change to the manifest is more
 * than those packages' version lines, or main changed one of the same lines.
 * The text keeps main's layout: only the spec strings change.
 */
export function reapplyBump(base: string, ours: string, theirs: string, packages: readonly string[]): { text: string } | { why: string } {
  const b = parse(base);
  const o = parse(ours);
  const t = parse(theirs);
  if (!b || !o || !t) return { why: 'a package.json on one side is not valid JSON' };
  if (!sameJson(without(b, packages), without(o, packages))) return { why: "the PR's package.json changes more than the version lines of the update" };
  let text = theirs;
  const want: Json = JSON.parse(theirs) as Json;
  for (const p of packages) {
    for (const f of NPM_FIELDS) {
      const spec = (o[f] as Json | undefined)?.[p];
      if (typeof spec !== 'string') continue;
      const was = (b[f] as Json | undefined)?.[p];
      const now = (t[f] as Json | undefined)?.[p];
      if (typeof now !== 'string') return { why: `main's ${f} no longer has ${p}` };
      if (now === spec) continue;
      if (now !== was) return { why: `main changed ${p} too (to ${now})` };
      (want[f] as Json)[p] = spec;
      const re = new RegExp(`("${escapeRe(p)}"\\s*:\\s*")${escapeRe(now)}(")`, 'g');
      const hits = text.match(re)?.length ?? 0;
      if (hits === 1) text = text.replace(re, (_m, a: string, z: string) => `${a}${spec}${z}`);
      else text = '';
    }
  }
  if (!text || !sameJson(parse(text), want)) {
    // The spec appears more than once (or not as written): write the manifest whole, in main's indentation.
    const indent = /^[ \t]+(?=")/m.exec(theirs)?.[0] ?? '  ';
    text = `${JSON.stringify(want, null, indent)}${theirs.endsWith('\n') ? '\n' : ''}`;
  }
  return { text };
}

// ---------------------------------------------------------------- the plan

/** One lockfile to regenerate: the folder it is in (relative, '' for the root) and its manager. */
export interface LockTarget {
  dir: string;
  file: string;
  manager: 'pnpm' | 'npm' | 'yarn';
  /** yarn 2 or later (its lockfile has `__metadata`). */
  berry?: boolean;
}

/** The update's directories, relative to the repo (`site`, or '' for the root). */
function bumpDirs(j: Job): string[] {
  return [...new Set((j.dependency?.prs ?? []).map((p) => p.directory.replace(/^\/+|\/+$/g, '')))].sort();
}

/** The update's packages. */
function bumpPackages(j: Job): string[] {
  return [...new Set((j.dependency?.prs ?? []).map((p) => p.package))].sort();
}

const manifestIn = (d: string) => (d ? `${d}/package.json` : 'package.json');
const lockIn = (d: string, f: string) => (d ? `${d}/${f}` : f);

/**
 * Why a conflicted file is not one a refresh resolves, or null when it is: a
 * lockfile of one of the update's directories or the root, or the manifest of
 * one of its directories.
 */
export function outOfReach(file: string, dirs: readonly string[]): string | null {
  const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
  const name = posix.basename(file);
  if (name === 'package.json' && dirs.includes(dir)) return null;
  if (REFRESH_LOCKFILES[name] && (dirs.includes(dir) || dir === '')) return null;
  if (name === 'bun.lockb') return `${file} is bun's binary lockfile, which the city does not regenerate`;
  return `${file} conflicts too, and it is not a lockfile or the manifest the update bumps`;
}

/** The lockfiles to regenerate: each update directory's own, else the root's (a workspace keeps one there). */
export function lockTargets(dir: string, dirs: readonly string[]): LockTarget[] | { why: string } {
  const out = new Map<string, LockTarget>();
  for (const d of dirs) {
    const there = (folder: string) => Object.keys(REFRESH_LOCKFILES).filter((f) => existsSync(join(dir, folder, f)));
    let folder = d;
    let found = there(d);
    if (!found.length && d) {
      folder = '';
      found = there('');
    }
    if (!found.length) {
      if (existsSync(join(dir, d, 'bun.lockb')) || existsSync(join(dir, 'bun.lockb'))) return { why: "the update's lockfile is bun's binary one, which the city does not regenerate" };
      continue;
    }
    if (found.length > 1) return { why: `${folder || 'the root'} holds more than one lockfile (${found.join(', ')})` };
    const file = lockIn(folder, found[0]);
    const manager = REFRESH_LOCKFILES[found[0]];
    let berry = false;
    if (manager === 'yarn') {
      try {
        berry = /^__metadata:/m.test(readFileSync(join(dir, file), 'utf8').slice(0, 4000));
      } catch {
        berry = false;
      }
    }
    out.set(file, { dir: folder, file, manager, ...(berry ? { berry: true } : {}) });
  }
  return [...out.values()];
}

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The commands that regenerate a lockfile and then check it as CI installs it:
 * never a lifecycle script. pnpm runs as the CI's version when one was read.
 */
export function lockCommands(t: LockTarget, pnpm: string | null): { regenerate: string; frozen: string } {
  const cd = t.dir ? `cd ${sq(t.dir)} && ` : '';
  if (t.manager === 'pnpm') {
    const pin = pnpm ? `${shim.CI_PNPM_ENV}=${pnpm} ` : '';
    return { regenerate: `${cd}${pin}pnpm install --lockfile-only --ignore-scripts`, frozen: `${cd}${pin}pnpm install --frozen-lockfile --ignore-scripts` };
  }
  if (t.manager === 'npm') return { regenerate: `${cd}npm install --package-lock-only --ignore-scripts --no-audit --no-fund`, frozen: `${cd}npm ci --ignore-scripts --no-audit --no-fund` };
  if (t.berry) return { regenerate: `${cd}yarn install --mode=update-lockfile`, frozen: `${cd}yarn install --immutable --mode=skip-build` };
  return { regenerate: `${cd}yarn install --ignore-scripts --non-interactive`, frozen: `${cd}yarn install --frozen-lockfile --ignore-scripts --non-interactive` };
}

// ---------------------------------------------------------------- what the refresh leans on

/** A sandboxed command of the refresh (default execTool under the tool profile, stage install). */
export type RefreshExec = (ctx: RunContext, command: string, timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string; refused: string | null }>;

export interface RefreshDeps {
  exec?: RefreshExec;
  installDeps?: InstallDeps;
  check?: (ctx: RunContext, name: (typeof CHECK_ORDER)[number], command: string, capMs: number) => Promise<CheckResult>;
  egress?: (runId: string, log: (line: RunLogLine) => void) => Promise<Pick<Egress, 'setStage' | 'close'> & Partial<Pick<Egress, 'onRefused'>>>;
  provision?: (dir: string, o: { log: (line: RunLogLine) => void; extra: string[] }) => Promise<unknown>;
  reap?: (runRoot: string) => Promise<unknown>;
}

let deps: RefreshDeps = {};

/** For tests: what the refresh runs its commands, checks and proxy with. */
export function setRefreshDeps(d: RefreshDeps): void {
  deps = d;
}

const defaultExec: RefreshExec = (ctx, command, timeoutMs) =>
  execTool({ runId: ctx.runId, runRoot: ctx.runRoot, dir: ctx.dir, log: ctx.log, signal: ctx.signal, command, timeoutMs, stage: 'install' });

// ---------------------------------------------------------------- the refresh

/** A branch's tip in the repo's mirror, or '' when it cannot be read. */
async function mirrorTip(fullName: string, branch: string): Promise<string> {
  try {
    const res = await getRunner()('git', ['-C', mirrorDir(fullName), 'rev-parse', '--verify', '-q', '--end-of-options', `refs/heads/${branch}^{commit}`], { timeoutMs: 30_000, env: mirrorReadEnv() });
    const sha = res.stdout.trim();
    return res.code === 0 && SHA.test(sha) ? sha : '';
  } catch {
    return '';
  }
}

/** How a refresh ended. */
export type RefreshOutcome =
  | { kind: 'refreshed'; headSha: string }
  | { kind: 'conflicted'; why: string }
  /** The PR merges cleanly into the default branch now: nothing to do. */
  | { kind: 'clean' }
  /** Not this PR's turn (not waiting, not a dependency job, the repo halted, tried lately): nothing recorded. */
  | { kind: 'skipped'; why: string };

class Leave extends Error {}

function runLog(r: Run): (line: RunLogLine) => void {
  const root = join(paths().runs, r.id);
  return (line) => {
    try {
      mkdirSync(root, { recursive: true });
      appendFileSync(join(root, 'log.jsonl'), `${JSON.stringify(line)}\n`);
    } catch {
      // the log never stops a refresh
    }
  };
}

async function gitOk(dir: string, args: string[]): Promise<string> {
  const r = await engineGit(dir, args);
  if (r.code !== 0) throw new Error(`git ${args.find((a) => !a.startsWith('-')) ?? args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
  return r.stdout;
}

/** The last refresh entries of a run, newest last. */
function refreshEntries(runId: string) {
  return query({ kind: ['pr.refreshed', 'pr.conflicted'], runId });
}

/** The PR's state as the refresh left it, for his brief and the job's page: the newest entry still about its head. */
export function refreshState(r: Pick<Run, 'id' | 'headSha'>): { kind: 'refreshed'; at: string; mainSha: string | null } | { kind: 'conflicted'; at: string; why: string } | null {
  const last = refreshEntries(r.id).at(-1);
  if (!last) return null;
  const d = last.data as { headSha?: unknown; why?: unknown; mainSha?: unknown; at?: unknown };
  const at = typeof d.at === 'string' ? d.at : last.at;
  if (last.kind === 'pr.refreshed') return d.headSha === r.headSha ? { kind: 'refreshed', at, mainSha: typeof d.mainSha === 'string' ? d.mainSha : null } : null;
  // GitHub has since called it mergeable (main moved on, or he sorted it out): the conflict is history.
  if (mergeableNow.get(r.id) === 'MERGEABLE') return null;
  return d.headSha === r.headSha ? { kind: 'conflicted', at, why: typeof d.why === 'string' ? d.why : '' } : null;
}

/** What GitHub last said of each waiting PR's mergeability, as the PR poll read it (kept in memory). */
const mergeableNow = new Map<string, 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'>();
/** Runs queued or under way. */
const queued = new Map<string, AbortController>();
/** Of those, the ones known to conflict: his brief says the city is refreshing them instead of calling them ready. */
const conflicting = new Set<string>();
let chain: Promise<unknown> = Promise.resolve();
/** The last pair tried per run, so a PR GitHub keeps calling conflicting is not cloned every poll. */
const tried = new Map<string, { head: string; main: string; at: number }>();

export function refreshing(runId: string): boolean {
  return conflicting.has(runId);
}

/**
 * Refreshes one waiting dependency PR onto its default branch, as the module
 * comment says. `why` is what asked: the poll's conflict, or a sibling's merge.
 */
export async function refreshPR(r0: Run, why: 'conflict' | 'sibling', signal: AbortSignal = new AbortController().signal, now: number = Date.now()): Promise<RefreshOutcome> {
  const r = storedRun(r0.id) ?? r0;
  const j = storedJob(r.jobId);
  const repo = getRepo(r.repo);
  const skip = (w: string): RefreshOutcome => ({ kind: 'skipped', why: w });
  if (!j || !isDependencyJob(j) || !j.dependency || j.status !== 'waiting') return skip('not a waiting dependency job');
  if (r.stage !== 'waiting' || r.outcome !== null || !r.prNumber || !r.headSha || !SHA.test(r.headSha)) return skip('the run is not waiting on its PR');
  if (liveRunIds().includes(r.id)) return skip('the run is live');
  if (!repo || !repo.connected || repo.halted || isCoranto(repo.fullName)) return skip('the repo is not one the city works on now');
  if (existsSync(paths().stop)) return skip('the stop file is set');
  if (j.dependency.ecosystem !== 'npm_and_yarn') return skip('only npm updates are refreshed');
  const done = refreshEntries(r.id).filter((e) => e.kind === 'pr.refreshed').length;
  const log = runLog(r);
  const note = (text: string) => log({ at: iso(), kind: 'engine', text: `[refresh] ${text}` });
  const head = r.headSha;
  const branch = r.branch;
  const runRoot = join(paths().runs, r.id);
  let main = '';
  let files: string[] = [];
  const stop = () => {
    if (signal.aborted) throw new Error('The refresh was stopped.');
    if (existsSync(paths().stop)) throw new Error('The stop file is set.');
  };
  const leave = (text: string): never => {
    throw new Leave(text);
  };
  const conflicted = (raw: string): RefreshOutcome => {
    // His words: no home paths or tokens, no dashes standing in for punctuation (a tool's output may carry them).
    const text = plain(redact(raw), 400).replace(/\.$/, '');
    note(`left for him: ${text}`);
    record('pr.conflicted', { runId: r.id, jobId: r.jobId, repo: r.repo, base: repo.defaultBranch, pr: r.prNumber, prUrl: r.prUrl, headSha: head, mainSha: main || null, files, why: text, asked: why, at: iso() });
    return { kind: 'conflicted', why: text };
  };

  let egress: Awaited<ReturnType<NonNullable<RefreshDeps['egress']>>> | null = null;
  let cloned = false;
  try {
    // The newest of GitHub in the mirror first: the default branch's tip and the city's branch as they are now.
    await syncMirror(repo.fullName);
    stop();
    main = await mirrorTip(repo.fullName, repo.defaultBranch);
    if (!main) return skip(`${repo.defaultBranch} cannot be read in the mirror`);
    const last = tried.get(r.id);
    if (last && last.head === head && last.main === main && now - last.at < REFRESH_RETRY_MS) return skip('tried on this head and tip lately');
    const before = refreshEntries(r.id).filter((e) => e.kind === 'pr.conflicted').at(-1);
    const bd = before?.data as { headSha?: unknown; mainSha?: unknown } | undefined;
    if (bd && bd.headSha === head && bd.mainSha === main && now - Date.parse(before!.at) < REFRESH_RETRY_MS) return skip('could not be refreshed on this head and tip lately');
    if ((await mirrorTip(repo.fullName, branch)) !== head) return skip(`${branch} on GitHub is not the city's head`);
    tried.set(r.id, { head, main, at: now });
    if (done >= REFRESH_MAX) return conflicted(`it was refreshed ${REFRESH_MAX} times already`);

    // A fresh clone of the mirror on the default branch, the PR's head checked out as the city's branch.
    removeRunDir(r.id, note);
    cloned = true;
    const made = await createRunDir(repo, r.id, branch, { signal });
    const dir = made.dir;
    if (made.baseSha !== main) leave(`${repo.defaultBranch} moved while the city made its clone`);
    await gitOk(dir, [...SAFE, 'reset', '--quiet', '--hard', head]);

    // 1. The default branch merged in. A clean merge needs nothing from the city.
    const merge = await engineGit(dir, [...SAFE, ...AUTHOR, 'merge', '--no-ff', '--no-commit', '--no-verify', main]);
    const unmerged = (await gitOk(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean).sort();
    if (merge.code === 0 && !unmerged.length) {
      note(`${repo.defaultBranch} at ${main.slice(0, 7)} merges into PR #${r.prNumber} cleanly: nothing to refresh`);
      return { kind: 'clean' };
    }
    if (!unmerged.length) leave(`the merge of ${repo.defaultBranch} failed: ${(merge.stderr || merge.stdout).trim().slice(0, 200)}`);
    files = unmerged;
    if (queued.has(r.id)) conflicting.add(r.id);
    note(`${repo.defaultBranch} at ${main.slice(0, 7)} conflicts with PR #${r.prNumber} in ${unmerged.join(', ')}`);
    const dirs = bumpDirs(j);
    for (const f of unmerged) {
      const out = outOfReach(f, dirs);
      if (out) leave(out);
    }

    // 2. Main's lockfiles and manifests, with the update's version lines laid on again.
    const packages = bumpPackages(j);
    for (const f of unmerged) {
      if (posix.basename(f) === 'package.json') {
        const side = async (n: 1 | 2 | 3) => gitOk(dir, ['show', `:${n}:${f}`]).catch(() => null);
        const [b, o, t] = [await side(1), await side(2), await side(3)];
        if (b === null || o === null || t === null) leave(`${f} was added or removed on one side`);
        const res = reapplyBump(b as string, o as string, t as string, packages);
        if ('why' in res) leave(`${f}: ${res.why}`);
        writeFileSync(join(dir, f), (res as { text: string }).text);
      } else {
        await gitOk(dir, [...SAFE, 'checkout', '--theirs', '--', f]);
      }
      await gitOk(dir, [...SAFE, 'add', '--', f]);
    }
    const targets = lockTargets(dir, dirs);
    if ('why' in targets) leave(targets.why);
    const locks = targets as LockTarget[];
    if (!locks.length) leave("the update's directories hold no lockfile the city regenerates");
    // A conflicted lockfile the city would not regenerate would lose the PR's side of it: left for him.
    for (const f of unmerged) if (posix.basename(f) !== 'package.json' && !locks.some((t) => t.file === f)) leave(`${f} conflicts too, and it is not the lockfile of the update's directory`);

    // 3. The lockfiles regenerated with the CI's package manager, then a frozen install, in the sandbox.
    const ci = locks.some((t) => t.manager === 'pnpm') ? ciPnpmVersion(workflowsOf(dir)) : null;
    if (ci) note(`pnpm ${ci.version}, as ${ci.from} runs it`);
    stop();
    await (deps.provision ?? ((d, o) => provisionPackageManagers(d, o)))(dir, { log, extra: ci ? [`pnpm@${ci.version}`] : [] });
    const sources = lockSources(dir);
    if (sources.refused.length) leave(`Cannot install: ${refusalText(sources.refused)}`);
    egress = await (deps.egress ?? startEgress)(r.id, log);
    const allowed = [...new Set([...hostsFor('install', ['npm'], null), ...sources.hosts])];
    const ctx: RunContext = { runId: r.id, runRoot, dir, log, signal, egress };
    const exec = deps.exec ?? defaultExec;
    for (const t of locks) {
      const cmd = lockCommands(t, t.manager === 'pnpm' ? (ci?.version ?? null) : null);
      const tool = t.manager === 'pnpm' && ci ? `pnpm ${ci.version}` : t.manager;
      for (const [what, command] of [['regenerate', cmd.regenerate], ['frozen', cmd.frozen]] as const) {
        stop();
        egress.setStage('install', allowed);
        const res = await exec(ctx, command, INSTALL_MS);
        egress.setStage('checks', []);
        const doing = what === 'frozen' ? `a frozen install of ${t.file} with ${tool}` : `regenerating ${t.file} with ${tool}`;
        if (res.refused) leave(`${doing} was refused: ${res.refused}`);
        if (res.code !== 0) {
          const tail = `${res.stderr}\n${res.stdout}`.trim().split('\n').slice(-3).join(' ').slice(0, 300);
          leave(`${doing} failed (it exited ${res.code ?? 'without a code'}${tail ? `: ${tail}` : ''})`);
        }
      }
      await gitOk(dir, [...SAFE, 'add', '--', t.file]);
    }
    // Nothing else of the tree may have changed: only the lockfiles and the manifests go into the merge.
    const stray = (await gitOk(dir, [...SAFE, 'diff', '--name-only', '-z'])).split('\0').filter(Boolean);
    if (stray.length) leave(`the lockfile tools changed ${stray.slice(0, 5).join(', ')} as well`);

    // 4. The merge commit: the PR's head and the default branch, nothing else.
    stop();
    const msg = `Merge ${repo.defaultBranch} into ${branch}: refresh the lockfile\n\nAnother merge changed what this update's lockfile records; the city merged ${repo.defaultBranch} in and regenerated ${locks.map((t) => t.file).join(', ')}.\n\nPalimpsest-Job: ${j.id}\n`;
    await gitOk(dir, [...SAFE, ...AUTHOR, 'commit', '--quiet', '--no-verify', '-m', msg]);
    const mergeSha = (await gitOk(dir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    const parents = (await gitOk(dir, ['rev-list', '--parents', '-n', '1', mergeSha])).trim().split(' ');
    if (parents.length !== 3 || parents[1] !== head || parents[2] !== main) leave('the merge commit is not the PR head plus the default branch');
    const changed = (await gitOk(dir, [...SAFE, 'diff', '--name-only', '--no-renames', '-z', main, mergeSha, '--'])).split('\0').filter(Boolean);
    const scope = scopeCheck(changed.map((p) => ({ path: p, gitlink: false })), j.scope);
    if (scope.status !== 'pass') leave(`the refreshed change is outside the job's scope: ${scope.detail.split('\n')[0]}`);

    // 5. The repo's own install and checks, as the push-mode recheck runs them, before the PR shows as ready again.
    const install = await (deps.installDeps ?? defaultInstallDeps)(ctx, repo);
    record('check.done', { runId: r.id, jobId: j.id, check: install, refresh: true });
    egress.setStage('checks', []);
    if (install.status === 'fail') leave(`the install failed after the refresh: ${install.detail.slice(0, 200)}`);
    const baseline = latestBaseline(repo.fullName);
    for (const name of CHECK_ORDER) {
      const command = repo.checks?.[name];
      if (!command) continue;
      stop();
      const c = await (deps.check ?? ((x, n, cmd, cap) => runCheck(x, n, cmd, x.log, { capMs: cap, logName: `refresh-${n}` })))(ctx, name, command, checkCapMs(name, baseline));
      record('check.done', { runId: r.id, jobId: j.id, check: c, refresh: true });
      const was = baseline?.find((b) => b.name === name);
      if (c.status === 'fail' && was?.status !== 'fail') leave(`the ${name} check failed after the refresh`);
    }
    const tip = (await gitOk(dir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    if (tip !== mergeSha) leave('HEAD moved from the merge during the checks');

    // 6. Pushed onto the PR's branch as a fast-forward, never forced.
    stop();
    const pushed = await pushCityBranch(repo, runRoot, dir, mergeSha, branch);
    if (!pushed.ok) leave(pushed.rejected ? `${branch} moved on GitHub while the city refreshed it` : `the push failed (${pushed.detail.slice(0, 200)})`);
    updateRun(r.id, { headSha: mergeSha });
    const managers = locks.map((t) => (t.manager === 'pnpm' && ci ? `pnpm ${ci.version}` : t.manager));
    record('pr.refreshed', { runId: r.id, jobId: j.id, repo: r.repo, base: repo.defaultBranch, pr: r.prNumber, prUrl: r.prUrl, fromSha: head, headSha: mergeSha, mainSha: main, files, lockfiles: locks.map((t) => t.file), managers, ciFrom: ci?.from ?? null, asked: why, at: iso() });
    note(`pushed ${mergeSha.slice(0, 7)} to ${branch}: ${repo.defaultBranch} merged in and ${locks.map((t) => t.file).join(', ')} regenerated`);
    return { kind: 'refreshed', headSha: mergeSha };
  } catch (err) {
    if (err instanceof Leave) return conflicted(err.message);
    note(`could not refresh: ${errText(err)}`);
    if (signal.aborted) return skip('stopped');
    // Before the default branch was read (the mirror could not sync): nothing to say yet, the next poll asks again.
    if (!main) return skip(`could not read GitHub: ${errText(err).slice(0, 200)}`);
    return conflicted(`the city could not refresh it: ${errText(err).slice(0, 240)}`);
  } finally {
    try {
      await egress?.close();
    } catch {
      // closing is best effort
    }
    if (cloned) {
      try {
        await (deps.reap ?? reapRun)(runRoot);
      } catch {
        // the reap is best effort; the boot sweep finds what is left
      }
      removeRunDir(r.id, note);
    }
  }
}

/**
 * Queues a refresh: one at a time, a run at most once in the queue. Returns
 * at once; `settleRefreshes` waits for the queue (tests, shutdown).
 */
export function queueRefresh(r: Run, why: 'conflict' | 'sibling'): void {
  if (queued.has(r.id)) return;
  const ctl = new AbortController();
  queued.set(r.id, ctl);
  if (why === 'conflict') conflicting.add(r.id);
  chain = chain
    .catch(() => {})
    .then(() => (ctl.signal.aborted ? null : refreshPR(r, why, ctl.signal)))
    .catch((err) => console.warn(`palimpsest: the refresh of ${r.repo}#${r.prNumber} failed: ${errText(err)}`))
    .finally(() => {
      queued.delete(r.id);
      conflicting.delete(r.id);
    });
}

/** The lockfile each of a job's directories uses on the default branch, read from the mirror; empty when unknown. */
async function lockfilesOf(repo: Repo, j: Job): Promise<Set<string>> {
  const out = new Set<string>();
  const has = async (path: string) => {
    try {
      const res = await getRunner()('git', ['-C', mirrorDir(repo.fullName), 'cat-file', '-e', `${repo.defaultBranch}:${path}`], { timeoutMs: 15_000, env: mirrorReadEnv() });
      return res.code === 0;
    } catch {
      return false;
    }
  };
  for (const d of bumpDirs(j)) {
    let found = false;
    for (const f of Object.keys(REFRESH_LOCKFILES)) {
      if (await has(lockIn(d, f))) {
        out.add(lockIn(d, f));
        found = true;
      }
    }
    if (!found && d) for (const f of Object.keys(REFRESH_LOCKFILES)) if (await has(f)) out.add(f);
  }
  return out;
}

/**
 * A city dependency PR merged: every other waiting dependency PR on the same
 * repo whose lockfile is the same file is refreshed now, before GitHub's
 * conflict shows on it (a clean merge leaves it as it is).
 */
export async function siblingsOf(merged: Run): Promise<Run[]> {
  const j = storedJob(merged.jobId);
  const repo = getRepo(merged.repo);
  if (!j || !isDependencyJob(j) || !repo) return [];
  const mine = await lockfilesOf(repo, j);
  const out: Run[] = [];
  for (const r of listRuns({ repo: merged.repo })) {
    if (r.id === merged.id || r.stage !== 'waiting' || r.outcome !== null || !r.prNumber) continue;
    const other = storedJob(r.jobId);
    if (!other || !isDependencyJob(other) || other.status !== 'waiting') continue;
    const theirs = await lockfilesOf(repo, other);
    const shared = [...theirs].some((f) => mine.has(f));
    // Unknown on either side (no mirror, no lockfile found): the same directory counts as the same lockfile.
    const sameDir = bumpDirs(j).some((d) => bumpDirs(other).includes(d));
    if (shared || ((!mine.size || !theirs.size) && sameDir)) out.push(r);
  }
  return out;
}

/** Waits for every queued refresh (tests). */
export async function settleRefreshes(): Promise<void> {
  for (;;) {
    const at = chain;
    await at.catch(() => {});
    if (at === chain && !pendingSiblings.size) return;
    await Promise.allSettled([...pendingSiblings]);
  }
}

const pendingSiblings = new Set<Promise<unknown>>();

/** Stops every refresh under way or queued (the engine's shutdown), then waits for them. */
export async function stopRefreshes(): Promise<void> {
  for (const c of queued.values()) c.abort();
  await settleRefreshes();
}

/** Forgets the queue and what was tried (tests). */
export function resetRefresh(): void {
  for (const c of queued.values()) c.abort();
  queued.clear();
  conflicting.clear();
  mergeableNow.clear();
  tried.clear();
  deps = {};
  setRefreshHooks({});
}

/**
 * Hooks the refresh into the PR poll (the engine's start, and tests that
 * want it): a conflicting dependency PR is queued, and a merged one queues
 * the waiting dependency PRs on its lockfile.
 */
export function installRefresh(): void {
  setRefreshHooks({
    polled: (r, mergeable) => {
      mergeableNow.set(r.id, mergeable);
    },
    conflicted: (r) => queueRefresh(r, 'conflict'),
    merged: (r) => {
      const p: Promise<unknown> = siblingsOf(r)
        .then((list) => {
          for (const s of list) queueRefresh(s, 'sibling');
        })
        .catch((err) => console.warn(`palimpsest: the PRs beside ${r.repo}#${r.prNumber} could not be read: ${errText(err)}`))
        .finally(() => pendingSiblings.delete(p));
      pendingSiblings.add(p);
    },
  });
}
