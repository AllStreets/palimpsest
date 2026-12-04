import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { paths } from '../engine/home.js';
import {
  acquire,
  callPaused,
  charge,
  claimLocalForSchool,
  creditEntries,
  JUDGE_ESTIMATE,
  lastSseAt,
  liveWork,
  noteSseClients,
  onHardStop,
  PLAN_ESTIMATE,
  registerKeepAwake,
  resetBudget,
  REVIEW_ESTIMATE,
  schoolClaudeSpent,
  sseClientCount,
  treasury,
  unattended,
} from '../engine/market/budget.js';
import type { Lease } from '../engine/market/budget.js';
import { localDay } from '../engine/market/report.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { recordSessionReading } from '../engine/usage.js';
import { openDb } from '../engine/db.js';
import type { ModelRef } from '../shared/types.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 14:00 local time: daytime, so only the SSE count decides whether the city is attended. */
const NOW = new Date(2026, 10, 9, 14, 0, 0).getTime();

let tempDir: string;
let previousHome: string | undefined;
let previousProjects: string | undefined;
let previousFlag: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  previousProjects = process.env.PALIMPSEST_CLAUDE_PROJECTS;
  previousFlag = process.env.PALIMPSEST_TEST_PROJECTS;
  process.env.PALIMPSEST_TEST_PROJECTS = '1';
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-budget-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  process.env.PALIMPSEST_CLAUDE_PROJECTS = join(tempDir, 'projects');
  mkdirSync(join(tempDir, 'projects'), { recursive: true });
  resetBudget();
  noteSseClients(1, NOW - MIN);
});

afterEach(() => {
  resetBudget();
  if (previousFlag === undefined) delete process.env.PALIMPSEST_TEST_PROJECTS;
  else process.env.PALIMPSEST_TEST_PROJECTS = previousFlag;
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  if (previousProjects === undefined) delete process.env.PALIMPSEST_CLAUDE_PROJECTS;
  else process.env.PALIMPSEST_CLAUDE_PROJECTS = previousProjects;
  rmSync(tempDir, { recursive: true, force: true });
});

/** Writes the latest reading as the hook does (seconds). */
function reading(o: { at?: number; five: number; seven?: number; fiveResets?: number; sevenResets?: number }): void {
  const at = o.at ?? NOW;
  writeFileSync(
    join(paths().usage, 'latest.json'),
    JSON.stringify({
      at: Math.floor(at / 1000),
      rate_limits: {
        five_hour: { used_percentage: o.five, resets_at: o.fiveResets ?? Math.floor((NOW + HOUR) / 1000) },
        seven_day: { used_percentage: o.seven ?? 10, resets_at: o.sevenResets ?? Math.floor((NOW + 3 * 24 * HOUR) / 1000) },
      },
    }),
  );
}

function spend(o: { model?: ModelRef; weighted?: number; usd?: number; credits?: number; at: number; unattended?: boolean }): number {
  return charge({
    runId: 'run-x',
    firmId: 'quickset',
    model: o.model ?? 'claude:opus',
    kind: 'run',
    usage: { weightedTokens: o.weighted ?? 0, seconds: 0, usd: o.usd ?? 0, credits: o.credits ?? 0 },
    unattended: o.unattended ?? false,
    at: o.at,
  });
}

async function lease(model: ModelRef, kind: 'plan' | 'work', now = NOW, waitUntil?: number): Promise<Lease> {
  const r = await acquire(model, kind, PLAN_ESTIMATE, { now, waitUntil });
  if (!r.ok) throw new Error(`expected a lease, got ${JSON.stringify(r.reason)}`);
  return r.lease;
}

function near(a: number, b: number): void {
  assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
}

test('estimate grows with staleness margin', () => {
  reading({ five: 10, seven: 20, fiveResets: Math.floor((NOW + 4 * HOUR) / 1000) });
  // 60,000 weighted tokens is one percent at the assumed rate, and 10 credits.
  assert.equal(spend({ weighted: 60_000, at: NOW + MIN }), 10);

  const t1 = treasury(NOW + HOUR);
  near(t1.fiveHour.estimatedPct, 10 + 1 * 1.1);
  assert.equal(t1.fiveHour.usedPct, 10);
  near(t1.fiveHour.cityPct, 1);
  const t3 = treasury(NOW + 3 * HOUR);
  near(t3.fiveHour.estimatedPct, 10 + 1 * 1.3);
  // Once the window resets, his used share starts again from zero; the city's spend since the reset still counts.
  const t5 = treasury(NOW + 4 * HOUR + MIN);
  assert.equal(t5.fiveHour.usedPct, 0);
  near(t5.fiveHour.estimatedPct, 0);
  assert.ok(t3.sevenDay.estimatedPct > t1.sevenDay.estimatedPct);
  assert.ok(t3.sevenDay.estimatedPct > 20);
  assert.equal(t3.tokensPerPct, 60_000);
  assert.equal(t3.calibrated, false);
});

test('paused stale after five hours and resumes with resumeStaleUntil', async () => {
  reading({ five: 10, fiveResets: Math.floor((NOW + 10 * HOUR) / 1000) });
  const later = NOW + 5 * HOUR + MIN;
  assert.equal(treasury(NOW + HOUR).paused, null);
  assert.equal(treasury(later).paused?.reason, 'stale');

  const refused = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: later });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal((refused.reason as { reason: string }).reason, 'stale');
  // Local models ignore staleness.
  const local = await acquire('ollama:qwen3:30b', 'work', 10, { now: later });
  assert.equal(local.ok, true);

  patchSettings({ resumeStaleUntil: later + HOUR });
  assert.equal(treasury(later).paused, null);
  const ok = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: later });
  assert.equal(ok.ok, true);
});

/** A reading one of the city's own Claude sessions took, as claude.ts records it. */
function sessionReading(at: number, o: { five?: number; seven?: number; fiveResets?: number } = {}): void {
  recordSessionReading({
    at,
    fiveHour: { usedPercentage: o.five ?? 10, resetsAt: o.fiveResets ?? Math.floor((at + HOUR) / 1000) },
    sevenDay: { usedPercentage: o.seven ?? 10, resetsAt: Math.floor((NOW + 3 * 24 * HOUR) / 1000) },
  });
}

