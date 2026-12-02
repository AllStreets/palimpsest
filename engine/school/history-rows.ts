/**
 * Durability rows from his repos' own history (Dec 1): every change of his
 * on a connected repo's default branch, labelled by whether it held, so the
 * durability net learns from years of real changes rather than the handful
 * the city has merged.
 *
 * - A change is a commit on the default branch's first-parent line (a merge
 *   read against its first parent) that he authored, touches source, has a
 *   parent, is not a revert, and is not the city's (no `Palimpsest-Job:`
 *   trailer, not a merge of a `palimpsest/*` branch): the city's merges are
 *   the market's rows already.
 * - His: an author email in `school.historyAuthors`, the GitHub noreply
 *   address of the repo's owner, or the owner's login as the author name;
 *   and any other email those commits of his were made with. Bots, the
 *   repo's own autopilot and collaborators are skipped.
 * - `survived` is 0 when, within SURVIVE_DAYS of it and not before it, a
 *   later commit reverts it (by its sha, or by its subject while touching
 *   its source files), or when within FOLLOWUP_DAYS a commit that says it
 *   fixes something changes lines of its source files near the lines it
 *   changed (within `HISTORY_MINE.near` lines). A shared lockfile, doc or
 *   generated file, or a fix elsewhere in the same file, is not a fix of
 *   this change. Else 1. A change younger than SURVIVE_DAYS gives no row
 *   yet, even one already broken: a young repo's recent changes would
 *   otherwise come in as its breakages alone.
 * - Its features are durability's: its files and lines, no tier, the model
 *   family `claude` when Claude co-wrote it (a `Co-Authored-By: Claude`
 *   trailer) and unknown otherwise, no inspection (no check passed, none
 *   preexisting, no design, no review), and `his_changes` 1: he made it.
 * - Bounded, cached and offline: the mirror is read as it is, never
 *   fetched; a repo with no mirror is skipped. One `git log` per repo per
 *   pass, at most `maxRead` commits, and only since the newest stored change
 *   once the repo has its `perRepo`; a few `git diff -U0` reads for the fixes
 *   to place, at most `diffs` a pass (the rest wait, unlabelled, for the
 *   next night). A settled change never changes, so it is stored once in
 *   `history_rows`; a stored change no longer on the branch (rewritten
 *   history) is dropped, and so is one past the newest `perRepo`. A pass
 *   mines at most `perCall` new changes.
 * - Every row is `origin: 'history'` with its repo as `group`, so the split
 *   sets each repo's newest rows aside by time, and the cap keeps history
 *   from swamping the market's own labels (nets.ts).
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

import { encode, type RawRow } from '../../shared/net-features.js';
import { FOLLOWUP_DAYS, HISTORY_MINE, SURVIVE_DAYS } from '../../shared/school-rules.js';
import type { Repo } from '../../shared/types.js';
import { openDb } from '../db.js';
import { getRunner } from '../exec.js';
import { CITY_BRANCH, JOB_TRAILER } from '../history.js';
import { mirrorDir, mirrorReadEnv } from '../mirror.js';
import { ENGINE_GIT_FLAGS } from '../market/worktree.js';
import { listRepos } from '../repos.js';
import { getSettings } from '../settings.js';
import type { Row } from './datasets.js';
import { isSourceFile } from './history.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^[A-Za-z0-9._/-]+$/;
const CLAUDE = /^Co-Authored-By:\s*Claude\b/im;
/** A subject that says it fixes something, as the market reads a follow-up. */
const FIX_SUBJECT = /\bfix(es|ed)?\b/i;
const CITY_MERGE_SUBJECT = new RegExp(
  `^Merge (?:pull request #\\d+ from [^\\s/]+/${CITY_BRANCH}|branch '(?:origin/)?${CITY_BRANCH}|remote-tracking branch '[^'/]+/${CITY_BRANCH})`,
);
/** Committer dates on a first-parent line are near enough in order: the window scan stops this far past its end. */
const SLACK_MS = 7 * DAY_MS;

