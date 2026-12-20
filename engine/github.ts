import type { Repo } from '../shared/types.js';
import { getRunner, realRunner } from './exec.js';
import { home, onRealDataHome } from './home.js';
import { mirrorDir, syncMirror, type Commit } from './mirror.js';

const TIMEOUT_MS = 120_000;

export type GhErrorKind = 'missing' | 'auth' | 'notfound' | 'network' | 'other';

/** What gh, git and Go's net package print when GitHub cannot be reached at all. */
const NETWORK_FAILURE =
  /no route to host|network is unreachable|no such host|could not resolve host|temporary failure in name resolution|dial tcp.*lookup|error connecting to|timed? ?out|i\/o timeout|connection refused|connection reset|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|handshake|deadline exceeded|HTTP 50[0234]\b|bad gateway|gateway time-?out|service unavailable/i;

/** A gh CLI failure, classified so callers can show a readable, specific error. */
export class GhError extends Error {
  kind: GhErrorKind;

  constructor(kind: GhErrorKind, message: string) {
    super(message);
    this.name = 'GhError';
    this.kind = kind;
  }
}

export interface PR {
  number: number;
  title: string;
  mergedAt: string;
  mergeSha: string | null;
  url: string;
  /** The PR's head branch; the city's own PRs come from `palimpsest/<jobId>`. */
  headRefName: string;
}

interface RepoRow {
  nameWithOwner: string;
  isPrivate: boolean;
  description: string | null;
  primaryLanguage: { name: string } | null;
  defaultBranchRef: { name: string } | null;
}

interface PrListRow {
  number: number;
  title: string;
  mergedAt: string;
  mergeCommit: { oid: string } | null;
  url: string;
  headRefName: string;
}

/** Classifies a thrown spawn error (e.g. the runner rejecting because the binary itself is missing) into a GhError. */
export function classifySpawnError(err: unknown): GhError {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'ENOENT') {
    return new GhError(
      'missing',
      'GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then run `gh auth login`.',
    );
  }
  return new GhError('other', err instanceof Error ? err.message : String(err));
}

/**
 * Classifies a failed (non-zero exit) command result into a GhError: 'notfound'
 * when the repo doesn't resolve or isn't readable, 'auth' when `gh auth status`
 * also fails, 'other' otherwise. Shared by every gh call here and by mirror.ts's
 * git/gh calls, so a logged-out session or an unreadable private repo always
 * surfaces the same kind and a readable message, whichever command hit it.
 */
export async function classifyGhFailure(
  result: { stdout: string; stderr: string; code: number },
  commandLabel: string,
): Promise<GhError> {
  if (/Could not resolve to a Repository/.test(result.stderr) || /Repository not found/i.test(result.stderr)) {
    return new GhError('notfound', `Repository not found: ${result.stderr.trim()}`);
  }

  const runner = getRunner();
  const auth = await runner('gh', ['auth', 'status'], { timeoutMs: TIMEOUT_MS }).catch(
    () => ({ stdout: '', stderr: '', code: 1 }),
  );
  if (auth.code !== 0) {
    if (NETWORK_FAILURE.test(`${auth.stderr}\n${auth.stdout}\n${result.stderr}`)) {
      return new GhError('network', 'Cannot reach GitHub: the network appears to be down. Check your connection, then try again.');
    }
    // gh auth status calls any failure but a timeout an invalid token, so a GitHub 5xx read as "Not logged in" 257 times
    // while he was logged in (Dec 20). A login still stored (gh auth token reads it without the network; the token is
    // never kept or shown) means GitHub could not be reached to check it.
    const stored = await runner('gh', ['auth', 'token'], { timeoutMs: TIMEOUT_MS }).catch(() => ({ stdout: '', stderr: '', code: 1 }));
    if (stored.code === 0 && stored.stdout.trim() !== '') {
      return new GhError('network', 'Cannot reach GitHub to check the login: GitHub may be down or slow. The login is still stored; try again later.');
    }
    return new GhError('auth', 'Not logged in to the GitHub CLI. Run `gh auth login`, then try again.');
  }

  return new GhError('other', result.stderr.trim() || `${commandLabel} exited with code ${result.code}`);
}

/**
 * Runs a gh subcommand and returns its result, or throws a classified GhError
 * (see classifySpawnError / classifyGhFailure).
 */
async function runGh(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  const runner = getRunner();
  let result: { stdout: string; stderr: string; code: number };
  try {
    result = await runner('gh', args, { timeoutMs: TIMEOUT_MS });
  } catch (err) {
    throw classifySpawnError(err);
  }

  if (result.code === 0) {
    return result;
  }

  throw await classifyGhFailure(result, `gh ${args.join(' ')}`);
}

/** owner/name, each part letters, digits, `_`, `.` or `-` and not starting with `-` (so it can never read as a flag). */
const FULL_NAME = /^[\w.][\w.-]*\/[\w.][\w.-]*$/;

/** Throws before any gh call when a repo name could be anything but owner/name. */
function checkName(fullName: string): void {
  if (typeof fullName !== 'string' || !FULL_NAME.test(fullName)) {
    throw new GhError('other', `Bad repo name ${JSON.stringify(fullName)}: expected owner/name`);
  }
}

