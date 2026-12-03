/**
 * Shipping (Task 16): the only code that writes to his GitHub repos.
 *
 * Every shipment leaves from the engine's own clone at `<runRoot>/ship`
 * (ruling 20), which the inspection made: a fresh clone of the mirror into
 * which the run branch was fetched as data and checked against the sha the
 * engine committed (`run.headSha`). The engine pushes exactly that sha by
 * name. No code of the repo runs in the inspected clone during shipping:
 * its tree was written by head code (the install, the checks), so only git
 * reads it, with hooks, fsmonitor and the global attributes file off, after
 * the layout and `.git/config` hash checks.
 *
 * PR mode (the default): push `<headSha>:refs/heads/palimpsest/<jobId>`,
 * open the PR, lay a waiting floor, and wait. The PR poll lights the floor
 * when he merges it, and removes it with no scar when he closes it.
 *
 * Push mode (only when the repo asks for it, the inspection is pushable, the
 * repo has both a test and a build command, ruling 23, and a Claude model did
 * the review, on his plan or the API; a local model's review is not enough to
 * merge a change by itself, so that change goes up as a PR): the branch is
 * pushed as in PR mode, then a fresh ship clone of the synced mirror merges
 * `headSha` into the default branch with `--no-ff`, the merge sha is
 * recorded, the install, the test and the build run again there under the
 * tool profile (egress open to the registries for the install only), HEAD
 * must still be the recorded merge, and that sha is pushed by name as a
 * fast-forward. Finished, approved work is never thrown away. A push GitHub
 * refuses because the branch is protected (GH006, GH013, a required review
 * or check) is not tried again: the repo is remembered as protected (for
 * PROTECTED_RECHECK_MS, or until a direct push goes through), the PR is
 * opened and the city merges it itself (`gh pr merge --squash`, or a merge
 * commit where squashes are not allowed), only while the default branch is
 * still the tip the change was checked on (else it waits for him). When
 * GitHub refuses that merge too, the PR waits for him with a plain note
 * saying why. A GH013 rule that asks for no pull request is named in a note
 * and not remembered as protection. Any other
 * rejection (the branch moved) fetches and tries once more, then goes up as
 * a PR that waits for him; so does a push that failed outright. A merge
 * that conflicts or a recheck that fails falls back to a PR. Nothing is ever
 * force-pushed; the only branches ever deleted are the city's own
 * `palimpsest/<jobId>`.
 *
 * No merge the city makes by itself (push mode, its own PR on a protected
 * main) goes ahead past red CI (ci-gate.ts): GitHub's check runs and commit
 * statuses on the head are read first. Red holds the PR for him with a note,
 * as a rejected push does (no merge, so no pay). Checks still running, or a
 * repo with workflows whose checks may not have reported yet, open the PR
 * and queue the merge (`merge.queued`); the PR poll merges it once they pass
 * and main is still the tip the change was checked on, or holds it for him
 * (`merge.held`) when they fail or are still running after 30 minutes.
 *
 * The revert watch halts a repo whose city merge was reverted as broken
 * (self-halt; one he marks `Palimpsest: declined` does not halt), and notes (never halting, never scarring) a fix of his that followed a
 * city merge into the files it touched (`merge.followup`, ruling 9).
 */
import { appendFileSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

import { claudeReviewed, PROTECTED_RECHECK_MS } from '../../shared/market-rules.js';
import type { CheckName, CheckResult, Floor, FloorSize, Inspection, Job, Repo, Run } from '../../shared/types.js';
import { emit } from '../events.js';
import { getRunner } from '../exec.js';
import { createPR, mergeCityPR, openPRsFrom, prCommits, prState, prTitle, recentCommits, viewerLogin, type PRState } from '../github.js';
import { latestBaseline } from '../guild/baseline.js';
import { checkCapMs, runCheck } from '../guild/checks.js';
import { canOpenPR, canPush, inspectionSummary, wipeScratch } from '../guild/inspect.js';
import { CITY_BRANCH, JOB_TRAILER } from '../history.js';
import { onRealDataHome, paths } from '../home.js';
import { query, record } from '../ledger.js';
import { mirrorDir, mirrorReadEnv, syncMirror } from '../mirror.js';
import { earnedFloors, getRepo, layEarnedFloor, listRepos, removeEarnedFloor, updateEarnedFloor, updateRepoMarket } from '../repos.js';
import { notePending, noteRevert } from '../school/hooks.js';
import { bidById } from './bids.js';
import { ciGate, expectsChecks } from './ci-gate.js';
import type { Egress } from './egress.js';
import { agent as storedAgent, agentTowerId, isGraduateAgent } from './firms.js';
import { installDeps as defaultInstallDeps, type InstallDeps, type RunContext } from './install.js';
import { isDependencyJob, job as storedJob, publicSummary, supersededList, transition } from './jobs.js';
import type { RunLogLine } from './provider.js';
import { reapRun } from './reaper.js';
import { eraFor } from './reputation.js';
import { MAIN_MOVED_HOT_MS, mainMovedAt, noteMainMoved, noteMergeable, resetPrUpdate } from './pr-update.js';
import { finishWaitingRun, haltRepo, listRuns, liveRunIds, run as storedRun, updateRun } from './runs.js';
import { SYSTEM_PATH } from './sandbox.js';
import { createShipDir, engineGit, ENGINE_GIT_FLAGS } from './worktree.js';

/**
 * How often one waiting PR is asked about: with the scheduler's 15 s tick (runs.ts TICK_MS), a PR he merges on
 * GitHub is seen within a minute, so it leaves the Brief's Waiting on you while he is still looking. One `gh` call a
 * PR each time, and only for the few PRs waiting on him.
 */
export const PR_POLL_MS = 45_000;
/** At most this many PRs are asked about in one pass (one scheduler tick), the longest unasked first: 6 a tick is at most 1,440 calls an hour however many wait. */
export const PR_POLL_PER_PASS = 6;
/** A PR waiting longer than this (since its run started) is asked about only every PR_STALE_POLL_MS. */
export const PR_STALE_AFTER_MS = 24 * 3_600_000;
export const PR_STALE_POLL_MS = 5 * 60_000;

/**
 * The waiting PRs one pass asks about: those due (every PR_POLL_MS, or every PR_STALE_POLL_MS once a PR has waited
 * more than a day), the longest unasked first, at most PR_POLL_PER_PASS of them. A merge is seen within about a
 * minute while few PRs wait; sixty waiting PRs still share one pass in turn and none is starved.
 */
export function prsToPoll<T extends { id: string; startedAt: string }>(runs: ReadonlyArray<T>, last: ReadonlyMap<string, number>, now: number, hot: (r: T) => boolean = () => false): T[] {
  const asked = (r: T): number => last.get(r.id) ?? Number.NEGATIVE_INFINITY;
  const due = runs.filter((r) => {
    const since = Date.parse(r.startedAt);
    // A PR on a repo whose default branch just moved is asked about at the fresh pace, however long it has waited:
    // the merge may have left it conflicting (pr-update.ts).
    const every = Number.isFinite(since) && now - since > PR_STALE_AFTER_MS && !hot(r) ? PR_STALE_POLL_MS : PR_POLL_MS;
    return now - asked(r) >= every;
  });
  // Never asked first, then by when each was last asked; among equals the newest run first, since a fresh PR is
  // the one he most likely just merged.
  due.sort((a, b) => {
    const x = asked(a);
    const y = asked(b);
    if (x !== y) return x < y ? -1 : 1;
    return (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0);
  });
  return due.slice(0, PR_POLL_PER_PASS);
}
/** How often one repo with lit floors is read for reverts. */
export const REVERT_WATCH_MS = 30 * 60_000;
const PUSH_TIMEOUT_MS = 120_000;
/** Pushes to the default branch in push mode: the first, and one retry after a fetch. */
export const PUSH_TRIES = 2;
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA = /^[0-9a-f]{40}$/;
const AUTHOR = ['-c', 'user.name=Palimpsest', '-c', 'user.email=palimpsest@local', '-c', 'commit.gpgSign=false'];
/** Every engine git call here reads attributes from nowhere but the tree itself (never a global file). */
const SAFE = ['-c', 'core.attributesFile=/dev/null'];
/** Flags no push of the city may ever carry. */
const FORCE_FLAGS = new Set(['-f', '--force', '--force-with-lease', '--force-if-includes', '--mirror', '--all', '--tags', '--prune', '--follow-tags', '-d', '--delete']);

/** What the runner gives the shipping stage: the run's log and its egress proxy. */
export interface ShipContext {
  log?: (line: RunLogLine) => void;
  /** Opened to the registries for the push-mode install, then closed again. */
  egress?: Pick<Egress, 'setStage'> | null;
  /** The push-mode install (default installDeps). */
  installDeps?: InstallDeps;
  /** Kills whatever of the run is left before its scratch dirs are wiped (default reapRun). */
  reap?: (runRoot: string) => Promise<unknown>;
}

const iso = (ms: number = Date.now()) => new Date(ms).toISOString();
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function runRootOf(r: Run): string {
  return join(paths().runs, r.id);
}

function fileLog(runRoot: string): (line: RunLogLine) => void {
  return (line) => {
    try {
      mkdirSync(runRoot, { recursive: true });
      appendFileSync(join(runRoot, 'log.jsonl'), `${JSON.stringify(line)}\n`);
    } catch {
      // the log never stops shipping
    }
  };
}

async function gitOk(dir: string, args: string[]): Promise<string> {
  const r = await engineGit(dir, args);
  if (r.code !== 0) throw new Error(`git ${args.find((a) => !a.startsWith('-')) ?? args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

// ---------------------------------------------------------------- the ship clone (ruling 20)

/**
 * The clone a run ships from. The run dir, while it still exists, must
 * still hold the run branch at the engine's commit. With the inspection's
 * clone in place (and `fresh` not asked), its fetched head must be
 * `run.headSha`; otherwise, or with `fresh`, a new clone of the mirror is
 * made and checked the same way (createShipDir). Throws on any mismatch.
 */
export async function shipClone(r: Run, o: { fresh?: boolean; repo?: Repo } = {}): Promise<string> {
  const head = r.headSha;
  if (!head || !SHA.test(head)) throw new Error('The run has no engine commit to ship.');
  const runRoot = runRootOf(r);
  const dir = r.dir ?? join(runRoot, 'repo');
  const ship = join(runRoot, 'ship');
  if (existsSync(dir)) {
    const tip = await engineGit(dir, ['rev-parse', '--verify', `refs/heads/${r.branch}^{commit}`]);
    if (tip.code !== 0 || tip.stdout.trim() !== head) {
      throw new Error(`The run branch moved after the engine's commit ${head.slice(0, 7)}: nothing ships.`);
    }
  }
  if (!o.fresh && existsSync(ship)) {
    const fetched = await gitOk(ship, ['rev-parse', '--verify', 'refs/palimpsest/head^{commit}']);
    if (fetched !== head) throw new Error(`The ship clone holds ${fetched.slice(0, 7)}, not the engine's commit ${head.slice(0, 7)}.`);
    return ship;
  }
  if (!existsSync(dir)) throw new Error('The run dir is gone, so no ship clone can be made.');
  const repo = o.repo ?? getRepo(r.repo);
  if (!repo) throw new Error(`${r.repo} is not connected.`);
  return createShipDir(repo, r.id, dir, r.branch, head);
}

