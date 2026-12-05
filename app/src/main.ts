import * as THREE from 'three';

import './ui/style.css';
import './ui/screens.css';
// The screens' design layer (redesign Stage 2), after the old sheets so the running head's rules win.
import './ui/os/index.css';
import './ui/inspector.css';

import type { Agent, District, FirmView, Job, Milestone, Quarter, Repo, SiteState, Tour, TourStop, TowerSpec } from '../../shared/types';
import { mondayMorning, tourWeekFor, weekOf } from '../../shared/tour';
import { benched } from '../../shared/market-rules';
import { setClusterCulling } from './city/batch';
import { homeKey } from './city/camera';
import { api } from './api';
import { syncHealth } from './health-sync';
import { coalesced } from './coalesce';
import { bandKey, campusPlate, type Plate } from './city/labels';
import { dropText } from './city/governor';
import { boardLabel, type BoardJob, type BoardSlot, JOBS_ROUTE, makeExchange } from './city/exchange';
import { EMPTY_LIFE, foldLifeEvent, lifeAfter, lifeVoyage, type CampusLifeView, type LifeState } from './city/campus/life';
import { foldSchoolEvent, schoolAfter, type ObservatoryState, type ObservatoryView } from './city/campus/observatory';
import { type KnownRepo, occupancy, takeRepoState } from './city/occupancy.js';
import { quarterCenterpieceSteps, quarterLooks } from './city/quarters';
import { createCity, type PickHit } from './city/scene';
import type { LotSummary } from './city/grid';
import type { MilestoneShow } from './city/milestones.js';
import { CAB_HALF_LEN, JUNCTION_BOX, type VehicleRef, type VehiclesView } from './city/vehicles.js';
import { signalAt } from './city/signals.js';
import type { AmbientView } from './city/ambient.js';
import { route, streetLine } from '../../shared/commute.js';
import type { Trip, TripReason } from '../../shared/types';
import { COURSE_FAR, towerCenterpiece, towerCenterpieceSteps, towerMaterials } from './city/tower/look';
import { firmMarkColor } from './city/tower/eras';
import { cleanText } from './ui/board';
import type { FigureView, PeopleView } from './city/people.js';
import { type SwatchPoint, swatchBoard } from './city/tower/swatches';
import { ambientBoard, type AmbientSwatchPoint } from './city/ambient-swatches';
import { towerTones } from './city/lots';
import { loadFigures } from './city/figures';
import { loadKits, registerFallbackKits } from './city/kits';
import { loadTrees } from './city/trees';
import { texturesSettled } from './city/materials';
import { type Look, lookFor, lookKey, pickLooks, VARIANTS } from './city/tower/variants';
import type { EngineEvent } from './api';
import { currentRoute, navigate, onRoute, type Place, type Route } from './router';
import { createInspector, ROOT_NAMES, type CampusInspectorView, type MarketNames } from './ui/inspector';
import { dossierBlock, startRide, type Ride, type RideState } from './city/ride';
import type { Dossier } from '../../shared/ride';
import { createDossierReader } from './city/dossier-reader';
import { redactLog } from './ui/detail';
import { startTour as startTourWalk, tourKeys, type TourFrame, type TourWalk } from './city/tour';
import { ridePlan } from '../../shared/ride.js';
import { layoutTower } from '../../shared/tower-layout.js';
import { crownFor } from '../../shared/silhouette.js';
import { createAgentPage } from './ui/agent';
import { createFirmPage } from './ui/firm';
import { createFirms } from './ui/firms';
import { createTreasury } from './ui/treasury';
import { createSchool, type SchoolRoute } from './ui/school';
import { campusPlateLine } from './ui/school-words';
import { createInspectionPage } from './ui/inspection';
import { createJobPage } from './ui/job';
import { createJobs } from './ui/jobs';
import { createRunPage } from './ui/run';
import { createDistrictPage } from './ui/repo';
import { createAuditPage } from './ui/audit';
import { createBrief, NO_TOUR } from './ui/brief';
import { emptyMorning } from './ui/brief-words';
import { createRepos } from './ui/repos';
import { createNotices } from './ui/notices';
import { createRunhead } from './ui/runhead';
import { createSettings } from './ui/settings';
import type { GalleryKind } from './ui/os/gallery';
import type { OsCity } from './ui/os/pins';
import { parseSubject, subjectKey } from './ui/os/subject';

/** A vehicle as the debug handle reports it. */
interface VehicleProbe {
  id: string;
  kind: string;
  position: number[];
  heading: number;
  speed: number;
  floorY: number;
  phase: string;
}
const probe = (r: VehicleRef): VehicleProbe => ({ id: r.id, kind: r.kind, position: r.position(), heading: r.heading(), speed: r.speed(), floorY: r.floorY(), phase: r.phase() });

