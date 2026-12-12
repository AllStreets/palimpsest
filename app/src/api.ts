import type {
  AgentDetail,
  Audit,
  AuditView,
  Brief,
  BriefAction,
  BriefItem,
  Milestone,
  Tour,
  CreditEntries,
  District,
  FirmDetail,
  FirmView,
  InspectionView,
  Job,
  JobDetail,
  JobStatus,
  LiveView,
  ManualJobBody,
  ProviderUsage,
  Quarter,
  Repo,
  RepoChecks,
  ReportView,
  RunDetail,
  RunLogLine,
  Settings,
  Tier,
  TreasuryView,
  ScorecardView,
  UsageReading,
  VoyageView,
  Agreement,
  ArenaInfo,
  DataMix,
  GateState,
  Graduate,
  Grant,
  NetCard,
  NetName,
  NetVersion,
  SchoolSettings,
  TrainState,
  WorkKind,
} from '../../shared/types.js';
import { weekOf } from '../../shared/tour.js';
import type { EconomyOptionsView } from '../../shared/economy.js';

/** What `GET /api/school/campus` answers (engine/school/campus.ts): where the campus stands, once the engine has taken its plot. */
export interface CampusView {
  origin: { x: number; z: number } | null;
  slot: number | null;
  live: { voyage: boolean; nets: boolean; lora: boolean };
  /** The voyage sailing or paused now (the library's reading room lights by it, Task 37), else null. */
  voyage: VoyageView | null;
  voyageRepo: string | null;
}

/** Whether the trainer can run on this Mac, and if not why (engine/school/trainer-env.ts), never naming its Python. */
export interface TrainerView {
  ready: boolean;
  reason: string | null;
  arch: string | null;
  mlx: string | null;
  mlxLm: string | null;
  pinned: boolean;
}

/**
 * What `GET /api/school` answers (engine/school/api.ts): the school whole, every field scrubbed. A voyage's
 * `queued` is true for a commission not yet sailed (paused at generation 0 with no scores), shown as queued.
 */
export interface SchoolView {
  settings: SchoolSettings;
  gate: { light: GateState; heavy: GateState };
  trainer: TrainerView;
  nets: NetCard[];
  agreements: Agreement[];
  grants: Grant[];
  /** The master's agreement on each grant's own repo, agreement(kind, repo), one per grant. */
  grantAgreements: Agreement[];
  arenas: ArenaInfo[];
  /** Arena builds he asked for that the engine refused as they started, newest first, with the reason. */
  arenaRefusals: Array<{ repo: string; kind: 'planted' | 'past'; reason: string; at: string }>;
  voyages: VoyageView[];
  graduates: Graduate[];
  trains: TrainState[];
  /** Seconds the school trained over the last seven days, every train counted: the engine's figure, the treasury's own. */
  trainedSeconds: number;
  lora: {
    /** The examples the trainer would use (the same count it checks against `needs`). */
    examples: number;
    needs: number;
    verified: number | null;
    skipped: Record<'sealed' | 'secret' | 'too-large' | 'too-long' | 'not-unique' | 'no-edit', number>;
    /** What the examples are (Dec 5): by kind, the changes split into parts and those parts, and the copies dropped; null or absent before a build that counted them. */
    mix?: { source: number; tests: number; explore?: number; lesson?: number; splitChanges: number; parts: number; duplicates: number } | null;
    /** Where the examples came from (Stage 6): verified changes and local passes; null or absent before a build that counted them. */
    sources?: DataMix | null;
    readAt: string | null;
    stale: boolean;
    counts: Record<string, { city: number; pr: number; commit: number }>;
    baseReady: boolean;
    /** His last click on the download: running, or how it ended; null before any since the engine started. */
    download: { running: boolean; status: 'ready' | 'failed' | null; reason: string | null } | null;
    /** A trained adapter the Institute will not race again on its own until he asks, or null. */
    held: { loraId: string; reason: string } | null;
    /** The newest LoRA on base A: its steps saved of its whole, its best checkpoint, its last sealed race; null before any. */
    latest: {
      id: string;
      status: 'training' | 'paused' | 'trained' | 'failed';
      reason: string | null;
      iters: number;
      saved: number;
      best: { step: number; valLoss: number } | null;
      lastLoss: { step: number; loss: number } | null;
      evaluation: { loraId: string; at: string; status: 'passed' | 'failed' | 'stopped' | 'inconclusive' | 'partial'; reason: string | null; vsBase: { diff: number; lo: number; hi: number } | null; tasks: number; graduate: string | null; against?: string } | null;
    } | null;
  };
  /** The local model server: up (and the adapter it serves) or down. */
  server: { up: boolean; adapterId: string | null };
  /** The school's bases, each on disk or not. */
  bases: Array<{ id: string; label: string; repo: string; licence: string; onDisk: boolean; downloading: boolean }>;
  /** The family tree: every genome bred on a base, with its generation and status. */
  family: { genomes: Array<{ id: string; name: string; generation: number; base: string; status: string; loraId: string | null; mix?: DataMix | null }> };
}