/** Every commit of the run carries its job's trailer, so no city commit can become a founding floor (ruling 17). */
async function checkTrailers(ship: string, base: string, head: string, jobId: string): Promise<void> {
  const out = await gitOk(ship, ['log', '--format=%H%x1f%B%x1e', `${base}..${head}`, '--']);
  const trailer = new RegExp(`^Palimpsest-Job: ${jobId.replace(/[.]/g, '\\.')}$`, 'm');
  const commits = out.split('\x1e').map((c) => c.trim()).filter(Boolean);
  if (!commits.length) throw new Error('The run has no commit between its base and its head.');
  for (const c of commits) {
    const [sha, body = ''] = c.split('\x1f');
    if (!trailer.test(body)) throw new Error(`Commit ${sha.slice(0, 7)} has no Palimpsest-Job trailer for ${jobId}: nothing ships.`);
  }
}

/** Changed lines between two commits, for the floor's size. */
async function changedLines(ship: string, base: string, head: string): Promise<number> {
  const out = await gitOk(ship, [...SAFE, 'diff', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', base, head, '--']);
  let lines = 0;
  for (const row of out.split('\n')) {
    const [a, d] = row.split('\t');
    if (a && a !== '-') lines += Number(a) || 0;
    if (d && d !== '-') lines += Number(d) || 0;
  }
  return lines;
}

// ---------------------------------------------------------------- pushes

/**
 * Where the city pushes: the mirror's origin. On the real data home it must
 * be exactly the repo's GitHub URL; anywhere else (tests, the sample) it
 * must be a local path, so nothing but a temp stand-in is ever written.
 */
export async function pushTarget(repo: Repo): Promise<string> {
  // Read with the push's own clean environment: no GIT_DIR, config parameters or global config of the engine's can redirect it.
  const r = await getRunner()('git', [`--git-dir=${mirrorDir(repo.fullName)}`, 'config', '--local', '--get', 'remote.origin.url'], { timeoutMs: 30_000, env: pushEnv() });
  const url = r.stdout.trim();
  if (r.code !== 0 || !url) throw new Error(`The mirror of ${repo.fullName} has no origin to push to.`);
  if (onRealDataHome()) {
    const full = repo.fullName.toLowerCase();
    if (url.toLowerCase() !== `https://github.com/${full}.git`) throw new Error(`Refused: the mirror's origin ${url} is not ${repo.fullName} on GitHub.`);
    return url;
  }
  if (!url.startsWith('/') || url.includes('\n')) throw new Error(`Refused: away from the real data home the city pushes only to a local stand-in, not ${url}.`);
  return url;
}

/** A local stand-in remote (tests, the sample), never GitHub. */
function isLocal(url: string): boolean {
  return url.startsWith('/') && !url.includes('\n');
}

/**
 * The config of every city push: hooks, fsmonitor and the global attributes
 * file off, no submodule pushes, and only gh answering for credentials (the
 * helper list is emptied first). The file protocol only for a local stand-in.
 */
export function pushFlags(url: string): string[] {
  return [
    ...ENGINE_GIT_FLAGS,
    ...SAFE,
    ...(isLocal(url) ? ['-c', 'protocol.file.allow=always'] : []),
    '-c',
    'push.recurseSubmodules=no',
    '-c',
    'credential.helper=',
    '-c',
    'credential.helper=!gh auth git-credential',
  ];
}

/**
 * The whole environment of a city push, built from nothing (no GIT_* of the
 * engine's, no SSH command, no config parameters): no global or system git
 * config, no prompt. HOME is his, so gh finds its own login.
 */
function pushEnv(): Record<string, string> {
  let user = '';
  try {
    user = userInfo().username;
  } catch {
    user = '';
  }
  return {
    PATH: SYSTEM_PATH.join(':'),
    HOME: homedir(),
    LANG: 'en_US.UTF-8',
    ...(user ? { USER: user, LOGNAME: user } : {}),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/false',
  };
}

type PushResult = { ok: true } | { ok: false; rejected: boolean; protected: boolean; ruled: boolean; rule: string | null; detail: string };

/**
 * GitHub refusing a push because the branch takes changes only through a
 * pull request: GH006 (branch protection), a protected branch named as such,
 * or a rule (of a protection or a GH013 ruleset) that asks for a pull
 * request, a review or a status check. A GH013 refusal for anything else (a
 * signature rule, a secret) is not protection.
 */
const PROTECTED = /\bGH006\b|protected branch|Changes must be made through a pull request|required status checks?\b|status checks? (?:is|are) (?:expected|required)|approving reviews? (?:is|are) required/i;
/** GitHub refusing a push under a repository rule (GH013, a ruleset). */
const RULED = /\bGH013\b|Repository rule violations/i;

/** The rule GitHub named for refusing a push, in its own words. */
function refusalRule(text: string, fallback: string): string {
  const known = /Changes must be made through a pull request|At least \d+ approving reviews? (?:is|are) required[^.]*|\d+ of \d+ required status checks?[^.]*|Required status checks?[^.]*/i.exec(text);
  if (known) return known[0].trim();
  // GitHub lists each broken rule on its own line: `remote: - <rule>`.
  const listed = /^remote:\s*-\s+(.+?)\.?\s*$/m.exec(text);
  return listed ? listed[1].trim().slice(0, 160) : fallback;
}

/** Words for his screen and the ledger: no em or en dashes and no double hyphens. */
function plain(text: string): string {
  return text.replace(/\s*[—–]\s*/g, ', ').replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim();
}

/** How long a protected default branch is remembered before push mode tries a direct push once more (shared, so the district page says it too). */
export { PROTECTED_RECHECK_MS };

/** Whether push mode should skip the direct push and go to the PR and its merge: the repo's default branch was found protected lately. */
function knownProtected(repo: Repo, now: number = Date.now()): boolean {
  const p = repo.protectedBranch;
  if (!p || p.branch !== repo.defaultBranch) return false;
  const at = Date.parse(p.at);
  return Number.isFinite(at) && now - at < PROTECTED_RECHECK_MS;
}

/**
 * Pushes refspecs from the ship clone by sha, through the runner with an
 * environment built from nothing and pushFlags (gh as the only credential
 * helper), and an explicit git dir. Refuses, before
 * git runs, any force flag, any `+` refspec, and any destination other than
 * those `allowed` names. A deletion is allowed only for the city's own
 * `refs/heads/palimpsest/` branches.
 */
async function push(ship: string, runRoot: string, url: string, refspecs: string[], allowed: string[], o: { del?: boolean } = {}): Promise<PushResult> {
  // The layout and the recorded config hash are checked before git reads the clone at all.
  await gitOk(ship, ['rev-parse', '--git-dir']);
  for (const spec of refspecs) {
    if (spec.startsWith('+') || spec.startsWith('-')) throw new Error(`Refused push refspec ${spec}`);
    const [src, dst] = spec.split(':');
    if (dst === undefined || !allowed.includes(dst)) throw new Error(`Refused push to ${dst ?? spec}`);
    if (o.del ? src !== '' || !/^refs\/heads\/palimpsest\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(dst) : !SHA.test(src)) throw new Error(`Refused push refspec ${spec}`);
  }
  const argv = [
    ...pushFlags(url),
    `--git-dir=${join(realpathSync.native(ship), '.git')}`,
    'push',
    '--no-verify',
    '--porcelain',
    url,
    ...refspecs,
  ];
  for (const a of argv) if (FORCE_FLAGS.has(a)) throw new Error(`Refused push flag ${a}`);
  const r = await getRunner()('git', argv, { cwd: runRoot, timeoutMs: PUSH_TIMEOUT_MS, env: pushEnv() });
  if (r.code === 0) return { ok: true };
  const text = `${r.stdout}\n${r.stderr}`;
  const rejected = /\[rejected\]|non-fast-forward|fetch first|\[remote rejected\]/.test(text);
  const prot = rejected && PROTECTED.test(text);
  const ruled = rejected && !prot && RULED.test(text);
  const rule = prot ? refusalRule(text, 'the branch is protected') : ruled ? refusalRule(text, 'a repository rule') : null;
  return { ok: false, rejected, protected: prot, ruled, rule, detail: text.trim().split('\n').slice(-4).join(' ').slice(0, 500) };
}

/** Deletes the city's own branch on the remote, best effort. */
async function deleteCityBranch(ship: string, runRoot: string, url: string, branch: string, log: (t: string) => void): Promise<void> {
  const ref = `refs/heads/${branch}`;
  try {
    const r = await push(ship, runRoot, url, [`:${ref}`], [ref], { del: true });
    log(r.ok ? `deleted the city's branch ${branch}` : `could not delete ${branch}: ${r.detail}`);
  } catch (err) {
    log(`could not delete ${branch}: ${errText(err)}`);
  }
}

/**
 * Pushes a refreshed head to the city's own branch `palimpsest/<jobId>` (refresh.ts): the merge of the default
 * branch into the PR, whose first parent is the head the PR already has, so the push is a fast-forward. Never
 * forced: a branch that moved on GitHub since is rejected and stays as it is.
 */
export async function pushCityBranch(repo: Repo, runRoot: string, clone: string, sha: string, branch: string): Promise<PushResult> {
  if (!/^palimpsest\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(branch)) throw new Error(`Refused push to ${branch}: not the city's own branch`);
  if (!SHA.test(sha)) throw new Error(`Refused push of ${sha}`);
  const url = await pushTarget(repo);
  const ref = `refs/heads/${branch}`;
  return push(clone, runRoot, url, [`${sha}:${ref}`], [ref]);
}

export type { PushResult };

/**
 * Pushes `headSha` to the city's branch. A leftover branch of an earlier
 * attempt (the push is rejected) is deleted and pushed again only when no
 * open PR comes from it.
 */
async function pushBranch(ship: string, r: Run, repo: Repo, url: string, branch: string, log: (t: string) => void, stop: () => void): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const runRoot = runRootOf(r);
  let res = await push(ship, runRoot, url, [`${r.headSha}:${ref}`], [ref]);
  if (!res.ok && res.rejected) {
    const open = await openPRsFrom(repo.fullName, branch);
    if (open.length) throw new Error(`${branch} already has an open PR (#${open[0]}): nothing ships.`);
    log(`${branch} was left by an earlier attempt with no open PR: it is replaced`);
    stop();
    await deleteCityBranch(ship, runRoot, url, branch, log);
    stop();
    res = await push(ship, runRoot, url, [`${r.headSha}:${ref}`], [ref]);
  }
  if (!res.ok) throw new Error(`The push of ${branch} failed: ${res.detail}`);
}

// ---------------------------------------------------------------- floors

function sizeFor(lines: number): FloorSize {
  if (lines < 50) return 'small';
  if (lines < 400) return 'medium';
  return 'large';
}

/** The repo's district tower id (the earned floors stand on its founding tower). */
export function repoTowerId(fullName: string): string {
  return `${fullName}#founding`;
}

export function repoFloorId(fullName: string, jobId: string): string {
  return `${fullName}#job-${jobId}`;
}

export function agentFloorId(agentId: string, jobId: string): string {
  return `agent:${agentId}#job-${jobId}`;
}

function floorOf(r: Run, job: Job, o: { id: string; kind: Floor['kind']; refs: string[]; url: string | null; lines: number; state: 'waiting' | 'lit' | 'scar'; title?: string; at?: string }): Floor {
  const a = storedAgent(r.agentId);
  let era: Floor['era'] = 'stone';
  try {
    if (a) era = eraFor(a);
  } catch {
    // an unreadable ledger leaves the floor at stone
  }
  return {
    id: o.id,
    repo: r.repo,
    kind: o.kind,
    refs: o.refs,
    title: o.title ?? job.title,
    at: o.at ?? iso(),
    era,
    size: sizeFor(o.lines),
    lines: o.lines,
    claude: r.model.startsWith('claude'),
    founding: false,
    url: o.url,
    earned: { jobId: job.id, runId: r.id, agentId: r.agentId, firmId: r.firmId, state: o.state, reverted: false },
  };
}

/** Lays a floor once: a floor of that id already laid is updated in place. */
function lay(towerId: string, floor: Floor): Floor {
  const had = earnedFloors(towerId).some((f) => f.id === floor.id);
  const laid = had ? (updateEarnedFloor(floor.id, floor) as Floor) : layEarnedFloor(towerId, floor);
  record('floor.laid', { jobId: floor.earned?.jobId, runId: floor.earned?.runId, towerId, floor: laid, size: laid.size });
  emit('floor.laid', { towerId, floor: laid });
  return laid;
}

/** The job's floor on the repo tower and on the agent's own tower (the sample economy, Task 21, lays them through this too). */
export function layJobFloors(r: Run, job: Job, o: Omit<Parameters<typeof floorOf>[2], 'id'>): Floor {
  const floor = lay(repoTowerId(r.repo), floorOf(r, job, { ...o, id: repoFloorId(r.repo, job.id) }));
  lay(agentTowerId(r.agentId), floorOf(r, job, { ...o, id: agentFloorId(r.agentId, job.id) }));
  if (o.state === 'lit') {
    for (const [towerId, id] of [[repoTowerId(r.repo), floor.id], [agentTowerId(r.agentId), agentFloorId(r.agentId, job.id)]]) {
      record('floor.lit', { jobId: job.id, runId: r.id, towerId, floorId: id });
      emit('floor.lit', { towerId, floorId: id });
    }
  }
  return floor;
}

/** Lights the job's waiting floors (a merged PR), with a note on how it merged when there is one. */
function lightFloors(r: Run, jobId: string, at: string, note: string | null = null): void {
  for (const [towerId, id] of [[repoTowerId(r.repo), repoFloorId(r.repo, jobId)], [agentTowerId(r.agentId), agentFloorId(r.agentId, jobId)]]) {
    const f = earnedFloors(towerId).find((x) => x.id === id);
    if (!f?.earned) continue;
    const lit = updateEarnedFloor(id, { at, earned: { ...f.earned, state: 'lit', ...(note ? { note } : {}) } });
    record('floor.lit', { jobId, runId: r.id, towerId, floorId: id, floor: lit });
    emit('floor.lit', { towerId, floorId: id, floor: lit });
  }
}

/** Removes the job's waiting floors (a PR closed without a merge): no scar. */
function removeFloors(r: Run, jobId: string): void {
  for (const [towerId, id] of [[repoTowerId(r.repo), repoFloorId(r.repo, jobId)], [agentTowerId(r.agentId), agentFloorId(r.agentId, jobId)]]) {
    if (!earnedFloors(towerId).some((x) => x.id === id)) continue;
    removeEarnedFloor(id);
    record('floor.removed', { jobId, runId: r.id, towerId, floorId: id });
    emit('floor.removed', { towerId, floorId: id });
  }
}

/**
 * A failed inspection's scar (ruling 7): on the repo's tower only, never on
 * the agent's. Its id names the run, so a job that fails twice leaves two
 * scars and a later merge of it still lays its own floor. A failed deploy
 * after a merge (deploy-watch.ts) lays one the same way under its own id and title.
 */
export function layScar(r: Run, job: Job, lines = 0, o: { id?: string; title?: string; refs?: string[]; url?: string | null } = {}): Floor {
  const towerId = repoTowerId(r.repo);
  const floor = floorOf(r, job, {
    id: o.id ?? `${r.repo}#scar-${r.id}`,
    kind: 'commits',
    refs: o.refs ?? [r.headSha ? r.headSha.slice(0, 7) : r.id],
    url: o.url ?? null,
    lines,
    state: 'scar',
    title: o.title ?? `Failed inspection: ${job.title}`,
  });
  const laid = earnedFloors(towerId).some((f) => f.id === floor.id) ? (updateEarnedFloor(floor.id, floor) as Floor) : layEarnedFloor(towerId, floor);
  record('floor.scarred', { jobId: job.id, runId: r.id, towerId, floor: laid, size: laid.size });
  emit('floor.scarred', { towerId, floor: laid });
  return laid;
}

// ---------------------------------------------------------------- the PR body

function cell(s: string): string {
  return publicSummary(s).replace(/\|/g, '\\|').slice(0, 160);
}

/**
 * What a dependency job's PR says of Dependabot's (Dec 2): the PRs it
 * supersedes, which the city never closes itself. Null for any other job.
 */
export function dependencyNote(job: Job): string | null {
  const list = supersededList(job);
  if (!list) return null;
  return `Supersedes Dependabot's ${list} on this repo. The city does not close them: once this merges, close them yourself.`;
}

/** The PR body: the job, the bid's plan (quoted as data), the inspection table and where the ledger is. */
export function prBody(r: Run, job: Job, inspection: Inspection, note: string | null = null): string {
  const plan = bidById(r.bidId)?.plan ?? '';
  const planLines = plan
    .split('\n')
    .map((l) => publicSummary(l))
    .filter(Boolean)
    .slice(0, 40)
    .map((l) => `> ${l}`);
  const rows = inspection.checks.map((c: CheckResult) => `| ${c.name} | ${c.status} | ${cell(c.detail)} |`);
  return [
    `Palimpsest job ${job.id}${job.issue ? `\n\nCloses #${job.issue}` : ''}`,
    dependencyNote(job),
    note ? `Note: ${publicSummary(note)}` : null,
    '## Plan',
    planLines.length ? `The winning bid's plan, quoted as written:\n\n${planLines.join('\n')}` : 'No plan was recorded with the bid.',
    '## Inspection',
    `${publicSummary(inspectionSummary(inspection))}`,
    ['| Check | State | Detail |', '| :- | :- | :- |', ...rows].join('\n'),
    '## Ledger',
    `Run ${r.id} for job ${job.id} is recorded in the Palimpsest ledger on the machine that ran it (run page /api/runs/${r.id}, job page /api/jobs/${job.id}).`,
    '[palimpsest]',
  ]
    .filter((x): x is string => x !== null)
    .join('\n\n');
}

// ---------------------------------------------------------------- shipping

class Fallback {
  /**
   * `protectedMain`: GitHub refused the push because the default branch is
   * protected, so the PR is merged by the city once it is open.
   * `noteIt`: the reason is written on the run for his brief.
   */
  constructor(
    readonly why: string,
    readonly protectedMain = false,
    readonly noteIt = false,
    /** The default branch's tip the merge was rechecked on, when there was one. */
    readonly tip: string | null = null,
    /** GitHub's checks on the change were still running: the PR's merge is queued for the poll. */
    readonly queue = false,
  ) {}
}

/** The default branch's tip on GitHub now (the mirror synced first), or null when it cannot be read. */
async function defaultTip(repo: Repo, log: (t: string) => void): Promise<string | null> {
  try {
    await syncMirror(repo.fullName);
    const r = await getRunner()('git', [...ENGINE_GIT_FLAGS, '-C', mirrorDir(repo.fullName), 'rev-parse', '--verify', '--end-of-options', `refs/heads/${repo.defaultBranch}^{commit}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
    const sha = r.stdout.trim();
    return r.code === 0 && SHA.test(sha) ? sha : null;
  } catch (err) {
    log(`could not read ${repo.defaultBranch} on ${repo.fullName}: ${errText(err)}`);
    return null;
  }
}

/**
 * Merges the city's own PR on a protected default branch (push mode's gates
 * all held). Merged: the floors lit, `merge.detected` recorded and the job
 * moved from shipping to merged, as a push-mode merge is (paid then, and
 * never heard as his decision); answers the ended run. Refused (a required
 * review, a required check, anything else): a plain note on the run and in
 * the ledger, and null, so the PR waits for him as any PR does.
 */
async function mergeOwnPR(r: Run, job: Job, repo: Repo, pr: { number: number; url: string }, lines: number, log: (t: string) => void): Promise<Run | null> {
  const head = r.headSha as string;
  const subject = `${prTitle(job.title)} (#${pr.number})`;
  const body = `Palimpsest job ${job.id}, merged by the city: ${repo.defaultBranch} takes changes only through a pull request.\n\nPalimpsest-Job: ${job.id}\n`;
  let res: Awaited<ReturnType<typeof mergeCityPR>>;
  try {
    res = await mergeCityPR(repo.fullName, pr.number, head, { subject, body });
  } catch (err) {
    res = { merged: false, detail: errText(err) };
  }
  if (!res.merged) {
    const note = plain(`${repo.defaultBranch} is protected and GitHub would not merge PR #${pr.number} by itself (${res.detail.replace(/\s*\(mergePullRequest\)\s*$/, '').replace(/^GraphQL:\s*/, '')}); it waits for you`);
    log(note);
    record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note, pr: pr.number, prUrl: pr.url, at: iso() });
    return null;
  }
  let mergeSha: string | null = null;
  try {
    const s = await prState(repo.fullName, pr.number);
    if (s.state === 'MERGED') mergeSha = s.mergeCommit;
  } catch (err) {
    log(`could not read the merge of #${pr.number}: ${errText(err)}`);
  }
  const at = iso();
  const note = `merged PR #${pr.number} by itself with a ${res.style === 'squash' ? 'squash' : 'merge commit'}: ${repo.defaultBranch} is protected and takes changes only through a pull request`;
  // The change has landed on GitHub: whatever of the bookkeeping fails, the job still moves to merged.
  let floorId: string | null = null;
  try {
    const floor = layJobFloors(r, job, { kind: 'pr', refs: [`#${pr.number}`], url: pr.url, lines, state: 'lit', at });
    floorId = floor.id;
    record('merge.detected', { jobId: job.id, runId: r.id, repo: repo.fullName, pr: pr.number, prUrl: pr.url, mergeSha, mergedAt: at, size: floor.size, byCity: true, style: res.style, at });
    record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note, pr: pr.number, prUrl: pr.url, mergeSha, at });
  } catch (err) {
    log(`the merge of #${pr.number} landed, but its floors or ledger rows could not be written: ${errText(err)}`);
  }
  transition(storedJob(job.id) ?? job, 'merged', floorId ? { floorId } : {}, { prUrl: pr.url, summary: r.summary ?? undefined });
  mainMoved(repo.fullName);
  log(note);
  return { ...r, prNumber: pr.number, prUrl: pr.url, mergeSha, stage: 'done', outcome: 'merged', endedReason: null };
}

/**
 * Ships a run whose inspection passed. Returns the run as it stands after:
 * stage `waiting` with its PR, or ended `merged` (by a push, or by the
 * city's own merge of its PR on a protected default branch).
 * Throws, writing nothing more, when a gate does not hold.
 */
export async function ship(r: Run, job: Job, repoIn: Repo, inspection: Inspection, signal: AbortSignal, ctx: ShipContext = {}): Promise<Run> {
  const runRoot = runRootOf(r);
  const runLog = ctx.log ?? fileLog(runRoot);
  const log = (text: string) => runLog({ at: iso(), kind: 'engine', text: `[shipping] ${text}` });
  const stop = () => {
    if (signal.aborted) throw new Error(signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? 'Shipping was stopped.'));
    if (existsSync(paths().stop)) throw new Error('The stop file is set: nothing ships.');
  };

  // The gates, before anything is written.
  stop();
  if (inspection.runId !== r.id || inspection.jobId !== job.id) throw new Error('The inspection is not of this run.');
  if (!inspection.passed || inspection.inconclusive || !canOpenPR(inspection.checks)) throw new Error('Nothing ships without a passed inspection.');
  if (!JOB_ID.test(job.id)) throw new Error(`Bad job id ${job.id}`);
  const branch = `palimpsest/${job.id}`;
  if (r.branch !== branch) throw new Error(`The run's branch ${r.branch} is not ${branch}.`);
  const repo = getRepo(repoIn.fullName) ?? repoIn;
  if (repo.halted) throw new Error(`The market on ${repo.fullName} is halted: nothing ships.`);
  const base = r.baseSha;
  const head = r.headSha;
  if (!base || !head || !SHA.test(base) || !SHA.test(head)) throw new Error('The run has no engine commit to ship.');

  const shipDir = await shipClone(r, { repo });
  await checkTrailers(shipDir, base, head, job.id);
  const lines = await changedLines(shipDir, base, head);
  const url = await pushTarget(repo);

  // 1. The city's branch, at exactly the inspected sha.
  stop();
  await pushBranch(shipDir, r, repo, url, branch, log, stop);
  log(`pushed ${head.slice(0, 7)} to ${branch}`);

  // 2. Push mode, only past every gate (ruling 23: no push mode while a test or build command is missing;
  //    and only a Claude review may be the gate a change merges itself past).
  const checks = repo.checks;
  const hasChecks = !!checks?.test && !!checks?.build;
  const clean = inspection.pushable && canPush(inspection.checks);
  const claudeReview = claudeReviewed(inspection.reviewerModel);
  // A major dependency update (Dec 2) may break what no check covers: push mode never merges one by itself.
  const dep = storedJob(job.id) ?? job;
  const majorDependency = isDependencyJob(dep) && dep.dependency?.bump !== 'patch' && dep.dependency?.bump !== 'minor';
  // A graduate of the Institute works in its sheltered lane (Dec 2): its change always waits for him.
  const worker = storedAgent(r.agentId);
  // A worker not on record fails closed: it is treated as a graduate.
  const graduate = !worker || isGraduateAgent(worker);
  const pushGate = repo.pushMode && clean && hasChecks && claudeReview && !majorDependency && !graduate;
  let note: string | null = null;
  if (repo.pushMode && !pushGate) {
    note = graduate
      ? worker
        ? 'the change is the work of a graduate of the Institute, which the city never merges by itself; this change goes up as a PR and waits for you'
        : 'the agent that made the change is not on record, so the city does not merge it by itself; this change goes up as a PR and waits for you'
      : majorDependency
      ? 'a major dependency update is never merged by the city itself; this change goes up as a PR and waits for you'
      : !hasChecks
      ? 'push mode waits for a test and a build command; this change goes up as a PR'
      : !clean
        ? 'the inspection was not clean enough to push; this change goes up as a PR'
        : `reviewed by ${inspection.reviewerModel ?? 'a model not on record'}, not a Claude model; only a Claude review can merge a change by itself, so this change goes up as a PR and waits for you`;
    log(note);
    if (hasChecks && clean && !claudeReview) record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note, at: iso() });
  }
  // A default branch that takes changes only through a pull request: past the same gates, the city
  // opens the PR and merges it itself, as push mode would have merged it.
  let mergeIt = false;
  // The default branch's tip the change was checked on: the inspection's base, or the tip push mode rechecked.
  let checkedTip: string | null = null;
  // A red PR is never merged by the city: GitHub's checks on the head come first (ci-gate.ts). Red holds
  // the change for him; checks still running, or a repo whose checks may not have reported yet, queue it.
  let queue = false;
  let expects = false;
  let held: string | null = null;
  if (pushGate) {
    expects = await expectsChecks(repo.fullName, base);
    const t = Date.now();
    const gate = await ciGate(repo.fullName, head, { since: t, now: t, expects, branch: repo.defaultBranch });
    if (gate.verdict === 'hold') held = gate.why;
    else if (gate.note) mainRed(r, repo, gate.note, log);
    else if (gate.verdict === 'wait' || expects) queue = true;
  }
  if (held) {
    note = plain(`${held}; this change goes up as a PR and waits for you`);
    log(note);
    record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note, at: iso() });
  } else if (queue) {
    checkedTip = base;
    note = 'the city merges this PR itself once its checks pass on GitHub';
    log(note);
  }
  const go = pushGate && !held && !queue;
  if (go && knownProtected(repo)) {
    mergeIt = true;
    checkedTip = base;
    note = `${repo.defaultBranch} is protected, so push mode opens a PR and merges it`;
    log(`${note} (found ${repo.protectedBranch?.at ?? 'earlier'})`);
  } else if (go) {
    const out = await pushMode(r, job, repo, url, lines, runLog, log, stop, signal, ctx);
    if (!(out instanceof Fallback)) return out;
    note = out.why;
    mergeIt = out.protectedMain;
    queue = out.queue;
    checkedTip = out.tip;
    log(`${out.why}; this change goes up as a PR`);
    if (out.noteIt) record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note: plain(`${out.why}; this change goes up as a PR`), at: iso() });
  }

  // 3. PR mode.
  stop();
  let pr: { number: number; url: string };
  try {
    pr = await createPR(repo.fullName, { head: branch, base: repo.defaultBranch, title: job.title, body: prBody(r, job, inspection, note) });
  } catch (err) {
    await deleteCityBranch(shipDir, runRoot, url, branch, log);
    throw err;
  }
  const at = iso();
  record('pr.opened', { runId: r.id, jobId: job.id, repo: repo.fullName, number: pr.number, url: pr.url, branch, headSha: head, at });

  if (queue && checkedTip) queueMerge(r, job, repo, pr, checkedTip, Date.parse(at), expects);
  // Held at ship time for red CI: final, so no later act (the school's self-merge) merges it.
  if (held && note) record('merge.held', { runId: r.id, jobId: job.id, repo: repo.fullName, pr: pr.number, prUrl: pr.url, why: note, at: iso() });
  if (mergeIt) {
    stop();
    // The city merges only what was checked: the change on the tip the checks ran on. A main that moved
    // since makes a combination nobody tested, so that PR waits for him.
    const now = await defaultTip(repo, log);
    if (checkedTip && now === checkedTip) {
      // GitHub's checks once more, now the PR is open: red holds it, still running queues it.
      const t = Date.now();
      const gate = await ciGate(repo.fullName, head, { since: t, now: t, expects: false, branch: repo.defaultBranch });
      if (gate.verdict === 'merge') {
        if (gate.note) mainRed(r, repo, gate.note, log, pr);
        const merged = await mergeOwnPR(r, job, repo, pr, lines, log);
        if (merged) return merged;
      } else if (gate.verdict === 'wait') queueMerge(r, job, repo, pr, checkedTip, t, false);
      else {
        const why = plain(`${gate.why}; the PR waits for you`);
        log(why);
        record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note: why, pr: pr.number, prUrl: pr.url, at: iso() });
      }
    } else {
      const why = `${repo.defaultBranch} moved since the checks ran, so the change waits for you`;
      log(`${why} (checked on ${checkedTip?.slice(0, 7) ?? 'an unknown tip'}, now ${now?.slice(0, 7) ?? 'unreadable'})`);
      record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note: why, pr: pr.number, prUrl: pr.url, checkedTip, tip: now, at: iso() });
    }
  }
  // The PR waits on him: the master's guess is written down before he decides (Phase 4 ruling 15), and never stops the PR.
  notePending(storedJob(job.id) ?? job, { ...r, prNumber: pr.number, prUrl: pr.url }, Date.now(), inspection);
  const floor = layJobFloors(r, job, { kind: 'pr', refs: [`#${pr.number}`], url: pr.url, lines, state: 'waiting', at });
  transition(storedJob(job.id) ?? job, 'waiting', { floorId: floor.id });
  log(`opened ${pr.url}`);
  return { ...r, prNumber: pr.number, prUrl: pr.url, stage: 'waiting' };
}

