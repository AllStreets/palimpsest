/**
 * The run page's and the inspection page's words (screens redesign stage 5, Task 18): the head's figures, the
 * engine's states this week in the engine's own words (a change waiting for a reviewer, a check out of its
 * baseline-sized cap, flaky tests, the nested sandbox, the reviewer's model and whether its review may merge a change
 * by itself, the protected branch's shipping notes). Pure functions, no DOM.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { unansweredWhy } from '../engine/guild/checks.js';
import { NEEDS_UNSANDBOXED } from '../engine/market/runs.js';
import { CHECK_MS, MAX_REVIEW_WAIT_MS } from '../shared/market-rules.js';
import type { CheckView, InspectionView, Job, LedgerRow, RunView } from '../shared/types.js';
import * as voiceOf from '../app/src/ui/run-words.js';
import {
  checkNotes,
  checkReadouts,
  inspectionReadouts,
  parkedNote,
  reviewerWords,
  runCounts,
  runHeld,
  runReadouts,
  runStage,
  shipNotes,
} from '../app/src/ui/run-words.js';
import { assertVoice, exportedStrings } from './voice.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const progress = { toolCalls: 41, filesChanged: 2, testsRun: 286, turns: 19, weightedTokens: 0, credits: 4.6213, refusals: 2 };
const run = (o: Partial<RunView> = {}): RunView => ({
  id: 'run-1', jobId: 'job-1', bidId: 'bid-1', agentId: 'a', firmId: 'f', repo: 'tidewater/harbor-ledger', model: 'claude:haiku', branch: 'palimpsest/job-1',
  baseSha: null, headSha: null, stage: 'working', outcome: null, endedReason: null, progress, startedAt: new Date(NOW - 40 * 60_000).toISOString(), endedAt: null,
  prNumber: null, prUrl: null, mergeSha: null, inspectionId: null, scar: false, unattended: false, ...o,
});
const check = (o: Partial<CheckView> & { name: CheckView['name'] }): CheckView => ({ status: 'pass', detail: '', durationMs: 1000, testsRun: null, log: null, ...o });
const insp = (o: Partial<InspectionView> = {}): InspectionView => ({
  id: 'insp-1', runId: 'run-1', jobId: 'job-1', repo: 'tidewater/harbor-ledger', reviewerAgentId: 'r', reviewerFirmId: 'rf', reviewerModel: 'claude:sonnet',
  checks: [check({ name: 'install', durationMs: 29_000 }), check({ name: 'test', durationMs: 61_000, testsRun: 99 }), check({ name: 'review', durationMs: 57_000 })],
  passed: true, pushable: true, design: null, cost: 0.42, at: new Date(NOW).toISOString(), ...o,
});
const vs = (rs: Array<{ v: string }>): string[] => rs.map((r) => r.v);

test('the head reads where the run stands, how long it has gone, and its credits against the bid', () => {
  const r = runReadouts(run(), 28.52, NOW);
  assert.deepEqual(r[0], { v: 'working', tone: 'ok' });
  assert.deepEqual(r[1], { v: '40 min', k: 'so far' });
  assert.deepEqual(r[2], { v: '4.62', k: 'cr of 28.52' });
  // Over the bid, the credits warn; with no bid, they are plain credits.
  assert.equal(runReadouts(run({ progress: { ...progress, credits: 30 } }), 28.52, NOW)[2].tone, 'warn');
  assert.deepEqual(runReadouts(run(), null, NOW)[2], { v: '4.62', k: 'cr' });
  // Ended: how long it ran and how it ended.
  const ended = runReadouts(run({ outcome: 'failed', stage: 'done', endedAt: new Date(NOW - 10 * 60_000).toISOString() }), 28.52, NOW);
  assert.deepEqual(ended[0], { v: 'failed', tone: 'fail' });
  assert.deepEqual(ended[1], { v: '30 min', k: 'ran' });
  assert.deepEqual(runReadouts(run({ startedAt: new Date(NOW - 3 * 3_600_000).toISOString() }), null, NOW)[1], { v: '3 h', k: 'so far' });
});

test('a run waiting for a reviewer says so, in warn, with the engine\'s wait note', () => {
  const parked = run({ stage: 'awaiting-reviewer', reviewWait: { since: new Date(NOW - 30 * 60_000).toISOString(), reason: 'every reviewer from another firm is busy', checks: [], diff: { files: [], lines: 0, sha256: '', patchPath: '' }, reviewChars: 900 } });
  assert.deepEqual(runStage(parked), { v: 'waiting for a reviewer', tone: 'warn' });
  const note = parkedNote(parked, NOW);
  assert.ok(note);
  assert.match(note, /^Checks passed, waiting for a reviewer since \d\d:\d\d: every reviewer from another firm is busy\./);
  assert.match(note, new RegExp(`back on the board after ${MAX_REVIEW_WAIT_MS / 3_600_000} hours`));
  assert.equal(parkedNote(run(), NOW), null);
  // No reason on record: the board's own words alone.
  assert.match(parkedNote(run({ stage: 'awaiting-reviewer' }), NOW) ?? '', /^Checks passed, waiting for a reviewer\./);
});

test('the counts are whole and never print NaN, null or undefined', () => {
  assert.deepEqual(vs(runCounts(progress)), ['41', '2', '286', '19', '2']);
  assert.deepEqual(runCounts(progress).map((r) => r.k), ['tool calls', 'files', 'tests run', 'turns', 'refused']);
  assert.equal(runCounts(progress)[4].tone, 'warn');
  const empty = runCounts({ toolCalls: NaN, filesChanged: 1, testsRun: -1, turns: 0, weightedTokens: 0, credits: 0, refusals: 0 });
  assert.deepEqual(vs(empty), ['0', '1', '0', '0', '0']);
  assert.equal(empty[1].k, 'file');
  for (const r of [...empty, ...runReadouts(run({ progress: { ...progress, credits: NaN }, startedAt: 'nope' }), null, NOW)]) assert.ok(!/NaN|null|undefined/.test(`${r.v} ${r.k ?? ''}`), JSON.stringify(r));
});

test('a check out of time says its baseline-sized cap in the engine\'s words', () => {
  const late = check({ name: 'test', status: 'fail', inconclusive: 'timed out', limitMs: 23 * 60_000 });
  assert.deepEqual(checkNotes(late), [{ text: unansweredWhy(late as never), tone: 'warn' }]);
  assert.match(checkNotes(late)[0].text, /ran out of its 23 minute limit$/);
  // An older row has no limit: the old 15 minutes.
  const old = check({ name: 'build', status: 'fail', inconclusive: 'timed out' });
  assert.match(checkNotes(old)[0].text, new RegExp(`ran out of its ${CHECK_MS / 60_000} minute limit$`));
  assert.ok(checkReadouts(late).some((r) => r.v === 'out of time' && r.tone === 'warn'));
});

test('the nested sandbox reads as the engine says it, and the held job\'s note word for word', () => {
  const nested = check({ name: 'test', status: 'fail', inconclusive: 'nested sandbox', sandboxRefused: ['test/sandbox.test.ts'] });
  assert.deepEqual(checkNotes(nested), [{ text: unansweredWhy(nested as never), tone: 'warn' }]);
  assert.ok(checkReadouts(nested).some((r) => r.v === 'inconclusive' && r.tone === 'warn'));
  const held = { status: 'halted', haltNote: NEEDS_UNSANDBOXED } as Job;
  assert.equal(runHeld(held), NEEDS_UNSANDBOXED);
  assert.equal(runHeld({ status: 'running', haltNote: null } as unknown as Job), null);
  assert.equal(runHeld(null), null);
});

test('flaky tests read from check.flakyTests, named', () => {
  const flaky = check({ name: 'test', flakyTests: ['berth sorts by local day', 'pilot board'] });
  assert.deepEqual(checkNotes(flaky), [{ text: 'flaky: passed on a second run: berth sorts by local day, pilot board', tone: 'warn' }]);
  assert.ok(checkReadouts(flaky).some((r) => r.v === 'flaky'));
  assert.deepEqual(checkNotes(check({ name: 'test' })), []);
});

test('the reviewer\'s model, and whether a Claude review lets the change merge by itself', () => {
  const claude = reviewerWords(insp());
  assert.deepEqual(claude.reads, [{ v: 'claude:sonnet', k: 'its model' }, { v: 'may merge by itself', tone: 'ok' }]);
  assert.equal(claude.line, 'reviewed by claude:sonnet, a Claude model; a Claude review can merge a change by itself');
  const local = reviewerWords(insp({ reviewerModel: 'ollama:qwen3' }));
  assert.deepEqual(local.reads[1], { v: 'opens a PR', tone: 'warn' });
  // The engine's own sentence (ship.ts), word for word.
  assert.equal(local.line, 'reviewed by ollama:qwen3, not a Claude model; only a Claude review can merge a change by itself, so this change goes up as a PR and waits for you');
  assert.match(reviewerWords(insp({ reviewerModel: null })).line ?? '', /^reviewed by a model not on record, not a Claude model/);
  // No review was made: nothing to say about one.
  const none = reviewerWords(insp({ checks: [check({ name: 'install' })] }));
  assert.deepEqual(none, { reads: [], line: null });
});

test('the inspection\'s head: its verdict, the checks passed, the time, the cost', () => {
  const r = inspectionReadouts(insp({ passed: false, checks: [check({ name: 'install' }), check({ name: 'scope', status: 'fail' }), check({ name: 'review', status: 'fail' }), check({ name: 'design', status: 'skipped' })] }));
  assert.deepEqual(r[0], { v: 'failed', tone: 'fail' });
  assert.deepEqual(r[1], { v: '1 of 4', k: 'checks passed' });
  assert.deepEqual(r[2], { v: '4 s', k: 'took' });
  assert.deepEqual(r[3], { v: '0.42', k: 'cr' });
  assert.deepEqual(inspectionReadouts(insp({ inconclusive: 'a check never answered' }))[0], { v: 'inconclusive', tone: 'warn' });
  assert.deepEqual(inspectionReadouts(insp())[0], { v: 'passed', tone: 'ok' });
  assert.ok(!inspectionReadouts(insp({ cost: 0 })).some((x) => x.k === 'cr'), 'no model called, no cost figure');
});

test('the shipping notes are the engine\'s run notes for this run, word for word, with their tone', () => {
  const row = (id: number, data: Record<string, unknown>, kind = 'run.note'): LedgerRow => ({ id, at: new Date(NOW).toISOString(), kind, data });
  const ledger = [
    row(1, { runId: 'run-1', note: 'main is protected, so push mode opens a PR and merges it' }),
    row(2, { runId: 'run-1', note: 'merged PR #12 by itself with a squash: main is protected and takes changes only through a pull request', pr: 12 }),
    row(3, { runId: 'run-2', note: 'main moved since the checks ran, so the change waits for you' }),
    row(4, { runId: 'run-1', note: 'main moved since the checks ran, so the change waits for you' }),
    row(5, { runId: 'run-1', note: 'reviewed by ollama:qwen3, not a Claude model; only a Claude review can merge a change by itself, so this change goes up as a PR and waits for you' }),
    row(6, { runId: 'run-1' }, 'pr.opened'),
    row(7, { runId: 'run-1', note: '<img src=x onerror=alert(1)>\u202e' }),
  ];
  const notes = shipNotes(ledger, 'run-1');
  assert.deepEqual(notes.map((n) => n.kind), ['protected', 'merged', 'moved', 'review', 'note']);
  assert.deepEqual(notes.map((n) => n.tone), ['quiet', 'ok', 'warn', 'warn', 'quiet']);
  assert.equal(notes[1].text, 'merged PR #12 by itself with a squash: main is protected and takes changes only through a pull request');
  assert.equal(notes[2].text, 'main moved since the checks ran, so the change waits for you');
  assert.ok(!notes[4].text.includes('\u202e'), 'cleaned');
  assert.deepEqual(shipNotes([], 'run-1'), []);
});

test('every string run-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  const parked = run({ stage: 'awaiting-reviewer' });
  words.push(parkedNote(parked, NOW) ?? '', ...vs(runReadouts(run(), 28.52, NOW)), ...runCounts(progress).map((r) => r.k ?? ''));
  words.push(reviewerWords(insp()).line ?? '', reviewerWords(insp({ reviewerModel: 'ollama:qwen3' })).line ?? '');
  for (const r of inspectionReadouts(insp())) words.push(r.v, r.k ?? '');
  assertVoice(words, 'run-words');
});

import { runRail } from '../app/src/ui/run-words.js';

test('the stage rail lights where the run stands, each stage with its time, a stop in its tone', () => {
  const row = (id: number, stage: string, runId = 'run-1'): LedgerRow => ({ id, at: new Date(NOW - (10 - id) * 60_000).toISOString(), kind: 'run.stage', data: { runId, stage } });
  const ledger = [row(1, 'installing'), row(2, 'working'), row(3, 'inspecting', 'run-2')];
  const live = runRail(run(), ledger);
  assert.deepEqual(live.stages.map((s) => s.state), ['done', 'done', 'now', 'ahead', 'ahead']);
  assert.ok(live.stages.slice(0, 3).every((s) => /^\d\d:\d\d$/.test(s.when)));
  assert.equal(live.stages[3].when, '');
  assert.equal(live.tone, null);
  assert.equal(live.moving, true);
  // Parked for a reviewer: it stands at inspecting, in warn, and nothing moves.
  const parked = runRail(run({ stage: 'awaiting-reviewer' }), [...ledger, row(4, 'inspecting'), row(5, 'awaiting-reviewer')]);
  assert.equal(parked.stages.find((s) => s.state === 'now')?.key, 'inspecting');
  assert.equal(parked.tone, 'warn');
  assert.equal(parked.moving, false);
  // Failed at inspection, with no rows on record: it stops at inspecting in the fail ink.
  const failed = runRail(run({ stage: 'done', outcome: 'failed', inspectionId: 'insp-1' }), []);
  assert.equal(failed.stages.find((s) => s.state === 'now')?.key, 'inspecting');
  assert.equal(failed.tone, 'fail');
  // Merged: every stage lived.
  assert.ok(runRail(run({ stage: 'done', outcome: 'merged' }), []).stages.every((s) => s.state === 'done'));
  assert.match(live.aria, /^The run's stages: preparing at \d\d:\d\d, installing at \d\d:\d\d, working at \d\d:\d\d; working$/);
});
