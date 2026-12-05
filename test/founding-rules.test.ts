/**
 * Stage 7's rules with no database (shared/founding.ts): names, capital,
 * dividends, the levy and the charter's demand signal.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { capitalPlan, demandSignals, dividendSplit, firmNameFor, foundedSentence, levyOn, mottoFor, surnameOf, type DemandRound } from '../shared/founding.js';

test('names: surname and the first free craft word, then Works', () => {
  assert.equal(surnameOf('Ada Quarry II'), 'Quarry');
  assert.equal(firmNameFor('Hale', new Set()), 'Hale & Plumb');
  assert.equal(firmNameFor('Hale', new Set(['Hale & Plumb'])), 'Hale & Lintel');
  const allPairs = ['Plumb', 'Lintel', 'Corbel', 'Truss', 'Gauge', 'Trowel', 'Keystone', 'Mortar', 'Fathom', 'Quoin'].map((c) => `Hale & ${c}`);
  assert.equal(firmNameFor('Hale', new Set(allPairs)), 'Plumb Works');
});

test("names skip a bankrupt firm's name, whatever its case", () => {
  assert.equal(firmNameFor('Reed', new Set(['reed & plumb'])), 'Reed & Lintel');
});

test('capital: a spin-off is matched by the fund up to 50, only what it holds', () => {
  assert.deepEqual(capitalPlan('spinoff', 122, { id: 'kiln', balance: 300 }), [
    { from: 'kiln', amount: 100 },
    { from: 'fund', amount: 50 },
  ]);
  assert.deepEqual(capitalPlan('spinoff', 20, { id: 'kiln', balance: 300 }), [
    { from: 'kiln', amount: 130 },
    { from: 'fund', amount: 20 },
  ]);
  assert.deepEqual(capitalPlan('spinoff', 0, { id: 'kiln', balance: 250 }), [{ from: 'kiln', amount: 150 }]);
  assert.equal(capitalPlan('spinoff', 100, { id: 'kiln', balance: 249.99 }), null);
});

test('capital: a charter waits until the fund holds 150', () => {
  assert.equal(capitalPlan('charter', 149.99, null), null);
  assert.deepEqual(capitalPlan('charter', 150, null), [{ from: 'fund', amount: 150 }]);
});

test('dividends: 20% of the pay, pro rata, until 1.5 times the stake is back', () => {
  assert.deepEqual(dividendSplit(10, [{ investor: 'kiln', stake: 100, returned: 0 }, { investor: 'fund', stake: 50, returned: 0 }]), [
    { investor: 'kiln', amount: 1.333333 },
    { investor: 'fund', amount: 0.666666 },
  ]);
  assert.deepEqual(dividendSplit(10, [{ investor: 'kiln', stake: 100, returned: 149 }]), [{ investor: 'kiln', amount: 1 }]);
  assert.deepEqual(dividendSplit(10, [{ investor: 'kiln', stake: 100, returned: 150 }]), []);
});

test('the levy is off by default and never takes a run below its cost', () => {
  assert.equal(levyOn(10, 0, 0), 0);
  assert.equal(levyOn(10, 0, 0, 0.02), 0.2);
  // kept 5 before, paid 5 now, cost 9.9: room is 0.1
  assert.equal(levyOn(5, 5, 9.9, 0.02), 0.1);
  assert.equal(levyOn(5, 0, 7, 0.02), 0);
});

const NOW = Date.parse('2026-12-05T12:00:00Z');
const at = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const empty = (jobId: string, repo = 'a/b', rounds = 3): DemandRound => ({ jobId, tier: 'low', repo, source: 'proposal', at: at(1), agentId: null, noAwardRounds: rounds });
const won = (agentId: string, tier: 'low' | 'normal' = 'low'): DemandRound => ({ jobId: `j-${Math.random()}`, tier, repo: 'a/b', source: 'proposal', at: at(2), agentId, noAwardRounds: 0 });

test('unmet demand: six jobs of one kind after three rounds, not five, not after two', () => {
  const five = ['1', '2', '3', '4', '5'].map((i) => empty(i));
  assert.equal(demandSignals(five, NOW).met.length, 0);
  assert.equal(demandSignals([...five, empty('6', 'a/b', 2)], NOW).met.length, 0);
  const six = demandSignals([...five, empty('6')], NOW);
  assert.deepEqual(six.met[0], { kind: 'unmet', of: { tier: 'low', repo: 'a/b' }, jobs: 6 });
  // a job counted once however many empty rounds it had
  assert.equal(demandSignals([...five, empty('5', 'a/b', 4)], NOW).met.length, 0);
  // outside the week
  assert.equal(demandSignals([...five, { ...empty('6'), at: at(24 * 8) }], NOW).met.length, 0);
});

test('unmet demand reads dependency jobs across repos as one kind', () => {
  const dep = ['1', '2', '3', '4', '5', '6'].map((i) => ({ ...empty(i, `r/${i}`), source: 'dependency' }));
  assert.deepEqual(demandSignals(dep, NOW).met[0], { kind: 'unmet', of: { tier: 'low', source: 'dependency' }, jobs: 6 });
});

test('dominance: over 60% of a tier with at least 5 awards', () => {
  const four = [won('sabine'), won('sabine'), won('sabine'), won('tamsin')];
  assert.equal(demandSignals(four, NOW).met.length, 0);
  const five = demandSignals([...four, won('sabine')], NOW);
  assert.equal(five.met[0].kind, 'dominance');
  assert.equal((five.met[0] as { share: number }).share, 0.8);
  const even = demandSignals([won('a'), won('a'), won('a'), won('b'), won('b')], NOW);
  assert.equal(even.met.length, 0);
  assert.equal(even.shares[0].share, 0.6);
});

test('the sentence says who, why and where the money came from, with no dash', () => {
  const s = foundedSentence({ name: 'Quarry & Plumb', kind: 'spinoff', founder: 'Ada Quarry', parent: 'sparrow', capital: [{ from: 'sparrow', amount: 100 }, { from: 'fund', amount: 50 }], why: '6 of 7 low jobs merged' }, (id) => (id === 'sparrow' ? 'Sparrow & Co' : id));
  assert.match(s, /Ada Quarry left Sparrow & Co to found Quarry & Plumb: 6 of 7 low jobs merged\./);
  assert.match(s, /100 credits from Sparrow & Co and 50 credits from the city venture fund; no new money\./);
  assert.doesNotMatch(s, /—|--/);
  assert.equal(mottoFor('tests'), 'Tests first, and only tests.');
});