type Merged = Run;

/**
 * Notes, on the run his brief reads, the checks the city merged past because
 * they fail on the base branch too (ci-gate.ts): not the change's, but his
 * to know about. Once per run and set of checks.
 */
function mainRed(r: Run, repo: Repo, what: string, log: (t: string) => void, pr: { number: number; url: string } | null = null): void {
  const note = plain(`merged past red checks that are not the change's: ${what}`);
  if (query({ kind: 'run.note', runId: r.id }).some((e) => (e.data as { note?: unknown }).note === note)) return;
  log(note);
  record('run.note', { runId: r.id, jobId: r.jobId, repo: repo.fullName, note, ...(pr ? { pr: pr.number, prUrl: pr.url } : {}), at: iso() });
}

/** What gh says of a PR already in GitHub's merge queue. */
const MERGE_QUEUED = /already (?:queued|enqueued|in the merge queue)|added to the merge queue|queued to merge/i;

/** A merge the city queued for the PR poll: it waits for GitHub's checks on the PR. */
interface QueuedMerge {
  pr: number;
  prUrl: string;
  checkedTip: string;
  expects: boolean;
  since: number;
}

function queueMerge(r: Run, job: Job, repo: Repo, pr: { number: number; url: string }, checkedTip: string, since: number, expects: boolean): void {
  record('merge.queued', { runId: r.id, jobId: job.id, repo: repo.fullName, pr: pr.number, prUrl: pr.url, headSha: r.headSha, checkedTip, expects, since, at: iso() });
}