function checkIssue(number: number): void {
  if (!Number.isInteger(number) || number <= 0) throw new GhError('other', `Bad issue number ${number}`);
}

/** Repos the authenticated gh user can see, mapped to the subset of Repo fields gh gives us. */
export async function availableRepos(): Promise<
  Pick<Repo, 'fullName' | 'private' | 'description' | 'language' | 'defaultBranch'>[]
> {
  const result = await runGh([
    'repo',
    'list',
    '--limit',
    '500',
    '--json',
    'nameWithOwner,isPrivate,description,primaryLanguage,defaultBranchRef',
  ]);
  const rows = JSON.parse(result.stdout) as RepoRow[];
  return rows.map(mapRepoRow);
}

/** Maps a single gh repo row (from `repo list` or `repo view`) to our Repo subset. */
function mapRepoRow(row: RepoRow): Pick<Repo, 'fullName' | 'private' | 'description' | 'language' | 'defaultBranch'> {
  return {
    fullName: row.nameWithOwner,
    private: row.isPrivate,
    description: row.description ?? null,
    language: row.primaryLanguage?.name ?? null,
    defaultBranch: row.defaultBranchRef?.name ?? 'main',
  };
}

/** A single repo's current metadata, same mapping and error classification as availableRepos. */
export async function repoMeta(
  fullName: string,
): Promise<Pick<Repo, 'fullName' | 'private' | 'description' | 'language' | 'defaultBranch'>> {
  checkName(fullName);
  const result = await runGh([
    'repo',
    'view',
    fullName,
    '--json',
    'nameWithOwner,isPrivate,description,primaryLanguage,defaultBranchRef',
  ]);
  const row = JSON.parse(result.stdout) as RepoRow;
  return mapRepoRow(row);
}

/**
 * Merged PRs for a repo, in the order gh returns them (newest first).
 * additions/deletions are deliberately not requested: GitHub computes them
 * per PR, and with a few hundred merged PRs the GraphQL query fails every
 * time with a 502. A PR floor is sized from its merge commit's diff instead.
 */
export async function mergedPRs(fullName: string): Promise<PR[]> {
  checkName(fullName);
  const result = await runGh([
    'pr',
    'list',
    '-R',
    fullName,
    '--state',
    'merged',
    '--limit',
    '2000',
    '--json',
    'number,title,mergedAt,mergeCommit,url,headRefName',
  ]);
  const rows = JSON.parse(result.stdout) as PrListRow[];
  return rows.map((row) => ({
    number: row.number,
    title: row.title,
    mergedAt: row.mergedAt,
    mergeSha: row.mergeCommit?.oid ?? null,
    url: row.url,
    headRefName: row.headRefName ?? '',
  }));
}

/** An open issue as the market reads it: labels and author flattened to names. */
export interface Issue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  url: string;
  author: string;
  updatedAt: string;
}

interface IssueRow {
  number: number;
  title: string;
  body: string | null;
  labels: Array<{ name: string }> | null;
  url: string;
  author: { login: string } | null;
  updatedAt: string;
}

/**
 * Open issues carrying one label. gh ANDs repeated `--label` flags, so the
 * market asks once per tier label and merges the lists itself (ruling 3).
 */
export async function openIssues(fullName: string, label: string): Promise<Issue[]> {
  checkName(fullName);
  const result = await runGh([
    'issue',
    'list',
    '-R',
    fullName,
    '--label',
    label,
    '--state',
    'open',
    '--limit',
    '200',
    '--json',
    'number,title,body,labels,url,author,updatedAt',
  ]);
  const rows = JSON.parse(result.stdout) as IssueRow[];
  return rows.map((row) => ({
    number: row.number,
    title: row.title,
    body: row.body ?? '',
    labels: (row.labels ?? []).map((l) => l.name),
    url: row.url,
    author: row.author?.login ?? '',
    updatedAt: row.updatedAt,
  }));
}

/** Whether one issue is open or closed. */
export async function issueState(fullName: string, number: number): Promise<'OPEN' | 'CLOSED'> {
  checkName(fullName);
  checkIssue(number);
  const result = await runGh(['issue', 'view', String(number), '-R', fullName, '--json', 'state']);
  const { state } = JSON.parse(result.stdout) as { state: string };
  return state === 'CLOSED' ? 'CLOSED' : 'OPEN';
}

/** Adds a label to an issue. */
export async function addLabel(fullName: string, number: number, label: string): Promise<void> {
  checkName(fullName);
  checkIssue(number);
  await runGh(['issue', 'edit', String(number), '-R', fullName, '--add-label', label]);
}

/** Removes a label from an issue. */
export async function removeLabel(fullName: string, number: number, label: string): Promise<void> {
  checkName(fullName);
  checkIssue(number);
  await runGh(['issue', 'edit', String(number), '-R', fullName, '--remove-label', label]);
}

