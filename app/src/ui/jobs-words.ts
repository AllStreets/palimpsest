/**
 * The job board's words (screens redesign stage 4, Task 5), kept free of the
 * page so the tests can read them.
 *
 * Two kinds live here. The cut words the rebuilt screen (Task 6) sets: a
 * row's readouts in place of its sentences (jobReadouts), the round's clock
 * as a figure (roundWords), the head's figures (boardFigures), a pin's
 * figure (jobPinFigure) and the stream (streamWords), read from the job's
 * fields and its detail alone, never from its title or body. And the words
 * today's screen still says in full (WORDS and the functions after it), in
 * one place, so jobs.ts carries no sentence of its own and the rebuild can
 * cut them where it stands.
 *
 * Every job's title and body came from GitHub or from him, so they are
 * only ever cleaned (board.ts cleanText) and set as text by the page.
 */
import { creditsText, MAX_ATTEMPTS, TIER_VALUE } from '../../../shared/market-rules.js';
import type { Bid, InspectionView, Job, JobDetail, JobSource, JobStatus, LedgerRow, RunOutcome, RunStage, RunView, Tier } from '../../../shared/types.js';
import { boardSections, cleanText, money, SECTION_TITLES, sectionOf, stageOf } from './board.js';
import type { Names } from './detail.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';
import { subjectKey } from './os/subject.js';
import { flaky } from './run-words.js';
import { clock } from './time-words.js';

/** The section titles, as the board sets them: already a word or three each (board.ts keeps the record, which boardSections reads). */
export { SECTION_TITLES };

/** What the board knows of one job beyond its row: the round its bids belong to, the bids, the sit-outs and the runs. */
export interface Detail {
  /** The round the bids belong to (the job's bidsCloseAt when they were read). */
  round: string | null;
  bids: Bid[];
  satOut: JobDetail['satOut'];
  runs: RunView[];
  /** The agents that may answer the round, when the board has counted them (board.ts eligible). */
  eligible?: number;
}

/** The repo's short name: kumo for hoshi/kumo. */
export const shortName = (fullName: string): string => fullName.split('/')[1] ?? fullName;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The run a job's row speaks of: the job's own run, else its last. */
export function runOf(j: Job, d: Detail | null | undefined): RunView | null {
  if (!d) return null;
  return d.runs.find((r) => r.id === j.runId) ?? d.runs.at(-1) ?? null;
}

// ---------------------------------------------------------------- the cut words (Task 6 sets them)

/** A live stage as one word, for a readout and a pin. */
const STAGE_WORD: Record<RunStage, string> = {
  preparing: 'preparing',
  installing: 'installing',
  working: 'working',
  inspecting: 'inspecting',
  shipping: 'shipping',
  'awaiting-reviewer': 'awaiting reviewer',
  waiting: 'review',
  done: 'done',
};

/**
 * The round's clock as a figure and its key: { v: '1:42', k: 'closes' }
 * while it runs, { v: 'closing', k: '' } once it is past, and { v: 'next',
 * k: 'round' } for a job that waits for its round to open.
 */
export function roundWords(open: Date | null, now: number): { v: string; k: string } {
  if (!open || !Number.isFinite(open.getTime())) return { v: 'next', k: 'round' };
  const left = Math.ceil((open.getTime() - now) / 1000);
  if (!(left > 0)) return { v: 'closing', k: '' };
  return { v: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, k: 'closes' };
}

const readout = (v: string, k?: string, tone?: Tone): Readout => ({ v, ...(k ? { k } : {}), ...(tone ? { tone } : {}) });

/** The firm on the row, by name, quiet: the firm is who, not state. */
function firmOut(firmId: string | null | undefined, names: Names): Readout[] {
  if (!firmId) return [];
  const name = cleanText(names.firm(firmId), 60);
  return name ? [readout(name, undefined, 'quiet')] : [];
}

/**
 * The row's readouts, in place of its sentences: figures and short keys
 * read from the job's status, value, tier, attempts and round, and from its
 * detail (bids, sit-outs, runs). Never from its title or body. A job whose
 * detail is not read yet shows only what its own fields say; no readout is
 * ever empty. The sums a key spends (Accept's tier value, Repost's) are not
 * readouts: they sit on the key.
 */
