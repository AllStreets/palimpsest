/**
 * The school's nightly retrain and its off switch (Phase 4 Task 13, ruling
 * 12).
 *
 * - `startSchool()` ticks every `TICK_MS`. With the school on, a tick first
 *   asks his permission for every (kind, repo) pair that has earned it
 *   (`askDue`, ruling 17; the asks wait on no gate and no train), then acts
 *   where he granted it (`act`, ruling 18: every act behind `mayAct`, the
 *   switch and the stop file read again between acts). Then it
 *   does nothing more unless no train is live and the light gate holds (AC
 *   power, the window, the stop file; gate.ts). Inside the window, or during Train now, the tick
 *   first claims the local slot (`claimLocalForSchool`): no new market local
 *   run starts until the pass ends, a run in flight is waited for and never
 *   killed, and a waiting local award no longer closes the gate, so a market
 *   backlog cannot starve the school. Then it mines his repos' settled
 *   history for durability rows (`mineHistory`: the mirrors as they are,
 *   never fetched, cached and bounded), and trains, one at a time and in
 *   `TRAIN_ORDER` (appraiser, router, durability, triage, taste, master
 *   last, so the master is trained on the other nets as they stand), every
 *   net that has at least `NEEDS` labels and more of them than its last
 *   version was trained on.
 * - At most once a night: a night runs from noon to noon, named by the
 *   local day it starts on. A net trained tonight (a `net.trained` row whose
 *   `at` falls in it, so a restarted engine knows too), or tried tonight and
 *   thin or failed, is not tried again until the next. A train the gate or
 *   the switch stopped records nothing and is tried again at a later tick
 *   the same night.
 * - After the nets, a tick resumes any arena build a gate loss paused
 *   (`resumeArenas`, each behind the heavy gate); the only one it starts is
 *   the easy exam tier's (`buildEasyDue`, Dec 18), after the night's sealed
 *   race and before the lessons and the LoRA (Dec 19), so the LoRA's data
 *   holds the new easy arenas out.
 *   Then, once the base model is downloaded and no train is live, the LoRA
 *   trains or resumes (`trainLora`, ruling 24); a refusal or a finished
 *   LoRA waits for the next night, a gate or a pause is tried again at a
 *   later tick. Then, at most once a night and with no train live, a
 *   trained adapter is raced against its base on the sealed tasks and
 *   graduates if it wins (`graduateDue`, ruling 25). Between the two, at
 *   most once a night, the built planted arenas' lessons are planted and
 *   graded behind the heavy gate (`plantLessons`, Dec 10), so the night's
 *   LoRA data has them; a gate that stops them tries again at a later tick.
 *   Last it sails a voyage
 *   (`sailDue`, voyages.ts): the unfinished one first, behind the heavy
 *   gate. A sailing voyage holds a train, so the nets and the voyage never
 *   run at once. The voyage comes last (Dec 2) because it sails until the
 *   window closes: ahead of the LoRA, an unfinished one starved it.
 * - `schoolOff(now)` is the switch going off, from `patchSettings` or
 *   anywhere else: it records `school.enabled { on: false }`, pauses every
 *   live train at once (no poll waited for) and calls every abort registered
 *   with `registerAbort` (a live voyage or arena build, as later tasks add
 *   them). `predict()`, `registerPrediction()` and `act()` read
 *   `school.enabled` on every call, so nothing else needs telling.
 */
import { localDay } from '../../shared/day.js';
import type { GateState, Grant, NetName } from '../../shared/types.js';
import { record } from '../ledger.js';
import { claimLocalForSchool } from '../market/budget.js';
import { getSettings, setSchoolOffHook } from '../settings.js';
// the asks (ruling 17) and the acts (ruling 18); loading it installs the suspend and revert hooks into decisions.ts
import { act as actDue, askDue } from './autonomy.js';
import { labelCounts, type DatasetDeps } from './datasets.js';
// the market's hooks and distillation's teacher, installed as it loads
import './decisions.js';
import { schoolFirstForLocal, type GateKind } from './gate.js';
import { NEEDS, trainNet, versions, type TrainNetResult } from './nets.js';
import { liveTrains, pauseAll, readGate } from './trainer.js';

