import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/settings-words.js';
import { assertVoice, exportedStrings } from './voice.js';

import { API_DAILY_NOTE, API_NEEDS_KEY, apiControlsOff, HOOK_NOTE, KEYCHAIN_NOTE, qualityNote, settingsWindow, windowSentence } from '../app/src/ui/settings-words.js';
import { governorMarks, governorModel, governorRun, governorSlots, LEAVES, NUMBERS, pairRest, pairTargets, PRIVACY, providerReadouts, SETTINGS_WEIGHT, settingsFigures, settingsStream } from '../app/src/ui/settings-words.js';
import type { GovernorField } from '../app/src/ui/settings-words.js';
import type { SettingsControl } from '../app/src/ui/settings-words.js';
import { WEIGHTS } from '../app/src/ui/os/control.js';
import type { Weight } from '../app/src/ui/os/control.js';
import { localDay } from '../shared/day.js';
import type { Grant, ProviderUsage, Settings } from '../shared/types.js';

test('Settings shows a window as it stands now, the figure the brief shows, not the reading alone', () => {
  // The audit's moment: the reading said 44%, the city has spent since, the brief says 45%.
  assert.deepEqual(settingsWindow(45, { usedPercentage: 44, resetsAt: 0 }), { pct: 45, since: 1 });
  assert.deepEqual(settingsWindow(21, { usedPercentage: 21.2, resetsAt: 0 }), { pct: 21, since: 0 });
  // The treasury could not be read: the reading still holds.
  assert.deepEqual(settingsWindow(null, { usedPercentage: 43.6, resetsAt: 0 }), { pct: 44, since: 0 });
  assert.deepEqual(settingsWindow(undefined, { usedPercentage: 12, resetsAt: 0 }), { pct: 12, since: 0 });
  assert.equal(settingsWindow(null, null), null);
});

test('a window reads as a sentence on the page, not a tile', () => {
  assert.equal(windowSentence({ pct: 45, since: 1 }, 'resets at 11:31'), '45% used, 1 point of it by the city since your last reading; resets at 11:31.');
  assert.equal(windowSentence({ pct: 21, since: 0 }, 'resets Thursday at 13:11'), '21% used; resets Thursday at 13:11.');
  assert.equal(windowSentence({ pct: 50, since: 3 }, ''), '50% used, 3 points of it by the city since your last reading.');
});

test('the hook, the keychain and the daily limit each say in one plain line what they do', () => {
  for (const line of [HOOK_NOTE, KEYCHAIN_NOTE, API_DAILY_NOTE]) {
    assert.ok(line.length > 40 && line.length < 200, line);
    assert.ok(!/\u2014|--/.test(line), 'no em dash or double hyphen');
    assert.match(line, /\.$/);
  }
  assert.match(HOOK_NOTE, /statusline/);
  assert.match(KEYCHAIN_NOTE, /keychain/);
  assert.match(API_DAILY_NOTE, /midnight/);
});

test('the Quality note: nothing to reopen, a choice waiting for a reopen, and the city stepped down by itself', () => {
  const none = { text: 'Read when the city opens.', button: null, line: null };
  // No drop, the stored choice is what the city draws at: read when the city opens, no button.
  assert.deepEqual(qualityNote({ stored: 'high', drawn: 'high', drop: null }), none);
  // No drop, a different choice stored: it waits for a reopen.
  assert.deepEqual(qualityNote({ stored: 'medium', drawn: 'high', drop: null }), { text: 'Takes effect when the city reopens.', button: 'Reopen now', line: null });
  // The city stepped down by itself and the stored High still reads High: say so, and offer the way back.
  assert.deepEqual(qualityNote({ stored: 'high', drawn: 'medium', drop: { fps: 43 } }), {
    text: 'Drawing at medium now: the city stepped down by itself at 43 fps.',
    button: 'Reopen at high',
    line: 'Runs, bids and the Institute keep going while it reopens.',
  });
  // No measured rate (a drop asked for before any frame): the sentence leaves the figure out.
  assert.equal(qualityNote({ stored: 'high', drawn: 'medium', drop: { fps: null } }).text, 'Drawing at medium now: the city stepped down by itself.');
  // After a drop, Medium stored is what the city already draws: no reopen.
  assert.deepEqual(qualityNote({ stored: 'medium', drawn: 'medium', drop: { fps: 43 } }), none);
  // Opened at medium by choice (no drop), then High stored: an ordinary reopen.
  assert.deepEqual(qualityNote({ stored: 'high', drawn: 'medium', drop: null }), { text: 'Takes effect when the city reopens.', button: 'Reopen now', line: null });
});

