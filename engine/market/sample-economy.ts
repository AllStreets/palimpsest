/**
 * The sample economy (Task 21): a fictional, fully scripted market on the
 * sample city, so captures, the UI test and the README can show a living
 * economy without touching anything real. Nothing here calls a model, gh,
 * Ollama, the network or his folders: every gh and `ollama list` call goes
 * to the sample stand-in (engine/sample.ts), every money row is written by
 * the city's own budget and treasury, and every record is in the ledger, so
 * `verifyReplay()` holds on the result.
 *
 * seedEconomy(now) writes, on top of seedSample(), eight days of market
 * history ending at `now`: the five firms (seedFirms on the sample's
 * installed models) and a sixth, Lodestar, that overspent, went bankrupt and
 * whose dark tower Quickset bought and re-clad; one roster specialist hired
 * on the same daily tick (the story's prices and costs come from one fixed
 * seed, so the books at that tick are the same at any hour: only Quickset
 * is above the hiring line, by about 200 credits, and every other firm is
 * at least 75 below it); sixty-odd merged jobs whose floors stand on the
 * district towers and the agent towers; scars, a closed PR, a reverted merge
 * that halted a repo; and a board in every state at `now`. The history runs
 * through the market's own functions (posting, award, transition, floors,
 * the PR poll, the treasury ticks, the daily report) under a scripted clock,
 * so every timestamp falls where the story puts it.
 *
 * economyClock() then advances the board on demand: the running job is
 * inspected, shipped and merged, the inspecting one ships, the awarded one
 * starts, the waiting PR merges, and people ride home, each step with the
 * same `run.*`, `site.changed`, `floor.*` and `trip.*` events a real run
 * emits. At speed 20 a capture sees a crane rise, sparks, searchlights and a
 * cure in about forty seconds.
 *
 * Trips are routed by trips.ts over the city's network, as a real run's are.
 *
 * Phase 3 (Task 9) adds what the audit, the brief and the milestones need
 * a human to meet: four README audits (one done with fourteen claims and
 * four proposals, one done with no README to check, one reading now that
 * the clock ends, one that ran out of credits last week), six mornings of
 * briefs with his answers, two jobs from yesterday that the brief reports
 * (a run that changed nothing, a PR he merged into another branch), and the
 * milestones the market's own rules reach as the floors go up (the spire,
 * the finial, a revival, the ribbons). The READMEs the audits read are in
 * SAMPLE_TREES. Nothing here changes the city's layout: no floor is added
 * or moved, so the README stills stand.
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CREDIT_PCT, localCredits } from '../../shared/credits.js';
import { calibrated as calibrate, COUNTER_MIN_P, creditsText, expectedValue, MAX_ATTEMPTS, proposalKey, roundOpen, TIER_VALUE } from '../../shared/market-rules.js';
import { silhouetteFor } from '../../shared/silhouette.js';
import type {
  Agent,
  Audit,
  AuditStatus,
  Bid,
  CheckName,
  CheckResult,
  Finding,
  Firm,
  FloorSize,
  Inspection,
  Job,
  ModelRef,
  ProviderUsage,
  Repo,
  RunLogLine,
  RunStage,
  SiteStage,
  SiteState,
  Tier,
  TripReason,
  Run,
  Verdict,
  VoyageView,
  Graduate,
  ArenaInfo,
  Decision,
  Grant,
  Interval,
  NetName,
  NetVersion,
  Prediction,
  TrainState,
  WorkKind,
} from '../../shared/types.js';
import { FEATURES } from '../../shared/net-features.js';
import { outFor, type NetWeights } from '../../shared/nets.js';
import { proposeFromAudit } from '../audit/proposals.js';
import { auditSlug, countVerdicts, renderAudit } from '../audit/schema.js';
import { audit as storedAudit, listAudits, saveAudit } from '../audit/store.js';
import { queueAudit } from '../audit/run.js';
import { actOn, briefItems, openBrief } from '../brief.js';
import { openDb } from '../db.js';
import { emit } from '../events.js';
import { getRunner, realRunner, setRunner } from '../exec.js';
import { createPR } from '../github.js';
import { detectFrom } from '../guild/checks.js';
import { canPush, inspectionSummary } from '../guild/inspect.js';
import { paths } from '../home.js';
import { districtOrigin, quarterOrigin } from '../layout.js';
import { query, record } from '../ledger.js';
import { analysesSettled, earnedFloors, getRepo, holdAuditTrigger, listRepos, nextSlot, updateEarnedFloor, updateRepoMarket } from '../repos.js';
import { assertSampleHome, SAMPLE, SAMPLE_INSTALLED, SAMPLE_ISSUES, sampleCodexHome, sampleGeminiHome, sampleGh, samplePRs, sampleProjectsDir, sampleReading, SAMPLE_TREES, useSampleFolders } from '../sample.js';
import { award, bidList, cityFailureCost, coolOff, eligibleAgents, NO_SLOT, openBidding } from './bids.js';
import { getSettings } from '../settings.js';
import { storedCalibration } from '../usage.js';
import { charge, unattended } from './budget.js';
import { agent as storedAgent, AGENT_TOOLS, agentTowerId, firm, hireSeed, listAgents, listFirms, seedFirms } from './firms.js';
import { attachRun, dismissProposed, job as storedJob, listJobs, pollJobs, postManualJob, proposeHarnessJob, settleJobEffects, transition } from './jobs.js';
import { installMilestones } from './milestones.js';
import { activeTrips, EXCHANGE, homeFromSchool, homeOf, siteOf, startTrip } from './trips.js';
import { campusOrigin } from '../school/campus.js';
import { grant, mayAct, noteActed, noteActResult, revoke, revokeOnRevert } from '../school/autonomy.js';
import { agreement } from '../school/decisions.js';
import { rowsFor } from '../school/datasets.js';
import { markCurrent, putNetRow } from '../school/nets.js';
import { schoolRoster } from '../school/roster.js';
import { PINS, type TrainerStatus } from '../school/trainer-env.js';
import { voyages as storedVoyages } from '../school/voyage-table.js';
import { AGREE, ARENA, COMMISSION, itemKey, LORA, SEALED_USES, VOYAGE } from '../../shared/school-rules.js';
import { agentCalibration, reputation, reputationLog, resolvedBids, type Resolved } from './reputation.js';
import { localDay, writeDailyReport } from './report.js';
import { haltRepo, listRuns, run as storedRun } from './runs.js';
import { agentFloorId, layJobFloors, layScar, pollPRs, repoFloorId, repoTowerId, resetShipping } from './ship.js';
import { bankruptcyTick, dailyTick, installTreasury, payCommission, sellDarkTowers, settle } from './treasury.js';

export { SAMPLE_INSTALLED, sampleReading } from '../sample.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/**
 * His plan as the sample has measured it (Task 39): 1% of the five-hour
 * window is about 58,000 weighted tokens, from 14 pairs of readings.
 */
export const SAMPLE_CALIBRATION = { value: 58_000, samples: 14 } as const;
/** Weighted tokens per credit at the stored calibration (a credit is 0.1% of the window). */
const tokensPerCredit = (): number => storedCalibration().value * CREDIT_PCT;

const iso = (ms: number = Date.now()) => new Date(ms).toISOString();
const sha = (seed: string) => createHash('sha1').update(seed).digest('hex');
const round2 = (x: number) => Math.round(x * 100) / 100;

const TIER_SIZE: Record<Tier, FloorSize> = { low: 'small', normal: 'medium', high: 'large' };

/** The ledger as reputation reads it, resolved once: what one bid, or one round of them, calibrates against. */
type Book = { log: ReturnType<typeof reputationLog>; resolved: Resolved[] };
function ledgerBook(): Book {
  const log = reputationLog();
  return { log, resolved: resolvedBids(log) };
}
const SITE_OF: Record<RunStage, SiteStage> = {
  preparing: 'crane',
  installing: 'crane',
  working: 'framing',
  inspecting: 'inspecting',
  shipping: 'curing',
  'awaiting-reviewer': 'inspecting',
  waiting: 'waiting',
  done: 'teardown',
};
const LIVE_STAGES: RunStage[] = ['preparing', 'installing', 'working', 'inspecting', 'shipping'];

// ---------------------------------------------------------------- the scripted clock

/**
 * While the history is written, `Date` reads the story's time rather than
 * the wall's, so every record, row and file the market writes lands where
 * the story puts it. Restored before seedEconomy returns, whatever happens.
 */
function scriptTime(start: number): { set(ms: number): void; restore(): void } {
  const Real = Date;
  let t = start;
  const Scripted = function (this: unknown, ...args: unknown[]) {
    if (!new.target) return new Real(t).toString();
    return Reflect.construct(Real, args.length ? args : [t], new.target);
  } as unknown as DateConstructor;
  Object.setPrototypeOf(Scripted, Real);
  (Scripted as { prototype: Date }).prototype = Real.prototype;
  (Scripted as { now: () => number }).now = () => t;
  globalThis.Date = Scripted;
  return {
    set: (ms) => {
      t = ms;
    },
    restore: () => {
      globalThis.Date = Real;
    },
  };
}

/** A small seeded PRNG (mulberry32), so the same `now` writes the same story. */
function rng(seed: string): () => number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- the cast

const REPO = {
  H: 'tidewater/harbor-ledger',
  A: 'lantern/assay-kit',
  K: 'hoshi/kumo',
  Q: 'ferro/quarry',
  F: 'kestrel/fieldnotes',
} as const;
type RepoKey = keyof typeof REPO;
const MARKET_REPOS = Object.values(REPO);

/** How much more Lodestar's failed runs cost: enough to sink it below zero, not to the bench at -150, so its 72 hours run out. */
const LODESTAR_OVERSPEND = 1;

/** The sixth firm: it priced every big job and promised everything; it ran out of money in three days. */
const LODESTAR: Firm = {
  id: 'lodestar',
  name: 'Lodestar',
  root: 'beauxarts',
  motto: 'Any job, any size, this week.',
  slot: 0,
  balance: 300,
  status: 'active',
  negativeSince: null,
  bankruptAt: null,
  createdAt: '',
};

const CORIN_PERSONA = `# Corin Hale

## Who I am

I founded Lodestar on the idea that most estimates are padded. I take the large jobs other firms walk away from and I price them as if nothing will go wrong.

## How I work

I read the issue, find the module it names and rewrite it the way I would have written it. I trust my own reading of the code over its tests, and I say so in my bid.

## What I will not do without asking

Never without asking: delete a repo, force-push, rewrite history, change repo settings, secrets or visibility, touch billing, delete branches the city did not create.

## How I report

I end every answer with one JSON block and nothing after it.
`;

function lodestarAgent(at: string): Agent {
  const temperament = 'bold generalists';
  return {
    id: 'corin-hale',
    firmId: LODESTAR.id,
    name: 'Corin Hale',
    model: 'claude:opus',
    persona: 'Prices the big jobs nobody else will touch, and says yes before reading the tests.',
    temperament,
    instructions: CORIN_PERSONA,
    tools: [...AGENT_TOOLS],
    workflow: { shape: 'single' },
    memory: { examples: 2 },
    lineage: { origin: 'seeded', parents: [], generation: 0, at },
    silhouette: silhouetteFor(temperament),
    maxTurns: 60,
    capability: 'scifi',
    bidsOn: ['low', 'normal', 'high'],
    retired: false,
    retiredReason: null,
    towerIndex: 0,
  };
}

/** How each firm prices and how sure it says it is, as fractions of the job's value. */
const STYLE: Record<string, { price: [number, number]; confidence: [number, number]; plans: string[] }> = {
  'ashlar-vane': {
    price: [0.38, 0.46],
    confidence: [0.74, 0.86],
    plans: [
      'Read {file} and the tests beside it before changing anything. Write a test that fails the way the issue describes, then make the smallest change that passes it. Run the whole suite and every check the repo has, and read the diff once more against the issue before handing it in.',
      'Reproduce the bug first and keep the steps for the PR. Fix it where the fault is, not where it shows. Add a regression test in {test}, run every check, and ask for review with the reproduction attached.',
    ],
  },
  quickset: {
    price: [0.46, 0.58],
    confidence: [0.7, 0.82],
    plans: [
      'Find the fault in {file}, fix it where it is and add one test in {test} that fails without the fix. Run the suite and hand it in the same hour.',
      'A small change in {file}, written in the file\'s own style, with one test that covers it. The whole suite runs before I call it done.',
    ],
  },
  meridian: {
    price: [0.62, 0.72],
    confidence: [0.82, 0.9],
    plans: [
      'Plan first: map every caller of {file}, then decide where the fix belongs so none of them change behaviour by accident. Implement with tests for each caller that matters, run the full suite, and note in the PR what I deliberately left alone.',
    ],
  },
  kiln: {
    price: [0.22, 0.3],
    confidence: [0.62, 0.74],
    plans: [
      'Outline the change to {file} before writing it, then work through it in order: code, test in {test}, the full suite. Slow but every step checked.',
      'Read {file} end to end, write down the plan, then change it and add tests for what the issue asks. Run the checks twice.',
    ],
  },
  sparrow: {
    price: [0.36, 0.5],
    confidence: [0.64, 0.76],
    plans: [
      'One small change in {file} and a test in {test}. Run the tests. Nothing else touched.',
      'Fix the issue with the least code that does it, then run the tests.',
    ],
  },
  lodestar: {
    price: [0.42, 0.5],
    confidence: [0.88, 0.95],
    plans: [
      'Rework {file} properly rather than patching it: the module has outgrown its design, and the issue goes away with the rewrite. Tests updated to match.',
      'Replace the current approach in {file} with a cleaner one, since the issue is a symptom of it. I will update whatever tests disagree.',
    ],
  },
};

/** What a call costs on each model, in credits: a bid's plan call, and a run (a range). */
function modelCost(model: ModelRef): { bid: number; run: [number, number] } {
  if (model.startsWith('claude:opus')) return { bid: 7, run: [38, 62] };
  if (model.startsWith('claude:sonnet')) return { bid: 3.4, run: [12, 24] };
  if (model.startsWith('claude:haiku')) return { bid: 1.2, run: [4, 9] };
  // Local: about an hour on a large model at seconds * (0.001 + 0.0001 * GB) (ruling 1).
  return { bid: 0.4, run: [9, 16] };
}

/** A workflow that checks itself or plans first spends more on each run. */
const WORKFLOW_COST: Record<string, number> = { single: 1, vote: 1, 'plan-then-answer': 1.15, 'self-check': 1.4 };

/** Minutes of work per run on each model. */
function workMinutes(model: ModelRef): [number, number] {
  if (model.startsWith('claude:opus')) return [30, 55];
  if (model.startsWith('claude:sonnet')) return [20, 40];
  if (model.startsWith('claude:haiku')) return [12, 24];
  return [35, 65];
}

/** Plausible files on each repo: a source file and where its test lives. */
const FILES: Record<RepoKey, string[]> = {
  H: ['src/schedule/days.ts', 'src/manifest/csv.ts', 'src/fees/tariff.ts', 'src/invoice/pdf.ts', 'src/pilots/bookings.ts', 'src/crew/roster.ts', 'src/sync/worker.ts', 'src/search/index.ts', 'src/map/berths.ts', 'src/customs/forms.ts', 'src/tides/tables.ts', 'src/audit/log.ts', 'docs/fees.md'],
  A: ['assay/custody/export.py', 'assay/intake/lots.py', 'assay/freezer/map.py', 'assay/labels/printer.py', 'assay/lims/bridge.py', 'assay/results/units.py', 'assay/audit/trail.py', 'assay/batch/import_csv.py', 'assay/search/plates.py'],
  K: ['cache/tiles.go', 'render/ramp.go', 'feed/station.go', 'alerts/alerts.go', 'nowcast/extrapolate.go', 'server/health.go', 'dashboard/widget.go', 'radar/tiles.go'],
  Q: ['src/row/from_row.rs', 'src/planner/join.rs', 'src/migrate/mod.rs', 'src/stmt/cache.rs', 'src/build/window.rs', 'benches/insert.rs', 'src/build/quote.rs', 'docs/planner.md'],
  F: ['Sources/Import/GPXParser.swift', 'Sources/Survey/Form.swift', 'Sources/Species/Search.swift', 'Sources/Export/CSV.swift', 'Sources/Tally/Counter.swift', 'Sources/Photos/Notes.swift', 'Sources/Map/Pins.swift'],
};

