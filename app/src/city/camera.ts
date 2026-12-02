import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { glideStep, intentMoves, keyIntent, LOCO, motionMoves, stepMotion, stillMotion, travelLift, travelPose, travelSeconds, type KeyIntent } from './locomotion.js';

/** The eye never drops below standing height. */
const MIN_EYE_HEIGHT = 1.7;
const FLIGHT_SECONDS = 1.6;
/** Following a figure: the eye this far behind and above it, looking a little ahead of it, eased at these rates per second. */
const FOLLOW = { back: 10.4, up: 6, ahead: 2.5, eyeRate: 2.2, targetRate: 4, turnRate: 1.6 } as const;

/** Where a followed figure stands and faces (people.ts): x forward is (cos heading, sin heading). */
export interface FollowPose {
  position: THREE.Vector3;
  heading: number;
  /** Metres to raise the eye by, when something stands between it and the figure (scene.ts tests the line of sight). */
  lift?: number;
}

/** One frame of a scripted path: where the eye stands and what it looks at. */
export interface ScriptPose {
  eye: THREE.Vector3;
  target: THREE.Vector3;
}

export interface CameraRig {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /** Glides to look at `target` from `distance` away, keeping the current bearing. */
  flyTo(target: THREE.Vector3, distance: number): void;
  /** Glides to an eye and target. */
  flyView(eye: THREE.Vector3, target: THREE.Vector3): void;
  /** Jumps straight to an eye and target. */
  view(eye: THREE.Vector3, target: THREE.Vector3): void;
  /**
   * Keeps the eye 12 m behind and above whatever `pose` answers, easing
   * after it, until the user drags or scrolls, unfollow() is called, or
   * `pose` answers null (the trip ended, the agent retired). `onRelease` is
   * told whichever way it lets go.
   */
  follow(pose: () => FollowPose | null, onRelease?: () => void): void;
  unfollow(): void;
  following(): boolean;
  /**
   * A scripted path (the ride up a tower, ride.ts): each frame `path(dt)`
   * answers the eye and the target, which the camera takes exactly (the
   * path does its own easing), until the user drags or scrolls, unscript()
   * is called, or `path` answers null. `onRelease` is told which: 'user'
   * for a drag or a scroll, 'end' otherwise.
   */
  script(path: (dt: number) => ScriptPose | null, onRelease?: (why: 'user' | 'end') => void, focus?: 'ride' | 'tour'): void;
  unscript(): void;
  scripted(): boolean;
  /** The close mode the scripted path holds the lens in (the ride's, the tour's), or null. */
  scriptFocus(): 'ride' | 'tour' | null;
  /**
   * Travels to an eye and target on Chicago-Open-World's eased arc (the
   * double-click): longer the further it goes, the eye lifted over the
   * middle. `still` (prefers-reduced-motion) jumps there instead.
   */
  travel(eye: THREE.Vector3, target: THREE.Vector3, still?: boolean): void;
  /** A movement key went down (KeyboardEvent.code; locomotion.ts says which move): held until release(). */
  press(code: string): void;
  release(code: string): void;
  /** Lets go of every held key (the window lost focus, a field took it). */
  releaseAll(): void;
  /** Whether the keys are moving the view now, the ease out included. */
  keyMoving(): boolean;
  /** Whether a double-click's travel is under way. */
  travelling(): boolean;
  /** The ground the keys keep the target over: a circle round the city. */
  setKeyBounds(cx: number, cz: number, radius: number): void;
  update(dt: number): void;
  setAspect(aspect: number): void;
  dispose(): void;
}

/** A key pressed in the city, as the home key reads it. */
export interface HomeKeyEvent {
  key: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  /** A text field, a select or a contenteditable has the focus: the key is the field's. */
  typing: boolean;
  /** Something before it already used the key. */
  prevented: boolean;
  /** The route on show (only the city flies home). */
  route: string;
}