export function jobReadouts(j: Job, d: Detail | null, names: Names, now: number): Readout[] {
  const out: Readout[] = [];
  const r = runOf(j, d);
  const won = d && j.awardedBid ? d.bids.find((b) => b.id === j.awardedBid) ?? null : null;
  switch (j.status) {
    case 'proposed':
      out.push(readout(j.tier, 'tier'));
      break;
    case 'open':
    case 'bidding': {
      out.push(readout(money(j.value), 'cr'));
      if (j.status === 'bidding') {
        if (d) {
          const answered = d.bids.length + d.satOut.length;
          out.push(readout(`${d.bids.length}/${Math.max(answered, d.eligible ?? 0)}`, 'bids'));
        }
        const c = roundWords(j.bidsCloseAt ? new Date(j.bidsCloseAt) : null, now);
        out.push(readout(c.v, c.k));
      } else {
        const c = roundWords(null, now);
        out.push(readout(c.v, c.k, 'quiet'));
      }
      break;
    }
    case 'awarded':
    case 'running':
    case 'inspecting':
    case 'shipping': {
      const live = j.status !== 'awarded' && r && r.stage !== 'done' && r.stage !== 'waiting';
      out.push(readout(live ? STAGE_WORD[r.stage] : j.status === 'awarded' ? 'awarded' : j.status, undefined, 'ok'));
      if (live) {
        const spent = creditsText(Math.round(r.progress.credits * 100) / 100);
        out.push(readout(won ? `${spent} of ${money(won.price)}` : spent, 'cr spent'));
        if (r.progress.toolCalls > 0) out.push(readout(String(r.progress.toolCalls), r.progress.toolCalls === 1 ? 'tool call' : 'tool calls'));
        out.push(...firmOut(r.firmId, names));
      } else if (won) {
        out.push(readout(money(won.price), 'cr won at'), ...firmOut(won.firmId, names));
      }
      break;
    }
    case 'waiting':
      if (r?.prNumber && Number.isFinite(r.prNumber)) out.push(readout(`#${r.prNumber}`, 'PR'));
      // Dec 3: a PR the city is bringing up to date with main asks for no review yet; one it could not update needs him.
      out.push(r?.refresh?.state === 'updating' ? readout('updating', undefined, 'quiet') : r?.refresh?.state === 'needs-you' ? readout('needs you', undefined, 'fail') : readout('review', undefined, 'warn'));
      if (r) out.push(...firmOut(r.firmId, names));
      break;
    case 'merged':
      out.push(readout('merged', undefined, 'ok'));
      if (won) out.push(readout(money(won.price), 'cr'));
      if (r) out.push(...firmOut(r.firmId, names));
      break;
    case 'closed':
      out.push(readout('closed', undefined, 'quiet'));
      break;
    case 'failed': {
      out.push(readout('failed', undefined, 'fail'));
      const left = MAX_ATTEMPTS - j.attempts;
      out.push(left > 0 ? readout(String(left), left === 1 ? 'attempt left' : 'attempts left') : readout('no attempts left', undefined, 'quiet'));
      break;
    }
    case 'halted':
      out.push(readout('halted', undefined, 'fail'));
      break;
    // withdrawn: off the board, no figures.
  }
  return out.filter((x) => x.v.trim().length > 0);
}

const pad2 = (n: number): string => String(Math.max(0, Math.round(n))).padStart(2, '0');

/**
 * The head's figures, in the order work moves (the rail's, under them):
 * proposed, bidding, running, waiting on you (lit when anything waits),
 * merged today, failed.
 * An empty board (nothing on it now) has none.
 */
export function boardFigures(jobs: Job[], now: number = Date.now()): Array<{ value: string; label: string; sec: 'proposed' | 'bidding' | 'running' | 'waiting' | 'done' | 'failed'; tone?: Tone | 'hot' }> {
  const n = { proposed: 0, bidding: 0, running: 0, waiting: 0, merged: 0, failed: 0 };
  let on = 0;
  for (const j of jobs) {
    const s = sectionOf(j, now);
    if (!s) continue;
    on++;
    if (s === 'proposed' || s === 'bidding' || s === 'running' || s === 'waiting' || s === 'failed') n[s]++;
    else if (s === 'done' && j.status === 'merged') n.merged++;
  }
  if (on === 0) return [];
  return [
    { value: pad2(n.proposed), label: 'proposed', sec: 'proposed' as const },
    { value: pad2(n.bidding), label: 'bidding', sec: 'bidding' as const },
    { value: pad2(n.running), label: 'running', sec: 'running' as const },
    { value: pad2(n.waiting), label: 'waiting on you', sec: 'waiting' as const, ...(n.waiting > 0 ? { tone: 'hot' as const } : {}) },
    { value: pad2(n.merged), label: 'merged today', sec: 'done' as const },
    { value: pad2(n.failed), label: 'failed', sec: 'failed' as const },
  ];
}

/**
 * A pin's figure, short, from the job's own fields: what a proposal or a
 * round is worth ("60 cr"), else its state ("running", "review", "failed").
 */