interface DebugHandle {
  ready: boolean;
  districts: number;
  /** Scaffolds standing at analyzing sites. */
  sites: number;
  /** Districts built since load: a refresh rebuilds only what changed. */
  builds: number;
  lastPick: PickHit | null;
  /** What the last double-click travelled to: a pick's kind, or 'ground'. */
  lastTravel: string | null;
  /** What the view looks at now (the orbit's centre). */
  cameraTarget(): number[];
  /** Whether the keys are moving the view, or a double-click's travel is under way. */
  moving(): { keys: boolean; travel: boolean };
  /** Opens the inspector on a repo's tower, as clicking its plate does. */
  inspect(repo: string): void;
  /** Opens an agent's page and comes to its tower, as clicking the tower does. */
  openAgent(agentId: string): void;
  highlight: { repo: string; floorId: string } | null;
  /** The inspector's calls to the city, in order: select, fly, ride and close, each with whether it named a floor, the last 200 (its contract, tools/fixtures/inspector-act-calls.json). */
  inspectorCalls: Array<[string, boolean]>;
  view(eye: number[], target: number[]): void;
  camera(): number[];
  /** Glides back to the home framing, as the H key does. */
  home(): void;
  /** How many frame hooks the city runs after its plates (City.onFrame): 0 while no screen pins the city. */
  frameHooks(): number;
  /** The view's limits now, as eased this frame. */
  limits(): ReturnType<ReturnType<typeof createCity>['limits']>;
  /** Multiplies the home haze by k (the clear-air still, tools/capture.ts and tools/perf.ts overview-clear at 0.4); null restores the default. */
  haze(k: number | null): void;
  /** Draws (true) or leaves out (false) the stone's far coursing line (look.ts COURSE_FAR), for the UI check's before and after. */
  coursing(on: boolean): void;
  /** Where a world point lands on screen, in normalised device coordinates (y up, the frame is -1 to 1). */
  project(p: number[]): number[];
  /** Each milestone as the city shows it now (milestones.ts), by id. */
  milestones(): Array<MilestoneShow & { id: string }>;
  /** Hides or shows the ribbons (tests: the band read against the frame without it). */
  ribbons(on: boolean): void;
  /** Hides or shows every tree (tests: the crowns read against the frame without them). */
  trees(on: boolean): void;
  /** The trees as planted: every spot, and how many draw at each level now. */
  treeCounts(): { spots: number; trees: number; near: number; far: number };
  /** Where every tree stands (tools/perf.ts frames the street trees from them). */
  treeSpots(): Array<{ x: number; y: number; z: number; species: string; size: number }>;
  /** The university as it stands (campus/index.ts): its origin and the later buildings' anchors, or null before the engine took the plot. */
  campus(): { origin: { x: number; z: number }; anchors: Record<'library' | 'clock' | 'dome' | 'gate', number[]> } | null;
  /** Holds the campus clock tower at a moment (ms since the epoch), for the clock still; null frees it. */
  campusClock(ms: number | null): void;
  /** Tells the city the school's state (the observatory opens while the nets train, its plate lit while the master is trusted), as the ledger would; null gives the ledger's back. */
  school(s: ObservatoryState | null): void;
  /** The observatory as it shows now, or null before the campus stands. */
  observatory(): ObservatoryView | null;
  /** Tells the city the campus's life (the voyage sailing, the nets, the graduates) in place of the ledger's; null gives the ledger's back. */
  life(s: LifeState | null): void;
  /** The campus's life as it shows now: the bays' light, the live voyage, the students; null before the campus stands. */
  campusLife(): CampusLifeView | null;
  /** Opens the inspector on the university, as clicking the library does. */
  inspectCampus(): void;
  /** Stands these milestones in place of the engine's for a capture (the finial on a tower of its own), or the engine's again with null. */
  stageMilestones(ms: Milestone[] | null): void;
  precompile(): Promise<void>;
  stats(): { calls: number; triangles: number };
  /** The geometries and textures on the GPU now (renderer.info.memory; the UI test's disconnect check). */
  memory(): { geometries: number; textures: number };
  /** Rebuilds waiting to run a step at a time (batch.ts scheduleRemerge), and a quarter rebuild waiting out its debounce. */
  rebuilding(): number;
  /** How many floors the tower drawn for a repo now has, or -1 (the UI test: the plates follow what is drawn). */
  drawnFloors(repo: string): number;
  /** The longest single rebuild step since last asked (the UI test: no step may stall a frame). */
  longestStep(): { key: string; ms: number };
  /** Starts (true) or ends (false) a per-frame trace of the city's own work, returning the last one (perf diagnosis). */
  trace(on: boolean): ReturnType<ReturnType<typeof createCity>['trace']>;
  /** Batch culling by cluster on or off (Task 12; off draws every batch whole, as before it), for a before-and-after measure. */
  cull(on: boolean): void;
  /** The next frame's draw calls and triangles by subsystem and pass, the shadow map redrawn in it. */
  breakdown(detail?: boolean): ReturnType<ReturnType<typeof createCity>['breakdown']>;
  /** The share of a breakdown root's projected area the city leaves visible from where the camera stands (an ID pass; Phase 5 Task 10). */
  visibleShare(key: 'campus'): Promise<number>;
  /** Each pixel's distance from the eye in metres, row-major from the top at a small size (0 for sky; Phase 5 Task 15a). */
  distances(): ReturnType<ReturnType<typeof createCity>['distances']>;
  /** Frame times as the page draws them: start() begins a log, stop() ends it and returns each frame's time in ms (perf, frameStats). */
  frameLog: { start(): void; stop(): number[] };
  /** The river's lanterns, its static draw calls and whether its water drew since last asked. */
  river(): { lamps: number; meshes: number; triangles: number; drewWater: boolean; steps: number; colourScale: number };
  /** The transit network: what of it draws from this camera, and how many stops, stations, poles, bents, pylons and ranks stand. */
  transit(): ReturnType<ReturnType<typeof createCity>['transit']>;
  /** The vehicles: how many run, and what of them draws from this camera (null before the network is laid). */
  vehicles(): VehiclesView | null;
  /** Holds or releases the vehicles' clock, or moves it on (captures and tests). */
  vehicleHold(on: boolean): void;
  vehicleSkip(seconds: number): void;
  vehicleLodShift(metres: number): void;
  /** Moves the clock on until a vehicle of the kind stands at a stop (the one nearest `near`): where it stands and which way it faces. */
  vehicleStage(kind: 'tram' | 'rail' | 'pod' | 'ferry', near?: number[]): VehicleProbe | null;
  /** Rides a synthetic trip from one point to another: each leg's vehicle (a cab summoned for a cab leg), and when it boards and alights. */
  vehicleTrip(from: number[], to: number[]): Array<{ mode: string; id: string | null; boardsIn: number; alightsIn: number }>;
  /** Moves the vehicles' clock on until each condition holds (a vehicle of a kind near a point, moving if asked). */
  vehicleSeek(conds: Array<{ kind: 'tram' | 'rail' | 'pod' | 'ferry'; near: number[]; radius: number; moving?: number }>, horizon?: number): boolean;
  /** A vehicle by id, as it stands now. */
  vehicle(id: string): VehicleProbe | null;
  /**
   * The persona cabs standing at a red light now: each with the junction it
   * waits at and how many cars stand behind it in its lane within 30 m
   * (captures: the junction-signal still).
   */
  /** Shows or hides the vehicles (the tram-home check compares the frame with and without them). */
  vehicleShow(on: boolean): void;
  /** The signal heads at the junctions: how many stand and how many draw near the eye. */
  signalHeads(): { heads: number; drawn: number };
  cabsAtRed(): Array<{ id: string; position: number[]; heading: number; junction: number[]; behind: number }>;
  /** Every vehicle of a kind, as each stands now. */
  vehicleKinds(kind: 'tram' | 'rail' | 'pod' | 'ferry' | 'cab'): VehicleProbe[];
  /** A stand-in rider at a point facing a heading, or none. */
  vehicleRider(at: number[] | null, heading?: number): void;
  /** The personas (people.ts): how many figures, and what of them draws from this camera (null before the network is laid). */
  people(): PeopleView | null;
  /** An agent's figure as it stands now, or null. */
  person(agentId: string): FigureView | null;
  /** Every figure as it stands now. */
  persons(): FigureView[];
  /** Sends an agent's figure on a synthetic trip from one point to another, routed over the network (captures and the UI test); `reason` as a real trip's, `job` by default. */
  peopleTrip(agentId: string, from: number[], to: number[], reason?: TripReason): string | null;
  /** Holds or releases the people's and the vehicles' clocks together, or moves both on (captures and tests). */
  peopleHold(on: boolean): void;
  peopleSkip(seconds: number): void;
  /** Holds the lanterns lit or dark for a capture, or follows the hour again with null. */
  peopleLantern(on: boolean | null): void;
  /** Follows an agent's figure as the agent page's Follow button and the F key do; null lets go. */
  follow(agentId: string | null): void;
  following(): string | null;
  /** The ambient traffic and crowd: how many, and what of them draws from this camera (null before the network is laid). */
  ambient(): AmbientView | null;
  /** Holds the ambient density at n (0 to 1), or follows the hour again with null. */
  ambientDensity(n: number | null): number | null;
  /** Holds or releases the ambient clock, or moves it on (captures and tests). */
  ambientHold(on: boolean): void;
  ambientSkip(seconds: number): void;
  /** Junctions near a point with cars standing at their lines, the most first: where, and how many (captures). */
  ambientQueues(near: number[], radius: number): Array<{ x: number; z: number; held: number }>;
  /** The quality the city draws at now (medium after an automatic drop). */
  quality(): 'high' | 'medium';
  /** Steps down to medium as the automatic drop does (tests). */
  dropQuality(): void;
  /** The notices showing, joined newest first, or '' when none shows. */
  notice(): string;
  /** Every notice the column keeps, newest first, shown or faded. */
  notices(): string[];
  /** Puts a line in the running head, as the city does for what it did by itself (the UI test). */
  /** Adds a notice as the city would; with a key it replaces the notice that has that key. */
  say(text: string, key?: string): void;
  /** Plazas paved (the civic plaza included) and ambient buildings standing. */
  plots(): { plazas: number; buildings: number };
  /** The ambient lots standing within `r` of a point, as built now (the perf and UI tools' framing). */
  ambientLots(x: number, z: number, r: number): LotSummary[];
  /**
   * For captures that check a material against the datum and the Claude
   * amber: rebuilds a repo's tower with the named variants (ids from
   * variants.ts) and, if given, its datum after that many floors. Never
   * written anywhere; a reload restores the real look.
   */
  restyle(repo: string, ids: string[], datumIndex?: number): void;
  /**
   * For the `swatches` capture shot: floats one short tower per variant at
   * the overview's distance and bearing, moves the camera onto them, and
   * returns where each one's sunlit and shaded face sit on screen.
   */
  swatchBoard(): Promise<SwatchPoint[]>;
  /**
   * Stands agent towers at the spots given, each in its firm's look, the
   * ground under them cleared like a plot (captures and the UI test, for
   * towers grown past their real heights; reload to clear).
   */
  agentBoard(towers: TowerSpec[], spots: Array<{ x: number; z: number }>): Promise<void>;
  /** Takes the agent board down again, its towers disposed. */
  clearAgentBoard(): void;
  /** Sets parts of a floor's dossier by hand (captures and the UI test: a README claim, the economy merging no proposal; a plan with markup). */
  stageDossier(floorId: string, patch: Partial<Dossier>): boolean;
  /** Starts the week's tour (as T does), resolving whether it walks. */
  tourStart(week?: string): Promise<boolean>;
  /** The tour walking now, or null; its clock held or set (tests and captures). */
  tour(): { t: number; length: number; index: number; caption: string | null; dwelling: boolean } | null;
  tourHold(on: boolean): void;
  tourSeek(t: number): void;
  /** Stands the ambient tone board in the city's light and returns where to read each tone (captures only; reload to clear). */
  ambientBoard(): Promise<AmbientSwatchPoint[]>;
  /** Firms' quarters standing in the city. */
  quarters: number;
  /** The page the last agent or firm pick opened (its hash), until those pages exist (Task 38). */
  opened: string;
  /** Where an agent's tower stands: its centre and height, or null. */
  agentFrame(agentId: string): { center: number[]; width: number; height: number } | null;
  /**
   * For captures only: shows a firm's quarter as it stands between its
   * bankruptcy and the sale of its towers, every tower of its own dark.
   * Never written anywhere; `on` false (or the firm's real sale) clears it,
   * and a reload restores the real state.
   */
  darkQuarter(firmId: string, on?: boolean): void;
  /**
   * A firm's quarter as the city shows it now (Task 28): its plate, its
   * court's lamps, and each tower's light, scaffold, phase, root and firm.
   */
  quarterShow(firmId: string): { plate: string; court: number; settled: boolean; towers: Array<{ agentId: string; lit: number; scaffold: number; phase: string; root: string; firmId: string }> } | null;
  /** The exchange's tote board as it shows now, and whether its fountain runs. */
  exchange(): { slots: BoardSlot[]; running: boolean } | null;
  /** The job site on a repo's tower as the city shows it (crane, frame, arc), or null. */
  site(repo: string): ReturnType<ReturnType<typeof createCity>['site']>;
  /** Every job site the page knows, as the engine last sent it. */
  liveSites(): SiteState[];
  /** Rides up a tower (a repo, or `agent:<id>`) as Ride up and R do; null steps off as Escape does. False when it cannot. */
  ride(key: string | null): boolean;
  /** The ride under way, or null. */
  riding(): RideState | null;
  /** Holds the ride's clock, or sets it (captures). */
  rideHold(on: boolean): void;
  /** The lens as it stands (post.ts): its close mode, how far on, the subject's distance, the focus aimed at, the background's blur. */
  lens(): ReturnType<ReturnType<typeof createCity>['lens']>;
  /** Holds the lens in a close mode for a staged still; undefined gives the camera's own back (tools/perf.ts). */
  lensAs(mode: 'ride' | 'follow' | 'tour' | 'inspect' | null | undefined): void;
  rideSeek(t: number): void;
  /** Hides or shows the sites' drawing, to measure what they cost (tests). */
  showSites(on: boolean): void;
  /** Shows one kind of the screens layer's gallery over the city (tools/os-stills.ts), loading it on first use; null takes it down. */
  osGallery(kind: GalleryKind | null): void;
  /** Whether the city is held still now (terminal mode, Task 12). */
  cityHeld(): boolean;
  /** How many frames the city has drawn: a held city's count stands still (Task 18's ui-test). */
  framesDrawn(): number;
}

declare global {
  interface Window {
    __palimpsest?: DebugHandle;
  }
}

/** Events that change what stands in the city: a new tower, a failed one, a restyle, a district leaving, or a floor laid, lit, scarred or taken down by the market. */
const REFRESH_ON = new Set([
  'repo.connected',
  'repo.analyzed',
  'repo.error',
  'repo.patched',
  'repo.disconnected',
  'floor.laid',
  'floor.lit',
  'floor.scarred',
  'floor.removed',
  'merge.reverted',
  'firm.bankrupt',
  'tower.sold',
  'agent.hired',
  'agent.retired',
  'firm.founded',
  'firm.dissolved',
]);
/**
 * Events that change the names on the market's floors (who works where, and which runs have reports) and
 * the firms' plates (how many agents, how many credits).
 */
const NAMES_ON = new Set(['agent.hired', 'agent.retired', 'firm.founded', 'firm.dissolved', 'firm.bankrupt', 'tower.sold', 'inspection.done', 'run.ended', 'merge.detected', 'floor.lit', 'report.written']);
/** Events after which the job sites are read afresh: a run starting or ending, or a floor laid, lit or taken down under one. */
const LIVE_ON = new Set(['run.started', 'run.ended', 'floor.laid', 'floor.lit', 'floor.removed', 'floor.scarred', 'merge.detected', 'trip.started', 'trip.ended']);
/** Events that change what the exchange's tote board shows: a job posted or moved on, a bid placed or declined. */
const BOARD_ON = new Set(['job.posted', 'job.proposed', 'job.changed', 'job.awarded', 'bid.placed', 'bid.satOut']);

/** What the plate under an analyzing site says for each step of the engine's analysis. */
const STEP_TEXT: Record<string, string> = {
  mirror: 'Cloning history',
  log: 'Reading history',
  prs: 'Reading pull requests',
  floors: 'Laying out floors',
};

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What a firm's plate and plinth show of it, for telling when they change. */
const plateOf = (f: FirmView): string => `${f.id}|${f.name}|${Math.round(f.balance)}|${f.status}|${f.agents.filter((a) => !a.retired).length}`;

/**
 * Whether the empty morning's line is still to be said today: once a local
 * day at most, whatever the engine's own record says (a fresh home answers
 * "first open" on every launch). Kept in this window's storage; without it
 * the line is said, as before.
 */
function emptyMorningDue(day: string): boolean {
  try {
    if (localStorage.getItem('palimpsest:empty-morning') === day) return false;
    localStorage.setItem('palimpsest:empty-morning', day);
  } catch {
    /* no storage: say it */
  }
  return true;
}