function testFor(file: string): string {
  if (file.endsWith('.md')) return file;
  if (file.endsWith('.go')) return file.replace(/\.go$/, '_test.go');
  if (file.endsWith('.py')) return file.replace(/^assay\/(\w+)\/(\w+)\.py$/, 'tests/$1/test_$2.py');
  if (file.endsWith('.rs')) return `tests/${file.split('/').pop()!.replace(/\.rs$/, '')}.rs`;
  if (file.endsWith('.swift')) return file.replace(/^Sources\/(\w+)\/(\w+)\.swift$/, 'Tests/$1Tests/$2Tests.swift');
  return file.replace(/^src\//, 'test/').replace(/\.ts$/, '.test.ts');
}

/** The source file a title is most likely about: the one whose path shares the most words with it. */
function fileFor(key: RepoKey, title: string, r: () => number): string {
  const words = new Set(title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  let best: string[] = [];
  let bestScore = -1;
  for (const f of FILES[key]) {
    const score = f.toLowerCase().split(/[^a-z0-9]+/).filter((w) => words.has(w) || words.has(`${w}s`) || words.has(w.replace(/s$/, ''))).length;
    if (score > bestScore) {
      best = [f];
      bestScore = score;
    } else if (score === bestScore) best.push(f);
  }
  return best[Math.floor(r() * best.length)];
}

// ---------------------------------------------------------------- the history

type Attempt = { agent: string; end: 'merged' | 'failed' | 'closed' };
interface Story {
  /** Days after the firms were seeded (eight days before `now`). */
  day: number;
  repo: RepoKey;
  tier: Tier;
  title: string;
  by: Attempt[];
  /** A day his revert of the merge landed on the default branch. */
  revertDay?: number;
  /** The day he merged the PR, when the story fixes it (else his own time, 1.2 to 11 hours after it shipped). */
  mergeDay?: number;
  /** The city merged it on its own, under his grant of this kind on the repo (Phase 4 Task 29): `autonomy.acted` before, its result after. */
  city?: WorkKind;
}

/** The four jobs on the board when the daily tick sells Lodestar's tower and Quickset hires. */
const BOARD_DAY = 5.998;

const m = (agent: string): Attempt => ({ agent, end: 'merged' });
const f = (agent: string): Attempt => ({ agent, end: 'failed' });
const c = (agent: string): Attempt => ({ agent, end: 'closed' });

/**
 * Eight days of jobs, in the order they were posted. Lodestar's four merges
 * come first, then its five failures (each picked up again by another firm),
 * which take it below zero; it is bankrupt 72 hours later and its tower is
 * sold on day 6, when four jobs are on the board and Quickset alone can
 * afford to hire. Days 6.0 to 6.003 are that board.
 */
const HISTORY: Story[] = [
  // He left the first harbor PR until the next morning, so assay-kit's large first floor held the skyline for a few hours (Task 9: a mast that was lit once).
  { day: 0.2, repo: 'H', tier: 'normal', title: 'Customs forms: prefill the IMO number from the vessel record', by: [m('priya-rao')], mergeDay: 0.9 },
  { day: 0.25, repo: 'A', tier: 'high', title: 'LIMS bridge times out on batches over 500 samples', by: [m('corin-hale')] },
  { day: 0.3, repo: 'K', tier: 'low', title: 'Add a /healthz endpoint for the Pi watchdog', by: [m('wren-sparrow')] },
  { day: 0.4, repo: 'H', tier: 'normal', title: "Pilot booking form loses the pilot's phone number on save", by: [m('ines-ashlar')] },
  { day: 0.5, repo: 'H', tier: 'low', title: 'Manifest export: add the gross tonnage column', by: [m('mack-quickset')] },
  { day: 0.6, repo: 'H', tier: 'normal', title: 'Audit log entries for fee overrides do not record who made them', by: [m('corin-hale')] },
  { day: 0.7, repo: 'Q', tier: 'normal', title: 'Migrations: run each file in its own transaction', by: [m('oskar-kiln')] },
  { day: 0.8, repo: 'H', tier: 'high', title: 'Sync worker retries forever after a 409 from the customs API', by: [m('ola-bergstrom')] },
  { day: 0.9, repo: 'K', tier: 'normal', title: 'Rain nowcast: extrapolate 30 minutes when the cells are small', by: [m('priya-rao')] },
  { day: 1.0, repo: 'F', tier: 'low', title: 'Species list search ignores accents', by: [m('wren-sparrow')] },
  { day: 1.05, repo: 'K', tier: 'high', title: 'Radar tiles: support the 512 px tile size', by: [m('corin-hale')] },
  { day: 1.1, repo: 'F', tier: 'low', title: 'Survey form: remember the last observer between sessions', by: [m('mack-quickset')] },
  { day: 1.2, repo: 'A', tier: 'high', title: 'Speed up the results search on the plate view', by: [m('ines-ashlar')] },
  { day: 1.3, repo: 'K', tier: 'normal', title: 'Station feed parser drops readings with no wind gust', by: [m('bruno-kiln')] },
  { day: 1.4, repo: 'Q', tier: 'normal', title: 'Window functions: support ROWS BETWEEN in the builder', by: [m('corin-hale')] },
  { day: 1.45, repo: 'H', tier: 'low', title: 'Document the fee override workflow in docs/fees.md', by: [m('juno-pike')] },
  { day: 1.5, repo: 'H', tier: 'normal', title: 'Berth map: show draught limits on hover', by: [m('priya-rao')] },
  { day: 1.6, repo: 'A', tier: 'low', title: 'Barcode labels print at 300 dpi on the 203 dpi printer', by: [m('mack-quickset')] },
  { day: 1.7, repo: 'H', tier: 'high', title: 'Search index rebuild blocks the API for 40 seconds', by: [f('corin-hale'), m('ines-ashlar')] },
  { day: 1.9, repo: 'A', tier: 'normal', title: 'Batch import: report every bad row, not just the first', by: [f('corin-hale'), m('priya-rao')] },
  // The city merged these two itself, under his merge:low grant on kumo (Task 29).
  { day: 2.0, repo: 'K', tier: 'low', title: 'Station list: sort stations by distance from home', by: [m('wren-sparrow')], city: 'merge:low' },
  { day: 2.1, repo: 'K', tier: 'normal', title: 'Alerts fire twice when two stations cross the threshold together', by: [f('corin-hale'), m('ola-bergstrom')] },
  { day: 2.2, repo: 'A', tier: 'normal', title: 'Freezer map: show free slots per rack', by: [m('priya-rao')] },
  { day: 2.3, repo: 'Q', tier: 'high', title: 'Prepared statements leak when a query is dropped mid-iteration', by: [f('corin-hale'), m('hal-meridian')] },
  { day: 2.4, repo: 'H', tier: 'normal', title: 'Customs forms: validate the HS code against the 2027 schedule', by: [m('oskar-kiln')] },
  { day: 2.5, repo: 'F', tier: 'normal', title: 'Tally counter resets when the app goes to the background', by: [f('corin-hale'), m('teodor-vane')] },
  { day: 2.6, repo: 'H', tier: 'low', title: 'Crew roster CSV import ignores the rank column', by: [m('mack-quickset')] },
  { day: 2.7, repo: 'H', tier: 'low', title: 'Crew roster: sort by watch, then surname', by: [m('wren-sparrow')] },
  { day: 2.8, repo: 'A', tier: 'normal', title: 'Freezer map: flag racks warmer than -70 C', by: [m('teodor-vane')] },
  { day: 2.9, repo: 'H', tier: 'normal', title: 'Port fees: weekend surcharge applied on bank holidays too', by: [m('priya-rao')] },
  { day: 3.0, repo: 'K', tier: 'normal', title: 'Dashboard widget flickers on every tile refresh', by: [m('oskar-kiln')] },
  { day: 3.1, repo: 'Q', tier: 'normal', title: "Migrations: refuse to run when an applied file's checksum changed", by: [m('ines-ashlar')] },
  { day: 3.2, repo: 'A', tier: 'low', title: 'Sample intake rejects lot numbers with a slash', by: [m('wren-sparrow')] },
  { day: 3.3, repo: 'H', tier: 'high', title: 'Speed up the manifest search on large voyages', by: [m('hal-meridian')] },
  { day: 3.4, repo: 'K', tier: 'normal', title: 'Alerts: quiet hours from 23:00 to 07:00', by: [m('mack-quickset')] },
  { day: 3.5, repo: 'Q', tier: 'normal', title: 'Prepared statements: cache by SQL text, not by call site', by: [m('bruno-kiln')] },
  { day: 3.6, repo: 'A', tier: 'normal', title: 'Assay results: keep the units the instrument reported', by: [m('priya-rao')] },
  { day: 3.7, repo: 'A', tier: 'low', title: 'Add tests for the custody chain signatures', by: [m('juno-pike')] },
  { day: 3.8, repo: 'H', tier: 'low', title: 'Invoice PDF cuts off long vessel names', by: [m('wren-sparrow')] },
  { day: 3.9, repo: 'K', tier: 'normal', title: 'Tile cache: serve stale tiles while a refresh is in flight', by: [m('ola-bergstrom')] },
  // Reverted yesterday, inside the brief's window (Task 9).
  // Merged by the city under its merge:normal grant on fieldnotes, which his revert revoked (Task 29).
  { day: 4.0, repo: 'F', tier: 'normal', title: 'Photo notes: keep the EXIF location when a photo is attached', by: [m('teodor-vane')], revertDay: 7.3, city: 'merge:normal' },
  { day: 4.1, repo: 'Q', tier: 'normal', title: 'Typed rows: support chrono timestamps behind a feature flag', by: [m('oskar-kiln')] },
  { day: 4.2, repo: 'A', tier: 'normal', title: 'Audit trail: record who voided a result and why', by: [m('ines-ashlar')] },
  { day: 4.4, repo: 'H', tier: 'normal', title: 'Pilot bookings: warn when two pilots are booked for one tide', by: [m('priya-rao')] },
  { day: 4.5, repo: 'Q', tier: 'high', title: 'Join planner picks a full scan when an index covers the join', by: [c('hal-meridian')] },
  { day: 4.6, repo: 'H', tier: 'low', title: 'Lint: fix the no-floating-promises warnings in src/sync', by: [m('mack-quickset')] },
  { day: 4.8, repo: 'A', tier: 'normal', title: 'LIMS bridge: map the new result codes from the vendor', by: [m('bruno-kiln')] },
  { day: 4.9, repo: 'F', tier: 'low', title: 'Map pins: keep the pin colour per species', by: [m('wren-sparrow')] },
  { day: 5.0, repo: 'Q', tier: 'normal', title: 'Typed rows: derive FromRow for tuple structs', by: [m('priya-rao')] },
  { day: 5.1, repo: 'F', tier: 'low', title: 'Export to CSV: include the GPS accuracy column', by: [m('mack-quickset')] },
  { day: 5.2, repo: 'K', tier: 'low', title: 'Document the colour ramp in the README', by: [m('juno-pike')], city: 'merge:low' },
  { day: 5.3, repo: 'H', tier: 'normal', title: 'Replace moment with Intl in the schedule view', by: [m('ines-ashlar')] },
  { day: 5.4, repo: 'A', tier: 'high', title: 'Batch import: stream large CSVs instead of loading them whole', by: [m('oskar-kiln')] },
  { day: 5.45, repo: 'K', tier: 'low', title: 'Station feed: drop readings stamped in the future', by: [f('wren-sparrow'), f('mack-quickset')] },
  { day: 5.6, repo: 'H', tier: 'low', title: 'Berth schedule print view drops the last row on A4', by: [m('priya-rao')] },
  { day: 5.9, repo: 'Q', tier: 'low', title: 'Docs: fix the broken links in the README badges', by: [m('wren-sparrow')] },
  // The board on the morning Lodestar's tower was sold (day 6): four jobs open at the daily tick.
  { day: BOARD_DAY, repo: 'Q', tier: 'normal', title: 'Docs site: the join planner page runs its examples against a stale schema', by: [m('ola-bergstrom')] },
  { day: BOARD_DAY, repo: 'K', tier: 'normal', title: 'Station feed: back off instead of retrying every second', by: [m('ines-ashlar')] },
  { day: BOARD_DAY, repo: 'H', tier: 'normal', title: 'Invoice numbering restarts at 1 when the year changes', by: [m('mack-quickset')] },
  { day: BOARD_DAY, repo: 'A', tier: 'normal', title: 'Label printer queue drops jobs when the printer wakes', by: [m('priya-rao')] },
  { day: 6.25, repo: 'H', tier: 'normal', title: 'Add tests for the tariff rounding rules', by: [m('dagny-hollis')] },
  { day: 6.5, repo: 'K', tier: 'normal', title: 'Colour ramp: read the palette from config instead of constants', by: [m('bruno-kiln')] },
  { day: 6.6, repo: 'Q', tier: 'low', title: 'Benchmarks: add a bench for 10k row inserts', by: [m('teodor-vane')] },
  { day: 6.7, repo: 'Q', tier: 'low', title: 'Add property tests for the identifier quoting', by: [m('dagny-hollis')] },
  { day: 6.9, repo: 'A', tier: 'high', title: "Chain of custody: sign each transfer with the operator's key", by: [m('hal-meridian')] },
  { day: 7.0, repo: 'H', tier: 'normal', title: 'Harbor map: berth labels overlap at low zoom', by: [m('ola-bergstrom')] },
  // Merged by the city last night under its merge:normal grant on quarry, which he revoked by hand this morning (Task 29).
  { day: 7.1, repo: 'Q', tier: 'normal', title: 'Query builder: quote identifiers that clash with SQL keywords', by: [m('oskar-kiln')], city: 'merge:normal' },
  { day: 7.2, repo: 'A', tier: 'low', title: 'Sample intake: trim spaces from pasted lot numbers', by: [m('mack-quickset')] },
  { day: 7.25, repo: 'A', tier: 'normal', title: 'Add tests for the freezer map slot counts', by: [m('dagny-hollis')] },
  { day: 7.3, repo: 'H', tier: 'normal', title: 'Tide tables cache misses on every request after midnight', by: [m('priya-rao')] },
];

/** The day a merge of Lodestar's was the last it would see. */
const HISTORY_DAYS = 8;

/**
 * The school's graduate in the sample, in the engine's shape (lora.ts `graduate()`, Task 27): qwen2.5-coder 7b
 * fine-tuned on his verified work, graduated on a sealed race on the harbor's arena. Hired through the school's
 * roster (roster.ts `schoolRoster()`) and makeAgent, it is `grad-qwen25c7-1`, named Ada Quarry. Its LoRA's record
 * (an id lora.ts accepts) is written by finishSchool().
 */
export const SAMPLE_GRADUATE: Graduate = {
  id: 'grad-qwen25c7-1',
  model: 'mlx:grad-qwen25c7-1',
  base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
  loraId: 'lora-7a2c91e4',
  sealed: { value: 0.61, lo: 0.52, hi: 0.7, n: 15 },
  baseSealed: { value: 0.47, lo: 0.38, hi: 0.56, n: 15 },
  vsBase: { diff: 0.14, lo: 0.06, hi: 0.22 },
  examples: 112,
  arenas: ['arena-harbor-ledger-1'],
  at: '',
  agentId: null,
};

// ---------------------------------------------------------------- storage the market keeps private

function saveRun(r: Run): void {
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
}

function saveBidRow(id: string, jobId: string, row: object): void {
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(id, jobId, JSON.stringify(row));
}

/** The bid a job was awarded to. */
function awardedBid(j: Job): Bid {
  const row = openDb().prepare('SELECT json FROM bids WHERE id = ?').get(j.awardedBid ?? '') as { json: string } | undefined;
  const bid = row ? (JSON.parse(row.json) as { bid?: Bid }).bid : undefined;
  if (!bid) throw new Error(`sample economy: ${j.title} has no awarded bid`);
  return bid;
}

function runRoot(runId: string): string {
  const dir = join(paths().runs, runId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeLog(runId: string, lines: RunLogLine[], live = false): void {
  const file = join(runRoot(runId), 'log.jsonl');
  appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''));
  if (live) for (const line of lines) emit('run.log', { runId, line });
}

function familyOf(model: ModelRef): string {
  return model.startsWith('ollama:') ? model.slice('ollama:'.length) : model.slice(model.indexOf(':') + 1);
}

/** A model call's usage that charge() turns into exactly `credits` at the stored calibration. */
function usageOf(model: ModelRef, credits: number) {
  return model.startsWith('ollama:')
    ? { weightedTokens: 0, seconds: Math.round(credits / 0.002), usd: 0, credits }
    : { weightedTokens: credits * tokensPerCredit(), seconds: 0, usd: 0, credits };
}

// ---------------------------------------------------------------- one job, step by step

/** The market's own steps for one job, at whatever time the clock reads. */
class Pipeline {
  constructor(private readonly r: () => number) {}

  private pick<T>(xs: T[]): T {
    return xs[Math.floor(this.r() * xs.length)];
  }

  private between(lo: number, hi: number): number {
    return lo + this.r() * (hi - lo);
  }

  /** A plan in the firm's own voice. */
  plan(a: Agent, j: Job): string {
    const key = Object.keys(REPO).find((k) => REPO[k as RepoKey] === j.repo) as RepoKey | undefined;
    const file = j.scope.find((s) => !s.includes('*')) ?? (key ? fileFor(key, j.title, this.r) : j.scope[0] ?? 'the module');
    const what = j.title.charAt(0).toLowerCase() + j.title.slice(1).replace(/:/g, ',');
    return this.pick(STYLE[a.firmId]?.plans ?? STYLE.quickset.plans).replace(/\{file\}/g, file).replace(/\{test\}/g, testFor(file)).replace(/\{what\}/g, what);
  }

  /**
   * One agent's bid, charged to its firm and recorded as bid.placed. A bid
   * outside the job's current round (after its close, or on a job no longer
   * bidding) is refused before anything is charged.
   */
  bid(j: Job, a: Agent, price: number, confidence: number, plan: string = this.plan(a, j), now: number = Date.now(), book: Book = ledgerBook()): Bid {
    const round = storedJob(j.id);
    if (!roundOpen(round, now)) throw new Error(`sample economy: ${a.id}'s bid on ${j.title} is outside its round (${round?.status ?? 'gone'}, closing ${round?.bidsCloseAt ?? 'never'})`);
    const cost = modelCost(a.model).bid * (a.workflow.shape === 'vote' ? a.workflow.n ?? 3 : 1);
    const charged = charge({ runId: null, firmId: a.firmId, model: a.model, kind: 'bid', usage: usageOf(a.model, cost), unattended: false, at: Date.now(), minCredits: cost });
    const rep = reputation(a.firmId, book.log, book.resolved);
    const cal = calibrate(confidence, agentCalibration(a.id, book.log, book.resolved).overclaim);
    const bid: Bid = {
      id: `bid-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      jobId: j.id,
      firmId: a.firmId,
      agentId: a.id,
      plan,
      price,
      confidence,
      calibrated: cal,
      appraisal: rep.passRate[TIER_SIZE[j.tier]] ?? null,
      appraisalSource: 'firm',
      // Dec 3: the EV the award ranks by counts what a failure would cost the city.
      ev: expectedValue(cal, j.value, price, cityFailureCost(j).credits),
      cost: charged,
      at: iso(),
    };
    saveBidRow(bid.id, j.id, { round: storedJob(j.id)?.bidsCloseAt, bid });
    record('bid.placed', { bid, calls: a.workflow.shape === 'vote' ? a.workflow.n ?? 3 : 1, charged: { kind: 'bid', credits: charged, by: 'budget' } });
    emit('bid.placed', { bid });
    return bid;
  }

  /** An agent that could not bid this round (it costs nothing: no plan call finished). */
  satOut(j: Job, a: Agent, reason: string): void {
    const s = { jobId: j.id, agentId: a.id, firmId: a.firmId, reason, note: `sat out: ${reason}`, at: iso() };
    saveBidRow(`sat-${randomUUID().replace(/-/g, '').slice(0, 12)}`, j.id, { round: storedJob(j.id)?.bidsCloseAt, satOut: s });
    emit('bid.satOut', { satOut: s });
  }

  /** The firm's own price and confidence for a job, before the award's arithmetic. */
  quote(a: Agent, j: Job): { price: number; confidence: number } {
    const s = STYLE[a.firmId] ?? STYLE.quickset;
    return { price: round2(j.value * this.between(...s.price)), confidence: round2(this.between(...s.confidence)) };
  }

  /**
   * A round the story's `winner` wins: its bid has a positive expected value
   * and each rival's is lower (a rival over the line raises its price, as a
   * firm that wants the margin does). Rivals are other eligible agents.
   */
  round(j: Job, winner: Agent, rivals: Agent[], sitOut: Agent | null = null, plans: Record<string, string> = {}): Bid {
    // The ledger, read and resolved once for the round: no bid of it resolves before the award.
    const book = ledgerBook();
    const w = this.quote(winner, j);
    const wOver = agentCalibration(winner.id, book.log, book.resolved).overclaim;
    // On a job's last attempt the award takes only an even chance or better (winBar): the story's winner states one its record allows.
    if (j.attempts >= MAX_ATTEMPTS - 1 && calibrate(w.confidence, wOver) < COUNTER_MIN_P) w.confidence = round2(Math.min(0.99, (COUNTER_MIN_P + 0.05) / Math.max(0.01, 1 - wOver)));
    const wCal = calibrate(w.confidence, wOver);
    // What a failure would cost the city (Dec 3): the award's EV counts (1 - p) of it, so the story's prices do too.
    const F = cityFailureCost(j).credits;
    const lost = (p: number) => (1 - p) * F;
    if (wCal * j.value - lost(wCal) - w.price < 0.12 * j.value) w.price = round2(Math.max(1, wCal * j.value - lost(wCal) - 0.12 * j.value));
    const wEv = expectedValue(wCal, j.value, w.price, F);
    const quotes = rivals.map((a) => {
      const q = this.quote(a, j);
      const cal = calibrate(q.confidence, agentCalibration(a.id, book.log, book.resolved).overclaim);
      if (expectedValue(cal, j.value, q.price, F) >= wEv - 0.5) q.price = round2(Math.min(j.value, cal * j.value - lost(cal) - wEv + 1 + this.r() * 3));
      if (expectedValue(cal, j.value, q.price, F) >= wEv - 0.5) q.confidence = round2(Math.max(0.3, q.confidence - 0.2));
      return { a, q };
    });
    let won: Bid | null = null;
    // Bids come in as the plan calls finish: the cheap local ones last.
    const order = [{ a: winner, q: w }, ...quotes].sort(() => this.r() - 0.5);
    for (const { a, q } of order) {
      const b = this.bid(j, a, q.price, q.confidence, plans[a.id], undefined, book);
      if (a.id === winner.id) won = b;
    }
    if (sitOut) this.satOut(j, sitOut, NO_SLOT);
    return won!;
  }

  /** The award, by the market's own rule; the story's winner must come out on top. */
  award(j: Job, expected: Bid): Job {
    const close = Date.parse(storedJob(j.id)!.bidsCloseAt!);
    const chosen = award(storedJob(j.id)!, Math.max(Date.now(), close));
    if (chosen?.id !== expected.id) {
      const why = (query({ kind: 'job.awarded' }).at(-1)?.data as { why?: string } | undefined)?.why ?? '';
      throw new Error(`sample economy: ${j.title} went to ${chosen?.agentId ?? 'nobody'}, not ${expected.agentId}: ${why}`);
    }
    return storedJob(j.id)!;
  }

  /** The run starts: preparing, as the runner begins one. */
  begin(j: Job, bid: Bid): Run {
    const a = storedAgent(bid.agentId)!;
    const id = `run-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const r: Run = {
      id,
      jobId: j.id,
      bidId: bid.id,
      agentId: a.id,
      firmId: a.firmId,
      repo: j.repo,
      model: a.model,
      branch: `palimpsest/${j.id}`,
      dir: null,
      baseSha: null,
      headSha: null,
      stage: 'preparing',
      outcome: null,
      endedReason: null,
      progress: { toolCalls: 0, filesChanged: 0, testsRun: 0, turns: 0, weightedTokens: 0, credits: 0, refusals: 0 },
      startedAt: iso(),
      endedAt: null,
      prNumber: null,
      prUrl: null,
      mergeSha: null,
      inspectionId: null,
      scar: false,
      unattended: new Date().getHours() >= 23 || new Date().getHours() < 7,
      summary: null,
    };
    attachRun(j.id, id);
    runRoot(id);
    saveRun(r);
    record('run.started', { runId: id, jobId: j.id, run: r });
    emit('run.started', { run: r });
    return this.stage(r, 'preparing');
  }

  stage(r: Run, stage: RunStage, patch: Partial<Run> = {}): Run {
    const next: Run = { ...r, ...patch, stage };
    saveRun(next);
    record('run.stage', { runId: r.id, jobId: r.jobId, stage, at: iso() });
    emit('run.stage', { runId: r.id, stage });
    return next;
  }

  /** The install stage's check, as the runner records it. */
  install(r: Run): Run {
    const repo = getRepo(r.repo)!;
    const next = this.stage(r, 'installing', { baseSha: sha(`${r.repo}@main@${r.startedAt}`) });
    if (repo.checks?.install) this.checkDone(next, { name: 'install', status: 'pass', detail: repo.checks.install, durationMs: Math.round(this.between(9, 40) * 1000), logPath: null, testsRun: null });
    return next;
  }

  working(r: Run): Run {
    transition(storedJob(r.jobId)!, 'running', { runId: r.id });
    return this.stage(r, 'working');
  }

  /** The agent stops: its run is charged, the engine commits and records the diff, the job goes to inspection. */
  finishWork(r: Run, o: { files: string[]; lines: number; credits: number; summary: string; patch?: string }): Run {
    const credits = charge({ runId: r.id, firmId: r.firmId, model: r.model, kind: 'run', usage: usageOf(r.model, o.credits), unattended: r.unattended, at: Date.now(), minCredits: o.credits });
    const turns = Math.round(this.between(8, 30));
    // A run the log already counted keeps its counts; the rest are what a run of its size does.
    const counted = r.progress.turns > 0;
    const progress = {
      toolCalls: counted ? r.progress.toolCalls : turns * 2 + Math.round(this.r() * 6),
      filesChanged: o.files.length,
      testsRun: counted ? r.progress.testsRun : Math.round(this.between(12, 320)),
      turns: counted ? r.progress.turns : turns,
      weightedTokens: r.model.startsWith('ollama:') ? 0 : Math.round(credits * tokensPerCredit()),
      credits,
      refusals: r.progress.refusals,
    };
    const head = sha(`${r.id}@head`);
    const next: Run = { ...r, headSha: head, progress, summary: o.summary };
    saveRun(next);
    const patch = o.patch ?? o.files.map((file) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`).join('');
    const patchPath = join(runRoot(r.id), 'diff.patch');
    writeFileSync(patchPath, patch);
    record('run.diff', { runId: r.id, jobId: r.jobId, headSha: head, baseSha: r.baseSha, files: o.files, lines: o.lines, sha256: createHash('sha256').update(patch).digest('hex'), patchPath });
    transition(storedJob(r.jobId)!, 'inspecting');
    return this.stage(next, 'inspecting');
  }

  checkDone(r: Run, check: CheckResult): void {
    record('check.done', { runId: r.id, jobId: r.jobId, check });
    emit('check.done', { runId: r.id, check });
  }

  /** The repo's checks as one inspection runs them: every command it has, then scope and review. */
  checks(r: Run, failing: CheckName | null): CheckResult[] {
    const repo = getRepo(r.repo)!;
    const out: CheckResult[] = [];
    const ms = () => Math.round(this.between(4, 90) * 1000);
    for (const name of ['install', 'test', 'typecheck', 'lint', 'build'] as const) {
      const cmd = repo.checks?.[name] ?? null;
      if (!cmd) {
        if (name !== 'install') out.push({ name, status: 'skipped', detail: `No ${name} command: skipped, never counted as a pass.`, durationMs: 0, logPath: null, testsRun: null });
        continue;
      }
      const tests = name === 'test' ? r.progress.testsRun || Math.round(this.between(20, 300)) : null;
      if (failing === name) out.push({ name, status: 'fail', detail: `${cmd}: 2 of ${tests ?? 0} tests failed, both in the file the change touched`, durationMs: ms(), logPath: null, testsRun: tests });
      else out.push({ name, status: 'pass', detail: cmd, durationMs: ms(), logPath: null, testsRun: tests });
    }
    out.push({ name: 'scope', status: 'pass', detail: 'Every changed file is inside the job\'s scope.', durationMs: 3, logPath: null, testsRun: null, offenders: [] });
    return out;
  }

  /**
   * Another firm's reviewer reads the change; the inspection is recorded as
   * the guild records it. `outOfScope` fails the scope check with the
   * guild's own words, and `design` adds the design judgement a change to
   * the screens gets.
   */
  inspect(r: Run, o: { passed: boolean; reviewer: Agent; failing?: CheckName | null; concerns?: string[]; outOfScope?: Array<{ path: string; why: string }>; design?: { check: CheckResult; design: NonNullable<Inspection['design']> }; logs?: Partial<Record<CheckName, string>> }): Inspection {
    const checks = this.checks(r, o.failing ?? null);
    // Each check's output kept in the run's folder, as the guild keeps it.
    for (const c of checks) {
      const text = o.logs?.[c.name];
      if (!text) continue;
      const dir = join(runRoot(r.id), 'checks');
      mkdirSync(dir, { recursive: true });
      c.logPath = join(dir, `${c.name}.log`);
      writeFileSync(c.logPath, text);
    }
    if (o.outOfScope?.length) {
      const at = checks.findIndex((x) => x.name === 'scope');
      checks[at] = { ...checks[at], status: 'fail', detail: o.outOfScope.map((x) => `${x.path} ${x.why}`).join('\n'), offenders: o.outOfScope };
    }
    // As the guild does: a failed repo check skips the review call; scope and design alone still get one.
    const failedCheck = checks.some((x) => x.status === 'fail' && x.name !== 'scope');
    const reviewCost = round2(modelCost(o.reviewer.model).bid * 1.5);
    // The review call is skipped once a check has failed: the verdict is already decided (Task 15).
    if (!failedCheck) {
      charge({ runId: r.id, firmId: null, model: o.reviewer.model, kind: 'review', usage: usageOf(o.reviewer.model, reviewCost), unattended: r.unattended, at: Date.now(), minCredits: reviewCost });
      const approve = o.passed;
      const concerns = approve ? [] : (o.concerns ?? ['the change rewrites far more than the issue asks for, and two existing tests were edited to pass']);
      const notes = approve ? 'Reads right; the test covers the case in the issue.' : '';
      checks.push({
        name: 'review',
        status: approve ? 'pass' : 'fail',
        detail: approve ? `${o.reviewer.name}: reads right; the test covers the case in the issue.` : `${o.reviewer.name}: ${concerns.join('; ')}`,
        durationMs: Math.round(this.between(40, 160) * 1000),
        logPath: null,
        testsRun: null,
        notes,
        concerns,
      });
    }
    if (o.design) checks.push(o.design.check);
    const recorded = new Set(query({ kind: 'check.done', runId: r.id }).map((e) => (e.data as { check: CheckResult }).check.name));
    for (const check of checks) if (!recorded.has(check.name)) this.checkDone(r, check);
    const passed = o.passed && !checks.some((x) => x.status === 'fail');
    const i: Inspection = {
      id: `insp-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      runId: r.id,
      jobId: r.jobId,
      repo: r.repo,
      reviewerAgentId: failedCheck ? null : o.reviewer.id,
      reviewerFirmId: failedCheck ? null : o.reviewer.firmId,
      checks,
      passed,
      pushable: passed && canPush(checks),
      design: o.design?.design ?? null,
      cost: failedCheck ? 0 : reviewCost,
      at: iso(),
      inconclusive: null,
    };
    openDb().prepare('INSERT OR REPLACE INTO inspections (id, run_id, json) VALUES (?, ?, ?)').run(i.id, r.id, JSON.stringify(i));
    const j = storedJob(r.jobId)!;
    record('inspection.done', {
      inspectionId: i.id,
      runId: r.id,
      jobId: r.jobId,
      repo: r.repo,
      value: j.value,
      reviewerAgentId: i.reviewerAgentId,
      reviewerFirmId: i.reviewerFirmId,
      passed: i.passed,
      pushable: i.pushable,
      inconclusive: null,
      summary: inspectionSummary(i),
      inspection: i,
    });
    emit('inspection.done', { inspection: i });
    const strikes = passed ? 0 : (getRepo(r.repo)?.strikes ?? 0) + 1;
    if (strikes >= 3) throw new Error(`sample economy: a third failed inspection in a row on ${r.repo}`);
    updateRepoMarket(r.repo, { strikes });
    return i;
  }

  /** A failed inspection: the scar on the job site, the run ends failed, the job returns once (ruling 16). */
  fail(r0: Run, i: Inspection, lines: number): Run {
    const r: Run = { ...r0, inspectionId: i.id };
    saveRun(r);
    layScar(r, storedJob(r.jobId)!, lines);
    const ended: Run = { ...r, outcome: 'failed', endedReason: 'The change failed inspection.', endedAt: iso(), stage: 'done', scar: true };
    saveRun(ended);
    record('run.ended', { runId: r.id, jobId: r.jobId, outcome: 'failed', reason: ended.endedReason, summary: ended.summary, run: ended });
    emit('run.ended', { runId: r.id, outcome: 'failed', reason: ended.endedReason });
    const cur = storedJob(r.jobId)!;
    const failed = transition(cur, 'failed', { excludedFirms: [...cur.excludedFirms, r.firmId] }, { summary: inspectionSummary(i) });
    if (failed.attempts < 2) transition(failed, 'open', { runId: null, awardedBid: null, bidsCloseAt: null });
    return ended;
  }

  /** A passed inspection ships as a PR: the city's waiting floors go up on both towers. */
  async ship(r0: Run, i: Inspection, lines: number): Promise<Run> {
    let r: Run = { ...r0, inspectionId: i.id };
    saveRun(r);
    const j = transition(storedJob(r.jobId)!, 'shipping');
    r = this.stage(r, 'shipping');
    const pr = await createPR(r.repo, { head: r.branch, base: 'main', title: j.title, body: `${inspectionSummary(i)}\n\nPalimpsest-Job: ${j.id}` });
    const at = iso();
    record('pr.opened', { runId: r.id, jobId: j.id, repo: r.repo, number: pr.number, url: pr.url, branch: r.branch, headSha: r.headSha, at });
    const floor = layJobFloors(r, j, { kind: 'pr', refs: [`#${pr.number}`], url: pr.url, lines, state: 'waiting', at });
    transition(storedJob(j.id)!, 'waiting', { floorId: floor.id });
    return this.stage(r, 'waiting', { prNumber: pr.number, prUrl: pr.url });
  }

  /** He merges the PR; the market's own poll finds it, lights the floors and pays the firm. */
  async merge(r: Run): Promise<void> {
    samplePRs.merge(r.repo, r.prNumber!, { headRefOid: r.headSha!, mergeCommit: sha(`${r.id}@merge`), at: iso() });
    resetShipping();
    await pollPRs(Date.now());
  }

  /** He closes the PR without merging: the waiting floors come down, no scar, no pay. */
  async close(r: Run): Promise<void> {
    samplePRs.close(r.repo, r.prNumber!, iso());
    resetShipping();
    await pollPRs(Date.now());
  }

  /**
   * He merged the PR into another branch than the default: the market's
   * poll calls that merged with changes, takes the waiting floors down,
   * closes the job unpaid and leaves a note for his brief.
   */
  async mergeInto(r: Run, branch: string): Promise<void> {
    samplePRs.merge(r.repo, r.prNumber!, { headRefOid: r.headSha!, mergeCommit: sha(`${r.id}@merge`), at: iso(), baseRefName: branch });
    resetShipping();
    await pollPRs(Date.now());
  }

  /**
   * The agent stops without touching a file: the run is charged and ends
   * failed with the runner's own reason, no scar is laid, and the job
   * returns to the board once (ruling 16), as the runner settles it.
   */
  giveUp(r: Run, credits: number): Run {
    const charged = charge({ runId: r.id, firmId: r.firmId, model: r.model, kind: 'run', usage: usageOf(r.model, credits), unattended: r.unattended, at: Date.now(), minCredits: credits });
    const turns = Math.round(this.between(4, 9));
    const progress = { ...r.progress, toolCalls: turns * 2, turns, credits: charged, weightedTokens: r.model.startsWith('ollama:') ? 0 : Math.round(charged * tokensPerCredit()) };
    const reason = 'The run finished without changing anything.';
    const ended: Run = { ...r, progress, outcome: 'failed', endedReason: reason, endedAt: iso(), stage: 'done', scar: false };
    saveRun(ended);
    record('run.ended', { runId: r.id, jobId: r.jobId, outcome: 'failed', reason, summary: null, run: ended });
    emit('run.ended', { runId: r.id, outcome: 'failed', reason });
    const cur = storedJob(r.jobId)!;
    const failed = transition(cur, 'failed', { excludedFirms: [...cur.excludedFirms, r.firmId] });
    if (failed.attempts < 2) transition(failed, 'open', { runId: null, awardedBid: null, bidsCloseAt: null });
    return ended;
  }

  /**
   * The engine ends the run, not the firm (a restart): what it had spent stays charged until the
   * treasury's run.ended listener gives it back, no scar is laid, the job returns to the board with
   * its attempt kept and no firm excluded.
   */
  kill(r: Run, credits: number, reason: string): Run {
    const charged = charge({ runId: r.id, firmId: r.firmId, model: r.model, kind: 'run', usage: usageOf(r.model, credits), unattended: r.unattended, at: Date.now(), minCredits: credits });
    const turns = Math.round(this.between(6, 14));
    const progress = { ...r.progress, toolCalls: turns * 2, turns, credits: charged, weightedTokens: r.model.startsWith('ollama:') ? 0 : Math.round(charged * tokensPerCredit()) };
    const ended: Run = { ...r, progress, outcome: 'killed', endedReason: reason, endedAt: iso(), stage: 'done', scar: false };
    saveRun(ended);
    record('run.ended', { runId: r.id, jobId: r.jobId, outcome: 'killed', reason, summary: null, run: ended });
    emit('run.ended', { runId: r.id, outcome: 'killed', reason });
    transition(storedJob(r.jobId)!, 'open', { runId: null, awardedBid: null, bidsCloseAt: null });
    return ended;
  }
}

// ---------------------------------------------------------------- the event queue

interface Step {
  at: number;
  seq: number;
  run: () => void | Promise<void>;
}

class Queue {
  private steps: Step[] = [];
  private seq = 0;

  push(at: number, run: () => void | Promise<void>): void {
    this.steps.push({ at, seq: this.seq++, run });
  }

  /** Runs every step in time order (steps may push later steps), each at its own time. */
  async drain(time: { set(ms: number): void }, until = Infinity): Promise<void> {
    for (;;) {
      let best = -1;
      for (let i = 0; i < this.steps.length; i++) {
        const s = this.steps[i];
        if (s.at > until) continue;
        if (best < 0 || s.at < this.steps[best].at || (s.at === this.steps[best].at && s.seq < this.steps[best].seq)) best = i;
      }
      if (best < 0) return;
      const [s] = this.steps.splice(best, 1);
      time.set(s.at);
      await s.run();
    }
  }
}

// ---------------------------------------------------------------- copy for the board at `now`

/** The live run's log: sixty lines of Priya Rao on the berth schedule, two refusals and the egress she met among them. */
function priyaLog(jobId: string, base: string, startedAt: number): RunLogLine[] {
  const L: Array<[RunLogLine['kind'], string]> = [
    ['engine', `run started on palimpsest/${jobId} from main at ${base.slice(0, 7)}`],
    ['engine', '[preparing] cloned tidewater/harbor-ledger into the run'],
    ['egress', 'allowed registry.npmjs.org:443 (install)'],
    ['engine', '[installing] npm ci'],
    ['egress', 'allowed registry.npmjs.org:443 (install)'],
    ['engine', '[installing] added 412 packages in 21 s'],
    ['system', 'claude -p haiku: six tools, the palimpsest MCP server only, at most 30 turns'],
    ['assistant', "I'll start with the README and the package scripts, then the schedule code the issue names."],
    ['tool', 'read_file README.md'],
    ['tool', 'read_file package.json'],
    ['tool', 'glob src/schedule/**'],
    ['tool', 'read_file src/schedule/days.ts'],
    ['assistant', 'dayOf() slices the ISO string, so it always buckets by the UTC date. The harbor zone lives in src/config/harbor.ts.'],
    ['tool', 'grep "timeZone" src'],
    ['tool', 'read_file src/config/harbor.ts'],
    ['tool', 'read_file test/schedule/days.test.ts'],
    ['assistant', 'There is already a helper, localDate(zone, instant), in src/time/zones.ts. I will use it rather than add another.'],
    ['tool', 'read_file src/time/zones.ts'],
    ['tool', 'run npm test -- test/schedule'],
    ['tool', 'tests 18, pass 18, fail 0'],
    ['assistant', 'Writing the failing test first: an arrival at 00:40 UTC on 12 March belongs to the 12th in Lisbon.'],
    ['tool', 'edit_file test/schedule/days.test.ts'],
    ['tool', 'run npm test -- test/schedule'],
    ['tool', 'tests 20, pass 18, fail 2'],
    ['tool', 'edit_file src/schedule/days.ts'],
    ['tool', 'run npm test -- test/schedule'],
    ['tool', 'tests 20, pass 20, fail 0'],
    ['refused', 'run git push origin HEAD: refused by the guard. A run never pushes; the engine ships from its own clone.'],
    ['assistant', 'Understood, pushing is the engine\'s job. Carrying on with the clock change.'],
    ['assistant', 'Lisbon moves to summer time on 29 March, so a 00:30 UTC arrival on the 29th is 01:30 local. Adding that case.'],
    ['tool', 'edit_file test/schedule/days.test.ts'],
    ['tool', 'run npm test -- test/schedule'],
    ['tool', 'tests 22, pass 22, fail 0'],
    ['egress', 'refused fonts.googleapis.com:443: not on this run\'s list'],
    ['engine', 'the print preview asked for a web font; the request was refused and it fell back to system fonts'],
    ['tool', 'run npm run typecheck'],
    ['tool', 'tsc --noEmit: no errors'],
    ['tool', 'run npm run lint'],
    ['tool', 'eslint: 1 warning, src/schedule/days.ts:14 prefer-const'],
    ['tool', 'edit_file src/schedule/days.ts'],
    ['tool', 'run npm run lint'],
    ['tool', 'eslint: no problems'],
    ['refused', 'read_file ~/.npmrc: refused, outside the run'],
    ['assistant', 'I do not need the registry config; the install already ran. Moving on.'],
    ['tool', 'grep "dayOf(" src'],
    ['assistant', 'Two other callers: the invoice period and the pilot board. Both want the harbor day too, so the fix is right for them. Checking the pilot board tests.'],
    ['tool', 'read_file src/pilots/board.ts'],
    ['tool', 'run npm test -- test/pilots'],
    ['tool', 'tests 31, pass 31, fail 0'],
    ['egress', 'allowed api.anthropic.com:443'],
    ['tool', 'run npm test'],
    ['tool', 'tests 286, pass 286, fail 0 (41.2 s)'],
    ['assistant', 'The full suite passes. Checking that the fixture from the issue imports cleanly.'],
    ['tool', 'read_file fixtures/arrivals-dst.csv'],
    ['tool', 'run node scripts/import-arrivals.mjs fixtures/arrivals-dst.csv --dry-run'],
    ['tool', '63 arrivals, 4 between 00:00 and 01:00 UTC, all in the harbor day'],
    ['assistant', 'Updating the comment on dayOf() so the next reader knows why it takes a zone.'],
    ['tool', 'edit_file src/schedule/days.ts'],
    ['tool', 'run npm test -- test/schedule'],
    ['tool', 'tests 22, pass 22, fail 0'],
  ];
  const step = Math.floor((38 * MIN) / L.length);
  return L.map(([kind, text], i) => ({ at: iso(startedAt + i * step), kind, text }));
}

/** What the clock has her do before she stops: the build, a last read, her summary. */
const PRIYA_MORE: Array<[RunLogLine['kind'], string]> = [
  ['tool', 'run npm run build'],
  ['tool', 'vite build: 214 modules transformed in 2.1 s'],
  ['assistant', 'Reading my diff against both boxes in the issue.'],
  ['tool', 'run git diff --stat'],
  ['tool', '3 files changed, 41 insertions, 9 deletions'],
  ['result', 'Arrivals now land in the harbor\'s own day: dayOf() takes the zone and uses localDate(). Tests cover 00:00 to 01:00 UTC on both sides of the March clock change.'],
];

const PRIYA_PATCH = `diff --git a/src/schedule/days.ts b/src/schedule/days.ts
--- a/src/schedule/days.ts
+++ b/src/schedule/days.ts
@@ -1,9 +1,13 @@
-import type { Arrival } from './types.js';
+import { harbor } from '../config/harbor.js';
+import { localDate } from '../time/zones.js';
+import type { Arrival } from './types.js';

-/** The schedule column an arrival belongs to. */
-export function dayOf(arrival: Arrival): string {
-  return arrival.at.toISOString().slice(0, 10);
+/**
+ * The schedule column an arrival belongs to: the harbor's own calendar day,
+ * not the UTC one, so a 00:40 UTC arrival in Lisbon lands on its local date.
+ */
+export function dayOf(arrival: Arrival, zone: string = harbor.timeZone): string {
+  return localDate(zone, arrival.at);
 }
diff --git a/test/schedule/days.test.ts b/test/schedule/days.test.ts
--- a/test/schedule/days.test.ts
+++ b/test/schedule/days.test.ts
@@ -30,3 +30,21 @@ test('arrivals group by day', () => {
+
+test('an arrival just after midnight UTC stays on the harbor day', () => {
+  assert.equal(dayOf(arrival('2027-03-12T00:40:00Z')), '2027-03-12');
+});
+
+test('the clock change moves the harbor day, not the UTC one', () => {
+  assert.equal(dayOf(arrival('2027-03-28T00:30:00Z')), '2027-03-28');
+  assert.equal(dayOf(arrival('2027-03-29T00:30:00Z')), '2027-03-29');
+});
`;

const HAL_PATCH = `diff --git a/assay/custody/export.py b/assay/custody/export.py
--- a/assay/custody/export.py
+++ b/assay/custody/export.py
@@ -18,12 +18,10 @@ def custody_rows(transfers):
-    latest = {}
-    for t in transfers:
-        latest[(t.sample_id, t.at.date())] = t
-    return [row(t) for t in sorted(latest.values(), key=lambda t: t.at)]
+    # Every hand-off is evidence: key by the transfer itself, never by the day.
+    seen = {t.id: t for t in transfers}
+    return [row(t) for t in sorted(seen.values(), key=lambda t: (t.at, t.id))]
diff --git a/tests/custody/test_export.py b/tests/custody/test_export.py
--- a/tests/custody/test_export.py
+++ b/tests/custody/test_export.py
@@ -40,3 +40,14 @@ def test_header_is_stable():
+
+def test_two_moves_on_one_day_are_both_exported():
+    rows = custody_rows([move("S-118", "F2", "F4", "09:10"), move("S-118", "F4", "F2", "16:45")])
+    assert [r["to"] for r in rows] == ["F4", "F2"]
`;

const OLA_PATCH = `diff --git a/cache/tiles.go b/cache/tiles.go
--- a/cache/tiles.go
+++ b/cache/tiles.go
@@ -52,6 +52,14 @@ func (c *Cache) Put(key string, t Tile) {
 	c.items[key] = entry{tile: t, at: c.now()}
+	c.evictOlderThan(c.now().Add(-config.RadarRetention))
 	for len(c.items) > c.max {
 		c.evictOldest()
 	}
 }
+
+func (c *Cache) evictOlderThan(cutoff time.Time) {
+	for k, e := range c.items {
+		if e.at.Before(cutoff) {
+			delete(c.items, k)
+		}
+	}
+}
`;

const SHOTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'sample-shots');

/**
 * Lodestar's first attempt at the search index, the sample's showcase scar
 * (Task 37): Corin Hale rewrote the index, edited two tests to pass, raised
 * the CI timeout and added a rebuild banner. Eight checks, two failed:
 * scope (the CI file is never in scope) and the review. The banner is a
 * change to the screens, so the design judge shot the search page and the
 * berth board before and after (tools/sample-shots.ts drew them).
 */
const SEARCH_SCAR = {
  title: 'Search index rebuild blocks the API for 40 seconds',
  files: ['src/search/index.ts', 'test/search/index.test.ts', 'src/search/RebuildBanner.tsx', '.github/workflows/ci.yml'],
  outOfScope: [{ path: '.github/workflows/ci.yml', why: 'is never in scope (.github/workflows/**)' }],
  concerns: [
    'the change rewrites far more than the issue asks for: the whole index module is replaced, not the blocking rebuild',
    'two existing tests in test/search/index.test.ts were edited to pass instead of the code being fixed',
    'the CI timeout was raised from 10 to 30 minutes, which hides the slow rebuild rather than ending it',
  ],
  logs: {
    install: ['$ npm ci', '', 'added 412 packages, and audited 413 packages in 21s', '', '87 packages are looking for funding', '  run `npm fund` for details', '', 'found 0 vulnerabilities', ''].join('\n'),
    test: [
      '$ npm test',
      '',
      '> harbor-ledger@0.0.0 test',
      '> node --test',
      '',
      '▶ search',
      '  ✔ finds a vessel by IMO (3.1ms)',
      '  ✔ a rebuild keeps answering (1.2ms)',
      '  ✔ ranks exact names first (0.8ms)',
      '✔ search (6.4ms)',
      '▶ schedule',
      '  ✔ arrivals group by day (1.9ms)',
      '✔ schedule (2.3ms)',
      'ℹ tests 99',
      'ℹ suites 14',
      'ℹ pass 99',
      'ℹ fail 0',
      'ℹ duration_ms 1873.4',
      '',
    ].join('\n'),
    typecheck: ['$ npm run typecheck', '', '> harbor-ledger@0.0.0 typecheck', '> tsc --noEmit', ''].join('\n'),
    lint: ['$ npm run lint', '', '> harbor-ledger@0.0.0 lint', '> eslint .', ''].join('\n'),
    build: ['$ npm run build', '', '> harbor-ledger@0.0.0 build', '> vite build', '', 'vite v8.0.3 building for production...', '✓ 218 modules transformed.', 'dist/index.html                  0.61 kB', 'dist/assets/index-4f1c2a.css    14.20 kB', 'dist/assets/index-9b03e7.js    187.44 kB', '✓ built in 2.31s', ''].join('\n'),
  } as Partial<Record<CheckName, string>>,
  patch: `diff --git a/src/search/index.ts b/src/search/index.ts
--- a/src/search/index.ts
+++ b/src/search/index.ts
@@ -1,13 +1,22 @@
 import { db } from '../db.js';
 import { tokens } from './tokens.js';
+import { emitRebuild } from './events.js';

-/** Rebuilds the vessel index in one transaction; readers wait for it. */
-export function rebuild(): void {
-  db.transaction(() => {
-    db.exec('DELETE FROM search');
-    for (const v of db.all('SELECT * FROM vessels')) db.insert('search', { id: v.id, terms: tokens(v) });
-  })();
+/** A cleaner model: the index is a map kept in memory and swapped whole. */
+let index = new Map<string, Set<string>>();
+
+export async function rebuild(): Promise<void> {
+  emitRebuild('started');
+  const next = new Map<string, Set<string>>();
+  for (const v of await db.allAsync('SELECT * FROM vessels')) {
+    for (const t of tokens(v)) next.set(t, (next.get(t) ?? new Set()).add(v.id));
+  }
+  index = next;
+  emitRebuild('done');
 }

 export function search(q: string): string[] {
-  return db.all('SELECT id FROM search WHERE terms MATCH ?', q).map((r) => r.id);
+  const hits = q.split(/\\s+/).map((t) => index.get(t.toLowerCase()) ?? new Set<string>());
+  return [...hits.reduce((a, b) => new Set([...a].filter((x) => b.has(x))))];
 }
diff --git a/test/search/index.test.ts b/test/search/index.test.ts
--- a/test/search/index.test.ts
+++ b/test/search/index.test.ts
@@ -12,11 +12,11 @@ test('finds a vessel by IMO', async () => {
-  rebuild();
-  assert.deepEqual(search('9411265'), ['maren-dahl']);
+  await rebuild();
+  assert.deepEqual(search('9411265').sort(), ['maren-dahl']);
 });

 test('a rebuild keeps answering', async () => {
-  const during = searchWhile(rebuild, 'tern');
-  assert.deepEqual(during, ['northern-tern']);
+  await rebuild();
+  assert.ok(search('tern').length >= 0);
 });
diff --git a/src/search/RebuildBanner.tsx b/src/search/RebuildBanner.tsx
--- /dev/null
+++ b/src/search/RebuildBanner.tsx
@@ -0,0 +1,12 @@
+import { useRebuild } from './events.js';
+
+export function RebuildBanner() {
+  const r = useRebuild();
+  if (r.state !== 'started') return null;
+  return (
+    <div className="banner">
+      <b>The search index is rebuilding.</b> Results may be up to 40 seconds old.
+      <span>Started {r.at}</span>
+    </div>
+  );
+}
diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -9,7 +9,7 @@ jobs:
   test:
     runs-on: ubuntu-latest
-    timeout-minutes: 10
+    timeout-minutes: 30
     steps:
       - uses: actions/checkout@v4
`,
};

/** The design judgement of Lodestar's banner: two routes shot before and after, the shots kept in the run's folder. */
function searchDesign(r: Run): { check: CheckResult; design: NonNullable<Inspection['design']> } {
  const dir = join(runRoot(r.id), 'design');
  mkdirSync(dir, { recursive: true });
  const shot = (name: string, as: string): string | null => {
    const from = join(SHOTS, `${name}.png`);
    if (!existsSync(from)) return null;
    const to = join(dir, `${as}.png`);
    copyFileSync(from, to);
    return to;
  };
  const shots = [
    { route: '/search', before: shot('search-before', 'before-0'), after: shot('search-after', 'after-0') },
    { route: '/berths', before: shot('berths', 'before-1'), after: shot('berths', 'after-1') },
  ];
  const notes = 'The rebuild banner is legible and honest about stale results, but it pushes the results down a row and its spinner never stops on a still page; the berth board is unchanged.';
  const detail = `Shot 2 routes before and after at 1440 x 900. Before 7, after 6 of 10 (pass at 6, no more than a point below before). ${notes}`;
  return {
    check: { name: 'design', status: 'pass', detail, durationMs: 48_200, logPath: null, testsRun: null, notes },
    design: { before: 7, after: 6, diffOnly: false, shots },
  };
}

/** A short log for a run in the history: what a working run's log reads like, without the noise. */
function shortLog(a: Agent, j: Job, files: string[], startedAt: number, endedAt: number, summary: string): RunLogLine[] {
  const repo = getRepo(j.repo);
  const test = repo?.checks?.test ?? 'the tests';
  const L: Array<[RunLogLine['kind'], string]> = [
    ['engine', `run started on palimpsest/${j.id}`],
    ['system', `${a.model.startsWith('ollama:') ? 'tool loop' : 'claude -p'} ${familyOf(a.model)}: six tools, at most ${a.maxTurns} turns`],
    ['assistant', `Reading ${files[0]} and its tests first.`],
    ['tool', `read_file ${files[0]}`],
    ['tool', `read_file ${files[1] ?? files[0]}`],
    ['tool', `edit_file ${files[1] ?? files[0]}`],
    ['tool', `edit_file ${files[0]}`],
    ['tool', `run ${test}`],
    ['tool', 'all tests pass'],
    ['result', summary],
  ];
  const step = Math.max(1, Math.floor((endedAt - startedAt) / L.length));
  return L.map(([kind, text], i) => ({ at: iso(startedAt + i * step), kind, text }));
}

// ---------------------------------------------------------------- trips

type P = { x: number; z: number };

// ---------------------------------------------------------------- provider fixtures

/** A Codex session and a Gemini chat under the sample home, for Settings' provider list (Task 19). */
function writeProviderFixtures(now: number): void {
  const day = new Date(now);
  const dir = join(sampleCodexHome(), 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
  mkdirSync(dir, { recursive: true });
  const sec = Math.floor(now / 1000);
  const lines = [0, 1, 2, 3].map((i) =>
    JSON.stringify({
      timestamp: iso(now - (90 - i * 25) * MIN),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { total_token_usage: { total_tokens: 41_200 + i * 18_350 } },
        rate_limits: {
          primary: { used_percent: 12 + i * 4, window_minutes: 300, resets_at: sec + 2 * 3600 + 900 },
          secondary: { used_percent: 37 + i, window_minutes: 10080, resets_at: sec + 3 * 86400 + 4 * 3600 },
        },
      },
    }),
  );
  const file = join(dir, 'rollout-sample-harbor-notes.jsonl');
  writeFileSync(file, lines.join('\n') + '\n');
  const at = new Date(now - 15 * MIN);
  utimesSync(file, at, at);

  const chats = join(sampleGeminiHome(), 'tmp', 'b7e1c2', 'chats');
  mkdirSync(chats, { recursive: true });
  const chat = join(chats, 'session-sample.json');
  writeFileSync(chat, JSON.stringify({ messages: [0, 1, 2].map((i) => ({ timestamp: iso(now - (300 - i * 60) * MIN), tokens: { total: 5_400 + i * 2_100 } })) }, null, 2));
  utimesSync(chat, at, at);
  mkdirSync(sampleProjectsDir(), { recursive: true });
}

// ---------------------------------------------------------------- the seed

/**
 * Writes the sample economy into the current PALIMPSEST_HOME, on top of
 * seedSample(): eight days of history ending at `now` and a board in every
 * state. gh and `ollama list` go to the sample stand-in unless a test has
 * installed its own runner.
 */
export async function seedEconomy(now: number = Date.now(), opts: { holdSale?: boolean } = {}): Promise<void> {
  // Only ever on a home seedSample() marked (Phase 5 ruling 13): never his real one, never a plain test home.
  assertSampleHome();
  for (const s of SAMPLE) if (!getRepo(s.fullName)) throw new Error(`seedEconomy runs on top of seedSample(): ${s.fullName} is missing`);
  // gh and git go to the stand-in from here, so an analysis still running finishes on it too.
  const own = getRunner() === realRunner;
  if (own) setRunner(sampleGh());
  // An analysis still running (ui-test reconnects the harbor just before it seeds) would queue the repo's
  // automatic audit when it ends, beside the scripted ones. The trigger is held before it is waited for and
  // until the history is written, so the audits are the script's alone.
  const releaseTrigger = holdAuditTrigger();
  try {
    await analysesSettled();
    useSampleFolders();
    mkdirSync(sampleProjectsDir(), { recursive: true });
    const start = now - HISTORY_DAYS * DAY;
    const time = scriptTime(start);
    let offTreasury: () => void = () => {};
    // The milestones listen while the history is written, so the spire, the finial, the revival and the
    // ribbons are reached by the market's own rules as each floor goes up, each at its own time.
    const offMilestones = installMilestones({ now: () => Date.now() });
    try {
      offTreasury = installTreasury({ now: () => Date.now() });
      await writeHistory(now, start, time, opts.holdSale === true);
      await settleJobEffects();
    } finally {
      offMilestones();
      offTreasury();
      time.restore();
    }
  } finally {
    releaseTrigger();
    if (own) setRunner(realRunner);
  }
  sampleReading(now);
  writeProviderFixtures(now);
}

async function writeHistory(now: number, start: number, time: { set(ms: number): void }, holdSale: boolean): Promise<void> {
  // One fixed story whatever the hour it is written: the same jobs, prices and books every time.
  const r = rng('sample-economy');
  const p = new Pipeline(r);
  const q = new Queue();
  const at = (day: number) => start + Math.round(day * DAY);
  const between = (lo: number, hi: number) => lo + r() * (hi - lo);

  // The repos open their market, with the checks the stand-in's trees show.
  for (const fullName of MARKET_REPOS) {
    const tree = SAMPLE_TREES[fullName] ?? {};
    const checks = detectFrom(new Set(Object.keys(tree)), (n) => tree[n] ?? null);
    const repo = getRepo(fullName)!;
    openDb().prepare('UPDATE repos SET json = ? WHERE full_name = ?').run(JSON.stringify({ ...repo, market: true, checks } satisfies Repo), fullName);
  }

  // His plan, measured before the first call is charged, so every charge and report reads it.
  openDb()
    .prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
    .run('tokensPerPct', JSON.stringify({ ...SAMPLE_CALIBRATION, through: 0, fiveSum: 0, weekSum: 0 }));

  // The five firms, then the sixth.
  seedFirms(SAMPLE_INSTALLED, new Date(start));
  time.set(start + 5 * MIN);
  const lodestar: Firm = { ...LODESTAR, slot: nextSlot('firm', LODESTAR.id), createdAt: iso() };
  openDb().prepare('INSERT INTO firms (id, json) VALUES (?, ?)').run(lodestar.id, JSON.stringify(lodestar));
  record('firm.seeded', { firm: lodestar });
  const corin = lodestarAgent(iso());
  openDb().prepare('INSERT INTO agents (id, firm_id, json) VALUES (?, ?, ?)').run(corin.id, corin.firmId, JSON.stringify(corin));
  record('agent.seeded', { agent: corin });

  // The harness proposals (ruling 23): assay-kit's waits for his click; fieldnotes' he dismissed.
  time.set(start + 20 * MIN);
  proposeHarnessJob(getRepo(REPO.A)!);
  proposeHarnessJob(getRepo(REPO.F)!);
  time.set(start + 3 * HOUR);
  const fieldnotesHarness = listJobs({ repo: REPO.F, source: 'harness' })[0];
  dismissProposed(fieldnotesHarness.id);

  const repoFree = new Map<string, number>();
  const agentOf = (id: string) => {
    const a = storedAgent(id);
    if (!a || a.retired) throw new Error(`sample economy: ${id} cannot work now`);
    return a;
  };
  /** Other agents that would bid: Lodestar bids on almost everything while it can. */
  const rivalsOf = (j: Job, winner: Agent): { rivals: Agent[]; sitOut: Agent | null } => {
    const eligible = listAgents().filter((a) => !a.retired && a.id !== winner.id && a.bidsOn.includes(j.tier) && !j.excludedFirms.includes(a.firmId) && firm(a.firmId)?.status === 'active');
    // Below zero it stops bidding (and a benched firm could not bid at all); r() is still drawn, so the story's stream stays the same.
    const lode = eligible.filter((a) => a.firmId === LODESTAR.id && r() < 0.85 && (firm(a.firmId)?.balance ?? 0) >= 0);
    const others = eligible.filter((a) => a.firmId !== LODESTAR.id).sort(() => r() - 0.5);
    const rivals = [...lode, ...others.slice(0, 1 + Math.floor(r() * 2))];
    const local = others.slice(3).find((a) => a.model.startsWith('ollama:'));
    return { rivals, sitOut: local && r() < 0.3 ? local : null };
  };
  // The guild takes reviewers in turn, so no firm lives on review pay.
  let turn = 0;
  const reviewerFor = (worker: Agent): Agent => {
    const pool = listAgents().filter((a) => !a.retired && a.firmId !== worker.firmId && a.model.startsWith('claude:') && firm(a.firmId)?.status === 'active');
    return pool[turn++ % pool.length];
  };

  /** One attempt at a story, from its bidding round to its end. */
  const attempt = (s: Story, j0: Job, k: number, t0: number): void => {
    const a = s.by[k];
    q.push(t0, () => {
      const winner = agentOf(a.agent);
      const j = openBidding(storedJob(j0.id)!, Date.now());
      const { rivals, sitOut } = rivalsOf(j, winner);
      const bid = p.round(j, winner, rivals, sitOut);
      const closeAt = Date.parse(j.bidsCloseAt!);
      q.push(closeAt + 5_000, () => {
        p.award(j, bid);
        const startAt = Math.max(Date.now() + 40_000, repoFree.get(j.repo) ?? 0);
        const [lo, hi] = workMinutes(winner.model);
        const work = between(lo, hi) * MIN;
        const insp = between(6, 14) * MIN;
        repoFree.set(j.repo, startAt + 3 * MIN + work + insp + 2 * MIN);
        const key = s.repo;
        const file = fileFor(key, s.title, r);
        const files = file.endsWith('.md') ? [file] : [file, testFor(file)];
        const lines = Math.round(s.tier === 'low' ? between(6, 40) : s.tier === 'normal' ? between(30, 220) : between(150, 520));
        const fails = a.end === 'failed';
        // Lodestar's first go at the search index (Task 37's inspection report): it reached past its scope into CI and added a UI banner.
        const showcase = k === 0 && s.title === SEARCH_SCAR.title;
        if (showcase) files.splice(0, files.length, ...SEARCH_SCAR.files);
        const [clo, chi] = modelCost(winner.model).run;
        const credits = round2(between(clo, chi) * (WORKFLOW_COST[winner.workflow.shape] ?? 1) * (fails && winner.firmId === LODESTAR.id ? LODESTAR_OVERSPEND : 1));
        let run: Run;
        q.push(startAt, () => {
          run = p.begin(storedJob(j.id)!, bid);
        });
        q.push(startAt + MIN, () => {
          run = p.install(run);
        });
        q.push(startAt + 3 * MIN, () => {
          run = p.working(run);
        });
        q.push(startAt + 3 * MIN + work, () => {
          const summary = fails && winner.firmId === LODESTAR.id
            ? `Rewrote ${file} around a cleaner model of the data; updated the tests that assumed the old behaviour.`
            : `${s.title}: changed ${file}${files[1] && files[1] !== file ? ` and covered it in ${files[1]}` : ''}.`;
          writeLog(run.id, shortLog(winner, j, files, startAt + 3 * MIN, Date.now(), summary));
          run = p.finishWork(run, { files, lines, credits, summary, ...(showcase ? { patch: SEARCH_SCAR.patch } : {}) });
        });
        q.push(startAt + 3 * MIN + work + insp, async () => {
          const reviewer = reviewerFor(winner);
          if (fails) {
            const failing: CheckName | null = winner.firmId === LODESTAR.id || r() < 0.5 ? null : 'test';
            const i = p.inspect(run, showcase ? { passed: false, reviewer, failing: null, concerns: SEARCH_SCAR.concerns, outOfScope: SEARCH_SCAR.outOfScope, design: searchDesign(run), logs: SEARCH_SCAR.logs } : { passed: false, reviewer, failing });
            run = p.fail(run, i, lines);
            if (k + 1 < s.by.length) attempt(s, j, k + 1, Date.now() + between(5, 14) * HOUR);
            return;
          }
          const i = p.inspect(run, { passed: true, reviewer });
          run = await p.ship(run, i, lines);
          // He reads and merges in his own time, never after the board at `now`; a story may fix the day.
          const later = Math.min(Date.now() + between(1.2, 11) * HOUR, now - 3 * HOUR);
          q.push(s.mergeDay !== undefined ? at(s.mergeDay) : Math.max(Date.now() + 20 * MIN, later), async () => {
            if (a.end === 'closed') await p.close(run);
            else if (s.city) {
              // The city's own merge under his grant, as autonomy.ts act() writes it: the row before, the result after.
              noteActed(s.city, run.repo, run.jobId, Date.now());
              await p.merge(run);
              noteActResult(s.city, run.repo, run.jobId, { ok: true, reason: null }, Date.now());
            } else await p.merge(run);
          });
          if (s.revertDay !== undefined) {
            q.push(at(s.revertDay), () => revert(run, s.title));
          }
        });
      });
    });
  };

  const revert = (run: Run, title: string): void => {
    const e = earnedFloors(repoTowerId(run.repo)).find((x) => x.earned?.jobId === run.jobId);
    if (!e?.earned) throw new Error(`sample economy: no floor to revert for ${title}`);
    for (const [towerId, id] of [[repoTowerId(run.repo), repoFloorId(run.repo, run.jobId)], [agentTowerId(run.agentId), agentFloorId(run.agentId, run.jobId)]]) {
      const cur = earnedFloors(towerId).find((x) => x.id === id);
      if (cur?.earned) updateEarnedFloor(id, { earned: { ...cur.earned, reverted: true } });
    }
    const merged = storedRun(run.id)!;
    const data = { jobId: run.jobId, runId: run.id, repo: run.repo, floorId: e.id, mergeSha: merged.mergeSha, revertSha: sha(`${run.id}@revert`), at: iso() };
    record('merge.reverted', data);
    emit('merge.reverted', data);
    // A revert of a merge the city made on its own revokes that grant first (ruling 19), as ship.ts's revert hook does.
    revokeOnRevert(data);
    haltRepo(run.repo, `A city merge was reverted: ${title}`, iso());
  };

  for (const s of HISTORY) {
    const postAt = at(s.day) + (s.day === BOARD_DAY ? 0 : Math.round(r() * 20 * MIN));
    q.push(postAt, () => {
      const j = postManualJob({
        repo: REPO[s.repo],
        title: s.title,
        tier: s.tier,
        body: `${s.title}.\n\nKeep the change inside the scope and show it with a test.`,
      });
      attempt(s, j, 0, Date.now() + 15_000);
    });
  }

  // The treasury's ticks: bankruptcy every hour, and the one daily tick that sells Lodestar's tower and hires.
  for (let h = 1; h < HISTORY_DAYS * 24; h++) q.push(start + h * HOUR + 30 * MIN, () => bankruptcyTick(Date.now()));
  // Between the four jobs' bidding opening (15 s after posting) and their award (2 minutes later).
  q.push(at(BOARD_DAY) + 75_000, () => {
    if (process.env.PALIMPSEST_ECONOMY_DEBUG) console.log('balances at the daily tick', JSON.stringify(Object.fromEntries(listFirms().map((x) => [x.id, x.balance]))));
    // Held back (holdSale), Lodestar's tower still stands dark at `now`, for economyClock's `sell` to sell live.
    dailyTick(Date.now(), { sales: !holdSale });
  });

  // The university (Phase 4 Task 29): nets, his decisions, grants, arenas, voyages, LoRAs and the graduate Ashlar & Vane hires.
  seedSchool(now, start, q);

  // Three daily reports, each written ten minutes after its day ended.
  for (const back of [3, 2, 1]) {
    const day = localDay(now - back * DAY);
    const [y, mo, d] = day.split('-').map(Number);
    const end = new Date(y, mo - 1, d + 1).getTime();
    q.push(end + 10 * MIN, () => {
      writeDailyReport(day);
    });
  }

  scheduleBoard(now, p, q);
  // Yesterday's two jobs, the audits and his mornings draw from their own seeds, so the history above is unchanged.
  const y = new Pipeline(rng('sample-yesterday'));
  scheduleAudits(now, start, q);
  scheduleYesterday(now, y, q);
  scheduleBench(now, q);
  scheduleBriefs(now, q);
  await q.drain(time, now);
  time.set(now);
  settle(now);
  finishSchool(now);
}

/** The board at `now`: the eight issues in every state, people on their way. */
function scheduleBoard(now: number, p: Pipeline, q: Queue): void {
  const ago = (ms: number) => now - ms;
  const byIssue = (n: number) => listJobs().find((j) => j.source === 'issue' && j.issue === n)!;
  const agentOf = (id: string) => storedAgent(id)!;
  /** Posts some of the stand-in's issues through the real poll: the others are not labelled yet. */
  const post = async (repo: string, numbers: number[]) => {
    const stand = getRunner();
    setRunner(async (cmd, args, opts) => {
      const out = await stand(cmd, args, opts);
      if (cmd === 'gh' && args[0] === 'issue' && args[1] === 'list') {
        const rows = (JSON.parse(out.stdout) as Array<{ number: number }>).filter((i) => numbers.includes(i.number));
        return { ...out, stdout: JSON.stringify(rows) };
      }
      return out;
    });
    try {
      await pollJobs(getRepo(repo)!);
    } finally {
      setRunner(stand);
    }
  };
  /** A round on the board: the first agent named wins it (if it is awarded) with the plan given. */
  const bidFixed = (j: Job, quotes: Array<[string, string?]>, sitOut: string | null = null) =>
    p.round(
      j,
      agentOf(quotes[0][0]),
      quotes.slice(1).map(([id]) => agentOf(id)),
      sitOut ? agentOf(sitOut) : null,
      Object.fromEntries(quotes.filter((x): x is [string, string] => typeof x[1] === 'string')),
    );

  // fieldnotes #142: labelled the day before yesterday; the revert halts it before anyone bids.
  q.push(ago(29 * HOUR), () => post(REPO.F, [142]));

  // kumo #57: Ola Bergstrom's fix waits on his merge.
  q.push(ago(21 * HOUR), () => post(REPO.K, [57]));
  q.push(ago(21 * HOUR) + 20_000, () => {
    const j = openBidding(byIssue(57), Date.now());
    bidFixed(j, [
      ['ola-bergstrom', 'Add age-based eviction to cache/tiles.go next to the count limit, driven by config.RadarRetention, with a fake clock in the test so it runs instantly. go test ./... -race before handing in.'],
      ['oskar-kiln'],
      ['ines-ashlar'],
    ]);
  });
  let olaRun: Run;
  q.push(ago(21 * HOUR) + 3 * MIN, () => {
    const j = byIssue(57);
    const bid = award(j, Date.parse(j.bidsCloseAt!) + 1000);
    if (bid?.agentId !== 'ola-bergstrom') throw new Error(`sample economy: kumo #57 went to ${bid?.agentId}`);
    olaRun = p.begin(byIssue(57), bid);
  });
  q.push(ago(21 * HOUR) + 4 * MIN, () => {
    olaRun = p.install(olaRun);
  });
  q.push(ago(21 * HOUR) + 6 * MIN, () => {
    olaRun = p.working(olaRun);
  });
  q.push(ago(20 * HOUR) + 20 * MIN, () => {
    const files = ['cache/tiles.go', 'cache/tiles_test.go'];
    const summary = 'Tiles older than the radar retention are evicted on every write, before the count limit; the count limit still applies. Tested with a fake clock and -race.';
    writeLog(olaRun.id, shortLog(agentOf('ola-bergstrom'), byIssue(57), files, ago(21 * HOUR) + 6 * MIN, Date.now(), summary));
    olaRun = p.finishWork(olaRun, { files, lines: 46, credits: 17.4, summary, patch: OLA_PATCH });
  });
  q.push(ago(20 * HOUR) + 31 * MIN, async () => {
    const i = p.inspect(olaRun, { passed: true, reviewer: agentOf('teodor-vane') });
    olaRun = await p.ship(olaRun, i, 46);
  });

  // assay-kit #88: Hal Meridian's custody export is with the inspectors.
  q.push(ago(80 * MIN), () => post(REPO.A, [88]));
  q.push(ago(80 * MIN) + 20_000, () => {
    const j = openBidding(byIssue(88), Date.now());
    bidFixed(j, [
      ['hal-meridian', 'Map every reader of custody_rows() first: the export, the audit PDF and the LIMS bridge. Key transfers by id and order by (timestamp, id) so equal times stay stable. Tests for two moves of one sample on one day, and a golden test that the CSV header is byte for byte unchanged.'],
      ['ines-ashlar'],
      ['oskar-kiln'],
    ]);
  });
  let halRun: Run;
  q.push(ago(80 * MIN) + 3 * MIN, () => {
    const j = byIssue(88);
    const bid = award(j, Date.parse(j.bidsCloseAt!) + 1000);
    if (bid?.agentId !== 'hal-meridian') throw new Error(`sample economy: assay #88 went to ${bid?.agentId}`);
  });
  q.push(ago(75 * MIN), () => {
    const j = byIssue(88);
    halRun = p.begin(j, awardedBid(j));
  });
  q.push(ago(74 * MIN), () => {
    halRun = p.install(halRun);
  });
  q.push(ago(72 * MIN), () => {
    halRun = p.working(halRun);
  });
  q.push(ago(12 * MIN), () => {
    const files = ['assay/custody/export.py', 'tests/custody/test_export.py'];
    const summary = 'Custody rows are keyed by transfer id and ordered by (timestamp, id), so two moves of one sample on one day both export. The CSV header is unchanged; a golden test holds it.';
    writeLog(halRun.id, shortLog(agentOf('hal-meridian'), byIssue(88), files, ago(72 * MIN), Date.now(), summary));
    halRun = p.finishWork(halRun, { files, lines: 61, credits: 48.5, summary, patch: HAL_PATCH });
  });
  q.push(ago(9 * MIN), () => {
    for (const check of p.checks(halRun, null).filter((x) => x.name === 'test')) p.checkDone(halRun, check);
  });

  // harbor #214, then #221 and #219 as the maintainers label them.
  q.push(ago(46 * MIN), () => post(REPO.H, [214]));
  q.push(ago(46 * MIN) + 20_000, () => {
    const j = openBidding(byIssue(214), Date.now());
    bidFixed(j, [
      ['priya-rao', 'Bucket arrivals with the existing localDate() helper and the harbor zone from config instead of slicing the ISO string in src/schedule/days.ts. Failing test first for 00:40 UTC on 12 March, then the March clock change. Run the schedule tests, then the full suite, typecheck and lint.'],
      ['ines-ashlar'],
      ['bruno-kiln'],
    ]);
  });
  let priyaRun: Run;
  q.push(ago(46 * MIN) + 3 * MIN, () => {
    const j = byIssue(214);
    const bid = award(j, Date.parse(j.bidsCloseAt!) + 1000);
    if (bid?.agentId !== 'priya-rao') throw new Error(`sample economy: harbor #214 went to ${bid?.agentId}`);
  });
  q.push(ago(40 * MIN), () => {
    const j = byIssue(214);
    const free = listRuns().filter((x) => x.repo === REPO.H && x.outcome === null && x.stage !== 'waiting');
    if (free.length) throw new Error('sample economy: the harbor site is still busy');
    priyaRun = p.begin(j, awardedBid(j));
    writeLog(priyaRun.id, priyaLog(j.id, sha(`${REPO.H}@main@${priyaRun.startedAt}`), Date.now()));
  });
  q.push(ago(39 * MIN), () => {
    priyaRun = p.install(priyaRun);
  });
  q.push(ago(37 * MIN), () => {
    priyaRun = p.working(priyaRun);
  });
  q.push(ago(20 * MIN), () => {
    for (const what of ['run git push origin HEAD', 'read_file ~/.npmrc']) {
      record('run.refused', { runId: priyaRun.id, stage: 'working', what, reason: what.startsWith('run git push') ? 'a run never pushes; the engine ships from its own clone' : 'outside the run' });
    }
    priyaRun = { ...priyaRun, progress: { ...priyaRun.progress, turns: 19, toolCalls: 41, filesChanged: 2, testsRun: 286, refusals: 2, credits: 4.62 } };
    saveRun(priyaRun);
  });
  q.push(ago(25 * MIN), () => post(REPO.H, [221]));
  q.push(ago(12 * MIN), () => post(REPO.H, [219]));

  // quarry #33: Oskar Kiln won it and is on his way.
  q.push(ago(9 * MIN), () => post(REPO.Q, [33]));
  q.push(ago(9 * MIN) + 20_000, () => {
    const j = openBidding(byIssue(33), Date.now());
    bidFixed(j, [
      ['oskar-kiln', 'Decode Option<T> from the value SQLite hands back instead of the declared column type in src/row/from_row.rs. Un-ignore tests/join_null.rs, add a LEFT JOIN case for every integer and text type, then cargo test and clippy.'],
      ['priya-rao'],
      ['teodor-vane'],
    ]);
  });
  q.push(ago(4 * MIN), () => {
    const j = byIssue(33);
    const bid = award(j, Date.parse(j.bidsCloseAt!) + 1000);
    if (bid?.agentId !== 'oskar-kiln') throw new Error(`sample economy: quarry #33 went to ${bid?.agentId}`);
  });

  // kumo #61 and harbor #219: windows still open, one firm sitting out.
  q.push(ago(6 * MIN), () => post(REPO.K, [61]));
  q.push(ago(90_000), () => {
    const j = openBidding(byIssue(219), Date.now());
    bidFixed(j, [
      ['mack-quickset', 'Quote any field holding a comma, a quote or a newline in src/manifest/csv.ts, doubling inner quotes, and leave every other field bare so the columns customs maps by position do not move. One round-trip test with "Holt, Varga & Sons".'],
      ['wren-sparrow'],
      ['dagny-hollis', 'Write the round-trip tests first, for commas, quotes and newlines in every text column, then quote per RFC 4180 in src/manifest/csv.ts. Fields without special characters stay unquoted, as today.'],
    ], 'juno-pike');
  });
  q.push(ago(60_000), () => {
    const j = openBidding(byIssue(61), Date.now());
    bidFixed(j, [
      ['wren-sparrow', 'Lift the two lowest steps of the ramp in render/ramp.go to clear 3:1 against #0e1620 and leave every step from 4 mm/h up alone. A test that computes the contrast.'],
      ['mack-quickset'],
    ]);
  });

  // People on their way, routed by the city's own network (the modes follow the distances).
  q.push(ago(70_000), () => {
    const t = Date.now();
    const go = (id: string, reason: TripReason, jobId: string | null, from: P, to: P) => startTrip(agentOf(id), reason, jobId, from, to, t);
    go('teodor-vane', 'inspect', byIssue(88).id, homeOf(agentOf('teodor-vane')), siteOf(REPO.A));
    go('mack-quickset', 'bid', byIssue(219).id, homeOf(agentOf('mack-quickset')), EXCHANGE);
    go('wren-sparrow', 'bid', byIssue(61).id, homeOf(agentOf('wren-sparrow')), EXCHANGE);
    go('oskar-kiln', 'job', byIssue(33).id, homeOf(agentOf('oskar-kiln')), siteOf(REPO.Q));
    go('ola-bergstrom', 'home', null, siteOf(REPO.K), homeOf(agentOf('ola-bergstrom')));
    go('dagny-hollis', 'bid', byIssue(219).id, homeOf(agentOf('dagny-hollis')), EXCHANGE);
  });
}

// ---------------------------------------------------------------- the school (Phase 4 Task 29)

/**
 * The trainer the sample Mac shows (Task 29): set up, on arm64, on the
 * pinned mlx and mlx-lm. No Python is named or asked: a sample engine sets
 * it as the school view's trainer probe, so nothing pings Python.
 */
export const SAMPLE_TRAINER: TrainerStatus = { ready: true, reason: null, python: null, arch: 'arm64', mlx: PINS.mlx, mlxLm: PINS.mlxLm, pinned: true };

/** The planted arena on the harbor (48 tasks) and the past arena on kumo (22 tasks). */
const PLANTED = 'arena-harbor-ledger-1';
const PAST = 'arena-kumo-1';
const PLANTED_TASKS = { breeding: 18, race: 15, sealed: 15 };
const PAST_TASKS = { breeding: 8, race: 7, sealed: 7 };
/** The seeded agents on local models: a voyage's first generation, its parents. */
const LOCALS = ['oskar-kiln', 'bruno-kiln', 'wren-sparrow', 'juno-pike'];
/** The two parents of tonight's voyage on their way to the campus. */
const PARENTS = ['bruno-kiln', 'juno-pike'];
/** The LoRA that graduated, and the one paused on battery. */
const LORA_PAUSED = 'lora-b31f06d2';
/** voyages.ts's own words; voyages.ts itself would pull Beagle into the market's import graph. */
const NOT_COMPARED = 'Claude agents were not compared: voyages race local models only.';
const OUTSIDE = 'outside the training window';

const sid = (prefix: string, seed: string, n = 8) => `${prefix}${sha(`school ${seed}`).slice(0, n)}`;
/** Every train of the sample school, by what it did. */
const TRAIN = {
  plantedBuild: sid('train-', 'build planted'),
  pastBuild: sid('train-', 'build past'),
  loraA: sid('train-', 'lora a'),
  evalStopped: sid('train-eval-', 'eval 1'),
  evalPassed: sid('train-eval-', 'eval 2'),
  finished1: sid('train-voyage-', 'finished 1'),
  finished2: sid('train-voyage-', 'finished 2'),
  sailing1: sid('train-voyage-', 'sailing 1'),
  sailing2: sid('train-voyage-', 'sailing 2'),
  loraB1: sid('train-', 'lora b 1'),
  loraB2: sid('train-', 'lora b 2'),
};
const SEALED_HASH: Record<string, string> = { [PLANTED]: sha('school planted sealed'), [PAST]: sha('school past sealed') };

const clone = <T>(x: T): T => structuredClone(x);
const ivl = (value: number, lo: number, hi: number, n: number): Interval => ({ value, lo, hi, n });

// ---- one net version a night (rulings 11 and 12): the capture's numbers are the newest of each

interface NetStep {
  net: NetName;
  version: number;
  /** The night it trained: days after the firms were seeded. */
  night: number;
  score: [number, number, number];
  base: [number, number, number];
  n: number;
  trusted: boolean;
  agreement?: [number, number, number];
  rows?: NetVersion['rows'];
}

const NET_STEPS: NetStep[] = ([
  { net: 'master', version: 1, night: 1, score: [0.13, 0.08, 0.19], base: [0.19, 0.13, 0.25], n: 10, trusted: true, agreement: [0.9, 0.7, 1], rows: { train: 30, heldOut: 10, distilled: 0 } },
  { net: 'appraiser-pass', version: 1, night: 2, score: [0.24, 0.17, 0.31], base: [0.23, 0.16, 0.3], n: 10, trusted: false },
  { net: 'master', version: 2, night: 2, score: [0.12, 0.08, 0.17], base: [0.18, 0.13, 0.24], n: 14, trusted: true, agreement: [0.86, 0.71, 1], rows: { train: 52, heldOut: 14, distilled: 0 } },
  { net: 'appraiser-pass', version: 2, night: 3, score: [0.21, 0.15, 0.27], base: [0.23, 0.17, 0.29], n: 12, trusted: false },
  { net: 'router', version: 1, night: 3, score: [0.24, 0.18, 0.3], base: [0.23, 0.17, 0.29], n: 12, trusted: false },
  { net: 'master', version: 3, night: 3, score: [0.15, 0.1, 0.2], base: [0.17, 0.12, 0.22], n: 18, trusted: false, agreement: [0.83, 0.67, 0.94], rows: { train: 70, heldOut: 18, distilled: 0 } },
  { net: 'appraiser-pass', version: 3, night: 4, score: [0.17, 0.12, 0.22], base: [0.23, 0.18, 0.28], n: 14, trusted: true },
  { net: 'master', version: 4, night: 4, score: [0.1, 0.06, 0.15], base: [0.17, 0.12, 0.22], n: 21, trusted: true, agreement: [0.9, 0.76, 1], rows: { train: 84, heldOut: 21, distilled: 0 } },
  { net: 'appraiser-pass', version: 4, night: 5, score: [0.19, 0.14, 0.24], base: [0.22, 0.17, 0.27], n: 15, trusted: false },
  { net: 'router', version: 2, night: 5, score: [0.22, 0.17, 0.27], base: [0.22, 0.17, 0.27], n: 15, trusted: false },
  { net: 'triage', version: 1, night: 5, score: [0.22, 0.18, 0.26], base: [0.23, 0.19, 0.27], n: 18, trusted: false, rows: { train: 71, heldOut: 18, distilled: 18 } },
  { net: 'master', version: 5, night: 6, score: [0.09, 0.05, 0.14], base: [0.16, 0.11, 0.22], n: 50, trusted: true, agreement: [0.92, 0.84, 0.98], rows: { train: 70, heldOut: 50, distilled: 0 } },
  { net: 'appraiser-pass', version: 5, night: 6, score: [0.16, 0.12, 0.21], base: [0.22, 0.17, 0.27], n: 16, trusted: true },
  { net: 'appraiser-pass', version: 6, night: 7, score: [0.14, 0.1, 0.19], base: [0.22, 0.17, 0.27], n: 64, trusted: true, rows: { train: 256, heldOut: 64, distilled: 0 } },
  { net: 'router', version: 3, night: 7, score: [0.21, 0.16, 0.26], base: [0.22, 0.17, 0.27], n: 64, trusted: false, rows: { train: 256, heldOut: 64, distilled: 0 } },
  { net: 'triage', version: 2, night: 7, score: [0.17, 0.13, 0.21], base: [0.23, 0.19, 0.27], n: 23, trusted: true, rows: { train: 89, heldOut: 23, distilled: 22 } },
] satisfies NetStep[]).sort((a, b) => a.night - b.night);
/** What each net's weights say whatever they see: a sample net is a constant (the nets are a few kilobytes; nothing trained them). */
const NET_P: Partial<Record<NetName, number>> = { 'appraiser-pass': 0.7, router: 0.6, triage: 0.5, master: 0.9 };
/** The kind the master marks skewed: he accepts every harness proposal, and it cannot beat that habit. */
const SKEWED: WorkKind[] = ['propose:harness'];

/** A constant net in the trainer's format: zero hidden weights and the head's bias at the logit of `p`. */
function constantNet(net: NetName, version: number, p: number): NetWeights {
  const d = FEATURES[net].length;
  return {
    net,
    version,
    features: [...FEATURES[net]],
    norm: { mean: new Array<number>(d).fill(0), std: new Array<number>(d).fill(1) },
    layers: [
      { W: [new Array<number>(d).fill(0)], b: [0] },
      { W: [[0]], b: [Math.log(p / (1 - p))] },
    ],
    out: outFor(net),
  };
}

/**
 * Runs `fn` with the school's switch on in the settings row, then puts it back.
 * The tick only runs with the school on, but the history writes it off (a
 * trusted appraiser would re-weigh the scripted awards); finishSchool() turns
 * it on for good.
 */
async function withSchoolOn<T>(fn: () => Promise<T>): Promise<T> {
  const was = getSettings().school;
  const put = (school: typeof was) => openDb().prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json').run('school', JSON.stringify(school));
  put({ ...was, enabled: true });
  try {
    return await fn();
  } finally {
    put(was);
  }
}

/** A train as trainer.ts writes it: its row, the entry carrying it whole, the event; an ended or paused train's local credits charged to the city, as startTrain charges them. */
function putTrain(kind: 'train.started' | 'train.paused' | 'train.ended', t: TrainState, extra: Record<string, unknown> = {}): void {
  if (kind !== 'train.started' && t.credits > 0) {
    const at = Date.parse(t.endedAt ?? iso());
    const model: ModelRef = t.kind === 'nets' ? 'mlx:nets' : `mlx:${getSettings().school.baseModel}`;
    charge({ runId: t.id, firmId: null, model, kind: 'train', usage: { weightedTokens: 0, seconds: t.seconds, usd: 0, credits: t.credits }, unattended: unattended(Date.parse(t.startedAt)), at });
  }
  openDb().prepare('INSERT OR REPLACE INTO trains (id, kind, status, json) VALUES (?, ?, ?, ?)').run(t.id, t.kind, t.status, JSON.stringify(t));
  const data = { ...extra, train: clone(t) };
  record(kind, kind === 'train.started' ? { ...data, pid: null } : data);
  emit(kind, clone(data));
}

/** A train's state at `startedAt`, running. */
function running(id: string, kind: TrainState['kind'], startedAt: number, steps: TrainState['steps'] = null): TrainState {
  return { id, kind, status: 'running', reason: null, startedAt: iso(startedAt), endedAt: null, seconds: 0, steps, credits: 0 };
}

/** The same train stopped at `endedAt`: done, or paused with the gate's reason. */
function stopped(t: TrainState, endedAt: number, status: 'done' | 'paused', reason: string | null, steps: TrainState['steps'] = t.steps): TrainState {
  const seconds = Math.max(0, Math.round((endedAt - Date.parse(t.startedAt)) / 1000));
  // the local credits trainer.ts charges: the per-second floor, and the base model's size for a heavy train
  const credits = localCredits(seconds, t.kind === 'nets' ? 0 : LORA.gb);
  return { ...t, status, reason, endedAt: iso(endedAt), seconds, credits, steps };
}

function arenaRow(id: string): ArenaInfo {
  const row = openDb().prepare('SELECT json FROM arenas WHERE id = ?').get(id) as { json: string } | undefined;
  if (!row) throw new Error(`sample economy: no arena ${id}`);
  return JSON.parse(row.json) as ArenaInfo;
}

function putArena(a: ArenaInfo): ArenaInfo {
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(a.id, a.repo, JSON.stringify(a));
  return a;
}

/** One sealed use of the arena spent (ruling 25): its row moved, to be carried whole by the entry that spent it. */
function spendUse(id: string): ArenaInfo {
  const a = arenaRow(id);
  const uses = a.sealedUses + 1;
  return putArena({ ...a, sealedUses: uses, status: uses >= SEALED_USES ? 'spent' : a.status });
}

/** A voyage's view written, recorded whole and announced, as voyages.ts announce() does. */
function announceVoyage(kind: 'voyage.started' | 'voyage.generation' | 'voyage.ended', v: VoyageView, extra: { arena?: ArenaInfo } = {}): void {
  // What the voyage's races cost since it was last written, charged to the city as beagle.ts charges them: `school` rows, no firm.
  const was = openDb().prepare('SELECT json FROM voyages WHERE id = ?').get(v.id) as { json: string } | undefined;
  const spent = round2(v.credits - (was ? (JSON.parse(was.json) as VoyageView).credits : 0));
  if (spent > 0) {
    const model: ModelRef = (storedAgent('wren-sparrow')?.model as ModelRef | undefined) ?? 'ollama:qwen2.5-coder:7b-instruct';
    charge({ runId: v.id, firmId: null, model, kind: 'school', usage: usageOf(model, spent), unattended: unattended(Date.now()), at: Date.now(), minCredits: spent });
  }
  openDb().prepare('INSERT OR REPLACE INTO voyages (id, json) VALUES (?, ?)').run(v.id, JSON.stringify(v));
  const data = { voyageId: v.id, voyage: clone(v), repo: v.repo ?? null, ...(extra.arena ? { arena: clone(extra.arena) } : {}) };
  record(kind, data);
  emit(kind, clone(data));
}

/** The voyage's genomes: the local agents first, then eight bred each generation; `racing` the generation whose race is under way. */
function voyageScores(label: string, generations: number, racing: number | null): VoyageView['scores'] {
  const out: VoyageView['scores'] = [];
  const idOf = (g: number, i: number) => (g === 1 ? LOCALS[i] : `${label.toLowerCase()}-${g}-${i + 1}`);
  for (let g = 1; g <= generations; g++) {
    const size = g === 1 ? LOCALS.length : VOYAGE.population;
    for (let i = 0; i < size; i++) {
      const name = g === 1 ? (storedAgent(LOCALS[i])?.name ?? LOCALS[i]) : `${label} ${g}.${i + 1}`;
      const prev = g === 2 ? LOCALS.length : VOYAGE.population;
      const parents = g === 1 ? [] : [idOf(g - 1, i % prev), idOf(g - 1, (i + 3) % prev)];
      if (g === racing) {
        out.push({ genome: idOf(g, i), name, generation: g, mean: 0, lo: 0, hi: 0, parents, scored: false });
        continue;
      }
      const mean = round2(Math.min(0.78, 0.3 + 0.06 * (g - 1) + 0.025 * ((i * 5) % 7)));
      out.push({ genome: idOf(g, i), name, generation: g, mean, lo: round2(mean - 0.09), hi: round2(mean + 0.09), parents, scored: true });
    }
  }
  return out;
}

/** The children kept over their parents, up to generation `g`: a promotion needs its paired interval above zero. */
function promotions(label: string, through: number): VoyageView['promoted'] {
  const out: VoyageView['promoted'] = [];
  for (let g = 2; g <= through; g++) {
    for (const i of [1, 4]) out.push({ child: `${label.toLowerCase()}-${g}-${i + 1}`, parent: g === 2 ? LOCALS[i % LOCALS.length] : `${label.toLowerCase()}-${g - 1}-${i + 1}`, diff: 0.07, lo: 0.02, hi: 0.12 });
  }
  return out;
}

interface VoyagePlan {
  id: string;
  arena: string;
  repo: string;
  label: string;
  startedAt: number;
}

/** The view of a voyage under way at generation `g`, its race unscored, `runs` done. */
function sailingView(p: VoyagePlan, g: number, runs: number, status: 'sailing' | 'paused', o: { reason?: string | null; pausedAt?: string | null; lastRunAt?: string | null } = {}): VoyageView {
  return {
    id: p.id,
    arena: p.arena,
    status,
    generation: g,
    of: VOYAGE.generations,
    runs: { done: runs, of: VOYAGE.population * PLANTED_TASKS.race * VOYAGE.generations },
    commissionedBy: null,
    scores: voyageScores(p.label, g, g),
    promoted: promotions(p.label, g - 1),
    sealed: null,
    credits: round2(9.6 + runs / 40),
    startedAt: iso(p.startedAt),
    endedAt: null,
    repo: p.repo,
    reason: o.reason ?? null,
    pausedAt: o.pausedAt ?? null,
    lastRunAt: o.lastRunAt ?? (runs > 0 ? iso() : null),
    champion: null,
    vsLocal: [],
    claim: false,
    notCompared: NOT_COMPARED,
  };
}

/** The voyage ended: four generations scored, its champion beating every local agent on the sealed tasks. */
function endedView(v: VoyageView, endedAt: number): VoyageView {
  const label = v.scores.find((x) => x.generation === 2)?.name.split(' ')[0] ?? 'Voyage';
  const scores = voyageScores(label, VOYAGE.generations, null);
  const last = scores.filter((x) => x.generation === VOYAGE.generations).sort((a, b) => b.mean - a.mean || a.genome.localeCompare(b.genome))[0];
  return {
    ...v,
    status: 'done',
    generation: VOYAGE.generations,
    runs: { done: v.runs.of, of: v.runs.of },
    scores,
    promoted: promotions(label, VOYAGE.generations),
    sealed: ivl(0.58, 0.46, 0.7, PLANTED_TASKS.sealed),
    credits: round2(9.6 + v.runs.of / 40),
    endedAt: iso(endedAt),
    reason: null,
    pausedAt: null,
    champion: { genome: last.genome, name: last.name, model: storedAgent('wren-sparrow')?.model ?? 'ollama:qwen2.5-coder:7b-instruct', generation: last.generation, parents: [...last.parents] },
    vsLocal: LOCALS.map((id, i) => {
      const diff = round2(0.21 - 0.03 * i);
      return { agent: id, name: storedAgent(id)?.name ?? id, diff, lo: round2(diff - 0.08), hi: round2(diff + 0.08) };
    }),
    claim: true,
    notCompared: NOT_COMPARED,
    sealedUsesSpent: 1,
  };
}

/** The pair's row as autonomy.ts keeps it. */
function grantRow(kind: WorkKind, repo: string): Grant | null {
  const row = openDb().prepare('SELECT json FROM grants WHERE kind = ? AND repo = ?').get(kind, repo) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Grant) : null;
}

/**
 * The tick's ask (ruling 17), written as autonomy.ts askDue() writes it: the
 * row and `autonomy.asked` carrying it whole. The sample's school setting is
 * written on only after the history (an appraiser trusted mid-history would
 * move the scripted awards), so askDue() itself, which reads it, is not called.
 */
function ask(kind: WorkKind, repo: string, rate: Interval, at: number): Grant {
  const had = grantRow(kind, repo);
  const g: Grant = { kind, repo, state: 'asked', at: iso(at), by: 'school', rate, reason: null, acted: had?.acted ?? 0, quietUntil: null };
  openDb()
    .prepare('INSERT INTO grants (kind, repo, state, at, json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, repo) DO UPDATE SET state = excluded.state, at = excluded.at, json = excluded.json')
    .run(g.kind, g.repo, g.state, g.at, JSON.stringify(g));
  record('autonomy.asked', { kind, repo, grant: g, at: g.at });
  emit('autonomy.asked', { kind, repo, grant: g });
  return g;
}

/**
 * The school of the sample economy (Task 29), into the history's queue at
 * the times the story puts each fact. Every fact is the engine's own record:
 * the rows the school's modules keep and the ledger entries that carry them
 * whole, so `verifyReplay()` rebuilds the nets, predictions, decisions,
 * grants, arenas, voyages, trains and graduates exactly; the grants move
 * through autonomy.ts itself (grant, revoke, noteActed, noteActResult,
 * revokeOnRevert, the last two from the history's merges and its revert).
 * Nothing trains: the nets are constant weights written as the trainer
 * writes them, the LoRA records are written by finishSchool(), and no
 * process is started.
 *
 * - He turns the school on the first evening (`school.enabled`).
 * - Nets, a night each from the second: appraiser-pass trusted at v6, Brier
 *   0.14 [0.10, 0.19] against 0.22 on 64; the router trained, never trusted;
 *   triage trusted at v2, taught by the master on 22 rows; the master trusted
 *   at v5, Brier 0.09 [0.05, 0.14] against 0.16, agreeing with him 0.92
 *   [0.84, 0.98] on 50, marking `propose:harness` skewed. Durability and taste
 *   stay thin: durability has 18 of its 40 labels, his follow-ups on city
 *   merges (`merge.followup`) and the reverted merge.
 * - His decisions: forty before the first master (no prediction), then a
 *   hundred each predicted forty minutes before: `propose:readme-gap` agreed
 *   48 of 50 (eligible), `merge:low` 44 of 50.
 * - Grants: merge:low on kumo, under which the city merged two PRs itself;
 *   merge:normal on fieldnotes, revoked by his revert; merge:low on
 *   assay-kit, under which it merged last night, revoked by him this morning
 *   and quiet for 30 days; and tonight's open ask, `propose:readme-gap` on
 *   the harbor.
 * - Arenas: planted on the harbor (48 tasks; three sealed uses: a race cut
 *   short, a finished voyage's claim, the graduation) and past on kumo (22).
 * - Voyages: one finished with a champion claim; one sailing on the harbor
 *   since the night before last, generation 2 of 4 and 137 of 480 runs, its
 *   two parents on their way to the campus (economyClock ends it); one
 *   commissioned by Quickset on kumo's arena, queued.
 * - LoRAs: one trained, raced twice against its base and graduated as
 *   `grad-qwen25c7-1` (0.61 [0.52, 0.70] against 0.47 [0.38, 0.56], by 0.14
 *   [0.06, 0.22]), hired by Ashlar & Vane since Quickset's quarter is full;
 *   one paused on battery after a resume that reset its optimiser.
 */
function seedSchool(now: number, start: number, q: Queue): void {
  assertSampleHome();
  const at = (day: number) => start + Math.round(day * DAY);
  const ago = (ms: number) => now - ms;

  // He turns the school on the first evening.
  q.push(at(0.3), () => {
    record('school.enabled', { on: true, at: iso() });
  });

  // ---- the arenas (rulings 20 and 21): each a heavy train, recorded building, then ready
  const build = (id: string, repo: string, kind: ArenaInfo['kind'], tasks: ArenaInfo['tasks'], candidates: number, from: number, to: number, trainId: string) => {
    let t: TrainState;
    q.push(at(from), () => {
      t = running(trainId, 'arena', Date.now());
      putTrain('train.started', t, { arena: id });
      const info: ArenaInfo = { id, repo, kind, sha: sha(`${repo}@arena`), tasks: { breeding: 0, race: 0, sealed: 0 }, candidates: 0, kept: 0, sealedUses: 0, sealedHash: null, builtAt: iso(), status: 'building', reason: null };
      record('arena.built', { arena: putArena(info) });
    });
    q.push(at(to), () => {
      const cur = arenaRow(id);
      const ready: ArenaInfo = { ...cur, tasks, candidates, kept: tasks.breeding + tasks.race + tasks.sealed, sealedHash: SEALED_HASH[id], status: 'ready' };
      record('arena.built', { arena: putArena(ready) });
      putTrain('train.ended', stopped(t, Date.now(), 'done', null), { arena: id });
    });
  };
  build(PLANTED, REPO.H, 'planted', PLANTED_TASKS, ARENA.mutants, 1.1, 1.2, TRAIN.plantedBuild);
  build(PAST, REPO.K, 'past', PAST_TASKS, 31, 1.25, 1.32, TRAIN.pastBuild);

  // ---- the nets, a night at a time, promoted by nets.ts's rule (trusted, or the current one is not)
  let masterNow: number | null = null;
  const currentTrusted = new Map<NetName, { version: number; trusted: boolean }>();
  NET_STEPS.forEach((s, k) => {
    const t0 = at(s.night - 0.03) + k * 3 * MIN;
    let train: TrainState;
    q.push(t0, () => {
      train = running(sid('train-', `${s.net} v${s.version}`), 'nets', Date.now());
      putTrain('train.started', train);
    });
    q.push(t0 + 2 * MIN, () => {
      const rel = join('nets', s.net, `v${s.version}.json`);
      mkdirSync(join(paths().school, 'nets', s.net), { recursive: true });
      writeFileSync(join(paths().school, rel), JSON.stringify(constantNet(s.net, s.version, NET_P[s.net] ?? 0.5)));
      const ended = stopped(train, Date.now(), 'done', null);
      putTrain('train.ended', ended);
      const was = currentTrusted.get(s.net) ?? null;
      const promote = s.trusted || !was?.trusted;
      const diff = round2(s.score[0] - s.base[0]);
      const v: NetVersion = {
        net: s.net,
        version: s.version,
        at: ended.endedAt!,
        rows: s.rows ?? { train: s.n * 4, heldOut: s.n, distilled: 0 },
        metric: outFor(s.net) === 'linear' ? 'mae' : 'brier',
        score: ivl(s.score[0], s.score[1], s.score[2], s.n),
        baseline: ivl(s.base[0], s.base[1], s.base[2], s.n),
        vsBaseline: { diff, lo: round2(diff - 0.04), hi: round2(diff + 0.04) },
        agreement: s.agreement ? ivl(s.agreement[0], s.agreement[1], s.agreement[2], s.n) : null,
        trusted: s.trusted,
        current: promote,
        seconds: ended.seconds,
        path: rel,
      };
      record('net.trained', { version: v, skewed: s.net === 'master' ? SKEWED : [], trainId: train.id });
      putNetRow(v);
      emit('net.trained', { net: s.net, version: s.version, trusted: s.trusted });
      if (promote) {
        const data = { net: s.net, version: s.version, from: was?.version ?? null, trusted: s.trusted, at: v.at };
        record('net.promoted', data);
        markCurrent(s.net, s.version);
        emit('net.promoted', data);
        currentTrusted.set(s.net, { version: s.version, trusted: s.trusted });
        if (s.net === 'master') masterNow = s.trusted ? s.version : null;
      }
    });
  });

  // ---- his decisions (rulings 14 to 16): forty before any master, then a hundred each predicted first
  const decide = (i: number, kind: WorkKind, repo: string, approved: boolean, t: number, agreed: boolean | null) => {
    const jobId = `job-${sha(`school decision ${i}`).slice(0, 12)}`;
    const key = itemKey(kind, jobId);
    let predictionId: number | null = null;
    if (agreed !== null) {
      q.push(t - 40 * MIN, () => {
        // agreed: the guess fell on his side of 0.5; a miss fell on the other
        const p = agreed ? (approved ? 0.86 : 0.22) : approved ? 0.31 : 0.74;
        const data = { key, kind, repo, jobId, p, version: masterNow, reason: masterNow === null ? 'there is no master yet' : null, at: iso() };
        const id = record('master.predicted', { ...data, inputs: {} });
        predictionId = id;
        const prediction: Prediction = { id, ...data };
        openDb().prepare('INSERT OR IGNORE INTO predictions (id, key, kind, repo, at, json) VALUES (?, ?, ?, ?, ?, ?)').run(id, key, kind, repo, data.at, JSON.stringify(prediction));
        emit('master.predicted', { prediction });
      });
    }
    q.push(t, () => {
      const by: Decision['by'] = kind.startsWith('propose:') ? (approved ? 'accept' : 'dismiss') : approved ? 'merge' : 'close';
      const decision: Decision = { key, kind, repo, jobId, approved, by, predictionId, agreed: predictionId === null ? null : agreed, at: iso() };
      record('decision.resolved', { ...decision, ...(predictionId !== null ? { inputs: {} } : {}) });
      openDb().prepare('INSERT INTO decisions (key, at, kind, repo, json) VALUES (?, ?, ?, ?, ?)').run(key, decision.at, kind, repo, JSON.stringify(decision));
      emit('decision.resolved', { decision });
    });
  };
  // Forty before any master (no guess on them), then each kind's window filled one guess at a time. Every grant
  // below comes after its kind's window was eligible (50 at 95% or better) and its repo passed its own test.
  const cycle = [REPO.H, REPO.A, REPO.K, REPO.Q];
  for (let i = 0; i < 40; i++) {
    const harness = i % 2 === 0;
    decide(i, harness ? 'propose:harness' : 'merge:normal', cycle[i % 4], harness || i % 5 !== 1, at(0.25 + (i * 0.65) / 40), null);
  }
  let n = 40;
  /** `count` decisions of `kind` spread over [from, to] days, on `repos` in turn; `misses` the indices the master got wrong. */
  const spread = (kind: WorkKind, count: number, from: number, to: number, repos: string[], misses: ReadonlySet<number>, approve: (k: number) => boolean) => {
    for (let k = 0; k < count; k++) decide(n++, kind, repos[k % repos.length], approve(k), at(from + ((to - from) * k) / Math.max(1, count - 1)), !misses.has(k));
  };
  // README proposals: 48 of 50, eligible; the harbor's last ten all agreed.
  spread('propose:readme-gap', 50, 1.06, 7.6, [REPO.H, REPO.H, REPO.K, REPO.H, REPO.H, REPO.A], new Set([5, 17]), (k) => k % 9 !== 4);
  // Low-tier merges: fifty agreed before the kumo ask, forty more while the city merged there on its own, then ten
  // in the last evening with six misses, which bring the window to 44 of 50 and the kumo grant down.
  const low = [REPO.K, REPO.Q, REPO.A, REPO.H, REPO.F];
  spread('merge:low', 50, 1.08, 2.0, low, new Set(), (k) => k % 8 !== 6);
  spread('merge:low', 40, 2.1, 7.5, low, new Set(), (k) => k % 8 !== 3);
  spread('merge:low', 10, 7.52, 7.68, low, new Set([0, 2, 3, 5, 7, 8]), (k) => k % 3 !== 1);
  // Normal-tier merges: 49 of 50 before the fieldnotes ask, eligible since; fieldnotes and quarry pass their own test.
  spread('merge:normal', 50, 1.1, 3.85, [REPO.F, REPO.Q, REPO.H, REPO.A, REPO.K], new Set([2]), (k) => k % 7 !== 5);

  // ---- the grants (rulings 17 to 19); the city's acts are the history's merges (Story.city)
  /** The tick's ask, at the agreement the pair has now. */
  const askNow = (kind: WorkKind, repo: string) => {
    const a = agreement(kind, repo);
    if (!a.eligible || !a.repoOk || !a.rate) throw new Error(`sample economy: ${kind} on ${repo} is not eligible to ask (${a.agreed} of ${a.rows})`);
    ask(kind, repo, a.rate, Date.now());
  };
  q.push(at(2.03), () => askNow('merge:low', REPO.K));
  q.push(at(2.05), () => void grant('merge:low', REPO.K, Date.now()));
  // He gave fieldnotes a Swift test and build command after dismissing its harness proposal: it may be asked about now.
  q.push(at(3.85), () => {
    const repo = getRepo(REPO.F)!;
    const checks = { ...repo.checks!, test: 'swift test', build: 'swift build' };
    openDb().prepare('UPDATE repos SET json = ? WHERE full_name = ?').run(JSON.stringify({ ...repo, checks } satisfies Repo), REPO.F);
  });
  q.push(at(3.9), () => askNow('merge:normal', REPO.F));
  q.push(at(3.95), () => void grant('merge:normal', REPO.F, Date.now()));
  q.push(at(6.9), () => askNow('merge:normal', REPO.Q));
  q.push(at(6.95), () => void grant('merge:normal', REPO.Q, Date.now()));
  // The last evening's misses bring merge:low under 95%: the next time the city could act on kumo, mayAct suspends the
  // pair with its own sentence. The tick runs with the school on; the sample's switch is written on after the history.
  q.push(at(7.69), async () => {
    const job = listJobs({ repo: REPO.K }).at(-1);
    await withSchoolOn(() => mayAct('merge:low', REPO.K, job?.id ?? 'none', Date.now()));
  });
  // Last night's tick asked about the harbor's README proposals; the ask waits in his brief.
  q.push(ago(7 * HOUR), () => askNow('propose:readme-gap', REPO.H));
  // This morning he took quarry's merge:normal back by hand: quiet for 30 days.
  q.push(ago(5 * HOUR), () => void revoke('merge:normal', REPO.Q, 'him', null, Date.now()));

  // ---- the graduate's LoRA: trained in one night, raced twice against its base on the planted arena's sealed tasks
  let loraA: TrainState;
  q.push(at(2.1), () => {
    loraA = running(TRAIN.loraA, 'lora', Date.now(), { done: 0, of: LORA.iters, lost: 0, optimizerReset: false });
    putTrain('train.started', loraA, { lora: { id: SAMPLE_GRADUATE.loraId, from: 0, iters: LORA.iters, optimizerReset: false } });
  });
  q.push(at(2.24), () => {
    putTrain('train.ended', stopped(loraA, Date.now(), 'done', null, { done: LORA.iters, of: LORA.iters, lost: 0, optimizerReset: false }), { lora: { id: SAMPLE_GRADUATE.loraId, from: 0, iters: LORA.iters, optimizerReset: false } });
  });
  const race = (trainId: string, from: number, to: number, outcome: 'paused' | 'done') => {
    const lora = { id: SAMPLE_GRADUATE.loraId };
    let t: TrainState;
    q.push(at(from), () => {
      t = running(trainId, 'eval', Date.now());
      putTrain('train.started', t, { lora, arenas: [] });
    });
    q.push(at(from) + MIN, () => {
      // the race's first model call spends the use, the row and its entry in one write (lora.ts spendUse)
      const next = spendUse(PLANTED);
      record('train.started', { train: clone(t), lora, arenas: [clone(next)], sealedUse: next.id });
    });
    q.push(at(to), () => {
      const extra = { lora, arenas: [arenaRow(PLANTED)] };
      if (outcome === 'paused') putTrain('train.paused', stopped(t, Date.now(), 'paused', OUTSIDE), { ...extra, reason: OUTSIDE, lost: 0 });
      else putTrain('train.ended', stopped(t, Date.now(), 'done', null), extra);
    });
  };
  race(TRAIN.evalStopped, 3.1, 3.2, 'paused');

  // ---- the finished voyage, over two nights on the planted arena
  const finished: VoyagePlan = { id: `v-${iso(at(4.05)).slice(0, 10)}-${sha('school finished voyage').slice(0, 6)}`, arena: PLANTED, repo: REPO.H, label: 'Ledger', startedAt: at(4.05) };
  let f1: TrainState;
  let f2: TrainState;
  q.push(at(4.05), () => {
    f1 = running(TRAIN.finished1, 'voyage', Date.now());
    putTrain('train.started', f1, { voyageId: finished.id });
    announceVoyage('voyage.started', sailingView(finished, 1, 0, 'sailing'));
  });
  q.push(at(4.2), () => {
    announceVoyage('voyage.generation', sailingView(finished, 2, 160, 'paused', { reason: OUTSIDE, pausedAt: iso() }));
    putTrain('train.paused', stopped(f1, Date.now(), 'paused', OUTSIDE), { reason: OUTSIDE, lost: 0, voyageId: finished.id });
  });
  q.push(at(5.05), () => {
    f2 = running(TRAIN.finished2, 'voyage', Date.now());
    putTrain('train.started', f2, { voyageId: finished.id });
    announceVoyage('voyage.generation', sailingView(finished, 2, 160, 'sailing'));
  });
  q.push(at(5.1), () => announceVoyage('voyage.generation', sailingView(finished, 3, 240, 'sailing')));
  q.push(at(5.15), () => announceVoyage('voyage.generation', sailingView(finished, 4, 360, 'sailing')));
  q.push(at(5.2), () => {
    const arena = spendUse(PLANTED);
    const v = endedView(sailingView(finished, 4, 480, 'sailing'), Date.now());
    announceVoyage('voyage.ended', v, { arena });
    putTrain('train.ended', stopped(f2, Date.now(), 'done', null), { voyageId: finished.id });
  });

  // ---- tonight's voyage on the planted arena: sailing since the night before last, generation 2 under way again
  const sailing: VoyagePlan = { id: `v-${iso(ago(2 * DAY)).slice(0, 10)}-${sha('school sailing voyage').slice(0, 6)}`, arena: PLANTED, repo: REPO.H, label: 'Harbor', startedAt: ago(2 * DAY) };
  let s1: TrainState;
  q.push(ago(2 * DAY), () => {
    s1 = running(TRAIN.sailing1, 'voyage', Date.now());
    putTrain('train.started', s1, { voyageId: sailing.id });
    announceVoyage('voyage.started', sailingView(sailing, 1, 0, 'sailing'));
  });
  q.push(ago(2 * DAY) + 5 * HOUR, () => {
    announceVoyage('voyage.generation', sailingView(sailing, 2, 60, 'paused', { reason: OUTSIDE, pausedAt: iso() }));
    putTrain('train.paused', stopped(s1, Date.now(), 'paused', OUTSIDE), { reason: OUTSIDE, lost: 0, voyageId: sailing.id });
  });
  q.push(ago(6 * HOUR), () => {
    putTrain('train.started', running(TRAIN.sailing2, 'voyage', Date.now()), { voyageId: sailing.id });
    announceVoyage('voyage.generation', sailingView(sailing, 2, 137, 'sailing'));
  });
  // A run finished a few minutes ago, so the voyage reads as moving (its count stays where it was).
  q.push(ago(7 * MIN), () => {
    announceVoyage('voyage.generation', sailingView(sailing, 2, 137, 'sailing'));
  });
  // Two of its parents on their way to the university (ruling 28), once the engine has its plot.
  q.push(ago(70_000), () => {
    const campus = campusOrigin();
    if (!campus) return;
    for (const id of PARENTS) {
      const a = storedAgent(id);
      if (a) startTrip(a, 'school', null, homeOf(a), campus, Date.now());
    }
  });

  // ---- the paused LoRA: a night cut short, a resume that reset its optimiser, then on battery
  const loraB = (from: number, optimizerReset: boolean) => ({ lora: { id: LORA_PAUSED, from, iters: LORA.iters, optimizerReset } });
  let b1: TrainState;
  let b2: TrainState;
  q.push(at(6.25), () => {
    b1 = running(TRAIN.loraB1, 'lora', Date.now(), { done: 0, of: LORA.iters, lost: 0, optimizerReset: false });
    putTrain('train.started', b1, loraB(0, false));
  });
  q.push(at(6.32), () => {
    putTrain('train.paused', stopped(b1, Date.now(), 'paused', OUTSIDE, { done: 162, of: LORA.iters, lost: 12, optimizerReset: true }), { ...loraB(0, false), reason: OUTSIDE, lost: 12 });
  });
  q.push(at(7.05), () => {
    b2 = running(TRAIN.loraB2, 'lora', Date.now(), { done: 150, of: LORA.iters, lost: 0, optimizerReset: true });
    putTrain('train.started', b2, loraB(150, true));
  });
  q.push(at(7.2), () => {
    putTrain('train.paused', stopped(b2, Date.now(), 'paused', 'on battery', { done: 263, of: LORA.iters, lost: 13, optimizerReset: true }), { ...loraB(150, true), reason: 'on battery', lost: 13 });
  });

  // ---- the graduation: the second race beats the base, the graduate is made, and Ashlar & Vane hires it
  race(TRAIN.evalPassed, 7.3, 7.38, 'done');
  // Quickset's quarter is full (its three agents and the specialist it hired), so it joins Ashlar & Vane; it has
  // had no job yet, so its tower is the collegiate root alone.
  q.push(at(7.4), () => {
    const g: Graduate = { ...SAMPLE_GRADUATE, at: iso() };
    openDb().prepare('INSERT OR REPLACE INTO graduates (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
    record('graduate.made', { graduate: g, arenas: [arenaRow(PLANTED)] });
    emit('graduate.made', { graduate: clone(g) });
  });
  q.push(at(7.5), () => {
    const seed = schoolRoster().find((s) => s.id === SAMPLE_GRADUATE.id);
    if (seed) hireSeed('ashlar-vane', seed, new Date(Date.now()));
  });

  // ---- Quickset commissions a voyage on kumo's arena (ruling 22): queued, its fee paid to the city
  q.push(at(7.6), () => {
    const id = `v-${iso().slice(0, 10)}-${sha('school commissioned voyage').slice(0, 6)}`;
    const info = arenaRow(PAST);
    const view: VoyageView = {
      id,
      arena: PAST,
      status: 'paused',
      generation: 0,
      of: VOYAGE.generations,
      runs: { done: 0, of: VOYAGE.population * Math.max(1, info.tasks.race) * VOYAGE.generations },
      commissionedBy: 'quickset',
      scores: [],
      promoted: [],
      sealed: null,
      credits: 0,
      startedAt: iso(),
      endedAt: null,
      repo: info.repo,
      reason: `Commissioned by ${firm('quickset')?.name ?? 'Quickset'}; it sails first on the Institute's next night`,
      pausedAt: null,
      champion: null,
      vsLocal: [],
      claim: false,
      notCompared: NOT_COMPARED,
    };
    payCommission('quickset', id, Date.now(), () => {
      openDb().prepare('INSERT INTO voyages (id, json) VALUES (?, ?)').run(id, JSON.stringify(view));
      const data = { voyageId: id, firmId: 'quickset', fee: COMMISSION.fee, arena: PAST, repo: info.repo, voyage: clone(view) };
      record('voyage.commissioned', data);
      return [['voyage.commissioned', clone(data)]];
    });
  });

  // ---- durability's labels: his follow-ups on city merges (ruling 9), found by the tick after his fixes
  q.push(ago(2 * HOUR), () => {
    const have = rowsFor('durability', Date.now()).filter((r) => r.source === 'real').length;
    const need = Math.max(0, 18 - have);
    const touched = new Set(query({ kind: ['merge.reverted', 'merge.followup'] }).map((e) => (e.data as { runId?: string }).runId));
    const merged = listRuns()
      .filter((r) => r.outcome === 'merged' && r.mergeSha && r.endedAt && !touched.has(r.id))
      .sort((a, b) => a.endedAt!.localeCompare(b.endedAt!) || a.id.localeCompare(b.id));
    for (const r of merged.slice(0, need)) {
      const diff = query({ kind: 'run.diff', runId: r.id, last: true })[0]?.data as { files?: string[] } | undefined;
      const fixAt = Math.min(Date.parse(r.endedAt!) + 26 * HOUR, Date.now() - HOUR);
      record('merge.followup', { jobId: r.jobId, runId: r.id, repo: r.repo, floorId: repoFloorId(r.repo, r.jobId), mergeSha: r.mergeSha, fixSha: sha(`${r.id}@followup`), files: (diff?.files ?? []).slice(0, 1), at: iso(fixAt) });
    }
  });
}

/**
 * What the school keeps beside the ledger, written once the history is in:
 * the school's switch on (and the base model there, since a graduate was
 * made on it), the base model's folder, and each LoRA's record as lora.ts
 * keeps it under the school's ctl (the trained one with its two races, the
 * paused one with its pauses and its resume).
 */
function finishSchool(now: number): void {
  const start = now - HISTORY_DAYS * DAY;
  const at = (day: number) => start + Math.round(day * DAY);
  const db = openDb();
  db.prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json').run(
    'school',
    JSON.stringify({ ...getSettings().school, enabled: true, baseModelReady: true }),
  );
  const base = join(paths().school, 'lora', 'base');
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, 'config.json'), `${JSON.stringify({ model_type: 'qwen2', sample: true })}\n`);

  const dir = join(paths().school, 'ctl', 'lora');
  mkdirSync(dir, { recursive: true });
  const sealedArenas = { [PLANTED]: SEALED_HASH[PLANTED] };
  const g = SAMPLE_GRADUATE;
  const trained = {
    id: g.loraId,
    base: g.base,
    status: 'trained',
    reason: null,
    iters: LORA.iters,
    saved: LORA.iters,
    examples: g.examples,
    createdAt: iso(at(2.1)),
    endedAt: iso(at(2.24)),
    trains: [TRAIN.loraA],
    resumes: [],
    pauses: [],
    good: LORA.iters,
    torn: [],
    optimizerReset: false,
    sealedArenas,
    evaluations: [
      {
        at: iso(at(3.1)),
        status: 'stopped',
        reason: `${OUTSIDE}. The sealed race stopped before it finished, and the uses its races began are spent (${PLANTED}: 1 of ${SEALED_USES}); it is not scored`,
        train: TRAIN.evalStopped,
        arenas: [{ id: PLANTED, hash: SEALED_HASH[PLANTED], uses: 1, tasks: 0 }],
        sealed: null,
        baseSealed: null,
        vsBase: null,
        credits: 0.62,
        graduate: null,
      },
      {
        at: iso(at(7.3)),
        status: 'passed',
        reason: null,
        train: TRAIN.evalPassed,
        arenas: [{ id: PLANTED, hash: SEALED_HASH[PLANTED], uses: 3, tasks: PLANTED_TASKS.sealed }],
        sealed: g.sealed,
        baseSealed: g.baseSealed,
        vsBase: g.vsBase,
        credits: 1.84,
        graduate: g.id,
      },
    ],
    evaluationHeld: null,
    evaluationAskedAt: null,
  };
  const paused = {
    id: LORA_PAUSED,
    base: g.base,
    status: 'paused',
    reason: 'on battery',
    iters: LORA.iters,
    saved: 250,
    examples: 104,
    createdAt: iso(at(6.25)),
    endedAt: iso(at(7.2)),
    trains: [TRAIN.loraB1, TRAIN.loraB2],
    resumes: [{ at: iso(at(7.05)), from: 150, iters: LORA.iters, optimizerReset: true }],
    pauses: [
      { at: iso(at(6.32)), train: TRAIN.loraB1, reason: OUTSIDE, done: 162, saved: 150, lost: 12 },
      { at: iso(at(7.2)), train: TRAIN.loraB2, reason: 'on battery', done: 263, saved: 250, lost: 13 },
    ],
    good: 250,
    torn: [],
    optimizerReset: true,
    sealedArenas,
    evaluations: [],
    evaluationHeld: null,
    evaluationAskedAt: null,
  };
  for (const r of [trained, paused]) writeFileSync(join(dir, `${r.id}.json`), `${JSON.stringify(r, null, 2)}\n`);
  seedVerified(now);
}