/** Ruling 12's order: the master last. */
export const TRAIN_ORDER: readonly NetName[] = ['appraiser-pass', 'appraiser-cost', 'router', 'durability', 'triage', 'taste', 'master'];
/** How often the school looks at the clock and the gate. */
export const TICK_MS = 10 * 60_000;
/** The reason every live train is paused with when he turns the school off. */
export const TURNED_OFF_REASON = 'the Institute was turned off';

const HALF_DAY_MS = 12 * 60 * 60_000;

/** The night `t` belongs to: noon to noon, named by the local day it starts on, so a window across midnight is one night. */
export function nightOf(t: number): string {
  return localDay(t - HALF_DAY_MS);
}

// ---------------------------------------------------------------- the off switch

type Abort = () => void;
const aborts = new Set<Abort>();

/**
 * Registers what to stop when the school is turned off (a live voyage's or
 * arena build's AbortController, from the task that starts it); returns the
 * function that unregisters it, to call when that work ends.
 */
export function registerAbort(fn: Abort): () => void {
  const entry: Abort = () => fn();
  aborts.add(entry);
  return () => {
    aborts.delete(entry);
  };
}

/**
 * The school was turned off: recorded, every live train paused now, and
 * every registered voyage or arena build aborted. An abort that throws never
 * stops the others.
 */
export function schoolOff(now: number = Date.now()): void {
  record('school.enabled', { on: false, at: new Date(now).toISOString() });
  void pauseAll(TURNED_OFF_REASON);
  // the graduates' server (ruling 26) stops too, a call in flight ending with an error
  void stopGraduates(false);
  for (const abort of [...aborts]) {
    try {
      abort();
    } catch (err) {
      console.error('palimpsest: stopping school work failed:', err);
    }
  }
}

/**
 * Stops the graduates' mlx server (ruling 26): at once when the school is
 * turned off, or drained first. A heavy train takes the machine with
 * `takeMachine` (trainer.ts) instead. Loaded on use (the market backend
 * reaches back into the school). Never throws.
 */
export async function stopGraduates(drain: boolean): Promise<void> {
  try {
    await (await import('../market/mlx.js')).stopServer({ drain });
  } catch (err) {
    console.error('palimpsest: the graduates\' server could not be stopped:', err);
  }
}

// patchSettings turning the switch off runs schoolOff, from the moment this module loads
setSchoolOffHook(schoolOff);

// ---------------------------------------------------------------- the nightly retrain

