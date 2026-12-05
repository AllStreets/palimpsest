import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AWARD_RULES, AWARD_WORDS, coveringMarkup, expectedPayFlows, HOLD_DAYS, iqr, MARKUP, nextMarkup, PAY_RULES, PAY_TERMS, PAY_WORDS, payFlows, secondPrice, type EconomyOptionsView, type Flow, type Outcome, type RuleResult } from '../shared/economy.js';
import { activeLine, AWARD_PICK, AWARD_SHORT, AWARD_SUMS, ECONOMY_HIDE, ECONOMY_NOTE, ECONOMY_SHOW, economyGrid, economyReadouts, estimatorLine, firmBars, optionText, PAY_LIVE, PAY_PICK, PAY_SHORT, PAY_SUMS, proposalReadouts, ruleSentence } from '../app/src/ui/economy-words.js';
import { assertVoice } from './voice.js';

const T0 = '2026-12-01T12:00:00.000Z';
const at = (h: number) => new Date(Date.parse(T0) + h * 3600_000).toISOString();
const END = at(24 * 30);
const paid = (fs: Flow[]) => Math.round(fs.filter((f) => f.kind === 'pay').reduce((s, f) => s + f.delta, 0) * 100) / 100;
const held = (fs: Flow[]) => fs.filter((f) => f.kind === 'held').reduce((s, f) => s + f.delta, 0);
const outcome = (o: Partial<Outcome>): Outcome => ({ firmId: 'f', cost: 5, shippedAt: null, mergedAt: null, backs: [], ...o });

test("today's pay: half at ship, the rest at merge; a closed PR or a revert takes the advance back, a failed deploy all", () => {
  const t = PAY_TERMS.today;
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2) }), END)), 10);
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), backs: [{ reason: 'closed', at: at(3) }] }), END)), 0);
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2), backs: [{ reason: 'reverted', at: at(30) }] }), END)), 5);
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2), backs: [{ reason: 'deploy failed', at: at(3) }] }), END)), 0);
  // A merge with no advance on record (push mode) pays the whole price at merge.
  assert.equal(paid(payFlows(t, 10, outcome({ mergedAt: at(2) }), END)), 10);
  // Nothing after the end is booked.
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(24 * 31) }), END)), 5);
});

test('the holdback: a fifth waits until the merge has held a week; a revert inside the week forfeits it; still held at the end is shown, not paid', () => {
  const t = PAY_TERMS.holdback;
  const kept = payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2) }), END);
  assert.equal(paid(kept), 10);
  assert.ok(kept.some((f) => f.at === at(2 + 24 * HOLD_DAYS) && f.delta === 2));
  const reverted = payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2), backs: [{ reason: 'reverted', at: at(30) }] }), END);
  assert.equal(paid(reverted), 3);
  const early = payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2) }), at(48));
  assert.equal(paid(early), 8);
  assert.equal(held(early), 2);
});

test('clawback by cause: a declined PR keeps half its advance, broken work keeps nothing', () => {
  const t = PAY_TERMS['scaled-clawback'];
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), backs: [{ reason: 'closed', at: at(3) }] }), END)), 2.5);
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), backs: [{ reason: 'withdrawn', at: at(3) }] }), END)), 2.5);
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), mergedAt: at(2), backs: [{ reason: 'reverted', at: at(30) }] }), END)), 0);
});

test('the cost floor: a merge pays at least its run cost; a merge priced above cost is paid its price', () => {
  const t = PAY_TERMS['cost-floor'];
  assert.equal(paid(payFlows(t, 4, outcome({ cost: 6.5, shippedAt: at(1), mergedAt: at(2) }), END)), 6.5);
  assert.equal(paid(payFlows(t, 9, outcome({ cost: 6.5, shippedAt: at(1), mergedAt: at(2) }), END)), 9);
  // The floor is paid only on a merge.
  assert.equal(paid(payFlows(t, 4, outcome({ cost: 6.5, shippedAt: at(1), backs: [{ reason: 'closed', at: at(3) }] }), END)), 0);
  assert.equal(PAY_TERMS.mixed.costFloor && PAY_TERMS.mixed.hold > 0 && PAY_TERMS.mixed.declinedBack < 1, true);
});

test('work that never ran is paid as expected: p x price, the held share a week later', () => {
  const fs = expectedPayFlows(PAY_TERMS.today, 'f', 10, 0.6, 5, at(0), END);
  assert.equal(paid(fs), 6);
  const hb = expectedPayFlows(PAY_TERMS.holdback, 'f', 10, 0.5, 5, at(0), at(48));
  assert.equal(paid(hb), 4);
  assert.equal(held(hb), 1);
  assert.equal(paid(expectedPayFlows(PAY_TERMS['cost-floor'], 'f', 4, 0.5, 6, at(0), END)), 3);
});

