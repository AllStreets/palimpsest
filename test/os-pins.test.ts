/**
 * The city pins and the lock-on (app/src/ui/os/pins.ts, Task 10), run against a small stand-in for the DOM and a
 * real camera: show and hide are idempotent and leave no hook behind, the plates hand over by an attribute, one
 * pin stands per district (numbered where items wait, quiet elsewhere), a district not standing gets no pin, a
 * null frame is skipped, red is the grant's and the lock's alone, and the leader is routed only when what it
 * avoids moves.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import * as THREE from 'three';

import { tagCustomProperties } from '../app/src/ui/os/pin-layout.js';
import { createPins, suspendPins, type OsCity, type PinTarget } from '../app/src/ui/os/pins.js';
import { parseSubject } from '../app/src/ui/os/subject.js';

type Listener = (e?: unknown) => void;

/** Just enough of an element for pins.ts. */
class Fake {
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: Fake[] = [];
  readonly listeners = new Map<string, Listener[]>();
  readonly props = new Map<string, string>();
  readonly style = {
    transform: '',
    setProperty: (k: string, v: string) => void this.props.set(k, v),
    removeProperty: (k: string) => void this.props.delete(k),
  };
  parent: Fake | null = null;
  text = '';
  hidden = false;
  tabIndex = -1;
  /** What layout would say: set by the test. */
  offsetWidth = 120;
  offsetHeight = 34;
  offsetLeft = 0;
  offsetTop = 70;
  rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  /** Every setAttribute('d', ...) this element took, so a test can count reroutes. */
  dWrites = 0;
  readonly classes = new Set<string>();
  readonly classList = {
    add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
    remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on?: boolean) => {
      const want = on ?? !this.classes.has(c);
      if (want) this.classes.add(c);
      else this.classes.delete(c);
      return want;
    },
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
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.text = v;
  }
  get isConnected(): boolean {
    let n: Fake | null = this;
    while (n.parent) n = n.parent;
    return n === body;
  }
  setAttribute(k: string, v: string): void {
    if (k === 'class') this.className = String(v);
    if (k === 'd') this.dWrites++;
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  append(...n: Array<Fake | string>): void {
    for (const c of n) {
      if (typeof c === 'string') {
        this.text += c;
        continue;
      }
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
  replaceChildren(...n: Fake[]): void {
    for (const c of [...this.children]) c.remove();
    this.append(...n);
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  getBoundingClientRect(): Fake['rect'] {
    return this.rect;
  }
  all(): Fake[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  find(cls: string): Fake[] {
    return this.all().filter((c) => c.classes.has(cls));
  }
}

let body: Fake;
let html: Fake;
let win: Fake & { innerWidth: number; innerHeight: number };

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const saved = { document: g.document, window: g.window };
beforeEach(() => {
  body = new Fake('body');
  html = new Fake('html');
  win = Object.assign(new Fake('window'), { innerWidth: 1440, innerHeight: 900 });
  g.document = {
    createElement: (tag: string) => new Fake(tag),
    createElementNS: (ns: string, tag: string) => new Fake(tag, ns),
    documentElement: html,
  };
  g.window = win;
});
afterEach(() => {
  g.document = saved.document;
  g.window = saved.window;
});

/**
 * A city of towers along the x axis, seen from the south, its hooks run by hand. A floor stands on its repo's tower,
 * and `extra` places other subjects (a firm's tower, an agent's) by key: null there is a subject that cannot be placed.
 */
function makeCity(towers: Record<string, number | null>, extra: Record<string, number | null> = {}): OsCity & { hooks: Set<() => void>; frame(n?: number): void; frames: Map<string, number> } {
  const camera = new THREE.PerspectiveCamera(50, 1440 / 900, 1, 5000);
  camera.position.set(0, 200, 900);
  camera.lookAt(0, 60, 0);
  camera.updateMatrixWorld();
  const hooks = new Set<() => void>();
  const frames = new Map<string, number>();
  const tower = (x: number | null | undefined, y = 60, h = 120) => (x === undefined || x === null ? null : { center: new THREE.Vector3(x, y, 0), width: 30, height: h });
  return {
    camera,
    hooks,
    frames,
    hold: () => {},
    frameOf(at) {
      frames.set(at, (frames.get(at) ?? 0) + 1);
      if (at in extra) return tower(extra[at]);
      const s = parseSubject(at);
      if (s?.kind === 'repo') return tower(towers[s.repo]);
      if (s?.kind === 'floor') return tower(towers[s.repo], 90, 8);
      return null;
    },
    onFrame(fn) {
      hooks.add(fn);
      return () => hooks.delete(fn);
    },
    standing: () => Object.keys(towers).map((r) => `repo:${r}`),
    frame(n = 1) {
      for (let i = 0; i < n; i++) for (const fn of [...hooks]) fn();
    },
  };
}

/** The panel and its list: the panel's right edge at 560, the list from 120 to 860. */
function makeHost(): { parent: Fake; panel: Fake; scroller: Fake } {
  const parent = new Fake('div');
  body.append(parent);
  const panel = new Fake('section');
  panel.offsetLeft = 0;
  panel.offsetWidth = 560;
  const scroller = new Fake('div');
  scroller.rect = { left: 0, top: 120, right: 560, bottom: 860, width: 560, height: 740 };
  panel.append(scroller);
  parent.append(panel);
  return { parent, panel, scroller };
}

const row = (top: number, scroller: Fake): Fake => {
  const r = new Fake('li');
  r.rect = { left: 0, top, right: 560, bottom: top + 60, width: 560, height: 60 };
  scroller.append(r);
  return r;
};

const T = (id: string, n: number, repo: string, tone: PinTarget['tone'] = 'warn', name = repo.split('/')[1]): PinTarget => ({ id, n, at: `repo:${repo}`, name, figure: `${n}.00 cr`, tone });
/** A target on any subject, by its key. */
const S = (id: string, n: number, at: string, name: string, tone: PinTarget['tone'] = 'warn'): PinTarget => ({ id, n, at, name, figure: `${n}.00 cr`, tone });

const TOWERS = { 'a/one': -60, 'a/two': 120, 'a/three': 260, 'a/rebuilding': null };

function setup(towers: Record<string, number | null> = TOWERS, opts?: { quiet?: boolean; over?: boolean; paneLeft?: () => number; extra?: Record<string, number | null> }) {
  const city = makeCity(towers, opts?.extra);
  const host = makeHost();
  const o = opts?.quiet === undefined && opts?.over === undefined ? undefined : { ...(opts?.quiet === undefined ? {} : { quiet: opts.quiet }), ...(opts?.over ? { over: true } : {}), ...(opts?.paneLeft ? { paneLeft: opts.paneLeft } : {}) };
  const pins = createPins(host.parent as unknown as HTMLElement, host.panel as unknown as HTMLElement, host.scroller as unknown as HTMLElement, city, o);
  const root = host.parent.find('os-pins')[0];
  /** A pin by its subject's key. */
  const pinAt = (at: string): Fake | undefined => root.find('os-pin').find((p) => p.dataset.at === at);
  /** A district's pin, by its repo. */
  const pinOf = (repo: string): Fake | undefined => pinAt(`repo:${repo}`);
  return { city, host, pins, root, pinOf, pinAt };
}

test('show and hide are idempotent: one hook, one resize listener, the plates handed over and back', () => {
  const { city, pins } = setup();
  pins.show();
  pins.show();
  assert.equal(city.hooks.size, 1, 'a second show adds no second hook');
  assert.equal(win.listeners.get('resize')?.length, 1, 'one resize listener');
  assert.equal(html.dataset.osPins, 'on', 'the plates are told to fade');
  pins.hide();
  pins.hide();
  assert.equal(city.hooks.size, 0);
  assert.equal(win.listeners.get('resize')?.length, 0);
  assert.equal(html.dataset.osPins, undefined, 'the plates come back');
  for (let i = 0; i < 5; i++) {
    pins.show();
    pins.hide();
  }
  assert.equal(city.hooks.size, 0, 'five opens and closes leave no hook');
  assert.equal(html.dataset.osPins, undefined);
});

test('the plates stay faded while any pins show', () => {
  const a = setup();
  const b = setup();
  a.pins.show();
  b.pins.show();
  a.pins.hide();
  assert.equal(html.dataset.osPins, 'on');
  b.pins.hide();
  assert.equal(html.dataset.osPins, undefined);
});

test('the tag offsets reach pins.css as custom properties on the root', () => {
  const { root } = setup();
  for (const [k, v] of Object.entries(tagCustomProperties())) assert.equal(root.props.get(k), v, k);
  assert.equal(root.getAttribute('aria-hidden'), 'true');
});

test('one pin per standing district: numbered where items wait, quiet elsewhere, none where nothing stands', () => {
  const { city, pins, root, pinOf } = setup();
  pins.setTargets([T('i5', 5, 'a/one'), T('i3', 3, 'a/one'), T('i4', 4, 'a/two', 'grant'), T('i9', 9, 'x/unbuilt')]);
  const all = root.find('os-pin');
  assert.deepEqual(all.map((p) => p.dataset.at).sort(), ['repo:a/one', 'repo:a/rebuilding', 'repo:a/three', 'repo:a/two']);
  assert.equal(pinOf('x/unbuilt'), undefined, 'a target whose district does not stand makes no pin');
  // A shared district shows its lowest number plus how many more, and its lowest item's name.
  assert.equal(pinOf('a/one')!.find('os-pin-n')[0].textContent, '03 +1');
  assert.equal(pinOf('a/one')!.find('os-pin-name')[0].textContent, 'one');
  assert.equal(pinOf('a/one')!.find('os-pin-fig')[0].textContent, '3.00 cr');
  // Quiet: never numbered.
  const quiet = pinOf('a/three')!;
  assert.ok(quiet.classList.contains('quiet'));
  assert.equal(quiet.find('os-pin-n').length, 0);
  assert.equal(quiet.find('os-pin-name')[0].textContent, 'three');
  // Red is the grant's: its pin alone carries the class.
  assert.ok(pinOf('a/two')!.classList.contains('grant'));
  assert.ok(!pinOf('a/one')!.classList.contains('grant'));
  assert.ok(!quiet.classList.contains('grant'));
  // The telemetry counts the items it tracks, once their towers are framed (stage 5 Task 1).
  pins.show();
  city.frame(3);
  assert.equal(root.find('os-pins-tele')[0].textContent, 'track 03');
});

test('names are set as text, never parsed', () => {
  const { pins, pinOf } = setup();
  pins.setTargets([T('i1', 1, 'a/one', 'ok', '<img src=x onerror=alert(1)>')]);
  const name = pinOf('a/one')!.find('os-pin-name')[0];
  assert.equal(name.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(name.children.length, 0);
});

test('frames: the pins stand on their towers, a null frame is skipped without a throw', () => {
  const { city, pins, pinOf } = setup();
  pins.setTargets([T('i1', 1, 'a/one'), T('i2', 2, 'a/two')]);
  pins.show();
  city.frame(3);
  assert.equal(city.hooks.size, 1, 'the hook did not throw and was not removed');
  assert.ok(pinOf('a/one')!.classList.contains('on'));
  assert.ok(pinOf('a/two')!.classList.contains('on'));
  assert.ok(!pinOf('a/rebuilding')!.classList.contains('on'), 'a district mid-rebuild has no frame and no pin on');
  assert.match(pinOf('a/one')!.style.transform, /^translate3d\(/);
});

test('frameOf is read again every 90 frames, not every frame', () => {
  const { city, pins } = setup();
  pins.setTargets([T('i1', 1, 'a/one')]);
  pins.show();
  city.frame(2);
  const first = city.frames.get('repo:a/one') ?? 0;
  city.frame(60);
  assert.equal(city.frames.get('repo:a/one'), first, 'no reads between refreshes');
  city.frame(40);
  assert.equal(city.frames.get('repo:a/one'), first + 1, 'one read at the next refresh');
});

test('the lock: amber on an item, red on the grant, its words as text, its brackets closing on each new lock', () => {
  const { city, host, pins, root, pinOf } = setup();
  pins.setTargets([T('i1', 1, 'a/one'), T('i2', 2, 'a/two', 'grant')]);
  pins.show();
  const r1 = row(200, host.scroller);
  pins.setActive('i1', r1 as unknown as HTMLElement);
  city.frame(3);
  const lock = root.find('os-lock')[0];
  assert.ok(lock.classList.contains('on'));
  assert.ok(!lock.classList.contains('grant'), 'an ordinary item locks in amber');
  assert.equal(lock.find('os-lock-n')[0].textContent, '01');
  assert.equal(lock.find('os-lock-name')[0].textContent, 'one');
  assert.ok(pinOf('a/one')!.classList.contains('locked'), 'the locked district\'s pin gives way to the lock');
  const acquired = [...lock.classes].filter((c) => c.startsWith('acquire'));
  assert.equal(acquired.length, 1);
  pins.setActive('i2', row(300, host.scroller) as unknown as HTMLElement);
  city.frame(2);
  assert.ok(lock.classList.contains('grant'), 'the grant locks in red');
  assert.equal(root.find('os-pins-lines')[0].classList.contains('grant'), true);
  const again = [...lock.classes].filter((c) => c.startsWith('acquire'));
  assert.equal(again.length, 1);
  assert.notEqual(again[0], acquired[0], 'the brackets close in again');
  // A shared district: the lock keeps the count its pin showed, so no item there goes unnumbered on the city.
  pins.setTargets([T('i1', 1, 'a/one'), T('i2', 2, 'a/two', 'grant'), T('i3', 3, 'a/one'), T('i4', 4, 'a/one')]);
  pins.setActive('i1', r1 as unknown as HTMLElement);
  city.frame(2);
  assert.equal(lock.find('os-lock-n')[0].textContent, '01 +2');
  pins.setActive('i2', row(300, host.scroller) as unknown as HTMLElement);
  city.frame(2);
  // Still: the same lock asked again does not restart them.
  pins.setActive('i2', row(300, host.scroller) as unknown as HTMLElement);
  assert.deepEqual([...lock.classes].filter((c) => c.startsWith('acquire')), again);
  pins.setActive(null, null);
  city.frame(1);
  assert.ok(!lock.classList.contains('on'));
});

test('the leader is routed only when what it avoids moves', () => {
  const { city, host, pins, root } = setup();
  pins.setTargets([T('i1', 1, 'a/two'), T('i2', 2, 'a/three')]);
  pins.show();
  const r = row(400, host.scroller);
  pins.setActive('i1', r as unknown as HTMLElement);
  city.frame(4);
  const leader = root.find('os-leader')[0];
  const lines = root.find('os-pins-lines')[0];
  assert.ok(lines.classList.contains('on'), 'the leader shows');
  const routed = leader.dWrites;
  assert.ok(routed >= 1);
  city.frame(30);
  assert.equal(leader.dWrites, routed, 'a still scene routes nothing more');
  // The list scrolls: the row moves, so the leader is routed again.
  r.rect = { ...r.rect, top: 460, bottom: 520 };
  host.scroller.fire('scroll');
  city.frame(1);
  assert.equal(leader.dWrites, routed + 1);
  // Scrolled out of the list: no leader, the lock stays.
  r.rect = { ...r.rect, top: 900, bottom: 960 };
  host.scroller.fire('scroll');
  city.frame(1);
  assert.ok(!lines.classList.contains('on'), 'no leader for a row out of view');
  assert.ok(root.find('os-lock')[0].classList.contains('on'), 'the lock stays');
});

test('without a city nothing hooks and the plates stay', () => {
  const host = makeHost();
  const pins = createPins(host.parent as unknown as HTMLElement, host.panel as unknown as HTMLElement, host.scroller as unknown as HTMLElement, undefined);
  pins.setTargets([T('i1', 1, 'a/one')]);
  pins.show();
  assert.equal(html.dataset.osPins, undefined);
  pins.hide();
});

/** The leader's drawn path as runs between its points (cut corners included). */
function runsOf(d: string): Array<[number, number, number, number]> {
  const pts = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const out: Array<[number, number, number, number]> = [];
  for (let i = 1; i < pts.length; i++) out.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]]);
  return out;
}
const crossesBox = (d: string, b: { left: number; top: number; right: number; bottom: number }): boolean =>
  runsOf(d).some(([ax, ay, bx, by]) => Math.max(ax, bx) >= b.left && Math.min(ax, bx) <= b.right && Math.max(ay, by) >= b.top && Math.min(ay, by) <= b.bottom);

/** The telemetry box set where the leader's first climb would run, out of the rail at x 562 and up. */
const TELE = { left: 590, top: 160, right: 660, bottom: 380, width: 70, height: 220 };

function teleSetup(withTele: boolean) {
  const s = setup();
  s.pins.setTargets([T('i1', 1, 'a/two')]);
  const tele = s.root.find('os-pins-tele')[0];
  if (withTele) tele.rect = TELE;
  s.pins.show();
  const r = row(400, s.host.scroller);
  s.pins.setActive('i1', r as unknown as HTMLElement);
  s.city.frame(4);
  const path = (): string => s.root.find('os-leader')[0].getAttribute('d') ?? '';
  return { ...s, path };
}

test('the leader keeps clear of the telemetry, after a resize that leaves the pane edge and after hide and show (fix round 1)', () => {
  // Without the telemetry in its way, the route climbs straight through where it stands: the test means something.
  const bare = teleSetup(false);
  assert.ok(crossesBox(bare.path(), TELE), `the free route ${bare.path()} should pass through the telemetry's place`);

  const s = teleSetup(true);
  assert.ok(s.path() && !crossesBox(s.path(), TELE), `the leader avoids the telemetry at first: ${s.path()}`);
  // A height-only resize: the pane's left edge stays where it was.
  win.innerHeight = 880;
  win.fire('resize');
  s.city.frame(4);
  assert.ok(s.path() && !crossesBox(s.path(), TELE), `after a resize that keeps the edge: ${s.path()}`);
  // Hide and show the same pins.
  s.pins.hide();
  s.pins.show();
  s.city.frame(4);
  assert.ok(s.path() && !crossesBox(s.path(), TELE), `after hide and show: ${s.path()}`);
});

test('subjects: two targets on one floor share a pin, and a floor and its district are two pins', () => {
  const { city, pins, root, pinAt, pinOf } = setup();
  pins.setTargets([S('j1', 1, 'floor:a/two#f-3', 'two, floor 3'), S('j2', 2, 'floor:a/two#f-3', 'two, floor 3'), T('j3', 3, 'a/two')]);
  pins.show();
  city.frame(3);
  const floor = pinAt('floor:a/two#f-3')!;
  assert.ok(floor, 'the floor has a pin');
  assert.equal(root.find('os-pin').filter((p) => p.dataset.at === 'floor:a/two#f-3').length, 1, 'one pin for the floor');
  assert.equal(floor.find('os-pin-n')[0].textContent, '01 +1');
  // The name is the target's own, never the key's.
  assert.equal(floor.find('os-pin-name')[0].textContent, 'two, floor 3');
  assert.ok(floor.classList.contains('on'));
  assert.ok(pinOf('a/two') && pinOf('a/two') !== floor, 'the district keeps a pin of its own');
  assert.equal(pinOf('a/two')!.find('os-pin-n')[0].textContent, '03');
  assert.equal(root.find('os-pins-tele')[0].textContent, 'track 03');
});

test('a firm and an agent pin on their towers; a subject that cannot be placed gets no pin, lock or leader (Review Focus 1)', () => {
  const extra = { 'firm:quickset': 180, 'agent:ola-bergstrom': 400, 'firm:bankrupt': null, 'agent:gone': null };
  const { city, host, pins, root, pinAt } = setup(TOWERS, { extra });
  pins.setTargets([S('f1', 1, 'firm:quickset', 'Quickset'), S('a1', 2, 'agent:ola-bergstrom', 'Ola'), S('f2', 3, 'firm:bankrupt', 'Broke'), S('a2', 4, 'agent:gone', 'Gone'), S('x', 5, 'floor:x/unbuilt#f-1', 'unbuilt'), S('m', 6, 'ship:x', 'nothing')]);
  pins.show();
  city.frame(3);
  assert.ok(pinAt('firm:quickset')!.classList.contains('on'));
  assert.ok(pinAt('agent:ola-bergstrom')!.classList.contains('on'));
  for (const at of ['firm:bankrupt', 'agent:gone', 'floor:x/unbuilt#f-1', 'ship:x']) {
    const p = pinAt(at);
    assert.ok(!p || !p.classList.contains('on'), `${at} shows no pin`);
  }
  const lock = root.find('os-lock')[0];
  const lines = root.find('os-pins-lines')[0];
  for (const id of ['f2', 'a2', 'x', 'm']) {
    pins.setActive(id, row(300, host.scroller) as unknown as HTMLElement);
    city.frame(3);
    assert.ok(!lock.classList.contains('on'), `${id}: no lock`);
    assert.ok(!lines.classList.contains('on'), `${id}: no leader`);
  }
  // And the hook still runs: nothing threw.
  assert.equal(city.hooks.size, 1);
  pins.setActive('f1', row(300, host.scroller) as unknown as HTMLElement);
  city.frame(3);
  assert.ok(lock.classList.contains('on'), 'a placed firm takes the lock');
  assert.equal(lock.find('os-lock-name')[0].textContent, 'Quickset');
});

test('the campus: a framed dome takes its pin and the lock; an unframed one gets no pin, lock or leader (stage 5 Task 1, Review Focus 3)', () => {
  // No campus plot yet: the dome has no frame.
  const bare = setup(TOWERS, { extra: { 'campus:dome': null } });
  bare.pins.setTargets([S('n1', 1, 'campus:dome', 'nets')]);
  bare.pins.show();
  bare.city.frame(3);
  const lock = bare.root.find('os-lock')[0];
  const lines = bare.root.find('os-pins-lines')[0];
  bare.pins.setActive('n1', row(300, bare.host.scroller) as unknown as HTMLElement);
  bare.city.frame(3);
  const p = bare.pinAt('campus:dome');
  assert.ok(!p || !p.classList.contains('on'), 'no pin shows');
  assert.ok(!lock.classList.contains('on'), 'no lock');
  assert.ok(!lines.classList.contains('on'), 'no leader');
  assert.equal(bare.city.hooks.size, 1, 'nothing threw');
  assert.equal(bare.root.find('os-pins-tele')[0].textContent, 'track 00');
  // The campus stands: the dome takes its pin and the lock.
  const built = setup(TOWERS, { extra: { 'campus:dome': 200 } });
  built.pins.setTargets([S('n1', 1, 'campus:dome', 'nets')]);
  built.pins.show();
  built.pins.setActive('n1', row(300, built.host.scroller) as unknown as HTMLElement);
  built.city.frame(3);
  assert.ok(built.pinAt('campus:dome')!.classList.contains('on'));
  const lockOn = built.root.find('os-lock')[0];
  assert.ok(lockOn.classList.contains('on'), 'the dome takes the lock');
  assert.equal(lockOn.find('os-lock-name')[0].textContent, 'nets');
});

test('the telemetry counts placed pins only: one of three targets that cannot be framed is not tracked (stage 5 Task 1)', () => {
  const { city, pins, root } = setup(TOWERS, { extra: { 'campus:clock': 180, 'firm:bankrupt': null } });
  pins.setTargets([T('i1', 1, 'a/one'), S('c1', 2, 'campus:clock', 'training'), S('f1', 3, 'firm:bankrupt', 'Broke')]);
  pins.show();
  city.frame(3);
  const placed = root.find('os-pin').filter((p) => p.classList.contains('on') && !p.classList.contains('quiet'));
  assert.equal(placed.length, 2);
  assert.equal(root.find('os-pins-tele')[0].textContent, `track 0${placed.length}`);
});

test('quiet: false draws no quiet pin for a standing district without a target', () => {
  const { city, pins, root, pinOf } = setup(TOWERS, { quiet: false });
  pins.setTargets([T('i1', 1, 'a/one'), S('i2', 2, 'floor:a/two#f-1', 'two')]);
  pins.show();
  city.frame(3);
  assert.deepEqual(root.find('os-pin').map((p) => p.dataset.at).sort(), ['floor:a/two#f-1', 'repo:a/one']);
  assert.equal(root.find('os-pin').filter((p) => p.classList.contains('quiet')).length, 0);
  assert.equal(pinOf('a/three'), undefined);
  // The default keeps them.
  const d = setup();
  d.pins.setTargets([T('i1', 1, 'a/one')]);
  assert.ok(d.pinOf('a/three')!.classList.contains('quiet'));
});

// ---------------------------------------------------------------- the palette's pins (stage 4 Task 10)

test('suspend: a screen\'s pins step back while the palette\'s show, and come back after; a screen closed meanwhile stays closed', () => {
  const screen = setup();
  const other = setup();
  const palette = setup(TOWERS, { quiet: false, over: true });
  screen.pins.setTargets([T('i1', 1, 'a/one')]);
  screen.pins.show();
  other.pins.show();
  assert.equal(screen.root.hidden, false);
  suspendPins(palette.pins);
  palette.pins.show();
  assert.equal(screen.root.hidden, true, 'the open screen\'s pins step back');
  assert.equal(screen.city.hooks.size, 0, 'and their frame hook goes with them');
  assert.equal(palette.root.hidden, false, 'the palette\'s own pins show');
  assert.equal(html.dataset.osPins, 'on', 'the plates stay faded under the palette\'s pins');
  // A screen shown while the palette is open waits too; one hidden meanwhile does not come back.
  other.pins.hide();
  const late = setup();
  late.pins.show();
  assert.equal(late.root.hidden, true, 'a screen shown under the open palette waits');
  palette.pins.hide();
  suspendPins(null);
  assert.equal(screen.root.hidden, false, 'the screen\'s pins return on close');
  assert.equal(screen.city.hooks.size, 1);
  assert.equal(late.root.hidden, false);
  assert.equal(other.root.hidden, true, 'a screen closed under the palette stays closed');
  screen.pins.hide();
  late.pins.hide();
});

test('a target\'s mark stands in its number on the lock and its pin (the palette\'s kind designator)', () => {
  const { city, host, pins, root, pinOf } = setup(TOWERS, { quiet: false });
  pins.setTargets([{ ...T('i1', 1, 'a/one'), mark: 'RP' }]);
  pins.show();
  pins.setActive('i1', row(200, host.scroller) as unknown as HTMLElement);
  city.frame(3);
  assert.equal(root.find('os-lock-n')[0].textContent, 'RP');
  assert.equal(pinOf('a/one')!.find('os-pin-n')[0].textContent, 'RP');
});

test('over: the panel floats over the pane (the palette): the pane is the whole window, the leader leaves the panel\'s nearer edge and keeps clear of it', () => {
  // a/left's head projects at about (506, 387), left of the panel; a/right's at about (977, 387), under its right half.
  const { city, host, pins, root } = setup({ 'a/left': -200, 'a/right': 240 }, { quiet: false, over: true });
  host.panel.rect = { left: 560, top: 84, right: 1000, bottom: 300, width: 440, height: 216 };
  host.scroller.rect = { left: 560, top: 140, right: 1000, bottom: 290, width: 440, height: 150 };
  pins.setTargets([{ ...T('i1', 1, 'a/left'), mark: 'RP' }, { ...T('i2', 2, 'a/right'), mark: 'RP' }]);
  pins.show();
  const r = new Fake('li');
  r.rect = { left: 560, top: 200, right: 1000, bottom: 236, width: 440, height: 36 };
  host.scroller.append(r);
  const leaderOf = (): number[][] => {
    const d = root.find('os-leader')[0].getAttribute('d') ?? '';
    assert.ok(root.find('os-pins-lines')[0].classList.contains('on'), `the leader shows (${d})`);
    const pts = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    // No run of it crosses the panel's box (its edges' own few pixels aside).
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      assert.ok(!(Math.max(a[0], b[0]) > 566 && Math.min(a[0], b[0]) < 994 && Math.max(a[1], b[1]) > 84 && Math.min(a[1], b[1]) < 300), `run ${JSON.stringify([a, b])} crosses the panel`);
    }
    return pts;
  };
  pins.setActive('i1', r as unknown as HTMLElement);
  city.frame(4);
  assert.equal(root.props.get('--os-pane-left'), '0px', 'the pane starts at the window\'s left');
  assert.ok(root.find('os-lock')[0].classList.contains('on'), 'a tower left of the panel still locks');
  let pts = leaderOf();
  assert.ok(pts[0][0] === 558 && Math.abs(pts[0][1] - 218) <= 1, `a tower to the left is led to from the panel's left edge, at the row's middle (${JSON.stringify(pts[0])})`);
  pins.setActive('i2', r as unknown as HTMLElement);
  city.frame(4);
  pts = leaderOf();
  assert.ok(pts[0][0] === 1002, `a tower under the panel's right half from its right edge, running back under it (${JSON.stringify(pts)})`);
});

test('over a screen: a pane that starts at the screen\'s panel keeps the lock off it (round 1)', () => {
  let left = 700;
  const { city, host, pins, root } = setup({ 'a/left': -200, 'a/right': 240 }, { quiet: false, over: true, paneLeft: () => left });
  host.panel.rect = { left: 560, top: 84, right: 1000, bottom: 300, width: 440, height: 216 };
  host.scroller.rect = { left: 560, top: 140, right: 1000, bottom: 290, width: 440, height: 150 };
  pins.setTargets([{ ...T('i1', 1, 'a/left'), mark: 'RP' }]);
  pins.show();
  const r = new Fake('li');
  r.rect = { left: 560, top: 200, right: 1000, bottom: 236, width: 440, height: 36 };
  host.scroller.append(r);
  pins.setActive('i1', r as unknown as HTMLElement);
  city.frame(4);
  assert.equal(root.props.get('--os-pane-left'), '700px');
  assert.ok(!root.find('os-lock')[0].classList.contains('on'), 'a tower standing behind the screen under the palette is not locked');
  assert.ok(!root.find('os-pins-lines')[0].classList.contains('on'), 'and no leader runs to it');
  // The screen closes: on the next show the whole window is the pane again.
  left = 0;
  pins.hide();
  pins.show();
  city.frame(4);
  assert.ok(root.find('os-lock')[0].classList.contains('on'));
});
