/**
 * Per-run worktrees (ruling 8). Each run gets its own clone of the repo's
 * bare mirror, made without hardlinks, on its own branch, whose push URL is
 * invalid on purpose. The engine's own git commands in a run dir run with
 * hooks and fsmonitor off, no system config and an empty global config, and
 * refuse once `.git/config` no longer matches the hash recorded at creation.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type RmOptions } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { Repo } from '../../shared/types.js';
import { paths } from '../home.js';
import { mirrorDir } from '../mirror.js';
import { SYSTEM_PATH } from './sandbox.js';

export const PUSH_URL = 'no-push://palimpsest';
export const AUTHOR = { name: 'Palimpsest', email: 'palimpsest@local' } as const;
const GIT_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 64 * 1024 * 1024;

/** The flags every engine git command in a run dir or ship clone carries (ruling 20). */
export const ENGINE_GIT_FLAGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] as const;

/** Every control file of a run, in `<runRoot>/ctl` (outside the repo, read-only to both profiles). */
export function controlFiles(runId: string) {
  const dir = join(paths().runs, runId, 'ctl');
  return {
    dir,
    gitconfig: join(dir, 'gitconfig'),
    npmrc: join(dir, 'npmrc'),
    gitConfigSha: join(dir, 'git-config.sha'),
    egressToken: join(dir, 'egress.token'),
    egressJson: join(dir, 'egress.json'),
    toolProfile: join(dir, 'tool.sb'),
    cliProfile: join(dir, 'cli.sb'),
    settings: join(dir, 'settings.json'),
    persona: join(dir, 'persona.md'),
    mcp: join(dir, 'mcp.json'),
    brokerJson: join(dir, 'broker.json'),
    brokerToken: join(dir, 'broker.token'),
  };
}

/**
 * The environment of the engine's own git in a run root: nothing from the
 * engine, an empty global config, no system config. HOME is not the agent's
 * fake home, so the reaper's environment marker never names engine git.
 */
export function engineGitEnvFor(runRoot: string): Record<string, string> {
  return {
    PATH: SYSTEM_PATH.join(':'),
    HOME: join(runRoot, 'ctl', 'git-home'),
    LANG: 'en_US.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(runRoot, 'ctl', 'gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/false',
    GIT_PAGER: 'cat',
  };
}

type GitResult = { stdout: string; stderr: string; code: number };

/** What a git call ended by the caller's signal throws. */
const STOPPED = 'The run was stopped while its clone was made.';

function git(args: string[], cwd: string, runRoot: string, extraEnv: Record<string, string> = {}, signal?: AbortSignal): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(STOPPED));
      return;
    }
    execFile(
      'git',
      [...ENGINE_GIT_FLAGS, ...args],
      { cwd, env: { ...engineGitEnvFor(runRoot), ...extraEnv }, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8', ...(signal ? { signal } : {}) },
      (err, stdout, stderr) => {
        if (signal?.aborted) {
          reject(new Error(STOPPED));
          return;
        }
        if (err && typeof (err as NodeJS.ErrnoException).code === 'string') {
          reject(err);
          return;
        }
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ stdout, stderr, code });
      },
    );
  });
}

