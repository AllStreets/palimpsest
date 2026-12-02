/**
 * Moving round the city from the keyboard, and the double-click travel, after
 * Chicago-Open-World's camera (app/src/lib/controls.js, cameraMath.js and
 * flight.js there). The pure parts live here so node can test them; the rig
 * (camera.ts) holds the held keys and applies them each frame, and scene.ts
 * turns a double-click into a travel.
 *
 * The keys, as Chicago-Open-World has them:
 *  - the arrows, or W A S D: glide forward, back and to the sides;
 *  - Shift with W A S D: three times as fast;
 *  - Shift with the arrows, or Q and E: turn (and tilt, Shift with Up and Down);
 *  - Page Up and Page Down: rise and descend (Chicago-Open-World adds R and F,
 *    which Palimpsest already gives to the ride and the follow);
 *  - + and -: zoom in and out.
 *
 * Chicago-Open-World moves at full speed the frame a key goes down; here the
 * speed eases in over about a tenth of a second and out over about a fifth,
 * so a tap nudges and a hold glides.
 */
import * as THREE from 'three';

/** What the held keys ask for, each from -1 to 1 (zoom +1 is in), and whether Shift boosts the glide. */
export interface KeyIntent {
  fwd: number;
  right: number;
  turn: number;
  tilt: number;
  climb: number;
  zoom: number;
  boost: boolean;
}

/** The codes that move the view: a keydown of one of these is the city's while the guard allows it. */
export const MOVE_CODES: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyQ',
  'KeyE',
  'PageUp',
  'PageDown',
  'Equal',
  'NumpadAdd',
  'Minus',
  'NumpadSubtract',
]);

/** Speeds, as Chicago-Open-World's rig sets them (AtlasRig.jsx), and the ease in and out added here. */
export const LOCO = {
  /** Metres a second at 250 m up; the glide scales with the eye's height. */
  glide: 140,
  /** The glide's floor, as a share of `glide` (Chicago-Open-World's is 0.5 at its 30 m floor; the street here is 1.7 m). */
  glideFloor: 0.12,
  boost: 3,
  /** Radians a second. */
  turn: 1.2,
  tilt: 0.6,
  /** Metres a second at 300 m up, scaled like the glide (floor 0.6). */
  climb: 120,
  /** Metres a second at 800 m out, scaled with the distance (floor 0.5). */
  zoom: 400,
  /** Per second: how fast the speed reaches what the keys ask for, and how fast it dies away once they let go. */
  accel: 10,
  damp: 5,
} as const;

const clamp1 = (v: number): number => Math.max(-1, Math.min(1, v)) || 0;

/** The keys held (KeyboardEvent.code) as one intent. `out` is filled in place when given, so a frame allocates nothing. */
export function keyIntent(keys: ReadonlySet<string>, out: KeyIntent = { fwd: 0, right: 0, turn: 0, tilt: 0, climb: 0, zoom: 0, boost: false }): KeyIntent {
  const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
  let fwd = 0;
  let right = 0;
  let turn = 0;
  let tilt = 0;
  let climb = 0;
  let zoom = 0;
  if (keys.has('KeyW')) fwd += 1;
  if (keys.has('KeyS')) fwd -= 1;
  if (keys.has('KeyA')) right -= 1;
  if (keys.has('KeyD')) right += 1;
  if (shift) {
    if (keys.has('ArrowLeft')) turn -= 1;
    if (keys.has('ArrowRight')) turn += 1;
    if (keys.has('ArrowUp')) tilt += 1;
    if (keys.has('ArrowDown')) tilt -= 1;
  } else {
    if (keys.has('ArrowUp')) fwd += 1;
    if (keys.has('ArrowDown')) fwd -= 1;
    if (keys.has('ArrowLeft')) right -= 1;
    if (keys.has('ArrowRight')) right += 1;
  }
  if (keys.has('KeyQ')) turn -= 1;
  if (keys.has('KeyE')) turn += 1;
  if (keys.has('PageUp')) climb += 1;
  if (keys.has('PageDown')) climb -= 1;
  if (keys.has('Equal') || keys.has('NumpadAdd')) zoom += 1;
  if (keys.has('Minus') || keys.has('NumpadSubtract')) zoom -= 1;
  out.fwd = clamp1(fwd);
  out.right = clamp1(right);
  out.turn = clamp1(turn);
  out.tilt = clamp1(tilt);
  out.climb = clamp1(climb);
  out.zoom = clamp1(zoom);
  out.boost = shift && (keys.has('KeyW') || keys.has('KeyA') || keys.has('KeyS') || keys.has('KeyD'));
  return out;
}

/** Whether an intent asks for any movement at all. */
export function intentMoves(i: KeyIntent): boolean {
  return i.fwd !== 0 || i.right !== 0 || i.turn !== 0 || i.tilt !== 0 || i.climb !== 0 || i.zoom !== 0;
}