test("a stale reading lets one Claude call through to take a fresh reading, once the city's own sessions have given one", async () => {
  // His hook last read the plan seven hours ago, a city session six hours ago; that five-hour window has reset since.
  reading({ at: NOW - 7 * HOUR, five: 30, fiveResets: Math.floor((NOW - 3 * HOUR) / 1000) });
  sessionReading(NOW - 6 * HOUR, { fiveResets: Math.floor((NOW - 2 * HOUR) / 1000) });
  assert.equal(treasury(NOW).paused, null, 'a probe may go');

  const probe = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(probe.ok, true);
  // While it is out, every other Claude call waits on the reading it brings back; local models carry on.
  assert.equal(treasury(NOW).paused?.reason, 'stale');
  const second = await acquire('claude:haiku', 'work', PLAN_ESTIMATE, { now: NOW });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.reason.reason, 'stale');
  assert.equal((await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW })).ok, true);
  if (probe.ok) probe.lease.release();

  // A probe that brought no reading back is not followed by another until an hour has passed.
  const soon = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW + 30 * MIN });
  assert.equal(soon.ok, false);
  const hourOn = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW + HOUR + MIN });
  assert.equal(hourOn.ok, true);

  // The reading its session brings back ends the pause: every slot is open again.
  sessionReading(NOW + HOUR + 2 * MIN);
  assert.equal(treasury(NOW + HOUR + 3 * MIN).paused, null);
  assert.equal((await acquire('claude:haiku', 'work', PLAN_ESTIMATE, { now: NOW + HOUR + 3 * MIN })).ok, true);
});

test('only a plan call may be the probe past a stale reading: a run, a school lease or a review never goes out blind', async () => {
  reading({ at: NOW - 7 * HOUR, five: 30, fiveResets: Math.floor((NOW - 3 * HOUR) / 1000) });
  sessionReading(NOW - 6 * HOUR, { fiveResets: Math.floor((NOW - 2 * HOUR) / 1000) });
  const work = await acquire('claude:sonnet', 'work', PLAN_ESTIMATE, { now: NOW });
  assert.equal(work.ok, false);
  if (!work.ok) assert.equal(work.reason.reason, 'stale');
  const school = await acquire('claude:sonnet', 'school', 1, { now: NOW });
  assert.equal(school.ok, false);
  if (!school.ok) assert.equal(school.reason.reason, 'stale');
  assert.equal(callPaused('claude:sonnet', REVIEW_ESTIMATE, NOW)?.reason, 'stale');
  assert.equal(callPaused('claude:sonnet', PLAN_ESTIMATE, NOW, 'plan'), null);
  const plan = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(plan.ok, true);
});

test('a probe is remembered across a restart, so a crash-looping engine does not send one each time', async () => {
  reading({ at: NOW - 7 * HOUR, five: 30, fiveResets: Math.floor((NOW - 3 * HOUR) / 1000) });
  sessionReading(NOW - 6 * HOUR, { fiveResets: Math.floor((NOW - 2 * HOUR) / 1000) });
  const first = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(first.ok, true);
  // A restart forgets every lease and every counter held in memory; the probe's time is on disk.
  assert.ok(existsSync(join(paths().usage, 'probe.json')));
  resetBudget();
  const again = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW + 5 * MIN });
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.reason.reason, 'stale');
});

test('no probe past a stale reading before any city session has given a reading, or near the hard stop', async () => {
  reading({ at: NOW - 6 * HOUR, five: 10, fiveResets: Math.floor((NOW - HOUR) / 1000) });
  const none = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(none.ok, false, 'no session of the city has ever shown it can read the plan');
  if (!none.ok) assert.equal(none.reason.reason, 'stale');

  // The week stood at 85% when last read: within ten points of the 90% hard stop, so nothing goes blind.
  sessionReading(NOW - 6 * HOUR + MIN, { seven: 85, fiveResets: Math.floor((NOW - HOUR) / 1000) });
  assert.equal(treasury(NOW).paused?.reason, 'stale');
  const near = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(near.ok, false);
  if (!near.ok) assert.equal(near.reason.reason, 'stale');
});

test('a probe past a stale reading still keeps to the city cap', async () => {
  reading({ at: NOW - 6 * HOUR, five: 10, fiveResets: Math.floor((NOW - HOUR) / 1000) });
  sessionReading(NOW - 6 * HOUR + MIN, { fiveResets: Math.floor((NOW - HOUR) / 1000) });
  // The city's cap is 5% of the window and it has spent 5% already.
  patchSettings({ dayCapPct: 5 });
  spend({ weighted: 60_000 * 5, at: NOW - 30 * MIN });
  const r = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason.reason, 'cap');
});

test('the reading his statusline takes a second after the five-hour reset is no false hard stop', () => {
  // 12% twelve minutes before the reset, then the reading a second after it, with no five_hour (Nov 18 and 20).
  const reset = Math.floor(NOW / 1000);
  const week = { used_percentage: 70, resets_at: Math.floor((NOW + 3 * 24 * HOUR) / 1000) };
  const full = { at: reset - 12 * 60, rate_limits: { five_hour: { used_percentage: 12, resets_at: reset }, seven_day: week } };
  const partial = { at: reset + 1, rate_limits: { seven_day: week } };
  writeFileSync(join(paths().usage, 'readings.jsonl'), `${JSON.stringify(full)}\n${JSON.stringify(partial)}\n`);
  writeFileSync(join(paths().usage, 'latest.json'), `${JSON.stringify(partial)}\n`);
  // He was busy in Claude Code before the reset: 90% of a window at the assumed rate, which the reading already counted.
  const dir = join(tempDir, 'projects', '-Users-someone-code');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'session.jsonl'),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: new Date(NOW - 2 * HOUR).toISOString(),
      requestId: 'r',
      message: { id: 'm', model: 'claude-opus-4-1', usage: { input_tokens: 5_400_000, output_tokens: 0 } },
    })}\n`,
  );
  const t = treasury(NOW + 2000);
  assert.equal(t.paused, null, JSON.stringify(t.paused));
  assert.ok(t.fiveHour.estimatedPct < 1, `estimated ${t.fiveHour.estimatedPct}`);
});

test('a reading that drops the five-hour window mid-window is ignored, not read as blind (run-b63527afbd52, Dec 2)', async () => {
  // Dec 2 13:40:28Z his statusline read 4% and 45%; at 13:56:41Z a reading came with only seven_day (44%),
  // 54 minutes before the five-hour reset, then at 13:56:43Z 4% and 45% again. The partial reading counted
  // his last five hours of transcripts (7,225,250 weighted) and the city's (81,226) at 60,000 a percent:
  // 121.8% against the 90% hard stop, and the hard stop killed the run.
  const at = NOW - 2000;
  const fiveResets = Math.floor((at + 54 * MIN) / 1000);
  const week = (pct: number) => ({ used_percentage: pct, resets_at: Math.floor((NOW + 3 * 24 * HOUR) / 1000) });
  const full = { at: Math.floor((at - 16 * MIN) / 1000), rate_limits: { five_hour: { used_percentage: 4, resets_at: fiveResets }, seven_day: week(45) } };
  const partial = { at: Math.floor(at / 1000), rate_limits: { seven_day: week(44) } };
  writeFileSync(join(paths().usage, 'readings.jsonl'), `${JSON.stringify(full)}\n`);
  writeFileSync(join(paths().usage, 'latest.json'), `${JSON.stringify(full)}\n`);
  const dir = join(tempDir, 'projects', '-Users-someone-code');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'session.jsonl'),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: new Date(NOW - 2 * HOUR).toISOString(),
      requestId: 'r',
      message: { id: 'm', model: 'claude-opus-4-1', usage: { input_tokens: 7_225_250, output_tokens: 0 } },
    })}\n`,
  );
  let fired = 0;
  onHardStop(() => fired++);
  const run = await lease('claude:opus', 'work', NOW - 10 * MIN);
  spend({ weighted: 81_226, at: NOW - 5 * MIN });
  // Then the partial reading lands.
  writeFileSync(join(paths().usage, 'readings.jsonl'), `${JSON.stringify(full)}\n${JSON.stringify(partial)}\n`);
  writeFileSync(join(paths().usage, 'latest.json'), `${JSON.stringify(partial)}\n`);

  const t = treasury(NOW);
  assert.notEqual(t.paused?.reason, 'hard', JSON.stringify(t.paused));
  assert.equal(t.paused, null, JSON.stringify(t.paused));
  // The last whole reading stands: 4% plus the city's 1.35% since it.
  assert.equal(t.fiveHour.usedPct, 4);
  assert.ok(t.fiveHour.estimatedPct < 10, `estimated ${t.fiveHour.estimatedPct}`);
  assert.equal(fired, 0);
  assert.equal(run.signal.aborted, false);
  run.release();
});

