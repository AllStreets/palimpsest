import type { EconomyRules } from './economy.js';
export type Era = 'stone' | 'brick' | 'glass' | 'titanium' | 'scifi';
/** `collegiate` is the school's own root (Phase 4), for its graduates' towers. */
export type RootStyle = 'beauxarts' | 'roman' | 'gothic' | 'pagoda' | 'chicago' | 'collegiate';
export type FloorSize = 'small' | 'medium' | 'large';

export interface Repo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  language: string | null;
  description: string | null;
  connected: boolean;
  pushMode: boolean;
  root: RootStyle;
  slot: number;
  status: 'idle' | 'analyzing' | 'ready' | 'error';
  error: string | null;
  connectedAt: string | null;
  analyzedAt: string | null;
  /** The market switch for this repo. */
  market: boolean;
  /** The base issue label; tiers are `<label>`, `<label>:low` and `<label>:high`. */
  label: string;
  checks: RepoChecks | null;
  halted: { at: string; reason: string } | null;
  /** Failed inspections in a row; three halts the repo. */
  strikes: number;
  /** The datum: set at the first successful analysis and never moved (ruling 17). */
  joinedAt: string | null;
  /** When the README audit last ended on this repo (Phase 3); null until one has. */
  auditedAt: string | null;
  /**
   * Push mode found the default branch protected (it takes changes only
   * through a pull request): the next push-mode ship opens the PR and merges
   * it instead of pushing first. Cleared when a direct push goes through again.
   */
  protectedBranch?: { branch: string; at: string; detail: string } | null;
  /**
   * What the city learned on this repo the hard way (Dec 1): short plain
   * lessons, oldest first, read into every plan and work prompt for it. A
   * failed production deploy after a city merge adds one by itself.
   */
  lessons?: RepoLesson[];
  /**
   * Dependency jobs (Dec 2): the city reads this repo's open Dependabot PRs
   * and posts a job per package (engine/dependencies.ts). Off unless he turns
   * it on; absent reads as off.
   */
  dependencyJobs?: boolean;
}

/** One lesson a repo taught the city, and what taught it. */
export interface RepoLesson {
  text: string;
  at: string;
  /** The merge that taught it, when one did; absent on a lesson seeded by hand. */
  from?: { runId: string; jobId: string; sha: string } | null;
}

export interface RepoChecks {
  test: string | null;
  typecheck: string | null;
  lint: string | null;
  build: string | null;
  screenshot: string | null;
  preview: { kind: 'vite' | 'next' | 'astro' | 'static'; outDir: string } | null;
  shots: string[];
  install: string | null;
  ecosystems: Array<'npm' | 'python' | 'rust' | 'go'>;
  detected: boolean;
  /** The checks he changed by hand, in name order; any other was detected (or is unset). Absent on checks nobody has touched. */
  setByYou?: CheckField[];
}

/** A check he may set on the district page. */
export type CheckField = 'install' | 'test' | 'typecheck' | 'lint' | 'build' | 'screenshot' | 'preview' | 'shots';

export interface Floor {
  id: string;
  repo: string;
  kind: 'pr' | 'commits';
  refs: string[];
  title: string;
  at: string;
  era: Era;
  size: FloorSize;
  lines: number;
  claude: boolean;
  /** True below the datum (history), false for floors earned in the market. */
  founding: boolean;
  url: string | null;
  earned?: EarnedFloor;
}

export interface EarnedFloor {
  jobId: string;
  runId: string;
  agentId: string;
  firmId: string;
  state: 'waiting' | 'lit' | 'scar';
  reverted: boolean;
  /** A note on how the floor was earned, e.g. "merged with his changes" (he added his own commits before merging). */
  note?: string | null;
}

export interface TowerSpec {
  id: string;
  repo: string;
  kind: 'founding' | 'agent';
  root: RootStyle;
  floors: Floor[];
  datumIndex: number;
  firmId?: string;
  agentId?: string;
  dark?: boolean;
  silhouette?: Silhouette;
  /** An agent tower's plot in its quarter (the agent's towerIndex, Task 4): QUARTER_OFFSETS[towerIndex]. */
  towerIndex?: number;
  /** A graduate's tower (Phase 4): it stood on the school's collegiate root before any sale re-clad it. */
  school?: boolean;
}

export interface District {
  repo: string;
  index: number;
  origin: { x: number; z: number };
  tower: TowerSpec;
}

export interface UsageWindow {
  usedPercentage: number;
  resetsAt: number;
}

export interface UsageReading {
  at: number;
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
}

export interface Settings {
  quality: 'high' | 'medium';
  dayCapPct: number;
  nightCapPct: number;
  hookInstalled: boolean;
  previousStatusLine: unknown | null;
  claudeConcurrency: number;
  localConcurrency: number;
  bidWindowSec: number;
  hardStopPct: number;
  resumeStaleUntil: number | null;
  keepAwake: boolean;
  ollamaHost: string;
  anthropicApi: { enabled: boolean; dailyUsd: number };
  /** Audit a repo once, by itself, when its market is first turned on (Phase 3 decision 1). */
  auditOnConnect: boolean;
  /** The audit's model: `auto` picks Claude when the caps allow, else the largest installed local coder (Phase 3 ruling 5). */
  auditModel: 'auto' | ModelRef;
  /** The most credits one audit may spend before it ends `capped`. */
  auditMaxCredits: number;
  /** Today's limit, set from the brief, in place of `dayCapPct` while `day` is today (Phase 3 ruling 10). */
  todayCapPct: { day: string; pct: number } | null;
  /** The school (Phase 4): off until he turns it on. */
  school: SchoolSettings;
  /**
   * Stage 8 (spec 2026-12-03, 3.4): show the tier-value proposals in the
   * Treasury and each job's size within its tier and underpriced flag. Off
   * until he turns it on; it changes no value, price or award.
   */
  pricingHints: boolean;
  /**
   * The award rule and pay rule the market runs (Dec 5, shared/economy.ts
   * LIVE_AWARD_RULES and LIVE_PAY_RULES; Connor chose `markup-covered` and
   * `cause-floor`). They take effect when the engine starts with them, from
   * an `economy.rules` ledger row; past payments are never redone.
   */
  economy: EconomyRules;
}

/** A job's size within its tier and whether it is likely to clear (Stage 8, spec 3.4), with `pricingHints` on. */
export interface PricingHint {
  size: 'small' | 'medium' | 'large';
  /** The likeliest winner's cost estimate, median and 80th percentile. */
  p50: number;
  p80: number;
  /** The likeliest winner: the eligible agent with the best record on the tier, and its pass rate there. */
  agentId: string;
  p: number;
  underpriced: boolean;
  why: string;
}

/**
 * The school's settings (Phase 4). `window` is local HH:MM to HH:MM (it may
 * cross midnight); `allowLowPower` lets training run in Low Power on AC
 * (Decision 3, false until he answers); `trainNowUntil` is an ISO time while
 * "Train now" holds; `claudeCreditsPerDay` caps the school's Claude spend
 * (Decision 10); `commitsAsWork` counts his own surviving commits as verified
 * work (Decision 7); `baseModelReady` is set once the LoRA base is downloaded.
 */
export interface SchoolSettings {
  enabled: boolean;
  window: { from: string; to: string };
  idleMinutes: number;
  allowLowPower: boolean;
  trainNowUntil: string | null;
  claudeCreditsPerDay: number;
  designer: ModelRef;
  understudy: boolean;
  commitsAsWork: boolean;
  /**
   * Author emails that are his, beyond what the school finds itself (his
   * repos' owner login and its GitHub noreply address): the durability net
   * learns only from his own changes. Absent means none listed.
   */
  historyAuthors?: string[];
  baseModel: string;
  baseModelReady: boolean;
}

// ---------------------------------------------------------------- the market

