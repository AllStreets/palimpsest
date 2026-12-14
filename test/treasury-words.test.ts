/**
 * The treasury screen's view logic (Task 39): the calibration line, a pause
 * said in plain words with the one action that clears it, when a window
 * resets, and the daily report's Markdown read into blocks the page builds
 * from text nodes, its tables included.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/treasury-words.js';
import { assertVoice, exportedStrings } from './voice.js';

import { runsHoldingSlots } from '../shared/market-rules.js';
import { REASON_KINDS } from '../shared/scorecard.js';
import type { ScorecardWeek } from '../shared/types.js';
import { calibrationLine, latestReportDay, pauseWords, reportBlocks, reportDays, resetWords, runningWords, spendFigure } from '../app/src/ui/treasury-words.js';

const H = 3_600_000;
/** A Tuesday afternoon, local time. */
const NOW = new Date(2026, 10, 10, 15, 0, 0).getTime();

test('the calibration line says measured and from how many pairs, or assumed', () => {
  assert.equal(calibrationLine({ tokensPerPct: 58_000, samples: 14, calibrated: true }), '1% of the window is about 58,000 weighted tokens, measured from 14 pairs.');
  assert.equal(calibrationLine({ tokensPerPct: 61_234.4, samples: 1, calibrated: true }), '1% of the window is about 61,234 weighted tokens, measured from 1 pair.');
  assert.equal(calibrationLine({ tokensPerPct: 60_000, samples: 0, calibrated: false }), '1% of the window is assumed to be about 60,000 weighted tokens until two readings measure it.');
});

test('a pause is said plainly, with the one action that clears it', () => {
  assert.equal(pauseWords(null, null, NOW), null, 'not paused');
  const stale = pauseWords({ reason: 'stale', detail: 'The last usage reading is more than five hours old.' }, { at: NOW - 6.2 * H, stale: true }, NOW)!;
  assert.equal(stale.action, 'resume');
  assert.equal(stale.title, 'Paused: your last usage reading is 6 hours old');
  assert.match(stale.text, /cannot see how much of your plan is left/);
  assert.match(stale.text, /Local models carry on/);
  const none = pauseWords({ reason: 'stale', detail: 'No usage reading yet.' }, null, NOW)!;
  assert.equal(none.title, 'Paused: no usage reading yet');
  assert.equal(none.action, 'resume');
  const stopped = pauseWords({ reason: 'stopped', detail: 'The stop switch is on.' }, { at: NOW, stale: false }, NOW)!;
  assert.equal(stopped.action, 'settings');
  assert.equal(stopped.title, 'Stopped: the stop switch is on');
  for (const reason of ['cap', 'night', 'hard'] as const) {
    const w = pauseWords({ reason, detail: 'The city has spent 50.0% of this window; the cap is 50%.' }, { at: NOW, stale: false }, NOW)!;
    assert.equal(w.action, null, `${reason} clears by itself`);
    assert.ok(w.text.includes('The city has spent 50.0% of this window; the cap is 50%.'), 'the engine’s own figures are kept');
  }
  for (const w of [stale, none, stopped]) assert.ok(!/[\u2014\u2013]|-{2}/.test(w.title + w.text), 'no dashes as punctuation');
});

test('a window says when it resets: today, tomorrow, on a weekday, or that it already has', () => {
  const sec = (ms: number) => Math.floor(ms / 1000);
  assert.equal(resetWords(sec(new Date(2026, 10, 10, 17, 20).getTime()), NOW), 'resets at 17:20');
  assert.equal(resetWords(sec(new Date(2026, 10, 11, 9, 5).getTime()), NOW), 'resets tomorrow at 09:05');
  assert.equal(resetWords(sec(new Date(2026, 10, 13, 9, 0).getTime()), NOW), 'resets Friday at 09:00');
  assert.equal(resetWords(sec(new Date(2026, 10, 10, 11, 40).getTime()), NOW), 'reset at 11:40, after the last reading');
  assert.equal(resetWords(null, NOW), 'no reset time on record');
});

