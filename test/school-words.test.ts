/**
 * The school screen's words (Phase 4 Task 30), kept pure so the tests can
 * read them: a score with its interval and n, a net's line by its standing,
 * the gate, a kind's agreement (and the skewed kind's sentence), the kinds'
 * labels, the LoRA's count, an arena's sealed uses, a voyage's line, a
 * grant's line, a train's line and the base model's download.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as voiceOf from '../app/src/ui/school-words.js';
import { assertVoice, exportedStrings } from './voice.js';

import type { Agreement, GateState, Graduate, Grant, Interval, NetCard, Prediction, TrainState, VoyageView } from '../shared/types.js';
import type { SchoolView } from '../app/src/api.js';
import {
  agreementLine,
  kindScore,
  arenaWords,
  baseButton,
  bredLine,
  dailyCreditsText,
  diffText,
  downloadLine,
  gateLine,
  graduatedLine,
  grantLine,
  intervalText,
  kindLabel,
  loraLine,
  loraMix,
  sourcesLine,
  loraSetAside,
  lowPowerNote,
  masterGuessLine,
  NET_BIAS,
  netsOnJob,
  netLine,
  netRowLine,
  sealedLine,
  trainedLine,
  trainLine,
  trainNowHeld,
  trainerLine,
  untilLine,
  voyageLine,
} from '../app/src/ui/school-words.js';

const I = (value: number, lo: number, hi: number, n: number): Interval => ({ value, lo, hi, n });
const NOW = new Date(2026, 10, 10, 15, 0, 0).getTime();

const noDashes = (s: string): void => assert.ok(!/[—–]|-{2}/.test(s), `no dashes as punctuation: ${s}`);

test('a score reads with its interval and n, by its metric', () => {
  assert.equal(intervalText(I(0.14, 0.1, 0.19, 64), 'brier'), 'Brier 0.14, 95% interval 0.10 to 0.19, on 64 held-out rows');
  assert.equal(intervalText(I(0.31, 0.24, 0.38, 1), 'mae'), 'Error 0.31, 95% interval 0.24 to 0.38, on 1 held-out row');
  assert.equal(intervalText(I(0.92, 0.84, 0.98, 50), 'agreement'), 'Agreement 0.92, 95% interval 0.84 to 0.98, on 50 decisions');
  assert.equal(intervalText(I(0.61, 0.52, 0.7, 15), 'sealed'), 'Score 0.61, 95% interval 0.52 to 0.70, on 15 sealed tasks');
  assert.equal(diffText({ diff: 0.14, lo: 0.06, hi: 0.22 }), '+0.14, 95% interval +0.06 to +0.22');
  assert.equal(diffText({ diff: -0.08, lo: -0.13, hi: -0.02 }), '−0.08, 95% interval −0.13 to −0.02');
});

const card = (over: Partial<NetCard>): NetCard => ({ net: 'durability', status: 'thin', reason: '18 of 40 labels', cause: 'No city merge has had 30 days yet', current: null, history: [], labels: 18, needs: 40, selfSelected: false, ...over });
const version = (over: Partial<NonNullable<NetCard['current']>> = {}): NonNullable<NetCard['current']> => ({
  net: 'appraiser-pass',
  version: 6,
  at: '2026-11-09T02:10:00.000Z',
  rows: { train: 256, heldOut: 64, distilled: 0 },
  metric: 'brier',
  score: I(0.14, 0.1, 0.19, 64),
  baseline: I(0.22, 0.17, 0.27, 64),
  vsBaseline: { diff: -0.08, lo: -0.13, hi: -0.02 },
  agreement: null,
  trusted: true,
  current: true,
  seconds: 41,
  ...over,
});

test('a net says where it stands and why, in one line', () => {
  assert.equal(netLine(card({})), '18 of 40 labels. No city merge has had 30 days yet.');
  assert.equal(netLine(card({ status: 'untrained', reason: 'Enough labels; not trained yet', cause: null, labels: 44 })), 'Enough labels; not trained yet.');
  assert.equal(netLine(card({ status: 'untrained', reason: "v3's weights are missing", cause: null, labels: 44 })), "v3's weights are missing.");
  assert.equal(netLine(card({ net: 'router', status: 'trained', reason: 'v3 does not beat its baseline on held-out rows', cause: null, labels: 77, current: version({ net: 'router', version: 3, trusted: false, score: I(0.21, 0.16, 0.26, 64), vsBaseline: { diff: -0.01, lo: -0.05, hi: 0.03 } }) })), 'v3 does not beat its baseline on held-out rows.');
  assert.equal(netLine(card({ net: 'appraiser-pass', status: 'trusted', reason: null, cause: null, labels: 77, current: version() })), 'Trusted at v6: Brier 0.14, 95% interval 0.10 to 0.19, on 64 held-out rows, against a baseline of 0.22.');
  // A thin card with its counts but no cause from the engine still says its counts.
  assert.equal(netLine(card({ reason: null, cause: null, labels: 3 })), '3 of 40 labels.');
  // A cause that carries the counts itself is said once.
  assert.equal(netLine(card({ cause: '18 of 40 city merges have had 30 days or a revert' })), '18 of 40 city merges have had 30 days or a revert.');
  assert.equal(netLine(card({ net: 'taste', reason: '0 of 40 labels', cause: '0 of 40 labels: 1 UI change inspected', labels: 0 })), '0 of 40 labels: 1 UI change inspected.');
  assert.equal(netLine(card({ net: 'taste', reason: '0 of 40 labels', cause: 'No UI change has been inspected yet', labels: 0 })), '0 of 40 labels. No UI change has been inspected yet.');
  assert.equal(netRowLine(card({ net: 'appraiser-pass', status: 'trusted', reason: null, cause: null, labels: 77, history: [1, 2, 3, 4, 5, 6].map((v) => ({ version: v, at: '2026-11-09T02:10:00.000Z', score: I(0.2, 0.1, 0.3, 10), trusted: v > 2 })), current: version() })), `Trusted at v6, ${new Date('2026-11-09T02:10:00.000Z').getDate()} Nov; 6 versions so far.`);
  assert.equal(netRowLine(card({})), '18 of 40 labels. No city merge has had 30 days yet.');
});

const gate = (over: Partial<GateState>): GateState => ({ kind: 'heavy', ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 22, inWindow: true, trainNowUntil: null, freeGB: 180, thermal: 'nominal', ...over });

test('the gate says whether training may run, and what it read', () => {
  assert.equal(gateLine(gate({ ok: false, reason: 'on battery', power: 'battery' })), 'Training waits: on battery.');
  assert.equal(gateLine(gate({ powerMode: 1 }), { from: '01:00', to: '06:00' }), 'Training may run: on power in Low Power mode, idle 22 minutes, inside 01:00 to 06:00.');
  assert.equal(gateLine(gate({ idleMin: 1, inWindow: false, trainNowUntil: new Date(2026, 10, 10, 17, 30).toISOString() }), { from: '01:00', to: '06:00' }), 'Training may run: on power, idle 1 minute, on Train now until 17:30.');
  assert.equal(gateLine(gate({ idleMin: null, inWindow: true })), 'Training may run: on power, inside the window.');
  assert.equal(gateLine(gate({ ok: false, reason: 'the Mac has been idle 4 of 20 minutes', idleMin: 4 })), 'Training waits: the Mac has been idle 4 of 20 minutes.');
});

const agreement = (over: Partial<Agreement>): Agreement => ({ kind: 'propose:readme-gap', repo: null, rows: 50, agreed: 48, rate: I(0.96, 0.89, 0.99, 50), eligible: true, repoOk: null, skewed: false, ...over });

test("a kind's agreement carries its count and interval, and a skewed kind says why it may never be offered", () => {
  assert.equal(agreementLine(agreement({})), 'Agreed with you on 48 of the last 50 decisions: 0.96, 95% interval 0.89 to 0.99. Enough for autonomy.');
  assert.equal(agreementLine(agreement({ kind: 'merge:low', agreed: 44, rate: I(0.88, 0.76, 0.95, 50), eligible: false })), 'Agreed with you on 44 of the last 50 decisions: 0.88, 95% interval 0.76 to 0.95. Autonomy needs 50 at 95%.');
  assert.equal(agreementLine(agreement({ kind: 'merge:high', rows: 0, agreed: 0, rate: null, eligible: false })), 'No decision of this kind has had a prediction yet.');
  assert.equal(agreementLine(agreement({ kind: 'merge:ui', rows: 7, agreed: 7, rate: null, eligible: false })), 'Agreed with you on 7 of 7 decisions. Autonomy needs 50 at 95%.');
  assert.equal(agreementLine(agreement({ kind: 'propose:harness', skewed: true })), 'You approve nearly all of these, so the master cannot show it knows better than that; this kind may never be offered.');
});

test('the kinds have plain labels', () => {
  assert.equal(kindLabel('propose:harness'), 'Harness proposals');
  assert.equal(kindLabel('propose:readme-gap'), 'README gap proposals');
  assert.equal(kindLabel('merge:low'), 'Low-tier merges');
  assert.equal(kindLabel('merge:normal'), 'Normal-tier merges');
  assert.equal(kindLabel('merge:high'), 'High-tier merges');
  assert.equal(kindLabel('merge:ui'), 'UI merges');
});

test('the LoRA line says what was set aside and why, with real counts', () => {
  const base = { examples: 25, needs: 100, verified: 97, readAt: '2026-11-17T12:00:00.000Z', stale: false };
  assert.equal(loraSetAside({ ...base, skipped: { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 22, 'no-edit': 50 } }), '97 verified changes, 72 set aside: 50 change no code, 22 repeat another');
  assert.equal(loraSetAside({ ...base, examples: 97, skipped: { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0 } }), null);
  assert.equal(loraSetAside({ ...base, examples: 97, stale: true, skipped: { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0 } }), null);
  const stale = loraSetAside({ ...base, stale: true, skipped: { sealed: 1, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 71 } });
  assert.match(stale ?? '', /^97 verified changes, 72 set aside: 71 change no code, 1 held back for testing\. Counted 17 Nov, before the latest read\.$/);
  assert.equal(loraSetAside({ ...base, examples: 0, verified: null, readAt: null, skipped: { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0 } }), null);
  for (const t of [stale]) assert.ok(!/—|--/.test(t ?? ''));
});

test('the LoRA says what its examples are: source fixes and test writing, the big changes split, the copies dropped (Dec 5)', () => {
  assert.equal(loraMix({ source: 368, tests: 134, splitChanges: 78, parts: 165, duplicates: 4 }), '368 source fixes and 134 test writing; 78 big changes split into 165 parts; 4 copies dropped');
  assert.equal(loraMix({ source: 1, tests: 0, splitChanges: 1, parts: 2, duplicates: 1 }), '1 source fix and 0 test writing; 1 big change split into 2 parts; 1 copy dropped');
  assert.equal(loraMix({ source: 20, tests: 3, splitChanges: 0, parts: 0, duplicates: 0 }), '20 source fixes and 3 test writing');
  // Dec 8: the exploring examples, a first step to find the file, are said apart; none says nothing
  assert.equal(loraMix({ source: 20, tests: 3, explore: 12, splitChanges: 0, parts: 0, duplicates: 0 }), '20 source fixes and 3 test writing; 12 first steps to find the file');
  assert.equal(loraMix({ source: 20, tests: 3, explore: 1, splitChanges: 2, parts: 5, duplicates: 0 }), '20 source fixes and 3 test writing; 1 first step to find the file; 2 big changes split into 5 parts');
  assert.equal(loraMix({ source: 20, tests: 3, explore: 0, splitChanges: 0, parts: 0, duplicates: 0 }), '20 source fixes and 3 test writing');
  // Dec 10: the lessons, a race's own planted task asked as a race asks it, are said apart too
  assert.equal(loraMix({ source: 20, tests: 3, explore: 12, lesson: 40, splitChanges: 0, parts: 0, duplicates: 0 }), '20 source fixes and 3 test writing; 12 first steps to find the file; 40 lessons on a planted bug');
  assert.equal(loraMix({ source: 20, tests: 3, lesson: 1, splitChanges: 0, parts: 0, duplicates: 0 }), '20 source fixes and 3 test writing; 1 lesson on a planted bug');
  assert.equal(loraMix({ source: 20, tests: 3, lesson: 0, splitChanges: 0, parts: 0, duplicates: 0 }), '20 source fixes and 3 test writing');
  assert.equal(loraMix(null), null, 'a build before the count says nothing');
  assert.equal(loraMix(undefined), null);
  assert.equal(loraMix({ source: 0, tests: 0, splitChanges: 0, parts: 0, duplicates: 0 }), null);
  // One change may give several examples: what is set aside is the changes that gave none.
  assert.equal(loraSetAside({ examples: 120, verified: 100, readAt: '2026-11-17T12:00:00.000Z', stale: false, skipped: { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 30 } }), '100 verified changes, 30 set aside: 30 change no code');
});

test('the LoRA counts its verified changes against what it needs', () => {
  assert.equal(loraLine({ examples: 11, needs: 100 }), '11 of 100 verified changes');
  assert.equal(loraLine({ examples: 0, needs: 100, readAt: null }), 'Not counted yet, 100 usable changes needed');
  assert.equal(loraLine({ examples: 0, needs: 100 }), '0 of 100 verified changes');
  assert.equal(loraLine({ examples: 131, needs: 100 }), '131 verified changes, enough to train (100 needed)');
});

test("an arena's sealed set counts its uses", () => {
  assert.equal(sealedLine({ sealedUses: 3 }), 'sealed set used 3 of 10 times');
  assert.equal(sealedLine({ sealedUses: 0 }), 'sealed set not yet used, 10 uses allowed');
});

const voyage = (over: Partial<VoyageView>): VoyageView => ({
  id: 'v-2026-11-08-abc123',
  arena: 'arena-harbor-ledger-1',
  status: 'sailing',
  generation: 2,
  of: 4,
  runs: { done: 137, of: 480 },
  commissionedBy: null,
  scores: [{ genome: 'g', name: 'Harbor 2.1', generation: 2, mean: 0.5, lo: 0.4, hi: 0.6, parents: [] }],
  promoted: [],
  sealed: null,
  credits: 12,
  startedAt: '2026-11-08T01:00:00.000Z',
  endedAt: null,
  repo: 'tidewater/harbor-ledger',
  ...over,
});

test('a voyage says how far it has sailed, or why it waits, in one line', () => {
  assert.equal(voyageLine(voyage({})), 'Sailing: generation 2 of 4, 137 of 480 runs. A voyage spans several nights.');
  assert.equal(voyageLine(voyage({ status: 'paused', generation: 0, scores: [], runs: { done: 0, of: 480 }, queued: true, commissionedBy: 'quickset', reason: "Commissioned by Quickset; it sails first on the Institute's next night" })), "Queued. Commissioned by Quickset; it sails first on the Institute's next night.");
  assert.equal(voyageLine(voyage({ status: 'paused', runs: { done: 60, of: 480 }, reason: 'outside the training window' })), 'Paused at generation 2 of 4, 60 of 480 runs: outside the training window.');
  assert.equal(voyageLine(voyage({ status: 'done', generation: 4, runs: { done: 480, of: 480 }, endedAt: '2026-11-09T04:00:00.000Z', claim: true, champion: { genome: 'g', name: 'Harbor 4.3', model: 'ollama:qwen', generation: 4, parents: [] } })), 'Done after 4 generations and 480 runs. Harbor 4.3 beat every seeded local agent on the sealed tasks.');
  assert.equal(voyageLine(voyage({ status: 'done', generation: 4, runs: { done: 480, of: 480 }, claim: false, champion: { genome: 'g', name: 'Harbor 4.3', model: 'ollama:qwen', generation: 4, parents: [] }, reason: 'The sealed split was spent' })), 'Done after 4 generations and 480 runs. Harbor 4.3 makes no claim: the sealed split was spent.');
  assert.equal(voyageLine(voyage({ status: 'failed', reason: 'The arena is missing' })), 'Failed at generation 2 of 4, 137 of 480 runs: the arena is missing.');
  assert.equal(voyageLine(voyage({ status: 'capped', reason: null })), 'Stopped at the cap at generation 2 of 4, 137 of 480 runs.');
});

const grant = (over: Partial<Grant>): Grant => ({ kind: 'merge:low', repo: 'hoshi/kumo', state: 'granted', at: new Date(2026, 10, 4, 9, 12).toISOString(), by: 'him', rate: I(0.96, 0.89, 0.99, 50), reason: null, acted: 2, quietUntil: null, ...over });

test("a grant's line says its state in the engine's own words", () => {
  assert.equal(grantLine(grant({}), NOW), 'Granted by you on 4 Nov; the city has acted on it 2 times.');
  assert.equal(grantLine(grant({ acted: 0 }), NOW), 'Granted by you on 4 Nov; the city has not acted on it yet.');
  assert.equal(grantLine(grant({ state: 'suspended', by: 'school', reason: 'The master agreed with you on 44 of the last 50 merge:low decisions; autonomy needs 50 at 95%.', acted: 2 }), NOW), 'Suspended by the Institute: the master agreed with you on 44 of the last 50 merge:low decisions; autonomy needs 50 at 95%. The city acted on it 2 times before.');
  assert.equal(grantLine(grant({ state: 'asked', at: new Date(2026, 10, 10, 1, 0).toISOString(), acted: 0 }), NOW), 'Asked 14 hours ago; waiting on you.');
  assert.equal(grantLine(grant({ state: 'revoked', by: 'him', at: new Date(2026, 10, 10, 8, 0).toISOString(), quietUntil: new Date(2026, 11, 10, 8, 0).toISOString(), acted: 1 }), NOW), 'Taken back by you on 10 Nov, after the city acted on it once; not asked again until 10 Dec.');
  assert.equal(grantLine(grant({ state: 'revoked', by: 'revert', at: new Date(2026, 10, 9, 8, 0).toISOString(), reason: 'You reverted a merge the city made', acted: 1 }), NOW), 'Revoked by your revert on 9 Nov: you reverted a merge the city made.');
  assert.equal(grantLine(grant({ state: 'declined', at: new Date(2026, 10, 9, 8, 0).toISOString(), quietUntil: new Date(2026, 11, 9, 8, 0).toISOString(), acted: 0 }), NOW), 'Declined by you on 9 Nov; not asked again until 9 Dec.');
});

const train = (over: Partial<TrainState>): TrainState => ({ id: 'train-1', kind: 'lora', status: 'paused', reason: 'on battery', startedAt: '2026-11-10T01:00:00.000Z', endedAt: '2026-11-10T01:40:00.000Z', seconds: 2400, steps: { done: 350, of: 600, lost: 50, optimizerReset: true }, credits: 3.2, ...over });

test('a train names its kind, how it stands and what a pause lost', () => {
  assert.equal(trainLine(train({})), 'A LoRA, paused: on battery. 350 of 600 steps, 50 lost to the pause, the optimizer reset.');
  assert.equal(trainLine(train({ kind: 'nets', status: 'done', reason: null, steps: null })), 'The nets, done.');
  assert.equal(trainLine(train({ kind: 'voyage', status: 'running', reason: null, steps: null, endedAt: null })), 'A voyage, running.');
  assert.equal(trainLine(train({ kind: 'arena', status: 'failed', reason: 'The suite did not pass on the clean tree', steps: null })), 'An arena build, failed: the suite did not pass on the clean tree.');
  assert.equal(trainLine(train({ kind: 'eval', status: 'waiting', reason: 'outside the training window', steps: null })), 'A sealed race, waiting: outside the training window.');
  assert.equal(trainLine(train({ steps: { done: 600, of: 600, lost: 0, optimizerReset: false }, status: 'done', reason: null })), 'A LoRA, done. 600 of 600 steps.');
});

test('the base model and the trainer say where they stand', () => {
  assert.equal(downloadLine({ baseReady: false, download: null }, 'Qwen2.5-Coder-7B'), 'The base model, Qwen2.5-Coder-7B, is not downloaded.');
  assert.equal(downloadLine({ baseReady: true, download: null }, 'Qwen2.5-Coder-7B'), 'The base model, Qwen2.5-Coder-7B, is downloaded.');
  assert.equal(downloadLine({ baseReady: false, download: { running: true, status: null, reason: null } }, 'Qwen2.5-Coder-7B'), 'Downloading the base model, Qwen2.5-Coder-7B.');
  assert.equal(downloadLine({ baseReady: false, download: { running: false, status: 'failed', reason: 'The base model did not download: no network' } }, 'Qwen2.5-Coder-7B'), 'The base model, Qwen2.5-Coder-7B, is not downloaded. The last download failed: the base model did not download: no network.');
  assert.equal(trainerLine({ ready: false, reason: 'The trainer is not set up on this Mac', arch: null, mlx: null, mlxLm: null, pinned: false }), 'The trainer is not set up on this Mac.');
  assert.equal(trainerLine({ ready: true, reason: null, arch: 'arm64', mlx: '0.30.0', mlxLm: '0.28.0', pinned: true }), 'The trainer is ready: arm64, mlx 0.30.0, mlx-lm 0.28.0, the pinned versions.');
  assert.equal(trainerLine({ ready: true, reason: null, arch: 'arm64', mlx: '0.31.0', mlxLm: '0.28.0', pinned: false }), 'The trainer is ready: arm64, mlx 0.31.0, mlx-lm 0.28.0, not the pinned versions.');
});

test('no line carries a dash as punctuation', () => {
  for (const s of [
    netLine(card({})),
    gateLine(gate({ powerMode: 1 }), { from: '01:00', to: '06:00' }),
    agreementLine(agreement({ skewed: true })),
    voyageLine(voyage({})),
    grantLine(grant({}), NOW),
    trainLine(train({})),
    downloadLine({ baseReady: false, download: null }, 'Qwen2.5-Coder-7B'),
  ])
    noDashes(s);
});

// ---------------------------------------------------------------- the job page (Task 31)

const guess = (over: Partial<Prediction>): Prediction => ({ id: 1, key: 'propose:readme-gap:j', kind: 'propose:readme-gap', repo: 'tidewater/harbor-ledger', jobId: 'j', p: 0.88, version: 5, reason: null, at: new Date(2026, 10, 12, 18, 30).toISOString(), ...over });

test("a job page says the master's guess with its version and when, or why it made none", () => {
  assert.equal(masterGuessLine(guess({})), 'The master guessed you would accept it: 0.88, from v5, written down 12 November at 18:30.');
  assert.equal(masterGuessLine(guess({ kind: 'merge:low', p: 0.22 })), 'The master guessed you would not merge it: 0.22 that you would, from v5, written down 12 November at 18:30.');
  assert.equal(masterGuessLine(guess({ p: null, version: null, reason: 'the Institute is off' })), 'The master made no guess: the Institute is off.');
  assert.equal(masterGuessLine(guess({ p: null, version: null, reason: 'The master v3 is 9 days old.' })), 'The master made no guess: the master v3 is 9 days old.');
  assert.equal(masterGuessLine(guess({ p: null, version: null, reason: null })), 'The master made no guess.');
  noDashes(masterGuessLine(guess({ kind: 'merge:ui', p: 0.5 })));
});

test('the other nets on a job, each only when it spoke', () => {
  const agent = (id: string) => ({ a1: 'Mack Quickset', a2: 'Priya Rao', a3: 'Ada Quarry', a4: 'Tamsin Reed' })[id] ?? id;
  assert.deepEqual(netsOnJob({ appraisal: null, router: [], durability: null, master: null }, agent), []);
  assert.deepEqual(netsOnJob({ appraisal: 0.81, router: [{ agentId: 'a1', p: 0.74 }, { agentId: 'a2', p: 0.61 }, { agentId: 'a3', p: 0.4 }, { agentId: 'a4', p: 0.2 }], durability: 0.92, master: null }, agent), [
    'The appraiser gives the awarded bid 0.81 to merge.',
    'The router would send it first to Mack Quickset (0.74), then Priya Rao (0.61) and Ada Quarry (0.40).',
    'Durability gives the latest inspected run 0.92 to survive 30 days.',
  ]);
  assert.deepEqual(netsOnJob({ appraisal: null, router: [{ agentId: 'a2', p: 0.61 }], durability: null, master: null }, agent), ['The router would send it to Priya Rao (0.61).']);
});

// ---------------------------------------------------------------- Settings and the treasury (Task 32)

test('Train now, the Low Power note, the daily Claude credits and the base model, in Settings words', () => {
  const g = (over: Partial<GateState>): GateState => ({ kind: 'heavy', ok: false, reason: 'outside the training window', power: 'ac', powerMode: 0, idleMin: 30, inWindow: false, trainNowUntil: null, freeGB: 180, thermal: 'nominal', ...over });
  assert.equal(trainNowHeld(g({ power: 'battery' })), 'on battery');
  assert.equal(trainNowHeld(g({ power: 'unknown' })), 'could not read the power source');
  assert.equal(trainNowHeld(g({})), null);
  assert.equal(untilLine(new Date(2026, 10, 14, 4, 10).toISOString()), 'until 04:10');
  assert.equal(untilLine(new Date(2026, 10, 14, 16, 5).toISOString()), 'until 16:05');
  assert.equal(lowPowerNote(g({ powerMode: 1 })), 'Your Mac is set to Low Power on power; training then runs slower and cooler.');
  assert.equal(lowPowerNote(g({ powerMode: 1, power: 'battery' })), null);
  assert.equal(lowPowerNote(g({ powerMode: 0 })), null);
  assert.equal(dailyCreditsText(30), '30 credits, 3% of a window');
  assert.equal(dailyCreditsText(25), '25 credits, 2.5% of a window');
  assert.equal(dailyCreditsText(0), '0 credits, none of a window');
  assert.deepEqual(baseButton({ baseReady: false, download: null }), { label: 'Download, about 4.3 GB', state: 'none' });
  assert.deepEqual(baseButton({ baseReady: false, download: { running: true, status: null, reason: null } }), { label: 'Downloading', state: 'running' });
  assert.deepEqual(baseButton({ baseReady: false, download: { running: false, status: 'failed', reason: 'The trainer is not set up on this Mac' } }), { label: 'Download, about 4.3 GB', state: 'none' });
  assert.deepEqual(baseButton({ baseReady: true, download: null }), { label: 'Ready', state: 'ready' });
});

test("the treasury says how long the school trained this week", () => {
  assert.equal(trainedLine(3 * 3600 + 12 * 60), 'Trained 3 h 12 min on power this week.');
  assert.equal(trainedLine(3 * 3600 + 20), 'Trained 3 h on power this week.');
  assert.equal(trainedLine(42 * 60), 'Trained 42 min on power this week.');
  assert.equal(trainedLine(40), 'Trained under a minute on power this week.');
  assert.equal(trainedLine(0), 'Nothing trained this week.');
  for (const s of [trainedLine(3 * 3600 + 12 * 60), dailyCreditsText(30), untilLine(new Date().toISOString())]) noDashes(s);
});

// ---------------------------------------------------------------- an agent's page (Task 33)

test("a school agent's page says where it came from", () => {
  const arena = { id: 'arena-harbor-ledger-1', repo: 'tidewater/harbor-ledger', kind: 'planted' as const };
  assert.equal(arenaWords(arena), 'the planted bugs arena on tidewater/harbor-ledger');
  assert.equal(arenaWords({ ...arena, kind: 'past' }), 'the past changes arena on tidewater/harbor-ledger');
  assert.equal(bredLine({ generation: 2, commissionedBy: 'quickset' }, arena, (id) => (id === 'quickset' ? 'Quickset' : id)), 'Bred in generation 2 of a voyage on the planted bugs arena on tidewater/harbor-ledger, commissioned by Quickset.');
  assert.equal(bredLine({ generation: 4, commissionedBy: null }, null, (id) => id), 'Bred in generation 4 of one of the Institute’s own voyages.');
  assert.equal(graduatedLine({ examples: 112, arenas: ['arena-harbor-ledger-1'] }, [arena]), 'Taught on 112 verified changes, and raced sealed on the planted bugs arena on tidewater/harbor-ledger.');
  assert.equal(graduatedLine({ examples: 1, arenas: ['gone'] }, []), 'Taught on 1 verified change, and raced sealed on arena gone.');
  for (const s of [bredLine({ generation: 2, commissionedBy: null }, arena, (id) => id), graduatedLine({ examples: 3, arenas: [] }, [])]) noDashes(s);
});

// ---------------------------------------------------------------- Phase 5 Task 17

test("the school screen discloses the cost head's bias from excluded capped runs", () => {
  const bias = NET_BIAS['appraiser-cost'] ?? '';
  // Its rows leave out runs that hit their credit cap (datasets.ts), so it learns from the cheaper runs and reads costs low.
  assert.match(bias, /credit cap/);
  assert.match(bias, /low/);
  assert.ok(!/[—–]|--/.test(bias), 'no dashes');
  // Only the cost head carries this note; the pass head counts a capped run as nothing, which says nothing either way.
  assert.deepEqual(Object.keys(NET_BIAS), ['appraiser-cost']);
});

test('a net with enough labels and no training says when it trains, or why not', async () => {
  const { untrainedWhen } = await import('../app/src/ui/school-words.js');
  const s = { enabled: true, window: { from: '01:00', to: '06:00' }, idleMinutes: 20 };
  const waiting = card({ status: 'untrained', reason: 'Enough labels; not trained yet', cause: null, labels: 77 });
  assert.equal(untrainedWhen(waiting, s, gate({ kind: 'light', ok: false, reason: 'outside 01:00 to 06:00', inWindow: false })), '77 labels, enough to train. It trains in the next window, 01:00 to 06:00, once the Mac is on power and idle 20 minutes; now training waits: outside 01:00 to 06:00.');
  assert.equal(untrainedWhen(waiting, s, gate({ kind: 'light' })), '77 labels, enough to train. The gate is open, so it trains on the Institute\'s next pass.');
  assert.equal(untrainedWhen(waiting, { ...s, enabled: false }, gate({ kind: 'light' })), '77 labels, enough to train. The Institute is off, so nothing trains until you turn it on in Settings.');
  // The engine's own refusal is kept whole.
  assert.equal(untrainedWhen(card({ status: 'untrained', reason: "v3's weights are missing", cause: null, labels: 77 }), s, gate({ kind: 'light' })), "v3's weights are missing.");
  // Any other standing says what netRowLine says.
  assert.equal(untrainedWhen(card({}), s, gate({ kind: 'light' })), '18 of 40 labels. No city merge has had 30 days yet.');
  for (const x of [untrainedWhen(waiting, s, gate({ kind: 'light', ok: false, reason: 'on battery' }))]) noDashes(x);
});

test('the school says in plain words what a Brier score, its range and its baseline mean', async () => {
  const { SCORE_KEY } = await import('../app/src/ui/school-words.js');
  noDashes(SCORE_KEY);
  assert.match(SCORE_KEY, /0 is perfect/);
  assert.match(SCORE_KEY, /0\.25/);
  assert.match(SCORE_KEY, /lower is better/i);
  assert.match(SCORE_KEY, /range/);
  assert.match(SCORE_KEY, /baseline/);
});

test('an arena says how far its grading has come', async () => {
  const { arenaCount } = await import('../app/src/ui/school-words.js');
  const a = { candidates: 120, kept: 18, graded: 47, untried: 73 };
  assert.equal(arenaCount(a), '47 of 120 graded, 18 kept');
  assert.equal(arenaCount({ candidates: 1, kept: 1, graded: 1, untried: 0 }), '1 of 1 graded, 1 kept');
  assert.equal(arenaCount({ candidates: 12, kept: 5 }), '5 of 12 candidates kept', 'an older row without the counts keeps its old words');
});

test('a sailing voyage says when its last run finished and how fast it goes, and says plainly when it looks stuck', () => {
  const at = (hm: string) => Date.parse(`2026-11-08T${hm}:00.000Z`);
  const v = voyage({ lastRunAt: '2026-11-08T03:30:00.000Z' });
  assert.equal(voyageLine(v, { now: at('03:34'), gateOpen: true }), 'Sailing: generation 2 of 4, 137 of 480 runs. Last run 4 minutes ago, about 55 runs an hour. A voyage spans several nights.');
  // no timestamp on an older row: the line is as it was
  assert.equal(voyageLine(voyage({}), { now: at('03:34'), gateOpen: true }), 'Sailing: generation 2 of 4, 137 of 480 runs. A voyage spans several nights.');
  // under 90 minutes of quiet is not stuck
  assert.match(voyageLine(v, { now: at('04:59'), gateOpen: true }), /Last run 1 hour ago/);
  assert.doesNotMatch(voyageLine(v, { now: at('04:59'), gateOpen: true }), /stuck/);
  // over 90 minutes with the gate open: stuck
  assert.equal(voyageLine(v, { now: at('05:10'), gateOpen: true }), 'Sailing: generation 2 of 4, 137 of 480 runs. Last run 1 hour ago, about 55 runs an hour. It looks stuck: nothing has finished in over 90 minutes and the gate is open. A voyage spans several nights.');
  // with the gate shut the quiet is expected
  assert.doesNotMatch(voyageLine(v, { now: at('05:10'), gateOpen: false }), /stuck/);
  // no rate before there is time to measure one
  assert.equal(voyageLine(voyage({ runs: { done: 1, of: 480 }, lastRunAt: '2026-11-08T01:02:00.000Z' }), { now: at('01:02') + 30_000, gateOpen: true }), 'Sailing: generation 2 of 4, 1 of 480 runs. Last run just now. A voyage spans several nights.');
});

test('a kind with no score yet says it is not offerable yet, with its reason, instead of a lone dot', () => {
  const none = agreement({ kind: 'propose:harness', rows: 0, agreed: 0, rate: null, eligible: false });
  assert.deepEqual(kindScore(none), { text: 'not offerable yet', reason: 'no decision of this kind has had a prediction yet' });
  const skewed = agreement({ kind: 'merge:low', skewed: true });
  assert.deepEqual(kindScore(skewed), { text: 'not offerable', reason: 'you approve nearly all of these' });
  assert.deepEqual(kindScore(agreement({})), { text: '48 of 50', reason: null });
  for (const k of [none, skewed]) assert.doesNotMatch(JSON.stringify(kindScore(k)), /—|--|·|\p{Extended_Pictographic}/u);
});

test('every string school-words exports keeps his voice: no em dash, no "--", no emoji', () => {
  const words = exportedStrings(voiceOf);
  assertVoice(words, 'school-words');
});

// ---------------------------------------------------------------- screens redesign stage 5, Task 6: the rebuilt screen's words

/** A home as the engine reads one with nothing in it: seven thin nets, no voyage, graduate or train. */
function home(over: Partial<SchoolView> = {}): SchoolView {
  const nets = (['appraiser-pass', 'appraiser-cost', 'router', 'durability', 'triage', 'taste', 'master'] as const).map((net) => card({ net, labels: 0, reason: '0 of 40 labels', cause: 'Nothing to learn from yet' }));
  return {
    settings: { enabled: true, window: { from: '01:00', to: '06:00' }, idleMinutes: 20, allowLowPower: false, trainNowUntil: null, claudeCreditsPerDay: 30, designer: 'claude:sonnet', understudy: false, commitsAsWork: false, baseModel: 'qwen', baseModelReady: false },
    gate: { light: gate({ kind: 'light' }), heavy: gate({}) },
    trainer: { ready: false, reason: 'The trainer is not set up on this Mac', arch: null, mlx: null, mlxLm: null, pinned: false },
    nets,
    agreements: [],
    grants: [],
    grantAgreements: [],
    arenas: [],
    arenaRefusals: [],
    voyages: [],
    graduates: [],
    trains: [],
    trainedSeconds: 0,
    lora: { examples: 0, needs: 100, verified: null, skipped: { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0 }, readAt: null, stale: false, counts: {}, baseReady: false, download: null },
    ...over,
  } as SchoolView;
}