test('no reading at all counts as stale', () => {
  assert.equal(treasury(NOW).paused?.reason, 'stale');
  assert.equal(treasury(NOW).fiveHour.usedPct, null);
});

test('cap blocks a plan call that would cross the day cap but allows a local one', async () => {
  reading({ five: 20 });
  // 499 credits (49.9% of the window) spent by the city in this window, before the reading.
  spend({ weighted: 2_994_000, at: NOW - HOUR });
  const t = treasury(NOW);
  near(t.fiveHour.cityPct, 49.9);
  assert.equal(t.fiveHour.capPct, 50);
  assert.equal(t.paused?.reason, 'cap');

  const claude = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(claude.ok, false);
  if (!claude.ok) assert.equal((claude.reason as { reason: string }).reason, 'cap');
  const local = await acquire('ollama:qwen3:30b', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(local.ok, true);
  // A call that still fits passes: 49.9 + 0.1 = 50.
  const small = await acquire('claude:haiku', 'plan', 1, { now: NOW });
  assert.equal(small.ok, true);
});

test('a third concurrent claude run is busy', async () => {
  reading({ five: 10 });
  await lease('claude:opus', 'work');
  await lease('claude:sonnet', 'work');
  const third = await acquire('claude:opus', 'work', 30, { now: NOW });
  assert.equal(third.ok, false);
  if (!third.ok) assert.equal((third.reason as { reason: string }).reason, 'busy');
  // The local pool is separate.
  await lease('ollama:qwen3:30b', 'work');
  const t = treasury(NOW);
  assert.equal(t.concurrency.claude, 2);
  assert.equal(t.concurrency.local, 1);
  assert.equal(t.concurrency.claudeMax, 2);
  assert.equal(t.concurrency.localMax, 1);
});

test('a plan call waits for a plan slot while two claude runs hold the run slots and gets one before the window closes', async () => {
  reading({ five: 10 });
  await lease('claude:opus', 'work');
  await lease('claude:opus', 'work');
  // Plan calls have their own pool of two Claude slots.
  const p1 = await lease('claude:sonnet', 'plan');
  await lease('claude:sonnet', 'plan');

  let settled = false;
  const waiting = acquire('claude:haiku', 'plan', PLAN_ESTIMATE, { now: NOW, waitUntil: NOW + 2000 }).then((r) => {
    settled = true;
    return r;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(settled, false);

  p1.release();
  const got = await waiting;
  assert.equal(got.ok, true);
});

test('a plan call still queued when the window closes returns busy', async () => {
  reading({ five: 10 });
  await lease('claude:sonnet', 'plan');
  await lease('claude:sonnet', 'plan');
  const started = Date.now();
  const r = await acquire('claude:haiku', 'plan', PLAN_ESTIMATE, { now: NOW, waitUntil: NOW + 50 });
  assert.ok(Date.now() - started >= 40);
  assert.equal(r.ok, false);
  if (!r.ok) {
    const reason = r.reason as { reason: string; detail: string };
    assert.equal(reason.reason, 'busy');
    assert.match(reason.detail, /window closed/);
  }
});

test('a review sub-lease shares its run\'s slot', async () => {
  reading({ five: 10 });
  const run = await lease('claude:opus', 'work');
  await lease('claude:opus', 'work');

  const review = run.sub('review', 'claude:sonnet', REVIEW_ESTIMATE);
  assert.ok(!('ok' in review), 'the review gets a sub-lease even with every run slot taken');
  const judge = run.sub('judge', 'claude:sonnet', JUDGE_ESTIMATE);
  assert.ok(!('ok' in judge));
  assert.equal(treasury(NOW).concurrency.claude, 2);

  // A reviewer in another pool counts there too.
  const localReview = run.sub('review', 'ollama:qwen3:30b', REVIEW_ESTIMATE);
  assert.ok(!('ok' in localReview));
  assert.equal(treasury(NOW).concurrency.local, 1);
  // That pool is now full, so another local run is busy.
  const busy = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW });
  assert.equal(busy.ok, false);

  // Releasing the run releases its sub-leases.
  run.release();
  const t = treasury(NOW);
  assert.equal(t.concurrency.claude, 1);
  assert.equal(t.concurrency.local, 0);
  assert.equal((review as Lease).signal.aborted, false);
});

test('entering hard aborts a plan call in flight', async () => {
  reading({ five: 50 });
  const plan = await lease('claude:sonnet', 'plan');
  const local = await lease('ollama:qwen3:30b', 'work');
  let fired = 0;
  onHardStop(() => {
    fired += 1;
    assert.equal(plan.signal.aborted, true, 'leases abort before the listeners run');
  });

  assert.equal(treasury(NOW).paused, null);
  reading({ five: 92 });
  assert.equal(treasury(NOW).paused?.reason, 'hard');
  assert.equal(plan.signal.aborted, true);
  assert.equal(local.signal.aborted, false);
  assert.equal(fired, 1);
  treasury(NOW);
  assert.equal(fired, 1, 'fires once on entering, not on every read');
});

test('keep-awake reads the stub until registered', () => {
  reading({ five: 10 });
  assert.deepEqual(treasury(NOW).keepAwake, { on: false, held: false });
  patchSettings({ keepAwake: true });
  assert.deepEqual(treasury(NOW).keepAwake, { on: true, held: false });
  registerKeepAwake(() => ({ on: true, held: true }));
  assert.deepEqual(treasury(NOW).keepAwake, { on: true, held: true });
});

test('hard stop at 90 blocks everything but anthropic and fires onHardStop', async () => {
  patchSettings({ anthropicApi: { enabled: true, dailyUsd: 5 } });
  reading({ five: 40, seven: 90 });
  let fired = 0;
  onHardStop(() => {
    fired += 1;
  });
  const t = treasury(NOW);
  assert.equal(t.paused?.reason, 'hard');
  assert.equal(fired, 1);

  for (const model of ['claude:opus', 'ollama:qwen3:30b'] as ModelRef[]) {
    const r = await acquire(model, 'work', 10, { now: NOW });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal((r.reason as { reason: string }).reason, 'hard');
  }
  const api = await acquire('anthropic:claude-sonnet-4-5', 'work', 10, { now: NOW });
  assert.equal(api.ok, true);
  assert.equal(fired, 1);
});

test('the hard stop holds Claude school calls but not the school on the local pool; the stop switch holds both', async () => {
  reading({ five: 40, seven: 90 });
  const local = await acquire('mlx:base' as ModelRef, 'school', 1, { now: NOW });
  assert.equal(local.ok, true);
  if (local.ok) local.lease.release();
  const claude = await acquire('claude:sonnet', 'school', 1, { now: NOW });
  assert.equal(claude.ok, false);
  if (!claude.ok) assert.equal((claude.reason as { reason: string }).reason, 'hard');
  const market = await acquire('ollama:qwen3:30b' as ModelRef, 'work', 1, { now: NOW });
  assert.equal(market.ok, false);
});

test('interactive activity drops claudeMax to 1', async () => {
  reading({ five: 10 });
  const dir = join(tempDir, 'projects', '-Users-someone-code');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session.jsonl');
  writeFileSync(file, '{}\n');

  utimesSync(file, new Date(NOW - 20 * MIN), new Date(NOW - 20 * MIN));
  let t = treasury(NOW);
  assert.equal(t.interactiveActive, false);
  assert.equal(t.concurrency.claudeMax, 2);

  utimesSync(file, new Date(NOW - MIN), new Date(NOW - MIN));
  t = treasury(NOW);
  assert.equal(t.interactiveActive, true);
  assert.equal(t.concurrency.claudeMax, 1);
  await lease('claude:opus', 'work');
  const second = await acquire('claude:opus', 'work', 10, { now: NOW });
  assert.equal(second.ok, false);
});

test('night cap counts only unattended rows', async () => {
  patchSettings({ nightCapPct: 5 });
  reading({ five: 10, seven: 30 });
  // 200 credits unattended this window (20% of a five-hour window, 5 weekly points at the assumed ratio of 0.25).
  spend({ weighted: 1_200_000, at: NOW - HOUR, unattended: true });
  // 1,000 attended credits two days ago, inside the week.
  spend({ weighted: 6_000_000, at: NOW - 48 * HOUR, unattended: false });

  const attended = treasury(NOW);
  near(attended.night.usedPct, 5);
  assert.equal(attended.night.capPct, 5);
  assert.equal(attended.night.unattended, false);
  assert.equal(attended.paused, null);

  noteSseClients(0, NOW - 31 * MIN);
  assert.equal(unattended(NOW), true);
  const away = treasury(NOW);
  assert.equal(away.night.unattended, true);
  assert.equal(away.paused?.reason, 'night');
  const r = await acquire('claude:opus', 'work', 10, { now: NOW });
  assert.equal(r.ok, false);
  const local = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW });
  assert.equal(local.ok, true);
});