/** The run's queued merge, when it has one that was neither held nor done. */
function queuedMerge(r: Run): QueuedMerge | null {
  const q = query({ kind: 'merge.queued', runId: r.id, last: true })[0];
  if (!q) return null;
  if (query({ kind: 'merge.held', runId: r.id }).some((h) => h.id > q.id)) return null;
  const d = q.data as Partial<QueuedMerge>;
  if (typeof d.pr !== 'number' || typeof d.checkedTip !== 'string' || typeof d.since !== 'number') return null;
  return { pr: d.pr, prUrl: typeof d.prUrl === 'string' ? d.prUrl : '', checkedTip: d.checkedTip, expects: d.expects !== false, since: d.since };
}

/**
 * A queued merge, at the PR poll: while GitHub's checks on the PR's head
 * still run it waits; once they pass, and main is still the tip the change
 * was checked on and the PR's head the inspected one, the city merges it
 * (paid, never heard as his decision). Red checks, checks still running
 * after 30 minutes, a moved main or head, or GitHub refusing the merge hold
 * it for him with a note. Nothing while the repo is halted or the stop file
 * is set.
 */
async function tryQueuedMerge(r: Run, s: PRState, now: number): Promise<void> {
  const q = queuedMerge(r);
  const repo = getRepo(r.repo);
  if (!q || !repo || repo.halted || existsSync(paths().stop) || !r.headSha) return;
  const log = (text: string) => fileLog(runRootOf(r))({ at: iso(), kind: 'engine', text: `[shipping] ${text}` });
  const hold = (why: string) => {
    const note = plain(`${why}; the PR waits for you`);
    record('merge.held', { runId: r.id, jobId: r.jobId, repo: r.repo, pr: q.pr, prUrl: q.prUrl, why: note, at: iso(now) });
    record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note, pr: q.pr, prUrl: q.prUrl, at: iso(now) });
    log(note);
  };
  if (s.headRefOid !== r.headSha) return hold(`the head of PR #${q.pr} moved from the inspected ${r.headSha.slice(0, 7)}`);
  const gate = await ciGate(r.repo, r.headSha, { since: q.since, now, expects: q.expects, branch: repo.defaultBranch });
  if (gate.verdict === 'wait') return;
  if (gate.verdict === 'hold') return hold(gate.why ?? 'CI failed');
  if (gate.note) mainRed(r, repo, gate.note, log, { number: q.pr, url: q.prUrl });
  const tip = await defaultTip(repo, log);
  if (tip !== q.checkedTip) return hold(`${repo.defaultBranch} moved since the checks ran`);
  const job = storedJob(r.jobId);
  const subject = `${prTitle(job?.title ?? 'Palimpsest change')} (#${q.pr})`;
  const body = `Palimpsest job ${r.jobId}, merged by the city once its checks passed.\n\nPalimpsest-Job: ${r.jobId}\n`;
  let res: Awaited<ReturnType<typeof mergeCityPR>>;
  try {
    res = await mergeCityPR(r.repo, q.pr, r.headSha, { subject, body });
  } catch (err) {
    res = { merged: false, detail: errText(err) };
  }
  // GitHub took it into its merge queue: the merge is in flight, so it waits for the next poll.
  if (!res.merged && MERGE_QUEUED.test(res.detail)) return;
  if (!res.merged) return hold(`GitHub would not merge PR #${q.pr} by itself (${res.detail.replace(/\s*\(mergePullRequest\)\s*$/, '').replace(/^GraphQL:\s*/, '')})`);
  const after = await prState(r.repo, q.pr);
  if (after.state !== 'MERGED') return;
  await merged(r, after, { style: res.style });
  mainMoved(r.repo, now);
  record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note: `merged PR #${q.pr} by itself once its checks passed`, pr: q.pr, prUrl: q.prUrl, at: iso() });
}