test('the second-price award: paid the price that matches the runner-up, within the reserve, never below its ask', () => {
  const row = (id: string, price: number, p: number, barred = false) => ({ id, price, p, barred, at: T0 });
  // V 20, F 7.5. A: 0.8 x 20 - 6 - 0.2 x 7.5 = 8.5; B: 0.6 x 20 - 5 - 0.4 x 7.5 = 4.
  const w = secondPrice([row('a', 6, 0.8), row('b', 5, 0.6)], 20, 7.5, 0.5)!;
  assert.equal(w.id, 'a');
  // EV equal to B's 4: 16 - 1.5 - 4 = 10.5.
  assert.equal(w.price, 10.5);
  assert.equal(w.runnerUp, 4);
  // Alone, the winner is paid the reserve: 16 - 1.5 - 0.5 = 14.
  assert.equal(secondPrice([row('a', 6, 0.8)], 20, 7.5, 0.5)!.price, 14);
  // A barred bid neither wins nor sets the price.
  assert.equal(secondPrice([row('a', 6, 0.8), row('b', 5, 0.6, true)], 20, 7.5, 0.5)!.price, 14);
  // Never below its ask: an ask of 14.2 has EV 0.3, under the margin, and is paid what it asked.
  assert.equal(secondPrice([row('a', 14.2, 0.8)], 20, 7.5, 0.5)!.price, 14.2);
  assert.equal(secondPrice([row('a', 30, 0.8)], 20, 7.5, 0.5), null);
});

test('the markup rule: a win adds 0.05, a round lost to a lower price cuts a fifth, within 0 and 1.5', () => {
  assert.equal(nextMarkup(0.5, 'won'), 0.55);
  assert.equal(nextMarkup(0.5, 'lost-lower'), 0.4);
  assert.equal(nextMarkup(0.5, 'other'), 0.5);
  assert.equal(nextMarkup(1.48, 'won'), MARKUP.max);
  assert.equal(nextMarkup(0, 'lost-lower'), 0);
  // The covered markup: at a 70% chance, merges pay for failures from 1/0.7 - 1 = 0.43 up.
  assert.ok(Math.abs(coveringMarkup(0.7) - 0.428571) < 1e-5);
  assert.equal(coveringMarkup(1), 0);
  assert.equal(coveringMarkup(0.1), MARKUP.max);
});

test('cause and floor: a declined PR keeps a quarter of its price, broken work nothing, a merge at least its cost, nothing held', () => {
  const t = PAY_TERMS['cause-floor'];
  assert.equal(t.hold, 0);
  assert.equal(paid(payFlows(t, 10, outcome({ shippedAt: at(1), backs: [{ reason: 'closed', at: at(3) }] }), END)), 2.5);
  assert.equal(paid(payFlows(t, 4, outcome({ cost: 6, shippedAt: at(1), mergedAt: at(2) }), END)), 6);
  assert.equal(paid(payFlows(t, 4, outcome({ cost: 6, shippedAt: at(1), mergedAt: at(2), backs: [{ reason: 'reverted', at: at(9) }] }), END)), 0);
});

test('iqr: quartiles by interpolation, none under two prices', () => {
  assert.deepEqual(iqr([6, 7, 8, 9, 10]), { q1: 7, median: 8, q3: 9, iqr: 2 });
  assert.equal(iqr([5]), null);
});

function result(award: RuleResult['award'], pay: RuleResult['pay'], spend: number, end: number): RuleResult {
  return {
    award,
    pay,
    spend,
    held: pay === 'holdback' ? 12 : 0,
    value: 100,
    rounds: 10,
    roundsAwarded: 6,
    jobs: 6,
    jobsAwarded: 5,
    counterfactual: 1,
    lowPrices: { q1: 6, median: 7, q3: 9, iqr: 3 },
    lowByDay: [],
    badValue: award === 'ledger' ? 2 : 0,
    belowCost: 1,
    estimate: { n: 4, overP80: 1, meanAbs: 1.2 },
    firms: [{ firmId: 'kiln', name: 'Kiln Brothers', start: 30, days: [], end, low: end - 10, hoursBelowZero: end < 10 ? 5 : 0, held: 0 }],
  };
}