export interface SchoolOptions {
  /** Defaults to `TICK_MS`. */
  intervalMs?: number;
  /** The light gate; defaults to the trainer's (`gateNow`, or what `setGate` installed). */
  gate?: (kind: GateKind, now: number) => Promise<GateState>;
  /** Trains one net; defaults to `trainNet`. */
  train?: (net: NetName, now: number, deps: DatasetDeps) => Promise<TrainNetResult>;
  /** Each net's label count; defaults to `labelCounts`. */
  labels?: (now: number, deps: DatasetDeps) => Record<NetName, number>;
  /** The asks for autonomy; defaults to `askDue`. */
  ask?: (now: number) => Grant[];
  /** The acts under his grants, answering how many went through; defaults to `act`. */
  act?: (now: number | (() => number)) => Promise<number>;
  /** Resumes arena builds a gate loss paused (each behind the heavy gate); defaults to `resumeArenas`. */
  resume?: (now: number) => Promise<unknown>;
  /** Builds the easy exam tier's arenas a repo with a hard one lacks (Dec 18), behind the heavy gate; defaults to arenas.ts `buildEasyDue`. */
  easy?: (now: number) => Promise<unknown>;
  /** Sails tonight's voyage (behind the heavy gate, one at a time, resumed per run); defaults to `sailDue`. */
  sail?: (now: number) => Promise<unknown>;
  /** Trains or resumes the LoRA (behind the heavy gate) once the base model is downloaded; defaults to `trainLora`. */
  lora?: (now: number) => Promise<{ status: string }>;
  /** Plants and grades the night's lessons (Dec 10) before the LoRA, answering `waiting` when the gate or the night's time stopped them; defaults to arenas.ts `plantLessons`. */
  lessons?: (now: number) => Promise<{ status: string }>;
  /** Scores a trained adapter against its base on a sealed race and graduates it if it wins (ruling 25); defaults to `graduateDue`. */
  graduate?: (now: number) => Promise<unknown>;
  /**
   * The late race (Dec 23): once the night's LoRA is settled, an adapter due a race runs it the same night when
   * LATE_RACE_MS or more of the window is left; answers whether it raced. Defaults to lora.ts `dueAdapters`,
   * breeding.ts `windowEnd` and `raceNight`.
   */
  lateRace?: (now: number) => Promise<boolean>;
  /** Mines his repos' history for durability rows (offline, cached, bounded) before the labels are counted; defaults to `mineHistory`. */
  mine?: (now: number) => Promise<unknown>;
  /** Tonight's breeding (Stage 5) after the LoRA, answering `waiting` when a gate stopped it; defaults to breeding.ts `breedNight`. */
  breed?: (now: number) => Promise<{ status: string }>;
  /** Reports a bred night whose window has closed (Stage 5), before the gate; defaults to breeding.ts `reportDue`. */
  report?: (now: number) => Promise<unknown>;
  deps?: DatasetDeps;
}

export interface TickResult {
  /** Why nothing was trained, or null when the gate held and the pass ran. */
  reason: string | null;
  night: string | null;
  /** The pairs asked this tick (with the school on, before the gate). */
  asked: Grant[];
  /** How many acts under his grants went through this tick (after the asks, before the gate). */
  acted: number;
  /** The nets that recorded a new version, in order. */
  trained: NetName[];
  /** Every net tried this tick, in order, with what came of it. */
  results: TrainNetResult[];
}

export interface School {
  tick(now?: number): Promise<TickResult>;
  stop(): void;
}

/** The real labels the last recorded version of `net` was trained and scored on, or 0. */
function lastLabels(net: NetName): number {
  const last = versions(net).at(-1);
  return last ? last.rows.train + last.rows.heldOut + (last.rows.aside ?? 0) : 0;
}

function trainedTonight(net: NetName, night: string): boolean {
  return versions(net).some((v) => {
    const t = Date.parse(v.at);
    return Number.isFinite(t) && nightOf(t) === night;
  });
}

/** The window a late race needs left (Dec 23): Dec 20's easy race ran 22 minutes; an hour leaves room for a slow one. */
export const LATE_RACE_MS = 60 * 60_000;

/** The step a school pass is in now and since when (Dec 24): Dec 24's LoRA data build ran its test checks for hours
 * with nothing in the log, and looked like a hung tick. Read by GET /api/school; a step of five minutes or more is logged when it ends. */
let current: { step: string; since: string } | null = null;
export function tickStep(): { step: string; since: string } | null {
  return current ? { ...current } : null;
}
/** A step of this long or more is logged when it ends. */
export const STEP_LOG_MS = 5 * 60_000;

async function inStep<T>(step: string, fn: () => Promise<T>): Promise<T> {
  const began = Date.now();
  current = { step, since: new Date(began).toISOString() };
  try {
    return await fn();
  } finally {
    current = null;
    const ms = Date.now() - began;
    if (ms >= STEP_LOG_MS) console.log(`palimpsest: the school's ${step} step took ${Math.round(ms / 60_000)} min`);
  }
}