/** A net's page: its card and every version it has trained, without weights paths. */
export type NetDetail = NetCard & { versions: Array<Omit<NetVersion, 'path'>> };

/** A failed engine call: the HTTP status plus the engine's readable message. */
export class ApiError extends Error {
  status: number;
  kind: string | null;

  constructor(status: number, message: string, kind: string | null) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

export type AvailableRepo = Pick<Repo, 'fullName' | 'private' | 'description' | 'language' | 'defaultBranch'>;

export interface Health {
  ok: boolean;
  version: string;
  stopped: boolean;
  /** True while the engine drains for a restart (no new run starts). */
  draining?: boolean;
}

export interface UsageState {
  reading: UsageReading | null;
  stale: boolean;
  hookInstalled: boolean;
  /** Both windows as they stand now, whole: the figure the brief and the treasury show too. Null when the treasury cannot be read. */
  now?: { fiveHour: number | null; sevenDay: number | null } | null;
}

/**
 * An event from GET /api/events: a repo's connect, analysis steps, result,
 * patch or disconnect, or the kill switch. One more comes from the client
 * itself: `engine.reconnected`, when the stream comes back after dropping,
 * since anything sent while it was down was missed.
 */
export interface EngineEvent {
  type: string;
  data: unknown;
}

const EVENT_TYPES = [
  'repo.connected',
  'repo.analyzing',
  'repo.analyzed',
  'repo.error',
  'repo.patched',
  'repo.disconnected',
  'engine.stopped',
  'engine.resumed',
  // Dec 2: the drain for a restart set, cleared or lifted by its own time.
  'engine.drain',
  // The market (Task 20): everything the engine emits about jobs, runs, floors, firms and the city.
  'job.posted',
  'job.proposed',
  'job.changed',
  'job.awarded',
  'bid.placed',
  'bid.satOut',
  'run.started',
  'run.stage',
  'run.progress',
  'run.log',
  'run.ended',
  'inspection.done',
  'site.changed',
  'floor.laid',
  'floor.lit',
  'floor.removed',
  'floor.scarred',
  'merge.detected',
  'merge.reverted',
  'repo.halted',
  'repo.resumed',
  'firm.bankrupt',
  'tower.sold',
  'agent.hired',
  // Stage 7: a firm founded from within; its quarter stands on the next plot.
  'firm.founded',
  // Spec 2.4: a firm dormant 30 days dissolved itself; its quarter goes dark.
  'firm.dissolved',
  'agent.retired',
  'trip.started',
  'trip.ended',
  'report.written',
  // Phase 3: the audits, the brief and the milestones.
  'audit.started',
  'audit.stage',
  'audit.ended',
  'brief.action',
  // Dec 1: his maintenance fix PRs read again (engine/fix-prs.ts).
  'brief.fixprs',
  'milestone.reached',
  'milestone.changed',
  // Phase 4: the school's training and its nets (the observatory opens while the nets train, Task 36).
  'train.started',
  'train.paused',
  'train.ended',
  // Dec 4: a live train's steps and saves, a sealed race's model calls and a LoRA's checkpoints, for the school's map.
  'train.progress',
  'train.saved',
  'race.call',
  // Dec 5: each run a sealed race or a screen scored, so the race ring moves per run.
  'race.task',
  'lora.checkpoint',
  'net.trained',
  'net.promoted',
  // Phase 4: the voyages and the graduates (the library's reading room lights while a voyage sails, Task 37).
  'voyage.started',
  'voyage.commissioned',
  'voyage.generation',
  'voyage.ended',
  'graduate.made',
  'arena.refused',
  // Phase 4 (Task 28): his autonomy, asked, granted, declined, suspended, revoked and acted on.
  'autonomy.asked',
  'autonomy.granted',
  'autonomy.declined',
  'autonomy.suspended',
  'autonomy.revoked',
  'autonomy.acted',
];

/** What the settings page may change (the engine checks every value again). */
export type SettingsPatch = Partial<
  Pick<Settings, 'quality' | 'dayCapPct' | 'nightCapPct' | 'claudeConcurrency' | 'localConcurrency' | 'bidWindowSec' | 'hardStopPct' | 'keepAwake' | 'ollamaHost' | 'auditOnConnect' | 'auditModel' | 'auditMaxCredits' | 'pricingHints'>
> & { todayCapPct?: null } & { anthropicApi?: Partial<Settings['anthropicApi']> } & {
  /** The school's settings he may change (Phase 4); `trainNowUntil` and the base model's are the engine's own. */
  school?: Partial<Pick<SchoolSettings, 'enabled' | 'window' | 'idleMinutes' | 'allowLowPower' | 'claudeCreditsPerDay' | 'designer' | 'understudy' | 'commitsAsWork'>>;
};

/** What a repo patch may carry (the engine checks every value again). */
export type RepoPatchBody = Partial<Pick<Repo, 'pushMode' | 'root' | 'market' | 'label' | 'dependencyJobs'>> & { checks?: Partial<RepoChecks> };

async function request<T>(method: string, path: string, body?: unknown, as: 'json' | 'text' = 'json', signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['x-palimpsest'] = '1';
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  const text = await res.text();
  if (!res.ok) {
    // Error bodies are usually JSON from the engine, but a proxy or crash can send plain text.
    let err: { error?: string; kind?: string } = {};
    try {
      err = (text ? JSON.parse(text) : {}) as typeof err;
    } catch {
      err = { error: text.trim() || undefined };
    }
    throw new ApiError(res.status, err.error ?? `${method} ${path} failed with ${res.status}`, err.kind ?? null);
  }
  if (as === 'text') return text as T;
  return (text ? JSON.parse(text) : null) as T;
}

/** `?a=1&b=2` from the values that are set, or nothing. */
function queryOf(params: Record<string, string | number | undefined>): string {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
  return q ? `?${q}` : '';
}

const enc = encodeURIComponent;

function repoPath(fullName: string, action?: string): string {
  const [owner, name] = fullName.split('/');
  const base = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  return action ? `${base}/${action}` : base;
}

function autonomyPath(kind: WorkKind, fullName: string, move: 'grant' | 'decline' | 'revoke'): string {
  const [owner, name] = fullName.split('/');
  return `/api/autonomy/${enc(kind)}/${enc(owner)}/${enc(name ?? '')}/${move}`;
}

/** Client for the engine's routes. Every write sends `x-palimpsest: 1`. */
export const api = {
  health: () => request<Health>('GET', '/api/health'),
  available: () => request<AvailableRepo[]>('GET', '/api/repos/available'),
  repos: () => request<Repo[]>('GET', '/api/repos'),
  city: () => request<District[]>('GET', '/api/city'),
  usage: () => request<UsageState>('GET', '/api/usage'),
  installHook: () => request<{ hookInstalled: boolean }>('POST', '/api/usage/hook/install'),
  uninstallHook: () => request<{ hookInstalled: boolean }>('POST', '/api/usage/hook/uninstall'),
  /** The kill switch: creates (on) or removes (off) the engine's stop file. */
  stop: (on: boolean) => request<{ stopped: boolean }>('POST', '/api/stop', { on }),
  settings: () => request<Settings>('GET', '/api/settings'),
  patchSettings: (patch: SettingsPatch) => request<Settings>('PATCH', '/api/settings', patch),
  connect: (fullName: string) => request<Repo>('POST', repoPath(fullName, 'connect')),
  disconnect: (fullName: string) => request<{ ok: boolean }>('POST', repoPath(fullName, 'disconnect')),
  analyze: (fullName: string) => request<{ ok: boolean }>('POST', repoPath(fullName, 'analyze')),
  patchRepo: (fullName: string, patch: RepoPatchBody) => request<Repo>('PATCH', repoPath(fullName), patch),
  /** Clears a repo's halt and strikes; its halted jobs go back to the board (a waiting one stays waiting). */
  resumeRepo: (fullName: string) => request<Repo>('POST', repoPath(fullName, 'resume')),

  // ------------------------------------------------------------ the market
  jobs: (f: { status?: JobStatus; repo?: string } = {}) => request<Job[]>('GET', `/api/jobs${queryOf(f)}`),
  job: (id: string, signal?: AbortSignal) => request<JobDetail>('GET', `/api/jobs/${enc(id)}`, undefined, 'json', signal),
  postJob: (body: ManualJobBody) => request<Job>('POST', '/api/jobs', body),
  withdrawJob: (id: string) => request<Job>('POST', `/api/jobs/${enc(id)}/withdraw`),
  repostJob: (id: string) => request<Job>('POST', `/api/jobs/${enc(id)}/repost`),
  acceptJob: (id: string) => request<Job>('POST', `/api/jobs/${enc(id)}/accept`),
  dismissJob: (id: string) => request<Job>('POST', `/api/jobs/${enc(id)}/dismiss`),
  /** A merged or dismissed proposal (or harness job) back on the board as a new proposed job; 409 with the reason otherwise. */
  proposeAgain: (id: string) => request<Job>('POST', `/api/jobs/${enc(id)}/propose-again`),
  /** Resumes one halted job (a waiting one goes back to waiting, any other to open). */
  resumeJob: (id: string) => request<Job>('POST', `/api/jobs/${enc(id)}/resume`),
  setJobTier: (id: string, tier: Tier) => request<Job>('PATCH', `/api/jobs/${enc(id)}`, { tier }),
  /** His edit of a proposed or open job's scope and acceptance; a refused glob answers 409 with the reason. */
  setJobScope: (id: string, patch: { scope?: string[]; acceptance?: string[] }) => request<Job>('PATCH', `/api/jobs/${enc(id)}`, patch),
  /** The repo's audits, newest first, without the page. */
  audits: (repo?: string) => request<Omit<Audit, 'markdownPath'>[]>('GET', `/api/audits${queryOf({ repo })}`),
  audit: (id: string, signal?: AbortSignal) => request<AuditView>('GET', `/api/audits/${enc(id)}`, undefined, 'json', signal),
  /** Queues an audit on demand; 409 when one is waiting or under way. */
  startAudit: (owner: string, name: string) => request<Omit<Audit, 'markdownPath'>>('POST', `/api/repos/${enc(owner)}/${enc(name)}/audit`),
  killAudit: (id: string) => request<{ ok: boolean }>('POST', `/api/audits/${enc(id)}/kill`),
  /** The brief as it stands; records nothing. */
  brief: () => request<Brief>('GET', '/api/brief'),
  /** The brief when he opens the app: the first open of a day is recorded. */
  openBrief: () => request<Brief>('POST', '/api/brief/open'),
  briefAct: (itemId: string, action: BriefAction, body: { tier?: Tier; pct?: number } = {}) =>
    request<{ item: BriefItem; result: unknown }>('POST', `/api/brief/items/${enc(itemId)}/${enc(action)}`, body),
  milestones: (active = false) => request<Milestone[]>('GET', `/api/milestones${active ? '?active=1' : ''}`),
  /** The university's plot (Phase 4): its origin and slot, null until the engine has taken it, and what is under way there. */
  campus: () => request<CampusView>('GET', '/api/school/campus'),
  // ------------------------------------------------------------ the school (Phase 4 Task 28)
  /** The school whole: settings, the gate, the trainer, the nets, agreements, grants, arenas, voyages, graduates, trains and the LoRA's count. */
  school: () => request<SchoolView>('GET', '/api/school'),
  net: (net: NetName) => request<NetDetail>('GET', `/api/school/nets/${enc(net)}`),
  voyage: (id: string) => request<VoyageView>('GET', `/api/school/voyages/${enc(id)}`),
  graduate: (id: string) => request<Graduate>('GET', `/api/school/graduates/${enc(id)}`),
  /** "Train now": opens the window for three hours; 409 with the reason on battery. */
  trainNow: () => request<{ until: string }>('POST', '/api/school/train-now'),
  stopTrainNow: () => request<{ until: null }>('DELETE', '/api/school/train-now'),
  /** His click, the only way the base model is downloaded: 202 while it comes down. */
  downloadBase: () => request<{ status: 'ready' | 'downloading' }>('POST', '/api/school/download-base'),
  /** His ask that a held adapter be raced again at the next night window. */
  raceAgain: (loraId: string) => request<{ loraId: string; askedAt: string | null }>('POST', `/api/school/lora/${encodeURIComponent(loraId)}/race`),
  /** Builds an arena from a market-on repo with a test command; 409 with the reason otherwise. */
  buildArena: (fullName: string, kind: 'planted' | 'past') => request<{ repo: string; kind: string; status: 'building' }>('POST', `/api/school/arenas/${fullName.split('/').map(enc).join('/')}`, { kind }),
  /** His grant from the open ask, or with `fromSettings` for a pair revoked or suspended; 409 with the reason otherwise. */
  grant: (kind: WorkKind, fullName: string, o: { fromSettings?: boolean } = {}) => request<Grant>('POST', autonomyPath(kind, fullName, 'grant'), o.fromSettings ? { fromSettings: true } : undefined),
  decline: (kind: WorkKind, fullName: string) => request<Grant>('POST', autonomyPath(kind, fullName, 'decline')),
  revoke: (kind: WorkKind, fullName: string) => request<Grant>('POST', autonomyPath(kind, fullName, 'revoke')),
  /** The tour of a week (a Monday, YYYY-MM-DD); without one, the week that holds today, named by its Monday here. */
  tour: (week: string = weekOf(Date.now()).week) => request<Tour | null>('GET', `/api/tour${queryOf({ week })}`),
  firms: () => request<FirmView[]>('GET', '/api/firms'),
  firm: (id: string) => request<FirmDetail>('GET', `/api/firms/${enc(id)}`),
  agent: (id: string) => request<AgentDetail>('GET', `/api/agents/${enc(id)}`),
  run: (id: string) => request<RunDetail>('GET', `/api/runs/${enc(id)}`),
  /** The log lines after the first `since` of them. */
  runLog: (id: string, since = 0) => request<RunLogLine[]>('GET', `/api/runs/${enc(id)}/log?since=${since}`),
  runDiff: (id: string) => request<string>('GET', `/api/runs/${enc(id)}/diff`, undefined, 'text'),
  killRun: (id: string) => request<{ ok: boolean }>('POST', `/api/runs/${enc(id)}/kill`),
  inspection: (id: string) => request<InspectionView>('GET', `/api/inspections/${enc(id)}`),
  /** The URL of an inspection's screenshot, for an <img>. */
  shotUrl: (inspectionId: string, route: string, which: 'before' | 'after') => `/api/inspections/${enc(inspectionId)}/shot/${enc(route)}/${which}`,
  treasury: () => request<TreasuryView>('GET', '/api/treasury'),
  resumeStale: () => request<TreasuryView>('POST', '/api/treasury/resume-stale'),
  /** The two-week test's scorecard, a row a week, oldest first (engine/market/scorecard.ts, the same reader as npm run scorecard). */
  scorecard: () => request<ScorecardView>('GET', '/api/scorecard'),
  /** Stage 8: every award rule against every pay rule replayed since Dec 1, and the tier proposals with pricing hints on (engine/market/economy-options.ts). */
  economy: () => request<EconomyOptionsView>('GET', '/api/economy'),
  /** The credits entries behind a row of the treasury's spend tables: a firm's (or 'city') or a model's, today or this week. */
  credits: (q: { period: 'today' | 'week'; firm?: string; model?: string; kind?: string }) => request<CreditEntries>('GET', `/api/treasury/credits${queryOf(q)}`),
  /** A day's report, or the newest with `'latest'`. */
  report: (day: string) => request<ReportView>('GET', `/api/report/${enc(day)}`),
  providers: () => request<ProviderUsage[]>('GET', '/api/providers'),
  /** Whether a key is stored, and nothing more: the engine never sends the key. */
  apiKeySet: () => request<{ set: boolean }>('GET', '/api/providers/anthropic/key'),
  /** Stores the Anthropic API key in his keychain; the engine never sends it back. */
  setApiKey: (key: string) => request<{ ok: boolean }>('POST', '/api/providers/anthropic/key', { key }),
  removeApiKey: () => request<{ ok: boolean }>('DELETE', '/api/providers/anthropic/key'),
  quarters: () => request<Quarter[]>('GET', '/api/quarters'),
  live: () => request<LiveView>('GET', '/api/live'),

  /** Subscribes to the engine's event stream. Returns a function that closes it. */
  events(onEvent: (e: EngineEvent) => void): () => void {
    const source = new EventSource('/api/events');
    // EventSource reconnects by itself after an error; events sent meanwhile are lost, so say so once it is back.
    let dropped = false;
    source.onerror = () => {
      dropped = true;
    };
    source.onopen = () => {
      if (!dropped) return;
      dropped = false;
      onEvent({ type: 'engine.reconnected', data: null });
    };
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (msg) => {
        onEvent({ type, data: JSON.parse((msg as MessageEvent<string>).data) as unknown });
      });
    }
    return () => source.close();
  },
};
