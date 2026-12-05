/**
 * The Firms screen's words (screens redesign stage 4, Task 9): a firm's
 * readouts, its balance on the rangefinder that runs from the bench line to
 * the best balance on screen, the head's figures, a pin's figure and the
 * stream. The bench line and the bankrupt hours are the market's own
 * (shared/market-rules.ts), never copies.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/firms-words.js';
import { assertVoice, exportedStrings } from './voice.js';
import { fileURLToPath } from 'node:url';

import { BANKRUPT_HOURS, BENCH_AT, STIPEND } from '../shared/market-rules.js';
import type { Agent, FirmRound, FirmView, Reputation, ReputationPoint } from '../shared/types.js';
import { contrast, hex, over } from '../app/src/ui/contrast.js';
import { cssTokens, GROUND } from '../app/src/ui/os/tokens.js';

const NOW = Date.parse('2026-11-21T12:00:00Z');
const HOUR = 3_600_000;

function rep(over: Partial<Reputation> = {}): Reputation {
  return {
    firmId: 'quickset',
    passRate: { small: null, medium: null, large: null },
    passRateAll: 0.82,
    brier: 0.09,
    durability: 0.97,
    overclaim: 0,
    score: 0.8,
    samples: 22,
    era: 'scifi' as Reputation['era'],
    ...over,
  };
}

const agentOf = (id: string, retired = false): Agent => ({ id, retired } as unknown as Agent);

function aFirm(id: string, over: Partial<FirmView> = {}): FirmView {
  return {
    id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    root: 'roman',
    motto: 'Fast and right.',
    slot: 0,
    balance: 353,
    status: 'active',
    negativeSince: null,
    bankruptAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    reputation: rep({ firmId: id }),
    agents: [agentOf(`${id}-a`), agentOf(`${id}-b`), agentOf(`${id}-c`, true)],
    ...over,
  } as FirmView;
}

test('the bench line is the market rule, at -150', () => {
  assert.equal(BENCH_AT, -150);
  assert.equal(BANKRUPT_HOURS, 72);
});

test('a balance on the rangefinder: benched at or below the bench line, warn below zero, ok above', async () => {
  const { balanceModel } = await import('../app/src/ui/firms-words.js');
  assert.equal(balanceModel(-155).tone, 'benched');
  assert.equal(balanceModel(-150).tone, 'benched');
  assert.equal(balanceModel(-40.21).tone, 'warn');
  assert.equal(balanceModel(353).tone, 'ok');
  assert.equal(balanceModel(0).tone, 'ok');
});

test('a bankrupt firm is fail whatever its balance', async () => {
  const { balanceModel } = await import('../app/src/ui/firms-words.js');
  for (const b of [-400, -155, -40, 0, 353]) assert.equal(balanceModel(b, { bankrupt: true }).tone, 'fail', String(b));
});

test('the marks sit at the right fractions: the bench line at the scale foot, zero where -150 to the best balance puts it', async () => {
  const { balanceModel } = await import('../app/src/ui/firms-words.js');
  const m = balanceModel(100, { best: 450 });
  // The scale runs -150 .. 450: 600 credits wide. Zero stands 150 in, a quarter of the way.
  assert.deepEqual(m.marks, [
    { at: 0, label: 'bench' },
    { at: 25, label: 'zero' },
  ]);
  assert.equal(m.pct, (250 / 600) * 100);
  assert.equal(m.zero, 25);
  // A tick every 100 credits on every row's scale: 100 of 600 is a sixth.
  assert.equal(m.tick, (100 / 600) * 100);
  // At the bench line the head is on it; below it the head holds at the foot and says it is past the scale.
  assert.equal(balanceModel(-150, { best: 450 }).pct, 0);
  const deep = balanceModel(-400, { best: 450 });
  assert.equal(deep.pct, 0);
  assert.equal(deep.below, true);
  assert.equal(balanceModel(-149, { best: 450 }).below, false);
  // The best on screen is the far end.
  assert.equal(balanceModel(450, { best: 450 }).pct, 100);
  // With no best given, the firm's own balance is the far end; with every firm below zero, zero is.
  assert.equal(balanceModel(353).pct, 100);
  const allDown = balanceModel(-40, { best: -40 });
  assert.equal(allDown.zero, 100);
  assert.ok(allDown.pct > 0 && allDown.pct < 100);
  // A row richer than the best on screen (a bankrupt firm is left out of best) holds at the far end, and its zero
  // and ticks stay where every other row's stand.
  const past = balanceModel(900, { best: 450, bankrupt: true });
  assert.equal(past.pct, 100);
  assert.equal(past.zero, 25);
  assert.equal(past.tick, (100 / 600) * 100);
  // Nothing past the ends, and no NaN for a balance that is not a number.
  const bad = balanceModel(Number.NaN, { best: 450 });
  assert.ok(Number.isFinite(bad.pct) && bad.pct >= 0 && bad.pct <= 100);
});

test("a firm's readouts: pass rate, calibration, durability, agents and floors", async () => {
  const { firmReadouts } = await import('../app/src/ui/firms-words.js');
  assert.deepEqual(firmReadouts(aFirm('quickset'), 41), [
    { v: '82%', k: 'pass' },
    { v: '91%', k: 'calibrated' },
    { v: '97%', k: 'durable' },
    { v: '2', k: 'agents' },
    { v: '41', k: 'floors' },
  ]);
  assert.deepEqual(firmReadouts(aFirm('one', { agents: [agentOf('x')] }), 1).slice(3), [
    { v: '1', k: 'agent' },
    { v: '1', k: 'floor' },
  ]);
});

test('the readouts carry no NaN, null or undefined, and no samples is said once, quietly', async () => {
  const { firmReadouts } = await import('../app/src/ui/firms-words.js');
  const none = aFirm('fresh', { reputation: rep({ passRateAll: null, brier: null, durability: null, samples: 0 }), agents: [] });
  const said = firmReadouts(none, Number.NaN);
  for (const r of said) assert.doesNotMatch(`${r.v} ${r.k ?? ''}`, /NaN|null|undefined/, JSON.stringify(r));
  assert.deepEqual(said[0], { v: 'no samples', tone: 'quiet' });
  assert.equal(said.filter((r) => r.v === 'no samples').length, 1);
  // One measure missing: that one is quiet, the others read.
  const some = firmReadouts(aFirm('half', { reputation: rep({ brier: null }) }), 3);
  assert.deepEqual(some[1], { v: 'none', k: 'calibrated', tone: 'quiet' });
  assert.deepEqual(some[0], { v: '82%', k: 'pass' });
  for (const r of some) assert.doesNotMatch(`${r.v} ${r.k ?? ''}`, /NaN|null|undefined/);
});

test('a bankrupt firm counts its agents as retired, and leaves bankrupt to its section and its balance', async () => {
  const { firmReadouts, balanceNote } = await import('../app/src/ui/firms-words.js');
  const gone = aFirm('lodestar', { status: 'bankrupt', balance: -210, bankruptAt: '2026-11-18T09:00:00Z', agents: [agentOf('l', true)] });
  const said = firmReadouts(gone, 5);
  assert.ok(said.some((r) => r.k === 'retired' && r.v === '1'), JSON.stringify(said));
  assert.ok(!said.some((r) => r.v === 'bankrupt'), 'said once, under the balance, not again in the readouts');
  assert.equal(balanceNote(gone, NOW), 'bankrupt 18 Nov');
});

test("a benched firm's readouts: the bench and its stipend; its clock stands under the balance", async () => {
  const { benchReadouts, balanceNote } = await import('../app/src/ui/firms-words.js');
  const since = new Date(NOW - 10 * HOUR).toISOString();
  const bench = aFirm('ashlar', { balance: -155, negativeSince: new Date(NOW - 40 * HOUR).toISOString(), benchedSince: since });
  assert.deepEqual(benchReadouts(bench), [
    { v: 'benched', tone: 'benched' },
    { v: `+${STIPEND} cr`, k: 'a day' },
  ]);
  // Below zero since 40 h ago, benched 10 h ago: 30 h ran, so 42 h are held.
  assert.equal(balanceNote(bench, NOW), 'clock held, 42 h');
  assert.deepEqual(benchReadouts(aFirm('quickset')), []);
  assert.equal(balanceNote(aFirm('quickset'), NOW), '');
  // Below zero and not benched: no bench readout, and the clock runs under the balance.
  const down = aFirm('over', { balance: -40.21, negativeSince: new Date(NOW - 2 * HOUR).toISOString() });
  assert.deepEqual(benchReadouts(down), []);
  assert.equal(balanceNote(down, NOW), 'bankrupt in 70 h');
  assert.equal(balanceNote({ ...down, negativeSince: new Date(NOW - BANKRUPT_HOURS * HOUR + 60_000).toISOString() }, NOW), 'bankrupt in 1 h');
  assert.equal(balanceNote({ ...down, negativeSince: null }, NOW), 'below zero');
  const gone = aFirm('lodestar', { status: 'bankrupt', balance: -70.21, bankruptAt: '2026-11-19T09:00:00Z' });
  assert.equal(balanceNote(gone, NOW), 'bankrupt 19 Nov');
  assert.deepEqual(benchReadouts(gone), []);
});

test('the head figures: active, benched, bankrupt and the credits the open firms hold', async () => {
  const { firmsFigures } = await import('../app/src/ui/firms-words.js');
  const firms = [
    aFirm('quickset', { balance: 353 }),
    aFirm('kiln', { balance: -40.21 }),
    aFirm('ashlar', { balance: -155 }),
    aFirm('lodestar', { status: 'bankrupt', balance: -210 }),
  ];
  assert.deepEqual(firmsFigures(firms), [
    { value: '02', label: 'active' },
    { value: '01', label: 'benched', tone: 'benched' },
    { value: '01', label: 'bankrupt', tone: 'fail' },
    { value: '157.79', label: 'credits held' },
  ]);
  const calm = firmsFigures([aFirm('quickset', { balance: 1200 })]);
  assert.deepEqual(calm[1], { value: '00', label: 'benched' });
  assert.deepEqual(calm[2], { value: '00', label: 'bankrupt' });
  assert.deepEqual(calm[3], { value: '1,200', label: 'credits held' });
  assert.deepEqual(firmsFigures([])[3], { value: '0', label: 'credits held' });
});

test('a dormant firm says so under its balance and in the head; a dissolved one says when (spec 2.4)', async () => {
  const { balanceNote, balanceAria, firmsFigures, streamWords, firmReadouts } = await import('../app/src/ui/firms-words.js');
  const dormant = aFirm('quarry', { balance: 120, dormantSince: '2026-11-20T09:00:00Z', dissolvesOn: '2026-12-20T09:00:00Z' });
  assert.equal(balanceNote(dormant, NOW), 'dormant since 20 Nov');
  assert.match(balanceAria(dormant), /, dormant$/);
  const gone = aFirm('lintel', { status: 'dissolved', balance: 0, dissolvedAt: '2026-11-21T09:00:00Z', agents: [agentOf('l', true)] });
  assert.equal(balanceNote(gone, NOW), 'dissolved 21 Nov');
  // a clawback after it wound up takes it below zero: still dissolved, never a bankruptcy countdown
  assert.equal(balanceNote({ ...gone, balance: -12, negativeSince: '2026-11-22T09:00:00Z' }, NOW), 'dissolved 21 Nov');
  assert.ok(firmReadouts(gone, 0).some((r) => r.k === 'retired'));
  assert.deepEqual(firmsFigures([aFirm('quickset', { balance: 353 }), dormant, gone]), [
    { value: '01', label: 'active' },
    { value: '00', label: 'benched' },
    { value: '00', label: 'bankrupt' },
    { value: '01', label: 'dormant', tone: 'quiet' },
    { value: '01', label: 'dissolved' },
    { value: '473', label: 'credits held' },
  ]);
  assert.deepEqual(streamWords([dormant, gone]), ['Quarry', 'dormant', 'Lintel', 'dissolved']);
  for (const w of [balanceNote(dormant, NOW), balanceNote(gone, NOW), balanceAria(dormant)]) assert.doesNotMatch(w, /—|--|\p{Extended_Pictographic}/u);
});

test("a pin's figure is the balance, whole, in credits", async () => {
  const { firmPinFigure } = await import('../app/src/ui/firms-words.js');
  assert.equal(firmPinFigure(aFirm('quickset', { balance: 353 })), '353 cr');
  assert.equal(firmPinFigure(aFirm('quickset', { balance: 353.4 })), '353 cr');
  assert.equal(firmPinFigure(aFirm('kiln', { balance: -40.21 })), '−40 cr');
  assert.equal(firmPinFigure(aFirm('kiln', { balance: 1234.5 })), '1,235 cr');
});

test('the stream carries each open firm and its balance, short and clean', async () => {
  const { streamWords } = await import('../app/src/ui/firms-words.js');
  const firms = [aFirm('quickset', { balance: 353 }), aFirm('kiln', { balance: -40.21 }), aFirm('lodestar', { status: 'bankrupt', balance: -210 })];
  assert.deepEqual(streamWords(firms), ['Quickset', '353 cr', 'Kiln', '−40 cr', 'Lodestar', 'bankrupt']);
  const hostile = aFirm('evil', { name: 'Evil‮abc<img onerror=x>' });
  for (const w of streamWords([hostile])) assert.doesNotMatch(w, /‮/);
  const many = Array.from({ length: 30 }, (_, i) => aFirm(`f${i}`));
  assert.ok(streamWords(many).length <= 24);
});

test('no word on the Firms screen carries an em dash, a double hyphen or an emoji', async () => {
  const w = await import('../app/src/ui/firms-words.js');
  const states: Array<Partial<FirmView>> = [
    {},
    { balance: -40.21, negativeSince: new Date(NOW - HOUR).toISOString() },
    { balance: -155, negativeSince: new Date(NOW - 40 * HOUR).toISOString(), benchedSince: new Date(NOW - HOUR).toISOString() },
    { status: 'bankrupt', balance: -210, bankruptAt: '2026-11-18T09:00:00Z' },
    { reputation: rep({ passRateAll: null, brier: null, durability: null, samples: 0 }), agents: [] },
  ];
  const said: string[] = [w.FLY_THERE];
  states.forEach((s, i) => {
    const f = aFirm(`f${i}`, s);
    for (const r of [...w.firmReadouts(f, 3), ...w.benchReadouts(f)]) said.push(r.v, r.k ?? '');
    said.push(w.balanceNote(f, NOW), w.firmPinFigure(f), w.balanceModel(f.balance, { bankrupt: f.status === 'bankrupt' }).marks.map((m) => m.label).join(' '), w.balanceAria(f));
  });
  const all = states.map((s, i) => aFirm(`f${i}`, s));
  for (const f of w.firmsFigures(all)) said.push(f.value, f.label);
  said.push(...w.streamWords(all));
  assertVoice(said, 'firms-words');
});

test("a bankrupt firm's rangefinder dims, but the names of its marks keep 4.5:1 on the thinnest panel", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const sheet = readFileSync(join(root, 'app', 'src', 'ui', 'firms.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }));
  // Anything that holds a label: the label, its mark, the scale, the rangefinder. None fades on a bankrupt row.
  const holds = /\.firm-range(?:-scale|-mark|-label)?(?![\w-])/;
  for (const { sel, body } of rules) {
    if (!/\.bankrupt/.test(sel)) continue;
    for (const part of sel.split(',')) {
      const last = part.trim().split(/\s+/).pop() ?? '';
      if (holds.test(last) && !/:is\(/.test(last)) assert.ok(!/(?:^|;|\s)opacity\s*:/.test(body), `firms.css ${part.trim()} fades a mark's name`);
    }
    const inner = /:is\(([^)]*)\)/.exec(sel);
    if (inner && /opacity\s*:/.test(body)) for (const n of inner[1].split(',')) assert.ok(!holds.test(n.trim()), `firms.css ${sel} fades ${n.trim()}`);
  }
  // The run, the needle and the marks' lines still dim.
  assert.ok(rules.some((r) => /\.bankrupt/.test(r.sel) && /\.firm-range-run/.test(r.sel) && /\.firm-range-head/.test(r.sel) && /opacity:\s*0?\.5/.test(r.body)));
  assert.ok(rules.some((r) => /\.bankrupt\s+\.firm-range-mark/.test(r.sel) && /color-mix/.test(r.body)));
  // The names' inks, at full, on the thinnest panel over white.
  const tokens = cssTokens();
  const panel = over([255, 255, 255], GROUND.rgb, GROUND.textMinAlpha);
  for (const ink of ['--os-ink2', '--os-benched']) {
    const r = contrast(hex(tokens[ink]), panel);
    assert.ok(r >= 4.5, `${ink} is ${r.toFixed(2)}:1`);
  }
});

test('every string firms-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  assertVoice(words, 'firms-words');
});

// ---------------------------------------------------------------- the firm's and the agent's pages (stage 5, Task 15)

const BAD = /NaN|null|undefined|Infinity/;
const words = (rs: Array<{ v: string; k?: string }>): string[] => rs.flatMap((r) => [r.v, r.k ?? '']);
const clean = (said: string[], where: string): void => {
  for (const s of said) assert.ok(!BAD.test(s), `${where}: "${s}"`);
  assertVoice(said, where);
};

const bid = (ev: number, firmId = 'quickset') => ({ ev, firmId }) as unknown as FirmRound['bid'];
const round = (over: Partial<FirmRound> = {}): FirmRound => ({ jobId: 'j1', title: 'Fix it', repo: 'a/b', tier: 'normal', value: 40, at: '2026-11-20T10:00:00Z', won: false, bid: bid(4.2), winner: null, outcome: null, ...over }) as FirmRound;

test('a round is won, lost to a bid, or unawarded, and its figures say which', async () => {
  const w = await import('../app/src/ui/firms-words.js');
  assert.equal(w.roundState(round({ won: true })), 'won');
  assert.equal(w.roundState(round({ winner: bid(9, 'kiln') })), 'lost');
  assert.equal(w.roundState(round()), 'unawarded');
  const lost = w.roundReadouts(round({ winner: bid(9, 'kiln') }));
  assert.deepEqual(lost.map((r) => r.v), ['4.20', '9', '40 cr']);
  assert.equal(lost[1].tone, 'warn');
  const won = w.roundReadouts(round({ won: true, outcome: 'merged' }));
  assert.equal(won.at(-1)?.v, 'merged');
  assert.equal(won.at(-1)?.tone, 'ok');
  assert.equal(w.roundReadouts(round({ won: true })).at(-1)?.v, 'not started');
  clean([...words(lost), ...words(won), ...words(w.roundReadouts(round({ bid: bid(NaN), value: NaN })))], 'roundReadouts');
});

test('a line of the ledger: signed in and out, the balance it left, warn below zero', async () => {
  const w = await import('../app/src/ui/firms-words.js');
  assert.deepEqual(w.ledgerCells(25, 529.88), { amt: '+25.00', bal: '529.88', out: false });
  assert.deepEqual(w.ledgerCells(-0.42, -12.5), { amt: '−0.42', bal: '−12.50', out: true, tone: 'warn' });
  assert.equal(w.ledgerCells(0.001, 0).amt, '0.00');
  const nan = w.ledgerCells(NaN, NaN);
  clean([nan.amt, nan.bal], 'ledgerCells');
  assert.equal(w.sinceOpened(529.88, 300), '+229.88 since it opened with 300.00.');
  assert.equal(w.sinceOpened(300, 300), 'Level since it opened with 300.00.');
  assert.equal(w.sinceOpened(-40.21, 300), '−340.21 since it opened with 300.00.');
  clean([w.sinceOpened(NaN, NaN)], 'sinceOpened');
});

test("a deal, a person and a run read as figures, with nothing empty or NaN on a fresh agent", async () => {
  const w = await import('../app/src/ui/firms-words.js');
  for (const kind of ['hired', 'bought', 'sold'] as const) clean(words(w.dealReadouts({ kind, price: 120 })), `dealReadouts ${kind}`);
  clean(words(w.dealReadouts({ kind: 'hired', price: NaN })), 'dealReadouts NaN');
  const seeded = { workflow: { shape: 'single' }, lineage: { origin: 'seeded', at: '2026-11-01T00:00:00Z' }, retired: false } as unknown as Agent;
  const hired = { ...seeded, lineage: { origin: 'roster', at: '2026-11-23T00:00:00Z' } } as unknown as Agent;
  assert.deepEqual(w.personReadouts(seeded, 12).map((r) => r.v), ['single pass', '12']);
  assert.equal(w.personReadouts(hired, 0).at(-1)?.k, 'hired');
  assert.equal(w.personReadouts({ ...seeded, retired: true }, NaN)[0].v, 'retired');
  clean([...words(w.personReadouts(hired, NaN)), ...words(w.personReadouts(seeded, 1))], 'personReadouts');
  const runs = w.runReadouts({ credits: 3.456, toolCalls: 12, filesChanged: 1 });
  assert.deepEqual(runs.map((r) => `${r.v} ${r.k}`), ['3.46 cr', '12 tool calls', '1 file']);
  clean([...words(runs), ...words(w.runReadouts({ credits: NaN, toolCalls: NaN, filesChanged: -1 })), w.runState(undefined), w.runState('merged'), w.runState('killed')], 'runReadouts');
});

test("the agent's head: its model, its tiers and its record, quiet with no runs", async () => {
  const w = await import('../app/src/ui/firms-words.js');
  const a = { model: 'claude:haiku', bidsOn: ['low', 'normal'], retired: false } as unknown as Agent;
  const fresh = w.agentReadouts(a, []);
  assert.deepEqual(fresh.map((r) => r.v), ['claude:haiku', 'low and normal', 'no runs']);
  assert.equal(fresh[2].tone, 'quiet');
  const busy = w.agentReadouts(a, [{ outcome: 'merged' }, { outcome: 'failed' }, { outcome: null }]);
  assert.deepEqual(busy.map((r) => r.v), ['claude:haiku', 'low and normal', '1/2', '1']);
  const bare = w.agentReadouts({ model: '', bidsOn: [], retired: true } as unknown as Agent, []);
  clean([...words(fresh), ...words(busy), ...words(bare)], 'agentReadouts');
});

test("an agent's own calibration: its record, what its 80% reads as, the trim, and the sentence the agent page says", async () => {
  const w = await import('../app/src/ui/firms-words.js');
  const { NEW_AGENT_OVERCLAIM, OVERCLAIM_WINDOW, OWN_RECORD_WEIGHT } = await import('../shared/market-rules.js');
  assert.deepEqual(w.calibrationReadouts(null).map((r) => r.v), ['no record']);
  const none = w.calibrationReadouts({ overclaim: 0.4, samples: 0 });
  assert.deepEqual(none.map((r) => r.v), ['0', `${Math.round(80 * (1 - NEW_AGENT_OVERCLAIM))}%`, `${Math.round(NEW_AGENT_OVERCLAIM * 100)} pts`]);
  const good = w.calibrationReadouts({ overclaim: 0, samples: 24 });
  assert.deepEqual(good.map((r) => r.v), ['24', '80%', 'none']);
  assert.equal(good[2].tone, 'ok');
  clean([...words(none), ...words(good), ...words(w.calibrationReadouts({ overclaim: NaN, samples: NaN }))], 'calibrationReadouts');
  assert.equal(w.calibrationLine('Dagny', 'Quickset', null), 'Dagny has no record.');
  assert.equal(w.calibrationLine('Dagny', 'Quickset', { overclaim: 0.15, samples: 0 }), `Dagny has no bids resolved yet, so every claim is trimmed by ${Math.round(NEW_AGENT_OVERCLAIM * 100)}% until the record says otherwise. Quickset’s record is not charged to Dagny.`);
  assert.equal(w.calibrationLine('Dagny', 'Quickset', { overclaim: 0.1, samples: 4 }), `Dagny has had 4 bids resolved. When Dagny says 80% sure, the city reckons 72%, a trim of 10 points. Until there are ${OVERCLAIM_WINDOW}, the record is weighed with a new agent’s ${Math.round(NEW_AGENT_OVERCLAIM * 100)}% trim, counted as ${OWN_RECORD_WEIGHT} more bids.`);
  assert.equal(w.calibrationLine('Dagny', 'Quickset', { overclaim: 0, samples: 20 }), 'Dagny has had 20 bids resolved. When Dagny says 80% sure, the city reckons 80%, since Dagny’s record bears out what is claimed.');
  clean([w.calibrationLine('A', 'B', { overclaim: NaN, samples: 1 }), w.firmTrimLine(0), w.firmTrimLine(0.12), w.firmTrimLine(NaN)], 'calibrationLine');
  assert.match(w.firmTrimLine(0.12), /own record, not the firm’s\.$/);
});

test('the reputation plate is drawn only from two resolved bids, with every coordinate finite', async () => {
  const w = await import('../app/src/ui/firms-words.js');
  const p = (at: string, score: number, event: 'pass' | 'fail' | 'revert' = 'pass'): ReputationPoint => ({ at, event, score, passRate: null, calibration: null, durability: null, samples: 1 });
  const o = { created: '2026-11-20T00:00:00Z', endedAt: null, now: Date.parse('2026-11-25T00:00:00Z') };
  assert.equal(w.repPlate([], o), null);
  assert.equal(w.repPlate([p('2026-11-21T00:00:00Z', 0.9)], o), null);
  const two = w.repPlate([p('2026-11-21T00:00:00Z', 0.9), p('2026-11-22T00:00:00Z', 0.2, 'fail')], o)!;
  assert.ok(two);
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(two)), JSON.stringify(two));
  assert.equal(two.ticks.length, 2);
  assert.equal(two.now.era, 'Stone');
  assert.equal(two.to, 'now');
  // Two points at one instant, at the founding, and a founding date that does not parse: still finite.
  const same = w.repPlate([p('2026-11-20T00:00:00Z', 0.96), p('2026-11-20T00:00:00Z', 0.97)], { ...o, created: 'not a date', now: Date.parse('2026-11-20T00:00:00Z') })!;
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(same)), JSON.stringify(same));
  assert.equal(same.now.era, 'Sci-fi');
  const ended = w.repPlate([p('2026-11-21T00:00:00Z', 0.5), p('2026-11-22T00:00:00Z', 0.6)], { ...o, endedAt: '2026-11-23T00:00:00Z' })!;
  assert.match(ended.to, /^bankrupt /);
  clean([two.from, two.to, ended.to, ...two.eras.map((e) => e.name), two.now.era], 'repPlate');
});

test('the pages’ words keep his voice', async () => {
  const w = await import('../app/src/ui/firms-words.js');
  assertVoice(exportedStrings(w as unknown as Record<string, unknown>), 'firms-words, the pages');
});