/** Starts the nightly retrain: `{ tick(), stop() }`. The interval is unref'd, so it never holds the engine open. */
export function startSchool(o: SchoolOptions = {}): School {
  const gate = o.gate ?? readGate;
  const train = o.train ?? trainNet;
  const labels = o.labels ?? labelCounts;
  const ask = o.ask ?? askDue;
  const act = o.act ?? actDue;
  const deps = o.deps ?? {};
  // loaded when first used: arenas.ts registers its builds' aborts here
  const resume = o.resume ?? (async (now: number) => (await import('./arenas.js')).resumeArenas(now));
  const easy = o.easy ?? (async (now: number) => (await import('./arenas.js')).buildEasyDue(now));
  // loaded when first used, like the arenas: voyages.ts registers its voyage's abort here
  const sail = o.sail ?? (async (now: number) => (await import('./voyages.js')).sailDue(now));
  // loaded when first used, like the voyages (lora.ts reaches back here through arenas.ts)
  // rotation.ts picks the night's base (Stage 3); until its first night, and whenever it picks A, it is `trainLora(now)` as before
  const lora = o.lora ?? (async (now: number) => (await import('./rotation.js')).trainNight(now));
  // breeding.ts races the first line's adapter as lora.ts's graduateDue did, and from Stage 5's first night a screened child when none is due
  const graduate = o.graduate ?? (async (now: number) => (await import('./breeding.js')).raceNight(now));
  const lateRace =
    o.lateRace ??
    (async (now: number) => {
      const { dueAdapters, loraRuns } = await import('./lora.js');
      const due = new Set(dueAdapters());
      if (due.size === 0) return false;
      // never a second race in a night (Sonnet review): an adapter the early race stopped or left partial waits for the next night
      const night = nightOf(now);
      if (loraRuns().some((r) => due.has(r.id) && (r.evaluations ?? []).some((e) => nightOf(Date.parse(e.at)) === night))) return false;
      const breeding = await import('./breeding.js');
      if (breeding.windowEnd(now) - now < LATE_RACE_MS) return false;
      await breeding.raceNight(now);
      return true;
    });
  const lessons = o.lessons ?? (async (now: number) => (await import('./arenas.js')).plantLessons(now));
  const breedStep = o.breed ?? (async (now: number) => (await import('./breeding.js')).breedNight(now));
  const report = o.report ?? (async (now: number) => (await import('./breeding.js')).reportDue(now));
  const mine = o.mine ?? (async (now: number) => (await import('./history-rows.js')).mineHistory(now));
  /** Nets tried tonight that came back thin or failed: not tried again until the next night. */
  const tried = new Set<string>();
  let busy = false;
  let stopped = false;
  /** The school's claim on the local slot (inside the window), held across a pass, or to the next tick while a market run ends. */
  let claim: (() => void) | null = null;
  const letGo = (): void => {
    claim?.();
    claim = null;
  };

  const skip = (reason: string, asked: Grant[] = [], acted = 0, night: string | null = null): TickResult => ({ reason, night, asked, acted, trained: [], results: [] });

  async function tick(nowIn?: number): Promise<TickResult> {
    const now = nowIn ?? Date.now();
    if (stopped) return skip('the Institute tick is stopped');
    if (!getSettings().school.enabled) {
      if (!busy) letGo();
      return skip('the Institute is off');
    }
    // The asks come first: they wait on no train and no gate, and an ask that fails never stops the retrain.
    let asked: Grant[] = [];
    try {
      asked = ask(now);
    } catch (err) {
      console.error('palimpsest: the school could not ask for autonomy:', err);
    }
    // Then the acts: each behind mayAct, read fresh; an act that throws never stops the retrain.
    let acted = 0;
    try {
      // a live tick gives the acts a clock read afresh per act; a test's fixed `now` is kept as it is
      acted = await act(nowIn === undefined ? Date.now : now);
    } catch (err) {
      console.error('palimpsest: the city could not act under his grants:', err);
    }
    // A bred night whose window closed is reported whatever the gate says, so the morning Brief has it.
    try {
      await report(now);
    } catch (err) {
      console.error('palimpsest: the school could not report its breeding:', err);
    }
    if (busy || liveTrains().length > 0) return skip('a train is already running', asked, acted);
    busy = true;
    // Inside the window, or during Train now, the school takes the local slot first: from here no new market local run starts
    // (a run in flight is waited for, never killed) until the pass ends. Outside both the school yields as before.
    letGo();
    if (schoolFirstForLocal(now)) claim = claimLocalForSchool();
    let holdClaim = false;
    try {
      const g = await gate('light', now);
      if (!g.ok) {
        // a market run in flight ends on its own; the slot then waits for the school's next tick
        holdClaim = g.reason === 'a local job is running';
        return skip(g.reason ?? 'the gate closed', asked, acted);
      }
      const night = nightOf(now);
      // The steps below each read the heavy gate when they begin, and the ones before them can run for hours: they get the time it is, not the time the pass began.
      const began = Date.now();
      const later = (): number => now + (Date.now() - began);
      for (const key of tried) if (!key.startsWith(`${night}\n`)) tried.delete(key);
      // His repos' settled history first, once a night (read from the mirrors as they are, never fetched): a failure trains on what is stored.
      const mineKey = `${night}\nmine`;
      if (!tried.has(mineKey)) {
        tried.add(mineKey);
        try {
          await inStep('mine', () => mine(now));
        } catch (err) {
          console.error('palimpsest: the school could not read his repos\' history:', err);
        }
      }
      const counts = labels(now, deps);
      const due = TRAIN_ORDER.filter((net) => {
        const n = counts[net] ?? 0;
        return n >= NEEDS && n > lastLabels(net) && !tried.has(`${night}\n${net}`) && !trainedTonight(net, night);
      });
      const out: TickResult = { reason: null, night, asked, acted, trained: [], results: [] };
      for (const net of due) {
        if (stopped || !getSettings().school.enabled) break;
        const r = await inStep(`net ${net}`, () => train(net, now, deps));
        out.results.push(r);
        // the gate or the switch stopped it: nothing is recorded, and it is tried again at a later tick tonight
        if (r.status === 'waiting' || r.status === 'stopped') break;
        tried.add(`${night}\n${net}`);
        if (r.status === 'trained') out.trained.push(net);
      }
      // A paused arena build goes on with its untried candidates (new ones are his click, or the easy tier's below).
      if (!stopped && getSettings().school.enabled) {
        try {
          await inStep('resume', () => resume(later()));
        } catch (err) {
          console.error('palimpsest: the school could not resume an arena build:', err);
        }
      }
      // First a trained adapter's sealed race against its base (ruling 25), once a night: it holds the
      // graduates' server behind the heavy gate, so it runs only when no train is live. It comes before the
      // LoRA (Dec 4): a bigger base's train can take most of the window, and a race that starts late is cut off
      // at 06:00 and spends a sealed use for nothing. An adapter trained tonight races the next night.
      const gradKey = `${night}\ngraduate`;
      if (!stopped && getSettings().school.enabled && getSettings().school.baseModelReady && liveTrains().length === 0 && !tried.has(gradKey)) {
        tried.add(gradKey);
        try {
          await inStep('race', () => graduate(later()));
        } catch (err) {
          console.error('palimpsest: the school could not score its adapter:', err);
        }
      }
      // Then the easy exam tier (Dec 18), with no click: an easy arena for each repo with a hard planted one and none
      // of its own, built behind the heavy gate once the night's race is done and no train is live. It comes before the
      // lessons and the LoRA (Dec 19): built after them, it waited on a LoRA that ran to the window's close, so no easy
      // arena was ever built, and only a LoRA whose data is built after an easy arena exists holds one out and is judged
      // on the easy tier. Nothing is due once one is built (two failed builds wait for a newer hard arena), so it costs a
      // night's window once per repo and no night key is needed; a build the gate pauses goes on here at a later tick.
      if (!stopped && getSettings().school.enabled && liveTrains().length === 0) {
        try {
          await inStep('easy', () => easy(later()));
        } catch (err) {
          console.error('palimpsest: the school could not build its easy arenas:', err);
        }
      }
      // Then the lessons (Dec 10), once a night and before the LoRA, whose data is built from them: a planted bug of
      // each built arena graded apart from every split. A gate, a train or the night's time that stops them is tried
      // again at a later tick; the LoRA does not wait for them.
      const lessonKey = `${night}\nlessons`;
      if (!stopped && getSettings().school.enabled && getSettings().school.baseModelReady && liveTrains().length === 0 && !tried.has(lessonKey)) {
        try {
          const r = await inStep('lessons', () => lessons(later()));
          if (r.status !== 'waiting') tried.add(lessonKey);
        } catch (err) {
          tried.add(lessonKey);
          console.error('palimpsest: the school could not plant its lessons:', err);
        }
      }
      // Then the LoRA (ruling 24), once he has downloaded the base and nothing else holds a train. A refusal
      // (too few examples), a failure or a finished LoRA is not tried again tonight; a gate or a pause is.
      const loraKey = `${night}\nlora`;
      if (!stopped && getSettings().school.enabled && getSettings().school.baseModelReady && liveTrains().length === 0 && !tried.has(loraKey)) {
        try {
          const r = await inStep('lora', () => lora(later()));
          if (r.status !== 'waiting' && r.status !== 'paused') tried.add(loraKey);
        } catch (err) {
          tried.add(loraKey);
          console.error('palimpsest: the school could not train its LoRA:', err);
        }
      }
      // Then the late race (Dec 23): the race above runs before the LoRA, so a LoRA trained tonight waited a whole
      // day to race. Once the night's LoRA is settled, an adapter due a race runs it now when an hour or more of the
      // window is left (a race that starts late is cut off at the close and spends a sealed use for nothing).
      const lateKey = `${night}\ngraduate-late`;
      if (!stopped && getSettings().school.enabled && getSettings().school.baseModelReady && tried.has(loraKey) && liveTrains().length === 0 && !tried.has(lateKey)) {
        tried.add(lateKey);
        try {
          await inStep('late race', () => lateRace(later()));
        } catch (err) {
          console.error('palimpsest: the school could not race its new adapter:', err);
        }
      }
      // Then tonight's breeding (Stage 5), once the night's LoRA is settled and nothing else holds a train: the plan
      // is written before its first step, and a gate that stops a step leaves the rest for a later tick tonight.
      const breedKey = `${night}\nbreed`;
      if (!stopped && getSettings().school.enabled && getSettings().school.baseModelReady && tried.has(loraKey) && liveTrains().length === 0 && !tried.has(breedKey)) {
        try {
          const r = await inStep('breed', () => breedStep(later()));
          if (r.status !== 'waiting') tried.add(breedKey);
        } catch (err) {
          tried.add(breedKey);
          console.error('palimpsest: the school could not breed:', err);
        }
      }
      // Last, a voyage (ruling 22): the unfinished one first, resumed where it stopped. It holds a
      // train while it sails, so later ticks find a train running and train no net meanwhile. It comes
      // after the LoRA and its sealed race (Dec 2): a voyage sails until the window closes, and while one
      // stood unfinished before them the LoRA was never reached from Nov 23 to Dec 2.
      // It waits for the night's LoRA and breeding to be settled (Dec 6): a voyage holds a train until the window
      // closes, so one that started while the LoRA was skipped (an arena build resumed in this same tick still held
      // its train when the LoRA looked) kept the night's base from training at all. With no base on disk there is
      // no LoRA to wait for.
      const settled = !getSettings().school.baseModelReady || (tried.has(loraKey) && tried.has(breedKey));
      if (!stopped && getSettings().school.enabled && settled) {
        try {
          await inStep('voyage', () => sail(later()));
        } catch (err) {
          console.error('palimpsest: the school could not sail a voyage:', err);
        }
      }
      return out;
    } finally {
      if (!holdClaim || stopped) letGo();
      busy = false;
    }
  }

  const timer = setInterval(() => {
    tick().catch((err) => console.error('palimpsest: the school tick failed:', err));
  }, o.intervalMs ?? TICK_MS);
  timer.unref?.();

  return {
    tick,
    stop() {
      stopped = true;
      if (!busy) letGo();
      clearInterval(timer);
    },
  };
}