/** Posts a comment on an issue. */
export async function commentIssue(fullName: string, number: number, body: string): Promise<void> {
  checkName(fullName);
  checkIssue(number);
  await runGh(['issue', 'comment', String(number), '-R', fullName, '--body', body]);
}

/** Colours and descriptions for the labels the city itself creates. */
const CITY_LABELS: Record<string, { color: string; description: string }> = {
  'palimpsest:done': { color: '2f6f4f', description: 'Palimpsest merged work for this issue' },
  'palimpsest:failed': { color: '8a3b2e', description: 'Palimpsest tried this issue and left it to you' },
};

/**
 * Creates a label on the repo only when it is missing, so `addLabel` cannot
 * fail on a repo that never had it. A create that loses a race to another
 * create ("already exists") counts as present.
 */
export async function ensureLabel(fullName: string, name: string): Promise<void> {
  checkName(fullName);
  const result = await runGh(['label', 'list', '-R', fullName, '--limit', '1000', '--json', 'name']);
  const names = (JSON.parse(result.stdout || '[]') as Array<{ name: string }>).map((l) => l.name.toLowerCase());
  if (names.includes(name.toLowerCase())) return;
  const meta = CITY_LABELS[name] ?? { color: 'cccccc', description: 'Palimpsest' };
  try {
    await runGh(['label', 'create', name, '-R', fullName, '--color', meta.color, '--description', meta.description]);
  } catch (err) {
    if (!/already exists/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

// ---------------------------------------------------------------- shipping (Task 16)

/** A branch the city pushes and opens PRs from: always `palimpsest/<jobId>`. */
const CITY_HEAD = /^palimpsest\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** A base branch name: never a flag, never `..`, never a refspec. */
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

function checkBranch(name: string, re: RegExp): void {
  if (typeof name !== 'string' || !re.test(name) || name.includes('..') || name.endsWith('/') || name.endsWith('.lock')) {
    throw new GhError('other', `Bad branch name ${JSON.stringify(name)}`);
  }
}

/** The title exactly as the city sends it to `gh pr create` (the revert watch matches against it). */
export function prTitle(title: string): string {
  let cut = title.replace(/\s+/g, ' ').trim().slice(0, 240);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut || 'Palimpsest change';
}

/**
 * Real GitHub writes happen only from the real data home (the Task 5 guard):
 * with the real runner and a temp or sample home, a write is refused before
 * any gh call.
 */
export function githubWriteRefused(): string | null {
  if (getRunner() !== realRunner || onRealDataHome()) return null;
  return `GitHub writes are refused: ${home()} is not the real data home`;
}

/**
 * Opens a pull request from the city's branch `head` into `base` and
 * returns its number and URL. Title and body travel as `--flag=value`, so
 * no text can read as a flag.
 */
export async function createPR(
  fullName: string,
  pr: { head: string; base: string; title: string; body: string },
): Promise<{ number: number; url: string }> {
  checkName(fullName);
  checkBranch(pr.head, CITY_HEAD);
  checkBranch(pr.base, BRANCH);
  const refused = githubWriteRefused();
  if (refused) throw new GhError('other', refused);
  const title = prTitle(pr.title);
  const result = await runGh([
    'pr',
    'create',
    '-R',
    fullName,
    `--head=${pr.head}`,
    `--base=${pr.base}`,
    `--title=${title}`,
    `--body=${pr.body}`,
  ]);
  const url = result.stdout
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(l));
  if (!url) throw new GhError('other', `gh pr create printed no pull request URL: ${result.stdout.trim().slice(0, 200)}`);
  const [owner, name] = fullName.toLowerCase().split('/');
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url)!;
  if (m[1].toLowerCase() !== owner || m[2].toLowerCase() !== name) throw new GhError('other', `gh pr create answered for another repo: ${url}`);
  return { number: Number(m[3]), url };
}

/**
 * What GitHub says when a repo allows no merge commits (squash or rebase
 * only): the API's `Merge commits are not allowed on this repository`
 * (printed by gh as a GraphQL error), or gh's own check of the repo's merge
 * settings (`merge method ... is not allowed|enabled|available`, `not a
 * valid|supported merge method`). Nothing broader: any other refusal is an
 * ordinary failed act, never a suspension.
 */
const MERGE_METHOD_REFUSED = /Merge commits are not allowed on this repository|merge method\b[^\n]{0,40}\bnot (?:allowed|enabled|available)|not an? (?:valid|supported|allowed) merge method/i;

/** `gh pr merge --merge` refused because the repo allows only squash or rebase merges: the pair is suspended with this message (ruling 18). */
export class MergeMethodError extends GhError {
  constructor(fullName: string, detail: string) {
    super('other', `${fullName} allows only squash or rebase merges, not the merge commit the city makes: ${detail}`);
    this.name = 'MergeMethodError';
  }
}

/**
 * Merges a pull request the city opened, under a grant (Phase 4 Task 17):
 * exactly `gh pr merge <n> --repo <full> --merge --match-head-commit <sha>`,
 * so GitHub merges only the head `mayAct` just checked, and only with a
 * merge commit. Refused before any gh call outside the real data home
 * (`githubWriteRefused`), on a bad name, number or sha. A repo that allows
 * no merge commits throws `MergeMethodError`; any other failure a classified
 * `GhError`.
 */
export async function mergePR(fullName: string, number: number, headSha: string): Promise<void> {
  checkName(fullName);
  checkIssue(number);
  if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha)) throw new GhError('other', `Bad head sha ${JSON.stringify(headSha)}: expected 40 hex characters`);
  const refused = githubWriteRefused();
  if (refused) throw new GhError('other', refused);
  const args = ['pr', 'merge', String(number), '--repo', fullName, '--merge', '--match-head-commit', headSha];
  let result: { stdout: string; stderr: string; code: number };
  try {
    result = await getRunner()('gh', args, { timeoutMs: TIMEOUT_MS });
  } catch (err) {
    throw classifySpawnError(err);
  }
  if (result.code === 0) return;
  const detail = `${result.stderr}\n${result.stdout}`.trim();
  if (MERGE_METHOD_REFUSED.test(detail)) throw new MergeMethodError(fullName, detail.split('\n')[0].trim());
  throw await classifyGhFailure(result, `gh pr merge ${number}`);
}