test("the Treasury's words: the pair against what happened, the firms, the grid and the estimator, in his plain voice", () => {
  const v: EconomyOptionsView = {
    since: T0,
    end: END,
    estimator: { before: { n: 107, mae: 0.415, meanBias: 0.22, coverage: 0.79 }, after: { n: 107, mae: 0.387, meanBias: 0, coverage: 0.73 } },
    results: AWARD_RULES.flatMap((a) => PAY_RULES.map((p) => result(a, p, a === 'ledger' && p === 'today' ? 50 : 60, a === 'ledger' && p === 'today' ? 1 : 8))),
    proposals: [{ tier: 'low', value: 20, runs: 60, cost: { p25: 3.6, p50: 5.1, p75: 8.4 }, clearing: 10.5, mergeRate: 0.65, dismissRate: 0.19, merges: 39, breakEven: 18.4, suggested: 20, why: 'Runs cost 3.6 to 8.4.' }],
    at: END,
  };
  const reads = economyReadouts(v, 'markup', 'today');
  assert.equal(reads.find((r) => r.key === 'spend')?.v, '60.0');
  assert.match(reads.find((r) => r.key === 'spend')?.k ?? '', /\(\+10\.0\)/);
  assert.equal(economyReadouts(v, 'ledger', 'today').find((r) => r.key === 'spend')?.k, 'paid for work');
  const bars = firmBars(v, 'markup', 'holdback');
  assert.equal(bars[0].end, 8);
  assert.equal(bars[0].real, 1);
  assert.match(bars[0].words, /\+7\.0 against what happened/);
  const grid = economyGrid(v);
  assert.equal(grid.length, AWARD_RULES.length);
  assert.equal(grid[0].cells.length, PAY_RULES.length);
  assert.deepEqual(grid[0].cells.map((c) => c.label), PAY_RULES.map((p) => PAY_SHORT[p]), 'each cell names its pay rule, so a wrapped row still reads');
  assert.match(estimatorLine(v), /0\.415 before Dec 5, 0\.387 now/);
  assert.equal(proposalReadouts(v.proposals![0]).find((r) => r.key === 'suggested')?.v, '20');
  assertVoice(
    [
      ECONOMY_NOTE,
      activeLine({ active: { award: 'markup-covered', pay: 'cause-floor', since: '2026-12-05T21:00:00.000Z' } }) ?? '',
      estimatorLine(v),
      ...Object.values(AWARD_WORDS),
      ...Object.values(PAY_WORDS),
      ...Object.values(AWARD_SUMS),
      ...Object.values(PAY_SUMS),
      ...reads.flatMap((r) => [r.v, r.k ?? '']),
      ...bars.map((b) => b.words),
      ...grid.flatMap((g) => [g.label, ...g.cells.map((c) => c.title)]),
      ...proposalReadouts(v.proposals![0]).flatMap((r) => [r.v, r.k ?? '']),
    ],
    'economy words',
  );
});

test('the Treasury says which rules are live and since when', () => {
  const since = new Date(2026, 11, 5, 15, 0, 0).toISOString();
  assert.equal(activeLine({ active: { award: 'markup-covered', pay: 'cause-floor', since } }), 'Live: Markup covering failures, pay by cause with a cost floor. Active since Dec 5.');
  assert.equal(activeLine({ active: { award: 'today', pay: 'today', since: null } }), "Live: today's award and today's pay.");
  assert.equal(activeLine({ active: { award: 'markup-covered', pay: 'scaled-clawback', since: null } }), 'Live: Markup covering failures, pay by cause.');
  assert.equal(activeLine({}), null, 'an older engine says nothing');
});

test('the folded section and its pickers: short option names, the live rule marked, the chosen rule as a sentence under its select', () => {
  assert.equal(optionText(AWARD_SHORT['markup-covered'], true), 'Markup, covered (live)');
  assert.equal(optionText(PAY_SHORT.holdback, false), 'Holdback');
  assert.equal(ruleSentence(PAY_SUMS['cost-floor']), 'A merge never pays less than its run cost.');
  assert.equal(ruleSentence(''), '');
  for (const s of [...Object.values(AWARD_SHORT), ...Object.values(PAY_SHORT)]) assert.ok(s.length <= 20, `${s} is short enough for a select`);
  assert.deepEqual(Object.keys(PAY_LIVE).sort(), [...PAY_RULES].sort());
  assertVoice(
    [ECONOMY_SHOW, ECONOMY_HIDE, AWARD_PICK, PAY_PICK, ...Object.values(PAY_LIVE), ...Object.values(AWARD_SUMS).map(ruleSentence), ...Object.values(PAY_SUMS).map(ruleSentence)],
    'economy picker words',
  );
});

test('pay by cause reads the revert kind: a declined revert keeps what a closed PR keeps, a broken one nothing; today’s pay keeps the rest either way', () => {
  const o = (kind?: 'declined' | 'broken'): Outcome => ({ firmId: 'f', cost: 5, shippedAt: '2026-12-05T10:00:00.000Z', mergedAt: '2026-12-05T11:00:00.000Z', backs: [{ reason: 'reverted', at: '2026-12-05T12:00:00.000Z', ...(kind ? { kind } : {}) }] });
  const net = (pay: 'today' | 'cause-floor' | 'scaled-clawback', x: Outcome) => payFlows(PAY_TERMS[pay], 40, x, '2026-12-06T00:00:00.000Z').reduce((s, f) => s + f.delta, 0);
  assert.equal(net('cause-floor', o('declined')), 10);
  assert.equal(net('scaled-clawback', o('declined')), 10);
  assert.equal(net('cause-floor', o('broken')), 0);
  assert.equal(net('cause-floor', o()), 0, 'unmarked is broken');
  assert.equal(net('today', o('declined')), 20);
  assert.equal(net('today', o('broken')), 20);
});