test('unattended by the SSE count and by the clock', () => {
  noteSseClients(1, NOW - 2 * HOUR);
  assert.equal(unattended(NOW), false, 'a client still connected keeps the city attended');
  noteSseClients(0, NOW - 10 * MIN);
  assert.equal(sseClientCount(), 0);
  assert.equal(lastSseAt(), NOW - 10 * MIN);
  assert.equal(unattended(NOW), false, 'within 30 minutes of the last client');
  assert.equal(unattended(NOW + 25 * MIN), true);
  noteSseClients(1, NOW);
  assert.equal(unattended(new Date(2026, 10, 9, 23, 30).getTime()), true, 'night hours');
  assert.equal(unattended(new Date(2026, 10, 10, 6, 59).getTime()), true);
  assert.equal(unattended(new Date(2026, 10, 10, 7, 0).getTime()), false);
});

test('stop file pauses with reason stopped', async () => {
  patchSettings({ anthropicApi: { enabled: true, dailyUsd: 5 } });
  reading({ five: 10 });
  const local = await lease('ollama:qwen3:30b', 'work');
  let fired = 0;
  onHardStop(() => {
    fired += 1;
  });
  writeFileSync(paths().stop, '');
  assert.equal(treasury(NOW).paused?.reason, 'stopped');
  assert.equal(fired, 1);
  assert.equal(local.signal.aborted, true, 'stopped aborts local leases too');
  for (const model of ['claude:opus', 'ollama:qwen3:30b', 'anthropic:claude-haiku-4-5'] as ModelRef[]) {
    const r = await acquire(model, 'plan', PLAN_ESTIMATE, { now: NOW });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal((r.reason as { reason: string }).reason, 'stopped');
  }
});

test('anthropic calls stop at the daily dollar cap', async () => {
  patchSettings({ anthropicApi: { enabled: true, dailyUsd: 5 } });
  reading({ five: 10 });
  assert.equal(spend({ model: 'anthropic:claude-sonnet-4-5', usd: 5, at: NOW - MIN }), 100);
  const t = treasury(NOW);
  assert.equal(t.api.spentUsdToday, 5);
  assert.equal(t.api.dailyUsd, 5);
  assert.equal(t.api.enabled, true);
  // Dollars never count against his plan windows.
  near(t.fiveHour.cityPct, 0);

  const r = await acquire('anthropic:claude-sonnet-4-5', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal((r.reason as { reason: string }).reason, 'cap');
  const claude = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(claude.ok, true);
});

test('charge writes a credits row per call kind and sums city spend', () => {
  reading({ five: 10 });
  spend({ weighted: 60_000, at: NOW - MIN });
  spend({ model: 'ollama:qwen3:30b', credits: 2.5, at: NOW - MIN });
  const t = treasury(NOW);
  near(t.citySpent.today, 12.5);
  near(t.citySpent.week, 12.5);
});

test('two concurrent claude calls that together cross the day cap: the second is refused', async () => {
  reading({ five: 20 });
  // 490 credits: 49% of the window.
  spend({ weighted: 2_940_000, at: NOW - HOUR });
  const first = await acquire('claude:opus', 'work', 6, { now: NOW });
  assert.equal(first.ok, true);
  const second = await acquire('claude:sonnet', 'plan', 6, { now: NOW });
  assert.equal(second.ok, false, 'the first call\'s estimate is reserved');
  if (!second.ok) assert.equal((second.reason as { reason: string }).reason, 'cap');
  // A sub-lease reserves too.
  if (first.ok) {
    const review = first.lease.sub('review', 'claude:sonnet', 6);
    assert.ok('ok' in review && review.ok === false);
  }

  // Charging the call through its lease swaps the reservation for the real spend.
  if (first.ok) {
    charge({
      runId: 'r',
      firmId: 'f',
      model: 'claude:opus',
      kind: 'run',
      usage: { weightedTokens: 6_000, seconds: 1, usd: 0, credits: 0 },
      unattended: false,
      at: NOW,
      lease: first.lease,
    });
  }
  // 49% + 0.1% charged + 0.6% asked = 49.7%.
  const third = await acquire('claude:sonnet', 'plan', 6, { now: NOW });
  assert.equal(third.ok, true);
});

test('two concurrent api calls that together cross the dollar cap: the second is refused', async () => {
  patchSettings({ anthropicApi: { enabled: true, dailyUsd: 5 } });
  reading({ five: 10 });
  // 60 credits is $3.
  const first = await acquire('anthropic:claude-sonnet-4-5', 'work', 60, { now: NOW });
  assert.equal(first.ok, true);
  const second = await acquire('anthropic:claude-sonnet-4-5', 'work', 60, { now: NOW });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal((second.reason as { reason: string }).reason, 'cap');
  if (first.ok) first.lease.release();
  const third = await acquire('anthropic:claude-sonnet-4-5', 'work', 60, { now: NOW });
  assert.equal(third.ok, true);
});

test('a reading missing a window counts as stale', () => {
  writeFileSync(
    join(paths().usage, 'latest.json'),
    JSON.stringify({ at: Math.floor(NOW / 1000), rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + HOUR) / 1000) } } }),
  );
  assert.equal(treasury(NOW).paused?.reason, 'stale');
  writeFileSync(join(paths().usage, 'latest.json'), JSON.stringify({ at: Math.floor(NOW / 1000) }));
  assert.equal(treasury(NOW).paused?.reason, 'stale');
});

