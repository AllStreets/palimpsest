import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three';

import { createCameraRig, type CameraRig } from '../app/src/city/camera.js';
import {
  easeInOutCubic,
  GROUND_FRAME,
  glideSpeed,
  glideStep,
  intentMoves,
  keyIntent,
  keysAllowed,
  LOCO,
  motionMoves,
  objectFrame,
  pointFrame,
  readKeyGuard,
  stepMotion,
  stillMotion,
  travelLift,
  travelPose,
  travelSeconds,
  typingAt,
  type GuardDocument,
  type GuardElement,
  type KeyGuard,
} from '../app/src/city/locomotion.js';

const keys = (...codes: string[]): Set<string> => new Set(codes);
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) <= eps;

// ---------------------------------------------------------------- the keys, as Chicago-Open-World reads them

test('the arrows and W A S D glide; nothing held asks for nothing', () => {
  assert.equal(intentMoves(keyIntent(keys())), false);
  assert.equal(keyIntent(keys('ArrowUp')).fwd, 1);
  assert.equal(keyIntent(keys('KeyW')).fwd, 1);
  assert.equal(keyIntent(keys('ArrowDown')).fwd, -1);
  assert.equal(keyIntent(keys('KeyS')).fwd, -1);
  assert.equal(keyIntent(keys('ArrowLeft')).right, -1);
  assert.equal(keyIntent(keys('KeyA')).right, -1);
  assert.equal(keyIntent(keys('ArrowRight')).right, 1);
  assert.equal(keyIntent(keys('KeyD')).right, 1);
});

test('the arrow and the letter together are no faster, and opposites cancel', () => {
  assert.equal(keyIntent(keys('ArrowUp', 'KeyW')).fwd, 1);
  assert.equal(keyIntent(keys('KeyW', 'KeyS')).fwd, 0);
});

test('Shift with W A S D boosts; Shift with the arrows turns and tilts instead of gliding', () => {
  const boosted = keyIntent(keys('ShiftLeft', 'KeyW'));
  assert.equal(boosted.fwd, 1);
  assert.equal(boosted.boost, true);
  const turned = keyIntent(keys('ShiftRight', 'ArrowLeft'));
  assert.equal(turned.right, 0);
  assert.equal(turned.turn, -1);
  assert.equal(turned.boost, false, 'Shift and an arrow is a turn, not a boost');
  assert.equal(keyIntent(keys('ShiftLeft', 'ArrowUp')).tilt, 1);
  assert.equal(keyIntent(keys('ShiftLeft', 'ArrowUp')).fwd, 0);
});

test('Q and E turn, Page Up and Down rise and descend, + and - zoom', () => {
  assert.equal(keyIntent(keys('KeyQ')).turn, -1);
  assert.equal(keyIntent(keys('KeyE')).turn, 1);
  assert.equal(keyIntent(keys('PageUp')).climb, 1);
  assert.equal(keyIntent(keys('PageDown')).climb, -1);
  assert.equal(keyIntent(keys('Equal')).zoom, 1);
  assert.equal(keyIntent(keys('NumpadAdd')).zoom, 1);
  assert.equal(keyIntent(keys('Minus')).zoom, -1);
  // R and F stay the ride's and the follow's.
  assert.equal(intentMoves(keyIntent(keys('KeyR', 'KeyF'))), false);
});

test('keyIntent fills the object it is given, so a frame allocates nothing', () => {
  const out = keyIntent(keys());
  const again = keyIntent(keys('KeyW'), out);
  assert.equal(again, out);
  assert.equal(out.fwd, 1);
});

// ---------------------------------------------------------------- the ease in and out

test('a held key eases up to full speed in a fraction of a second', () => {
  const m = stillMotion();
  const want = keyIntent(keys('KeyW'));
  stepMotion(m, want, 1 / 60);
  assert.ok(m.fwd > 0 && m.fwd < 0.3, `first frame moves a little (${m.fwd})`);
  for (let i = 0; i < 30; i++) stepMotion(m, want, 1 / 60);
  assert.ok(m.fwd > 0.98 && m.fwd <= 1, `half a second on it is at full speed (${m.fwd})`);
});