/**
 * What H (or Home) does: nothing in a text field, on a sheet, with a
 * modifier or once something used the key; with the inspector open it
 * closes the inspector first, then flies home.
 */
export function homeKey(e: HomeKeyEvent, inspectorOpen: boolean): Array<'close' | 'home'> {
  if (e.key !== 'h' && e.key !== 'H' && e.key !== 'Home') return [];
  if (e.meta || e.ctrl || e.alt || e.typing || e.prevented || e.route !== 'city') return [];
  return inspectorOpen ? ['close', 'home'] : ['home'];
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * A 36 degree lens (close to a 50 mm on full frame: no wide-angle
 * distortion on the towers), orbit controls with damping, and smooth flights
 * between targets. How far the camera may fly out and where the far plane
 * sits are the city's to set (see view.ts); these are only where they start.
 */
export function createCameraRig(dom: HTMLElement, aspect: number): CameraRig {
  const camera = new THREE.PerspectiveCamera(36, aspect, 0.5, 20000);
  camera.position.set(420, 160, 520);
  const controls = new OrbitControls(camera, dom);
  controls.target.set(120, 30, 120);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 12;
  controls.maxDistance = 2600;
  controls.zoomSpeed = 0.8;
  controls.update();

  let flight: {
    t: number;
    fromEye: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toEye: THREE.Vector3;
    toTarget: THREE.Vector3;
  } | null = null;

  /** A double-click's travel: an arc of its own length, its eye lifted over the middle (locomotion.ts). */
  let travel: { t: number; seconds: number; lift: number } | null = null;
  const travelFrom = { eye: new THREE.Vector3(), target: new THREE.Vector3() };
  const travelTo = { eye: new THREE.Vector3(), target: new THREE.Vector3() };

  // The keys held, and the speeds they have eased to; scratch for the frame, so moving allocates nothing.
  const held = new Set<string>();
  const intent: KeyIntent = { fwd: 0, right: 0, turn: 0, tilt: 0, climb: 0, zoom: 0, boost: false };
  const motion = stillMotion();
  const step = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const spherical = new THREE.Spherical();
  const bounds = { cx: 0, cz: 0, radius: Infinity };

  let follow: { pose: () => FollowPose | null; onRelease?: () => void; heading: number; started: boolean; last: THREE.Vector3 } | null = null;
  const release = (): void => {
    if (!follow) return;
    const done = follow.onRelease;
    follow = null;
    done?.();
  };
  let script: { path: (dt: number) => ScriptPose | null; onRelease?: (why: 'user' | 'end') => void; focus: 'ride' | 'tour' | null } | null = null;
  const unscript = (why: 'user' | 'end'): void => {
    if (!script) return;
    const done = script.onRelease;
    script = null;
    controls.enabled = true;
    done?.(why);
  };
  const stopFlight = (): void => {
    flight = null;
    travel = null;
    // A drag or a scroll is the user taking the camera back.
    release();
    unscript('user');
  };
  dom.addEventListener('pointerdown', stopFlight);
  dom.addEventListener('wheel', stopFlight, { passive: true });

  /** One frame of the keys' eased motion: glide, rise, turn, tilt and zoom, the target kept over the city. */
  const moveByKeys = (dt: number): void => {
    const eye = camera.position;
    const target = controls.target;
    if (motion.fwd || motion.right) {
      glideStep(eye, target, motion, dt, step);
      eye.add(step);
      target.add(step);
    }
    if (motion.climb) {
      const dy = motion.climb * LOCO.climb * Math.max(0.6, eye.y / 300) * dt;
      const ty = Math.max(0, target.y + dy);
      eye.y += ty - target.y;
      target.y = ty;
    }
    // Held inside the bounds: the eye moves with the target, so the view keeps its angle at the edge.
    const ox = target.x - bounds.cx;
    const oz = target.z - bounds.cz;
    const r = Math.hypot(ox, oz);
    if (r > bounds.radius) {
      const k = bounds.radius / r;
      const dx = bounds.cx + ox * k - target.x;
      const dz = bounds.cz + oz * k - target.z;
      target.x += dx;
      target.z += dz;
      eye.x += dx;
      eye.z += dz;
    }
    if (motion.turn || motion.tilt || motion.zoom) {
      offset.subVectors(eye, target);
      spherical.setFromVector3(offset);
      // Q, or Shift and Left, turns the view left: the eye orbits the target the other way (Chicago-Open-World's sign).
      spherical.theta -= motion.turn * LOCO.turn * dt;
      // Shift and Up tilts toward the horizon.
      spherical.phi = Math.max(0.05, Math.min(controls.maxPolarAngle, spherical.phi + motion.tilt * LOCO.tilt * dt));
      spherical.radius = Math.max(controls.minDistance, Math.min(controls.maxDistance, spherical.radius - motion.zoom * LOCO.zoom * Math.max(0.5, spherical.radius / 800) * dt));
      offset.setFromSpherical(spherical);
      eye.copy(target).add(offset);
    }
  };

  return {
    camera,
    controls,
    flyTo(target, distance) {
      travel = null;
      const dir = camera.position.clone().sub(controls.target);
      if (dir.lengthSq() < 1e-6) dir.set(1, 0.5, 1);
      dir.normalize();
      flight = {
        t: 0,
        fromEye: camera.position.clone(),
        fromTarget: controls.target.clone(),
        toEye: target.clone().addScaledVector(dir, distance),
        toTarget: target.clone(),
      };
      flight.toEye.y = Math.max(flight.toEye.y, MIN_EYE_HEIGHT);
    },
    flyView(eye, target) {
      travel = null;
      flight = { t: 0, fromEye: camera.position.clone(), fromTarget: controls.target.clone(), toEye: eye.clone(), toTarget: target.clone() };
      flight.toEye.y = Math.max(flight.toEye.y, MIN_EYE_HEIGHT);
    },
    view(eye, target) {
      flight = null;
      travel = null;
      // A capture may stand closer than the orbit's nearest: the limit gives way to the view asked for.
      controls.minDistance = Math.min(12, Math.max(0.5, eye.distanceTo(target)));
      camera.position.copy(eye);
      controls.target.copy(target);
      controls.update();
    },
    follow(pose, onRelease) {
      flight = null;
      travel = null;
      unscript('end');
      follow = { pose, onRelease, heading: 0, started: false, last: new THREE.Vector3() };
    },
    unfollow: release,
    following: () => follow !== null,
    script(path, onRelease, focus) {
      flight = null;
      travel = null;
      release();
      unscript('end');
      script = { path, onRelease, focus: focus ?? null };
      // The path holds the camera: the orbit's damping must not carry it on between frames.
      controls.enabled = false;
    },
    unscript: () => unscript('end'),
    scripted: () => script !== null,
    scriptFocus: () => script?.focus ?? null,
    travel(eye, target, still) {
      flight = null;
      release();
      unscript('user');
      travelTo.eye.copy(eye);
      travelTo.target.copy(target);
      travelTo.eye.y = Math.max(travelTo.eye.y, MIN_EYE_HEIGHT);
      if (still) {
        travel = null;
        camera.position.copy(travelTo.eye);
        controls.target.copy(travelTo.target);
        controls.update();
        return;
      }
      travelFrom.eye.copy(camera.position);
      travelFrom.target.copy(controls.target);
      travel = { t: 0, seconds: travelSeconds(travelFrom.eye, travelFrom.target, travelTo.eye, travelTo.target), lift: travelLift(travelFrom.target, travelTo.target) };
    },
    press(code) {
      held.add(code);
    },
    release(code) {
      held.delete(code);
    },
    releaseAll() {
      held.clear();
    },
    keyMoving: () => motionMoves(motion) || intentMoves(keyIntent(held, intent)),
    travelling: () => travel !== null,
    setKeyBounds(cx, cz, radius) {
      bounds.cx = cx;
      bounds.cz = cz;
      bounds.radius = radius;
    },
    update(dt) {
      if (script) {
        // The ride and the tour hold the camera: the keys wait, and what they had eased to is let go.
        held.clear();
        motion.fwd = motion.right = motion.turn = motion.tilt = motion.climb = motion.zoom = 0;
      } else {
        keyIntent(held, intent);
        // A movement key takes the camera back, as in Chicago-Open-World: a flight, a travel or a follow lets go.
        if (intentMoves(intent)) {
          flight = null;
          travel = null;
          release();
        }
        stepMotion(motion, intent, dt);
        if (motionMoves(motion)) moveByKeys(dt);
      }
      if (script) {
        const p = script.path(dt);
        if (!p) unscript('end');
        else {
          // The orbit may stand closer than its nearest here (the ride rides nine metres out).
          controls.minDistance = Math.min(12, Math.max(0.5, p.eye.distanceTo(p.target)));
          camera.position.copy(p.eye);
          controls.target.copy(p.target);
          camera.lookAt(controls.target);
          if (camera.position.y < MIN_EYE_HEIGHT) camera.position.y = MIN_EYE_HEIGHT;
          return;
        }
      }
      if (follow) {
        const p = follow.pose();
        if (!p) release();
        else {
          // The bearing turns after the figure's heading the short way round, slowly enough that a corner does not swing the view.
          if (!follow.started) {
            follow.heading = p.heading;
            follow.last.copy(p.position);
            follow.started = true;
          }
          // The eye eases after the figure, so on a tram it would fall behind: it aims ahead by the way the figure moves.
          const lead = dt > 1e-4 ? Math.min(1 / FOLLOW.eyeRate, 2) : 0;
          const vx = dt > 1e-4 ? ((p.position.x - follow.last.x) / dt) * lead : 0;
          const vz = dt > 1e-4 ? ((p.position.z - follow.last.z) / dt) * lead : 0;
          follow.last.copy(p.position);
          let d = p.heading - follow.heading;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          follow.heading += d * Math.min(1, 1 - Math.exp(-FOLLOW.turnRate * dt));
          const fx = Math.cos(follow.heading);
          const fz = Math.sin(follow.heading);
          const eye = new THREE.Vector3(p.position.x - fx * FOLLOW.back + vx, Math.max(MIN_EYE_HEIGHT, p.position.y + FOLLOW.up + (p.lift ?? 0)), p.position.z - fz * FOLLOW.back + vz);
          const target = new THREE.Vector3(p.position.x + fx * FOLLOW.ahead + vx * 0.5, p.position.y + 1.4, p.position.z + fz * FOLLOW.ahead + vz * 0.5);
          const ke = 1 - Math.exp(-FOLLOW.eyeRate * dt);
          const kt = 1 - Math.exp(-FOLLOW.targetRate * dt);
          camera.position.lerp(eye, ke);
          controls.target.lerp(target, kt);
        }
      }
      if (travel) {
        travel.t = Math.min(travel.t + dt / travel.seconds, 1);
        travelPose(travelFrom, travelTo, travel.t, travel.lift, camera.position, controls.target);
        if (travel.t >= 1) travel = null;
      }
      if (flight) {
        flight.t = Math.min(flight.t + dt / FLIGHT_SECONDS, 1);
        const k = easeInOutCubic(flight.t);
        camera.position.lerpVectors(flight.fromEye, flight.toEye, k);
        controls.target.lerpVectors(flight.fromTarget, flight.toTarget, k);
        if (flight.t >= 1) flight = null;
      }
      controls.update();
      if (camera.position.y < MIN_EYE_HEIGHT) camera.position.y = MIN_EYE_HEIGHT;
    },
    setAspect(a) {
      camera.aspect = a;
      camera.updateProjectionMatrix();
    },
    dispose() {
      dom.removeEventListener('pointerdown', stopFlight);
      dom.removeEventListener('wheel', stopFlight);
      controls.dispose();
    },
  };
}