/** The eased rates the view moves at now, in the intent's units (the glide's include the boost). */
export interface Motion {
  fwd: number;
  right: number;
  turn: number;
  tilt: number;
  climb: number;
  zoom: number;
}

export function stillMotion(): Motion {
  return { fwd: 0, right: 0, turn: 0, tilt: 0, climb: 0, zoom: 0 };
}

/** Under this a rate is still: it snaps to 0, so a let-go view comes to rest and the frame stops owing a move. */
const REST = 1e-3;

function approach(now: number, want: number, dt: number): number {
  // Speeding up (or turning round) eases at accel; slowing toward rest eases at damp.
  const rate = want !== 0 && (Math.sign(want) !== Math.sign(now) || Math.abs(want) >= Math.abs(now)) ? LOCO.accel : LOCO.damp;
  const next = now + (want - now) * (1 - Math.exp(-rate * dt));
  return Math.abs(next) < REST && want === 0 ? 0 : next;
}

/** One frame of easing toward the intent, in place. */
export function stepMotion(m: Motion, intent: KeyIntent, dt: number): Motion {
  const k = intent.boost ? LOCO.boost : 1;
  m.fwd = approach(m.fwd, intent.fwd * k, dt);
  m.right = approach(m.right, intent.right * k, dt);
  m.turn = approach(m.turn, intent.turn, dt);
  m.tilt = approach(m.tilt, intent.tilt, dt);
  m.climb = approach(m.climb, intent.climb, dt);
  m.zoom = approach(m.zoom, intent.zoom, dt);
  return m;
}

export function motionMoves(m: Motion): boolean {
  return m.fwd !== 0 || m.right !== 0 || m.turn !== 0 || m.tilt !== 0 || m.climb !== 0 || m.zoom !== 0;
}

/** Metres a second the glide goes at with the eye this high. */
export function glideSpeed(eyeY: number): number {
  return LOCO.glide * Math.max(LOCO.glideFloor, eyeY / 250);
}

/**
 * How far the glide moves the eye and the target over the ground this frame:
 * forward is the way the eye looks, flattened; right is a quarter turn
 * clockwise from it. A diagonal is no faster than a straight glide.
 */
export function glideStep(eye: THREE.Vector3, target: THREE.Vector3, m: Motion, dt: number, out: THREE.Vector3): THREE.Vector3 {
  let fx = target.x - eye.x;
  let fz = target.z - eye.z;
  const len = Math.hypot(fx, fz);
  if (len < 1e-6) {
    // Looking straight down: forward is north.
    fx = 0;
    fz = -1;
  } else {
    fx /= len;
    fz /= len;
  }
  let f = m.fwd;
  let r = m.right;
  const mag = Math.hypot(f, r);
  const most = Math.max(Math.abs(f), Math.abs(r));
  if (mag > most && mag > 0) {
    f *= most / mag;
    r *= most / mag;
  }
  const s = glideSpeed(eye.y) * dt;
  // Right of (fx, fz) on the ground: (-fz, fx).
  return out.set((f * fx - r * fz) * s, 0, (f * fz + r * fx) * s);
}

// ---------------------------------------------------------------- travel

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Seconds a travel takes, as Chicago-Open-World's flights: 1.4 s and a second more for every 2.5 km, at most 4.5 s. */
export function travelSeconds(fromEye: THREE.Vector3, fromTarget: THREE.Vector3, toEye: THREE.Vector3, toTarget: THREE.Vector3): number {
  const d = Math.max(fromTarget.distanceTo(toTarget), fromEye.distanceTo(toEye));
  return Math.min(4.5, Math.max(1.4, 1.4 + d / 2500));
}

/** How high the eye arcs over the middle of a travel: a third of the way it goes, at most 1,400 m. */
export function travelLift(fromTarget: THREE.Vector3, toTarget: THREE.Vector3): number {
  return Math.min(1400, 0.35 * fromTarget.distanceTo(toTarget));
}

/**
 * Where a travel stands at `t` (0 to 1): the eye and the target eased in and
 * out, the eye lifted on a sine arc over the middle. Writes `eye` and `target`.
 */
export function travelPose(
  from: { eye: THREE.Vector3; target: THREE.Vector3 },
  to: { eye: THREE.Vector3; target: THREE.Vector3 },
  t: number,
  lift: number,
  eye: THREE.Vector3,
  target: THREE.Vector3,
): void {
  const u = Math.max(0, Math.min(1, t));
  const k = easeInOutCubic(u);
  eye.lerpVectors(from.eye, to.eye, k);
  target.lerpVectors(from.target, to.target, k);
  eye.y += lift * Math.sin(Math.PI * u);
}

