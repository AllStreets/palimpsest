/**
 * The page shell (app/src/ui/os/page.ts, screens redesign stage 5, Task 14): a page is a screen with a trail over
 * its title and a subject of its own. With no row hovered or focused the lock is the subject; a hovered row takes
 * it; with the subject taken off and no rows there is no lock (preflight F2: the subject is a target of its own,
 * so an explicit null keeps meaning none). The trail's steps are set as text, never as markup.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { pageTargets, setTrail, SUBJECT_TARGET } from '../app/src/ui/os/page.js';
import type { PinTarget } from '../app/src/ui/os/pins.js';
import { pickActive, rowOf } from '../app/src/ui/os/screen.js';

const row = (id: string, at: string, n: number): PinTarget => ({ id, n, at, name: id, figure: '', tone: 'quiet' });
const rows = [row('run:1', 'floor:a/b#f-1', 1), row('run:2', 'floor:a/b#f-2', 2)];
const subject = { at: 'firm:quickset', name: 'Quickset' };

/** The lock as the shell picks it, over the page's targets. */
function lockOf(o: { rows: PinTarget[]; subject: { at: string; name: string } | null; hoverId?: string | null; focusId?: string | null; fallback?: string | null }): { id: string | null; at: string | null } {
  const p = pageTargets(o.rows, o.subject, o.fallback);
  const id = pickActive({ hoverId: o.hoverId ?? null, focusId: o.focusId ?? null, fallbackId: p.fallback, targets: p.targets });
  return { id, at: p.targets.find((t) => t.id === id)?.at ?? null };
}

test('with no row hovered or focused, the lock is the page’s subject', () => {
  const lock = lockOf({ rows, subject });
  assert.equal(lock.id, SUBJECT_TARGET);
  assert.equal(lock.at, 'firm:quickset');
  // With no rows at all, the subject still locks.
  assert.equal(lockOf({ rows: [], subject }).at, 'firm:quickset');
});

test('the subject is a target of its own: its pin carries the page’s name and its kind’s mark, after the rows', () => {
  const { targets } = pageTargets(rows, subject);
  assert.deepEqual(targets.map((t) => t.id), ['run:1', 'run:2', SUBJECT_TARGET]);
  const s = targets.at(-1)!;
  assert.equal(s.name, 'Quickset');
  assert.equal(s.mark, 'FM');
  assert.equal(s.tone, 'quiet');
  assert.equal(pageTargets([], { at: 'repo:a/b', name: 'b' }).targets[0].mark, 'RP');
  assert.equal(pageTargets([], { at: 'agent:ola', name: 'Ola' }).targets[0].mark, 'AG');
  assert.equal(pageTargets([], { at: 'floor:a/b#f-1', name: 'x' }).targets[0].mark, 'JB');
});

test('a row that stands on the subject carries it: no second target, and that row is the fallback', () => {
  const own = [row('floor', 'floor:a/b#f-1', 1), row('other', 'repo:a/b', 2)];
  const p = pageTargets(own, { at: 'floor:a/b#f-1', name: 'x' });
  assert.deepEqual(p.targets.map((t) => t.id), ['floor', 'other']);
  assert.equal(p.fallback, 'floor');
  assert.equal(lockOf({ rows: own, subject: { at: 'floor:a/b#f-1', name: 'x' } }).id, 'floor');
});

test('hovering a row moves the lock to it, and focus holds it after', () => {
  assert.equal(lockOf({ rows, subject, hoverId: 'run:2' }).id, 'run:2');
  assert.equal(lockOf({ rows, subject, focusId: 'run:1' }).id, 'run:1');
  assert.equal(lockOf({ rows, subject, hoverId: 'run:2', focusId: 'run:1' }).id, 'run:2');
  // A row gone from the list lets go: back to the subject.
  assert.equal(lockOf({ rows, subject, hoverId: 'run:9' }).id, SUBJECT_TARGET);
});

test('setSubject(null) with no rows gives no lock, and with rows none until one is aimed at', () => {
  assert.deepEqual(lockOf({ rows: [], subject: null }), { id: null, at: null });
  assert.equal(lockOf({ rows, subject: null }).id, null);
  assert.equal(lockOf({ rows, subject: null, hoverId: 'run:1' }).id, 'run:1');
});