const trustedTriage = (): NetCard => card({ net: 'triage', status: 'trusted', reason: null, cause: null, labels: 120, needs: 40, current: version({ net: 'triage', version: 4 }) });
const master = (): NetCard => card({ net: 'master', status: 'trusted', reason: null, cause: null, labels: 90, needs: 40, current: version({ net: 'master', version: 5, agreement: I(0.92, 0.84, 0.98, 50) }) });

/** The economy's school, much as the sample city has it: three nets trusted, a voyage sailing, one graduate, two trains this week. */
function economy(now: number): SchoolView {
  const base = home();
  const nets = base.nets.map((n) => (n.net === 'triage' ? trustedTriage() : n.net === 'master' ? master() : n.net === 'appraiser-pass' ? card({ net: 'appraiser-pass', status: 'trusted', reason: null, cause: null, labels: 77, current: version() }) : n));
  const train = (id: string, hoursAgo: number, seconds: number): TrainState => ({ id, kind: 'nets', status: 'done', reason: null, startedAt: new Date(now - hoursAgo * 3_600_000).toISOString(), endedAt: new Date(now - hoursAgo * 3_600_000 + seconds * 1000).toISOString(), seconds, steps: null, credits: 0 });
  return home({
    nets,
    voyages: [voyage({}), voyage({ id: 'v-done', status: 'done', generation: 4, runs: { done: 480, of: 480 } }), voyage({ id: 'v-q', status: 'paused', generation: 0, queued: true, scores: [] })],
    graduates: [graduate()],
    trains: [train('t1', 30, 3 * 3600), train('t2', 6, 12 * 60), train('t-old', 9 * 24, 5 * 3600)],
    // The engine's own week (trainedSince over every train), as the treasury counts it.
    trainedSeconds: 3 * 3600 + 12 * 60,
  });
}

