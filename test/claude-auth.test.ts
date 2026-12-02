/**
 * Claude's sign-in (engine/market/claude-auth.ts): the stream lines of
 * run-07818832c569 (Dec 2) read as a sign-in failure, a failure holds new
 * Claude work for two minutes and no longer, three in half an hour hold it
 * and ask him to sign in on the brief, and local models are never held.
 * Under a temp home; no claude is run.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData } from '../engine/brief.js';
import { paths } from '../engine/home.js';
import { acquire, callPaused, PLAN_ESTIMATE, resetBudget, REVIEW_ESTIMATE, treasury } from '../engine/market/budget.js';
import {
  AUTH_FAILED,
  AUTH_HOLD_MS,
  AUTH_WINDOW_MS,
  authFailureIn,
  claudeAuthHold,
  noteAuthFailure,
  noteAuthOk,
  SIGN_IN_RETRY_MS,
  SIGN_IN_TITLE,
  signInNeeded,
} from '../engine/market/claude-auth.js';
import type { Brief, BriefItem } from '../shared/types.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 2, 14, 0, 0).getTime();

let tempDir: string;
const saved: Record<string, string | undefined> = {};
const ENV = ['PALIMPSEST_HOME', 'PALIMPSEST_CLAUDE_PROJECTS', 'PALIMPSEST_TEST_PROJECTS'];

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-claude-auth-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  process.env.PALIMPSEST_CLAUDE_PROJECTS = join(tempDir, 'projects');
  process.env.PALIMPSEST_TEST_PROJECTS = '1';
  mkdirSync(join(tempDir, 'projects'), { recursive: true });
  resetBudget();
  writeFileSync(
    join(paths().usage, 'latest.json'),
    JSON.stringify({
      at: Math.floor(NOW / 1000),
      rate_limits: {
        five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + 2 * HOUR) / 1000) },
        seven_day: { used_percentage: 10, resets_at: Math.floor((NOW + 72 * HOUR) / 1000) },
      },
    }),
  );
});

afterEach(() => {
  resetBudget();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

/** The lines of run-07818832c569's stream, as claude 2.1 wrote them (log.jsonl keeps each line's data). */
const RETRY_1 = { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 511, error_status: 401, error: 'authentication_failed', session_id: '9aded7d4-75d0-4b3a-8d14-eabf7525cabc', uuid: '01346117-51c4-4f8e-987f-e96ec7d8e567' };
const RETRY_2 = { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 1098, error_status: 401, error: 'authentication_failed', session_id: '9aded7d4-75d0-4b3a-8d14-eabf7525cabc', uuid: 'b37bc4aa-9d04-44dc-852d-a75a2c44b634' };
const TEXT = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.';
const RESULT = { type: 'result', subtype: 'success', is_error: true, num_turns: 6, duration_ms: 7583, result: TEXT };

test("the stream lines of run-07818832c569 read as a sign-in failure, and ordinary lines do not", () => {
  assert.equal(authFailureIn(RETRY_1), true);
  assert.equal(authFailureIn(RETRY_2), true);
  assert.equal(authFailureIn(RESULT), true);
  // Either sign alone is enough.
  assert.equal(authFailureIn({ type: 'system', subtype: 'api_retry', error_status: 401 }), true);
  assert.equal(authFailureIn({ type: 'system', subtype: 'api_retry', error: 'authentication_failed' }), true);
  assert.equal(authFailureIn({ type: 'result', subtype: 'success', result: 'OAuth access token has expired.' }), true);
  // A retry for an overloaded API, a good result, or a summary that only mentions the words, is not.
  assert.equal(authFailureIn({ type: 'system', subtype: 'api_retry', error_status: 529, error: 'overloaded_error' }), false);
  assert.equal(authFailureIn({ type: 'result', subtype: 'success', is_error: false, result: 'Added the tests.' }), false);
  assert.equal(authFailureIn({ type: 'result', subtype: 'success', is_error: false, result: 'Added a test that the client says "Failed to authenticate" on a 401.' }), false);
  assert.equal(authFailureIn({ type: 'system', subtype: 'init' }), false);
});

