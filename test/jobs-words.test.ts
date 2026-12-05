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

test('the head figures, in the order work moves; waiting is hot above 0', () => {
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
  // each figure is a key to its section on the board (Dec 5)
  assert.deepEqual(
    f.map((x) => x.sec),
    ['proposed', 'bidding', 'running', 'waiting', 'done', 'failed'],
  );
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
  // What waits on him leads the board, so it leads the stream.
  assert.equal(s[0], 'kumo');
  assert.ok(s.includes('review') && s.indexOf('review') < s.indexOf('assay-kit'), JSON.stringify(s));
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
  assert.equal(sourceWords('deploy-fix'), 'proposed by the city after a failed deploy');
  assert.equal(sourceWords('dependency'), 'proposed by the city from Dependabot’s PRs');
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

// ---------------------------------------------------------------- the job page (screens redesign stage 5, Task 16)

import {
  attemptReadouts,
  flakyNote,
  heldNote,
  jobCredits,
  jobPageReadouts,
  KEPT_PLAN,
  keptPlan,
  LIFE,
  lifeAria,
  lifeRail,
  pageSubject,
  PAGE_WORDS,
  roundFigures,
  whenWords,
} from '../app/src/ui/jobs-words.js';
import type { InspectionView, JobDetail, LedgerRow } from '../shared/types.js';

const at = (min: number): string => new Date(NOW + min * 60_000).toISOString();
let rowId = 0;
const changed = (to: Job['status'], min: number): LedgerRow => ({ id: ++rowId, at: at(min), kind: 'job.changed', data: { to } });
const moved = (kind: string, amount: number, min: number, reason?: string): LedgerRow => ({ id: ++rowId, at: at(min), kind: 'credits.moved', data: { kind, amount, jobId: 'j', from: 'city', to: 'quickset', ...(reason ? { reason } : {}) } });

function detail(j: Job, patch: Partial<JobDetail> = {}): JobDetail {
  return { job: j, bids: [], award: null, satOut: [], runs: [], inspections: [], ledger: [], nextBids: null, school: { appraisal: null, router: [], durability: null, master: null }, ...patch };
}

function insp(checks: Array<Record<string, unknown>>, patch: Partial<InspectionView> = {}): InspectionView {
  return { id: 'i1', runId: 'r1', jobId: 'j', repo: 'hoshi/kumo', reviewerAgentId: null, reviewerFirmId: null, checks, passed: true, pushable: false, design: null, cost: 0, at: at(-5), ...patch } as unknown as InspectionView;
}

const BAD = /NaN|null|undefined|Infinity/;
const said = (rs: Array<{ v: string; k?: string }>): string[] => rs.flatMap((r) => [r.v, r.k ?? '']);

test('the life rail runs posted to done, each stage reached with its time, the stage it stands at lit', () => {
  const j = job('j', 'running', { postedAt: at(-60), runId: 'r1' });
  const ledger = [changed('open', -59), changed('bidding', -50), changed('awarded', -40), changed('running', -39)];
  const rail = lifeRail(j, ledger, run(), NOW);
  assert.deepEqual(rail.stages.map((s) => s.key), ['posted', 'bidding', 'awarded', 'running', 'inspecting', 'shipping', 'done']);
  assert.deepEqual(rail.stages.map((s) => s.state), ['done', 'done', 'done', 'now', 'ahead', 'ahead', 'ahead']);
  assert.equal(rail.stages[1].at, at(-50));
  assert.equal(rail.stages[3].when, whenWords(at(-39), NOW));
  assert.deepEqual(rail.stages.slice(4).map((s) => s.when), ['', '', '']);
  assert.equal(rail.at, 3);
  assert.equal(rail.said, 'Working');
  assert.match(lifeAria(rail), /^The job's life: posted .+, now running, Working$/);
});

test('a job put back on the board starts its life again after posted', () => {
  const j = job('j', 'bidding', { postedAt: at(-300), attempts: 1 });
  const ledger = [changed('bidding', -290), changed('awarded', -280), changed('running', -279), changed('failed', -200), changed('open', -100), changed('bidding', -10)];
  const rail = lifeRail(j, ledger, null, NOW);
  assert.equal(rail.stages[0].at, at(-300));
  assert.equal(rail.stages[1].at, at(-10));
  assert.deepEqual(rail.stages.slice(2).map((s) => s.at), [null, null, null, null, null]);
  assert.equal(rail.at, 1);
});

test('a change waiting for a reviewer stands at inspecting, in the engine’s words', () => {
  const j = job('j', 'inspecting', { runId: 'r1' });
  const rail = lifeRail(j, [changed('inspecting', -3)], run({ stage: 'awaiting-reviewer' }), NOW);
  assert.equal(rail.stages[rail.at].key, 'inspecting');
  assert.equal(rail.said, 'Checks passed, waiting for a reviewer');
  const reads = attemptReadouts(j, run({ stage: 'awaiting-reviewer' }), null);
  assert.equal(reads[0].v, 'waiting for a reviewer');
});

test('a held job stops its rail where it was held, and its note is the engine’s own', () => {
  const note = "held: this job's tests start their own sandbox-exec, which the inspection's sandbox refuses, so the city cannot check the work. Run them by hand or change the job, then resume it.";
  const j = job('j', 'halted', { haltedFrom: 'inspecting', haltNote: note } as Partial<Job>);
  const rail = lifeRail(j, [changed('bidding', -50), changed('awarded', -40), changed('running', -39), changed('inspecting', -20), changed('halted', -10)], null, NOW);
  assert.equal(rail.at, 4);
  assert.equal(rail.tone, 'fail');
  assert.equal(rail.said, 'Held');
  assert.equal(heldNote(j), note);
  assert.equal(heldNote(job('j', 'running')), null);
  assert.deepEqual(jobPageReadouts(j, detail(j), names, NOW)[0], { v: 'held', tone: 'fail' });
});

test('a job with no runs reads its worth and tier, and no figure is ever empty or broken', () => {
  for (const status of ['proposed', 'open', 'bidding', 'awarded', 'failed', 'withdrawn', 'closed'] as Job['status'][]) {
    const j = job('j', status);
    const reads = jobPageReadouts(j, detail(j), names, NOW);
    assert.ok(reads.length > 0, status);
    for (const w of said(reads)) assert.doesNotMatch(w, BAD, `${status}: ${w}`);
    assert.ok(reads.every((r) => r.v.trim().length > 0), status);
    const rail = lifeRail(j, [], null, NOW);
    for (const s of rail.stages) assert.doesNotMatch(`${s.word} ${s.when}`, BAD);
  }
  const j = job('j', 'open');
  assert.deepEqual(jobPageReadouts(j, detail(j), names, NOW).slice(0, 3), [{ v: 'open', tone: 'quiet' }, { v: '60', k: 'cr' }, { v: 'normal', k: 'tier' }]);
});

test('a job with no floor is pinned on its repo; one with a floor that stands, on its floor', () => {
  assert.equal(pageSubject(job('j', 'running'), () => true), 'repo:hoshi/kumo');
  assert.equal(pageSubject(job('j', 'waiting', { floorId: 'f9' }), () => true), 'floor:hoshi/kumo#f9');
  assert.equal(pageSubject(job('j', 'waiting', { floorId: 'f9' }), () => false), 'repo:hoshi/kumo');
});

test('the half-price advance and its clawback read on the head, and the pay on a merge', () => {
  const ledger = [moved('advance', 14.26, -30), moved('clawback', 14.26, -5, 'closed')];
  assert.deepEqual(jobCredits(ledger), { advance: 14.26, clawback: 14.26, pay: 0 });
  const j = job('j', 'closed');
  const reads = jobPageReadouts(j, detail(j, { ledger }), names, NOW);
  assert.ok(reads.some((r) => r.v === '14.26' && r.k === 'cr advance'), JSON.stringify(reads));
  assert.ok(reads.some((r) => r.v === '14.26' && r.k === 'cr taken back' && r.tone === 'warn'), JSON.stringify(reads));
  const m = job('j', 'merged');
  const paid = jobPageReadouts(m, detail(m, { ledger: [moved('advance', 14, -30), moved('pay', 14.52, -1)] }), names, NOW);
  assert.ok(paid.some((r) => r.v === '28.52' && r.k === 'cr paid'), JSON.stringify(paid));
  assert.ok(!paid.some((r) => r.k === 'cr advance'), 'once paid, the advance is part of the pay');
});

test('a kept-plan bid is marked, costs nothing, and the round counts it', () => {
  const kept = bid('b2', { reusedFrom: 'b1', cost: 0 } as Partial<Bid>);
  assert.equal(keptPlan(kept), true);
  assert.equal(keptPlan(bid('b1')), false);
  assert.equal(KEPT_PLAN, 'kept plan');
  const figs = roundFigures([bid('b1', { cost: 1.25 }), kept, bid('b3', { cost: 0.5 })], 2);
  assert.deepEqual(figs, [
    { v: '3', k: 'bids' },
    { v: '1', k: KEPT_PLAN },
    { v: '2', k: 'sat out' },
    { v: '1.75', k: 'cr to bid' },
  ]);
  assert.deepEqual(roundFigures([], 0), [{ v: 'no bids', tone: 'quiet' }]);
});

test('a test check that passed on a second run says so, in the engine’s words', () => {
  const flaky = insp([{ name: 'test', status: 'pass', detail: '1 test failed once and passed when run again (flaky: passed on a second run): clock ticks.', durationMs: 1, testsRun: 40, flakyTests: ['clock ticks'] }]);
  assert.equal(flakyNote(flaky), 'flaky: passed on a second run: clock ticks');
  const older = insp([{ name: 'test', status: 'pass', detail: '2 tests failed once and passed when run again (flaky: passed on a second run): a, b. The first run: ...', durationMs: 1, testsRun: 40 }]);
  assert.equal(flakyNote(older), 'flaky: passed on a second run');
  assert.equal(flakyNote(insp([{ name: 'test', status: 'pass', detail: 'ok', durationMs: 1, testsRun: 4 }])), null);
  assert.equal(flakyNote(null), null);
  const reads = attemptReadouts(job('j', 'waiting'), run({ outcome: null, stage: 'waiting' }), flaky);
  assert.ok(reads.some((r) => r.v === 'flaky' && r.tone === 'warn'), JSON.stringify(reads));
});

test('every run row reads as figures with no broken one', () => {
  for (const outcome of [null, 'merged', 'failed', 'killed', 'capped', 'crashed', 'closed'] as RunView['outcome'][]) {
    const reads = attemptReadouts(job('j', 'running'), run({ outcome, progress: { toolCalls: NaN, filesChanged: 0, testsRun: 0, turns: 0, weightedTokens: 0, credits: NaN, refusals: 0 } }), null);
    for (const w of said(reads)) assert.doesNotMatch(w, BAD, `${outcome}: ${w}`);
  }
});

test('the job page keeps his voice', () => {
  const words: string[] = [...Object.values(PAGE_WORDS), ...LIFE.map((l) => l.word), KEPT_PLAN];
  const j = job('j', 'running', { runId: 'r1' });
  const rail = lifeRail(j, [changed('bidding', -3)], run(), NOW);
  words.push(lifeAria(rail), rail.said, ...rail.stages.map((s) => s.when));
  words.push(...said(jobPageReadouts(j, detail(j, { runs: [run()] }), names, NOW)), ...said(roundFigures([bid('b1')], 1)));
  assertVoice(words, 'jobs-words (the job page)');
});

test('a stage the job never lived on its way here is skipped, not lit (round 2)', () => {
  const j = job('j', 'closed', { postedAt: at(-60) });
  const rail = lifeRail(j, [changed('bidding', -50), changed('awarded', -40), changed('closed', -5)], null, NOW);
  assert.deepEqual(rail.stages.map((s) => s.state), ['done', 'done', 'done', 'skipped', 'skipped', 'skipped', 'now']);
  assert.match(lifeAria(rail), /^The job's life: posted .+, bidding .+, awarded .+, done .+, now done, Closed without merging$/);
  // With no status change on record (a ledger not read yet), the stages before stay lit.
  assert.deepEqual(lifeRail(job('j', 'running'), [], null, NOW).stages.slice(0, 4).map((s) => s.state), ['done', 'done', 'done', 'now']);
});