test('a spend figure keeps two decimals, a thousands comma, and says nothing as a dot', () => {
  assert.equal(spendFigure(1234.5), '1,234.50');
  assert.equal(spendFigure(0.1 + 0.2), '0.30');
  assert.equal(spendFigure(0), '·');
});

test('the report reads into headings, paragraphs, notes and tables, as text', () => {
  const md = [
    '# Palimpsest, Monday 9 November 2026',
    '',
    'Today: 3 jobs posted, 2 awarded, 1 merged and 0 failed. The city spent 41.2 credits on model calls.',
    '',
    '## Waiting on you',
    '',
    '- A proposed job on lantern/assay-kit, "Add a test harness". Nothing bids on it until you accept it.',
    '- **Needs a reviewer.** acme/widgets, "Fix the header".',
    '  No firm could review it.',
    '- PR #12 on acme/widgets waits for your review (https://github.com/acme/widgets/pull/12).',
    '',
    '## Credits',
    '',
    '| Firm | Bids | Runs | Paid | Balance now |',
    '|:-|:-|:-|:-|:-|',
    '| Quickset | 3 | 18.5 | 0 | 278.5 |',
    '| Kiln Brothers | 0 | 4 | 17.5 | 313.5 |',
    '',
    '<script>alert(1)</script>',
  ].join('\n');
  const b = reportBlocks(md);
  assert.deepEqual(b.map((x) => x.kind), ['heading', 'para', 'heading', 'list', 'heading', 'table', 'para']);
  assert.equal(b[0].kind === 'heading' && b[0].level, 1);
  const list = b[3];
  assert.ok(list.kind === 'list');
  assert.equal(list.items.length, 3, 'a note’s second line stays with its item');
  assert.deepEqual(list.items[1].map((s) => s.kind), ['strong', 'text', 'break', 'text']);
  assert.equal((list.items[2].find((s) => s.kind === 'link') as { href?: string } | undefined)?.href, 'https://github.com/acme/widgets/pull/12', 'a PR address is a link');
  const table = b[5];
  assert.ok(table.kind === 'table');
  assert.deepEqual(table.head, ['Firm', 'Bids', 'Runs', 'Paid', 'Balance now']);
  assert.deepEqual(table.rows[1], ['Kiln Brothers', '0', '4', '17.5', '313.5']);
  assert.deepEqual(table.numeric, [false, true, true, true, true], 'figures set right');
  const last = b[6];
  assert.ok(last.kind === 'para' && last.inline.every((s) => !s.text.includes('<')), 'tags are taken out, never markup');
});

test('the Running row never says runs are under way while the slot line says none are held', () => {
  const none = { claude: 0, local: 0, api: 0, claudeMax: 2, localMax: 1 };
  // Runs on the books with no lease behind them (the sample economy's): no run is at work, and the line says so once.
  const sample = runningWords({ total: 2, claude: 2, local: 0, api: 0 }, none);
  assert.equal(sample.runs, 'No run under way.');
  assert.equal(sample.slots, 'Slots the runner holds: Claude 0 of 2, local 0 of 1, API 0.');
  // Real runs hold their slots: the counts agree by pool.
  const real = runningWords({ total: 3, claude: 2, local: 1, api: 0 }, { ...none, claude: 2, local: 1 });
  assert.equal(real.runs, '3 runs under way: Claude 2, local 1.');
  assert.equal(real.slots, 'Slots the runner holds: Claude 2 of 2, local 1 of 1, API 0.');
  assert.deepEqual(runsHoldingSlots({ total: 3, claude: 2, local: 1, api: 0 }, { ...none, claude: 1, local: 1 }), { total: 2, claude: 1, local: 1, api: 0 });
  assert.equal(runningWords({ total: 1, claude: 0, local: 0, api: 1 }, { ...none, api: 1 }).runs, '1 run under way: API 1.');
});