export type Tier = 'low' | 'normal' | 'high';
/**
 * Where a job came from. `deploy-fix` is the fix a failed production deploy
 * proposes by itself (Dec 1): never a decision the school learns from or
 * acts on, and not among the nets' source values (it encodes as no source).
 * `dependency` (Dec 2) takes up Dependabot's unmerged PRs on a repo he opted
 * in: the same, never accepted or merged by a school grant, never a decision
 * the school learns from, and it encodes as no source.
 */
export type JobSource = 'issue' | 'manual' | 'harness' | 'proposal' | 'brief' | 'deploy-fix' | 'dependency';

/** How far a dependency update moves: a major may break code, so it is never merged by the city itself. */
export type BumpClass = 'patch' | 'minor' | 'major';

/** One Dependabot PR a dependency job takes up. */
export interface DependencyPR {
  number: number;
  url: string;
  /** The package as Dependabot named it (checked against a strict shape before it is stored). */
  package: string;
  from: string;
  to: string;
  /** The manifest's directory, `/` for the root. */
  directory: string;
  bump: BumpClass;
}

/** What a dependency job updates (source `dependency`). */
export interface DependencyInfo {
  /** Dependabot's ecosystem, from its branch (`npm_and_yarn`, `github_actions`, `pip`, ...). */
  ecosystem: string;
  /** The group: one package, or one GitHub Action family (`github/codeql-action` covers its init and analyze). */
  family: string;
  /** The largest move among its PRs. */
  bump: BumpClass;
  /** The PRs this job carries, the newest update of each package and directory. */
  prs: DependencyPR[];
  /** Older Dependabot PRs of the same packages that a newer one in `prs` supersedes. */
  superseded: DependencyPR[];
}
export type JobStatus =
  | 'proposed'
  | 'open'
  | 'bidding'
  | 'awarded'
  | 'running'
  | 'inspecting'
  | 'shipping'
  | 'waiting'
  | 'merged'
  | 'failed'
  | 'closed'
  | 'halted'
  | 'withdrawn';

export interface Job {
  id: string;
  repo: string;
  source: JobSource;
  issue: number | null;
  url: string | null;
  title: string;
  body: string;
  scope: string[];
  acceptance: string[];
  tier: Tier;
  value: number;
  status: JobStatus;
  attempts: number;
  postedAt: string;
  bidsCloseAt: string | null;
  awardedBid: string | null;
  runId: string | null;
  floorId: string | null;
  closedAt: string | null;
  excludedFirms: string[];
  haltedFrom: JobStatus | null;
  /** Inspections of this job in a row that no reviewer could read (Task 15); the third halts the job. */
  inconclusive?: number;
  /** Runs of this job in a row that the engine itself ended (no firm failure between); the third holds the job. */
  engineFailures?: number;
  /** Why the job was halted on its own, for his daily brief; cleared on resume. */
  haltNote?: string | null;
  /** The audit finding this job was proposed from (source `proposal`). */
  proposal?: { auditId: string; findingId: string } | null;
  /** The proposal's key (`proposalKey()` or `HARNESS_KEY()`): a key with a job is not proposed again by itself. */
  key?: string | null;
  /** Who withdrew a `withdrawn` job: `him` (a dismissal, a withdraw) holds its key; `city` (reserved: the city withdraws nothing today) frees it. */
  withdrawnBy?: 'him' | 'city' | null;
  /** A dependency job's packages and the Dependabot PRs it supersedes (source `dependency`). */
  dependency?: DependencyInfo | null;
}

export type ModelRef = `claude:${string}` | `ollama:${string}` | `anthropic:${string}` | `mlx:${string}`;
export type WorkflowShape = 'single' | 'plan-then-answer' | 'self-check' | 'vote';
export type Silhouette = 'lens' | 'cantilever' | 'needle' | 'plain';

export interface Agent {
  id: string;
  firmId: string;
  name: string;
  model: ModelRef;
  persona: string;
  temperament: string;
  instructions: string;
  tools: string[];
  workflow: { shape: WorkflowShape; n?: number };
  memory: { examples: number };
  lineage: { origin: 'seeded' | 'roster' | 'school'; parents: string[]; generation: number; at: string; genomeId?: string };
  silhouette: Silhouette;
  maxTurns: number;
  capability: Era;
  bidsOn: Tier[];
  retired: boolean;
  retiredReason: string | null;
  towerIndex: number;
}

export interface Firm {
  id: string;
  name: string;
  root: RootStyle;
  motto: string;
  slot: number;
  balance: number;
  /** `dissolved` (2.4): dormant 30 days with a positive balance, it paid out and wound itself up; never revived. */
  status: 'active' | 'bankrupt' | 'dissolved';
  negativeSince: string | null;
  /**
   * Since when it has been benched (at or below BENCH_AT), its 72-hour clock
   * paused; absent while it is not. Off the bench, `negativeSince` moves on
   * by the time benched, so the clock resumes where it stopped.
   */
  benchedSince?: string | null;
  bankruptAt: string | null;
  /** When it dissolved (2.4); absent on a firm that has not. */
  dissolvedAt?: string | null;
  createdAt: string;
}

export interface Bid {
  id: string;
  jobId: string;
  firmId: string;
  agentId: string;
  plan: string;
  price: number;
  confidence: number;
  calibrated: number;
  appraisal: number | null;
  /**
   * Whose estimate `appraisal` is (Phase 4, Decision 14): `appraiser` is the
   * school's trusted appraiser's P(pass); `firm` (or absent, on bids placed
   * before Phase 4) is the firm's pass rate at the job's size, as in Phase 2.
   */
  appraisalSource?: 'firm' | 'appraiser';
  ev: number;
  cost: number;
  at: string;
  /** What the plan call read, hashed (market-rules planInput); absent on bids placed before Dec 1. */
  planKey?: string;
  /** The bid whose plan, price and confidence this one bids again with no plan call (Dec 1); absent on a bid that made its own. */
  reusedFrom?: string;
  /**
   * The price the agent asked, on a bid the award shaded (Dec 1): its EV was
   * not above zero there, so the award took the largest whole price that
   * keeps SHADE_MARGIN, no lower than `shadeCost`. `price` is then the
   * shaded price, the one the firm is paid. Absent on a bid not shaded.
   * Also set on a bid that won by the city's counteroffer (Dec 2, `countered`).
   */
  askedPrice?: number;
  /**
   * The bid won by the city's counteroffer (Dec 2): no bid was worth its own
   * price, so the city offered this one the largest whole price that keeps
   * SHADE_MARGIN at its chance, and its firm took it because it covers
   * `shadeCost`. `price` is the agreed price; `askedPrice` what it asked.
   */
  countered?: true;
  /** The firm's expected cost for the work that floored the shading or the counteroffer. */
  shadeCost?: number;
  /**
   * Where `shadeCost` came from: the trusted cost appraiser, the city's cost
   * estimator (`estimate`, Dec 3: real run costs by repo, model and tier), or
   * the tier's default. `record` (the agent's own runs on the tier) and
   * `model` (its Claude model's runs there) are on bids before Dec 3.
   */
  shadeCostSource?: CostSource;
  /**
   * A kept plan priced again (Dec 2): the agent's kept plan went unawarded
   * in two rounds in a row, so the city bid it at the whole credit that
   * covers the firm's expected cost, with no plan call. `from` is the price
   * the plan asked before; `price` is the new one, and later rounds bid it.
   */
  repriced?: { from: number; cost: number; costSource: CostSource };
  /**
   * The price the award rule set (Dec 5, shared/economy.ts): under the
   * markup rule covering failures, the firm's expected cost times one plus
   * its agent's markup `m` (never below 1/p - 1); under the second price at
   * cost, the expected cost. `asked` is what the agent asked; `price` is
   * the rule's (shading or the second price may move it again, as before).
   * Absent under today's award.
   */
  priced?: { rule: 'markup-covered' | 'second-price-at-cost'; asked: number; cost: number; m?: number };
  /**
   * The cost estimate the bid was made against (Dec 3, spec 3.3): the
   * firm's expected cost for the work when it bid (`cost`, from `source`),
   * and the cost estimator's median, 80th percentile and mean whatever the
   * source (null with no runs to estimate from), so pricing and the
   * estimator's coverage can be measured. Absent on bids before Dec 3.
   */
  costEstimate?: { cost: number; source: CostSource; p50: number | null; p80: number | null; mean: number | null };
  /**
   * What a failed attempt would cost the city (Dec 3, spec 3.1): the F in
   * the bid's `ev`, p x value - price - (1 - p) x F. Absent on bids before
   * Dec 3, whose `ev` is p x value - price.
   */
  failureCost?: number;
}

