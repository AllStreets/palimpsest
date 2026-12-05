/**
 * Firms founded from within (the breeding spec, section 2; Stage 7): the
 * rules, with no database. engine/market/founding.ts reads the market into
 * them and acts on what they decide; tools/founding.ts prints them.
 *
 * - Spin-off from success (2.1): a school-lineage agent with a record on a
 *   tier leaves its firm to found its own; the parent invests.
 * - Charter from unmet demand (2.1): jobs of one kind that no one takes, or
 *   one agent taking most of a tier, charter a firm around the best bred
 *   genome that covers that kind. Never a Claude firm.
 * - Capital that is not invented (2.2): the parent's stake and the city's
 *   venture fund, which is filled only by money already moving to the city.
 * - Names (2.3): the founder's surname and a craft word, from a fixed list.
 */
import { localDay } from './day.js';
import type { Tier } from './types.js';

export const FOUNDING = {
  /** At most one founding in this many days. */
  everyDays: 7,
  /** At most this many active firms. */
  maxActive: 8,
  /** A new firm's capital: half of START_BALANCE. */
  capital: 150,
  spinoff: {
    /** Finished market runs on a tier the agent needs. */
    minRuns: 5,
    /** Its smoothed pass rate there, (merges + 1) / (runs + 2). */
    minRate: 0.5,
    /** No clawback in this many of its last merges. */
    merges: 10,
    /** Graduated genomes its line must hold. */
    minGraduated: 2,
    /** What the parent firm must hold. */
    parentMin: 250,
    /** The most the venture fund puts into a spin-off (the parent puts the rest, 100 to 150). */
    fundMatchMax: 50,
  },
  charter: {
    windowDays: 7,
    /** Jobs of one kind that ended a round with no award... */
    minJobs: 6,
    /** ...after at least this many rounds. */
    minRounds: 3,
    /** One agent above this share of a tier's awards is no competition. */
    share: 0.6,
    /** A share is read only over at least this many awards on the tier: one award in a week is no market. */
    minAwards: 5,
  },
  /** A spin-off's first refusal on its line's next graduates, in days. */
  firstRefusalDays: 7,
} as const;

export const FUND = {
  /**
   * The levy on every advance and pay into the venture fund (2.2: 3%, "can
   * start at 2%"). Off until Connor says: it cuts every firm's margin. When
   * on, it never takes a firm's take on a run below that run's cost.
   */
  levy: 0,
  /** An investor's dividend: this share of the founded firm's pay. */
  dividendShare: 0.2,
  /** Dividends stop once an investor has this multiple of its stake back. */
  returnMultiple: 1.5,
} as const;

/** The city's trade vocabulary (2.3), in the order names are taken. */
export const CRAFT_WORDS = ['Plumb', 'Lintel', 'Corbel', 'Truss', 'Gauge', 'Trowel', 'Keystone', 'Mortar', 'Fathom', 'Quoin'] as const;

export type FoundingKind = 'spinoff' | 'charter';

const MICRO = 1_000_000;
const toMicro = (x: number): number => Math.round(x * MICRO);
const fromMicro = (m: number): number => m / MICRO;

/** The last word of a name: "Ada Quarry II" is "Quarry". */
export function surnameOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => !/^[IVX]+$/.test(w) && !/^\d+$/.test(w));
  return words.at(-1) ?? name.trim();
}

/**
 * The first free name (2.3): `<Surname> & <Craft>` for each craft word in
 * order, then `<Craft> Works`. `taken` holds every name in use and every
 * name a bankrupt firm ever had. Null when all twenty are taken.
 */
export function firmNameFor(surname: string, taken: ReadonlySet<string>): string | null {
  const low = new Set([...taken].map((n) => n.toLowerCase()));
  const list = [...CRAFT_WORDS.map((c) => `${surname} & ${c}`), ...CRAFT_WORDS.map((c) => `${c} Works`)];
  return list.find((n) => !low.has(n.toLowerCase())) ?? null;
}

/** A firm id from its name: "Hale & Lintel" is "hale-lintel". */
export function firmIdFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'firm';
}