test('every string treasury-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  // Its main sentences: the calibration, the runs under way, a spend and a reset.
  words.push(voiceOf.calibrationLine({ tokensPerPct: 58_000, samples: 14, calibrated: true }), voiceOf.calibrationLine({ tokensPerPct: 60_000, samples: 0, calibrated: false }));
  const r = voiceOf.runningWords({ total: 3, claude: 2, local: 1, api: 0 }, { claude: 2, local: 1, api: 0, claudeMax: 2, localMax: 1 });
  words.push(r.runs, r.slots, voiceOf.spendFigure(12.5), voiceOf.resetWords(null, NOW));
  assertVoice(words, 'treasury-words');
});

// ---------------------------------------------------------------- stage 5 Task 4: the screen's words

const NAMES = { agent: (id: string) => id, firm: (id: string) => ({ quickset: 'Quickset', kiln: 'Kiln Brothers' })[id] ?? id };

/** A sample week as the engine builds it (engine/market/spend.ts): the firms, a null row for the city's own calls, the same credits by kind and by model. */
function sampleWeek(): import('../shared/types.js').SpendPeriod {
  const row = (credits: number, entries = 1) => ({ credits, usd: 0, entries });
  return {
    from: '2026-11-04',
    to: '2026-11-10',
    total: 100,
    firms: [
      { firmId: 'quickset', ...row(40, 6) },
      { firmId: 'kiln', ...row(25, 4) },
      { firmId: null, ...row(35, 9) },
    ],
    models: [
      { model: 'claude:sonnet', windowPct: 2.5, ...row(70, 12) },
      { model: 'local:qwen', windowPct: null, ...row(30, 7) },
    ],
    city: [
      { kind: 'review', ...row(20, 5) },
      { kind: 'school', ...row(10, 3) },
      { kind: 'train', ...row(5, 1) },
    ],
  };
}

const win = (pct: number, capPct: number): import('../shared/types.js').BudgetWindow => ({ capPct, cityPct: 10, usedPct: pct, estimatedPct: pct, resetsAt: Math.floor((NOW + 2 * H) / 1000) });

test('windowModel: over its cap is warn, at the hard stop is fail, and the cap is read from the window', () => {
  const m = voiceOf.windowModel(win(72, 60), 85, NOW);
  assert.equal(m.tone, 'warn');
  assert.equal(m.cap, 60);
  assert.equal(m.stop, 85);
  assert.equal(m.pct, 72);
  assert.equal(voiceOf.windowModel(win(86, 60), 85, NOW).tone, 'fail');
  assert.equal(voiceOf.windowModel(win(30, 60), 85, NOW).tone, 'ok');
  // The seven-day window has no cap today: null, and no cap mark.
  const week = voiceOf.windowModel(win(30, 60), 85, NOW, null);
  assert.equal(week.cap, null);
  assert.deepEqual(week.marks.map((k) => k.kind), ['stop']);
  assert.deepEqual(m.marks, [{ at: 85, label: 'hard stop 85%', kind: 'stop' }]);
  assert.match(m.label, /72% now, over the 60% cap, hard stop at 85%, resets at 17:00/);
  const unread = voiceOf.windowModel({ capPct: 60, cityPct: 0, usedPct: null, estimatedPct: 0, resetsAt: null }, 85, NOW);
  assert.equal(unread.pct, null);
  assert.equal(unread.tone, 'quiet');
  assert.ok(!/NaN|null|undefined/.test(unread.label), unread.label);
});