interface Change {
  sha: string;
  parents: string[];
  at: number;
  author: string;
  email: string;
  subject: string;
  body: string;
  lines: number;
  files: string[];
  /** Its source files, read once. */
  src: Set<string>;
}

/** What is stored for one settled change. */
interface Stored {
  at: string;
  y: 0 | 1;
  raw: RawRow;
}

export interface MineResult {
  /** New changes stored this pass. */
  mined: number;
  /** New changes by repo. */
  repos: Record<string, number>;
  /** Repos not read, and why (no mirror). */
  skipped: Record<string, string>;
  /** Repos whose history could not be read, and why. */
  failed: Record<string, string>;
  /** Stored changes dropped: gone from the branch, or past the newest `perRepo`. */
  dropped: number;
  /** Settled changes left for the next night: the pass had spent its `git diff` budget. */
  unlabelled: number;
}

/**
 * The default branch's first-parent line, newest first, with each change's
 * files and lines, from one `git log` of the mirror: at most `maxRead`
 * commits, and none before `since` when given. The record and field marks
 * carry a fresh nonce, so no commit message can split a record.
 */
async function readLine(repo: Repo, maxRead: number, since: string | null): Promise<Change[]> {
  const nonce = randomUUID();
  const RS = `\x1e${nonce}\x1e`;
  const US = `\x1f${nonce}\x1f`;
  const r = await getRunner()(
    'git',
    [
      ...ENGINE_GIT_FLAGS,
      '-C',
      mirrorDir(repo.fullName),
      'log',
      '--first-parent',
      '--diff-merges=first-parent',
      '--numstat',
      '--no-renames',
      `-n${maxRead}`,
      ...(since ? [`--since=${since}`] : []),
      `--format=${RS}%H${US}%P${US}%cI${US}%an${US}%ae${US}%s${US}%b${US}`,
      `refs/heads/${repo.defaultBranch}`,
      '--',
    ],
    { timeoutMs: HISTORY_MINE.gitMs, env: mirrorReadEnv() },
  );
  if (r.code !== 0) throw new Error(`git log failed: ${r.stderr.trim()}`);
  const out: Change[] = [];
  for (const chunk of r.stdout.split(RS)) {
    if (!chunk.trim()) continue;
    const [sha, parents, at, author, email, subject, body, stats] = chunk.split(US);
    const files = new Set<string>();
    let lines = 0;
    for (const l of (stats ?? '').split('\n')) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l.trim());
      if (!m) continue;
      files.add(m[3]);
      if (m[1] !== '-') lines += Number(m[1]);
      if (m[2] !== '-') lines += Number(m[2]);
    }
    const list = [...files].sort();
    const c: Change = {
      sha: (sha ?? '').trim(),
      parents: (parents ?? '').split(' ').filter(Boolean),
      at: Date.parse(at ?? ''),
      author: author ?? '',
      email: (email ?? '').trim().toLowerCase(),
      subject: subject ?? '',
      body: (body ?? '').trim(),
      lines,
      files: list,
      src: new Set(list.filter(isSourceFile)),
    };
    if (SHA.test(c.sha) && c.parents.every((p) => SHA.test(p)) && Number.isFinite(c.at)) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------- whose change

/**
 * Whether a change on `repo` is his: an author email he listed
 * (`school.historyAuthors`), the repo owner's GitHub noreply address, the
 * owner's login as the author name, or another email one of those commits
 * of his on `line` was made with. Never a bot.
 */