test('the API switch and daily limit stay off until a key is stored, and say so in one quiet line', () => {
  assert.equal(apiControlsOff(false), true);
  assert.equal(apiControlsOff(null), true, 'a keychain that could not be asked is not a key');
  assert.equal(apiControlsOff(true), false);
  assert.equal(API_NEEDS_KEY, 'These stay off until you store a key above.');
  assert.ok(!/\u2014|--/.test(API_NEEDS_KEY));
});

test('with no key stored the toggle and the dollar field look disabled, and the reason sits right beside them', () => {
  const root = new URL('../app/src/ui/', import.meta.url);
  const ts = readFileSync(new URL('settings.ts', root), 'utf8');
  // Since stage 5 Task 11 the screen's own sheet, settings.css, holds its rules.
  const css = readFileSync(new URL('settings.css', root), 'utf8');
  // The reason follows the dollar field directly, in the open; the limit's own note waits behind Why.
  assert.match(ts, /apiControls\.append\(enableWrap, dailyField, needsKey\)/);
  // The field is read only as well as disabled while no key is stored.
  assert.match(ts, /daily\.readOnly = off/);
  // Greyed out, with a not-allowed cursor over the switch, the field and its label.
  // Every declaration of the rules whose selector list names `sel`.
  const rule = (sel: string): string =>
    [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').some((x) => x.trim() === sel))
      .map((m) => m[2])
      .join('\n');
  // The switch is held by the os layer (aria-disabled, its slot dimmed); its words and the field go to the quiet ink,
  // never below 4.5:1, with a not-allowed cursor, and the field's rule turns dashed.
  for (const sel of ['.apikey-controls.needs-key .apikey-enable-text', '.apikey-controls.needs-key .apikey-daily']) {
    assert.match(rule(sel), /cursor: not-allowed/, sel);
    assert.match(rule(sel), /color: var\(--os-dim\)/, sel);
  }
  assert.match(ts, /enable\.setDisabled\(off\)/);
  assert.match(rule('.apikey-controls.needs-key .apikey-daily'), /dashed/);
});

test('every string settings-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  assertVoice(words, 'settings-words');
});

// ---------------------------------------------------------------- screens redesign stage 5, Task 9


const NOW = Date.parse('2026-12-01T14:00:00');
const caps = (o: Partial<Settings> = {}): Settings =>
  ({
    quality: 'high',
    dayCapPct: 60,
    nightCapPct: 20,
    hardStopPct: 85,
    todayCapPct: null,
    claudeConcurrency: 2,
    localConcurrency: 1,
    bidWindowSec: 120,
    keepAwake: false,
    anthropicApi: { enabled: false, dailyUsd: 5 },
    ...o,
  }) as Settings;