test('spendBeam: payers and models sum to the total, the city’s null row is never added twice', () => {
  const b = voiceOf.spendBeam(sampleWeek(), NAMES)!;
  assert.ok(b);
  const sum = (xs: Array<{ n: number }>) => xs.reduce((s, x) => s + x.n, 0);
  assert.equal(b.total, 100);
  assert.ok(Math.abs(sum(b.payers) - b.total) < 1e-9, `payers ${sum(b.payers)} against ${b.total}`);
  assert.ok(Math.abs(sum(b.models) - b.total) < 1e-9, `models ${sum(b.models)} against ${b.total}`);
  assert.equal(b.payers.length, 5, 'two firms and three of the city’s kinds, no null row');
  assert.ok(!b.payers.some((p) => /null/.test(p.key)));
  const by = (k: string) => b.payers.find((p) => p.key === k)!;
  assert.deepEqual(by('firm:quickset'), { key: 'firm:quickset', label: 'Quickset', n: 40, at: 'firm:quickset' });
  assert.equal(by('kind:review').at, null);
  assert.equal(by('kind:review').label, 'Reviews');
  assert.equal(by('kind:school').at, 'campus:clock');
  assert.equal(by('kind:train').at, 'campus:clock');
  assert.deepEqual(b.models.map((m) => m.label), ['claude:sonnet', 'local:qwen']);
});

test('spendBeam: under two payers, or nothing spent, there is no beam', () => {
  const one = { ...sampleWeek(), total: 40, firms: [{ firmId: 'quickset', credits: 40, usd: 0, entries: 6 }], city: [], models: [{ model: 'claude:sonnet', windowPct: 1, credits: 40, usd: 0, entries: 6 }] };
  assert.equal(voiceOf.spendBeam(one, NAMES), null);
  const zero = { ...sampleWeek(), total: 0, firms: sampleWeek().firms.map((f) => ({ ...f, credits: 0 })), city: sampleWeek().city.map((c) => ({ ...c, credits: 0 })), models: [] };
  assert.equal(voiceOf.spendBeam(zero, NAMES), null);
});

test('spendBeam: a firm’s name is cleaned and held to 40 characters', () => {
  const long = `‮evil⁦ ${'x'.repeat(300)}`;
  const b = voiceOf.spendBeam(sampleWeek(), { agent: (id) => id, firm: (id) => (id === 'kiln' ? long : 'Quickset') })!;
  const kiln = b.payers.find((p) => p.key === 'firm:kiln')!;
  assert.ok(kiln.label.length <= 40, `${kiln.label.length} characters`);
  assert.ok(!/[‪-‮⁦-⁩]/.test(kiln.label), 'no bidi controls');
  assert.ok(kiln.label.startsWith('evil'));
});

test('treasuryFigures: the two windows, the spend and the runs under way; nothing reads empty, NaN or null', () => {
  const v = sampleView();
  const f = voiceOf.treasuryFigures(v, NOW);
  assert.deepEqual(f.map((x) => x.label), ['five-hour window', 'seven-day window', 'spent today', 'spent, last 7 days', 'under way']);
  assert.equal(f[4].value, '1', 'the runs holding a slot, as the Running row counts them');
  assert.equal(f[0].value, '44%');
  assert.equal(f[2].value, '12.40');
  const hot = voiceOf.treasuryFigures({ ...v, fiveHour: { ...v.fiveHour, usedPct: 90, estimatedPct: 90 } }, NOW);
  assert.equal(hot[0].tone, 'hot', 'a window at the hard stop wants him now');
  const bare = voiceOf.treasuryFigures({ ...v, reading: null, fiveHour: { ...v.fiveHour, usedPct: null, estimatedPct: 0 }, spend: { today: { ...v.spend.today, total: Number.NaN }, week: v.spend.week } }, NOW);
  for (const x of bare) assert.ok(x.value !== '' && !/NaN|null|undefined/.test(x.value), `${x.label}: "${x.value}"`);
});

test('treasuryPinFigure and the stream', () => {
  assert.equal(voiceOf.treasuryPinFigure(12.4), '12.40 cr today');
  assert.equal(voiceOf.treasuryPinFigure(Number.NaN), '0.00 cr today');
  const s = voiceOf.streamWords(sampleView(), NAMES);
  assert.deepEqual(s.slice(0, 4), ['Five-hour 44%', 'Seven-day 21%', 'Quickset', '40.00 cr']);
  assert.ok(s.includes('Reviews'));
  assert.ok(s.length <= 24);
  assert.ok(s.every((w) => /\w/.test(w)));
});

