/**
 * The city pins and the lock-on (Task 10): while a screen is open over the city, one set of labels names the
 * towers. Each subject with items waiting (a district, a floor, a firm's tower, an agent's or a campus building: subject.ts) gets a
 * numbered amber pin over it; every other standing district gets a quiet one, a small tick and its name, dim, never
 * numbered and never lifted (unless the screen asks for none: `quiet: false`). The active item (the hovered
 * or focused row, or else the first target, which the caller decides) gets a lock round its tower and a leader
 * from its row's rail to the ring at the tower's head, routed in right angles round every pin, tag and the
 * telemetry. The city's own plates fade while the pins show (pins.css) and come back when they go.
 *
 * Each frame, from the city's frame hook, every read comes first and every write after:
 *   - the towers' frames and the districts are read again every REFRESH frames, a tag's size once after it lays
 *     out, the pane's edge on show and resize, and the active row's middle only when the list scrolls, the
 *     active item changes or the list's layout moves the row (the faces arriving, a resize);
 *   - the lock is placed before the pins, so they lift clear of its tag; the leader is routed only when the key
 *     of everything it avoids changes by a pixel;
 *   - writes are transforms, a custom property when a tag lifts, and classes, each only when it changes.
 *
 * Where a subject has no frame (not built, mid-rebuild, a firm with no tower standing, a key that names nothing),
 * stands behind the eye or off the pane, it has no pin; a locked tower off the pane has no lock; a row scrolled out of the list has no leader, and the lock stays; where
 * no route is clear, no leader is drawn. Red is the grant's and the lock's on the grant alone. Every word is set
 * with textContent.
 */
import * as THREE from 'three';

import { projectToView } from '../../city/labels.js';
import { crowdedTowers, lockGeometry, lockLabel, lockTagBox, pinLabel, placePins, tagCustomProperties, towerHalf, type LockAt, type PinCandidate, type Projected, type TowerSpan, type View } from './pin-layout.js';
import { routeLeader, routePath, type Box } from './route.js';
import { parseSubject } from './subject.js';
import type { Tone } from './tokens.js';

/** The city under the pins: its camera, where a subject stands, a hook run every frame after the plates, and what stands. */
export interface OsCity {
  camera: THREE.Camera;
  /** Where the subject a key names stands (subject.ts), or null where it cannot be placed. */
  frameOf(at: string): { center: THREE.Vector3; width: number; height: number } | null;
  onFrame(fn: () => void): () => void;
  /** The keys of the districts standing now, as `repo:<full>` (the city's last occupancy). */
  standing(): string[];
  /** Holds the city still, its last frame on the canvas (true), or lets it draw again (false): terminal mode (Task 12). */
  hold(on: boolean): void;
}

/** One item the pins track: its number in the list, its subject's key, the short name its tag shows and its figure. */
export interface PinTarget {
  id: string;
  n: number;
  at: string;
  name: string;
  figure: string;
  tone: Tone | 'ask' | 'grant';
  /** What the tag and the lock show in place of the number: the palette's kind designator ('RP', 'FM'). */
  mark?: string;
}

export interface PinsOptions {
  /** Whether every standing district without a target gets a quiet pin (default true). */
  quiet?: boolean;
  /**
   * The panel floats over the pane instead of standing at its left (the Cmd+K palette, stage 4 Task 10): the pane
   * is the whole window, the leader leaves the panel's right edge, and the leader and the lock's tag keep clear of
   * the panel's box, read from layout.
   */
  over?: boolean;
  /**
   * Over only: where the pane starts, read on each show and resize. A screen open under the palette keeps its own
   * panel: no pin or lock stands on it (stage 4 Task 10, round 1). Without it, the pane is the whole window.
   */
  paneLeft?: () => number;
}

export interface OsPins {
  show(): void;
  hide(): void;
  setTargets(t: PinTarget[]): void;
  /** The item locked on, and its row: the leader leaves from the row's middle. Null takes the lock down. */
  setActive(id: string | null, row: HTMLElement | null): void;
}