async function pushMode(
  r: Run,
  job: Job,
  repo: Repo,
  url: string,
  lines: number,
  runLog: (line: RunLogLine) => void,
  log: (t: string) => void,
  stop: () => void,
  signal: AbortSignal,
  ctx: ShipContext,
): Promise<Merged | Fallback> {
  const runRoot = runRootOf(r);
  const head = r.headSha as string;
  const def = repo.defaultBranch;
  const target = `refs/heads/${def}`;
  for (let attempt = 1; attempt <= PUSH_TRIES; attempt++) {
    stop();
    // The newest default branch, then a fresh clone of it: the inspected clone's tree was written by head code.
    await syncMirror(repo.fullName);
    const ship = await shipClone(r, { fresh: true, repo });
    const fmt = await engineGit(ship, ['check-ref-format', target]);
    if (fmt.code !== 0 || def.startsWith('-')) throw new Error(`Bad default branch ${def}`);
    const tip = await gitOk(ship, ['rev-parse', '--verify', `refs/remotes/origin/${def}^{commit}`]);
    await gitOk(ship, [...SAFE, 'checkout', '--quiet', '--detach', tip]);
    const msg = `Merge ${`palimpsest/${job.id}`}: ${job.title.replace(/\s+/g, ' ').trim().slice(0, 200)}\n\nPalimpsest-Job: ${job.id}\n`;
    const merge = await engineGit(ship, [...SAFE, ...AUTHOR, 'merge', '--quiet', '--no-ff', '--no-verify', '--no-edit', '-m', msg, head]);
    if (merge.code !== 0) {
      await engineGit(ship, ['merge', '--abort']);
      return new Fallback(`the change does not merge cleanly into ${def}`);
    }
    const mergeSha = await gitOk(ship, ['rev-parse', '--verify', 'HEAD^{commit}']);
    const parents = (await gitOk(ship, ['rev-list', '--parents', '-n', '1', mergeSha])).split(' ');
    if (parents.length !== 3 || parents[1] !== tip || parents[2] !== head) throw new Error('The merge commit is not the default branch plus the inspected change.');
    record('run.note', { runId: r.id, jobId: job.id, repo: repo.fullName, note: `merge ${mergeSha} recorded for push mode`, mergeSha, internal: true, at: iso() });
    log(`merged ${head.slice(0, 7)} into ${def} at ${mergeSha.slice(0, 7)}; rechecking`);

    // The recheck: install (registries only), then the test and the build (nothing reachable), under the tool profile.
    await (ctx.reap ?? reapRun)(runRoot);
    stop();
    if (!wipeScratch(runRoot, log)) return new Fallback('the scratch folders could not be emptied before the recheck after the merge');
    const rctx: RunContext = { runId: r.id, runRoot, dir: ship, log: runLog, signal, side: 'head', ...(ctx.egress ? { egress: ctx.egress } : {}) };
    const install = await (ctx.installDeps ?? defaultInstallDeps)(rctx, repo);
    ctx.egress?.setStage('checks', []);
    record('check.done', { runId: r.id, jobId: job.id, check: install, recheck: true });
    stop();
    if (install.status === 'fail') return new Fallback(`the install failed after the merge with ${def}`);
    for (const name of ['test', 'build'] as const) {
      const c = await recheck(rctx, name, repo.checks?.[name] as string, checkCapMs(name, latestBaseline(repo.fullName)));
      record('check.done', { runId: r.id, jobId: job.id, check: c, recheck: true });
      stop();
      if (c.status !== 'pass') return new Fallback(`the ${name} failed after the merge with ${def}`);
    }

    // HEAD must still be the merge the engine made (a check must not have moved it).
    const now = await engineGit(ship, ['rev-parse', '--verify', 'HEAD^{commit}']);
    if (now.code !== 0 || now.stdout.trim() !== mergeSha) {
      await deleteCityBranch(ship, runRoot, url, `palimpsest/${job.id}`, log);
      throw new Error(`HEAD in the ship clone moved from the recorded merge ${mergeSha.slice(0, 7)} during the recheck: nothing is pushed.`);
    }

    // GitHub's checks on the change, read again after the recheck: red or still running, nothing is pushed.
    const t = Date.now();
    const gate = await ciGate(repo.fullName, head, { since: t, now: t, expects: false, branch: def });
    if (gate.verdict === 'merge' && gate.note) mainRed(r, repo, gate.note, log);
    if (gate.verdict === 'hold') return new Fallback(plain(gate.why ?? 'CI failed'), false, true);
    if (gate.verdict === 'wait') return new Fallback('its checks were still running on GitHub, so the city merges the PR once they pass', false, false, tip, true);

    stop();
    const res = await push(ship, runRoot, url, [`${mergeSha}:${target}`], [target]);
    if (res.ok) {
      const at = iso();
      record('pushed', { runId: r.id, jobId: job.id, repo: repo.fullName, branch: def, mergeSha, headSha: head, at });
      const floor = layJobFloors(r, job, { kind: 'commits', refs: [mergeSha.slice(0, 7)], url: `https://github.com/${repo.fullName}/commit/${mergeSha}`, lines, state: 'lit', at });
      transition(storedJob(job.id) ?? job, 'merged', { floorId: floor.id }, { summary: r.summary ?? undefined });
      log(`pushed ${mergeSha.slice(0, 7)} to ${def}`);
      mainMoved(repo.fullName);
      // A direct push went through: the default branch is not protected (any more).
      if (repo.protectedBranch) forgetProtected(repo.fullName, log);
      // The default branch holds the change now: the city's branch has done its work.
      await deleteCityBranch(ship, runRoot, url, `palimpsest/${job.id}`, log);
      return { ...r, mergeSha, stage: 'done', outcome: 'merged', endedReason: null };
    }
    log(`the push to ${def} was ${res.rejected ? 'rejected' : 'not made'} (try ${attempt} of ${PUSH_TRIES}): ${res.detail}`);
    if (res.protected) {
      // GitHub takes changes to this branch only through a pull request: no retry, and the next ship goes straight there.
      rememberProtected(repo.fullName, def, res.rule ?? 'the branch is protected', log);
      return new Fallback(`${def} is protected (${plain(res.rule ?? 'the branch is protected')}), so push mode opens a PR and merges it`, true, false, tip);
    }
    // A repository rule that is not about pull requests (signatures, a secret): trying again cannot help, and it is no protection to remember.
    if (res.ruled) return new Fallback(plain(`GitHub refused the push to ${def} under a repository rule (${res.rule ?? 'a repository rule'})`), false, true);
    // Not refused, just failed (the network, a timeout): the finished work still goes up as a PR.
    if (!res.rejected) return new Fallback(plain(`the push to ${def} failed (${res.detail.slice(0, 200)})`), false, true);
  }

  // Refused twice because the default branch moved under it: the work is not thrown away, it waits as a PR.
  return new Fallback(`${def} moved twice while the city pushed`, false, true);
}