const graduate = (): Graduate => ({ id: 'grad-qwen25c7-1', model: 'ollama:grad-qwen25c7-1' as Graduate['model'], base: 'qwen', loraId: 'lora-1', sealed: I(0.61, 0.52, 0.7, 15), baseSealed: I(0.47, 0.38, 0.56, 15), vsBase: { diff: 0.14, lo: 0.06, hi: 0.22 }, examples: 112, arenas: ['arena-harbor-ledger-1'], at: '2026-11-09T02:10:00.000Z', agentId: 'grad-qwen25c7-1' });

test("a net on the map fills by its labels and lights only when trusted", () => {
  assert.deepEqual(voiceOf.netNode(card({ labels: 27, needs: 40 })), { net: 'durability', label: 'Durability', fill: 0.675, tone: 'quiet', trusted: false });
  const triage = voiceOf.netNode(trustedTriage());
  assert.equal(triage.trusted, true);
  assert.equal(triage.tone, 'ok');
  assert.equal(triage.fill, 1, 'more labels than it needs fills the arc, no further');
  assert.equal(voiceOf.netNode(card({ labels: 12, needs: 0 })).fill, 0, 'a net that needs nothing has no fill to show');
  assert.equal(voiceOf.netNode(card({ labels: -3, needs: 40 })).fill, 0);
  assert.equal(voiceOf.netNode(card({ net: 'router', status: 'trained', reason: null, cause: null, labels: 77, current: version({ net: 'router', trusted: false }) })).trusted, false);
});