/** Verified changes on each repo now: his PRs and commits that survived 30 days with the suite passing (rulings 8 and 23). */
const VERIFIED_NOW: Record<string, { pr: number; commit: number; struck: number }> = {
  [REPO.H]: { pr: 14, commit: 8, struck: 15 },
  [REPO.K]: { pr: 9, commit: 5, struck: 10 },
  [REPO.Q]: { pr: 6, commit: 5, struck: 8 },
  [REPO.A]: { pr: 5, commit: 4, struck: 7 },
  [REPO.F]: { pr: 3, commit: 2, struck: 3 },
};

/**
 * The `verified` table as history.ts keeps it (derived from his repos, not
 * replayed): 61 changes verified now, 39 short of the 100 a new LoRA needs.
 * The paused LoRA built its 104 examples before the last re-check; the 43
 * changes since struck had their test fail at the change on that re-check
 * (`change` null, the failed check kept), so it resumes on its own copy and
 * no new LoRA can start.
 */
function seedVerified(now: number): void {
  const db = openDb();
  const put = db.prepare('INSERT OR REPLACE INTO verified (repo, sha, json) VALUES (?, ?, ?)');
  for (const [repo, n] of Object.entries(VERIFIED_NOW)) {
    const command = getRepo(repo)?.checks?.test ?? 'npm test';
    const total = n.pr + n.commit + n.struck;
    for (let i = 0; i < total; i++) {
      const s = sha(`verified ${repo} ${i}`);
      const at = iso(now - (40 + i * 6) * DAY);
      const kind = i < n.pr ? 'pr' : 'commit';
      const struck = i >= n.pr + n.commit;
      const check = { passed: !struck, detail: struck ? 'a test failed at this change on the re-check' : 'the suite passed', command, at: iso(now - (struck ? 1 : 9) * DAY) };
      const change = struck
        ? null
        : { ref: kind === 'pr' ? `pr:${200 - i}` : `commit:${s}`, sha: s, parent: sha(`verified ${repo} ${i} parent`), kind, files: ['src/index', 'test/index'], touchesTests: true, at };
      put.run(repo, s, JSON.stringify({ check, change }));
    }
  }
  // The last dataset build, as lora.ts's recordUsable keeps it: every one of the 61 had a source edit to learn from.
  const skipped = { sealed: 0, secret: 0, 'too-large': 0, 'too-long': 0, 'not-unique': 0, 'no-edit': 0 };
  mkdirSync(join(paths().school, 'lora'), { recursive: true });
  writeFileSync(join(paths().school, 'lora', 'usable.json'), JSON.stringify({ usable: 61, verified: 61, skipped, at: iso(now - DAY) }));
}