export function jobPinFigure(j: Job): string {
  switch (j.status) {
    case 'proposed':
    case 'open':
    case 'bidding':
      return `${money(j.value)} cr`;
    case 'waiting':
      return 'review';
    default:
      return j.status;
  }
}

/** The most words the stream carries. */
const STREAM_MAX = 24;

/** The stream under the list: each job's repo and its readouts, in the board's order, as the detail-free row reads. */
export function streamWords(jobs: Job[], names: Names, now: number = Date.now()): string[] {
  return boardSections(jobs, [], now)
    .flatMap((s) => s.jobs)
    .flatMap((j) => [cleanText(shortName(j.repo), 80), ...jobReadouts(j, null, names, now).map((r) => r.v)])
    .filter((w) => /\w/.test(w))
    .slice(0, STREAM_MAX);
}

/** Where a job came from, as one word on its meta line. */
export function sourceWord(s: JobSource): string {
  return s === 'issue' ? 'issue' : s === 'manual' ? 'posted' : 'proposed';
}

/** The sections the pipeline rail runs through, in the order work moves. */
export const RAIL: Array<{ key: 'proposed' | 'bidding' | 'running' | 'waiting' | 'done'; word: string }> = [
  { key: 'proposed', word: 'proposed' },
  { key: 'bidding', word: 'bidding' },
  { key: 'running', word: 'running' },
  { key: 'waiting', word: 'waiting on you' },
  { key: 'done', word: 'done today' },
];

/** The rail for the reader, whole: "The pipeline: 3 proposed, 6 bidding, 2 running, 1 waiting on you, 0 done today". */
export const railAria = (counts: number[]): string => `The pipeline: ${RAIL.map((r, i) => `${counts[i] ?? 0} ${r.word}`).join(', ')}`;

/** One rail segment's name for the reader: "6 bidding, go to the section". */
export const railSegAria = (n: number, word: string): string => `${n} ${word}, go to the section`;

/** The bid ladder's columns: the short head, and the tooltip that says it in full. */
export function ladderHead(estimateTip: string): Array<[string, string]> {
  return [
    ['Firm', 'The firm, and its agent on hover'],
    ['Price', 'What the firm asks, in credits'],
    ['Conf', 'How sure the firm says it is that the work will pass'],
    ['Est', estimateTip],
    ['EV', 'Expected value: the job’s worth times the calibrated chance of passing, less the price'],
  ];
}

/** The look key the sit-outs wait behind: "sat out 2". */
export const satOutKey = (n: number): string => `sat out ${n}`;

// ---------------------------------------------------------------- the words today's screen says in full

/** The board's fixed words: titles, labels, notes and the post form's. */
export const WORDS = {
  title: 'Jobs',
  filterLabel: 'Show jobs on',
  allRepos: 'All repos',
  tryAgain: 'Try again',
  untitled: 'Untitled',
  credits: ' credits',
  creditsEach: ' credits each',
  issueTip: 'The issue on GitHub',
  withdraw: 'Withdraw',
  keepIt: 'Keep it',
  accept: 'Accept',
  dismiss: 'Dismiss',
  repost: 'Repost',
  resume: 'Resume',
  resumeRepo: 'Resume the market here',
  changingTier: 'Changing the tier',
  roundWaiting: 'Waiting for its round to open.',
  noBids: 'No bids yet.',
  acceptFirst: 'No firm bids on it until you accept it.',
  acceptEach: 'No firm bids on any of them until you accept it.',
  acceptEachRepo: 'No firm bids on any of them until you accept it for that repo.',
  claimWord: 'The README says ',
  passed: 'Passed inspection. ',
  prOpenTail: ' is open on GitHub: merge or close it there.',
  prOpenAlone: 'Passed inspection. Its pull request is open on GitHub: merge or close it there.',
  failedAlone: 'Failed.',
  bothAttempts: 'Both attempts used. The issue is labelled palimpsest:failed.',
  halted: 'Halted.',
  haltedRepoNote: 'No job on this repo bids or runs until you resume it. A job whose pull request is still open goes back to waiting on you.',
  evKey: 'A job goes to the bid with the highest expected value (EV): what the job is worth, times the chance it passes as the city reckons it from the firm’s record, less the price.',
  postTitle: 'Post a job',
  postRepo: 'Repo',
  postTitleLabel: 'Title',
  postDetails: 'Details',
  postOptional: 'Optional.',
  postTier: 'Tier',
  postTierHint: 'The most the city pays for it; firms bid at or under it.',
  postTitleHint: 'What should change, in a line',
  postBodyHint: 'Where it is, how to tell it is done. Name files in backticks to keep the change inside them.',
  postBodyShort: 'Where, and how to tell it is done',
  post: 'Post',
  posting: 'Posting',
  postAction: 'Posting',
  chooseRepo: 'Choose a repo.',
  needsTitle: 'A job needs a title.',
  postedOpen: 'Posted. It opens for bids on the next round.',
  postedWaits: 'Posted. It waits on the board until the market runs on this repo.',
  connectFirst: 'Connect a repo in Repos first.',
  haltedHere: 'The market is halted here: the job waits until you resume it.',
  marketOffHere: 'The market is off here: the job waits until you turn it on.',
} as const;