test("a net's readouts are its labels, its score with the interval and its version, never its reason", () => {
  assert.deepEqual(voiceOf.netReadouts(card({ labels: 27, needs: 40 })), [{ v: '27/40', k: 'labels', tone: 'quiet' }]);
  assert.deepEqual(voiceOf.netReadouts(trustedTriage()), [
    { v: '120/40', k: 'labels' },
    { v: '0.14', k: 'Brier 0.10 to 0.19', tone: 'ok' },
    { v: 'v4', k: 'version' },
  ]);
  // A thin net's cause and an untrained one's reason stay behind Why.
  const why = card({ status: 'untrained', reason: "v3's weights are missing", cause: 'No city merge has had 30 days yet', labels: 44 });
  const said = JSON.stringify(voiceOf.netReadouts(why));
  assert.doesNotMatch(said, /weights|city merge/);
  assert.doesNotMatch(JSON.stringify(voiceOf.netReadouts(card({}))), /No city merge|18 of 40 labels/);
  // A needs of 0 still says what a net needs (netLine's fallback), never "0".
  assert.equal(voiceOf.netReadouts(card({ labels: 5, needs: 0 }))[0].v, '5/40');
});

test("a voyage's readouts are its generation, its champion's score and its state, stuck by the line's own rule", () => {
  const at = (hm: string) => Date.parse(`2026-11-08T${hm}:00.000Z`);
  const sailing = voyage({});
  const r = voiceOf.voyageReadouts(sailing, at('03:34'), true);
  assert.deepEqual(r[0], { v: `${sailing.generation}/${sailing.of}`, k: 'generation' });
  assert.deepEqual(r.at(-1), { v: 'sailing', tone: 'ok' });
  // Quiet past STUCK_MINUTES with the gate open: stuck, in warn. With the gate shut the quiet is expected.
  const quiet = voyage({ lastRunAt: '2026-11-08T03:30:00.000Z' });
  assert.equal(voiceOf.STUCK_MINUTES, 90);
  assert.deepEqual(voiceOf.voyageReadouts(quiet, at('05:10'), true).at(-1), { v: 'stuck', tone: 'warn' });
  assert.deepEqual(voiceOf.voyageReadouts(quiet, at('04:59'), true).at(-1), { v: 'sailing', tone: 'ok' });
  assert.deepEqual(voiceOf.voyageReadouts(quiet, at('05:10'), false).at(-1), { v: 'sailing', tone: 'ok' });
  // Every state it can stand in (preflight F4).
  const state = (over: Partial<VoyageView>) => voiceOf.voyageReadouts(voyage(over), at('03:34'), true).at(-1);
  assert.deepEqual(state({ status: 'paused', generation: 0, scores: [], queued: true }), { v: 'queued', tone: 'quiet' });
  assert.deepEqual(state({ status: 'paused' }), { v: 'paused', tone: 'benched' });
  assert.deepEqual(state({ status: 'capped' }), { v: 'capped', tone: 'warn' });
  assert.deepEqual(state({ status: 'failed' }), { v: 'failed', tone: 'fail' });
  assert.deepEqual(state({ status: 'done', claim: true }), { v: 'done', tone: 'ok' });
  assert.deepEqual(state({ status: 'done', claim: false }), { v: 'done', tone: 'quiet' });
  // The champion's score: its sealed score when raced sealed, else its own mean; none before a champion.
  const champion = { genome: 'g', name: 'Harbor 2.1', model: 'ollama:qwen', generation: 2, parents: [] };
  assert.deepEqual(voiceOf.voyageReadouts(voyage({ status: 'done', champion, sealed: I(0.58, 0.46, 0.7, 15) }), at('03:34'), true)[1], { v: '0.58', k: 'champion, sealed' });
  assert.deepEqual(voiceOf.voyageReadouts(voyage({ status: 'done', champion }), at('03:34'), true)[1], { v: '0.50', k: 'champion' });
  assert.equal(voiceOf.voyageReadouts(sailing, at('03:34'), true).length, 2, 'no champion yet: no score');
});