test('the words moved from the screen: the entry kinds and the city’s rows, cut short', () => {
  assert.deepEqual(Object.values(voiceOf.CITY_ROWS), ['Reviews', 'Design checks', 'Audits', 'Institute calls', 'Training']);
  assert.equal(voiceOf.KIND_WORDS.judge, 'Design check');
});

test('the new words keep his voice too', () => {
  const v = sampleView();
  const words = [...voiceOf.treasuryFigures(v, NOW).flatMap((f) => [f.value, f.label]), voiceOf.windowModel(win(86, 60), 85, NOW).label, voiceOf.windowModel(win(30, 60), 85, NOW, null).label, voiceOf.treasuryPinFigure(3), ...voiceOf.streamWords(v, NAMES)];
  const b = voiceOf.spendBeam(sampleWeek(), NAMES)!;
  words.push(...b.payers.map((p) => p.label), ...b.models.map((m) => m.label));
  assertVoice(words, 'treasury-words');
});

function sampleView(): import('../shared/types.js').TreasuryView {
  const week = sampleWeek();
  const today = { ...week, total: 12.4, firms: [{ firmId: 'quickset', credits: 12.4, usd: 0, entries: 2 }], city: [], models: [] };
  return {
    tokensPerPct: 58_000,
    calibrated: true,
    samples: 14,
    fiveHour: { capPct: 50, cityPct: 8, usedPct: 44, estimatedPct: 44, resetsAt: Math.floor((NOW + 2 * H) / 1000) },
    sevenDay: { capPct: 100, cityPct: 3, usedPct: 21, estimatedPct: 21, resetsAt: Math.floor((NOW + 50 * H) / 1000) },
    night: { capPct: 20, usedPct: 2, unattended: false },
    interactiveActive: false,
    paused: null,
    concurrency: { claude: 1, local: 0, api: 0, claudeMax: 2, localMax: 1 },
    api: { enabled: false, spentUsdToday: 0, dailyUsd: 0 },
    keepAwake: { on: false, held: false },
    citySpent: { today: 0, week: 0 },
    todayCapPct: null,
    balances: { quickset: 278.5, kiln: 313.5 },
    calibration: { tokensPerPct: 58_000, samples: 14, calibrated: true },
    hardStopPct: 85,
    reading: { at: NOW - H, stale: false },
    resumedUntil: null,
    spend: { today, week },
    reports: [],
    underWay: { total: 2, claude: 2, local: 0, api: 0 },
    school: { enabled: false, trainedSeconds: 0 },
  } as import('../shared/types.js').TreasuryView;
}

// ---------------------------------------------------------------- stage 5 Task 5: the rebuilt screen's words

test('beamPayers: the rows stand under two payers too, in the beam’s order; noBeamWords says why there is no beam', () => {
  const one = { ...sampleWeek(), total: 40, firms: [{ firmId: 'quickset', credits: 40, usd: 0, entries: 6 }], city: [], models: [] };
  assert.deepEqual(voiceOf.beamPayers(one, NAMES).map((p) => p.key), ['firm:quickset']);
  assert.deepEqual(voiceOf.beamPayers(sampleWeek(), NAMES).map((p) => p.key), voiceOf.spendBeam(sampleWeek(), NAMES)!.payers.map((p) => p.key));
  assert.equal(voiceOf.noBeamWords(one, NAMES, 'today'), 'Only Quickset spent today, so there is no split to draw.');
  assert.equal(voiceOf.noBeamWords({ ...one, total: 0, firms: [] }, NAMES, 'week'), 'Nothing spent in the last 7 days.');
});