/** Where a firm's expected cost for a bid came from (Bid `shadeCostSource`). */
export type CostSource = 'appraiser' | 'estimate' | 'record' | 'model' | 'default';

/**
 * `awaiting-reviewer`: the checks passed and every reviewer who could read the change was busy
 * or paused for now (market-rules AWAITING_REVIEWER). The run holds no slot and no lease; its
 * change is kept and the scheduler takes the review up again once a reviewer is free.
 */
export type RunStage = 'preparing' | 'installing' | 'working' | 'inspecting' | 'shipping' | 'awaiting-reviewer' | 'waiting' | 'done';
export type RunOutcome = 'merged' | 'failed' | 'closed' | 'killed' | 'capped' | 'crashed' | null;

export interface RunProgress {
  toolCalls: number;
  filesChanged: number;
  testsRun: number;
  turns: number;
  weightedTokens: number;
  credits: number;
  refusals: number;
}

export interface Run {
  id: string;
  jobId: string;
  bidId: string;
  agentId: string;
  firmId: string;
  repo: string;
  model: ModelRef;
  branch: string;
  dir: string | null;
  baseSha: string | null;
  headSha: string | null;
  stage: RunStage;
  outcome: RunOutcome;
  endedReason: string | null;
  progress: RunProgress;
  startedAt: string;
  endedAt: string | null;
  prNumber: number | null;
  prUrl: string | null;
  mergeSha: string | null;
  inspectionId: string | null;
  scar: boolean;
  unattended: boolean;
  /**
   * The run ended as the engine's own failure (Dec 2): its job was settled
   * `engine` (back on the board, counted toward a halt, no attempt spent).
   * It never counts against the agent's record on the tier (bids.ts
   * tierRecord). Absent on runs ended before Dec 2 and on the firm's failures.
   */
  engineFault?: true;
  /**
   * The inspection parked for a reviewer (stage `awaiting-reviewer`): since when, why, the
   * checks already done (kept, never run again) and the change, so the review can be taken up
   * where it stopped. Kept on the run once the review has been taken up, for the record.
   */
  reviewWait?: ReviewWait | null;
  /** The agent's own summary of its change (model output: shown as data, never run). */
  summary?: string | null;
  /**
   * The PR merged, but not as the city shipped it (another head sha or
   * another base branch): not paid, no floor, flagged for his brief.
   */
  mergedWithChanges?: { headRefOid: string | null; baseRefName: string | null; mergeSha: string | null } | null;
  /**
   * The PR merged with commits he added himself on top of what the city
   * pushed (all authored by his GitHub login): it counts as merged and is
   * paid; `headRefOid` is the head that merged.
   */
  hisChanges?: { headRefOid: string; commits: string[] } | null;
  /**
   * Dec 3: the PR conflicts with the default branch (another merge touched
   * the same files), so the city is bringing it up to date (pr-update.ts), or
   * gave up after UPDATE_MAX_FAILURES tries and it needs him. Null or absent
   * while the PR is clean.
   */
  refresh?: PrRefresh | null;
}

/** Dec 3: a waiting PR the city is bringing up to date with the default branch (Run.refresh). */
export interface PrRefresh {
  /** `updating`: the city is on it (or will be once merges settle); `needs-you`: it gave up, so he must resolve it. */
  state: 'updating' | 'needs-you';
  /** When GitHub first said the PR conflicts. */
  since: string;
  /** Refreshes that failed since then. */
  failures: number;
  /** When the last refresh ended, so the next waits UPDATE_RETRY_MS. */
  lastTriedAt: string | null;
  /** Why the last refresh failed, in plain words; null before any failed. */
  note: string | null;
}

export type CheckName = 'install' | 'test' | 'typecheck' | 'lint' | 'build' | 'deploy' | 'ci' | 'review' | 'scope' | 'design';

/** Which CI step of the repo's workflows a `ci` check ran (engine/guild/ci.ts). */
export interface CiStepRef {
  /** The step's working directory and normalized command, the same at the baseline and the head. */
  id: string;
  tool: string;
  /** The workflow file it came from. */
  workflow: string;
  /** The tool was not found where the checks run: the step says nothing about the repo. */
  missing?: boolean;
}
export type CheckStatus = 'pass' | 'fail' | 'skipped' | 'preexisting';

/** One reason tests skipped for, as the runner printed it: how many skipped for it, and where (a file and line, or a test's name). */
export interface SkipReason {
  why: string;
  count: number;
  where: string[];
  /** A new skip, read against the baseline: whether a test it skips failed there (`failed`), none did (`passed`), or the baseline cannot say (`unknown`). */
  hides?: 'failed' | 'passed' | 'unknown';
}

/** The tests a runner skipped (checks.ts parseTestSkips). */
export interface TestSkips {
  /** Skips in the runner's own summary, null when it printed none. */
  total: number | null;
  /** The runner's test count already holds its skips (node --test, vitest, jest); pytest's does not. */
  inRun: boolean;
  /** Each reason a skip gave; a skip with no reason is counted in `total` and named here under none. */
  reasons: SkipReason[];
  /** pytest: tests expected to fail, from its summary, and each reason from its `-rx` lines (never counted as a skip). */
  xfailed?: number;
  xfails?: SkipReason[];
  /** pytest: the tests and files that failed or errored, from its FAILED and ERROR lines, so a new skip can say whether it hides one. */
  failedAt?: string[];
}

export interface CheckResult {
  name: CheckName;
  status: CheckStatus;
  detail: string;
  durationMs: number;
  logPath: string | null;
  testsRun: number | null;
  /** Test: the tests the runner skipped, and why. Absent on rows from before they were counted. */
  testSkips?: TestSkips;
  /** Test, read against the baseline: the reasons tests skip for now that they did not skip for before (inspect.ts compareTestCheck), for the reviewer to judge. */
  newSkips?: SkipReason[];
  /** Test, read against the baseline: the reasons tests now xfail for that they did not before. Named only, never counted. */
  newXfails?: SkipReason[];
  /** Test: how many fewer tests ran than at the baseline, made up by tests that now skip with a reason. A check that passes on them needs a Claude review (inspect.ts skipsReviewed). */
  coveredBySkips?: number;
  /** Test: the names of the tests that failed, from the runner's TAP or spec output, so a baseline can tell old failures from new ones. */
  failingTests?: string[];
  /** Test: how many tests the runner's own summary says failed (checks.ts parseFailedCount), null when it says nothing. Read when no side names its failures. */
  failedCount?: number | null;
  /** Test: the failing tests whose output shows the tool sandbox refused them a nested sandbox-exec or the setuid /bin/ps (checks.ts parseSandboxRefused). */
  sandboxRefused?: string[];
  /** Test, at a baseline: the names of the tests that passed, so only a test known to pass before a change can be called flaky after it. Kept off the ledger. */
  passingTests?: string[];
  /** Test: the tests that failed at head and had passed at the baseline, then passed when the whole suite ran again (inspect.ts markFlaky): flaky, never counted against the change. */
  flakyTests?: string[];
  /** Scope: each changed file outside the job's scope and why, as the detail says it in prose. */
  offenders?: Array<{ path: string; why: string }>;
  /** CI: the workflow step this check ran. */
  ciStep?: CiStepRef;
  /** CI, a lint step that failed: the diagnostics it printed, with numbers made `#` (ci.ts diagnostics). */
  diagnostics?: string[];
  /** Review: the reviewer's concerns, one each. */
  concerns?: string[];
  /** Review and design: the reviewer's or the judge's own notes. */
  notes?: string;
  /**
   * A failed check that never ran to an answer (refused by the guard, or out of time): it says nothing about the repo, so no baseline keeps it.
   * `nested sandbox`: every test the change newly failed was the tool sandbox refusing it a nested sandbox-exec or /bin/ps
   * (inspect.ts compareTestCheck), so the city cannot check the work at all.
   */
  inconclusive?: 'refused' | 'timed out' | 'nested sandbox';
  /** A check out of time: the cap it ran out of, in ms (sized from the repo's baseline, checks.ts checkCapMs). Absent on older rows, which had 15 minutes. */
  limitMs?: number;
  /**
   * Review: a refusal by a local model (or one that only could not see output) with every
   * other check green went to a Claude reviewer for a second opinion (review.ts reviewChange).
   * Both verdicts are kept, so the school can read the disagreement as a label for the local reviewer.
   */
  secondOpinion?: SecondOpinion;
}

