/**
 * Dormancy and dissolution (the breeding spec, section 2.4) with no
 * database (shared/founding.ts): when a firm is dormant, when it would
 * dissolve, and where a dissolving firm's balance goes.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { localDay } from '../shared/day.js';
import { DORMANT, dissolutionSplit, dissolvedSentence, dissolvesOn, dormantSince, dormantWords, marketClock } from '../shared/founding.js';

// Well after the rule shipped (DORMANT.from), so its floor does not reach these clocks.
const T0 = Date.parse('2027-06-01T09:00:00.000Z');
const DAY = 24 * 3600_000;
const at = (days: number) => new Date(T0 + days * DAY).toISOString();
const firm = (over: Partial<Parameters<typeof dormantSince>[0]> = {}) => ({ status: 'active', createdAt: at(-100), lastAwardAt: null, lastBidAt: null, ...over });

test('the rule: 21 days with no award, 14 with no bid, dissolved after 30 dormant', () => {
  assert.deepEqual({ ...DORMANT }, { noAwardDays: 21, noBidDays: 14, dissolveAfterDays: 30, from: '2026-12-05T00:00:00.000Z' });
});

test('no firm is judged on history from before the rule shipped: the earliest dormancy is 21 days after it, dissolution 51', () => {
  const from = Date.parse(DORMANT.from);
  const old = { status: 'active', createdAt: '2026-01-01T00:00:00.000Z', lastAwardAt: '2026-02-01T00:00:00.000Z', lastBidAt: '2026-02-01T00:00:00.000Z' };
  assert.equal(dormantSince(old, from + 20 * DAY), null);
  const since = dormantSince(old, from + 21 * DAY);
  assert.equal(since, new Date(from + 21 * DAY).toISOString());
  assert.equal(dissolvesOn(since!), new Date(from + 51 * DAY).toISOString());
});

test('dormant when it has won nothing in 21 days and bid nothing in 14, since the later of the two', () => {
  // award 25 days ago, bid 15 days ago: dormant since the bid's 14 days ran out, a day ago
  assert.equal(dormantSince(firm({ lastAwardAt: at(-25), lastBidAt: at(-15) }), T0), at(-1));
  // award 22 days ago, bid 20 days ago: since the award's 21 days ran out
  assert.equal(dormantSince(firm({ lastAwardAt: at(-22), lastBidAt: at(-20) }), T0), at(-1));
});

test('not dormant with an award inside 21 days, or a bid inside 14', () => {
  assert.equal(dormantSince(firm({ lastAwardAt: at(-20), lastBidAt: at(-30) }), T0), null);
  assert.equal(dormantSince(firm({ lastAwardAt: at(-40), lastBidAt: at(-13) }), T0), null);
});

test('it wakes with its next bid: the rule is read again, nothing is switched', () => {
  const asleep = firm({ lastAwardAt: at(-40), lastBidAt: at(-30) });
  assert.ok(dormantSince(asleep, T0));
  assert.equal(dormantSince({ ...asleep, lastBidAt: at(0) }, T0), null);
});

test('a new firm is judged from its founding, never dormant in its first 21 days', () => {
  assert.equal(dormantSince(firm({ createdAt: at(-20) }), T0), null);
  assert.equal(dormantSince(firm({ createdAt: at(-22) }), T0), at(-1));
  // an award or bid older than the firm itself (its founder's, at its old firm) does not count
  assert.equal(dormantSince(firm({ createdAt: at(-10), lastAwardAt: at(-50), lastBidAt: at(-50) }), T0), null);
});

test('a bankrupt or dissolved firm is never dormant', () => {
  assert.equal(dormantSince(firm({ status: 'bankrupt' }), T0), null);
  assert.equal(dormantSince(firm({ status: 'dissolved' }), T0), null);
});

test('a quiet market judges no firm, and when bidding resumes every clock starts again', () => {
  // nobody bid in 14 days: the market is quiet, so no firm is dormant
  const quiet = marketClock([T0 - 40 * DAY, T0 - 20 * DAY], T0);
  assert.equal(quiet.quiet, true);
  assert.equal(dormantSince(firm(), T0, quiet), null);
  // bids resumed 3 days ago after a 17-day gap: the clocks run from then
  const resumed = marketClock([T0 - 20 * DAY, T0 - 3 * DAY, T0 - 1 * DAY], T0);
  assert.deepEqual(resumed, { quiet: false, resumedAt: at(-3) });
  assert.equal(dormantSince(firm(), T0, resumed), null);
  assert.equal(dormantSince(firm(), T0 + 19 * DAY, resumed), at(18));
  // no gap of 14 days: resumed at the first bid ever
  assert.deepEqual(marketClock([T0 - 50 * DAY, T0 - 40 * DAY, T0 - 2 * DAY], T0), { quiet: false, resumedAt: at(-2) });
  assert.deepEqual(marketClock([T0 - 50 * DAY, T0 - 40 * DAY, T0 - 30 * DAY, T0 - 20 * DAY, T0 - 7 * DAY], T0), { quiet: false, resumedAt: at(-50) });
});

test('it would dissolve 30 days after it went dormant', () => {
  assert.equal(dissolvesOn(at(-1)), at(29));
});

test('dissolution repays outstanding stakes pro rata, the rest to the fund', () => {
  const stakes = [
    { investor: 'sparrow', stake: 100, returned: 20 },
    { investor: 'fund', stake: 50, returned: 10 },
  ];
  // enough for every stake: 80 and 40 back, 30 left for the fund
  assert.deepEqual(dissolutionSplit(150, stakes, () => true), [
    { to: 'sparrow', amount: 80, part: 'stake' },
    { to: 'fund', amount: 40, part: 'stake' },
    { to: 'fund', amount: 30, part: 'rest' },
  ]);
  // not enough: 60 split 80 : 40
  assert.deepEqual(dissolutionSplit(60, stakes, () => true), [
    { to: 'sparrow', amount: 40, part: 'stake' },
    { to: 'fund', amount: 20, part: 'stake' },
  ]);
});

test('a bankrupt investor is skipped, a stake paid back in full is owed nothing, and dust goes to the fund', () => {
  const stakes = [
    { investor: 'gone', stake: 100, returned: 0 },
    { investor: 'kiln', stake: 30, returned: 0 },
    { investor: 'fund', stake: 20, returned: 40 },
  ];
  assert.deepEqual(dissolutionSplit(100, stakes, (id) => id !== 'gone'), [
    { to: 'kiln', amount: 30, part: 'stake' },
    { to: 'fund', amount: 70, part: 'rest' },
  ]);
  const thirds = dissolutionSplit(10, [
    { investor: 'a', stake: 10, returned: 0 },
    { investor: 'b', stake: 10, returned: 0 },
    { investor: 'c', stake: 10, returned: 0 },
  ], () => true);
  assert.equal(thirds.reduce((t, p) => t + Math.round(p.amount * 1e6), 0), 10e6);
  assert.deepEqual(thirds.at(-1), { to: 'fund', amount: 0.000001, part: 'rest' });
  assert.deepEqual(dissolutionSplit(0, stakes, () => true), []);
  assert.deepEqual(dissolutionSplit(-5, stakes, () => true), []);
  assert.deepEqual(dissolutionSplit(12, [], () => true), [{ to: 'fund', amount: 12, part: 'rest' }]);
});

test('the words are plain, with no dash', () => {
  const w = dormantWords(at(-1), T0);
  // days are local days, as the report and the screens reckon them
  assert.equal(w, `Dormant since ${localDay(T0 - DAY)}: no award in 21 days and no bid in 14. It dissolves on ${localDay(T0 + 29 * DAY)} unless it bids.`);
  const s = dissolvedSentence(
    { name: 'Quarry & Plumb', dormantSince: at(-30), balance: 150, split: [{ to: 'sparrow', amount: 80, part: 'stake' }, { to: 'fund', amount: 70, part: 'rest' }], returned: ['Ada Quarry'], left: ['Dagny Hollis'] },
    (id) => (id === 'sparrow' ? 'Sparrow & Co' : id),
  );
  assert.equal(
    s,
    'Quarry & Plumb dissolved itself after 30 days dormant: no award in 21 days and no bid in 14. Its 150 credits went 80 to Sparrow & Co for its stake and 70 to the city venture fund. Ada Quarry went back to the Institute\'s roster, and Dagny Hollis left with the firm. Its towers went dark.',
  );
  assert.doesNotMatch(w + s, /—|--/);
});
