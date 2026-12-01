/**
 * School's signature, the net map (screens redesign stage 5, Task 7): the six
 * nets round the master in the region kept for the 3D net view (spec,
 * "School (my call)"), each net's labels as an arc round its node, trusted
 * nets lit and thin ones quiet, a right-angled feed from each to the master
 * (the leaders' own cut corners, os/route.ts routePath), and the master's
 * agreement with Connor as the figure at its centre.
 *
 * The region is a fixed box: its size and place never move with the data, so
 * the 3D view can take it over whole (preflight F19: this 2D map is thrown
 * away when that view arrives). The layout is pure and tested; the drawing is
 * SVG made with createElementNS, every word set with textContent.
 *
 * Each net is a link to its page that aims at its own row: it carries the
 * row's data-target with data-alias, so the shell's hover and focus lock the
 * dome through the row (os/screen.ts rowOf), as Treasury's beam segments do.
 */
import type { NetName } from '../../../shared/types.js';
import { placeHref } from '../router.js';
import { routePath, type Point } from './os/route.js';
import type { netNode } from './school-words.js';

type MapNode = ReturnType<typeof netNode>;
export type NetPlace = { net: NetName; x: number; y: number; r: number };

const SVG = 'http://www.w3.org/2000/svg';
/** The box the map is laid out in before the region is laid out (and the box the tests hold it to): 16:7. */
export const MAP_BOX = Object.freeze({ w: 700, h: 306 });
/** How far a net's arc stands off its node. */
const RING = 5;

const svg = (tag: string, attrs: Record<string, string | number> = {}, cls?: string): SVGElement => {
  const n = document.createElementNS(SVG, tag) as SVGElement;
  if (cls) n.setAttribute('class', cls);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

const text = (cls: string, x: number, y: number, words: string, anchor: 'start' | 'middle' | 'end' = 'middle'): SVGElement => {
  const t = svg('text', { x: r1(x), y: r1(y), 'text-anchor': anchor }, cls);
  t.textContent = words;
  return t;
};

const r1 = (v: number): number => Math.round(v * 10) / 10;

/** The reserved region of the 3D net view: a fixed 16:7 box the later view replaces whole. */
export function netMapRegion(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'school-netview';
  box.dataset.region = 'netview';
  return box;
}

/**
 * Places the nets round the master: the master at the centre, the others in two columns of rows either side of it
 * (three and three for the six), in the engine's order, top to bottom, left column first. Pure, for the test: the
 * same nodes in the same box always land in the same place.
 */
export function netMapLayout(nodes: MapNode[], w: number, h: number): NetPlace[] {
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.max(18, Math.min(h * 0.19, 58));
  const r = Math.max(12, Math.min(h * 0.085, 26));
  const out: NetPlace[] = [];
  const master = nodes.find((n) => n.net === 'master');
  if (master) out.push({ net: master.net, x: r1(cx), y: r1(cy), r: r1(R) });
  const others = nodes.filter((n) => n.net !== 'master');
  const rows = Math.max(1, Math.ceil(others.length / 2));
  const top = h * 0.2;
  const bottom = h * 0.8;
  const pitch = rows > 1 ? (bottom - top) / (rows - 1) : 0;
  others.forEach((n, i) => {
    const left = i < rows;
    const row = left ? i : i - rows;
    out.push({ net: n.net, x: r1(left ? w * 0.27 : w * 0.73), y: r1(rows > 1 ? top + row * pitch : cy), r: r1(r) });
  });
  return out;
}

/** Two letters for a net inside its node: the first of its first two words, else its first two letters. */
function mark(label: string): string {
  const words = label.split(/[^A-Za-z]+/).filter(Boolean);
  const m = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2);
  return m.toUpperCase();
}

/** A ring of `radius` round (x, y), lit along `fill` of its length from the top, clockwise. */
function arc(x: number, y: number, radius: number, fill: number): SVGElement {
  const c = 2 * Math.PI * radius;
  const on = Math.max(0, Math.min(1, Number.isFinite(fill) ? fill : 0)) * c;
  return svg('circle', { cx: r1(x), cy: r1(y), r: r1(radius), 'stroke-dasharray': `${r1(on)} ${r1(c - on)}`, transform: `rotate(-90 ${r1(x)} ${r1(y)})` }, 'netmap-arc');
}

/**
 * The feed from a net to the master in right angles: level out of the node toward the master, down or up a bus
 * halfway across, then level into the master's rim, its rows fanned onto the rim so no two feeds share a run.
 */
function feed(p: NetPlace, m: NetPlace, span: number): Point[] {
  const left = p.x < m.x;
  const out = left ? p.x + p.r : p.x - p.r;
  const rim = left ? m.x - m.r : m.x + m.r;
  const bus = (out + rim) / 2;
  const dy = span > 0 ? ((p.y - m.y) / span) * m.r * 0.5 : 0;
  const at = m.y + dy;
  const edge = m.x + (left ? -1 : 1) * Math.sqrt(Math.max(0, m.r * m.r - dy * dy));
  return [
    [r1(out), r1(p.y)],
    [r1(bus), r1(p.y)],
    [r1(bus), r1(at)],
    [r1(edge), r1(at)],
  ];
}