/** One reviewer's verdict on a change, as a second opinion keeps it. */
export interface ReviewVerdict {
  agentId: string;
  firmId: string;
  /** The agent's name, for the words. */
  name: string;
  model: ModelRef;
  approve: boolean;
  notes: string;
  concerns: string[];
  /** The refusal says the reviewer could not see a check's output (review.ts unseenOutput): no verdict on the change. */
  unseen?: boolean;
}

/** A refusal and the Claude review asked for after it (CheckResult.secondOpinion). */
export interface SecondOpinion {
  /** The first reviewer's refusal. */
  first: ReviewVerdict;
  /** The Claude reviewer's verdict, which decides; null when none could be had. */
  claude: ReviewVerdict | null;
  /** Why there is no Claude verdict, when there is none. */
  why?: string;
}

/** An inspection waiting for a reviewer (Run.reviewWait). */
export interface ReviewWait {
  /** When it first parked; the wait ends inconclusive MAX_REVIEW_WAIT_MS after. */
  since: string;
  /** Why no reviewer could take it, the last time one was asked. */
  reason: string;
  /** The checks done before the review, in order. */
  checks: CheckResult[];
  /** The run's change as the runner kept it (its patch is at patchPath). */
  diff: { files: string[]; lines: number; sha256: string; patchPath: string };
  /** The length of the diff the reviewer reads, so a reviewer whose window holds it is the one waited for. */
  reviewChars: number;
  /** When the review was last taken up and turned away again; the next try waits REVIEW_RETRY_MS after it. Absent before the first try. */
  lastTriedAt?: string;
  /** The wait is for a Claude second opinion on this refusal: only a Claude reviewer other than its author is waited for. */
  secondOpinion?: ReviewVerdict | null;  /** The change is a graduate's (Dec 2): only a Claude reviewer is waited for. */
  claudeOnly?: boolean;
}

export interface Inspection {
  id: string;
  runId: string;
  jobId: string;
  repo: string;
  reviewerAgentId: string | null;
  reviewerFirmId: string | null;
  /**
   * The model the reviewer read the change with. Push mode merges only past a
   * Claude review (market-rules claudeReviewed); an inspection without it on
   * record (older ones) goes up as a PR.
   */
  reviewerModel?: ModelRef | null;
  checks: CheckResult[];
  passed: boolean;
  pushable: boolean;
  design: {
    before: number | null;
    after: number;
    diffOnly: boolean;
    shots: Array<{ route: string; before: string | null; after: string | null }>;
  } | null;
  cost: number;
  at: string;
  /**
   * Why the inspection could not reach a verdict on the agent's work (the
   * diff is too large for any reviewer, or no reviewer could take it, or a
   * check never answered: it ran out of its time cap or was refused). A
   * check that never answered is the engine's own failure: it counts on the
   * job's engineFailures, which hold the job at the third in a row.
   * An inconclusive inspection is never a strike and never counts against
   * the firm; the job returns to the board without spending an attempt.
   */
  inconclusive?: string | null;
  /**
   * Never stored: the inspection stopped before the review because every
   * reviewer who could read the change was busy or paused for now (review.ts
   * waitFor). Why, in words. The runner parks the run (`awaiting-reviewer`)
   * with these checks and takes the review up later; there is no verdict yet.
   */
  awaitingReviewer?: { reason: string; reviewChars: number; secondOpinion?: ReviewVerdict | null } | null;
}

export interface Reputation {
  firmId: string;
  passRate: Record<FloorSize, number | null>;
  passRateAll: number | null;
  brier: number | null;
  durability: number | null;
  overclaim: number;
  score: number;
  samples: number;
  era: Era;
}

export interface BudgetWindow {
  capPct: number;
  cityPct: number;
  usedPct: number | null;
  estimatedPct: number;
  resetsAt: number | null;
  /**
   * True when no whole, fresh reading speaks for this window (none, stale,
   * missing the window, or reset since), so the estimate counts his own
   * transcripts too. A blind estimate over the hard stop pauses new Claude
   * work but never aborts a run (Dec 2).
   */
  blind?: boolean;
}

export interface TreasuryState {
  tokensPerPct: number;
  calibrated: boolean;
  samples: number;
  fiveHour: BudgetWindow;
  sevenDay: BudgetWindow;
  night: { capPct: number; usedPct: number; unattended: boolean };
  interactiveActive: boolean;
  paused: null | { reason: 'stopped' | 'stale' | 'cap' | 'night' | 'hard'; detail: string };
  concurrency: { claude: number; local: number; api: number; claudeMax: number; localMax: number };
  api: { enabled: boolean; spentUsdToday: number; dailyUsd: number };
  keepAwake: { on: boolean; held: boolean };
  citySpent: { today: number; week: number };
  /** The limit he set for today from the brief, clamped, while it holds (ruling 10); null otherwise. */
  todayCapPct: { day: string; pct: number } | null;
}

export interface Quarter {
  firmId: string;
  slot: number;
  origin: { x: number; z: number };
  root: RootStyle;
  dark: boolean;
  /** A dormant firm's quarter (2.4): its lights burn low until it bids again. */
  dormant?: boolean;
  /** A dissolved firm's quarter (2.4): dark like a bankrupt one's, its plate says dissolved. */
  dissolved?: boolean;
  towers: TowerSpec[];
}

export type SiteStage = 'crane' | 'framing' | 'inspecting' | 'curing' | 'waiting' | 'teardown' | 'scar';

export interface SiteState {
  repo: string;
  runId: string;
  jobId: string;
  agentId: string;
  firmId: string;
  stage: SiteStage;
  progress: number;
  size: FloorSize;
  since: string;
}

export type TripMode = 'walk' | 'tram' | 'rail' | 'pod' | 'ferry' | 'cab';
/** `school`: a parent genome's agent commuting to the campus while its voyage sails (Phase 4 ruling 28). */
export type TripReason = 'bid' | 'job' | 'inspect' | 'home' | 'school';

export interface Trip {
  id: string;
  agentId: string;
  firmId: string;
  reason: TripReason;
  jobId: string | null;
  from: { x: number; z: number };
  to: { x: number; z: number };
  legs: Array<{ mode: TripMode; path: Array<[number, number, number]>; ms: number }>;
  startedAt: string;
  ms: number;
  endedAt: string | null;
}

export interface ProviderUsage {
  provider: 'claude' | 'ollama' | 'anthropic-api' | 'openai' | 'gemini' | 'mlx';
  status: 'ready' | 'not-found' | 'off' | 'later' | 'unknown';
  windows: Array<{ label: string; usedPct: number | null; resetsAt: number | null }>;
  tokens: { today: number; week: number } | null;
  spendUsd: { today: number; week: number } | null;
  detail: string;
  /** What could not be read while the rest held (Claude: the transcripts trend), in a sentence with its reason. */
  trouble?: string;
  /** Ollama: the models installed, as `ollama list` names them. */
  models?: string[];
  /** Ollama: the host it was asked at (Settings' ollamaHost). */
  host?: string;
}

