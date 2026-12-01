/**
 * The school (Phase 4 Task 30), on the screens' shell (screens redesign
 * stage 5, Task 7): what the city has learned, each claim with its number.
 * `#/school` opens the ledger: the head (the title, then the figures), the
 * signature under it, and a row per net, the master and his kinds of work
 * with their grants, the arenas, the voyages, the graduates and the
 * training, each a headline and its figures, the sentence behind Why.
 *
 * The signature is the net map (school-map.ts): the six nets round the
 * master, drawn in the region kept for the 3D net view, a box whose size and
 * place never move with the data. Hovering a net lights its row; clicking it
 * opens its page.
 *
 * The campus is pinned: the nets and the master on the observatory's dome,
 * the voyages and graduates on the library, the training on the clock tower,
 * an arena on its district and a graduate on its agent's tower. Before the
 * campus stands, its rows have no pin.
 *
 * `#/school/<section>` lands on a section (the observatory's dome opens
 * `#/school/master`); `#/school/nets/<net>`, `#/school/voyages/<id>` and
 * `#/school/graduates/<id>` open a page each (rebuilt in Task 8). School only
 * reads: every key on it is a look. Updates from the event stream.
 */
import { SEALED_USES } from '../../../shared/school-rules';
import type { ArenaInfo, FirmView, Graduate, Interval, NetCard, NetVersion, VoyageView } from '../../../shared/types';
import { api, type EngineEvent, type NetDetail, type SchoolView } from '../api';
import { placeHref, routeHref, SCHOOL_SECTIONS, type Route } from '../router';
import { cleanText } from './board';
import { ago, el, plural } from './controls';
import { svgEl } from './firms';
import { osKey } from './os/control';
import type { OsCity, PinTarget } from './os/pins';
import { figure as headFigure, agreementScales, rangefinder, readoutRow, tickStrip, type Readout } from './os/readout';
import { mountScreen } from './os/screen';
import type { Tone } from './os/tokens';
import { coalesce, namesOf, secHead, setTrail } from './pages';
import { drawNetMap, netMapRegion } from './school-map';
import {
  agreementLine,
  arenaCount,
  arenaReadouts,
  CAMPUS_NAME,
  diffText,
  downloadLine,
  fixed,
  gateHours,
  gateLine,
  grantLine,
  grantReadouts,
  graduateReadouts,
  hoursText,
  intervalText,
  kindLabel,
  kindReadouts,
  loraLine,
  loraReadouts,
  loraSetAside,
  NET_BIAS,
  NET_LABEL,
  NET_LEARNS,
  netLine,
  netNode,
  netReadouts,
  SCORE_KEY,
  schoolFigures,
  schoolPinFigure,
  SECTION_TITLE,
  sealedLine,
  signed,
  STATUS_WORD,
  streamWords,
  trainerLine,
  trainLine,
  TRAIN_KIND,
  trainReadouts,
  untrainedWhen,
  voyageLine,
  voyageReadouts,
} from './school-words';
import { longDate, shortDate } from './story';
import './market.css';
import './school.css';
import { clock } from './time-words';

export type SchoolRoute = Extract<Route, 'school' | 'net' | 'voyage' | 'graduate'>;

export interface SchoolScreen {
  show(route: SchoolRoute, id: string | null): void;
  hide(): void;
}

export interface SchoolOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: with it, the campus's rows are pinned on its buildings once it stands, an arena on its district. */
  city?: OsCity;
}

type Section = (typeof SCHOOL_SECTIONS)[number];