test('the governor: day, night and the hard stop as marks, the reading as its run, over only at the hard stop', () => {
  const g = governorModel(caps(), { fiveHour: 72, sevenDay: 30 }, NOW);
  assert.deepEqual(
    g.marks.map((m) => [m.key, m.at]),
    [
      ['dayCapPct', 60],
      ['nightCapPct', 20],
      ['hardStopPct', 85],
    ],
  );
  assert.equal(g.now, 72);
  assert.equal(g.over, false);
  assert.deepEqual(
    g.marks.map((m) => m.label),
    ['By day', 'By night', 'Hard stop'],
  );
  const hot = governorModel(caps(), { fiveHour: 90, sevenDay: 30 }, NOW);
  assert.equal(hot.now, 90);
  assert.equal(hot.over, true);
  // The hard stop holds on either window: a week past it is over too.
  assert.equal(governorModel(caps(), { fiveHour: 10, sevenDay: 88 }, NOW).over, true);
});

test("today's limit is a mark only while its day is today", () => {
  const today = governorModel(caps({ todayCapPct: { day: localDay(NOW), pct: 70 } }), { fiveHour: 40, sevenDay: 10 }, NOW);
  assert.deepEqual(today.marks.at(-1), { key: 'todayCapPct', at: 70, label: "Today's limit" });
  const yesterday = governorModel(caps({ todayCapPct: { day: localDay(NOW - 86_400_000), pct: 70 } }), { fiveHour: 40, sevenDay: 10 }, NOW);
  assert.ok(!yesterday.marks.some((m) => m.key === 'todayCapPct'), 'yesterday’s limit is not a mark');
  assert.equal(yesterday.marks.length, 3);
});

test('with no reading the governor has no run, and the marks still stand', () => {
  for (const r of [null, { fiveHour: null, sevenDay: null }]) {
    const g = governorModel(caps(), r, NOW);
    assert.equal(g.now, null);
    assert.equal(g.over, false);
    assert.equal(g.marks.length, 3);
  }
  // A cap the engine never wrote is no mark, never NaN.
  const odd = governorModel(caps({ nightCapPct: Number.NaN }), null, NOW);
  assert.deepEqual(
    odd.marks.map((m) => m.key),
    ['dayCapPct', 'hardStopPct'],
  );
});

const grant = (state: Grant['state']): Grant => ({ kind: 'merge:low', repo: 'hoshi/kumo', state, at: '2026-11-30T10:00:00Z', by: 'him', rate: null, reason: null, acted: 0, quietUntil: null }) as unknown as Grant;

test('the head figures: running or stopped, by day, the hard stop, and the grants standing', () => {
  const running = settingsFigures(caps(), false, [grant('granted'), grant('revoked'), grant('asked')]);
  assert.deepEqual(running, [
    { value: 'running', label: 'the city', tone: 'ok' },
    { value: '60%', label: 'by day' },
    { value: '85%', label: 'hard stop' },
    { value: '1', label: 'grant standing' },
  ]);
  const stopped = settingsFigures(caps(), true, []);
  // Stopped is a fail readout, as the kill switch's own row shows it (preflight F9: not hot).
  assert.deepEqual(stopped[0], { value: 'stopped', label: 'the city', tone: 'fail' });
  assert.deepEqual(stopped[3], { value: '0', label: 'grants standing' });
  for (const f of [...running, ...stopped]) assert.ok(f.value !== '' && !/NaN|null|undefined/.test(f.value), f.value);
  assert.equal(settingsFigures(caps({ dayCapPct: Number.NaN }), false, [])[1].value, 'unset');
});

const provider = (o: Partial<ProviderUsage>): ProviderUsage => ({ provider: 'claude', status: 'ready', windows: [], tokens: null, spendUsd: null, detail: '', ...o });