/** The post form's tiers, in order, with their names. */
export const TIER_NAMES: Array<[Tier, string]> = [
  ['low', 'Low'],
  ['normal', 'Normal'],
  ['high', 'High'],
];

/** A tier's worth on its choice: "60 credits". */
export const tierWorth = (t: Tier): string => `${TIER_VALUE[t]} credits`;

/** The bid list's columns: the heading, its cell class and the tooltip that says what it means. */
export function bidColumns(estimateTip: string): Array<[string, string, string]> {
  return [
    ['Firm', 'c-firm', ''],
    ['Agent', 'c-agent', ''],
    ['Price', 'c-num', 'What the firm asks, in credits'],
    ['Confidence', 'c-num', 'How sure the firm says it is that the work will pass'],
    ["City's estimate", 'c-num', estimateTip],
    ['EV', 'c-num', 'Expected value: the job’s worth times the calibrated chance of passing, less the price'],
  ];
}

/** "Accept refused: only a proposed job can be accepted.", or "... failed: ..." when the engine broke. */
export function refusalWords(what: string, msg: string, broke: boolean): string {
  if (broke) return `${what} failed: ${msg}`;
  return `${what} refused: ${msg.charAt(0).toLowerCase()}${msg.slice(1)}`;
}

/** When the engine did not answer the board's first read. */
export const troubleWords = (msg: string): string => `The engine did not answer. ${msg}`;

/** The tier's tooltip on a job's worth: "Normal tier: the most the city pays for it". */
export const valueTip = (t: Tier): string => `${t.charAt(0).toUpperCase()}${t.slice(1)} tier: the most the city pays for it`;

/** Where a job came from, on its line. */
export function sourceWords(s: JobSource): string {
  return s === 'issue' ? 'from an issue' : s === 'manual' ? 'posted by you' : s === 'deploy-fix' ? 'proposed by the city after a failed deploy' : s === 'dependency' ? 'proposed by the city from Dependabot’s PRs' : 'proposed by the city';
}

/** The withdraw's second ask: a running job's work is stopped and lost. */
export const withdrawAsk = (live: boolean): string => (live ? 'Withdraw it and stop the run?' : 'Withdraw this job?');

/** A job waiting for its round, when the market is off on its repo. */
export const marketOff = (repo: string): string => `The market is off on ${shortName(repo)}, so no firm bids on it yet.`;

/** "3 of 5 agents answered". */
export const roundSaid = (answered: number, total: number): string => `${answered} of ${plural(total, 'agent')} answered`;

/** The caption of a job's bids. */
export const bidsCaption = (title: string): string => `Bids on ${cleanText(title, 80)}`;

/** "Ola of Quickset", from the names the board knows. */
export const byWords = (agent: string, firm: string): string => `${agent} of ${firm}`;

/** " sat out: no slot before the window closed" after the agent's name. */
export const satOutWords = (reason: string): string => ` sat out: ${cleanText(reason, 200)}`;

/** "12.50 of 48 credits spent, started 4 minutes ago". */
export const spentWords = (spent: number, price: number | null, started: string): string =>
  `${money(Math.round(spent * 100) / 100)}${price !== null ? ` of ${money(price)}` : ''} credits spent, started ${started}`;

/** An awarded job before its run starts. */
export const awardedNote = (by: string, price: number, repo: string): string => `${by} won it at ${money(price)} credits. The run starts once a work slot and the site on ${shortName(repo)} are free.`;

/** "Pull request #812". */
export const prLink = (n: number): string => `Pull request #${n}`;

/** "Built by Ola of Quickset." */
export const builtBy = (by: string): string => `Built by ${by}.`;

/** A job done today: merged with its builder, or closed unpaid. */
export const doneWords = (merged: boolean, when: string, by: string | null): string =>
  merged ? `Merged ${when}${by ? `, built by ${by}` : ''}.` : `Closed without merging ${when}. Nothing was paid.`;

