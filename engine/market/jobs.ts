/**
 * Jobs: where work comes from and the only place a job's status changes.
 *
 * A job comes from an issue someone labelled with one of the repo's tier
 * labels, from his direct request (spec 7.1), or from the baseline harness
 * proposal (ruling 23), which waits for his click. Nothing the city writes
 * (its PRs, merges and comments, all signed with CITY_MARKER) ever posts a
 * job: an issue that has ever held a job is never posted again, and issues
 * marked done or failed are skipped (docs/SELF_RECURSION_GUARDRAILS.md).
 *
 * `transition()` checks every move against LEGAL_MOVES (Task 1), records
 * `job.changed` and emits it. On `merged` and on the final `failed` it writes
 * back to the issue through gh; those writes run after the move and never
 * undo it (settleJobEffects() waits for them).
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

import { AUDIT_TEXT_CAPS, denied, HARNESS_KEY, legalMove, MAX_ATTEMPTS, TIER_LABELS, TIER_VALUE, tierFromLabels } from '../../shared/market-rules.js';
import type { Job, JobSource, JobStatus, Repo, Tier } from '../../shared/types.js';
import { openDb } from '../db.js';
import { emit } from '../events.js';
import { getRunner, realRunner } from '../exec.js';
import { addLabel, commentIssue, ensureLabel, type Issue, issueState, openIssues } from '../github.js';
import { home, onRealDataHome } from '../home.js';
import { record } from '../ledger.js';
import { notePending } from '../school/hooks.js';

/** The city signs what it writes with this; an issue whose body carries it is never a job. */
export const CITY_MARKER = '[palimpsest]';
export const DONE_LABEL = 'palimpsest:done';
export const FAILED_LABEL = 'palimpsest:failed';
export const HARNESS_TITLE = 'Add a baseline test and build harness';

const HARNESS_BODY = [
  'This repo has no test command or no build command, so the city cannot check work on it and push mode stays off.',
  '',
  'Scope:',
  '- **',
  '',
  '- [ ] A test command that runs the repo\'s tests and exits non-zero on failure',
  '- [ ] A build command that builds the repo from a clean checkout',
  '- [ ] Both are documented in the README',
].join('\n');

/** Statuses a job never leaves. A `failed` job is final only once its attempts are spent. */
const TERMINAL: JobStatus[] = ['merged', 'closed', 'withdrawn'];
/** Statuses with a run that must be killed before the job is withdrawn. */
const LIVE: JobStatus[] = ['running', 'inspecting'];

// ------------------------------------------------------------------ storage

function save(j: Job): void {
  openDb()
    .prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, ?)')
    .run(j.id, j.repo, j.status, JSON.stringify(j), j.key ?? null);
}