/** GitHub refusing a merge style the repo does not allow (a squash, a merge commit or a rebase). */
const STYLE_REFUSED = /(?:Squash merges|Merge commits|Rebase merges) are not allowed on this repository|merge method\b[^\n]{0,40}\bnot (?:allowed|enabled|available)|not an? (?:valid|supported|allowed) merge method/i;

export type MergeStyle = 'squash' | 'merge';

/** GitHub still working out whether a fresh PR can merge. */
const MERGE_NOT_READY = /still being processed|mergeable state is unknown/i;
const MERGE_RETRY_MS = 5_000;

/**
 * Merges the city's own PR when push mode found its default branch takes
 * changes only through a pull request: `gh pr merge <n> --repo <full>
 * --squash --match-head-commit <sha>` with the city's own subject and body
 * (so the squash commit keeps the job's trailer), then `--merge` when the
 * repo allows no squash. Answers how it merged, or why GitHub would not
 * merge it (required reviews, required checks, anything else): never
 * throws for a refusal, so the PR can wait for him instead.
 */
export async function mergeCityPR(
  fullName: string,
  number: number,
  headSha: string,
  msg: { subject: string; body: string },
): Promise<{ merged: true; style: MergeStyle } | { merged: false; detail: string }> {
  checkName(fullName);
  checkIssue(number);
  if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha)) throw new GhError('other', `Bad head sha ${JSON.stringify(headSha)}: expected 40 hex characters`);
  const refused = githubWriteRefused();
  if (refused) return { merged: false, detail: refused };
  let detail = '';
  let waited = false;
  const attempt = async (style: MergeStyle): Promise<boolean> => {
    const args = ['pr', 'merge', String(number), '--repo', fullName, `--${style}`, '--match-head-commit', headSha, `--subject=${msg.subject}`, `--body=${msg.body}`];
    let result: { stdout: string; stderr: string; code: number };
    try {
      result = await getRunner()('gh', args, { timeoutMs: TIMEOUT_MS });
    } catch (err) {
      detail = classifySpawnError(err).message;
      return false;
    }
    if (result.code === 0) return true;
    detail = `${result.stderr}\n${result.stdout}`.trim().split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' ').slice(0, 300);
    return false;
  };
  for (const style of ['squash', 'merge'] as const) {
    if (await attempt(style)) return { merged: true, style };
    // A PR opened a moment ago may not have its mergeability worked out yet: the same style once more, a few seconds on.
    if (!waited && MERGE_NOT_READY.test(detail)) {
      waited = true;
      await new Promise((ok) => setTimeout(ok, MERGE_RETRY_MS));
      if (await attempt(style)) return { merged: true, style };
    }
    if (!STYLE_REFUSED.test(detail)) break;
  }
  return { merged: false, detail: detail || 'gh gave no reason' };
}

/** What a commit's checks say, read from GitHub (headChecks). */
export interface HeadChecks {
  /** `red`: one failed; `pending`: none failed and one still runs; `green`: all done and none failed; `none`: there are none. */
  state: 'red' | 'pending' | 'green' | 'none';
  /** The names of the check runs and status contexts that failed. */
  failing: string[];
  /** The names of those still running. */
  pending: string[];
}

/** A check run's conclusion that is not a pass: the city never merges past one (a cancelled or timed out run included). */
const RUN_FAILED = new Set(['failure', 'action_required', 'timed_out', 'cancelled', 'startup_failure', 'stale']);
/** A commit status that failed. */
const STATUS_FAILED = new Set(['failure', 'error']);

/**
 * The check runs and commit statuses on `sha` (a PR head, or the city's
 * pushed branch), read with `gh api` and never written. A run whose
 * conclusion is failure, action_required, timed out, cancelled, a failed
 * start or stale, or a status that is failure or error, is red; a run not
 * completed or a pending status is pending. Throws a GhError when GitHub
 * cannot be read: a caller that cannot read the checks never merges.
 */