// ---------------------------------------------------------------- Dec 3: a refreshed PR (pr-update.ts)

/**
 * Pushes a refresh's merge commit to the PR's own branch
 * (`palimpsest/<jobId>`), by sha, from a fresh ship clone. Its parents must
 * be exactly the head the PR stands at (`previousHead`) and the default
 * branch's tip (`mainTip`), and every commit it brings beside the default
 * branch must carry the job's trailer. The push is a fast-forward of the
 * PR's branch, never forced: a branch someone else moved meanwhile refuses
 * it, and nothing lands. Nothing on a halted repo or with the stop file set.
 */
export async function pushRefresh(r: Run, repoIn: Repo, o: { previousHead: string; mainTip: string; signal: AbortSignal; log: (line: RunLogLine) => void }): Promise<void> {
  const log = (text: string) => o.log({ at: iso(), kind: 'engine', text: `[refresh] ${text}` });
  const stop = () => {
    if (o.signal.aborted) throw new Error(o.signal.reason instanceof Error ? o.signal.reason.message : String(o.signal.reason ?? 'The refresh was stopped.'));
    if (existsSync(paths().stop)) throw new Error('The stop file is set: nothing is pushed.');
  };
  stop();
  if (!JOB_ID.test(r.jobId)) throw new Error(`Bad job id ${r.jobId}`);
  const branch = `palimpsest/${r.jobId}`;
  if (r.branch !== branch) throw new Error(`The run's branch ${r.branch} is not ${branch}.`);
  const repo = getRepo(repoIn.fullName) ?? repoIn;
  if (repo.halted) throw new Error(`The market on ${repo.fullName} is halted: nothing is pushed.`);
  const head = r.headSha;
  if (!head || !SHA.test(head) || !SHA.test(o.previousHead) || !SHA.test(o.mainTip)) throw new Error('The refresh has no merge commit to push.');
  const shipDir = await shipClone(r, { fresh: true, repo });
  const parents = (await gitOk(shipDir, ['rev-list', '--parents', '-n', '1', head])).split(' ');
  if (parents.length !== 3 || parents[1] !== o.previousHead || parents[2] !== o.mainTip) throw new Error('The merge commit is not the PR head plus the default branch.');
  await checkTrailers(shipDir, o.mainTip, head, r.jobId);
  stop();
  // The same push the dependency refresh makes (refresh.ts): the city's own branch, by sha, as a fast-forward.
  const res = await pushCityBranch(repo, runRootOf(r), shipDir, head, branch);
  if (!res.ok) throw new Error(res.rejected ? `GitHub refused it, so the branch moved or is protected (${plain(res.detail)})` : plain(res.detail));
  log(`pushed ${head.slice(0, 7)} to ${branch}, on top of ${o.previousHead.slice(0, 7)}`);
}

/** Remembers that the repo's default branch is protected, so push mode goes straight to the PR and its merge. */
function rememberProtected(fullName: string, branch: string, detail: string, log: (t: string) => void): void {
  try {
    updateRepoMarket(fullName, { protectedBranch: { branch, at: iso(), detail: plain(detail).slice(0, 200) } });
    log(`${branch} on ${fullName} is protected; push mode will open a PR and merge it from now on`);
  } catch (err) {
    log(`could not remember that ${branch} is protected: ${errText(err)}`);
  }
}

function forgetProtected(fullName: string, log: (t: string) => void): void {
  try {
    updateRepoMarket(fullName, { protectedBranch: null });
    log(`a direct push went through, so the default branch of ${fullName} is no longer taken for protected`);
  } catch (err) {
    log(`could not clear the protected branch of ${fullName}: ${errText(err)}`);
  }
}

/** A push-mode recheck, its log kept apart from the inspection's own log of that check. */
async function recheck(ctx: RunContext, name: Extract<CheckName, 'test' | 'build'>, command: string, capMs: number): Promise<CheckResult> {
  const dir = join(ctx.runRoot, 'inspection');
  const kept = join(dir, `${name}.log`);
  const aside = join(dir, `${name}.inspection.log`);
  const had = existsSync(kept);
  if (had) renameSync(kept, aside);
  try {
    const c = await runCheck(ctx, name, command, ctx.log, { capMs });
    const out = join(dir, `recheck-${name}.log`);
    if (existsSync(kept)) {
      rmSync(out, { force: true });
      renameSync(kept, out);
    }
    return { ...c, logPath: c.logPath ? out : null };
  } finally {
    if (had) renameSync(aside, kept);
  }
}

// ---------------------------------------------------------------- the PR poll

const lastPoll = new Map<string, number>();

/**
 * What the PR poll tells the refresh of stale dependency PRs (refresh.ts installs these as it loads): a waiting
 * PR GitHub reports as conflicting with its base, and a city PR that merged (another waiting dependency PR on the
 * same lockfile may now conflict). Neither waits: the refresh runs on its own, one at a time.
 */
export interface RefreshHooks {
  /** What GitHub says of a waiting PR's mergeability, each time the poll reads it. */
  polled?: (r: Run, mergeable: PRState['mergeable']) => void;
  conflicted?: (r: Run) => void;
  merged?: (r: Run) => void;
}
let refreshHooks: RefreshHooks = {};

export function setRefreshHooks(h: RefreshHooks): void {
  refreshHooks = h;
}
const lastWatch = new Map<string, number>();
/**
 * Floors whose follow-up window was already read closed (a read at or after
 * mergedAt + FOLLOWUP_DAYS found no fix): the answer cannot change, so they
 * are not read for a follow-up again. Kept in memory; a restart rereads once.
 */
const settledFollowups = new Set<string>();

/**
 * A merge into `repo`'s default branch was just seen (his or the city's):
 * its other waiting PRs are asked about on the next pass, and at the fresh
 * pace for a while, since the merge may have left them conflicting.
 */
function mainMoved(repo: string, now: number = Date.now()): void {
  noteMainMoved(repo, now);
  for (const r of listRuns({ repo })) if (r.stage === 'waiting' && r.outcome === null) lastPoll.delete(r.id);
}

/** Forgets the poll and watch pacing (tests). */
export function resetShipping(): void {
  lastPoll.clear();
  lastWatch.clear();
  settledFollowups.clear();
  resetPrUpdate();
}

/** Moves a job left waiting (or halted while waiting, ruling 30) to `to`. */
function settleWaitingJob(jobId: string, to: 'merged' | 'closed', patch: Partial<Job>, note: { prUrl?: string; summary?: string }): void {
  let j = storedJob(jobId);
  if (!j) return;
  if (j.status === 'halted' && j.haltedFrom === 'waiting') j = transition(j, 'waiting');
  if (j.status === 'waiting') transition(j, to, patch, note);
}

/**
 * The commit that brought the run's change into the default branch, when gh
 * names none: the newest commit whose parents include the head the city
 * pushed (a merge), the head itself (a fast-forward), or one carrying the
 * job's trailer (a squash or a rebase keeps the commit messages).
 */
