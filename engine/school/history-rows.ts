/**
 * Durability rows from his repos' own history (Dec 1): every change of his
 * on a connected repo's default branch, labelled the way the market labels
 * a city merge, so the durability net learns from years of real changes
 * rather than the handful the city has merged.
 *
 * - A change is a commit on the default branch's first-parent line (a merge
 *   read against its first parent) that touches source, has a parent, is
 *   not a revert, and is not the city's (no `Palimpsest-Job:` trailer, not a
 *   merge of a `palimpsest/*` branch): the city's merges are the market's
 *   rows already.
 * - `survived` is 0 when a later commit reverts it within SURVIVE_DAYS, or a
 *   fix follows it within FOLLOWUP_DAYS into its files (`followupOf`, the
 *   market's own rule), and 1 once SURVIVE_DAYS have passed without either.
 *   A change younger than SURVIVE_DAYS is not settled and gives no row yet,
 *   even one already broken: a young repo's recent changes would otherwise
 *   come in as its breakages alone. (The market's own rows take a breakage
 *   at once; history waits, since it has years to draw on.)
 * - Its features are durability's: its files and lines, no tier, the model
 *   family `claude` when Claude co-wrote it (a `Co-Authored-By: Claude`
 *   trailer) and unknown otherwise, no inspection (no check passed, none
 *   preexisting, no design, no review), and `his_changes` 1: the change is
 *   his.
 * - Bounded, cached and offline: the mirror is read as it is, one `git log`
 *   per repo per pass, never fetched; a repo with no mirror is skipped. A
 *   settled change never changes, so it is stored once in `history_rows`
 *   and never computed again. A pass mines at most `perCall` new changes,
 *   and a repo at most its newest `perRepo`; reading keeps the newest
 *   `perRepo` of each repo too.
 * - Every row is `origin: 'history'` with its repo as `group`, so the split
 *   sets each repo's newest rows aside by time, and the cap keeps history
 *   from swamping the market's own labels (nets.ts).
 */
import { existsSync } from 'node:fs';

import { encode, type RawRow } from '../../shared/net-features.js';
import { HISTORY_MINE, SURVIVE_DAYS } from '../../shared/school-rules.js';
import type { Repo } from '../../shared/types.js';
import { openDb } from '../db.js';
import { getRunner } from '../exec.js';
import { CITY_BRANCH, JOB_TRAILER } from '../history.js';
import { mirrorDir, mirrorReadEnv } from '../mirror.js';
import { followupOf } from '../market/ship.js';
import { ENGINE_GIT_FLAGS } from '../market/worktree.js';
import { listRepos } from '../repos.js';
import type { Row } from './datasets.js';
import { isSourceFile } from './history.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;
const RS = '\x1e';
const US = '\x1f';
const BRANCH = /^[A-Za-z0-9._/-]+$/;
const CLAUDE = /^Co-Authored-By:\s*Claude\b/im;
const CITY_MERGE_SUBJECT = new RegExp(
  `^Merge (?:pull request #\\d+ from [^\\s/]+/${CITY_BRANCH}|branch '(?:origin/)?${CITY_BRANCH}|remote-tracking branch '[^'/]+/${CITY_BRANCH})`,
);

interface Change {
  sha: string;
  parents: string[];
  at: string;
  author: string;
  subject: string;
  body: string;
  lines: number;
  files: string[];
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
}

/** The default branch's first-parent line, newest first, with each change's files and lines, from one `git log` of the mirror. */
async function readLine(repo: Repo): Promise<Change[]> {
  const r = await getRunner()(
    'git',
    [...ENGINE_GIT_FLAGS, '-C', mirrorDir(repo.fullName), 'log', '--first-parent', '--diff-merges=first-parent', '--numstat', '--no-renames', `--format=${RS}%H${US}%P${US}%cI${US}%an${US}%s${US}%b${US}`, `refs/heads/${repo.defaultBranch}`, '--'],
    { timeoutMs: HISTORY_MINE.gitMs, env: mirrorReadEnv() },
  );
  if (r.code !== 0) throw new Error(`git log failed: ${r.stderr.trim()}`);
  const out: Change[] = [];
  for (const chunk of r.stdout.split(RS)) {
    if (!chunk.trim()) continue;
    const [sha, parents, at, author, subject, body, stats] = chunk.split(US);
    const files = new Set<string>();
    let lines = 0;
    for (const l of (stats ?? '').split('\n')) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l.trim());
      if (!m) continue;
      files.add(m[3]);
      if (m[1] !== '-') lines += Number(m[1]);
      if (m[2] !== '-') lines += Number(m[2]);
    }
    const c: Change = { sha: (sha ?? '').trim(), parents: (parents ?? '').split(' ').filter(Boolean), at: at ?? '', author: author ?? '', subject: subject ?? '', body: (body ?? '').trim(), lines, files: [...files].sort() };
    if (SHA.test(c.sha) && c.parents.every((p) => SHA.test(p)) && Number.isFinite(Date.parse(c.at))) out.push(c);
  }
  return out;
}

