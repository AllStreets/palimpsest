import { benched, HIRE_FEE } from '../../../shared/market-rules';
import type { Firm, FirmDetail, FirmRound, FirmView, Quarter } from '../../../shared/types';
import { api, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { cleanText, money } from './board';
import { el, plural } from './controls';
import { dayHeading } from './detail';
import { balanceCell, balanceRange, grouped, svgEl } from './firms';
import {
  balanceNote,
  benchReadouts,
  dealReadouts,
  DEAL_WORDS,
  FLY_THERE,
  firmReadouts,
  firmTrimLine,
  ledgerCells,
  personReadouts,
  repPlate,
  roundReadouts,
  roundState,
  sinceOpened,
  type RoundState,
} from './firms-words';
import { handoffs } from './handoffs';
import { ERA_NAMES, ROOT_NAMES } from './inspector';
import { osKey, osRadios } from './os/control';
import { mountPage, type OsPage } from './os/page';
import type { OsCity, PinTarget } from './os/pins';
import { readoutRow, type Readout } from './os/readout';
import type { Tone } from './os/tokens';
import { coalesce, pageLink } from './pages';
import { bankruptIn, benchWords, bookLines, floorsBuilt, longDate, roundWords, shortDate, type StoryNames } from './story';
import { clock } from './time-words';
import './firms.css';
import './firm-page.css';

export interface FirmPage {
  show(id: string): void;
  hide(): void;
}

export interface FirmPageOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: the firm's quarter, and its people's towers. */
  city?: OsCity;
  /** Whether the firm's quarter stands in the city now. */
  quarterStands(firmId: string): boolean;
  /** Closes the page and flies the city to the firm's quarter. */
  flyToQuarter(firmId: string): void;
}

const ROUNDS_SHOWN = 14;
const BOOK_DAYS_SHOWN = 3;

type RoundFilter = 'all' | RoundState;

// ---------------------------------------------------------------- the pages' rows and sections (the agent page's too)

/** What each drawn part last showed, so a part is drawn again only when what it says changes. */
const drawn = new WeakMap<HTMLElement, string>();