const hm = (iso: string): string => clock(iso);
const repoShort = (full: string): string => cleanText(full.split('/')[1] ?? full, 60);
/** Seconds as a clerk would note them: "41 s", "12 min", "2 h 10 min". */
function duration(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const m = Math.round(seconds / 60);
  if (m < 90) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

// ---------------------------------------------------------------- the engraved plates

/**
 * An interval on a ruled scale, as a draughtsman marks a tolerance: the
 * score's interval as a bronze segment with its value as a pointer above,
 * a reference interval (the baseline) beneath it in faint ink with its own
 * mark, and, when given, a dashed bronze mark at a threshold.
 */
function ciplate(score: Interval, ref: Interval | null, scale: { min: number; max: number }, opts: { mark?: number; label: string; width?: number } = { label: '' }): SVGSVGElement {
  const w = opts.width ?? 150;
  const svg = svgEl('svg', { width: w + 2, height: 20, viewBox: `-1 0 ${w + 2} 20`, role: 'img', 'aria-label': opts.label }, 'ciplate');
  const x = (v: number): number => r1(((Math.max(scale.min, Math.min(scale.max, v)) - scale.min) / (scale.max - scale.min)) * w);
  const y = 12.5;
  svg.append(svgEl('line', { x1: 0, y1: y, x2: w, y2: y }, 'ciplate-rule'));
  for (let i = 0; i <= 4; i++) {
    const tx = Math.round((w * i) / 4) + 0.5 - (i === 4 ? 1 : 0);
    svg.append(svgEl('line', { x1: tx, y1: y, x2: tx, y2: y + (i % 2 === 0 ? 4 : 2.5) }, 'ciplate-tick'));
  }
  if (opts.mark !== undefined) {
    const mx = x(opts.mark) + 0.5;
    svg.append(svgEl('line', { x1: mx, y1: 2, x2: mx, y2: 18 }, 'ciplate-mark'));
  }
  if (ref) {
    svg.append(svgEl('line', { x1: x(ref.lo), y1: y + 4.5, x2: Math.max(x(ref.hi), x(ref.lo) + 1), y2: y + 4.5 }, 'ciplate-ref'));
    svg.append(svgEl('line', { x1: x(ref.value) + 0.5, y1: y + 2.5, x2: x(ref.value) + 0.5, y2: y + 6.5 }, 'ciplate-ref-mark'));
  }
  const lo = x(score.lo);
  const hi = Math.max(x(score.hi), lo + 1);
  svg.append(svgEl('line', { x1: lo, y1: y, x2: hi, y2: y }, 'ciplate-ci'));
  svg.append(svgEl('path', { d: `M${lo + 0.5} ${y - 3}V${y + 3}M${hi - 0.5} ${y - 3}V${y + 3}` }, 'ciplate-cap'));
  const vx = x(score.value);
  svg.append(svgEl('path', { d: `M${vx - 3} 3H${vx + 3}L${vx} 9Z` }, 'ciplate-pointer'));
  return svg;
}

/** The scale a net's plate is ruled on: from zero to the first tenth above both intervals, never under 0.3. */
function netScale(v: Pick<NetVersion, 'score' | 'baseline'>): { min: number; max: number } {
  const top = Math.max(v.score.hi, v.baseline.hi, 0.25);
  return { min: 0, max: Math.ceil(top * 10 + 1e-9) / 10 };
}

/**
 * A net's versions as a plate: each version a point with its interval as a
 * whisker, the line through the values in bronze, the baseline ruled across
 * in faint dashes, the scale at the left. Drawn only from two or more
 * versions; the caller says so otherwise.
 */
function netplot(versions: Array<Omit<NetVersion, 'path'>>, metric: NetVersion['metric']): SVGSVGElement {
  const vs = [...versions].sort((a, b) => a.version - b.version);
  const W = 640;
  const H = 150;
  const L = 40;
  const top = Math.max(...vs.map((v) => Math.max(v.score.hi, v.baseline.hi)), 0.2);
  const ymax = Math.ceil(top * 10 + 1e-9) / 10;
  const x = (i: number): number => r1(L + ((i + 0.5) / vs.length) * (W - L));
  const y = (v: number): number => r1(10 + (1 - Math.max(0, Math.min(ymax, v)) / ymax) * H);
  const word = metric === 'mae' ? 'error' : 'Brier';
  const first = vs[0];
  const last = vs.at(-1)!;
  const svg = svgEl('svg', { viewBox: `0 0 ${W + 12} ${H + 44}`, role: 'img', preserveAspectRatio: 'xMinYMid meet', 'aria-label': `${word} by version, from ${fixed(first.score.value)} at v${first.version} to ${fixed(last.score.value)} at v${last.version}, each with its 95% interval, against the baseline` }, 'netplot');
  // The scale: a hairline every tenth (every twentieth under 0.3), its figure at the left.
  const step = ymax <= 0.3 ? 0.05 : 0.1;
  for (let v = 0; v <= ymax + 1e-9; v += step) {
    const gy = y(v) + 0.5;
    svg.append(svgEl('line', { x1: L, y1: gy, x2: W, y2: gy }, v === 0 ? 'netplot-rule' : 'netplot-grid'));
    const t = svgEl('text', { x: L - 8, y: gy + 3.5, 'text-anchor': 'end' }, 'netplot-axis');
    t.textContent = fixed(v);
    svg.append(t);
  }
  // The baseline each version was measured against, stepped across the field.
  let d = '';
  vs.forEach((v, i) => {
    const bx = x(i);
    d += `${i === 0 ? 'M' : 'L'}${bx} ${y(v.baseline.value)}`;
  });
  svg.append(svgEl('path', { d }, 'netplot-base'));
  // The scores: the line through them, then each version's whisker and point.
  svg.append(svgEl('path', { d: vs.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i)} ${y(v.score.value)}`).join('') }, 'netplot-line'));
  vs.forEach((v, i) => {
    const px = x(i);
    svg.append(svgEl('path', { d: `M${px} ${y(v.score.lo)}V${y(v.score.hi)}M${px - 3} ${y(v.score.lo)}H${px + 3}M${px - 3} ${y(v.score.hi)}H${px + 3}` }, 'netplot-whisker'));
    svg.append(svgEl('circle', { cx: px, cy: y(v.score.value), r: 2.8 }, `netplot-point${v.trusted ? ' trusted' : ''}${v.current ? ' current' : ''}`));
    const t = svgEl('text', { x: px, y: H + 26, 'text-anchor': 'middle' }, `netplot-tick-label${v.current ? ' current' : ''}`);
    t.textContent = `v${v.version}`;
    svg.append(t);
  });
  const dates = svgEl('text', { x: L, y: H + 40 }, 'netplot-axis');
  dates.textContent = `${shortDate(first.at)} to ${shortDate(last.at)}`;
  svg.append(dates);
  const key = svgEl('text', { x: W, y: H + 40, 'text-anchor': 'end' }, 'netplot-axis');
  key.textContent = `${word} with its 95% interval; the baseline dashed`;
  svg.append(key);
  return svg;
}

/** The best kept genome of each scored generation, as a plate like a net's; drawn only from two or more. */
function genplot(v: VoyageView): SVGSVGElement {
  const gens: Array<{ g: number; best: VoyageView['scores'][number] }> = [];
  for (let g = 1; g <= v.of; g++) {
    const scored = v.scores.filter((s) => s.generation === g && s.scored !== false);
    if (!scored.length) continue;
    gens.push({ g, best: scored.reduce((a, b) => (b.mean > a.mean ? b : a)) });
  }
  const W = 640;
  const H = 120;
  const L = 40;
  const x = (i: number): number => r1(L + ((i + 0.5) / gens.length) * (W - L));
  const y = (val: number): number => r1(10 + (1 - Math.max(0, Math.min(1, val))) * H);
  const svg = svgEl('svg', { viewBox: `0 0 ${W + 12} ${H + 44}`, role: 'img', preserveAspectRatio: 'xMinYMid meet', 'aria-label': `The best genome of each generation, from ${fixed(gens[0].best.mean)} to ${fixed(gens.at(-1)!.best.mean)}, each with its 95% interval` }, 'genplot netplot');
  for (let val = 0; val <= 1.0001; val += 0.25) {
    const gy = y(val) + 0.5;
    svg.append(svgEl('line', { x1: L, y1: gy, x2: W, y2: gy }, val === 0 ? 'netplot-rule' : 'netplot-grid'));
    const t = svgEl('text', { x: L - 8, y: gy + 3.5, 'text-anchor': 'end' }, 'netplot-axis');
    t.textContent = fixed(val);
    svg.append(t);
  }
  svg.append(svgEl('path', { d: gens.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i)} ${y(p.best.mean)}`).join('') }, 'netplot-line'));
  gens.forEach((p, i) => {
    const px = x(i);
    svg.append(svgEl('path', { d: `M${px} ${y(p.best.lo)}V${y(p.best.hi)}M${px - 3} ${y(p.best.lo)}H${px + 3}M${px - 3} ${y(p.best.hi)}H${px + 3}` }, 'netplot-whisker'));
    svg.append(svgEl('circle', { cx: px, cy: y(p.best.mean), r: 2.8 }, 'genplot-point netplot-point trusted'));
    const t = svgEl('text', { x: px, y: H + 26, 'text-anchor': 'middle' }, 'netplot-tick-label');
    t.textContent = p.g === 1 ? 'seeded' : `gen ${p.g}`;
    svg.append(t);
    const n = svgEl('text', { x: px, y: H + 40, 'text-anchor': 'middle' }, 'netplot-axis');
    n.textContent = cleanText(p.best.name, 24);
    svg.append(n);
  });
  return svg;
}


// ---------------------------------------------------------------- drawing in place

/** What each drawn part last showed, so a part is drawn again only when what it says changes. */
const drawn = new WeakMap<HTMLElement, string>();

/** Sets `host`'s children from `build` when `key` changed; a key or link that held focus (data-focus) gets it back. */
function draw(host: HTMLElement, key: string, build: () => Array<Node | null>): void {
  if (drawn.get(host) === key) return;
  drawn.set(host, key);
  const a = document.activeElement as HTMLElement | null;
  const mark = a && host.contains(a) ? a.closest<HTMLElement>('[data-focus]')?.dataset.focus : undefined;
  host.replaceChildren(...build().filter((n): n is Node => n !== null));
  if (mark) host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
}

/** What a row is made of: its designator's number when pinned, a meta line, its headline, its figures, an instrument, its sentence. */
interface RowSpec {
  /** The row's own kinds (net, master, kind, grant, arena, voyage, graduate, lora, gate, train): each a class `<kind>-row`. */
  kind: string;
  data: Record<string, string>;
  /** The pin it aims at: its target id and number, or null for a row with no subject standing. */
  pin: { id: string; n: number } | null;
  meta?: Array<Node | string>;
  /** The headline: its words, and the page it opens (a look), if any. */
  title: string;
  href?: string;
  /** Extra words after the headline (", on " and a repo). */
  titleRest?: Array<Node>;
  reads: Readout[];
  inst?: Element | null;
  /** The full sentences, behind the section's Why; the first also stands on the headline's hover. */
  why: HTMLElement[];
  tone?: Tone;
}

const p = (cls: string, text: string): HTMLElement => el('p', cls, text);