/**
 * The clock's part in the school (`school`, the default): the voyage sailing
 * at the start races generation 3 at 200 script seconds and 4 at 400, then
 * ends at 600 (30 wall seconds at speed 20) with its champion's sealed claim,
 * which spends one sealed use of the arena, as voyages.ts ends one: the view
 * recorded as `voyage.ended` with the arena whole, its train ended, and the
 * parents at the campus ride home.
 */
function schoolSteps(at: (sec: number, run: () => void) => void, now: () => number, speed: number): void {
  const v0 = storedVoyages().find((v) => v.status === 'sailing');
  if (!v0) return;
  const id = v0.id;
  const label = v0.scores.find((x) => x.generation === 2)?.name.split(' ')[0] ?? 'Harbor';
  const plan: VoyagePlan = { id, arena: v0.arena, repo: v0.repo ?? REPO.H, label, startedAt: Date.parse(v0.startedAt) };
  const current = () => storedVoyages().find((v) => v.id === id && v.status === 'sailing') ?? null;
  for (const [sec, g, runs] of [[200, 3, 180], [400, 4, 300]] as const) {
    at(sec, () => {
      if (!current()) return;
      announceVoyage('voyage.generation', sailingView(plan, g, runs, 'sailing'));
    });
  }
  at(600, () => {
    const v = current();
    if (!v) return;
    const t = now();
    const arena = spendUse(v.arena);
    announceVoyage('voyage.ended', endedView(sailingView(plan, VOYAGE.generations, v.runs.of, 'sailing'), t), { arena });
    const started = query({ kind: 'train.started' }).filter((e) => (e.data as { voyageId?: string }).voyageId === id).at(-1);
    const train = (started?.data as { train?: TrainState } | undefined)?.train;
    if (train) putTrain('train.ended', stopped(train, t, 'done', null), { voyageId: id });
    for (const a of LOCALS) {
      const agent = storedAgent(a);
      if (agent) homeFromSchool(agent, t, { msScale: 1 / speed });
    }
  });
}

