import { BANKRUPT_HOURS, benched } from '../../../shared/market-rules';
import type { Firm, FirmView, Quarter, Reputation, Silhouette } from '../../../shared/types';
import { api, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { cleanText, money, pct } from './board';
import { el, plural } from './controls';
import { balanceAria, balanceModel, balanceNote, benchReadouts, FLY_THERE, firmPinFigure, firmReadouts, firmsFigures, streamWords } from './firms-words';
import { ROOT_NAMES } from './inspector';
import { osKey } from './os/control';
import type { OsCity, PinTarget } from './os/pins';
import { figure as headFigure, readoutRow } from './os/readout';
import { mountScreen } from './os/screen';
import { subjectKey } from './os/subject';
import { coalesce, namesOf } from './pages';
import { bankruptIn, benchNote, benchWords, figure, firmsKey, floorsBuilt, shortDate, soldTowers } from './story';
import './market.css';
import './firms.css';
import { clock } from './time-words';

export interface FirmsScreen {
  show(): void;
  hide(): void;
}

export interface FirmsOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: with it, every firm whose tower stands is pinned on it. */
  city?: OsCity;
  /** Back to the city over a firm's quarter: the firm page's own flight (main.ts). */
  flyToQuarter?(firmId: string): void;
}

// ---------------------------------------------------------------- drawings shared by the firm and agent pages

const SVG = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, className?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (className) e.setAttribute('class', className);
  return e;
}

export { svgEl };

/**
 * A small engraved scale, as on a draughtsman's rule: a hairline with ticks
 * at the quarters, the value laid along it in bronze and a pointer above
 * it. With no record the rule is dotted and carries no pointer.
 */
export function gauge(value: number | null, label: string, opts: { width?: number } = {}): SVGSVGElement {
  const w = opts.width ?? 72;
  const svg = svgEl('svg', { width: w + 2, height: 14, viewBox: `-1 0 ${w + 2} 14`, role: 'img', 'aria-label': `${label}: ${value === null ? 'no record yet' : pct(value)}` }, 'gauge');
  const y = 10.5;
  svg.append(svgEl('line', { x1: 0, y1: y, x2: w, y2: y }, value === null ? 'gauge-rule none' : 'gauge-rule'));
  for (let i = 0; i <= 4; i++) {
    const x = Math.round((w * i) / 4) + 0.5 - (i === 4 ? 1 : 0);
    svg.append(svgEl('line', { x1: x, y1: y, x2: x, y2: y + (i % 2 === 0 ? 3.5 : 2) }, 'gauge-tick'));
  }
  if (value !== null && Number.isFinite(value)) {
    const v = Math.max(0, Math.min(1, value));
    const x = Math.max(0.75, Math.round(v * w * 2) / 2);
    svg.append(svgEl('line', { x1: 0, y1: y, x2: x, y2: y }, 'gauge-fill'));
    svg.append(svgEl('path', { d: `M${x - 3} 3.5H${x + 3}L${x} 9.5Z` }, 'gauge-pointer'));
  }
  return svg;
}

/** The three reputation measures a firm is read by, as the gauges show them. */
export function measures(r: Reputation): Array<{ key: string; label: string; value: number | null; said: string }> {
  return [
    { key: 'pass', label: 'Pass rate', value: r.passRateAll, said: pct(r.passRateAll) },
    { key: 'cal', label: 'Calibration', value: r.brier === null ? null : 1 - r.brier, said: r.brier === null ? 'no record' : pct(1 - r.brier) },
    { key: 'dur', label: 'Durability', value: r.durability, said: pct(r.durability) },
  ];
}

/**
 * The top of an agent's tower as the city builds it, drawn small: a lens
 * twists and swells, a cantilever steps out every few floors, a needle
 * narrows to a spire, a plain tower rises straight.
 */