/** "Failed: the tests did not pass", or "Failed." without a reason. */
export const failedWords = (why: string): string => (why ? `Failed: ${why}` : WORDS.failedAlone);

/** "1 attempt of 2 used. The firm that failed it may not bid again." */
export const attemptsWords = (attempts: number): string =>
  MAX_ATTEMPTS - attempts > 0 ? `${plural(attempts, 'attempt')} of ${MAX_ATTEMPTS} used. The firm that failed it may not bid again.` : WORDS.bothAttempts;

/** A halted job's note, when the engine gave none. */
export const haltedWords = (repoHalted: boolean, repo: string): string => (repoHalted ? `Halted with the market on ${shortName(repo)}.` : WORDS.halted);

/** An audit group's link to its audit. */
export const auditLink = (when: string | null): string => (when ? `README audit of ${when}` : 'its README audit');

/** The audit link's tooltip. */
export const auditTip = (repo: string): string => `What ${repo}'s README promises against what its code does`;

/** "3 gaps the city found between the README and the code, proposed 2 hours ago". */
export const gapsWords = (n: number, ago: string): string => `${plural(n, 'gap')} the city found between the README and the code, proposed ${ago}`;

/** A key's name for the reader: "Accept: Add a test command". */
export const keyAria = (label: string, title: string): string => `${label}: ${cleanText(title, 120)}`;

/** The tier picker's name on an audit line. */
export const tierAria = (title: string): string => `Tier for ${cleanText(title, 120)}`;

/** "proposed by the city for 3 repos". */
export const groupWords = (n: number): string => `proposed by the city for ${plural(n, 'repo')}`;

/** "The market stopped here 2 hours ago. Three runs failed in a row." */
export const repoStopped = (since: string, reason: string): string => `The market stopped here ${since}. ${cleanText(reason, 240)}`.trim();

/** The counts the board's facts line reads. */
export interface FactCounts {
  proposed: number;
  taking: number;
  waitingRound: number;
  running: number;
  starting: number;
  waiting: number;
}

/** "2 proposed, 1 taking bids, 3 running, 1 waiting on you.", the zero ones left out; "Nothing under way." */
export function boardFacts(c: FactCounts): string {
  const parts = [
    c.proposed && `${c.proposed} proposed`,
    c.taking && `${c.taking} taking bids`,
    c.waitingRound && `${c.waitingRound} waiting for a round`,
    c.running && `${c.running} running`,
    c.starting && `${c.starting} awarded, starting`,
    c.waiting && `${c.waiting} waiting on you`,
  ].filter(Boolean);
  return parts.length ? `${parts.join(', ')}.` : 'Nothing under way.';
}

/** The empty board, on one repo or on all. */
export const boardEmpty = (only: string | null): string =>
  only ? `Nothing on ${shortName(only)} today.` : 'No jobs yet. Label an issue palimpsest on a connected repo with its market on, or post one below.';

// ---------------------------------------------------------------- the job page (screens redesign stage 5, Task 16)

/** The job page's fixed words: its sections, its keys and their asks. */
export const PAGE_WORDS = {
  untitled: 'Untitled',
  whyNow: 'Why the city proposes this',
  whyWas: 'Why the city proposed this',
  issue: 'The issue',
  build: 'What to build',
  terms: 'Scope and done when',
  bids: 'Bids',
  runs: 'Runs',
  school: 'What the Institute thinks',
  floor: 'The floor',
  ledger: 'Ledger',
  stop: 'Stop the run',
  stopAsk: 'Stop the run? What it made is thrown away, and the job goes back on the board without spending an attempt.',
  letItWork: 'Let it work',
  withdraw: 'Withdraw',
  withdrawRun: 'Withdraw it and stop the run? The work so far is thrown away.',
  withdrawAsk: 'Withdraw this job? It leaves the board.',
  keepIt: 'Keep it',
  repost: 'Repost',
  tier: 'Tier',
  changingTier: 'Changing the tier',
  save: 'Save',
  discard: 'Discard',
  flyTo: 'Fly to it',
  openRun: 'Open the run',
  watchRun: 'Watch the run',
  inspection: 'Inspection',
  thisRound: 'This round, still open',
  noRound: 'No round yet: it opens for bids on the next round.',
  noRoundProposed: 'No round yet: firms bid once you accept it.',
  noRun: 'No run yet. The winning firm’s agent works in its own sandboxed copy of the repo.',
  noRunAwarded: 'Awarded: the run starts once a work slot and the site are free.',
  noIssue: 'No details beyond the title.',
  noSuchJob: 'There is no such job. It may belong to another city.',
  againNote: 'Proposed again: the merge did not close it.',
  ledgerKey: 'Every step the market took on this job, as the city recorded it. The ledger is append-only and can be replayed.',
  runsKey: 'Each attempt at the work: who did it, on what model, what it cost the firm and how it ended. A row opens its run.',
  floorKey: 'Work that passes inspection lays a floor on the repo’s tower; a failed inspection leaves a scar.',
  termsKey: 'The scope is the files the change may touch, one glob a row: anything else fails the scope check. Done when is what the reviewer checks the change against. Both can change until bidding opens.',
  keptPlanTip: 'Its plan, price and confidence bid again from an earlier round, with no plan call and no charge.',
  schoolKey: 'A guess is written down before you decide and never changes after; the city acts on its own only where you granted it, and only at 0.90 or more.',
} as const;

