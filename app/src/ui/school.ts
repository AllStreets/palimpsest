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
 * `#/school/graduates/<id>` open a page each (Task 8), in the same list: the
 * trail back to School over the subject's name, its readouts as the head's
 * figures, then its sections as the ledger's, rows of a headline and figures,
 * each sentence behind Why. A page pins its subject and locks it while no row
 * is aimed at: a net the dome, a voyage the library (its arena its district),
 * a graduate its agent's tower, else the library. School only reads: every
 * key on it is a look. Updates from the event stream.
 */
import { rivalWord } from '../../../shared/school-rules.js';
import { SEALED_USES } from '../../../shared/school-rules';
import type { ArenaInfo, FirmView, Graduate, Interval, NetVersion, VoyageView } from '../../../shared/types';
import { api, type EngineEvent, type NetDetail, type SchoolView } from '../api';
import { placeHref, routeHref, SCHOOL_SECTIONS, type Route } from '../router';
import { cleanText } from './board';
import { ago, el, markBusy, plural } from './controls';
import { applyLive, latestRows, liveFromView, loraNowReadouts, withLive, type LiveState } from './school-live';
import { paintLive, pulseMap } from './school-map';
import { svgEl } from './firms';
import { osKey } from './os/control';
import { createTrail, setTrail } from './os/page';
import type { OsCity, PinTarget } from './os/pins';
import { figure as headFigure, agreementScales, rangefinder, readoutRow, tickStrip, type Readout } from './os/readout';
import { mountScreen } from './os/screen';
import type { Tone } from './os/tokens';
import { coalesce, namesOf, refusal } from './pages';
import { drawNetMap, netMapRegion } from './school-map';
import {
  agreementLine,
  arenaCount,
  arenaReadouts,
  CAMPUS_NAME,
  championReadouts,
  diffText,
  downloadLine,
  fixed,
  gateHours,
  gateLine,
  generationMeta,
  generationReadouts,
  genomeReadouts,
  graduatePageFigures,
  graduateReadouts,
  grantLine,
  grantReadouts,
  type HeadFigure,
  hoursText,
  intervalText,
  kindLabel,
  kindReadouts,
  loraLine,
  loraReadouts,
  loraMix,
  sourcesLine,
  loraSetAside,
  NET_BIAS,
  NET_LABEL,
  NET_LEARNS,
  netLine,
  netNode,
  netPageFigures,
  netReadouts,
  schoolFigures,
  schoolPinFigure,
  SCORE_KEY,
  sealedLine,
  sealedReadouts,
  SECTION_TITLE,
  signed,
  STATUS_WORD,
  TRAIN_KIND,
  trainerLine,
  trainLine,
  trainReadouts,
  untrainedWhen,
  versionReadouts,
  voyageLine,
  voyagePageFigures,
  voyageReadouts,
  vsLocalReadouts,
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
  /** A line under the headline that stands without Why: the way back on for a school switched off. */
  note?: HTMLElement;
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
  if (s.note) main.append(s.note);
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
  now: 'What is training or racing this moment, and the gate that decides tonight: training runs only while it is open. The map above moves only with this work: a net or the LoRA lights while its train runs, and pulses with each step it reports and each checkpoint it saves.',
  latest: 'How the newest LoRA last fared: its sealed race against its base, won, lost or stopped, or its train if that failed.',
  family: 'The base models the Institute may build on, and the genomes bred on each.',
  nets: SCORE_KEY,
  master:
    'The master predicts what you will decide before you do, and is scored only against what you then did; the city’s own acts never count. Autonomy is offered one kind of work on one repo at a time, after the master has agreed with you on 50 of that kind at 95%, the last ten on that repo too, and the repo has a test command. The city then acts only where the master is at least 90% sure, and the grant is suspended as soon as the agreement falls short, or taken back by your revert.',
  arenas: `An arena is a set of tasks cut from one of your repos: bugs planted in it, or changes it has already seen. Each is checked by running the repo’s own suite in the sandbox. Its sealed tasks are kept for claims alone and may be used ${SEALED_USES} times before they are spent.`,
  voyages: 'A voyage breeds agents on an arena through Beagle: the seeded local agents first, then eight children a generation, each raced on the arena’s tasks. Its champion claims only what it beat on the sealed tasks, and only local models race; Claude agents are never compared.',
  graduates: 'A graduate is a LoRA on the base model, trained from changes that survived in your repos, that beat its base on a sealed race. It joins the roster as an agent on the local backend, and a firm may hire it.',
  training: 'The LoRA’s data, then the recent trains. Training runs in its own sandbox only when the gate holds: on power, idle, inside the window, cool, with disk, and no local job waiting. It yields to real work and resumes from its last checkpoint; a LoRA that pauses loses the steps since, and its optimizer starts afresh.',
};

/**
 * The school's screen: the ledger at `#/school` on the screens' shell, or a net's, a voyage's or a graduate's page
 * under the same title. The campus inspector and the city's school state are the main module's; this reads the
 * school whole.
 */