export function silhouetteGlyph(s: Silhouette, opts: { dark?: boolean } = {}): SVGSVGElement {
  const svg = svgEl('svg', { width: 26, height: 48, viewBox: '0 0 26 48', 'aria-hidden': 'true' }, `silhouette s-${s}${opts.dark ? ' dark' : ''}`);
  const floors = (x0: number, x1: number, from: number, to: number, step = 4): void => {
    for (let y = from; y > to; y -= step) svg.append(svgEl('line', { x1: x0, y1: y + 0.5, x2: x1, y2: y + 0.5 }, 'sil-floor'));
  };
  svg.append(svgEl('line', { x1: 1, y1: 46.5, x2: 25, y2: 46.5 }, 'sil-ground'));
  switch (s) {
    case 'lens':
      svg.append(svgEl('path', { d: 'M8.5 46.5V30C8.5 22 5.5 18 7 11L13 5.5L19 11C20.5 18 17.5 22 17.5 30V46.5Z' }, 'sil-body'));
      floors(9, 17, 42, 30);
      svg.append(svgEl('path', { d: 'M7.5 24C10 22.5 16 22.5 18.5 24M6.6 17C10 15 16 15 19.4 17M7.6 11.5C10 10 16 10 18.4 11.5' }, 'sil-ring'));
      break;
    case 'cantilever':
      svg.append(svgEl('path', { d: 'M7.5 46.5V34.5H9.5V26.5H5.5V18.5H11.5V10.5H8.5V6.5H17.5V18.5H19.5V34.5H17.5V46.5Z' }, 'sil-body'));
      floors(8, 17, 42, 35);
      floors(6, 19, 30, 19, 4);
      svg.append(svgEl('path', { d: 'M5.5 26.5L9.5 30.5M19.5 34.5L17.5 37' }, 'sil-ring'));
      break;
    case 'needle':
      svg.append(svgEl('path', { d: 'M8.5 46.5L10 22L11.5 10H12.5V2.5H13.5V10H14.5L16 22L17.5 46.5Z' }, 'sil-body'));
      floors(9, 17, 42, 22);
      break;
    default:
      svg.append(svgEl('path', { d: 'M7.5 46.5V9.5H18.5V46.5Z' }, 'sil-body'));
      floors(8, 18, 42, 10);
      svg.append(svgEl('path', { d: 'M11 9.5V6.5H15V9.5' }, 'sil-ring'));
  }
  return svg;
}

/** A firm's balance as the ledger shows it: the number, set in rust below zero, and what being below zero means. */
export function balanceCell(f: Firm, now = Date.now(), opts: { always?: boolean } = {}): HTMLElement {
  const neg = f.balance < 0;
  const cell = el('div', `firm-bal${neg ? ' neg' : ''}${f.status === 'bankrupt' ? ' gone' : ''}`);
  cell.append(el('span', 'firm-bal-num', figure(f.balance)));
  let note = opts.always ? 'credits' : '';
  if (f.status === 'bankrupt') note = f.bankruptAt ? `bankrupt ${shortDate(f.bankruptAt)}` : 'bankrupt';
  else if (neg) {
    const h = bankruptIn(f.negativeSince, now);
    note = h === null ? 'below zero' : h === 0 ? 'bankrupt within the hour' : `bankrupt in ${h} h`;
    // The bench (economy change D): no bids until it is back above the line, its clock paused.
    if (benched(f)) note = benchNote();
  }
  if (note) cell.append(el('span', 'firm-bal-note', note));
  if (neg && f.status !== 'bankrupt') cell.title = `Below zero since ${f.negativeSince ? `${shortDate(f.negativeSince)} at ${clock(f.negativeSince)}` : 'now'}. A firm below zero for ${BANKRUPT_HOURS} hours in a row is bankrupt: its towers go dark and are sold.${benched(f) ? ` ${benchWords(f.balance, bankruptIn(f.negativeSince, now, f.benchedSince ?? new Date(now).toISOString()))}` : ''}`;
  return cell;
}

/** The head's sums, set as every other credit on screen. */
export function grouped(n: number): string {
  return money(n);
}

// ---------------------------------------------------------------- the list (screens redesign stage 4, Task 9)

/** At most this many firms are pinned, those nearest what the list shows (Review Focus 4). */
const PIN_CAP = 20;

/** What each drawn part last showed, so a part is drawn again only when what it says changes. */
const drawn = new WeakMap<HTMLElement, string>();

/**
 * Sets `host`'s children from `build` when `key` changed since it was last drawn. A key or link that held focus
 * inside it (marked data-focus) gets it back in the new drawing, so a balance moving never pulls focus off Fly there.
 */