// ---------------------------------------------------------------- Phase 3: the audit, the brief, milestones and the tour

export type Verdict = 'REAL' | 'PARTIAL' | 'MISSING' | 'STUBBED' | 'BROKEN';

/** One piece of evidence for a finding, checked against the base commit (`verified`), never the working tree. */
export interface Evidence {
  file: string;
  line: number | null;
  note: string;
  verified: boolean;
}

/** What the audit proposes the market build for a finding; `jobId` once posted as a `proposed` job. */
export interface Proposal {
  key: string;
  title: string;
  body: string;
  scope: string[];
  acceptance: string[];
  tier: Tier;
  jobId: string | null;
}

export interface Finding {
  id: string;
  claim: string;
  source: { file: string; line: number | null };
  verdict: Verdict;
  tested: boolean;
  evidence: Evidence[];
  /** No piece of evidence verified against the base commit: the finding gets no proposal. */
  unverified: boolean;
  proposal: Proposal | null;
}

export type AuditStatus = 'waiting' | 'preparing' | 'installing' | 'reading' | 'done' | 'failed' | 'capped' | 'killed' | 'crashed';
export type AuditTrigger = 'connect' | 'demand' | 'brief';

export interface Audit {
  id: string;
  repo: string;
  model: ModelRef | null;
  trigger: AuditTrigger;
  baseSha: string | null;
  status: AuditStatus;
  waitingReason: string | null;
  startedAt: string;
  endedAt: string | null;
  endedReason: string | null;
  findings: Finding[];
  counts: Record<Verdict, number>;
  unverified: number;
  claimsRead: number;
  credits: number;
  unattended: boolean;
  markdownPath: string | null;
}

/** An audit as the API sends it: the page inline, its proposals as jobs, no path of this Mac. */
export type AuditView = Omit<Audit, 'markdownPath'> & { markdown: string | null; proposals: Job[] };

/** `fix`: a fix PR his maintenance sessions opened outside the market (head `fix/palimpsest-*`), no firm's work. */
export type BriefItemKind = 'merged' | 'failed' | 'pr' | 'proposal' | 'halt' | 'revert' | 'note' | 'audit' | 'audit-due' | 'usage' | 'stale' | 'milestone' | 'tour' | 'autonomy' | 'graduate' | 'acted' | 'fix' | 'signin' | 'ci';
export type BriefAction = 'accept' | 'tier' | 'dismiss' | 'why' | 'diff' | 'fly' | 'retry' | 'resume' | 'open-pr' | 'cap' | 'audit' | 'tour' | 'grant' | 'decline' | 'revoke';

/**
 * A brief item's numbers as fields (screens redesign Task 15), each the same
 * value its sentence already says, so the Brief never reads a number out of
 * a sentence. The sums a spending key carries sit here too: a proposal's
 * `cost` (accept), a failure's `retry`, a halt's `resume` and an audit-due's
 * `audit`, in credits. Kinds with no numbers, and an audit that did not
 * finish, carry null.
 */
export type BriefFigures =
  | { kind: 'merged'; paid: number | null }
  /** `retry`: the job's value, posted again; null when Retry is not offered. */
  | { kind: 'failed'; attemptsLeft: number; retry: number | null }
  /** `refresh`: the PR conflicts with the default branch and the city is updating it, or gave up and it needs him (Dec 3). */
  | { kind: 'pr'; pr: number; refresh?: 'updating' | 'needs-you' }
  | { kind: 'proposal'; cost: number }
  | { kind: 'audit'; real: number; partial: number; missing: number; stubbed: number; broken: number; claims: number; jobs: number }
  /** `resume`: the value of the jobs Resume puts back up for bids (a job halted while its PR waited spends nothing). */
  | { kind: 'halt'; resume: number }
  /** `audit`: the most credits an audit may spend (Settings, auditMaxCredits). */
  | { kind: 'audit-due'; audit: number }
  | { kind: 'usage'; window: 'five-hour' | 'seven-day'; nowPct: number; capPct: number; mine: boolean }
  /** `agreed` of the last `of` pooled decisions of the kind; `here` of this repo's last `hereOf` (at most AGREE.repoLast). */
  | { kind: 'autonomy'; agreed: number; of: number; here: number; hereOf: number }
  | { kind: 'tour'; stops: number; seconds: number }
  | { kind: 'revert'; sha: string | null }
  /** Dec 6: the default branch's commit GitHub's checks fail on (main-ci.ts), short. */
  | { kind: 'ci'; sha: string };

export interface BriefItem {
  id: string;
  kind: BriefItemKind;
  repo: string | null;
  title: string;
  text: string;
  at: string;
  tier: Tier | null;
  refs: { jobId?: string; runId?: string; inspectionId?: string; prUrl?: string; floorId?: string; auditId?: string; milestoneId?: string; firmId?: string };
  actions: BriefAction[];
  acted: { action: BriefAction; at: string } | null;
  /** A city PR he merged on GitHub, once the engine has seen the merge: the row leaves Waiting on you for Handled today. */
  merged?: { pr: number; at: string };
  /** A fix PR closed on GitHub without a merge: the row leaves Waiting on you for Handled today. */
  closed?: { pr: number; at: string };
  /** Phase 4: a quiet line from a trusted triage net, such as the tier it would suggest; the tier itself stays his. */
  suggestion?: string;
  /** The item's numbers as fields; null for a kind with none. */
  figures: BriefFigures | null;
}

export interface Brief {
  day: string;
  since: string;
  firstOpen: boolean;
  due: boolean;
  lead: string;
  /** The lead's numbers: the open waiting items, the jobs merged and the credits spent in the window. */
  counts: { waiting: number; merged: number; spent: number };
  usage: { fiveHour: BudgetWindow; sevenDay: BudgetWindow; todayCapPct: number | null; paused: TreasuryState['paused'] };
  sections: { waiting: BriefItem[]; overnight: BriefItem[]; recommendations: BriefItem[]; city: BriefItem[] };
  tour: { week: string; stops: number } | null;
}

export type MilestoneKind = 'skyline' | 'founding-skyline' | 'revival' | 'ribbon';

export interface Milestone {
  id: string;
  kind: MilestoneKind;
  towerId: string;
  repo: string | null;
  firmId: string | null;
  agentId: string | null;
  floorId: string | null;
  at: string;
  until: string | null;
  lit: boolean;
  title: string;
  detail: string;
}

export interface TourStop {
  kind: 'merged' | 'scar' | 'skyline' | 'revival' | 'ribbon' | 'firm' | 'hire' | 'exchange';
  towerId: string | null;
  repo: string | null;
  floorId: string | null;
  agentId: string | null;
  firmId: string | null;
  title: string;
  caption: string;
  at: string;
  dwell: number;
  glide: number;
}

export interface Tour {
  week: string;
  from: string;
  to: string;
  stops: TourStop[];
  seconds: number;
}

export type RunLogLine = {
  at: string;
  kind: 'system' | 'assistant' | 'tool' | 'result' | 'stderr' | 'engine' | 'refused' | 'egress';
  text: string;
  data?: unknown;
};

// ------------------------------------------------------- what the market routes answer

/** A check with its log read inline (capped), never the path it was kept at. */
export type CheckView = Omit<CheckResult, 'logPath'> & { log: string | null };

/** An inspection as the API sends it: logs inline, shots as URLs, no path of this Mac. */
export type InspectionView = Omit<Inspection, 'checks'> & { checks: CheckView[] };

/** A run as the API sends it: the same run without its directory (the key is absent, as in the event stream). */
export type RunView = Omit<Run, 'dir'>;

export interface LedgerRow {
  id: number;
  at: string;
  kind: string;
  data: unknown;
}

