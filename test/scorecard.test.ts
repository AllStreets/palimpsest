/**
 * The two-week test's scorecard (two-week engine plan, step 3): GET
 * /api/scorecard answers the very rows `npm run scorecard` prints, from one
 * reader, on a sample database planted across two weeks; the local share and
 * the award rate are worked out right; a failed run's reasons fall in their
 * categories; and the endpoint is counted once a minute and again when a run
 * ends. A temp home throughout (guild fixtures); no model, gh or real home.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { emit } from '../engine/events.js';
import { scorecardWeeks } from '../engine/market/scorecard.js';
import { startServer, type StartedServer } from '../engine/server.js';
import { patchSettings } from '../engine/settings.js';
import { awardRate, failureReasons, isLocalModel, localShare, rankReasons, scoreWeek } from '../shared/scorecard.js';
import type { ScorecardView, ScorecardWeek } from '../shared/types.js';
import { setUp, tearDown, tempDir } from './guild-fixtures.js';

const ROOT = join(import.meta.dirname, '..');
let server: StartedServer | null = null;

beforeEach(() => {
  setUp('scorecard');
  patchSettings({ ollamaHost: '127.0.0.1:1' });
});

afterEach(async () => {
  try {
    if (server) await server.close();
  } finally {
    server = null;
    await tearDown();
  }
});

after(() => {
  setTimeout(() => {
    console.error(`scorecard: still open after the last test: ${process.getActiveResourcesInfo().join(', ')}`);
    process.exit(1);
  }, 15_000).unref();
});

// ---------------------------------------------------------------- the sample database

/** A Monday and the Monday after, local, so the weeks are known whatever the time zone. */
const W1 = new Date(2026, 10, 16, 10, 0, 0).getTime();
const W2 = new Date(2026, 10, 23, 10, 0, 0).getTime();
const DAY = 86_400_000;

let n = 0;
function plantRun(at: number, over: Record<string, unknown> = {}): string {
  const id = `run-s${n++}`;
  const run = { id, jobId: `job-${id}`, model: 'claude:sonnet', startedAt: new Date(at - 3_600_000).toISOString(), endedAt: new Date(at).toISOString(), outcome: 'merged', endedReason: null, unattended: false, inspectionId: null, progress: { credits: 10 }, ...over };
  openDb().prepare("INSERT INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, 'acme/widgets', 'done', ?)").run(id, run.jobId as string, JSON.stringify(run));
  return id;
}

function plantLedger(kind: string, at: number, data: Record<string, unknown>): void {
  openDb().prepare('INSERT INTO ledger (at, kind, json, job_id, run_id) VALUES (?, ?, ?, ?, ?)').run(new Date(at).toISOString(), kind, JSON.stringify(data), (data.jobId as string) ?? null, (data.runId as string) ?? null);
}

function plantInspection(runId: string, checks: Array<{ name: string; status: string }>): string {
  const id = `insp-${runId}`;
  openDb().prepare('INSERT INTO inspections (id, run_id, json) VALUES (?, ?, ?)').run(id, runId, JSON.stringify({ id, runId, checks: checks.map((c) => ({ ...c, detail: '', durationMs: 1, logPath: null, testsRun: null })) }));
  return id;
}

/** Two weeks of work: Claude and local merges, a revert, failures of each kind, bid charges and award rounds. */
function plantSample(): void {
  // Week one: three kept merges (one local, one unattended), one reverted, a crash, a capped run, a failed inspection.
  plantRun(W1, { model: 'claude:sonnet' });
  plantRun(W1 + DAY, { model: 'ollama:qwen3-coder:30b', unattended: true, progress: { credits: 2 } });
  plantRun(W1 + 2 * DAY, { model: 'mlx:graduate', progress: { credits: 1.5 } });
  const back = plantRun(W1 + 2 * DAY, { model: 'claude:sonnet' });
  plantLedger('merge.reverted', W1 + 3 * DAY, { runId: back });
  plantRun(W1 + 3 * DAY, { outcome: 'crashed', endedReason: 'The install failed: npm ci exited 1' });
  plantRun(W1 + 3 * DAY, { outcome: 'capped', endedReason: 'The run reached a cap.' });
  const failed = `run-s${n}`;
  plantRun(W1 + 4 * DAY, { outcome: 'failed', endedReason: 'The change failed inspection.', inspectionId: plantInspection(failed, [{ name: 'test', status: 'fail' }, { name: 'review', status: 'fail' }, { name: 'build', status: 'pass' }]) });
  plantRun(W1 + 4 * DAY, { outcome: 'closed', endedReason: 'The issue was closed.' });
  plantLedger('credits.moved', W1, { kind: 'bid', amount: 4 });
  plantLedger('credits.moved', W1, { kind: 'run', amount: 99 });
  // Rounds: two awarded, one with bids and none chosen, one with no bid at all (not counted).
  plantLedger('job.awarded', W1, { jobId: 'j1', considered: [{ id: 'b1' }], chosen: { id: 'b1' } });
  plantLedger('job.awarded', W1, { jobId: 'j2', considered: [{ id: 'b2' }, { id: 'b3' }], chosen: { id: 'b3' } });
  plantLedger('job.awarded', W1, { jobId: 'j3', considered: [{ id: 'b4' }], chosen: null });
  plantLedger('job.awarded', W1, { jobId: 'j4', considered: [], chosen: null });

  // Week two: one Claude merge, two failures on the test check, an inconclusive inspection.
  plantRun(W2, { progress: { credits: 30 } });
  for (let i = 0; i < 2; i++) {
    const id = `run-s${n}`;
    plantRun(W2 + DAY, { outcome: 'failed', endedReason: 'The change failed inspection.', inspectionId: plantInspection(id, [{ name: 'test', status: 'fail' }]) });
  }
  plantRun(W2 + DAY, { outcome: 'crashed', endedReason: 'The inspection could not reach a verdict: the test check ran out of time' });
  plantLedger('credits.moved', W2, { kind: 'bid', amount: 6 });
  plantLedger('job.awarded', W2, { jobId: 'j5', considered: [{ id: 'b5' }], chosen: null });
}