/** The latest commit of `branch` on GitHub, read with `gh api`. Throws a GhError when it cannot be read. */
export async function branchTip(fullName: string, branch: string): Promise<string> {
  checkName(fullName);
  checkBranch(branch, BRANCH);
  const r = await runGh(['api', `repos/${fullName}/commits/${branch}`, '--jq', '.sha']);
  const sha = r.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new GhError('other', `GitHub named no commit for ${branch}`);
  return sha;
}

export async function headChecks(fullName: string, sha: string): Promise<HeadChecks> {
  checkName(fullName);
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new GhError('other', `Bad sha ${JSON.stringify(sha)}: expected 40 hex characters`);
  const runs = await runGh(['api', `repos/${fullName}/commits/${sha}/check-runs?per_page=100`, '--paginate', '--jq', '.check_runs[] | [.name, .status, (.conclusion // "")] | @tsv']);
  const statuses = await runGh(['api', `repos/${fullName}/commits/${sha}/status`, '--jq', '.statuses[] | [.context, .state] | @tsv']);
  const failing: string[] = [];
  const pending: string[] = [];
  let seen = 0;
  const rows = (text: string) => text.split('\n').filter((l) => l.trim()).map((l) => l.split('\t').map((c) => c.trim()));
  for (const [name = '', status = '', conclusion = ''] of rows(runs.stdout)) {
    seen++;
    const label = name.slice(0, 100) || 'a check run';
    if (status !== 'completed') pending.push(label);
    else if (RUN_FAILED.has(conclusion)) failing.push(label);
  }
  for (const [context = '', state = ''] of rows(statuses.stdout)) {
    seen++;
    const label = context.slice(0, 100) || 'a status';
    if (STATUS_FAILED.has(state)) failing.push(label);
    else if (state !== 'success') pending.push(label);
  }
  const state = failing.length ? 'red' : pending.length ? 'pending' : seen ? 'green' : 'none';
  return { state, failing, pending };
}

/** A check run on a commit that failed, with the id its annotations are read by (main-ci.ts). */
export interface FailedRun {
  id: number;
  name: string;
  conclusion: string;
}

/**
 * The check runs on `sha` that failed (headChecks' rule: a completed run
 * whose conclusion is in RUN_FAILED), each with its id. A separate read from
 * headChecks, so the merge gate's contract stays as it is. Throws a GhError
 * when GitHub cannot be read.
 */
export async function failedRuns(fullName: string, sha: string): Promise<FailedRun[]> {
  checkName(fullName);
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new GhError('other', `Bad sha ${JSON.stringify(sha)}: expected 40 hex characters`);
  const runs = await runGh(['api', `repos/${fullName}/commits/${sha}/check-runs?per_page=100`, '--paginate', '--jq', '.check_runs[] | [.id, .name, .status, (.conclusion // "")] | @tsv']);
  const out: FailedRun[] = [];
  for (const line of runs.stdout.split('\n')) {
    if (!line.trim()) continue;
    const [id = '', name = '', status = '', conclusion = ''] = line.split('\t').map((c) => c.trim());
    if (!/^\d{1,15}$/.test(id) || status !== 'completed' || !RUN_FAILED.has(conclusion)) continue;
    out.push({ id: Number(id), name: name.slice(0, 100) || 'a check run', conclusion });
  }
  return out;
}

/** One annotation GitHub wrote on a check run: its level (notice, warning, failure) and message. */
export interface CheckAnnotation {
  level: string;
  message: string;
}

/**
 * The annotations on check run `runId`, read with `gh api` and never
 * written. GitHub says why a run never started here (Dec 6: "The
 * configuration 'macos-14-arm64-us-default' is not supported" on loom).
 * Throws a GhError when GitHub cannot be read.
 */
export async function checkAnnotations(fullName: string, runId: number): Promise<CheckAnnotation[]> {
  checkName(fullName);
  if (!Number.isSafeInteger(runId) || runId <= 0) throw new GhError('other', `Bad check run id ${JSON.stringify(runId)}`);
  const r = await runGh(['api', `repos/${fullName}/check-runs/${runId}/annotations?per_page=50`]);
  let rows: unknown;
  try {
    rows = JSON.parse(r.stdout || '[]');
  } catch {
    throw new GhError('other', `GitHub sent annotations that are not JSON for check run ${runId}`);
  }
  if (!Array.isArray(rows)) return [];
  return rows
    .map((a) => a as { annotation_level?: unknown; message?: unknown })
    .filter((a) => typeof a.message === 'string')
    .map((a) => ({ level: typeof a.annotation_level === 'string' ? a.annotation_level : '', message: (a.message as string).slice(0, 2000) }));
}

export interface PRState {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  mergedAt: string | null;
  mergeCommit: string | null;
  closedAt: string | null;
  /** The PR head's sha when it merged: the city pays only when it is the sha it pushed. */
  headRefOid: string | null;
  baseRefName: string | null;
  /**
   * Whether GitHub can merge the PR into its base as it stands: CONFLICTING when another merge changed the same
   * lines (a lockfile both rewrote), UNKNOWN while GitHub has not worked it out yet (it does once asked).
   */
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
}

