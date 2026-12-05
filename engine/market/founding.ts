/**
 * Firms founded from within (the breeding spec, section 2; Stage 7). The
 * treasury's daily tick asks `foundDue`, which founds at most one firm when
 * the rules in shared/founding.ts truly hold, and nothing otherwise.
 * `foundingView` is what it reads, in plain words too, for the dry run
 * (tools/founding.ts) as for the tick.
 *
 * - Spin-off: a working school-lineage agent with at least 5 finished runs
 *   on a tier, a smoothed pass rate there of 0.5 or more, no clawback in its
 *   last 10 merges and a line holding 2 graduated genomes, in an active firm
 *   with 250 credits, idle and holding no awarded job. It moves with its
 *   tower and floors to the new firm's quarter; its parent invests and the
 *   fund matches up to 50. The new firm holds first refusal on its line's
 *   graduates made in the 7 days after (`spinoffRefusal`, read by roster.ts).
 * - Charter: the week's unmet demand or one agent's hold on a tier; the
 *   best unhired graduate of the Institute whose screen covers that kind of
 *   job founds it, on the fund's capital alone. Never a Claude or API model.
 *
 * What is written, in one treasury write: the firm (`firms`, at 0 credits),
 * `firm.founded { firm, kind, founder, agent?, parent?, lineage?, genome?,
 * capital, signals, why, sentence, at }`, a charter's founder hired as a
 * city grant (`agent.hired`), then the capital (`invest` and `capital`
 * rows), so replay rebuilds the books exactly. Emitted as `firm.founded`.
 */
import {
  FOUNDING,
  capitalPlan,
  demandSignals,
  dissolutionSplit,
  dissolvedSentence,
  dissolvesOn,
  dormantSince,
  dormantWords,
  firmIdFor,
  firmNameFor,
  foundedSentence,
  kindWords,
  marketClock,
  mottoFor,
  signalWords,
  surnameOf,
  type CapitalPart,
  type DemandRead,
  type DemandRound,
  type DemandSignal,
  type DissolutionPart,
  type FoundingKind,
  type JobKind,
  type MarketClock,
} from '../../shared/founding.js';
import { localDay } from '../../shared/day.js';
import { smoothedPassRate } from '../../shared/market-rules.js';
import type { Agent, Firm, GenomeV2, Graduate, JobStatus, Tier } from '../../shared/types.js';
import { openDb } from '../db.js';
import { query, record } from '../ledger.js';
import { schoolSeeds } from '../school/hooks.js';
import { bidById, tierRecord } from './bids.js';
import { agent as storedAgent, DISSOLVED_REASON, dissolveFirm, firm, hireable, hireSeed, idleAgents, listAgents, listFirms, moveAgentTo, saveFoundedFirm, type RosterSeed } from './firms.js';
import { listJobs } from './jobs.js';
import { balances, bookCapital, bookDissolution, fundBalance, liveFirmIds, stakesOf, treasuryAnnounce, treasuryWrite, winningBid } from './treasury.js';
import { endTripsOf } from './trips.js';
import { subscribe } from '../events.js';

const DAY_MS = 24 * 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

export interface SpinoffCandidate {
  agentId: string;
  name: string;
  firmId: string;
  /** Its best tier and record there (finished runs, merges, smoothed rate), or null with no run. */
  tier: Tier | null;
  runs: number;
  merges: number;
  rate: number | null;
  /** Clawbacks among its last 10 merges. */
  clawbacks: number;
  /** Graduated genomes in its line, and the line's root genome. */
  graduated: number;
  lineage: string | null;
  parentBalance: number;
  idle: boolean;
  ok: boolean;
  /** Why it may or may not found, in words. */
  why: string;
}

export interface CharterFounder {
  seed: RosterSeed;
  graduate: Graduate;
  genomeId: string | null;
  fitness: number;
  /** The repos its screen and sealed race ran on. */
  repos: string[];
}