/** What `npm run scorecard` prints for a week, as fields. */
function line(w: ScorecardWeek): string[] {
  const pct = (x: number | null) => (x === null ? 'none' : `${Math.round(x * 100)}%`);
  return [w.week, String(w.runs), String(w.merged), String(w.unattended), String(w.reverted), String(w.broken), w.credits.toFixed(1), w.perMerge === null ? 'none' : w.perMerge.toFixed(1), pct(w.localShare), pct(w.awardRate)];
}

function cli(): string[][] {
  const r = spawnSync(process.execPath, ['--no-warnings', '--import', 'tsx', join(ROOT, 'tools', 'scorecard.ts')], { cwd: ROOT, env: { ...process.env, PALIMPSEST_HOME: join(tempDir, 'home') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout
    .split('\n')
    .filter((l) => /^\d{4}-\d{2}-\d{2} /.test(l))
    .map((l) => l.trim().split(/\s+/));
}

async function getScorecard(): Promise<ScorecardView> {
  server ??= await startServer({ port: 0, claudeSettingsPath: join(tempDir, 'claude-settings.json'), keychain: join(tempDir, 'fake.keychain-db') });
  const res = await fetch(`http://127.0.0.1:${server.port}/api/scorecard`);
  assert.equal(res.status, 200);
  return (await res.json()) as ScorecardView;
}

// ---------------------------------------------------------------- the endpoint and the CLI

test('GET /api/scorecard answers the rows npm run scorecard prints, from the same reader', async () => {
  plantSample();
  const view = await getScorecard();
  const printed = cli();
  assert.deepEqual(view.weeks.map(line), printed, 'the endpoint and the CLI show the same numbers');
  assert.deepEqual(view.weeks.map((w) => w.week), [scoreWeek(W1), scoreWeek(W2)]);

  const [a, b] = view.weeks;
  // Week one, worked by hand: 8 runs; 3 kept, 1 away, 1 reverted; crashed only (capped is not broken); credits 10 + 2 + 1.5 + 10 + 10 x 4 others, plus the 4 bid credits.
  assert.equal(a.runs, 8);
  assert.equal(a.merged, 3);
  assert.equal(a.unattended, 1);
  assert.equal(a.reverted, 1);
  assert.equal(a.broken, 1);
  assert.equal(a.credits, 10 + 2 + 1.5 + 10 + 10 + 10 + 10 + 10 + 4);
  assert.equal(a.perMerge, a.credits / 3);
  assert.equal(a.localMerged, 2, 'Ollama and MLX are local');
  assert.equal(a.localShare, 2 / 3);
  assert.deepEqual([a.rounds, a.awarded, a.awardRate], [3, 2, 2 / 3], 'a round with no bid is not counted');
  assert.deepEqual(a.failures, [
    { reason: 'capped', n: 1 },
    { reason: 'check:review', n: 1 },
    { reason: 'check:test', n: 1 },
    { reason: 'install', n: 1 },
  ]);

  // Week two: one Claude merge, no award, the test check twice.
  assert.equal(b.merged, 1);
  assert.equal(b.localShare, 0);
  assert.equal(b.credits, 30 + 10 + 10 + 10 + 6);
  assert.deepEqual([b.rounds, b.awarded, b.awardRate], [1, 0, 0]);
  assert.deepEqual(b.failures, [
    { reason: 'check:test', n: 2 },
    { reason: 'inconclusive', n: 1 },
  ]);
  // The reader the endpoint answers from, read in process, is the same.
  assert.deepEqual(scorecardWeeks(openDb()), view.weeks);
});

test('the scorecard is counted once a minute and again when a run ends', async () => {
  plantRun(W2);
  const first = await getScorecard();
  plantRun(W2 + DAY);
  const cached = await getScorecard();
  assert.equal(cached.at, first.at, 'read again within the minute, the count is the one already made');
  assert.equal(cached.weeks[0].merged, 1);
  emit('run.ended', { runId: 'run-x', outcome: 'merged', reason: null });
  const fresh = await getScorecard();
  assert.equal(fresh.weeks[0].merged, 2, 'a run ending clears it');
});

test('an empty home has an empty scorecard', async () => {
  assert.deepEqual((await getScorecard()).weeks, []);
  assert.deepEqual(cli(), []);
});

// ---------------------------------------------------------------- the math

test('local means Ollama or MLX, never Claude or the API', () => {
  assert.equal(isLocalModel('ollama:qwen2.5-coder:7b'), true);
  assert.equal(isLocalModel('mlx:graduate-1'), true);
  assert.equal(isLocalModel('claude:sonnet'), false);
  assert.equal(isLocalModel('anthropic:claude-haiku'), false);
  assert.equal(isLocalModel(undefined), false);
});

test('the local share is the local merges over the kept merges, none with no merge', () => {
  assert.equal(localShare(0, 0), null);
  assert.equal(localShare(4, 1), 0.25);
  assert.equal(localShare(3, 3), 1);
  assert.equal(localShare(2, 5), 1, 'never past the whole');
  assert.equal(localShare(5, 0), 0);
});

test('the award rate is the rounds with an award over the rounds with bids', () => {
  assert.deepEqual(awardRate([]), { rounds: 0, awarded: 0, rate: null });
  assert.deepEqual(awardRate([{ considered: [], chosen: null }]), { rounds: 0, awarded: 0, rate: null }, 'no bid, no round');
  assert.deepEqual(awardRate([{ considered: [1], chosen: { id: 'a' } }, { considered: [1, 2], chosen: null }, { considered: [], chosen: null }, { considered: [1], chosen: null }, { considered: [1], chosen: { id: 'b' } }]), { rounds: 4, awarded: 2, rate: 0.5 });
  assert.deepEqual(awardRate([{ chosen: { id: 'a' } }]), { rounds: 1, awarded: 1, rate: 1 }, 'a chosen bid is a bid');
});

test('a failed run falls in its categories: the checks its inspection failed, else its reason', () => {
  assert.deepEqual(failureReasons({ outcome: 'merged', endedReason: null }), []);
  assert.deepEqual(failureReasons({ outcome: 'closed', endedReason: 'The issue was closed.' }), []);
  assert.deepEqual(failureReasons({ outcome: null, endedReason: null }), []);
  assert.deepEqual(failureReasons({ outcome: 'failed', endedReason: 'The change failed inspection.' }, ['test', 'test', 'lint']), ['check:test', 'check:lint']);
  assert.deepEqual(failureReasons({ outcome: 'failed', endedReason: 'The change failed inspection.' }), ['inspection']);
  assert.deepEqual(failureReasons({ outcome: 'failed', endedReason: 'The run finished without changing anything.' }), ['no-change']);
  assert.deepEqual(failureReasons({ outcome: 'crashed', endedReason: 'The inspection could not reach a verdict: x' }), ['inconclusive']);
  assert.deepEqual(failureReasons({ outcome: 'crashed', endedReason: "Could not fetch the repo's latest commits: timeout" }), ['sync']);
  assert.deepEqual(failureReasons({ outcome: 'crashed', endedReason: 'Claude could not sign in; the city will try again' }), ['sign-in']);
  assert.deepEqual(failureReasons({ outcome: 'crashed', endedReason: 'The engine stopped during the run.' }), ['stopped']);
  assert.deepEqual(failureReasons({ outcome: 'killed', endedReason: 'The hard stop: a usage window reached the hard stop, so Claude work stopped.' }), ['hard-stop']);
  assert.deepEqual(failureReasons({ outcome: 'killed', endedReason: 'The run was stopped.' }), ['killed']);
  assert.deepEqual(failureReasons({ outcome: 'capped', endedReason: 'Out of tool calls.' }), ['capped']);
  assert.deepEqual(failureReasons({ outcome: 'crashed', endedReason: 'TypeError: x is undefined', engineFault: true }), ['engine']);
  assert.deepEqual(failureReasons({ outcome: 'crashed', endedReason: 'TypeError: x is undefined' }), ['crashed']);
  assert.deepEqual(failureReasons({ outcome: 'failed', endedReason: 'something new' }), ['other']);
});

test('reasons are ranked commonest first, ties by name, five at most', () => {
  assert.deepEqual(rankReasons(['b', 'a', 'b', 'c', 'a', 'b']), [
    { reason: 'b', n: 3 },
    { reason: 'a', n: 2 },
    { reason: 'c', n: 1 },
  ]);
  assert.equal(rankReasons(['a', 'b', 'c', 'd', 'e', 'f', 'g']).length, 5);
});

test('a week is its Monday, local', () => {
  assert.equal(scoreWeek(new Date(2026, 10, 22, 23, 30).toISOString()), '2026-11-16', 'Sunday night is the week before');
  assert.equal(scoreWeek(new Date(2026, 10, 23, 0, 5).getTime()), '2026-11-23');
});