test('one failure holds new Claude runs, plan calls and reviews for two minutes, then they go again; local models are never held', async () => {
  assert.equal(callPaused('claude:sonnet', PLAN_ESTIMATE, NOW, 'plan'), null);
  noteAuthFailure(NOW);
  assert.equal(AUTH_HOLD_MS, 2 * MIN);
  const held = callPaused('claude:sonnet', PLAN_ESTIMATE, NOW + MIN, 'plan');
  assert.equal(held?.reason, 'cap', 'a soft hold, not the hard stop');
  assert.match(held?.detail ?? '', /Claude could not sign in/);
  assert.match(callPaused('claude:opus', REVIEW_ESTIMATE, NOW + MIN)?.detail ?? '', /could not sign in/, 'a review waits too');
  const run = await acquire('claude:sonnet', 'work', 10, { now: NOW + MIN });
  assert.equal(run.ok, false, 'a run waits');
  assert.equal(treasury(NOW + MIN).paused?.reason, 'cap');
  // A local model carries on.
  const local = await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW + MIN });
  assert.equal(local.ok, true);
  if (local.ok) local.lease.release();
  // After two minutes Claude work goes again, and nothing asks him to sign in.
  assert.equal(callPaused('claude:sonnet', PLAN_ESTIMATE, NOW + AUTH_HOLD_MS, 'plan'), null);
  const after = await acquire('claude:sonnet', 'work', 10, { now: NOW + AUTH_HOLD_MS });
  assert.equal(after.ok, true);
  if (after.ok) after.lease.release();
  assert.equal(signInNeeded(NOW + AUTH_HOLD_MS), false);
});

test('a session that signs in clears the record, and failures older than half an hour no longer count', () => {
  noteAuthFailure(NOW);
  noteAuthFailure(NOW + 3 * MIN);
  noteAuthOk();
  assert.equal(claudeAuthHold(NOW + 3 * MIN), null);
  noteAuthFailure(NOW);
  noteAuthFailure(NOW + 3 * MIN);
  noteAuthFailure(NOW + AUTH_WINDOW_MS + 6 * MIN);
  assert.equal(signInNeeded(NOW + AUTH_WINDOW_MS + 6 * MIN), false, 'the first two fell out of the window');
});

function allItems(b: Brief): BriefItem[] {
  return [...b.sections.waiting, ...b.sections.overnight, ...b.sections.recommendations, ...b.sections.city];
}

test('three failures in half an hour keep Claude work held and ask him on the brief to sign in; one call at a time tries again', async () => {
  noteAuthFailure(NOW);
  noteAuthFailure(NOW + 4 * MIN);
  assert.equal(allItems(briefData(NOW + 4 * MIN)).some((x) => x.kind === 'signin'), false, 'two failures are still a race');
  noteAuthFailure(NOW + 8 * MIN);
  assert.equal(signInNeeded(NOW + 8 * MIN), true);

  const b = briefData(NOW + 9 * MIN);
  const item = allItems(b).find((x) => x.kind === 'signin');
  assert.ok(item, 'the brief asks him');
  assert.equal(item.title, SIGN_IN_TITLE);
  assert.equal(SIGN_IN_TITLE, 'Claude needs you to sign in again: run claude in a terminal');
  assert.ok(b.sections.waiting.includes(item), 'it waits on him');

  // Past two minutes Claude work is still held.
  const held = callPaused('claude:sonnet', PLAN_ESTIMATE, NOW + 8 * MIN + AUTH_HOLD_MS + MIN, 'plan');
  assert.equal(held?.reason, 'cap');
  assert.match(held?.detail ?? '', /sign in again/);
  assert.equal((await acquire('ollama:qwen3:30b', 'work', 10, { now: NOW + 12 * MIN })).ok, true, 'local models carry on');

  // Once the retry wait has passed, one Claude call may go to see whether he signed in, and only one.
  const at = NOW + 8 * MIN + SIGN_IN_RETRY_MS;
  const first = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: at });
  assert.equal(first.ok, true);
  const second = await acquire('claude:sonnet', 'plan', PLAN_ESTIMATE, { now: at });
  assert.equal(second.ok, false, 'one call at a time');
  if (first.ok) first.lease.release();

  // He signed in: the call finished, the hold and the brief item are gone.
  noteAuthOk();
  assert.equal(callPaused('claude:sonnet', PLAN_ESTIMATE, at, 'plan'), null);
  assert.equal(allItems(briefData(at)).some((x) => x.kind === 'signin'), false);
});

test('the reason a run carries is plain', () => {
  assert.equal(AUTH_FAILED, 'Claude could not sign in; the city will try again');
});