test('Shift eases the glide up to three times', () => {
  const m = stillMotion();
  const want = keyIntent(keys('ShiftLeft', 'KeyW'));
  for (let i = 0; i < 60; i++) stepMotion(m, want, 1 / 60);
  assert.ok(near(m.fwd, LOCO.boost, 0.01), `boosted to ${m.fwd}`);
});

test('let go, the view glides on a moment and comes to rest exactly', () => {
  const m = stillMotion();
  for (let i = 0; i < 60; i++) stepMotion(m, keyIntent(keys('KeyD')), 1 / 60);
  const none = keyIntent(keys());
  stepMotion(m, none, 1 / 60);
  assert.ok(m.right > 0.8, `a frame after letting go it still moves (${m.right})`);
  for (let i = 0; i < 180; i++) stepMotion(m, none, 1 / 60);
  assert.equal(m.right, 0, 'three seconds on it has stopped');
  assert.equal(motionMoves(m), false);
});

test('the ease out is slower than the ease in (damping, not a brake)', () => {
  const up = stillMotion();
  stepMotion(up, keyIntent(keys('KeyW')), 0.1);
  const down = stillMotion();
  down.fwd = 1;
  stepMotion(down, keyIntent(keys()), 0.1);
  assert.ok(up.fwd > 1 - down.fwd, `in ${up.fwd} against out ${1 - down.fwd}`);
});

// ---------------------------------------------------------------- the glide

test('the glide speeds up with height and never stops at the street', () => {
  assert.equal(glideSpeed(250), LOCO.glide);
  assert.equal(glideSpeed(500), LOCO.glide * 2);
  assert.equal(glideSpeed(1.7), LOCO.glide * LOCO.glideFloor);
});

test('forward is the way the eye looks, flattened, and right a quarter turn clockwise', () => {
  const eye = new THREE.Vector3(0, 250, 100);
  const target = new THREE.Vector3(0, 0, 0);
  const out = new THREE.Vector3();
  const m = stillMotion();
  m.fwd = 1;
  glideStep(eye, target, m, 1, out);
  assert.ok(near(out.x, 0) && near(out.y, 0) && near(out.z, -LOCO.glide), `forward goes north (${out.toArray()})`);
  m.fwd = 0;
  m.right = 1;
  glideStep(eye, target, m, 1, out);
  assert.ok(near(out.x, LOCO.glide) && near(out.z, 0), `right goes east (${out.toArray()})`);
});

test('a diagonal is no faster than a straight glide', () => {
  const eye = new THREE.Vector3(0, 250, 100);
  const target = new THREE.Vector3(0, 0, 0);
  const out = new THREE.Vector3();
  const m = stillMotion();
  m.fwd = 1;
  m.right = 1;
  glideStep(eye, target, m, 1, out);
  assert.ok(near(out.length(), LOCO.glide, 1e-3), `diagonal at ${out.length()}`);
});

// ---------------------------------------------------------------- travel

test('a travel takes 1.4 s and a second more every 2.5 km, at most 4.5 s', () => {
  const o = new THREE.Vector3();
  assert.equal(travelSeconds(o, o, o, o), 1.4);
  const far = new THREE.Vector3(2500, 0, 0);
  assert.ok(near(travelSeconds(o, o, far, far), 2.4));
  const farther = new THREE.Vector3(50_000, 0, 0);
  assert.equal(travelSeconds(o, o, farther, farther), 4.5);
});