function authorship(repo: Repo, line: readonly Change[]): (c: Change) => boolean {
  const owner = repo.fullName.split('/')[0]?.toLowerCase() ?? '';
  // a stored setting is read as it is: anything but a list of strings lists no one
  const raw: unknown = getSettings().school.historyAuthors;
  const list = Array.isArray(raw) ? raw.filter((e): e is string => typeof e === 'string') : [];
  const listed = new Set(list.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const noreply = new RegExp(`^(\\d+\\+)?${owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}@users\\.noreply\\.github\\.com$`);
  const bot = (c: Change) => /\[bot\]$/i.test(c.author) || /\[bot\]@/i.test(c.email);
  const named = (c: Change) => listed.has(c.email) || noreply.test(c.email) || (owner !== '' && c.author.trim().toLowerCase() === owner);
  const emails = new Set(listed);
  for (const c of line) if (!bot(c) && named(c)) emails.add(c.email);
  return (c) => !bot(c) && (named(c) || emails.has(c.email));
}

// ---------------------------------------------------------------- the label

const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isRevert(c: Change): boolean {
  return /^Revert "/.test(c.subject) || /This reverts commit [0-9a-f]{7,40}\b/.test(c.body);
}

const isCity = (c: Change): boolean => JOB_TRAILER.test(c.body) || CITY_MERGE_SUBJECT.test(c.subject);

/** Whether `c` is a change of his this net can learn from. */
function candidate(c: Change, his: (c: Change) => boolean): boolean {
  if (c.parents.length === 0 || isRevert(c) || isCity(c)) return false;
  return c.src.size > 0 && his(c);
}

/** A change's durability row, as the market's `durabilityRaw` reads a run: here with no job and no inspection, and his own. */
export function historyRaw(c: Pick<Change, 'files' | 'lines' | 'body'>): RawRow {
  return {
    diff_files: c.files.length,
    diff_lines: c.lines,
    tier: null,
    model_family: CLAUDE.test(c.body) ? 'claude' : null,
    checks_passed: 0,
    preexisting: 0,
    design_checked: false,
    review_concerns: 0,
    his_changes: true,
  };
}

/** Line ranges a diff touched, per file: `old` on the parent's side, `neu` on the commit's. A file whose name git quoted is left out. */
type Hunks = Map<string, { old: Array<[number, number]>; neu: Array<[number, number]> }>;

/** The `git diff -U0` of `c` against its first parent over `files`, as ranges; null when it cannot be read. */
async function hunksOf(repo: Repo, c: Change, files: string[]): Promise<Hunks | null> {
  const r = await getRunner()(
    'git',
    [...ENGINE_GIT_FLAGS, '--literal-pathspecs', '-C', mirrorDir(repo.fullName), 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', c.parents[0], c.sha, '--', ...files],
    { timeoutMs: HISTORY_MINE.gitMs, env: mirrorReadEnv() },
  );
  if (r.code !== 0 && r.code !== 1) return null;
  const out: Hunks = new Map();
  let file: string | null = null;
  for (const l of r.stdout.split('\n')) {
    if (l.startsWith('diff --git ')) file = null;
    else if (l.startsWith('+++ ')) file = l.startsWith('+++ b/') ? l.slice(6) : null;
    else if (file && l.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
      if (!m) continue;
      const span = (s: string, n: string | undefined): [number, number] => {
        const start = Number(s);
        const count = n === undefined ? 1 : Number(n);
        return [start, start + Math.max(count, 1) - 1];
      };
      const h = out.get(file) ?? { old: [], neu: [] };
      h.old.push(span(m[1], m[2]));
      h.neu.push(span(m[3], m[4]));
      out.set(file, h);
    }
  }
  return out;
}

/** Whether `fix` changed lines of a shared file within `near` lines of what `change` changed there. */
function touchesNear(change: Hunks, fix: Hunks, near: number): boolean {
  for (const [file, f] of fix) {
    const c = change.get(file);
    if (!c) continue;
    for (const [a, b] of f.old) for (const [s, e] of c.neu) if (a <= e + near && b >= s - near) return true;
  }
  return false;
}

/**
 * The label of the change at `line[i]`, settled at `now`, or null while it
 * is younger than SURVIVE_DAYS. Only the commits after it within its window
 * are read (the line is newest first), so labelling is linear in the window.
 */
async function labelOf(repo: Repo, line: readonly Change[], i: number, now: number, hunks: (c: Change, files: string[]) => Promise<Hunks | null>): Promise<0 | 1 | null> {
  const c = line[i];
  const t0 = c.at;
  const until = t0 + SURVIVE_DAYS * DAY_MS;
  if (now < until) return null;
  const fixUntil = t0 + FOLLOWUP_DAYS * DAY_MS;
  const byBody = new RegExp(`This reverts commit ${c.sha}\\b`);
  const bySubject = c.subject ? new RegExp(`^Revert "${quote(c.subject)}(?: \\(#\\d+\\))?"(?: \\(#\\d+\\))?$`) : null;
  let mine: Hunks | null | undefined;
  for (let j = i - 1; j >= 0; j--) {
    const a = line[j];
    if (a.at > until + SLACK_MS) break;
    if (a.at < t0 || a.at > until) continue;
    const shared = [...a.src].filter((f) => c.src.has(f));
    if (byBody.test(a.body) || (bySubject?.test(a.subject) && shared.length > 0)) return 0;
    if (a.at > fixUntil || isCity(a) || !FIX_SUBJECT.test(a.subject) || shared.length === 0) continue;
    if (mine === undefined) mine = await hunks(c, [...c.src]);
    if (!mine) continue;
    const theirs = await hunks(a, shared);
    if (theirs && touchesNear(mine, theirs, HISTORY_MINE.near)) return 0;
  }
  return 1;
}

// ---------------------------------------------------------------- mining

/** The pass has spent its `git diff` budget. */
class BudgetSpent extends Error {
  override name = 'BudgetSpent';
}

function storedOf(fullName: string): Map<string, number> {
  const rows = openDb().prepare('SELECT sha, at FROM history_rows WHERE repo = ?').all(fullName) as Array<{ sha: string; at: string }>;
  return new Map(rows.map((r) => [r.sha, Date.parse(r.at)]));
}

/**
 * Mines every connected repo's history for settled changes of his not yet
 * stored, newest first: at most `perCall` new ones this pass, `perRepo`
 * kept per repo, and `maxRead` commits read per repo. Reads each mirror as
 * it is, never fetching; a repo with no mirror is skipped and one whose log
 * cannot be read is named in `failed`. Never throws for one repo.
 */
export async function mineHistory(now: number, o: { perCall?: number; perRepo?: number; maxRead?: number; diffs?: number } = {}): Promise<MineResult> {
  const perCall = o.perCall ?? HISTORY_MINE.perCall;
  const perRepo = o.perRepo ?? HISTORY_MINE.perRepo;
  const maxRead = o.maxRead ?? HISTORY_MINE.maxRead;
  const diffBudget = o.diffs ?? HISTORY_MINE.diffs;
  let diffs = 0;
  const out: MineResult = { mined: 0, repos: {}, skipped: {}, failed: {}, dropped: 0, unlabelled: 0 };
  const db = openDb();
  const put = db.prepare('INSERT OR REPLACE INTO history_rows (repo, sha, at, json) VALUES (?, ?, ?, ?)');
  const drop = db.prepare('DELETE FROM history_rows WHERE repo = ? AND sha = ?');
  for (const repo of listRepos()) {
    if (!repo.connected) continue;
    if (out.mined >= perCall) break;
    if (!BRANCH.test(repo.defaultBranch) || repo.defaultBranch.startsWith('-')) {
      out.skipped[repo.fullName] = 'its default branch has a name git may not read';
      continue;
    }
    if (!existsSync(mirrorDir(repo.fullName))) {
      out.skipped[repo.fullName] = 'no mirror yet';
      continue;
    }
    const stored = storedOf(repo.fullName);
    // Once a repo has its newest perRepo, only what came after the newest of them is read: older changes are never needed again.
    const newest = Math.max(...stored.values(), Number.NEGATIVE_INFINITY);
    const since = stored.size >= perRepo && Number.isFinite(newest) ? new Date(newest).toISOString() : null;
    let line: Change[];
    try {
      line = await readLine(repo, maxRead, since);
    } catch (err) {
      out.failed[repo.fullName] = err instanceof Error ? err.message : String(err);
      continue;
    }
    // Rewritten history: a stored change in the span read that is no longer on the branch is dropped.
    const onLine = new Set(line.map((c) => c.sha));
    const floor = line.length ? Math.min(...line.map((c) => c.at)) : Number.POSITIVE_INFINITY;
    for (const [sha, at] of stored) {
      if (at > floor && !onLine.has(sha)) {
        drop.run(repo.fullName, sha);
        stored.delete(sha);
        out.dropped++;
      }
    }
    const his = authorship(repo, line);
    const cache = new Map<string, Hunks | null>();
    const hunks = async (c: Change, files: string[]) => {
      const key = `${c.sha}\n${files.join('\n')}`;
      if (!cache.has(key)) {
        if (diffs >= diffBudget) throw new BudgetSpent();
        diffs++;
        cache.set(key, await hunksOf(repo, c, files));
      }
      return cache.get(key) ?? null;
    };
    let kept = 0;
    let mined = 0;
    for (let i = 0; i < line.length && kept < perRepo && out.mined < perCall; i++) {
      const c = line[i];
      if (!candidate(c, his)) continue;
      if (stored.has(c.sha)) {
        kept++;
        continue;
      }
      if (c.at > now) continue;
      let y: 0 | 1 | null;
      try {
        y = await labelOf(repo, line, i, now, hunks);
      } catch (err) {
        if (!(err instanceof BudgetSpent)) throw err;
        // the pass has read its diffs: this change waits, unlabelled, for the next night
        out.unlabelled++;
        continue;
      }
      if (y === null) continue;
      const s: Stored = { at: new Date(c.at).toISOString(), y, raw: historyRaw(c) };
      put.run(repo.fullName, c.sha, s.at, JSON.stringify(s));
      stored.set(c.sha, c.at);
      kept++;
      mined++;
      out.mined++;
    }
    // The table stays bounded: past the newest perRepo of a repo, a stored change is never read.
    const order = [...stored].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [sha] of order.slice(perRepo)) {
      drop.run(repo.fullName, sha);
      out.dropped++;
    }
    if (mined) out.repos[repo.fullName] = mined;
  }
  return out;
}

/** What keys the datasets' memo: the stored history changes as they stand, and which repos are connected. */
export function historyStamp(): string {
  const r = openDb().prepare('SELECT COUNT(*) AS n, MAX(rowid) AS id FROM history_rows').get() as { n: number; id: number | null };
  const connected = listRepos()
    .filter((x) => x.connected)
    .map((x) => x.fullName)
    .sort();
  return `${r.n}:${r.id ?? 0}:${connected.join(',')}`;
}

/**
 * The durability rows of every connected repo's stored changes, as of
 * `now`: the newest `perRepo` of each repo, oldest first, each `origin:
 * 'history'` with its repo as `group`.
 */
export function historyRows(now: number, o: { perRepo?: number } = {}): Row[] {
  const perRepo = o.perRepo ?? HISTORY_MINE.perRepo;
  const connected = new Set(listRepos().filter((r) => r.connected).map((r) => r.fullName));
  const all = openDb().prepare('SELECT repo, sha, json FROM history_rows ORDER BY repo, at DESC, sha').all() as Array<{ repo: string; sha: string; json: string }>;
  const taken = new Map<string, number>();
  const rows: Row[] = [];
  for (const r of all) {
    if (!connected.has(r.repo)) continue;
    let s: Stored;
    try {
      s = JSON.parse(r.json) as Stored;
    } catch {
      continue;
    }
    if (Date.parse(s.at) > now || (s.y !== 0 && s.y !== 1)) continue;
    const n = taken.get(r.repo) ?? 0;
    if (n >= perRepo) continue;
    taken.set(r.repo, n + 1);
    rows.push({ id: `history:${r.repo}:${r.sha}`, at: s.at, x: encode('durability', s.raw), y: s.y, weight: 1, source: 'real', origin: 'history', group: r.repo });
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
