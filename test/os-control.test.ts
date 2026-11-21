/**
 * The shaped control (app/src/ui/os/control.ts): osKey builds a key in one of
 * four weights, and weighKey dresses an existing button or link in place,
 * keeping its listeners. Run against a small stand-in for the DOM.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { readFileSync } from 'node:fs';

import { osField, osKey, osRadios, osSwitch, weighKey, WEIGHTS, type Weight } from '../app/src/ui/os/control.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Just enough of an element for control.ts. */
class Fake {
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: Fake[] = [];
  readonly listeners = new Map<string, Array<(e: FakeEvent) => void>>();
  parent: Fake | null = null;
  text = '';
  type = '';
  id = '';
  htmlFor = '';
  tabIndex = -1;
  readonly classes = new Set<string>();
  readonly classList = {
    add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
    remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
    contains: (c: string) => this.classes.has(c),
  };
  constructor(
    readonly tagName: string,
    readonly namespaceURI: string = 'http://www.w3.org/1999/xhtml',
  ) {}
  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(v: string) {
    this.classes.clear();
    for (const c of v.split(/\s+/).filter(Boolean)) this.classes.add(c);
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.children.length = 0;
    this.text = v;
  }
  setAttribute(k: string, v: string): void {
    // As in the DOM, the class attribute is the class list.
    if (k === 'class') this.className = String(v);
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  focus(): void {
    (globalThis as unknown as G).document = { ...(globalThis as unknown as { document: object }).document, activeElement: this };
  }
  append(...n: Fake[]): void {
    for (const c of n) {
      c.remove();
      c.parent = this;
      this.children.push(c);
    }
  }
  prepend(...n: Fake[]): void {
    for (const c of [...n].reverse()) {
      c.remove();
      c.parent = this;
      this.children.unshift(c);
    }
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: (e: FakeEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  /** Dispatches to this node, then bubbles to its ancestors, as the DOM does. Returns the event. */
  dispatch(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const e: FakeEvent = { type, key: '', repeat: false, target: this, defaultPrevented: false, preventDefault: () => (e.defaultPrevented = true), ...init };
    for (let n: Fake | null = this; n; n = n.parent) for (const fn of n.listeners.get(type) ?? []) fn(e);
    return e;
  }
  click(): void {
    this.dispatch('click');
  }
  /** A key pressed on this node, as a browser does: keydown, then, on a button not held back, the click its key makes. */
  press(key: string): void {
    const down = this.dispatch('keydown', { key });
    const up = this.dispatch('keyup', { key });
    if (this.tagName !== 'button') return;
    if (key === 'Enter' && !down.defaultPrevented) this.click();
    if (key === ' ' && !down.defaultPrevented && !up.defaultPrevented) this.click();
  }
  /** Every descendant, depth first. */
  all(): Fake[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  find(cls: string): Fake[] {
    return this.all().filter((c) => c.classes.has(cls));
  }
}

type G = Record<string, unknown>;
interface FakeEvent {
  type: string;
  key: string;
  repeat: boolean;
  target: Fake;
  defaultPrevented: boolean;
  preventDefault(): void;
}
const g = globalThis as unknown as G;
const saved = g.document;
beforeEach(() => {
  g.document = {
    createElement: (tag: string) => new Fake(tag),
    createElementNS: (ns: string, tag: string) => new Fake(tag, ns),
  };
});
afterEach(() => {
  g.document = saved;
});

const asFake = (n: unknown): Fake => n as Fake;

test('there are four weights, lightest to heaviest', () => {
  assert.deepEqual([...WEIGHTS], ['look', 'decide', 'spend', 'grant']);
});

test('osKey is a type="button" key with its weight, its label and its click', () => {
  for (const w of WEIGHTS) {
    let hits = 0;
    const k = asFake(osKey('Fly there', w, () => hits++, { className: 'brief-act' }));
    assert.equal(k.tagName, 'button');
    assert.equal(k.type, 'button');
    assert.equal(k.dataset.weight, w);
    for (const c of ['os-key', 'os-focus', 'brief-act']) assert.ok(k.classList.contains(c), `${w} key lacks ${c}`);
    assert.equal(k.find('os-key-label')[0]?.textContent, 'Fly there');
    k.click();
    assert.equal(hits, 1);
  }
});

test('every key has a reticle of four ticks, hidden from the reader', () => {
  for (const w of WEIGHTS) {
    const k = asFake(osKey('Post', w, () => {}));
    const ret = k.find('os-key-ret');
    assert.equal(ret.length, 1, `${w} has one reticle`);
    assert.equal(ret[0].getAttribute('aria-hidden'), 'true');
    assert.equal(ret[0].find('os-key-tick').length, 4);
    // The reticle adds no words to the key's name.
    assert.equal(ret[0].textContent, '');
  }
});

test('a sum sits in its own window, as text, and is part of the name', () => {
  const k = asFake(osKey('Post', 'spend', () => {}, { sum: '60 cr' }));
  const sum = k.find('os-sum');
  assert.equal(sum.length, 1);
  assert.equal(sum[0].textContent, '60 cr');
  assert.match(k.textContent, /Post.*60 cr/);
  assert.equal(asFake(osKey('Post', 'spend', () => {})).find('os-sum').length, 0);
});

test('only the grant carries the seal, an SVG built in its namespace', () => {
  for (const w of WEIGHTS) {
    const seals = asFake(osKey('Let it act here', w, () => {})).find('os-seal');
    if (w !== 'grant') {
      assert.equal(seals.length, 0, `${w} has a seal`);
      continue;
    }
    assert.equal(seals.length, 1);
    assert.equal(seals[0].tagName, 'svg');
    assert.equal(seals[0].namespaceURI, SVG);
    assert.equal(seals[0].getAttribute('aria-hidden'), 'true');
    assert.ok(seals[0].all().every((c) => c.namespaceURI === SVG), 'every part of the seal is SVG');
    assert.ok(seals[0].find('os-seal-spin').length === 1, 'the seal has a turning ring');
  }
});

test('weighKey dresses a button in place and keeps its listener and its words', () => {
  const b = new Fake('button');
  b.className = 'textbtn brief-act';
  b.textContent = 'Retry';
  let hits = 0;
  b.addEventListener('click', () => hits++);
  const out = asFake(weighKey(b as unknown as HTMLElement, 'spend', '4.10 cr'));
  assert.equal(out, b, 'the same node comes back');
  assert.equal(b.dataset.weight, 'spend');
  for (const c of ['textbtn', 'brief-act', 'os-key', 'os-focus']) assert.ok(b.classList.contains(c), `lacks ${c}`);
  assert.equal(b.find('os-sum')[0]?.textContent, '4.10 cr');
  assert.match(b.textContent, /^Retry4\.10 cr$/);
  b.click();
  assert.equal(hits, 1);
});

test('weighKey dresses a link without making it a button', () => {
  const a = new Fake('a');
  a.textContent = 'Open PR';
  weighKey(a as unknown as HTMLElement, 'look');
  assert.equal(a.dataset.weight, 'look');
  assert.equal(a.type, '', 'a link gets no type');
  assert.ok(a.classList.contains('os-key'));
  assert.equal(a.textContent, 'Open PR');
});

test('weighing again replaces the dressing rather than adding to it', () => {
  const b = new Fake('button');
  b.textContent = 'Let it act here';
  const steps: Array<[Weight, string | undefined]> = [
    ['grant', undefined],
    ['spend', '60 cr'],
    ['spend', '30 cr'],
    ['decide', undefined],
  ];
  for (const [w, sum] of steps) {
    weighKey(b as unknown as HTMLElement, w, sum);
    assert.equal(b.dataset.weight, w);
    assert.equal(b.find('os-key-ret').length, 1, `${w}: one reticle`);
    assert.equal(b.find('os-seal').length, w === 'grant' ? 1 : 0, `${w}: seal`);
    assert.deepEqual(
      b.find('os-sum').map((s) => s.textContent),
      sum ? [sum] : [],
      `${w}: sum`,
    );
  }
  assert.equal(b.textContent, 'Let it act here');
});

// ---------------------------------------------------------------- the switch, the field and the radios (Stage 4, Task 3)

test('osSwitch is a type="button" role=switch with its class, its name and its weight', () => {
  for (const w of WEIGHTS) {
    const sw = osSwitch('connect', 'Connect harbor-ledger', w, () => {});
    const b = asFake(sw.el);
    assert.equal(b.tagName, 'button');
    assert.equal(b.type, 'button');
    assert.equal(b.getAttribute('role'), 'switch');
    assert.equal(b.getAttribute('aria-label'), 'Connect harbor-ledger');
    assert.equal(b.dataset.weight, w);
    for (const c of ['os-switch', 'connect', 'os-focus']) assert.ok(b.classList.contains(c), `${w} switch lacks ${c}`);
    assert.equal(b.getAttribute('aria-checked'), 'false');
    assert.equal(sw.on, false);
  }
});

test('a click and Space each flip the switch once, and aria-checked follows', () => {
  const seen: boolean[] = [];
  const sw = osSwitch('market', 'Market', 'decide', (on) => seen.push(on));
  const b = asFake(sw.el);
  b.click();
  assert.equal(b.getAttribute('aria-checked'), 'true');
  assert.equal(sw.on, true);
  b.press(' ');
  assert.equal(b.getAttribute('aria-checked'), 'false');
  b.press('Enter');
  assert.equal(b.getAttribute('aria-checked'), 'true');
  assert.deepEqual(seen, [true, false, true]);
});

test('three flips inside 300 ms call onChange three times and end in the last state, aria-checked true at every step', () => {
  const seen: boolean[] = [];
  const sw = osSwitch('push', 'Push', 'grant', (on) => seen.push(on));
  const b = asFake(sw.el);
  const t0 = Date.now();
  const steps: string[] = [];
  for (const press of [() => b.click(), () => b.press(' '), () => b.click()]) {
    press();
    steps.push(b.getAttribute('aria-checked') ?? '');
    assert.equal(String(sw.on), b.getAttribute('aria-checked'), 'aria-checked tells the truth');
  }
  assert.ok(Date.now() - t0 < 300);
  assert.deepEqual(seen, [true, false, true]);
  assert.deepEqual(steps, ['true', 'false', 'true']);
  assert.equal(sw.on, true);
});

test('set moves the switch without calling onChange', () => {
  let calls = 0;
  const sw = osSwitch('connect', 'Connect', 'spend', () => calls++);
  sw.set(true);
  assert.equal(asFake(sw.el).getAttribute('aria-checked'), 'true');
  assert.equal(sw.on, true);
  assert.equal(calls, 0);
});

test('a disabled switch says so, stays focusable, and ignores clicks and keys', () => {
  let calls = 0;
  const sw = osSwitch('connect', 'Connect', 'spend', () => calls++);
  const b = asFake(sw.el);
  sw.setDisabled(true);
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(b.hasAttribute('disabled'), false, 'it stays in the tab order');
  b.click();
  b.press(' ');
  b.press('Enter');
  assert.equal(calls, 0);
  assert.equal(b.getAttribute('aria-checked'), 'false');
  sw.setDisabled(false);
  assert.equal(b.getAttribute('aria-disabled'), null);
  b.click();
  assert.equal(calls, 1);
});

test('the switch adds no words to its name: its parts are hidden from the reader', () => {
  const b = asFake(osSwitch('connect', 'Connect', 'look', () => {}).el);
  for (const c of b.children) assert.equal(c.getAttribute('aria-hidden'), 'true', `${c.className} is read`);
});

/** control.css's rules as [selector, body], comments and keyframe steps left out. */
const CONTROL_CSS = readFileSync(new URL('../app/src/ui/os/control.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const FIELD_CSS = readFileSync(new URL('../app/src/ui/os/field.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const cssRules = (sheet: string): Array<[string, string]> =>
  [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m): [string, string] => [m[1].trim(), m[2]]).filter(([sel]) => !/^(from|to|\d+%)/.test(sel));
const REDDISH = /var\(--os-(?:red|fail)(?:-rgb)?\)/;

test('only a grant switch, and only while on, is red', () => {
  const sw = cssRules(CONTROL_CSS).filter(([sel]) => sel.includes('.os-switch'));
  assert.ok(sw.length > 0, 'control.css draws the switch');
  let grantOn = false;
  for (const [sel, body] of sw) {
    if (!REDDISH.test(body)) continue;
    for (const s of sel.split(',').map((x) => x.trim())) {
      assert.ok(s.includes("[data-weight='grant']") && s.includes("[aria-checked='true']"), `control.css ${s} draws a switch red that is not a grant switch that is on`);
    }
    grantOn = true;
  }
  assert.ok(grantOn, 'the grant switch is red while on');
  // Each other weight has its own on-state ink.
  for (const w of ['look', 'decide', 'spend']) {
    assert.ok(
      sw.some(([sel]) => sel.includes(`[data-weight='${w}']`)),
      `control.css has no ${w} switch`,
    );
  }
  // The field and the radios are never red.
  for (const [sel, body] of cssRules(FIELD_CSS)) assert.ok(!REDDISH.test(body), `field.css ${sel} is red`);
});

test('osRadios is a labelled radiogroup with one tab stop, on the checked choice', () => {
  const r = osRadios('Tier', [
    { value: 'quick', text: 'Quick', sum: '20 cr' },
    { value: 'standard', text: 'Standard', sum: '60 cr' },
    { value: 'deep', text: 'Deep', sum: '140 cr' },
  ], 'standard', () => {}, 'tier-pick');
  const root = asFake(r.root);
  const group = root.all().find((n) => n.getAttribute('role') === 'radiogroup') ?? (root.getAttribute('role') === 'radiogroup' ? root : undefined);
  assert.ok(group, 'there is a radiogroup');
  assert.ok(root.classList.contains('tier-pick'));
  assert.ok(group.getAttribute('aria-label') === 'Tier' || group.getAttribute('aria-labelledby'), 'the group is named');
  const radios = root.all().filter((n) => n.getAttribute('role') === 'radio');
  assert.equal(radios.length, 3);
  assert.deepEqual(radios.map((n) => n.getAttribute('aria-checked')), ['false', 'true', 'false']);
  assert.deepEqual(radios.map((n) => n.tabIndex), [-1, 0, -1]);
  for (const n of radios) assert.equal(n.find('os-key-ret').length, 1, 'each segment is a reticle segment');
});

test("each choice's sum is in its name", () => {
  const r = osRadios('Tier', [
    { value: 'quick', text: 'Quick', sum: '20 cr' },
    { value: 'any', text: 'Any' },
  ], 'quick', () => {});
  const radios = asFake(r.root).all().filter((n) => n.getAttribute('role') === 'radio');
  assert.match(radios[0].getAttribute('aria-label') ?? '', /Quick.*20 cr/);
  assert.equal(radios[1].getAttribute('aria-label') ?? radios[1].textContent, 'Any');
});

test('arrow keys move both the check and the focus, wrapping, and pick each', () => {
  const picked: string[] = [];
  const r = osRadios('Show', [
    { value: 'all', text: 'All' },
    { value: 'open', text: 'Open' },
    { value: 'mine', text: 'Mine' },
  ], 'all', (v) => picked.push(v));
  const radios = asFake(r.root).all().filter((n) => n.getAttribute('role') === 'radio');
  const doc = (): { activeElement?: unknown } => (globalThis as unknown as { document: { activeElement?: unknown } }).document;
  radios[0].press('ArrowRight');
  assert.equal(doc().activeElement, radios[1]);
  assert.deepEqual(radios.map((n) => n.getAttribute('aria-checked')), ['false', 'true', 'false']);
  radios[1].press('ArrowDown');
  assert.equal(doc().activeElement, radios[2]);
  radios[2].press('ArrowRight');
  assert.equal(doc().activeElement, radios[0], 'it wraps');
  radios[0].press('ArrowLeft');
  assert.equal(doc().activeElement, radios[2]);
  assert.deepEqual(radios.map((n) => n.tabIndex), [-1, -1, 0]);
  assert.deepEqual(picked, ['open', 'mine', 'all', 'mine']);
  // A click picks too.
  radios[1].click();
  assert.deepEqual(picked, ['open', 'mine', 'all', 'mine', 'open']);
  assert.equal(radios[1].getAttribute('aria-checked'), 'true');
});

test('set checks a choice without calling onPick; disable holds the group', () => {
  let calls = 0;
  const r = osRadios('Show', [
    { value: 'all', text: 'All' },
    { value: 'open', text: 'Open' },
  ], 'all', () => calls++);
  const radios = asFake(r.root).all().filter((n) => n.getAttribute('role') === 'radio');
  r.set('open');
  assert.deepEqual(radios.map((n) => n.getAttribute('aria-checked')), ['false', 'true']);
  assert.equal(calls, 0);
  r.disable(true);
  radios[0].click();
  radios[1].press('ArrowRight');
  assert.equal(calls, 0);
  assert.equal(radios[1].getAttribute('aria-checked'), 'true');
  for (const n of radios) assert.equal(n.getAttribute('aria-disabled'), 'true');
  r.disable(false);
  radios[0].click();
  assert.equal(calls, 1);
});

test('osField puts a real label for its control above it', () => {
  const input = new Fake('input');
  const f = asFake(osField(input as unknown as HTMLInputElement, 'Budget, in credits'));
  const label = f.all().find((n) => n.tagName === 'label');
  assert.ok(label, 'there is a <label>');
  assert.equal(label.textContent, 'Budget, in credits');
  assert.ok(input.id, 'the control has an id');
  assert.equal(label.htmlFor, input.id);
  assert.ok(f.all().includes(input), 'the control is inside the field');
  assert.ok(f.all().indexOf(label) < f.all().indexOf(input), 'the label stands above');
  assert.ok(input.classList.contains('os-field-control'));
  // An id the caller set is kept.
  const sel = new Fake('select');
  sel.id = 'job-tier';
  const g = asFake(osField(sel as unknown as HTMLSelectElement, 'Tier'));
  assert.equal(g.all().find((n) => n.tagName === 'label')?.htmlFor, 'job-tier');
  assert.equal(sel.id, 'job-tier');
  // Two fields never share an id.
  const a = new Fake('textarea');
  const b = new Fake('textarea');
  osField(a as unknown as HTMLTextAreaElement, 'One');
  osField(b as unknown as HTMLTextAreaElement, 'Two');
  assert.notEqual(a.id, b.id);
});

test('a busy switch still flips: latestWins marks it busy while a request is out, and the last choice must win (Review Focus 3)', () => {
  const seen: boolean[] = [];
  const sw = osSwitch('connect', 'Connect', 'spend', (on) => seen.push(on));
  const b = asFake(sw.el);
  b.click();
  // What markBusy does while the first request is in flight.
  b.setAttribute('aria-busy', 'true');
  b.click();
  b.press(' ');
  assert.deepEqual(seen, [true, false, true], 'every flip reaches latestWins, so the last one is sent');
  assert.equal(b.getAttribute('aria-checked'), 'true');
  b.click();
  assert.equal(b.getAttribute('aria-checked'), 'false', 'on then off while busy ends off');
});