test("a graduate's readouts are its sealed score and its margin over its base", () => {
  assert.deepEqual(voiceOf.graduateReadouts(graduate()), [
    { v: '0.61', k: 'sealed' },
    { v: '+0.14, 95% interval +0.06 to +0.22', k: 'against its base', tone: 'ok' },
  ]);
});

test("the head's figures: nets trusted of seven, the master's agreement, voyages sailing, graduates, hours trained this week", () => {
  const now = Date.parse('2026-11-10T12:00:00.000Z');
  assert.deepEqual(voiceOf.schoolFigures(economy(now), now), [
    { value: '3 of 7', label: 'nets trusted' },
    { value: '0.92', label: "master's agreement" },
    { value: '1', label: 'voyage sailing' },
    { value: '1', label: 'graduate' },
    { value: '3 h 12 min', label: 'trained this week' },
  ]);
  // The empty home has a figure in every place, never an empty one, NaN or null (Review Focus 3).
  const empty = voiceOf.schoolFigures(home(), now);
  assert.equal(empty.length, 5);
  for (const f of empty) {
    assert.ok(f.value.trim().length > 0, `an empty figure for ${f.label}`);
    assert.doesNotMatch(f.value, /NaN|null|undefined|Infinity/, f.label);
  }
  assert.equal(empty[0].value, '0 of 7');
  assert.deepEqual(empty[1], { value: 'none', label: "master's agreement", tone: 'quiet' });
  // Seconds the engine could not count are no hours, not NaN.
  const odd = home({ trainedSeconds: Number.NaN });
  assert.doesNotMatch(JSON.stringify(voiceOf.schoolFigures(odd, now)), /NaN|null/);
  // The hours are the engine's own week, never a sum of the 20 trains the school lists (Task 6 review): a busy week
  // whose listed trains hold two hours still reads the engine's eleven.
  const busy = home({ trains: [{ id: 't', kind: 'nets', status: 'done', reason: null, startedAt: new Date(now - 3_600_000).toISOString(), endedAt: new Date(now - 3_600_000 + 7_200_000).toISOString(), seconds: 7200, steps: null, credits: 0 }], trainedSeconds: 11 * 3600 });
  assert.deepEqual(voiceOf.schoolFigures(busy, now)[4], { value: '11 h', label: 'trained this week' });
  assert.equal(voiceOf.schoolPinFigure('clock', busy, now), '11 h this week');
  // The school off says so where the hours stand.
  assert.deepEqual(voiceOf.schoolFigures(home({ settings: { ...home().settings, enabled: false } }), now)[4], { value: 'off', label: 'IMJ', tone: 'quiet' });
});