async function findMergeSha(r: Run, repo: Repo, o: { sync?: boolean } = {}): Promise<string | null> {
  // With his own commits on top, the head that merged is his last one, not the city's.
  const head = r.hisChanges?.headRefOid ?? r.headSha;
  if (!head) return null;
  const trailer = new RegExp(`^Palimpsest-Job: ${r.jobId.replace(/[.]/g, '\\.')}$`, 'm');
  const commits = await recentCommits(repo.fullName, repo.defaultBranch, '', { sync: o.sync, limit: 2000 });
  // Newest first. The head itself is tested before any parent: a merge commit names the head as a
  // second (or later) parent and is newer than it, while an ordinary commit laid on a fast-forwarded
  // head names it as its first parent and must not be taken for the merge.
  const hit = commits.find((c) => c.sha === head || c.parents.slice(1).includes(head) || trailer.test(c.body));
  return hit?.sha ?? null;
}

/** The committer GitHub names on commits made in its web interface. */
const WEB_FLOW = 'web-flow';

/** What he calls a PR he finished himself: every commit on top of the city's head is his. */
export const HIS_CHANGES_NOTE = 'merged with his changes';

/**
 * The commits on a merged PR after the head the city pushed, when every one
 * of them is authored by his GitHub login (the account gh is signed in as),
 * committed by him or by GitHub's web-flow, and the last is the head that merged; null otherwise (someone else's
 * commit, an author GitHub cannot name, a rewritten history).
 */
async function hisCommitsOnTop(r: Run, s: PRState): Promise<string[] | null> {
  if (!r.prNumber || !r.headSha || !s.headRefOid) return null;
  const commits = await prCommits(r.repo, r.prNumber);
  const at = commits.findIndex((c) => c.sha === r.headSha);
  if (at < 0) return null;
  const extra = commits.slice(at + 1);
  if (extra.length === 0 || extra[extra.length - 1].sha !== s.headRefOid) return null;
  const me = (await viewerLogin()).toLowerCase();
  // The author must be him and so must the committer (or GitHub's own web-flow, for his edits and
  // merges on github.com): an author is linked by email alone, which anyone can put on a commit.
  const his = extra.every((c) => c.author.toLowerCase() === me && (c.committer.toLowerCase() === me || c.committer.toLowerCase() === WEB_FLOW));
  return his ? extra.map((c) => c.sha) : null;
}

async function merged(r0: Run, s: PRState, city: { style: 'squash' | 'merge' } | null = null): Promise<void> {
  let r = r0;
  const repo = getRepo(r.repo);
  const def = repo?.defaultBranch ?? 'main';
  // He may finish a city PR himself: extra commits all authored by his own login still count as the
  // city's merge (paid, floors lit with a note). Anyone else's commit makes it merged with changes.
  let his: string[] | null = null;
  if (s.headRefOid !== r.headSha && s.baseRefName === def) his = await hisCommitsOnTop(r, s);
  if (his && s.headRefOid) r = { ...r, hisChanges: { headRefOid: s.headRefOid, commits: his } };
  // What merged must be what the city pushed (or that plus his own commits), into the default branch;
  // otherwise it is not the city's work to pay for.
  if ((s.headRefOid !== r.headSha && !his) || s.baseRefName !== def) {
    const changes = { headRefOid: s.headRefOid, baseRefName: s.baseRefName, mergeSha: s.mergeCommit };
    const why = s.headRefOid !== r.headSha
      ? `merged with changes: the PR head was ${s.headRefOid?.slice(0, 7) ?? 'unknown'}, not the inspected ${r.headSha?.slice(0, 7)}`
      : `merged with changes: merged into ${s.baseRefName ?? 'an unknown branch'}, not ${def}`;
    removeFloors(r, r.jobId);
    finishWaitingRun(r.id, 'closed', `The PR was ${why}.`, { mergedWithChanges: changes });
    record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note: why, pr: r.prNumber, prUrl: r.prUrl, ...changes, at: iso() });
    settleWaitingJob(r.jobId, 'closed', { floorId: null }, {});
    return;
  }
  let mergeSha = s.mergeCommit;
  if (!mergeSha && repo) {
    try {
      mergeSha = await findMergeSha(r, repo);
    } catch (err) {
      console.warn(`palimpsest: could not find the merge of ${r.repo}#${r.prNumber}: ${errText(err)}`);
    }
  }
  const at = s.mergedAt ?? iso();
  const floor = earnedFloors(repoTowerId(r.repo)).find((f) => f.id === repoFloorId(r.repo, r.jobId));
  record('merge.detected', { jobId: r.jobId, runId: r.id, repo: r.repo, pr: r.prNumber, prUrl: r.prUrl, mergeSha, mergedAt: at, size: floor?.size ?? null, withHisChanges: his !== null, ...(city ? { byCity: true, style: city.style } : {}), at: iso() });
  if (his) {
    record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note: `${HIS_CHANGES_NOTE}: ${his.length} commit${his.length === 1 ? '' : 's'} of his on top of ${r.headSha?.slice(0, 7)}`, pr: r.prNumber, prUrl: r.prUrl, headRefOid: s.headRefOid, commits: his, at: iso() });
  }
  lightFloors(r, r.jobId, at, his ? HIS_CHANGES_NOTE : null);
  finishWaitingRun(r.id, 'merged', null, { mergeSha, ...(r.hisChanges ? { hisChanges: r.hisChanges } : {}), refresh: null });
  settleWaitingJob(r.jobId, 'merged', {}, { prUrl: r.prUrl ?? undefined, summary: r.summary ?? undefined });
  try {
    refreshHooks.merged?.(r);
  } catch (err) {
    console.warn(`palimpsest: the refresh after ${r.repo}#${r.prNumber} merged did not start: ${errText(err)}`);
  }
}

/** What a run whose PR he closed without merging ends with. */
export const PR_CLOSED_REASON = 'The PR was closed without a merge.';

function closed(r: Run): void {
  removeFloors(r, r.jobId);
  finishWaitingRun(r.id, 'closed', PR_CLOSED_REASON);
  settleWaitingJob(r.jobId, 'closed', { floorId: null }, {});
}

/**
 * Asks GitHub about every run waiting on its PR, each at most every PR_POLL_MS
 * (45 s): a merge records `merge.detected`, lights the floors and resolves
 * the job (paid through `job.changed` to `merged`); a close removes the
 * waiting floors and closes the job, with no scar and no payment. A job
 * whose issue closed meanwhile is settled here too.
 */
export async function pollPRs(now: number = Date.now()): Promise<void> {
  const live = new Set(liveRunIds());
  const waiting = listRuns().filter((r) => r.stage === 'waiting' && r.outcome === null && !!r.prNumber && !live.has(r.id));
  const hot = (r: Run) => {
    const at = mainMovedAt(r.repo);
    return at !== null && now - at < MAIN_MOVED_HOT_MS;
  };
  for (const r of prsToPoll(waiting, lastPoll, now, hot)) {
    lastPoll.set(r.id, now);
    if (!r.prNumber) continue;
    try {
      const s = await prState(r.repo, r.prNumber);
      if (s.state === 'MERGED') {
        await merged(r, s);
        mainMoved(r.repo, now);
      } else if (s.state === 'CLOSED') closed(r);
      else {
        await tryQueuedMerge(r, s, now);
        refreshHooks.polled?.(r, s.mergeable);
        // Another merge rewrote what this PR changes (a lockfile, Dec 3): a dependency PR is refreshed onto its base.
        // Only while its head is still the one the city pushed; his own commits on it are his to sort out.
        if (s.mergeable === 'CONFLICTING' && s.headRefOid === r.headSha) refreshHooks.conflicted?.(r);
        // Dec 3: any other city PR another merge left conflicting is marked for the city to bring up to date
        // (pr-update.ts). GitHub works mergeability out lazily after the base moves: on a repo whose main just moved,
        // an UNKNOWN is asked again on the next pass.
        noteMergeable(r, s.mergeable, now);
        if (s.mergeable === 'UNKNOWN' && hot(r)) lastPoll.delete(r.id);
      }
    } catch (err) {
      console.warn(`palimpsest: could not read ${r.repo}#${r.prNumber}: ${errText(err)}`);
    }
  }
}

// ---------------------------------------------------------------- follow-up fixes (ruling 9)

/** How long after a city merge a fix of his into the same files counts as a follow-up. */
export const FOLLOWUP_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A subject that says it fixes something: fix, fixes, fixed, as a word. */
const FIX_SUBJECT = /\bfix(es|ed)?\b/i;
/** The subject git or GitHub gives a merge of one of the city's `palimpsest/*` branches. */
const CITY_MERGE_SUBJECT = new RegExp(
  `^Merge (?:pull request #\\d+ from [^\\s/]+/${CITY_BRANCH}|branch '(?:origin/)?${CITY_BRANCH}|remote-tracking branch '[^'/]+/${CITY_BRANCH})`,
);

type LogCommit = Awaited<ReturnType<typeof recentCommits>>[number];

/**
 * The commits a merge of a city branch brought in beside the main line:
 * everything reachable from such a merge's second (and later) parents and
 * not from the branch's first-parent line, as far as `commits` reaches.
 */
function cityBranchSide(commits: LogCommit[]): Set<string> {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const named = new Set(commits.flatMap((c) => c.parents));
  const tip = commits.find((c) => !named.has(c.sha));
  const mainLine = new Set<string>();
  for (let c = tip; c && !mainLine.has(c.sha); c = bySha.get(c.parents[0] ?? '')) mainLine.add(c.sha);
  const side = new Set<string>();
  for (const m of commits) {
    if (m.parents.length < 2 || !CITY_MERGE_SUBJECT.test(m.subject)) continue;
    const stack = m.parents.slice(1);
    while (stack.length) {
      const sha = stack.pop() as string;
      const c = bySha.get(sha);
      if (!c || mainLine.has(sha) || side.has(sha)) continue;
      side.add(sha);
      stack.push(...c.parents);
    }
  }
  return side;
}

/**
 * The first fix of his that followed a city merge (ruling 9): among
 * `commits` (the default branch after `mergeSha`, by ancestry), the oldest
 * that is not the city's (no `Palimpsest-Job:` trailer, not a merge of a
 * `palimpsest/*` branch nor brought in by one), was made within
 * FOLLOWUP_DAYS of `mergedAt` (and not after `now`), says it fixes
 * something, and touches a file in `files`. Answers that commit and the
 * merged files it touched, or null.
 */
