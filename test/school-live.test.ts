/**
 * The Institute's page in order of what matters, and its map moved only by real work (Dec 4): the order of the
 * blocks under the map, the live state read from the view and folded from the engine's events, the pulses each
 * event gives, the view overlaid with the live steps, and the words of the Now and Latest rows.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SchoolView } from '../app/src/api.js';
import * as liveWords from '../app/src/ui/school-live.js';
import { nowCaption } from '../app/src/ui/school-map.js';
import { applyLive, latestRows, liveFromView, loraNowReadouts, raceRing, schoolBlocks, withLive, type LiveState } from '../app/src/ui/school-live.js';
import type { TrainState } from '../shared/types.js';
import { assertVoice, exportedStrings } from './voice.js';

const T0 = '2026-12-04T02:00:00.000Z';

function train(over: Partial<TrainState> = {}): TrainState {
  return { id: 'train-1', kind: 'lora', status: 'running', reason: null, startedAt: T0, endedAt: null, seconds: 0, steps: { done: 40, of: 600, lost: 0, optimizerReset: false }, credits: 0, ...over };
}

function view(over: { trains?: TrainState[]; held?: SchoolView['lora']['held']; latest?: SchoolView['lora']['latest']; server?: SchoolView['server']; graduates?: SchoolView['graduates'] } = {}): SchoolView {
  return {
    trains: over.trains ?? [],
    graduates: over.graduates ?? [],
    lora: { held: over.held ?? null, latest: over.latest ?? null },
    server: over.server ?? { up: false, adapterId: null },
  } as unknown as SchoolView;
}

const latest = (over: Partial<NonNullable<SchoolView['lora']['latest']>> = {}): NonNullable<SchoolView['lora']['latest']> => ({
  id: 'lora-1a2b3c4d',
  status: 'training',
  reason: null,
  iters: 600,
  saved: 300,
  best: { step: 300, valLoss: 1.4823 },
  lastLoss: { step: 340, loss: 1.31 },
  evaluation: null,
  ...over,
});

test('the page puts his ask first, then what runs now, the latest result, the graduates and their family, then the rest', () => {
  assert.deepEqual(schoolBlocks(view()), ['now', 'latest', 'graduates', 'family', 'nets', 'master', 'voyages', 'arenas', 'training']);
  assert.deepEqual(schoolBlocks(view({ held: { loraId: 'lora-1a2b3c4d', reason: 'its sealed race stopped twice' } })).slice(0, 2), ['held', 'now']);
});

test('the live state is only the running trains, each on the part of the map it moves', () => {
  const s = liveFromView(view({ trains: [train(), train({ id: 'train-2', kind: 'eval', steps: { done: 0, of: 2, lost: 0, optimizerReset: false } }), train({ id: 'train-3', kind: 'nets', steps: null }), train({ id: 'train-4', status: 'done' })], server: { up: true, adapterId: 'lora-1a2b3c4d' } }));
  assert.deepEqual(Object.keys(s.trains).sort(), ['train-1', 'train-2', 'train-3']);
  assert.equal(s.trains['train-1'].target, 'lora');
  assert.equal(s.trains['train-2'].target, 'race');
  // a nets train read from the view does not say which net: none is lit until its first event names it
  assert.equal(s.trains['train-3'].target, 'nets');
  assert.equal(s.server, true);
  assert.deepEqual(liveFromView(view()), { trains: {}, server: false, best: null });
});

test('a read of the view keeps the net an event already named for a train still running', () => {
  const before: LiveState = { trains: { 'train-3': { id: 'train-3', kind: 'nets', target: 'net:triage', done: 2, of: 10 } }, server: false, best: null };
  const s = liveFromView(view({ trains: [train({ id: 'train-3', kind: 'nets', steps: { done: 3, of: 10, lost: 0, optimizerReset: false } })] }), before);
  assert.equal(s.trains['train-3'].target, 'net:triage');
  assert.equal(s.trains['train-3'].done, 3);
});

test('each engine event moves the state and gives one pulse, or none when nothing real happened', () => {
  let s: LiveState = { trains: {}, server: false, best: null };
  let r = applyLive(s, { type: 'train.started', data: { net: 'triage', train: train({ id: 'n1', kind: 'nets', steps: null }) } });
  s = r.state;
  assert.equal(s.trains.n1.target, 'net:triage');
  assert.equal(r.pulse, null);

  r = applyLive(s, { type: 'train.progress', data: { net: 'triage', train: { id: 'n1', kind: 'nets', steps: { done: 4, of: 10 } } } });
  s = r.state;
  assert.deepEqual([s.trains.n1.done, s.trains.n1.of], [4, 10]);
  assert.deepEqual(r.pulse, { target: 'net:triage', kind: 'step' });

  r = applyLive(s, { type: 'train.saved', data: { net: 'triage', train: { id: 'n1', kind: 'nets' }, step: 4 } });
  assert.deepEqual(r.pulse, { target: 'net:triage', kind: 'save' });

  r = applyLive(s, { type: 'race.call', data: { lora: { id: 'lora-1' }, train: { id: 'e1', kind: 'eval' } } });
  assert.deepEqual(r.pulse, { target: 'race', kind: 'call' });
  assert.equal(r.state.server, true, 'a model call answered means the server is up');

  r = applyLive(s, { type: 'lora.checkpoint', data: { lora: { id: 'lora-1' }, step: 300, valLoss: 1.5, best: { step: 300, valLoss: 1.5 }, of: 600 } });
  assert.deepEqual(r.state.best, { step: 300, valLoss: 1.5 });
  assert.equal(r.pulse, null, 'the save itself already pulsed through train.saved');

  r = applyLive(s, { type: 'train.ended', data: { train: train({ id: 'n1', kind: 'nets', status: 'done' }) } });
  assert.deepEqual(r.state.trains, {});
  assert.equal(r.pulse, null);

  // an event for a train the page never saw start still moves it, from what the event says
  r = applyLive({ trains: {}, server: false, best: null }, { type: 'train.progress', data: { lora: { id: 'lora-1' }, train: { id: 'l9', kind: 'lora', steps: { done: 10, of: 600 } } } });
  assert.equal(r.state.trains.l9.target, 'lora');
  // anything else, and anything malformed, changes nothing
  for (const e of [{ type: 'net.trained', data: {} }, { type: 'train.progress', data: null }, { type: 'train.progress', data: { train: { id: 7 } } }]) {
    const x = applyLive(s, e);
    assert.equal(x.state, s);
    assert.equal(x.pulse, null);
  }
});

test('the view is overlaid with the live steps and best, so the rows say what the map shows', () => {
  const v = view({ trains: [train()], latest: latest({ best: null }) });
  const s: LiveState = { trains: { 'train-1': { id: 'train-1', kind: 'lora', target: 'lora', done: 350, of: 600 } }, server: false, best: { step: 300, valLoss: 1.45 } };
  const w = withLive(v, s);
  assert.equal(w.trains[0].steps?.done, 350);
  assert.deepEqual(w.lora.latest?.best, { step: 300, valLoss: 1.45 });
  assert.equal(v.trains[0].steps?.done, 40, 'the view itself is left alone');
});

test('the LoRA now: steps of its whole while it trains, the best validation loss, and the race as arenas raced', () => {
  assert.deepEqual(loraNowReadouts(latest(), train()), [
    { v: '40/600', k: 'steps', tone: 'ok' },
    { v: '1.48', k: 'best validation loss, step 300' },
  ]);
  assert.deepEqual(loraNowReadouts(latest({ status: 'trained' }), null), [
    { v: '300/600', k: 'steps saved' },
    { v: '1.48', k: 'best validation loss, step 300' },
  ]);
  assert.deepEqual(loraNowReadouts(latest({ status: 'trained' }), train({ kind: 'eval', steps: { done: 1, of: 2, lost: 0, optimizerReset: false } }))[0], { v: '1/2', k: 'arenas raced', tone: 'ok' });
  assert.deepEqual(loraNowReadouts(null, null), []);
});

test('the map corner names what runs in plain words, and says so when nothing does', () => {
  const labels = (n: string): string => ({ triage: 'Triage' })[n] ?? n;
  assert.equal(nowCaption({ trains: {}, server: false, best: null }, labels), 'nothing running');
  const s: LiveState = {
    trains: {
      a: { id: 'a', kind: 'nets', target: 'net:triage', done: 1, of: 5 },
      b: { id: 'b', kind: 'eval', target: 'race', done: 0, of: 2 },
      c: { id: 'c', kind: 'voyage', target: 'bench', done: null, of: null },
    },
    server: true,
    best: null,
  };
  assert.equal(nowCaption(s, labels), 'Triage training, the sealed race running, a voyage sailing');
});

test('the latest result says how the last race ended, failures and stops as plainly as a pass', () => {
  const failed = latestRows(view({ latest: latest({ status: 'trained', evaluation: { loraId: 'lora-1a2b3c4d', at: T0, status: 'failed', reason: 'The adapter did not beat its base', vsBase: { diff: -0.02, lo: -0.1, hi: 0.05 }, tasks: 12, graduate: null } }) }));
  assert.equal(failed.length, 1);
  assert.equal(failed[0].title, 'Sealed race lost');
  assert.equal(failed[0].tone, 'fail');
  assert.deepEqual(failed[0].reads[0], { v: '-0.02', k: 'against its base, -0.10 to 0.05', tone: 'fail' });
  assert.equal(failed[0].line, 'The adapter did not beat its base.');
  const stopped = latestRows(view({ latest: latest({ evaluation: { loraId: 'lora-1a2b3c4d', at: T0, status: 'stopped', reason: 'The gate closed', vsBase: null, tasks: 0, graduate: null } }) }));
  assert.equal(stopped[0].title, 'Sealed race stopped');
  const passed = latestRows(view({ latest: latest({ evaluation: { loraId: 'lora-1a2b3c4d', at: T0, status: 'passed', reason: null, vsBase: { diff: 0.12, lo: 0.04, hi: 0.2 }, tasks: 12, graduate: 'grad-1' } }) }));
  assert.equal(passed[0].title, 'Sealed race won');
  assert.equal(passed[0].tone, 'ok');
  // 0 against 0 on every sealed task (Dec 8): neither won nor lost
  const blank = latestRows(view({ latest: latest({ evaluation: { loraId: 'lora-1a2b3c4d', at: T0, status: 'inconclusive', reason: 'Neither the adapter nor its base solved any sealed task; the exam could not tell them apart (0 of 12 each), so this race counts neither for nor against it, and it may race again on an arena it has not raced', vsBase: { diff: 0, lo: 0, hi: 0 }, tasks: 12, graduate: null } }) }));
  assert.equal(blank[0].title, 'Sealed race inconclusive');
  assert.equal(blank[0].tone, 'warn');
  assert.deepEqual(blank[0].reads[0], { v: '0.00', k: 'against its base, 0.00 to 0.00', tone: 'warn' });
  assert.match(blank[0].line, /^Neither the adapter nor its base solved any sealed task; the exam could not tell them apart/);
  // a failed LoRA train is a result too
  const diverged = latestRows(view({ latest: latest({ status: 'failed', reason: 'diverged: the training loss was nan at step 120' }) }));
  assert.equal(diverged[0].title, 'LoRA train failed');
  assert.equal(diverged[0].line, 'Diverged: the training loss was nan at step 120.');
  assert.deepEqual(latestRows(view()), []);
  const said = [...failed, ...stopped, ...passed, ...blank, ...diverged].flatMap((r) => [r.title, r.line, ...r.reads.flatMap((x) => [x.v, x.k ?? ""])]);
  assertVoice([...said, ...exportedStrings(liveWords)], 'school-live');
});

test('race.task moves the race ring one run at a time and pulses the race, the arenas raced kept beside it (Dec 5)', () => {
  let s: LiveState = { trains: { e1: { id: 'e1', kind: 'eval', target: 'race', done: 0, of: 2 } }, server: false, best: null };
  const task = (done: number, of: number) => ({ type: 'race.task', data: { lora: { id: 'lora-1' }, train: { id: 'e1', kind: 'eval' }, arena: 'arena-a', genome: 'base', task: 't1', score: 1, tasks: { done, of } } });
  let r = applyLive(s, task(3, 12));
  s = r.state;
  assert.deepEqual(s.trains.e1.runs, { done: 3, of: 12 });
  assert.deepEqual([s.trains.e1.done, s.trains.e1.of], [0, 2], 'the arenas raced stay as they were');
  assert.deepEqual(r.pulse, { target: 'race', kind: 'step' });
  assert.deepEqual(raceRing(s.trains.e1), { done: 3, of: 12, words: 'sealed race, 3 of 12 runs scored' });
  // a read of the view keeps the runs the events counted
  const v = view({ trains: [train({ id: 'e1', kind: 'eval', steps: { done: 0, of: 2, lost: 0, optimizerReset: false } })] });
  assert.deepEqual(liveFromView(v, s).trains.e1.runs, { done: 3, of: 12 });
  // before any run, the ring is the arenas raced
  assert.deepEqual(raceRing({ id: 'e2', kind: 'eval', target: 'race', done: 1, of: 2 }), { done: 1, of: 2, words: 'sealed race, 1 of 2 arenas' });
  assert.deepEqual(raceRing({ id: 'e3', kind: 'eval', target: 'race', done: null, of: null }), { done: null, of: null, words: 'sealed race' });
  // a race.task for a train the page never saw still moves it; a malformed one changes nothing
  r = applyLive({ trains: {}, server: false, best: null }, task(1, 6));
  assert.deepEqual(r.state.trains.e1.runs, { done: 1, of: 6 });
  assert.equal(r.state.trains.e1.target, 'race');
  const bad = applyLive(s, { type: 'race.task', data: { train: { id: 'e1', kind: 'eval' }, tasks: { done: 'x', of: 6 } } });
  assert.equal(bad.state, s);
  assert.equal(bad.pulse, null);
});