test("a campus pin's figure: the dome its nets, the library its voyages and graduates, the clock its hours", () => {
  const now = Date.parse('2026-11-10T12:00:00.000Z');
  const v = economy(now);
  assert.equal(voiceOf.schoolPinFigure('dome', v, now), '3 of 7 trusted');
  assert.equal(voiceOf.schoolPinFigure('library', v, now), '1 sailing, 1 graduate');
  assert.equal(voiceOf.schoolPinFigure('clock', v, now), '3 h 12 min this week');
  const e = home();
  assert.equal(voiceOf.schoolPinFigure('dome', e, now), '0 of 7 trusted');
  assert.equal(voiceOf.schoolPinFigure('library', e, now), 'none sailing');
  assert.equal(voiceOf.schoolPinFigure('clock', e, now), '0 min this week');
  assert.equal(voiceOf.schoolPinFigure('clock', home({ settings: { ...e.settings, enabled: false } }), now), 'IMJ off');
});

test('the stream carries the school in short words: nets, the master, each voyage sailing, graduates, the hours', () => {
  const now = Date.parse('2026-11-10T12:00:00.000Z');
  assert.deepEqual(voiceOf.streamWords(economy(now), now), ['Nets', '3 of 7 trusted', 'Master', '0.92', 'harbor-ledger', 'gen 2/4', 'Graduates', '1', 'Trained', '3 h 12 min']);
  const words = voiceOf.streamWords(home(), now);
  assert.ok(words.length > 0 && words.length <= 24);
  for (const w of words) assert.match(w, /\w/);
  // A repo's name is untrusted: cleaned of hidden and control characters (the page sets it as text only).
  const odd = home({ voyages: [voyage({ repo: 'tidewater/harbor\u202e-ledger\u0007' })] });
  assert.ok(voiceOf.streamWords(odd, now).includes('harbor-ledger'));
});

test("the sections' titles are one or two words", () => {
  assert.deepEqual(Object.keys(voiceOf.SECTION_TITLE), ['now', 'latest', 'family', 'nets', 'master', 'arenas', 'voyages', 'graduates', 'training']);
  for (const t of Object.values(voiceOf.SECTION_TITLE)) assert.ok(t.split(' ').length <= 2, t);
});

test("the rebuilt screen's words keep his voice too (preflight F9)", () => {
  const now = Date.parse('2026-11-10T12:00:00.000Z');
  const v = economy(now);
  const said: string[] = [];
  const read = (rs: Array<{ v: string; k?: string }>) => rs.forEach((r) => said.push(r.v, r.k ?? ''));
  for (const f of [...voiceOf.schoolFigures(v, now), ...voiceOf.schoolFigures(home(), now)]) said.push(f.value, f.label);
  for (const n of v.nets) {
    said.push(voiceOf.netNode(n).label);
    read(voiceOf.netReadouts(n));
  }
  for (const x of v.voyages) read(voiceOf.voyageReadouts(x, now, true));
  read(voiceOf.graduateReadouts(graduate()));
  for (const p of ['dome', 'library', 'clock'] as const) said.push(voiceOf.schoolPinFigure(p, v, now), voiceOf.schoolPinFigure(p, home(), now));
  said.push(...voiceOf.streamWords(v, now), ...voiceOf.streamWords(home(), now));
  assertVoice(said, 'school-words (the screen)');
});