test('a resumed stale reading still counts his own transcript use, and over the hard stop it pauses new Claude work', () => {
  // His last reading is six hours old; its five-hour window reset two hours ago.
  reading({ at: NOW - 6 * HOUR, five: 80, fiveResets: Math.floor((NOW - 2 * HOUR) / 1000) });
  patchSettings({ resumeStaleUntil: NOW + HOUR });
  assert.equal(treasury(NOW).paused, null);

  // Since the reset he has used about 90% of a window on his own.
  const dir = join(tempDir, 'projects', '-Users-someone-code');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'session.jsonl'),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: new Date(NOW - HOUR).toISOString(),
      requestId: 'r',
      message: { id: 'm', model: 'claude-opus-4-1', usage: { input_tokens: 5_400_000, output_tokens: 0 } },
    })}\n`,
  );
  const t = treasury(NOW);
  assert.ok(t.fiveHour.estimatedPct >= 90, `estimated ${t.fiveHour.estimatedPct}`);
  // A blind estimate pauses new Claude work, softly: it is no hard stop.
  assert.equal(t.paused?.reason, 'cap');
  assert.equal(t.fiveHour.blind, true);
});

/** His Claude Code use: one assistant line of `weighted` opus tokens at `at`. */
function hisUse(at: number, weighted: number): void {
  const dir = join(tempDir, 'projects', '-Users-someone-code');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `session-${at}.jsonl`),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: new Date(at).toISOString(),
      requestId: `r-${at}`,
      message: { id: `m-${at}`, model: 'claude-opus-4-1', usage: { input_tokens: weighted, output_tokens: 0 } },
    })}\n`,
  );
}

/** Stores a measured calibration as refreshUsageCalibration would. */
function storeCalibration(fiveHour: number | null, sevenDay: number | null, samples = 50): void {
  openDb()
    .prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
    .run(
      'usageCalibration',
      JSON.stringify({ at: NOW, since: NOW - 14 * 24 * HOUR, fiveHour: { tokensPerPct: fiveHour, samples }, sevenDay: { tokensPerPct: sevenDay, samples } }),
    );
}

test('a blind estimate over the hard stop pauses new Claude work but aborts no lease and fires no listener', async () => {
  // His last reading is six hours old and he resumed; its five-hour window reset two hours ago.
  reading({ at: NOW - 6 * HOUR, five: 80, fiveResets: Math.floor((NOW - 2 * HOUR) / 1000) });
  patchSettings({ resumeStaleUntil: NOW + HOUR });
  let fired = 0;
  onHardStop(() => fired++);
  const run = await lease('claude:opus', 'work');
  const local = await lease('ollama:qwen3:30b', 'work');

  // His transcripts since the reset come to 95% of a window at the assumed rate.
  hisUse(NOW - HOUR, 5_700_000);
  const t = treasury(NOW);
  assert.ok(t.fiveHour.estimatedPct >= 90, `estimated ${t.fiveHour.estimatedPct}`);
  assert.equal(t.fiveHour.blind, true);
  assert.equal(t.paused?.reason, 'cap', JSON.stringify(t.paused));
  assert.match(t.paused?.detail ?? '', /without a whole reading/);
  assert.equal(fired, 0);
  assert.equal(run.signal.aborted, false);
  assert.equal(local.signal.aborted, false);

  // No new Claude work starts; local work does.
  const more = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(more.ok, false);
  if (!more.ok) assert.equal(more.reason.reason, 'cap');
  assert.equal(callPaused('claude:opus', 10, NOW)?.reason, 'cap');
  local.release();
  const local2 = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW });
  assert.equal(local2.ok, true);
  if (local2.ok) local2.lease.release();
  assert.equal(run.signal.aborted, false);
  assert.equal(fired, 0);

  // A real whole reading over the hard stop still aborts what is under way and fires the listeners.
  reading({ five: 93, fiveResets: Math.floor((NOW + 3 * HOUR) / 1000) });
  const real = treasury(NOW);
  assert.equal(real.fiveHour.blind, false);
  assert.equal(real.paused?.reason, 'hard');
  assert.equal(run.signal.aborted, true);
  assert.equal(fired, 1);
  run.release();
});

test('a real reading under the stop plus the city\'s own spend since it over the stop still aborts', async () => {
  reading({ five: 85 });
  let fired = 0;
  onHardStop(() => fired++);
  const run = await lease('claude:opus', 'work');
  // 6% of a window at the assumed rate, spent by the city since the reading.
  spend({ weighted: 360_000, at: NOW + MIN });
  const t = treasury(NOW + 2 * MIN);
  assert.equal(t.fiveHour.blind, false);
  assert.ok(t.fiveHour.estimatedPct >= 90, `estimated ${t.fiveHour.estimatedPct}`);
  assert.equal(t.paused?.reason, 'hard');
  assert.equal(run.signal.aborted, true);
  assert.equal(fired, 1);
  run.release();
});