type Frame = { center: THREE.Vector3; width: number; height: number };

const SVG_NS = 'http://www.w3.org/2000/svg';
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** The ring at the lock's head: drawn `d` across; the leader ends `reach` from its centre, on its stroke. */
const RING = Object.freeze({ d: 36, reach: 21 });
/** The box the ring keeps for itself, from its centre: no pin's tag stands on it. */
const RING_KEEP = 22;
/** How often the towers' frames and the districts are read again, in frames. */
const REFRESH = 90;
/**
 * The router's budget, so a layout with no way through cannot hitch a frame, and the most points a leader has:
 * five (rail, stub, channel, the tower's line, the ring). A seven-point detour zigzags through the sky and reads
 * as noise; where only one would do, the lock alone names the tower (critique, Task 10).
 */
const ROUTE_LIMITS = Object.freeze({ maxConsiders: 20_000, maxPoints: 5 });
/** The leader leaves a row this far below its top at most: the middle of a short row, the headline of a tall one. */
const ROW_MID_MAX = 34;
/** A row this near the list's edge counts as scrolled out. */
const ROW_EDGE = 8;
/** The leader's channels keep this far below the pane top and above the window's foot. */
const CHANNEL = Object.freeze({ top: 18, foot: 30 });
/** Over a floating panel the leader may run back under it, to a tower below it. */
const OVER_LIMITS = Object.freeze({ ...ROUTE_LIMITS, back: true });
/** The leader leaves from the panel's rail, this far right of its edge. */
const RAIL = 2;
/** A floating panel's right edge, this wide, is left out of what the leader avoids, so it can leave from there (past CLEAR less RAIL). */
const PANEL_EDGE = 6;
/** A lock tag that would stand under a floating panel drops this far below it. */
const PANEL_GAP = 10;

/** How many pin sets are showing: the plates come back only when none is. */
let showing = 0;

/**
 * The pins that step back for another (stage 4 Task 10): while the palette is open, the screen's pins under it
 * hide, and come back as it closes. Each set is shown or hidden by the screen that owns it; this only holds the
 * showing back. Every set made registers its own sync here.
 */
let suspendedFor: OsPins | null = null;
const syncs = new Set<() => void>();

/** Every pin set but `owner` steps back until this is called again with null. */
export function suspendPins(owner: OsPins | null): void {
  suspendedFor = owner;
  for (const sync of [...syncs]) sync();
}