test('an explicit fallback still binds: null is no lock, an id is that row', () => {
  assert.equal(lockOf({ rows, subject, fallback: null }).id, null);
  assert.equal(lockOf({ rows, subject, fallback: 'run:2' }).id, 'run:2');
});

// ---------------------------------------------------------------- the trail, and rowOf, against a small stand-in DOM

class Node0 {
  readonly children: Node0[] = [];
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  parent: Node0 | null = null;
  className = '';
  text = '';
  href = '';
  hidden = false;
  constructor(readonly tagName: string) {}
  get parentElement(): Node0 | null {
    return this.parent;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.children.length = 0;
    this.text = v;
  }
  append(...ns: Array<Node0 | string>): void {
    for (const n of ns) {
      const c = typeof n === 'string' ? Object.assign(new Node0('#text'), { text: n }) : n;
      c.parent = this;
      this.children.push(c);
    }
  }
  replaceChildren(...ns: Node0[]): void {
    this.children.length = 0;
    this.append(...ns);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  get innerHTML(): string {
    throw new Error('the trail never reads or writes markup');
  }
  set innerHTML(_: string) {
    throw new Error('the trail never reads or writes markup');
  }
  /** Every element under this one, in order, that carries data-target (the only selector rowOf asks). */
  querySelectorAll(sel: string): Node0[] {
    assert.equal(sel, '[data-target]');
    const out: Node0[] = [];
    const walk = (n: Node0): void => {
      for (const c of n.children) {
        if (c.dataset.target !== undefined) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

const g = globalThis as unknown as { document?: unknown };
let saved: unknown;
beforeEach(() => {
  saved = g.document;
  g.document = { createElement: (t: string) => new Node0(t) };
});
afterEach(() => {
  g.document = saved;
});

test('the trail’s steps are set as text: each but the last a link, separated, and a hostile name stays text', () => {
  const trail = new Node0('nav');
  const hostile = '<img src=x onerror=alert(1)>';
  setTrail(trail as unknown as HTMLElement, [
    ['Repos', '#/repos'],
    ['harbor-ledger', '#/repos/tidewater/harbor-ledger'],
    [hostile, null],
  ]);
  const parts = trail.children.map((c) => [c.tagName, c.className, c.textContent, c.href]);
  assert.deepEqual(parts, [
    ['a', 'detail-trail-link', 'Repos', '#/repos'],
    ['span', 'detail-trail-sep', '/', ''],
    ['a', 'detail-trail-link', 'harbor-ledger', '#/repos/tidewater/harbor-ledger'],
    ['span', 'detail-trail-sep', '/', ''],
    ['span', 'detail-trail-here', hostile, ''],
  ]);
  assert.equal(trail.textContent, `Repos/harbor-ledger/${hostile}`);
  // The same steps again write nothing: the trail is rebuilt only when it changes.
  const first = trail.children[0];
  setTrail(trail as unknown as HTMLElement, [
    ['Repos', '#/repos'],
    ['harbor-ledger', '#/repos/tidewater/harbor-ledger'],
    [hostile, null],
  ]);
  assert.equal(trail.children[0], first);
});

test('rowOf skips a row under a hidden ancestor (the shell’s rule): a page’s row wins over a hidden list’s row of the same id', () => {
  const list = new Node0('div');
  const ledger = new Node0('div');
  ledger.hidden = true;
  const hiddenRow = new Node0('li');
  hiddenRow.dataset.target = 'campus:dome';
  ledger.append(hiddenRow);
  const pageHost = new Node0('div');
  const shown = new Node0('li');
  shown.dataset.target = 'campus:dome';
  pageHost.append(shown);
  list.append(ledger, pageHost);
  assert.equal(rowOf(list as unknown as HTMLElement, 'campus:dome'), shown);
  // A row hidden itself is no row either; with only hidden rows there is none.
  pageHost.hidden = true;
  assert.equal(rowOf(list as unknown as HTMLElement, 'campus:dome'), null);
});

test('a subject may carry its own tag (Task 16): the job page names its repo pin by the repo, with a figure', () => {
  const { targets } = pageTargets([], { at: 'repo:tidewater/harbor-ledger', name: 'harbor-ledger', figure: 'working' });
  assert.equal(targets[0].name, 'harbor-ledger');
  assert.equal(targets[0].figure, 'working');
  assert.equal(pageTargets([], { at: 'repo:a/b', name: 'b' }).targets[0].figure, '');
});