test('the 444% blind estimate of Dec 2 10:04Z kills nothing, and the measured rate reads it as about 44%', async () => {
  // Dec 2 10:04:40Z: his statusline wrote a reading with only seven_day, and no whole reading stood behind it.
  // Blind, the five-hour window counted his last five hours of transcripts and the city's at 60,000 weighted
  // tokens a percent (26,643,515 weighted): 444% against the 90% hard stop, which aborted the runs under way.
  // The real figure was about 44%: the live readings' last two weeks measure 626,988 weighted tokens a percent.
  const week = { used_percentage: 45, resets_at: Math.floor((NOW + 3 * 24 * HOUR) / 1000) };
  const old = { at: Math.floor((NOW - 11 * HOUR) / 1000), rate_limits: { five_hour: { used_percentage: 30, resets_at: Math.floor((NOW - 8 * HOUR) / 1000) }, seven_day: week } };
  const partial = { at: Math.floor(NOW / 1000), rate_limits: { seven_day: week } };
  let fired = 0;
  onHardStop(() => fired++);
  // A run under way from a whole reading half an hour earlier.
  reading({ at: NOW - 30 * MIN, five: 40 });
  const held = await lease('claude:opus', 'work', NOW - 20 * MIN);
  // Then the partial reading lands, with no whole reading in the ten hours behind it.
  writeFileSync(join(paths().usage, 'readings.jsonl'), `${JSON.stringify(old)}\n${JSON.stringify(partial)}\n`);
  writeFileSync(join(paths().usage, 'latest.json'), `${JSON.stringify(partial)}\n`);
  hisUse(NOW - 2 * HOUR, 26_600_000);
  spend({ weighted: 43_515, at: NOW - HOUR });

  const blind = treasury(NOW);
  assert.equal(blind.fiveHour.blind, true);
  assert.ok(Math.abs(blind.fiveHour.estimatedPct - 444.06) < 0.01, `estimated ${blind.fiveHour.estimatedPct}`);
  assert.notEqual(blind.paused?.reason, 'hard', JSON.stringify(blind.paused));
  assert.ok(blind.paused, 'new Claude work still waits');
  assert.equal(fired, 0);
  assert.equal(held.signal.aborted, false);

  // With the rate the live readings measure, the same blind window reads as about 44%.
  storeCalibration(626_988, 5_051_170);
  const measured = treasury(NOW);
  assert.ok(Math.abs(measured.fiveHour.estimatedPct - 42.49) < 0.01, `estimated ${measured.fiveHour.estimatedPct}`);
  assert.equal(fired, 0);
  assert.equal(held.signal.aborted, false);
  held.release();
});

test('a measured calibration sets the rate each window is estimated at; the credits keep theirs', () => {
  reading({ five: 10, seven: 20, fiveResets: Math.floor((NOW + 4 * HOUR) / 1000) });
  storeCalibration(600_000, 4_800_000);
  // 60,000 weighted tokens are still 10 credits: the price of a call is not changed here.
  assert.equal(spend({ weighted: 600_000, at: NOW + MIN }), 100);
  const t = treasury(NOW + 2 * MIN);
  near(t.fiveHour.estimatedPct, 10 + 1 * (1 + 0.1 * (2 / 60)));
  near(t.sevenDay.estimatedPct, 20 + 0.125 * (1 + 0.1 * (2 / 60)));
  assert.equal(t.tokensPerPct, 60_000);
});

test('the day cap counts the city\'s spend at the measured rate, not at the credits\' price', async () => {
  reading({ five: 10, seven: 20, fiveResets: Math.floor((NOW + 4 * HOUR) / 1000) });
  storeCalibration(600_000, 4_800_000);
  // 100 credits: 10% of the window at the price, 1% of it really, and 0.125 points of the week.
  spend({ weighted: 600_000, at: NOW - MIN, unattended: true });
  const t = treasury(NOW);
  near(t.fiveHour.cityPct, 1);
  near(t.sevenDay.cityPct, 0.125);
  near(t.night.usedPct, 0.125);

  // 48% of the real window spent: 4,800 credits, which the price alone would read as 480% of a 50% cap.
  spend({ weighted: 28_200_000, at: NOW - MIN });
  near(treasury(NOW).fiveHour.cityPct, 48);
  const plan = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: NOW });
  assert.equal(plan.ok, true, plan.ok ? '' : JSON.stringify(plan.reason));
  if (plan.ok) plan.lease.release();
  // A call reserving 210 credits (21% of the window at the price, 2.1% at the measured rate) crosses the 50% cap.
  const big = await acquire('claude:opus', 'work', 210, { now: NOW });
  assert.equal(big.ok, false);
  if (!big.ok) assert.equal(big.reason.reason, 'cap');
  const fits = await acquire('claude:opus', 'work', 190, { now: NOW });
  assert.equal(fits.ok, true);
  if (fits.ok) fits.lease.release();
});

test('the night cap reads the city\'s unattended week at the measured rate', () => {
  reading({ five: 10, seven: 20, fiveResets: Math.floor((NOW + 4 * HOUR) / 1000) });
  storeCalibration(600_000, 4_800_000);
  patchSettings({ nightCapPct: 5 });
  noteSseClients(0, NOW - 31 * MIN);
  // Two days ago, unattended: 23,400,000 weighted is 4.875 weekly points (3,900 credits; 97.5 points at the price and 0.25).
  spend({ weighted: 23_400_000, at: NOW - 48 * HOUR, unattended: true });
  const under = treasury(NOW);
  near(under.night.usedPct, 4.875);
  assert.equal(under.paused, null, JSON.stringify(under.paused));
  spend({ weighted: 600_000, at: NOW - 47 * HOUR, unattended: true });
  const over = treasury(NOW);
  near(over.night.usedPct, 5);
  assert.equal(over.paused?.reason, 'night');
});

test('a resume lasts at most five hours past a stale reading', () => {
  reading({ at: NOW - 11 * HOUR, five: 10, fiveResets: Math.floor((NOW - 7 * HOUR) / 1000) });
  patchSettings({ resumeStaleUntil: NOW + HOUR });
  assert.equal(treasury(NOW).paused?.reason, 'stale');
  reading({ at: NOW - 9 * HOUR, five: 10, fiveResets: Math.floor((NOW - 5 * HOUR) / 1000) });
  assert.equal(treasury(NOW).paused, null);
});

// ---------------------------------------------------------------- Phase 3: the audit's spend and today's cap

/** Pin: `credits.kind` has no CHECK, so the row was always accepted at runtime; the pin holds the type open to 'audit' with a null firm. */
test('charge accepts kind audit with a null firm', () => {
  reading({ five: 10 });
  const credits = charge({
    runId: 'audit-1',
    firmId: null,
    model: 'claude:sonnet',
    kind: 'audit',
    usage: { weightedTokens: 60_000, seconds: 0, usd: 0, credits: 0 },
    unattended: false,
    at: NOW - MIN,
  });
  assert.equal(credits, 10);
  const row = openDb().prepare('SELECT firm_id, run_id, kind, amount FROM credits ORDER BY id DESC LIMIT 1').get() as { firm_id: string | null; run_id: string; kind: string; amount: number };
  assert.deepEqual({ ...row }, { firm_id: null, run_id: 'audit-1', kind: 'audit', amount: 10 });
});