/** One row on the shell: the designator, the meta line and headline, the figures, the instrument, the sentences. */
function rowOf(s: RowSpec): HTMLElement {
  const li = el('li', `sch-row ${s.kind.split(' ').map((k) => `${k}-row`).join(' ')}`);
  Object.assign(li.dataset, s.data);
  if (s.tone) li.dataset.tone = s.tone;
  if (s.pin) li.dataset.target = s.pin.id;
  const des = el('span', 'sch-des os-figs', s.pin ? String(s.pin.n).padStart(2, '0') : '');
  des.setAttribute('aria-hidden', 'true');
  const main = el('div', 'sch-main');
  if (s.meta?.length) {
    const meta = el('p', 'sch-meta os-figs');
    meta.append(...s.meta);
    main.append(meta);
  }
  const h = el('h3', 'sch-title');
  if (s.href) {
    const a = el('a', 'sch-name', s.title);
    a.href = s.href;
    a.dataset.focus = 'name';
    h.append(a);
  } else h.append(el('span', 'sch-name', s.title));
  if (s.titleRest) h.append(...s.titleRest);
  const said = s.why.map((w) => w.textContent ?? '').filter(Boolean);
  if (said.length) h.title = said[0];
  main.append(h);
  const reads = readoutRow(s.reads);
  reads?.classList.add('sch-reads');
  let inst: HTMLElement | null = null;
  if (s.inst) {
    inst = el('div', 'sch-inst');
    inst.append(s.inst);
  }
  const why = el('div', 'sch-why');
  why.append(...s.why);
  li.append(des, main);
  if (reads) li.append(reads);
  if (inst) li.append(inst);
  if (s.why.length) li.append(why);
  return li;
}

/** A kind's run of decisions on the agreement scales' own line (os/readout.ts), its one run over every repo. */
function kindScale(agreed: number, of: number): HTMLElement | null {
  if (!(of > 0)) return null;
  const box = el('div', 'os-agree');
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', `The master agreed with you on ${agreed} of its last ${of} decisions of this kind`);
  const row = el('div', 'os-agree-row');
  row.dataset.scale = 'all';
  row.append(el('span', 'os-agree-v os-figs', `${agreed}/${of}`), tickStrip(agreed, of, 'all'));
  box.append(row);
  return box;
}

const ARENA_KIND: Record<ArenaInfo['kind'], string> = { planted: 'planted bugs', past: 'past changes' };

/** The section sentence each Why opens, above its rows. */
const SECTION_KEY: Record<Section, string> = {
  nets: SCORE_KEY,
  master:
    'The master predicts what you will decide before you do, and is scored only against what you then did; the city’s own acts never count. Autonomy is offered one kind of work on one repo at a time, after the master has agreed with you on 50 of that kind at 95%, the last ten on that repo too, and the repo has a test command. The city then acts only where the master is at least 90% sure, and the grant is suspended as soon as the agreement falls short, or taken back by your revert.',
  arenas: `An arena is a set of tasks cut from one of your repos: bugs planted in it, or changes it has already seen. Each is checked by running the repo’s own suite in the sandbox. Its sealed tasks are kept for claims alone and may be used ${SEALED_USES} times before they are spent.`,
  voyages: 'A voyage breeds agents on an arena through Beagle: the seeded local agents first, then eight children a generation, each raced on the arena’s tasks. Its champion claims only what it beat on the sealed tasks, and only local models race; Claude agents are never compared.',
  graduates: 'A graduate is a LoRA on the base model, trained from changes that survived in your repos, that beat its base on a sealed race. It joins the roster as an agent on the local backend, and a firm may hire it.',
  training: 'Training runs in its own sandbox only when the gate holds: on power, idle, inside the window, cool, with disk, and no local job waiting. It yields to real work and resumes from its last checkpoint; a LoRA that pauses loses the steps since, and its optimizer starts afresh.',
};

/**
 * The school's screen: the ledger at `#/school` on the screens' shell, or a net's, a voyage's or a graduate's page
 * under the same title. The campus inspector and the city's school state are the main module's; this reads the
 * school whole.
 */