function draw(host: HTMLElement, key: string, build: () => Array<Node | null>): void {
  if (drawn.get(host) === key) return;
  drawn.set(host, key);
  const a = document.activeElement as HTMLElement | null;
  const mark = a && host.contains(a) ? a.closest<HTMLElement>('[data-focus]')?.dataset.focus : undefined;
  host.replaceChildren(...build().filter((n): n is Node => n !== null));
  if (mark) host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
}

/** Whether any tower of the firm's quarter still stands in its name (not sold to another firm). */
export function towerStands(quarters: Quarter[], firmId: string): boolean {
  return quarters.some((q) => q.firmId === firmId && q.towers.some((t) => (t.firmId ?? q.firmId) === firmId));
}

/**
 * The signature: the firm's balance on one rangefinder shared by every row, from the bench line to the best balance
 * on screen, the bench line and zero marked, so the city's solvency reads down one column. The run is drawn from
 * zero to the balance. Bankrupt, it is hatched and dark. role=img, its reading in words.
 */
export function balanceRange(f: FirmView, best: number): HTMLElement {
  const m = balanceModel(f.balance, { best, bankrupt: f.status === 'bankrupt' });
  const box = el('div', 'firm-range');
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', balanceAria(f));
  box.dataset.tone = m.tone;
  if (m.below) box.dataset.below = 'true';
  box.style.setProperty('--at', `${m.pct}%`);
  box.style.setProperty('--zero', `${m.zero}%`);
  box.style.setProperty('--from', `${Math.min(m.pct, m.zero)}%`);
  box.style.setProperty('--span', `${Math.abs(m.pct - m.zero)}%`);
  box.style.setProperty('--tick', `${m.tick}%`);
  const scale = el('div', 'firm-range-scale');
  for (const mk of m.marks) {
    const tick = el('span', 'firm-range-mark');
    tick.dataset.mark = mk.label;
    tick.style.setProperty('--x', `${mk.at}%`);
    tick.append(el('span', 'firm-range-label os-figs', mk.label === 'bench' ? 'bench' : '0'));
    scale.append(tick);
  }
  scale.append(el('span', 'firm-range-run'), el('span', 'firm-range-head'));
  box.append(scale);
  return box;
}

/**
 * Every firm of the market on the screens' shell (#/firms). The signature is
 * the balance instruments: each firm a row with its name (the motto behind a
 * hover), its readouts and a wide balance rangefinder, every rangefinder on
 * one scale with the bench line and zero marked, so the whole city's solvency
 * reads down one column, the balance itself in the column at the right. A
 * bankrupt firm goes dark: hatched, its towers' sale in one line. A benched
 * firm carries the bench readout and its stipend clock. Every firm whose
 * tower stands is pinned on it in the city, with Fly there to go to it. The
 * screen only reads: its one write is none. Updates from the event stream.
 */