export function createSchool(parent: HTMLElement, opts: SchoolOptions): SchoolScreen {
  const screen = mountScreen(parent, 'school', { title: 'Institute for Machine Judgment', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  const { head, list: body, sheet } = screen;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;

  // ---------------------------------------------------------------- the head
  // A page's trail back to the school stands over its title; on the school itself it is hidden, and stays so.
  const trail = createTrail();
  trail.hidden = true;
  head.insertBefore(trail, title);
  const figs = el('div', 'school-figs');
  // The slim bar the head folds to once the list scrolls: the title and the figures in small, for the eye.
  const slim = el('div', 'school-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimTitle = el('span', 'school-slim-title', 'IMJ');
  const slimFigs = el('span', 'school-slim-figs os-figs');
  slim.append(slimTitle, slimFigs);
  head.append(figs, slim);

  // ---------------------------------------------------------------- the list
  const trouble = el('p', 'school-trouble');
  trouble.hidden = true;
  // The signature: the region kept for the 3D net view, first in the list, its box fixed (school.css).
  const region = netMapRegion();
  // His ask, right under the map: a held sealed race waits for him, and nothing else moves it (Settings has the same key).
  const ask = el('section', 'school-ask');
  ask.hidden = true;
  ask.setAttribute('aria-labelledby', 'school-ask-head');
  const askHead = el('h2', 'school-ask-head', 'Waiting on you');
  askHead.id = 'school-ask-head';
  const askText = el('p', 'school-ask-text');
  const askState = el('p', 'school-ask-state');
  askState.setAttribute('aria-live', 'polite');
  const askKey = osKey('Race it again', 'decide', () => void pressRace(), { className: 'school-race' });
  const askMain = el('div', 'school-ask-main');
  askMain.append(askHead, askText, askState);
  ask.append(askMain, askKey);
  const ledger = el('div', 'school-ledger');
  const pageHost = el('div', 'school-page-host');
  body.append(trouble, region, ask, ledger, pageHost);

  let racing = false;
  async function pressRace(): Promise<void> {
    const waiting = view?.lora.held;
    if (racing || !waiting) return;
    racing = true;
    markBusy(askKey, true);
    try {
      await api.raceAgain(waiting.loraId);
      askState.textContent = 'Asked. It races at the next night window.';
    } catch (err) {
      askState.textContent = refusal('The ask', err);
    } finally {
      racing = false;
      markBusy(askKey, false);
      read();
    }
  }
  function drawAsk(v: SchoolView): void {
    const held = v.lora.held;
    ask.hidden = !held;
    if (!held) {
      askState.textContent = '';
      return;
    }
    askText.textContent = `${cleanText(held.loraId, 40)} is trained but will not race its base again on its own: ${cleanText(held.reason, 300).replace(/[.]$/, '')}.`;
  }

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
      live = liveFromView(v, live);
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

  /** The work running now, as the map shows it: read from the view, moved by the engine's events (school-live.ts). */
  let live: LiveState = { trains: {}, server: false, best: null };
  /** A redraw of the rows after live steps, at most once a second; the map moves at once. */
  let liveTimer: ReturnType<typeof setTimeout> | null = null;

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.reconnected') return read();
    if (/^(train\.|race\.call$|race\.task$|lora\.checkpoint$)/.test(e.type)) {
      const r = applyLive(live, e);
      if (r.state !== live) {
        live = r.state;
        if (route === 'school' && screen.shown) paintLive(region, live);
        if (!liveTimer) {
          liveTimer = setTimeout(() => {
            liveTimer = null;
            render();
          }, 1000);
        }
      }
      if (r.pulse && route === 'school' && screen.shown) pulseMap(region, r.pulse);
      // a step or a save, or a model call, moves the map only; a start or an end is read whole
      if (e.type === 'train.progress' || e.type === 'train.saved' || e.type === 'race.call' || e.type === 'race.task' || e.type === 'lora.checkpoint') return;
    }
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
    if (key === mapKey) return paintLive(region, live);
    mapKey = key;
    drawNetMap(region, nodes, master);
    paintLive(region, live);
    if (litNet) {
      const k = litNet;
      litNet = null;
      light(k);
    }
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => view && route === 'school' && screen.shown && drawMap(view)).observe(region);

  const names = () => namesOf(firms);

  /** What stands in an empty section: one sentence saying why, never a blank. */
  const empty = (text: string): HTMLElement => el('p', 'school-empty', text);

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

  /** The master's kinds of work, each its run on the agreement scales' own line, then each grant with both runs: on the ledger and the master's page. */
  function masterKinds(v: SchoolView, now: number): RowSpec[] {
    const out: RowSpec[] = v.agreements.map((a) => ({
      kind: 'kind',
      data: { kind: a.kind },
      pin: null,
      title: kindLabel(a.kind),
      reads: kindReadouts(a),
      inst: a.skewed ? null : kindScale(a.agreed, a.rows),
      why: [p('kind-line', agreementLine(a))],
    }));
    v.grants.forEach((g, i) => {
      const ag = v.grantAgreements[i];
      const repo = el('a', 'sch-repo', cleanText(g.repo, 80));
      repo.href = placeHref('repo', g.repo);
      out.push({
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
    return out;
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
    rows.get('master')!.push(...masterKinds(v, now));

    for (const a of v.arenas) {
      const t = a.tasks;
      const why = [p('arena-line', `${t.breeding} breeding, ${t.race} race and ${t.sealed} sealed tasks; ${arenaCount(a)}; ${sealedLine(a)}.`), p('arena-when', `Built ${longDate(a.builtAt)} at ${cleanText(a.sha, 12).slice(0, 7)}.`)];
      if (a.reason) why.push(p('arena-reason', a.reason));
      const key = `repo:${a.repo}`;
      rows.get('arenas')!.push({
        kind: 'arena',
        data: { arena: a.id, status: a.status },
        pin: pin(`arena:${a.id}`, st.repos.has(key) ? key : null, repoShort(a.repo), `arena, ${a.status}`, a.status === 'ready' ? 'ok' : a.status === 'failed' ? 'fail' : 'quiet'),
        meta: [el('span', 'sch-meta-k', a.tier === 'easy' ? `easy ${ARENA_KIND[a.kind] ?? a.kind}` : (ARENA_KIND[a.kind] ?? a.kind))],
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
        meta: [el('span', 'sch-meta-k', x.commissionedBy ? `commissioned by ${names().firm(x.commissionedBy)}` : 'the Institute’s own'), el('span', 'sch-meta-when', x.queued ? 'not yet sailed' : `${shortDate(x.startedAt)}${x.endedAt ? ` to ${shortDate(x.endedAt)}` : ''}`)],
        title: voyageName(x),
        href: placeHref('voyage', x.id),
        reads: said,
        inst: x.of > 0 ? tickStrip(Math.min(x.generation, x.of), x.of, 'gens') : null,
        why: [p('voyage-line', voyageLine(x, { now, gateOpen }))],
      });
    }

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
        why: [p('graduate-diff', `Beat its ${rivalWord(g)} by ${diffText(g.vsBase)} on the sealed race.`), p('graduate-sealed-line', `${intervalText(g.sealed, 'sealed')}, against the ${rivalWord(g)}’s ${fixed(g.baseSealed.value)}; from ${plural(g.examples, 'verified example')}.`)],
      });
    }

    // Training: the gate, its hours this week on a rangefinder, then each recent train.
    const hours = gateHours(v.settings, v.trainedSeconds);
    const running = v.trains.filter((t) => t.status === 'running').length;
    const gateWhy: HTMLElement[] = [];
    // Switched off, the way back on stands on the row itself, not behind Why (Task 7's minor).
    let note: HTMLElement | undefined;
    if (!v.settings.enabled) {
      gateWhy.push(p('gate-off', 'The Institute is off: nothing trains, no voyage sails and the master makes no prediction.'));
      note = el('p', 'sch-note');
      const a = el('a', 'gate-settings', 'Turn it on in Settings');
      a.href = routeHref('settings');
      note.append(a);
    }
    gateWhy.push(p('gate-line', `${gateLine(v.gate.heavy, v.settings.window)}`));
    if (v.gate.light.ok !== v.gate.heavy.ok || v.gate.light.reason !== v.gate.heavy.reason) gateWhy.push(p('gate-line light', `For the nets: ${gateLine(v.gate.light, v.settings.window)}`));
    gateWhy.push(p('trainer-line', trainerLine(v.trainer)));
    const w = v.settings.window;
    gateWhy.push(p('gate-settings-line', `Window ${w.from} to ${w.to}, after ${plural(v.settings.idleMinutes, 'minute')} idle, on power${v.settings.allowLowPower ? ', Low Power allowed' : ''}; ${v.settings.claudeCreditsPerDay} Claude credits a day for the Institute’s own asks.`));
    const range = rangefinder(hours.label, hours.pct, null);
    range.setAttribute('aria-label', `${range.getAttribute('aria-label')} of its ${hours.hours} hours this week trained${hours.over ? ', over' : ''}`);
    // The reading names the hours it is a share of, and says over in a word past them (Task 7's minor).
    const reading = range.querySelector('.os-range-read');
    if (reading && hours.of) reading.append(el('span', 'os-range-limit os-figs', hours.of));
    if (reading && hours.over) {
      range.classList.add('is-over');
      reading.append(el('span', 'os-range-over', 'over'));
    }
    rows.get('now')!.push({
      kind: 'gate',
      data: { open: String(v.gate.heavy.ok) },
      pin: pin('training', st.campus ? 'campus:clock' : null, CAMPUS_NAME.clock, schoolPinFigure('clock', v, now), v.settings.enabled && v.gate.heavy.ok ? 'ok' : 'quiet'),
      meta: [el('span', 'sch-meta-k', v.settings.enabled ? (running ? `${plural(running, 'train')} running` : 'nothing running') : 'the Institute is off')],
      title: 'The gate',
      note,
      reads: [
        v.settings.enabled ? (v.gate.heavy.ok ? { v: 'open', k: 'training may run', tone: 'ok' } : { v: 'shut', k: 'training waits', tone: 'quiet' }) : { v: 'off', k: 'IMJ', tone: 'quiet' },
        { v: hoursText(Math.max(0, v.trainedSeconds || 0)), k: 'trained this week' },
      ],
      inst: range,
      why: gateWhy,
    });
    // The trains running now stand under Now, with the LoRA's own progress; the rest are the training's history.
    for (const t of v.trains) {
      const live = t.status === 'running';
      const steps = t.kind === 'eval' && t.steps ? `${t.steps.done} of ${t.steps.of} arenas raced` : null;
      rows.get(live ? 'now' : 'training')!.push({
        kind: 'train',
        data: { train: t.id, kind: t.kind, status: t.status },
        pin: null,
        meta: [el('span', 'sch-meta-when', `${shortDate(t.startedAt)} ${clock(t.startedAt)}`)],
        title: TRAIN_KIND[t.kind] ?? cleanText(t.kind, 30),
        reads: t.kind === 'eval' && t.steps ? [{ v: `${t.steps.done}/${t.steps.of}`, k: 'arenas raced', ...(live ? { tone: 'ok' as const } : {}) }, ...trainReadouts({ ...t, steps: null })] : trainReadouts(t),
        why: [p('train-line', steps ? `${trainLine({ ...t, steps: null })} ${steps}.` : trainLine(t))],
      });
    }
    const latest = v.lora.latest ?? null;
    if (latest) {
      const running = v.trains.find((t) => t.status === 'running' && (t.kind === 'lora' || t.kind === 'eval')) ?? null;
      const why = [p('lora-now-line', latest.status === 'training' || running ? `${cleanText(latest.id, 40)} is ${running?.kind === 'eval' ? 'racing its base on the sealed tasks' : 'training'}.` : `${cleanText(latest.id, 40)} is ${latest.status}${latest.reason ? `: ${cleanText(latest.reason, 300).replace(/[.]$/, '')}` : ''}.`)];
      if (latest.lastLoss) why.push(p('lora-now-loss', `Last training loss ${fixed(latest.lastLoss.loss)} at step ${latest.lastLoss.step}.`));
      rows.get('now')!.push({
        kind: 'lora-now',
        data: { lora: latest.id, status: running ? 'running' : latest.status },
        pin: null,
        meta: [el('span', 'sch-meta-k', running ? (running.kind === 'eval' ? 'racing' : 'training') : latest.status), el('span', 'sch-meta-when', v.server?.up ? 'model server up' : 'model server down')],
        title: 'The LoRA',
        reads: loraNowReadouts(latest, running),
        why,
        ...(running ? { tone: 'ok' as const } : {}),
      });
    }
    for (const r of latestRows(v)) {
      rows.get('latest')!.push({
        kind: 'result',
        data: { tone: r.tone },
        pin: null,
        meta: [el('span', 'sch-meta-k', cleanText(r.lora, 40)), ...(r.at ? [el('span', 'sch-meta-when', `${shortDate(r.at)} ${clock(r.at)}`)] : [])],
        title: r.title,
        reads: r.reads,
        note: p('sch-note result-line', r.line),
        why: [],
        tone: r.tone,
      });
    }
    // The LoRA's data: what it would train on, and why the changes set aside were, standing on the row (Dec 4).
    const aside = loraSetAside(v.lora);
    const mix = loraMix(v.lora.mix);
    const labelOf = (id: string): string => (v.bases ?? []).find((b) => b.id === id)?.label ?? `base ${id.toUpperCase()}`;
    const sources = sourcesLine(v.lora.sources, labelOf, 'Built from');
    rows.get('training')!.unshift({
      kind: 'lora',
      data: {},
      pin: null,
      meta: [el('span', 'sch-meta-k', cleanText(v.settings.baseModel, 60))],
      title: 'The LoRA’s data',
      reads: loraReadouts(v.lora),
      ...(aside ? { note: p('sch-note lora-aside', aside) } : {}),
      why: [p('lora-line', loraLine(v.lora)), ...(mix ? [p('lora-mix', mix)] : []), ...(sources ? [p('lora-sources', sources)] : []), p('lora-base', downloadLine(v.lora, cleanText(v.settings.baseModel, 60)))],
    });
    for (const b of v.bases ?? []) {
      const bred = (v.family?.genomes ?? []).filter((g) => g.base === b.id);
      const graduated = bred.filter((g) => g.status === 'graduated').length;
      rows.get('family')!.push({
        kind: 'base',
        data: { base: b.id },
        pin: null,
        meta: [el('span', 'sch-meta-k', cleanText(b.licence, 40))],
        title: cleanText(b.label, 60),
        reads: [
          b.onDisk ? { v: 'on disk', k: 'base model', tone: 'ok' } : b.downloading ? { v: 'downloading', k: 'base model' } : { v: 'not downloaded', k: 'base model', tone: 'quiet' },
          { v: String(bred.length), k: bred.length === 1 ? 'genome bred' : 'genomes bred' },
          { v: String(graduated), k: 'graduated' },
          ...(bred.length ? [{ v: String(Math.max(...bred.map((g) => g.generation))), k: 'latest generation' }] : []),
        ],
        why: [
          p('base-line', `${cleanText(b.repo, 80)}, ${cleanText(b.licence, 40)}.`),
          // each genome's provenance (Stage 6): what its LoRA trained on, by source
          ...bred.filter((g) => g.mix).map((g) => p('genome-mix', `${cleanText(g.name, 80)}. ${sourcesLine(g.mix, labelOf)}`)),
        ],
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
        return [empty(trusted ? 'No autonomy has been asked for yet: no kind of work has reached 50 agreed decisions at 95% on a repo with a test command.' : 'No autonomy has been asked for yet. The Institute asks only once the master is trusted and has agreed with you on 50 decisions of a kind at 95%.')];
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
        return v.voyages.length ? [] : [empty(v.arenas.length ? 'No voyage has sailed. The Institute sails one on an arena on its next night that the gate allows, or a firm commissions one.' : 'No voyage has sailed. A voyage breeds agents on an arena, and there is no arena yet.')];
      case 'graduates':
        return v.graduates.length ? [] : [empty('No LoRA has graduated. One trains once 100 verified changes are in and the base model is downloaded, and graduates only by beating its base on a sealed race.')];
      case 'training':
        return v.trains.length ? [] : [empty(v.settings.enabled ? 'No train has run yet. The nets train on the Institute’s next night that the gate allows, once one has enough labels.' : 'No train has run yet; none will while the Institute is off.')];
      case 'latest':
        return latestRows(v).length ? [] : [empty(v.lora.latest ? 'No result yet: the newest LoRA has not raced its base on the sealed tasks.' : 'No result yet: no LoRA has trained.')];
      case 'family':
        return (v.bases ?? []).length ? [] : [empty('No base is listed yet.')];
      default:
        return [];
    }
  }

  function sectionCount(s: Section, v: SchoolView): string {
    switch (s) {
      case 'now': {
        const running = v.trains.filter((t) => t.status === 'running').length;
        return !v.settings.enabled ? 'the Institute is off' : running ? `${plural(running, 'train')} running` : v.gate.heavy.ok ? 'nothing running, the gate open' : 'nothing running, the gate shut';
      }
      case 'latest': {
        const r = latestRows(v)[0];
        return r?.at ? shortDate(r.at) : r ? '' : 'none';
      }
      case 'family': {
        const n = (v.bases ?? []).length;
        return n ? plural(n, 'base') : 'none';
      }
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
        const past = v.trains.filter((t) => t.status !== 'running').length;
        return past ? `${plural(past, 'recent train')}` : 'none yet';
      }
    }
  }

  function facts(v: SchoolView): string {
    const trusted = v.nets.filter((n) => n.status === 'trusted').length;
    const state = v.settings.enabled ? `The Institute is on; ${trusted ? `${trusted} of ${v.nets.length} nets are trusted` : 'no net is trusted yet'}${v.graduates.length ? `, ${plural(v.graduates.length, 'graduate')}` : ''}.` : 'The Institute is off: nothing trains and nothing is offered.';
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
      const key = JSON.stringify([specs.map((r) => [r.kind, r.data, r.pin, r.title, r.href, r.reads, r.tone, r.meta?.map((x) => (typeof x === 'string' ? x : x.textContent)), r.titleRest?.map((x) => x.textContent), r.note?.textContent, r.why.map((x) => x.textContent), r.inst ? (r.inst.getAttribute('aria-label') ?? r.inst.textContent) : null]), firms.map((f) => [f.id, f.name]), s === 'arenas' ? minute : 0]);
      draw(part.rows, key, () => specs.map(rowOf));
      draw(part.after, JSON.stringify([s, s === 'arenas' ? [v.arenaRefusals, minute] : null, s === 'master' ? [v.grants.length, v.nets.find((n) => n.net === 'master')?.status] : null, s === 'voyages' ? [v.voyages.length, v.arenas.length] : null, s === 'graduates' ? v.graduates.length : null, s === 'training' ? [v.trains.length, v.settings.enabled] : null]), () => afterRows(s, v));
    }
    drawMap(v);
    screen.setTargets(targets, null);
  }

  /** The slim bar's figures: the first four of the head's, small. */
  function drawSlim(figures: HeadFigure[]): void {
    draw(slimFigs, JSON.stringify(figures), () =>
      figures.slice(0, 4).map((x) => {
        const s = el('span', `school-slim-fig${x.tone ? ` tone-${x.tone}` : ''}`);
        s.append(el('b', '', x.value), document.createTextNode(` ${x.label}`));
        return s;
      }),
    );
  }

  function render(): void {
    if (!screen.shown) return;
    sheet.root.dataset.page = route;
    const v = view;
    const now = Date.now();
    const onLedger = route === 'school';
    region.hidden = !onLedger;
    if (!onLedger) ask.hidden = true;
    ledger.hidden = !onLedger;
    pageHost.hidden = onLedger;
    trail.hidden = onLedger;
    if (onLedger) {
      title.textContent = 'Institute for Machine Judgment';
      title.title = '';
      slimTitle.textContent = 'IMJ';
      draw(pageHost, '', () => []);
      if (!v) return;
      const figures = schoolFigures(v, now);
      figs.title = facts(v);
      draw(figs, JSON.stringify(figures), () => figures.map((x) => headFigure(x.value, x.label, x.tone)));
      drawSlim(figures);
      drawAsk(v);
      renderLedger(withLive(v, live), now);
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
    renderPage(v, now);
  }

  // ---------------------------------------------------------------- the pages: a net, a voyage, a graduate (Task 8)

  /**
   * The trail back to the school, the one place a page sets it, through the page shell's setTrail (Task 14). School's
   * pages stay on mountScreen, so the trail is School's element, hidden on the ledger (school.css's [hidden] rule).
   */
  function pageTrail(sec: Section, label: string): void {
    setTrail(trail, [
      ['IMJ', routeHref('school')],
      [SECTION_TITLE[sec], placeHref('school', sec)],
      [label, null],
    ]);
  }

  /** A page's sections whose sentences are open behind Why, by section, kept through a redraw. */
  const pageOpen = new Set<string>();

  /** A section of a page, as the ledger's: its name, its count, a rule, Why; the sentence, an instrument, the rows, the empty line. */
  interface PageSection {
    sec: string;
    name: string;
    count: string;
    key: Array<Node | string>;
    lead?: Element | null;
    rows: RowSpec[];
    after?: Array<Node | null>;
  }

  /** What a page is: its figures, its sentence (the title's hover), its sections, and the pins its rows aim at. */
  interface PageModel {
    cls: string;
    figures: HeadFigure[];
    sentence: string;
    sections: PageSection[];
    targets: PinTarget[];
    /** The page's own subject: locked while no row is aimed at (as the page shell will, Task 14). */
    subject: string | null;
  }

  function pageSection(s: PageSection): HTMLElement {
    const part = el('section', 'school-part');
    part.dataset.sec = s.sec;
    part.id = `school-page-${s.sec}`;
    const open = (on: boolean): void => {
      part.dataset.open = String(on);
      why.setAttribute('aria-expanded', String(on));
    };
    const h = el('h2', 'school-sec-head');
    h.id = `school-page-sec-${s.sec}`;
    part.setAttribute('aria-labelledby', h.id);
    const why = osKey('Why', 'look', () => {
      if (pageOpen.has(s.sec)) pageOpen.delete(s.sec);
      else pageOpen.add(s.sec);
      open(pageOpen.has(s.sec));
    }, { className: 'school-why-key' });
    why.setAttribute('aria-controls', part.id);
    why.setAttribute('aria-label', `Why: ${s.name}`);
    h.append(el('span', 'school-sec-name', s.name), el('span', 'school-sec-count os-figs', s.count), why);
    const key = el('div', 'school-key');
    for (const k of s.key) key.append(typeof k === 'string' ? p('school-key-line', k) : k);
    part.append(h, key);
    if (s.lead) {
      const lead = el('div', 'school-lead');
      lead.append(s.lead);
      part.append(lead);
    }
    if (s.rows.length) {
      const rows = el('ol', 'school-rows');
      rows.setAttribute('aria-labelledby', h.id);
      rows.append(...s.rows.map(rowOf));
      part.append(rows);
    }
    const after = (s.after ?? []).filter((n): n is Node => n !== null);
    if (after.length) {
      const box = el('div', 'school-after');
      box.append(...after);
      part.append(box);
    }
    open(pageOpen.has(s.sec));
    return part;
  }

  /**
   * A page's pins: each row that aims gets its number, in list order. A page's ids start "page:", since the ledger's
   * rows stay in the list while hidden and the shell takes the first row of an id (rowOf).
   */
  function pinner(): { targets: PinTarget[]; pin(id: string, at: string | null, name: string, fig: string, tone: Tone): RowSpec['pin'] } {
    const targets: PinTarget[] = [];
    return {
      targets,
      pin(id, at, name, fig, tone) {
        if (!at) return null;
        const n = targets.length + 1;
        targets.push({ id, n, at, name, figure: fig, tone });
        return { id, n };
      },
    };
  }

  function renderPage(v: SchoolView | null, now: number): void {
    const st = standingNow();
    let model: PageModel | null = null;
    let raw: unknown = null;
    let missing: string | null = null;
    if (route === 'net') {
      const card = v?.nets.find((n) => n.net === id) ?? null;
      const d = net && net.net === id ? net : null;
      const label = id && Object.hasOwn(NET_LABEL, id) ? NET_LABEL[id as keyof typeof NET_LABEL] : cleanText(id ?? '', 40);
      pageTrail('nets', label);
      title.textContent = label;
      const detail = d ?? (card && trouble.hidden ? { ...card, versions: [] } : null);
      if (detail && v) {
        model = netModel(detail, v, st, now);
        raw = [d ? 'detail' : 'card', detail];
      }
    } else if (route === 'voyage') {
      const vv = v?.voyages.find((x) => x.id === id) ?? null;
      pageTrail('voyages', vv ? voyageName(vv) : 'Voyage');
      title.textContent = vv ? voyageName(vv) : 'Voyage';
      if (vv && v) {
        const arena = v.arenas.find((a) => a.id === vv.arena) ?? null;
        model = voyageModel(vv, arena, v, st, now);
        raw = [vv, arena, v.gate.heavy.ok];
      } else if (v) missing = 'There is no such voyage. It may belong to another city.';
    } else {
      const g = v?.graduates.find((x) => x.id === id) ?? null;
      pageTrail('graduates', g ? graduateName(g) : 'Graduate');
      title.textContent = g ? graduateName(g) : 'Graduate';
      if (g && v) {
        model = graduateModel(g, v, st);
        raw = [g, v.arenas.filter((a) => g.arenas.includes(a.id))];
      } else if (v) missing = 'There is no such graduate. It may belong to another city.';
    }
    slimTitle.textContent = title.textContent;
    title.title = model?.sentence ?? '';
    figs.title = '';
    const figures = model?.figures ?? [];
    draw(figs, JSON.stringify(figures), () => figures.map((x) => headFigure(x.value, x.label, x.tone)));
    drawSlim(figures);
    if (!model) {
      const said = missing;
      draw(pageHost, said ?? '', () => (said ? [empty(said)] : []));
      screen.setTargets([], null);
      return;
    }
    const m = model;
    // What the page says: its data, the names it reads, and where its pins stand.
    const key = JSON.stringify([route, id, raw, m.targets, firms.map((f) => [f.id, f.name, f.agents.map((a) => [a.id, a.name])]), st.campus]);
    draw(pageHost, key, () => {
      const page = el('div', `school-page ${m.cls}`);
      page.append(...m.sections.map(pageSection));
      return [page];
    });
    screen.setTargets(m.targets, m.subject);
  }

  // ---------------------------------------------------------------- a net's page

  /** A version's sentence: its baseline and margin, its rows and how long it took to train. */
  function versionLine(x: Omit<NetVersion, 'path'>): string {
    return `Baseline ${fixed(x.baseline.value)}, a difference of ${signed(x.vsBaseline.diff)}, 95% interval ${signed(x.vsBaseline.lo)} to ${signed(x.vsBaseline.hi)}. ${x.rows.train} train and ${x.rows.heldOut} held-out rows${x.rows.distilled ? `, ${x.rows.distilled} distilled` : ''}${x.rows.aside ? `, ${x.rows.aside} from your history or the voyages set aside` : ''}; ${duration(x.seconds)} to train.`;
  }

  function netModel(d: NetDetail, v: SchoolView, st: Standing, now: number): PageModel {
    const { targets, pin } = pinner();
    const trusted = v.nets.filter((n) => n.status === 'trusted').length;
    const subject = `page:net:${d.net}`;
    const at = st.campus ? 'campus:dome' : null;
    const versions = [...(d.versions ?? [])].sort((a, b) => b.version - a.version);
    const current = versions.find((x) => x.current) ?? versions[0];
    // The subject stands in the dome; its row is the current version, or none before the first.
    const subjectPin = pin(subject, at, CAMPUS_NAME.dome, schoolPinFigure('dome', v, now), trusted ? 'ok' : 'quiet');
    const sentence = `${netLine(d)} It learns ${NET_LEARNS[d.net]}.${d.selfSelected ? ' Its rows are partly self-selected: since the appraiser began moving awards, they are the bids it chose.' : ''}${NET_BIAS[d.net] ? ` ${NET_BIAS[d.net]}` : ''}`;
    const rows: RowSpec[] = versions.map((x) => ({
      kind: 'version',
      data: { version: String(x.version), trusted: String(x.trusted) },
      pin: x === current ? subjectPin : null,
      meta: [el('span', 'sch-meta-when', `${shortDate(x.at)} ${hm(x.at)}`), ...(x.current ? [el('span', 'sch-meta-k', 'current')] : [])],
      title: `v${x.version}`,
      reads: versionReadouts(x),
      why: [p('version-line', versionLine(x))],
      ...(x.trusted ? {} : { tone: 'quiet' as const }),
    }));
    const lead = versions.length >= 2 ? netplot(versions, versions[0].metric) : versions.length === 1 ? el('p', 'netplot-none', 'One version so far; a plate needs two.') : null;
    const sections: PageSection[] = [
      {
        sec: 'versions',
        name: 'Versions',
        count: versions.length ? plural(versions.length, 'version') : 'none yet',
        key: [sentence, SCORE_KEY],
        lead,
        rows,
        after: versions.length ? [] : [empty('Not trained yet. A net trains on the Institute’s nights once it has its labels.')],
      },
    ];
    if (d.net === 'master') {
      const ag = d.current?.agreement ?? null;
      const agreeRows: RowSpec[] = [];
      if (ag) {
        const of = Math.max(0, Math.floor(ag.n));
        agreeRows.push({
          kind: 'agree',
          data: {},
          pin: null,
          meta: [el('span', 'sch-meta-k', `v${d.current!.version}`)],
          title: 'With you',
          reads: [{ v: fixed(ag.value), k: `agreement, ${fixed(ag.lo)} to ${fixed(ag.hi)}` }, { v: String(of), k: of === 1 ? 'decision' : 'decisions' }],
          inst: kindScale(Math.round(ag.value * of), of),
          why: [p('master-line', `${intervalText(ag, 'agreement')}: how often its call at even odds matched yours, reported beside its Brier, never instead.`)],
        });
      }
      sections.push({
        sec: 'agreement',
        name: 'Agreement',
        count: ag ? `${fixed(ag.value)} with you` : 'none yet',
        key: [SECTION_KEY.master],
        rows: [...agreeRows, ...masterKinds(v, now)],
        after: ag ? [] : [empty('No agreement yet: the master has no version scored against your decisions.')],
      });
    }
    return { cls: 'net-page', figures: netPageFigures(d), sentence, sections, targets, subject: subjectPin ? subject : null };
  }

  // ---------------------------------------------------------------- a voyage's page

  function voyageModel(vv: VoyageView, arena: ArenaInfo | null, v: SchoolView, st: Standing, now: number): PageModel {
    const { targets, pin } = pinner();
    const n = names();
    const gateOpen = v.gate.heavy.ok === true;
    const sailing = v.voyages.some((x) => x.status === 'sailing' && !x.queued);
    const subject = `page:voyage:${vv.id}`;
    const sentence = voyageLine(vv, { now, gateOpen });
    const byGen = new Map<number, VoyageView['scores']>();
    for (const s of vv.scores) byGen.set(s.generation, [...(byGen.get(s.generation) ?? []), s]);
    const gens = [...byGen.keys()].sort((a, b) => a - b);
    const latest = gens.at(-1) ?? null;
    // The voyage sails in the library; its row is the generation racing now (the latest), or none before any.
    const subjectPin = pin(subject, st.campus ? 'campus:library' : null, CAMPUS_NAME.library, schoolPinFigure('library', v, now), sailing || v.graduates.length ? 'ok' : 'quiet');
    const nameOf = (gid: string): string => cleanText(vv.scores.find((x) => x.genome === gid)?.name ?? n.agent(gid), 40);
    const genRows: RowSpec[] = gens.map((g) => {
      const rows = [...byGen.get(g)!].sort((a, b) => (a.scored === false ? 1 : 0) - (b.scored === false ? 1 : 0) || b.mean - a.mean);
      const scored = rows.filter((s) => s.scored !== false).length;
      const inst = el('div', 'gen-inst');
      inst.append(tickStrip(scored, rows.length, 'gens'));
      const lines = el('ol', 'sch-lines');
      for (const s of rows) {
        const li = el('li', 'genome-row');
        li.dataset.genome = s.genome;
        li.dataset.scored = String(s.scored !== false);
        const promoted = vv.promoted.find((x) => x.child === s.genome) ?? null;
        const name = el('span', 'genome-name', cleanText(s.name, 60));
        li.append(name);
        if (s.parents.length) li.append(el('span', 'genome-parents', `from ${s.parents.map(nameOf).join(' and ')}`));
        if (promoted) li.title = `Beat its parent by ${diffText(promoted)}; kept.`;
        const reads = readoutRow(genomeReadouts(s, promoted));
        if (reads) li.append(reads);
        lines.append(li);
      }
      inst.append(lines);
      return {
        kind: 'gen',
        data: { generation: String(g) },
        pin: g === latest ? subjectPin : null,
        meta: [el('span', 'sch-meta-k', generationMeta(g, rows.length))],
        title: `Generation ${g}`,
        reads: generationReadouts(rows),
        inst,
        why: [],
      };
    });
    const scoredGens = new Set(vv.scores.filter((s) => s.scored !== false).map((s) => s.generation)).size;
    // The plate from two scored generations; before that each generation's ticks already say how far it has raced.
    const lead = scoredGens >= 2 ? genplot(vv) : null;
    const sections: PageSection[] = [
      {
        sec: 'generations',
        name: 'Generations',
        count: vv.queued ? 'none yet' : `${vv.generation} of ${vv.of}`,
        key: [sentence, SECTION_KEY.voyages],
        lead,
        rows: genRows,
        after: vv.scores.length ? [] : [empty(vv.queued ? 'None yet. Its first generation is the seeded local agents.' : 'No genome has raced yet.')],
      },
    ];

    const c = vv.champion;
    const claim = vv.claim ? 'It beat every seeded local agent on an unspent sealed split, so its claim stands.' : vv.reason ? `It makes no claim: ${vv.reason.charAt(0).toLowerCase()}${vv.reason.slice(1)}${/[.!?]$/.test(vv.reason) ? '' : '.'}` : 'It makes no claim yet.';
    const champRows: RowSpec[] = [];
    if (c) {
      const lines = el('ol', 'sch-lines');
      for (const x of vv.vsLocal ?? []) {
        const li = el('li', 'vslocal-row');
        li.dataset.agent = x.agent;
        li.append(el('span', 'genome-parents', 'against'), el('span', 'genome-name', cleanText(x.name, 60)));
        const reads = readoutRow(vsLocalReadouts(x));
        if (reads) li.append(reads);
        lines.append(li);
      }
      const why = [p('champion-line', claim)];
      if (vv.sealed) why.push(p('champion-sealed', `${intervalText(vv.sealed, 'sealed')}.`));
      if (vv.notCompared) why.push(p('champion-note', vv.notCompared));
      champRows.push({
        kind: 'champion',
        data: { genome: c.genome },
        pin: null,
        meta: [el('span', 'sch-meta-k', `generation ${c.generation}`), el('span', 'sch-meta-when', cleanText(c.model, 60))],
        title: cleanText(c.name, 60),
        reads: championReadouts(vv),
        inst: lines.childElementCount ? lines : null,
        why,
      });
    }
    const ended = vv.status === 'done' || vv.status === 'failed' || vv.status === 'capped';
    sections.push({
      sec: 'champion',
      name: 'Champion',
      count: c ? cleanText(c.name, 40) : 'none yet',
      key: [c ? claim : 'The champion is named when the voyage ends: the best kept genome of its last generation. It claims only what it beat on the sealed tasks.'],
      rows: champRows,
      after: c ? [] : [empty(ended ? `No champion was kept${vv.reason ? `: ${vv.reason.charAt(0).toLowerCase()}${vv.reason.slice(1).replace(/[.!?]$/, '')}` : ''}.` : 'None yet: the champion is named when the voyage ends.')],
    });

    const aboutRows: RowSpec[] = [];
    const repoKey = arena ? `repo:${arena.repo}` : null;
    aboutRows.push({
      kind: 'arena',
      data: { arena: vv.arena },
      pin: arena && repoKey && st.repos.has(repoKey) ? pin(`page:arena:${arena.id}`, repoKey, repoShort(arena.repo), `arena, ${arena.status}`, arena.status === 'ready' ? 'ok' : arena.status === 'failed' ? 'fail' : 'quiet') : null,
      meta: [el('span', 'sch-meta-k', arena ? ARENA_KIND[arena.kind] ?? arena.kind : 'arena')],
      title: arena ? cleanText(arena.repo, 80) : cleanText(vv.arena, 60),
      ...(arena ? { href: placeHref('repo', arena.repo) } : {}),
      reads: arena ? arenaReadouts(arena) : [],
      why: [p('arena-line', arena ? `Raced on the ${ARENA_KIND[arena.kind]} arena on ${cleanText(arena.repo, 80)}: ${arena.tasks.race} race tasks, ${arena.tasks.sealed} sealed; ${sealedLine(arena)}.` : `Raced on arena ${cleanText(vv.arena, 60)}.`)],
    });
    const spent = Math.max(0, vv.sealedUsesSpent ?? 0);
    aboutRows.push({
      kind: 'cost',
      data: {},
      pin: null,
      meta: [el('span', 'sch-meta-k', vv.commissionedBy ? `commissioned by ${n.firm(vv.commissionedBy)}` : 'the Institute’s own'), el('span', 'sch-meta-when', vv.queued ? 'not yet sailed' : `${shortDate(vv.startedAt)}${vv.endedAt ? ` to ${shortDate(vv.endedAt)}` : ''}`)],
      title: 'Cost',
      reads: [{ v: (Number.isFinite(vv.credits) ? vv.credits : 0).toFixed(2), k: 'credits of local model time' }, { v: String(spent), k: spent === 1 ? 'sealed use spent' : 'sealed uses spent' }],
      why: [p('cost-line', vv.queued ? 'Not yet sailed.' : `Sailed from ${longDate(vv.startedAt)}${vv.endedAt ? ` to ${longDate(vv.endedAt)}` : ''}.`)],
    });
    sections.push({ sec: 'arena', name: 'Arena and cost', count: arena ? arena.status : '', key: [SECTION_KEY.arenas], rows: aboutRows });
    return { cls: 'voyage-page', figures: voyagePageFigures(vv, now, gateOpen), sentence, sections, targets, subject: subjectPin ? subject : null };
  }

  // ---------------------------------------------------------------- a graduate's page

  function graduateModel(g: Graduate, v: SchoolView, st: Standing): PageModel {
    const { targets, pin } = pinner();
    const now = Date.now();
    const firm = hiredBy(g);
    const subject = `page:graduate:${g.id}`;
    const sailing = v.voyages.some((x) => x.status === 'sailing' && !x.queued);
    // The graduate stands as its agent's tower once it has one, else in the library.
    const subjectPin = g.agentId && st.agent(g.agentId) ? pin(subject, `agent:${g.agentId}`, graduateName(g), `${fixed(g.sealed.value)} sealed`, 'ok') : pin(subject, st.campus ? 'campus:library' : null, CAMPUS_NAME.library, schoolPinFigure('library', v, now), sailing || v.graduates.length ? 'ok' : 'quiet');
    const sentence = `A graduate of the Institute: a LoRA on ${cleanText(g.base, 60)} that beat its ${rivalWord(g)} by ${signed(g.vsBase.diff)} on the sealed race${firm ? `, hired by ${firm}` : ''}.`;
    const scale = { min: 0, max: 1 };
    const race: RowSpec[] = [
      {
        kind: 'sealed',
        data: { who: 'graduate' },
        pin: subjectPin,
        meta: [el('span', 'sch-meta-k', 'the graduate')],
        title: graduateName(g),
        reads: [...sealedReadouts(g.sealed), { v: signed(g.vsBase.diff), k: `against its ${rivalWord(g)}`, ...(g.vsBase.lo > 0 ? { tone: 'ok' as const } : {}) }],
        inst: ciplate(g.sealed, g.baseSealed, scale, { label: `${intervalText(g.sealed, 'sealed')}; its base ${fixed(g.baseSealed.value)}`, width: 260 }),
        why: [p('graduate-diff', `Beat its ${rivalWord(g)} by ${diffText(g.vsBase)} on the sealed race, so it graduated.`)],
      },
      {
        kind: 'sealed',
        data: { who: 'base' },
        pin: null,
        meta: [el('span', 'sch-meta-k', 'its base')],
        title: cleanText(g.base, 60),
        reads: sealedReadouts(g.baseSealed),
        why: [p('graduate-base', `${intervalText(g.baseSealed, 'sealed')}.`)],
        tone: 'quiet',
      },
    ];
    const lineage: RowSpec[] = [
      {
        kind: 'lineage',
        data: { kind: 'lora' },
        pin: null,
        meta: [el('span', 'sch-meta-k', 'the adapter'), el('span', 'sch-meta-when', `on ${cleanText(g.base, 60)}`)],
        title: cleanText(g.loraId, 40),
        reads: [{ v: String(g.examples), k: 'verified changes' }],
        why: [p('lineage-line', `Trained from ${plural(g.examples, 'verified change')} in your repos, graduated ${longDate(g.at)}.`)],
      },
      {
        kind: 'lineage',
        data: { kind: 'agent' },
        pin: null,
        meta: [el('span', 'sch-meta-k', g.agentId ? (firm ? `hired by ${firm}` : 'on the roster, not yet hired') : 'not yet on the roster'), el('span', 'sch-meta-when', `served as ${cleanText(g.model, 60)}`)],
        title: g.agentId ? names().agent(g.agentId) : 'No agent yet',
        ...(g.agentId ? { href: placeHref('agent', g.agentId) } : {}),
        reads: [],
        why: [p('lineage-line', g.agentId ? `${firm ? `Hired by ${firm}` : 'Stands on the roster'}, served as ${cleanText(g.model, 60)}.` : 'Not yet on the roster.')],
      },
      ...g.arenas.map((aid): RowSpec => {
        const a = v.arenas.find((x) => x.id === aid) ?? null;
        return {
          kind: 'lineage',
          data: { kind: 'arena', arena: aid },
          pin: null,
          meta: [el('span', 'sch-meta-k', a ? `raced on ${ARENA_KIND[a.kind] ?? a.kind}` : 'raced on')],
          title: a ? cleanText(a.repo, 80) : cleanText(aid, 60),
          ...(a ? { href: placeHref('repo', a.repo) } : {}),
          reads: a ? [{ v: `${a.sealedUses}/${SEALED_USES}`, k: 'sealed uses' }] : [],
          why: a ? [p('lineage-line', `Its sealed race ran on this arena; ${sealedLine(a)}.`)] : [],
        };
      }),
    ];
    const sections: PageSection[] = [
      { sec: 'sealed', name: 'The sealed race', count: plural(g.sealed.n, 'sealed task'), key: ['The race is run outside any voyage, on an arena’s sealed tasks, the graduate and its base on the same tasks; a LoRA graduates only when the whole interval of the difference lies above zero.'], rows: race },
      { sec: 'lineage', name: 'Lineage', count: `graduated ${shortDate(g.at)}`, key: [sentence], rows: lineage },
    ];
    return { cls: 'graduate-page', figures: graduatePageFigures(g), sentence, sections, targets, subject: subjectPin ? subject : null };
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
      if (liveTimer) clearTimeout(liveTimer);
      liveTimer = null;
    },
  };
}