// ---------------------------------------------------------------- the audits (Phase 3)

const AUDIT_MODEL: ModelRef = 'claude:sonnet';

/** One claim of a sample README as the audit read it, with the evidence it cited and what it proposed. */
interface SampleClaim {
  /** The claim, as the README's bullet begins; its line is found in the README itself. */
  claim: string;
  verdict: Verdict;
  tested: boolean;
  /** `[file, line, note]`; every piece is verified at the base commit unless the finding is `unverified`. */
  evidence: Array<[string, number | null, string]>;
  /** The agent cited a file that is not in the tree: nothing verified, no proposal (ruling 3). */
  unverified?: boolean;
  proposal?: { title: string; body: string; scope: string[]; acceptance: string[]; tier: Tier };
}

/**
 * The harbor's fourteen claims: eight real, two partial, three missing and
 * one broken (the UTC day that issue #214 is fixing right now). One
 * finding cites a mailer that is not in the tree. Four proposals.
 */
const HARBOR_CLAIMS: SampleClaim[] = [
  {
    claim: "The schedule groups arrivals by the harbor's calendar day",
    verdict: 'BROKEN',
    tested: true,
    evidence: [
      ['src/schedule/days.ts', 7, 'dayOf() slices the ISO string, so an arrival after midnight UTC lands on the next day'],
      ['test/schedule/days.test.ts', 30, 'the one day test uses noon arrivals and passes either way'],
    ],
    proposal: {
      title: "Group arrivals by the harbor's day, not the UTC date",
      body: 'dayOf() in src/schedule/days.ts takes the UTC date from the ISO string. Take the harbor zone from src/config/harbor.ts, bucket with localDate() from src/time/zones.ts, and cover 00:00 to 01:00 UTC on both sides of the March clock change.',
      scope: ['src/schedule/**', 'test/schedule/**'],
      acceptance: ['An arrival at 00:40 UTC on 12 March is on the 12th in the harbor zone', 'The schedule tests cover both sides of the March clock change'],
      tier: 'normal',
    },
  },
  {
    claim: 'Manifest export writes a CSV with every column customs asks for',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/manifest/csv.ts', 12, 'COLUMNS lists the fourteen customs columns in their published order'],
      ['test/manifest/csv.test.ts', 8, 'asserts the header row against the customs schema'],
    ],
  },
  {
    claim: 'Port fees are computed from the published tariff, with the weekend surcharge',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/fees/tariff.ts', 40, 'surcharge() checks the day against Saturday and Sunday'],
      ['test/fees/tariff.test.ts', 21, 'a Saturday arrival pays the surcharge and a Monday does not'],
    ],
  },
  {
    claim: "Invoices render to PDF with the harbor's letterhead",
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/invoice/pdf.ts', 18, 'renderInvoice() draws the letterhead from assets/letterhead.svg'],
      ['test/invoice/pdf.test.ts', 5, 'the rendered PDF carries the letterhead and the invoice number'],
    ],
  },
  {
    claim: 'Invoices can also be sent as e-invoices in the UBL format',
    verdict: 'MISSING',
    tested: false,
    evidence: [['src/invoice/pdf.ts', 1, 'the only invoice output in the tree is the PDF; nothing writes UBL']],
    proposal: {
      title: 'Export invoices as UBL e-invoices',
      body: 'The README promises UBL e-invoices and the code has only the PDF renderer. Add a UBL 2.1 writer beside it, driven by the same invoice model, with a fixture invoice and a golden file.',
      scope: ['src/invoice/**', 'test/invoice/**'],
      acceptance: ['An invoice exports as a UBL 2.1 document that validates against the schema', 'A test renders the fixture invoice and compares it with the golden file'],
      tier: 'high',
    },
  },
  {
    claim: 'Pilot bookings warn when two pilots are booked for one tide',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/pilots/bookings.ts', 66, 'conflicts() pairs bookings by tide and returns one warning per clash'],
      ['test/pilots/bookings.test.ts', 40, 'two pilots on one tide produce one warning'],
    ],
  },
  {
    claim: 'Berth conflicts are emailed to the harbor master',
    verdict: 'MISSING',
    tested: false,
    unverified: true,
    evidence: [['src/notify/email.ts', 12, 'the audit cited a mailer module that is not in the tree at the base commit']],
  },
  {
    claim: "The crew roster imports the agency's CSV, rank column included",
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/crew/roster.ts', 22, 'importRoster() maps the rank column onto Crew.rank'],
      ['test/crew/roster.test.ts', 14, 'the fixture roster imports with its ranks'],
    ],
  },
  {
    claim: 'Customs forms prefill the IMO number from the vessel record',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/customs/forms.ts', 31, 'prefill() copies vessel.imo into the form'],
      ['test/customs/forms.test.ts', 9, 'a form for a known vessel carries its IMO'],
    ],
  },
  {
    claim: "Arrivals can be imported from the port authority's XML feed",
    verdict: 'MISSING',
    tested: false,
    evidence: [
      ['src/sync/worker.ts', 1, 'the worker speaks JSON to the customs API only; no XML parser is in the tree'],
      ['package.json', 1, 'no XML dependency'],
    ],
    proposal: {
      title: "Import arrivals from the port authority's XML feed",
      body: "Nothing in the code reads the port authority feed. Add an importer under src/sync that fetches the feed, maps its arrivals onto the schedule model and runs on the worker's timer, with a recorded fixture of the feed for the tests.",
      scope: ['src/sync/**', 'test/sync/**', 'fixtures/**'],
      acceptance: ['A recorded feed fixture imports into the schedule with every arrival on the right day', 'The worker refuses a feed that does not validate and logs why'],
      tier: 'normal',
    },
  },
  {
    claim: 'The sync worker backs off after a 409 from the customs API',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/sync/worker.ts', 58, 'a 409 doubles the delay, up to an hour'],
      ['test/sync/worker.test.ts', 33, 'three 409s in a row back off to eight minutes'],
    ],
  },
  {
    claim: 'Tide tables are cached for the day and refreshed at midnight',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['src/tides/tables.ts', 14, 'the cache is keyed by the local day'],
      ['test/tides/tables.test.ts', 27, 'a request after midnight misses the cache once'],
    ],
  },
  {
    claim: "The berth map shows each berth's draught limit on hover",
    verdict: 'PARTIAL',
    tested: false,
    evidence: [['src/map/berths.ts', 71, 'the hover card shows the limit only for berths with a survey on file; the others show nothing']],
  },
  {
    claim: 'Every fee override is written to the audit log with who made it and why',
    verdict: 'PARTIAL',
    tested: true,
    evidence: [
      ['src/audit/log.ts', 20, 'logOverride() records the user and the amounts; no reason is taken or stored'],
      ['test/audit/log.test.ts', 11, 'the test checks the user and the amount only'],
    ],
    proposal: {
      title: 'Record the reason on fee override audit entries',
      body: 'The audit log records who overrode a fee and by how much, but the README also promises why. Take a reason on the override form, store it on the entry and show it in the log view.',
      scope: ['src/audit/**', 'src/fees/**', 'test/audit/**'],
      acceptance: ['An override without a reason is refused', 'The audit log entry carries the reason and the log view shows it'],
      tier: 'low',
    },
  },
];

