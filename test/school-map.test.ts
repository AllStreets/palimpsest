/**
 * School's net map (app/src/ui/school-map.ts, screens redesign stage 5 Task 7): the six nets round the master in
 * the 3D view's reserved region. The layout is pure and held to its box here; the drawing is run against a small
 * stand-in for the DOM, so a net's name is shown as text and never as markup.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import type { NetName } from '../shared/types.js';
import { drawNetMap, netMapLayout, netMapRegion } from '../app/src/ui/school-map.js';

type Node = { net: NetName; label: string; fill: number; tone: 'ok' | 'warn' | 'fail' | 'benched' | 'quiet'; trusted: boolean };

const NETS: NetName[] = ['appraiser-pass', 'appraiser-cost', 'router', 'durability', 'triage', 'taste', 'master'];
const nodes = (over: Partial<Record<NetName, Partial<Node>>> = {}): Node[] =>
  NETS.map((net) => ({ net, label: net, fill: 0, tone: 'quiet' as const, trusted: false, ...over[net] }));

test('the layout keeps all seven inside a 700 by 306 box, none overlapping, the master at the centre', () => {
  const placed = netMapLayout(nodes(), 700, 306);
  assert.equal(placed.length, 7);
  for (const p of placed) {
    assert.ok(p.x - p.r >= 0 && p.x + p.r <= 700 && p.y - p.r >= 0 && p.y + p.r <= 306, `${p.net} stands inside the box (${p.x}, ${p.y}, r ${p.r})`);
  }
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(d >= a.r + b.r + 8, `${a.net} and ${b.net} keep 8 px apart (${d.toFixed(1)} against ${a.r + b.r + 8})`);
    }
  }
  const master = placed.find((p) => p.net === 'master')!;
  assert.deepEqual([master.x, master.y], [350, 153]);
  assert.ok(placed.filter((p) => p.net !== 'master').every((p) => p.r < master.r), 'the master stands larger than the nets round it');
});

test('the layout holds at the 1280 window too, and puts three nets either side of the master', () => {
  const placed = netMapLayout(nodes(), 513, 224);
  for (const p of placed) assert.ok(p.x - p.r >= 0 && p.x + p.r <= 513 && p.y - p.r >= 0 && p.y + p.r <= 224, p.net);
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) assert.ok(Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y) >= placed[i].r + placed[j].r + 8);
  const others = placed.filter((p) => p.net !== 'master');
  assert.equal(others.filter((p) => p.x < 513 / 2).length, 3);
  assert.equal(others.filter((p) => p.x > 513 / 2).length, 3);
  // The same data always lands in the same place.
  assert.deepEqual(netMapLayout(nodes(), 513, 224), placed);
});

// ---------------------------------------------------------------- the drawing

class Fake {
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  children: Fake[] = [];
  readonly style: Record<string, unknown> = { setProperty: () => {} };
  text = '';
  clientWidth = 0;
  clientHeight = 0;
  readonly classes = new Set<string>();
  readonly classList = {
    add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
    toggle: (c: string, on?: boolean) => ((on ?? !this.classes.has(c)) ? this.classes.add(c) : this.classes.delete(c)),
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
    this.children = [];
    this.text = v;
  }
  set innerHTML(_v: string) {
    throw new Error('innerHTML is never set');
  }
  setAttribute(k: string, v: string): void {
    if (k === 'class') this.className = String(v);
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...n: Array<Fake | string>): void {
    for (const c of n) {
      if (typeof c === 'string') {
        const t = new Fake('#text');
        t.text = c;
        this.children.push(t);
      } else this.children.push(c);
    }
  }
  replaceChildren(...n: Fake[]): void {
    this.children = [];
    this.append(...n);
  }
  all(): Fake[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  find(cls: string): Fake[] {
    return this.all().filter((c) => c.classes.has(cls));
  }
}

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const saved = g.document;
beforeEach(() => {
  g.document = {
    createElement: (tag: string) => new Fake(tag),
    createElementNS: (ns: string, tag: string) => new Fake(tag, ns),
    createTextNode: (t: string) => {
      const n = new Fake('#text');
      n.text = t;
      return n;
    },
  };
});
afterEach(() => {
  g.document = saved;
});

test('the region is a fixed 16:7 box named for the 3D view', () => {
  const r = netMapRegion() as unknown as Fake;
  assert.ok(r.classes.has('school-netview'));
  assert.equal(r.dataset.region, 'netview');
});

test("a net's name is set as text, never as markup", () => {
  const region = netMapRegion() as unknown as Fake;
  region.clientWidth = 700;
  region.clientHeight = 306;
  const hostile = '<img src=x onerror=alert(1)>';
  drawNetMap(region as unknown as HTMLElement, nodes({ taste: { label: hostile } }), { agreement: 0.92, trusted: true });
  const texts = region.all().filter((n) => n.tagName === 'text' || n.tagName === 'tspan' || n.tagName === 'title');
  assert.ok(texts.some((t) => t.textContent === hostile), 'the hostile label stands as its own text');
  assert.ok(!region.all().some((n) => n.tagName === 'img'), 'no element is made from it');
  // Every net has its node, its feed to the master and its arc; the master's agreement stands at its centre.
  assert.equal(region.find('netmap-net').length, 6);
  assert.equal(region.find('netmap-feed').length, 6);
  assert.equal(region.find('netmap-arc').length, 7);
  assert.ok(region.find('netmap-agree').some((t) => t.textContent === '0.92'));
});

test('a trusted net is lit and a thin one quiet; its fill is the arc', () => {
  const region = netMapRegion() as unknown as Fake;
  region.clientWidth = 700;
  region.clientHeight = 306;
  drawNetMap(region as unknown as HTMLElement, nodes({ triage: { trusted: true, tone: 'ok', fill: 1 }, taste: { fill: 0.5 } }), { agreement: null, trusted: false });
  const net = (n: NetName) => region.find('netmap-net').find((x) => x.dataset.net === n)!;
  assert.equal(net('triage').dataset.tone, 'ok');
  assert.ok(net('triage').classes.has('is-trusted'));
  assert.equal(net('taste').dataset.tone, 'quiet');
  const arc = (n: NetName) => net(n).find('netmap-arc')[0];
  const dash = (n: NetName) => (arc(n).getAttribute('stroke-dasharray') ?? '0 0').split(' ').map(Number);
  assert.ok(Math.abs(dash('taste')[0] / (dash('taste')[0] + dash('taste')[1]) - 0.5) < 0.01, 'half its labels, half its ring');
  assert.ok(dash('router')[0] === 0, 'no labels, no arc');
  // Before the master has an agreement its centre says none, never NaN or null.
  assert.ok(region.find('netmap-agree').some((t) => t.textContent === 'none'));
  assert.doesNotMatch(region.textContent, /NaN|null|undefined/);
  // Each net is a link to its own page and aims at its own row.
  assert.equal(net('triage').getAttribute('href'), '#/school/nets/triage');
  assert.equal(net('triage').dataset.target, 'net:triage');
  assert.equal(net('triage').getAttribute('data-alias'), '');
});

test('the empty home draws seven thin nodes: six quiet round a quiet master', () => {
  const region = netMapRegion() as unknown as Fake;
  region.clientWidth = 513;
  region.clientHeight = 224;
  drawNetMap(region as unknown as HTMLElement, nodes(), { agreement: null, trusted: false });
  assert.equal(region.find('netmap-net').filter((n) => n.dataset.tone === 'quiet').length, 6);
  assert.equal(region.find('netmap-master')[0].dataset.tone, 'quiet');
});
