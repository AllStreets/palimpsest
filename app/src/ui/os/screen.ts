/**
 * The screens' shell (Stage 4): one sheet, dressed as the screens' panel,
 * with one set of pins over the city and one wiring for the lock. Every
 * screen mounts on it (the Brief first, then Jobs, Repos and Firms), so they
 * share the panel, the brackets, the rail, the three panes, the stream, the
 * head's fold and the pins. What a screen holds goes into `head` and `list`.
 *
 * The rows that pin carry data-target=<PinTarget.id>. The lock follows the
 * row under the pointer, then the row holding focus, then the screen's own
 * fallback (pickActive): the first target when it names none or names one
 * not among the targets, and no lock when it is null. The shell tracks rows by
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
  /**
   * At most this many targets go to the pins, those nearest the list's visible window (targetsInView). With it
   * set, the shell takes them again whenever the list scrolls (once a frame) and whenever the targets change, so a
   * long list pins the rows he is looking at. Without it every target is pinned.
   */
  cap?: number;
}

export interface OsScreen {
  sheet: Sheet;
  panel: OsPanel;
  head: HTMLElement;
  list: HTMLElement;
  /**
   * Rows that pin: each row element carries data-target=<PinTarget.id>. Hover, then focus, then `fallback` picks the
   * lock (pickActive). `fallback` left out, or an id not among the targets, is the first target; an explicit null is
   * no lock. A hovered or focused row no longer among the targets lets go of the lock.
   */
  setTargets(t: PinTarget[], fallback?: string | null): void;
  setStream(words: string[]): void;
  show(): void;
  hide(): void;
  readonly shown: boolean;
}

/**
 * The row element of a target, by its data-target id. An element marked data-alias (Treasury's beam segments,
 * stage 5 Task 5) aims at its target as a row does, but the row itself takes the lock's mark and the leader: the
 * first element of the id that is no alias, else the first alias.
 *
 * A row hidden, or under a hidden element inside the list, is no row (stage 5 Task 14, the shell's rule): a screen
 * that keeps a list in place while it shows a page under it (School's ledger) may carry the same id twice, and the
 * one he can see takes the lock. School's "page:" ids stay as a belt.
 */
export function rowOf(list: HTMLElement, id: string): HTMLElement | null {
  let alias: HTMLElement | null = null;
  for (const r of list.querySelectorAll<HTMLElement>('[data-target]')) {
    if (r.dataset.target !== id || hiddenIn(list, r)) continue;
    if (!r.hasAttribute('data-alias')) return r;
    alias ??= r;
  }
  return alias;
}

/** Whether `r`, or an element between it and `list`, is hidden. */
function hiddenIn(list: HTMLElement, r: HTMLElement): boolean {
  for (let n: HTMLElement | null = r; n && n !== list; n = n.parentElement) if (n.hidden) return true;
  return false;
}

/** The row an event happened in: the nearest element up from it that carries data-target, inside the list. */
function rowAt(list: HTMLElement, node: EventTarget | null): HTMLElement | null {
  const r = node instanceof Element ? node.closest<HTMLElement>('[data-target]') : null;
  return r && list.contains(r) ? r : null;
}

/**
 * Which row holds the lock, kept apart from the DOM so it can be tested (preflight F1): the hovered row, then the
 * focused row, then the fallback, each only while it is among the targets. A fallback left out (undefined) or not
 * among the targets is the first target; an explicit null fallback is no lock (preflight F2: a page's own subject is a
 * target of its own, so null keeps meaning none). No targets, no lock.
 */
export function pickActive(o: { hoverId: string | null; focusId: string | null; fallbackId: string | null | undefined; targets: ReadonlyArray<{ id: string }> }): string | null {
  const has = (id: string | null | undefined): id is string => !!id && o.targets.some((t) => t.id === id);
  if (has(o.hoverId)) return o.hoverId;
  if (has(o.focusId)) return o.focusId;
  if (o.fallbackId === null) return null;
  if (has(o.fallbackId)) return o.fallbackId;
  return o.targets[0]?.id ?? null;
}

