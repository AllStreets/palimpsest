import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STARTUP_LOG_MS, startupClock, startupLine } from '../engine/startup.js';

test('Dec 25: a slow startup is logged with its three slowest steps, a quick one not at all', () => {
  let t = 0;
  const c = startupClock(() => t);
  t += 1_000; c.mark('interrupted runs');
  t += 120_000; c.mark('installed models');
  t += 40_000; c.mark('milestones backfill');
  t += 9_000; c.mark('orphaned acts');
  t += 500; c.mark('server');
  assert.deepEqual(c.steps().map((s) => s.ms), [1_000, 120_000, 40_000, 9_000, 500]);
  assert.equal(startupLine(c.steps()), 'palimpsest: the engine took 171 s to start (slowest: installed models 120 s, milestones backfill 40 s, orphaned acts 9 s)');
  assert.equal(startupLine([{ step: 'all', ms: STARTUP_LOG_MS - 1 }]), null);
  assert.equal(startupLine([]), null);
});