/** A pull request's fate: open, merged (with its merge commit) or closed without a merge. */
export async function prState(fullName: string, number: number): Promise<PRState> {
  checkName(fullName);
  checkIssue(number);
  const result = await runGh(['pr', 'view', String(number), '-R', fullName, '--json', 'state,mergedAt,mergeCommit,closedAt,headRefOid,baseRefName,mergeable']);
  const row = JSON.parse(result.stdout) as {
    state?: string;
    mergedAt?: string | null;
    mergeCommit?: { oid?: string } | null;
    closedAt?: string | null;
    headRefOid?: string | null;
    baseRefName?: string | null;
    mergeable?: string | null;
  };
  const state = row.state === 'MERGED' ? 'MERGED' : row.state === 'CLOSED' ? 'CLOSED' : 'OPEN';
  const oid = row.mergeCommit?.oid ?? null;
  return {
    state,
    mergedAt: row.mergedAt || null,
    mergeCommit: oid && /^[0-9a-f]{40}$/.test(oid) ? oid : null,
    closedAt: row.closedAt || null,
    headRefOid: typeof row.headRefOid === 'string' && /^[0-9a-f]{40}$/.test(row.headRefOid) ? row.headRefOid : null,
    baseRefName: typeof row.baseRefName === 'string' ? row.baseRefName : null,
    mergeable: row.mergeable === 'CONFLICTING' ? 'CONFLICTING' : row.mergeable === 'MERGEABLE' ? 'MERGEABLE' : 'UNKNOWN',
  };
}

/** The head branch prefix of the fix PRs his maintenance sessions open outside the market. */
export const FIX_HEAD_PREFIX = 'fix/palimpsest-';

/** A fix PR a maintenance session opened (head `fix/palimpsest-*`): read only, never acted on by the city. */
export interface FixPR {
  number: number;
  /** Untrusted: whoever opened the PR wrote it. */
  title: string;
  url: string;
  headRefName: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
}

/**
 * The repo's fix PRs from maintenance sessions, newest first: one `gh pr list`
 * over every state, so the same call that finds an open one also sees it
 * merged or closed. GitHub's `head:` search matches the prefix; the head is
 * checked here again, so nothing else slips in.
 */
export async function fixPRs(fullName: string): Promise<FixPR[]> {
  checkName(fullName);
  const result = await runGh([
    'pr',
    'list',
    '-R',
    fullName,
    '--state',
    'all',
    '--search',
    `head:${FIX_HEAD_PREFIX}`,
    '--limit',
    '50',
    '--json',
    'number,title,url,headRefName,state,createdAt,mergedAt,closedAt',
  ]);
  const rows = JSON.parse(result.stdout || '[]') as Array<Partial<Record<keyof FixPR, unknown>>>;
  // Every time as the ledger writes one (2026-12-01T14:49:00.000Z), so the Brief compares and sorts them as text.
  const time = (v: unknown): string | null => (typeof v === 'string' && v && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
  const out: FixPR[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (typeof r.headRefName !== 'string' || !r.headRefName.startsWith(FIX_HEAD_PREFIX)) continue;
    if (typeof r.number !== 'number' || !Number.isInteger(r.number) || r.number <= 0) continue;
    const createdAt = time(r.createdAt);
    if (!createdAt) continue;
    const mergedAt = time(r.mergedAt);
    out.push({
      number: r.number,
      title: typeof r.title === 'string' ? r.title : '',
      url: typeof r.url === 'string' ? r.url : '',
      headRefName: r.headRefName,
      state: r.state === 'MERGED' || mergedAt ? 'MERGED' : r.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
      createdAt,
      mergedAt,
      closedAt: time(r.closedAt),
    });
  }
  return out;
}

/** An open pull request Dependabot opened. Its title and body are untrusted: whoever wrote the package's release notes wrote part of them. */
export interface DependabotPR {
  number: number;
  title: string;
  url: string;
  body: string;
  headRefName: string;
  createdAt: string;
}

/** The most open Dependabot PRs one read takes (gh pages past GitHub's 100 a page). */
export const DEPENDABOT_LIST_MAX = 1000;

/** Dependabot's branches start with this. */
export const DEPENDABOT_HEAD_PREFIX = 'dependabot/';

/** The logins gh reports for Dependabot (`app/dependabot` from `gh pr list`, `dependabot[bot]` from the REST API). */
const DEPENDABOT_LOGINS = new Set(['app/dependabot', 'dependabot[bot]', 'dependabot']);

/**
 * The repo's open Dependabot PRs (author dependabot[bot]), oldest first: one
 * `gh pr list`, read only. The author and the `dependabot/` head are checked
 * here again, so a PR anyone else opened never slips in.
 */
export async function dependabotPRs(fullName: string): Promise<DependabotPR[]> {
  checkName(fullName);
  const result = await runGh([
    'pr',
    'list',
    '-R',
    fullName,
    '--state',
    'open',
    '--author',
    'app/dependabot',
    // gh pages through GitHub's 100-a-page answers itself up to this limit, so a long pile is read whole.
    '--limit',
    String(DEPENDABOT_LIST_MAX),
    '--json',
    'number,title,url,body,headRefName,createdAt,author',
  ]);
  const rows = JSON.parse(result.stdout || '[]') as Array<Record<string, unknown>>;
  const out: DependabotPR[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const login = (r.author as { login?: unknown } | undefined)?.login;
    if (typeof login !== 'string' || !DEPENDABOT_LOGINS.has(login)) continue;
    if (typeof r.headRefName !== 'string' || !r.headRefName.startsWith(DEPENDABOT_HEAD_PREFIX)) continue;
    if (typeof r.number !== 'number' || !Number.isInteger(r.number) || r.number <= 0) continue;
    const created = typeof r.createdAt === 'string' ? Date.parse(r.createdAt) : NaN;
    if (!Number.isFinite(created)) continue;
    out.push({
      number: r.number,
      title: typeof r.title === 'string' ? r.title : '',
      url: typeof r.url === 'string' ? r.url : '',
      body: typeof r.body === 'string' ? r.body : '',
      headRefName: r.headRefName,
      createdAt: new Date(created).toISOString(),
    });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
}

/** The numbers of open pull requests whose head is the city's branch `head`. */
export async function openPRsFrom(fullName: string, head: string): Promise<number[]> {
  checkName(fullName);
  checkBranch(head, CITY_HEAD);
  const result = await runGh(['pr', 'list', '-R', fullName, `--head=${head}`, '--state', 'open', '--json', 'number']);
  return (JSON.parse(result.stdout || '[]') as Array<{ number: number }>).map((p) => p.number);
}

/**
 * A pull request's commits, oldest first, with the GitHub logins of each
 * one's author and committer as the REST API links them (empty when GitHub
 * links no account). The author is linked by email alone, so only the
 * committer says who actually made the commit.
 */
export async function prCommits(fullName: string, number: number): Promise<Array<{ sha: string; author: string; committer: string }>> {
  checkName(fullName);
  checkIssue(number);
  const result = await runGh(['api', `repos/${fullName}/pulls/${number}/commits?per_page=100`, '--paginate', '--jq', '.[] | [.sha, (.author.login // ""), (.committer.login // "")] | @tsv']);
  return result.stdout
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const [sha = '', author = '', committer = ''] = line.split('\t');
      return { sha: /^[0-9a-f]{40}$/.test(sha) ? sha : '', author: author.trim(), committer: committer.trim() };
    });
}