test('the ease is in and out, and the arc rises over the middle only', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(1), 1);
  assert.ok(easeInOutCubic(0.1) < 0.1 && easeInOutCubic(0.9) > 0.9);
  const from = { eye: new THREE.Vector3(0, 100, 0), target: new THREE.Vector3(0, 0, 0) };
  const to = { eye: new THREE.Vector3(1000, 100, 0), target: new THREE.Vector3(1000, 0, 0) };
  const lift = travelLift(from.target, to.target);
  assert.equal(lift, 350);
  const eye = new THREE.Vector3();
  const target = new THREE.Vector3();
  travelPose(from, to, 0, lift, eye, target);
  assert.deepEqual(eye.toArray(), [0, 100, 0]);
  travelPose(from, to, 0.5, lift, eye, target);
  assert.ok(near(eye.x, 500) && near(eye.y, 450), `halfway, the eye is up the arc (${eye.toArray()})`);
  assert.ok(near(target.y, 0), 'the target never lifts');
  travelPose(from, to, 1, lift, eye, target);
  assert.ok(near(eye.x, 1000) && near(eye.y, 100, 1e-9) && near(target.x, 1000));
  assert.equal(travelLift(new THREE.Vector3(), new THREE.Vector3(1e6, 0, 0)), 1400, 'the arc stops at 1,400 m');
});

test('the ground is framed from the same angle, no further than 700 m', () => {
  const eyeNow = new THREE.Vector3(0, 1200, 1600);
  const targetNow = new THREE.Vector3(0, 0, 0);
  const point = new THREE.Vector3(300, 0, -200);
  const eye = pointFrame(eyeNow, targetNow, point, new THREE.Vector3());
  assert.ok(near(eye.distanceTo(point), GROUND_FRAME, 1e-6), `${eye.distanceTo(point)} out`);
  const was = eyeNow.clone().sub(targetNow).normalize();
  const now = eye.clone().sub(point).normalize();
  assert.ok(near(was.dot(now), 1), 'same angle');
  // Closer than that already: the distance stays.
  const close = pointFrame(new THREE.Vector3(0, 60, 80), targetNow, point, new THREE.Vector3());
  assert.ok(near(close.distanceTo(point), 100, 1e-6));
});

test('a building is framed from its distance on the bearing the eye has now, never under the street', () => {
  const eye = objectFrame(new THREE.Vector3(100, 100, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(500, 40, 500), 200, new THREE.Vector3());
  assert.ok(near(eye.distanceTo(new THREE.Vector3(500, 40, 500)), 200, 1e-6));
  assert.ok(eye.x > 500 && eye.y > 40);
  const low = objectFrame(new THREE.Vector3(100, -50, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), 200, new THREE.Vector3());
  assert.equal(low.y, 1.7);
});

// ---------------------------------------------------------------- the guard

const open: KeyGuard = { meta: false, ctrl: false, alt: false, prevented: false, typing: false, inWidget: false, modal: false, route: 'city' };

test('the keys move the city only with nothing else claiming them', () => {
  assert.equal(keysAllowed(open), true);
  for (const k of ['meta', 'ctrl', 'alt', 'prevented', 'typing', 'inWidget', 'modal'] as const) assert.equal(keysAllowed({ ...open, [k]: true }), false, k);
  assert.equal(keysAllowed({ ...open, route: 'jobs' }), false, 'a sheet over the city keeps its keys');
});

const el = (tagName: string, o: Partial<GuardElement> & { within?: string[] } = {}): GuardElement => ({
  tagName,
  isContentEditable: o.isContentEditable ?? false,
  hidden: o.hidden ?? false,
  closest: (sel: string) => ((o.within ?? []).some((w) => sel.includes(w)) ? {} : null),
  getClientRects: () => ({ length: o.hidden ? 0 : 1 }),
});
const page = (active: GuardElement | null, modals: GuardElement[] = [], route = 'city'): GuardDocument => {
  const body = { ...el('BODY'), dataset: { route } };
  return { activeElement: active ?? body, body, querySelectorAll: () => modals };
};
const press = (target: GuardElement | null, o: Partial<KeyboardEvent> = {}) => ({ metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, target, ...o });

test('a text field, a textarea, a select and a contenteditable keep their keys', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    const f = el(tag);
    assert.equal(typingAt(f), true, tag);
    assert.equal(keysAllowed(readKeyGuard(press(f), page(f))), false, tag);
  }
  const rich = el('DIV', { isContentEditable: true });
  assert.equal(keysAllowed(readKeyGuard(press(rich), page(rich))), false);
  const inside = el('SPAN', { within: ['contenteditable'] });
  assert.equal(typingAt(inside), true, 'inside a contenteditable');
  assert.equal(typingAt(el('BUTTON')), false);
});