const MOTTOS: Record<string, string> = {
  tests: 'Tests first, and only tests.',
  docs: 'Said plainly, then written down.',
  UI: 'What he sees is what we build.',
  refactor: 'Same house, better bones.',
  migration: 'Moved whole, nothing dropped.',
  performance: 'Faster, and measured so.',
  'bug fixes': 'Find the fault, then fix it.',
};

/** A new firm's motto (2.3), from its founder's specialty and record; no model call and no invented history. */
export function mottoFor(specialty: string, record?: { merges: number; runs: number; tier: Tier }): string {
  const base = MOTTOS[specialty] ?? 'Small jobs, done well.';
  return record ? `${base} ${record.merges} of ${record.runs} ${record.tier} jobs merged.` : base;
}

export interface CapitalPart {
  /** A firm id, or `fund`. */
  from: string;
  amount: number;
}

/**
 * Where a founding's capital comes from (2.2). A spin-off: the fund matches
 * up to `fundMatchMax`, only what it holds, and the parent invests the rest;
 * null when the parent holds under `parentMin`. A charter: the fund alone,
 * null until it holds the whole capital.
 */
export function capitalPlan(kind: FoundingKind, fund: number, parent: { id: string; balance: number } | null): CapitalPart[] | null {
  const cap = FOUNDING.capital;
  const held = Math.max(0, Math.floor(fund * 100) / 100);
  if (kind === 'charter') return held >= cap ? [{ from: 'fund', amount: cap }] : null;
  if (!parent || parent.balance < FOUNDING.spinoff.parentMin) return null;
  const match = Math.min(held, FOUNDING.spinoff.fundMatchMax);
  const own = fromMicro(toMicro(cap) - toMicro(match));
  return match > 0 ? [{ from: parent.id, amount: own }, { from: 'fund', amount: match }] : [{ from: parent.id, amount: own }];
}

export interface Stake {
  /** A firm id, or `fund`. */
  investor: string;
  stake: number;
  /** Dividends already paid to it. */
  returned: number;
}

/**
 * The dividends on `amount` the founded firm was just paid (2.2): its
 * dividend share, split over the investors with returns outstanding in
 * proportion to their stakes, each capped at what it still has to get back
 * (returnMultiple times its stake). Rounded down to the micro-credit.
 */
export function dividendSplit(amount: number, stakes: readonly Stake[]): Array<{ investor: string; amount: number }> {
  const open = stakes.filter((s) => toMicro(s.stake * FUND.returnMultiple) > toMicro(s.returned));
  const total = open.reduce((t, s) => t + toMicro(s.stake), 0);
  if (!(amount > 0) || total <= 0) return [];
  const pot = Math.floor(toMicro(amount) * FUND.dividendShare);
  const out: Array<{ investor: string; amount: number }> = [];
  for (const s of open) {
    const share = Math.floor((pot * toMicro(s.stake)) / total);
    const left = toMicro(s.stake * FUND.returnMultiple) - toMicro(s.returned);
    const m = Math.min(share, left);
    if (m > 0) out.push({ investor: s.investor, amount: fromMicro(m) });
  }
  return out;
}

/**
 * The levy on a payment of `amount` (2.2) at `share`: never more than leaves
 * the firm its run's cost, counting what it has kept from the run so far
 * (`keptBefore`, its advances and pay less levies) and this payment.
 */
export function levyOn(amount: number, keptBefore: number, runCost: number, share: number = FUND.levy): number {
  if (!(share > 0) || !(amount > 0)) return 0;
  const want = Math.floor(toMicro(amount) * share);
  const room = toMicro(keptBefore) + toMicro(amount) - toMicro(Math.max(0, runCost));
  return fromMicro(Math.max(0, Math.min(want, room)));
}

/** One award round as the charter's demand signal reads it. */
export interface DemandRound {
  jobId: string;
  tier: Tier;
  repo: string;
  source: string;
  at: string;
  /** The agent awarded, or null for a round that ended with no award. */
  agentId: string | null;
  /** Rounds in a row with no award, this one counted (`job.awarded` `noAwardRounds`). */
  noAwardRounds: number;
}

/** A kind of job (2.1): a tier and a repo, or a tier and a source such as `dependency`. */
export interface JobKind {
  tier: Tier;
  repo?: string;
  source?: string;
}