async function main(): Promise<void> {
  const host = document.getElementById('city');
  const veil = document.getElementById('veil');
  if (!host) throw new Error('missing #city');

  // The running head stands first, so the notices the city makes while it loads have their line in it.
  const runhead = createRunhead(document.body);
  const notice = createNotices(runhead.el);
  // The brief is asked for first, while the kits and the city load: on the day's first open it is recorded
  // (Decision 8, empty morning or not) and, when it carries an item, it draws over the veil (Decision 2).
  const briefOpened = api.brief().then(
    async (b) => (b.firstOpen ? { brief: await api.openBrief(), first: true } : { brief: b, first: false }),
    () => null,
  );
  // The Blender-authored kits (masonry courses, crowns, roof pieces) load before anything is built from them.
  // Missing or corrupt, the city stands on plain stand-ins and says so, rather than going blank.
  /** Each firm's slot, which picks the colour of its mark on the floors it earned. */
  const firmSlots = new Map<string, number>();
  let firmsKey = '';
  const takeFirms = (firms: Array<{ id: string; slot: number }>): boolean => {
    for (const f of firms) firmSlots.set(f.id, f.slot);
    const key = [...firmSlots].sort().map(([id, slot]) => `${id}:${slot}`).join(',');
    const changed = key !== firmsKey;
    firmsKey = key;
    return changed;
  };
  /**
   * The firms as the city opens: their names key the quarters' builds
   * (quarterKey), so the first build has them and the names read after it
   * (readNames) find nothing changed, rather than building every quarter twice
   * before the first frame (Task 14).
   */
  let firstFirms: FirmView[] = [];
  const [settingsQuality] = await Promise.all([
    api.settings().then(
      (s) => s.quality,
      () => 'high' as const,
    ),
    api.firms().then((firms) => {
      firstFirms = firms;
      return takeFirms(firms);
    }, () => false),
    loadKits().catch((err: unknown) => {
      console.warn('the architecture kits did not load; building from plain stand-ins', err);
      registerFallbackKits();
      notice.add('The architecture kits did not load (kits/kits.glb is missing or damaged), so the city is built from plain blocks. Reinstalling Palimpsest restores them.');
    }),
    // Without the modelled figures the people stand as plain figures; the city is whole either way.
    loadFigures().catch((err: unknown) => console.warn('the figures did not load; the people stand as plain figures', err)),
    // Without the modelled trees each species stands as a plain crown of cards (trees.ts fallbackTree).
    loadTrees().catch((err: unknown) => console.warn('the trees did not load; they stand as plain crowns', err)),
  ]);
  /** The quality towers are built at: Settings' choice, until the city steps down by itself. */
  let quality: 'high' | 'medium' = settingsQuality;
  // Captures and the UI test hold the quality still with ?fixed-quality, so a slow headless frame never changes a shot.
  const autoQuality = !new URLSearchParams(location.search).has('fixed-quality');
  /**
   * Each tower's materials, picked over every repo that holds a slot,
   * connected or not, so neighbouring towers differ and a tower keeps its
   * look while a neighbour is switched off. Filled in by place().
   */
  let looks = new Map<string, Look>();
  /** Debug restyles (captures only): a look and a datum height per repo. */
  const restyled = new Map<string, { look: Look; datumIndex?: number }>();
  const lookOf = (d: District): Look => restyled.get(d.repo)?.look ?? looks.get(d.repo) ?? lookFor(d.repo);
  const city = createCity(host, {
    quality,
    autoQuality,
    makeDistrictCenterpiece: (d) => towerCenterpieceSteps(d, quality, lookOf(d), { firmSlots }),
    centerpieceKey: (d) => `${lookKey(lookOf(d))}|${quality}|${d.tower.floors.some((f) => f.earned) ? firmsKey : ''}`,
    districtTones: (d) => towerTones(lookOf(d)),
    makeQuarterCenterpiece: (q) => {
      const looks = quarterLooks(q);
      return quarterCenterpieceSteps(q, quality, (t) => looks.get(t.id) ?? lookFor(t.firmId ?? q.firmId), {
        name: firmViews.get(q.firmId)?.name ?? q.firmId,
        firmSlots,
        materials: towerMaterials,
      });
    },
    quarterKey: (q) => `${firmViews.get(q.firmId)?.name ?? ''}|${quality}|${firmsKey}`,
    // The civic exchange in the city's own pale limestone and granite.
    makeExchange: (q, campanile) => makeExchange(q, { materials: towerMaterials(lookFor('civic:exchange')), campanile }),
    // The skyline's mast and finial in the city's galvanised steel and polished bronze.
    milestoneMaterials: towerMaterials(lookFor('civic:exchange')),
    // The university's halls light their windows in the same glass as every tower.
    campusMaterials: towerMaterials(lookFor('civic:exchange')),
    // A firm's ribbon in its own mark colour, as its floors' marks are.
    firmColour: (firmId) => firmMarkColor(firmId, firmSlots),
    describeTrip: (trip, agent) => describeTrip(trip, agent),
    // A persona's coat: its firm's mark colour, as wool rather than painted metal.
    coatOf: (agent) => {
      const c = firmMarkColor(agent.firmId, firmSlots);
      return [c.r * 0.42, c.g * 0.42, c.b * 0.42];
    },
  });
  /**
   * The city as the screens' pins and lock-ons see it (screens redesign Task 10): built once, and handed to every
   * screen that pins the city (the gallery now, the Brief in Task 17).
   */
  const osCity: OsCity = {
    camera: city.camera,
    // A pin's subject (subject.ts): a district, one of its floors, a firm's tallest tower or an agent's, or a campus
    // building. A key that names nothing has no frame, so it gets no pin. The campus never gets a quiet pin.
    frameOf: (at) => {
      const s = parseSubject(at);
      if (!s) return null;
      switch (s.kind) {
        case 'repo':
          return city.towerFrame(s.repo);
        case 'floor':
          return city.floorFrame(s.repo, s.floorId);
        case 'firm':
          return city.firmFrame(s.firmId);
        case 'agent':
          return city.agentFrame(s.agentId);
        case 'campus':
          return city.campusFrame(s.part);
      }
    },
    onFrame: (fn) => city.onFrame(fn),
    standing: () => city.districts().map((repo) => subjectKey({ kind: 'repo', repo })),
    hold: (on) => city.hold(on),
  };
  // The palette's lock (stage 4 Task 10): the highlighted row's subject in this same city.
  runhead.setCity(osCity);

  /**
   * A log of frame times, one requestAnimationFrame callback to the next, for
   * the perf tool's frame rate and hitch counts. Nothing runs until start().
   */
  function frameLog(): { start(): void; stop(): number[] } {
    let times: number[] | null = null;
    let last = 0;
    let id = 0;
    const tick = (now: number): void => {
      if (!times) return;
      times.push(now - last);
      last = now;
      id = requestAnimationFrame(tick);
    };
    return {
      start() {
        cancelAnimationFrame(id);
        times = [];
        // The first callback only sets the clock: the time before it is not a frame.
        id = requestAnimationFrame((now) => {
          last = now;
          id = requestAnimationFrame(tick);
        });
      },
      stop() {
        cancelAnimationFrame(id);
        const out = times ?? [];
        times = null;
        return out;
      },
    };
  }

  /** The agent board standing now (captures and the UI test), and how to take it down. */
  let agentBoardDown: (() => void) | null = null;
  function clearAgentBoard(): void {
    agentBoardDown?.();
    agentBoardDown = null;
  }
  /** The gallery standing now, and which ask raised it (a later ask wins over a load still in flight). */
  let galleryDown: (() => void) | null = null;
  let galleryAsk = 0;
  const debug: DebugHandle = {
    ready: false,
    osGallery: (kind) => {
      galleryDown?.();
      galleryDown = null;
      const ask = ++galleryAsk;
      if (!kind) return;
      void import('./ui/os/gallery').then((m) => {
        if (ask === galleryAsk) galleryDown = m.mountGallery(document.body, kind, osCity);
      });
    },
    cityHeld: () => city.held(),
    framesDrawn: () => city.framesDrawn(),
    quarters: 0,
    opened: '',
    frameHooks: () => city.frameHooks(),
    agentFrame: (id) => {
      const f = city.agentFrame(id);
      return f ? { center: f.center.toArray(), width: f.width, height: f.height } : null;
    },
    site: (repo) => city.site(repo),
    liveSites: () => [...liveSites.values()],
    ride: (key) => {
      if (key === null) {
        ride?.stop();
        return true;
      }
      return rideUp(key);
    },
    riding: () => ride?.state() ?? null,
    rideHold: (on) => ride?.hold(on),
    lens: () => city.lens(),
    lensAs: (mode) => city.lensAs(mode),
    rideSeek: (t) => ride?.seek(t),
    showSites: (on) => city.showSites(on),
    exchange() {
      const ex = city.exchange();
      return ex ? { slots: ex.slots(), running: ex.fountainRunning() } : null;
    },
    darkQuarter(firmId, on = true) {
      if (!on) {
        darkened.delete(firmId);
        place();
        return;
      }
      // As a live bankruptcy shows: the windows going out over two seconds.
      darkened.add(firmId);
      city.quarterEvent({ kind: 'bankrupt', firmId });
      place();
    },
    quarterShow(firmId) {
      const q = city.quarterShows().get(firmId);
      if (!q) return null;
      return {
        plate: q.plate,
        court: q.court,
        settled: q.settled,
        towers: q.towers.map((t) => ({ agentId: t.spec.agentId ?? '', lit: t.lit, scaffold: t.scaffold, phase: t.phase, root: t.spec.root, firmId: t.spec.firmId ?? firmId })),
      };
    },
    districts: 0,
    sites: 0,
    builds: 0,
    lastPick: null,
    lastTravel: null,
    cameraTarget: () => city.viewTarget().toArray(),
    moving: () => city.moving(),
    inspect: (repo) => inspect(repo, null),
    openAgent: (agentId) => openAgent(agentId),
    highlight: null,
    inspectorCalls: [],
    view: (e, t) => city.view(new THREE.Vector3(e[0], e[1], e[2]), new THREE.Vector3(t[0], t[1], t[2])),
    camera: () => city.camera.position.toArray(),
    home: () => city.home(),
    limits: () => city.limits(),
    haze: (k) => city.haze(k),
    coursing: (on) => {
      COURSE_FAR.value = on ? 1 : 0;
    },
    project: (p) => new THREE.Vector3(p[0], p[1], p[2]).project(city.camera).toArray(),
    precompile: () => city.precompile(),
    stats: () => city.stats(),
    memory: () => city.memory(),
    rebuilding: () => city.rebuilding(),
    drawnFloors: (repo) => city.drawnFloors(repo),
    longestStep: () => city.longestStep(),
    trace: (on) => city.trace(on),
    cull: (on) => setClusterCulling(on),
    breakdown: (detail) => city.breakdown(detail),
    visibleShare: (key) => city.visibleShare(key),
    distances: () => city.distances(),
    frameLog: frameLog(),
    river: () => city.river(),
    transit: () => city.transit(),
    vehicles: () => city.vehicles()?.view(city.camera) ?? null,
    ambient: () => city.ambient()?.view(city.camera) ?? null,
    ambientDensity: (n) => city.ambientDensity(n),
    ambientHold: (on) => city.ambient()?.hold(on),
    ambientSkip: (s) => city.ambient()?.skip(s),
    ambientQueues(near, radius) {
      const held = new Map<string, number>();
      for (const c of city.ambient()?.cars() ?? []) {
        if (c.speed > 0.3 || c.junction) continue;
        const to = c.lane.split('>')[1];
        held.set(to, (held.get(to) ?? 0) + 1);
      }
      return [...held.entries()]
        .map(([k, n]) => {
          const [x, z] = k.split(',').map(Number);
          return { x, z, held: n };
        })
        .filter((j) => Math.hypot(j.x - near[0], j.z - near[1]) < radius)
        .sort((a, b) => b.held - a.held);
    },
    vehicleHold: (on) => city.vehicles()?.hold(on),
    vehicleSkip: (s) => city.vehicles()?.skip(s),
    vehicleLodShift: (m) => city.vehicles()?.lodShift(m),
    vehicleStage(kind, near) {
      const r = city.vehicles()?.stage(kind, near ? { x: near[0], z: near[1] } : undefined);
      return r ? probe(r) : null;
    },
    vehicleTrip(from, to) {
      const v = city.vehicles();
      const net = city.transitNetwork();
      if (!v || !net) return [];
      const legs = route({ x: from[0], z: from[1] }, { x: to[0], z: to[1] }, net);
      const trip: Trip = { id: `probe:${++probeSeq}`, agentId: 'probe', firmId: 'probe', reason: 'home', jobId: null, from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, legs, startedAt: new Date().toISOString(), ms: 0, endedAt: null };
      return legs.map((l, i) => {
        if (l.mode === 'walk') return { mode: l.mode, id: null, boardsIn: 0, alightsIn: 0 };
        if (l.mode === 'cab') {
          const cab = v.summonCab(trip, i);
          return { mode: l.mode, id: cab.id, boardsIn: cab.arrivesIn({ x: l.path[0][0], z: l.path[0][2] }), alightsIn: Infinity };
        }
        const ride = v.board(trip, i);
        return { mode: l.mode, id: ride?.id ?? null, boardsIn: ride?.boardsIn() ?? -1, alightsIn: ride?.alightsIn() ?? -1 };
      });
    },
    vehicleSeek: (conds, horizon) => city.vehicles()?.seek(conds.map((c) => ({ ...c, near: { x: c.near[0], z: c.near[1] } })), horizon) ?? false,
    vehicleKinds(kind: 'tram' | 'rail' | 'pod' | 'ferry' | 'cab') {
      return city.vehicles()?.vehicles(kind).map(probe) ?? [];
    },
    vehicle(id) {
      const v = city.vehicles();
      if (!v) return null;
      for (const k of ['tram', 'rail', 'pod', 'ferry', 'cab'] as const) {
        const r = v.vehicles(k).find((x) => x.id === id);
        if (r) return probe(r);
      }
      return null;
    },
    vehicleRider: (at, heading) => city.vehicles()?.rider(at ? [at[0], at[1], at[2]] : null, heading),
    signalHeads: () => city.signalHeads(),
    vehicleShow(on) {
      const v = city.vehicles();
      if (v) v.group.visible = on;
    },
    cabsAtRed() {
      const v = city.vehicles();
      const a = city.ambient();
      if (!v || !a) return [];
      const lights = a.signals();
      const cars = a.cars();
      const out: Array<{ id: string; position: number[]; heading: number; junction: number[]; behind: number }> = [];
      for (const c of v.vehicles('cab')) {
        const ph = c.phase();
        if ((ph !== 'to-pickup' && ph !== 'carrying' && ph !== 'returning') || c.speed() > 0.05) continue;
        const p = c.position();
        const h = c.heading();
        const fx = Math.cos(h);
        const fz = Math.sin(h);
        // Its nose just short of a signalled junction's box.
        const ax = p[0] + fx * (CAB_HALF_LEN + 2);
        const az = p[2] + fz * (CAB_HALF_LEN + 2);
        const jx = streetLine(ax);
        const jz = streetLine(az);
        const j = Math.abs(ax - jx) < JUNCTION_BOX && Math.abs(az - jz) < JUNCTION_BOX ? lights.at(jx, jz) : null;
        if (!j || signalAt(j, lights.now(), Math.abs(fx) >= Math.abs(fz) ? 'x' : 'z') !== 'stop') continue;
        let behind = 0;
        for (const car of cars) {
          const rx = car.x - p[0];
          const rz = car.z - p[2];
          const along = rx * fx + rz * fz;
          if (along > -2 || along < -30 || Math.abs(-rx * fz + rz * fx) > 1.6) continue;
          behind++;
        }
        out.push({ id: c.id, position: p, heading: h, junction: [jx, jz], behind });
      }
      return out.sort((x, y) => y.behind - x.behind);
    },
    people: () => city.people()?.view(city.camera) ?? null,
    person: (id) => city.people()?.figures().find((f) => f.agentId === id) ?? null,
    persons: () => city.people()?.figures() ?? [],
    peopleTrip(agentId, from, to, reason = 'job') {
      const net = city.transitNetwork();
      const agent = agentsAll().find((a) => a.id === agentId);
      if (!net || !agent) return null;
      const legs = route({ x: from[0], z: from[1] }, { x: to[0], z: to[1] }, net);
      const trip: Trip = { id: `probe:${agentId}:${Date.now()}`, agentId, firmId: agent.firmId, reason, jobId: null, from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, legs, startedAt: new Date().toISOString(), ms: legs.reduce((s, l) => s + l.ms, 0), endedAt: null };
      probeTrips.set(agentId, trip);
      showTrips();
      return trip.id;
    },
    peopleHold(on) {
      city.vehicles()?.hold(on);
      city.people()?.hold(on);
    },
    peopleSkip(s) {
      city.vehicles()?.skip(s);
      city.people()?.skip(s);
    },
    peopleLantern: (on) => city.people()?.lantern(on),
    milestones: () => [...city.milestoneShows()].map(([id, m]) => ({ id, ...m })),
    ribbons: (on) => city.showRibbons(on),
    trees: (on) => city.showTrees(on),
    treeSpots: () => city.trees().spots,
    treeCounts() {
      const t = city.trees();
      return { spots: t.spots.length, trees: t.trees, near: t.near, far: t.far };
    },
    campus() {
      const c = city.campus();
      if (!c) return null;
      const a = c.anchors;
      return { origin: c.origin, anchors: { library: a.library.toArray(), clock: a.clock.toArray(), dome: a.dome.toArray(), gate: a.gate.toArray() } };
    },
    campusClock: (ms) => city.setCampusClock(ms),
    school(s) {
      heldSchool = s ? { ...s } : null;
      city.setSchool(heldSchool ?? school);
    },
    observatory: () => city.observatory(),
    life(s) {
      heldLife = s;
      city.setLife(heldLife ?? life);
      showCampusInspector();
      setPlates();
    },
    campusLife: () => city.campusLife(),
    inspectCampus: () => inspectCampus(),
    stageMilestones: (ms) => (ms ? city.setMilestones(ms) : showMilestones()),
    follow: (id) => followAgent(id),
    following: () => city.following(),
    quality: () => city.quality(),
    dropQuality: () => city.dropQuality(),
    notice: () => notice.text(),
    notices: () => notice.texts(),
    say: (text, key) => notice.add(text, key ? { key } : undefined),
    plots: () => city.plots(),
    ambientLots: (x, z, r) => city.ambientLots(x, z, r),
    async ambientBoard() {
      // A board is measured with the streets empty: no car or person passes in front of it. The board stands on
      // (the capture reads it after this returns), so the streets stay empty with it; if laying it fails, the
      // density the city had comes back.
      const was = city.ambientDensity(0);
      let ok = false;
      try {
        const board = ambientBoard(city.scene, city.camera, (lots) => city.ambientBoard(lots), (e, t) => city.view(e, t));
        await city.precompile();
        await texturesSettled();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const points = board.points(innerWidth, innerHeight);
        ok = true;
        return points;
      } finally {
        if (!ok) city.ambientDensity(was);
      }
    },
    async agentBoard(towers, spots) {
      clearAgentBoard();
      const pieces = towers.map((t, i) => {
        const piece = towerCenterpiece({ repo: t.id, index: i, origin: spots[i], tower: t }, quality, lookFor(t.firmId ?? t.id), { firmSlots });
        piece.object.position.set(spots[i].x, 0, spots[i].z);
        return piece;
      });
      const stood = city.board(pieces.map((p) => p.object), spots);
      agentBoardDown = () => {
        stood.dispose();
        for (const p of pieces) p.dispose?.();
      };
      await city.precompile();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    clearAgentBoard: () => clearAgentBoard(),
    stageDossier: (floorId, patch) => {
      const d = dossierReader.get(floorId);
      if (!d) return false;
      dossierReader.put(floorId, { ...d, ...patch });
      return true;
    },
    tourStart: (week) => startTour(week ?? weekOf(Date.now()).week),
    tour: () => tourWalk?.state() ?? null,
    tourHold: (on) => tourWalk?.hold(on),
    tourSeek: (t) => tourWalk?.seek(t),
    async swatchBoard() {
      // As the ambient board: empty streets while the board stands, the density restored if laying it fails.
      const was = city.ambientDensity(0);
      let ok = false;
      try {
        const board = swatchBoard(city.scene, city.camera, (e, t) => city.view(e, t));
        await city.precompile();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const points = board.points(innerWidth, innerHeight);
        ok = true;
        return points;
      } finally {
        if (!ok) city.ambientDensity(was);
      }
    },
    restyle(repo, ids, datumIndex) {
      const look = { ...lookOf(byRepo(repo) ?? ({ repo } as District)) };
      for (const id of ids) {
        const v = Object.values(VARIANTS).flat().find((x) => x.id === id);
        if (v) look[v.era] = v;
      }
      restyled.set(repo, { look, datumIndex });
      place();
    },
  };
  // The debug handle (captures, the UI test, probes) is exposed only with ?debug: a production window has none.
  if (new URLSearchParams(location.search).has('debug')) window.__palimpsest = debug;

  /** The towers the engine last served. */
  let served: District[] = [];
  /** Each firm's quarter as the engine last served it. */
  let servedQuarters: Quarter[] = [];
  /** Each firm as last read: its name, books and agents, for its plate and the name on its plinth. */
  const firmViews = new Map<string, FirmView>(firstFirms.map((f) => [f.id, f]));
  /** Quarters shown dark by a capture (debug only). */
  const darkened = new Set<string>();
  /** The districts standing now: served towers whose repos are still connected. */
  let districts: District[] = [];
  /**
   * Every repo the page knows, connected or not, as last stored, with the
   * analysis step it reached. `done` holds a finished first analysis's
   * scaffold up until the refresh that brings its tower.
   */
  const known = new Map<string, KnownRepo>();
  /** Every repo that has held a slot this session, by slot: the picker keeps a removed one's look in reserve. */
  const sited = new Map<string, number>();
  /** The last tower the engine served for each repo: a repo turned off and on again stands it until the refresh lists it again. */
  const kept = new Map<string, District>();
  const byRepo = (repo: string): District | undefined => districts.find((d) => d.repo === repo);
  /** The step a repo's analysis last reported. */
  const analyzingStep = (repo: string): string => known.get(repo)?.step ?? '';

  // ---------------------------------------------------------------- navigation and screens
  /** Screens listen to the one event stream while they are open. */
  const listeners = new Set<(e: EngineEvent) => void>();
  const listen = (fn: (e: EngineEvent) => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  const toCity = (): void => navigate('city');
  const repos = createRepos(document.body, { listen, onDismiss: toCity, city: osCity });
  /** The kill switch, shown in the running head and as still water in the exchange's fountain. */
  const setStopped = (s: boolean): void => {
    runhead.setStopped(s);
    city.setStopped(s);
  };
  // Settings on the screens' shell (stage 5 Task 11): each autonomy pair pinned over its district.
  const settings = createSettings(document.body, { listen, onDismiss: toCity, onStopped: setStopped, drawn: () => ({ quality: city.quality(), drop: droppedAt }), city: osCity });
  // The job board on the screens' shell (stage 4 Task 6): each job in flight pinned over its floor in the city.
  const jobBoard = createJobs(document.body, { listen, onDismiss: toCity, city: osCity });
  syncHealth(api.health, { setStopped, setDraining: (d) => runhead.setDraining(d) });

  // ---------------------------------------------------------------- the inspector
  /** Notes one of the inspector's calls for its contract; the last 200 are kept. */
  const inspectorCall = (what: string, floor: boolean): void => {
    if (debug.inspectorCalls.length >= 200) debug.inspectorCalls.shift();
    debug.inspectorCalls.push([what, floor]);
  };
  const inspector = createInspector(document.body, {
    onSelect(repo, floorId) {
      inspectorCall('select', floorId !== null);
      city.highlightFloor(repo, floorId);
      debug.highlight = floorId ? { repo, floorId } : null;
    },
    onFly(repo, floorId) {
      inspectorCall('fly', true);
      const f = city.floorFrame(repo, floorId);
      if (f) city.flyTo(f.center, Math.max(90, f.width * 4.4));
    },
    onRide: (repo) => {
      inspectorCall('ride', false);
      rideUp(repo);
    },
    onClose() {
      inspectorCall('close', false);
      city.highlightFloor('', null);
      debug.highlight = null;
      city.setInset(0);
      // The dossiers it warmed are no longer wanted, unless a ride up the tower is reading them.
      if (!ride) coolDossiers();
    },
  });

  // ---------------------------------------------------------------- the ride up a tower (Task 35)
  /** The ride under way: the car on the facade and the camera beside it, until Escape, a drag or the roof. */
  let ride: Ride | null = null;
  /** The site stages a ride ends at the work for, as the plan reads them. */
  const atWork = (s: SiteState): boolean => s.stage === 'crane' || s.stage === 'framing' || s.stage === 'inspecting' || s.stage === 'curing';
  /**
   * Rides the lift up a tower: a repo's, or an agent's (`agent:<id>`). The
   * plan stops at the datum, the scars and Claude's floors, and ends over the
   * roof or at the live work; the city draws the car and holds the camera.
   */
  // ---------------------------------------------------------------- the floor dossier (Phase 3 Task 18)
  /**
   * The dossiers, read in the background (city/dossier-reader.ts): opening
   * the inspector on a tower warms them, a ride reads what is missing, and
   * the ride never waits. A ride ending, the inspector closing or another
   * tower cancels what is still reading.
   */
  const dossierReader = createDossierReader(api, {
    firm: (id) => names.firms.get(id) ?? firmViews.get(id)?.name ?? null,
    redact: redactLog,
  });
  let dossierTower: string | null = null;
  /** Reads a tower's dossiers; another tower's reads still under way are cancelled first. */
  const warmDossiers = (spec: TowerSpec): void => {
    if (dossierTower !== spec.id) dossierReader.cancel();
    dossierTower = spec.id;
    void dossierReader.read(spec);
  };
  const coolDossiers = (): void => {
    dossierReader.cancel();
    dossierTower = null;
  };

  function rideUp(key: string): boolean {
    // The ride takes the camera: a tour under way ends first.
    tourWalk?.stop();
    const agentId = key.startsWith('agent:') ? key.slice(6) : null;
    const spec = agentId ? servedQuarters.flatMap((q) => q.towers).find((t) => t.agentId === agentId && !t.dark) : byRepo(key)?.tower;
    if (!spec) {
      notice.add('That tower is not standing in the city just now.');
      return false;
    }
    ride?.stop();
    const sites = agentId ? [] : [...liveSites.values()].filter((s) => s.repo === key && atWork(s));
    const live = sites.sort((a, b) => b.progress - a.progress)[0] ?? null;
    const earnedCount = spec.floors.filter((f) => !f.founding).length;
    const crown = spec.kind === 'agent' && earnedCount > 0 ? crownFor(spec.silhouette ?? 'plain', earnedCount).height : 0;
    const name = agentId ? (names.agents.get(agentId) ?? agentId) : (key.split('/')[1] ?? key);
    // The dossiers read so far; the rest are read now, behind the ride, and shown when their floors come. The proposal
    // set is read again for the next ride, so a proposal merged since shows its claim then.
    warmDossiers(spec);
    void dossierReader.proposals(true);
    const plan = ridePlan(layoutTower(spec), spec.floors, { live, names, name, root: `${ROOT_NAMES[spec.root]} root`, crown, agent: spec.kind === 'agent', dossiers: dossierReader.planFor(spec) });
    if (document.body.dataset.route !== 'city') navigate('city');
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const hoist = live && city.siteHoist(key) ? key : null;
    city.followAgent(null);
    // The floor dossier (Phase 3 Task 18): a stop whose dossier arrived after the plan was laid reads it here.
    const started = startRide(city, key, plan, {
      parent: document.body,
      dossier: (floorId) => {
        const d = dossierReader.get(floorId);
        return d ? dossierBlock(d) : null;
      },
      still: matchMedia('(prefers-reduced-motion: reduce)').matches,
      hoist,
      onEnd() {
        // What is still reading for this ride is no longer wanted.
        coolDossiers();
        if (ride === started) ride = null;
        delete document.body.dataset.riding;
        // The inspector's own floor is marked again, and its panel keeps the view beside it.
        if (inspector.repo) {
          city.highlightFloor(inspector.repo, debug.highlight?.floorId ?? null);
          city.setInset(inspector.width);
        }
        if (opener?.isConnected && opener.checkVisibility()) opener.focus({ preventScroll: true });
        else document.querySelector<HTMLElement>('#city canvas')?.focus({ preventScroll: true });
      },
    });
    if (!started) {
      notice.add('That tower’s lift is not running just now.');
      return false;
    }
    ride = started;
    document.body.dataset.riding = '';
    city.setInset(0);
    // The focus leaves the panel the ride hides, for the city: Escape steps off from there.
    if (opener && opener.closest('.inspector')) document.querySelector<HTMLElement>('#city canvas')?.focus({ preventScroll: true });
    return true;
  }

  // ---------------------------------------------------------------- milestones (Phase 3 Task 14)
  /** The milestones standing now, by id: read once, then kept by milestone.reached and milestone.changed. */
  const milestoneRows = new Map<string, Milestone>();
  const standingNow = (m: Milestone): boolean => m.until === null || Date.parse(m.until) > Date.now();
  function showMilestones(): void {
    const rows = [...milestoneRows.values()].filter(standingNow);
    city.setMilestones(rows);
    names = { ...names, milestones: new Map(rows.filter((m) => m.floorId).map((m) => [m.floorId!, m])) };
    inspector.setNames(names);
  }
  const readMilestones = coalesced(() =>
    api.milestones(true).then(
      (ms) => {
        milestoneRows.clear();
        for (const m of ms) milestoneRows.set(m.id, m);
        showMilestones();
      },
      () => {},
    ),
  );

  // ---------------------------------------------------------------- the university's plot (Phase 4)
  /** The engine takes the campus's plot once at its start (engine/school/campus.ts): read on load and on reconnect. */
  const readCampus = coalesced(() =>
    api.campus().then(
      (c) => {
        city.setCampus(c.origin);
        // The campus stands: its plate with it.
        setPlates();
        // The voyage sailing when the page opened (events before it are not replayed): the library lights by it.
        const v = c.voyage ?? null;
        const next: LifeState = v && (v.status === 'sailing' || v.status === 'paused') ? { ...life, voyage: lifeVoyage(v, c.voyageRepo ?? null, life.voyage?.id === v.id ? life.voyage : null) } : life.voyage && !v ? { ...life, voyage: null } : life;
        setLife(next);
      },
      () => {},
    ),
  );

  // ---------------------------------------------------------------- the market's names
  /** Agent and firm names for the earned floors, and each scar's inspection report, read from the engine. */
  let names: MarketNames = { agents: new Map(), firms: new Map(), inspections: new Map() };
  const readNames = coalesced(async () => {
    try {
      const firms = await api.firms();
      // A firm's plate shows its agents and books, and its plinth its name: a change re-places the plates.
      const before = JSON.stringify([...firmViews.values()].map(plateOf));
      firmViews.clear();
      for (const f of firms) firmViews.set(f.id, f);
      const platesChanged = JSON.stringify([...firmViews.values()].map(plateOf)) !== before;
      // A firm founded or hired since the city opened: its marks take their colour from its slot.
      if (takeFirms(firms) || platesChanged) place();
      const agents = new Map<string, string>();
      for (const f of firms) for (const a of f.agents) agents.set(a.id, a.name);
      // A scar links to its inspection report: read the run once for each scar not yet known.
      const scars = served.flatMap((d) => d.tower.floors.filter((f) => f.earned?.state === 'scar').map((f) => f.earned!.runId));
      const inspections = new Map(names.inspections);
      await Promise.all(
        scars
          .filter((id) => !inspections.has(id))
          .map((id) =>
            api.run(id).then(
              (r) => {
                if (r.inspectionId) inspections.set(id, r.inspectionId);
              },
              () => {},
            ),
          ),
      );
      names = { agents, firms: new Map(firms.map((f) => [f.id, f.name])), inspections, milestones: names.milestones };
      inspector.setNames(names);
      showTrips();
    } catch {
      /* the rows show ids until the names can be read */
    }
  });

  function inspect(repo: string, floorId: string | null): void {
    const d = byRepo(repo);
    if (!d) return;
    inspector.open(d, floorId);
    city.setInset(inspector.width);
    // The ride starts from here (R): its floors' dossiers are read now, in the background.
    warmDossiers(d.tower);
    // From afar, approach the tower so it stands whole beside the panel; up close, the view stays where it is.
    const t = city.towerFrame(repo);
    if (t && city.camera.position.distanceTo(t.center) > Math.max(420, t.height * 3.5)) {
      city.flyTo(t.center, Math.max(160, t.height * 2.3));
    }
  }

  // The panel's width follows the window, and so does the view's offset.
  addEventListener('resize', () => {
    if (inspector.repo || inspector.campus) city.setInset(inspector.width);
  });

  /** An agent's tower or a firm's plinth opens its page (Task 38), and the camera comes to the tower. */
  function openAgent(agentId: string): void {
    selectedAgent = agentId;
    debug.opened = `#/agents/${encodeURIComponent(agentId)}`;
    location.hash = debug.opened;
    const t = city.agentFrame(agentId);
    if (t && city.camera.position.distanceTo(t.center) > Math.max(300, t.height * 3.5)) city.flyTo(t.center, Math.max(120, t.height * 2.4));
  }
  function openFirm(firmId: string): void {
    debug.opened = `#/firms/${encodeURIComponent(firmId)}`;
    location.hash = debug.opened;
  }
  /** The exchange opens the job board (Task 36 draws it; until then the address changes). */
  function openJobs(): void {
    debug.opened = JOBS_ROUTE;
    location.hash = JOBS_ROUTE;
  }
  /**
   * The observatory's dome opens the school at the master's card: the same navigation every other click in the city
   * makes, the address changing to `#/school/master` (router.ts parses the school's four routes; the school screen,
   * Task 30, lands on the master's section).
   */
  function openSchool(route: string): void {
    debug.opened = route;
    location.hash = route;
  }

  city.onPick((hit) => {
    debug.lastPick = hit;
    if (hit.kind === 'tower') inspect(hit.repo, hit.floorId);
    else if (hit.kind === 'agent') openAgent(hit.agentId);
    else if (hit.kind === 'person') {
      // A figure's plate opens its page where the camera stands: no flight to the tower.
      selectedAgent = hit.agentId;
      debug.opened = `#/agents/${encodeURIComponent(hit.agentId)}`;
      location.hash = debug.opened;
    } else if (hit.kind === 'exchange') openJobs();
    else if (hit.kind === 'observatory') openSchool(hit.route);
    else if (hit.kind === 'campus') inspectCampus();
    else openFirm(hit.firmId);
  });

  // A double-click travels there (city/locomotion.ts): a tower, an agent's tower, a firm's quarter or the university
  // framed as the inspector's flights frame them, a figure from close by, anything else (the ground, a wall) from the
  // angle the eye has now. The clicks before it still pick, so a tower's double-click opens its inspector too.
  city.onTravel((hit, point) => {
    debug.lastTravel = hit ? hit.kind : 'ground';
    const tower = hit?.kind === 'tower' ? city.towerFrame(hit.repo) : null;
    if (tower) return city.travel(tower.center, Math.max(160, tower.height * 2.3));
    const agent = hit?.kind === 'agent' ? city.agentFrame(hit.agentId) : null;
    if (agent) return city.travel(agent.center, Math.max(120, agent.height * 2.4));
    const quarter = hit?.kind === 'firm' ? quarterFrame(hit.firmId) : null;
    if (quarter) return city.travel(quarter.center, Math.max(160, quarter.size * 2.6));
    const campus = hit?.kind === 'campus' ? city.campusFrame('library') : null;
    if (campus) return city.travel(campus.center, Math.max(140, campus.height * 2.4));
    if (hit?.kind === 'person') return city.travel(point, 40);
    city.travelPoint(point);
  });

  // ---------------------------------------------------------------- the school (Phase 4 Task 36)
  /**
   * The school as the ledger's stream tells it: a nets train starting opens the observatory and its end shuts it;
   * the master's promoted version, if trusted, lights the plate by its door. Read whole from api.school() on load
   * and on reconnect (readSchool, below), then followed by the events.
   */
  let school: ObservatoryState = { training: false, masterTrusted: false, version: 0 };
  /** A capture's or a test's state in place of the ledger's, or null. */
  let heldSchool: ObservatoryState | null = null;
  /** The events heard while api.school() is being read, folded on top of its answer so none is lost; null between reads. */
  let schoolPending: EngineEvent[] | null = null;
  const foldSchool = (e: EngineEvent): void => {
    schoolPending?.push(e);
    const next = foldSchoolEvent(school, e);
    if (next === school) return;
    school = next;
    if (!heldSchool) city.setSchool(school);
  };
  /**
   * The campus's life as the ledger's stream tells it (campus/life.ts): a voyage sailing lights the library's
   * reading room, a bay per genome racing; the nets trained and the graduates made are listed by the inspector on
   * the university. The voyage is read from api.campus() and the nets and graduates from api.school(), on load
   * and on reconnect, then followed by the events.
   */
  let life: LifeState = EMPTY_LIFE;
  /** A capture's or a test's life in place of the ledger's. */
  let heldLife: LifeState | null = null;
  const setLife = (next: LifeState): void => {
    if (next === life) return;
    life = next;
    if (!heldLife) city.setLife(life);
    showCampusInspector();
    // The campus's plate says the school's figures: a net trained or trusted, or a graduate, changes its line.
    setPlates();
  };
  const foldLife = (e: EngineEvent): void => setLife(foldLifeEvent(life, e));
  /**
   * The school read whole (Task 28), on load and when the stream comes back: a nets train already running opens
   * the dome and the master already promoted aims the telescope and lights the plate; the nets trained and the
   * graduates made before the page opened are listed by the inspector. The folds' memory is set to match, so the
   * events after it fold on from the engine's state. The events heard between the request and its answer are
   * folded on top of the answer in order (schoolAfter, lifeAfter), so a train that starts meanwhile is not lost.
   */
  const readSchool = coalesced(() => {
    const pending: EngineEvent[] = [];
    schoolPending = pending;
    const done = (): void => {
      if (schoolPending === pending) schoolPending = null;
    };
    return api.school().then(
      (v) => {
        done();
        school = schoolAfter(v, pending);
        if (!heldSchool) city.setSchool(school);
        setLife(lifeAfter(life, v, pending));
      },
      done,
    );
  });
  /** The inspector's view of the university, from the life shown (held or the ledger's). */
  const campusInspectorView = (): CampusInspectorView => {
    const shown = heldLife ?? life;
    return { voyage: shown.voyage, nets: shown.nets, graduates: shown.graduates, bays: city.campusLife()?.bays.length ?? 0 };
  };
  function inspectCampus(): void {
    if (!city.campus()) return;
    inspector.openCampus(campusInspectorView());
    city.setInset(inspector.width);
  }
  function showCampusInspector(): void {
    if (inspector.campus) inspector.updateCampus(campusInspectorView());
  }

  // ---------------------------------------------------------------- the exchange's tote board
  /** The open and bidding jobs, in the order they were posted, as the board last read them. */
  let posted: BoardJob[] = [];
  /**
   * Reads the board: every open and bidding job, oldest first, and the bids
   * each has drawn this round (the job's own detail, so only real bids count).
   * A card carries the repo's short name and the issue number, nothing more.
   */
  const readBoard = coalesced(async () => {
    try {
      const jobs = (await api.jobs()).filter((j) => j.status === 'open' || j.status === 'bidding').slice(0, 24);
      const bids = await Promise.all(jobs.map((j: Job) => (j.status === 'bidding' ? api.job(j.id).then((d) => d.bids.length, () => 0) : Promise.resolve(0))));
      posted = jobs.map((j, i) => ({ status: j.status, bids: bids[i], label: boardLabel(j) }));
      city.setBoard(posted);
      place();
    } catch {
      /* the board keeps what it last showed until the jobs can be read */
    }
  });

  // ---------------------------------------------------------------- job sites: live construction
  /**
   * Every job site, by run: read whole from /api/live on load and after a
   * reconnect or a run starting or ending, and moved one event at a time by
   * site.changed (a stage, or real progress). The city draws each repo's
   * busiest site; between events nothing on it advances.
   */
  const liveSites = new Map<string, SiteState>();
  const showSites = (): void => city.setSites([...liveSites.values()]);
  const readLive = coalesced(async () => {
    try {
      const view = await api.live();
      liveSites.clear();
      for (const s of view.sites) liveSites.set(s.runId, s);
      showSites();
      liveTrips = view.trips ?? [];
      showTrips();
    } catch {
      /* the sites keep what they last showed until the engine answers */
    }
  });

  // ---------------------------------------------------------------- the personas on their trips
  /**
   * The live trips (people.ts walks and rides them): read whole from
   * /api/live with the sites, after every trip.started and trip.ended, and
   * handed over with every agent the firms list, so a figure knows its
   * name and its firm's coat. A capture's synthetic trips (peopleTrip) ride
   * along with the real ones.
   */
  let liveTrips: Trip[] = [];
  const probeTrips = new Map<string, Trip>();
  /** A number for each synthetic vehicle trip, so each probe books a cab of its own. */
  let probeSeq = 0;
  const agentsAll = (): Agent[] => [...firmViews.values()].flatMap((f) => f.agents);
  const showTrips = (): void => {
    const trips = probeTrips.size ? [...liveTrips.filter((t) => !probeTrips.has(t.agentId)), ...probeTrips.values()] : liveTrips;
    city.setTrips(trips, agentsAll());
  };
  /** Job titles by id, read once each for the plates over the figures; a title arriving re-places the plates. */
  const jobTitles = new Map<string, string | null>();
  const titleOf = (jobId: string | null): string | null => {
    if (!jobId) return null;
    if (!jobTitles.has(jobId)) {
      jobTitles.set(jobId, null);
      api.job(jobId).then(
        (d) => {
          jobTitles.set(jobId, cleanText(d.job.title, 60));
          showTrips();
        },
        () => {},
      );
    }
    return jobTitles.get(jobId) ?? null;
  };
  /** Where a trip ends, in the city's words: a district's short name, the exchange, or a firm's quarter. */
  const placeOf = (p: { x: number; z: number }): string => {
    const d = districts.find((x) => Math.hypot(x.origin.x - p.x, x.origin.z - p.z) < 110);
    if (d) return d.repo.split('/')[1] ?? d.repo;
    if (Math.hypot(p.x, p.z - 40) < 90) return 'the exchange';
    const q = servedQuarters.find((x) => Math.hypot(x.origin.x - p.x, x.origin.z - p.z) < 110);
    if (q) return firmViews.get(q.firmId)?.name ?? 'its quarter';
    return 'the city';
  };
  function describeTrip(trip: Trip, agent: Agent): string {
    const title = titleOf(trip.jobId);
    const place = placeOf(trip.to);
    if (trip.reason === 'school') return 'to the Institute, a parent in the voyage';
    if (trip.reason === 'home') return `home to ${firmViews.get(agent.firmId)?.name ?? place}`;
    if (trip.reason === 'bid') return title ? `to the exchange to bid on ${title}` : 'to the exchange to bid';
    if (trip.reason === 'inspect') return title ? `to ${place} to inspect ${title}` : `to ${place} to inspect`;
    return title ? `to ${place} for ${title}` : `to ${place} to work`;
  }
  /** The agent the F key follows: the one whose page is open, or whose tower or figure was last picked. */
  let selectedAgent: string | null = null;
  function followAgent(agentId: string | null): void {
    if (agentId === null) {
      city.followAgent(null);
      return;
    }
    if (!city.people()?.positionOf(agentId)) {
      notice.add('That agent is not out in the city just now.');
      return;
    }
    navigate('city');
    city.followAgent(agentId);
  }

  // ---------------------------------------------------------------- districts, sites and plates
  /**
   * Places everything from the one occupied set: towers, scaffolds, the
   * plazas and the blocks round them, and the plates. A repo that is not
   * connected (off, disconnected, or a connect stopped before any tower)
   * gives its plot back to the ambient city; its slot stays its own.
   */
  function place(): void {
    const restyledServed = served.map((d) => {
      const at = restyled.get(d.repo)?.datumIndex;
      return at === undefined ? d : { ...d, tower: { ...d.tower, datumIndex: at } };
    });
    // A capture may show a quarter dark, as between a bankruptcy and the sale of its towers.
    const quarters = servedQuarters.map((q) =>
      darkened.has(q.firmId) ? { ...q, dark: true, towers: q.towers.map((t) => ({ ...t, dark: true, firmId: q.firmId, root: q.root })) } : q,
    );
    const occ = occupancy(known.values(), restyledServed, quarters, kept);
    const sites = new Map<string, number>();
    for (const d of served) sites.set(d.repo, d.index);
    for (const r of known.values()) sites.set(r.fullName, r.slot);
    // A repo that leaves the list keeps its slot: its district holds its look in reserve (LookSite.gone), so its
    // going re-picks no other tower and frees its variant for nobody else.
    for (const [repo, slot] of sites) sited.set(repo, slot);
    looks = pickLooks([...sited].map(([repo, slot]) => ({ repo, slot, ...(sites.has(repo) ? {} : { gone: true }) })));
    debug.builds += city.setPlots(occ);
    // Once the city stands as asked (a rebuild runs a step a frame, Task 13): what he sees and clicks (the plates, the
    // inspector, the districts a click opens) follows what is drawn, never a tower still being built.
    city.whenBuilt(() => shown(occ));
  }

  /** The districts', sites', quarters' and exchange's plates as last shown; the campus's is added to them by setPlates. */
  let standingPlates: Plate[] = [];
  /**
   * Sets the city's plates: the standing ones, and the school's on its campus once the campus stands, its second
   * line from the school's own figures (the nets trained and trusted, the graduates), so it follows them as they change.
   */
  function setPlates(): void {
    const c = city.campus();
    city.setPlates(c ? [...standingPlates, campusPlate(c, campusPlateLine(heldLife ?? life), () => openSchool('#/school'))] : standingPlates);
  }

  /** The plates, the inspector and the district list for the occupancy now drawn. */
  function shown(occ: ReturnType<typeof occupancy>): void {
    districts = occ.districts;
    debug.districts = occ.districts.length;
    debug.sites = occ.sites.length;
    debug.quarters = occ.quarters.length;

    const plates: Plate[] = occ.districts.map((d) => {
      const [owner, name] = d.repo.split('/');
      const n = d.tower.floors.length;
      return {
        key: d.repo,
        origin: d.origin,
        name: name ?? d.repo,
        sub: `${owner}, ${n === 0 ? 'root only' : plural(n, 'floor')}`,
        // Hovering a tower's plate says what its lit and dark bands are, in the inspector's words.
        title: bandKey(d.tower.floors.slice(d.tower.datumIndex)) || undefined,
        onActivate: () => inspect(d.repo, null),
      };
    });
    for (const s of occ.sites) {
      const [, name] = s.repo.split('/');
      plates.push({ key: s.repo, origin: s.origin, name: name ?? s.repo, sub: STEP_TEXT[analyzingStep(s.repo)] ?? 'Surveying the site' });
    }
    for (const q of occ.quarters) {
      const f = firmViews.get(q.firmId);
      // Its own agents at work: towers sold away are listed with their buyer, as bought, wherever they stand.
      const own = f ? f.agents.filter((a) => !a.retired).length : q.towers.filter((t) => (t.firmId ?? q.firmId) === q.firmId && !t.dark).length;
      const bought = occ.quarters.reduce((n, o) => n + (o.firmId === q.firmId ? 0 : o.towers.filter((t) => t.firmId === q.firmId).length), 0);
      // A benched firm (at or below -150) places no bids until it is back above: its plate says so.
      const books = f ? `, ${Math.round(f.balance)} credits${benched(f) ? ', benched, not bidding' : f.dormantSince ? ', dormant' : ''}` : '';
      plates.push({
        key: `firm:${q.firmId}`,
        origin: q.origin,
        name: f?.name ?? q.firmId,
        sub: f && f.status !== 'active' ? f.status : q.dark ? 'bankrupt' : `${plural(own, 'agent')}${bought ? `, ${bought} bought` : ''}${books}`,
        onActivate: () => openFirm(q.firmId),
      });
    }
    // The exchange's plate stands on its forecourt: what the board holds, in counts (never a job's own words).
    const taking = posted.filter((j) => j.status === 'bidding').length;
    plates.push({
      key: 'exchange',
      origin: { x: 0, z: 52 },
      name: 'The exchange',
      sub: posted.length === 0 ? 'No jobs posted' : `${plural(posted.length, 'job')} posted, ${taking} taking bids`,
      onActivate: openJobs,
    });
    standingPlates = plates;
    setPlates();

    const open = inspector.repo ? byRepo(inspector.repo) : undefined;
    if (inspector.repo && !open) inspector.close();
    else if (open) inspector.update(open);
  }

  const show = (next: District[], quarters: Quarter[] = servedQuarters): void => {
    served = next;
    servedQuarters = quarters;
    // The engine's fresh word on each tower: kept for its repo's next toggle, and dropped for a connected repo it no longer lists.
    const listed = new Set(next.map((d) => d.repo));
    for (const d of next) kept.set(d.repo, d);
    for (const r of known.values()) if (r.connected && !listed.has(r.fullName)) kept.delete(r.fullName);
    // A finished first analysis stops holding its scaffold once the refresh after it lands, tower or not.
    for (const r of known.values()) {
      if (r.done) {
        r.status = 'ready';
        r.done = false;
      }
    }
    place();
    // New scars may need their reports, and new floors their builders' names.
    readNames();
  };

  const countConnected = (): void => runhead.setConnected([...known.values()].filter((r) => r.connected).length);

  /** Takes a repo as stored now, keeping the step its analysis reached and the done-hold until the refresh (occupancy.ts). */
  const takeRepo = (r: Repo, step?: string): void => {
    known.set(r.fullName, takeRepoState(known.get(r.fullName), r, step));
  };

  /** Takes the stored repos as they are now: which are connected, and which are analyzing. */
  const takeRepos = (list: Repo[]): void => {
    const prior = new Map(known);
    known.clear();
    for (const r of list) known.set(r.fullName, takeRepoState(prior.get(r.fullName), r));
    countConnected();
  };

  try {
    const [loaded, repos, quarters] = await Promise.all([api.city(), api.repos().catch(() => [] as Repo[]), api.quarters().catch(() => [] as Quarter[])]);
    takeRepos(repos);
    show(loaded, quarters);
    readBoard();
    readLive();
    readMilestones();
    readCampus();
    readSchool();
  } catch (err) {
    console.warn('could not load the city from the engine', err);
    show([]);
  }

  // Events that land while a refresh is in flight are not dropped: one more refresh follows it.
  const refresh = coalesced(() =>
    Promise.all([api.city(), api.quarters().catch(() => servedQuarters)]).then(
      ([next, quarters]) => show(next, quarters),
      (err) => {
        console.warn('city refresh failed', err);
      },
    ),
  );
  api.events((e) => {
    // A milestone reached or patched (the spire passed on, a finial moved) stands at once.
    if (e.type === 'milestone.reached' || e.type === 'milestone.changed') {
      const m = (e.data as { milestone?: Milestone } | null)?.milestone;
      if (m?.id) {
        milestoneRows.set(m.id, m);
        showMilestones();
      }
    }
    if (e.type === 'engine.reconnected') {
      readMilestones();
      readCampus();
      readSchool();
      // Events sent while the stream was down are lost: read the repos, the city and the kill switch afresh.
      void api.repos().then((list) => {
        takeRepos(list);
        place();
      }, () => {});
      syncHealth(api.health, { setStopped, setDraining: (d) => runhead.setDraining(d) });
      refresh();
      readBoard();
      readLive();
      for (const fn of listeners) fn(e);
      return;
    }
    // Every repo event carries the repo as stored when it was sent, toggles included: a step reported by an
    // analysis that runs on after its repo was turned off says connected: false, and so raises nothing.
    const repo = (e.data as { repo?: Repo } | null)?.repo;
    if (repo?.fullName && typeof repo.connected === 'boolean') {
      const step = e.type === 'repo.analyzing' ? ((e.data as { step?: string }).step ?? '') : undefined;
      takeRepo(repo, step);
      const k = known.get(repo.fullName);
      // The scaffold stays until the refresh below brings the tower, so the site is never briefly empty.
      if (k && e.type === 'repo.analyzed' && k.connected) {
        k.status = 'analyzing';
        k.done = true;
      }
      countConnected();
      place();
    }
    if (e.type === 'engine.stopped' || e.type === 'engine.resumed') setStopped(e.type === 'engine.stopped');
    if (e.type === 'engine.drain') runhead.setDraining((e.data as { draining?: boolean } | null)?.draining === true);
    if (BOARD_ON.has(e.type)) readBoard();
    if (e.type === 'site.changed') {
      const s = (e.data as { site?: SiteState } | null)?.site;
      if (s?.runId && s.repo) {
        liveSites.set(s.runId, s);
        showSites();
      }
    }
    // A bankruptcy puts the firm's lights out over two seconds; a sale starts its buyer's re-clad (Task 28).
    if (e.type === 'firm.bankrupt' || e.type === 'firm.dissolved') {
      const firmId = (e.data as { firmId?: string } | null)?.firmId;
      if (firmId) city.quarterEvent({ kind: 'bankrupt', firmId });
    }
    if (e.type === 'tower.sold') {
      const sold = e.data as { agentId?: string; from?: string } | null;
      if (sold?.agentId) city.quarterEvent({ kind: 'sold', agentId: sold.agentId });
      // A capture's dark override never hides a real sale.
      if (sold?.from && darkened.delete(sold.from)) place();
    }
    if (LIVE_ON.has(e.type)) readLive();
    foldSchool(e);
    foldLife(e);
    if (REFRESH_ON.has(e.type)) refresh();
    if (NAMES_ON.has(e.type)) readNames();
    for (const fn of listeners) fn(e);
  });

  // What the governor saw when it stepped down; Settings says so beside the stored choice.
  let droppedAt: { fps: number | null } | null = null;
  // Stepped down to medium by itself: every tower rebuilds at medium, and the notice says why.
  city.onQualityDrop((saw) => {
    quality = 'medium';
    droppedAt = { fps: saw.fps > 0 ? saw.fps : null };
    place();
    notice.add(dropText(saw, saw.fromHome), { key: 'quality' });
  });

  // Escape on a sheet returns to the city, unless a field used it first (clearing a search, undoing a cap).
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && document.body.dataset.route !== 'city') {
      e.preventDefault();
      toCity();
    }
    // H (or Home) in the city glides back to the home framing, which grows with the city; with the inspector open it
    // closes the inspector first. In a text field the letter is the field's.
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    const home = homeKey({ key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, typing, prevented: e.defaultPrevented, route: document.body.dataset.route ?? '' }, !!(inspector.repo || inspector.campus));
    if (home.length) {
      e.preventDefault();
      if (home.includes('close')) inspector.close();
      city.home();
    }
    // T in the city walks through the week (Decision 5), any day.
    if ((e.key === 't' || e.key === 'T') && !e.metaKey && !e.ctrlKey && !e.altKey && !typing && !e.defaultPrevented && document.body.dataset.route === 'city') {
      e.preventDefault();
      // This week, or the week before on a Monday morning or when this one has too little to walk: tourWeekFor's rule.
      void startTour(weekOf(Date.now()).week, true);
    }
    // R rides the lift up the tower open in the inspector, or the selected agent's (Task 35).
    if ((e.key === 'r' || e.key === 'R') && !e.metaKey && !e.ctrlKey && !e.altKey && !typing && !e.defaultPrevented && document.body.dataset.route === 'city' && !ride && !tourWalk) {
      const key = inspector.repo ?? (selectedAgent ? `agent:${selectedAgent}` : null);
      if (key) {
        e.preventDefault();
        rideUp(key);
      }
    }
    // F follows the selected agent's figure (Task 34); Escape in the city lets go of it.
    if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey && !typing && !e.defaultPrevented && document.body.dataset.route === 'city' && selectedAgent) {
      e.preventDefault();
      // Following takes the camera: a tour under way ends first.
      tourWalk?.stop();
      followAgent(selectedAgent);
    }
    if (e.key === 'Escape' && !e.defaultPrevented && document.body.dataset.route === 'city' && city.following()) city.followAgent(null);
  });

  // A job, a run and an inspection report each have a page (Task 37). The job's floor flies the city to it.
  const jobPage = createJobPage(document.body, {
    listen,
    onDismiss: toCity,
    city: osCity,
    floorStands: (repo, floorId) => city.floorFrame(repo, floorId) !== null,
    flyToFloor(repo, floorId) {
      navigate('city');
      inspect(repo, floorId);
      const f = city.floorFrame(repo, floorId);
      if (f) city.flyTo(f.center, Math.max(90, f.width * 4.4));
    },
  });
  // The run page and the inspection read in terminal mode: the city under their pins holds still behind it (Task 18).
  const runPage = createRunPage(document.body, { listen, onDismiss: toCity, city: osCity });
  const inspectionPage = createInspectionPage(document.body, { listen, onDismiss: toCity, city: osCity });

  // The firms, a firm's page and an agent's page (Task 38). A firm's quarter flies the city to it.
  /** Where a firm's quarter stands: round its standing towers, else its plot's centre. */
  function quarterFrame(firmId: string): { center: THREE.Vector3; size: number } | null {
    const q = servedQuarters.find((x) => x.firmId === firmId);
    if (!q) return null;
    const box = new THREE.Box3();
    for (const t of q.towers) {
      const f = t.agentId ? city.agentFrame(t.agentId) : null;
      if (f) box.expandByPoint(f.center.clone().setY(0)).expandByPoint(f.center.clone().setY(f.height));
    }
    if (box.isEmpty()) return { center: new THREE.Vector3(q.origin.x, 10, q.origin.z), size: 60 };
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    return { center: center.setY(Math.min(center.y, 40)), size: Math.max(size.x, size.z, size.y * 0.8) };
  }
  /** Back to the city over a firm's quarter: the firm page's flight, and the firms list's Fly there (stage 4 Task 9). */
  const flyToQuarter = (firmId: string): void => {
    navigate('city');
    const f = quarterFrame(firmId);
    // The same glide the inspector and a picked tower use.
    if (f) city.flyTo(f.center, Math.max(160, f.size * 2.6));
  };
  const firmsList = createFirms(document.body, { listen, onDismiss: toCity, city: osCity, flyToQuarter });
  const firmPage = createFirmPage(document.body, {
    listen,
    onDismiss: toCity,
    city: osCity,
    quarterStands: (firmId) => servedQuarters.some((q) => q.firmId === firmId),
    flyToQuarter,
  });
  const agentPage = createAgentPage(document.body, {
    listen,
    onDismiss: toCity,
    city: osCity,
    follow: (agentId) => followAgent(agentId),
    rideUp: (agentId) => rideUp(`agent:${agentId}`),
  });

  // The treasury: his plan's windows, what the city spends of them, and the daily report (Task 39).
  const treasuryPage = createTreasury(document.body, { listen, onDismiss: toCity, city: osCity, flyToQuarter });

  // A district's own page: its market switches, label, checks, network, halt, jobs and floors (Task 40).
  const districtPage = createDistrictPage(document.body, { listen, onDismiss: toCity, city: osCity });
  // The school: the nets, the master, arenas, voyages, graduates and training, and a page each for a net, a voyage and a graduate (Phase 4 Task 30).
  const schoolPage = createSchool(document.body, { listen, onDismiss: toCity, city: osCity });
  // A README audit's own page (Phase 3 Task 10): the claims, their evidence and the jobs that close the gap.
  const auditPage = createAuditPage(document.body, { listen, onDismiss: toCity, city: osCity });

  // ---------------------------------------------------------------- the week tour (Phase 3 Task 17)
  let tourWalk: TourWalk | null = null;
  /** Where a stop stands: its floor (on a district's or an agent's tower), else its whole tower. */
  const stopFrame = (s: TourStop): TourFrame | null => {
    const agentKey = s.towerId?.startsWith('agent:') ? s.towerId : null;
    if (s.floorId) {
      const f = city.floorFrame(agentKey ?? s.repo ?? '', s.floorId);
      if (f) return f;
    }
    if (agentKey) return city.agentFrame(agentKey.slice(6));
    return s.repo ? city.towerFrame(s.repo) : null;
  };
  /**
   * Walks the city through the week (Decision 5): the engine's plan, the
   * camera on its scripted path, the captions at the lower left. Resolves
   * true once it walks; a week with fewer than two stops says so and
   * resolves false.
   */
  let tourStarting = false;
  const startTour = async (week: string, fallBack = false): Promise<boolean> => {
    // A second press while the first is still reading the week starts nothing more: one walk at a time.
    if (tourStarting) return true;
    tourStarting = true;
    try {
      return await beginTour(week, fallBack);
    } finally {
      tourStarting = false;
    }
  };
  const beginTour = async (week: string, fallBack: boolean): Promise<boolean> => {
    let tour: Tour | null;
    try {
      if (fallBack) {
        // tourWeekFor's rule: a Monday morning walks last week without asking for this one's plan.
        const now = Date.now();
        const thisWeek = mondayMorning(now) ? null : await api.tour(week);
        const walk = tourWeekFor(now, () => (thisWeek ? { stops: thisWeek.stops.filter((x) => x.kind !== 'exchange').length } : null));
        tour = walk === week ? thisWeek : await api.tour(walk);
      } else tour = await api.tour(week);
    } catch {
      notice.add("The engine did not answer with the week's tour.", { key: 'tour' });
      return false;
    }
    // A walk (or a ride) under way gives way to the new one: walking the week again starts it afresh.
    tourWalk?.stop();
    ride?.stop();
    const ex = city.exchange();
    const exFrame: TourFrame = { center: ex ? ex.object.getWorldPosition(new THREE.Vector3()).setY(14) : new THREE.Vector3(0, 14, 0), width: 90, height: 28 };
    const towers: TourFrame[] = [
      ...served.map((d) => city.towerFrame(d.repo)).filter((f): f is TourFrame => !!f),
      ...servedQuarters.flatMap((q) => q.towers.map((t) => (t.agentId ? city.agentFrame(t.agentId) : null))).filter((f): f is TourFrame => !!f),
    ];
    const keys = tour ? tourKeys(tour, stopFrame, exFrame, towers) : [];
    if (keys.length < 4) {
      notice.add(NO_TOUR, { key: 'tour' });
      return false;
    }
    navigate('city');
    inspector.close();
    const w = new Date(`${tour!.week}T12:00:00`);
    tourWalk = startTourWalk(city, keys, {
      parent: document.body,
      still: matchMedia('(prefers-reduced-motion: reduce)').matches,
      weekLine: `The week of ${w.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
      onEnd: () => {
        tourWalk = null;
        delete document.body.dataset.touring;
      },
    });
    document.body.dataset.touring = '';
    return true;
  };
  // The morning brief (Phase 3 Task 11): every action in place; the floor and the diff go through the job page's own hooks.
  const brief = createBrief(document.body, {
    listen,
    onDismiss: toCity,
    flyToFloor({ repo, floorId, agentId }) {
      const floor = repo && floorId ? city.floorFrame(repo, floorId) : null;
      const tower = floor ? null : agentId ? city.agentFrame(agentId) : repo ? city.towerFrame(repo) : null;
      if (!floor && !tower) return false;
      navigate('city');
      if (floor && repo && floorId) {
        inspect(repo, floorId);
        city.flyTo(floor.center, Math.max(90, floor.width * 4.4));
      } else if (tower) city.flyTo(tower.center, Math.max(120, tower.height * 2.4));
      return true;
    },
    openDiff(runId) {
      navigate('run', runId);
      // The run's page reads its diff after it draws: bring the change into view once it stands.
      const t0 = performance.now();
      const find = (): void => {
        const diff = document.querySelector<HTMLElement>('.sheet.run .run-diff');
        if (diff && diff.childElementCount > 1) diff.scrollIntoView({ block: 'start' });
        else if (performance.now() - t0 < 4000) requestAnimationFrame(find);
      };
      requestAnimationFrame(find);
    },
    startTour,
    // The pins over the city (screens redesign Task 17): the one OsCity, shared with the gallery.
    city: osCity,
  });

  // Repos, Settings, the job board, the job, run and inspection pages, the firms and a firm's and an
  // agent's page, the treasury and the school draw over the city, which keeps running beside them.
  const SCREENS = new Set(['repos', 'repo', 'settings', 'jobs', 'job', 'run', 'inspection', 'firms', 'firm', 'agent', 'treasury', 'audit', 'brief', 'school', 'net', 'voyage', 'graduate']);
  /** The school's screen, under its four routes: the school itself (at a section when the address names one), a net, a voyage, a graduate. */
  const SCHOOL_ROUTES = new Set<Route>(['school', 'net', 'voyage', 'graduate']);
  let lastRoute = 'city';
  const applyRoute = (to: Route, place: Place): void => {
    const route = SCREENS.has(to) && (place.id !== null || !['job', 'run', 'inspection', 'firm', 'agent', 'repo', 'audit', 'net', 'voyage', 'graduate'].includes(to)) ? to : 'city';
    document.body.dataset.route = route;
    runhead.setRoute(route as Route);
    if (route !== 'city') {
      inspector.close();
      // A sheet opened over the city ends a ride or a tour under way.
      ride?.stop();
      tourWalk?.stop();
    }
    if (route === 'repos') repos.show();
    else repos.hide();
    if (route === 'settings') settings.show();
    else settings.hide();
    if (route === 'jobs') jobBoard.show(null);
    else jobBoard.hide();
    if (route === 'job') jobPage.show(place.id!);
    else jobPage.hide();
    if (route === 'run') runPage.show(place.id!);
    else runPage.hide();
    if (route === 'inspection') inspectionPage.show(place.id!);
    else inspectionPage.hide();
    if (route === 'firms') firmsList.show();
    else firmsList.hide();
    if (route === 'firm') firmPage.show(place.id!);
    else firmPage.hide();
    if (route === 'agent') {
      agentPage.show(place.id!);
      selectedAgent = place.id!;
    } else agentPage.hide();
    if (route === 'treasury') treasuryPage.show();
    else treasuryPage.hide();
    if (route === 'repo') districtPage.show(place.id!);
    else districtPage.hide();
    if (route === 'audit') auditPage.show(place.id!);
    else auditPage.hide();
    if (route === 'brief') brief.show();
    else brief.hide();
    if (SCHOOL_ROUTES.has(route as Route)) schoolPage.show(route as SchoolRoute, place.id);
    else schoolPage.hide();
    // Back in the city, focus returns to it rather than to a sheet that has gone.
    if (route === 'city' && lastRoute !== 'city') document.querySelector<HTMLElement>('#city canvas')?.focus({ preventScroll: true });
    lastRoute = route;
  };
  onRoute(applyRoute);

  // The day's first open: the brief draws over the veil while the city finishes behind it, unless he came
  // to another page by its address; an empty morning says so in one quiet line instead.
  const opened = await briefOpened;
  if (opened) {
    brief.prime(opened.brief, opened.first);
    if (opened.first && opened.brief.due && currentRoute() === 'city') {
      navigate('brief');
      // Drawn now, not on the hashchange after it, so the brief stands before the veil lifts.
      applyRoute('brief', { route: 'brief', id: null });
    }
    else if (opened.first && !opened.brief.due && emptyMorningDue(opened.brief.day)) notice.add(`${emptyMorning()}.`);
  }

  await city.ready;
  debug.ready = true;
  veil?.classList.add('gone');
  setTimeout(() => veil?.remove(), 1400);
}

void main();