interface Pin {
  /** Its subject's key. */
  at: string;
  quiet: boolean;
  targets: PinTarget[];
  /** What the pin was last drawn from, so a change redraws it and nothing else does (null: never drawn). */
  sig: string | null;
  el: HTMLElement;
  tag: HTMLElement;
  frame: Frame | null;
  /** Where its tower's head projects this frame, and its candidate for placement (its tag's size, 0 until read). */
  head: Projected;
  cand: PinCandidate;
  /** Where its tower's foot projects, and the plumb down to it: drawn only while another pinned tower crowds it. */
  footAt: Projected;
  plumb: HTMLElement | null;
  footTick: HTMLElement | null;
  crowd: boolean;
  plumbLen: number;
  shown: boolean;
  locked: boolean;
  lift: number;
  x: number;
  y: number;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const svg = (tag: string, cls: string): SVGElement => {
  const n = document.createElementNS(SVG_NS, tag) as SVGElement;
  n.setAttribute('class', cls);
  return n;
};

/** A quiet pin's name: it has no target to name it, so its district's key gives the repo's short name. */
const quietName = (at: string): string => {
  const s = parseSubject(at);
  const repo = s?.kind === 'repo' ? s.repo : at;
  return repo.split('/').pop() || repo;
};
/** Whether a target's key can stand without being a standing district: a floor, a firm, an agent or a campus building (framed or not). */
const placeable = (at: string): boolean => {
  const s = parseSubject(at);
  return !!s && s.kind !== 'repo';
};
const translate = (x: number, y: number): string => `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
/** Rounded to a tenth of a pixel, so a write happens only when something moved enough to see. */
const tenth = (v: number): number => Math.round(v * 10) / 10;

export function createPins(parent: HTMLElement, panel: HTMLElement, scroller: HTMLElement, city: OsCity | undefined, opts: PinsOptions = {}): OsPins {
  const quietOn = opts.quiet ?? true;
  const over = opts.over ?? false;
  const root = el('div', over ? 'os-pins os-pins-over' : 'os-pins');
  root.setAttribute('aria-hidden', 'true');
  root.hidden = true;
  for (const [k, v] of Object.entries(tagCustomProperties())) root.style.setProperty(k, v);
  root.style.setProperty('--os-lock-ring-d', `${RING.d}px`);

  // The pane's frame: the telemetry at its foot, which the leader keeps clear of.
  const frameEl = el('div', 'os-pins-frame');
  const tele = el('div', 'os-pins-tele os-figs', 'track 00');
  frameEl.append(tele);

  // The leader: a soft glow under a hairline, and a dot where it meets the ring.
  const lines = svg('svg', 'os-pins-lines');
  const glow = svg('path', 'os-leader-glow');
  const leader = svg('path', 'os-leader');
  const dot = svg('circle', 'os-leader-dot');
  dot.setAttribute('r', '2.5');
  lines.append(glow, leader, dot);

  const set = el('div', 'os-pins-set');

  // The lock: four brackets that close on the tower, the ring at its head, and its tag. Each part is placed by
  // its own transform, so the lock moves without layout.
  const lock = el('div', 'os-lock');
  const corners = (['tl', 'tr', 'bl', 'br'] as const).map((c) => {
    const at = el('span', `os-lock-c ${c}`);
    at.append(el('i', 'os-lock-l'));
    lock.append(at);
    return at;
  });
  const ring = el('span', 'os-lock-ring');
  const lockTag = el('div', 'os-lock-tag');
  const lockN = el('span', 'os-lock-n os-figs');
  const lockName = el('span', 'os-lock-name');
  const lockFig = el('span', 'os-lock-fig os-figs');
  lockTag.append(lockN, lockName, lockFig);
  lock.append(ring, lockTag);

  root.append(frameEl, lines, set, lock);
  parent.append(root);

  let shown = false;
  let unhook: (() => void) | null = null;
  let targets: PinTarget[] = [];
  let pins: Pin[] = [];
  const byAt = new Map<string, Pin>();
  let cands: PinCandidate[] = [];
  /** The standing districts as last read, and their key: standing() allocates, so it is read only at a refresh. */
  let districts: string[] | null = null;
  let districtsKey = '';

  let active: PinTarget | null = null;
  let activeRow: HTMLElement | null = null;
  /** What the lock last showed, and whose lock it was: a new id closes the brackets in again. */
  let activeKey = '';
  let activeId = '';
  let acquireTurn = false;

  let frames = 0;
  let framesDirty = true;
  let sizesDirty = true;
  let measureDirty = true;
  let teleDirty = false;
  let rowDirty = true;
  let buildDirty = false;

  const view: View = { w: 0, h: 0, left: 0 };
  /** Where the leader leaves: the panel's right edge (the pane's left, unless the panel floats over it). */
  let railX = 0;
  /** The floating panel's box, kept clear of the leader and the lock's tag (over only). */
  let panelBox: Box | null = null;
  /** The floating panel's left edge: a tower left of its middle is led to from there, the route mirrored. */
  let panelLeft = 0;
  let paneTop = 0;
  let paneLeftWritten = -1;
  /** The count the telemetry shows now (it opens on "track 00"). */
  let trackWritten = 0;
  let teleBox: Box | null = null;
  let rowY: number | null = null;

  // What was last written, so a still frame writes nothing.
  let lockOn = false;
  let lockFlip = false;
  const lockWas = { x: NaN, top: NaN, base: NaN, half: NaN, tx: NaN, ty: NaN };
  let linesOn = false;
  let routeKey: number[] = [];
  const keyNow: number[] = [];
  const avoid: Box[] = [];
  const spans: Array<TowerSpan | null> = [];
  const reserved: Box[] = [];

  const head = { x: 0, y: 0, behind: false };
  const foot = { x: 0, y: 0, behind: false };
  const point = new THREE.Vector3();
  const scratch = new THREE.Vector3();
  /** Whether the last route found a way. */
  let routed = false;

  const rowMoved = (): void => {
    rowDirty = true;
  };
  scroller.addEventListener('scroll', rowMoved, { passive: true });
  // The list's layout moves the row without a scroll: the faces arriving, the head growing, a row reflowing.
  const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(rowMoved) : null;
  sized?.observe(scroller);
  const fonts = typeof document.fonts?.addEventListener === 'function' ? document.fonts : null;

  /** Draws a pin's tag from its targets (or its name alone, quiet). Words by textContent. */
  function draw(pin: Pin): void {
    pin.el.classList.toggle('quiet', pin.quiet);
    pin.el.classList.toggle('grant', pin.targets.some((t) => t.tone === 'grant'));
    if (pin.quiet) delete pin.el.dataset.tone;
    else pin.el.dataset.tone = pin.targets[0].tone;
    const tag = el('span', 'os-pin-tag');
    if (pin.quiet) tag.append(el('span', 'os-pin-name', quietName(pin.at)));
    else {
      const lead = pin.targets[0];
      tag.append(el('span', 'os-pin-n os-figs', lead.mark ?? pinLabel(pin.targets.map((t) => t.n))), el('span', 'os-pin-name', lead.name), el('span', 'os-pin-fig os-figs', lead.figure));
    }
    // The plumb: a hairline from the mark down the tower's own line to a tick at its foot, with the number there,
    // so two pinned towers standing together on screen are told apart by where each one's line lands.
    if (pin.quiet) {
      pin.plumb = null;
      pin.footTick = null;
      pin.el.replaceChildren(el('span', 'os-pin-mark'), tag);
    } else {
      pin.plumb = el('span', 'os-pin-plumb');
      pin.footTick = el('span', 'os-pin-foot os-figs', pin.targets[0].mark ?? pinLabel(pin.targets.map((t) => t.n)).split(' ')[0]);
      pin.el.replaceChildren(pin.plumb, pin.footTick, el('span', 'os-pin-mark'), tag);
    }
    pin.plumbLen = NaN;
    pin.tag = tag;
    pin.cand.w = 0;
    pin.cand.h = 0;
    sizesDirty = true;
  }

  function newPin(at: string): Pin {
    const box = el('div', 'os-pin');
    box.dataset.at = at;
    const tag = el('span', 'os-pin-tag');
    const head = { x: 0, y: 0, behind: false };
    return { at, quiet: true, targets: [], sig: null, el: box, tag, frame: null, head, cand: { at, quiet: true, locked: false, head: null, w: 0, h: 0 }, footAt: { x: 0, y: 0, behind: false }, plumb: null, footTick: null, crowd: false, plumbLen: NaN, shown: false, locked: false, lift: 0, x: NaN, y: NaN };
  }

  /**
   * One pin per subject with targets, in item order: a district only while it stands, any other subject while its
   * key parses (it shows once it has a frame). Then, unless asked for none, a quiet pin on every other standing district.
   */
  function build(): void {
    buildDirty = false;
    const repos = districts ?? [];
    const standing = new Set(repos);
    const waiting = new Map<string, PinTarget[]>();
    for (const t of [...targets].sort((a, b) => a.n - b.n)) {
      if (!standing.has(t.at) && !placeable(t.at)) continue;
      const list = waiting.get(t.at);
      if (list) list.push(t);
      else waiting.set(t.at, [t]);
    }
    const order = [...waiting.keys(), ...(quietOn ? repos.filter((r) => !waiting.has(r)) : [])];
    const next: Pin[] = [];
    const gone = new Map(byAt);
    byAt.clear();
    for (const at of order) {
      const pin = gone.get(at) ?? newPin(at);
      gone.delete(at);
      const ts = waiting.get(at) ?? [];
      pin.targets = ts;
      pin.quiet = ts.length === 0;
      pin.cand.quiet = pin.quiet;
      const sig = pin.quiet ? '' : ts.map((t) => `${t.id}\u0001${t.n}\u0001${t.name}\u0001${t.figure}\u0001${t.tone}\u0001${t.mark ?? ''}`).join('\u0002');
      if (sig !== pin.sig) {
        pin.sig = sig;
        draw(pin);
      }
      byAt.set(at, pin);
      next.push(pin);
    }
    for (const pin of gone.values()) pin.el.remove();
    set.replaceChildren(...next.map((p) => p.el));
    pins = next;
    cands = next.map((p) => p.cand);
    writeTrack();
    framesDirty = true;
    drawActive();
  }

  /**
   * The telemetry: the items on pins placed on a tower, never one whose subject has no frame (stage 5 Task 1). A
   * pin is framed once its frame is read, after a build; written only when the count changes.
   */
  function writeTrack(): void {
    let n = 0;
    for (const pin of pins) if (!pin.quiet && pin.frame) n += pin.targets.length;
    if (n === trackWritten) return;
    trackWritten = n;
    tele.textContent = `track ${pad2(n)}`;
  }

  /** The lock's words and colour, and its brackets closing in, when the active item changes. */
  function drawActive(): void {
    const on = !!active && byAt.has(active.at);
    const shared = on ? byAt.get(active!.at)!.targets.map((t) => t.n) : [];
    const label = on ? active!.mark ?? lockLabel(active!.n, shared) : '';
    const key = on ? `${active!.id}\u0001${label}\u0001${active!.name}\u0001${active!.figure}\u0001${active!.tone}` : '';
    if (key === activeKey) return;
    activeKey = key;
    const newLock = on && active!.id !== activeId;
    activeId = on ? active!.id : '';
    const grant = on && active!.tone === 'grant';
    lock.classList.toggle('grant', grant);
    lines.classList.toggle('grant', grant);
    lockN.textContent = label;
    lockName.textContent = on ? active!.name : '';
    lockFig.textContent = on ? active!.figure : '';
    if (newLock) {
      // Two names for the one animation, so a new lock restarts it without a forced layout.
      acquireTurn = !acquireTurn;
      lock.classList.remove(acquireTurn ? 'acquire-b' : 'acquire-a');
      lock.classList.add(acquireTurn ? 'acquire-a' : 'acquire-b');
    }
    routeKey = [];
  }

  /** The reads of a frame. */
  function read(): void {
    if (!city) return;
    if (measureDirty) {
      measureDirty = false;
      // offsetLeft and offsetWidth ignore transforms, so the panel's slide and lean do not move the pane's edge.
      if (over) {
        view.left = Math.max(0, Math.round(opts.paneLeft?.() ?? 0));
        readPanel();
      } else {
        view.left = Math.round(panel.offsetLeft + panel.offsetWidth);
        railX = view.left;
      }
      view.w = window.innerWidth;
      view.h = window.innerHeight;
      paneTop = frameEl.offsetTop;
      // Read again on the next frame, after this frame writes the pane's edge (if it moved), on every measure:
      // a resize that keeps the edge, or a hide and show, must not drop the telemetry from what the leader avoids.
      teleBox = null;
      teleDirty = true;
    } else if (teleDirty) {
      // The frame after a measure, so the telemetry's box is where it now stands.
      teleDirty = false;
      const r = tele.getBoundingClientRect();
      teleBox = r.width > 0 ? { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom } : null;
    }
    if (frames % REFRESH === 0 || framesDirty) {
      const ds = city.standing();
      const key = ds.join('\n');
      if (key !== districtsKey || districts === null) {
        districtsKey = key;
        districts = ds;
        buildDirty = true;
      }
      if (!buildDirty) {
        framesDirty = false;
        for (const pin of pins) pin.frame = city.frameOf(pin.at);
      }
    }
    frames++;
    if (sizesDirty) {
      sizesDirty = false;
      for (const pin of pins) {
        if (pin.cand.w) continue;
        pin.cand.w = pin.tag.offsetWidth;
        pin.cand.h = pin.tag.offsetHeight;
      }
    }
    if (rowDirty) {
      rowDirty = false;
      // A floating panel grows and shrinks with its rows, which is what marks the row dirty: read its box again.
      if (over) readPanel();
      const r = activeRow?.isConnected ? activeRow.getBoundingClientRect() : null;
      const list = scroller.getBoundingClientRect();
      const y = r ? r.top + Math.min(r.height / 2, ROW_MID_MAX) : null;
      // A row scrolled out of the list has no leader: the lock stays, the line waits for the row.
      rowY = y !== null && y > list.top + ROW_EDGE && y < list.bottom - ROW_EDGE ? y : null;
    }
  }

  /** The floating panel's box from layout; its own right edge's few pixels are left out, where the leader leaves. */
  function readPanel(): void {
    const r = panel.getBoundingClientRect();
    railX = Math.round(r.right);
    panelLeft = Math.round(r.left);
    panelBox = r.width > 0 ? { x0: r.left + PANEL_EDGE, y0: r.top, x1: r.right - PANEL_EDGE, y1: r.bottom } : null;
  }

  const project = (f: Frame, dy: number, out: Projected): Projected => {
    point.set(f.center.x, f.center.y + dy, f.center.z);
    return projectToView(point, city!.camera, view.w, view.h, out, scratch);
  };

  /** One frame: every read, then the placing, then every write. */
  function tick(): void {
    if (!shown || !city) return;
    read();
    if (buildDirty) {
      // What stands has changed: the pins are rebuilt now and placed from the next frame, once their frames are read.
      build();
      return;
    }

    // The lock first, so the pins stand clear of its tag and ring.
    const lockPin = active ? byAt.get(active.at) : undefined;
    let at: LockAt | null = null;
    if (lockPin?.frame) {
      const f = lockPin.frame;
      at = lockGeometry(project(f, f.height / 2, head), project(f, -f.height / 2, foot), f, view);
    }
    reserved.length = 0;
    let tagBox: Box | null = null;
    let flip = false;
    if (at) {
      const t = lockTagBox(at, view, paneTop);
      tagBox = t.box;
      flip = t.flip;
      // Over the palette, a tag that would stand under it drops below it whole.
      if (panelBox && tagBox.x0 < panelBox.x1 + PANEL_EDGE && tagBox.x1 > panelBox.x0 && tagBox.y0 < panelBox.y1 && tagBox.y1 > panelBox.y0) {
        const h = tagBox.y1 - tagBox.y0;
        tagBox = { ...tagBox, y0: panelBox.y1 + PANEL_GAP, y1: panelBox.y1 + PANEL_GAP + h };
      }
      reserved.push(tagBox, { x0: at.x - RING_KEEP, x1: at.x + RING_KEEP, y0: at.top - RING_KEEP, y1: at.top + RING_KEEP });
    }

    for (const pin of pins) {
      pin.cand.locked = !!at && pin === lockPin;
      pin.cand.head = pin.frame && pin.cand.w ? project(pin.frame, pin.frame.height / 2, pin.head) : null;
    }
    const placed = placePins(cands, reserved, view);
    // Pinned towers that stand together on screen: each draws its plumb (the locked one has the lock's brackets).
    spans.length = 0;
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i];
      const f = pin.frame;
      const a = pin.cand.head;
      if (pin.quiet || !f || !a || !placed[i].shown) {
        spans.push(null);
        continue;
      }
      const footP = project(f, -f.height / 2, pin.footAt);
      spans.push(footP.behind ? null : { x: a.x, half: towerHalf(a, footP, f), foot: Math.min(footP.y, view.h - CHANNEL.foot) });
    }
    const crowded = crowdedTowers(spans);

    avoid.length = 0;
    if (teleBox) avoid.push(teleBox);
    if (panelBox) avoid.push(panelBox);
    if (tagBox) avoid.push(tagBox);
    for (const p of placed) if (p.box) avoid.push(p.box);

    // The leader, routed again only when its key moves by a pixel.
    let route = false;
    let pts: ReturnType<typeof routeLeader> = null;
    const leaderWanted = !!at && rowY !== null;
    if (at && rowY !== null) {
      // Over the palette, a tower left of its middle is led to from its left edge: the same route, mirrored.
      // Not when the panel's left edge stands over a screen's (the pane starts right of it): then from the right, back under.
      const mirror = over && at.x < (panelLeft + railX) / 2 && panelLeft > view.left;
      const x0 = mirror ? panelLeft - RAIL : railX + RAIL;
      const y0 = Math.round(Math.min(Math.max(rowY, paneTop + CHANNEL.top), view.h - CHANNEL.foot));
      keyNow.length = 0;
      keyNow.push(x0, y0, Math.round(at.x), Math.round(at.top), view.h);
      for (const b of avoid) keyNow.push(Math.round(b.x0), Math.round(b.y0), Math.round(b.x1), Math.round(b.y1));
      if (keyNow.length !== routeKey.length || keyNow.some((v, i) => v !== routeKey[i])) {
        routeKey = keyNow.slice();
        route = true;
        const ring = { x: Math.round(at.x), y: Math.round(at.top), r: RING.reach };
        const lo = paneTop + CHANNEL.top;
        const hi = view.h - CHANNEL.foot;
        if (mirror) {
          const W = view.w;
          const flipped = routeLeader({ x: W - x0, y: y0 }, { ...ring, x: W - ring.x }, avoid.map((b) => ({ x0: W - b.x1, x1: W - b.x0, y0: b.y0, y1: b.y1 })), lo, hi, OVER_LIMITS);
          pts = flipped ? flipped.map(([x, y]): [number, number] => [W - x, y]) : null;
        } else pts = routeLeader({ x: x0, y: y0 }, ring, avoid, lo, hi, over ? OVER_LIMITS : ROUTE_LIMITS);
      }
    }

    // Writes.
    writeTrack();
    if (paneLeftWritten !== view.left) {
      paneLeftWritten = view.left;
      root.style.setProperty('--os-pane-left', `${view.left}px`);
    }
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i];
      const p = placed[i];
      if (p.shown) {
        const x = tenth(pin.head.x);
        const y = tenth(pin.head.y);
        if (x !== pin.x || y !== pin.y) {
          pin.x = x;
          pin.y = y;
          pin.el.style.transform = translate(x, y);
        }
        if (p.lift !== pin.lift) {
          pin.lift = p.lift;
          pin.el.style.setProperty('--os-pin-lift', `${p.lift}px`);
        }
      }
      if (p.shown !== pin.shown) {
        pin.shown = p.shown;
        pin.el.classList.toggle('on', p.shown);
      }
      const crowd = crowded[i] && !pin.cand.locked && p.shown;
      if (crowd !== pin.crowd) {
        pin.crowd = crowd;
        pin.el.classList.toggle('crowd', crowd);
      }
      if (crowd && pin.plumb && pin.footTick) {
        const len = tenth(Math.max(0, spans[i]!.foot - pin.head.y));
        if (len !== pin.plumbLen) {
          pin.plumbLen = len;
          pin.plumb.style.transform = `scaleY(${len.toFixed(1)})`;
          pin.footTick.style.transform = translate(0, len);
        }
      }
      if (pin.cand.locked !== pin.locked) {
        pin.locked = pin.cand.locked;
        pin.el.classList.toggle('locked', pin.locked);
      }
    }

    if (at && tagBox) {
      if (!lockOn) {
        lockOn = true;
        lock.classList.add('on');
      }
      const x = tenth(at.x);
      const top = tenth(at.top);
      const base = tenth(at.base);
      const half = tenth(at.half);
      if (x !== lockWas.x || top !== lockWas.top || base !== lockWas.base || half !== lockWas.half) {
        lockWas.x = x;
        lockWas.top = top;
        lockWas.base = base;
        lockWas.half = half;
        corners[0].style.transform = translate(x - half, top);
        corners[1].style.transform = translate(x + half, top);
        corners[2].style.transform = translate(x - half, base);
        corners[3].style.transform = translate(x + half, base);
        ring.style.transform = translate(x, top);
      }
      const tx = tenth(tagBox.x0);
      const ty = tenth(tagBox.y0);
      if (tx !== lockWas.tx || ty !== lockWas.ty) {
        lockWas.tx = tx;
        lockWas.ty = ty;
        lockTag.style.transform = translate(tx, ty);
      }
      if (flip !== lockFlip) {
        lockFlip = flip;
        lock.classList.toggle('flip', flip);
      }
    } else if (lockOn) {
      lockOn = false;
      lock.classList.remove('on');
    }

    if (route) {
      if (pts) {
        const d = routePath(pts);
        leader.setAttribute('d', d);
        glow.setAttribute('d', d);
        const end = pts[pts.length - 1];
        dot.setAttribute('cx', end[0].toFixed(1));
        dot.setAttribute('cy', end[1].toFixed(1));
      }
      routed = !!pts;
    }
    const on = leaderWanted && routed;
    if (on !== linesOn) {
      linesOn = on;
      lines.classList.toggle('on', on);
    }
  }

  const onResize = (): void => {
    measureDirty = true;
    rowDirty = true;
  };

  /** Whether the screen that owns these pins wants them shown; whether they do also depends on suspendPins. */
  let wanted = false;

  function doShow(): void {
    if (shown) return;
    shown = true;
    root.hidden = false;
    measureDirty = true;
    framesDirty = true;
    sizesDirty = true;
    rowDirty = true;
    routeKey = [];
    window.addEventListener('resize', onResize);
    fonts?.addEventListener('loadingdone', rowMoved);
    if (!city) return;
    // One set of labels: the city's own plates fade while the pins name the towers (pins.css).
    if (showing++ === 0) document.documentElement.dataset.osPins = 'on';
    unhook = city.onFrame(tick);
  }

  function doHide(): void {
    if (!shown) return;
    shown = false;
    root.hidden = true;
    window.removeEventListener('resize', onResize);
    fonts?.removeEventListener('loadingdone', rowMoved);
    if (unhook) {
      unhook();
      unhook = null;
      if (--showing === 0) delete document.documentElement.dataset.osPins;
    }
    // Nothing stays drawn to flash at its old place when they show again.
    for (const pin of pins) {
      pin.shown = false;
      pin.el.classList.remove('on');
    }
    lockOn = false;
    lock.classList.remove('on');
    linesOn = false;
    lines.classList.remove('on');
  }

  const sync = (): void => {
    if (wanted && (suspendedFor === null || suspendedFor === api)) doShow();
    else doHide();
  };
  syncs.add(sync);

  const api: OsPins = {
    show() {
      wanted = true;
      sync();
    },
    hide() {
      wanted = false;
      sync();
    },
    setTargets(t) {
      targets = t.slice();
      if (active) active = targets.find((x) => x.id === active!.id) ?? null;
      if (city && districts === null) {
        districts = city.standing();
        districtsKey = districts.join('\n');
      }
      build();
    },
    setActive(id, row) {
      const t = id ? targets.find((x) => x.id === id) ?? null : null;
      if (t !== active || row !== activeRow) rowDirty = true;
      if (sized && row !== activeRow) {
        if (activeRow) sized.unobserve(activeRow);
        if (t && row) sized.observe(row);
      }
      active = t;
      activeRow = t ? row : null;
      drawActive();
    },
  };
  return api;
}
