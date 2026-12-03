/**
 * The reviewer (Task 15): an agent of another active firm reads the
 * committed change against the job before anything ships.
 *
 * The pick: the working agents of every active firm other than the
 * worker's, highest firm reputation first (ties by firm, tower and agent
 * id), and the first whose model can take a `review` sub-lease of the
 * run's own work lease (ruling 28). A sub-lease in the run's own pool
 * needs no slot, so a review never waits on the run slots; one in another
 * pool (a local reviewer for a Claude run) needs a free slot there. When
 * the Claude pool is paused, a local reviewer is picked.
 *
 * Money (ruling 6): the call is the city's spend, charged once as a
 * credits row of kind `review` with no firm. review() moves no money to
 * the reviewer's firm; the treasury pays the reviewer's share once, on
 * `inspection.done` (Task 17).
 *
 * The diff is the agent's output: every backend's review prompt quotes it
 * as data (quote.ts), never as instructions.
 */
import { claudeReviewed } from '../../shared/market-rules.js';
import type { Agent, CheckResult, Job, ModelRef, ReviewVerdict, Run, SecondOpinion } from '../../shared/types.js';
import { chargesItself } from '../market/anthropic-api.js';
import { testResultLine } from '../market/claude.js';
import { callPaused, charge, REVIEW_ESTIMATE, type Lease } from '../market/budget.js';
import { agent as storedAgent, firm as storedFirm, listAgents, listFirms } from '../market/firms.js';
import type { Usage } from '../market/provider.js';
import { providerFor } from '../market/providers.js';
import { reputation, reputationLog } from '../market/reputation.js';
import { homeOf, siteOf, startTrip, whereIs } from '../market/trips.js';
import { lessonTexts } from '../repos.js';

/** Reviewers tried in turn when a call fails for its own reasons (not a stop). */
const MAX_TRIES = 3;

/**
 * The most diff, in characters, each backend's reviewer reads whole: below
 * every cut a prompt makes (claude.ts and the API at 200,000 characters)
 * and, for Ollama, inside the 32,768-token context its review calls ask
 * for (`num_ctx`, ollama.ts), with room for the prompt and the answer. A diff longer than a
 * reviewer's window is never handed to it cut: a padded diff could push the
 * real change past what the reviewer sees.
 */
export const REVIEW_WINDOW = { claude: 150_000, anthropic: 150_000, ollama: 80_000, mlx: 12_000 } as const;

export function reviewWindow(model: string): number {
  const prefix = model.slice(0, model.indexOf(':')) as keyof typeof REVIEW_WINDOW;
  return REVIEW_WINDOW[prefix] ?? 12_000;
}

export const TOO_LARGE = 'too large to review';

/**
 * Refusals that clear only when he acts, never with time: no usage reading
 * at all (he has not opened Claude Code since the city started) and the
 * Anthropic API backend switched off. A review turned away only for these
 * is not worth waiting for.
 */
export function lastingRefusal(r: { reason: string; detail: string }): boolean {
  return (r.reason === 'stale' && r.detail === 'No usage reading yet.') || (r.reason === 'cap' && r.detail === 'The Anthropic API backend is off.');
}

/** A model call that may not have read the whole prompt (ollama.ts `TooLargeError`): never a verdict. */
export function isTooLarge(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { tooLarge?: unknown }).tooLarge === true;
}

const ZERO: Usage = { weightedTokens: 0, seconds: 0, usd: 0, credits: 0 };

export { testResultLine };

/* ------------------------------------------------------------------ */
/* Names the change relies on                                          */
/* ------------------------------------------------------------------ */

/**
 * A quoted kebab-case string: what a roster, agent, walker, job kind or
 * route id looks like here ('dagny-hollis', 'tram-leg'). PR #13 shipped a
 * walker id, 'corin-hale', that the sample city's roster does not have.
 */
const QUOTED_ID = /(['"`])([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\1/g;

/**
 * A test file. A test often quotes an id that is meant not to exist, and
 * quotes ids from many rosters at once, so its lines are not checked and it
 * is never taken for a roster.
 */
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** Ids a pre-check looks up at most, so one diff full of strings stays cheap. */
export const MAX_NAME_IDS = 200;

/** Names the pre-check reports at most. */
export const MAX_UNFOUND = 10;

/** A name the change relies on that the engine could not find where it should be, and why. */
export interface Unfound {
  id: string;
  why: string;
}

/** The diff's added lines with the file each is in. */
function addedLines(diff: string): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) file = '';
    else if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '');
    else if (line.startsWith('+')) out.push({ file, text: line.slice(1) });
  }
  return out;
}