async function gitOk(args: string[], cwd: string, runRoot: string, extraEnv?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  const r = await git(args, cwd, runRoot, extraEnv, signal);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

/** The hash file that records a clone's `.git/config` (`git-config.sha` for the run's repo). */
function shaFile(dir: string): string {
  const name = basename(dir);
  return join(dirname(dir), 'ctl', name === 'repo' ? 'git-config.sha' : `git-config.${name}.sha`);
}

/** sha256 of `<dir>/.git/config`, read without following a symlink. */
function configHash(dir: string): string {
  const fd = openSync(join(dir, '.git', 'config'), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return createHash('sha256').update(readFileSync(fd)).digest('hex');
  } finally {
    closeSync(fd);
  }
}

/** Records the current `.git/config` hash of a clone under its run root. */
export function recordGitConfig(dir: string): void {
  const file = shaFile(dir);
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  writeFileSync(file, configHash(dir) + '\n', { mode: 0o444 });
}

/**
 * Runs git as the engine in a run dir (or a ship clone) with hooks and
 * fsmonitor off and no system or global config, after checking that the
 * clone's `.git/config` still matches the recorded hash.
 */
export async function engineGit(dir: string, args: string[]): Promise<GitResult> {
  return checkedGit(dir, args);
}

/** Files that point git at another directory or add per-worktree config: none may exist in a run clone's .git. */
export const REDIRECT_FILES = ['commondir', 'gitdir', 'config.worktree'] as const;

const LAYOUT = 'run dir git layout changed';

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

/**
 * The clone's layout as the engine left it: the dir and its .git are real
 * directories (no symlink), the dir resolves where it sits, and nothing in
 * .git redirects git elsewhere. Returns the resolved dir and git dir.
 */
function checkLayout(dir: string): { work: string; gitDir: string } {
  const d = lstatOrNull(dir);
  if (!d || d.isSymbolicLink() || !d.isDirectory()) throw new Error(LAYOUT);
  const work = realpathSync.native(dir);
  if (work !== join(realpathSync.native(dirname(dir)), basename(dir))) throw new Error(LAYOUT);
  const gitDir = join(work, '.git');
  const g = lstatOrNull(gitDir);
  if (!g || g.isSymbolicLink() || !g.isDirectory()) throw new Error(LAYOUT);
  for (const f of REDIRECT_FILES) if (lstatOrNull(join(gitDir, f))) throw new Error(LAYOUT);
  return { work, gitDir };
}

/**
 * Every engine git call in a clone: checks the layout and the recorded
 * config hash, then runs git with an explicit --git-dir and --work-tree (so
 * no .git file, core.worktree or environment can redirect it) and confirms
 * the common dir is the clone's own .git.
 */
async function checkedGit(dir: string, args: string[], extraEnv?: Record<string, string>): Promise<GitResult> {
  const { work, gitDir } = checkLayout(dir);
  let recorded: string;
  let now: string;
  try {
    recorded = readFileSync(shaFile(dir), 'utf8').trim();
    now = configHash(work);
  } catch {
    throw new Error('run dir git config changed');
  }
  if (now !== recorded) throw new Error('run dir git config changed');
  const explicit = [`--git-dir=${gitDir}`, `--work-tree=${work}`];
  const common = await git([...explicit, 'rev-parse', '--git-common-dir'], work, dirname(dir));
  if (common.code !== 0) throw new Error(LAYOUT);
  const c = common.stdout.trim();
  let commonReal: string;
  try {
    commonReal = realpathSync.native(resolve(work, c));
  } catch {
    throw new Error(LAYOUT);
  }
  if (commonReal !== gitDir) throw new Error(LAYOUT);
  return git([...explicit, ...args], work, dirname(dir), extraEnv);
}

async function engineGitOk(dir: string, args: string[], extraEnv?: Record<string, string>): Promise<string> {
  const r = await checkedGit(dir, args, extraEnv);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

/**
 * Creates `<home>/runs/<runId>/{repo,tmp,home,cache,ctl}`, clones the
 * repo's mirror into `repo` on the default branch without hardlinks,
 * branches, points the fetch URL at GitHub and the push URL nowhere, and
 * records the clone's `.git/config` hash. `opts.signal` (the run's) ends the
 * git under way and rejects: a stopped run clones nothing more, and no hash
 * is recorded for a half-made clone.
 */
export async function createRunDir(repo: Repo, runId: string, branch: string, opts: { signal?: AbortSignal } = {}): Promise<{ runRoot: string; dir: string; baseSha: string }> {
  const { signal } = opts;
  if (signal?.aborted) throw new Error(STOPPED);
  const runRoot = join(paths().runs, runId);
  const dir = join(runRoot, 'repo');
  if (existsSync(dir)) throw new Error(`run dir already exists: ${dir}`);
  for (const d of ['tmp', 'ctmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  const ctl = controlFiles(runId);
  for (const f of [ctl.gitconfig, ctl.npmrc]) {
    rmSync(f, { force: true });
    writeFileSync(f, '', { mode: 0o444 });
    chmodSync(f, 0o444);
  }

  await gitOk(['clone', '--quiet', '--local', '--no-hardlinks', '--branch', repo.defaultBranch, mirrorDir(repo.fullName), dir], runRoot, runRoot, undefined, signal);
  await gitOk(['checkout', '--quiet', '-b', branch], dir, runRoot, undefined, signal);
  await gitOk(['remote', 'set-url', 'origin', `https://github.com/${repo.fullName}.git`], dir, runRoot, undefined, signal);
  await gitOk(['remote', 'set-url', '--push', 'origin', PUSH_URL], dir, runRoot, undefined, signal);
  if (signal?.aborted) throw new Error(STOPPED);
  recordGitConfig(dir);
  const baseSha = (await engineGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  return { runRoot, dir, baseSha };
}

/**
 * Makes `<runRoot>/base`, a checkout of `sha` cloned from the repo's mirror
 * without hardlinks (the design check builds and shoots the base side
 * there, Task 15). Its push URL is invalid like the run's, and its
 * `.git/config` hash is recorded so later engine git calls check it.
 */
export async function createBaseDir(repo: Repo, runId: string, sha: string): Promise<string> {
  const runRoot = join(paths().runs, runId);
  const dir = join(runRoot, 'base');
  if (existsSync(dir)) throw new Error(`base dir already exists: ${dir}`);
  mkdirSync(join(runRoot, 'ctl'), { recursive: true });
  const ctl = controlFiles(runId);
  if (!existsSync(ctl.gitconfig)) writeFileSync(ctl.gitconfig, '', { mode: 0o444 });
  await gitOk(['clone', '--quiet', '--local', '--no-hardlinks', '--no-checkout', mirrorDir(repo.fullName), dir], runRoot, runRoot);
  await gitOk(['remote', 'set-url', '--push', 'origin', PUSH_URL], dir, runRoot);
  recordGitConfig(dir);
  const co = await engineGit(dir, ['checkout', '--quiet', '--detach', sha]);
  if (co.code !== 0) throw new Error(`The base could not check out ${sha.slice(0, 7)}: ${co.stderr.trim()}`);
  return dir;
}

type Remover = (path: string, opts: RmOptions) => void;
type Renamer = (from: string, to: string) => void;
let remover: Remover = rmSync;
let renamer: Renamer = renameSync;

/** For tests: replaces the rmSync removeTree uses (null restores it). */
export function setTreeRemoverForTests(r: Remover | null): void {
  remover = r ?? rmSync;
}

/** For tests: replaces the renameSync clearTree uses (null restores it). */
export function setTreeRenamerForTests(r: Renamer | null): void {
  renamer = r ?? renameSync;
}

/** A folder the engine had to empty or remove before a step could not be: the engine's problem, never the change's. */
export class CleanupError extends Error {}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function warnConsole(text: string): void {
  console.warn(`palimpsest: ${text}`);
}

/** The longest the chmod before a retried removal may take. */
const CHMOD_MS = 30_000;

/**
 * Removes a tree the engine made in a run root (its clone, home, caches,
 * tmp), and never throws: a process of the run that outlived its step may
 * still be writing there, which makes rmdir fail (ENOTEMPTY). The failure is
 * logged and the removal retried with rmSync's own retries, the tree made
 * writable first. A tree still there after that is left in place and the
 * caller told (false); a run dir's leftovers go at the next engine start
 * (sweepRunDirs). True when the tree is gone.
 */
export function removeTree(path: string, warn: (text: string) => void = warnConsole): boolean {
  try {
    remover(path, { recursive: true, force: true });
    return true;
  } catch (err) {
    warn(`removing ${path} failed (${errText(err)}); retrying`);
  }
  try {
    spawnSync('/bin/chmod', ['-R', 'u+rwx', path], { timeout: CHMOD_MS });
    remover(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return true;
  } catch (err) {
    warn(`${path} could not be removed (${errText(err)}); it is left in place for the sweep at the next engine start`);
    return false;
  }
}

/** The mark of a tree clearTree set aside: `<path>.stale-<stamp>`. */
export const STALE_MARK = '.stale-';

/**
 * Frees one of a run's own scratch dirs (its home, caches, tmp, its ship,
 * deploy or base clone) for a fresh one: removes it (removeTree), else moves
 * what is left aside to `<path>.stale-<stamp>` in the run root, where
 * removeRunDir or the boot sweep takes it. Never for a folder inside a
 * working tree (a task's `.git`) or a whole run dir: those use removeOwned.
 * True when `path` is free.
 */
export function clearTree(path: string, warn: (text: string) => void = warnConsole): boolean {
  if (removeTree(path, warn)) return true;
  try {
    renamer(path, `${path}${STALE_MARK}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    return true;
  } catch (err) {
    warn(`${path} could not be set aside either (${errText(err)})`);
    return false;
  }
}

/**
 * Removes a directory the engine made (a clone, a task's `.git`, a scratch
 * root), never following a symlink: a symlink at the path is unlinked, not
 * its target. A tree its code made unwritable is made writable first. Never
 * throws and never sets anything aside: false when the path is still there,
 * which the caller must handle (skip the task, report the failure).
 */
export function removeOwned(path: string, warn: (text: string) => void = warnConsole): boolean {
  const st = lstatOrNull(path);
  if (!st) return true;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    try {
      rmSync(path, { force: true });
      return true;
    } catch (err) {
      warn(`${path} could not be removed (${errText(err)})`);
      return false;
    }
  }
  return removeTree(path, warn);
}

/**
 * Makes `<runRoot>/ship` (ruling 20): a fresh clone of the repo's mirror,
 * without hardlinks, into which the engine fetches the run branch from the
 * run dir as data, checks that its tip is `headSha` (the engine's own
 * commit), and checks out exactly that sha. The inspection runs its checks
 * and the head preview here, so nothing the agent left in its run dir
 * (ignored files, build output, installed tools) is ever run or served,
 * and Task 16 ships from the same clone. With `name` `deploy` it makes
 * `<runRoot>/deploy` the same way: the deploy check's scratch copy of the
 * head, which loses the files .vercelignore names (guild/deploy.ts).
 */
export async function createShipDir(repo: Repo, runId: string, runDir: string, branch: string, headSha: string, name: 'ship' | 'deploy' = 'ship'): Promise<string> {
  const runRoot = join(paths().runs, runId);
  const dir = join(runRoot, name);
  // A ship clone left by an earlier inspection of this run is replaced, never reused; one that cannot be cleared is
  // the engine's problem, never the change's.
  if (!clearTree(dir)) throw new CleanupError(`the last ${name} clone of this run could not be cleared`);
  rmSync(join(runRoot, 'ctl', `git-config.${name}.sha`), { force: true });
  mkdirSync(join(runRoot, 'ctl'), { recursive: true });
  const ctl = controlFiles(runId);
  if (!existsSync(ctl.gitconfig)) writeFileSync(ctl.gitconfig, '', { mode: 0o444 });
  // The run dir's layout and config are checked before it is read from at all.
  const tip = (await engineGitOk(runDir, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).trim();
  if (tip !== headSha) throw new Error(`The run branch is at ${tip.slice(0, 7)}, not the engine's commit ${headSha.slice(0, 7)}.`);
  await gitOk(['clone', '--quiet', '--local', '--no-hardlinks', '--no-checkout', mirrorDir(repo.fullName), dir], runRoot, runRoot);
  await gitOk(['remote', 'set-url', '--push', 'origin', PUSH_URL], dir, runRoot);
  recordGitConfig(dir);
  await engineGitOk(dir, ['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', runDir, `+refs/heads/${branch}:refs/palimpsest/head`]);
  const fetched = (await engineGitOk(dir, ['rev-parse', '--verify', 'refs/palimpsest/head^{commit}'])).trim();
  if (fetched !== headSha) throw new Error(`The fetched run branch is at ${fetched.slice(0, 7)}, not ${headSha.slice(0, 7)}.`);
  await engineGitOk(dir, ['checkout', '--quiet', '--detach', headSha]);
  return dir;
}

/** The run's change against its base: the patch (untracked files included), the files, the changed line count and the patch hash. */
export async function diffOf(dir: string, baseSha: string): Promise<{ patch: string; files: string[]; lines: number; sha256: string }> {
  await engineGitOk(dir, ['add', '--all']);
  const common = ['--no-color', '--no-ext-diff', '--no-textconv', '--cached', baseSha, '--'];
  const patch = await engineGitOk(dir, ['diff', '--binary', ...common]);
  const names = await engineGitOk(dir, ['diff', '--name-only', '-z', ...common]);
  const numstat = await engineGitOk(dir, ['diff', '--numstat', ...common]);
  const files = names.split('\0').filter(Boolean);
  let lines = 0;
  for (const row of numstat.split('\n')) {
    const [a, d] = row.split('\t');
    if (a && a !== '-') lines += Number(a);
    if (d && d !== '-') lines += Number(d);
  }
  return { patch, files, lines, sha256: createHash('sha256').update(patch).digest('hex') };
}

/**
 * Commits everything in the run dir as Palimpsest with a `Palimpsest-Job`
 * trailer. Returns the new head sha, or null when nothing changed.
 */
export async function commitAll(dir: string, message: string, jobId: string): Promise<string | null> {
  await engineGitOk(dir, ['add', '--all']);
  const quiet = await engineGit(dir, ['diff', '--cached', '--quiet']);
  if (quiet.code === 0) return null;
  const identity = {
    GIT_AUTHOR_NAME: AUTHOR.name,
    GIT_AUTHOR_EMAIL: AUTHOR.email,
    GIT_COMMITTER_NAME: AUTHOR.name,
    GIT_COMMITTER_EMAIL: AUTHOR.email,
  };
  const body = `${message.trim()}\n\nPalimpsest-Job: ${jobId}\n`;
  await engineGitOk(dir, ['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', body], identity);
  return (await engineGitOk(dir, ['rev-parse', 'HEAD'])).trim();
}

// ---------------------------------------------------------------- Dec 3: bringing a waiting PR up to date

const IDENTITY = {
  GIT_AUTHOR_NAME: AUTHOR.name,
  GIT_AUTHOR_EMAIL: AUTHOR.email,
  GIT_COMMITTER_NAME: AUTHOR.name,
  GIT_COMMITTER_EMAIL: AUTHOR.email,
};

/** What `beginRefreshMerge` found. */
export type RefreshMerge =
  /** The PR's branch in the mirror is not the head the city pushed: someone else committed to it. */
  | { kind: 'moved'; tip: string | null }
  /** The default branch is already in the PR's head: nothing to bring in. */
  | { kind: 'current'; mainTip: string }
  /** The merge is under way in the clone: clean (staged, uncommitted) or with `conflicts` carrying markers. */
  | { kind: 'merging'; mainTip: string; conflicts: string[] };

/**
 * In a fresh run dir (createRunDir), puts the run branch at the PR's head
 * `head` (the mirror's `palimpsest/<jobId>`, which must still be exactly
 * that sha) and starts `git merge --no-commit` of the default branch's tip
 * into it. A merge that stops on conflicts leaves them in the tree, markers
 * and all, for the firm to resolve.
 */
export async function beginRefreshMerge(dir: string, branch: string, head: string, defaultBranch: string): Promise<RefreshMerge> {
  const tip = await engineGit(dir, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}^{commit}`]);
  const prTip = tip.code === 0 ? tip.stdout.trim() : null;
  if (prTip !== head) return { kind: 'moved', tip: prTip };
  const mainTip = (await engineGitOk(dir, ['rev-parse', '--verify', `refs/remotes/origin/${defaultBranch}^{commit}`])).trim();
  await engineGitOk(dir, ['checkout', '--quiet', '-B', branch, head]);
  const inside = await engineGit(dir, ['merge-base', '--is-ancestor', mainTip, head]);
  if (inside.code === 0) return { kind: 'current', mainTip };
  const merge = await checkedGit(dir, ['-c', 'core.attributesFile=/dev/null', 'merge', '--quiet', '--no-ff', '--no-commit', '--no-verify', mainTip], IDENTITY);
  if (merge.code === 0) return { kind: 'merging', mainTip, conflicts: [] };
  const conflicts = (await engineGitOk(dir, ['diff', '--name-only', '-z', '--diff-filter=U'])).split('\0').filter(Boolean);
  if (!conflicts.length) throw new Error(`git merge of ${defaultBranch} failed: ${(merge.stderr || merge.stdout).trim().slice(0, 300)}`);
  return { kind: 'merging', mainTip, conflicts: conflicts.sort() };
}

/**
 * Commits the clone's tree, whatever the firm left in it, as the merge of
 * `mainTip` into `head`: always exactly those two parents (made with
 * commit-tree, so nothing the firm did to HEAD, the index or the merge state
 * counts), the job's trailer on it, and the run branch moved to it. Returns
 * the merge commit's sha.
 */
export async function commitRefreshMerge(dir: string, branch: string, head: string, mainTip: string, message: string, jobId: string): Promise<string> {
  await engineGitOk(dir, ['add', '--all']);
  const tree = (await engineGitOk(dir, ['write-tree'])).trim();
  const body = `${message.trim()}\n\nPalimpsest-Job: ${jobId}\n`;
  const sha = (await engineGitOk(dir, ['commit-tree', '--no-gpg-sign', tree, '-p', head, '-p', mainTip, '-m', body], IDENTITY)).trim();
  // The merge state goes, then HEAD names the run branch again, at the merge, with the index on its tree.
  await engineGit(dir, ['merge', '--quit']);
  await engineGitOk(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  await engineGitOk(dir, ['update-ref', `refs/heads/${branch}`, sha]);
  await engineGitOk(dir, ['reset', '--quiet']);
  return sha;
}

/** The files among `files` whose text at `sha` still carries a conflict marker (`<<<<<<< ` or `>>>>>>> ` at a line's start). */
export async function markersLeft(dir: string, sha: string, files: string[]): Promise<string[]> {
  if (!files.length) return [];
  const r = await engineGit(dir, ['grep', '-l', '-I', '-E', '^(<<<<<<<|>>>>>>>)( |$)', sha, '--', ...files]);
  if (r.code === 1) return [];
  if (r.code !== 0) throw new Error(`git grep failed: ${r.stderr.trim()}`);
  return r.stdout.split('\n').map((l) => l.trim().replace(`${sha}:`, '')).filter(Boolean);
}

/**
 * The files only the default branch changed (since the PR branched off it)
 * that the merge `sha` does not carry as the default branch has them: a
 * resolution that dropped the other side's work (a `git merge --abort`, a
 * checkout of the old head) shows up here. Empty when both sides are kept.
 */
export async function mainSideDropped(dir: string, head: string, mainTip: string, sha: string): Promise<string[]> {
  const base = (await engineGitOk(dir, ['merge-base', head, mainTip])).trim();
  const names = async (a: string, b: string) => new Set((await engineGitOk(dir, ['diff', '--name-only', '-z', '--no-renames', a, b, '--'])).split('\0').filter(Boolean));
  const mains = await names(base, mainTip);
  const ours = await names(base, head);
  const differs = await names(mainTip, sha);
  return [...mains].filter((f) => !ours.has(f) && differs.has(f)).sort();
}

/** What removeRunDir keeps in a run root. */
export const KEPT = ['log.jsonl', 'diff.patch', 'inspection'] as const;

/**
 * Removes a run's clones, home, caches and control files, keeping its log,
 * its patch and its inspection. Never throws: an entry that cannot be removed
 * (a straggler still writing into it) is logged and left for the boot sweep
 * (sweepRunDirs).
 */
export function removeRunDir(runId: string, warn: (text: string) => void = warnConsole): void {
  const runRoot = join(paths().runs, runId);
  let entries: string[];
  try {
    entries = readdirSync(runRoot);
  } catch {
    return;
  }
  for (const e of entries) {
    if ((KEPT as readonly string[]).includes(e)) continue;
    removeTree(join(runRoot, e), warn);
  }
}

/** How long after a run ended the boot sweep takes what its removal left. */
export const SWEEP_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * At engine start: removes what earlier cleanups had to leave. Every
 * `*.stale-*` tree clearTree set aside (in the runs dir or in a run root),
 * and the run dir (all but its log, patch and inspection) of each run that
 * ended more than SWEEP_AFTER_MS ago. `runOf` says when a run ended (null
 * while live) and whether its dir must be kept (a run parked for a
 * reviewer); a dir it does not know (a verify, audit or school root) is left
 * to its own sweep. Returns how many trees it removed.
 */
export function sweepRunDirs(o: { now: number; runOf: (id: string) => { endedAt: string | null; keep: boolean } | null; warn?: (text: string) => void }): number {
  const warn = o.warn ?? warnConsole;
  const runs = paths().runs;
  let names: string[];
  try {
    names = readdirSync(runs);
  } catch {
    return 0;
  }
  let n = 0;
  const sweep = (p: string) => {
    if (removeTree(p, warn)) n += 1;
  };
  for (const name of names) {
    const root = join(runs, name);
    if (name.includes(STALE_MARK)) {
      sweep(root);
      continue;
    }
    const st = lstatOrNull(root);
    if (!st?.isDirectory() || st.isSymbolicLink()) continue;
    const r = o.runOf(name);
    const old = !!r && !r.keep && r.endedAt !== null && o.now - Date.parse(r.endedAt) > SWEEP_AFTER_MS;
    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch {
      continue;
    }
    for (const e of entries) {
      if ((KEPT as readonly string[]).includes(e)) continue;
      if (old || e.includes(STALE_MARK)) sweep(join(root, e));
    }
  }
  return n;
}