/** The GitHub login gh is signed in as (his own account). Throws when gh cannot say. */
export async function viewerLogin(): Promise<string> {
  const result = await runGh(['api', 'user', '--jq', '.login']);
  const login = result.stdout.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login)) throw new GhError('other', 'gh did not name the signed-in GitHub user');
  return login;
}

/**
 * Commits on `branch` after `since`, newest first, every parent line, read
 * through the mirror (after `syncMirror` unless `sync` is false). `since` is
 * a commit sha (`<sha>..<branch>`, by ancestry: committer dates are never
 * trusted) or, failing that, an ISO time. Each commit's `parents` are given.
 */
export async function recentCommits(fullName: string, branch: string, since: string, o: { sync?: boolean; limit?: number } = {}): Promise<Array<Commit & { parents: string[] }>> {
  checkName(fullName);
  checkBranch(branch, BRANCH);
  const dir = o.sync === false ? mirrorDir(fullName) : await syncMirror(fullName);
  const RS = '\x1e';
  const US = '\x1f';
  const range: string[] = [];
  if (/^[0-9a-f]{40}$/.test(since)) range.push(`${since}..refs/heads/${branch}`);
  else {
    const at = Date.parse(since);
    if (Number.isFinite(at)) range.push(`--since=${new Date(at).toISOString()}`);
    range.push(`refs/heads/${branch}`);
  }
  const r = await getRunner()(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', dir, 'log', ...(o.limit ? [`-n${o.limit}`] : []), `--format=${RS}%H${US}%P${US}%aI${US}%an${US}%s${US}%b${US}`, ...range, '--'],
    { timeoutMs: TIMEOUT_MS },
  );
  if (r.code !== 0) throw new Error(`git log failed for ${branch} in ${dir}: ${r.stderr.trim()}`);
  return r.stdout
    .split(RS)
    .filter((c) => c.trim().length > 0)
    .map((chunk) => {
      const [sha, parents, at2, author, subject, body] = chunk.split(US);
      return { sha: (sha ?? '').trim(), parents: (parents ?? '').split(' ').filter(Boolean), at: at2 ?? '', author: author ?? '', subject: subject ?? '', body: (body ?? '').trim(), lines: 0 };
    });
}

// ---------------------------------------------------------------- deployments (Dec 1)

