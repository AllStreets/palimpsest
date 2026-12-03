/**
 * The shaped control: every key on the screens in one of four weights, by
 * consequence, lightest to heaviest.
 *
 * - look: a cold ice word. Its reticle shows only when it is aimed at.
 * - decide: a plain word in amber corner ticks.
 * - spend: a lit amber key in a heavier reticle, its sum in its own window.
 *   Posting, retry, resume, audit, today's limit, and a tier change.
 * - grant: the one hot red key, a breathing reticle and a turning seal.
 *
 * The reticle is four child ticks, so each corner moves on its own diagonal
 * by transform alone; the key's own ::after stays free for the .os-focus ring.
 * The sum is set as text. No CSS import, so this runs in node.
 *
 * In the same family: osSwitch (a breaker in a reticle, its on-ink by weight),
 * osField (a readout well with its label above) and osRadios (segments, the
 * checked one locked in its own reticle). A long group of radios is made a
 * one-row strip that scrolls sideways by stripRadios (Treasury's days, Jobs'
 * repos).
 */
import type { Switch } from '../controls.js';

export type { Switch } from '../controls.js';

export const WEIGHTS = ['look', 'decide', 'spend', 'grant'] as const;
export type Weight = (typeof WEIGHTS)[number];

const SVG = 'http://www.w3.org/2000/svg';

/** The classes of the parts a key is dressed with, so weighing again can take them off. */
const PARTS = ['os-key-ret', 'os-seal', 'os-sum'];

const span = (cls: string, text?: string): HTMLSpanElement => {
  const n = document.createElement('span');
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const svg = (tag: string, attrs: Record<string, string>): SVGElement => {
  const n = document.createElementNS(SVG, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

/** Four corner ticks, unseen by the reader. Each tick knows its corner, so it can move on its diagonal. */
function reticle(): HTMLSpanElement {
  const ret = span('os-key-ret');
  ret.setAttribute('aria-hidden', 'true');
  for (const corner of ['tl', 'tr', 'bl', 'br']) {
    const t = span('os-key-tick');
    t.dataset.corner = corner;
    ret.append(t);
  }
  return ret;
}

/** The grant's seal: a ring, a dashed ring that turns, four cross ticks and a centre. */
function seal(): SVGElement {
  const s = svg('svg', { viewBox: '0 0 40 40', class: 'os-seal', 'aria-hidden': 'true', focusable: 'false' });
  s.append(
    svg('circle', { class: 'os-seal-ring', cx: '20', cy: '20', r: '13' }),
    svg('circle', { class: 'os-seal-spin', cx: '20', cy: '20', r: '18' }),
    svg('path', { class: 'os-seal-cross', d: 'M20 2v7M20 31v7M2 20h7M31 20h7' }),
    svg('circle', { class: 'os-seal-dot', cx: '20', cy: '20', r: '3' }),
  );
  return s;
}

/**
 * Dresses an existing button or link as a key of `weight`, in place: its
 * listeners, its words and its own classes stay. `sum` is set as text in an
 * `.os-sum` window at the key's end. Weighing a key again replaces the
 * dressing. Returns the same node.
 */
export function weighKey(node: HTMLElement, weight: Weight, sum?: string): HTMLElement {
  for (const c of [...node.children]) if (PARTS.some((p) => c.classList.contains(p))) c.remove();
  node.classList.add('os-key', 'os-focus');
  node.dataset.weight = weight;
  if (weight === 'grant') node.prepend(seal());
  node.prepend(reticle());
  if (sum) node.append(span('os-sum os-figs', sum));
  return node;
}

/** A new `type="button"` key of `weight`, its label as text, and `sum` in its own window. */
export function osKey(label: string, weight: Weight, onClick: () => void, opts: { sum?: string; className?: string } = {}): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  if (opts.className) b.className = opts.className;
  b.append(span('os-key-label', label));
  b.addEventListener('click', onClick);
  weighKey(b, weight, opts.sum);
  return b;
}

// ---------------------------------------------------------------- the switch

/**
 * A designed on/off switch: a square slot with a scale along its floor and a
 * carriage that slides home, its on-ink set by `weight`, a mono off/on word
 * beside it, and the whole held in corner ticks. role=switch, aria-checked,
 * class `os-switch ${className}`. Keeps createSwitch's Switch interface.
 *
 * Space and Enter are taken in hand, not left to the button's own click, so a
 * key flips it exactly once wherever the browser would also click. A disabled
 * switch stays in the tab order and says so with aria-disabled.
 */
export function osSwitch(className: string, label: string, weight: Weight, onChange: (on: boolean) => void): Switch {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `os-switch ${className}`.trim();
  b.classList.add('os-focus');
  b.dataset.weight = weight;
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-label', label);
  const slot = span('os-switch-slot');
  slot.setAttribute('aria-hidden', 'true');
  slot.append(span('os-switch-lit'), span('os-switch-car'));
  const word = span('os-switch-word os-figs', 'off');
  word.setAttribute('aria-hidden', 'true');
  b.append(reticle(), slot, word);

  const sw: Switch = {
    el: b,
    on: false,
    set(on) {
      sw.on = on;
      b.setAttribute('aria-checked', String(on));
      word.textContent = on ? 'on' : 'off';
    },
    setDisabled(disabled) {
      if (disabled) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    },
  };
  sw.set(false);
  const flip = (): void => {
    if (b.getAttribute('aria-disabled') === 'true') return;
    sw.set(!sw.on);
    onChange(sw.on);
  };
  b.addEventListener('click', flip);
  b.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) flip();
  });
  // A button clicks on Space's release; that click is the keydown's, already flipped.
  b.addEventListener('keyup', (e) => {
    if (e.key === ' ') e.preventDefault();
  });
  return sw;
}