/** Sets `host`'s children from `build` when `key` changed; a key or link that held focus (data-focus) gets it back. */
export function drawIn(host: HTMLElement, key: string, build: () => Array<Node | null>): void {
  if (drawn.get(host) === key) return;
  drawn.set(host, key);
  const a = document.activeElement as HTMLElement | null;
  const mark = a && host.contains(a) ? (a.closest<HTMLElement>('[data-focus]')?.dataset.focus ?? (a.dataset.value ? `value:${a.dataset.value}` : undefined)) : undefined;
  host.replaceChildren(...build().filter((n): n is Node => n !== null));
  if (!mark) return;
  const back = mark.startsWith('value:') ? host.querySelector<HTMLElement>(`[data-value="${CSS.escape(mark.slice(6))}"]`) : host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`);
  back?.focus({ preventScroll: true });
}

/** Forgets what a part showed, so the next draw draws it whatever its key. */
export function forget(host: HTMLElement): void {
  drawn.delete(host);
  host.replaceChildren();
}

/** What a row of a page is made of: its designator's number when pinned, a meta line, its headline, its figures, an instrument, its sentences. */
export interface PageRow {
  /** Classes of its own besides fp-row ("person", "round-row lost"). */
  cls: string;
  data?: Record<string, string>;
  pin?: { id: string; n: number } | null;
  meta?: Array<Node | string>;
  /** The headline: its words, and the page it opens (a look), if any. */
  title: string;
  href?: string;
  /** The headline's link class, for the pages' own checks ("person-name"). */
  linkCls?: string;
  reads: Readout[];
  inst?: Element | null;
  /** The full sentences, behind the section's Why; the first also stands on the headline's hover. */
  why: HTMLElement[];
  tone?: Tone;
}

export const para = (cls: string, text: string): HTMLElement => el('p', cls, text);

/** One row on the shell: the designator, the meta line and headline, the figures, the instrument, the sentences. */
export function pageRow(s: PageRow): HTMLElement {
  const li = el('li', `fp-row ${s.cls}`.trim());
  if (s.data) Object.assign(li.dataset, s.data);
  if (s.tone) li.dataset.tone = s.tone;
  if (s.pin) li.dataset.target = s.pin.id;
  const des = el('span', 'fp-des os-figs', s.pin ? String(s.pin.n).padStart(2, '0') : '');
  des.setAttribute('aria-hidden', 'true');
  const main = el('div', 'fp-main');
  if (s.meta?.length) {
    const meta = el('p', 'fp-meta os-figs');
    meta.append(...s.meta);
    main.append(meta);
  }
  const h = el('h3', 'fp-title');
  if (s.href) {
    const a = el('a', `fp-name${s.linkCls ? ` ${s.linkCls}` : ''}`, s.title);
    a.href = s.href;
    a.dataset.focus = `name:${s.data ? Object.values(s.data).join(':') : s.title}`;
    h.append(a);
  } else h.append(el('span', 'fp-name', s.title));
  const said = s.why.map((w) => w.textContent ?? '').filter(Boolean);
  if (said.length) h.title = said[0];
  main.append(h);
  li.append(des, main);
  const reads = readoutRow(s.reads);
  if (reads) {
    reads.classList.add('fp-reads');
    li.append(reads);
  }
  if (s.inst) {
    const inst = el('div', 'fp-inst');
    inst.append(s.inst);
    li.append(inst);
  }
  if (s.why.length) {
    const why = el('div', 'fp-why');
    why.append(...s.why);
    li.append(why);
  }
  return li;
}

export interface PageSectionSpec {
  /** Its name in the page's open set, and its class ("firm-rounds"). */
  sec: string;
  cls: string;
  name: string;
  count: string | Node;
  /** What the section is read by: behind Why, with each row's sentences. */
  key: Array<Node | string>;
  /** Above the rows, always shown: a filter, the reputation's plate, the persona. */
  lead?: Array<Node | null>;
  rows?: PageRow[];
  /** Below the rows: the ledger, "Show all", the empty line. */
  after?: Array<Node | null>;
}

/** A page's section: its name, its count, a rule, Why; then its sentence (behind Why), its lead, its rows, what follows. */
export function pageSection(s: PageSectionSpec, open: Set<string>): HTMLElement {
  const part = el('section', `fp-part ${s.cls}`);
  part.dataset.sec = s.sec;
  part.id = `fp-${s.sec}`;
  const h = el('h2', 'fp-sec-head');
  h.id = `fp-sec-${s.sec}`;
  h.tabIndex = -1;
  part.setAttribute('aria-labelledby', h.id);
  const count = el('span', 'fp-sec-count os-figs');
  count.append(s.count);
  const why = osKey('Why', 'look', () => {
    if (open.has(s.sec)) open.delete(s.sec);
    else open.add(s.sec);
    set(open.has(s.sec));
  }, { className: 'fp-why-key' });
  why.dataset.focus = `why:${s.sec}`;
  why.setAttribute('aria-controls', part.id);
  why.setAttribute('aria-label', `Why: ${s.name}`);
  const set = (on: boolean): void => {
    part.dataset.open = String(on);
    why.setAttribute('aria-expanded', String(on));
  };
  h.append(el('span', 'fp-sec-name', s.name), count, why);
  part.append(h);
  if (s.key.length) {
    const key = el('div', 'fp-key');
    for (const k of s.key) key.append(typeof k === 'string' ? para('fp-key-line', k) : k);
    part.append(key);
  }
  const lead = (s.lead ?? []).filter((n): n is Node => n !== null);
  if (lead.length) {
    const box = el('div', 'fp-lead');
    box.append(...lead);
    part.append(box);
  }
  if (s.rows?.length) {
    const rows = el('ol', 'fp-rows');
    rows.setAttribute('aria-labelledby', h.id);
    rows.append(...s.rows.map(pageRow));
    part.append(rows);
  }
  const after = (s.after ?? []).filter((n): n is Node => n !== null);
  if (after.length) part.append(...after);
  set(open.has(s.sec));
  return part;
}

/** A quiet line where a section has nothing: one sentence, never a blank. */
export const empty = (text: string): HTMLElement => el('p', 'fp-empty', text);

/**
 * The signature, Firms' balance instrument run the panel's width at the head: the rangefinder on the list's own scale
 * (the best balance among the firms trading), its balance at the right with its clock, so the page reads as the same
 * firm the list shows. `label` names it on the agent page, where it is the agent's firm's.
 */
export function balanceHead(f: Firm, firms: FirmView[], now: number, label?: Node): HTMLElement {
  const best = Math.max(0, ...firms.filter((x) => x.status === 'active').map((x) => x.balance).filter(Number.isFinite));
  const box = el('div', 'fp-balance');
  const range = balanceRange(f as FirmView, best);
  box.dataset.tone = range.dataset.tone ?? 'ok';
  if (label) {
    const name = el('p', 'fp-balance-name');
    name.append(label);
    box.append(name);
  }
  const bal = balanceCell(f, now);
  bal.querySelector('.firm-bal-note')?.remove();
  const note = balanceNote(f, now);
  bal.append(el('span', 'firm-bal-note', note || 'credits'));
  box.append(range, bal);
  return box;
}

/** The slim bar a page's head folds to once its list scrolls: the title and its balance, small, for the eye. */
export function slimBar(): { root: HTMLElement; title: HTMLElement; figs: HTMLElement } {
  const root = el('div', 'fp-slim');
  root.setAttribute('aria-hidden', 'true');
  const title = el('span', 'fp-slim-title');
  const figs = el('span', 'fp-slim-figs os-figs');
  root.append(title, figs);
  return { root, title, figs };
}

// ---------------------------------------------------------------- the firm's page

/**
 * A firm's own page (#/firms/:id) on the page shell (stage 5, Task 15): the trail back to Firms, its name, its
 * readouts as the list reads them, and the list's balance instrument run the panel's width, so the page reads as
 * the same firm. Then its standing (the reputation's hairline plate, drawn only from two resolved bids), its people
 * (each pinned on its tower when it stands), every round it bid in, its books as a ledger (date, what, credits, the
 * balance each left) and its hires and towers. Each sentence waits behind its section's Why. Its subject is the
 * firm's quarter, pinned and locked while no row is aimed at. It only reads. Updates from the event stream.
 */
export function createFirmPage(parent: HTMLElement, opts: FirmPageOptions): FirmPage {
  // The palette (Phase 5) flies to a firm's quarter the way this page's own key does.
  handoffs.flyToQuarter = (firmId) => {
    if (!opts.quarterStands(firmId)) return false;
    opts.flyToQuarter(firmId);
    return true;
  };
  const page: OsPage = mountPage(parent, 'firmpage', { title: '', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  page.sheet.root.classList.add('fp');
  const { head, list: body } = page;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;
  const reads = el('div', 'fp-head-reads');
  const balance = el('div', 'fp-head-balance');
  const keys = el('div', 'fp-keys');
  const slim = slimBar();
  // The readouts and the page's looks share one line, as a Firms row has its keys at its right.
  const line = el('div', 'fp-head-line');
  line.append(reads, keys);
  head.append(line, balance, slim.root);

  const trouble = el('p', 'fp-trouble');
  trouble.hidden = true;
  const parts = {
    standing: el('div', 'fp-slot'),
    people: el('div', 'fp-slot'),
    rounds: el('div', 'fp-slot'),
    books: el('div', 'fp-slot'),
    deals: el('div', 'fp-slot'),
  };
  body.append(trouble, ...Object.values(parts));

  let id: string | null = null;
  let detail: FirmDetail | null = null;
  let firms: FirmView[] = [];
  let quarters: Quarter[] = [];
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let filter: RoundFilter = 'all';
  let allRounds = false;
  let allBooks = false;
  const open = new Set<string>();

  const names = (): StoryNames => {
    const agents = new Map(firms.flatMap((f) => f.agents.map((a) => [a.id, cleanText(a.name, 80)] as const)));
    const fs = new Map(firms.map((f) => [f.id, cleanText(f.name, 80)] as const));
    const jobs = new Map<string, string>();
    for (const r of detail?.rounds ?? []) jobs.set(r.jobId, cleanText(r.title, 120));
    for (const j of detail?.jobs ?? []) jobs.set(j.id, cleanText(j.title, 120));
    return { agent: (x) => agents.get(x) ?? cleanText(x, 80), firm: (x) => fs.get(x) ?? cleanText(x, 80), job: (x) => jobs.get(x) ?? null };
  };

  const read = coalesce(async () => {
    const want = id;
    if (!want) return;
    try {
      const [d, fs, qs] = await Promise.all([api.firm(want), api.firms(), api.quarters().catch(() => quarters)]);
      if (want !== id) return;
      detail = d;
      firms = fs;
      quarters = qs;
      trouble.hidden = true;
    } catch (err) {
      if (want !== id) return;
      trouble.textContent = err instanceof Error && /unknown firm/.test(err.message) ? 'There is no such firm. It may belong to another city.' : `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (!id) return;
    if (e.type === 'engine.reconnected') return read();
    const d = (e.data ?? {}) as Record<string, any>;
    const firmId = d.firmId ?? d.bid?.firmId ?? d.run?.firmId ?? d.agent?.firmId ?? d.chosen?.firmId ?? null;
    if (firmId === id || e.type === 'tower.sold' || e.type === 'job.awarded' || e.type === 'firm.bankrupt' || e.type === 'firm.dissolved' || e.type === 'merge.detected' || e.type === 'merge.reverted') read();
  }

  /** The firm in a sentence: its root and temper, its founding, and where it stands. The title's hover, and Standing's Why. */
  function subLine(d: FirmDetail): string {
    const temperament = d.agents.find((a) => a.lineage.origin === 'seeded')?.temperament ?? d.agents[0]?.temperament ?? '';
    const parts = [`${ROOT_NAMES[d.root]} root${temperament ? `, ${cleanText(temperament, 60)}` : ''}.`, `Founded ${longDate(d.createdAt)}.`];
    if (d.status === 'bankrupt') parts.push(`Bankrupt since ${d.bankruptAt ? longDate(d.bankruptAt) : 'it ran out'}: its agents retired and its towers went dark.`);
    else if (d.status === 'dissolved') parts.push(`Dissolved${d.dissolvedAt ? ` ${longDate(d.dissolvedAt)}` : ''} after 30 days dormant: it paid back its investors, its school agents went back to the Institute's roster, and its towers went dark.`);
    else if (benched(d)) parts.push(benchWords(d.balance, bankruptIn(d.negativeSince, Date.now(), d.benchedSince ?? new Date().toISOString())));
    else if (d.balance < 0) {
      const h = bankruptIn(d.negativeSince, Date.now());
      parts.push(`Below zero${h !== null ? `: bankrupt in ${h} h unless it earns its way back` : ''}.`);
    } else if (d.dormantSince) {
      parts.push(`Dormant since ${longDate(d.dormantSince)}: no award in 21 days and no bid in 14. Its lights burn low until it bids again${d.dissolvesOn ? `, and it dissolves on ${longDate(d.dissolvesOn)} if it does not` : ''}.`);
    } else parts.push(`Builds in the ${ERA_NAMES[d.reputation.era]} era.`);
    return parts.join(' ');
  }

  // ---------------------------------------------------------------- standing

  /** The reputation's hairline plate: the score as a step line over the era rules, each resolved bid a tick on the base. */
  function plate(d: FirmDetail): Element | null {
    const m = repPlate(d.reputationLine, { created: d.createdAt, endedAt: d.status === 'bankrupt' ? d.bankruptAt : d.status === 'dissolved' ? (d.dissolvedAt ?? null) : null, now: Date.now() });
    if (!m) return null;
    const svg = svgEl('svg', { viewBox: `-30 -8 ${m.w + 104} ${m.h + 30}`, role: 'img', 'aria-label': `Reputation score over time, now ${m.now.score.toFixed(2)}, the ${m.now.era} era` }, 'fp-plate');
    for (const e of m.eras) {
      svg.append(svgEl('line', { x1: 0, y1: e.y, x2: m.w, y2: e.y }, 'fp-plate-era'));
      if (Math.abs(e.y - m.now.y) < 12) continue;
      const t = svgEl('text', { x: m.w + 8, y: e.y + 3.5 }, 'fp-plate-era-name');
      t.textContent = e.name;
      svg.append(t);
    }
    svg.append(svgEl('line', { x1: 0, y1: m.h + 0.5, x2: m.w, y2: m.h + 0.5 }, 'fp-plate-base'));
    for (const t of m.ticks) {
      if (t.event === 'revert') svg.append(svgEl('path', { d: `M${t.x - 2.5} ${m.h + 3}l5 5m0 -5l-5 5` }, 'fp-plate-tick revert'));
      else svg.append(svgEl('line', { x1: t.x, y1: m.h + 2, x2: t.x, y2: m.h + 7 }, `fp-plate-tick ${t.event}`));
    }
    for (const [x, anchor, text] of [
      [0, 'start', m.from],
      [m.w, 'end', m.to],
    ] as Array<[number, string, string]>) {
      const tx = svgEl('text', { x, y: m.h + 20, 'text-anchor': anchor }, 'fp-plate-axis');
      tx.textContent = text;
      svg.append(tx);
    }
    svg.append(svgEl('path', { d: m.d }, 'fp-plate-line'));
    if (!m.ended) svg.append(svgEl('circle', { cx: m.w, cy: m.now.y, r: 2.4 }, 'fp-plate-dot'));
    const lbl = svgEl('text', { x: m.w + 8, y: m.now.y + 4 }, 'fp-plate-now');
    lbl.textContent = m.now.score.toFixed(2);
    const era = svgEl('tspan', { dx: 5 }, 'fp-plate-era-now');
    era.textContent = m.now.era;
    lbl.append(era);
    svg.append(lbl);
    return svg;
  }

  function standingSection(d: FirmDetail): HTMLElement {
    const drawnPlate = plate(d);
    return pageSection(
      {
        sec: 'standing',
        cls: 'firm-standing',
        name: 'Standing',
        count: plural(d.reputation.samples, 'resolved bid'),
        key: [
          para('fp-key-line firm-sub', subLine(d)),
          para('fp-key-line standing-since', sinceOpened(d.balance, d.opening)),
          para('fp-key-line standing-trim', firmTrimLine(d.reputation.overclaim)),
          'The plate is its reputation score after each resolved bid, ticked on the base as each merged or failed, ruled with the era each score builds in. The score is half pass rate, three tenths calibration and a fifth durability.',
        ],
        lead: [drawnPlate ?? empty(d.reputationLine.length ? 'One resolved bid so far: the plate draws from the second.' : 'No resolved bids yet, so no plate: every measure counts at its middle value until a job it wins is merged or fails.')],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- people

  /** The people's pins: each agent whose tower stands, on its tower, numbered in the list's order. */
  function peoplePins(d: FirmDetail): Map<string, { id: string; n: number }> {
    const towers = new Set(quarters.flatMap((q) => q.towers).map((t) => t.agentId).filter((x): x is string => !!x));
    const out = new Map<string, { id: string; n: number }>();
    for (const a of d.agents) if (towers.has(a.id)) out.set(a.id, { id: `agent:${a.id}`, n: out.size + 1 });
    return out;
  }

  function peopleSection(d: FirmDetail, pins: Map<string, { id: string; n: number }>): HTMLElement {
    const working = d.agents.filter((a) => !a.retired).length;
    const towers = new Map(quarters.flatMap((q) => q.towers).filter((t) => t.agentId).map((t) => [t.agentId!, t] as const));
    const n = names();
    const rows: PageRow[] = d.agents.map((a) => {
      const t = towers.get(a.id);
      const floors = t ? t.floors.filter((f) => f.earned?.state !== 'scar').length : 0;
      const why = [para('person-line', cleanText(a.persona, 220))];
      if (a.retired) {
        const sold = t && t.firmId && t.firmId !== d.id ? `; its tower now stands for ${n.firm(t.firmId)}` : '';
        why.push(para('person-retired', `Retired: ${cleanText(a.retiredReason ?? 'no reason given', 80)}${sold}.`));
      }
      return {
        cls: `person${a.retired ? ' retired' : ''}`,
        data: { agent: a.id },
        pin: pins.get(a.id) ?? null,
        meta: [el('span', 'fp-meta-k', cleanText(a.model, 60)), el('span', 'fp-meta-when', cleanText(a.temperament, 60))],
        title: cleanText(a.name, 80),
        href: placeHref('agent', a.id),
        linkCls: 'person-name',
        reads: personReadouts(a, floors),
        why,
        tone: a.retired ? 'quiet' : undefined,
      };
    });
    return pageSection(
      {
        sec: 'people',
        cls: 'firm-people',
        name: 'People',
        count: d.status !== 'active' ? 'all retired' : plural(working, 'agent'),
        key: ['Each agent the firm has had, its model and temper above its name, pinned on its tower where it stands. Its persona, in a line, is the name’s hover.'],
        rows,
        after: rows.length ? [] : [empty('No people.')],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- rounds

  function roundRow(r: FirmRound, n: StoryNames): PageRow {
    const state = roundState(r);
    const when = el('time', 'fp-meta-when', shortDate(r.at));
    when.dateTime = r.at;
    return {
      cls: `round-row ${state === 'unawarded' ? 'none' : state}`,
      data: { job: r.jobId },
      meta: [el('span', 'fp-meta-k', state), when, el('span', 'fp-meta-when', `${r.tier} tier`)],
      title: cleanText(r.title, 140),
      href: placeHref('job', r.jobId),
      linkCls: 'round-title',
      reads: roundReadouts(r),
      why: [para('round-said', roundWords(r, n))],
      tone: state === 'unawarded' ? 'quiet' : undefined,
    };
  }

  function roundsSection(d: FirmDetail): HTMLElement {
    const won = d.rounds.filter((r) => r.won).length;
    const lost = d.rounds.filter((r) => roundState(r) === 'lost').length;
    const none = d.rounds.length - won - lost;
    const radios = osRadios<RoundFilter>(
      'Show',
      [
        { value: 'all', text: `All ${d.rounds.length}` },
        { value: 'won', text: `Won ${won}` },
        { value: 'lost', text: `Lost ${lost}` },
        { value: 'unawarded', text: `Unawarded ${none}` },
      ],
      filter,
      (v) => {
        filter = v;
        allRounds = false;
        render();
      },
      'rounds-filter',
    );
    const shown = [...d.rounds].reverse().filter((r) => filter === 'all' || roundState(r) === filter);
    const n = names();
    const more =
      !allRounds && shown.length > ROUNDS_SHOWN
        ? osKey(`Show all ${shown.length}`, 'look', () => {
            allRounds = true;
            render();
          }, { className: 'fp-more rounds-more' })
        : null;
    if (more) more.dataset.focus = 'rounds-more';
    return pageSection(
      {
        sec: 'rounds',
        cls: 'firm-rounds',
        name: 'Jobs won and lost',
        count: `${won} won, ${lost} lost, ${none} unawarded`,
        key: ['Each round the firm bid in, newest first. Its value is its expected value: the job’s worth times its calibrated chance, less its price. A lost round sets it against the bid that won; a round nobody won had no bid worth its price, and is no loss.'],
        lead: d.rounds.length ? [radios.root] : [],
        rows: (allRounds ? shown : shown.slice(0, ROUNDS_SHOWN)).map((r) => roundRow(r, n)),
        after: [shown.length ? null : empty(d.rounds.length ? 'None of these.' : 'It has not bid on a job yet.'), more],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- books

  function booksSection(d: FirmDetail): HTMLElement {
    const lines = bookLines(d.books, names(), { newestFirst: true });
    const days: Array<{ heading: string; lines: typeof lines }> = [];
    for (const l of lines) {
      const h = dayHeading(l.at);
      if (days.at(-1)?.heading !== h) days.push({ heading: h, lines: [] });
      days.at(-1)!.lines.push(l);
    }
    let table: HTMLElement | null = null;
    if (lines.length) {
      table = el('div', 'books');
      table.setAttribute('role', 'table');
      table.setAttribute('aria-label', `The books of ${cleanText(d.name, 80)}`);
      const hr = el('div', 'books-head');
      hr.setAttribute('role', 'row');
      for (const [cls, text] of [
        ['books-time', 'When'],
        ['books-text', 'What'],
        ['books-amt', 'Credits'],
        ['books-bal', 'Balance'],
      ]) {
        const c = el('span', cls, text);
        c.setAttribute('role', 'columnheader');
        hr.append(c);
      }
      table.append(hr);
      for (const day of allBooks ? days : days.slice(0, BOOK_DAYS_SHOWN)) {
        const dh = el('div', 'books-day');
        dh.setAttribute('role', 'row');
        const c = el('span', 'books-day-name', day.heading);
        c.setAttribute('role', 'rowheader');
        dh.append(c);
        table.append(dh);
        for (const l of day.lines) {
          const cells = ledgerCells(l.delta, l.balance);
          const r = el('div', `books-row k-${l.kind}${cells.out ? ' out' : ' in'}`);
          r.setAttribute('role', 'row');
          if (cells.tone) r.dataset.tone = cells.tone;
          const t = el('time', 'books-time os-figs', clock(l.at));
          t.dateTime = l.at;
          const text = el('span', 'books-text');
          if (l.jobId && ['pay', 'advance', 'clawback', 'run', 'review-pay', 'refund'].includes(l.kind)) text.append(pageLink('books-job', l.text, 'job', l.jobId));
          else if (l.agentId && (l.kind === 'hire' || l.kind === 'sale')) text.append(pageLink('books-job', l.text, 'agent', l.agentId));
          else text.textContent = l.text;
          text.title = l.text;
          r.append(t, text, el('span', 'books-amt os-figs', cells.amt), el('span', `books-bal os-figs${l.balance < 0 ? ' neg' : ''}`, cells.bal));
          for (const cell of r.children) cell.setAttribute('role', 'cell');
          table.append(r);
        }
      }
    }
    const more =
      !allBooks && days.length > BOOK_DAYS_SHOWN
        ? osKey(`Show the whole book, ${plural(days.length, 'day')}`, 'look', () => {
            allBooks = true;
            render();
          }, { className: 'fp-more books-more' })
        : null;
    if (more) more.dataset.focus = 'books-more';
    const key = ['Every credit in and out, newest first, with the balance it left. Bids and work are paid for as the models are called; a merged job pays the winning price; reviewing another firm’s work pays a twentieth of the job.'];
    if (d.truncated) key.unshift(`The newest ${plural(d.books.length, 'movement')} of a longer book; the balances still count every one before them.`);
    return pageSection(
      {
        sec: 'books',
        cls: 'firm-books',
        name: 'Books',
        count: `${grouped(d.balance)} credits`,
        key,
        after: [table ?? empty('Nothing on the books yet beyond what it opened with.'), more],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- deals

  function dealsSection(d: FirmDetail): HTMLElement {
    const n = names();
    const rows: PageRow[] = d.deals.map((x) => {
      const when = el('time', 'fp-meta-when', shortDate(x.at));
      when.dateTime = x.at;
      const said = el('p', 'deal-said');
      const who = n.agent(x.agentId);
      const other = x.other ? n.firm(x.other) : null;
      if (x.kind === 'hired') said.textContent = `Hired ${who} from the roster for ${money(x.price)} credits.`;
      else if (x.kind === 'bought') said.textContent = `Bought ${who}’s dark tower from ${other ?? 'a bankrupt firm'}, for ${money(x.price)} credits, and re-clad it in its own root.`;
      else said.textContent = `Its tower for ${who} was sold to ${other ?? 'another firm'} for ${money(x.price)} credits; as a dissolved firm it was paid nothing.`;
      const meta: Array<Node | string> = [el('span', 'fp-meta-k', DEAL_WORDS[x.kind]), when];
      if (x.other) meta.push(pageLink('fp-meta-link deal-firm', n.firm(x.other), 'firm', x.other));
      return { cls: `deal k-${x.kind}`, meta, title: who, href: placeHref('agent', x.agentId), linkCls: 'deal-agent', reads: dealReadouts(x), why: [said] };
    });
    const section = pageSection(
      {
        sec: 'deals',
        cls: 'firm-deals',
        name: 'Hires and towers',
        count: plural(d.deals.length, 'deal'),
        key: [`A firm hires a specialist for ${HIRE_FEE} credits once it holds more than 400 and has more open jobs than idle agents. A bankrupt firm’s dark towers are sold to the firms still trading.`],
        rows,
        after: [rows.length ? null : empty(d.status === 'bankrupt' ? 'It hired nobody before it failed.' : d.status === 'dissolved' ? 'It hired nobody before it dissolved.' : 'No hires yet.')],
      },
      open,
    );
    // The section's rows read as one list of deals.
    section.querySelector('.fp-rows')?.classList.add('deals');
    return section;
  }

  // ---------------------------------------------------------------- the head

  function drawHead(d: FirmDetail, floors: number, now: number): void {
    const said = [...benchReadouts(d), ...firmReadouts(d, floors)];
    drawIn(reads, JSON.stringify(said), () => [readoutRow(said)]);
    const hour = Math.floor(now / 60_000);
    drawIn(balance, JSON.stringify([d.balance, d.status, d.negativeSince, d.benchedSince ?? null, d.bankruptAt, firms.map((f) => [f.status, f.balance]), hour]), () => [balanceHead(d, firms, now)]);
    const stands = opts.quarterStands(d.id);
    drawIn(keys, JSON.stringify([d.id, stands]), () => {
      if (!stands) return [];
      const fly = osKey(FLY_THERE, 'look', () => opts.flyToQuarter(d.id), { className: 'firm-fly' });
      fly.dataset.focus = 'fly';
      fly.setAttribute('aria-label', `${FLY_THERE}: ${cleanText(d.name, 80)}’s quarter`);
      return [fly];
    });
    slim.title.textContent = cleanText(d.name, 80);
    slim.figs.textContent = `${grouped(d.balance)} credits`;
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!page.shown || !detail) return;
    const d = detail;
    const now = Date.now();
    page.setTrail([
      ['Firms', placeHref('firms')],
      [cleanText(d.name, 80), null],
    ]);
    const name = cleanText(d.name, 80);
    if (title.textContent !== name) title.textContent = name;
    const motto = cleanText(d.motto, 160);
    title.title = motto ? `${motto} ${subLine(d)}` : subLine(d);
    page.sheet.root.dataset.status = d.status;
    const floors = floorsBuilt(quarters, d.id);
    drawHead(d, floors, now);
    const pins = peoplePins(d);
    const qkey = JSON.stringify(quarters.map((q) => q.towers.map((t) => [t.agentId, t.firmId, t.floors.length])));
    drawIn(parts.standing, JSON.stringify([d.id, d.balance, d.opening, d.reputation, d.reputationLine, d.status, d.bankruptAt, d.agents.map((a) => a.temperament), Math.floor(now / 3_600_000)]), () => [standingSection(d)]);
    drawIn(parts.people, JSON.stringify([d.agents, qkey, firms.map((f) => [f.id, f.name]), [...pins]]), () => [peopleSection(d, pins)]);
    drawIn(parts.rounds, JSON.stringify([d.rounds.length, d.rounds.at(-1), filter, allRounds, firms.map((f) => [f.id, f.name])]), () => [roundsSection(d)]);
    drawIn(parts.books, JSON.stringify([d.books.length, d.books.at(-1), d.balance, allBooks, new Date().getDate()]), () => [booksSection(d)]);
    drawIn(parts.deals, JSON.stringify([d.deals, firms.map((f) => [f.id, f.name, f.agents.map((a) => [a.id, a.name])])]), () => [dealsSection(d)]);

    // The pins: each person's tower that stands, then the firm's quarter, the page's subject, locked while no row is.
    const targets: PinTarget[] = d.agents
      .filter((a) => pins.has(a.id))
      .map((a) => ({
        id: pins.get(a.id)!.id,
        n: pins.get(a.id)!.n,
        at: `agent:${a.id}`,
        name: cleanText(a.name, 40),
        figure: cleanText(a.model, 30),
        tone: a.retired ? ('quiet' as const) : ('ok' as const),
      }));
    page.setTargets(targets);
  }

  function clear(): void {
    detail = null;
    title.textContent = '';
    title.title = '';
    slim.title.textContent = '';
    slim.figs.textContent = '';
    for (const host of [reads, balance, keys, ...Object.values(parts)]) forget(host);
    page.setTargets([]);
  }

  return {
    show(next) {
      const changed = next !== id;
      id = next;
      if (changed) {
        filter = 'all';
        allRounds = false;
        allBooks = false;
        open.clear();
        clear();
        page.setSubject(`firm:${next}`);
      }
      if (!page.shown) {
        page.show();
        unlisten = opts.listen(onEvent);
        // "bankrupt in N h" counts down by itself, as on the firms list.
        timer = setInterval(render, 60_000);
      }
      if (changed) body.scrollTop = 0;
      read();
    },
    hide() {
      page.hide();
      unlisten?.();
      unlisten = null;
      if (timer) clearInterval(timer);
      timer = null;
      // Emptied, so reopening never shows the last firm's books before its own arrive.
      id = null;
      clear();
      page.setSubject(null);
    },
  };
}