export function createFirms(parent: HTMLElement, opts: FirmsOptions): FirmsScreen {
  const screen = mountScreen(parent, 'firms', { title: 'Firms', onDismiss: opts.onDismiss, city: opts.city, quietPins: false, cap: PIN_CAP });
  const { head, list: body } = screen;

  const figs = el('div', 'firms-figs');
  figs.title = firmsKey();
  // The slim bar the head folds to once the list scrolls: the title and the figures in small, for the eye.
  const slim = el('div', 'firms-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimFigs = el('span', 'firms-slim-figs os-figs');
  slim.append(el('span', 'firms-slim-title', 'Firms'), slimFigs);
  head.append(figs, slim);

  const trouble = el('p', 'firms-trouble');
  trouble.hidden = true;
  // Two sections, as Jobs and Repos have theirs: the firms still trading, and the bankrupt below them.
  const openHead = sectionHead('In the market', 'open');
  const roster = el('ol', 'firm-roster');
  roster.setAttribute('aria-labelledby', openHead.el.id);
  const goneHead = sectionHead('Bankrupt', 'gone');
  const goneRoster = el('ol', 'firm-roster firm-gone');
  goneRoster.setAttribute('aria-labelledby', goneHead.el.id);
  body.append(trouble, openHead.el, roster, goneHead.el, goneRoster);

  function sectionHead(text: string, k: string): { el: HTMLElement; count: HTMLElement } {
    const h = el('h2', 'firms-sec');
    h.id = `firms-sec-${k}`;
    const count = el('span', 'firms-sec-count os-figs');
    h.append(el('span', 'firms-sec-name', text), count);
    return { el: h, count };
  }

  let firms: FirmView[] = [];
  let quarters: Quarter[] = [];
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const rows = new Map<string, HTMLElement>();

  const read = coalesce(async () => {
    try {
      [firms, quarters] = await Promise.all([api.firms(), api.quarters().catch(() => quarters)]);
      trouble.hidden = true;
    } catch (err) {
      trouble.textContent = `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.reconnected') return read();
    if (/^(credits\.moved|firm\.|agent\.|tower\.|floor\.|job\.awarded|merge\.|run\.ended|inspection\.done)/.test(e.type)) read();
  }

  function rowFor(id: string): HTMLElement {
    let li = rows.get(id);
    if (!li) {
      li = el('li', 'firm-row');
      li.dataset.firm = id;
      rows.set(id, li);
    }
    return li;
  }

  function fill(li: HTMLElement, f: FirmView, n: number | null, stands: boolean, best: number, names: ReturnType<typeof namesOf>, now: number): void {
    const gone = f.status === 'bankrupt';
    const onBench = benched(f);
    const floors = floorsBuilt(quarters, f.id);
    const sold = gone ? soldTowers(quarters, f.id) : [];
    const darkLeft = gone ? (quarters.find((q) => q.firmId === f.id)?.towers.length ?? 0) - sold.length : 0;
    const said = [...benchReadouts(f), ...firmReadouts(f, floors)];
    const hour = Math.floor(now / 3_600_000);
    li.classList.toggle('bankrupt', gone);
    li.classList.toggle('benched', onBench);
    li.classList.toggle('below', f.balance < 0);
    li.dataset.tone = balanceModel(f.balance, { bankrupt: gone }).tone;
    if (n !== null) li.dataset.target = f.id;
    else delete li.dataset.target;
    const key = JSON.stringify([f, n, stands, best, floors, sold, darkLeft, hour, said, sold.map((s) => [names.agent(s.agentId), names.firm(s.buyer)])]);
    draw(li, key, () => {
      // The designator: the pin's number in corner ticks; a bankrupt firm's dark tower; a hairline for a firm not pinned.
      const des = el('span', 'firm-des os-figs', n !== null ? String(n).padStart(2, '0') : '');
      if (gone) {
        des.classList.add('firm-dark');
        des.title = 'Bankrupt: its towers went dark';
        des.append(silhouetteGlyph('plain', { dark: true }));
      }
      des.setAttribute('aria-hidden', 'true');

      const main = el('div', 'firm-main');
      const sub = el('div', 'firm-sub');
      const meta = el('p', 'firm-meta os-figs');
      meta.append(el('span', 'firm-root', `${ROOT_NAMES[f.root] ?? f.root} quarter`));
      const motto = cleanText(f.motto, 160);
      sub.append(meta);
      if (motto) sub.append(el('p', 'firm-motto', motto));
      const title = el('h3', 'firm-title');
      const a = el('a', 'firm-name', cleanText(f.name, 80));
      a.href = placeHref('firm', f.id);
      a.dataset.focus = 'name';
      if (motto) a.title = motto;
      title.append(a);
      main.append(sub, title);
      // The readouts run the row's width, under the name and its key. A benched firm's bench and stipend stand on a
      // line of their own above them, marked in the bench's ink, as Repos marks a halt.
      const figs = readoutRow(firmReadouts(f, floors));
      figs?.classList.add('firm-reads');
      const benchLine = readoutRow(benchReadouts(f));
      benchLine?.classList.add('firm-bench-line');
      let towers: HTMLElement | null = null;
      if (gone) {
        const parts = sold.map((x) => `${names.agent(x.agentId)}’s tower bought by ${names.firm(x.buyer)}`);
        if (darkLeft > 0) parts.push(`${plural(darkLeft, 'tower')} dark, for sale`);
        towers = el('p', 'firm-towers', parts.length ? `${parts.join('; ')}.` : 'No towers stood.');
        towers.title = towers.textContent ?? '';
      }

      const keys = el('div', 'firm-keys');
      if (stands && opts.flyToQuarter) {
        const fly = osKey(FLY_THERE, 'look', () => opts.flyToQuarter?.(f.id), { className: 'firms-fly' });
        fly.dataset.focus = 'fly';
        fly.setAttribute('aria-label', `${FLY_THERE}: ${cleanText(f.name, 80)}’s quarter`);
        keys.append(fly);
      }

      const range = balanceRange(f, best);
      // The balance as the books have it, its clock under it (the title keeps the full sentence).
      const bal = balanceCell(f, now);
      bal.querySelector('.firm-bal-note')?.remove();
      const note = balanceNote(f, now);
      if (note) bal.append(el('span', 'firm-bal-note', note));
      return [des, main, keys, benchLine, figs, towers, range, bal];
    });
  }

  function render(): void {
    if (!screen.shown) return;
    const now = Date.now();
    const names = namesOf(firms);
    // The open firms in the engine's order, then the bankrupt below them.
    const ordered = [...firms.filter((f) => f.status !== 'bankrupt'), ...firms.filter((f) => f.status === 'bankrupt')];
    const best = Math.max(0, ...ordered.filter((f) => f.status !== 'bankrupt').map((f) => f.balance).filter(Number.isFinite));
    const numbers = new Map<string, number>();
    const stands = new Map<string, boolean>();
    for (const f of ordered) {
      const s = towerStands(quarters, f.id);
      stands.set(f.id, s);
      if (s) numbers.set(f.id, numbers.size + 1);
    }

    const place = (list: HTMLElement, fs: FirmView[]): void => {
      fs.forEach((f, i) => {
        const li = rowFor(f.id);
        fill(li, f, numbers.get(f.id) ?? null, stands.get(f.id) ?? false, best, names, now);
        // Keep the order without moving rows already in place: moving a node drops its focus.
        if (list.children[i] !== li) {
          const focused = li.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
          list.insertBefore(li, list.children[i] ?? null);
          focused?.focus({ preventScroll: true });
        }
      });
    };
    const open = ordered.filter((f) => f.status !== 'bankrupt');
    const gone = ordered.filter((f) => f.status === 'bankrupt');
    place(roster, open);
    place(goneRoster, gone);
    for (const [id, li] of rows) {
      const f = ordered.find((x) => x.id === id);
      if (f && li.parentElement === (f.status === 'bankrupt' ? goneRoster : roster)) continue;
      if (!f) rows.delete(id);
      li.remove();
    }
    const pad = (k: number): string => String(k).padStart(2, '0');
    openHead.count.textContent = pad(open.length);
    goneHead.count.textContent = pad(gone.length);
    openHead.el.hidden = open.length === 0;
    goneHead.el.hidden = gone.length === 0;

    const figures = firmsFigures(firms);
    const fk = JSON.stringify(figures);
    if (drawn.get(figs) !== fk) {
      drawn.set(figs, fk);
      figs.replaceChildren(...figures.map((x) => headFigure(x.value, x.label, x.tone)));
      slimFigs.replaceChildren(
        ...figures.map((x) => {
          const s = el('span', `firms-slim-fig${x.tone ? ` tone-${x.tone}` : ''}`);
          s.append(el('b', '', x.value), document.createTextNode(` ${x.label}`));
          return s;
        }),
      );
    }

    // Every firm whose tower stands is a target, numbered in list order, toned by its balance.
    const targets: PinTarget[] = ordered
      .filter((f) => numbers.has(f.id))
      .map((f) => ({
        id: f.id,
        n: numbers.get(f.id)!,
        at: subjectKey({ kind: 'firm', firmId: f.id }),
        name: cleanText(f.name, 40),
        figure: f.status === 'bankrupt' ? 'bankrupt' : firmPinFigure(f),
        tone: balanceModel(f.balance, { bankrupt: f.status === 'bankrupt' }).tone,
      }));
    // The lock rests first on a firm in trouble: benched, else below zero.
    const trouble1 = targets.find((t) => ordered.find((f) => f.id === t.id && benched(f))) ?? targets.find((t) => ordered.find((f) => f.id === t.id && f.status === 'active' && f.balance < 0));
    screen.setTargets(targets, trouble1?.id);
    screen.setStream(streamWords(ordered));
  }

  return {
    show() {
      if (!screen.shown) {
        screen.show();
        unlisten = opts.listen(onEvent);
        // "72 h to bankrupt" counts down by itself.
        timer = setInterval(render, 60_000);
      }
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