export function mountScreen(parent: HTMLElement, name: string, o: ScreenOptions): OsScreen {
  const sheet = createSheet(parent, name, o.title, o.onDismiss);
  // The screens' panel: the brackets, the rail, three panes and the stream. Its show wraps the sheet's, so the
  // sheet is always shown through sheet.show.
  const panel = dressPanel(sheet);
  const list = panel.list;
  /** Where the pointer last stood over the list, for the over and out guard below. */
  let pointerAt = { x: NaN, y: NaN };
  /** Where the pointer stands while it is inside the list, null once it leaves: a scroll re-reads the row under it. */
  let pointerIn: { x: number; y: number } | null = null;
  let rehover = 0;
  // Scrolled, the head folds to its slim bar, and opens again at the top. Only an attribute changes; the fold is
  // opacity and transform, so the list never lays out again.
  list.addEventListener('scroll', () => {
    // A wheel or trackpad scroll moves the rows under a still pointer, and the browser sends no over or out for it
    // until the pointer moves. A scroll is him aiming, so the lock follows the row now under the pointer, read once a
    // frame. A re-render does not scroll the list, so a live redraw still leaves the lock alone (Review Focus 2).
    if (pointerIn && !rehover) rehover = requestAnimationFrame(hoverUnderPointer);
    const on = list.scrollTop > 4;
    if ((sheet.root.dataset.scrolled === 'true') !== on) sheet.root.dataset.scrolled = String(on);
    capper?.scrolled();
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

  /** Gives the pins a changed list only, and re-aims the lock. */
  function pinThese(t: PinTarget[]): void {
    const key = JSON.stringify(t);
    if (key !== pinKey) {
      pinKey = key;
      targets = t;
      pins.setTargets(t);
    }
  }
  // A capped screen pins the rows nearest what the list shows: a row's top within the list's scrolled content,
  // against the list's scroll window; a row not drawn (hidden, or not in the list) cannot be placed.
  const capper =
    o.cap === undefined
      ? null
      : capScheduler<PinTarget>({
          cap: o.cap,
          rowTop: (id) => {
            const r = rowOf(list, id);
            if (!r || !r.getClientRects().length) return null;
            return r.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
          },
          view: () => ({ top: list.scrollTop, bottom: list.scrollTop + list.clientHeight }),
          apply: (t) => {
            pinThese(t);
            aim();
          },
          frame: (fn) => requestAnimationFrame(fn),
        });

  /** Puts the lock on the active row and marks it; nothing is written when neither moved. */
  function aim(): void {
    const id = pickActive({ hoverId, focusId, fallbackId, targets });
    const r = id ? rowOf(list, id) : null;
    if (id === activeWas.id && r === activeWas.row) return;
    activeWas.row?.classList.remove('is-active');
    r?.classList.add('is-active');
    activeWas = { id, row: r };
    pins.setActive(id, r);
  }

  // The lock follows the row under the pointer, then the one holding focus. One listener of each on the list
  // serves every row, the rows drawn later and the rows redrawn.
  // A live screen redraws and its rows move under a pointer that has not (a round awarded, a ladder grown), and the
  // browser then sends over and out events of its own. Only a pointer that moved moves the lock: the lock stays on
  // the row he aimed at until he aims again (Review Focus 2).
  const aimed = (e: PointerEvent): boolean => {
    const moved = e.clientX !== pointerAt.x || e.clientY !== pointerAt.y;
    pointerAt = { x: e.clientX, y: e.clientY };
    return moved || hoverId === null;
  };
  list.addEventListener('pointermove', (e) => {
    pointerAt = { x: e.clientX, y: e.clientY };
    pointerIn = { x: e.clientX, y: e.clientY };
  }, { passive: true });
  list.addEventListener('pointerenter', (e) => {
    pointerIn = { x: e.clientX, y: e.clientY };
  }, { passive: true });
  list.addEventListener('pointerleave', () => {
    pointerIn = null;
    // Out of the list, no row is under the pointer. A row redrawn under a still pointer (a page's sections redraw as
    // its reads arrive) never had the pointer enter it, so it sends no out of its own when the pointer leaves
    // (stage 5 Task 15): the list's leave lets go of the hover here.
    if (hoverId !== null) {
      hoverId = null;
      aim();
    }
  }, { passive: true });
  /** After a scroll: the row under the still pointer takes the hover, or none does when it stands between rows. */
  function hoverUnderPointer(): void {
    rehover = 0;
    if (!pointerIn || !sheet.shown) return;
    const r = rowAt(list, document.elementFromPoint(pointerIn.x, pointerIn.y));
    const id = r?.dataset.target ?? null;
    if (id === hoverId) return;
    hoverId = id;
    aim();
  }
  list.addEventListener('pointerover', (e) => {
    if (!aimed(e)) return;
    const r = rowAt(list, e.target);
    if (r) hoverId = r.dataset.target ?? null;
    aim();
  });
  list.addEventListener('pointerout', (e) => {
    if (e.clientX === pointerAt.x && e.clientY === pointerAt.y && hoverId !== null && list.contains(e.relatedTarget as Node | null)) return;
    // Only leaving a row re-aims: a move between a row's own children, or out of something that is no row, does not.
    const r = rowAt(list, e.target);
    if (!r || r.contains(e.relatedTarget as Node | null)) return;
    if (hoverId === r.dataset.target) hoverId = null;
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
      // A hovered or focused row gone from the list (removed with no pointerout or focusout) lets go of the lock, so
      // it goes to focus or the fallback, and does not come back to the row should it return. The full list is the
      // judge, not the capped one: a row pinned or not is still a row.
      if (hoverId !== null && !t.some((x) => x.id === hoverId)) hoverId = null;
      if (focusId !== null && !t.some((x) => x.id === focusId)) focusId = null;
      if (capper) capper.set(t);
      else pinThese(t);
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
      pointerIn = null;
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

/**
 * The shell's cap on what is pinned (ScreenOptions.cap), kept apart from the DOM so it can be tested: `set` takes a
 * screen's targets and applies the capped list at once; `scrolled` asks for one frame, however many scrolls land in
 * it, and that frame takes the targets nearest the window again.
 */
export function capScheduler<T extends { id: string }>(o: {
  cap: number;
  rowTop(id: string): number | null;
  view(): { top: number; bottom: number };
  apply(t: T[]): void;
  frame(fn: () => void): void;
}): { set(t: T[]): void; scrolled(): void } {
  let all: T[] = [];
  let pending = false;
  const run = (): void => o.apply(targetsInView(all, o.rowTop, o.view(), o.cap));
  return {
    set(t) {
      all = t;
      run();
    },
    scrolled() {
      if (pending) return;
      pending = true;
      o.frame(() => {
        pending = false;
        run();
      });
    },
  };
}