export function createSchool(parent: HTMLElement, opts: SchoolOptions): SchoolScreen {
  const screen = mountScreen(parent, 'school', { title: 'School', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  const { head, list: body, sheet } = screen;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;

  // ---------------------------------------------------------------- the head
  // A page's trail back to the school stands over its title; on the school itself it is hidden, and stays so.
  const trail = el('nav', 'detail-trail');
  trail.setAttribute('aria-label', 'Where this is');
  trail.hidden = true;
  head.insertBefore(trail, title);
  const figs = el('div', 'school-figs');
  const sub = el('p', 'detail-sub school-sub');
  sub.hidden = true;
  // The slim bar the head folds to once the list scrolls: the title and the figures in small, for the eye.
  const slim = el('div', 'school-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimTitle = el('span', 'school-slim-title', 'School');
  const slimFigs = el('span', 'school-slim-figs os-figs');
  slim.append(slimTitle, slimFigs);
  head.append(figs, sub, slim);

  // ---------------------------------------------------------------- the list
  const trouble = el('p', 'school-trouble');
  trouble.hidden = true;
  // The signature: the region kept for the 3D net view, first in the list, its box fixed (school.css).
  const region = netMapRegion();
  const ledger = el('div', 'school-ledger');
  const pageHost = el('div', 'school-page-host');
  body.append(trouble, region, ledger, pageHost);

  /** The sections whose sentences are open behind Why. */
  const open = new Set<Section>();
  const parts = new Map<Section, { sec: HTMLElement; count: HTMLElement; why: HTMLButtonElement; key: HTMLElement; rows: HTMLElement; after: HTMLElement }>();
  for (const s of SCHOOL_SECTIONS) {
    const sec = el('section', 'school-part');
    sec.dataset.sec = s;
    sec.id = `school-${s}`;
    sec.dataset.open = 'false';
    const h = el('h2', 'school-sec-head');
    h.id = `school-sec-${s}`;
    sec.setAttribute('aria-labelledby', h.id);
    const count = el('span', 'school-sec-count os-figs');
    const key = p('school-key', SECTION_KEY[s]);
    key.id = `school-key-${s}`;
    const why = osKey('Why', 'look', () => {
      if (open.has(s)) open.delete(s);
      else open.add(s);
      openWhy(s);
    }, { className: 'school-why-key' });
    why.setAttribute('aria-expanded', 'false');
    why.setAttribute('aria-controls', sec.id);
    why.setAttribute('aria-label', `Why: ${SECTION_TITLE[s]}`);
    h.append(el('span', 'school-sec-name', SECTION_TITLE[s]), count, why);
    const rows = el('ol', 'school-rows');
    rows.setAttribute('aria-labelledby', h.id);
    const after = el('div', 'school-after');
    sec.append(h, key, rows, after);
    ledger.append(sec);
    parts.set(s, { sec, count, why, key, rows, after });
  }
  function openWhy(s: Section): void {
    const part = parts.get(s)!;
    const on = open.has(s);
    part.sec.dataset.open = String(on);
    part.why.setAttribute('aria-expanded', String(on));
  }

  // A row aimed at lights its net on the map, as a net aimed at on the map lights its row (through the shell).
  let litNet: string | null = null;
  function light(net: string | null): void {
    if (net === litNet) return;
    litNet = net;
    for (const n of region.querySelectorAll<SVGElement>('.netmap-net, .netmap-master')) n.classList.toggle('is-lit', (n.dataset.net ?? 'master') === net);
  }
  const netAt = (n: EventTarget | null): string | null => (n instanceof Element ? n.closest<HTMLElement>('.net-row')?.dataset.net ?? null : null);
  ledger.addEventListener('pointerover', (e) => light(netAt(e.target)));
  ledger.addEventListener('pointerleave', () => light(ledger.contains(document.activeElement) ? netAt(document.activeElement) : null));
  ledger.addEventListener('focusin', (e) => light(netAt(e.target)));
  ledger.addEventListener('focusout', (e) => light(netAt(e.relatedTarget)));

  let route: SchoolRoute = 'school';
  let id: string | null = null;
  let view: SchoolView | null = null;
  let firms: FirmView[] = [];
  let net: NetDetail | null = null;
  let netWanted: string | null = null;
  let scrollTo: string | null = null;
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const read = coalesce(async () => {
    const wantRoute = route;
    const wantId = id;
    try {
      const [v, fs] = await Promise.all([api.school(), api.firms().catch(() => firms)]);
      view = v;
      firms = fs;
      trouble.hidden = true;
      if (wantRoute === 'net' && wantId) {
        netWanted = wantId;
        try {
          const d = await api.net(wantId as NetDetail['net']);
          if (netWanted === wantId) net = d;
        } catch (err) {
          if (netWanted === wantId) {
            net = null;
            trouble.textContent = err instanceof Error && /unknown net/.test(err.message) ? 'There is no such net.' : `The engine did not answer for the net. ${err instanceof Error ? err.message : String(err)}`;
            trouble.hidden = false;
          }
        }
      }
    } catch (err) {
      trouble.textContent = `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.reconnected') return read();
    if (/^(train\.|net\.|voyage\.|graduate\.|arena\.|autonomy\.|settings\.|agent\.|firm\.)/.test(e.type)) read();
  }

  // The map is drawn at the region's own size, again when the region is laid out anew (a window resized).
  let mapKey = '';
  function drawMap(v: SchoolView): void {
    const w = region.clientWidth;
    const h = region.clientHeight;
    const nodes = v.nets.map(netNode);
    const m = v.nets.find((n) => n.net === 'master');
    const a = m?.current?.agreement?.value;
    const master = { agreement: typeof a === 'number' && Number.isFinite(a) ? a : null, trusted: m?.status === 'trusted' };
    const key = JSON.stringify([nodes, master, w, h]);
    if (key === mapKey) return;
    mapKey = key;
    drawNetMap(region, nodes, master);
    if (litNet) {
      const k = litNet;
      litNet = null;
      light(k);
    }
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => view && route === 'school' && screen.shown && drawMap(view)).observe(region);

  // ---------------------------------------------------------------- shared helpers for the pages (Task 8 rebuilds them)

  const names = () => namesOf(firms);

  function table(cls: string, label: string, cols: Array<[string, string]>): HTMLElement {
    const t = el('div', `school-table ${cls}`);
    t.setAttribute('role', 'table');
    t.setAttribute('aria-label', label);
    const h = el('div', 'school-head');
    h.setAttribute('role', 'row');
    for (const [c, text] of cols) {
      const th = el('span', `school-th ${c}`, text);
      th.setAttribute('role', 'columnheader');
      h.append(th);
    }
    t.append(h);
    return t;
  }

  function cell(cls: string, ...nodes: Array<Node | string>): HTMLElement {
    const c = el('div', `school-cell ${cls}`);
    c.setAttribute('role', 'cell');
    c.append(...nodes);
    return c;
  }

  function row(cls: string, data: Record<string, string>): HTMLElement {
    const r = el('div', `school-row ${cls}`);
    r.setAttribute('role', 'row');
    Object.assign(r.dataset, data);
    return r;
  }

  /** What stands in an empty section: one sentence saying why, never a blank. */
  const empty = (text: string): HTMLElement => el('p', 'school-empty', text);

  /** A score with its interval and n, as a cell: the figure, then the interval small beneath. */
  function scoreCell(cls: string, i: Interval, metric: NetVersion['metric']): HTMLElement {
    const c = cell(cls);
    c.append(el('span', 'net-score', `${metric === 'mae' ? 'Error' : 'Brier'} ${fixed(i.value)}`), el('span', 'net-ci', `${fixed(i.lo)} to ${fixed(i.hi)}, ${i.n} rows`));
    return c;
  }

  const voyageName = (v: VoyageView): string => `Voyage on ${repoShort(v.repo ?? v.arena)}`;

  function graduateName(g: Graduate): string {
    return g.agentId ? names().agent(g.agentId) : cleanText(g.id, 40);
  }
  function hiredBy(g: Graduate): string | null {
    if (!g.agentId) return null;
    const f = firms.find((x) => x.agents.some((a) => a.id === g.agentId));
    return f ? cleanText(f.name, 80) : null;
  }

  // ---------------------------------------------------------------- the ledger's rows

  /** Where each row's subject stands, read once a render: the campus's buildings, the districts standing, the agents with a tower. */
  interface Standing {
    campus: boolean;
    repos: Set<string>;
    agent(id: string): boolean;
  }

  function standingNow(): Standing {
    const c = opts.city;
    return {
      campus: !!c?.frameOf('campus:dome'),
      repos: new Set(c?.standing() ?? []),
      agent: (a) => !!c?.frameOf(`agent:${a}`),
    };
  }

  /** The rows and their pins, in list order: what each section draws, and the targets the shell pins. */
  function ledgerRows(v: SchoolView, st: Standing, now: number): { rows: Map<Section, RowSpec[]>; targets: PinTarget[] } {
    const targets: PinTarget[] = [];
    const rows = new Map<Section, RowSpec[]>(SCHOOL_SECTIONS.map((s) => [s, []]));
    const pin = (id: string, at: string | null, name: string, fig: string, tone: Tone): RowSpec['pin'] => {
      if (!at) return null;
      const n = targets.length + 1;
      targets.push({ id, n, at, name, figure: fig, tone });
      return { id, n };
    };
    const trusted = v.nets.filter((n) => n.status === 'trusted').length;
    const dome = (id: string): RowSpec['pin'] => pin(id, st.campus ? 'campus:dome' : null, CAMPUS_NAME.dome, schoolPinFigure('dome', v, now), trusted ? 'ok' : 'quiet');
    const sailing = v.voyages.some((x) => x.status === 'sailing' && !x.queued);
    const library = (id: string): RowSpec['pin'] => pin(id, st.campus ? 'campus:library' : null, CAMPUS_NAME.library, schoolPinFigure('library', v, now), sailing || v.graduates.length ? 'ok' : 'quiet');

    // The nets, the master last of them on the map's own order, then the master's section.
    for (const n of v.nets.filter((x) => x.net !== 'master')) {
      const why = [p('net-learns', `Learns ${NET_LEARNS[n.net] ?? ''}.`), p('net-line', untrainedWhen(n, v.settings, v.gate.light))];
      if (n.selfSelected) why.push(p('net-self', 'Partly self-selected: since the appraiser began moving awards, its rows are the bids it chose.'));
      const bias = NET_BIAS[n.net];
      if (bias) why.push(p('net-self net-bias', bias));
      rows.get('nets')!.push({
        kind: 'net',
        data: { net: n.net, status: n.status },
        pin: dome(`net:${n.net}`),
        meta: [el('span', `sch-state s-${n.status}`, STATUS_WORD[n.status])],
        title: NET_LABEL[n.net] ?? cleanText(n.net, 40),
        href: placeHref('net', n.net),
        reads: netReadouts(n),
        why,
        tone: netNode(n).tone,
      });
    }

    const m = v.nets.find((n) => n.net === 'master');
    if (m) {
      const cur = m.current;
      const why = [p('net-line', netLine(m))];
      if (cur?.agreement) why.push(p('master-line', `${intervalText(cur.agreement, 'agreement')}: how often its call at even odds matched yours, reported beside its Brier, never instead.`));
      else why.push(p('master-line', m.status === 'thin' ? `The master is thin: ${netLine(m)}` : `The master is ${STATUS_WORD[m.status]}. ${netLine(m)}`));
      const reads = netReadouts(m);
      if (cur?.agreement) reads.splice(2, 0, { v: fixed(cur.agreement.value), k: `agreement, ${fixed(cur.agreement.lo)} to ${fixed(cur.agreement.hi)}` });
      rows.get('master')!.push({
        kind: 'net master',
        data: { net: 'master', status: m.status },
        pin: dome('net:master'),
        meta: [el('span', `sch-state s-${m.status}`, STATUS_WORD[m.status])],
        title: NET_LABEL.master,
        href: placeHref('net', 'master'),
        reads,
        why,
        tone: netNode(m).tone,
      });
    }
    for (const a of v.agreements) {
      rows.get('master')!.push({
        kind: 'kind',
        data: { kind: a.kind },
        pin: null,
        title: kindLabel(a.kind),
        reads: kindReadouts(a),
        inst: a.skewed ? null : kindScale(a.agreed, a.rows),
        why: [p('kind-line', agreementLine(a))],
      });
    }
    v.grants.forEach((g, i) => {
      const ag = v.grantAgreements[i];
      const repo = el('a', 'sch-repo', cleanText(g.repo, 80));
      repo.href = placeHref('repo', g.repo);
      rows.get('master')!.push({
        kind: 'grant',
        data: { kind: g.kind, repo: g.repo, state: g.state },
        pin: null,
        meta: [el('span', 'sch-meta-k', 'autonomy')],
        title: kindLabel(g.kind),
        titleRest: [el('span', 'sch-on', ' on '), repo],
        reads: grantReadouts(g),
        inst: ag ? agreementScales({ agreed: ag.agreed, of: ag.rows, here: ag.repoAgreed ?? 0, hereOf: ag.repoRows ?? 0 }) : null,
        why: [p('grant-line', grantLine(g, now))],
      });
    });

    for (const a of v.arenas) {
      const t = a.tasks;
      const why = [p('arena-line', `${t.breeding} breeding, ${t.race} race and ${t.sealed} sealed tasks; ${arenaCount(a)}; ${sealedLine(a)}.`), p('arena-when', `Built ${longDate(a.builtAt)} at ${cleanText(a.sha, 12).slice(0, 7)}.`)];
      if (a.reason) why.push(p('arena-reason', a.reason));
      const key = `repo:${a.repo}`;
      rows.get('arenas')!.push({
        kind: 'arena',
        data: { arena: a.id, status: a.status },
        pin: pin(`arena:${a.id}`, st.repos.has(key) ? key : null, repoShort(a.repo), `arena, ${a.status}`, a.status === 'ready' ? 'ok' : a.status === 'failed' ? 'fail' : 'quiet'),
        meta: [el('span', 'sch-meta-k', ARENA_KIND[a.kind] ?? a.kind)],
        title: cleanText(a.repo, 80),
        href: placeHref('repo', a.repo),
        reads: arenaReadouts(a),
        why,
      });
    }

    const gateOpen = v.gate.heavy.ok === true;
    for (const x of [...v.voyages].sort((a, b) => b.startedAt.localeCompare(a.startedAt))) {
      const said = voyageReadouts(x, now, gateOpen);
      if (!x.queued) said.splice(1, 0, { v: `${x.runs.done}/${x.runs.of}`, k: 'runs' });
      rows.get('voyages')!.push({
        kind: 'voyage',
        data: { voyage: x.id, status: x.queued ? 'queued' : x.status },
        pin: library(`voyage:${x.id}`),
        meta: [el('span', 'sch-meta-k', x.commissionedBy ? `commissioned by ${names().firm(x.commissionedBy)}` : 'the school’s own'), el('span', 'sch-meta-when', x.queued ? 'not yet sailed' : `${shortDate(x.startedAt)}${x.endedAt ? ` to ${shortDate(x.endedAt)}` : ''}`)],
        title: voyageName(x),
        href: placeHref('voyage', x.id),
        reads: said,
        inst: x.of > 0 ? tickStrip(Math.min(x.generation, x.of), x.of, 'gens') : null,
        why: [p('voyage-line', voyageLine(x, { now, gateOpen }))],
      });
    }

    const aside = loraSetAside(v.lora);
    rows.get('graduates')!.push({
      kind: 'lora',
      data: {},
      pin: null,
      meta: [el('span', 'sch-meta-k', cleanText(v.settings.baseModel, 60))],
      title: 'The LoRA',
      reads: loraReadouts(v.lora),
      why: [p('lora-line', loraLine(v.lora)), ...(aside ? [p('lora-aside', aside)] : []), p('lora-base', downloadLine(v.lora, cleanText(v.settings.baseModel, 60)))],
    });
    for (const g of v.graduates) {
      const firm = hiredBy(g);
      const agentKey = g.agentId && st.agent(g.agentId) ? `agent:${g.agentId}` : null;
      rows.get('graduates')!.push({
        kind: 'graduate',
        data: { graduate: g.id },
        pin: agentKey ? pin(`graduate:${g.id}`, agentKey, graduateName(g), `${fixed(g.sealed.value)} sealed`, 'ok') : library(`graduate:${g.id}`),
        meta: [el('span', 'sch-meta-k', firm ? `hired by ${firm}` : 'on the roster, not yet hired'), el('span', 'sch-meta-when', shortDate(g.at))],
        title: graduateName(g),
        href: placeHref('graduate', g.id),
        reads: graduateReadouts(g),
        why: [p('graduate-diff', `Beat its base by ${diffText(g.vsBase)} on the sealed race.`), p('graduate-sealed-line', `${intervalText(g.sealed, 'sealed')}, against the base’s ${fixed(g.baseSealed.value)}; from ${plural(g.examples, 'verified example')}.`)],
      });
    }

    // Training: the gate, its hours this week on a rangefinder, then each recent train.
    const hours = gateHours(v.settings, v.trainedSeconds);
    const running = v.trains.filter((t) => t.status === 'running').length;
    const gateWhy: HTMLElement[] = [];
    if (!v.settings.enabled) {
      const off = el('p', 'gate-off');
      off.append(document.createTextNode('The school is off: nothing trains, no voyage sails and the master makes no prediction. '));
      const a = el('a', 'gate-settings', 'Turn it on in Settings');
      a.href = routeHref('settings');
      off.append(a, document.createTextNode('.'));
      gateWhy.push(off);
    }
    gateWhy.push(p('gate-line', `${gateLine(v.gate.heavy, v.settings.window)}`));
    if (v.gate.light.ok !== v.gate.heavy.ok || v.gate.light.reason !== v.gate.heavy.reason) gateWhy.push(p('gate-line light', `For the nets: ${gateLine(v.gate.light, v.settings.window)}`));
    gateWhy.push(p('trainer-line', trainerLine(v.trainer)));
    const w = v.settings.window;
    gateWhy.push(p('gate-settings-line', `Window ${w.from} to ${w.to}, after ${plural(v.settings.idleMinutes, 'minute')} idle, on power${v.settings.allowLowPower ? ', Low Power allowed' : ''}; ${v.settings.claudeCreditsPerDay} Claude credits a day for the school’s own asks.`));
    const range = rangefinder(hours.label, hours.pct, null);
    range.setAttribute('aria-label', `${range.getAttribute('aria-label')} of its ${hours.hours} hours this week trained`);
    rows.get('training')!.push({
      kind: 'gate',
      data: { open: String(v.gate.heavy.ok) },
      pin: pin('training', st.campus ? 'campus:clock' : null, CAMPUS_NAME.clock, schoolPinFigure('clock', v, now), v.settings.enabled && v.gate.heavy.ok ? 'ok' : 'quiet'),
      meta: [el('span', 'sch-meta-k', v.settings.enabled ? (running ? `${plural(running, 'train')} running` : 'nothing running') : 'the school is off')],
      title: 'The gate',
      reads: [
        v.settings.enabled ? (v.gate.heavy.ok ? { v: 'open', k: 'training may run', tone: 'ok' } : { v: 'shut', k: 'training waits', tone: 'quiet' }) : { v: 'off', k: 'school', tone: 'quiet' },
        { v: hoursText(Math.max(0, v.trainedSeconds || 0)), k: 'trained this week' },
        { v: `${hours.hours} h`, k: 'window a week' },
      ],
      inst: range,
      why: gateWhy,
    });
    for (const t of v.trains) {
      rows.get('training')!.push({
        kind: 'train',
        data: { train: t.id, kind: t.kind, status: t.status },
        pin: null,
        meta: [el('span', 'sch-meta-when', `${shortDate(t.startedAt)} ${clock(t.startedAt)}`)],
        title: TRAIN_KIND[t.kind] ?? cleanText(t.kind, 30),
        reads: trainReadouts(t),
        why: [p('train-line', trainLine(t))],
      });
    }
    return { rows, targets };
  }

  /** What stands under a section's rows: the empty sentence, the arena refusals. */
  function afterRows(s: Section, v: SchoolView): Array<Node | null> {
    switch (s) {
      case 'master': {
        if (v.grants.length) return [];
        const trusted = v.nets.find((n) => n.net === 'master')?.status === 'trusted';
        return [empty(trusted ? 'No autonomy has been asked for yet: no kind of work has reached 50 agreed decisions at 95% on a repo with a test command.' : 'No autonomy has been asked for yet. The school asks only once the master is trusted and has agreed with you on 50 decisions of a kind at 95%.')];
      }
      case 'arenas': {
        const out: Array<Node | null> = [];
        if (v.arenas.length === 0) out.push(empty('No arena. An arena is built only on your click, on the district page of a repo with the market on and a test command; none has been asked for.'));
        if (v.arenaRefusals.length) {
          const list = el('ul', 'arena-refusals');
          for (const r of v.arenaRefusals) {
            const li = el('li', 'arena-refusal');
            li.append(el('span', 'refusal-when', `Refused ${ago(Date.parse(r.at))}: `), el('span', 'refusal-what', `an arena of ${ARENA_KIND[r.kind] ?? r.kind} on ${cleanText(r.repo, 80)}. `), el('span', 'refusal-why', /[.!?]$/.test(r.reason) ? r.reason : `${r.reason}.`));
            list.append(li);
          }
          out.push(list);
        }
        return out;
      }
      case 'voyages':
        return v.voyages.length ? [] : [empty(v.arenas.length ? 'No voyage has sailed. The school sails one on an arena on its next night that the gate allows, or a firm commissions one.' : 'No voyage has sailed. A voyage breeds agents on an arena, and there is no arena yet.')];
      case 'graduates':
        return v.graduates.length ? [] : [empty('No LoRA has graduated. One trains once 100 verified changes are in and the base model is downloaded, and graduates only by beating its base on a sealed race.')];
      case 'training':
        return v.trains.length ? [] : [empty(v.settings.enabled ? 'No train has run yet. The nets train on the school’s next night that the gate allows, once one has enough labels.' : 'No train has run yet; none will while the school is off.')];
      default:
        return [];
    }
  }

  function sectionCount(s: Section, v: SchoolView): string {
    switch (s) {
      case 'nets': {
        const t = v.nets.filter((n) => n.status === 'trusted').length;
        return `${t} of ${v.nets.length} trusted`;
      }
      case 'master': {
        const m = v.nets.find((n) => n.net === 'master');
        return m?.current ? `v${m.current.version}, ${m.status === 'trusted' ? 'trusted' : 'not trusted'}` : m ? STATUS_WORD[m.status] : '';
      }
      case 'arenas':
        return v.arenas.length ? plural(v.arenas.length, 'arena') : 'none';
      case 'voyages': {
        const sailing = v.voyages.filter((x) => x.status === 'sailing' && !x.queued).length;
        return v.voyages.length ? `${plural(v.voyages.length, 'voyage')}${sailing ? `, ${sailing} sailing` : ''}` : 'none';
      }
      case 'graduates':
        return v.graduates.length ? plural(v.graduates.length, 'graduate') : 'none';
      case 'training': {
        const running = v.trains.filter((t) => t.status === 'running').length;
        return running ? `${plural(running, 'train')} running` : v.settings.enabled ? 'nothing running' : 'the school is off';
      }
    }
  }

  function facts(v: SchoolView): string {
    const trusted = v.nets.filter((n) => n.status === 'trusted').length;
    const state = v.settings.enabled ? `The school is on; ${trusted ? `${trusted} of ${v.nets.length} nets are trusted` : 'no net is trusted yet'}${v.graduates.length ? `, ${plural(v.graduates.length, 'graduate')}` : ''}.` : 'The school is off: nothing trains and nothing is offered.';
    return `What the city has learned from your decisions and its own work, each claim with its number. ${state}`;
  }

  // ---------------------------------------------------------------- render

  function renderLedger(v: SchoolView, now: number): void {
    const st = standingNow();
    const { rows, targets } = ledgerRows(v, st, now);
    const minute = Math.floor(now / 60_000);
    for (const s of SCHOOL_SECTIONS) {
      const part = parts.get(s)!;
      part.count.textContent = sectionCount(s, v);
      const specs = rows.get(s)!;
      // A row's sentences are built as elements; the key is what they say, so an unchanged section is left alone.
      const key = JSON.stringify([specs.map((r) => [r.kind, r.data, r.pin, r.title, r.href, r.reads, r.tone, r.meta?.map((x) => (typeof x === 'string' ? x : x.textContent)), r.titleRest?.map((x) => x.textContent), r.why.map((x) => x.textContent), r.inst ? (r.inst.getAttribute('aria-label') ?? r.inst.textContent) : null]), firms.map((f) => [f.id, f.name]), s === 'arenas' ? minute : 0]);
      draw(part.rows, key, () => specs.map(rowOf));
      draw(part.after, JSON.stringify([s, s === 'arenas' ? [v.arenaRefusals, minute] : null, s === 'master' ? [v.grants.length, v.nets.find((n) => n.net === 'master')?.status] : null, s === 'voyages' ? [v.voyages.length, v.arenas.length] : null, s === 'graduates' ? v.graduates.length : null, s === 'training' ? [v.trains.length, v.settings.enabled] : null]), () => afterRows(s, v));
    }
    drawMap(v);
    screen.setTargets(targets, null);
  }

  function render(): void {
    if (!screen.shown) return;
    sheet.root.dataset.page = route;
    const v = view;
    const now = Date.now();
    const onLedger = route === 'school';
    region.hidden = !onLedger;
    ledger.hidden = !onLedger;
    figs.hidden = !onLedger;
    pageHost.hidden = onLedger;
    trail.hidden = onLedger;
    sub.hidden = onLedger;
    if (v) screen.setStream(streamWords(v, now));
    if (onLedger) {
      title.textContent = 'School';
      slimTitle.textContent = 'School';
      draw(pageHost, '', () => []);
      if (!v) return;
      const figures = schoolFigures(v, now);
      figs.title = facts(v);
      draw(figs, JSON.stringify(figures), () => figures.map((x) => headFigure(x.value, x.label, x.tone)));
      draw(slimFigs, JSON.stringify(figures), () =>
        figures.slice(0, 4).map((x) => {
          const s = el('span', `school-slim-fig${x.tone ? ` tone-${x.tone}` : ''}`);
          s.append(el('b', '', x.value), document.createTextNode(` ${x.label}`));
          return s;
        }),
      );
      renderLedger(v, now);
      if (scrollTo) {
        const want = scrollTo;
        scrollTo = null;
        requestAnimationFrame(() => {
          const sec = ledger.querySelector<HTMLElement>(`.school-part[data-sec="${want}"]`);
          if (!sec) return;
          body.scrollTop += sec.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
        });
      }
      return;
    }
    // A page under the school: no pins of its own until Task 8 gives it them.
    screen.setTargets([], null);
    if (route === 'net') {
      const card = v?.nets.find((n) => n.net === id) ?? null;
      const d = net && net.net === id ? net : null;
      const label = id && Object.hasOwn(NET_LABEL, id) ? NET_LABEL[id as keyof typeof NET_LABEL] : cleanText(id ?? '', 40);
      setTrail(trail, [
        ['School', routeHref('school')],
        [SECTION_TITLE.nets, placeHref('school', 'nets')],
        [label, null],
      ]);
      title.textContent = label;
      slimTitle.textContent = label;
      const c = d ?? card;
      sub.textContent = c ? `${netLine(c)} It learns ${NET_LEARNS[c.net]}.${c.selfSelected ? ' Its rows are partly self-selected: since the appraiser began moving awards, they are the bids it chose.' : ''}${NET_BIAS[c.net] ? ` ${NET_BIAS[c.net]}` : ''}` : '';
      if (d) draw(pageHost, JSON.stringify(d), () => [netPage(d)]);
      else if (card && !trouble.hidden) draw(pageHost, '', () => []);
      else if (card) draw(pageHost, JSON.stringify(['card', card]), () => [netPage({ ...card, versions: [] })]);
      else draw(pageHost, '', () => []);
      return;
    }
    if (route === 'voyage') {
      const vv = v?.voyages.find((x) => x.id === id) ?? null;
      setTrail(trail, [
        ['School', routeHref('school')],
        [SECTION_TITLE.voyages, placeHref('school', 'voyages')],
        [vv ? voyageName(vv) : 'Voyage', null],
      ]);
      title.textContent = vv ? voyageName(vv) : 'Voyage';
      slimTitle.textContent = title.textContent;
      if (!vv) {
        sub.textContent = v ? 'There is no such voyage. It may belong to another city.' : '';
        draw(pageHost, '', () => []);
        return;
      }
      sub.textContent = voyageLine(vv, { now, gateOpen: v?.gate.heavy.ok === true });
      const arena = v?.arenas.find((a) => a.id === vv.arena) ?? null;
      draw(pageHost, JSON.stringify([vv, arena, firms.map((f) => [f.id, f.name])]), () => [voyagePage(vv, arena)]);
      return;
    }
    const g = v?.graduates.find((x) => x.id === id) ?? null;
    setTrail(trail, [
      ['School', routeHref('school')],
      [SECTION_TITLE.graduates, placeHref('school', 'graduates')],
      [g ? graduateName(g) : 'Graduate', null],
    ]);
    title.textContent = g ? graduateName(g) : 'Graduate';
    slimTitle.textContent = title.textContent;
    if (!g) {
      sub.textContent = v ? 'There is no such graduate. It may belong to another city.' : '';
      draw(pageHost, '', () => []);
      return;
    }
    const firm = hiredBy(g);
    sub.textContent = `A graduate of the school: a LoRA on ${cleanText(g.base, 60)} that beat its base by ${signed(g.vsBase.diff)} on the sealed race${firm ? `, hired by ${firm}` : ''}.`;
    draw(pageHost, JSON.stringify([g, firms.map((f) => [f.id, f.name, f.agents.map((a) => [a.id, a.name])])]), () => [graduatePage(g)]);
  }

  // ---------------------------------------------------------------- a net's page

  function netPage(d: NetDetail): HTMLElement {
    const page = el('div', 'school-page net-page');
    const sec = el('section', 'school-sec');
    sec.append(secHead('Versions', d.history.length ? plural(d.history.length, 'version') : 'none'));
    const versions = d.versions ?? [];
    if (versions.length >= 2) sec.append(netplot(versions, versions[0].metric));
    else sec.append(el('p', 'netplot-none', versions.length === 1 ? 'One version so far; a plate needs two.' : d.status === 'thin' ? `Not trained yet: ${netLine(d)}` : 'Not trained yet.'));
    if (versions.length) {
      const t = table('version-ledger', 'Every version', [
        ['c-v', 'Version'],
        ['c-score', 'Score, held out'],
        ['c-plate', 'Against its baseline'],
        ['c-rows', 'Rows'],
      ]);
      for (const v of [...versions].sort((a, b) => b.version - a.version)) {
        const r = row('version-row', { version: String(v.version), trusted: String(v.trusted) });
        const vc = cell('c-v');
        vc.append(el('span', 'version-num', `v${v.version}`), el('span', 'version-when', `${shortDate(v.at)} ${hm(v.at)}${v.current ? ', current' : ''}`), el('span', `version-trust ${v.trusted ? 'yes' : 'no'}`, v.trusted ? 'trusted' : 'not trusted'));
        r.append(vc, scoreCell('c-score', v.score, v.metric));
        const plate = cell('c-plate', ciplate(v.score, v.baseline, netScale(v), { label: `${intervalText(v.score, v.metric)}; baseline ${fixed(v.baseline.value)}` }));
        plate.append(el('span', 'net-base', `baseline ${fixed(v.baseline.value)}; difference ${signed(v.vsBaseline.diff)}, ${signed(v.vsBaseline.lo)} to ${signed(v.vsBaseline.hi)}`));
        r.append(plate);
        r.append(cell('c-rows', el('span', 'version-rows', `${v.rows.train} train, ${v.rows.heldOut} held out${v.rows.distilled ? `, ${v.rows.distilled} distilled` : ''}`), el('span', 'version-secs', `${duration(v.seconds)} to train`)));
        t.append(r);
      }
      sec.append(t);
    }
    page.append(sec);
    if (d.net === 'master' && d.current?.agreement) {
      const ag = el('section', 'school-sec');
      ag.append(secHead('Agreement'));
      ag.append(el('p', 'master-line', `${intervalText(d.current.agreement, 'agreement')}, reported beside its Brier, never instead.`));
      page.append(ag);
    }
    return page;
  }

  // ---------------------------------------------------------------- a voyage's page

  function voyagePage(v: VoyageView, arena: ArenaInfo | null): HTMLElement {
    const page = el('div', 'school-page voyage-page');
    const n = names();
    const gens = el('section', 'school-sec');
    const scoredGens = new Set(v.scores.filter((s) => s.scored !== false).map((s) => s.generation)).size;
    gens.append(secHead('Generations', v.queued ? 'none yet' : `${v.generation} of ${v.of}`));
    if (scoredGens >= 2) gens.append(genplot(v));
    else if (!v.queued) gens.append(el('p', 'netplot-none', scoredGens === 1 ? 'One generation scored so far; a plate needs two.' : 'No generation has been scored yet.'));
    if (v.scores.length === 0) gens.append(empty(v.queued ? `${voyageLine(v)} Its first generation is the seeded local agents.` : 'No genome has raced yet.'));
    for (let g = 1; g <= Math.max(v.of, v.generation); g++) {
      const rows = v.scores.filter((s) => s.generation === g);
      if (!rows.length) continue;
      const box = el('div', 'voyage-gen');
      box.dataset.generation = String(g);
      box.append(el('h3', 'school-h3', g === 1 ? 'Generation 1, the seeded local agents' : `Generation ${g}, ${rows.length} ${rows.length === 1 ? 'child' : 'children'} bred`));
      const t = table('genome-ledger', `Generation ${g}`, [
        ['c-name', 'Genome'],
        ['c-score', 'Mean score, 95% interval'],
      ]);
      for (const s of [...rows].sort((a, b) => b.mean - a.mean)) {
        const r = row('genome-row', { genome: s.genome, scored: String(s.scored !== false) });
        const name = cell('c-name');
        name.append(el('span', 'genome-name', cleanText(s.name, 60)));
        if (s.parents.length) name.append(el('span', 'genome-parents', ` bred from ${s.parents.map((p) => cleanText(v.scores.find((x) => x.genome === p)?.name ?? n.agent(p), 40)).join(' and ')}`));
        const promoted = v.promoted.find((p) => p.child === s.genome);
        if (promoted) name.append(el('p', 'genome-promoted', `Beat its parent by ${diffText(promoted)}; kept.`));
        r.append(name);
        if (s.scored === false) r.append(cell('c-score', el('span', 'net-none', 'racing now')));
        else {
          const c = cell('c-score');
          c.append(el('span', 'net-score', fixed(s.mean)), el('span', 'net-ci', `${fixed(s.lo)} to ${fixed(s.hi)}`));
          r.append(c);
        }
        t.append(r);
      }
      box.append(t);
      gens.append(box);
    }
    page.append(gens);

    const champ = el('section', 'school-sec voyage-champion-sec');
    champ.append(secHead('Champion', v.champion ? cleanText(v.champion.name, 40) : 'none'));
    if (!v.champion) champ.append(empty(v.status === 'done' || v.status === 'failed' || v.status === 'capped' ? `No champion was kept${v.reason ? `: ${v.reason.charAt(0).toLowerCase()}${v.reason.slice(1)}` : ''}.` : 'The champion is named when the voyage ends: the best kept genome of its last generation.'));
    else {
      const c = el('div', 'voyage-champion');
      c.append(el('p', 'master-line', `${cleanText(v.champion.name, 60)}, generation ${v.champion.generation}, on ${cleanText(v.champion.model, 60)}.`));
      if (v.sealed) c.append(el('p', 'master-line', `${intervalText(v.sealed, 'sealed')}.`));
      c.append(el('p', 'master-line', v.claim ? 'It beat every seeded local agent on an unspent sealed split, so its claim stands.' : v.reason ? `It makes no claim: ${v.reason.charAt(0).toLowerCase()}${v.reason.slice(1)}${/[.!?]$/.test(v.reason) ? '' : '.'}` : 'It makes no claim yet.'));
      if (v.vsLocal?.length) {
        const t = table('vslocal-ledger', 'Against each seeded local agent', [
          ['c-name', 'Against'],
          ['c-score', 'Difference, 95% interval'],
        ]);
        for (const x of v.vsLocal) {
          const r = row('vslocal-row', { agent: x.agent });
          const sc = cell('c-score');
          sc.append(el('span', `net-score ${x.lo > 0 ? 'better' : 'unclear'}`, signed(x.diff)), el('span', 'net-ci', `${signed(x.lo)} to ${signed(x.hi)}`));
          r.append(cell('c-name', cleanText(x.name, 60)), sc);
          t.append(r);
        }
        c.append(t);
      }
      if (v.notCompared) c.append(el('p', 'jobs-key', v.notCompared));
      champ.append(c);
    }
    page.append(champ);

    const about = el('section', 'school-sec');
    about.append(secHead('Arena and cost'));
    const bits: string[] = [];
    if (arena) bits.push(`Raced on the ${ARENA_KIND[arena.kind]} arena on ${cleanText(arena.repo, 80)}: ${arena.tasks.race} race tasks, ${arena.tasks.sealed} sealed; ${sealedLine(arena)}.`);
    else bits.push(`Raced on arena ${cleanText(v.arena, 60)}.`);
    if (v.sealedUsesSpent) bits.push(`This voyage spent ${plural(v.sealedUsesSpent, 'sealed use')}.`);
    bits.push(`${v.credits.toFixed(2)} credits of local model time${v.commissionedBy ? `, commissioned by ${n.firm(v.commissionedBy)}` : ''}.`);
    bits.push(v.queued ? 'Not yet sailed.' : `Sailed from ${longDate(v.startedAt)}${v.endedAt ? ` to ${longDate(v.endedAt)}` : ''}.`);
    about.append(el('p', 'master-line', bits.join(' ')));
    page.append(about);
    return page;
  }

  // ---------------------------------------------------------------- a graduate's page

  function graduatePage(g: Graduate): HTMLElement {
    const page = el('div', 'school-page graduate-page');
    const sec = el('section', 'school-sec');
    sec.append(secHead('The sealed race', `${plural(g.sealed.n, 'sealed task')}`));
    const sealed = el('div', 'graduate-sealed');
    const its = el('div', 'graduate-score');
    its.append(el('span', 'master-name', 'The graduate'), el('span', 'master-num', fixed(g.sealed.value)), el('span', 'master-note', `${intervalText(g.sealed, 'sealed')}`));
    const base = el('div', 'graduate-score base');
    base.append(el('span', 'master-name', 'Its base'), el('span', 'master-num', fixed(g.baseSealed.value)), el('span', 'master-note', `${intervalText(g.baseSealed, 'sealed')}`));
    sealed.append(its, base);
    sec.append(sealed);
    sec.append(el('p', 'graduate-diff master-line', `Beat its base by ${diffText(g.vsBase)} on the sealed race, so it graduated.`));
    sec.append(el('p', 'jobs-key', 'The race is run outside any voyage, on an arena’s sealed tasks, the graduate and its base on the same tasks; a LoRA graduates only when the whole interval of the difference lies above zero.'));
    page.append(sec);
    const about = el('section', 'school-sec');
    about.append(secHead('Lineage'));
    const firm = hiredBy(g);
    const p = el('p', 'master-line');
    p.append(document.createTextNode(`A LoRA (${cleanText(g.loraId, 40)}) on ${cleanText(g.base, 60)}, trained from ${plural(g.examples, 'verified change')} in your repos, graduated ${longDate(g.at)}. Served as ${cleanText(g.model, 60)}. `));
    if (g.agentId) {
      const a = el('a', 'grant-repo', `${names().agent(g.agentId)}, on the roster`);
      a.href = placeHref('agent', g.agentId);
      p.append(document.createTextNode(firm ? `Hired by ${firm} as ` : 'Stands as '), a, document.createTextNode('.'));
    } else p.append(document.createTextNode('Not yet on the roster.'));
    about.append(p);
    if (g.arenas.length) about.append(el('p', 'master-line', `Raced on ${g.arenas.map((a) => cleanText(a, 60)).join(', ')}.`));
    page.append(about);
    return page;
  }

  return {
    show(r, wanted) {
      const changed = r !== route || wanted !== id;
      route = r;
      id = wanted;
      if (r === 'school') scrollTo = wanted && (SCHOOL_SECTIONS as readonly string[]).includes(wanted) ? wanted : null;
      if (r !== 'net') {
        net = null;
        netWanted = null;
      } else if (net && net.net !== wanted) net = null;
      if (!screen.shown) {
        screen.show();
        unlisten = opts.listen(onEvent);
        // "Refused 3 minutes ago" and "Asked 14 hours ago" age by the minute; the campus may come to stand meanwhile.
        timer = setInterval(render, 60_000);
      } else if (changed) body.scrollTop = 0;
      if (changed) trouble.hidden = true;
      render();
      read();
    },
    hide() {
      screen.hide();
      unlisten?.();
      unlisten = null;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
