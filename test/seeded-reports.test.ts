/**
 * The days the treasury ui-test expects its seeded reports on (tools/seeded-reports.ts): from the seed's clock,
 * so a run that crosses midnight between seeding and checking still finds them.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { missingSeededDays, seededReportDays } from '../tools/seeded-reports.js';

const seededAt = new Date(2026, 5, 10, 23, 58).getTime();

test('the expected days come from the seed clock, newest first', () => {
  assert.deepEqual(seededReportDays(seededAt), ['2026-06-09', '2026-06-08', '2026-06-07']);
});

test('a check made after midnight still expects the seeded days', () => {
  // The engine, past midnight, has also filed the day that just ended: extra days are fine.
  const reports = ['2026-06-10', '2026-06-09', '2026-06-08', '2026-06-07'];
  assert.deepEqual(missingSeededDays(reports, seededAt), []);
});

test('a missing seeded day is named', () => {
  assert.deepEqual(missingSeededDays(['2026-06-09', '2026-06-07'], seededAt), ['2026-06-08']);
});