/** One GitHub deployment and its newest status, as Vercel's GitHub app writes them. */
export interface DeployStatus {
  deploymentId: number;
  sha: string;
  /** `Production` or `Preview` for Vercel (sometimes with the project's name after it). */
  environment: string;
  /** The newest status's state (`success`, `failure`, `error`, `pending`, `in_progress`, ...), or `pending` with none yet. */
  state: string;
  /** The newest status's description: for a Vercel failure, it names the `vercel inspect` command for the build log. */
  description: string;
  /** The deployment's page (the status's target or log URL), or null. */
  url: string | null;
  createdAt: string;
  creator: string | null;
}

/** A deployment as GitHub lists it, before its statuses are read. */
export interface Deployment {
  id: number;
  sha: string;
  environment: string;
  createdAt: string;
  creator: string | null;
}

interface DeploymentRow {
  id?: unknown;
  sha?: unknown;
  environment?: unknown;
  created_at?: unknown;
  creator?: { login?: unknown } | null;
}

interface DeploymentStatusRow {
  state?: unknown;
  description?: unknown;
  target_url?: unknown;
  log_url?: unknown;
  environment_url?: unknown;
}

const text = (x: unknown): string => (typeof x === 'string' ? x : '');
const SHA40 = /^[0-9a-f]{40}$/;

/** The statuses a deployment ends in. */
export const TERMINAL_STATES: ReadonlySet<string> = new Set(['success', 'failure', 'error']);

/** The logins Vercel's own GitHub app makes deployments as. A collaborator whose login merely holds "vercel" is not one. */
export const VERCEL_LOGINS: ReadonlySet<string> = new Set(['vercel[bot]', 'vercel']);

/** A deployment Vercel's own GitHub app made: its creator's login is exactly one of VERCEL_LOGINS. */
export function isVercelDeployment(d: { creator?: string | null }): boolean {
  return VERCEL_LOGINS.has((d.creator ?? '').toLowerCase());
}

/** A Production deployment, as Vercel names its environment (`Production`, or `Production, a dash, then the project`). */
export function isProduction(d: { environment: string }): boolean {
  return /^production\b/i.test(d.environment.trim());
}

/** A Production deployment that Vercel made: the only kind the deploy watch reads. */
export function isVercelProduction(d: { environment: string; creator?: string | null }): boolean {
  return isProduction(d) && isVercelDeployment(d);
}

/** Deployments GitHub lists for the repo (on `sha` when given), newest first. One gh call. */
export async function listDeployments(fullName: string, o: { sha?: string; perPage?: number } = {}): Promise<Deployment[]> {
  checkName(fullName);
  if (o.sha !== undefined && !SHA40.test(o.sha)) throw new GhError('other', `Bad commit sha ${JSON.stringify(o.sha)}`);
  const per = Math.min(100, Math.max(1, o.perPage ?? 20));
  const list = await runGh(['api', `repos/${fullName}/deployments?${o.sha ? `sha=${o.sha}&` : ''}per_page=${per}`]);
  return (JSON.parse(list.stdout || '[]') as DeploymentRow[])
    .filter((d) => typeof d.id === 'number')
    .map((d) => ({ id: d.id as number, sha: text(d.sha), environment: text(d.environment), createdAt: text(d.created_at), creator: text(d.creator?.login) || null }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
}

/** A deployment's newest status. One gh call. */
export async function deploymentStatus(fullName: string, d: Deployment): Promise<DeployStatus> {
  checkName(fullName);
  const st = await runGh(['api', `repos/${fullName}/deployments/${d.id}/statuses?per_page=1`]);
  const [newest] = JSON.parse(st.stdout || '[]') as DeploymentStatusRow[];
  return {
    deploymentId: d.id,
    sha: d.sha,
    environment: d.environment,
    state: newest ? text(newest.state) || 'pending' : 'pending',
    description: newest ? text(newest.description) : '',
    url: (newest && (text(newest.target_url) || text(newest.log_url) || text(newest.environment_url))) || null,
    createdAt: d.createdAt,
    creator: d.creator,
  };
}

/**
 * The newest Vercel Production deployment of commit `sha` with its newest
 * status, or null when there is none. The list is filtered before any status
 * is read, and only the newest one's status is read: two gh calls at most.
 */
export async function latestProduction(fullName: string, sha: string): Promise<DeployStatus | null> {
  const [d] = (await listDeployments(fullName, { sha })).filter(isVercelProduction);
  return d ? deploymentStatus(fullName, d) : null;
}

/**
 * The repo's newest Vercel Production deployment made before `before` (an
 * ISO time) of a commit other than `except`, with its status, or null. The
 * deploy before a merge, when its parent commit has none of its own.
 */
export async function productionBefore(fullName: string, before: string, except: string): Promise<DeployStatus | null> {
  const [d] = (await listDeployments(fullName, { perPage: 30 })).filter((x) => isVercelProduction(x) && x.sha !== except && x.createdAt < before);
  return d ? deploymentStatus(fullName, d) : null;
}

/** Whether GitHub lists any deployment Vercel made on the repo (its newest few). Throws a GhError when gh cannot say. */
export async function hasVercelDeployments(fullName: string): Promise<boolean> {
  return (await listDeployments(fullName, { perPage: 10 })).some(isVercelDeployment);
}
