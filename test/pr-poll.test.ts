/**
 * The PR poll's pacing (Dec 1 review): a merge he makes registers within
 * about a minute while few PRs wait, every pass asks about at most
 * PR_POLL_PER_PASS of them (the longest unasked first), and a PR waiting
 * more than a day is asked about every five minutes at most, so sixty
 * waiting PRs stay well inside GitHub's hourly limit.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TICK_MS } from '../engine/market/runs.js';
import { PR_POLL_MS, PR_POLL_PER_PASS, PR_STALE_AFTER_MS, PR_STALE_POLL_MS, prsToPoll } from '../engine/market/ship.js';

const HOUR = 3_600_000;

type R = { id: string; startedAt: string };
const runsOf = (n: number, startedAt: (i: number) => number): R[] => Array.from({ length: n }, (_, i) => ({ id: `run-${i}`, startedAt: new Date(startedAt(i)).toISOString() }));

/** Ticks the poll for `ms` from `t0`, as the scheduler does every TICK_MS; the calls made, per run. */
function simulate(runs: R[], t0: number, ms: number): Map<string, number[]> {
  const last = new Map<string, number>();
  const calls = new Map<string, number[]>();
  for (let now = t0; now < t0 + ms; now += TICK_MS) {
    for (const r of prsToPoll(runs, last, now)) {
      last.set(r.id, now);
      calls.set(r.id, [...(calls.get(r.id) ?? []), now]);
    }
  }
  return calls;
}

const total = (calls: Map<string, number[]>): number => [...calls.values()].reduce((n, c) => n + c.length, 0);

test('sixty waiting PRs cost no more than about 1,500 calls an hour', () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const fresh = simulate(runsOf(60, () => t0 - HOUR), t0, HOUR);
  assert.ok(total(fresh) <= 1500, `${total(fresh)} calls an hour for 60 fresh PRs`);
  // Every one of them is still asked about, in turn.
  assert.equal(fresh.size, 60, 'none is starved');
  const old = simulate(runsOf(60, () => t0 - 3 * 24 * HOUR), t0, HOUR);
  assert.ok(total(old) <= 60 * (HOUR / PR_STALE_POLL_MS), `${total(old)} calls an hour for 60 PRs waiting days`);
});

test('a pass asks about at most PR_POLL_PER_PASS PRs, the longest unasked first', () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const runs = runsOf(10, () => t0 - HOUR);
  const last = new Map<string, number>(runs.map((r, i) => [r.id, t0 - PR_POLL_MS - i * 1000]));
  const picked = prsToPoll(runs, last, t0);
  assert.equal(picked.length, PR_POLL_PER_PASS);
  assert.deepEqual(picked.map((r) => r.id), runs.slice().reverse().slice(0, PR_POLL_PER_PASS).map((r) => r.id), 'oldest poll first');
  // One asked about just now waits its turn.
  last.set('run-9', t0);
  assert.ok(!prsToPoll(runs, last, t0 + 1).some((r) => r.id === 'run-9'));
});

test('with few PRs waiting a merge registers within about a minute', () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const calls = simulate(runsOf(4, () => t0 - HOUR), t0, HOUR);
  for (const [id, at] of calls) {
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    assert.ok(Math.max(...gaps) + TICK_MS <= 60_000, `${id} is asked about every ${Math.max(...gaps) / 1000} s`);
  }
});

test('a PR waiting more than a day is asked about at the fresh pace while its repo is hot (main just moved)', () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const [old] = runsOf(1, () => t0 - PR_STALE_AFTER_MS - HOUR);
  const last = new Map([[old.id, t0 - PR_POLL_MS]]);
  assert.deepEqual(prsToPoll([old], last, t0), [], 'cold: it waits its five minutes');
  assert.deepEqual(prsToPoll([old], last, t0, () => true), [old], 'hot: asked at the fresh pace');
});

test('a PR waiting more than a day is asked about every five minutes at most', () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const calls = simulate(runsOf(1, () => t0 - PR_STALE_AFTER_MS - HOUR), t0, HOUR);
  const at = calls.get('run-0') ?? [];
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(gaps.length > 0 && Math.min(...gaps) >= PR_STALE_POLL_MS, `gaps ${gaps.map((g) => g / 1000).join(', ')} s`);
});