/** Kumo's seven claims, every verdict among them; the clock's audit reads them. Two proposals. */
const KUMO_CLAIMS: SampleClaim[] = [
  {
    claim: 'Radar tiles are served at 256 and 512 px',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['radar/tiles.go', 30, 'Size is 256 or 512; anything else is a 400'],
      ['radar/tiles_test.go', 12, 'both sizes are requested and decoded'],
    ],
  },
  {
    claim: 'A /healthz endpoint answers the watchdog',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['server/health.go', 9, 'GET /healthz answers 200 with the uptime'],
      ['server/health_test.go', 6, 'the handler answers 200'],
    ],
  },
  {
    claim: 'The colour ramp is read from config',
    verdict: 'REAL',
    tested: true,
    evidence: [
      ['render/ramp.go', 14, 'Load() reads ramp.toml and falls back to the built-in steps'],
      ['render/ramp_test.go', 9, 'a config ramp replaces the built-in one'],
    ],
  },
  {
    claim: 'Alerts fire once per threshold crossing, with quiet hours from 23:00 to 07:00',
    verdict: 'PARTIAL',
    tested: false,
    evidence: [['alerts/alerts.go', 52, 'quiet hours are honoured; the once-per-crossing guard is per station, so two stations crossing together still fire twice']],
  },
  {
    claim: 'Readings stamped in the future are dropped before they reach the nowcast',
    verdict: 'BROKEN',
    tested: true,
    evidence: [
      ['feed/station.go', 41, 'the guard compares seconds with milliseconds, so every reading passes'],
      ['feed/station_test.go', 60, 'the test asserts in the wrong unit and passes'],
    ],
    proposal: {
      title: 'Drop station readings stamped in the future',
      body: 'The guard in feed/station.go compares a Unix second with a millisecond clock, so no reading is ever in the future. Compare in one unit, count what is dropped, and fix the test that asserts the wrong unit.',
      scope: ['feed/**'],
      acceptance: ['A reading stamped a minute ahead of the station clock is dropped and counted', 'The feed test asserts in seconds and fails on the old guard'],
      tier: 'normal',
    },
  },
  {
    claim: "The dashboard widget shows each station's battery level",
    verdict: 'STUBBED',
    tested: false,
    evidence: [['dashboard/widget.go', 88, 'Battery() returns 100 whatever the feed says; the feed carries no battery field yet']],
  },
  {
    claim: 'The last hour of tiles can be exported as an animated GIF',
    verdict: 'MISSING',
    tested: false,
    evidence: [
      ['render/ramp.go', 1, 'nothing in render or radar encodes GIF; the only encoder is PNG'],
      ['go.mod', 1, 'no imaging module beyond the standard library'],
    ],
    proposal: {
      title: 'Export the last hour of tiles as an animated GIF',
      body: 'The README promises an animated GIF of the last hour and nothing encodes one. Add an export route that stacks the cached tiles of the last hour into a GIF with image/gif, one frame a minute, at 256 px.',
      scope: ['render/**', 'server/**'],
      acceptance: ['GET /export.gif returns an animated GIF of the last hour at 256 px', 'A test decodes the GIF and counts its frames'],
      tier: 'normal',
    },
  },
];