export interface Award {
  chosen: Bid | null;
  why: string;
  satOut: Array<{ agentId: string; reason: string }>;
}

export interface JobDetail {
  job: Job;
  bids: Bid[];
  award: Award | null;
  /** Agents that sat out of the job's current round, with why (the round still taking bids included). */
  satOut: Array<{ agentId: string; firmId: string; reason: string; at: string }>;
  runs: RunView[];
  inspections: InspectionView[];
  ledger: LedgerRow[];
  /**
   * While the job waits out its cooling off after rounds that awarded
   * nothing: when its next round of bids opens, and how many rounds in a row
   * no firm took it. Null when it is not waiting.
   */
  nextBids: { at: string; rounds: number; budgetHeld?: boolean } | null;
  /**
   * Phase 4: what the trusted nets say about this job, each null (or empty)
   * when the school is off or the net is not trusted: the appraiser on the
   * awarded bid, the router on each agent that may bid (highest first),
   * durability on the latest inspected run, and the master's guess written
   * down before he decided.
   */
  school: JobSchool;
  /** The job's size within its tier and the underpriced flag (Stage 8), present only with `pricingHints` on and an open job. */
  pricing?: PricingHint | null;
}

/** The nets on one job (Phase 4 Task 14). */
export interface JobSchool {
  appraisal: number | null;
  router: Array<{ agentId: string; p: number }>;
  durability: number | null;
  master: Prediction | null;
}

/**
 * A firm as the screens read it. `dormantSince` (2.4, derived): since when
 * it has won no award in 21 days and placed no bid in 14, or null while it
 * is not dormant; `dissolvesOn`, when it would dissolve if it stays so.
 */
export type FirmView = Firm & { reputation: Reputation; agents: Agent[]; dormantSince?: string | null; dissolvesOn?: string | null };

export interface CreditRow {
  id: number;
  at: string;
  firmId: string | null;
  runId: string | null;
  kind: string;
  amount: number;
  usd: number | null;
}

/** One movement on a firm's books, with the balance it left (a `credits.moved` entry, signed for the firm). */
export interface BookRow {
  at: string;
  kind: string;
  delta: number;
  balance: number;
  runId: string | null;
  jobId: string | null;
  agentId: string | null;
  /** The job's title, when the movement was for a job. */
  title: string | null;
  /** Why a correction was booked: `restatement`, `toolless-review` or `local-refusal`. */
  reason?: string;
}

/** A round a firm bid in: its best bid of the round, and the bid that won it (null when nobody did). */
export interface FirmRound {
  jobId: string;
  title: string;
  repo: string;
  tier: Tier;
  value: number;
  at: string;
  won: boolean;
  bid: Bid;
  winner: Bid | null;
  /** What became of the work when the firm won: the run's outcome, `live` while it runs, null before it starts. */
  outcome: RunOutcome | 'live' | null;
}

/** The firm's reputation after each resolved bid (and each revert), oldest first. */
export interface ReputationPoint {
  at: string;
  /** What moved it: a resolved bid that passed or failed, or a merge reverted. */
  event: 'pass' | 'fail' | 'revert';
  score: number;
  passRate: number | null;
  /** 1 minus the Brier score so far: higher is better calibrated. */
  calibration: number | null;
  durability: number | null;
  samples: number;
}

/** A specialist hired, or a dark tower bought or sold. `other` is the firm on the other side of a sale. */
export interface FirmDeal {
  kind: 'hired' | 'bought' | 'sold';
  at: string;
  agentId: string;
  other: string | null;
  price: number;
}

export type FirmDetail = FirmView & {
  jobs: Job[];
  /** What the firm opened with (its `firm.seeded` balance), and whether older movements were left out of `books`. */
  opening: number;
  truncated: boolean;
  books: BookRow[];
  rounds: FirmRound[];
  reputationLine: ReputationPoint[];
  deals: FirmDeal[];
};

export interface Genome {
  id: string;
  name: string;
  model: string;
  instructions: string;
  tools: string[];
  workflow: { shape: WorkflowShape; n?: number };
  memory: { examples: number };
  note?: string;
}

/**
 * Genome v2 (the breeding spec, 1.3): v1's prompt design plus the pinned
 * base, the adapter and how it was made. `id` is `g-` and the first 16 hex of
 * the sha256 of its birth fields (name, generation, parents, base, recipe,
 * traits and how its adapter is to be made), fixed at birth and never reused;
 * `status`, the trained `adapter` file and the scores change as it lives and
 * are not hashed.
 */
export interface GenomeV2 {
  id: string;
  name: string;
  generation: number;
  /** Genome ids, or `base:<id>` for a generation-0 child of a base. */
  parents: string[];
  base: { id: 'a' | 'b' | 'c' | 'd'; family: string; repo: string; revision: string | null; params: number; licence: string; tokenizerHash: string | null };
  adapter: null | {
    method: 'lora' | 'dora';
    rank: number | null;
    scale: number | null;
    layers: number;
    targetModules: string[] | null;
    made: { kind: 'trained' | 'merged' | 'fused'; recipeId?: string; merge?: { method: 'linear' | 'ties' | 'dare'; parents: string[]; weights: number[]; density?: number } };
    /** The LoRA run that trains it (lora.ts), once one has started. */
    loraId: string | null;
    /** sha256 of the served adapters.safetensors, once trained. */
    sha256: string | null;
  };
  recipe: null | {
    dataMix: Record<string, number>;
    repoWeights: Record<string, number>;
    format: 'toolloop' | 'arena';
    epochs: number;
    lr: number;
    maxSeq: number;
    seed: number;
    dataHash: string | null;
    /**
     * Stage 5: the share of test-writing examples (lora.ts `tests` examples) a bred child keeps, the
     * rest being source examples; absent or null keeps the data as it was built.
     */
    testsShare?: number | null;
    /** Stage 5: the LoRA run whose adapter a bred child started from (warm start), or null when it trained from scratch. */
    warmFrom?: string | null;
    /** Stage 5: the genes a mutation changed from its parent, by name. */
    mutated?: string[];
  };
  traits: { instructions: string; tools: string[]; workflow: string; memory: number; maxTurns: number; temperature: number };
  status: 'planned' | 'training' | 'trained' | 'failed' | 'screened' | 'graduated' | 'retired';
  /**
   * Its screen score against its parent, once screened (Stage 5): the paired difference over `tasks`
   * planted race and breeding tasks, the parent it was paired with, and whether it passed (`lo > -0.05`
   * and `diff > 0`).
   */
  screen: { diff: number; lo: number; hi: number; tasks?: number; parent?: string; passed?: boolean } | null;
  /** Why it was retired (Stage 5 pruning), once it was. */
  retired?: string | null;
  bornAt: string;
}

/** One edge of the family tree: `child` came from `parent` by `how`. */
export interface LineageEdge {
  child: string;
  parent: string;
  how: 'train' | 'mutate' | 'cross' | 'distil';
  at: string;
}

/**
 * Where a LoRA's training examples came from (the breeding spec's 1.6, Stage 6): verified changes (A), its own
 * family's passes (B) and other families' arena passes (C, by the teacher's base). Claude's transcripts (D) are
 * never in it.
 */
export interface DataMix {
  verified: number;
  self: number;
  cross: number;
  /** C by the teacher's base id. */
  crossFrom: Record<string, number>;
  /** The arena tasks whose passes are in the data: a screen leaves them out. */
  tasks: string[];
  /**
   * Exploring examples (Dec 8): drawn from verified changes, their learned turn the first read_file
   * call rather than an answer; never counted in `verified`. Absent when there are none.
   */
  explore?: number;
  /**
   * Lessons (Dec 10): planted bugs graded apart from every split, asked as a race asks and learning the
   * first read_file call on the bug's file; never counted in `verified`. Absent when there are none.
   */
  lesson?: number;
  /** The passes found before the share capped them, when the set was built. */
  available?: { self: number; cross: number };
  /** The share of the set the passes were allowed, when the set was built. */
  selfShare?: number;
  /** A cross's mix: its parents' summed, since a merge trains on nothing of its own. */
  merged?: boolean;
}

