/**
 * The screens' shell (app/src/ui/os/screen.ts, Stage 4 Task 2): on a crowded board the pins get at most `max`
 * targets, taken from the rows nearest the list's visible window, in list order, and rows that cannot be placed
 * (a null top) come last (Review Focus 4).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { capScheduler, targetsInView } from '../app/src/ui/os/screen.js';

const ROW = 30;
const rows = (n: number): Array<{ id: string }> => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));
const topOf = (id: string): number => Number(id.slice(1)) * ROW;
/** A window from the top of row `a` to the foot of row `b`. */
const over = (a: number, b: number): { top: number; bottom: number } => ({ top: a * ROW, bottom: (b + 1) * ROW - 1 });

test('40 rows with the window over rows 18 to 24: 20 targets, the window in them, in list order', () => {
  const got = targetsInView(rows(40), topOf, over(18, 24));
  assert.equal(got.length, 20);
  const ids = got.map((t) => t.id);
  for (let i = 18; i <= 24; i++) assert.ok(ids.includes(`r${i}`), `row ${i} is pinned`);
  const idx = ids.map((id) => Number(id.slice(1)));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b), 'in list order');
  // The nearest the window: one unbroken run of rows around it, six or seven on each side.
  assert.deepEqual(idx, Array.from({ length: 20 }, (_, i) => idx[0] + i));
  assert.ok(idx[0] >= 11 && idx[0] <= 12, `the run starts at row ${idx[0]}`);
});

test('rows with a null top come last', () => {
  const ts = rows(6);
  const top = (id: string): number | null => (id === 'r1' || id === 'r3' ? null : topOf(id));
  const got = targetsInView(ts, top, over(0, 5)).map((t) => t.id);
  assert.deepEqual(got, ['r0', 'r2', 'r4', 'r5', 'r1', 'r3']);
  // With room for fewer, the placed rows win.
  assert.deepEqual(targetsInView(ts, top, over(0, 5), 4).map((t) => t.id), ['r0', 'r2', 'r4', 'r5']);
});

test('max is honoured', () => {
  assert.equal(targetsInView(rows(40), topOf, over(0, 3), 5).length, 5);
  assert.deepEqual(targetsInView(rows(40), topOf, over(0, 3), 5).map((t) => t.id), ['r0', 'r1', 'r2', 'r3', 'r4']);
  assert.equal(targetsInView(rows(3), topOf, over(0, 3)).length, 3);
  assert.deepEqual(targetsInView(rows(10), topOf, over(0, 9), 0), []);
});

test('a capped screen pins the rows nearest the window, again on scroll, once a frame (ScreenOptions.cap)', () => {
  let scroll = 0;
  const HEIGHT = 10 * ROW;
  const applied: string[][] = [];
  const frames: Array<() => void> = [];
  const cap = capScheduler<{ id: string }>({
    cap: 20,
    rowTop: topOf,
    view: () => ({ top: scroll, bottom: scroll + HEIGHT }),
    apply: (t) => applied.push(t.map((x) => x.id)),
    frame: (fn) => frames.push(fn),
  });
  // The targets change: applied at once, capped to 20, the window's rows in them.
  cap.set(rows(40));
  assert.equal(applied.length, 1);
  assert.equal(applied[0].length, 20);
  assert.deepEqual(applied[0].slice(0, 3), ['r0', 'r1', 'r2']);
  // Three scrolls in one frame ask for one frame, and nothing is applied until it runs.
  scroll = 28 * ROW;
  cap.scrolled();
  cap.scrolled();
  cap.scrolled();
  assert.equal(frames.length, 1);
  assert.equal(applied.length, 1);
  frames.shift()!();
  assert.equal(applied.length, 2);
  const now = applied[1];
  assert.equal(now.length, 20);
  for (let i = 28; i <= 38; i++) assert.ok(now.includes(`r${i}`), `row ${i}, in the window, is pinned`);
  assert.ok(!now.includes('r0'), 'the top of the list, far from the window, is not');
  // A later scroll asks for a frame again.
  cap.scrolled();
  assert.equal(frames.length, 1);
  // A short list is never capped below itself.
  cap.set(rows(5));
  assert.deepEqual(applied.at(-1), ['r0', 'r1', 'r2', 'r3', 'r4']);
});

// ---------------------------------------------------------------- the lock's choice (Stage 5 Task 2, preflight F1, F2)

test('the lock follows hover, then focus, then the fallback', async () => {
  const { pickActive } = await import('../app/src/ui/os/screen.js');
  const targets = rows(3);
  assert.equal(pickActive({ hoverId: 'r1', focusId: 'r2', fallbackId: 'r0', targets }), 'r1');
  assert.equal(pickActive({ hoverId: null, focusId: 'r2', fallbackId: 'r0', targets }), 'r2');
  assert.equal(pickActive({ hoverId: null, focusId: null, fallbackId: 'r2', targets }), 'r2');
});

test('a hovered row gone from the targets gives the lock to focus, or to the fallback', async () => {
  const { pickActive } = await import('../app/src/ui/os/screen.js');
  // Three rows; row 2 (r1) is hovered, then it leaves the list with no pointerout and the targets are set again.
  const after = rows(3).filter((t) => t.id !== 'r1');
  assert.equal(pickActive({ hoverId: 'r1', focusId: null, fallbackId: undefined, targets: after }), 'r0');
  assert.equal(pickActive({ hoverId: 'r1', focusId: 'r2', fallbackId: undefined, targets: after }), 'r2');
});

test('no fallback named is the first target; a fallback not among the targets is the first too', async () => {
  const { pickActive } = await import('../app/src/ui/os/screen.js');
  const targets = rows(3);
  assert.equal(pickActive({ hoverId: null, focusId: null, fallbackId: undefined, targets }), 'r0');
  assert.equal(pickActive({ hoverId: null, focusId: null, fallbackId: 'gone', targets }), 'r0');
});

test('an explicit null fallback is no lock at all, and no targets is no lock', async () => {
  const { pickActive } = await import('../app/src/ui/os/screen.js');
  assert.equal(pickActive({ hoverId: null, focusId: null, fallbackId: null, targets: rows(3) }), null);
  assert.equal(pickActive({ hoverId: 'r0', focusId: null, fallbackId: undefined, targets: [] }), null);
  assert.equal(pickActive({ hoverId: null, focusId: null, fallbackId: 'r0', targets: [] }), null);
});

test('rowOf: an alias carrying a target aims at the row of the same id, never at itself while the row stands', async () => {
  const { rowOf } = await import('../app/src/ui/os/screen.js');
  const el = (target: string, alias = false) => ({ dataset: { target }, hasAttribute: (a: string) => alias && a === 'data-alias' });
  const seg = el('firm:kiln', true);
  const row = el('firm:kiln');
  const other = el('firm:quickset');
  const list = { querySelectorAll: () => [seg, other, row] } as unknown as HTMLElement;
  assert.equal(rowOf(list, 'firm:kiln'), row, 'the row, though the alias comes first');
  assert.equal(rowOf(list, 'firm:quickset'), other, 'no alias: the first match, as before');
  const onlyAlias = { querySelectorAll: () => [seg] } as unknown as HTMLElement;
  assert.equal(rowOf(onlyAlias, 'firm:kiln'), seg, 'an id with only its alias falls back to the alias');
  assert.equal(rowOf(list, 'firm:none'), null);
});