// ---------------------------------------------------------------- the field

let fieldSeq = 0;

/**
 * An input, select or textarea dressed as a readout field: its label above in
 * the mono, a real <label for>, and the control in a dark well held by corner
 * ticks that close in and take the amber ring on keyboard focus. A select gets
 * a drawn caret. The control keeps its id if it has one. Returns the field.
 */
export function osField<E extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(control: E, label: string): HTMLElement {
  if (!control.id) control.id = `os-field-${++fieldSeq}`;
  const field = document.createElement('div');
  field.className = 'os-field';
  const lab = document.createElement('label');
  lab.className = 'os-field-label';
  lab.htmlFor = control.id;
  lab.textContent = label;
  const well = span('os-field-well');
  well.dataset.control = control.tagName.toLowerCase();
  control.classList.add('os-field-control');
  well.append(reticle(), control);
  if (control.tagName.toLowerCase() === 'select') {
    const caret = span('os-field-caret');
    caret.setAttribute('aria-hidden', 'true');
    well.append(caret);
  }
  field.append(lab, well);
  return field;
}

// ---------------------------------------------------------------- the segmented radios

/**
 * Segmented radios: a mono label above, then a row of segments, role=radiogroup
 * with roving tabindex. Each segment is a reticle segment: the checked one is
 * locked in its own amber corners and lit. `sum` (a tier's credits) sits in a
 * window at the segment's foot and is part of its name. Arrow keys, Home and
 * End move the check and the focus together and pick; `set` checks without
 * picking; `disable` holds the group where it is.
 */
export function osRadios<V extends string>(
  label: string,
  choices: Array<{ value: V; text: string; sum?: string }>,
  value: V,
  onPick: (v: V) => void,
  className?: string,
): { root: HTMLElement; set(v: V): void; disable(on: boolean): void } {
  const root = document.createElement('div');
  root.className = className ? `os-radios ${className}` : 'os-radios';
  const head = span('os-radios-label', label);
  head.setAttribute('aria-hidden', 'true');
  const group = document.createElement('div');
  group.className = 'os-radios-row';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  root.append(head, group);

  let held = false;
  const segs = choices.map((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'os-radio os-focus';
    b.setAttribute('role', 'radio');
    b.dataset.value = c.value;
    b.setAttribute('aria-label', c.sum ? `${c.text}, ${c.sum}` : c.text);
    b.append(reticle(), span('os-radio-text', c.text));
    if (c.sum) b.append(span('os-radio-sum os-figs', c.sum));
    group.append(b);
    return b;
  });

  const check = (v: V): void => {
    for (const [i, b] of segs.entries()) {
      const on = choices[i].value === v;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  const pick = (i: number, focus: boolean): void => {
    if (held) return;
    check(choices[i].value);
    if (focus) segs[i].focus();
    onPick(choices[i].value);
  };
  for (const [i, b] of segs.entries()) {
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-checked') !== 'true') pick(i, false);
    });
    b.addEventListener('keydown', (e) => {
      const n = segs.length;
      let next = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % n;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + n) % n;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = n - 1;
      if (next < 0) return;
      e.preventDefault();
      pick(next, true);
    });
  }
  check(value);
  return {
    root,
    set: check,
    disable(on) {
      held = on;
      for (const b of segs) {
        if (on) b.setAttribute('aria-disabled', 'true');
        else b.removeAttribute('aria-disabled');
      }
      if (on) group.setAttribute('aria-disabled', 'true');
      else group.removeAttribute('aria-disabled');
    },
  };
}

// ---------------------------------------------------------------- the strip: radios on one row, scrolled sideways

/**
 * Makes an osRadios group one row that scrolls sideways inside its own width,
 * never the page (field.css .os-radios-strip): Treasury's report days, Jobs'
 * repos. A vertical wheel over it scrolls it sideways while it has room to
 * go, and then lets the page have the wheel. A segment picked by click or by
 * the arrow keys comes into view, the strip alone moving. Listeners only: no
 * frame runs unless a key asks for one.
 */
export function stripRadios(root: HTMLElement): void {
  root.classList.add('os-radios-strip');
  const row = root.querySelector<HTMLElement>('.os-radios-row');
  if (!row) return;
  row.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const room = row.scrollWidth - row.clientWidth;
      if (room <= 0) return;
      const at = row.scrollLeft;
      if ((e.deltaY < 0 && at <= 0) || (e.deltaY > 0 && at >= room - 1)) return;
      e.preventDefault();
      row.scrollLeft = at + e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    },
    { passive: false },
  );
  row.addEventListener('click', () => revealChecked(root));
  row.addEventListener('keydown', () => requestAnimationFrame(() => revealChecked(root)));
}

/** Scrolls a strip, and only it, so its checked segment sits inside it with a little room. */
export function revealChecked(root: HTMLElement): void {
  const row = root.querySelector<HTMLElement>('.os-radios-row');
  const on = row?.querySelector<HTMLElement>('.os-radio[aria-checked="true"]');
  if (!row || !on || row.scrollWidth <= row.clientWidth) return;
  const pad = 12;
  const r = row.getBoundingClientRect();
  const b = on.getBoundingClientRect();
  if (b.right > r.right - pad) row.scrollLeft += b.right - (r.right - pad);
  else if (b.left < r.left + pad) row.scrollLeft -= r.left + pad - b.left;
}