/** The Institute's family tree as the agent page shows it (Stage 3): each base, then each genome with its parents and recipe. */
export interface FamilyTree {
  bases: Array<{ id: GenomeV2['base']['id']; label: string; repo: string; revision: string | null; licence: string; onDisk: boolean }>;
  genomes: Array<{
    id: string;
    name: string;
    generation: number;
    base: GenomeV2['base']['id'];
    status: GenomeV2['status'];
    parents: Array<{ id: string; how: LineageEdge['how'] }>;
    recipe: GenomeV2['recipe'];
    loraId: string | null;
    screen: GenomeV2['screen'];
    /** What its LoRA trained on, by source (Stage 6); absent before its LoRA started. */
    mix?: DataMix | null;
  }>;
}

export interface AgentDetail {
  agent: Agent;
  /** The Institute's family tree (Stage 3), with this agent's own genome marked by `agent.lineage.genomeId` when it has one. */
  family?: FamilyTree;
  firm: Firm | null;
  tower: TowerSpec | null;
  runs: RunView[];
  genome: Genome;
  lineage: { agent: Agent['lineage']; parents: Agent[]; children: Agent[] };
  /** Its firm's reputation, for the firm's record and books. */
  reputation: Reputation | null;
  /**
   * Its own calibration, which its bids are trimmed by (Dec 1): its
   * overclaim over its own last resolved bids, and how many it has had,
   * weighed with its starting overclaim (its model's, its parent's or its
   * kind's record since Dec 3; else the new agent overclaim) until it has a
   * full window of its own.
   */
  calibration?: { overclaim: number; samples: number };
  /** The firm whose root its tower stands in now: its own, or the buyer of its dark tower. */
  towerFirmId: string | null;
  /**
   * Where a school agent came from (Phase 4 Task 33): the voyage that bred it
   * (its genome body left out), or its graduate row, with the arenas they
   * raced on. Both null, and no arenas, for a seeded or hand-written agent.
   */
  school: { voyage: VoyageView | null; graduate: Graduate | null; arenas: ArenaInfo[] };
}

export type RunDetail = RunView & { job: Job | null; inspection: InspectionView | null };

export type TreasuryView = TreasuryState & {
  balances: Record<string, number>;
  calibration: { tokensPerPct: number; samples: number; calibrated: boolean };
  /** Either window's estimate at or over this stops all Claude work. */
  hardStopPct: number;
  /** His newest usage reading: when it was taken (ms) and whether it is too old to trust. Null before the first. */
  reading: { at: number; stale: boolean } | null;
  /** While a resume is carrying the city past a stale reading: until when (ms). */
  resumedUntil: number | null;
  /** The city's model calls today (from local midnight) and over the last seven days. */
  spend: { today: SpendPeriod; week: SpendPeriod };
  /** Days with a daily report, newest first. */
  reports: string[];
  /**
   * The runs under way on the books (no end yet), by pool: the same runs the
   * job board and the run pages show. `concurrency` is the slots the runner
   * holds for them, which the sample economy's runs never take.
   */
  underWay: { total: number; claude: number; local: number; api: number };
  /**
   * The school on this Mac (Phase 4 Task 32): whether it runs, and how long
   * it trained over the last seven days, every kind of train counted (a
   * running one up to now). Training only runs on power.
   */
  school: { enabled: boolean; trainedSeconds: number };
};

/** One row of the spend tables: what its calls cost, in credits, and how many entries make it up. */
export interface SpendRow {
  credits: number;
  usd: number;
  entries: number;
}

export interface SpendPeriod {
  from: string;
  to: string;
  total: number;
  /** By the firm charged; `firmId` null is the city's own reviews and design checks. */
  firms: Array<SpendRow & { firmId: string | null }>;
  /** By model; `windowPct` is the share of a five-hour window for a Claude model, else null. */
  models: Array<SpendRow & { model: string; windowPct: number | null }>;
  /** The city's own calls (firmId null above) by kind, in the budget's order: `review`, `judge`, `audit`, `school`, `train`. */
  city: Array<SpendRow & { kind: string }>;
}

/** One credits row, as a spend row opens to it. */
export interface CreditEntry {
  id: number;
  at: string;
  kind: string;
  firmId: string | null;
  runId: string | null;
  jobId: string | null;
  model: string;
  credits: number;
  usd: number | null;
  unattended: boolean;
}

export interface CreditEntries {
  rows: CreditEntry[];
  count: number;
  total: number;
}

export interface LiveView {
  sites: SiteState[];
  trips: Trip[];
}

export interface ReportView {
  day: string;
  markdown: string;
  data: unknown;
}

export type ManualJobBody = {
  repo: string;
  title: string;
  body?: string;
  tier?: Tier;
  scope?: string[];
  acceptance?: string[];
};

// ---------------------------------------------------------------- the school (Phase 4)

/** The five nets' heads and the master (spec 9.3, ruling 8). */
export type NetName = 'appraiser-pass' | 'appraiser-cost' | 'router' | 'durability' | 'triage' | 'taste' | 'master';
/** `thin`: too few labels to train; `untrained`: enough, not yet trained; `trusted`: beats its baseline on held-out rows. */
export type NetStatus = 'thin' | 'untrained' | 'trained' | 'trusted';
/** A value with its seeded 95% interval and the rows behind it. */
export interface Interval {
  value: number;
  lo: number;
  hi: number;
  n: number;
}
/** One trained version of a net, as `nets.json` stores it; `path` is its weights under `paths().school/nets`. */
/**
 * Where a net's labelled row came from: `market` is the city's own ledger
 * (his decisions, the runs he merged or closed); `history` is his repos'
 * past changes read from the mirrors; `voyage` is a school voyage's run on an
 * arena's race or breeding task, never a sealed one.
 */