test('nowReadouts: one readout each, marked by key; a figure never NaN; the school in hours', () => {
  const v = sampleView();
  const r = voiceOf.nowReadouts({ ...v, school: { enabled: true, trainedSeconds: 35 * 3600 + 44 * 60 } });
  assert.deepEqual(r.map((x) => x.key), ['claude', 'local', 'apiruns', 'night', 'api', 'school', 'awake']);
  assert.equal(r.find((x) => x.key === 'school')!.v, '35 h 44 min');
  assert.equal(voiceOf.trainedFigure(12 * 60), '12 min');
  assert.equal(voiceOf.trainedFigure(3600), '1 h');
  for (const x of r) assert.ok(x.v !== '' && !/NaN|null|undefined/.test(x.v), `${x.key}: ${x.v}`);
  const busy = voiceOf.nowReadouts({ ...v, interactiveActive: true });
  assert.equal(busy.at(-1)!.key, 'interactive');
  assertVoice([...r, ...busy].flatMap((x) => [x.v, x.k ?? '']), 'treasury-words');
});

test('pauseReadout: the word, then the rest of the title; the sentence behind a hover', () => {
  const stale = voiceOf.pauseReadout(pauseWords({ reason: 'stale', detail: '' }, { at: NOW - 6 * H, stale: true }, NOW)!);
  assert.equal(stale.v, 'Paused');
  assert.equal(stale.k, 'your last usage reading is 6 hours old');
  assert.match(stale.why, /resume anyway/);
  const hard = voiceOf.pauseReadout(pauseWords({ reason: 'hard', detail: 'At 90%.' }, null, NOW)!);
  assert.deepEqual([hard.v, hard.k], ['Paused', 'at the hard stop']);
  const stopped = voiceOf.pauseReadout(pauseWords({ reason: 'stopped', detail: '' }, null, NOW)!);
  assert.deepEqual([stopped.v, stopped.k], ['Stopped', 'the stop switch is on']);
});

test('entriesToRead: switching the period re-reads every open row with nothing cached for the new period (task 5 review)', () => {
  const cache = new Map<string, unknown>([['today|firm:kiln', {}], ['week|firm:quickset', 'loading']]);
  assert.deepEqual(voiceOf.entriesToRead(['firm:kiln', 'firm:quickset'], cache, 'week'), ['firm:kiln']);
  assert.deepEqual(voiceOf.entriesToRead(['firm:kiln', 'firm:quickset'], cache, 'today'), ['firm:quickset']);
  assert.deepEqual(voiceOf.entriesToRead([], cache, 'week'), []);
});

