/**
 * The screens' panel: a sheet standing alone over the city. The panel holds
 * the list over its warm black ground. The head is the near plate, spanning
 * the panel edge to edge and flat on top, casting down onto the list. Four
 * amber brackets mark the panel; it has no other edge, and nothing stands
 * behind it: no back pane, no rail, no stream (Connor's Dec 2 evening asks
 * B and C).
 *
 * Hovering the panel leans the head with the pointer (leanPanes), by
 * transform alone, from one frame at a time. It opens with one scan across
 * the head (motion.ts scanOnce). Under reduced motion the head stays at rest
 * and no scan runs.
 *
 * Styles are in panel.css (through index.css); this module brings none, so
 * it runs in node for its tests.
 */
import type { Sheet } from '../controls.js';
import { scanOnce, stillMotion } from './motion.js';
import { parallaxOffset } from './tokens.js';

export interface OsPanel {
  root: HTMLElement;
  /** The head: the near pane. */
  head: HTMLElement;
  /** The body: the list. */
  list: HTMLElement;
  /** Takes the dress off: the sheet is as createSheet made it. */
  dispose(): void;
}

const px = (o: { x: number; y: number }): string => `translate3d(${o.x.toFixed(2)}px, ${o.y.toFixed(2)}px, 0)`;

/**
 * Leans `near` with the pointer over `host`, and `far` against it when there
 * is one. The host's rect is read on pointerenter only; moves ask for one
 * frame, and that frame writes the transforms. On pointerleave they go back
 * to rest. Under reduced motion nothing leans. Returns the unlean, which
 * leaves them at rest.
 */
export function leanPanes(host: HTMLElement, near: HTMLElement, far: HTMLElement | null = null): () => void {
  let rect: { left: number; top: number; width: number; height: number } | null = null;
  let at: { x: number; y: number } | null = null;
  let frame = 0;

  const write = (): void => {
    frame = 0;
    if (rect && at) {
      near.style.transform = px(parallaxOffset(at, rect, 'near'));
      if (far) far.style.transform = px(parallaxOffset(at, rect, 'far'));
    } else {
      near.style.transform = '';
      if (far) far.style.transform = '';
    }
  };
  const ask = (): void => {
    if (!frame) frame = requestAnimationFrame(write);
  };

  const enter = (): void => {
    if (stillMotion()) return;
    rect = host.getBoundingClientRect();
  };
  const move = (e: PointerEvent): void => {
    if (!rect) return;
    at = { x: e.clientX, y: e.clientY };
    ask();
  };
  const leave = (): void => {
    if (!rect) return;
    rect = null;
    at = null;
    ask();
  };

  host.addEventListener('pointerenter', enter);
  host.addEventListener('pointermove', move, { passive: true });
  host.addEventListener('pointerleave', leave);
  return () => {
    host.removeEventListener('pointerenter', enter);
    host.removeEventListener('pointermove', move);
    host.removeEventListener('pointerleave', leave);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    rect = null;
    at = null;
    write();
  };
}

const mark = (cls: string): HTMLElement => {
  const n = document.createElement('span');
  n.className = cls;
  return n;
};

/**
 * Dresses `sheet` as the screens' panel. The sheet keeps its own head, body,
 * show and hide; the panel adds its four brackets and runs one scan across
 * the head each time the sheet opens.
 */
export function dressPanel(sheet: Sheet): OsPanel {
  const root = sheet.root;
  const head = root.querySelector<HTMLElement>('.sheet-head');
  if (!head) throw new Error('dressPanel: the sheet has no head');
  const list = sheet.body;
  root.classList.add('os-panel');

  const marks = document.createElement('div');
  marks.className = 'os-marks';
  marks.setAttribute('aria-hidden', 'true');
  for (const c of ['tl', 'tr', 'bl', 'br']) marks.append(mark(`os-corner ${c}`));
  root.append(marks);

  // The head's foot, which the folding screens start their list under; the head's height changes with what it holds.
  const foot = (): void => root.style.setProperty('--os-head', `${head.offsetTop + head.offsetHeight}px`);
  const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(foot) : null;
  sized?.observe(head);

  const unlean = leanPanes(root, head);

  const show = sheet.show;
  sheet.show = function (this: Sheet): void {
    const opening = !sheet.shown;
    show.call(sheet);
    if (!opening) return;
    if (!sized) foot();
    scanOnce(head);
  };

  return {
    root,
    head,
    list,
    dispose() {
      sheet.show = show;
      unlean();
      sized?.disconnect();
      marks.remove();
      root.style.removeProperty('--os-head');
      root.classList.remove('os-panel');
    },
  };
}