function quotedIds(text: string): string[] {
  return [...new Set([...text.matchAll(QUOTED_ID)].map((m) => m[2]))];
}

/** The quoted kebab-case ids of the diff's added lines, each with the number of added lines that quote it. */
export function diffIds(diff: string): Map<string, number> {
  const ids = new Map<string, number>();
  for (const l of addedLines(diff)) for (const id of quotedIds(l.text)) ids.set(id, (ids.get(id) ?? 0) + 1);
  return ids;
}

/** The number of added lines that carry `id` as a whole name, quoted or not (a CSS class, a key). */
function linesWith(diff: string, id: string): number {
  const re = new RegExp(`(?<![A-Za-z0-9_-])${id}(?![A-Za-z0-9_-])`);
  return addedLines(diff).filter((l) => re.test(l.text)).length;
}

/** HTTP header names: never a name the repository defines. */
const HEADER_NAMES = new Set([
  'accept-charset', 'accept-encoding', 'accept-language', 'accept-ranges', 'cache-control', 'content-disposition', 'content-encoding',
  'content-language', 'content-length', 'content-security-policy', 'content-type', 'if-match', 'if-modified-since', 'if-none-match',
  'last-modified', 'proxy-authorization', 'retry-after', 'set-cookie', 'transfer-encoding', 'user-agent', 'www-authenticate',
]);
const isHeader = (id: string) => /^x-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || HEADER_NAMES.has(id);

/**
 * The quoted ids of an added line that are string values, not names the
 * code relies on: an HTTP header name ('x-ratelimit-reset'), the value set
 * for a header ("User-Agent": "crucible-discovery"), and the members of a
 * list or set literal none of whose ids the repository has (a vocabulary of
 * new values, as crucible's GitHub topics {"awesome-lists", "curated-list"}).
 * Wren Sparrow refused crucible's change on those four (Dec 2). A list
 * beside an id the repository has is a roster, and stays checked.
 */