test("each provider's readouts: its state, its windows, its tokens or dollars, its models", () => {
  assert.deepEqual(
    providerReadouts(
      provider({
        provider: 'openai',
        windows: [
          { label: '5 hours', usedPct: 41.6, resetsAt: null },
          { label: 'week', usedPct: null, resetsAt: null },
        ],
        tokens: { today: 12345, week: 99000 },
      }),
    ),
    [
      { v: 'ready', tone: 'ok' },
      { v: '42%', k: 'five hours' },
      { v: 'unread', k: 'week', tone: 'quiet' },
      { v: '12,345', k: 'tokens today' },
      { v: '99,000', k: 'this week' },
    ],
  );
  assert.deepEqual(providerReadouts(provider({ provider: 'anthropic-api', spendUsd: { today: 1.5, week: 4 } })), [
    { v: 'ready', tone: 'ok' },
    { v: '$1.50', k: 'today' },
    { v: '$4.00', k: 'this week' },
  ]);
  assert.deepEqual(providerReadouts(provider({ provider: 'ollama', models: ['a', 'b'] })), [
    { v: 'ready', tone: 'ok' },
    { v: '2', k: 'models' },
  ]);
  assert.deepEqual(providerReadouts(provider({ status: 'off' })), [{ v: 'off', tone: 'quiet' }]);
  assert.deepEqual(providerReadouts(provider({ status: 'not-found' })), [{ v: 'not found', tone: 'quiet' }]);
  assert.deepEqual(providerReadouts(provider({ status: 'unknown' })), [{ v: 'not read', tone: 'warn' }]);
  for (const r of providerReadouts(provider({ windows: [{ label: 'x', usedPct: Number.NaN, resetsAt: null }], spendUsd: { today: Number.NaN, week: 0 } }))) {
    assert.ok(!/NaN|null|undefined/.test(r.v) && r.v !== '', r.v);
  }
});

test('his privacy promises move here word for word', () => {
  assert.equal(
    LEAVES,
    "gh calls, your own claude CLI's calls to Anthropic made on your login exactly as when you use it yourself, package downloads from the registries a job needs, and, only if you turn it on, Anthropic API calls on your key. Ollama stays on this Mac.",
  );
  assert.deepEqual(
    PRIVACY.map(([label]) => label),
    ['Leaves this Mac', 'Stays here', 'Never read', 'Never shown', 'Audits', 'Training', 'Never sent'],
  );
  assert.equal(PRIVACY[0][1], LEAVES);
  assert.equal(PRIVACY[6][1], 'No analytics, no telemetry, no account.');
});

test("each number's label is short, and its full sentence waits behind Why", () => {
  assert.deepEqual(
    NUMBERS.map((n) => n.key),
    ['dayCapPct', 'nightCapPct', 'hardStopPct', 'claudeConcurrency', 'localConcurrency', 'bidWindowSec'],
  );
  for (const n of NUMBERS) {
    assert.ok(n.of.length <= 16 && !/[:,]/.test(n.of), `a short label: "${n.of}"`);
    // The full line is the one the old screen showed beside the field; By day's was already short.
    assert.ok(n.why.length >= n.of.length && n.why.length > 0, `the full line: "${n.why}"`);
  }
  assert.equal(NUMBERS.find((n) => n.key === 'hardStopPct')?.why, 'of either window, whoever spent it: no Claude work starts past it');
});

test("the words its functions make keep his voice too", () => {
  const made = [
    ...governorModel(caps({ todayCapPct: { day: localDay(NOW), pct: 70 } }), { fiveHour: 50, sevenDay: 10 }, NOW).marks.map((m) => m.label),
    ...settingsFigures(caps(), true, [grant('granted')]).flatMap((f) => [f.value, f.label]),
    ...(['claude', 'anthropic-api', 'ollama', 'openai', 'gemini', 'mlx'] as const).flatMap((p) =>
      providerReadouts(provider({ provider: p, windows: [{ label: '5 hours', usedPct: 3, resetsAt: null }], tokens: { today: 1, week: 2 }, spendUsd: { today: 1, week: 2 }, models: ['m'] })).flatMap((r) => [r.v, r.k ?? '']),
    ),
  ];
  assertVoice(made, 'settings-words functions');
});