test('the canvas and the page keep nothing: the keys are the city\'s', () => {
  const canvas = el('CANVAS');
  assert.equal(keysAllowed(readKeyGuard(press(canvas), page(null))), true);
  assert.equal(keysAllowed(readKeyGuard(press(null), page(null))), true);
});

test('an open palette or terminal holds the keys; a hidden one does not', () => {
  const canvas = el('CANVAS');
  const palette = el('DIV');
  assert.equal(keysAllowed(readKeyGuard(press(canvas), page(null, [palette]))), false);
  assert.equal(keysAllowed(readKeyGuard(press(canvas), page(null, [el('DIV', { hidden: true })]))), true);
});

test('focus in a dialog, a list or a radio group holds the keys; a sheet over the city does too', () => {
  const row = el('LI', { within: ['listbox'] });
  assert.equal(keysAllowed(readKeyGuard(press(row), page(row))), false);
  const radio = el('BUTTON', { within: ['radiogroup'] });
  assert.equal(keysAllowed(readKeyGuard(press(radio), page(radio))), false);
  const inDialog = el('BUTTON', { within: ['dialog'] });
  assert.equal(keysAllowed(readKeyGuard(press(inDialog), page(inDialog))), false);
  assert.equal(keysAllowed(readKeyGuard(press(null), page(null, [], 'firms'))), false);
});

test('a key something already used, or with Cmd, Ctrl or Option, is not the city\'s', () => {
  const canvas = el('CANVAS');
  assert.equal(keysAllowed(readKeyGuard(press(canvas, { defaultPrevented: true }), page(null))), false);
  assert.equal(keysAllowed(readKeyGuard(press(canvas, { metaKey: true }), page(null))), false);
  assert.equal(keysAllowed(readKeyGuard(press(canvas, { ctrlKey: true }), page(null))), false);
  assert.equal(keysAllowed(readKeyGuard(press(canvas, { altKey: true }), page(null))), false);
});

// ---------------------------------------------------------------- the rig (camera.ts) driven by the keys and a travel

/** Just enough of a canvas for OrbitControls to attach to. */
const fakeDom = (): HTMLElement => {
  const sink = { addEventListener() {}, removeEventListener() {} };
  return { ...sink, style: {}, getRootNode: () => sink, ownerDocument: sink } as unknown as HTMLElement;
};
const run = (rig: CameraRig, seconds: number): void => {
  for (let i = 0; i < Math.round(seconds * 60); i++) rig.update(1 / 60);
};

test('W glides the eye and the target forward together, and let go the view comes to rest', () => {
  const rig = createCameraRig(fakeDom(), 1.5);
  const eye0 = rig.camera.position.clone();
  const t0 = rig.controls.target.clone();
  const look = t0.clone().sub(eye0).setY(0).normalize();
  rig.press('KeyW');
  run(rig, 1);
  const moved = rig.controls.target.clone().sub(t0);
  assert.ok(moved.length() > 50, `moved ${moved.length()} m in a second`);
  assert.ok(near(moved.clone().normalize().dot(look), 1, 1e-6), 'along the way the eye looks');
  assert.ok(near(rig.camera.position.clone().sub(rig.controls.target).distanceTo(eye0.clone().sub(t0)), 0, 1e-6), 'the eye kept its offset');
  rig.release('KeyW');
  assert.equal(rig.keyMoving(), true, 'gliding on after letting go');
  run(rig, 3);
  assert.equal(rig.keyMoving(), false, 'at rest');
  const rest = rig.controls.target.clone();
  run(rig, 0.5);
  assert.ok(rig.controls.target.equals(rest), 'and stays put');
});

