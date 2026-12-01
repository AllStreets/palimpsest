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
import type { Agent, FirmView, Reputation } from '../shared/types.js';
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