// ---------------------------------------------------------------- screens redesign stage 5, Task 7: the rows on the shell

test("a kind's readouts: its rate with the interval and whether it is enough, or plainly why it has none", () => {
  const a = { kind: 'merge:low', repo: null, rows: 50, agreed: 48, rate: I(0.96, 0.9, 0.99, 50), eligible: true, repoOk: null, skewed: false } as const;
  assert.deepEqual(voiceOf.kindReadouts(a), [
    { v: '0.96', k: 'agreed, 0.90 to 0.99' },
    { v: 'enough', k: 'for autonomy', tone: 'ok' },
  ]);
  assert.deepEqual(voiceOf.kindReadouts({ ...a, eligible: false }).at(-1), { v: 'short', k: 'for autonomy', tone: 'quiet' });
  assert.deepEqual(voiceOf.kindReadouts({ ...a, skewed: true }), [{ v: 'not offerable', tone: 'quiet' }]);
  assert.deepEqual(voiceOf.kindReadouts({ ...a, rows: 0, agreed: 0, rate: null, eligible: false }), [{ v: 'none yet', k: 'decisions', tone: 'quiet' }]);
});

test("a grant's readouts: its state in a word, toned, and how often the city acted on it; no red", () => {
  const g = { kind: 'merge:low', repo: 'tidewater/harbor-ledger', state: 'suspended', at: '2026-11-08T03:00:00.000Z', by: 'school', rate: null, reason: 'x', acted: 3, quietUntil: null } as const;
  assert.deepEqual(voiceOf.grantReadouts(g), [{ v: 'suspended', tone: 'warn' }, { v: '3', k: 'acts' }]);
  assert.deepEqual(voiceOf.grantReadouts({ ...g, state: 'granted', acted: 1 }), [{ v: 'granted', tone: 'ok' }, { v: '1', k: 'act' }]);
  assert.deepEqual(voiceOf.grantReadouts({ ...g, state: 'revoked', acted: 0 })[0], { v: 'taken back', tone: 'quiet' });
  assert.deepEqual(voiceOf.grantReadouts({ ...g, state: 'asked', acted: 0 })[0], { v: 'asked' });
});

test("an arena's readouts: its race and sealed tasks, its sealed uses of ten, its state", () => {
  const a = { id: 'a', repo: 'tidewater/harbor-ledger', kind: 'planted', status: 'ready', reason: null, sha: 'abc', builtAt: '2026-11-08T03:00:00.000Z', tasks: { breeding: 20, race: 12, sealed: 8 }, candidates: 60, kept: 40, sealedUses: 3 } as unknown as Parameters<typeof voiceOf.arenaReadouts>[0];
  assert.deepEqual(voiceOf.arenaReadouts(a), [
    { v: '12', k: 'race tasks' },
    { v: '8', k: 'sealed tasks' },
    { v: '3/10', k: 'sealed uses' },
    { v: 'ready', tone: 'ok' },
  ]);
  assert.deepEqual(voiceOf.arenaReadouts({ ...a, status: 'spent' }).at(-1), { v: 'spent', tone: 'quiet' });
  assert.deepEqual(voiceOf.arenaReadouts({ ...a, status: 'failed' }).at(-1), { v: 'failed', tone: 'fail' });
});

test("a train's readouts: its state, how long it ran, its credits", () => {
  const t = { id: 't', kind: 'lora', status: 'paused', reason: 'on battery', startedAt: '2026-11-08T03:00:00.000Z', endedAt: '2026-11-08T04:00:00.000Z', seconds: 3 * 3600 + 600, steps: null, credits: 4 } as TrainState;
  assert.deepEqual(voiceOf.trainReadouts(t), [{ v: 'paused', tone: 'benched' }, { v: '3 h 10 min', k: 'ran' }, { v: '4.00', k: 'credits' }]);
  assert.deepEqual(voiceOf.trainReadouts({ ...t, status: 'running', endedAt: null, seconds: 41, credits: 0 }), [{ v: 'running', tone: 'ok' }, { v: '41 s', k: 'so far' }]);
  assert.doesNotMatch(JSON.stringify(voiceOf.trainReadouts({ ...t, seconds: Number.NaN, credits: Number.NaN })), /NaN/);
});

test("the gate's hours: the share of this week's window the school trained, on a scale named by the window", () => {
  const s = home().settings;
  // 01:00 to 06:00 is five hours a night, 35 a week; 3.5 hours trained is a tenth.
  assert.deepEqual(voiceOf.gateHours(s, 3.5 * 3600), { label: '01:00 to 06:00', pct: 10, hours: 35, of: 'of 35 h', over: false });
  // Past the week's window hours (Task 7's minor): the reading says over, in a word, and of how many hours.
  assert.equal(voiceOf.gateHours(s, 36 * 3600).over, true);
  assert.equal(voiceOf.gateHours(s, 35 * 3600).over, false, 'the whole window is full, not over');
  // A window across midnight, and one whole day.
  assert.equal(voiceOf.gateHours({ ...s, window: { from: '22:00', to: '07:00' } }, 0).hours, 63);
  assert.equal(voiceOf.gateHours({ ...s, window: { from: '00:00', to: '00:00' } }, 0).hours, 168);
  assert.equal(voiceOf.gateHours({ ...s, window: { from: 'x', to: '07:00' } }, 100).pct, null, 'a window it cannot read has no reading');
  assert.equal(voiceOf.gateHours(s, Number.NaN).pct, 0);
});

test("the LoRA's readouts: its usable changes of what it needs, and the base model", () => {
  assert.deepEqual(voiceOf.loraReadouts(home().lora), [{ v: 'not counted', k: 'usable changes', tone: 'quiet' }, { v: 'not downloaded', k: 'base model', tone: 'quiet' }]);
  assert.deepEqual(voiceOf.loraReadouts({ ...home().lora, examples: 112, readAt: '2026-11-08T03:00:00.000Z', baseReady: true }), [{ v: '112/100', k: 'usable changes', tone: 'ok' }, { v: 'ready', k: 'base model' }]);
});

test('the campus buildings are named for their pins, and the stage 5 Task 7 words keep his voice', () => {
  assert.deepEqual(voiceOf.CAMPUS_NAME, { dome: 'Observatory', library: 'Library', clock: 'Clock tower' });
  const said: string[] = [...Object.values(voiceOf.CAMPUS_NAME), voiceOf.gateHours(home().settings, 0).label];
  const read = (rs: Array<{ v: string; k?: string }>) => rs.forEach((r) => said.push(r.v, r.k ?? ''));
  read(voiceOf.loraReadouts(home().lora));
  assertVoice(said, 'school-words (Task 7)');
});

// ---------------------------------------------------------------- screens redesign stage 5, Task 8: the pages' words

test("a net's page head: its labels, then once it has a version its score, the master's agreement, the baseline, and its version trusted or not", () => {
  assert.deepEqual(voiceOf.netPageFigures(card({ labels: 18, needs: 40 })), [
    { value: '18/40', label: 'labels', tone: 'quiet' },
    { value: 'none', label: 'version', tone: 'quiet' },
  ]);
  assert.deepEqual(voiceOf.netPageFigures(trustedTriage()), [
    { value: '120/40', label: 'labels' },
    { value: '0.14', label: 'Brier, held out', tone: 'ok' },
    { value: '0.22', label: 'baseline' },
    { value: 'v4', label: 'trusted' },
  ]);
  const m = voiceOf.netPageFigures(master());
  assert.deepEqual(m[2], { value: '0.92', label: 'agreement' });
  assert.equal(m.length, 5);
  const router = card({ net: 'router', status: 'trained', reason: null, cause: null, labels: 77, current: version({ net: 'router', version: 3, trusted: false, metric: 'mae' }) });
  assert.deepEqual(voiceOf.netPageFigures(router).slice(1), [
    { value: '0.14', label: 'Error, held out' },
    { value: '0.22', label: 'baseline' },
    { value: 'v3', label: 'not trusted', tone: 'quiet' },
  ]);
});

