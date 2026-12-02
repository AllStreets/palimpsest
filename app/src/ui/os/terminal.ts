/**
 * Terminal mode: deep reading over the city. While it is open, <html> carries
 * data-os-mode="terminal", the city host is blurred and dimmed behind it (the
 * one filter the os layer sets, terminal.css), and a full-height panel in the
 * mono face stands over it, amber on the ground.
 *
 * The title types in (typeIn, plain text only); the body is set at once. The
 * body is the caller's own nodes (the summary renderer's, or text nodes): the
 * terminal appends them as they are and never parses a string.
 *
 * Escape and the Close key call onClose; the caller closes the terminal from
 * there. Closing hands focus back to whatever had it when the terminal opened.
 * No CSS import, so this runs in node.
 */
import { osKey } from './control.js';
import { stillMotion, typeIn } from './motion.js';
import { MOTION } from './tokens.js';

export interface Terminal {
  el: HTMLElement;
  open(title: string, body: Node[]): void;
  close(): void;
  isOpen(): boolean;
}

/** What terminal mode asks of the city while it is open: to hold still behind it (Task 12). */
export interface TerminalCity {
  hold(on: boolean): void;
}

/**
 * Why the city holds still behind the terminal: any filter on the city host costs the compositor a full-window
 * pass at device resolution each time the city draws (14% on high and 43% on medium over the Brief open, measured
 * uncapped, Task 12), blur or not. Held, the city draws nothing new and the filtered layer stands still. Blurred
 * and dimmed to 0.3 far behind, a still city loses nothing, and the Mac saves the power.
 */

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

let made = 0;

/**
 * Builds the terminal, hidden, in `parent`. `onClose` is called by Escape and
 * by Close. Given `city`, the city holds still while the terminal is open
 * (from when the blur has eased in) and draws again the moment it closes.
 */
export function createTerminal(parent: HTMLElement, onClose: () => void, city?: TerminalCity): Terminal {
  const id = `os-terminal-${++made}`;
  const root = el('section', 'os-terminal');
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', `${id}-title`);

  const head = el('header', 'os-terminal-head');
  // The title holds its place unseen while it types; the typed text is hidden from readers, who get it whole.
  const title = el('h2', 'os-terminal-title os-type-hold');
  title.id = `${id}-title`;
  const ghost = el('span', 'os-type-ghost');
  ghost.setAttribute('aria-hidden', 'true');
  const typed = el('span', 'os-terminal-typed');
  typed.setAttribute('aria-hidden', 'true');
  const spoken = el('span', 'os-sr');
  title.append(ghost, typed, spoken);
  const close = osKey('Close', 'look', () => onClose(), { className: 'os-terminal-close' });
  head.append(title, close);

  // The log itself: focusable, so the keys scroll it.
  const body = el('div', 'os-terminal-body');
  body.tabIndex = 0;
  body.setAttribute('role', 'document');
  body.setAttribute('aria-label', 'Log');
  root.append(head, body);
  parent.append(root);

  let open = false;
  let opener: HTMLElement | null = null;
  let cancelType: () => void = () => {};
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  // The scrolling stop that holds the key last focused in the body (the log pane round a tool call's fold).
  let lastHome: HTMLElement | null = null;
  const onFocusIn = (e: FocusEvent): void => {
    const t = e.target as HTMLElement | null;
    if (!t || !body.contains(t) || t === body) return;
    lastHome = t.parentElement?.closest<HTMLElement>('[tabindex="0"]') ?? null;
    if (lastHome && !body.contains(lastHome)) lastHome = null;
  };
  if (typeof root.addEventListener === 'function') root.addEventListener('focusin', onFocusIn);

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    // Focus stays in the dialog: Tab goes round its stops, the log, the keys the caller set in it (a run log's Hold,
    // a tool call's fold, a file's fold) and Close.
    if (e.key === 'Tab') {
      const found = typeof body.querySelectorAll === 'function' ? [...body.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex="0"]')] : [];
      const inside = found.filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0);
      const stops: HTMLElement[] = [body, ...inside, close];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      // Focus was lost from the dialog (a fold whose chunk of the log was emptied): it goes back to the stop that
      // held that key, the log pane he was reading, rather than round to the top.
      const home = at < 0 && !root.contains(document.activeElement) && lastHome?.isConnected ? stops.indexOf(lastHome) : -1;
      const next = home >= 0 ? home : at < 0 ? 0 : (at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length;
      stops[next].focus({ preventScroll: true });
    }
  };

  return {
    el: root,
    open(text, nodes) {
      cancelType();
      if (!open) {
        const active = document.activeElement as HTMLElement | null;
        opener = active && active !== document.body && !root.contains(active) ? active : null;
        document.addEventListener('keydown', onKey, true);
      }
      open = true;
      ghost.textContent = text;
      spoken.textContent = text;
      body.replaceChildren(...nodes);
      body.scrollTop = 0;
      root.hidden = false;
      document.documentElement.setAttribute('data-os-mode', 'terminal');
      // Once the blur has eased in, so the city stops on a blurred frame; at once when still.
      clearTimeout(holdTimer);
      if (city && stillMotion()) city.hold(true);
      else if (city) holdTimer = setTimeout(() => open && city.hold(true), MOTION.slow);
      cancelType = typeIn(typed, text);
      body.focus({ preventScroll: true });
    },
    close() {
      if (!open) return;
      open = false;
      cancelType();
      cancelType = () => {};
      document.removeEventListener('keydown', onKey, true);
      root.hidden = true;
      document.documentElement.removeAttribute('data-os-mode');
      clearTimeout(holdTimer);
      city?.hold(false);
      const back = opener;
      opener = null;
      lastHome = null;
      if (back?.isConnected) back.focus({ preventScroll: true });
    },
    isOpen: () => open,
  };
}
