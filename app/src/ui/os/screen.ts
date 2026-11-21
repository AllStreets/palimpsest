/**
 * The screens' shell (Stage 4): one sheet, dressed as the screens' panel,
 * with one set of pins over the city and one wiring for the lock. Every
 * screen mounts on it (the Brief first, then Jobs, Repos and Firms), so they
 * share the panel, the brackets, the rail, the three panes, the stream, the
 * head's fold and the pins. What a screen holds goes into `head` and `list`.
 *
 * The rows that pin carry data-target=<PinTarget.id>. The lock follows the
 * row under the pointer, then the row holding focus, then the screen's own
 * fallback (the first target when it names none). The shell tracks rows by
 * that id, not by element, so a row redrawn with the same id keeps the lock
 * through a re-render (Review Focus 2).
 *
 * Untrusted text never reaches markup here: the shell writes only the title,
 * as text, and the pins set their tags as text.
 */
import { createSheet, type Sheet } from '../controls.js';
import { dressPanel, type OsPanel } from './panel.js';
import { createPins, type OsCity, type PinTarget } from './pins.js';

export interface ScreenOptions {
  title: string;
  onDismiss(): void;
  /** The city under the pins: without it, nothing is pinned. */
  city?: OsCity;
  /** Whether every standing district without a target gets a quiet pin (the pins' default, true). */
  quietPins?: boolean;
}

export interface OsScreen {
  sheet: Sheet;
  panel: OsPanel;
  head: HTMLElement;
  list: HTMLElement;
  /** Rows that pin: each row element carries data-target=<PinTarget.id>. Hover, then focus, then `fallback` picks the lock. */
  setTargets(t: PinTarget[], fallback?: string | null): void;
  setStream(words: string[]): void;
  show(): void;
  hide(): void;
  readonly shown: boolean;
}

/** The row element of a target, by its data-target id. */
function rowOf(list: HTMLElement, id: string): HTMLElement | null {
  for (const r of list.querySelectorAll<HTMLElement>('[data-target]')) if (r.dataset.target === id) return r;
  return null;
}

/** The row an event happened in: the nearest element up from it that carries data-target, inside the list. */
function rowAt(list: HTMLElement, node: EventTarget | null): HTMLElement | null {
  const r = node instanceof Element ? node.closest<HTMLElement>('[data-target]') : null;
  return r && list.contains(r) ? r : null;
}

export function mountScreen(parent: HTMLElement, name: string, o: ScreenOptions): OsScreen {
  const sheet = createSheet(parent, name, o.title, o.onDismiss);
  // The screens' panel: the brackets, the rail, three panes and the stream. Its show wraps the sheet's, so the
  // sheet is always shown through sheet.show.
  const panel = dressPanel(sheet);
  const list = panel.list;
  // Scrolled, the head folds to its slim bar, and opens again at the top. Only an attribute changes; the fold is
  // opacity and transform, so the list never lays out again.
  list.addEventListener('scroll', () => {
    const on = list.scrollTop > 4;
    if ((sheet.root.dataset.scrolled === 'true') !== on) sheet.root.dataset.scrolled = String(on);
  }, { passive: true });

  // The pins over the city. The screen stands for the app's life, so the pins' scroll listener and observer on
  // the list stay with it; both only mark a flag while the pins are hidden.
  const pins = createPins(parent, sheet.root, list, o.city, { quiet: o.quietPins ?? true });
  /** What the pins were last given, so an unchanged list sets nothing. */
  let pinKey = '';
  let targets: PinTarget[] = [];
  let fallbackId: string | null | undefined;
  /** The row under the pointer and the row holding focus, by id: the lock follows hover, then focus, then the fallback. */
  let hoverId: string | null = null;
  let focusId: string | null = null;
  let activeWas: { id: string | null; row: HTMLElement | null } = { id: null, row: null };

  const has = (id: string | null | undefined): id is string => !!id && targets.some((t) => t.id === id);

  function activeId(): string | null {
    if (has(hoverId)) return hoverId;
    if (has(focusId)) return focusId;
    if (fallbackId === undefined) return targets[0]?.id ?? null;
    return has(fallbackId) ? fallbackId : null;
  }

  /** Puts the lock on the active row and marks it; nothing is written when neither moved. */
  function aim(): void {
    const id = activeId();
    const r = id ? rowOf(list, id) : null;
    if (id === activeWas.id && r === activeWas.row) return;
    activeWas.row?.classList.remove('is-active');
    r?.classList.add('is-active');
    activeWas = { id, row: r };
    pins.setActive(id, r);
  }

  // The lock follows the row under the pointer, then the one holding focus. One listener of each on the list
  // serves every row, the rows drawn later and the rows redrawn.
  list.addEventListener('pointerover', (e) => {
    const r = rowAt(list, e.target);
    if (r) hoverId = r.dataset.target ?? null;
    aim();
  });
  list.addEventListener('pointerout', (e) => {
    const r = rowAt(list, e.target);
    if (r && hoverId === r.dataset.target && !r.contains(e.relatedTarget as Node | null)) hoverId = null;
    aim();
  });
  list.addEventListener('focusin', (e) => {
    const r = rowAt(list, e.target);
    if (r) focusId = r.dataset.target ?? null;
    aim();
  });
  list.addEventListener('focusout', (e) => {
    const r = rowAt(list, e.target);
    if (r && focusId === r.dataset.target && !r.contains(e.relatedTarget as Node | null)) focusId = null;
    aim();
  });

  return {
    sheet,
    panel,
    head: panel.head,
    list,
    setTargets(t, fallback) {
      fallbackId = fallback;
      const key = JSON.stringify(t);
      if (key !== pinKey) {
        pinKey = key;
        targets = t;
        pins.setTargets(t);
      }
      aim();
    },
    setStream: (words) => panel.setStream(words),
    show() {
      if (sheet.shown) return;
      sheet.show();
      pins.show();
    },
    hide() {
      sheet.hide();
      pins.hide();
      delete sheet.root.dataset.scrolled;
      pins.setActive(null, null);
      activeWas.row?.classList.remove('is-active');
      hoverId = null;
      focusId = null;
      activeWas = { id: null, row: null };
    },
    get shown() {
      return sheet.shown;
    },
  };
}

/**
 * At most `max` targets, nearest the visible window first, then in list order (Review Focus 4). A row's distance
 * is how far its top lies outside the window (none inside it); a row with a null top cannot be placed and is taken
 * last. What is taken is given back in list order, the placed rows before the unplaced.
 */
export function targetsInView<T extends { id: string }>(ts: T[], rowTop: (id: string) => number | null, view: { top: number; bottom: number }, max = 20): T[] {
  const ranked = ts.map((t, i) => {
    const top = rowTop(t.id);
    const d = top === null ? Infinity : top < view.top ? view.top - top : top > view.bottom ? top - view.bottom : 0;
    return { t, i, d };
  });
  const taken = [...ranked].sort((a, b) => a.d - b.d || a.i - b.i).slice(0, Math.max(0, max));
  return taken.sort((a, b) => Number(a.d === Infinity) - Number(b.d === Infinity) || a.i - b.i).map((x) => x.t);
}
