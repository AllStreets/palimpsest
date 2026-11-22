/**
 * The command palette (Phase 5), in the screens' language (stage 4 Task 10):
 * Cmd+K or Ctrl+K opens one compact panel at the top centre, over the city
 * or any screen, with one ranked list across everything the app knows
 * (palette-sources.ts), graded by palette-rank.ts. Enter or a click goes
 * there; Escape or a click outside closes it; focus is held inside while it
 * is open and goes back where it was after. The running head mounts it
 * (runhead.ts) and main.ts hands it the city once the city stands.
 *
 * Its signature: the highlighted row's subject locks in the city, through
 * the palette's own pins (one target, no quiet pins, os/pins.ts `over`),
 * with a leader from the row. A page or a net has no subject, so no lock.
 * While it is open the pins of the screen under it step back (suspendPins)
 * and return as it closes. Every word reaches the page as text.
 */
import { api } from '../api';
import { navigate } from '../router';
import { el } from './controls';
import { handoffs } from './handoffs';
import { rank, rememberPick, tallyLine, type PaletteEntry, type RecentPick } from './palette-rank';
import { paletteSources, type PaletteSource } from './palette-sources';
import { createPins, suspendPins, type OsCity, type OsPins, type PinTarget } from './os/pins';
import { parseSubject, subjectKey } from './os/subject';
import './palette.css';

export interface Palette {
  el: HTMLElement;
  open(): void;
  close(): void;
  /** The city under the palette, once it stands: from then the highlighted row's subject locks in it. */
  setCity(city: OsCity): void;
  readonly shown: boolean;
}

/** Where the recent picks are kept between windows. */
export const RECENT_KEY = 'palimpsest.palette.recent';
/** Rows shown at once: the recent picks and the first of each kind on an empty query, the best matches on one. */
const ROWS_EMPTY = 12;
const ROWS_QUERY = 12;

/** The shortcut as the running head prints it for this Mac, or for another machine. */
export function shortcutLabel(platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl K';
}

/** Whether a key event is the palette's shortcut: Cmd+K or Ctrl+K, without Alt. */
export function isPaletteKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  return (e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.altKey;
}

function readRecent(): RecentPick[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((r): r is RecentPick => typeof r?.key === 'string' && typeof r?.at === 'number') : [];
  } catch {
    return [];
  }
}

function writeRecent(list: RecentPick[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* a window without storage forgets its picks; nothing else changes */
  }
}