/** Chicago-Open-World's double-click on the ground comes in no further out than this, keeping the angle it looks from. */
export const GROUND_FRAME = 700;

/**
 * The view onto a point double-clicked (the ground, or a wall no plate names):
 * the same angle as now, from no further than GROUND_FRAME. Writes `eye`.
 */
export function pointFrame(eyeNow: THREE.Vector3, targetNow: THREE.Vector3, point: THREE.Vector3, eye: THREE.Vector3, minEye = 1.7): THREE.Vector3 {
  eye.subVectors(eyeNow, targetNow);
  const d = eye.length();
  if (d < 1e-6) eye.set(0.5, 0.5, 0.7).multiplyScalar(GROUND_FRAME);
  else if (d > GROUND_FRAME) eye.multiplyScalar(GROUND_FRAME / d);
  eye.add(point);
  if (eye.y < minEye) eye.y = minEye;
  return eye;
}

/** The view onto a building's frame: `distance` from its centre, on the bearing the eye has now. Writes `eye`. */
export function objectFrame(eyeNow: THREE.Vector3, targetNow: THREE.Vector3, center: THREE.Vector3, distance: number, eye: THREE.Vector3, minEye = 1.7): THREE.Vector3 {
  eye.subVectors(eyeNow, targetNow);
  if (eye.lengthSq() < 1e-6) eye.set(1, 0.5, 1);
  eye.normalize().multiplyScalar(distance).add(center);
  if (eye.y < minEye) eye.y = minEye;
  return eye;
}

// ---------------------------------------------------------------- the guard

/** What the guard reads of a key press and the page round it. */
export interface KeyGuard {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  /** Something before the city already used the key. */
  prevented: boolean;
  /** The focus is in a text field, a select or a contenteditable: the key is the field's. */
  typing: boolean;
  /** The focus is inside a widget that keeps its own keys (a list, a radio group, a dialog). */
  inWidget: boolean;
  /** A modal (the Cmd+K palette, the terminal) is open. */
  modal: boolean;
  /** The route on show: only the city moves. */
  route: string;
}

/** Whether a movement key goes to the camera. */
export function keysAllowed(g: KeyGuard): boolean {
  return !g.meta && !g.ctrl && !g.alt && !g.prevented && !g.typing && !g.inWidget && !g.modal && g.route === 'city';
}

const EDITABLE = /^(INPUT|TEXTAREA|SELECT)$/;
/**
 * Widgets that keep their own keys while they hold the focus. The inspector is
 * not one: it takes the focus as it opens, and its Up and Down (the floors) are
 * marked used, so the guard's `prevented` leaves them to it.
 */
const WIDGET = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="listbox"], [role="radiogroup"], [role="menu"], [role="tablist"], [role="slider"], [role="grid"]';

/** The parts of an element the guard reads (an HTMLElement in the page; a stand-in in the tests). */
export interface GuardElement {
  tagName: string;
  isContentEditable?: boolean;
  hidden?: boolean;
  closest?(selector: string): unknown;
  getClientRects?(): { length: number };
}

/** The parts of the page the guard reads. */
export interface GuardDocument {
  activeElement: GuardElement | null;
  body: (GuardElement & { dataset: { route?: string } }) | null;
  querySelectorAll(selector: string): ArrayLike<GuardElement>;
}

/** Whether the focus at an element is a field's: a text field, a select, or inside a contenteditable. */
export function typingAt(el: GuardElement | null | undefined): boolean {
  return !!el && typeof el.tagName === 'string' && (!!el.isContentEditable || EDITABLE.test(el.tagName) || !!el.closest?.('[contenteditable=""], [contenteditable="true"]'));
}

/** The guard as the page stands for this key press (the DOM half, which the browser alone can read). */
export function readKeyGuard(
  e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented'> & { target: unknown },
  doc: GuardDocument = document as unknown as GuardDocument,
): KeyGuard {
  const t = (e.target && typeof (e.target as GuardElement).tagName === 'string' ? e.target : null) as GuardElement | null;
  const active = doc.activeElement;
  const inWidget = (el: GuardElement | null): boolean => !!el && el !== doc.body && !!el.closest?.(WIDGET);
  let modal = false;
  const modals = doc.querySelectorAll('[aria-modal="true"]');
  for (let i = 0; i < modals.length; i++) {
    const m = modals[i];
    if (!m.hidden && (m.getClientRects?.().length ?? 1) > 0) {
      modal = true;
      break;
    }
  }
  return {
    meta: e.metaKey,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    prevented: e.defaultPrevented,
    typing: typingAt(t) || typingAt(active),
    inWidget: inWidget(t) || inWidget(active),
    modal,
    route: doc.body?.dataset?.route ?? '',
  };
}