/** The sources a kind may be read by besides the repo: work of its own sort across repos. */
export const SOURCE_KINDS = ['dependency'] as const;

export type DemandSignal =
  | { kind: 'unmet'; of: JobKind; jobs: number }
  | { kind: 'dominance'; of: JobKind; agentId: string; share: number; awards: number; won: number };

export function kindWords(k: JobKind): string {
  return k.repo ? `${k.tier}-tier jobs on ${k.repo}` : k.source ? `${k.tier}-tier ${k.source} jobs` : `${k.tier}-tier jobs`;
}

export interface DemandRead {
  /** Signals that meet the rule, strongest first: unmet kinds by jobs, then shares by size. */
  met: DemandSignal[];
  /** The most unmet jobs of any one kind, for the dry run's words. */
  unmet: Array<{ of: JobKind; jobs: number }>;
  /** Each tier's top agent and its share of the tier's awards. */
  shares: Array<{ tier: Tier; agentId: string; won: number; awards: number; share: number }>;
}

/** The charter's demand signal (2.1) over the rounds of the trailing window ending `now`. */
export function demandSignals(rounds: readonly DemandRound[], now: number): DemandRead {
  const from = now - FOUNDING.charter.windowDays * 24 * 3600_000;
  const inWindow = rounds.filter((r) => {
    const t = Date.parse(r.at);
    return t >= from && t <= now;
  });
  const unmetJobs = new Map<string, { of: JobKind; jobs: Set<string> }>();
  const add = (key: string, of: JobKind, jobId: string) => {
    const g = unmetJobs.get(key) ?? { of, jobs: new Set<string>() };
    g.jobs.add(jobId);
    unmetJobs.set(key, g);
  };
  const awards = new Map<Tier, Map<string, number>>();
  for (const r of inWindow) {
    if (r.agentId) {
      const t = awards.get(r.tier) ?? new Map<string, number>();
      t.set(r.agentId, (t.get(r.agentId) ?? 0) + 1);
      awards.set(r.tier, t);
      continue;
    }
    if (r.noAwardRounds < FOUNDING.charter.minRounds) continue;
    add(`${r.tier} repo ${r.repo}`, { tier: r.tier, repo: r.repo }, r.jobId);
    if ((SOURCE_KINDS as readonly string[]).includes(r.source)) add(`${r.tier} source ${r.source}`, { tier: r.tier, source: r.source }, r.jobId);
  }
  const unmet = [...unmetJobs.values()].map((g) => ({ of: g.of, jobs: g.jobs.size })).sort((a, b) => b.jobs - a.jobs || kindWords(a.of).localeCompare(kindWords(b.of)));
  const shares: DemandRead['shares'] = [];
  for (const tier of ['low', 'normal', 'high'] as Tier[]) {
    const t = awards.get(tier);
    if (!t) continue;
    const total = [...t.values()].reduce((a, b) => a + b, 0);
    const [agentId, won] = [...t.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    shares.push({ tier, agentId, won, awards: total, share: Math.round((won / total) * 1000) / 1000 });
  }
  const met: DemandSignal[] = [
    ...unmet.filter((u) => u.jobs >= FOUNDING.charter.minJobs).map((u) => ({ kind: 'unmet' as const, of: u.of, jobs: u.jobs })),
    ...shares
      .filter((s) => s.awards >= FOUNDING.charter.minAwards && s.won / s.awards > FOUNDING.charter.share)
      .sort((a, b) => b.share - a.share)
      .map((s) => ({ kind: 'dominance' as const, of: { tier: s.tier }, agentId: s.agentId, share: s.share, awards: s.awards, won: s.won })),
  ];
  return { met, unmet, shares };
}

/** What `firm.founded` carries for the Brief's sentence. */
export interface FoundedWords {
  name: string;
  kind: FoundingKind;
  founder: string;
  parent?: string | null;
  capital: Array<{ from: string; amount: number }>;
  /** Why, in words: the record or the demand. */
  why: string;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The demand behind a charter, in words, with names for the agents. */
export function signalWords(s: DemandSignal, nameOf: (agentId: string) => string = (x) => x): string {
  return s.kind === 'unmet'
    ? `${s.jobs} ${kindWords(s.of)} ended a round with no award after ${FOUNDING.charter.minRounds} or more rounds this week`
    : `${nameOf(s.agentId)} took ${pct(s.share)} of the ${s.awards} ${s.of.tier}-tier awards this week, so there was no competition`;
}

/** The Brief's sentence for a founding, plainly: who, how, why and where the money came from. */
export function foundedSentence(f: FoundedWords, firmName: (id: string) => string = (x) => x): string {
  const money = f.capital.map((c) => `${c.amount} credits from ${c.from === 'fund' ? 'the city venture fund' : firmName(c.from)}`).join(' and ');
  const how = f.kind === 'spinoff' ? `${f.founder} left ${f.parent ? firmName(f.parent) : 'its firm'} to found ${f.name}` : `The city chartered ${f.name} around ${f.founder}, bred at the Institute`;
  return `${how}: ${f.why}. Its capital is ${money}; no new money.`;
}

// ---------------------------------------------------------------- dormancy and dissolution (2.4)

/**
 * Winding down (2.4). A firm is dormant when it has won no award in
 * `noAwardDays` and placed no bid in `noBidDays`; it wakes with its next
 * bid. Dormant `dissolveAfterDays` with a positive balance, it dissolves.
 */
export const DORMANT = {
  noAwardDays: 21,
  noBidDays: 14,
  dissolveAfterDays: 30,
  /**
   * The day this rule shipped (UTC midnight): every firm's clock starts no
   * earlier, so no firm is judged on history from before it. The earliest
   * any firm can dissolve is 51 days after it.
   */
  from: '2026-12-05T00:00:00.000Z',
} as const;

const DAY = 24 * 3600_000;
const isoAt = (ms: number) => new Date(ms).toISOString();

/** What dormancy reads of a firm. */
export interface DormancyInput {
  status: string;
  createdAt: string;
  /** Its last award (`job.awarded` choosing it), or null for none. */
  lastAwardAt: string | null;
  /** Its last bid placed, or null for none. */
  lastBidAt: string | null;
}

/** The market as a whole: quiet when no firm bid in `noBidDays`, and when bidding last resumed after such a gap. */
export interface MarketClock {
  quiet: boolean;
  /** The first bid after the last gap of `noBidDays` or more (or the first bid ever); null with no bid. */
  resumedAt: string | null;
}

/**
 * The market's clock from every firm's bid times (ms) up to `now`. With
 * no jobs posted no firm bids, and that is no firm's fault: a quiet market
 * judges no one, and when bidding resumes every firm's clock starts again.
 */
export function marketClock(bidTimes: readonly number[], now: number): MarketClock {
  const ts = bidTimes.filter((t) => Number.isFinite(t) && t <= now).sort((a, b) => a - b);
  if (ts.length === 0) return { quiet: true, resumedAt: null };
  const gap = DORMANT.noBidDays * DAY;
  let resumed = ts[0];
  for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] >= gap) resumed = ts[i];
  return { quiet: now - ts[ts.length - 1] >= gap, resumedAt: isoAt(resumed) };
}