test('an audit charge counts in the five-hour window, the night cap and citySpent', () => {
  reading({ five: 10, seven: 30 });
  const before = treasury(NOW);
  charge({
    runId: 'audit-1',
    firmId: null,
    model: 'claude:sonnet',
    kind: 'audit',
    usage: { weightedTokens: 60_000, seconds: 0, usd: 0, credits: 0 },
    unattended: true,
    at: NOW - MIN,
  });
  const after = treasury(NOW);
  near(after.fiveHour.cityPct - before.fiveHour.cityPct, 1);
  // One window point is a quarter of a weekly point at the assumed ratio.
  near(after.night.usedPct - before.night.usedPct, 0.25);
  near(after.citySpent.today - before.citySpent.today, 10);
  near(after.citySpent.week - before.citySpent.week, 10);
});

test("the treasury honours today's cap", async () => {
  reading({ five: 10 });
  const today = localDay(NOW);
  patchSettings({ dayCapPct: 50, hardStopPct: 90, todayCapPct: { day: today, pct: 20 } });
  // 19.8% of the window spent by the city: well under the 50% day cap, but a 3-credit plan call would cross today's 20%.
  spend({ weighted: 1_188_000, at: NOW - MIN });
  const t = treasury(NOW);
  assert.equal(t.fiveHour.capPct, 20);
  assert.equal(t.paused?.reason, 'cap');
  assert.match(t.paused?.detail ?? '', /the cap is 20%/);
  const refused = await acquire('claude:sonnet', 'work', 10, { now: NOW });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal((refused.reason as { reason: string }).reason, 'cap');

  // Raised above the day cap, for today only.
  patchSettings({ dayCapPct: 15, todayCapPct: { day: today, pct: 70 } });
  const raised = treasury(NOW);
  assert.equal(raised.fiveHour.capPct, 70);
  assert.equal(raised.paused, null);
  const ok = await acquire('claude:sonnet', 'work', 10, { now: NOW });
  assert.equal(ok.ok, true);
  if (ok.ok) ok.lease.release();

  // Yesterday's limit has expired: the day cap stands again.
  patchSettings({ todayCapPct: { day: '2026-11-08', pct: 70 } });
  const expired = treasury(NOW);
  assert.equal(expired.fiveHour.capPct, 15);
  assert.equal(expired.paused?.reason, 'cap');
  assert.match(expired.paused?.detail ?? '', /the cap is 15%/);
});

// ---------------------------------------------------------------- Phase 4: the school's spend and its lease (rulings 3 and 4)

/** A school or train charge as the school writes one: the city's own, never a firm's. */
function schoolCharge(o: { kind: 'school' | 'train'; model: ModelRef; weighted?: number; credits?: number; at: number; unattended: boolean; runId?: string }): number {
  return charge({
    runId: o.runId ?? 'voyage-1',
    firmId: null,
    model: o.model,
    kind: o.kind,
    usage: { weightedTokens: o.weighted ?? 0, seconds: 0, usd: 0, credits: o.credits ?? 0 },
    unattended: o.unattended,
    at: o.at,
  });
}

/** Marks his Claude Code as in use a minute ago (a transcript just written). */
function hisClaudeActive(): void {
  const dir = join(tempDir, 'projects', '-Users-someone-code');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session.jsonl');
  writeFileSync(file, '{}\n');
  utimesSync(file, new Date(NOW - MIN), new Date(NOW - MIN));
}

test('a school charge made unattended counts in the night cap, the five-hour window and citySpent', () => {
  reading({ five: 10, seven: 30 });
  const before = treasury(NOW);
  assert.equal(schoolCharge({ kind: 'school', model: 'claude:sonnet', weighted: 60_000, at: NOW - MIN, unattended: true }), 10);
  const after = treasury(NOW);
  near(after.fiveHour.cityPct - before.fiveHour.cityPct, 1);
  near(after.night.usedPct - before.night.usedPct, 0.25);
  near(after.citySpent.today - before.citySpent.today, 10);
  near(after.citySpent.week - before.citySpent.week, 10);
  const row = openDb().prepare("SELECT firm_id, run_id, kind, json FROM credits WHERE kind = 'school'").get() as { firm_id: string | null; run_id: string; kind: string; json: string };
  assert.equal(row.firm_id, null);
  assert.equal(row.run_id, 'voyage-1');
  assert.equal(JSON.parse(row.json).unattended, true);
});

test('a train charge on an mlx model never enters the Claude window', () => {
  reading({ five: 10, seven: 30 });
  const before = treasury(NOW);
  assert.equal(schoolCharge({ kind: 'train', model: 'mlx:grad-qwen-1', credits: 7.5, at: NOW - MIN, unattended: true, runId: 'lora-1' }), 7.5);
  const after = treasury(NOW);
  near(after.fiveHour.cityPct, before.fiveHour.cityPct);
  near(after.fiveHour.estimatedPct, before.fiveHour.estimatedPct);
  near(after.sevenDay.estimatedPct, before.sevenDay.estimatedPct);
  near(after.night.usedPct, before.night.usedPct);
  // It is still the city's own spend.
  near(after.citySpent.today - before.citySpent.today, 7.5);
  const json = JSON.parse((openDb().prepare("SELECT json FROM credits WHERE kind = 'train'").get() as { json: string }).json);
  assert.equal(json.pool, 'local');
  assert.equal(json.weightedTokens, 0);
});

test('a school or train charge naming a firm is refused: the fee is the firm\'s whole cost', () => {
  reading({ five: 10 });
  for (const kind of ['school', 'train'] as const) {
    assert.throws(
      () => charge({ runId: 'voyage-1', firmId: 'quickset', model: 'ollama:qwen3:30b', kind, usage: { weightedTokens: 0, seconds: 0, usd: 0, credits: 1 }, unattended: false, at: NOW }),
      /city/,
    );
  }
  assert.equal((openDb().prepare('SELECT COUNT(*) AS n FROM credits').get() as { n: number }).n, 0);
});

test('acquire school on claude takes a Claude work slot, so a second market Claude run is busy at claudeConcurrency 2', async () => {
  reading({ five: 10 });
  const school = await acquire('claude:sonnet', 'school', 3, { now: NOW });
  assert.equal(school.ok, true);
  assert.equal(treasury(NOW).concurrency.claude, 1);
  const first = await acquire('claude:opus', 'work', 10, { now: NOW });
  assert.equal(first.ok, true);
  const second = await acquire('claude:opus', 'work', 10, { now: NOW });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal((second.reason as { reason: string }).reason, 'busy');
  assert.equal(treasury(NOW).concurrency.claude, 2);
  // liveWork counts the market's own runs, never the school's lease.
  assert.equal(liveWork('claude'), 1);
  if (school.ok) school.lease.release();
  assert.equal(treasury(NOW).concurrency.claude, 1);
});

