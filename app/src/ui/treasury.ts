import type { CreditEntry, FirmView, Quarter, ReportView, ScorecardView, SpendPeriod, TreasuryView } from '../../../shared/types';
import { api, type EngineEvent } from '../api';
import { placeHref, routeHref } from '../router';
import { cleanText, githubUrl, money } from './board';
import { el } from './controls';
import { balanceRange, towerStands } from './firms';
import { balanceModel, balanceNote, FLY_THERE } from './firms-words';
import { ROOT_NAMES } from './inspector';
import { osField, osKey, osRadios, revealChecked, stripRadios, weighKey } from './os/control';
import type { OsCity, PinTarget } from './os/pins';
import { figure as headFigure, rangefinder, readoutRow, type Readout } from './os/readout';
import { mountScreen } from './os/screen';
import { coalesce, namesOf, outLink, refusal } from './pages';
import { figure } from './story';
import { beamPayers, calibrationLine, entriesToRead, KIND_WORDS, latestReportDay, NO_FAILURES, noBeamWords, nowReadouts, pauseReadout, pauseWords, reasonWords, reportBlocks, reportDays, resetWords, SCORE_READING, SCORE_TITLE, SCORE_UNREAD, scoreReadouts, scoreThisWeek, scoreTrend, spendBeam, treasuryFigures, treasuryPinFigure, trendLabel, weekLabel, windowModel, type ReportBlock, type ReportSpan, type SpendBeam } from './treasury-words';
import { scoreWeek } from '../../../shared/scorecard';
import { AWARD_RULES, PAY_RULES, type AwardRuleId, type EconomyOptionsView, type PayRuleId } from '../../../shared/economy';
import { activeLine, AWARD_PICK, AWARD_SHORT, AWARD_SUMS, ECONOMY_HIDE, ECONOMY_NOTE, ECONOMY_READING, ECONOMY_SHOW, ECONOMY_TITLE, ECONOMY_UNREAD, economyGrid, economyReadouts, estimatorLine, firmBars, optionText, PAY_PICK, PAY_SHORT, PAY_SUMS, proposalReadouts, ruleSentence } from './economy-words';
import { clock } from './time-words';
import './market.css';
import './firms.css';
import './treasury.css';

export interface TreasuryScreen {
  show(): void;
  hide(): void;
}

export interface TreasuryOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: with it, every firm payer whose tower stands is pinned on it, and the school's rows on the campus clock. */
  city?: OsCity;
  /** Back to the city over a firm's quarter: the firm page's own flight (main.ts). */
  flyToQuarter?(firmId: string): void;
}

type Period = 'today' | 'week';
type Payer = SpendBeam['payers'][number];

/** Days of reports the picker offers, the newest last. */
const DAYS_SHOWN = 7;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The city's own reviews and design checks, asked for by a key no firm id can take (engine/market/spend.ts). */
const CITY = '~city';
/** A beam segment this narrow (a share of the beam) shows its figure alone; narrower still, nothing until aimed at. */
const SEG_FIG = 0.07;
const SEG_NAME = 0.14;
const SEG_NUM = 0.022;

function dayLabel(day: string): { short: string; date: string } {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y, m - 1, d);
  return { short: WEEKDAY[at.getDay()], date: `${d} ${MONTH[m - 1]}` };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const n = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

/** A figure in the trend, centred on x, set as text. */
function svgText(cls: string, x: number, y: number, text: string): SVGElement {
  const t = svgEl('text', { class: cls, x: x.toFixed(1), y: y.toFixed(1), 'text-anchor': 'middle' });
  t.textContent = text;
  return t;
}

/** What each drawn part last showed, so a part is drawn again only when what it says changes. */
const drawn = new WeakMap<HTMLElement, string>();

/**
 * Sets `host`'s children from `build` when `key` changed since it was last drawn. A key or link that held focus
 * inside it (marked data-focus) gets it back in the new drawing (Firms' own).
 */
function draw(host: HTMLElement, key: string, build: () => Array<Node | null>): void {
  if (drawn.get(host) === key) return;
  drawn.set(host, key);
  const a = document.activeElement as HTMLElement | null;
  const mark = a && host.contains(a) ? a.closest<HTMLElement>('[data-focus]')?.dataset.focus : undefined;
  host.replaceChildren(...build().filter((n): n is Node => n !== null));
  if (mark) host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
}

/** A payer's period figures: its credits, entries and API dollars, from the period's firm or city row. */
function payerRow(p: SpendPeriod, key: string): { credits: number; entries: number; usd: number } {
  const [kind, ...rest] = key.split(':');
  const id = rest.join(':');
  const r = kind === 'firm' ? p.firms.find((f) => f.firmId === id) : (p.city ?? []).find((c) => c.kind === id);
  return { credits: r?.credits ?? 0, entries: r?.entries ?? 0, usd: r?.usd ?? 0 };
}

/**
 * The treasury (#/treasury) on the screens' shell (screens redesign stage 5,
 * Task 5). The head: the title, the figures, and his plan's two windows as
 * rangefinders, the cap and the hard stop marked; while paused, a fail
 * readout and the one key that clears it. The signature is the spend beam:
 * one beam for the period (Today or 7 days), its length the period's total,
 * the models' split above it and the payers' split below, both the
 * same length, so where the money went reads against what it ran on. Below
 * it a row per payer, in the beam's order, each opening to its entries, a
 * firm's balance on Firms' instrument. Now is one readout row at the list's
 * foot, then the two-week test (the scorecard: this week's figures, an
 * eight-week trend in plain SVG and why runs failed), then the daily report.
 * Every firm payer whose tower stands is pinned
 * on it, the school's rows on the campus clock. Its one write is Resume.
 * Updates from the event stream.
 */