export type FoundingPlan =
  | { kind: 'spinoff'; name: string; candidate: SpinoffCandidate; capital: CapitalPart[] }
  | { kind: 'charter'; name: string; founder: CharterFounder; signal: DemandSignal; capital: CapitalPart[] };

export interface FoundingView {
  at: string;
  active: number;
  lastFoundedAt: string | null;
  fund: number;
  spinoff: SpinoffCandidate[];
  demand: DemandRead;
  founders: CharterFounder[];
  due: FoundingPlan | null;
  /** What each rule sees, in plain sentences, ending with what would happen. */
  lines: string[];
}

// ---------------------------------------------------------------- reading the school

function genomes(): GenomeV2[] {
  return (openDb().prepare('SELECT json FROM genomes').all() as Array<{ json: string }>).map((r) => JSON.parse(r.json) as GenomeV2);
}

function graduateRows(): Graduate[] {
  const out: Graduate[] = [];
  for (const r of openDb().prepare('SELECT json FROM graduates').all() as Array<{ json: string }>) {
    try {
      out.push(JSON.parse(r.json) as Graduate);
    } catch {
      // a row that cannot be read is left out, never guessed at
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** A graduate's genome: the one it names, else the one whose adapter is its LoRA. */
function genomeOf(g: Graduate, all: readonly GenomeV2[]): GenomeV2 | null {
  return (g.genomeId ? all.find((x) => x.id === g.genomeId) : undefined) ?? all.find((x) => x.adapter?.loraId === g.loraId) ?? null;
}

/** A genome's line: the genome trained from a base that it descends from by first parents. */
function rootOf(g: GenomeV2, byId: ReadonlyMap<string, GenomeV2>): string {
  let cur = g;
  for (let i = 0; i < 64; i++) {
    const p = cur.parents[0];
    const next = p && !p.startsWith('base:') ? byId.get(p) : undefined;
    if (!next) break;
    cur = next;
  }
  return cur.id;
}

/** Fitness for breeding (1.5): the screen gains along its line by first parents. */
function fitnessOf(g: GenomeV2, byId: ReadonlyMap<string, GenomeV2>): number {
  let sum = 0;
  let cur: GenomeV2 | undefined = g;
  for (let i = 0; cur && i < 64; i++) {
    if (cur.screen?.passed) sum += cur.screen.diff;
    const p: string | undefined = cur.parents[0];
    cur = p && !p.startsWith('base:') ? byId.get(p) : undefined;
  }
  return Math.round(sum * 1000) / 1000;
}

/** The graduated genomes of a line: those marked graduated, and those a graduate row names. */
function graduatedIn(root: string, all: readonly GenomeV2[], grads: readonly Graduate[]): number {
  const byId = new Map(all.map((g) => [g.id, g]));
  const ids = new Set<string>();
  for (const g of all) if (g.status === 'graduated' && rootOf(g, byId) === root) ids.add(g.id);
  for (const gr of grads) {
    const g = genomeOf(gr, all);
    if (g && rootOf(g, byId) === root) ids.add(g.id);
  }
  return ids.size;
}

/** The line an agent belongs to: its graduate row (by its model), its genome and that genome's root. */
function lineOfAgent(a: Agent, all: readonly GenomeV2[], grads: readonly Graduate[]): string | null {
  const byId = new Map(all.map((g) => [g.id, g]));
  const named = a.lineage.genomeId ? byId.get(a.lineage.genomeId) : undefined;
  const gr = grads.find((g) => g.model === a.model || g.agentId === a.id);
  const g = named ?? (gr ? genomeOf(gr, all) : null);
  return g ? rootOf(g, byId) : null;
}

/** The repos of the arenas a graduate raced on. */
function arenaRepos(ids: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const row = openDb().prepare('SELECT repo FROM arenas WHERE id = ?').get(id) as { repo: string } | undefined;
    if (row) out.add(row.repo);
  }
  return [...out];
}

// ---------------------------------------------------------------- reading the market

/** Every founding on record, oldest first. */
export function foundings(): Array<{ firmId: string; kind: FoundingKind; at: string; lineage: string | null }> {
  return query({ kind: 'firm.founded' }).flatMap((e) => {
    const d = e.data as { firm?: { id?: string }; kind?: FoundingKind; at?: string; lineage?: string | null };
    return d.firm?.id && d.kind ? [{ firmId: d.firm.id, kind: d.kind, at: d.at ?? e.at, lineage: d.lineage ?? null }] : [];
  });
}

/** The clawbacks among an agent's last `n` merged runs. */
function clawbacksInLastMerges(agentId: string, n: number): { merges: number; clawbacks: number } {
  const runs = openDb()
    .prepare(
      `SELECT id FROM runs WHERE json_extract(json, '$.agentId') = ? AND json_extract(json, '$.outcome') = 'merged'
       ORDER BY COALESCE(json_extract(json, '$.endedAt'), json_extract(json, '$.startedAt')) DESC LIMIT ?`,
    )
    .all(agentId, n) as Array<{ id: string }>;
  if (runs.length === 0) return { merges: 0, clawbacks: 0 };
  const marks = runs.map(() => '?').join(', ');
  const row = openDb().prepare(`SELECT COUNT(DISTINCT run_id) AS n FROM credits WHERE kind = 'clawback' AND run_id IN (${marks})`).get(...runs.map((r) => r.id)) as { n: number };
  return { merges: runs.length, clawbacks: Number(row.n) };
}

/** Whether an agent holds a job awarded to it that has not finished. */
function holdsAward(agentId: string): boolean {
  return listJobs({ status: 'awarded' }).some((j) => (j.awardedBid ? bidById(j.awardedBid)?.agentId === agentId : false));
}

/** The award rounds of the trailing window, as the demand signal reads them. */
function demandRounds(now: number): DemandRound[] {
  const from = iso(now - FOUNDING.charter.windowDays * DAY_MS - DAY_MS);
  const jobs = new Map<string, { repo: string; source: string }>();
  for (const r of openDb().prepare("SELECT id, json_extract(json, '$.repo') AS repo, json_extract(json, '$.source') AS source FROM jobs").all() as Array<{ id: string; repo: string; source: string }>) {
    jobs.set(r.id, { repo: r.repo, source: r.source });
  }
  return query({ kind: 'job.awarded', from }).flatMap((e) => {
    const d = e.data as { jobId?: string; tier?: Tier; chosen?: { agentId?: string } | null; noAwardRounds?: number; at?: string };
    const j = d.jobId ? jobs.get(d.jobId) : undefined;
    if (!d.jobId || !d.tier || !j) return [];
    return [{ jobId: d.jobId, tier: d.tier, repo: j.repo, source: j.source, at: d.at ?? e.at, agentId: d.chosen?.agentId ?? null, noAwardRounds: Number(d.noAwardRounds ?? 0) }];
  });
}

const CLAUDE_OR_API = /^(claude|anthropic):/;

function covers(f: CharterFounder, k: JobKind): boolean {
  if (!f.seed.bidsOn.includes(k.tier)) return false;
  if (k.repo) return f.repos.includes(k.repo);
  // No arena is a dependency or other source's work yet, so no screen covers one.
  if (k.source) return false;
  return true;
}

function nameTaken(): Set<string> {
  // Every firm ever stored stays: a bankrupt firm's name never returns, nor does one in use.
  return new Set(listFirms().map((f) => f.name));
}

function freeName(surname: string): { name: string; id: string } | null {
  const taken = nameTaken();
  const ids = new Set(listFirms().map((f) => f.id));
  for (;;) {
    const name = firmNameFor(surname, taken);
    if (!name) return null;
    const id = firmIdFor(name);
    if (!ids.has(id)) return { name, id };
    taken.add(name);
  }
}

/** What the founding rules see now, and the founding they would make, if any. */
export function foundingView(now: number = Date.now()): FoundingView {
  const lines: string[] = [];
  const firms = listFirms();
  const active = firms.filter((f) => f.status === 'active').length;
  const last = foundings().at(-1)?.at ?? null;
  const fund = fundBalance();
  const b = balances();
  const all = genomes();
  const grads = graduateRows();
  const byId = new Map(all.map((g) => [g.id, g]));

  // Spin-off.
  const spinoff: SpinoffCandidate[] = [];
  for (const a of listAgents()) {
    if (a.retired || a.lineage.origin !== 'school') continue;
    const f = firm(a.firmId);
    if (!f || f.status !== 'active') continue;
    // Its best tier: the highest smoothed rate among tiers with enough runs, else the tier with the most runs.
    const records = a.bidsOn.map((tier) => {
      const r = tierRecord(a.id, tier);
      return { tier, ...r, rate: smoothedPassRate(r.merges, r.runs) };
    });
    const enough = records.filter((r) => r.runs >= FOUNDING.spinoff.minRuns).sort((x, y) => y.rate - x.rate);
    const best = enough[0] ?? [...records].sort((x, y) => y.runs - x.runs)[0] ?? null;
    const claws = clawbacksInLastMerges(a.id, FOUNDING.spinoff.merges);
    const root = lineOfAgent(a, all, grads);
    const graduated = root ? graduatedIn(root, all, grads) : 0;
    const parentBalance = b[f.id] ?? 0;
    const idle = idleAgents(f.id).some((x) => x.id === a.id) && !holdsAward(a.id);
    const fails: string[] = [];
    if (!best || best.runs < FOUNDING.spinoff.minRuns) fails.push(`${best?.runs ?? 0} finished runs on its best tier, under ${FOUNDING.spinoff.minRuns}`);
    else if (best.rate < FOUNDING.spinoff.minRate) fails.push(`a smoothed pass rate of ${best.rate} on ${best.tier}, under ${FOUNDING.spinoff.minRate}`);
    if (claws.clawbacks > 0) fails.push(`${claws.clawbacks} clawbacks in its last ${claws.merges} merges`);
    if (graduated < FOUNDING.spinoff.minGraduated) fails.push(`its line holds ${graduated} graduated genomes, under ${FOUNDING.spinoff.minGraduated}`);
    if (parentBalance < FOUNDING.spinoff.parentMin) fails.push(`${f.name} holds ${parentBalance} credits, under ${FOUNDING.spinoff.parentMin}`);
    if (!idle) fails.push('it is at work');
    const ok = fails.length === 0;
    spinoff.push({
      agentId: a.id,
      name: a.name,
      firmId: f.id,
      tier: best?.tier ?? null,
      runs: best?.runs ?? 0,
      merges: best?.merges ?? 0,
      rate: best ? best.rate : null,
      clawbacks: claws.clawbacks,
      graduated,
      lineage: root,
      parentBalance,
      idle,
      ok,
      why: ok ? `${best!.merges} of ${best!.runs} ${best!.tier}-tier runs merged (a smoothed pass rate of ${best!.rate}), no clawback in its last ${claws.merges} merges, and its line holds ${graduated} graduates` : fails.join('; '),
    });
  }
  spinoff.sort((x, y) => Number(y.ok) - Number(x.ok) || (y.rate ?? 0) - (x.rate ?? 0) || x.agentId.localeCompare(y.agentId));

  // Charter.
  const demand = demandSignals(demandRounds(now), now);
  const seeds = schoolSeeds();
  const founders: CharterFounder[] = [];
  for (const g of grads) {
    const seed = seeds.find((s) => s.model === g.model);
    if (!seed || !hireable(seed.id) || CLAUDE_OR_API.test(seed.model)) continue;
    const genome = genomeOf(g, all);
    founders.push({ seed, graduate: g, genomeId: genome?.id ?? null, fitness: genome ? fitnessOf(genome, byId) : 0, repos: arenaRepos(g.arenas) });
  }
  founders.sort((x, y) => y.fitness - x.fitness || y.graduate.vsBase.diff - x.graduate.vsBase.diff || x.graduate.at.localeCompare(y.graduate.at));

  // What each rule sees, in words.
  const nameOf = (id: string) => storedAgent(id)?.name ?? id;
  lines.push(`Firms active: ${active} of at most ${FOUNDING.maxActive}. The city venture fund holds ${fund} credits.`);
  lines.push(last ? `The last founding was at ${last}.` : 'No firm has been founded from within yet.');
  if (spinoff.length === 0) lines.push('Spin-off: no school-lineage agent works in an active firm, so none can spin off.');
  for (const c of spinoff) lines.push(`Spin-off: ${c.name} of ${firm(c.firmId)?.name ?? c.firmId} ${c.ok ? 'could found' : 'cannot found'}: ${c.why}.`);
  if (demand.unmet.length === 0) lines.push(`Charter, unmet demand: no job ended a round with no award after ${FOUNDING.charter.minRounds} or more rounds this week.`);
  else lines.push(`Charter, unmet demand: the most of one kind is ${demand.unmet[0].jobs} ${kindWords(demand.unmet[0].of)} (it takes ${FOUNDING.charter.minJobs}).`);
  for (const s of demand.shares) lines.push(`Charter, competition: ${nameOf(s.agentId)} took ${Math.round(s.share * 1000) / 10}% of the ${s.awards} ${s.tier}-tier awards this week (over ${FOUNDING.charter.share * 100}% of at least ${FOUNDING.charter.minAwards} is a signal).`);
  if (demand.shares.length === 0) lines.push('Charter, competition: no award this week.');
  lines.push(founders.length === 0 ? 'Charter founders: no unhired graduate of the Institute.' : `Charter founders: ${founders.map((f) => `${f.seed.name} (fitness ${f.fitness}, raced on ${f.repos.join(', ') || 'no repo'})`).join('; ')}.`);

  // The founding the rules would make.
  let due: FoundingPlan | null = null;
  const blocked = active >= FOUNDING.maxActive ? `${active} firms are active, the most there may be` : last && now - Date.parse(last) < FOUNDING.everyDays * DAY_MS ? `a firm was founded under ${FOUNDING.everyDays} days ago` : null;
  if (!blocked) {
    for (const c of spinoff.filter((x) => x.ok)) {
      const parent = firm(c.firmId)!;
      const capital = capitalPlan('spinoff', fund, { id: parent.id, balance: c.parentBalance });
      const name = freeName(surnameOf(c.name));
      if (capital && name) {
        due = { kind: 'spinoff', name: name.name, candidate: c, capital };
        break;
      }
    }
    if (!due) {
      for (const signal of demand.met) {
        const founder = founders.find((f) => covers(f, signal.of));
        if (!founder) {
          lines.push(`Charter: ${signalWords(signal, nameOf)}, but no unhired graduate's screen covers ${kindWords(signal.of)}.`);
          continue;
        }
        const capital = capitalPlan('charter', fund, null);
        if (!capital) {
          lines.push(`Charter: ${signalWords(signal, nameOf)}, and ${founder.seed.name} could found it, but the fund holds ${fund} of the ${FOUNDING.capital} credits a charter needs, so it waits.`);
          break;
        }
        const name = freeName(surnameOf(founder.seed.name));
        if (name) due = { kind: 'charter', name: name.name, founder, signal, capital };
        break;
      }
    }
  }
  if (blocked) lines.push(`No founding now: ${blocked}.`);
  else if (due) lines.push(due.kind === 'spinoff' ? `Would found ${due.name}: ${due.candidate.name} spins off from ${firm(due.candidate.firmId)?.name}.` : `Would found ${due.name}: chartered around ${due.founder.seed.name}.`);
  else if (demand.met.length > 0) lines.push('No founding now: the demand signal holds, but no founder or no capital answers it, and no agent may spin off.');
  else lines.push('No founding now: no rule holds.');
  return { at: iso(now), active, lastFoundedAt: last, fund, spinoff, demand, founders, due, lines };
}

/**
 * The firm `spinoff` founded holding first refusal on a graduate made at
 * `graduateAt` whose line is `lineage`: one founded no more than 7 days
 * before it, while those 7 days last and the firm is active. Null otherwise.
 */
export function spinoffRefusal(lineage: string | null, graduateAt: string, now: number): string | null {
  if (!lineage) return null;
  const at = Date.parse(graduateAt);
  for (const f of foundings()) {
    if (f.kind !== 'spinoff' || f.lineage !== lineage) continue;
    const t = Date.parse(f.at);
    const until = t + FOUNDING.firstRefusalDays * DAY_MS;
    if (at >= t && at < until && now < until && firm(f.firmId)?.status === 'active') return f.firmId;
  }
  return null;
}

/** The line of a graduate (by its row): its genome's root, or null. */
export function lineOfGraduate(g: Graduate): string | null {
  const all = genomes();
  const genome = genomeOf(g, all);
  return genome ? rootOf(genome, new Map(all.map((x) => [x.id, x]))) : null;
}

/**
 * The daily tick's founding: the one `foundingView` says is due, made in one
 * treasury write, or nothing. Returns the new firm, or null.
 */
export function foundDue(now: number = Date.now()): Firm | null {
  const view = foundingView(now);
  const plan = view.due;
  if (!plan) return null;
  const at = iso(now);
  const id = firmIdFor(plan.name);
  return treasuryWrite(() => {
    if (plan.kind === 'spinoff') {
      const c = plan.candidate;
      const parent = firm(c.firmId)!;
      const f = saveFoundedFirm({ id, name: plan.name, root: parent.root, motto: mottoFor(storedAgent(c.agentId) ? specialtyOf(storedAgent(c.agentId)!) : 'tests', { merges: c.merges, runs: c.runs, tier: c.tier! }), balance: 0, status: 'active', negativeSince: null, bankruptAt: null, createdAt: at });
      const moved = moveAgentTo(c.agentId, id);
      if (!moved) throw new Error(`${c.name} could not move to ${plan.name}`);
      const why = c.why;
      const sentence = foundedSentence({ name: plan.name, kind: 'spinoff', founder: c.name, parent: parent.id, capital: plan.capital, why }, (x) => firm(x)?.name ?? x);
      const data = { firm: f, kind: 'spinoff' as const, founder: c.agentId, agent: moved, parent: parent.id, lineage: c.lineage, capital: plan.capital, signals: [], why, sentence, at };
      record('firm.founded', data);
      bookCapital(id, plan.capital, now);
      treasuryAnnounce('firm.founded', structuredClone(data));
      return firm(id);
    }
    const fo = plan.founder;
    const f = saveFoundedFirm({ id, name: plan.name, root: 'collegiate', motto: mottoFor(fo.seed.specialty), balance: 0, status: 'active', negativeSince: null, bankruptAt: null, createdAt: at });
    const why = signalWords(plan.signal, (x) => storedAgent(x)?.name ?? x);
    const sentence = foundedSentence({ name: plan.name, kind: 'charter', founder: fo.seed.name, capital: plan.capital, why }, (x) => firm(x)?.name ?? x);
    const data = { firm: f, kind: 'charter' as const, founder: fo.seed.id, genome: fo.genomeId, capital: plan.capital, signals: [plan.signal], why, sentence, at };
    record('firm.founded', data);
    const hired = hireSeed(id, fo.seed, new Date(now), { grant: { by: 'city', reason: `founder of ${plan.name}, chartered by the city` } });
    if (!hired) throw new Error(`${fo.seed.name} could not be hired into ${plan.name}`);
    bookCapital(id, plan.capital, now);
    treasuryAnnounce('firm.founded', structuredClone(data));
    treasuryAnnounce('agent.hired', { agent: hired });
    return firm(id);
  });
}

/** An agent's specialty, from its temperament ("specialist in tests"), for its new firm's motto. */
function specialtyOf(a: Agent): string {
  const m = /^specialist in (.+)$/.exec(a.temperament);
  return m ? m[1] : 'tests';
}

// ---------------------------------------------------------------- dormancy and dissolution (spec 2.4)

/** One firm's dormancy, as the rules in shared/founding.ts read it now. */
export interface Dormancy {
  firmId: string;
  name: string;
  status: Firm['status'];
  lastAwardAt: string | null;
  lastBidAt: string | null;
  /** Since when it is dormant, or null while it is not. */
  dormantSince: string | null;
  /** When it would dissolve, if it stays dormant; null while it is not dormant. */
  dissolvesOn: string | null;
  balance: number;
  /** True when the daily tick would dissolve it now. */
  due: boolean;
  /** Where its balance would go (or went), when it is dormant with a positive balance. */
  split: DissolutionPart[];
  /** In words, for the dry run. */
  line: string;
}

/** Each firm's last award: the latest `job.awarded` choosing its bid. */
function lastAwardAt(): Map<string, string> {
  const rows = openDb()
    .prepare(
      `SELECT json_extract(json, '$.chosen.firmId') AS firm, MAX(COALESCE(json_extract(json, '$.at'), at)) AS at
       FROM ledger WHERE kind = 'job.awarded' AND json_extract(json, '$.chosen.firmId') IS NOT NULL GROUP BY firm`,
    )
    .all() as Array<{ firm: string; at: string }>;
  return new Map(rows.map((r) => [r.firm, r.at]));
}

/** Every bid's firm and time. */
function bidTimes(): Array<{ firm: string; at: string }> {
  return openDb().prepare("SELECT json_extract(json, '$.bid.firmId') AS firm, json_extract(json, '$.bid.at') AS at FROM bids").all() as Array<{ firm: string; at: string }>;
}

/** A job's statuses while the firm that won it still has work on it: awarded, running, inspected, shipping, or its PR waiting. */
const AT_WORK: JobStatus[] = ['awarded', 'running', 'inspecting', 'shipping', 'waiting'];

/** Whether a firm has a run live or holds a job it won that is not finished (its PR still open, say): it is never dissolved mid-work. */
function atWork(firmId: string, live: ReadonlySet<string>): boolean {
  if (live.has(firmId)) return true;
  return AT_WORK.some((status) => listJobs({ status }).some((j) => winningBid(j)?.firmId === firmId));
}

const live = (id: string) => firm(id)?.status === 'active';
/** The local day of a moment, as the screens and the report reckon days. */
const day = (at: string) => localDay(Date.parse(at));

/** Every firm's dormancy now (2.4): derived from its awards and bids, no switch. */
export function dormancy(now: number = Date.now()): { market: MarketClock; firms: Dormancy[] } {
  const awards = lastAwardAt();
  const bids = bidTimes();
  const lastBid = new Map<string, string>();
  for (const b of bids) if (b.firm && b.at && (lastBid.get(b.firm) ?? '') < b.at) lastBid.set(b.firm, b.at);
  const market = marketClock(bids.map((b) => Date.parse(b.at)), now);
  const bal = balances();
  const working = liveFirmIds();
  const out: Dormancy[] = [];
  for (const f of listFirms()) {
    const lastAward = awards.get(f.id) ?? null;
    const lastBidAt = lastBid.get(f.id) ?? null;
    const since = dormantSince({ status: f.status, createdAt: f.createdAt, lastAwardAt: lastAward, lastBidAt }, now, market);
    const on = since ? dissolvesOn(since) : null;
    const balance = bal[f.id] ?? f.balance;
    const split = since && balance > 0 ? dissolutionSplit(balance, stakesOf(f.id), live) : [];
    const ripe = on !== null && Date.parse(on) <= now;
    const busy = ripe && atWork(f.id, working);
    const due = ripe && balance > 0 && !busy;
    let line: string;
    if (f.status === 'bankrupt') line = `${f.name}: bankrupt, so never dormant.`;
    else if (f.status === 'dissolved') line = `${f.name}: dissolved${f.dissolvedAt ? ` on ${day(f.dissolvedAt)}` : ''}.`;
    else if (!since) {
      const seen = [lastAward ? `last award ${day(lastAward)}` : 'no award yet', lastBidAt ? `last bid ${day(lastBidAt)}` : 'no bid yet'].join(', ');
      line = market.quiet ? `${f.name}: active (${seen}); the market is quiet, so no firm is judged.` : `${f.name}: active (${seen}).`;
    } else {
      const where = split.length ? ` Its ${balance} credits would go ${split.map((p) => `${p.amount} to ${p.to === 'fund' ? 'the city venture fund' : (firm(p.to)?.name ?? p.to)}${p.part === 'stake' ? ' for its stake' : ''}`).join(', ')}.` : ` Its balance is ${balance}, so it would stay dormant and not dissolve.`;
      const wait = busy ? ' It holds work, so it waits for that to end.' : '';
      line = `${f.name}: ${dormantWords(since, now)}${due ? ' It would dissolve now.' : ` It would dissolve on ${day(on!)}.`}${where}${wait}`;
    }
    out.push({ firmId: f.id, name: f.name, status: f.status, lastAwardAt: lastAward, lastBidAt, dormantSince: since, dissolvesOn: on, balance, due, split, line });
  }
  return { market, firms: out };
}

/**
 * The daily tick's dissolutions (2.4): each firm dormant 30 days with a
 * positive balance, in one treasury write each: the firm `dissolved`, its
 * agents retired (a school agent back on the Institute's roster, its tower
 * held dark; any other leaves with the firm, its tower dark and for sale),
 * `firm.dissolved { firm, firmId, dormantSince, balance, split, returned,
 * left, sentence, at }`, then the payout as `wind-up` rows (stakes repaid
 * pro rata, the rest to the fund), so replay rebuilds the books exactly.
 * Emitted as `firm.dissolved`. Returns the firms dissolved.
 */
export function dissolveDue(now: number = Date.now()): Firm[] {
  const done: Firm[] = [];
  for (const d of dormancy(now).firms.filter((x) => x.due)) {
    const f = treasuryWrite(() => {
      const agents = listAgents(d.firmId).filter((a) => !a.retired);
      const balance = balances()[d.firmId] ?? 0;
      if (!(balance > 0)) return null;
      const split = dissolutionSplit(balance, stakesOf(d.firmId), live);
      const gone = dissolveFirm(d.firmId, new Date(now));
      if (!gone) return null;
      // Its people's trips end, as a bankruptcy's do: no agent back on the roster is still on its way somewhere.
      endTripsOf({ firmId: gone.id }, DISSOLVED_REASON, now, treasuryAnnounce);
      const returned = agents.filter((a) => a.lineage.origin === 'school');
      const left = agents.filter((a) => a.lineage.origin !== 'school');
      const sentence = dissolvedSentence({ name: gone.name, dormantSince: d.dormantSince!, balance, split, returned: returned.map((a) => a.name), left: left.map((a) => a.name) }, (x) => firm(x)?.name ?? x);
      const data = { firm: gone, firmId: gone.id, dormantSince: d.dormantSince, balance, split, returned: returned.map((a) => a.id), left: left.map((a) => a.id), sentence, at: iso(now) };
      record('firm.dissolved', data);
      bookDissolution(gone.id, split, now);
      treasuryAnnounce('firm.dissolved', structuredClone(data));
      return firm(gone.id);
    });
    if (f) done.push(f);
  }
  return done;
}

const DORMANCY_TTL_MS = 60_000;
let cached: { db: object; at: number; view: ReturnType<typeof dormancy> } | null = null;
let watching = false;

/**
 * `dormancy(Date.now())` for the screens' routes, kept for up to a minute
 * (it reads every award and every bid). A bid, an award, a founding or a
 * dissolution reads it afresh; so does another database (a test's home).
 */
export function dormancyNow(): ReturnType<typeof dormancy> {
  if (!watching) {
    watching = true;
    const fresh = new Set(['bid.placed', 'job.awarded', 'firm.founded', 'firm.dissolved']);
    subscribe((e) => {
      if (fresh.has(e.type)) cached = null;
    });
  }
  const db = openDb();
  const now = Date.now();
  if (cached && cached.db === db && now - cached.at < DORMANCY_TTL_MS) return cached.view;
  const view = dormancy(now);
  cached = { db, at: now, view };
  return view;
}
