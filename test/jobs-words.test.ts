/**
 * The job board's words (screens redesign stage 4, Task 5): a row's
 * readouts in place of its sentences, the round's clock, the head's
 * figures, a pin's figure, the stream, the section titles and the words
 * the current screen still says in full. Pure functions, no DOM.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/jobs-words.js';
import { assertVoice, exportedStrings } from './voice.js';

import {
  boardEmpty,
  boardFacts,
  boardFigures,
  jobPinFigure,
  jobReadouts,
  ladderHead,
  RAIL,
  railAria,
  railSegAria,
  roundWords,
  satOutKey,
  sourceWord,
  SECTION_TITLES,
  sourceWords,
  streamWords,
  withdrawAsk,
  WORDS,
  type Detail,
} from '../app/src/ui/jobs-words.js';
import { boardSections } from '../app/src/ui/board.js';
import type { Bid, Job, RunView } from '../shared/types.js';

const NOW = Date.parse('2026-11-10T15:00:00');
const names = { agent: (id: string) => ({ ola: 'Ola Bergstrom' })[id] ?? id, firm: (id: string) => ({ quickset: 'Quickset' })[id] ?? id };

function job(id: string, status: Job['status'], patch: Partial<Job> = {}): Job {
  return {
    id,
    repo: 'hoshi/kumo',
    source: 'issue',
    issue: 4,
    url: null,
    title: `Title of ${id}`,
    body: 'A body',
    scope: [],
    acceptance: [],
    tier: 'normal',
    value: 60,
    status,
    attempts: 0,
    postedAt: new Date(NOW - 3_600_000).toISOString(),
    bidsCloseAt: null,
    awardedBid: null,
    runId: null,
    floorId: null,
    closedAt: null,
    excludedFirms: [],
    haltedFrom: null,
    ...patch,
  };
}

function bid(id: string, patch: Partial<Bid> = {}): Bid {
  return { id, jobId: 'j', firmId: 'quickset', agentId: 'ola', plan: '', price: 40, confidence: 0.8, calibrated: 0.7, appraisal: 0.6, ev: 2, cost: 1, at: new Date(NOW - 60_000).toISOString(), ...patch } as Bid;
}

function run(patch: Partial<RunView> = {}): RunView {
  return {
    id: 'r1',
    jobId: 'j',
    bidId: 'b1',
    agentId: 'ola',
    firmId: 'quickset',
    repo: 'hoshi/kumo',
    model: 'claude:sonnet',
    branch: 'palimpsest/j',
    baseSha: null,
    headSha: null,
    stage: 'working',
    outcome: null,
    endedReason: null,
    progress: { toolCalls: 14, filesChanged: 2, testsRun: 1, turns: 3, weightedTokens: 0, credits: 12.5, refusals: 0 },
    startedAt: new Date(NOW - 600_000).toISOString(),
    endedAt: null,
    prNumber: null,
    prUrl: null,
    mergeSha: null,
    inspectionId: null,
    scar: false,
    unattended: false,
    ...patch,
  } as RunView;
}

const sat = (agentId: string) => ({ agentId, firmId: 'quickset', reason: 'no slot before the window closed', at: new Date(NOW).toISOString() });

test('a bidding job reads its worth, its bids and its clock', () => {
  const j = job('j', 'bidding', { bidsCloseAt: new Date(NOW + 102_000).toISOString() });
  const d: Detail = { round: j.bidsCloseAt, bids: [bid('b1'), bid('b2'), bid('b3')], satOut: [sat('a4'), sat('a5')], runs: [] };
  assert.deepEqual(jobReadouts(j, d, names, NOW), [
    { v: '60', k: 'cr' },
    { v: '3/5', k: 'bids' },
    { v: '1:42', k: 'closes' },
  ]);
});

test('the bids count stands over the agents that may still answer, when the board knows them', () => {
  const j = job('j', 'bidding', { bidsCloseAt: new Date(NOW + 30_000).toISOString() });
  const d: Detail = { round: j.bidsCloseAt, bids: [bid('b1')], satOut: [], runs: [], eligible: 4 };
  assert.deepEqual(jobReadouts(j, d, names, NOW)[1], { v: '1/4', k: 'bids' });
});

test('a running job reads its stage and spent of price', () => {
  const j = job('j', 'running', { runId: 'r1', awardedBid: 'b1' });
  const d: Detail = { round: null, bids: [bid('b1', { price: 48 })], satOut: [], runs: [run()] };
  const out = jobReadouts(j, d, names, NOW);
  assert.deepEqual(out[0], { v: 'working', tone: 'ok' });
  assert.ok(out.some((r) => r.v === '12.50 of 48' && r.k === 'cr spent'), JSON.stringify(out));
  assert.ok(out.some((r) => r.v === '14' && r.k === 'tool calls'), JSON.stringify(out));
  assert.ok(out.some((r) => r.v === 'Quickset' && r.tone === 'quiet'), 'the firm at work is named, quietly');
});

test('a job whose change waits for a reviewer reads it in words, never the raw stage key', () => {
  const j = job('j', 'inspecting', { runId: 'r1', awardedBid: 'b1' });
  const d: Detail = { round: null, bids: [bid('b1', { price: 48 })], satOut: [], runs: [run({ stage: 'awaiting-reviewer' })] };
  const out = jobReadouts(j, d, names, NOW);
  assert.deepEqual(out[0], { v: 'awaiting reviewer', tone: 'ok' });
  assert.ok(!out.some((r) => r.v.includes('awaiting-reviewer')), JSON.stringify(out));
});

test('an awarded job with no run yet reads awarded, and a stage the run has not reached is not guessed', () => {
  const j = job('j', 'awarded', { awardedBid: 'b1' });
  const out = jobReadouts(j, { round: null, bids: [bid('b1', { price: 48 })], satOut: [], runs: [] }, names, NOW);
  assert.deepEqual(out[0], { v: 'awarded', tone: 'ok' });
  assert.ok(out.some((r) => r.v === '48' && r.k === 'cr won at'), JSON.stringify(out));
});

test('a failed job with 1 attempt left says so', () => {
  const j = job('j', 'failed', { attempts: 1, closedAt: new Date(NOW - 60_000).toISOString() });
  const out = jobReadouts(j, null, names, NOW);
  assert.deepEqual(out[0], { v: 'failed', tone: 'fail' });
  assert.ok(out.some((r) => r.v === '1' && r.k === 'attempt left'), JSON.stringify(out));
  const spent = jobReadouts({ ...j, attempts: 2 }, null, names, NOW);
  assert.ok(spent.some((r) => r.v === 'no attempts left'), JSON.stringify(spent));
});

test('waiting, done and halted jobs read their state', () => {
  const w = jobReadouts(job('j', 'waiting', { runId: 'r1' }), { round: null, bids: [], satOut: [], runs: [run({ prNumber: 812, stage: 'waiting' })] }, names, NOW);
  assert.deepEqual(w.slice(0, 2), [{ v: '#812', k: 'PR' }, { v: 'review', tone: 'warn' }]);
  assert.deepEqual(jobReadouts(job('j', 'merged', { closedAt: new Date(NOW).toISOString() }), null, names, NOW)[0], { v: 'merged', tone: 'ok' });
  assert.deepEqual(jobReadouts(job('j', 'closed', { closedAt: new Date(NOW).toISOString() }), null, names, NOW)[0], { v: 'closed', tone: 'quiet' });
  assert.deepEqual(jobReadouts(job('j', 'halted'), null, names, NOW), [{ v: 'halted', tone: 'fail' }]);
  assert.deepEqual(jobReadouts(job('j', 'proposed', { tier: 'low' }), null, names, NOW), [{ v: 'low', k: 'tier' }]);
});

test('a job with no detail yet has no empty readout', () => {
  for (const status of ['proposed', 'open', 'bidding', 'awarded', 'running', 'inspecting', 'shipping', 'waiting', 'merged', 'closed', 'failed', 'halted', 'withdrawn'] as Job['status'][]) {
    const out = jobReadouts(job('j', status, { bidsCloseAt: status === 'bidding' ? new Date(NOW + 5000).toISOString() : null }), null, names, NOW);
    for (const r of out) assert.ok(r.v.trim().length > 0, `${status}: ${JSON.stringify(out)}`);
  }
  // A bidding job before its detail is read says no bid count it does not know.
  const b = jobReadouts(job('j', 'bidding', { bidsCloseAt: new Date(NOW + 5000).toISOString() }), null, names, NOW);
  assert.ok(!b.some((r) => r.k === 'bids'), JSON.stringify(b));
});

test('jobReadouts never reads the body or the title', () => {
  const touch = (status: Job['status'], patch: Partial<Job> = {}): Job => {
    const j = job('j', status, patch);
    for (const k of ['title', 'body'] as const) {
      Object.defineProperty(j, k, {
        get() {
          throw new Error(`read ${k}`);
        },
      });
    }
    return j;
  };
  const d: Detail = { round: null, bids: [bid('b1')], satOut: [sat('x')], runs: [run({ prNumber: 3 })] };
  for (const status of ['proposed', 'bidding', 'awarded', 'running', 'waiting', 'merged', 'failed', 'halted'] as Job['status'][]) {
    assert.doesNotThrow(() => jobReadouts(touch(status, { runId: 'r1', awardedBid: 'b1', bidsCloseAt: new Date(NOW + 1000).toISOString() }), d, names, NOW), status);
    assert.doesNotThrow(() => jobPinFigure(touch(status)), status);
  }
});

test('the round clock as a figure and its key', () => {
  assert.deepEqual(roundWords(new Date(NOW + 102_000), NOW), { v: '1:42', k: 'closes' });
  assert.deepEqual(roundWords(new Date(NOW + 1), NOW), { v: '0:01', k: 'closes' });
  assert.deepEqual(roundWords(new Date(NOW - 1000), NOW), { v: 'closing', k: '' });
  assert.deepEqual(roundWords(null, NOW), { v: 'next', k: 'round' });
});

test('the head figures, in the board order; waiting is hot above 0', () => {
  assert.deepEqual(boardFigures([], NOW), []);
  // A job that left the board is no figure: an old merge and a withdrawn job are an empty board.
  assert.deepEqual(boardFigures([job('a', 'merged', { closedAt: new Date(NOW - 3 * 86_400_000).toISOString() }), job('b', 'withdrawn')], NOW), []);
  const jobs = [
    job('p', 'proposed'),
    job('b1', 'bidding'),
    job('b2', 'open'),
    job('r', 'running'),
    job('w', 'waiting'),
    job('m', 'merged', { closedAt: new Date(NOW - 60_000).toISOString() }),
    job('c', 'closed', { closedAt: new Date(NOW - 60_000).toISOString() }),
    job('f', 'failed', { closedAt: new Date(NOW - 60_000).toISOString() }),
  ];
  const f = boardFigures(jobs, NOW);
  assert.deepEqual(
    f.map((x) => x.label),
    ['proposed', 'bidding', 'running', 'waiting on you', 'merged today', 'failed'],
  );
  assert.deepEqual(
    f.map((x) => x.value),
    ['01', '02', '01', '01', '01', '01'],
  );
  assert.equal(f[3].tone, 'hot');
  assert.equal(boardFigures([job('p', 'proposed')], NOW)[3].tone, undefined);
});

test("a pin's figure is the job's state or its worth, short", () => {
  assert.equal(jobPinFigure(job('j', 'bidding')), '60 cr');
  assert.equal(jobPinFigure(job('j', 'proposed', { value: 150 })), '150 cr');
  assert.equal(jobPinFigure(job('j', 'running')), 'running');
  assert.equal(jobPinFigure(job('j', 'inspecting')), 'inspecting');
  assert.equal(jobPinFigure(job('j', 'waiting')), 'review');
  assert.equal(jobPinFigure(job('j', 'failed')), 'failed');
});

test('the stream carries the board’s repos and figures, in its order', () => {
  const jobs = [job('w', 'waiting'), job('p', 'proposed', { repo: 'lantern/assay-kit', tier: 'high' })];
  const s = streamWords(jobs, names, NOW);
  assert.deepEqual(s.slice(0, 4), ['assay-kit', 'high', 'kumo', 'review']);
  assert.ok(streamWords(Array.from({ length: 40 }, (_, i) => job(`j${i}`, 'proposed')), names, NOW).length <= 24);
});

test('the section titles are short, and every section has one', () => {
  for (const k of ['proposed', 'bidding', 'running', 'waiting', 'done', 'failed', 'halted'] as const) {
    assert.ok(SECTION_TITLES[k] && SECTION_TITLES[k].split(' ').length <= 3, k);
  }
  // The board still titles its sections from the same words.
  const s = boardSections([job('w', 'waiting')], [], NOW);
  assert.equal(s[0].title, SECTION_TITLES.waiting);
});

test('the full words the current screen still says', () => {
  assert.equal(sourceWords('issue'), 'from an issue');
  assert.equal(sourceWords('manual'), 'posted by you');
  assert.equal(sourceWords('proposal'), 'proposed by the city');
  assert.equal(withdrawAsk(true), 'Withdraw it and stop the run?');
  assert.equal(withdrawAsk(false), 'Withdraw this job?');
  assert.equal(boardEmpty('hoshi/kumo'), 'Nothing on kumo today.');
  assert.equal(boardFacts({ proposed: 2, taking: 1, waitingRound: 0, running: 3, starting: 1, waiting: 1 }), '2 proposed, 1 taking bids, 3 running, 1 awarded, starting, 1 waiting on you.');
  assert.equal(boardFacts({ proposed: 0, taking: 0, waitingRound: 0, running: 0, starting: 0, waiting: 0 }), 'Nothing under way.');
});

test('no word on the board carries an em dash, a double hyphen or an emoji', () => {
  const said: string[] = [
    ...Object.values(SECTION_TITLES),
    boardEmpty(null),
    boardEmpty('hoshi/kumo'),
    withdrawAsk(true),
    withdrawAsk(false),
    sourceWords('issue'),
    sourceWords('manual'),
    sourceWords('proposal'),
    boardFacts({ proposed: 1, taking: 1, waitingRound: 1, running: 1, starting: 1, waiting: 1 }),
    jobPinFigure(job('j', 'bidding')),
    roundWords(null, NOW).v,
    roundWords(null, NOW).k,
  ];
  const d: Detail = { round: null, bids: [bid('b1')], satOut: [sat('x')], runs: [run({ prNumber: 3 })] };
  for (const status of ['proposed', 'bidding', 'awarded', 'running', 'waiting', 'merged', 'closed', 'failed', 'halted'] as Job['status'][]) {
    for (const r of jobReadouts(job('j', status, { runId: 'r1', awardedBid: 'b1', bidsCloseAt: new Date(NOW + 1000).toISOString() }), d, names, NOW)) said.push(r.v, r.k ?? '');
    said.push(jobPinFigure(job('j', status)));
  }
  for (const f of boardFigures([job('w', 'waiting')], NOW)) said.push(f.value, f.label);
  // The rebuilt screen's own words (Task 6), and the fixed words it still sets.
  said.push(...RAIL.map((r) => r.word), railAria([1, 2, 3, 4, 5]), railSegAria(2, 'bidding'), satOutKey(2), ...ladderHead('tip').flat(), ...Object.values(WORDS));
  for (const src of ['issue', 'manual', 'proposal', 'harness', 'brief'] as const) said.push(sourceWord(src));
  assertVoice(said, 'jobs-words');
});

test('the rebuilt board names its stages, its sources and its sit-outs in a word or two (Task 6)', () => {
  assert.deepEqual(RAIL.map((r) => r.key), ['proposed', 'bidding', 'running', 'waiting', 'done']);
  assert.equal(railAria([3, 6, 2, 1, 0]), 'The pipeline: 3 proposed, 6 bidding, 2 running, 1 waiting on you, 0 done today');
  assert.equal(sourceWord('issue'), 'issue');
  assert.equal(sourceWord('manual'), 'posted');
  assert.equal(sourceWord('proposal'), 'proposed');
  assert.equal(satOutKey(2), 'sat out 2');
  assert.deepEqual(ladderHead('x').map(([h]) => h), ['Firm', 'Price', 'Conf', 'Est', 'EV']);
  assert.equal(WORDS.title, 'Jobs');
});

test('every string jobs-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  assertVoice(words, 'jobs-words');
});