// Task 10: the weight table, as data. Each control's weight, row by row from
// the plan's table; Task 11 reads every data-weight from SETTINGS_WEIGHT.
const TABLE: Record<SettingsControl, Weight> = {
  apiEnabled: 'grant',
  apiDaily: 'spend',
  keyStore: 'decide',
  keyRemove: 'decide',
  hook: 'decide',
  keepAwake: 'decide',
  dayCapPct: 'spend',
  nightCapPct: 'spend',
  hardStopPct: 'spend',
  claudeConcurrency: 'spend',
  localConcurrency: 'spend',
  bidWindowSec: 'decide',
  auditOnConnect: 'spend',
  auditModel: 'decide',
  auditMaxCredits: 'spend',
  schoolEnabled: 'spend',
  schoolOther: 'decide',
  schoolCredits: 'spend',
  trainNow: 'spend',
  stopTraining: 'decide',
  downloadBase: 'decide',
  grant: 'grant',
  regrant: 'grant',
  decline: 'decide',
  revoke: 'decide',
  quality: 'decide',
  kill: 'decide',
  pricingHints: 'decide',
};

test("Settings' weights are the table's, row by row, and every control has one", () => {
  assert.deepEqual(Object.keys(SETTINGS_WEIGHT).sort(), Object.keys(TABLE).sort());
  assert.equal(Object.keys(SETTINGS_WEIGHT).length, 28);
  for (const [control, weight] of Object.entries(TABLE)) assert.equal(SETTINGS_WEIGHT[control as SettingsControl], weight, control);
  for (const weight of Object.values(SETTINGS_WEIGHT)) assert.ok((WEIGHTS as readonly string[]).includes(weight), weight);
  assert.ok(Object.isFrozen(SETTINGS_WEIGHT), 'the table is not changed at run time');
});

test('grant only where authority is given: the API switch, Grant and Grant it again', () => {
  const grants = Object.entries(SETTINGS_WEIGHT).filter(([, w]) => w === 'grant').map(([c]) => c).sort();
  assert.deepEqual(grants, ['apiEnabled', 'grant', 'regrant']);
  // The caps, the hard stop, Audit on connect and School on spend inside his caps (F20); the kill switch decides (A22).
  for (const c of ['dayCapPct', 'nightCapPct', 'hardStopPct', 'auditOnConnect', 'schoolEnabled'] as const) assert.equal(SETTINGS_WEIGHT[c], 'spend', c);
  assert.equal(SETTINGS_WEIGHT.kill, 'decide');
});

// ---------------------------------------------------------------- Task 11: the governor drawn, the pairs pinned, the stream

test("the governor's marks: By day and By night stand as caps, the hard stop as the stop, today's limit as his own", () => {
  const g = governorModel(caps({ todayCapPct: { day: localDay(NOW), pct: 70 } }), { fiveHour: 40, sevenDay: 10 }, NOW);
  assert.deepEqual(governorMarks(g), [
    { key: 'dayCapPct', at: 60, kind: 'cap', label: 'By day 60%' },
    { key: 'nightCapPct', at: 20, kind: 'cap', label: 'By night 20%' },
    { key: 'hardStopPct', at: 85, kind: 'stop', label: 'Hard stop 85%' },
    { key: 'todayCapPct', at: 70, kind: 'limit', label: "Today's limit 70%" },
  ]);
  // The run stands at the hard stop at most: it cannot pass the bracket, though the figure says how far over it is.
  assert.equal(governorRun({ now: 92, marks: g.marks, over: true }), 85);
  assert.equal(governorRun({ now: 40, marks: g.marks, over: false }), 40);
  assert.equal(governorRun({ now: null, marks: g.marks, over: false }), 0);
});