export type RowOrigin = 'market' | 'history' | 'voyage';
/** A net scored on the rows set aside from sources other than the market: reported, never the trust gate. */
export interface AsideScore {
  rows: number;
  score: Interval;
  baseline: Interval;
  vsBaseline: { diff: number; lo: number; hi: number };
}
export interface NetVersion {
  net: NetName;
  version: number;
  at: string;
  /**
   * `train` and `heldOut` count real rows; `aside` the rows of other sources
   * held back by repo and time (scored in `aside`, never the gate); `bySource`
   * every real row by where it came from.
   */
  rows: { train: number; heldOut: number; distilled: number; aside?: number; bySource?: Partial<Record<RowOrigin, number>> };
  /** The score on the set-aside rows of other sources, or null when there were none. */
  aside?: AsideScore | null;
  metric: 'brier' | 'mae';
  score: Interval;
  baseline: Interval;
  vsBaseline: { diff: number; lo: number; hi: number };
  agreement: Interval | null;
  trusted: boolean;
  current: boolean;
  seconds: number;
  path: string;
}
/** A net as the school screen shows it: never a path. */
export interface NetCard {
  net: NetName;
  status: NetStatus;
  reason: string | null;
  cause: string | null;
  current: Omit<NetVersion, 'path'> | null;
  history: Array<Pick<NetVersion, 'version' | 'at' | 'score' | 'trusted'>>;
  labels: number;
  needs: number;
  selfSelected: boolean;
}
/** The six kinds of his decisions autonomy may be granted for (Decision 11). */
export type WorkKind = 'propose:harness' | 'propose:readme-gap' | 'merge:low' | 'merge:normal' | 'merge:high' | 'merge:ui';
/** A master prediction registered before he decided; `p` null is an abstention, with its reason. */
export interface Prediction {
  id: number;
  key: string;
  kind: WorkKind;
  repo: string;
  jobId: string;
  p: number | null;
  version: number | null;
  reason: string | null;
  at: string;
}
/** One of his decisions (ruling 14); `agreed` null when no prediction came strictly before it. */
export interface Decision {
  key: string;
  kind: WorkKind;
  repo: string;
  jobId: string;
  approved: boolean;
  by: 'accept' | 'dismiss' | 'merge' | 'close' | 'revert' | 'undo';
  predictionId: number | null;
  agreed: boolean | null;
  at: string;
}
/** The master's agreement with him over a kind's window (ruling 16), and for one repo when asked. */
export interface Agreement {
  kind: WorkKind;
  repo: string | null;
  rows: number;
  agreed: number;
  rate: Interval | null;
  eligible: boolean;
  repoOk: boolean | null;
  skewed: boolean;
  /** Asked for one repo: its own last `AGREE.repoLast` decisions of the kind, and how many the master agreed on. */
  repoRows?: number;
  repoAgreed?: number;
}
export type GrantState = 'asked' | 'granted' | 'declined' | 'suspended' | 'revoked';
/** One (kind, repo) pair's autonomy; `quietUntil` silences asks after he declines or revokes. */
export interface Grant {
  kind: WorkKind;
  repo: string;
  state: GrantState;
  at: string;
  by: 'him' | 'revert' | 'school';
  rate: Interval | null;
  reason: string | null;
  acted: number;
  quietUntil: string | null;
}
/** The training gate's reading of this Mac (ruling 6). */
export interface GateState {
  kind: 'light' | 'heavy';
  ok: boolean;
  reason: string | null;
  power: 'ac' | 'battery' | 'unknown';
  powerMode: 0 | 1 | 2 | null;
  idleMin: number | null;
  inWindow: boolean;
  trainNowUntil: string | null;
  freeGB: number | null;
  thermal: 'nominal' | 'limited' | 'unknown';
}
export type TrainKind = 'nets' | 'lora' | 'arena' | 'voyage' | 'eval';
/** One stretch of training or racing; `steps` for a LoRA, with what a pause lost. */
export interface TrainState {
  id: string;
  kind: TrainKind;
  status: 'waiting' | 'running' | 'paused' | 'done' | 'failed';
  reason: string | null;
  startedAt: string;
  endedAt: string | null;
  seconds: number;
  steps: { done: number; of: number; lost: number; optimizerReset: boolean } | null;
  credits: number;
}
/** An arena built from one repo (ruling 20). */
/** An arena's exam tier (Dec 18): `easy` tasks name the file and show the lines around the bug; absent is `hard`. */
export type ArenaTier = 'hard' | 'easy';

export interface ArenaInfo {
  id: string;
  repo: string;
  kind: 'planted' | 'past';
  /**
   * `easy` on a planted arena of the easy tier (Dec 18): each task names the broken file and shows the
   * lines around the bug, and a LoRA's verdict is judged on these when it has any. Absent on every
   * arena before, and on the hard tier.
   */
  tier?: ArenaTier;
  sha: string;
  tasks: { breeding: number; race: number; sealed: number };
  candidates: number;
  kept: number;
  /** Candidates graded so far (kept, dropped or skipped) and still untried; absent in a row from before they were counted. */
  graded?: number;
  untried?: number;
  sealedUses: number;
  sealedHash: string | null;
  builtAt: string;
  status: 'building' | 'paused' | 'ready' | 'failed' | 'spent';
  reason: string | null;
}
/** A voyage as the school screen shows it (ruling 22). */
export interface VoyageView {
  id: string;
  arena: string;
  status: 'sailing' | 'paused' | 'done' | 'capped' | 'failed';
  generation: number;
  of: number;
  runs: { done: number; of: number };
  commissionedBy: string | null;
  /** `scored` false: a genome of the generation racing now, its numbers zero until the race ends. */
  scores: Array<{ genome: string; name: string; generation: number; mean: number; lo: number; hi: number; parents: string[]; scored?: boolean }>;
  promoted: Array<{ child: string; parent: string; diff: number; lo: number; hi: number }>;
  sealed: Interval | null;
  credits: number;
  startedAt: string;
  endedAt: string | null;
  /**
   * A commissioned voyage (Task 23) is stored at commissioning, before it
   * first sails: status `paused`, generation 0, no scores, its reason saying
   * it sails first; `startedAt` is set again when it first sails.
   *
   * The rest is written by the engine's voyages (Task 22) and optional only
   * so a view made before them still reads. `repo`: the arena's repo.
   * `reason`: why it paused or ended, or why it makes no champion claim.
   * `pausedAt`: when it last paused.
   */
  repo?: string;
  reason?: string | null;
  pausedAt?: string | null;
  /** When its last run finished; absent on a view made before it was kept, null before any run. */
  lastRunAt?: string | null;
  /**
   * The best kept genome of the last generation (a starter or a promoted child), or null.
   * `body`: its genome as Beagle bred it, so the roster can hire it (Task 23).
   */
  champion?: { genome: string; name: string; model: string; generation: number; parents: string[]; body?: Genome } | null;
  /** The champion against each seeded local agent on the sealed tasks: per-task differences, champion minus agent. */
  vsLocal?: Array<{ agent: string; name: string; diff: number; lo: number; hi: number }>;
  /** Whether the champion beat every seeded local agent on an unspent, unchanged sealed split (each `lo > 0`). */
  claim?: boolean;
  /** What the champion was not compared with: Claude agents never are, since voyages race local models only. */
  notCompared?: string;
  /** Sealed uses of the arena this voyage has spent: one per sealed race started, one cut short by a pause included. */
  sealedUsesSpent?: number;
  /** Set by the school's routes (Task 28): a commission not yet sailed (`voyageQueued`), shown as queued, not paused. */
  queued?: boolean;
  /**
   * Breeding that ran out of time (Dec 18): the generation being bred, how
   * many nights in a row it paused there on a timeout, and the night
   * (`nightOf`) of the last. Cleared once a breeding works.
   */
  timeoutPause?: { generation: number; nights: number; night: string };
}
/** A LoRA adapter that beat its base on a sealed set (ruling 25). */
export interface Graduate {
  id: string;
  model: ModelRef;
  base: string;
  loraId: string;
  /** Its genome v2 (Stage 3), when it was bred into the family tree. */
  genomeId?: string;
  /**
   * What it raced on the sealed tasks (Stage 5): `base` (generation 0 and the first line, as before),
   * or a bred child's parent adapter, its LoRA id. `baseSealed` and `vsBase` are then the parent's
   * score and the paired difference against the parent.
   */
  against?: 'base' | string;
  sealed: Interval;
  baseSealed: Interval;
  vsBase: { diff: number; lo: number; hi: number };
  examples: number;
  arenas: string[];
  at: string;
  agentId: string | null;
}

/**
 * One week of the two-week test's scorecard (GET /api/scorecard, and `npm run
 * scorecard`, from one reader: engine/market/scorecard.ts). `week` is its
 * Monday, local. Merged counts runs merged and not reverted; `unattended` the
 * merged ones run while he was away; `broken` the crashed and killed runs.
 * Credits are the runs' own plus the bids'.
 */
export interface ScorecardWeek {
  week: string;
  runs: number;
  merged: number;
  unattended: number;
  reverted: number;
  broken: number;
  credits: number;
  /** Credits over merged; null with no merge. */
  perMerge: number | null;
  /** Of the merged, those a local model (Ollama, MLX) did. */
  localMerged: number;
  /** localMerged over merged, 0 to 1; null with no merge. */
  localShare: number | null;
  /** Award rounds that drew a bid (job.awarded rows), and those that chose one. */
  rounds: number;
  awarded: number;
  /** awarded over rounds; null with no round that drew a bid. */
  awardRate: number | null;
  /** The week's commonest reasons runs failed (shared/scorecard.ts ReasonKind), the commonest first. */
  failures: Array<{ reason: string; n: number }>;
}

export interface ScorecardView {
  /** Oldest first. */
  weeks: ScorecardWeek[];
  /** When it was counted, ISO. */
  at: string;
}