test('acquire school on claude is refused while his interactive use is active', async () => {
  reading({ five: 10 });
  hisClaudeActive();
  const r = await acquire('claude:sonnet', 'school', 3, { now: NOW, waitUntil: NOW + 1000 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal((r.reason as { reason: string }).reason, 'busy');
    assert.match((r.reason as { detail: string }).detail, /using Claude/);
  }
  // The one Claude slot stays his market's.
  const market = await acquire('claude:opus', 'work', 10, { now: NOW });
  assert.equal(market.ok, true);
  // A local school lease is not his Claude.
  const local = await acquire('ollama:qwen3:30b', 'school', 3, { now: NOW });
  assert.equal(local.ok, true);
});

test('acquire school on claude refuses past claudeCreditsPerDay', async () => {
  reading({ five: 10 });
  assert.equal(getSettings().school.claudeCreditsPerDay, 30);
  // 27 credits of school Claude today, 50 of local school spend, and yesterday's 30 do not count.
  schoolCharge({ kind: 'school', model: 'claude:sonnet', weighted: 162_000, at: NOW - HOUR, unattended: false });
  schoolCharge({ kind: 'school', model: 'ollama:qwen3:30b', credits: 50, at: NOW - HOUR, unattended: false });
  schoolCharge({ kind: 'school', model: 'claude:sonnet', weighted: 180_000, at: NOW - 24 * HOUR, unattended: false });
  // A market run is not the school's.
  spend({ weighted: 60_000, at: NOW - HOUR });
  near(schoolClaudeSpent(localDay(NOW)), 27);

  const over = await acquire('claude:sonnet', 'school', 4, { now: NOW });
  assert.equal(over.ok, false);
  if (!over.ok) {
    assert.equal((over.reason as { reason: string }).reason, 'cap');
    assert.match((over.reason as { detail: string }).detail, /30 credits a day/);
  }
  const fits = await acquire('claude:sonnet', 'school', 3, { now: NOW });
  assert.equal(fits.ok, true);
  // The daily allowance is his to set.
  patchSettings({ school: { ...getSettings().school, claudeCreditsPerDay: 0 } });
  const none = await acquire('claude:haiku', 'school', 1, { now: NOW });
  assert.equal(none.ok, false);
});

test('acquire school on local is refused while a local run holds a work lease', async () => {
  reading({ five: 10 });
  const run = await lease('ollama:qwen3:30b', 'work');
  assert.equal(liveWork('local'), 1);
  const refused = await acquire('ollama:qwen3:30b', 'school', 3, { now: NOW });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal((refused.reason as { reason: string }).reason, 'busy');

  // Waiting, it takes the slot once the run lets it go.
  let settled = false;
  const waiting = acquire('ollama:qwen3:30b', 'school', 3, { now: NOW, waitUntil: NOW + 2000 }).then((r) => {
    settled = true;
    return r;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(settled, false);
  run.release();
  const got = await waiting;
  assert.equal(got.ok, true);
  assert.equal(treasury(NOW).concurrency.local, 1);
  assert.equal(liveWork('local'), 0);
  // While the school holds it, the local slot is taken.
  const market = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW });
  assert.equal(market.ok, false);
});

test('school leases queue FIFO behind a full Claude pool and a stale wait is refused', async () => {
  reading({ five: 10 });
  const a = await lease('claude:opus', 'work');
  await lease('claude:opus', 'work');
  const order: string[] = [];
  const first = acquire('claude:sonnet', 'school', 3, { now: NOW, waitUntil: NOW + 2000 }).then((r) => {
    order.push('first');
    return r;
  });
  const late = await acquire('claude:sonnet', 'school', 3, { now: NOW, waitUntil: NOW + 30 });
  assert.equal(late.ok, false);
  if (!late.ok) assert.match((late.reason as { detail: string }).detail, /Institute/);
  a.release();
  const got = await first;
  assert.equal(got.ok, true);
  assert.deepEqual(order, ['first']);
});

test('the school lease obeys the hard stop and the stop switch like any Claude call', async () => {
  reading({ five: 95 });
  const hard = await acquire('claude:sonnet', 'school', 3, { now: NOW });
  assert.equal(hard.ok, false);
  if (!hard.ok) assert.equal((hard.reason as { reason: string }).reason, 'hard');
  reading({ five: 10 });
  writeFileSync(paths().stop, '');
  const stopped = await acquire('ollama:qwen3:30b', 'school', 3, { now: NOW });
  assert.equal(stopped.ok, false);
  if (!stopped.ok) assert.equal((stopped.reason as { reason: string }).reason, 'stopped');
});

test('creditEntries(runId) lists one run\'s credits rows, oldest first', () => {
  reading({ five: 10 });
  spend({ weighted: 60_000, at: NOW - 2 * MIN });
  spend({ credits: 2, model: 'ollama:qwen3:30b', at: NOW - MIN });
  schoolCharge({ kind: 'school', model: 'ollama:qwen3:30b', credits: 1, at: NOW, unattended: false, runId: 'voyage-9' });
  const rows = creditEntries('run-x');
  assert.deepEqual(rows.map((r) => [r.kind, r.model, r.credits]), [['run', 'claude:opus', 10], ['run', 'ollama:qwen3:30b', 2]]);
  assert.equal(rows[0].firmId, 'quickset');
  assert.equal(creditEntries('voyage-9')[0].kind, 'school');
  assert.deepEqual(creditEntries('nothing'), []);
});

test('the plan as it stands now is the one figure Settings and the brief both show', async () => {
  const { planNow } = await import('../engine/market/budget.js');
  const { windowNowPct } = await import('../shared/market-rules.js');
  reading({ five: 44, seven: 21, fiveResets: Math.floor((NOW + 4 * HOUR) / 1000) });
  spend({ weighted: 36_000, at: NOW + MIN });
  const t = treasury(NOW + 10 * MIN);
  const now = planNow(NOW + 10 * MIN);
  assert.ok(t.fiveHour.estimatedPct > 44.5, 'the city spent since the reading');
  assert.equal(now.fiveHour, windowNowPct(t.fiveHour));
  assert.equal(now.fiveHour, 45, 'not the reading alone');
  assert.equal(now.sevenDay, windowNowPct(t.sevenDay));
});

test('while the school claims the local slot a market local run waits, a run in flight is never aborted, and Claude runs and school leases go on', async () => {
  reading({ five: 10 });
  const inFlight = await lease('ollama:qwen3:30b', 'work');
  const release = claimLocalForSchool();
  assert.equal(inFlight.signal.aborted, false, 'the claim never kills a run in flight');
  inFlight.release();

  const busy = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW });
  assert.equal(busy.ok, false);
  assert.ok(!busy.ok && /Institute/.test(busy.reason.detail), !busy.ok ? busy.reason.detail : '');
  // A Claude run's local reviewer waits too; its Claude slot does not.
  const run = await lease('claude:opus', 'work');
  const localReview = run.sub('review', 'ollama:qwen3:30b', REVIEW_ESTIMATE);
  assert.ok('ok' in localReview && localReview.ok === false);
  run.release();
  // The school's own local leases are granted under its claim.
  const school = await acquire('ollama:qwen3:30b', 'school', 0, { now: NOW });
  assert.ok(school.ok);
  school.lease.release();
  assert.equal(liveWork('local'), 0);

  release();
  const after = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW });
  assert.ok(after.ok, "the slot is the market's again once the Institute lets go");
  after.lease.release();
});