test('each field stands under its mark, two close marks on two lanes, the ends held inside the scale', () => {
  const at = (marks: Array<{ key: GovernorField; at: number }>) => governorSlots(marks).map((s) => [s.key, s.lane, s.anchor]);
  // Far apart: one lane, each centred under its mark.
  assert.deepEqual(at([{ key: 'dayCapPct', at: 60 }, { key: 'nightCapPct', at: 20 }, { key: 'hardStopPct', at: 85 }]), [
    ['dayCapPct', 0, 'mid'],
    ['nightCapPct', 0, 'mid'],
    ['hardStopPct', 0, 'mid'],
  ]);
  // Day and night five points apart: the later one drops to the second lane, so neither field covers the other.
  assert.deepEqual(at([{ key: 'dayCapPct', at: 50 }, { key: 'nightCapPct', at: 45 }, { key: 'hardStopPct', at: 85 }]), [
    ['dayCapPct', 1, 'mid'],
    ['nightCapPct', 0, 'mid'],
    ['hardStopPct', 0, 'mid'],
  ]);
  // At the scale's ends a field reads inward from its mark.
  assert.deepEqual(at([{ key: 'nightCapPct', at: 0 }, { key: 'hardStopPct', at: 95 }]), [
    ['nightCapPct', 0, 'start'],
    ['hardStopPct', 0, 'end'],
  ]);
  // All three on one point: three lanes would be one too many, so the third shares the emptier lane.
  const piled = governorSlots([{ key: 'dayCapPct', at: 50 }, { key: 'nightCapPct', at: 50 }, { key: 'hardStopPct', at: 50 }]);
  assert.deepEqual(piled.map((s) => s.lane).sort(), [0, 0, 1]);
  for (const s of governorSlots([{ key: 'dayCapPct', at: Number.NaN }])) assert.ok(Number.isFinite(s.at));
});

const pair = (kind: string, repo: string, state: Grant['state']): Grant => ({ ...grant(state), kind, repo }) as unknown as Grant;

test('a pin per pair on its district: the standing grant in red, every other pair quiet', () => {
  const pairs = [pair('merge:low', 'hoshi/kumo', 'suspended'), pair('propose:readme-gap', 'tidewater/harbor-ledger', 'granted'), pair('merge:ui', 'lantern/assay-kit', 'asked')];
  const t = pairTargets(pairs);
  assert.deepEqual(
    t.map((x) => [x.id, x.n, x.at, x.name, x.tone]),
    [
      ['pair:merge:low hoshi/kumo', 1, 'repo:hoshi/kumo', 'kumo', 'quiet'],
      ['pair:propose:readme-gap tidewater/harbor-ledger', 2, 'repo:tidewater/harbor-ledger', 'harbor-ledger', 'grant'],
      ['pair:merge:ui lantern/assay-kit', 3, 'repo:lantern/assay-kit', 'assay-kit', 'quiet'],
    ],
  );
  assert.deepEqual(
    t.map((x) => x.figure),
    ['suspended', 'granted', 'asked'],
  );
  // The lock rests on the standing grant; with none, on nothing.
  assert.equal(pairRest(t), 'pair:propose:readme-gap tidewater/harbor-ledger');
  assert.equal(pairRest(pairTargets([pairs[0]])), null);
  // A hostile repo name reaches the pin as plain text, cut, never as markup.
  const odd = pairTargets([pair('merge:low', `x/${'‮<b>'.repeat(40)}`, 'asked')])[0];
  assert.ok(odd.name.length <= 40 && !/‮/.test(odd.name), odd.name);
  assert.deepEqual(pairTargets([]), []);
});

test("the stream says the providers' states and the head's figures, as words", () => {
  const words = settingsStream(
    [provider({ provider: 'claude', status: 'ready' }), provider({ provider: 'anthropic-api', status: 'off' }), provider({ provider: 'gemini', status: 'not-found' })],
    settingsFigures(caps(), true, [grant('granted')]),
  );
  assert.deepEqual(words, ['Claude ready', 'Anthropic API off', 'Gemini not found', 'the city stopped', 'by day 60%', 'hard stop 85%', '1 grant standing']);
  assert.deepEqual(settingsStream(null, []), ['providers not read']);
  assertVoice(words, 'settingsStream');
});