/** What each floor a job laid says behind its row's Why. */
export const FLOOR_WORDS: Record<'lit' | 'waiting' | 'scar' | 'removed', string> = {
  lit: 'A lit floor: the merged work, standing above the datum line.',
  waiting: 'A floor waiting on your review, unlit until the pull request merges.',
  scar: 'A scar floor: the failed attempt, kept in the tower where it happened.',
  removed: 'The floor came down: the pull request was closed or the merge reverted.',
};

/** The stages of one job's life, in the order it lives them: the Jobs pipeline rail at the scale of one job. */
export type LifeKey = 'posted' | 'bidding' | 'awarded' | 'running' | 'inspecting' | 'shipping' | 'done';
export const LIFE: Array<{ key: LifeKey; word: string }> = [
  { key: 'posted', word: 'posted' },
  { key: 'bidding', word: 'bidding' },
  { key: 'awarded', word: 'awarded' },
  { key: 'running', word: 'running' },
  { key: 'inspecting', word: 'inspecting' },
  { key: 'shipping', word: 'shipping' },
  { key: 'done', word: 'done' },
];

/** Where each status stands on the life rail. Failed, halted and withdrawn stop where the job was. */
const LIFE_OF: Partial<Record<JobStatus, number>> = { proposed: 0, open: 0, bidding: 1, awarded: 2, running: 3, inspecting: 4, shipping: 5, waiting: 5, merged: 6, closed: 6 };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When a stage was reached, short: "14:02" today, "29 Nov" before. Nothing when it was not. */
export function whenWords(at: string | null, now: number): string {
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const n = new Date(now);
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return clock(d);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export interface LifeStage {
  key: LifeKey;
  word: string;
  /** When the job last reached it on its way here, or null. */
  at: string | null;
  when: string;
  /** Lived, standing at it now, not reached yet, or passed over on the way here (closed before it ran). */
  state: 'done' | 'now' | 'ahead' | 'skipped';
}

export interface LifeRail {
  stages: LifeStage[];
  /** The stage it stands at. */
  at: number;
  /** Where it stands, in the engine's words: "Working", "Checks passed, waiting for a reviewer", "Held". */
  said: string;
  /** The tone of where it stopped: failed or held, waiting on him, merged, closed or withdrawn. */
  tone: Tone | null;
}

/** Whether a halted job was held by the engine (its note starts "held:"), not halted with its repo. */
const held = (j: Job): boolean => j.status === 'halted' && /^held\b/i.test(j.haltNote ?? '');

/** The engine's note on a held or halted job, cleaned, in full; null for any other job. */
export function heldNote(j: Job): string | null {
  if (j.status !== 'halted') return null;
  const t = cleanText(j.haltNote ?? '', 600);
  return t || null;
}

function lifeSaid(j: Job, run: RunView | null): string {
  const live = run && run.outcome === null ? run.stage : null;
  switch (j.status) {
    case 'proposed':
      return 'Proposed';
    case 'open':
      return 'Waiting for its round';
    case 'bidding':
      return 'Taking bids';
    case 'awarded':
      return stageOf(j, null);
    case 'running':
      return live ? stageOf(j, live) : 'Working';
    case 'inspecting':
    case 'shipping':
      return stageOf(j, live === 'awaiting-reviewer' || live === j.status ? live : null);
    case 'waiting':
      return 'Waiting on you';
    case 'merged':
      return 'Merged';
    case 'closed':
      return 'Closed without merging';
    case 'failed':
      return 'Failed';
    case 'halted':
      return held(j) ? 'Held' : 'Halted';
    case 'withdrawn':
      return 'Withdrawn';
    default:
      return '';
  }
}

const LIFE_TONE: Partial<Record<JobStatus, Tone>> = { failed: 'fail', halted: 'fail', waiting: 'warn', merged: 'ok', closed: 'quiet', withdrawn: 'quiet' };

/**
 * The job's life as one rail, read from its ledger: each status change moves it on and clears what lay past it, so
 * a job put back on the board starts again after posted, and each stage shows when it was last reached on the way
 * here. A failed, held or withdrawn job stops where it was.
 */
export function lifeRail(j: Job, ledger: LedgerRow[], run: RunView | null, now: number): LifeRail {
  const at: Array<string | null> = LIFE.map(() => null);
  at[0] = j.postedAt ?? null;
  let reached = 0;
  let moved = false;
  for (const row of ledger) {
    if (row.kind !== 'job.changed') continue;
    const to = (row.data as { to?: JobStatus } | null)?.to;
    const i = to ? LIFE_OF[to] : undefined;
    if (i === undefined) continue;
    for (let k = Math.max(1, i + 1); k < at.length; k++) at[k] = null;
    if (i > 0) at[i] = row.at;
    reached = i;
    moved = true;
  }
  const cur = LIFE_OF[j.status] ?? (j.status === 'halted' && j.haltedFrom ? (LIFE_OF[j.haltedFrom] ?? reached) : reached);
  const stages = LIFE.map((l, i) => ({ key: l.key, word: l.word, at: i <= cur ? at[i] : null, when: i <= cur ? whenWords(at[i], now) : '', state: (i < cur ? (moved && i > 0 && !at[i] ? 'skipped' : 'done') : i === cur ? 'now' : 'ahead') as LifeStage['state'] }));
  return { stages, at: cur, said: lifeSaid(j, run), tone: LIFE_TONE[j.status] ?? null };
}

/** The rail for the reader, whole: "The job's life: posted 09:12, bidding 09:20, now bidding, Taking bids". */
export function lifeAria(r: LifeRail): string {
  const been = r.stages.filter((s) => s.state === 'done' || s.state === 'now').map((s) => (s.when ? `${s.word} ${s.when}` : s.word));
  return `The job's life: ${been.join(', ')}, now ${r.stages[r.at]?.word ?? ''}, ${r.said}`;
}

/** The page's subject: the job's floor while it stands in the city (a job has one once it waits on him), else its repo. */
export function pageSubject(j: Job, frames: (at: string) => boolean): string {
  if (j.floorId) {
    const floor = subjectKey({ kind: 'floor', repo: j.repo, floorId: j.floorId });
    if (frames(floor)) return floor;
  }
  return subjectKey({ kind: 'repo', repo: j.repo });
}

const cents = (n: number): number => Math.round(n * 100) / 100;

/** The credits the job has moved to its firm, from its ledger: the half-price advance, the advance taken back, the pay. */
export function jobCredits(ledger: LedgerRow[]): { advance: number; clawback: number; pay: number } {
  const out = { advance: 0, clawback: 0, pay: 0 };
  for (const row of ledger) {
    if (row.kind !== 'credits.moved') continue;
    const d = (row.data ?? {}) as { kind?: string; amount?: unknown };
    const n = Number(d.amount);
    if (!Number.isFinite(n)) continue;
    if (d.kind === 'advance' || d.kind === 'clawback' || d.kind === 'pay') out[d.kind] = cents(out[d.kind] + n);
  }
  return out;
}

const JOB_WORD: Partial<Record<JobStatus, [string, Tone]>> = {
  proposed: ['proposed', 'quiet'],
  open: ['open', 'quiet'],
  bidding: ['bidding', 'ok'],
  awarded: ['awarded', 'ok'],
  shipping: ['shipping', 'ok'],
  waiting: ['waiting on you', 'warn'],
  merged: ['merged', 'ok'],
  closed: ['closed', 'quiet'],
  failed: ['failed', 'fail'],
  withdrawn: ['withdrawn', 'quiet'],
};

/**
 * The page's head as figures: where the job stands, its worth and tier, the attempts it has used, the round's bids
 * and clock while it takes them, the winning price and firm, and what it has paid out (the half-price advance, the
 * advance taken back, the pay). Read from the job and its detail, never from its title or body.
 */
export function jobPageReadouts(j: Job, d: JobDetail, names: Names, now: number): Readout[] {
  const out: Readout[] = [];
  const r = d.runs.find((x) => x.id === j.runId) ?? d.runs.at(-1) ?? null;
  const live = r && r.outcome === null ? r.stage : null;
  if (j.status === 'running' || j.status === 'inspecting') {
    if (live === 'awaiting-reviewer') out.push(readout('waiting for a reviewer', undefined, 'warn'));
    else out.push(readout(live ? STAGE_WORD[live] : j.status, undefined, 'ok'));
  } else if (j.status === 'halted') out.push(readout(held(j) ? 'held' : 'halted', undefined, 'fail'));
  else {
    const w = JOB_WORD[j.status];
    if (w) out.push(readout(w[0], undefined, w[1]));
  }
  out.push(readout(money(j.value), 'cr'), readout(j.tier, 'tier'));
  if (j.attempts > 0) out.push(readout(`${j.attempts}/${MAX_ATTEMPTS}`, 'attempts'));
  if (j.status === 'bidding') {
    out.push(readout(String(d.bids.length), d.bids.length === 1 ? 'bid' : 'bids'));
    const c = roundWords(j.bidsCloseAt ? new Date(j.bidsCloseAt) : null, now);
    out.push(readout(c.v, c.k));
  }
  const won = d.award?.chosen ?? (j.awardedBid ? (d.bids.find((b) => b.id === j.awardedBid) ?? null) : null);
  if (won && Number.isFinite(won.price) && j.status !== 'bidding' && j.status !== 'open' && j.status !== 'proposed') out.push(readout(money(won.price), 'cr won at'), ...firmOut(won.firmId, names));
  const c = jobCredits(d.ledger);
  if (c.pay > 0) out.push(readout(money(cents(c.advance + c.pay - c.clawback)), 'cr paid', 'ok'));
  else if (c.advance > 0) out.push(readout(money(c.advance), 'cr advance'));
  if (c.clawback > 0) out.push(readout(money(c.clawback), 'cr taken back', 'warn'));
  return out.filter((x) => x.v.trim().length > 0);
}

/** The kept plan's mark on a bid: its plan, price and confidence bid again with no plan call and no charge (Dec 1). */
export const KEPT_PLAN = 'kept plan';
export const keptPlan = (b: Bid): boolean => typeof b.reusedFrom === 'string' && b.reusedFrom.length > 0;

/** A round as figures: its bids, the kept plans among them, who sat out, and what bidding cost the firms. */
export function roundFigures(bids: Bid[], satOut: number): Readout[] {
  if (!bids.length && !satOut) return [readout('no bids', undefined, 'quiet')];
  const out: Readout[] = [readout(String(bids.length), bids.length === 1 ? 'bid' : 'bids')];
  const kept = bids.filter(keptPlan).length;
  if (kept) out.push(readout(String(kept), KEPT_PLAN));
  if (satOut) out.push(readout(String(satOut), 'sat out'));
  if (bids.length) out.push(readout(money(cents(bids.reduce((s, b) => s + (Number.isFinite(b.cost) ? b.cost : 0), 0))), 'cr to bid'));
  return out;
}

/**
 * The note a test check carries when a new failure passed on a second run (inspect.ts markFlaky): the engine's own
 * words, "flaky: passed on a second run", with the tests' names when the check lists them. Null when none did.
 */
export function flakyNote(i: InspectionView | null | undefined): string | null {
  // One reader of the typed field, the run page's.
  const t = i?.checks.find((c) => c.name === 'test');
  return t ? flaky(t) : null;
}

const RUN_END: Record<Exclude<RunOutcome, null>, [string, Tone]> = {
  merged: ['merged', 'ok'],
  failed: ['failed', 'fail'],
  closed: ['closed', 'quiet'],
  killed: ['stopped', 'quiet'],
  capped: ['capped', 'warn'],
  crashed: ['crashed', 'fail'],
};

/** A run as figures: where it stands or how it ended, what it cost its firm, its tool calls and files, and a flaky test. */
export function attemptReadouts(j: Job, r: RunView, insp: InspectionView | null): Readout[] {
  const out: Readout[] = [];
  if (r.outcome === null) {
    if (r.stage === 'awaiting-reviewer') out.push(readout('waiting for a reviewer', undefined, 'warn'));
    else out.push(readout(STAGE_WORD[r.stage] ?? j.status, undefined, r.stage === 'waiting' ? 'warn' : 'ok'));
  } else {
    const [w, tone] = RUN_END[r.outcome] ?? [String(r.outcome), 'quiet' as Tone];
    out.push(readout(w, undefined, tone));
  }
  const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
  const credits = Number.isFinite(r.progress.credits) ? cents(r.progress.credits) : 0;
  const calls = whole(r.progress.toolCalls);
  const files = whole(r.progress.filesChanged);
  out.push(readout(money(credits), 'cr'), readout(String(calls), calls === 1 ? 'tool call' : 'tool calls'), readout(String(files), files === 1 ? 'file' : 'files'));
  if (insp?.inconclusive) out.push(readout('inconclusive', undefined, 'warn'));
  if (flakyNote(insp)) out.push(readout('flaky', undefined, 'warn'));
  return out.filter((x) => x.v.trim().length > 0);
}