/**
 * Draws the map into the region at the region's own size (MAP_BOX before it is laid out): the nets, their feeds to
 * the master, each net's label fill as an arc, the master's agreement at its centre. SVG, textContent only.
 */
export function drawNetMap(region: HTMLElement, nodes: MapNode[], master: { agreement: number | null; trusted: boolean }): void {
  const w = region.clientWidth || MAP_BOX.w;
  const h = region.clientHeight || MAP_BOX.h;
  const placed = netMapLayout(nodes, w, h);
  const at = new Map(placed.map((p) => [p.net, p]));
  const centre: NetPlace = at.get('master') ?? { net: 'master', x: r1(w / 2), y: r1(h / 2), r: r1(Math.max(18, Math.min(h * 0.19, 58))) };
  const masterNode = nodes.find((n) => n.net === 'master');
  const span = h * 0.3;

  const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h, role: 'img', focusable: 'false' }, 'netmap');
  const trusted = nodes.filter((n) => n.net !== 'master' && n.trusted).length;
  const others = nodes.filter((n) => n.net !== 'master');
  root.setAttribute('aria-label', `The nets feeding the master: ${trusted} of ${others.length} trusted; the master's agreement with you ${master.agreement === null ? 'none yet' : master.agreement.toFixed(2)}`);

  // The feeds first, under the nodes.
  const feeds = svg('g', {}, 'netmap-feeds');
  for (const n of others) {
    const p = at.get(n.net);
    if (!p) continue;
    const f = svg('path', { d: routePath(feed(p, centre, span), 6) }, `netmap-feed${n.trusted ? ' is-lit' : ''}`);
    f.dataset.net = n.net;
    f.dataset.tone = n.tone;
    feeds.append(f);
  }
  root.append(feeds);

  // Each net: a link to its page, its ring and arc, its mark inside, its name and standing outside.
  for (const n of others) {
    const p = at.get(n.net);
    if (!p) continue;
    const left = p.x < centre.x;
    const a = svg('a', { href: placeHref('net', n.net) }, `netmap-net${n.trusted ? ' is-trusted' : ''}`);
    a.dataset.net = n.net;
    a.dataset.tone = n.tone;
    a.dataset.target = `net:${n.net}`;
    a.setAttribute('data-alias', '');
    a.setAttribute('aria-label', `${n.label}, ${n.trusted ? 'trusted' : `${Math.round(n.fill * 100)}% of its labels`}`);
    const name = svg('title');
    name.textContent = n.label;
    a.append(
      name,
      svg('circle', { cx: p.x, cy: p.y, r: r1(p.r + RING) }, 'netmap-track'),
      arc(p.x, p.y, p.r + RING, n.fill),
      svg('circle', { cx: p.x, cy: p.y, r: p.r }, 'netmap-node'),
      text('netmap-mark', p.x, p.y + 4, mark(n.label)),
    );
    const tx = left ? p.x - p.r - RING - 10 : p.x + p.r + RING + 10;
    a.append(text('netmap-name', tx, p.y - 2, n.label, left ? 'end' : 'start'), text('netmap-state', tx, p.y + 13, n.trusted ? 'trusted' : `${Math.round(n.fill * 100)}% labels`, left ? 'end' : 'start'));
    root.append(a);
  }

  // The master at the centre: its own arc, its agreement with him as the figure.
  const m = svg(masterNode ? 'a' : 'g', masterNode ? { href: placeHref('net', 'master') } : {}, `netmap-master${master.trusted ? ' is-trusted' : ''}`);
  m.dataset.tone = masterNode?.tone ?? 'quiet';
  if (masterNode) {
    m.dataset.target = 'net:master';
    m.setAttribute('data-alias', '');
    m.setAttribute('aria-label', `Master, agreement ${master.agreement === null ? 'none yet' : master.agreement.toFixed(2)}`);
  }
  m.append(
    svg('circle', { cx: centre.x, cy: centre.y, r: r1(centre.r + RING) }, 'netmap-track'),
    arc(centre.x, centre.y, centre.r + RING, masterNode?.fill ?? 0),
    svg('circle', { cx: centre.x, cy: centre.y, r: centre.r }, 'netmap-node'),
    text('netmap-master-name', centre.x, centre.y - centre.r * 0.42, 'Master'),
    text('netmap-agree', centre.x, centre.y + centre.r * 0.04, master.agreement === null ? 'none' : master.agreement.toFixed(2)),
    text('netmap-agree-k', centre.x, centre.y + centre.r * 0.62, 'agreement'),
  );
  // The figure is sized to the master's circle, so a smaller window never sets it over its key.
  const fig = m.querySelector?.('.netmap-agree') as SVGElement | null | undefined;
  fig?.style.setProperty('font-size', `${Math.round(Math.max(12, Math.min(24, centre.r * (master.agreement === null ? 0.3 : 0.42))))}px`);
  root.append(m);
  region.replaceChildren(root);
}