export function createPalette(parent: HTMLElement, opts: { sources?: PaletteSource[] } = {}): Palette {
  const sources =
    opts.sources ??
    paletteSources(api, {
      navigate: (route, id = null) => navigate(route, id),
      flyToTower: (repo) => handoffs.flyToTower?.(repo) ?? false,
      flyToQuarter: (firmId) => handoffs.flyToQuarter?.(firmId) ?? false,
    });
  const kinds = sources.map((s) => s.kind);
  const labels = new Map(sources.map((s) => [s.kind, s.label]));
  const marks = new Map(sources.map((s) => [s.kind, s.mark]));

  const scrim = el('div', 'palette-scrim');
  scrim.hidden = true;
  const root = el('div', 'palette');
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Find anything in the city');
  // The back pane, one step deeper, and the panel's marks: four brackets and the range rail, as every screen has
  // them (os/panel.css). The command line is the near plate, proud of the panel at its left, as a screen's head.
  const back = el('div', 'os-back');
  back.setAttribute('aria-hidden', 'true');
  const frame = el('div', 'os-marks');
  frame.setAttribute('aria-hidden', 'true');
  for (const c of ['tl', 'tr', 'bl', 'br']) frame.append(el('span', `os-corner ${c}`));
  frame.append(el('span', 'os-rail'));
  // The command line: its label hidden, a prompt, the field in the mono with a block caret drawn over it.
  const find = el('div', 'palette-find');
  const label = el('label', 'palette-vh', 'Find');
  label.htmlFor = 'palette-input';
  const prompt = el('span', 'palette-prompt', '>');
  prompt.setAttribute('aria-hidden', 'true');
  const line = el('span', 'palette-line');
  const input = el('input', 'palette-input');
  input.id = 'palette-input';
  input.type = 'text';
  input.placeholder = 'a district, firm, agent, job or page';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'palette-list');
  const caret = el('span', 'palette-caret');
  caret.setAttribute('aria-hidden', 'true');
  line.append(input, caret);
  const esc = el('span', 'palette-esc', 'Esc');
  esc.setAttribute('aria-hidden', 'true');
  find.append(label, prompt, line, esc);
  const list = el('ul', 'palette-list');
  list.id = 'palette-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Results');
  const foot = el('p', 'palette-foot');
  foot.setAttribute('aria-live', 'polite');
  root.append(back, frame, find, list, foot);
  parent.append(scrim, root);

  /** The block caret: the mono's every letter one `ch` wide, so it stands at the selection's start, less the scroll. */
  function placeCaret(): void {
    const at = input.selectionStart ?? input.value.length;
    const ranged = (input.selectionEnd ?? at) !== at;
    // Off only while a range is selected: the field holds focus the whole time the palette is open (round 2 found
    // a check on the active element left it off in every still).
    caret.classList.toggle('off', ranged);
    caret.style.transform = `translateX(calc(${at}ch - ${input.scrollLeft}px))`;
    // Typing holds it lit; it blinks again once he pauses.
    caret.classList.remove('blink');
    if (caretTimer) clearTimeout(caretTimer);
    caretTimer = setTimeout(() => caret.classList.add('blink'), 500);
  }
  let caretTimer: ReturnType<typeof setTimeout> | null = null;

  // The lock: the palette's own pins, given the city once it stands (setCity).
  let city: OsCity | null = null;
  let pins: OsPins | null = null;
  /** What the pins were last given, so an unchanged highlight sets nothing. */
  let lockKey = '';

  /** The right edge of a screen open under the palette (its os panel), or 0 over the city alone: the lock keeps right of it. */
  const screenEdge = (): number => {
    let edge = 0;
    for (const sheet of document.querySelectorAll<HTMLElement>('.sheet.os-panel')) {
      if (sheet.checkVisibility()) edge = Math.max(edge, sheet.offsetLeft + sheet.offsetWidth);
    }
    return edge;
  };

  /** A subject the city can place: a job's floor that does not stand falls back to its district (Task 6's rule). */
  function placed(at: string | undefined): string | null {
    if (!at) return null;
    const s = parseSubject(at);
    if (!s) return null;
    if (s.kind === 'floor' && !city?.frameOf(at)) return subjectKey({ kind: 'repo', repo: s.repo });
    return at;
  }

  /** Locks the highlighted row's subject, or takes the lock down when it has none. */
  function aimLock(): void {
    if (!pins) return;
    const e = open ? shown[selected] : undefined;
    const at = placed(e?.at);
    const row = e && at ? list.children[selected] as HTMLElement | undefined : undefined;
    // The tag is narrow: its figure is the state's first clause ('115 floors', '237.08 credits', a job's repo).
    const t: PinTarget | null = e && at && row ? { id: e.key, n: selected + 1, at, name: e.name, figure: e.state.split(', ')[0], tone: 'quiet', mark: marks.get(e.kind) ?? e.kind.slice(0, 2).toUpperCase() } : null;
    const key = t ? JSON.stringify(t) : '';
    if (key !== lockKey) {
      lockKey = key;
      pins.setTargets(t ? [t] : []);
    }
    pins.setActive(t ? t.id : null, t ? row! : null);
  }

  /** Each source's last read, by kind, in the sources' order when flattened. */
  const byKind = new Map<string, PaletteEntry[]>();
  const entries = (): PaletteEntry[] => sources.flatMap((s) => byKind.get(s.kind) ?? []);
  let recent = readRecent();
  let shown: PaletteEntry[] = [];
  let selected = 0;
  let open = false;
  let before: Element | null = null;
  let unlisten: (() => void) | null = null;
  /** The sources an event made stale, re-read together a moment later. */
  const stale = new Set<PaletteSource>();
  let staleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Which open this read belongs to: a read that lands after a close, or after the next open, changes nothing. */
  let generation = 0;

  const tally = (): string => tallyLine(sources.flatMap((s) => s.tally ?? []));

  function render(): void {
    const q = input.value;
    const ranked = rank(q, entries(), recent, kinds);
    const keep = shown[selected]?.key;
    shown = ranked.slice(0, q.trim() ? ROWS_QUERY : ROWS_EMPTY);
    const kept = shown.findIndex((e) => e.key === keep);
    selected = q.trim() && kept < 0 ? 0 : Math.max(0, Math.min(kept < 0 ? selected : kept, shown.length - 1));
    list.replaceChildren(
      ...shown.map((e, i) => {
        const li = el('li', 'palette-row');
        li.id = `palette-opt-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === selected));
        li.dataset.key = e.key;
        li.dataset.kind = e.kind;
        if (e.at) li.dataset.at = e.at;
        // A run of one kind names it once, on its first row: twelve pages are not twelve "SC" (round 1).
        if (i > 0 && shown[i - 1].kind === e.kind) li.classList.add('cont');
        // The designator for the eye, the kind's word for a screen reader; the name, then its state as a quiet readout.
        const des = el('span', 'palette-des', marks.get(e.kind) ?? e.kind.slice(0, 2).toUpperCase());
        des.setAttribute('aria-hidden', 'true');
        li.append(des, el('span', 'palette-kind palette-vh', labels.get(e.kind) ?? e.kind), el('span', 'palette-name', e.name), el('span', 'palette-state', e.state));
        li.addEventListener('mousemove', () => {
          if (selected !== i) select(i);
        });
        li.addEventListener('click', () => pick(e));
        return li;
      }),
    );
    if (shown.length) input.setAttribute('aria-activedescendant', `palette-opt-${selected}`);
    else input.removeAttribute('aria-activedescendant');
    if (!q.trim()) foot.textContent = byKind.size ? tally() : '';
    else if (!ranked.length) foot.textContent = `Nothing in the city answers to “${q.trim()}”.`;
    else foot.textContent = ranked.length > shown.length ? `${shown.length} of ${ranked.length} shown. Keep typing to narrow it.` : '';
    aimLock();
  }

  function select(i: number): void {
    if (!shown.length) return;
    selected = (i + shown.length) % shown.length;
    list.querySelectorAll<HTMLElement>('.palette-row').forEach((row, k) => row.setAttribute('aria-selected', String(k === selected)));
    input.setAttribute('aria-activedescendant', `palette-opt-${selected}`);
    list.children[selected]?.scrollIntoView({ block: 'nearest' });
    aimLock();
  }

  async function read(which: PaletteSource[]): Promise<void> {
    const gen = generation;
    const lists = await Promise.all(which.map((s) => s.read().catch(() => null)));
    if (gen !== generation || !open) return;
    which.forEach((s, i) => {
      if (lists[i]) byKind.set(s.kind, lists[i]!);
    });
    render();
  }

  function pick(e: PaletteEntry): void {
    recent = rememberPick(recent, e.key, Date.now());
    writeRecent(recent);
    close();
    e.go();
  }

  function show(): void {
    if (open) return;
    open = true;
    generation++;
    before = document.activeElement;
    document.body.dataset.palette = '';
    scrim.hidden = false;
    root.hidden = false;
    input.value = '';
    selected = 0;
    shown = [];
    // The screen's pins under it step back while its own show.
    if (pins) {
      suspendPins(pins);
      pins.show();
    }
    render();
    input.focus({ preventScroll: true });
    placeCaret();
    requestAnimationFrame(() => {
      if (!open) return;
      scrim.classList.add('open');
      root.classList.add('open');
    });
    // Everything read afresh on each open; what the last open read stands meanwhile.
    void read(sources);
    unlisten = handoffs.listen?.((ev) => {
      for (const s of sources) if (s.stale(ev.type)) stale.add(s);
      if (!stale.size || staleTimer) return;
      staleTimer = setTimeout(() => {
        staleTimer = null;
        const which = [...stale];
        stale.clear();
        void read(which);
      }, 200);
    }) ?? null;
  }

  function close(): void {
    if (!open) return;
    open = false;
    generation++;
    unlisten?.();
    unlisten = null;
    if (staleTimer) clearTimeout(staleTimer);
    staleTimer = null;
    stale.clear();
    if (pins) {
      lockKey = '';
      pins.setActive(null, null);
      pins.setTargets([]);
      pins.hide();
      suspendPins(null);
    }
    if (caretTimer) clearTimeout(caretTimer);
    caretTimer = null;
    scrim.classList.remove('open');
    root.classList.remove('open');
    scrim.hidden = true;
    root.hidden = true;
    delete document.body.dataset.palette;
    const back = before instanceof HTMLElement && before.isConnected && before.checkVisibility() ? before : document.querySelector<HTMLElement>('#city canvas');
    back?.focus({ preventScroll: true });
    before = null;
  }

  input.addEventListener('input', () => {
    selected = 0;
    render();
    placeCaret();
  });
  for (const type of ['keyup', 'pointerup', 'select', 'scroll', 'focus']) input.addEventListener(type, placeCaret);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      select(selected + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      select(selected - 1);
    } else if (e.key === 'Home' && !input.value) {
      e.preventDefault();
      select(0);
    } else if (e.key === 'End' && !input.value) {
      e.preventDefault();
      select(shown.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const e1 = shown[selected];
      if (e1) pick(e1);
    } else if (e.key === 'Tab') {
      // The field is the one stop inside: focus stays on it.
      e.preventDefault();
    }
  });
  scrim.addEventListener('click', close);
  // Cmd+K or Ctrl+K from anywhere, a field included; the same again closes it.
  document.addEventListener(
    'keydown',
    (e) => {
      if (!isPaletteKey(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (open) close();
      else show();
    },
    true,
  );
  // Focus that lands outside while it is open (a pointer on the city, say) comes back to the field.
  document.addEventListener('focusin', (e) => {
    if (open && !root.contains(e.target as Node)) input.focus({ preventScroll: true });
  });

  return {
    el: root,
    open: show,
    close,
    setCity(c) {
      if (city) return;
      city = c;
      // After the palette in the page, so it stands over the scrim and under the panel (palette.css).
      pins = createPins(parent, root, list, c, { quiet: false, over: true, paneLeft: screenEdge });
    },
    get shown() {
      return open;
    },
  };
}
