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
import type { Bid, Job, JobDetail, JobSource, RunStage, RunView, Tier } from '../../../shared/types.js';
import { boardSections, cleanText, money, SECTION_TITLES, sectionOf } from './board.js';
import type { Names } from './detail.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';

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
      out.push(readout('review', undefined, 'warn'));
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
 * The head's figures, in the order the board reads: proposed, bidding,
 * running, waiting on you (lit when anything waits), merged today, failed.
 * An empty board (nothing on it now) has none.
 */
export function boardFigures(jobs: Job[], now: number = Date.now()): Array<{ value: string; label: string; tone?: Tone | 'hot' }> {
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
    { value: pad2(n.proposed), label: 'proposed' },
    { value: pad2(n.bidding), label: 'bidding' },
    { value: pad2(n.running), label: 'running' },
    { value: pad2(n.waiting), label: 'waiting on you', ...(n.waiting > 0 ? { tone: 'hot' as const } : {}) },
    { value: pad2(n.merged), label: 'merged today' },
    { value: pad2(n.failed), label: 'failed' },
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
  return s === 'issue' ? 'from an issue' : s === 'manual' ? 'posted by you' : 'proposed by the city';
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