/**
 * Since when a firm is dormant (2.4), or null while it is not: derived, no
 * switch, so its next bid wakes it. Only an active firm can be dormant (a
 * bankrupt one stays bankrupt, a dissolved one is gone). A firm is judged
 * from its founding (no false dormancy for a new firm), from when the
 * market last resumed bidding, and from the day the rule shipped
 * (`DORMANT.from`); a quiet market judges no one.
 */
export function dormantSince(f: DormancyInput, now: number, market?: MarketClock): string | null {
  if (f.status !== 'active') return null;
  if (market?.quiet) return null;
  const created = Date.parse(f.createdAt);
  const base = Math.max(Number.isFinite(created) ? created : -Infinity, market?.resumedAt ? Date.parse(market.resumedAt) : -Infinity, Date.parse(DORMANT.from));
  const from = (x: string | null) => Math.max(x ? Date.parse(x) : -Infinity, base);
  const since = Math.max(from(f.lastAwardAt) + DORMANT.noAwardDays * DAY, from(f.lastBidAt) + DORMANT.noBidDays * DAY);
  return Number.isFinite(since) && now >= since ? isoAt(since) : null;
}

/** When a firm dormant since `since` dissolves, if it is still dormant then with a positive balance. */
export function dissolvesOn(since: string): string {
  return isoAt(Date.parse(since) + DORMANT.dissolveAfterDays * DAY);
}