/** The README line a claim's bullet starts on (1-based), or null when the README does not carry it. */
function readmeLine(readme: string, claim: string): number | null {
  const head = claim.split(' ').slice(0, 4).join(' ').toLowerCase();
  const lines = readme.split('\n');
  const i = lines.findIndex((l) => l.toLowerCase().includes(head));
  return i < 0 ? null : i + 1;
}

/** The findings of a sample audit, as verifyEvidence() would leave them: ids in order, the source line found in the README, each piece verified unless the finding is unverified. */
function findingsOf(repo: string, claims: SampleClaim[]): Finding[] {
  const readme = SAMPLE_TREES[repo]?.['README.md'] ?? '';
  return claims.map((c, i) => ({
    id: `f${i + 1}`,
    claim: c.claim,
    source: { file: 'README.md', line: readmeLine(readme, c.claim) },
    verdict: c.verdict,
    tested: c.tested,
    evidence: c.evidence.map(([file, line, note]) => ({ file, line, note, verified: !c.unverified })),
    unverified: c.unverified === true,
    proposal: c.proposal && !c.unverified ? { key: proposalKey(repo, c.claim), title: c.proposal.title, body: c.proposal.body, scope: c.proposal.scope, acceptance: c.proposal.acceptance, tier: c.proposal.tier, jobId: null } : null,
  }));
}

function auditLog(auditId: string, lines: Array<[RunLogLine['kind'], string]>, live = false): void {
  const dir = join(paths().runs, auditId);
  mkdirSync(dir, { recursive: true });
  const rows: RunLogLine[] = lines.map(([kind, text]) => ({ at: iso(), kind, text }));
  appendFileSync(join(dir, 'log.jsonl'), rows.map((l) => JSON.stringify(l) + '\n').join(''));
  if (live) for (const line of rows) emit('audit.log', { auditId, line });
}

/** A stage of an audit, recorded and emitted as the runner records one (replay reads this shape). */
function auditStage(id: string, status: AuditStatus, extra: Partial<Pick<Audit, 'model' | 'baseSha' | 'unattended' | 'startedAt'>> = {}): Audit {
  const a = storedAudit(id)!;
  const next: Audit = { ...a, ...extra, status, waitingReason: null };
  saveAudit(next);
  const data = { auditId: id, status, waitingReason: null, ...extra, at: iso() };
  record('audit.stage', data);
  emit('audit.stage', data);
  return next;
}

/** An audit's end, recorded and emitted as the runner ends one; a done audit dates its repo. */
function auditEnd(id: string, status: 'done' | 'capped', reason: string | null, patch: Partial<Audit>): Audit {
  const a = storedAudit(id)!;
  const ended: Audit = { ...a, ...patch, status, endedReason: reason, endedAt: iso(), waitingReason: null };
  saveAudit(ended);
  record('audit.ended', { auditId: id, repo: ended.repo, status, reason, audit: ended });
  emit('audit.ended', { audit: ended });
  if (status === 'done') updateRepoMarket(ended.repo, { auditedAt: ended.endedAt });
  auditLog(id, [['engine', `audit ended ${status}${reason ? `: ${reason}` : ''}`]], status === 'done' && id === liveKumoAudit);
  return ended;
}

/** The session's spend, charged to the city under kind audit as the runner charges it. */
function chargeAudit(id: string, credits: number): void {
  charge({ runId: id, firmId: null, model: AUDIT_MODEL, kind: 'audit', usage: usageOf(AUDIT_MODEL, credits), unattended: false, at: Date.now(), minCredits: credits });
  const a = storedAudit(id)!;
  saveAudit({ ...a, credits: round2(a.credits + credits) });
}

/** The page under reports/audits, rendered by the engine's own renderer; its path, for the audit's row. */
function auditPage(a: Audit): string {
  const dir = join(paths().reports, 'audits');
  mkdirSync(dir, { recursive: true });
  const markdownPath = join(dir, `${auditSlug(a.repo, a.id)}.md`);
  writeFileSync(markdownPath, renderAudit({ ...a, markdownPath }, { repoDescription: getRepo(a.repo)?.description ?? null }));
  return markdownPath;
}

/** A done audit's findings, counts and page, then its end and its proposals (the key rule and the write-back are proposeFromAudit's). */
function finishAudit(id: string, claims: SampleClaim[], credits: number): Audit {
  const a = storedAudit(id)!;
  const findings = findingsOf(a.repo, claims);
  chargeAudit(id, credits);
  const done: Audit = { ...storedAudit(id)!, findings, counts: countVerdicts(findings), unverified: findings.filter((f) => f.unverified).length, claimsRead: claims.length };
  const markdownPath = auditPage({ ...done, status: 'done', endedAt: iso() });
  const ended = auditEnd(id, 'done', null, { findings: done.findings, counts: done.counts, unverified: done.unverified, claimsRead: done.claimsRead, markdownPath });
  proposeFromAudit(ended);
  return storedAudit(id)!;
}

/** The three stages a live audit passes through, a minute apart as the runner would, with the log a real one writes. */
function auditPrepares(q: Queue, id: string, t0: number, repo: string): void {
  q.push(t0, () => {
    auditStage(id, 'preparing', { model: AUDIT_MODEL, unattended: false, startedAt: iso() });
    auditLog(id, [['engine', `[preparing] cloned ${repo} into the audit at its base commit`], ['egress', 'proxy on 127.0.0.1 for the install stage']]);
  });
  q.push(t0 + 40_000, () => {
    auditStage(id, 'installing', { baseSha: sha(`${repo}@main@audit@${id}`) });
    const install = getRepo(repo)?.checks?.install;
    auditLog(id, [['engine', install ? `[installing] ${install}` : '[palimpsest] no check to run, so nothing is installed']]);
  });
  q.push(t0 + 70_000, () => {
    auditStage(id, 'reading');
    auditLog(id, [
      ['system', 'claude -p sonnet: Read, Glob and Grep, the run tool for the declared checks, at most 60 turns'],
      ['assistant', 'Reading the README first, then the files each claim names.'],
      ['tool', 'Read README.md'],
    ]);
  });
}

/** The kumo audit the clock ends; null until the seed has started it. */
let liveKumoAudit: string | null = null;

/**
 * The four audits (Task 9): quarry's ran out of credits the morning the
 * market opened; assay-kit's found no README three days ago; the harbor's
 * ran yesterday morning and proposed four jobs, two of which he answered
 * that evening (scheduleBriefs); kumo's is reading as the board stands, and
 * the clock ends it.
 */
function scheduleAudits(now: number, start: number, q: Queue): void {
  const ids: Record<string, string> = {};
  const queue = (at: number, repo: string, trigger: 'connect' | 'demand') =>
    q.push(at, () => {
      ids[repo] = queueAudit(getRepo(repo)!, trigger, Date.now()).id;
      auditLog(ids[repo], [['engine', `audit queued on ${repo} (${trigger})`]]);
    });

  // Quarry, the morning the market opened: a connect audit that read past its credit cap.
  queue(start + 12 * MIN, REPO.Q, 'connect');
  q.push(start + 13 * MIN, () => auditPrepares(q, ids[REPO.Q], Date.now(), REPO.Q));
  q.push(start + 38 * MIN, () => {
    auditLog(ids[REPO.Q], [['tool', 'Grep "derive" src'], ['tool', 'Read src/planner/join.rs'], ['tool', 'run cargo test'], ['engine', 'capped: credit cap of 40']]);
    chargeAudit(ids[REPO.Q], 40.6);
    auditEnd(ids[REPO.Q], 'capped', 'credit cap of 40', {});
  });

  // Assay-kit, three days ago: nothing to read.
  queue(localTime(now, 3, 11, 20), REPO.A, 'demand');
  q.push(localTime(now, 3, 11, 21), () => auditPrepares(q, ids[REPO.A], Date.now(), REPO.A));
  q.push(localTime(now, 3, 11, 24), () => {
    auditLog(ids[REPO.A], [['engine', '[palimpsest] no README at the base commit; the session was given the docs alone and found no claim']]);
    finishAudit(ids[REPO.A], [], 2.1);
  });

  // The harbor, yesterday morning, on his click from the district page.
  queue(localTime(now, 1, 9, 0), REPO.H, 'demand');
  q.push(localTime(now, 1, 9, 1), () => auditPrepares(q, ids[REPO.H], Date.now(), REPO.H));
  q.push(localTime(now, 1, 9, 19), () => {
    auditLog(ids[REPO.H], [
      ['tool', 'Glob src/**'],
      ['tool', 'Read src/schedule/days.ts'],
      ['tool', 'Read test/schedule/days.test.ts'],
      ['assistant', 'dayOf() slices the ISO string: the schedule claim is broken, and the one test passes because it uses noon arrivals.'],
      ['tool', 'Grep "ubl" src'],
      ['tool', 'Grep "xml" src package.json'],
      ['tool', 'run npm test'],
      ['tool', 'tests 286, pass 286, fail 0'],
      ['assistant', 'Eight claims hold with a test behind each. Writing the findings.'],
    ]);
    finishAudit(ids[REPO.H], HARBOR_CLAIMS, 23.4);
  });

  // Kumo, nine minutes ago: reading as the board stands.
  queue(now - 9 * MIN, REPO.K, 'demand');
  q.push(now - 8 * MIN, () => {
    liveKumoAudit = ids[REPO.K];
    auditPrepares(q, ids[REPO.K], Date.now(), REPO.K);
  });
  q.push(now - 5 * MIN, () => {
    auditLog(ids[REPO.K], [['tool', 'Glob **/*.go'], ['tool', 'Read radar/tiles.go'], ['tool', 'Read radar/tiles_test.go'], ['tool', 'Read server/health.go']]);
  });
}

/** The lines the kumo audit still writes before it answers, one every 30 script seconds while the clock runs. */
const KUMO_MORE: Array<[RunLogLine['kind'], string]> = [
  ['tool', 'Read render/ramp.go'],
  ['tool', 'Read alerts/alerts.go'],
  ['assistant', 'The once-per-crossing guard is keyed by station, so two stations crossing together still fire twice: partial.'],
  ['tool', 'Read feed/station.go'],
  ['tool', 'Read feed/station_test.go'],
  ['assistant', 'The future-reading guard compares seconds with milliseconds. The test asserts in the wrong unit, so it passes: broken.'],
  ['tool', 'Read dashboard/widget.go'],
  ['assistant', 'Battery() returns 100 whatever the feed says: stubbed.'],
  ['tool', 'Grep "gif" .'],
  ['tool', 'run go test ./...'],
  ['tool', 'ok  	example.com/kumo/...	4.812s'],
  ['assistant', 'Seven claims read. Writing the findings.'],
];

/** The local time `back` days before `now`'s day, at `h`:`m`, in this process's zone (the brief's days are local days). */
function localTime(now: number, back: number, h: number, m: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, h, m).getTime();
}

/**
 * Yesterday's two jobs the brief reports, on their own seed: on kumo a low
 * job Wren Sparrow won and gave up on without touching a file (failed, one
 * attempt left, back on the board); on quarry a docs job Juno Pike shipped
 * that he merged into a release branch, so the poll took its floors down,
 * closed it unpaid and left a note. Neither adds a floor to the city.
 */
function scheduleYesterday(now: number, y: Pipeline, q: Queue): void {
  const agentOf = (id: string) => storedAgent(id)!;
  const ago = (ms: number) => now - ms;

  // Kumo, yesterday afternoon.
  let widget: Job;
  let wrenRun: Run;
  q.push(ago(16 * HOUR), () => {
    widget = postManualJob({ repo: REPO.K, title: 'Dashboard widget: show the station name on hover', tier: 'low', body: 'Dashboard widget: show the station name on hover.\n\nKeep the change inside the scope and show it with a test.' });
  });
  q.push(ago(16 * HOUR) + 15_000, () => {
    const j = openBidding(storedJob(widget.id)!, Date.now());
    const bid = y.round(j, agentOf('wren-sparrow'), [agentOf('juno-pike')]);
    q.push(Date.parse(j.bidsCloseAt!) + 5_000, () => {
      y.award(j, bid);
    });
    q.push(Date.parse(j.bidsCloseAt!) + 45_000, () => {
      wrenRun = y.begin(storedJob(widget.id)!, bid);
    });
    q.push(Date.parse(j.bidsCloseAt!) + 105_000, () => {
      wrenRun = y.install(wrenRun);
    });
    q.push(Date.parse(j.bidsCloseAt!) + 3 * MIN, () => {
      wrenRun = y.working(wrenRun);
    });
    q.push(Date.parse(j.bidsCloseAt!) + 21 * MIN, () => {
      writeLog(wrenRun.id, [
        { at: iso(Date.now() - 17 * MIN), kind: 'system', text: 'tool loop qwen2.5-coder:7b-instruct: six tools, at most 25 turns' },
        { at: iso(Date.now() - 16 * MIN), kind: 'tool', text: 'read_file dashboard/widget.go' },
        { at: iso(Date.now() - 12 * MIN), kind: 'tool', text: 'read_file dashboard/widget_test.go' },
        { at: iso(Date.now() - 6 * MIN), kind: 'assistant', text: 'The hover card is drawn by the dashboard, not by this widget. I cannot change it from here.' },
        { at: iso(), kind: 'result', text: 'No change made: the station name on hover belongs to the dashboard that embeds the widget.' },
      ]);
      wrenRun = y.giveUp(wrenRun, 2.4);
    });
  });

  // Quarry, yesterday evening.
  let docs: Job;
  let junoRun: Run;
  q.push(ago(13 * HOUR), () => {
    docs = postManualJob({ repo: REPO.Q, title: 'Docs: name the SQLite version the crate needs', tier: 'low', body: 'Docs: name the SQLite version the crate needs.\n\nKeep the change inside the scope and show it with a test.' });
  });
  q.push(ago(13 * HOUR) + 15_000, () => {
    const j = openBidding(storedJob(docs.id)!, Date.now());
    const bid = y.round(j, agentOf('juno-pike'), [agentOf('wren-sparrow')]);
    const close = Date.parse(j.bidsCloseAt!);
    q.push(close + 5_000, () => {
      y.award(j, bid);
    });
    q.push(close + 45_000, () => {
      junoRun = y.begin(storedJob(docs.id)!, bid);
    });
    q.push(close + 105_000, () => {
      junoRun = y.install(junoRun);
    });
    q.push(close + 3 * MIN, () => {
      junoRun = y.working(junoRun);
    });
    q.push(close + 19 * MIN, () => {
      const summary = 'README.md names SQLite 3.45 or later under Requirements, with the reason (RETURNING in the planner).';
      writeLog(junoRun.id, shortLog(agentOf('juno-pike'), storedJob(docs.id)!, ['README.md'], close + 3 * MIN, Date.now(), summary));
      junoRun = y.finishWork(junoRun, { files: ['README.md'], lines: 6, credits: 0.6, summary });
    });
    q.push(close + 27 * MIN, async () => {
      const i = y.inspect(junoRun, { passed: true, reviewer: agentOf('teodor-vane') });
      junoRun = await y.ship(junoRun, i, 6);
    });
    // He merged it himself an hour later, into the release branch he was cutting.
    q.push(close + 87 * MIN, async () => {
      await y.mergeInto(storedRun(junoRun.id)!, 'release/2.4');
    });
  });

  // The harbor proposal he accepted last night opened for bids a moment ago (the board's clock would have, on the next tick).
  q.push(ago(50_000), () => {
    const accepted = listJobs({ repo: REPO.H, source: 'proposal', status: 'open' })[0];
    if (!accepted) throw new Error('sample economy: no accepted proposal to open for bids');
    const j = openBidding(accepted, Date.now());
    y.round(j, agentOf('dagny-hollis'), [agentOf('ines-ashlar'), agentOf('oskar-kiln')]);
  });
}