test('the report picker ends at the latest day, which it opens on, whatever order the days come in', () => {
  // His days on Dec 1, in the engine's order (engine/market/api.ts: newest first).
  const live = Array.from({ length: 17 }, (_, i) => `2026-11-${String(30 - i).padStart(2, '0')}`);
  assert.equal(live[0], '2026-11-30');
  const strip = reportDays(live, 7);
  assert.deepEqual(strip, ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'], 'the newest sits at the right end');
  assert.equal(latestReportDay(live), '2026-11-30', 'it opens on the latest report, not Tue 24 Nov');
  assert.equal(strip.at(-1), latestReportDay(live), 'the day it opens on is the strip’s last');
  // Oldest first, or shuffled with a repeat and a stray: the same strip and the same day.
  const oldestFirst = [...live].reverse();
  assert.deepEqual(reportDays(oldestFirst, 7), strip);
  assert.equal(latestReportDay(oldestFirst), '2026-11-30');
  assert.deepEqual(reportDays(['2026-11-29', 'audits', '2026-11-30', '2026-11-28', '2026-11-30'], 7), ['2026-11-28', '2026-11-29', '2026-11-30']);
  // A new month sorts after the old one.
  assert.equal(latestReportDay(['2026-11-30', '2026-12-01', '2026-11-29']), '2026-12-01');
  assert.equal(latestReportDay([]), null);
  assert.deepEqual(reportDays(live, 0), []);
});

// ---------------------------------------------------------------- the two-week test (two-week engine plan, step 3)

function scoreRow(over: Partial<ScorecardWeek> = {}): ScorecardWeek {
  return { week: '2026-11-09', runs: 10, merged: 4, unattended: 1, reverted: 0, broken: 1, credits: 120, perMerge: 30, localMerged: 1, localShare: 0.25, rounds: 6, awarded: 3, awardRate: 0.5, failures: [], ...over };
}

test('the weekly scorecard: this week read as four figures, none where nothing divides', () => {
  assert.equal(voiceOf.SCORE_TITLE, 'Weekly scorecard');
  const r = voiceOf.scoreReadouts(scoreRow());
  assert.deepEqual(r.map((x) => [x.key, x.v, x.k]), [
    ['merged', '4', 'merged and kept'],
    ['per-merge', '30.00', 'credits per merge'],
    ['local', '25%', 'by local models'],
    ['award', '50%', 'of 6 rounds awarded'],
  ]);
  assert.ok(r.every((x) => x.tone === undefined));
  const none = voiceOf.scoreReadouts(null);
  assert.deepEqual(none.map((x) => x.v), ['0', 'none', 'none', 'none']);
  assert.ok(none.every((x) => x.tone === 'quiet'), 'nothing yet reads quiet');
  assert.equal(voiceOf.scoreReadouts(scoreRow({ rounds: 1, awarded: 1, awardRate: 1 }))[3].k, 'of 1 round awarded');
  // This week is found by its Monday, local.
  const weeks = [scoreRow({ week: '2026-11-02' }), scoreRow({ week: '2026-11-09', merged: 7 })];
  assert.equal(voiceOf.scoreThisWeek(weeks, NOW)?.merged, 7);
  assert.equal(voiceOf.scoreThisWeek(weeks, NOW + 7 * 24 * H), null);
  assertVoice([...r, ...none].flatMap((x) => [x.v, x.k ?? '']), 'treasury-words');
});

test('the weekly scorecard: the trend runs eight weeks up to this one, a missing week as nothing merged', () => {
  const t = voiceOf.scoreTrend([scoreRow({ week: '2026-10-26', merged: 2, perMerge: 50 }), scoreRow({ week: '2026-11-09', merged: 6, perMerge: 12.5 })], NOW);
  assert.equal(t.weeks.length, 8);
  assert.equal(t.weeks[7].week, '2026-11-09');
  assert.equal(t.weeks[7].current, true);
  assert.equal(t.weeks[0].week, '2026-09-21');
  assert.deepEqual(t.weeks.map((w) => w.merged), [0, 0, 0, 0, 0, 2, 0, 6]);
  assert.equal(t.weeks[6].perMerge, null);
  assert.equal(t.maxMerged, 6);
  assert.equal(t.maxPerMerge, 50);
  assert.equal(t.weeks[7].label, '9 Nov');
  assert.equal(voiceOf.scoreTrend([], NOW).maxMerged, 1, 'an empty scale still has a top');
  const said = voiceOf.trendLabel(t);
  assert.match(said, /week of 9 Nov, 6 merged, 12\.50 credits each/);
  assert.match(said, /week of 2 Nov, 0 merged, no merge to cost/);
  assertVoice([said, ...t.weeks.map((w) => w.label)], 'treasury-words');
});

test('the weekly scorecard: a failure reason in plain words, an unknown one cleaned', () => {
  assert.equal(voiceOf.reasonWords('check:test'), 'Failed the tests check');
  assert.equal(voiceOf.reasonWords('check:ci'), 'Failed the CI check');
  assert.equal(voiceOf.reasonWords('inconclusive'), 'Inspection reached no verdict');
  assert.equal(voiceOf.reasonWords('capped'), 'Ran into a cap');
  assert.ok(!voiceOf.reasonWords('weird‮<b>x</b>').includes('‮'), 'a bidi override is cleaned out');
  for (const k of REASON_KINDS) assert.ok(voiceOf.REASON_WORDS[k], `${k} has words`);
  assertVoice([...Object.values(voiceOf.REASON_WORDS), voiceOf.NO_FAILURES, voiceOf.SCORE_READING, voiceOf.SCORE_UNREAD, voiceOf.reasonWords('check:review')], 'treasury-words');
});