export function job(id: string): Job | null {
  const row = openDb().prepare('SELECT json FROM jobs WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Job) : null;
}

export interface JobFilter {
  repo?: string;
  status?: JobStatus | JobStatus[];
  source?: JobSource;
}

/** Jobs in the order they were posted, optionally filtered. */
export function listJobs(filter: JobFilter = {}): Job[] {
  const rows = openDb().prepare('SELECT json FROM jobs').all() as Array<{ json: string }>;
  const statuses = filter.status === undefined ? null : Array.isArray(filter.status) ? filter.status : [filter.status];
  return rows
    .map((r) => JSON.parse(r.json) as Job)
    .filter((j) => (filter.repo === undefined || j.repo === filter.repo)
      && (statuses === null || statuses.includes(j.status))
      && (filter.source === undefined || j.source === filter.source))
    .sort((a, b) => a.postedAt.localeCompare(b.postedAt) || findingOrder(a, b) || a.id.localeCompare(b.id));
}

/**
 * Proposals one audit posted in the same instant, in that audit's finding
 * order (f2 before f10), so the board, the report and the ledger read them
 * the same way every time rather than by their random ids. 0 for any other pair.
 */
function findingOrder(a: Job, b: Job): number {
  const pa = a.proposal;
  const pb = b.proposal;
  if (!pa || !pb || pa.auditId !== pb.auditId) return 0;
  return pa.findingId.localeCompare(pb.findingId, 'en', { numeric: true });
}

function newId(): string {
  return `job-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

// ------------------------------------------------------------------ parsing

const HEADING = /^\s*(?:#{1,6}\s*)?([A-Za-z][A-Za-z ]*?)\s*:?\s*$/;
const SCOPE_HEADING = /^\s*(?:#{1,6}\s*scope\s*:?|scope\s*:)\s*(.*)$/i;
const BULLET = /^\s*(?:[-*+]|\d+\.)\s+/;
const CHECKBOX = /^\s*[-*+]\s+\[[ xX]\]\s+(.+?)\s*$/;

/** A glob from one list item: its first word, when that word looks like a path (prose is dropped). */
function cleanGlob(s: string): string {
  const word = s.replace(BULLET, '').replace(/`/g, '').trim().split(/\s+/)[0] ?? '';
  return /[/*.]/.test(word) ? word : '';
}

/**
 * The job's scope: the globs under a `Scope:` heading (`Scope:`, `## Scope`,
 * or inline `Scope: a/**, b/*`), one per line or comma separated, up to the
 * next blank line or heading. `['**']` when the body names none.
 */
export function parseScope(body: string): string[] {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((l) => SCOPE_HEADING.test(l));
  if (start < 0) return ['**'];
  const globs: string[] = [];
  const take = (text: string) => {
    for (const part of text.split(',')) {
      const g = cleanGlob(part);
      if (g) globs.push(g);
    }
  };
  take(SCOPE_HEADING.exec(lines[start])![1]);
  let seenItem = globs.length > 0;
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) {
      if (seenItem) break;
      continue;
    }
    if (/^\s*#/.test(line) || (!BULLET.test(line) && HEADING.test(line) && line.trim().endsWith(':'))) break;
    if (CHECKBOX.test(line)) break;
    take(line);
    seenItem = true;
  }
  return globs.length ? globs : ['**'];
}

/** The acceptance criteria: every markdown checkbox in the body, else the title alone. */
export function parseAcceptance(body: string, title = ''): string[] {
  const items = body
    .split(/\r?\n/)
    .map((l) => CHECKBOX.exec(l)?.[1])
    .filter((s): s is string => !!s);
  return items.length ? items : [title.trim()].filter(Boolean);
}

/**
 * Why a scope glob is refused, or null when it may stand: it must be a
 * clone-relative path form (no `..`, no leading slash, no backslash, no
 * whitespace, no braces or character classes, which could spell a denied
 * folder letter by letter), and neither it, its literal part nor its form
 * under a leading `**` may name anything `DENY_SCOPE` covers. The audit's
 * parser and `setScope()` share this one check.
 */
export function scopeRefused(glob: string): string | null {
  const g = glob.trim();
  if (!g) return 'an empty glob is not a path';
  if (/[{}[\]]/.test(g)) return `${g} is not a plain glob: braces and classes are not allowed`;
  if (/\s/.test(g) || /[\\]/.test(g) || g.startsWith('/') || g.split('/').includes('..') || !/[/*.]/.test(g)) return `${g} is not a path in the repo`;
  const norm = g.replace(/^(\.\/)+/, '').toLowerCase();
  const envDir = norm.split('/').slice(0, -1).includes('.env') ? '.env' : null;
  const hit = denied(norm) ?? deniedLiteral(norm) ?? envDir;
  return hit === null ? null : `${g} is denied by ${hit}`;
}

/** A glob whose literal part sits inside a denied folder, or that names a denied file at any depth. */
function deniedLiteral(g: string): string | null {
  const literal = g.replace(/\*\*\/?/g, '').replace(/[*?{}]/g, '');
  const stripped = g.replace(/^(\*\*\/)+/, '');
  if (literal && denied(literal) !== null) return denied(literal);
  if (stripped !== g && denied(stripped) !== null) return denied(stripped);
  return null;
}

/**
 * The globs of `scope` that may stand, each cleaned as a body's list item is,
 * with duplicates gone; `['**']` when none is left, as `parseScope` gives for
 * a body that names none (the guard still filters every path at write time).
 */
export function allowedScope(scope: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of scope) {
    const g = String(raw ?? '').replace(/`/g, '').trim();
    if (g && scopeRefused(g) === null && !out.includes(g)) out.push(g);
  }
  return out.length ? out : ['**'];
}

// ------------------------------------------------------------------ posting

function makeJob(p: {
  repo: string;
  source: JobSource;
  issue: number | null;
  url: string | null;
  title: string;
  body: string;
  tier: Tier;
  status: JobStatus;
  scope?: string[];
  acceptance?: string[];
  key?: string | null;
  proposal?: Job['proposal'];
  dependency?: Job['dependency'];
}): Job {
  return {
    id: newId(),
    repo: p.repo,
    source: p.source,
    issue: p.issue,
    url: p.url,
    title: p.title,
    body: p.body,
    scope: p.scope ?? parseScope(p.body),
    acceptance: p.acceptance ?? parseAcceptance(p.body, p.title),
    tier: p.tier,
    value: TIER_VALUE[p.tier],
    status: p.status,
    attempts: 0,
    postedAt: new Date().toISOString(),
    bidsCloseAt: null,
    awardedBid: null,
    runId: null,
    floorId: null,
    closedAt: null,
    excludedFirms: [],
    haltedFrom: null,
    key: p.key ?? null,
    proposal: p.proposal ?? null,
    ...(p.dependency ? { dependency: p.dependency } : {}),
  };
}

/** A fix a failed deploy proposed (Dec 1): it always waits for his click, and no decision on it feeds the school. */
export function isDeployFix(j: Pick<Job, 'source'>): boolean {
  return j.source === 'deploy-fix';
}

/** A job that takes up Dependabot's unmerged PRs (Dec 2, engine/dependencies.ts). */
export function isDependencyJob(j: Pick<Job, 'source'>): boolean {
  return j.source === 'dependency';
}

/**
 * A job he alone accepts and merges, whatever grant the repo holds: a deploy
 * fix or a dependency update. No school grant acts on it, the master is never
 * asked to guess on it, and no decision on it trains the school.
 */
export function hisAlone(j: Pick<Job, 'source'>): boolean {
  return isDeployFix(j) || isDependencyJob(j);
}

/**
 * The Dependabot PRs a dependency job supersedes, as "#9 and #12", for the
 * Brief's line and the city's PR body; null for any other job.
 */
export function supersededList(j: Pick<Job, 'source' | 'dependency'>): string | null {
  if (j.source !== 'dependency' || !j.dependency) return null;
  const ns = [...new Set([...(j.dependency.prs ?? []), ...(j.dependency.superseded ?? [])].map((p) => p.number))]
    .filter((n) => Number.isInteger(n) && n > 0)
    .sort((a, b) => a - b)
    .map((n) => `#${n}`);
  if (!ns.length) return null;
  return ns.length === 1 ? ns[0] : `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`;
}

function post(j: Job): Job {
  save(j);
  const kind = j.status === 'proposed' ? 'job.proposed' : 'job.posted';
  record(kind, { job: j });
  emit(kind, { job: j });
  // A proposal waits on his click: the master's guess is written down first (Phase 4 ruling 15), and never stops the post.
  // A deploy fix or a dependency update is never a decision the school learns from (hisAlone).
  if (j.status === 'proposed' && !hisAlone(j)) notePending(j, null);
  return j;
}

export interface PollDeps {
  /** Kills a job's live run (Task 13); the job is withdrawn after it returns. */
  kill?: (jobId: string) => Promise<void> | void;
}

/**
 * Reads the repo's tier labels, one query each (ruling 3), and posts a job for
 * every new issue; then withdraws the jobs whose issue was closed. Returns the
 * jobs posted. Read only on GitHub. A failed listing throws before anything
 * is posted or withdrawn, so a partial answer never reads as closed issues.
 */
export async function pollJobs(repo: Repo, deps: PollDeps = {}): Promise<Job[]> {
  const base = repo.label || 'palimpsest';
  const lists = await Promise.all(TIER_LABELS(base).map((label) => openIssues(repo.fullName, label)));

  const seen = new Map<number, Issue>();
  for (const issue of lists.flat()) {
    const prior = seen.get(issue.number);
    seen.set(issue.number, prior ? { ...issue, labels: [...new Set([...prior.labels, ...issue.labels])] } : issue);
  }

  const mine = listJobs({ repo: repo.fullName }).filter((j) => j.source === 'issue');
  const held = new Set(mine.map((j) => j.issue));
  const posted: Job[] = [];
  for (const issue of [...seen.values()].sort((a, b) => a.number - b.number)) {
    if (held.has(issue.number)) continue;
    if (issue.body.includes(CITY_MARKER)) continue;
    if (issue.labels.includes(DONE_LABEL) || issue.labels.includes(FAILED_LABEL)) continue;
    const tier = tierFromLabels(issue.labels, base);
    if (!tier) continue;
    posted.push(
      post(makeJob({
        repo: repo.fullName,
        source: 'issue',
        issue: issue.number,
        url: issue.url,
        title: issue.title,
        body: issue.body,
        tier,
        status: 'open',
      })),
    );
  }

  for (const j of mine) {
    if (j.issue === null || seen.has(j.issue) || !withdrawable(j)) continue;
    if ((await issueState(repo.fullName, j.issue)) !== 'CLOSED') continue;
    if (LIVE.includes(j.status) || (j.status === 'awarded' && j.runId)) await deps.kill?.(j.id);
    const now = job(j.id);
    // The closed issue is read by the city's poll, not clicked here: the city withdraws (issue jobs carry no key, so nothing hangs on it).
    if (now && withdrawable(now)) transition(now, 'withdrawn', {}, { by: 'city' });
  }
  return posted;
}

/**
 * A job a closed issue may withdraw. A waiting job (or one halted from
 * waiting) is left to merge detection (Task 16): its PR closing the issue is
 * how a merge usually looks from here.
 */
export function withdrawable(j: Job): boolean {
  if (j.status === 'waiting' || (j.status === 'halted' && j.haltedFrom === 'waiting')) return false;
  return legalMove(j.status, 'withdrawn');
}

export interface ManualJobInput {
  repo: string;
  title: string;
  body?: string;
  tier?: Tier;
  scope?: string[];
  acceptance?: string[];
}

/** His direct request (spec 7.1): an open job with no issue behind it. */
export function postManualJob(input: ManualJobInput): Job {
  const title = input.title?.trim() ?? '';
  if (!title) throw new Error('a job needs a title');
  const connected = openDb().prepare('SELECT json FROM repos WHERE full_name = ?').get(input.repo) as
    | { json: string }
    | undefined;
  if (!connected || !(JSON.parse(connected.json) as Repo).connected) throw new Error(`${input.repo} is not connected`);
  const body = input.body ?? '';
  return post(makeJob({
    repo: input.repo,
    source: 'manual',
    issue: null,
    url: null,
    title,
    body,
    tier: input.tier ?? 'normal',
    status: 'open',
    scope: input.scope?.length ? input.scope : undefined,
    acceptance: input.acceptance?.length ? input.acceptance : undefined,
  }));
}

/**
 * Proposes the baseline harness job (ruling 23) under `HARNESS_KEY`. The key
 * rule makes it idempotent per repo: while any harness job holds the key
 * (proposed, open, in work, failed, merged or dismissed by him) that job is
 * returned and nothing is recorded, so a dismissal stays dismissed and a
 * merge is not proposed again across re-analyses (the district page's
 * "Propose again" is the way back).
 */
export function proposeHarnessJob(repo: Repo): Job {
  const key = HARNESS_KEY(repo.fullName);
  const existing = keyTaken(repo.fullName, key);
  if (existing) return existing;
  return post(makeJob({
    repo: repo.fullName,
    source: 'harness',
    issue: null,
    url: null,
    title: HARNESS_TITLE,
    body: HARNESS_BODY,
    tier: 'normal',
    status: 'proposed',
    scope: ['**'],
    key,
  }));
}

/**
 * The newest job holding `key` on `repo`, or null when the key is free. A
 * job in any status holds its key but one the city withdrew (`withdrawnBy`
 * `city`); one he withdrew or dismissed keeps holding it, so a key he said no
 * to is not proposed again by itself.
 */
export function keyTaken(repo: string, key: string): Job | null {
  const rows = openDb().prepare('SELECT json FROM jobs WHERE repo = ? AND key = ?').all(repo, key) as Array<{ json: string }>;
  const held = rows
    .map((r) => JSON.parse(r.json) as Job)
    .filter((j) => !(j.status === 'withdrawn' && j.withdrawnBy === 'city'))
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt) || b.id.localeCompare(a.id));
  return held[0] ?? null;
}

/**
 * His "Propose again" (the district page): a harness or proposal job that
 * merged, or that he dismissed, goes back on the board as a new `proposed`
 * job on the same terms and key, waiting for his click as before. Only the
 * newest holder of its key may be proposed again, so a second click does
 * nothing new. Records and emits `job.proposed`. The caller writes the new
 * id back onto an audit's finding (`proposeAgain` in engine/audit).
 */
export function reproposeJob(jobId: string): Job {
  const cur = job(jobId);
  if (!cur) throw new Error(`no job ${jobId}`);
  const why = (s: string) => new Error(`job ${jobId} cannot be proposed again: ${s}`);
  if (!cur.key || (cur.source !== 'harness' && cur.source !== 'proposal')) throw why('the city did not propose it');
  if (cur.status !== 'merged' && !(cur.status === 'withdrawn' && cur.withdrawnBy === 'him')) throw why('only a merged or dismissed proposal can be');
  const held = keyTaken(cur.repo, cur.key);
  if (held && held.id !== cur.id) throw why(`${held.id} holds its key now`);
  return post(makeJob({
    repo: cur.repo,
    source: cur.source,
    issue: null,
    url: null,
    title: cur.title,
    body: cur.body,
    tier: cur.tier,
    status: 'proposed',
    scope: [...cur.scope],
    acceptance: [...cur.acceptance],
    key: cur.key,
    proposal: cur.proposal ?? null,
  }));
}

export interface ProposalInput {
  repo: string;
  title: string;
  body: string;
  scope: string[];
  acceptance: string[];
  tier: Tier;
  key: string;
  source: 'proposal' | 'brief';
  proposal: Job['proposal'];
}

/**
 * Posts a proposal as a `proposed` job that waits for his click (Phase 3
 * ruling 4). The title and body came from a model that read his README, so
 * they are redacted and capped here again, the body opens with CITY_MARKER
 * (the city's signature; never an issue, never a bid), the scope is filtered
 * through the deny list and the acceptance always has a line. Records and
 * emits `job.proposed`. The caller settles the key rule (`keyTaken`).
 */
export function postProposal(input: ProposalInput): Job {
  const title = plain(input.title, AUDIT_TEXT_CAPS.title);
  if (!title) throw new Error('a proposal needs a title');
  const body = redact(String(input.body ?? '')).slice(0, PROPOSAL_BODY_MAX - CITY_MARKER.length - 1).trim();
  const acceptance = input.acceptance.map((a) => plain(a, AUDIT_TEXT_CAPS.claim)).filter(Boolean);
  return post(makeJob({
    repo: input.repo,
    source: input.source,
    issue: null,
    url: null,
    title,
    body: `${CITY_MARKER}\n${body}`,
    tier: input.tier,
    status: 'proposed',
    scope: allowedScope(input.scope),
    acceptance: acceptance.length ? acceptance : [title],
    key: input.key,
    proposal: input.proposal ?? null,
  }));
}

export interface DeployFixInput {
  repo: Repo;
  /** The merged job whose production deploy failed. */
  failed: Pick<Job, 'id' | 'title'>;
  /** The merge sha GitHub's deployment named. */
  sha: string;
  /** What Vercel said on the deployment status (it names the inspect command). */
  description: string;
  /** The deployment's page on Vercel, when the status gave one. */
  url?: string | null;
}

/** The key that holds a deploy fix, one per failed merge sha. */
export function deployFixKey(repo: string, sha: string): string {
  return `${repo}#deploy-fix-${sha}`;
}

/** The Vercel command a deployment status names for its logs (`vercel inspect <id> --logs`), or null. */
export function inspectCommand(description: string): string | null {
  const m = /(?:npx\s+)?vercel\s+inspect\s+[A-Za-z0-9_.:/-]+(?:\s+--logs)?/.exec(description ?? '');
  return m ? m[0].trim() : null;
}

/**
 * The fix job a failed production deploy opens by itself (Dec 1): high tier,
 * the whole repo in scope, titled plainly after the job that broke it, its
 * body carrying what Vercel said and the inspect command. Proposed, waiting
 * for his click, unless the repo has push mode on, when it opens at once.
 * Once per failed sha (the key rule): a second failure read of the same
 * merge returns the job already there.
 */
export function postDeployFix(input: DeployFixInput): Job {
  const key = deployFixKey(input.repo.fullName, input.sha);
  const held = keyTaken(input.repo.fullName, key);
  if (held) return held;
  const title = plain(`The deploy failed after ${input.failed.title}: fix it`, AUDIT_TEXT_CAPS.title);
  const said = redact(String(input.description ?? '')).replace(/\s+/g, ' ').trim().slice(0, 1000);
  const command = inspectCommand(input.description);
  const body = [
    CITY_MARKER,
    `The production deploy on Vercel failed after the city merged ${input.failed.title} (${input.sha.slice(0, 7)}, job ${input.failed.id}).`,
    '',
    `What Vercel said: ${said || 'nothing more than that it failed.'}`,
    ...(command ? ['', `Read the build log with: \`${command}\``] : []),
    ...(input.url ? ['', `The deployment: ${redact(input.url)}`] : []),
    '',
    'Vercel runs `npm run build` whenever package.json has a build script (or the buildCommand in vercel.json), on the files .vercelignore leaves in. Make that build pass.',
  ].join('\n');
  return post(makeJob({
    repo: input.repo.fullName,
    source: 'deploy-fix',
    issue: null,
    url: null,
    title,
    body,
    tier: 'high',
    status: input.repo.pushMode ? 'open' : 'proposed',
    scope: ['**'],
    acceptance: ['The production deploy on Vercel builds and succeeds again', 'The build Vercel runs passes without the files .vercelignore leaves out'],
    key,
  }));
}

export interface DependencyJobInput {
  repo: Repo;
  title: string;
  body: string;
  acceptance: string[];
  tier: Tier;
  /** The paths the update may change (engine/dependencies.ts `groupScope`); each is checked against DENY_SCOPE here again. */
  scope: string[];
  key: string;
  dependency: NonNullable<Job['dependency']>;
}

/** Coranto gets no market jobs (his word, Nov 19): no dependency job is ever posted on it, whatever its settings say. */
export function isCoranto(fullName: string): boolean {
  return (fullName.split('/')[1] ?? '').toLowerCase() === 'coranto';
}

/**
 * A dependency job (Dec 2): the update of one package, or one GitHub Action
 * family, that Dependabot's unmerged PRs ask for. Its text is built by
 * engine/dependencies.ts from checked fields, never from Dependabot's own
 * words except a quoted release-notes link. Always proposed, waiting for his
 * click, push mode or not. Its scope is the manifest and lockfiles for a
 * patch or minor, the directory for a major. Refused on coranto and on a repo
 * that has not opted in, whoever calls. Once per key: a key already held
 * returns its job.
 */
export function postDependencyJob(input: DependencyJobInput): Job {
  if (isCoranto(input.repo.fullName)) throw new Error(`${input.repo.fullName} gets no dependency jobs`);
  const stored = openDb().prepare('SELECT json FROM repos WHERE full_name = ?').get(input.repo.fullName) as { json: string } | undefined;
  const now = stored ? (JSON.parse(stored.json) as Repo) : null;
  if (!now?.connected || now.dependencyJobs !== true) throw new Error(`${input.repo.fullName} has not opted in to dependency jobs`);
  const held = keyTaken(input.repo.fullName, input.key);
  if (held) return held;
  const title = plain(input.title, AUDIT_TEXT_CAPS.title);
  if (!title) throw new Error('a dependency job needs a title');
  return post(makeJob({
    repo: input.repo.fullName,
    source: 'dependency',
    issue: null,
    url: null,
    title,
    body: `${CITY_MARKER}\n${redact(input.body).slice(0, PROPOSAL_BODY_MAX - CITY_MARKER.length - 1).trim()}`,
    tier: input.tier,
    // Every dependency job waits for his click, push mode included (Dec 2 review). This may loosen later,
    // for a patch or minor on a repo he trusts, now that its scope is held to the manifest and lockfiles.
    status: 'proposed',
    scope: allowedScope(input.scope),
    acceptance: input.acceptance.map((a) => plain(a, AUDIT_TEXT_CAPS.claim)).filter(Boolean),
    key: input.key,
    dependency: input.dependency,
  }));
}

/** The longest body a proposed job carries: the model's capped body with the claim, the evidence and the acceptance around it. */
export const PROPOSAL_BODY_MAX = AUDIT_TEXT_CAPS.body + 2000;

export interface ScopePatch {
  scope?: string[];
  acceptance?: string[];
}

/**
 * His edit of a job's scope and acceptance, while it is proposed or open
 * (spec 11, "change scope first": before any bid is priced against it). Every
 * glob is checked as `parseScope` reads one and against `DENY_SCOPE`; a
 * denied glob refuses the whole patch with the reason. An empty scope means
 * the whole repo. Records and emits `job.changed` with the status unchanged,
 * as `setTier` does.
 */
export function setScope(jobId: string, patch: ScopePatch): Job {
  const cur = job(jobId);
  if (!cur) throw new Error(`no job ${jobId}`);
  if (cur.status !== 'proposed' && cur.status !== 'open') throw new Error(`job ${jobId} is ${cur.status}: its scope can change only while proposed or open`);
  const next: Job = { ...cur };
  if (patch.scope !== undefined) {
    const globs = patch.scope.map((g) => String(g ?? '').replace(/`/g, '').trim()).filter(Boolean);
    for (const g of globs) {
      const why = scopeRefused(g);
      if (why) throw new Error(`scope refused: ${why}`);
    }
    next.scope = globs.length ? [...new Set(globs)] : ['**'];
  }
  if (patch.acceptance !== undefined) {
    const lines = patch.acceptance.map((a) => plain(a, AUDIT_TEXT_CAPS.claim)).filter(Boolean);
    if (!lines.length) throw new Error('acceptance needs at least one line');
    next.acceptance = lines;
  }
  save(next);
  record('job.changed', { id: next.id, from: cur.status, to: cur.status, job: next });
  emit('job.changed', { job: next, from: cur.status });
  return next;
}

function proposed(jobId: string): Job {
  const j = job(jobId);
  if (!j) throw new Error(`no job ${jobId}`);
  if (j.status !== 'proposed') throw new Error(`job ${jobId} is not proposed`);
  return j;
}

/** His click: the proposal goes on the board. */
export function acceptProposed(jobId: string): Job {
  return transition(proposed(jobId), 'open');
}

/**
 * His change of a job's tier, while it is proposed or open (before any bid is
 * priced against it). The value follows the tier. Records and emits
 * `job.changed` with the status unchanged.
 */
export function setTier(jobId: string, tier: Tier): Job {
  const cur = job(jobId);
  if (!cur) throw new Error(`no job ${jobId}`);
  if (cur.status !== 'proposed' && cur.status !== 'open') throw new Error(`job ${jobId} is ${cur.status}: its tier can change only while proposed or open`);
  const next: Job = { ...cur, tier, value: TIER_VALUE[tier] };
  save(next);
  record('job.changed', { id: next.id, from: cur.status, to: cur.status, job: next });
  emit('job.changed', { job: next, from: cur.status });
  return next;
}

/**
 * His click on a failed job: it goes back on the board for another attempt
 * (the board's Repost and the brief's Retry both come here). Throws
 * `job <id> is <status>: only a failed job with attempts left can be reposted`.
 */
export function repost(jobId: string): Job {
  const cur = job(jobId);
  if (!cur) throw new Error(`no job ${jobId}`);
  if (cur.status !== 'failed' || cur.attempts >= MAX_ATTEMPTS) {
    throw new Error(`job ${jobId} is ${cur.status === 'failed' ? 'out of attempts' : cur.status}: only a failed job with attempts left can be reposted`);
  }
  return transition(cur, 'open');
}

/** His other click: the proposal is withdrawn by him, so its key stays taken and it is not proposed again. */
export function dismissProposed(jobId: string): Job {
  return transition(proposed(jobId), 'withdrawn', {}, { by: 'him' });
}

// --------------------------------------------------------------- transitions

/** What the GitHub write-back needs that the job itself does not hold. */
/**
 * Ties a job to the run working on it without moving the job (the runner,
 * Task 13, while the job is still `awarded`). The move to `running`, and
 * every later one, goes through transition().
 */
export function attachRun(jobId: string, runId: string | null): Job | null {
  const cur = job(jobId);
  if (!cur) return null;
  const next: Job = { ...cur, runId };
  save(next);
  return next;
}

/**
 * Takes back a failure the city charged a firm on a job by mistake (the
 * repair of Dec 1): the firm may bid on the job again and the attempt its
 * failure spent is given back. The job does not move; `job.changed` is
 * recorded and emitted with the status unchanged, as setTier does. Null,
 * and nothing written, when the firm is not excluded from the job.
 */
export function pardonFirm(jobId: string, firmId: string): Job | null {
  const cur = job(jobId);
  if (!cur || !cur.excludedFirms.includes(firmId)) return null;
  const next: Job = { ...cur, excludedFirms: cur.excludedFirms.filter((f) => f !== firmId), attempts: Math.max(0, cur.attempts - 1) };
  save(next);
  record('job.changed', { id: next.id, from: cur.status, to: cur.status, job: next });
  emit('job.changed', { job: next, from: cur.status });
  return next;
}

/** Writes a job's inconclusive-inspection count without moving it. */
export function setInconclusive(jobId: string, n: number): Job | null {
  const cur = job(jobId);
  if (!cur) return null;
  const next: Job = { ...cur, inconclusive: n };
  save(next);
  return next;
}

export interface TransitionNote {
  /** The merged PR, commented on the issue. */
  prUrl?: string;
  /** The inspection summary, commented on the issue at the final failure. */
  summary?: string;
  /** Who withdraws, on a move to `withdrawn`: `him` (the API, the brief, a dismissal) holds the job's key; `city` (the default, reserved) frees it. */
  by?: 'him' | 'city';
}

/**
 * Moves a job. The stored status is the one checked (a stale copy cannot
 * replay a move), against LEGAL_MOVES; `failed > open` also needs
 * attempts below MAX_ATTEMPTS, and leaving `halted` goes back where it came
 * from (ruling 30). A move to `failed` consumes an attempt. Records and emits
 * `job.changed`. Throws `illegal move <from> to <to>` and changes nothing
 * when the move is refused.
 */
export function transition(j: Job, to: JobStatus, patch: Partial<Job> = {}, note: TransitionNote = {}): Job {
  const cur = job(j.id) ?? j;
  const from = cur.status;
  const refuse = () => new Error(`illegal move ${from} to ${to}`);
  if (!legalMove(from, to)) throw refuse();
  if (from === 'failed' && to === 'open' && cur.attempts >= MAX_ATTEMPTS) throw refuse();
  if (from === 'halted' && to === 'waiting' && cur.haltedFrom !== 'waiting') throw refuse();
  if (from === 'halted' && to === 'open' && cur.haltedFrom === 'waiting') throw refuse();

  const { id: _id, status: _status, ...rest } = patch;
  const next: Job = { ...cur, ...rest, id: cur.id, status: to };
  if (to === 'failed' && patch.attempts === undefined) next.attempts = cur.attempts + 1;
  if (to === 'halted') next.haltedFrom = from;
  if (from === 'halted') next.haltedFrom = null;
  if (to === 'withdrawn') next.withdrawnBy = note.by ?? 'city';
  const final = TERMINAL.includes(to) || (to === 'failed' && next.attempts >= MAX_ATTEMPTS);
  if (final && !next.closedAt) next.closedAt = new Date().toISOString();

  save(next);
  record('job.changed', { id: next.id, from, to, job: next, ...(to === 'withdrawn' ? { by: next.withdrawnBy } : {}) });
  emit('job.changed', { job: next, from });

  if (next.source === 'issue' && next.issue !== null) {
    if (to === 'merged') effect(writeMerged(next, note));
    else if (to === 'failed' && final) effect(writeFailed(next, note));
  }
  return next;
}

/** The longest inspection summary a public comment carries. */
export const SUMMARY_MAX = 600;

/**
 * Takes anything shaped like a token or key out of text, and any path under a
 * home folder or the engine's data home. Line breaks and length are left
 * alone (a run log needs them); publicSummary() flattens and cuts.
 */
export function redact(text: string): string {
  const home = homedir();
  const data = dataHome();
  let s = text.split(home).join('~');
  if (data && data !== home) s = s.split(data).join('[home]');
  return s
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, '[redacted]')
    .replace(/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, '[redacted]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted]')
    .replace(/\b(?:xox[abposr]-|glpat-)[A-Za-z0-9-]{10,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g, '[redacted]')
    .replace(/[A-Za-z0-9+_]{40,}={0,2}/g, (m) => (/[A-Z]/.test(m) && /[a-z]/.test(m) && /\d/.test(m) ? '[redacted]' : m))
    .replace(/(?:~(?=\/|$)|\/Users\/[^/\s]+|\/home\/[^/\s]+|\/var\/root)(?:\/[^\s'"`)]*)?/g, '[path]');
}

function dataHome(): string {
  try {
    return home();
  } catch {
    return '';
  }
}

/**
 * Makes an inspection summary safe for a public issue: anything shaped like a
 * token or key is redacted, any path under a home folder becomes `[path]`,
 * and the text is cut to SUMMARY_MAX characters.
 */
export function publicSummary(text: string): string {
  const s = redact(text).replace(/\s+/g, ' ').trim();
  return s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 3).trimEnd()}...` : s;
}

/**
 * Text from outside the city (a GitHub title, a model's summary, a run or
 * halt reason, a note) as the report may hold it: redacted as a public
 * comment is (home paths, token-shaped strings), with dashes used as
 * punctuation turned into commas and emojis dropped, on one line.
 */
export function plain(text: string, max = 600): string {
  const s = publicSummary(String(text ?? ''))
    .replace(/\s*(?:\u2014|\u2013|\u2012|\u2015|-{2,})\s*/g, ', ')
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3]/gu, '')
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s;
}

/**
 * Real GitHub writes happen only from the real data home. A temp or sample
 * home with the real runner (a test that forgot its fake, a capture) is
 * refused before any gh call.
 */
function writeRefused(j: Job): boolean {
  if (getRunner() !== realRunner || onRealDataHome()) return false;
  console.warn(`palimpsest: issue write-back for ${j.repo}#${j.issue} refused: ${home()} is not the real data home`);
  return true;
}