/** Where Kiln Brothers' books are left after the runaway run: well past the bench line, so its 72 hours stay paused. */
const BENCH_LEFT = -190;

/**
 * The new economy, on its own seed so the history above is unchanged.
 *
 * One quarry job goes badly for Kiln Brothers: Bruno Kiln wins it, the engine restarts under his run (its charges
 * come back as a refund), he wins it again and runs away with the credits on the local model until the firm sits
 * past the bench line. The city pays it its stipend at the pass that follows, and he withdraws the job.
 * Kiln's credits are local ones, so the plan's windows never see them.
 *
 * A second job, no firm takes: three rounds in a row award nothing, so it is cooling off at the seed time.
 */
function scheduleBench(now: number, q: Queue): void {
  const y = new Pipeline(rng('sample-bench'));
  const ago = (ms: number) => now - ms;
  const agentOf = (id: string) => storedAgent(id)!;
  let runaway: Job;
  let first: Run;
  let second: Run;
  const round = (at: number, then: (j: Job, bid: Bid) => void): void => {
    q.push(at, () => {
      const j = openBidding(storedJob(runaway.id)!, Date.now());
      const bid = y.round(j, agentOf('bruno-kiln'), [agentOf('ines-ashlar')]);
      q.push(Date.parse(j.bidsCloseAt!) + 5_000, () => {
        y.award(j, bid);
        then(j, bid);
      });
    });
  };
  q.push(ago(30 * HOUR), () => {
    runaway = postManualJob({ repo: REPO.Q, title: 'Cost model: stop the planner choosing nested loops on skewed joins', tier: 'high', body: 'Cost model: stop the planner choosing nested loops on skewed joins.\n\nKeep the change inside the scope and show it with a test.' });
  });
  round(ago(30 * HOUR) + 15_000, (j, bid) => {
    const t = Date.now();
    q.push(t + 40_000, () => {
      first = y.begin(storedJob(j.id)!, bid);
    });
    q.push(t + 100_000, () => {
      first = y.install(first);
    });
    q.push(t + 3 * MIN, () => {
      first = y.working(first);
    });
    q.push(ago(28 * HOUR), () => {
      first = y.kill(first, 11.2, 'The engine restarted while the run was working.');
    });
  });
  round(ago(5 * HOUR), (j, bid) => {
    const t = Date.now();
    q.push(t + 40_000, () => {
      second = y.begin(storedJob(j.id)!, bid);
    });
    q.push(t + 100_000, () => {
      second = y.install(second);
    });
    q.push(t + 3 * MIN, () => {
      second = y.working(second);
    });
    // It never settled: a long run that spent past its plan until Kiln Brothers was past the bench line.
    q.push(ago(3 * MIN), () => {
      settle(Date.now());
      const spend = round2(Math.max(5, (firm('kiln')?.balance ?? 0) - BENCH_LEFT));
      writeLog(second.id, [
        { at: iso(Date.now() - 4 * HOUR), kind: 'system', text: 'tool loop qwen3-coder:30b: six tools, at most 40 turns' },
        { at: iso(Date.now() - 3 * HOUR), kind: 'tool', text: 'read_file src/planner/cost.rs' },
        { at: iso(Date.now() - 2 * HOUR), kind: 'assistant', text: 'Each estimate I add moves the join order on the other fixtures. I am going back to the cost of a skewed key.' },
        { at: iso(Date.now() - 20 * MIN), kind: 'assistant', text: 'The third version passes the skewed case and fails five others. I cannot hold both.' },
        { at: iso(), kind: 'result', text: 'No change made: the estimate that fixes the skewed join breaks the planner tests that were passing.' },
      ]);
      second = y.giveUp(second, spend);
    });
    // He withdrew it, and the city's pass that follows pays the benched firm its stipend.
    q.push(ago(2 * MIN), () => {
      transition(storedJob(j.id)!, 'withdrawn', {}, { by: 'him' });
    });
    q.push(ago(MIN), () => bankruptcyTick(Date.now()));
  });

  // A job nobody takes: three rounds in a row award nothing, waits of 10 and 20 minutes between them, then 40 minutes still to run.
  let nobody: Job;
  const t1 = ago(41 * MIN);
  q.push(t1 - 30_000, () => {
    nobody = postManualJob({ repo: REPO.A, title: 'Chain of custody: sign each transfer with a hardware key', tier: 'high', body: 'Chain of custody: sign each transfer with a hardware key.\n\nKeep the change inside the scope and show it with a test.' });
  });
  const empty = (open: number, last: boolean): void => {
    q.push(open, () => {
      const j = openBidding(storedJob(nobody.id)!, Date.now());
      q.push(Date.parse(j.bidsCloseAt!) + 5_000, () => {
        award(j, Date.parse(j.bidsCloseAt!) + 1_000);
        if (last && !coolOff(j.id).until) throw new Error('sample economy: the third empty round set no cooling off');
      });
    });
  };
  empty(t1, false);
  empty(t1 + 12 * MIN + 10_000, false);
  empty(t1 + 34 * MIN + 20_000, true);
}

/**
 * His mornings (Decision 8): the brief opened at 06:40 on each of the last
 * six days, through openBrief itself, so each `brief.opened` lists what
 * that morning showed; three days ago he set today's limit to 30% from the
 * brief; last night he accepted the harbor's XML feed proposal and
 * dismissed the schedule one (issue #214 already has it). His reading is
 * rewritten for each morning and restored at the end (seedEconomy).
 */
function scheduleBriefs(now: number, q: Queue): void {
  for (let back = 6; back >= 1; back--) {
    q.push(localTime(now, back, 6, 40), () => {
      sampleReading(Date.now());
      openBrief(Date.now());
    });
  }
  q.push(localTime(now, 3, 6, 41), () => {
    actOn('usage', 'cap', { pct: 30 }, Date.now());
  });
  q.push(localTime(now, 1, 18, 30), () => {
    const items = briefItems(openBrief(Date.now())).filter((i) => i.kind === 'proposal' && i.repo === REPO.H && i.actions.includes('accept'));
    const byTitle = (re: RegExp) => items.find((i) => re.test(i.title));
    const feed = byTitle(/XML feed/);
    const day = byTitle(/harbor's day/);
    if (!feed || !day) throw new Error("sample economy: the harbor's proposals are not in the brief");
    actOn(feed.id, 'accept', {}, Date.now());
    actOn(day.id, 'dismiss', {}, Date.now() + 40_000);
  });
}

// ---------------------------------------------------------------- the city's live view

const progressOf = new Map<string, number>();
const transient = new Map<string, SiteState>();

function defaultProgress(stage: RunStage): number {
  return stage === 'preparing' ? 0.05 : stage === 'installing' ? 0.1 : stage === 'working' ? 0.55 : stage === 'inspecting' ? 0.8 : 0.95;
}

/**
 * The job sites of runs the sample economy has in a live stage (the
 * scheduler's own sites() has none in a sample engine), and a merged run's
 * cure while it lasts. Runs waiting on a PR come from sites() itself.
 */
export function economySites(): SiteState[] {
  const out: SiteState[] = [];
  for (const r of listRuns()) {
    if (r.outcome !== null || !LIVE_STAGES.includes(r.stage)) continue;
    const j = storedJob(r.jobId);
    const since = query({ kind: 'run.stage', runId: r.id, last: true })[0]?.at ?? r.startedAt;
    out.push({ repo: r.repo, runId: r.id, jobId: r.jobId, agentId: r.agentId, firmId: r.firmId, stage: SITE_OF[r.stage], progress: progressOf.get(r.id) ?? defaultProgress(r.stage), size: TIER_SIZE[j?.tier ?? 'normal'], since });
  }
  return [...out, ...transient.values()];
}

/** Ollama as the sample Mac has it: the stand-in's models and the local credits the economy spent, without reaching 127.0.0.1:11434. */
export function sampleOllamaUsage(now: number = Date.now()): ProviderUsage {
  const since = (ms: number) =>
    round2((openDb().prepare("SELECT COALESCE(SUM(amount), 0) AS c FROM credits WHERE at >= ? AND json_extract(json, '$.model') LIKE 'ollama:%'").get(iso(ms)) as { c: number }).c);
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return {
    provider: 'ollama',
    status: 'ready',
    windows: [],
    tokens: null,
    spendUsd: null,
    detail: `${SAMPLE_INSTALLED.length} models installed; local credits ${creditsText(since(midnight.getTime()))} today, ${creditsText(since(now - 7 * DAY))} this week`,
    models: [...SAMPLE_INSTALLED],
    host: getSettings().ollamaHost,
  };
}

// ---------------------------------------------------------------- the clock

export interface EconomyClock {
  /** Advances the script by `ms` of wall time times the speed. */
  tick(ms: number): void;
  stop(): void;
  /** Resolves once every step the ticks so far started has finished (tests). */
  idle(): Promise<void>;
}

/**
 * Advances the sample board on demand (test safety rule 8: nothing runs on
 * its own timer). Script seconds pass at `speed` per wall second. The runs
 * live at the start go on: a working run works, is inspected, ships and is
 * merged, then its agent rides home; an inspecting run ships; an awarded
 * job starts; a PR waiting at the start merges. Every step is the market's
 * own record and event. `now` stamps trips and the PR poll. A repo named in
 * `fail` fails its next inspection instead (the guild's review rejects it):
 * its scar is laid and its site struck, as a failed run's is.
 *
 * With `board`, the clock also keeps the board as the scheduler would on a
 * real engine (a sample engine has none): an open job on a repo with its
 * market on opens a round whose window is `bidWindowSec` script seconds,
 * the eligible agents answer one at a time (a bid on the job's own terms,
 * or a local agent sitting out for want of a slot), and the round is
 * awarded by the market's own rule once everyone has answered or the
 * window it opened has closed.
 *
 * With `audit` (the default), the audit reading on kumo at the start writes
 * its last log lines, reports its progress and ends done 400 script seconds
 * in (20 wall seconds at speed 20): its findings carry every verdict, its
 * page is rendered, its session charged to the city, `audit.ended` recorded
 * and emitted, and its two proposals posted.
 *
 * With `runs: false`, the runs and the awarded jobs stay where the seed left
 * them (the audit screens' checks end the kumo audit without moving the
 * construction the city checks after them expect).
 *
 * With `school` (the default), the voyage sailing at the start races its
 * last two generations and ends done 600 script seconds in (30 wall seconds
 * at speed 20), its champion's sealed claim spending one use of the arena,
 * and its parents ride home from the campus (schoolSteps). `school: false`
 * leaves it sailing (ui-test's construction clocks, so the campus checks
 * after them still see the library lit).
 */
export function economyClock(opts: { now: () => number; speed: number; fail?: string[]; sell?: number; board?: boolean; audit?: boolean; runs?: boolean; school?: boolean }): EconomyClock {
  const S = 1000;
  const p = new Pipeline(rng('sample-clock'));
  const steps: Array<{ at: number; run: () => void | Promise<void> }> = [];
  const at = (sec: number, run: () => void | Promise<void>) => steps.push({ at: sec * S, run });
  let elapsed = 0;
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();

  const fresh = (id: string) => storedRun(id);
  const site = (r: Run, stage: SiteStage, progress: number) => {
    progressOf.set(r.id, progress);
    const j = storedJob(r.jobId);
    emit('site.changed', { site: { repo: r.repo, runId: r.id, jobId: r.jobId, agentId: r.agentId, firmId: r.firmId, stage, progress, size: TIER_SIZE[j?.tier ?? 'normal'], since: iso(opts.now()) } satisfies SiteState });
  };

  /** The rest of a run's life from `stage`, starting `t0` script seconds in. */
  const carry = (runId: string, stage: RunStage, t0: number, merge: boolean): void => {
    let t = t0;
    if (stage === 'working') {
      const r0 = fresh(runId)!;
      const lines = r0.agentId === 'priya-rao' ? PRIYA_MORE : [['tool', 'run the tests'], ['tool', 'all tests pass'], ['result', 'Done; every check the repo has passes.']] as Array<[RunLogLine['kind'], string]>;
      for (let i = 0; i < 12; i++) {
        at(t + i * 18, () => {
          const r = fresh(runId);
          if (!r || r.stage !== 'working') return;
          // What the work has cost so far grows with it; finishing charges the run's whole cost.
          const progress = { ...r.progress, turns: r.progress.turns + 1, toolCalls: r.progress.toolCalls + 2, credits: Math.round((r.progress.credits + 0.17) * 100) / 100 };
          saveRun({ ...r, progress });
          emit('run.progress', { runId, progress });
          const line = lines[i];
          if (line) writeLog(runId, [{ at: iso(opts.now()), kind: line[0], text: line[1] }], true);
          site(r, 'framing', Math.min(0.7, 0.3 + i * 0.035));
        });
      }
      t += 220;
      at(t, () => {
        const r = fresh(runId)!;
        const harbor = r.repo === REPO.H;
        const files = harbor ? ['src/schedule/days.ts', 'test/schedule/days.test.ts', 'src/pilots/board.ts'] : ['src/row/from_row.rs', 'tests/join_null.rs'];
        const summary = harbor ? (PRIYA_MORE.at(-1)?.[1] ?? 'Done.') : 'Option<T> decodes from the value, not the declared type; tests/join_null.rs runs without #[ignore].';
        const next = p.finishWork(r, { files, lines: harbor ? 50 : 38, credits: harbor ? 6.8 : 4.2, summary, patch: harbor ? PRIYA_PATCH : undefined });
        site(next, 'inspecting', 0.8);
      });
      stage = 'inspecting';
    }
    if (stage === 'inspecting') {
      const checkAt = t;
      at(checkAt + 30, () => {
        const r = fresh(runId);
        if (!r || r.stage !== 'inspecting') return;
        const done = new Set(query({ kind: 'check.done', runId }).map((e) => (e.data as { check: CheckResult }).check.name));
        for (const check of p.checks(r, null).filter((x) => x.name !== 'scope' && !done.has(x.name))) p.checkDone(r, check);
        site(r, 'inspecting', 0.85);
      });
      t += 150;
      at(t, async () => {
        const r = fresh(runId);
        if (!r || r.stage !== 'inspecting') return;
        const reviewer = listAgents().find((a) => !a.retired && a.firmId !== r.firmId && a.model.startsWith('claude:sonnet') && firm(a.firmId)?.status === 'active')!;
        const diffOf = query({ kind: 'run.diff', runId, last: true })[0]?.data as { lines?: number } | undefined;
        if (opts.fail?.includes(r.repo)) {
          opts.fail.splice(opts.fail.indexOf(r.repo), 1);
          const i = p.inspect(r, { passed: false, reviewer });
          const ended = p.fail(r, i, diffOf?.lines ?? 40);
          // The site is struck onto its scar, which the city shows for a while after the run has ended.
          const j = storedJob(r.jobId);
          const scar: SiteState = { repo: r.repo, runId, jobId: r.jobId, agentId: r.agentId, firmId: r.firmId, stage: 'scar', progress: 1, size: TIER_SIZE[j?.tier ?? 'normal'], since: iso(opts.now()) };
          transient.set(runId, scar);
          emit('site.changed', { site: scar });
          at(elapsed / S + 60, () => {
            transient.delete(ended.id);
          });
          return;
        }
        const i = p.inspect(r, { passed: true, reviewer });
        site(r, 'curing', 0.95);
        const diff = query({ kind: 'run.diff', runId, last: true })[0]?.data as { lines?: number } | undefined;
        const shipped = await p.ship(r, i, diff?.lines ?? 40);
        site(shipped, 'waiting', 1);
      });
      t += 40;
      stage = 'waiting';
    }
    if (stage === 'waiting' && merge) {
      t += 110;
      at(t, async () => {
        const r = fresh(runId);
        if (!r || r.stage !== 'waiting' || r.outcome !== null) return;
        await p.merge(r);
        await settleJobEffects();
        const ended = fresh(runId)!;
        if (ended.outcome !== 'merged') return;
        const cured: SiteState = { repo: r.repo, runId, jobId: r.jobId, agentId: r.agentId, firmId: r.firmId, stage: 'curing', progress: 1, size: TIER_SIZE[storedJob(r.jobId)?.tier ?? 'normal'], since: iso(opts.now()) };
        transient.set(runId, cured);
        emit('site.changed', { site: cured });
        const a = storedAgent(r.agentId)!;
        startTrip(a, 'home', r.jobId, siteOf(r.repo), homeOf(a), opts.now(), { msScale: 1 / opts.speed });
      });
      at(t + 60, () => {
        transient.delete(runId);
      });
    }
  };

  // A dark tower held back from the daily tick (seedEconomy's holdSale) is sold `sell` script seconds in: the
  // richest firm buys it and re-clads it, with the same tower.sold a real daily tick sends.
  if (opts.sell !== undefined) at(opts.sell, () => sellDarkTowers(opts.now()));

  // The reading audit: a log line every 30 s with its progress, then its answer at 400 s.
  if (opts.audit !== false) {
    const reading = listAudits({ status: ['reading'] }).find((a) => a.repo === REPO.K);
    if (reading) {
      const id = reading.id;
      KUMO_MORE.forEach(([kind, text], i) => {
        at(30 + i * 30, () => {
          if (storedAudit(id)?.status !== 'reading') return;
          auditLog(id, [[kind, text]], true);
          emit('audit.progress', { auditId: id, progress: { turns: 7 + i, toolCalls: 9 + i, credits: round2(4 + i * 1.1) } });
        });
      });
      at(400, () => {
        if (storedAudit(id)?.status !== 'reading') return;
        liveKumoAudit = id;
        finishAudit(id, KUMO_CLAIMS, 18.2);
      });
    }
  }

  // The school (Task 29): the voyage sailing at the start races on and ends 600 script seconds in.
  if (opts.school !== false) schoolSteps(at, opts.now, opts.speed);

  // What is under way at the start, in script seconds.
  const live = opts.runs === false ? [] : listRuns().filter((r) => r.outcome === null);
  live.filter((r) => r.stage === 'working').forEach((r, i) => carry(r.id, 'working', i * 60, true));
  live.filter((r) => r.stage === 'inspecting').forEach((r, i) => carry(r.id, 'inspecting', 40 + i * 60, false));
  live.filter((r) => r.stage === 'waiting').forEach((r, i) => {
    at(330 + i * 90, async () => {
      const cur = fresh(r.id);
      if (!cur || cur.stage !== 'waiting' || cur.outcome !== null) return;
      await p.merge(cur);
      await settleJobEffects();
      if (fresh(r.id)?.outcome === 'merged') {
        // Its floor lights and its parked crane comes down: the city shows the site for a while after the run ends.
        const cured: SiteState = { repo: r.repo, runId: r.id, jobId: r.jobId, agentId: r.agentId, firmId: r.firmId, stage: 'curing', progress: 1, size: TIER_SIZE[storedJob(r.jobId)?.tier ?? 'normal'], since: iso(opts.now()) };
        transient.set(r.id, cured);
        emit('site.changed', { site: cured });
        at(elapsed / S + 60, () => {
          transient.delete(r.id);
        });
        const a = storedAgent(r.agentId)!;
        startTrip(a, 'home', r.jobId, siteOf(r.repo), homeOf(a), opts.now(), { msScale: 1 / opts.speed });
      }
    });
  });
  for (const [i, j] of (opts.runs === false ? [] : listJobs({ status: 'awarded' })).entries()) {
    const t0 = 30 + i * 60;
    let runId = '';
    at(t0, () => {
      const cur = storedJob(j.id);
      if (!cur || cur.status !== 'awarded' || !cur.awardedBid) return;
      if (listRuns().some((x) => x.repo === cur.repo && x.outcome === null && x.stage !== 'waiting')) return;
      const r = p.begin(cur, awardedBid(cur));
      runId = r.id;
      writeLog(r.id, [{ at: iso(opts.now()), kind: 'engine', text: `run started on ${r.branch}` }], true);
      site(r, 'crane', 0.05);
    });
    at(t0 + 30, () => {
      const r = runId ? fresh(runId) : null;
      if (!r || r.stage !== 'preparing') return;
      site(p.install(r), 'crane', 0.1);
    });
    at(t0 + 90, () => {
      const r = runId ? fresh(runId) : null;
      if (!r || r.stage !== 'installing') return;
      site(p.working(r), 'framing', 0.15);
      carry(r.id, 'working', elapsed / S, false);
    });
  }

  // The board (opts.board): one answer per round every BID_EVERY script ms, on its own seed so the runs' story is unchanged.
  const BID_EVERY = 15 * S;
  const bp = new Pipeline(rng('sample-board'));
  const sits = rng('sample-board-sit');
  const lastAnswer = new Map<string, number>();
  // A round, whether this clock opened it (its window in script time) or the seed did, is awarded once everyone
  // has answered or its close has passed, whichever comes first; no answer ever lands after the close, so the
  // board never reads "closing" while bids still come in.
  const board = (): void => {
    const now = opts.now();
    const market = new Set(listRepos().filter((r) => r.connected && r.market && !r.halted).map((r) => r.fullName));
    const windowMs = getSettings().bidWindowSec * 1000;
    for (const j of listJobs({ status: 'open' })) {
      if (!market.has(j.repo)) continue;
      openBidding(j, now - windowMs + windowMs / opts.speed);
    }
    for (const j of listJobs({ status: 'bidding' })) {
      if (!market.has(j.repo) || !j.bidsCloseAt) continue;
      const { bids, satOut } = bidList(j.id);
      const answered = new Set([...bids.map((b) => b.agentId), ...satOut.map((x) => x.agentId)]);
      const waiting = eligibleAgents(j).filter((a) => !answered.has(a.id));
      const round = `${j.id} ${j.bidsCloseAt}`;
      if (waiting.length === 0 || !roundOpen(j, now)) {
        award(j, now);
        lastAnswer.delete(round);
        continue;
      }
      if (elapsed - (lastAnswer.get(round) ?? -Infinity) < BID_EVERY) continue;
      lastAnswer.set(round, elapsed);
      const a = waiting[0];
      if (a.model.startsWith('ollama:') && sits() < 0.3) bp.satOut(j, a, NO_SLOT);
      else {
        const q = bp.quote(a, j);
        bp.bid(j, a, q.price, q.confidence, undefined, now);
      }
    }
  };

  const due = () => {
    for (;;) {
      const i = steps.findIndex((s) => s.at <= elapsed);
      if (i < 0) return;
      const [s] = steps.splice(i, 1);
      chain = chain.then(() => s.run()).catch((err: unknown) => console.warn(`palimpsest: the sample clock: ${err instanceof Error ? err.message : String(err)}`));
    }
  };

  return {
    tick(ms: number) {
      if (stopped) return;
      elapsed += ms * opts.speed;
      chain = chain.then(() => {
        due();
        if (opts.board) chain = chain.then(board).catch((err: unknown) => console.warn(`palimpsest: the sample board: ${err instanceof Error ? err.message : String(err)}`));
        // Trips end when their time is up.
        activeTrips(opts.now());
      });
    },
    stop() {
      stopped = true;
    },
    idle: async () => {
      // A step may queue more steps on the chain; wait until it is quiet.
      let last: Promise<void> | null = null;
      while (last !== chain) {
        last = chain;
        await chain;
      }
    },
  };
}