const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isRevert(c: Change): boolean {
  return /^Revert "/.test(c.subject) || /This reverts commit [0-9a-f]{7,40}\b/.test(c.body);
}

/** Whether `c` is a change of his this net can learn from. */
function candidate(c: Change): boolean {
  if (c.parents.length === 0 || isRevert(c)) return false;
  if (JOB_TRAILER.test(c.body) || CITY_MERGE_SUBJECT.test(c.subject)) return false;
  return c.files.some(isSourceFile);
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

/**
 * Whether `c` is settled at `now` and how: 0 broken (reverted in
 * SURVIVE_DAYS, or a fix followed), 1 held SURVIVE_DAYS; null until its
 * SURVIVE_DAYS have passed, broken or not, so a young repo's recent changes
 * never come in as its breakages alone.
 */
async function labelOf(c: Change, after: Change[], now: number): Promise<0 | 1 | null> {
  const t0 = Date.parse(c.at);
  if (now < t0 + SURVIVE_DAYS * DAY_MS) return null;
  const until = t0 + SURVIVE_DAYS * DAY_MS;
  const byBody = new RegExp(`This reverts commit ${c.sha}\\b`);
  const bySubject = new RegExp(`^Revert "${quote(c.subject)}(?: \\(#\\d+\\))?"(?: \\(#\\d+\\))?$`);
  const reverted = after.some((a) => {
    const t = Date.parse(a.at);
    return t >= t0 && t <= until && (byBody.test(a.body) || (c.subject !== '' && bySubject.test(a.subject)));
  });
  if (reverted) return 0;
  const files = new Map(after.map((a) => [a.sha, a.files]));
  const fix = await followupOf(after, async (sha) => files.get(sha) ?? [], c.sha, c.files, c.at, now);
  return fix ? 0 : 1;
}

function storedShas(fullName: string): Set<string> {
  const rows = openDb().prepare('SELECT sha FROM history_rows WHERE repo = ?').all(fullName) as Array<{ sha: string }>;
  return new Set(rows.map((r) => r.sha));
}

/**
 * Mines every connected repo's history for settled changes not yet stored,
 * newest first: at most `perCall` new ones this pass and `perRepo` stored per
 * repo. Reads each mirror as it is, never fetching; a repo with no mirror is
 * skipped and one whose log cannot be read is named in `failed`. Never
 * throws for one repo.
 */
export async function mineHistory(now: number, o: { perCall?: number; perRepo?: number } = {}): Promise<MineResult> {
  const perCall = o.perCall ?? HISTORY_MINE.perCall;
  const perRepo = o.perRepo ?? HISTORY_MINE.perRepo;
  const out: MineResult = { mined: 0, repos: {}, skipped: {}, failed: {} };
  const put = openDb().prepare('INSERT OR REPLACE INTO history_rows (repo, sha, at, json) VALUES (?, ?, ?, ?)');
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
    let line: Change[];
    try {
      line = await readLine(repo);
    } catch (err) {
      out.failed[repo.fullName] = err instanceof Error ? err.message : String(err);
      continue;
    }
    const have = storedShas(repo.fullName);
    let kept = 0;
    let mined = 0;
    for (let i = 0; i < line.length && kept < perRepo && out.mined < perCall; i++) {
      const c = line[i];
      if (!candidate(c)) continue;
      if (have.has(c.sha)) {
        kept++;
        continue;
      }
      if (Date.parse(c.at) > now) continue;
      const y = await labelOf(c, line.slice(0, i), now);
      if (y === null) continue;
      const stored: Stored = { at: new Date(Date.parse(c.at)).toISOString(), y, raw: historyRaw(c) };
      put.run(repo.fullName, c.sha, stored.at, JSON.stringify(stored));
      kept++;
      mined++;
      out.mined++;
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