export async function followupOf(
  commits: LogCommit[],
  filesOf: (sha: string) => Promise<string[]>,
  mergeSha: string,
  files: string[],
  mergedAt: string,
  now: number,
): Promise<{ sha: string; files: string[] } | null> {
  const t0 = Date.parse(mergedAt);
  if (!Number.isFinite(t0) || files.length === 0) return null;
  const until = Math.min(t0 + FOLLOWUP_DAYS * DAY_MS, now);
  const merged = new Set(files);
  const side = cityBranchSide(commits);
  // git log lists the newest first; the follow-up is the first fix after the merge.
  for (const c of [...commits].reverse()) {
    if (c.sha === mergeSha || side.has(c.sha)) continue;
    if (JOB_TRAILER.test(c.body) || CITY_MERGE_SUBJECT.test(c.subject)) continue;
    if (!FIX_SUBJECT.test(c.subject)) continue;
    const at = Date.parse(c.at);
    if (!Number.isFinite(at) || at > until) continue;
    const touched = (await filesOf(c.sha)).filter((f) => merged.has(f));
    if (touched.length) return { sha: c.sha, files: [...new Set(touched)].sort() };
  }
  return null;
}

/**
 * The files a commit touched, read from the mirror with hooks and fsmonitor
 * off (`recentCommits()` carries none). A merge commit is read against its
 * first parent, so a merge names what it brought into the branch.
 */
async function mirrorFiles(fullName: string, sha: string): Promise<string[]> {
  if (!SHA.test(sha)) throw new Error(`not a commit sha: ${sha}`);
  const r = await getRunner()('git', [...ENGINE_GIT_FLAGS, '-C', mirrorDir(fullName), 'show', '--name-only', '--format=', '--diff-merges=first-parent', sha, '--'], { timeoutMs: 60_000, env: mirrorReadEnv() });
  if (r.code !== 0) throw new Error(`git show failed for ${sha.slice(0, 7)}: ${r.stderr.trim()}`);
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

/** The files the run's change touched: its recorded diff, else the merge commit as the mirror has it. */
async function mergedFiles(r: Run, mergeSha: string): Promise<string[]> {
  const diff = query({ kind: 'run.diff', runId: r.id, last: true })[0]?.data as { files?: unknown } | undefined;
  if (Array.isArray(diff?.files) && diff.files.length && diff.files.every((f) => typeof f === 'string')) return diff.files as string[];
  return mirrorFiles(r.repo, mergeSha);
}

/** When the run's change merged: its `merge.detected`, else when the run ended. */
function mergedAtOf(r: Run): string | null {
  const d = query({ kind: 'merge.detected', runId: r.id, last: true })[0]?.data as { mergedAt?: unknown } | undefined;
  return typeof d?.mergedAt === 'string' ? d.mergedAt : r.endedAt;
}

function hasFollowup(jobId: string, floorId: string): boolean {
  return query({ kind: 'merge.followup', jobId }).some((e) => (e.data as { floorId?: unknown }).floorId === floorId);
}

// ---------------------------------------------------------------- the revert watch

/** The subjects a revert of a floor's PR or merge can carry, against the exact title the city sent. */
function revertSubject(subject: string, title: string, pr: number | null): boolean {
  const t = prTitle(title);
  const plain = `Revert "${t}"`;
  return subject === plain || subject.startsWith(`${plain} (#`) || (pr !== null && (subject === `Revert "${t} (#${pr})"` || subject.startsWith(`Revert "${t} (#${pr})" (#`)));
}

/**
 * What a revert says of the change it undid (Dec 3): `declined` when he did
 * not want it (nothing broke), `broken` otherwise. He marks a decline with
 * `Palimpsest: declined` (any case, any spacing after the colon) in the
 * revert commit's message, or in the commit that merged it to the default
 * branch: GitHub's merge commit of a revert PR carries the PR's title, and a
 * squash carries its description. An unmarked revert is `broken`, as every
 * revert was before.
 */
export type RevertKind = 'declined' | 'broken';
const DECLINED_MARK = /\bpalimpsest:\s*declined\b/i;

type CommitText = { sha: string; subject: string; body: string };

/** The kind of the revert `hit`, read from it and from any commit in `after` that merged it (`hit` a parent after the first). */
export function revertKind(after: ReadonlyArray<CommitText & { parents: string[] }>, hit: CommitText): RevertKind {
  const says = (c: CommitText) => DECLINED_MARK.test(c.subject) || DECLINED_MARK.test(c.body);
  if (says(hit)) return 'declined';
  return after.some((c) => c.sha !== hit.sha && c.parents.slice(1).includes(hit.sha) && says(c)) ? 'declined' : 'broken';
}

export interface RevertRead {
  /** False when the mirror or a merge's history could not be read. */
  ok: boolean;
  /** The titles of the floors found reverted by this read. */
  reverted: string[];
  /** Why the read failed; null when it did not. */
  reason: string | null;
  /**
   * True when the thirty-minute throttle held the read back and nothing was
   * read: never a fresh clean read. A caller that needs one passes `force`.
   */
  skipped: boolean;
}

/**
 * Reads one repo with lit floors, at most every thirty minutes unless
 * `force`: syncs the mirror, then the default branch after each city merge
 * (by ancestry, `<mergeSha>..<branch>`, never by date) for a revert of it:
 * a commit whose body says `This reverts commit <mergeSha>`, or whose
 * subject is `Revert "<title>"` or GitHub's squash form
 * `Revert "<title> (#n)"`, against the exact title sent to GitHub. A merge
 * gh named no commit for is found in the history first. A hit marks the
 * floor (and the agent's) reverted and records `merge.reverted` with its
 * `kind` (`revertKind`); a `broken` one halts the repo until he clears it,
 * a `declined` one does not. A merge not reverted is read for a follow-up
 * fix (ruling 9), recorded once per floor as `merge.followup`; that never
 * halts and never scars. A floor whose follow-up window was already read
 * closed is not read for a follow-up again (it is still read for reverts).
 * A throttled read answers ok with nothing read and `skipped: true`. A
 * failed read (the mirror, or any floor's history or follow-up files)
 * answers ok false, which fails the autonomy gate closed (`mayAct`).
 */
export async function watchRevertsFor(repo: Repo, now: number = Date.now(), o: { force?: boolean } = {}): Promise<RevertRead> {
  const lit = earnedFloors(repoTowerId(repo.fullName)).filter((f) => f.earned?.state === 'lit' && !f.earned.reverted);
  if (!lit.length) return { ok: true, reverted: [], reason: null, skipped: false };
  if (!o.force && now - (lastWatch.get(repo.fullName) ?? -Infinity) < REVERT_WATCH_MS) return { ok: true, reverted: [], reason: null, skipped: true };
  lastWatch.set(repo.fullName, now);
  try {
    await syncMirror(repo.fullName);
  } catch (err) {
    const reason = `could not read ${repo.fullName} for reverts: ${errText(err)}`;
    console.warn(`palimpsest: ${reason}`);
    return { ok: false, reverted: [], reason, skipped: false };
  }
  const hits: string[] = [];
  // Only a revert of something that broke halts the repo; one he declined still costs the firm (treasury, reputation).
  const broken: string[] = [];
  const failures: string[] = [];
  for (const f of lit) {
    const e = f.earned!;
    const r = storedRun(e.runId);
    if (!r) continue;
    let mergeSha = r.mergeSha && SHA.test(r.mergeSha) ? r.mergeSha : null;
    try {
      if (!mergeSha) {
        mergeSha = await findMergeSha(r, repo, { sync: false });
        if (mergeSha && updateRun(r.id, { mergeSha })) {
          // Bookkeeping for replay (Task 18), not a note for his brief.
          record('run.note', { runId: r.id, jobId: r.jobId, repo: r.repo, note: `merge ${mergeSha} found in the history`, mergeSha, internal: true, at: iso(now) });
        }
      }
      if (!mergeSha) continue;
      const after = await recentCommits(repo.fullName, repo.defaultBranch, mergeSha, { sync: false });
      const byBody = new RegExp(`This reverts commit ${mergeSha}\\b`);
      const hit = after.find((c) => byBody.test(c.body) || revertSubject(c.subject, f.title, r.prNumber));
      if (!hit) {
        const mergedAt = mergedAtOf(r);
        if (!mergedAt || settledFollowups.has(f.id) || hasFollowup(e.jobId, f.id)) continue;
        const sha = mergeSha;
        // A failure in here (a file read) lands in `failures` below and answers ok false: the gate fails closed.
        const fix = await followupOf(after, (s) => mirrorFiles(repo.fullName, s), sha, await mergedFiles(r, sha), mergedAt, now);
        if (fix) record('merge.followup', { jobId: e.jobId, runId: e.runId, repo: repo.fullName, floorId: f.id, mergeSha, fixSha: fix.sha, files: fix.files, at: iso(now) });
        else if (now >= Date.parse(mergedAt) + FOLLOWUP_DAYS * DAY_MS) settledFollowups.add(f.id);
        continue;
      }
      for (const [towerId, id] of [[repoTowerId(repo.fullName), f.id], [agentTowerId(e.agentId), agentFloorId(e.agentId, e.jobId)]]) {
        const cur = earnedFloors(towerId).find((x) => x.id === id);
        if (cur?.earned) updateEarnedFloor(id, { earned: { ...cur.earned, reverted: true } });
      }
      const kind = revertKind(after, hit);
      const data = { jobId: e.jobId, runId: e.runId, repo: repo.fullName, floorId: f.id, mergeSha, revertSha: hit.sha, kind, at: iso(now) };
      record('merge.reverted', data);
      // Ruling 19: the pair that merged this job on its own is revoked here, before the bus hears it and
      // before the repo halts below (hooks.ts; autonomy.ts installs it, and a second call revokes nothing twice).
      noteRevert(data);
      emit('merge.reverted', data);
      hits.push(f.title);
      if (kind === 'broken') broken.push(f.title);
    } catch (err) {
      const reason = `could not read ${repo.fullName} after ${mergeSha?.slice(0, 7) ?? 'its merge'}: ${errText(err)}`;
      console.warn(`palimpsest: ${reason}`);
      failures.push(reason);
    }
  }
  if (broken.length) haltRepo(repo.fullName, `A city merge was reverted: ${broken.join('; ').slice(0, 300)}`, iso(now));
  return { ok: failures.length === 0, reverted: hits, reason: failures.length ? failures.join('; ').slice(0, 500) : null, skipped: false };
}

/** Every connected repo's revert read, each at most every thirty minutes (`watchRevertsFor`). */
export async function watchReverts(now: number = Date.now()): Promise<void> {
  for (const repo of listRepos()) await watchRevertsFor(repo, now);
}