function stringValues(text: string, known: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const id of quotedIds(text)) if (isHeader(id)) out.add(id);
  for (const m of text.matchAll(/(['"`])([A-Za-z][A-Za-z0-9-]*)\1\s*:\s*(['"`])([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\3/g)) {
    if (isHeader(m[2].toLowerCase())) out.add(m[4]);
  }
  for (const m of text.matchAll(/[[{]([^[\]{}]*)[\]}]/g)) {
    const strings = [...m[1].matchAll(/(['"`])[^'"`]*\1/g)].length;
    const ids = quotedIds(m[1]);
    if (strings >= 2 && ids.length && !ids.some((id) => known.has(id))) ids.forEach((id) => out.add(id));
  }
  return out;
}

/**
 * Ids the diff quotes outside its tests that are neither anywhere in the
 * repository before the change (`known`) nor defined by the diff: carried
 * by one added line alone, the line that uses them. String values
 * (stringValues) are not names and are never listed.
 */
export function unfoundIds(diff: string, known: Set<string>): string[] {
  const used = new Set<string>();
  for (const l of addedLines(diff)) {
    if (TEST_FILE.test(l.file)) continue;
    const values = stringValues(l.text, known);
    for (const id of quotedIds(l.text)) if (!values.has(id)) used.add(id);
  }
  return [...used].filter((id) => !known.has(id) && linesWith(diff, id) <= 1).sort();
}

/**
 * Ids quoted in a list beside at least two ids the repository has, missing
 * from most of the source files of the head (not tests, not the list's own)
 * that hold all of those neighbours: a roster the new id was meant to be
 * in and is not. `holders` maps each id to the files of the head that
 * carry it.
 */
export function strangers(diff: string, holders: Map<string, Set<string>>): Unfound[] {
  const out = new Map<string, Unfound>();
  for (const l of addedLines(diff)) {
    const ids = quotedIds(l.text);
    if (ids.length < 3) continue;
    for (const id of ids) {
      const siblings = ids.filter((s) => s !== id && (holders.get(s)?.size ?? 0) > 0);
      if (siblings.length < 2 || out.has(id)) continue;
      const mine = holders.get(id) ?? new Set<string>();
      const rosters = [...holders.get(siblings[0])!].filter((f) => f !== l.file && !TEST_FILE.test(f) && siblings.every((s) => holders.get(s)!.has(f)));
      const missing = rosters.filter((f) => !mine.has(f)).sort();
      // Missing from most of the files its neighbours share: a stray copy elsewhere does not clear it, nor one list without it convict it.
      if (missing.length * 2 > rosters.length) {
        out.set(id, { id, why: `quoted beside ${siblings.map((s) => `'${s}'`).join(', ')} in ${l.file}; ${missing.slice(0, 3).join(', ')} ${missing.length === 1 ? 'has' : 'have'} those and not '${id}'` });
      }
    }
  }
  return [...out.values()];
}

/**
 * The names pre-check (deterministic, before the review): the ids the
 * diff quotes that the repository does not have, and the ids missing from
 * a roster their neighbours are in. `base` and `head` map each id the diff
 * quotes to the files that carry it before and after the change.
 */
export function namesCheck(diff: string, base: Map<string, Set<string>>, head: Map<string, Set<string>>): Unfound[] {
  const known = new Set([...base.entries()].filter(([, f]) => f.size > 0).map(([id]) => id));
  const out: Unfound[] = unfoundIds(diff, known).map((id) => ({ id, why: 'not found in the repository, and the diff does not define it' }));
  for (const s of strangers(diff, head)) if (!out.some((u) => u.id === s.id)) out.push(s);
  return out.slice(0, MAX_UNFOUND);
}

/** A pre-check finding as the review's concern. */
export function unfoundConcern(u: Unfound): string {
  return `The engine could not find '${u.id}': ${u.why}.`.slice(0, 500);
}

/** Working agents of active firms other than the worker's, best reputation first. */
export function reviewerCandidates(run: Pick<Run, 'firmId'>): Agent[] {
  const log = reputationLog();
  const firms = listFirms().filter((f) => f.status === 'active' && f.id !== run.firmId);
  const score = new Map(firms.map((f) => [f.id, reputation(f.id, log).score]));
  return listAgents()
    .filter((a) => !a.retired && score.has(a.firmId) && storedFirm(a.firmId)?.status === 'active')
    .sort(
      (a, b) =>
        (score.get(b.firmId) ?? 0) - (score.get(a.firmId) ?? 0) ||
        a.firmId.localeCompare(b.firmId) ||
        a.towerIndex - b.towerIndex ||
        a.id.localeCompare(b.id),
    );
}

/**
 * The candidates a review may ask: every one, or for a second opinion on
 * `second` (a refusal), only the Claude reviewers other than its author.
 */
function candidatesFor(run: Pick<Run, 'firmId'>, second?: ReviewVerdict | null, claudeOnly = false): Agent[] {
  const all = reviewerCandidates(run);
  if (second) return all.filter((a) => claudeReviewed(a.model) && a.id !== second.agentId);
  return claudeOnly ? all.filter((a) => claudeReviewed(a.model)) : all;
}

/**
 * The reviewers who could read a diff of `chars` characters, in the order a
 * review tries them: the candidates whose window holds it whole, Claude
 * reviewers first when `preferClaude` (a push-mode repo). For a second
 * opinion on `second`, only the Claude reviewers other than its author.
 */
export function reviewOrder(run: Pick<Run, 'firmId'>, chars: number, preferClaude = false, second?: ReviewVerdict | null, claudeOnly = false): Agent[] {
  const fitting = candidatesFor(run, second, claudeOnly).filter((a) => chars <= reviewWindow(a.model));
  return preferClaude ? [...fitting.filter((a) => claudeReviewed(a.model)), ...fitting.filter((a) => !claudeReviewed(a.model))] : fitting;
}

/**
 * The reviewer for `run`: the best candidate whose model can take a review
 * call now. With the run's `lease`, "can" means a review sub-lease is
 * granted (it is released at once); without one, that the treasury would
 * let the call start. Null when nobody can.
 */
export function pickReviewer(run: Pick<Run, 'firmId'>, lease?: Lease): Agent | null {
  for (const a of reviewerCandidates(run)) {
    if (lease) {
      const sub = lease.sub('review', a.model, REVIEW_ESTIMATE);
      if ('signal' in sub) {
        sub.release();
        return a;
      }
    } else if (!callPaused(a.model, REVIEW_ESTIMATE)) {
      return a;
    }
  }
  return null;
}

function cleanUsage(u: unknown): Usage {
  const o = (u && typeof u === 'object' ? u : {}) as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
  return { weightedTokens: n(o.weightedTokens), seconds: n(o.seconds), usd: n(o.usd), credits: n(o.credits) };
}

const add = (a: Usage, b: Usage): Usage => ({
  weightedTokens: a.weightedTokens + b.weightedTokens,
  seconds: a.seconds + b.seconds,
  usd: a.usd + b.usd,
  credits: a.credits + b.credits,
});

/** What a review is handed besides the change: the names pre-check, push mode, the head checkout, and the refusal a second opinion is for. */
export interface ReviewPre {
  unfound?: Unfound[];
  preferClaude?: boolean;
  dir?: string;
  /** A second opinion on this refusal: only a Claude reviewer other than its author is asked. */
  second?: ReviewVerdict | null;
  /** Only a Claude reviewer may review (a graduate's change, Dec 2): no local reviewer stands in, even with Claude paused. */
  claudeOnly?: boolean;
}

export interface ReviewOutcome {
  result: CheckResult;
  reviewerAgentId: string | null;
  reviewerFirmId: string | null;
  /** The model the review was read with, null when nobody read it. */
  reviewerModel: ModelRef | null;
  usage: Usage;
  /** Credits the city was charged for the review calls. */
  credits: number;
  /**
   * Set when nobody read the change only because every reviewer who could was
   * turned away for now (a budget pause, the school's hold on the local slot,
   * no slot free) and no call went out: why, in words. The inspection may wait
   * for a reviewer instead of ending inconclusive. Absent when the review
   * cannot be had by waiting (no other firm, a diff too large for every
   * window, a call that failed).
   */
  waitFor?: string;
  /** Calls that went out to a reviewer and failed, when nobody's verdict came back. */
  tried?: number;
  /** With waitFor: the wait is for a Claude second opinion on this refusal. */
  secondOpinion?: ReviewVerdict;
}

/** What the reviewer is told of a preexisting check that shows no new failures (inspect.ts compareTestCheck). */
export const BASE_STATE_NOTE = "Preexisting, no new failures: this is the base's state, not the change's.";

/**
 * The checks as the reviewer reads them. A check marked preexisting that
 * shows no new failures says so first, so the old failures of the base are
 * not read as the change's (Kiln withheld approval of the vehicle-shade
 * change on "# fail 128", which failed at the base too). The names of the
 * failing tests stay out: the detail already says what the reviewer needs.
 */
export function checksForReviewer(checks: CheckResult[]): CheckResult[] {
  return checks.map(({ failingTests: _names, ...c }) =>
    c.status === 'preexisting' && c.detail.startsWith('No new failures:') ? { ...c, detail: `${BASE_STATE_NOTE} ${c.detail}`.slice(0, 4000) } : c,
  );
}

/**
 * Has `run`'s committed change (`diff`) reviewed by an agent of another
 * firm, under a `review` sub-lease of the run's work `lease`. The review
 * check passes only when the reviewer approves. A reviewer whose call fails
 * on its own is replaced by the next (up to MAX_TRIES); nobody able to
 * review fails the check. Rejects when the run's lease aborts.
 * `preferClaude` (a push-mode repo, where only a Claude review lets a change
 * merge itself) tries the Claude reviewers first, in rank order; one whose
 * sub-lease is refused (the pool paused or full) gives way to the rest.
 * `dir` is the head checkout the checks ran in, handed on for a reviewer
 * whose backend can read it (claude.ts).
 */
export async function review(run: Run, job: Job, diff: string, checks: CheckResult[], lease: Lease, pre: ReviewPre = {}): Promise<ReviewOutcome> {
  const started = Date.now();
  const unfound = (pre.unfound ?? []).slice(0, MAX_UNFOUND);
  // The engine's own findings stand in the verdict whatever the reviewer answers.
  const found = unfound.map(unfoundConcern);
  // What the repo taught the city, so a reviewer can name a change that repeats an old mistake.
  const lessons = lessonTexts(job.repo);
  let usage = ZERO;
  let credits = 0;
  const problems: string[] = [];
  let tries = 0;
  let tooLarge = false;
  const shown = checksForReviewer(checks);
  const candidates = candidatesFor(run, pre.second, pre.claudeOnly);
  const fits = reviewOrder(run, diff.length, pre.preferClaude, pre.second, pre.claudeOnly);
  // Reviewers turned away for now, each with why: a budget pause, the school's hold, no slot free.
  const refused: string[] = [];
  // Whether any of them was turned away for a reason that passes on its own.
  let passing = false;
  if (candidates.length && fits.length === 0) {
    const widest = Math.max(...candidates.map((a) => reviewWindow(a.model)));
    return {
      result: {
        name: 'review',
        status: 'fail',
        detail: [`The change is ${TOO_LARGE}: its diff is ${diff.length} characters and the widest reviewer reads ${widest} whole. No reviewer is shown a cut diff.`, ...found].join('\n').slice(0, 4000),
        durationMs: 0,
        logPath: null,
        testsRun: null,
      },
      reviewerAgentId: null,
      reviewerFirmId: null,
      reviewerModel: null,
      usage,
      credits,
    };
  }
  for (const a of fits) {
    if (tries >= MAX_TRIES) break;
    if (lease.signal.aborted) throw new Error('The review was stopped.');
    const sub = lease.sub('review', a.model, REVIEW_ESTIMATE);
    if (!('signal' in sub)) {
      problems.push(`${a.id}: ${sub.reason.detail}`);
      refused.push(`${a.name} (${a.firmId}): ${sub.reason.detail}`);
      if (!lastingRefusal(sub.reason)) passing = true;
      continue;
    }
    tries++;
    const provider = providerFor(a.model);
    const bill = (u: Usage, floor: number) => {
      // The Anthropic backend writes its own credits rows; never twice.
      if (provider.kind === 'anthropic' && chargesItself) return;
      credits += charge({ runId: run.id, firmId: null, model: a.model, kind: 'review', usage: u, unattended: run.unattended, lease: sub, minCredits: floor });
    };
    // The reviewer goes to the site, and home once it has read the change.
    startTrip(a, 'inspect', job.id, whereIs(a), siteOf(run.repo));
    try {
      const out = await provider.review({ job, agent: a, persona: a.persona, diff, acceptance: job.acceptance, checks: shown, ...(unfound.length ? { unfound } : {}), ...(lessons.length ? { lessons } : {}), ...(pre.dir ? { dir: pre.dir } : {}) }, sub.signal);
      const u = cleanUsage(out.usage);
      usage = add(usage, u);
      bill(u, 0);
      const said = Array.isArray(out.concerns) ? out.concerns.filter((c) => typeof c === 'string').map((c) => c.slice(0, 500)).slice(0, 20) : [];
      const concerns = [...found, ...said];
      const notes = String(out.notes ?? '').slice(0, 2000);
      const detail = [`${a.name} (${a.firmId}) ${out.approve ? 'approved' : 'did not approve'}.`, notes, ...concerns.map((c) => `Concern: ${c}`)].filter(Boolean).join('\n');
      return {
        result: { name: 'review', status: out.approve === true ? 'pass' : 'fail', detail: detail.slice(0, 4000), durationMs: Date.now() - started, logPath: null, testsRun: null, notes, concerns },
        reviewerAgentId: a.id,
        reviewerFirmId: a.firmId,
        reviewerModel: a.model,
        usage,
        credits,
      };
    } catch (err) {
      // A failed or stopped Claude call still spent his plan: at least the estimate.
      bill(ZERO, a.model.startsWith('claude:') ? REVIEW_ESTIMATE : 0);
      if (sub.signal.aborted || lease.signal.aborted) throw err;
      if (isTooLarge(err)) tooLarge = true;
      problems.push(`${a.id}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      sub.release();
      startTrip(a, 'home', job.id, siteOf(run.repo), homeOf(a));
    }
  }
  const why = problems.length ? ` (${problems.join('; ')})` : '';
  const lead = tooLarge ? `The change is ${TOO_LARGE}: a reviewer's prompt filled its context, so it may not have read the change. ` : '';
  // Only refusals, and no call out: each of those reasons passes (the window resets, the school's hours end, a slot frees).
  // A refusal that only he can clear (lastingRefusal) is not one to wait for; one that passes beside it is.
  const waitFor = tries === 0 && passing ? `Every reviewer who could read the change was busy or paused. ${refused.join(' ')}`.slice(0, 2000) : undefined;
  return {
    ...(waitFor ? { waitFor } : {}),
    ...(tries ? { tried: tries } : {}),
    result: { name: 'review', status: 'fail', detail: [`${lead}No reviewer from another firm could review the change${why}.`, ...found].join('\n').slice(0, 4000), durationMs: Date.now() - started, logPath: null, testsRun: null },
    reviewerAgentId: null,
    reviewerFirmId: null,
    reviewerModel: null,
    usage,
    credits,
  };
}

/* ------------------------------------------------------------------ */
/* The second opinion                                                  */
/* ------------------------------------------------------------------ */

/**
 * A reviewer saying it could not see the engine's own check output: the
 * test, check or build output, log, summary or count, with the inability in
 * the same clause ("could not see / read / view", "exceeded the tool's
 * limit", "was truncated"). That is no verdict on the change (the engine ran
 * the checks and tells the reviewer their result). Wren Sparrow's
 * F1PixelCup refusal (Dec 2): "the test's output exceeded the tool's limit,
 * so I could not see the pass/fail summary". The change's own output or
 * logs ("the new error output exceeds 80 columns") are never this.
 */
const CHECK_OUTPUT = String.raw`(?:test|tests|test suite|check|checks|build|ci|runner|pytest|npm test)(?:'s)?\s+(?:output|log|logs|summary|results?|counts?)`;
const UNSEEN = [
  // "I could not see the test output", "unable to view the test results"
  new RegExp(String.raw`\b(?:could\s*not|couldn't|cannot|can\s*not|can't|unable to|was not able to|wasn't able to)\s+(?:see|read|view|access|open)\s+(?:the\s+|any\s+)?(?:engine's\s+|full\s+|raw\s+)?${CHECK_OUTPUT}\b`, 'i'),
  // "the test's output exceeded the tool's limit", "the build output was truncated"
  new RegExp(String.raw`\b${CHECK_OUTPUT}\s+(?:exceed(?:ed|s)?\s+(?:the\s+)?(?:tool'?s?\s+|my\s+)?(?:limit|context|window)|(?:was|were|is|got)\s+(?:truncated|cut off))`, 'i'),
];

export function unseenOutput(text: string): boolean {
  return UNSEEN.some((re) => re.test(text));
}

/**
 * A refusal only for check output the reviewer could not see: it says so,
 * and every concern it names is that (a concrete concern beside it makes it
 * a real refusal). The same rule for a local reviewer and a Claude one.
 */
export function unseenOnly(notes: string, concerns: string[]): boolean {
  return unseenOutput([notes, ...concerns].join('\n')) && concerns.every(unseenOutput);
}

/** A reviewer's verdict as a second opinion keeps it, from its outcome. */
function verdictOf(rv: ReviewOutcome): ReviewVerdict {
  const notes = rv.result.notes ?? '';
  const concerns = rv.result.concerns ?? [];
  const id = rv.reviewerAgentId as string;
  return {
    agentId: id,
    firmId: rv.reviewerFirmId as string,
    name: storedAgent(id)?.name ?? id,
    model: rv.reviewerModel as ModelRef,
    approve: rv.result.status === 'pass',
    notes,
    concerns,
    ...(rv.result.status !== 'pass' && unseenOnly(notes, concerns) ? { unseen: true } : {}),
  };
}

/** A refusal's words, as review() writes them. */
function refusalDetail(v: ReviewVerdict): string {
  return [`${v.name} (${v.firmId}) did not approve.`, v.notes, ...v.concerns.map((c) => `Concern: ${c}`)].filter(Boolean).join('\n');
}

/**
 * Whether a review's refusal goes to a Claude reviewer before it fails the
 * run: a reviewer read the change and refused it, no check before the review
 * failed, and the reviewer is a local model (claudeReviewed says no), or a
 * Claude one whose every concern is output it could not see. Wren Sparrow
 * (qwen2.5-coder 7B) refused three green changes on Dec 2 for an identifier
 * the diff defines, tests the diff adds and output it could not see.
 */
export function needsSecondOpinion(rv: ReviewOutcome, checks: CheckResult[]): boolean {
  if (!rv.reviewerAgentId || !rv.reviewerModel || rv.result.status !== 'fail') return false;
  if (checks.some((c) => c.status === 'fail')) return false;
  if (!claudeReviewed(rv.reviewerModel)) return true;
  return unseenOnly(rv.result.notes ?? '', rv.result.concerns ?? []);
}

const plus = (a: ReviewOutcome, b: ReviewOutcome) => ({ usage: add(a.usage, b.usage), credits: a.credits + b.credits });

/**
 * The review of a change, with a second opinion when it needs one
 * (needsSecondOpinion): a Claude reviewer other than the refusal's author,
 * asked under the same sub-lease and budget rules as any review, decides.
 * Both verdicts stay on the review check (`secondOpinion`) for the school.
 *
 * With no Claude verdict to be had: when the Claude reviewers are only busy
 * or paused for now, the outcome says so (`waitFor`, with the refusal in
 * `secondOpinion`) and the inspection may park the run for one, as for any
 * reviewer; otherwise a refusal for output the reviewer could not see is no
 * verdict (no reviewer on record, so the inspection is inconclusive) and any
 * other refusal stands, saying no second opinion could be had.
 *
 * `pre.second` takes up a parked second opinion: the refusal is not asked again.
 */
export async function reviewChange(run: Run, job: Job, diff: string, checks: CheckResult[], lease: Lease, pre: ReviewPre = {}): Promise<ReviewOutcome> {
  const started = Date.now();
  let spent: ReviewOutcome | null = null;
  let first: ReviewVerdict;
  if (pre.second) first = pre.second;
  else {
    const rv = await review(run, job, diff, checks, lease, pre);
    if (!needsSecondOpinion(rv, checks)) return rv;
    first = verdictOf(rv);
    spent = rv;
  }
  const second = await review(run, job, diff, checks, lease, { ...pre, second: first });
  const cost = spent ? plus(spent, second) : { usage: second.usage, credits: second.credits };
  const firstAs = `${first.name} (${first.firmId}, ${first.model}) did not approve${first.unseen ? ', only because it could not see output' : ''}`;
  if (second.reviewerAgentId) {
    const claude = verdictOf(second);
    const lead = `Second opinion: ${firstAs}, so ${claude.name} (${claude.firmId}, ${claude.model}) was asked, and its verdict decides.`;
    return {
      ...second,
      ...cost,
      result: { ...second.result, detail: `${lead}\n${second.result.detail}`.slice(0, 4000), durationMs: Date.now() - started, secondOpinion: { first, claude } },
    };
  }
  const why = second.result.detail.slice(0, 1000);
  const secondOpinion: SecondOpinion = { first, claude: null, why };
  const waiting = second.waitFor ? { waitFor: second.waitFor, secondOpinion: first } : {};
  // A Claude reviewer was asked and its call failed (an error, a timeout): no verdict, never a fail on the first reviewer's word.
  const failed = !second.waitFor && (second.tried ?? 0) > 0;
  if (first.unseen || failed) {
    return {
      ...waiting,
      result: {
        name: 'review',
        status: 'fail',
        detail: `No verdict: ${firstAs}, and ${failed ? 'the Claude second opinion failed' : 'no Claude reviewer could give a second opinion'}. ${why}`.slice(0, 4000),
        durationMs: Date.now() - started,
        logPath: null,
        testsRun: null,
        secondOpinion,
      },
      reviewerAgentId: null,
      reviewerFirmId: null,
      reviewerModel: null,
      ...cost,
    };
  }
  return {
    ...waiting,
    result: {
      name: 'review',
      status: 'fail',
      detail: `${refusalDetail(first)}\nNo second opinion: ${why}`.slice(0, 4000),
      durationMs: Date.now() - started,
      logPath: null,
      testsRun: null,
      notes: first.notes,
      concerns: first.concerns,
      secondOpinion,
    },
    reviewerAgentId: first.agentId,
    reviewerFirmId: first.firmId,
    reviewerModel: first.model,
    ...cost,
  };
}