export function createTreasury(parent: HTMLElement, opts: TreasuryOptions): TreasuryScreen {
  const screen = mountScreen(parent, 'treasury', { title: 'Treasury', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  const { head, list: body } = screen;

  // ---------------------------------------------------------------- the head
  const figs = el('div', 'treasury-figs');
  const windows = el('div', 'treasury-windows');
  // The pause is announced as it comes and goes: a pause, or the readout saying the city resumed.
  const pauseHost = el('div', 'treasury-pause-host');
  pauseHost.setAttribute('aria-live', 'polite');
  // The slim bar the head folds to once the list scrolls: the title and the figures in small, for the eye.
  const slim = el('div', 'treasury-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimFigs = el('span', 'treasury-slim-figs os-figs');
  slim.append(el('span', 'treasury-slim-title', 'Treasury'), slimFigs);
  head.append(figs, windows, pauseHost, slim);

  // ---------------------------------------------------------------- the list
  const trouble = el('p', 'treasury-trouble');
  trouble.hidden = true;
  const spendHead = sectionHead('Spend', 'spend');
  let period: Period = 'today';
  const periodRadios = osRadios<Period>('Period', [{ value: 'today', text: 'Today' }, { value: 'week', text: '7 days' }], period, (v) => {
    period = v;
    // The open rows' entries for the new period are read at once (task 5 review).
    for (const key of entriesToRead(open, entryCache, period)) void loadEntries(key);
    render();
  }, 'treasury-period');
  spendHead.el.append(periodRadios.root);
  const beamHost = el('div', 'treasury-beam-host');
  const roster = el('ol', 'treasury-roster');
  roster.setAttribute('aria-labelledby', spendHead.el.id);
  const nowHost = el('div', 'treasury-now');
  nowHost.setAttribute('role', 'group');
  nowHost.setAttribute('aria-label', 'Now');
  // The two-week test: the scorecard `npm run scorecard` prints, read from the same reader (GET /api/scorecard).
  const scoreHead = sectionHead(SCORE_TITLE, 'score');
  const scoreWhen = el('span', 'treasury-sec-aside');
  scoreHead.el.append(scoreWhen);
  const scoreSec = el('section', 'treasury-score');
  scoreSec.setAttribute('aria-labelledby', scoreHead.el.id);
  const scoreBody = el('div', 'score-body');
  scoreSec.append(scoreHead.el, scoreBody);
  // Stage 8: every award rule against every pay rule since Dec 1 (GET /api/economy), so he can choose; nothing here changes a price.
  const econHead = sectionHead(ECONOMY_TITLE, 'economy');
  const econSec = el('section', 'treasury-economy');
  econSec.setAttribute('aria-labelledby', econHead.el.id);
  let econAward: AwardRuleId = 'ledger';
  let econPay: PayRuleId = 'today';
  /** Folded by default to its one line; kept open or shut across visits while the app runs (no stored per-viewer state exists to follow). */
  let econOpen = false;
  /** A picker: a native select in the os field, its options the short names, and the chosen rule's long line under it. */
  function rulePick<V extends string>(label: string, rules: readonly V[], short: Record<V, string>, sums: Record<V, string>, pick: (v: V) => void) {
    const sel = document.createElement('select');
    for (const r of rules) {
      const o = document.createElement('option');
      o.value = r;
      o.textContent = short[r];
      sel.append(o);
    }
    const field = osField(sel, label);
    const sum = el('p', 'econ-pick-sum');
    sum.id = `${sel.id}-sum`;
    sel.setAttribute('aria-describedby', sum.id);
    const box = el('div', 'econ-pick-one');
    box.append(field, sum);
    sel.addEventListener('change', () => pick(sel.value as V));
    return {
      root: box,
      set(v: V, live: V | null): void {
        if (sel.value !== v) sel.value = v;
        for (const o of sel.options) o.textContent = optionText(short[o.value as V], o.value === live);
        sum.textContent = ruleSentence(sums[v]);
      },
    };
  }
  const awardPick = rulePick<AwardRuleId>(AWARD_PICK, AWARD_RULES, AWARD_SHORT, AWARD_SUMS, (v) => {
    econAward = v;
    render();
  });
  const payPick = rulePick<PayRuleId>(PAY_PICK, PAY_RULES, PAY_SHORT, PAY_SUMS, (v) => {
    econPay = v;
    render();
  });
  const econPick = el('div', 'econ-pick');
  econPick.append(awardPick.root, payPick.root);
  const econBody = el('div', 'econ-body');
  // Dec 5: the rules the market runs now and since when, the one line shown while folded; the replay opens under it.
  const econLive = el('p', 'econ-live');
  const econMore = el('div', 'econ-more');
  econMore.id = 'treasury-econ-more';
  econMore.hidden = true;
  econMore.append(el('p', 'econ-note', ECONOMY_NOTE), econPick, econBody);
  const econToggle = osKey(ECONOMY_SHOW, 'look', () => {
    econOpen = !econOpen;
    render();
  }, { className: 'econ-toggle' });
  econToggle.setAttribute('aria-controls', econMore.id);
  econToggle.setAttribute('aria-expanded', 'false');
  const econTop = el('div', 'econ-top');
  econTop.append(econLive, econToggle);
  econSec.append(econHead.el, econTop, econMore);
  const reportHead = sectionHead('Daily report', 'report');
  const reportSec = el('section', 'treasury-report');
  reportSec.setAttribute('aria-labelledby', reportHead.el.id);
  const daysHost = el('div', 'treasury-days-host');
  reportHead.el.append(daysHost);
  const toBrief = el('p', 'treasury-to-brief');
  const briefLink = el('a', 'treasury-brief-link', 'This morning’s brief');
  briefLink.href = routeHref('brief');
  weighKey(briefLink, 'look');
  toBrief.append(briefLink, el('span', 'treasury-to-brief-k', 'holds what waits on you'));
  const reportBody = el('article', 'report');
  reportSec.append(reportHead.el, toBrief, reportBody);
  body.append(trouble, spendHead.el, beamHost, roster, nowHost, scoreSec, econSec, reportSec);

  // A row aimed at lights its own segment of the beam, as a segment aimed at lights its row (through the shell).
  let litKey: string | null = null;
  function light(key: string | null): void {
    if (key === litKey) return;
    litKey = key;
    for (const s of beamHost.querySelectorAll<HTMLElement>('.beam-payer')) s.classList.toggle('is-lit', s.dataset.payer === key);
  }
  const rowKey = (n: EventTarget | null): string | null => (n instanceof Element ? n.closest<HTMLElement>('.treasury-row')?.dataset.payer ?? null : null);
  roster.addEventListener('pointerover', (e) => light(rowKey(e.target)));
  roster.addEventListener('pointerleave', () => light(roster.contains(document.activeElement) ? rowKey(document.activeElement) : null));
  roster.addEventListener('focusin', (e) => light(rowKey(e.target)));
  roster.addEventListener('focusout', (e) => light(rowKey(e.relatedTarget)));

  function sectionHead(text: string, k: string): { el: HTMLElement } {
    const h = el('h2', 'treasury-sec');
    h.id = `treasury-sec-${k}`;
    h.append(el('span', 'treasury-sec-name', text));
    return { el: h };
  }

  let t: TreasuryView | null = null;
  let firms: FirmView[] = [];
  let quarters: Quarter[] = [];
  let report: ReportView | null = null;
  let day: string | null = null;
  let resumeError = '';
  let resuming = false;
  const open = new Set<string>();
  const entryCache = new Map<string, { at: number; rows: CreditEntry[]; count: number; total: number } | 'loading' | 'failed'>();
  const rows = new Map<string, HTMLElement>();
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let days: ReturnType<typeof osRadios<string>> | null = null;
  let daysKey = '';
  /** The day the strip last scrolled into view, so a redraw does not pull back a strip he scrolled himself. */
  let daysRevealed = '';

  let score: ScorecardView | null = null;
  let scoreFailed = false;
  /** The scorecard, read with the rest; the engine counts it at most once a minute. A refusal keeps what was shown. */
  const readScore = (): Promise<ScorecardView | null> =>
    api.scorecard().then(
      (v) => {
        scoreFailed = false;
        return v;
      },
      () => {
        scoreFailed = true;
        return score;
      },
    );

  let econ: EconomyOptionsView | null = null;
  let econFailed = false;
  /** The replay, read with the rest; the engine counts it at most every half hour. A refusal keeps what was shown. */
  const readEcon = (): Promise<EconomyOptionsView | null> =>
    api.economy().then(
      (v) => {
        econFailed = false;
        return v;
      },
      () => {
        econFailed = true;
        return econ;
      },
    );

  let reportStale = true;
  const read = coalesce(async () => {
    try {
      [t, firms, quarters, score, econ] = await Promise.all([api.treasury(), api.firms().catch(() => firms), api.quarters().catch(() => quarters), readScore(), readEcon()]);
      trouble.hidden = true;
      // The open rows' entries are read again with the rest; the closed ones when next opened.
      for (const key of [...entryCache.keys()]) if (!open.has(key.slice(key.indexOf('|') + 1))) entryCache.delete(key);
      for (const key of open) void loadEntries(key, true);
    } catch (err) {
      trouble.textContent = `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
    const want = day ?? latestReportDay(t?.reports ?? []);
    if (want && (report?.day !== want || reportStale)) {
      reportStale = false;
      await readReport(want);
    }
  });

  async function readReport(want: string): Promise<void> {
    try {
      const r = await api.report(want);
      if ((day ?? latestReportDay(t?.reports ?? [])) !== want) return;
      report = r;
    } catch {
      report = null;
    }
    render();
  }

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.reconnected' || e.type === 'report.written') reportStale = true;
    if (e.type === 'engine.reconnected') return read();
    if (/^(credits\.moved|run\.(started|ended|stage)|bid\.placed|report\.written|settings\.|firm\.|tower\.|brief\.action|train\.(started|ended|paused))/.test(e.type)) read();
  }

  // ---------------------------------------------------------------- the pause

  function pauseNode(v: TreasuryView, now: number): HTMLElement | null {
    const p = pauseWords(v.paused, v.reading, now);
    if (!p) {
      if (v.resumedUntil === null) return null;
      const until = clock(v.resumedUntil);
      const r = el('p', 'treasury-resumed os-readouts');
      const cell = el('span', 'os-readout');
      cell.append(el('span', 'os-readout-k', 'Resumed until '), el('span', 'os-readout-v os-figs', until));
      r.append(cell);
      r.title = `Resumed on your say-so until ${until}. With no fresh reading, the city counts your own Claude Code use from your transcripts and still stops at the hard stop.`;
      return r;
    }
    const box = el('div', 'treasury-pause');
    box.dataset.reason = p.reason;
    const said = pauseReadout(p);
    const line = readoutRow([{ v: said.v, k: said.k, tone: 'fail' }]);
    if (line) {
      line.title = said.why;
      box.append(line);
    }
    if (p.action === 'resume') {
      const b = osKey('Resume anyway', 'spend', () => void resume(), { className: 'pause-resume' });
      b.disabled = resuming;
      if (resuming) b.style.cursor = 'progress';
      b.dataset.focus = 'resume';
      box.append(b);
      if (resumeError) box.append(el('p', 'pause-error', resumeError));
    } else if (p.action === 'settings') {
      const a = el('a', 'pause-settings', 'Open Settings');
      a.href = routeHref('settings');
      weighKey(a, 'look');
      box.append(a);
    }
    return box;
  }

  async function resume(): Promise<void> {
    if (resuming) return;
    resuming = true;
    resumeError = '';
    render();
    try {
      t = await api.resumeStale();
    } catch (err) {
      resumeError = refusal('Resume', err);
    } finally {
      resuming = false;
    }
    render();
    // Focus goes to what took the key's place: the readout saying until when the city carries on.
    const done = head.querySelector<HTMLElement>('.treasury-resumed');
    if (done) {
      done.tabIndex = -1;
      done.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------- his plan, in the head

  function windowNode(v: TreasuryView, which: 'five' | 'seven', now: number): HTMLElement {
    const w = which === 'five' ? v.fiveHour : v.sevenDay;
    const m = windowModel(w, v.hardStopPct, now, which === 'five' ? w.capPct : null);
    const box = el('div', 'treasury-window');
    box.dataset.window = which;
    box.dataset.tone = m.tone;
    const range = rangefinder(which === 'five' ? 'five-hour' : 'seven-day', m.pct, m.cap, m.marks);
    range.setAttribute('aria-label', `${range.getAttribute('aria-label')}, ${resetWords(w.resetsAt, now)}`);
    box.append(range, el('p', 'treasury-window-reset', resetWords(w.resetsAt, now)));
    // Today's limit, when he set one from the brief, stands in place of the city's cap until midnight (ruling 10).
    if (which === 'five' && v.todayCapPct !== null) box.append(el('p', 'treasury-window-note', `today's limit ${Math.round(w.capPct)}%, set by you`));
    return box;
  }

  // ---------------------------------------------------------------- the beam

  function segLabel(seg: HTMLElement, label: string, n: number, share: number, pin?: number): void {
    seg.classList.toggle('is-bare', share < SEG_FIG);
    seg.classList.toggle('is-fig', share >= SEG_FIG && share < SEG_NAME);
    seg.classList.toggle('is-none', share < SEG_NUM);
    seg.style.flexGrow = String(n);
    seg.title = `${label}, ${figure(n)} credits`;
    // A pinned payer's segment carries its pin's number, so even a sliver names its row and its tower.
    if (pin !== undefined) {
      const num = el('span', 'beam-n os-figs', String(pin).padStart(2, '0'));
      num.setAttribute('aria-hidden', 'true');
      seg.append(num);
    }
    seg.append(el('span', 'beam-label', label), el('span', 'beam-fig os-figs', figure(n)));
  }

  /** Aims at a payer's row from its segment: the row scrolled into view and its first key focused. */
  function toRow(key: string): void {
    const li = rows.get(key);
    if (!li) return;
    li.scrollIntoView({ block: 'nearest' });
    li.querySelector<HTMLElement>('.treasury-open')?.focus({ preventScroll: true });
  }

  function beamNode(b: SpendBeam | null, p: SpendPeriod, targets: Map<string, number>): HTMLElement {
    const box = el('div', 'treasury-beam');
    if (!b) {
      box.append(el('p', 'beam-none', noBeamWords(p, namesOf(firms), period)));
      return box;
    }
    const track = el('div', 'beam-track');
    const models = el('div', 'beam-models');
    models.setAttribute('role', 'img');
    models.setAttribute('aria-label', `By model: ${b.models.map((m) => `${m.label} ${figure(m.n)} credits`).join(', ')}`);
    for (const m of b.models) {
      const seg = el('span', 'beam-model');
      seg.dataset.model = m.key;
      segLabel(seg, m.label, m.n, m.n / b.total);
      models.append(seg);
    }
    const core = el('div', 'beam-core');
    core.setAttribute('aria-hidden', 'true');
    const payers = el('div', 'beam-payers');
    payers.setAttribute('role', 'group');
    payers.setAttribute('aria-label', 'By payer');
    for (const p of b.payers) {
      const seg = el('button', 'beam-payer os-focus');
      seg.type = 'button';
      seg.dataset.payer = p.key;
      seg.dataset.kind = p.key.startsWith('firm:') ? 'firm' : 'city';
      seg.dataset.focus = `seg:${p.key}`;
      const n = targets.get(p.key);
      if (n !== undefined) {
        seg.dataset.target = p.key;
        seg.dataset.alias = '';
      }
      segLabel(seg, p.label, p.n, p.n / b.total, n);
      seg.setAttribute('aria-label', `${p.label}, ${figure(p.n)} credits`);
      seg.addEventListener('click', () => toRow(p.key));
      payers.append(seg);
    }
    track.append(models, core, payers);
    const total = el('span', 'beam-total os-figs', `${figure(b.total)} cr`);
    box.append(track, total);
    return box;
  }

  // ---------------------------------------------------------------- a payer's row

  function entryKey(key: string): string {
    return `${period}|${key}`;
  }

  async function loadEntries(key: string, quietly = false): Promise<void> {
    const ek = entryKey(key);
    const [kind, ...rest] = key.split(':');
    const id = rest.join(':');
    // Read again in place: the entries already shown stay until the new ones arrive.
    if (!quietly || !entryCache.has(ek)) {
      entryCache.set(ek, 'loading');
      render();
    }
    try {
      const r = await api.credits({ period: ek.startsWith('week|') ? 'week' : 'today', ...(kind === 'firm' ? { firm: id } : { firm: CITY, kind: id }) });
      entryCache.set(ek, { at: Date.now(), ...r });
    } catch {
      entryCache.set(ek, 'failed');
    }
    render();
  }

  function entriesNode(key: string): HTMLElement {
    const box = el('div', 'treasury-entries');
    box.id = `treasury-entries-${key.replace(/[^a-z0-9]/gi, '-')}`;
    const names = namesOf(firms);
    const got = entryCache.get(entryKey(key));
    const when = period === 'today' ? 'today' : 'in the last 7 days';
    if (!got || got === 'loading') {
      box.append(el('p', 'entries-note', 'Reading its entries.'));
      return box;
    }
    if (got === 'failed') {
      box.append(el('p', 'entries-note', 'The engine did not answer for its entries.'));
      return box;
    }
    if (got.rows.length === 0) {
      box.append(el('p', 'entries-note', `No entries ${when}.`));
      return box;
    }
    const list = el('ol', 'entries');
    for (const r of got.rows) {
      const li = el('li', 'entry');
      const at = new Date(r.at);
      li.append(el('span', 'entry-id os-figs', `No. ${r.id}`), el('span', 'entry-when os-figs', `${WEEKDAY[at.getDay()]} ${clock(at)}`));
      const what = el('span', 'entry-what');
      const kind = KIND_WORDS[r.kind] ?? cleanText(r.kind, 30);
      if (r.runId && r.jobId) {
        const a = el('a', 'entry-run', kind);
        a.href = placeHref('run', r.runId);
        what.append(a);
      } else what.append(el('span', 'entry-kind', kind));
      what.append(el('span', 'entry-who', cleanText(r.model, 60)));
      if (r.firmId && !key.startsWith('firm:')) what.append(el('span', 'entry-who', names.firm(r.firmId)));
      if (r.unattended) what.append(el('span', 'entry-night', 'unattended'));
      li.append(what, el('span', 'entry-amt os-figs', figure(r.credits)));
      list.append(li);
    }
    box.append(list);
    const more = got.count - got.rows.length;
    const foot = readoutRow([
      { v: String(got.count), k: got.count === 1 ? 'entry' : 'entries' },
      { v: money(got.total), k: 'credits' },
      { v: more > 0 ? String(got.rows.length) : '', k: 'newest shown' },
    ]);
    if (foot) {
      foot.classList.add('entries-foot');
      box.append(foot);
    }
    return box;
  }

  function rowFor(key: string): HTMLElement {
    let li = rows.get(key);
    if (!li) {
      li = el('li', 'treasury-row');
      li.dataset.payer = key;
      rows.set(key, li);
    }
    return li;
  }

  function fill(li: HTMLElement, p: Payer, n: number | null, v: TreasuryView, best: number, now: number): void {
    const [kind, ...rest] = p.key.split(':');
    const id = rest.join(':');
    const f = kind === 'firm' ? firms.find((x) => x.id === id) ?? null : null;
    const fig = payerRow(period === 'today' ? v.spend.today : v.spend.week, p.key);
    const total = (period === 'today' ? v.spend.today : v.spend.week).total;
    const isOpen = open.has(p.key);
    const gone = f ? f.status !== 'active' : false;
    const bal = f?.balance ?? v.balances[id];
    const tone = kind === 'firm' && typeof bal === 'number' ? balanceModel(bal, { bankrupt: gone }).tone : 'ok';
    li.dataset.tone = tone;
    li.classList.toggle('bankrupt', gone);
    li.classList.toggle('is-open', isOpen);
    if (n !== null) li.dataset.target = p.key;
    else delete li.dataset.target;
    const cached = entryCache.get(entryKey(p.key));
    const hour = Math.floor(now / 3_600_000);
    const key = JSON.stringify([p, n, period, fig, total, f, bal, best, isOpen, typeof cached === 'object' ? cached.at : cached ?? null, hour, !!opts.flyToQuarter]);
    draw(li, key, () => {
      const des = el('span', 'treasury-des os-figs', n !== null ? String(n).padStart(2, '0') : '');
      des.setAttribute('aria-hidden', 'true');

      const main = el('div', 'treasury-main');
      const meta = el('p', 'treasury-meta os-figs');
      if (f) meta.append(el('span', 'treasury-root', `${ROOT_NAMES[f.root] ?? f.root} quarter`));
      else if (kind === 'firm') meta.append(el('span', 'treasury-root', 'a firm'));
      else meta.append(el('span', 'treasury-city', id === 'school' || id === 'train' ? 'the Institute' : 'the city’s own'));
      const title = el('h3', 'treasury-title');
      if (kind === 'firm') {
        const a = el('a', 'treasury-name', p.label);
        a.href = placeHref('firm', id);
        a.dataset.focus = 'name';
        title.append(a);
      } else title.textContent = p.label;
      main.append(meta, title);

      const keys = el('div', 'treasury-keys');
      const openKey = osKey(isOpen ? 'Close entries' : 'Entries', 'look', () => {
        if (open.has(p.key)) open.delete(p.key);
        else {
          open.add(p.key);
          if (!entryCache.has(entryKey(p.key))) void loadEntries(p.key);
        }
        render();
      }, { className: 'treasury-open' });
      openKey.dataset.focus = 'open';
      openKey.setAttribute('aria-expanded', String(isOpen));
      openKey.setAttribute('aria-label', `${isOpen ? 'Close' : 'Open'} ${p.label}’s entries`);
      openKey.disabled = fig.entries === 0;
      keys.append(openKey);
      if (kind === 'firm' && n !== null && opts.flyToQuarter) {
        const fly = osKey(FLY_THERE, 'look', () => opts.flyToQuarter?.(id), { className: 'treasury-fly' });
        fly.dataset.focus = 'fly';
        fly.setAttribute('aria-label', `${FLY_THERE}: ${p.label}’s quarter`);
        keys.append(fly);
      }

      const said: Readout[] = [
        { v: figure(fig.credits), k: 'credits' },
        { v: String(fig.entries), k: fig.entries === 1 ? 'entry' : 'entries' },
        { v: fig.usd > 0 ? `$${fig.usd.toFixed(2)}` : '', k: 'API' },
        { v: total > 0 ? `${Math.round((fig.credits / total) * 100)}%` : '', k: period === 'today' ? 'of today' : 'of the week' },
      ];
      const reads = readoutRow(said);
      reads?.classList.add('treasury-reads');

      let range: HTMLElement | null = null;
      let balCell: HTMLElement | null = null;
      if (f) {
        range = balanceRange(f, best);
        range.classList.add('treasury-range');
        balCell = el('div', 'treasury-bal');
        const num = el('a', 'treasury-bal-num os-figs', figure(f.balance));
        num.href = placeHref('firm', f.id);
        num.dataset.focus = 'bal';
        num.setAttribute('aria-label', `${p.label}’s books: balance ${figure(f.balance)} credits`);
        balCell.append(num);
        const note = balanceNote(f, now);
        if (note) balCell.append(el('span', 'treasury-bal-note', note));
      }

      let entries: HTMLElement | null = null;
      if (isOpen) {
        entries = entriesNode(p.key);
        openKey.setAttribute('aria-controls', entries.id);
      }
      return [des, main, keys, reads, range, balCell, entries];
    });
  }

  // ---------------------------------------------------------------- the report

  function spanNodes(spans: ReportSpan[]): Node[] {
    return spans.map((s) => {
      switch (s.kind) {
        case 'break':
          return el('br');
        case 'strong':
          return el('strong', '', s.text);
        case 'em':
          return el('em', '', s.text);
        case 'code':
          return el('code', 'md-code', s.text);
        case 'link': {
          const href = s.href ? githubUrl(s.href) : null;
          return href ? outLink('md-link', s.text, href) : document.createTextNode(s.text);
        }
        default:
          return document.createTextNode(s.text);
      }
    });
  }

  function blockNode(b: ReportBlock): HTMLElement {
    switch (b.kind) {
      case 'heading': {
        const h = el(b.level === 1 ? 'h3' : 'h4', b.level === 1 ? 'report-h1' : 'report-h2');
        h.append(...spanNodes(b.inline));
        return h;
      }
      case 'list': {
        const l = el('ul', 'report-list');
        for (const item of b.items) {
          const li = el('li');
          li.append(...spanNodes(item));
          l.append(li);
        }
        return l;
      }
      case 'table': {
        const wrap = el('div', 'report-table-wrap');
        const tbl = el('table', 'report-table');
        const thead = el('thead');
        const hr = el('tr');
        b.head.forEach((h, i) => {
          const c = el('th', b.numeric[i] ? 'num' : '', h);
          c.scope = 'col';
          hr.append(c);
        });
        thead.append(hr);
        const tbody = el('tbody');
        for (const row of b.rows) {
          const tr = el('tr');
          // Credits in the report's tables are set as the rest of the screen sets money: two decimals.
          row.forEach((cell, i) => tr.append(el('td', b.numeric[i] ? 'num' : /^[\w.-]+\/[\w.-]+$/.test(cell) ? 'repo' : '', b.numeric[i] && /^[\d,]+(?:\.\d+)?$/.test(cell) ? figure(Number(cell.replace(/,/g, ''))) : cell)));
          tbody.append(tr);
        }
        tbl.append(thead, tbody);
        wrap.append(tbl);
        return wrap;
      }
      default: {
        const p = el('p', 'report-p');
        p.append(...spanNodes(b.inline));
        return p;
      }
    }
  }

  function reportNodes(v: TreasuryView): Node[] {
    const shown = day ?? latestReportDay(v.reports);
    if (!shown) return [el('p', 'entries-note', 'The first report is written ten minutes after the first full day ends.')];
    if (!report || report.day !== shown) return [el('p', 'entries-note', 'Reading the report.')];
    const out: HTMLElement[] = [];
    let cur: HTMLElement | null = null;
    for (const b of reportBlocks(report.markdown)) {
      if (b.kind === 'heading' && b.level === 2) {
        cur = el('section', 'report-sec');
        cur.dataset.sec = b.inline.map((s) => s.text).join('').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        out.push(cur);
      }
      if (cur) cur.append(blockNode(b));
      else out.push(blockNode(b));
    }
    return out;
  }

  /** The day picker, made again only when the days change, so its focus and its check survive a redraw. */
  function dayPicker(v: TreasuryView): void {
    const list = reportDays(v.reports, DAYS_SHOWN);
    const shown = day ?? latestReportDay(v.reports) ?? '';
    const k = JSON.stringify(list);
    if (k !== daysKey) {
      daysKey = k;
      daysRevealed = '';
      days = list.length
        ? osRadios<string>('The day’s report', list.map((d) => ({ value: d, text: dayLabel(d).short, sum: dayLabel(d).date })), shown, (d) => {
            day = d;
            render();
            void readReport(d);
          }, 'report-days')
        : null;
      if (days) stripRadios(days.root);
      daysHost.replaceChildren(...(days ? [days.root] : [el('span', 'treasury-sec-aside', 'none yet')]));
    } else days?.set(shown);
    if (days && shown !== daysRevealed) {
      daysRevealed = shown;
      const root = days.root;
      // Once laid out: the strip scrolls the picked day into view, never the page.
      requestAnimationFrame(() => revealChecked(root));
    }
  }

  // ---------------------------------------------------------------- the two-week test

  /**
   * The trend as plain SVG: a bar a week for the merges kept, over a line of
   * the credits each merge cost, each on its own scale, one column a week and
   * this week lit at the right. A week with no merge has no point, so the line
   * breaks there. Every figure is set as text.
   */
  function trendNode(tr: ReturnType<typeof scoreTrend>): SVGSVGElement {
    const W = 400;
    const H = 164;
    const PAD = 6;
    const col = (W - 2 * PAD) / tr.weeks.length;
    const BAR_TOP = 16;
    const BAR_BASE = 76;
    const LINE_TOP = 104;
    const LINE_BASE = 138;
    const s = svgEl('svg', { class: 'score-trend', viewBox: `0 0 ${W} ${H}`, focusable: 'false' }) as SVGSVGElement;
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', trendLabel(tr));
    s.append(svgEl('line', { class: 'score-base', x1: String(PAD), x2: String(W - PAD), y1: String(BAR_BASE + 0.5), y2: String(BAR_BASE + 0.5) }));
    s.append(svgEl('line', { class: 'score-base is-faint', x1: String(PAD), x2: String(W - PAD), y1: String(LINE_BASE + 0.5), y2: String(LINE_BASE + 0.5) }));
    const pts: Array<[number, number] | null> = [];
    tr.weeks.forEach((w, i) => {
      const cx = PAD + col * i + col / 2;
      const h = (w.merged / tr.maxMerged) * (BAR_BASE - BAR_TOP);
      const bw = Math.min(30, col * 0.46);
      const bar = svgEl('rect', { class: `score-bar${w.current ? ' is-now' : ''}`, x: (cx - bw / 2).toFixed(1), y: (BAR_BASE - h).toFixed(1), width: bw.toFixed(1), height: Math.max(0, h).toFixed(1) });
      bar.dataset.week = w.week;
      s.append(bar);
      if (w.merged > 0 || w.current) s.append(svgText(`score-n${w.current ? ' is-now' : ''}${w.merged === 0 ? ' is-zero' : ''}`, cx, BAR_BASE - h - 4, String(w.merged)));
      s.append(svgText(`score-week${w.current ? ' is-now' : ''}`, cx, H - 4, w.current ? 'this week' : w.label));
      if (w.perMerge === null) {
        pts.push(null);
        return;
      }
      const y = LINE_BASE - (w.perMerge / tr.maxPerMerge) * (LINE_BASE - LINE_TOP);
      pts.push([cx, y]);
    });
    // The line, broken where a week had no merge to cost.
    let d = '';
    let pen = false;
    for (const p of pts) {
      if (!p) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)} `;
      pen = true;
    }
    if (d) s.append(svgEl('path', { class: 'score-line', d: d.trim() }));
    pts.forEach((p, i) => {
      if (!p) return;
      const w = tr.weeks[i];
      s.append(svgEl('circle', { class: `score-dot${w.current ? ' is-now' : ''}`, cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: w.current ? '3.5' : '2.5' }));
      s.append(svgText(`score-cost${w.current ? ' is-now' : ''}`, p[0], p[1] - 7, w.perMerge! >= 100 ? String(Math.round(w.perMerge!)) : w.perMerge!.toFixed(1)));
    });
    return s;
  }

  function scoreNodes(now: number): Node[] {
    if (!score) return [el('p', 'entries-note', scoreFailed ? SCORE_UNREAD : SCORE_READING)];
    const week = scoreThisWeek(score.weeks, now);
    const out: Node[] = [];
    const reads = readoutRow(scoreReadouts(week));
    if (reads) {
      reads.classList.add('score-reads');
      const keys = scoreReadouts(week);
      [...reads.children].forEach((c, i) => ((c as HTMLElement).dataset.score = keys[i].key));
      out.push(reads);
    }
    const grid = el('div', 'score-grid');
    const trend = el('figure', 'score-trend-box');
    const key = el('figcaption', 'score-key');
    key.append(el('span', 'score-key-bar', 'merged and kept'), el('span', 'score-key-line', 'credits per merge'));
    trend.append(trendNode(scoreTrend(score.weeks, now)), key);
    const fails = el('div', 'score-fails-box');
    fails.append(el('h3', 'score-sub', 'Why runs failed this week'));
    const ranked = week?.failures ?? [];
    if (!ranked.length) fails.append(el('p', 'entries-note', NO_FAILURES));
    else {
      const top = Math.max(...ranked.map((r) => r.n));
      const list = el('ol', 'score-fails');
      for (const r of ranked) {
        const li = el('li', 'score-fail');
        li.dataset.reason = r.reason;
        const gauge = el('span', 'score-fail-gauge');
        gauge.setAttribute('aria-hidden', 'true');
        const fill = el('span', 'score-fail-fill');
        fill.style.width = `${Math.round((r.n / top) * 100)}%`;
        gauge.append(fill);
        li.append(el('span', 'score-fail-n os-figs', String(r.n)), el('span', 'score-fail-what', reasonWords(r.reason)), gauge);
        list.append(li);
      }
      fails.append(list);
    }
    grid.append(trend, fails);
    out.push(grid);
    return out;
  }

  // ---------------------------------------------------------------- pricing and pay (Stage 8)

  function econNodes(): Node[] {
    if (!econ) return [el('p', 'entries-note', econFailed ? ECONOMY_UNREAD : ECONOMY_READING)];
    const v = econ;
    const out: Node[] = [];
    const reads = readoutRow(economyReadouts(v, econAward, econPay));
    if (reads) {
      reads.classList.add('econ-reads');
      out.push(reads);
    }
    // Each firm's balance at the end under the pair, against what happened.
    const bars = firmBars(v, econAward, econPay);
    if (bars.length) {
      const top = Math.max(1, ...bars.flatMap((b) => [Math.abs(b.end), Math.abs(b.real), Math.abs(b.low)]));
      const list = el('ol', 'econ-firms');
      for (const b of bars) {
        const li = el('li', 'econ-firm');
        li.dataset.tone = b.end < 0 ? 'fail' : b.hours > 0 ? 'warn' : 'ok';
        const gauge = el('span', 'econ-gauge');
        gauge.setAttribute('aria-hidden', 'true');
        const fill = el('span', 'econ-fill');
        fill.style.width = `${Math.round((Math.max(0, b.end) / top) * 100)}%`;
        const mark = el('span', 'econ-mark');
        mark.style.left = `${Math.round((Math.max(0, b.real) / top) * 100)}%`;
        gauge.append(fill, mark);
        li.append(el('span', 'econ-firm-name', b.name), el('span', 'econ-firm-n os-figs', figure(b.end)), gauge, el('span', 'econ-firm-words', b.words));
        list.append(li);
      }
      out.push(list);
    }
    // Every pair, a block per award rule with a cell per pay rule (paid for work over the value the city kept), the
    // cells wrapping to the width so nothing scrolls sideways; the chosen pair lit.
    const gridBox = el('div', 'econ-grid');
    const key = el('p', 'econ-grid-key');
    key.append(el('span', 'econ-spend', 'paid'), document.createTextNode(' for work, '), el('span', 'econ-kept', 'kept'), document.createTextNode(' by the city'));
    gridBox.append(key);
    const list = el('ol', 'econ-rows');
    for (const row of economyGrid(v)) {
      const li = el('li', 'econ-row');
      const name = el('span', 'econ-row-name', row.label);
      const cells = el('div', 'econ-cells');
      for (const c of row.cells) {
        const b = el('button', 'econ-cell os-focus');
        (b as HTMLButtonElement).type = 'button';
        b.title = c.title;
        b.dataset.focus = `econ:${row.award}/${c.pay}`;
        b.setAttribute('aria-label', c.title);
        const on = row.award === econAward && c.pay === econPay;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', String(on));
        b.append(el('span', 'econ-cell-pay', c.label), el('span', 'econ-spend os-figs', c.spend), el('span', 'econ-kept os-figs', c.kept));
        b.addEventListener('click', () => {
          econAward = row.award;
          econPay = c.pay;
          render();
        });
        cells.append(b);
      }
      li.append(name, cells);
      list.append(li);
    }
    gridBox.append(list);
    out.push(gridBox);
    const est = estimatorLine(v);
    if (est) out.push(el('p', 'econ-est', est));
    if (v.proposals) {
      const box = el('div', 'econ-proposals');
      box.append(el('h3', 'score-sub', 'Tier values, suggested'));
      for (const p of v.proposals) {
        const line = el('div', 'econ-tier');
        line.title = p.why;
        line.append(el('span', 'econ-tier-name', p.tier));
        const r = readoutRow(proposalReadouts(p));
        if (r) line.append(r);
        box.append(line);
      }
      out.push(box);
    }
    return out;
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!screen.shown || !t) return;
    const v = t;
    const now = Date.now();
    const minute = Math.floor(now / 60_000);
    const names = namesOf(firms);

    // The head.
    const figures = treasuryFigures(v, now);
    draw(figs, JSON.stringify(figures), () => figures.map((x) => headFigure(x.value, x.label, x.tone)));
    draw(slimFigs, JSON.stringify([figures, !!v.paused]), () => [
      ...figures.slice(0, 3).map((x) => {
        const s = el('span', `treasury-slim-fig${x.tone ? ` tone-${x.tone}` : ''}`);
        s.append(el('b', '', x.value), document.createTextNode(` ${x.label}`));
        return s;
      }),
      v.paused ? el('span', 'treasury-slim-fig tone-fail', v.paused.reason === 'stopped' ? 'Stopped' : 'Paused') : null,
    ]);
    windows.title = calibrationLine(v.calibration);
    draw(windows, JSON.stringify([v.fiveHour, v.sevenDay, v.hardStopPct, v.todayCapPct, minute]), () => [windowNode(v, 'five', now), windowNode(v, 'seven', now)]);
    draw(pauseHost, JSON.stringify([v.paused, v.reading, v.resumedUntil, resuming, resumeError, Math.floor(minute / 10)]), () => [pauseNode(v, now)]);
    head.classList.toggle('is-paused', !!v.paused);

    // The beam, and its targets.
    const p = period === 'today' ? v.spend.today : v.spend.week;
    const payers = beamPayers(p, names);
    const beam = spendBeam(p, names);
    const best = Math.max(0, ...firms.filter((f) => f.status === 'active').map((f) => f.balance).filter(Number.isFinite));
    const numbers = new Map<string, number>();
    for (const x of payers) {
      if (!x.at) continue;
      if (x.at.startsWith('firm:') && !towerStands(quarters, x.at.slice(5))) continue;
      if (x.at.startsWith('campus:') && !opts.city) continue;
      numbers.set(x.key, numbers.size + 1);
    }
    draw(beamHost, JSON.stringify([beam, period, [...numbers], p.total]), () => [beamNode(beam, p, numbers)]);
    if (litKey) {
      const k = litKey;
      litKey = null;
      light(k);
    }

    // The rows, in the beam's order; a row kept in place keeps its focus.
    payers.forEach((x, i) => {
      const li = rowFor(x.key);
      fill(li, x, numbers.get(x.key) ?? null, v, best, now);
      if (roster.children[i] !== li) {
        const focused = li.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
        roster.insertBefore(li, roster.children[i] ?? null);
        focused?.focus({ preventScroll: true });
      }
    });
    for (const [key, li] of rows) {
      if (payers.some((x) => x.key === key)) continue;
      rows.delete(key);
      li.remove();
    }

    // Now: one readout row.
    const now1 = nowReadouts(v);
    draw(nowHost, JSON.stringify(now1), () => {
      const row = readoutRow(now1);
      if (row) [...row.children].forEach((c, i) => ((c as HTMLElement).dataset.now = now1[i].key));
      return [el('span', 'treasury-now-name', 'Now'), row];
    });

    // The two-week test.
    const thisWeek = scoreWeek(now);
    scoreWhen.textContent = `week of ${weekLabel(thisWeek)}`;
    draw(scoreBody, JSON.stringify([score?.weeks ?? null, scoreFailed, thisWeek]), () => scoreNodes(now));

    // Pricing and pay: the rules in force, then the replay.
    const live = econ ? activeLine(econ) : null;
    econLive.textContent = live ?? (econ ? ECONOMY_NOTE : econFailed ? ECONOMY_UNREAD : ECONOMY_READING);
    econLive.classList.toggle('is-quiet', !live);
    econToggle.setAttribute('aria-expanded', String(econOpen));
    const toggleLabel = econToggle.querySelector('.os-key-label');
    if (toggleLabel) toggleLabel.textContent = econOpen ? ECONOMY_HIDE : ECONOMY_SHOW;
    econMore.hidden = !econOpen;
    awardPick.set(econAward, econ?.active?.award ?? null);
    payPick.set(econPay, econ?.active?.pay ?? null);
    if (econOpen) draw(econBody, JSON.stringify([econ?.at ?? null, econ?.end ?? null, econFailed, econAward, econPay, !!econ?.proposals]), () => econNodes());

    // The report.
    dayPicker(v);
    draw(reportBody, JSON.stringify([v.reports, day, report?.day, report?.markdown.length]), () => reportNodes(v));

    // The pins: each firm payer whose tower stands, the school's rows on the campus clock.
    const today = v.spend.today;
    const targets: PinTarget[] = payers
      .filter((x) => numbers.has(x.key))
      .map((x) => {
        const f = x.key.startsWith('firm:') ? firms.find((y) => `firm:${y.id}` === x.key) : undefined;
        const bal = f?.balance ?? v.balances[x.key.slice(5)];
        return {
          id: x.key,
          n: numbers.get(x.key)!,
          at: x.at!,
          name: x.label,
          figure: treasuryPinFigure(payerRow(today, x.key).credits),
          tone: f || typeof bal === 'number' ? balanceModel(bal ?? 0, { bankrupt: f ? f.status !== 'active' : false }).tone : 'ok',
        };
      });
    screen.setTargets(targets);
  }

  return {
    show() {
      if (!screen.shown) {
        screen.show();
        unlisten = opts.listen(onEvent);
        // Readings arrive with his Claude Code replies and age by the minute; read again every half minute.
        timer = setInterval(read, 30_000);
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
      open.clear();
      entryCache.clear();
      day = null;
      daysRevealed = '';
      report = null;
      reportStale = true;
      t = null;
      score = null;
      scoreFailed = false;
      econ = null;
      econFailed = false;
    },
  };
}