/** One part of a dissolving firm's balance: a stake repaid to an investor, or the rest, to the fund. */
export interface DissolutionPart {
  /** A firm id, or `fund`. */
  to: string;
  amount: number;
  part: 'stake' | 'rest';
}

/**
 * Where a dissolving firm's balance goes (2.4): its investors' outstanding
 * stakes (stake less dividends already returned) first, pro rata when the
 * balance does not cover them, then the rest to the venture fund. An
 * investor `live` says no to (a bankrupt firm) is skipped, as dividends do.
 * Micro-credit dust from the split goes to the fund. Nothing for a balance
 * at or below zero.
 */
export function dissolutionSplit(balance: number, stakes: readonly Stake[], live: (investor: string) => boolean): DissolutionPart[] {
  const bal = toMicro(balance);
  if (!(bal > 0)) return [];
  const owed = stakes
    .filter((s) => s.investor === 'fund' || live(s.investor))
    .map((s) => ({ to: s.investor, micro: Math.max(0, toMicro(s.stake) - toMicro(s.returned)) }))
    .filter((s) => s.micro > 0);
  const total = owed.reduce((t, s) => t + s.micro, 0);
  const out: DissolutionPart[] = [];
  let paid = 0;
  for (const s of owed) {
    const m = bal >= total ? s.micro : Math.floor((bal * s.micro) / total);
    if (m <= 0) continue;
    out.push({ to: s.to, amount: fromMicro(m), part: 'stake' });
    paid += m;
  }
  if (bal - paid > 0) out.push({ to: 'fund', amount: fromMicro(bal - paid), part: 'rest' });
  return out;
}

/** The local day (YYYY-MM-DD) that holds a moment, as the report and the brief reckon days. */
const dayOf = (iso: string) => localDay(Date.parse(iso));

/** A dormant firm's line, plainly. */
export function dormantWords(since: string, now: number): string {
  const on = dissolvesOn(since);
  const when = Date.parse(on) <= now ? 'It dissolves on the next daily tick unless it bids.' : `It dissolves on ${dayOf(on)} unless it bids.`;
  return `Dormant since ${dayOf(since)}: no award in ${DORMANT.noAwardDays} days and no bid in ${DORMANT.noBidDays}. ${when}`;
}

/** What `firm.dissolved` carries for the Brief's sentence. */
export interface DissolvedWords {
  name: string;
  dormantSince: string;
  balance: number;
  split: readonly DissolutionPart[];
  /** Names of its school agents back on the Institute's roster. */
  returned: readonly string[];
  /** Names of its other agents, who left with it. */
  left: readonly string[];
}

const listWords = (xs: readonly string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The Brief's sentence for a dissolution, plainly: why, where its money went, and where its people went. */
export function dissolvedSentence(d: DissolvedWords, firmName: (id: string) => string = (x) => x): string {
  const days = Math.round((Date.parse(dissolvesOn(d.dormantSince)) - Date.parse(d.dormantSince)) / DAY);
  const money = d.split.map((p) => (p.to === 'fund' ? `${p.amount} to the city venture fund${p.part === 'stake' ? ' for its stake' : ''}` : `${p.amount} to ${firmName(p.to)} for its stake`));
  const parts = [`${d.name} dissolved itself after ${days} days dormant: no award in ${DORMANT.noAwardDays} days and no bid in ${DORMANT.noBidDays}.`];
  parts.push(money.length ? `Its ${d.balance} credits went ${listWords(money)}.` : 'It had no credits to pay out.');
  const people: string[] = [];
  if (d.returned.length) people.push(`${listWords(d.returned)} went back to the Institute's roster`);
  if (d.left.length) people.push(`${listWords(d.left)} left with the firm`);
  if (people.length) parts.push(`${people.join(', and ')}.`);
  parts.push('Its towers went dark.');
  return parts.join(' ');
}