test('Q turns the view about its centre; + zooms in', () => {
  const rig = createCameraRig(fakeDom(), 1.5);
  const t0 = rig.controls.target.clone();
  const d0 = rig.camera.position.distanceTo(t0);
  const e0 = rig.camera.position.clone();
  rig.press('KeyQ');
  run(rig, 0.5);
  rig.releaseAll();
  run(rig, 2);
  assert.ok(rig.controls.target.distanceTo(t0) < 1e-6, 'the centre stays');
  assert.ok(near(rig.camera.position.distanceTo(t0), d0, 1e-3), 'the distance stays');
  assert.ok(rig.camera.position.distanceTo(e0) > 20, 'the eye went round');
  rig.press('Equal');
  run(rig, 0.5);
  assert.ok(rig.camera.position.distanceTo(rig.controls.target) < d0 - 20, 'zoomed in');
});

test('the keys wait while the ride or the tour holds the camera', () => {
  const rig = createCameraRig(fakeDom(), 1.5);
  const eye = new THREE.Vector3(10, 20, 30);
  const target = new THREE.Vector3(0, 10, 0);
  rig.script(() => ({ eye, target }));
  rig.press('KeyW');
  run(rig, 0.5);
  assert.deepEqual(rig.camera.position.toArray(), eye.toArray());
  assert.equal(rig.keyMoving(), false, 'the held key was let go');
});

test('a movement key takes the camera back from a follow and from a travel', () => {
  const rig = createCameraRig(fakeDom(), 1.5);
  let released = 0;
  rig.follow(() => ({ position: new THREE.Vector3(0, 0, 0), heading: 0 }), () => released++);
  run(rig, 0.1);
  rig.press('ArrowUp');
  run(rig, 0.1);
  assert.equal(rig.following(), false);
  assert.equal(released, 1);
  rig.releaseAll();
  run(rig, 3);
  rig.travel(new THREE.Vector3(2000, 300, 2000), new THREE.Vector3(1800, 0, 1800));
  run(rig, 0.2);
  assert.equal(rig.travelling(), true);
  rig.press('KeyS');
  run(rig, 0.05);
  assert.equal(rig.travelling(), false, 'the key ended the travel');
});

test('a travel arcs over and lands on its view; with reduced motion it jumps there', () => {
  const rig = createCameraRig(fakeDom(), 1.5);
  const eye = new THREE.Vector3(1500, 200, 1500);
  const target = new THREE.Vector3(1300, 20, 1300);
  const startY = rig.camera.position.y;
  rig.travel(eye, target);
  let top = 0;
  for (let i = 0; i < 60 * 3; i++) {
    rig.update(1 / 60);
    top = Math.max(top, rig.camera.position.y);
  }
  assert.equal(rig.travelling(), false);
  assert.ok(rig.camera.position.distanceTo(eye) < 0.5, `landed ${rig.camera.position.distanceTo(eye)} m off`);
  assert.ok(rig.controls.target.distanceTo(target) < 0.5);
  assert.ok(top > Math.max(startY, eye.y) + 100, `arced up to ${top}`);
  const still = createCameraRig(fakeDom(), 1.5);
  still.travel(eye, target, true);
  assert.equal(still.travelling(), false);
  assert.ok(still.camera.position.distanceTo(eye) < 1e-6, 'jumped');
});

test('the keys keep the view centre over the city', () => {
  const rig = createCameraRig(fakeDom(), 1.5);
  rig.setKeyBounds(0, 0, 300);
  rig.press('ShiftLeft');
  rig.press('KeyW');
  run(rig, 10);
  const t = rig.controls.target;
  assert.ok(Math.hypot(t.x, t.z) <= 300 + 1e-6, `centre ${Math.hypot(t.x, t.z)} m out`);
});