/** Runs one write; its failure is logged and never stops the next. */
async function attempt(what: string, j: Job, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.warn(`palimpsest: ${what} on ${j.repo}#${j.issue} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function writeBack(j: Job, label: string, comment: string): Promise<void> {
  if (writeRefused(j)) return;
  await attempt(`label ${label}`, j, async () => {
    await ensureLabel(j.repo, label);
    await addLabel(j.repo, j.issue!, label);
  });
  await attempt('comment', j, () => commentIssue(j.repo, j.issue!, comment));
}

async function writeMerged(j: Job, note: TransitionNote): Promise<void> {
  const pr = note.prUrl && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(note.prUrl) ? note.prUrl : null;
  const where = pr ? ` in ${pr}` : '';
  await writeBack(j, DONE_LABEL, `Palimpsest merged this${where}.\n\n${CITY_MARKER}`);
}

async function writeFailed(j: Job, note: TransitionNote): Promise<void> {
  const summary = publicSummary(note.summary ?? '') || 'No inspection summary was recorded.';
  await writeBack(
    j,
    FAILED_LABEL,
    `Palimpsest tried this ${j.attempts} times and is leaving it to you.\n\nLast inspection: ${summary}\n\n${CITY_MARKER}`,
  );
}

// ------------------------------------------------------------- side effects

const pending = new Set<Promise<void>>();

function effect(p: Promise<void>): void {
  const tracked = p.catch((err: unknown) => {
    console.warn(`palimpsest: issue write-back failed: ${err instanceof Error ? err.message : String(err)}`);
  });
  pending.add(tracked);
  void tracked.finally(() => pending.delete(tracked));
}

/** Waits for every GitHub write-back started by transition() so far. */
export async function settleJobEffects(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