test("a version's row: its score with the interval, trusted or not, its margin on its baseline, its held-out rows", () => {
  assert.deepEqual(voiceOf.versionReadouts(version()), [
    { v: '0.14', k: 'Brier 0.10 to 0.19', tone: 'ok' },
    { v: 'trusted', tone: 'ok' },
    { v: '−0.08', k: 'on baseline 0.22' },
    { v: '64', k: 'held out' },
  ]);
  assert.deepEqual(voiceOf.versionReadouts(version({ trusted: false }))[1], { v: 'not trusted', tone: 'quiet' });
});

test("a voyage's page head: its generation, runs, champion, credits and state", () => {
  const at = Date.parse('2026-11-08T03:34:00.000Z');
  assert.deepEqual(voiceOf.voyagePageFigures(voyage({}), at, true), [
    { value: '2/4', label: 'generation' },
    { value: '137/480', label: 'runs' },
    { value: 'none', label: 'champion', tone: 'quiet' },
    { value: '12.00', label: 'credits' },
    { value: 'sailing', label: 'state', tone: 'ok' },
  ]);
  const champion = { genome: 'g', name: 'Harbor 2.1', model: 'ollama:qwen', generation: 2, parents: [] };
  assert.deepEqual(voiceOf.voyagePageFigures(voyage({ status: 'done', champion, sealed: I(0.58, 0.46, 0.7, 15), claim: true }), at, true)[2], { value: '0.58', label: 'champion, sealed' });
  // Queued: no runs yet, so no runs figure.
  const q = voiceOf.voyagePageFigures(voyage({ status: 'paused', generation: 0, scores: [], queued: true }), at, true);
  assert.deepEqual(q.map((f) => f.label), ['generation', 'champion', 'credits', 'state']);
  assert.doesNotMatch(JSON.stringify(voiceOf.voyagePageFigures(voyage({ credits: Number.NaN }), at, true)), /NaN/);
});

test("a generation's row: how many raced of those bred, its best; a genome's line: its mean with the interval, or racing now, and kept", () => {
  const rows = [
    { genome: 'a', name: 'Harbor 2.1', generation: 2, mean: 0.62, lo: 0.53, hi: 0.71, parents: [] },
    { genome: 'b', name: 'Harbor 2.2', generation: 2, mean: 0.4, lo: 0.3, hi: 0.5, parents: [] },
    { genome: 'c', name: 'Harbor 2.3', generation: 2, mean: 0, lo: 0, hi: 0, parents: [], scored: false },
  ];
  assert.deepEqual(voiceOf.generationReadouts(rows), [{ v: '2/3', k: 'raced' }, { v: '0.62', k: 'best, Harbor 2.1' }]);
  assert.deepEqual(voiceOf.generationReadouts([rows[2]]), [{ v: '0/1', k: 'raced', tone: 'quiet' }]);
  assert.equal(voiceOf.generationMeta(1, 4), 'the seeded local agents');
  assert.equal(voiceOf.generationMeta(2, 8), '8 children bred');
  assert.equal(voiceOf.generationMeta(3, 1), '1 child bred');
  assert.deepEqual(voiceOf.genomeReadouts(rows[0], null), [{ v: '0.62', k: '0.53 to 0.71' }]);
  assert.deepEqual(voiceOf.genomeReadouts(rows[0], { diff: 0.21, lo: 0.12, hi: 0.3 }), [{ v: '0.62', k: '0.53 to 0.71' }, { v: 'kept', k: 'beat its parent by +0.21', tone: 'ok' }]);
  assert.deepEqual(voiceOf.genomeReadouts(rows[2], null), [{ v: 'racing now', tone: 'quiet' }]);
});

test("a champion's readouts, and its margin on each seeded local agent", () => {
  const champion = { genome: 'g', name: 'Harbor 2.1', model: 'ollama:qwen', generation: 2, parents: [] };
  assert.deepEqual(voiceOf.championReadouts(voyage({ status: 'done', champion, sealed: I(0.58, 0.46, 0.7, 15), claim: true })), [{ v: '0.58', k: 'sealed, 0.46 to 0.70' }, { v: 'claim stands', tone: 'ok' }]);
  assert.deepEqual(voiceOf.championReadouts(voyage({ status: 'done', champion, claim: false })), [{ v: '0.50', k: 'its own mean' }, { v: 'no claim', tone: 'quiet' }]);
  assert.deepEqual(voiceOf.vsLocalReadouts({ diff: 0.19, lo: 0.11, hi: 0.27 }), [{ v: '+0.19', k: '+0.11 to +0.27', tone: 'ok' }]);
  assert.deepEqual(voiceOf.vsLocalReadouts({ diff: 0.05, lo: -0.02, hi: 0.12 }), [{ v: '+0.05', k: '−0.02 to +0.12' }]);
});

test("a graduate's page head: its sealed score, its base's, the margin, the changes it was taught on", () => {
  assert.deepEqual(voiceOf.graduatePageFigures(graduate()), [
    { value: '0.61', label: 'sealed' },
    { value: '0.47', label: 'its base' },
    { value: '+0.14', label: 'against its base', tone: 'ok' },
    { value: '112', label: 'verified changes' },
  ]);
  assert.deepEqual(voiceOf.sealedReadouts(graduate().sealed), [{ v: '0.61', k: '0.52 to 0.70' }, { v: '15', k: 'sealed tasks' }]);
});

test("the pages' words keep his voice (Task 8)", () => {
  const said: string[] = [];
  const read = (rs: Array<{ v: string; k?: string }>) => rs.forEach((r) => said.push(r.v, r.k ?? ''));
  const fig = (fs: Array<{ value: string; label: string }>) => fs.forEach((f) => said.push(f.value, f.label));
  fig(voiceOf.netPageFigures(master()));
  fig(voiceOf.voyagePageFigures(voyage({}), Date.now(), true));
  fig(voiceOf.graduatePageFigures(graduate()));
  read(voiceOf.versionReadouts(version()));
  read(voiceOf.genomeReadouts({ genome: 'a', name: 'Harbor 2.1', generation: 2, mean: 0.62, lo: 0.53, hi: 0.71, parents: [] }, { diff: 0.21, lo: 0.12, hi: 0.3 }));
  said.push(voiceOf.generationMeta(1, 4), voiceOf.gateHours(home().settings, 0).of);
  assertVoice(said, 'school-words (Task 8)');
});

test("Stage 6: a LoRA's sources in plain words: verified alone says no passes yet; passes name each family; a cross says its parents", () => {
  const none = { verified: 502, self: 0, cross: 0, crossFrom: {}, tasks: [] };
  const mixed = { verified: 300, self: 120, cross: 40, crossFrom: { c: 30, b: 10 }, tasks: ['t'] };
  const label = (b: string) => ({ b: 'Qwen2.5 Coder 14B', c: 'Devstral Small 2 24B' })[b] ?? b;
  const said = [
    sourcesLine(none)!,
    sourcesLine(none, label, 'Built from')!,
    sourcesLine(mixed, label)!,
    sourcesLine({ ...mixed, self: 1, cross: 1, crossFrom: { c: 1 } })!,
    sourcesLine({ ...mixed, merged: true }, label)!,
  ];
  assert.deepEqual(said, [
    'Trained on 502 verified changes. No local passes yet.',
    'Built from 502 verified changes. No local passes yet.',
    "Trained on 300 verified changes, 120 passes by its own family and 40 by other families (10 from Qwen2.5 Coder 14B, 30 from Devstral Small 2 24B).",
    "Trained on 300 verified changes, 1 pass by its own family and 1 by other families (1 from base C).",
    "Its parents trained on 300 verified changes, 120 passes by its own family and 40 by other families (10 from Qwen2.5 Coder 14B, 30 from Devstral Small 2 24B).",
  ]);
  assert.equal(sourcesLine(null), null);
  assertVoice(said, 'school-words (Stage 6)');
});
