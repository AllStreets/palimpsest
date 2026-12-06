/**
 * The morning brief (spec 11, Phase 3 Task 6): what happened since his last
 * look and what waits on him, with the one or two actions each line offers.
 *
 * The window (ruling 8): `since` is the first `brief.opened` of the previous
 * day he opened the app, or a day ago when there is none. Items come from
 * the ledger over [since, now] (merges, failures, reverts, notes, audits,
 * milestones) and from the live state (open PRs, proposals, halts, repos
 * never audited, the usage windows, a stale reading, the week's tour).
 * Two windows opened the same day therefore carry the same items; the
 * second says `firstOpen: false`. The numbers come from the day's report
 * data and the stored reports of the days in the window, never recomputed.
 *
 * The ledger (Decision 8): one `brief.opened` a day, empty morning or not,
 * listing the item ids shown, and a `brief.action` for each thing he does.
 * No `seen` rows. Every text goes through `plain()`, which redacts.
 */
import { localDay } from '../shared/day.js';
import { creditsText, MAX_ATTEMPTS, TIER_VALUE, windowNowPct } from '../shared/market-rules.js';
import type { RawRow } from '../shared/net-features.js';
import { AGREE, WORK_KINDS } from '../shared/school-rules.js';
import type { Audit, Brief, BriefAction, BriefFigures, BriefItem, BriefItemKind, Grant, Job, Milestone, Repo, Run, Tier, Tour, TreasuryState, WorkKind } from '../shared/types.js';
import { queueAudit } from './audit/run.js';
import { latestAudit, listAudits } from './audit/store.js';
import { emit, subscribe } from './events.js';
import { openDb } from './db.js';
import { home } from './home.js';
import { join } from 'node:path';
import { query, record, type LedgerEntry } from './ledger.js';
import { treasury } from './market/budget.js';
import { SIGN_IN_TITLE, signInNeeded } from './market/claude-auth.js';
import { listFirms } from './market/firms.js';
import { acceptProposed, dismissProposed, job as storedJob, listJobs, plain, redact, repost, setTier, supersededList } from './market/jobs.js';
import { listMilestones, weekTour } from './market/milestones.js';
import { claimOf, latestReport, num, reportData, type ReportData } from './market/report.js';
import { prUpdateWords } from './market/pr-update.js';
import { redRepos } from './market/main-ci.js';
import { listRuns, resumeRepo } from './market/runs.js';
import { refreshing, refreshState } from './market/refresh.js';
import { getRepo, listRepos } from './repos.js';
import { decline, grant, grants, kindWords, revoke } from './school/autonomy.js';
import { repoAcceptShare } from './school/datasets.js';
import { agreement, predictor } from './school/decisions.js';
import { getSettings, patchSettings } from './settings.js';
import { LOOKS } from '../shared/brief-actions.js';
import { fixPRsNow } from './fix-prs.js';
import { briefHandled, briefLead, FINISHING, covers, settle } from '../shared/brief-rules.js';

const DAY_MS = 24 * 3_600_000;
const TIERS: readonly Tier[] = ['low', 'normal', 'high'];
/** A window within this many points of the cap puts the usage line in the brief. */
const USAGE_MARGIN = 10;
/** The actions that teach Triage something about what he wants (ruling 9), and (Phase 4) his answers on autonomy. */
const TAUGHT: readonly BriefAction[] = ['dismiss', 'accept', 'tier', 'retry', 'cap', 'grant', 'decline', 'revoke'];

export interface BriefOptions {
  /** The milestones active now; by default Task 7's `listMilestones`. */
  milestones?: () => Milestone[];
  /** The tour of the week that `week` (a Monday, YYYY-MM-DD) starts; by default Task 7's `weekTour`. */
  tour?: (week: string) => Tour | null;
}

/** The options with Task 7's milestones and tour wired in where the caller gave none. */
function wired(opts: BriefOptions, now: number): Required<BriefOptions> {
  return {
    milestones: opts.milestones ?? (() => listMilestones(now, { active: true })),
    tour: opts.tour ?? ((week) => weekTour(week)),
  };
}

const iso = (ms: number) => new Date(ms).toISOString();
const sentence = (s: string) => (!s || /[.!?)]$/.test(s) ? s : `${s}.`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function listOf(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/** The local day the brief belongs to. */
export function briefDay(now: number): string {
  return localDay(now);
}

/**
 * The start of the brief's window (ruling 8): the first `brief.opened` of
 * the most recent local day before today that has one, else 24 hours ago.
 * Once today has an open, its stored `since` is the answer, so a second
 * window the same day reads the same window as the first.
 */
export function briefSince(now: number): string {
  const today = localDay(now);
  const first = new Map<string, LedgerEntry>();
  for (const e of query({ kind: 'brief.opened' })) {
    const day = (e.data as { day?: string }).day ?? localDay(Date.parse(e.at));
    if (!first.has(day)) first.set(day, e);
  }
  const todays = first.get(today);
  const stored = (todays?.data as { since?: string } | undefined)?.since;
  if (stored) return stored;
  const prev = [...first.keys()].filter((d) => d < today).sort().at(-1);
  return prev ? first.get(prev)!.at : iso(now - DAY_MS);
}

// ---------------------------------------------------------------- the items

interface Draft {
  id: string;
  kind: BriefItemKind;
  repo: string | null;
  title: string;
  text: string;
  at: string;
  tier?: Tier | null;
  refs?: BriefItem['refs'];
  actions: BriefAction[];
  /** The numbers the sentence says, as fields (screens redesign Task 15). */
  figures?: BriefFigures | null;
  /** A city PR he merged on GitHub (BriefItem.merged). */
  merged?: { pr: number; at: string };
  /** A fix PR closed on GitHub without a merge (BriefItem.closed). */
  closed?: { pr: number; at: string };
}

function toItem(d: Draft): BriefItem {
  return {
    id: d.id,
    kind: d.kind,
    repo: d.repo ? redact(d.repo) : null,
    title: plain(d.title, 240),
    text: plain(d.text, 600),
    at: d.at,
    tier: d.tier ?? null,
    refs: d.refs ?? {},
    actions: d.actions,
    acted: null,
    figures: d.figures ?? null,
    ...(d.merged ? { merged: d.merged } : {}),
    ...(d.closed ? { closed: d.closed } : {}),
  };
}

/** Why a job failed: the run's end reason, in the report's words. */
function whyFailed(jobId: string, beforeId: number): string {
  const ended = query({ kind: 'run.ended', jobId }).filter((e) => e.id < beforeId).at(-1);
  if (!ended) return 'No run on record says why.';
  const d = ended.data as { reason?: string | null; outcome?: string };
  return sentence(d.reason ? d.reason.trim() : `The run ended ${d.outcome ?? 'without a reason'}`);
}

/** What an audit found, in one line: "3 claims read: 1 real, 1 partial, 1 missing; 1 job proposed." */
function auditLine(a: Audit): string {
  if (a.status !== 'done') return sentence(`The audit ended ${a.status}${a.endedReason ? `: ${a.endedReason}` : ''}`);
  if (a.claimsRead === 0) return 'No README to check.';
  const counts = (Object.entries(a.counts) as Array<[string, number]>).filter(([, n]) => n > 0).map(([v, n]) => `${n} ${v.toLowerCase()}`);
  const proposed = a.findings.filter((f) => f.proposal?.jobId).length;
  return `${plural(a.claimsRead, 'claim')} read${counts.length ? `: ${listOf(counts)}` : ''}${proposed ? `; ${plural(proposed, 'job')} proposed` : ''}.`;
}

/** A finished audit's verdicts as figures; null for one that did not finish, so no zeros stand in for a count never made. */
function auditFigures(a: Audit): BriefFigures | null {
  if (a.status !== 'done') return null;
  const c = a.counts;
  return { kind: 'audit', real: c.REAL ?? 0, partial: c.PARTIAL ?? 0, missing: c.MISSING ?? 0, stubbed: c.STUBBED ?? 0, broken: c.BROKEN ?? 0, claims: a.claimsRead, jobs: a.findings.filter((f) => f.proposal?.jobId).length };
}

/** The claim a proposal answers, else the first line of its body after the city's marker. */
function proposalText(j: Job): string {
  const claim = claimOf(j);
  if (claim) return `The README says "${claim}", and the code does not do it yet.`;
  const body = j.body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('['));
  return body[0] ?? j.title;
}

/** The brief item of an ask: `autonomy:<kind>:<repo>` (ruling 17). */
const autonomyItemId = (kind: WorkKind, repo: string): string => `autonomy:${kind}:${repo}`;

/** The pair an `autonomy:` item names, or null. */
function pairOf(itemId: string): { kind: WorkKind; repo: string } | null {
  for (const kind of WORK_KINDS) {
    const head = `autonomy:${kind}:`;
    if (itemId.startsWith(head) && itemId.length > head.length) return { kind, repo: itemId.slice(head.length) };
  }
  return null;
}

/** The pair and job an `acted:<ledger id>` item names, from its `autonomy.acted` row, or null. */
function actOf(itemId: string): { kind: WorkKind; repo: string; jobId: string } | null {
  const id = Number(itemId.slice('acted:'.length));
  const e = query({ kind: 'autonomy.acted' }).find((x) => x.id === id);
  const d = e?.data as { kind?: unknown; repo?: unknown; jobId?: unknown } | undefined;
  if (!d || typeof d.kind !== 'string' || !(WORK_KINDS as readonly string[]).includes(d.kind) || typeof d.repo !== 'string' || typeof d.jobId !== 'string') return null;
  return { kind: d.kind as WorkKind, repo: d.repo, jobId: d.jobId };
}

/** The tour's stops he will see, not counting the exchange it starts and ends at. */
const realStops = (t: Tour): number => t.stops.filter((s) => s.kind !== 'exchange').length;

/** The Monday (local, YYYY-MM-DD) of the week that holds `ms`. */
function mondayOf(ms: number): string {
  const d = new Date(ms);
  const back = (d.getDay() + 6) % 7;
  return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime());
}

/**
 * A waiting PR's line (Dec 3): ready for his review, or not while another merge left it conflicting. A dependency
 * PR the city is refreshing onto the default branch is said so, and shows as ready again only once the refresh's
 * checks passed and it was pushed; one it could not refresh says so plainly, with why (refresh.ts).
 */
function prWaitingText(r: Run, who: string, closes: string): string {
  const def = getRepo(r.repo)?.defaultBranch ?? 'main';
  if (refreshing(r.id)) return `${who} conflicts with ${def}; the city is refreshing it, and it waits for your review again once its checks pass.`;
  const fresh = refreshState(r);
  if (fresh?.kind === 'conflicted') return `${who} conflicts with ${def}; the city could not refresh it${fresh.why ? `: ${plain(fresh.why, 300).replace(/\.$/, '')}` : ''}.`;
  if (fresh?.kind === 'refreshed') return `${who} waits for your review. Another merge had changed its lockfile, so the city merged ${def} into it and regenerated the lockfile.${closes}`;
  return `${who} waits for your review.${closes}`;
}

/** What Resume puts back up for bids on `repo`: the value of its jobs halted from anywhere but waiting (resumeJob reopens those). */
function reopenValue(repo: string): number {
  return listJobs({ repo, status: 'halted' })
    .filter((j) => j.haltedFrom !== 'waiting')
    .reduce((sum, j) => sum + j.value, 0);
}

/**
 * The ids he answered in the window: only an answer counts, so a look (Why,
 * Diff, ...) at an item he already answered must not carry it into every
 * later window.
 */
function answeredIn(since: string): Set<string> {
  return new Set(
    query({ kind: 'brief.action', from: since })
      .map((e) => e.data as { itemId?: string; action?: BriefAction })
      .filter((d) => !d.action || !LOOKS.includes(d.action))
      .map((d) => d.itemId ?? ''),
  );
}

/** A proposal's line: waiting while the job is proposed, and only Ask why once he answered it. */
function proposalDraft(j: Job): Draft {
  return {
    id: `proposal:${j.id}`,
    kind: 'proposal',
    repo: j.repo,
    title: j.title,
    text: proposalText(j),
    at: j.postedAt,
    tier: j.tier,
    refs: { jobId: j.id, ...(j.proposal ? { auditId: j.proposal.auditId } : {}) },
    actions: j.status === 'proposed' ? ['accept', 'tier', 'dismiss', 'why'] : ['why'],
    // The cost from the tier in force, never a stored value that a tier change has not reached.
    figures: { kind: 'proposal', cost: TIER_VALUE[j.tier] },
  };
}

/** Lays his actions in the window on the items they name: the newest per item stands, a look never over an answer. */
function applyActions(items: Map<string, BriefItem>, since: string): void {
  for (const e of query({ kind: 'brief.action', from: since })) {
    const d = e.data as { itemId?: string; action?: BriefAction; at?: string };
    const it = d.itemId ? items.get(d.itemId) : undefined;
    if (!it || !d.action) continue;
    if (covers(it.acted, d.action)) it.acted = { action: d.action, at: d.at ?? e.at };
    if (FINISHING.includes(d.action)) it.actions = it.actions.filter((a) => !FINISHING.includes(a) && a !== 'tier');
  }
}

/**
 * The one item `itemId` names, as the brief shows it now with his actions
 * on it, or null when the brief has no such item. Builds no more than that
 * item needs (Dec 2): a proposal from its job alone; any other line from the
 * brief's items, without the treasury's reading of his transcripts unless it
 * is the usage or stale line, and without Triage's suggestions.
 */
function itemNow(itemId: string, now: number, opts: BriefOptions): BriefItem | null {
  const since = briefSince(now);
  let draft: Draft | null = null;
  if (itemId.startsWith('proposal:')) {
    const j = storedJob(itemId.slice('proposal:'.length));
    if (j && (j.status === 'proposed' || answeredIn(since).has(itemId))) draft = proposalDraft(j);
  } else {
    draft = gather(since, now, opts, { usage: itemId === 'usage' || itemId === 'stale' }).drafts.filter((d) => d.id === itemId).at(-1) ?? null;
  }
  if (!draft) return null;
  const items = new Map([[draft.id, toItem(draft)]]);
  applyActions(items, since);
  return items.get(draft.id)!;
}

/** The items from the ledger over the window and from the state now, in time order within their kind. */
function gather(since: string, now: number, given: BriefOptions, o: { usage?: boolean } = {}): { drafts: Draft[]; tour: Tour | null; treasury: TreasuryState | null } {
  const opts = wired(given, now);
  const drafts: Draft[] = [];
  const firmName = new Map(listFirms().map((f) => [f.id, f.name]));
  const firm = (id: string | null) => (id ? (firmName.get(id) ?? id) : null);
  const jobOf = (id: string, e?: LedgerEntry) => storedJob(id) ?? ((e?.data as { job?: Job } | undefined)?.job ?? null);

  // From the ledger: how jobs ended since his last look.
  for (const e of query({ kind: 'job.changed', from: since })) {
    const d = e.data as { id: string; from: string; to: string; job?: Job };
    // Only an end is news: the night's other moves (posted, bidding, awarded, ...) are hundreds of rows, and none needs its job read.
    const ends = (d.to === 'merged' && d.from !== 'merged') || (d.to === 'failed' && d.from !== 'failed');
    if (!ends) continue;
    const j = jobOf(d.id, e);
    const title = j?.title ?? d.id;
    const repo = j?.repo ?? null;
    if (d.to === 'merged' && d.from !== 'merged') {
      const award = query({ kind: 'job.awarded', jobId: d.id }).reverse().find((a) => (a.data as { chosen?: { firmId: string } | null }).chosen);
      const chosen = (award?.data as { chosen?: { firmId: string; price: number } } | undefined)?.chosen ?? null;
      drafts.push({
        id: `merged:${d.id}`,
        kind: 'merged',
        repo,
        title,
        text: chosen ? `Merged, and ${firm(chosen.firmId)} was paid ${creditsText(chosen.price)} credits.` : 'Merged.',
        at: e.at,
        refs: { jobId: d.id, ...(j?.runId ? { runId: j.runId } : {}), ...(j?.floorId ? { floorId: j.floorId } : {}), ...(chosen ? { firmId: chosen.firmId } : {}) },
        actions: ['fly', 'diff', 'dismiss'],
        figures: { kind: 'merged', paid: chosen ? chosen.price : null },
      });
    } else if (d.to === 'failed' && d.from !== 'failed') {
      const attempts = j?.attempts ?? MAX_ATTEMPTS;
      const final = attempts >= MAX_ATTEMPTS;
      const retry = !final && j?.status === 'failed';
      drafts.push({
        id: `failed:${d.id}`,
        kind: 'failed',
        repo,
        title,
        text: `${final ? `Failed for good after ${MAX_ATTEMPTS} attempts.` : 'Failed, with one attempt left.'} ${whyFailed(d.id, e.id)}`,
        at: e.at,
        refs: { jobId: d.id, ...(j?.runId ? { runId: j.runId } : {}) },
        actions: retry ? ['retry', 'why', 'dismiss'] : ['why', 'dismiss'],
        // Retry posts the job again at its value.
        figures: { kind: 'failed', attemptsLeft: final ? 0 : MAX_ATTEMPTS - attempts, retry: retry && j ? j.value : null },
      });
    }
  }
  /** What the firm gave back for a revert he declined: by cause (Dec 5) it keeps a quarter of its price, as for a PR he closed. */
  const declinedPayWords = (jobId: string | undefined): string => {
    const back = jobId ? query({ kind: 'credits.moved', jobId }).find((m) => (m.data as { kind?: string; reason?: string }).kind === 'clawback' && (m.data as { reason?: string }).reason === 'reverted') : undefined;
    return (back?.data as { payRule?: string } | undefined)?.payRule ? 'The firm keeps a quarter of its price, as for a PR you close' : 'The firm pays back what it was paid';
  };
  for (const e of query({ kind: 'merge.reverted', from: since })) {
    const d = e.data as { repo: string; jobId?: string; mergeSha?: string; kind?: string };
    const j = d.jobId ? storedJob(d.jobId) : null;
    const sha = d.mergeSha ? ` (${d.mergeSha.slice(0, 7)})` : '';
    drafts.push({
      id: `revert:${e.id}`,
      kind: 'revert',
      repo: d.repo,
      title: j?.title ?? 'A city merge',
      // A revert he marked declined (ship.ts revertKind) halts nothing; any other is breakage and halted the repo.
      text:
        d.kind === 'declined'
          ? `You declined "${j?.title ?? 'a city merge'}" on ${d.repo} and reverted it${sha}. ${declinedPayWords(d.jobId)}; the market there keeps going.`
          : `A merge of "${j?.title ?? 'a city merge'}" on ${d.repo} was reverted${sha}. The market there is halted until you resume it.`,
      at: e.at,
      refs: d.jobId ? { jobId: d.jobId } : {},
      actions: ['why', 'dismiss'],
      figures: { kind: 'revert', sha: d.mergeSha?.slice(0, 7) ?? null },
    });
  }
  for (const e of query({ kind: 'run.note', from: since })) {
    const d = e.data as { repo?: string; jobId?: string; runId?: string; note?: string; internal?: boolean; at?: string };
    if (typeof d.note !== 'string' || !d.note || d.internal === true || /^merge [0-9a-f]{7,40} (recorded for push mode|found in the history)$/.test(d.note)) continue;
    const j = d.jobId ? storedJob(d.jobId) : null;
    drafts.push({
      id: `note:${e.id}`,
      kind: 'note',
      repo: d.repo ?? j?.repo ?? null,
      title: j?.title ?? 'A note from the city',
      text: sentence(d.note),
      at: d.at ?? e.at,
      refs: { ...(d.jobId ? { jobId: d.jobId } : {}), ...(d.runId ? { runId: d.runId } : {}) },
      actions: ['why', 'dismiss'],
    });
  }
  // Stage 5: the night's breeding, as the school reported it: which child beat its parent and by how much, or that none did.
  for (const e of query({ kind: 'breeding.reported', from: since })) {
    const r = (e.data as { report?: { night?: string; sentence?: string } }).report;
    if (!r || typeof r.sentence !== 'string' || !r.sentence) continue;
    drafts.push({
      id: `breeding:${r.night ?? e.id}`,
      kind: 'note',
      repo: null,
      title: "Last night's breeding",
      text: r.sentence,
      at: e.at,
      refs: {},
      actions: ['dismiss'],
    });
  }
  // Stage 7: a firm founded from within, plainly: who, how, why, and where its capital came from.
  for (const e of query({ kind: 'firm.founded', from: since })) {
    const d = e.data as { firm?: { id?: string; name?: string }; sentence?: string };
    if (!d.firm?.id || typeof d.sentence !== 'string' || !d.sentence) continue;
    drafts.push({
      id: `founded:${d.firm.id}`,
      kind: 'note',
      repo: null,
      title: `${d.firm.name ?? d.firm.id} was founded`,
      text: d.sentence,
      at: e.at,
      refs: {},
      actions: ['dismiss'],
    });
  }
  // Spec 2.4: a firm that dissolved itself, plainly: why, where its money went and where its people went.
  for (const e of query({ kind: 'firm.dissolved', from: since })) {
    const d = e.data as { firmId?: string; firm?: { name?: string }; sentence?: string };
    if (!d.firmId || typeof d.sentence !== 'string' || !d.sentence) continue;
    drafts.push({
      id: `dissolved:${d.firmId}`,
      kind: 'note',
      repo: null,
      title: `${d.firm?.name ?? d.firmId} dissolved`,
      text: d.sentence,
      at: e.at,
      refs: {},
      actions: ['dismiss'],
    });
  }
  const audits = new Map(listAudits().map((a) => [a.id, a]));
  for (const e of query({ kind: 'audit.ended', from: since })) {
    const d = e.data as { auditId: string; repo: string; status: string; audit?: Audit };
    const a = audits.get(d.auditId) ?? d.audit;
    if (!a) continue;
    drafts.push({
      id: `audit:${a.id}`,
      kind: 'audit',
      repo: a.repo,
      title: `The README audit of ${a.repo}`,
      text: auditLine(a),
      at: a.endedAt ?? e.at,
      refs: { auditId: a.id },
      actions: ['why', 'dismiss'],
      figures: auditFigures(a),
    });
  }
  // Milestones: one reached in the window whose tower no longer stands is not news.
  const standing = new Set(opts.milestones().map((m) => m.id));
  for (const e of query({ kind: 'milestone.reached', from: since })) {
    const d = e.data as { milestone?: Milestone; id?: string };
    const m = d.milestone;
    if (!m?.id || !standing.has(m.id)) continue;
    // A spire passed on is the new holder's news, not the old one's.
    if (m.kind === 'skyline' && !m.lit) continue;
    drafts.push({
      id: `milestone:${m.id}`,
      kind: 'milestone',
      repo: m.repo,
      title: m.title,
      text: m.detail,
      at: m.at ?? e.at,
      refs: { milestoneId: m.id, ...(m.floorId ? { floorId: m.floorId } : {}), ...(m.firmId ? { firmId: m.firmId } : {}) },
      actions: ['fly', 'dismiss'],
    });
  }
  // From the state now: what waits on him.
  // A dependency job's PR (Dec 2) names the Dependabot PRs he may close once it merges; the city never closes them.
  const closes = (j: Job | null): string => {
    const list = j ? supersededList(j) : null;
    return list ? ` Merging this lets you close ${list}.` : '';
  };
  // Every run read once: the merges below look theirs up here, not in a read of the whole table each.
  const runs = listRuns();
  const runById = new Map(runs.map((r) => [r.id, r]));
  const prs = runs.filter((r: Run) => r.stage === 'waiting' && r.outcome === null && r.prNumber);
  for (const r of prs.sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const j = storedJob(r.jobId);
    // Dec 3: a PR another merge left conflicting says so, and offers no way to merge it until the city has brought it
    // up to date (pr-update.ts); once the city gives up, it says plainly that it needs him.
    const refresh = r.refresh?.state ?? null;
    const def = getRepo(r.repo)?.defaultBranch ?? 'main';
    drafts.push({
      id: `pr:${r.id}`,
      kind: 'pr',
      repo: r.repo,
      title: j?.title ?? r.jobId,
      text: refresh
        ? `PR #${r.prNumber} on ${r.repo} by ${firm(r.firmId)}. ${prUpdateWords(refresh, def)}`
        : prWaitingText(r, `PR #${r.prNumber} on ${r.repo} by ${firm(r.firmId)}`, closes(j)),
      at: r.startedAt,
      refs: { jobId: r.jobId, runId: r.id, firmId: r.firmId, ...(r.prUrl ? { prUrl: redact(r.prUrl) } : {}), ...(r.inspectionId ? { inspectionId: r.inspectionId } : {}) },
      actions: refresh === 'updating' ? ['diff', 'why'] : ['open-pr', 'diff', 'why'],
      figures: { kind: 'pr', pr: r.prNumber!, ...(refresh ? { refresh } : {}) },
    });
  }
  // A city PR he merged on GitHub: once the engine has seen the merge (merge.detected, pollPRs) the run is no longer
  // waiting, so the row leaves Waiting on you and stands under Handled today, under its own id, with the merge on it.
  // The "Merged, and a firm was paid" row stays the night's news; this one is his part, done.
  // A merge the city made on its own under a grant is the acted row's (below), not his.
  const cityMerged = new Set(
    query({ kind: 'autonomy.acted', from: since })
      .map((e) => e.data as { kind?: unknown; jobId?: unknown })
      .filter((d) => typeof d.kind === 'string' && d.kind.startsWith('merge:') && typeof d.jobId === 'string')
      .map((d) => d.jobId as string),
  );
  for (const e of query({ kind: 'merge.detected', from: since })) {
    const d = e.data as { jobId?: unknown; runId?: unknown; repo?: unknown; pr?: unknown; prUrl?: unknown; mergedAt?: unknown; byCity?: unknown };
    if (d.byCity === true || typeof d.runId !== 'string' || typeof d.jobId !== 'string' || typeof d.pr !== 'number' || cityMerged.has(d.jobId)) continue;
    const id = `pr:${d.runId}`;
    if (drafts.some((x) => x.id === id)) continue;
    const jobId = d.jobId;
    const j = storedJob(jobId);
    const found = runById.get(d.runId);
    const r = found && found.jobId === jobId ? found : null;
    const repo = typeof d.repo === 'string' ? d.repo : (r?.repo ?? j?.repo ?? null);
    const paid = drafts.find((x) => x.kind === 'merged' && x.refs?.jobId === jobId) ?? null;
    const prUrl = typeof d.prUrl === 'string' ? d.prUrl : (r?.prUrl ?? null);
    const at = typeof d.mergedAt === 'string' && Number.isFinite(Date.parse(d.mergedAt)) ? d.mergedAt : e.at;
    drafts.push({
      id,
      kind: 'pr',
      repo,
      title: j?.title ?? jobId,
      text: `You merged PR #${d.pr}${repo ? ` on ${repo}` : ''}${r?.firmId ? ` by ${firm(r.firmId)}` : ''}.${j && supersededList(j) ? ` You can close Dependabot's ${supersededList(j)} now.` : ''}`,
      at,
      refs: { jobId, runId: d.runId, ...(r?.firmId ? { firmId: r.firmId } : {}), ...(prUrl ? { prUrl: redact(prUrl) } : {}), ...(paid?.refs?.floorId ? { floorId: paid.refs.floorId } : j?.floorId ? { floorId: j.floorId } : {}) },
      actions: [...(prUrl ? (['open-pr'] as const) : []), 'diff', ...(paid?.refs?.floorId || j?.floorId ? (['fly'] as const) : [])],
      figures: { kind: 'pr', pr: d.pr },
      merged: { pr: d.pr, at },
    });
  }
  // Dec 1: the fix PRs his maintenance sessions opened outside the market (fix-prs.ts reads them), open ones waiting
  // on him and the ones merged or closed in this window under Handled today. No firm's work: no job, no run, no firm.
  for (const p of fixPRsNow()) {
    const done = p.state === 'MERGED' ? p.mergedAt : p.state === 'CLOSED' ? p.closedAt : null;
    if (p.state !== 'OPEN' && (!done || Date.parse(done) < Date.parse(since))) continue;
    const url = /^https:\/\/github\.com\//.test(p.url) ? redact(p.url) : null;
    drafts.push({
      id: `fixpr:${p.repo}#${p.number}`,
      kind: 'fix',
      repo: p.repo,
      title: p.title || `Fix PR #${p.number}`,
      text:
        p.state === 'MERGED'
          ? `You merged fix PR #${p.number}, opened by a maintenance session outside the market.`
          : p.state === 'CLOSED'
            ? `Fix PR #${p.number}, opened by a maintenance session outside the market, was closed without a merge.`
            : `Fix PR #${p.number} waits for your review. A maintenance session opened it outside the market; the city never merges it.`,
      at: p.createdAt,
      refs: url ? { prUrl: url } : {},
      actions: [...(url ? (['open-pr', 'diff'] as const) : [])],
      figures: { kind: 'pr', pr: p.number },
      ...(p.state === 'MERGED' && done ? { merged: { pr: p.number, at: done } } : {}),
      ...(p.state === 'CLOSED' && done ? { closed: { pr: p.number, at: done } } : {}),
    });
  }
  // Proposals waiting now, and the ones he already answered in this window (they keep their line, with his answer on it).
  const answered = answeredIn(since);
  const proposals = listJobs({ status: 'proposed' });
  for (const id of answered) if (id.startsWith('proposal:') && !proposals.some((j) => j.id === id.slice('proposal:'.length))) {
    const j = storedJob(id.slice('proposal:'.length));
    if (j) proposals.push(j);
  }
  for (const j of proposals.sort((a, b) => a.postedAt.localeCompare(b.postedAt))) drafts.push(proposalDraft(j));
  // Phase 4 (ruling 17): the asks for autonomy waiting on him, and the ones he answered in this window.
  const pairs = grants();
  for (const g of pairs) {
    const id = autonomyItemId(g.kind, g.repo);
    if (g.state !== 'asked' && !answered.has(id)) continue;
    const words = kindWords(g.kind);
    const n = g.rate?.n ?? 0;
    const agreed = g.rate ? Math.round(g.rate.value * n) : 0;
    // This repo's own last decisions of the kind (at most AGREE.repoLast), counted now: how many, and how many the master agreed on.
    const own = agreement(g.kind, g.repo);
    drafts.push({
      id,
      kind: 'autonomy',
      repo: g.repo,
      title: `May the city ${words.verb} on ${g.repo} on its own?`,
      text: `The master has agreed with you on ${agreed} of the last ${n} ${g.kind} decisions, and on its last ${AGREE.repoLast} on ${g.repo}. If you grant it, the city acts there without you when every check holds; each act appears here, and you can revoke it at any time. Declining keeps it quiet for ${AGREE.quietDays} days.`,
      at: g.at,
      actions: g.state === 'asked' ? ['grant', 'decline', 'why'] : ['why'],
      figures: { kind: 'autonomy', agreed, of: n, here: own.repoAgreed ?? 0, hereOf: own.repoRows ?? 0 },
    });
  }
  // Ruling 18: what the city did on its own, one line per act, with its result when that is on record.
  const results = new Map<string, { ok: boolean; reason: string | null }>();
  const acts: Array<{ e: LedgerEntry; kind: WorkKind; repo: string; jobId: string }> = [];
  for (const e of query({ kind: 'autonomy.acted', from: since })) {
    const d = e.data as { kind?: unknown; repo?: unknown; jobId?: unknown; key?: unknown; grant?: unknown; result?: { ok?: unknown; reason?: unknown } };
    if (typeof d.kind !== 'string' || !(WORK_KINDS as readonly string[]).includes(d.kind) || typeof d.repo !== 'string' || typeof d.jobId !== 'string') continue;
    if (d.result && typeof d.result === 'object') results.set(`${d.kind}:${d.jobId}`, { ok: d.result.ok === true, reason: typeof d.result.reason === 'string' ? d.result.reason : null });
    else if (d.grant) acts.push({ e, kind: d.kind as WorkKind, repo: d.repo, jobId: d.jobId });
  }
  for (const a of acts) {
    const j = storedJob(a.jobId);
    const found = j?.runId ? runById.get(j.runId) : undefined;
    const r = found && found.jobId === j!.id ? found : null;
    const title = j?.title ?? a.jobId;
    const did = a.kind.startsWith('merge:') ? `merged ${r?.prNumber ? `PR #${r.prNumber} of ` : ''}"${title}"` : `accepted the proposal "${title}"`;
    const result = results.get(`${a.kind}:${a.jobId}`);
    const outcome = !result ? ' Its result is not on record yet.' : result.ok ? '' : ` It did not go through: ${sentence(result.reason ?? 'no reason was written down')}`;
    // Revoke stands while the pair could act again without a new grant: granted, or suspended by the school.
    const state = pairs.find((g) => g.kind === a.kind && g.repo === a.repo)?.state;
    const live = state === 'granted' || state === 'suspended';
    // The same merge is also the "Merged, and a firm was paid" item: one item for the one PR, with both facts.
    const twin = a.kind.startsWith('merge:') ? drafts.findIndex((x) => x.kind === 'merged' && x.refs?.jobId === a.jobId) : -1;
    const paid = twin >= 0 ? drafts[twin] : null;
    const payment = paid?.text.match(/^Merged, and (.+ was paid .+ credits)\.$/)?.[1];
    if (twin >= 0) drafts.splice(twin, 1);
    drafts.push({
      id: `acted:${a.e.id}`,
      kind: 'acted',
      repo: a.repo,
      title,
      text: `The city ${did} on ${a.repo} on its own, under its ${a.kind} grant${payment ? `, and ${payment}` : ''}.${outcome}`,
      at: (a.e.data as { at?: string }).at ?? a.e.at,
      refs: { jobId: a.jobId, ...(r ? { runId: r.id, ...(r.prUrl ? { prUrl: redact(r.prUrl) } : {}) } : {}), ...(paid?.refs?.firmId ? { firmId: paid.refs.firmId } : {}), ...(paid?.refs?.floorId ? { floorId: paid.refs.floorId } : {}) },
      actions: [...(live ? ['revoke' as const] : []), ...(paid ? (['fly', 'diff'] as const) : []), 'why'],
    });
  }
  const repos = listRepos().filter((r: Repo) => r.connected);
  for (const r of repos.filter((x) => x.halted)) {
    drafts.push({
      id: `halt:${r.fullName}`,
      kind: 'halt',
      repo: r.fullName,
      title: `${r.fullName} is halted`,
      text: `${sentence(r.halted!.reason)} The market there stays off until you resume it.`,
      at: r.halted!.at,
      actions: ['resume', 'why'],
      figures: { kind: 'halt', resume: reopenValue(r.fullName) },
    });
  }
  // Dec 6: a market-on repo whose default branch GitHub's checks last read red (main-ci.ts), until it reads green.
  // Keyed by the red sha: dismissed on an earlier day, it stays hidden until a new red sha comes.
  const watched = new Set(repos.filter((x) => x.market).map((x) => x.fullName));
  for (const red of redRepos()) {
    if (!watched.has(red.repo) || typeof red.sha !== 'string') continue;
    const id = mainCiItemId(red.repo, red.sha);
    if (dismissedBefore(id, localDay(now))) continue;
    const name = red.repo.split('/').pop() ?? red.repo;
    drafts.push({
      id,
      kind: 'ci',
      repo: red.repo,
      // GitHub's check names and branch are not ours: through plain(), as every line is (toItem does it again).
      title: plain(`${name}: GitHub's checks fail on ${red.branch ?? 'main'}`, 240),
      text: plain(red.reason?.words ?? 'GitHub reads its checks red.', 600),
      at: red.at,
      actions: ['dismiss'],
      figures: { kind: 'ci', sha: red.sha.slice(0, 7) },
    });
  }
  // Never audited, and worth saying: only where the market is on (an audit there would spend), and not once he
  // dismissed it, until something changes (the market turned on again, the repo connected again).
  for (const r of repos.filter((x) => x.market && latestAudit(x.fullName) === null && !auditDueDismissed(x.fullName, localDay(now)))) {
    drafts.push({
      id: `audit-due:${r.fullName}`,
      kind: 'audit-due',
      repo: r.fullName,
      title: `${r.fullName} was never audited`,
      text: 'Its README has not been checked against its code. An audit reads the clone in a sandbox and proposes jobs for what is missing; nothing runs until you accept one.',
      at: r.connectedAt ?? iso(now),
      actions: ['audit', 'dismiss'],
      figures: { kind: 'audit-due', audit: getSettings().auditMaxCredits },
    });
  }

  // The windows and the reading. Today's limit is the lever on the five-hour window alone, and the line stays while his limit holds, so he can lower it again.
  // The treasury reads his Claude transcripts, so a lookup of one item that is neither line leaves it out (Dec 2).
  const t = o.usage === false ? null : treasury(now);
  if (t) {
    const near = (w: { capPct: number; usedPct: number | null; estimatedPct: number }) => Math.max(w.estimatedPct, w.usedPct ?? 0) >= w.capPct - USAGE_MARGIN;
    const daily = near(t.fiveHour) || t.todayCapPct !== null;
    if (daily || near(t.sevenDay)) {
      const w = daily ? t.fiveHour : t.sevenDay;
      const pct = windowNowPct(w) ?? 0;
      drafts.push({
        id: 'usage',
        kind: 'usage',
        repo: null,
        title: daily ? `The five-hour window is at ${pct}%` : `The seven-day window is at ${pct}%`,
        text: daily
          ? t.todayCapPct && t.todayCapPct.pct === getSettings().dayCapPct
            ? `Today's limit is ${t.todayCapPct.pct}%, the usual cap, held by you until midnight. You can change it again here, for today only.`
            : t.todayCapPct
            ? `Today's limit is ${t.todayCapPct.pct}%, set by you, in place of the ${getSettings().dayCapPct}% cap. You can change it again here, for today only.`
            : `The cap is ${w.capPct}%. The city pauses at the cap; you can change today's limit here, for today only.`
          : `The week's hard stop is ${w.capPct}%, and every Claude call stops there. Today's limit does not move it.`,
        at: iso(now),
        actions: daily ? ['cap'] : [],
        figures: { kind: 'usage', window: daily ? 'five-hour' : 'seven-day', nowPct: pct, capPct: t.todayCapPct?.pct ?? w.capPct, mine: t.todayCapPct !== null },
      });
    }
    // A stale reading is news only when the city has Claude work waiting on it; with every market off it waits on nothing.
    if (t.paused?.reason === 'stale' && wantsToSpend(repos)) {
      drafts.push({
        id: 'stale',
        kind: 'stale',
        repo: null,
        title: 'The usage reading is stale',
        text: `${sentence(t.paused.detail)} Claude work waits until a fresh reading arrives or you resume on the treasury page.`,
        at: iso(now),
        actions: ['why'],
      });
    }
  }

  // Claude could not sign in three times in half an hour: a real logout, which only he can fix (claude-auth.ts).
  if (signInNeeded(now)) {
    drafts.push({
      id: 'signin',
      kind: 'signin',
      repo: null,
      title: SIGN_IN_TITLE,
      text: 'Claude could not sign in three times in half an hour, so the city holds Claude work and tries again every ten minutes. Local models carry on. Run claude in a terminal and sign in.',
      at: iso(now),
      actions: ['why'],
    });
  }

  // The week's tour, on a Monday morning: the week that just ended.
  let tour: Tour | null = null;
  if (new Date(now).getDay() === 1) {
    const week = mondayOf(now - 7 * DAY_MS);
    tour = opts.tour(week);
    if (tour && realStops(tour) > 0) {
      drafts.push({
        id: `tour:${tour.week}`,
        kind: 'tour',
        repo: null,
        title: 'The week in the city',
        text: `A walk through last week, ${plural(realStops(tour), 'stop')} in about ${Math.round(tour.seconds)} seconds. Escape ends it.`,
        at: tour.to,
        actions: ['tour'],
        figures: { kind: 'tour', stops: realStops(tour), seconds: Math.round(tour.seconds) },
      });
    }
  }
  return { drafts, tour, treasury: t };
}

/**
 * The section each kind stands in. The waiting list goes out in time order; the page stands it in two, as the Jobs
 * page does (Dec 3): Waiting on you (sign in, a halt, the autonomy ask, the PRs) first, then Proposed (brief-words
 * waitingParts). The waiting count is the sum of both.
 */
const SECTION: Record<BriefItemKind, keyof Brief['sections']> = {
  pr: 'waiting',
  proposal: 'waiting',
  halt: 'waiting',
  merged: 'overnight',
  failed: 'overnight',
  revert: 'overnight',
  note: 'overnight',
  audit: 'overnight',
  usage: 'recommendations',
  stale: 'recommendations',
  'audit-due': 'recommendations',
  milestone: 'city',
  tour: 'city',
  // Phase 4: an ask for autonomy waits on him; an act under a grant is news from the night; a graduate is the city's.
  autonomy: 'waiting',
  acted: 'overnight',
  graduate: 'city',
  // Dec 1: a maintenance fix PR waits on him like the city's own.
  fix: 'waiting',
  // Dec 2: only he can sign Claude in again.
  signin: 'waiting',
  // Dec 6: a default branch red on GitHub's checks (main-ci.ts) waits on him: the city cannot fix a workflow by itself.
  ci: 'waiting',
};

/** The stored report data of each day, newest written last. */
function storedReports(): Map<string, ReportData> {
  const out = new Map<string, ReportData>();
  for (const e of query({ kind: 'report.written' })) {
    const d = e.data as { day: string; data?: ReportData };
    if (d.data) out.set(d.day, d.data);
  }
  return out;
}

/** The window's numbers: today's report data plus the stored reports of the earlier days in the window, never recomputed. */
function numbers(since: string, today: string): { all: number; audit: number; merged: number; failed: number } {
  // By calendar day, not by 24 hours: a day that changes the clocks is 23 or 25 hours long.
  const days: string[] = [];
  const s = new Date(Date.parse(since));
  for (let d = new Date(s.getFullYear(), s.getMonth(), s.getDate()); localDay(d.getTime()) < today; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) days.push(localDay(d.getTime()));
  const stored = storedReports();
  const sum = { all: 0, audit: 0, merged: 0, failed: 0 };
  const add = (r: ReportData) => {
    sum.all += r.spend?.total?.all ?? 0;
    // Reports written before the audit existed have no audit total.
    sum.audit += r.spend?.total?.audit ?? 0;
    sum.merged += r.jobs?.merged?.length ?? 0;
    sum.failed += r.jobs?.failed?.length ?? 0;
  };
  for (const d of days) {
    const r = stored.get(d);
    if (r) add(r);
  }
  add(reportData(today));
  return sum;
}

/** Lines that stand from day to day as advice: they never open the brief before the city by themselves. */
const STANDING: ReadonlySet<BriefItemKind> = new Set(['audit-due', 'usage']);

/**
 * Whether he dismissed the repo's "never audited" line on an earlier day,
 * with nothing changed since: no market turned on and no connect after the
 * dismissal. (On the day he dismisses it, the item stays, showing it.)
 */
function auditDueDismissed(repo: string, today: string): boolean {
  const id = `audit-due:${repo}`;
  const dismissed = query({ kind: 'brief.action' })
    .filter((e) => (e.data as { itemId?: string; action?: string }).itemId === id && (e.data as { action?: string }).action === 'dismiss')
    .map((e) => e.at)
    .sort()
    .at(-1);
  if (!dismissed || localDay(Date.parse(dismissed)) >= today) return false;
  const changed = [
    ...query({ kind: 'repo.patched' }).filter((e) => {
      const d = e.data as { repo?: string; patch?: { market?: boolean } };
      return d.repo === repo && d.patch?.market === true;
    }),
    ...query({ kind: 'repo.connected' }).filter((e) => (e.data as { repo?: string }).repo === repo),
  ]
    .map((e) => e.at)
    .sort()
    .at(-1);
  return !changed || changed <= dismissed;
}

/** The brief item of a repo's red default branch at `sha` (main-ci.ts). */
const mainCiItemId = (repo: string, sha: string): string => `main-ci:${repo}@${sha}`;

/** Whether he dismissed item `id` on a day before `today` (on the day he dismisses it, the item stays, showing it). */
function dismissedBefore(id: string, today: string): boolean {
  return query({ kind: 'brief.action' }).some((e) => {
    const d = e.data as { itemId?: string; action?: string };
    return d.itemId === id && d.action === 'dismiss' && localDay(Date.parse(e.at)) < today;
  });
}

/** Whether the city has Claude work waiting: a job to bid on or under way on a market-on repo, or an audit waiting or reading. */
function wantsToSpend(repos: Repo[]): boolean {
  const on = new Set(repos.filter((r) => r.market && !r.halted).map((r) => r.fullName));
  const live = new Set(['open', 'bidding', 'awarded', 'running', 'inspecting', 'shipping']);
  if (listJobs().some((j) => on.has(j.repo) && live.has(j.status))) return true;
  return listAudits({ status: ['waiting', 'preparing', 'installing', 'reading'] }).length > 0;
}

// ---------------------------------------------------------------- triage at work (Phase 4 Task 14)

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * A trusted triage net at work on the brief, with the school on (both read
 * now, through `predictor`): the recommendations ordered by its P(he acts),
 * highest first, and on each item he can still re-tier a quiet suggestion
 * of the tier it would rank highest, when that is not the item's own. It
 * never sets a tier, never moves an item between sections, and a net with
 * nothing to say for any one recommendation leaves their order as it was.
 * Nothing here can break the brief.
 */
function triage(sections: Brief['sections'], now: number): void {
  try {
    if (!getSettings().school.enabled) return;
    // The net read once for the whole build (Dec 3), not once an ask: some hundred asks a build.
    const triageNet = predictor('triage');
    // A maintenance fix PR is never put to a net, nor counted in the positions it reads (school/datasets.ts leaves it out too).
    const all = [...sections.waiting, ...sections.overnight, ...sections.recommendations, ...sections.city].filter((it) => it.kind !== 'fix');
    const position = new Map(all.map((it, i) => [it.id, i]));
    const d = new Date(now);
    const day = localDay(now);
    const shares = new Map<string, number | null>();
    const share = (repo: string | null): number | null => {
      if (!repo) return null;
      if (!shares.has(repo)) shares.set(repo, repoAcceptShare(repo, day));
      return shares.get(repo) ?? null;
    };
    const ask = (it: BriefItem, tier: Tier | null): number | null => {
      const at = Date.parse(it.at);
      const raw: RawRow = {
        kind: it.kind,
        tier,
        hours_since_at: Number.isFinite(at) ? (now - at) / 3_600_000 : null,
        weekday: WEEKDAYS[d.getDay()],
        first_open_hour: d.getHours() + d.getMinutes() / 60,
        position: position.get(it.id) ?? 0,
        repo_accept_share: share(it.repo),
      };
      return triageNet(raw)?.p ?? null;
    };
    const recs = sections.recommendations.map((it) => ({ it, p: ask(it, it.tier) }));
    if (recs.length > 1 && recs.every((r) => r.p !== null)) {
      // a stable sort: equal odds keep their time order
      sections.recommendations = recs.sort((a, b) => (b.p as number) - (a.p as number)).map((r) => r.it);
    }
    for (const it of all) {
      if (!it.tier || it.acted || !it.actions.includes('tier')) continue;
      const odds = TIERS.map((t) => ({ t, p: ask(it, t) }));
      if (odds.some((o) => o.p === null)) continue;
      const own = odds.find((o) => o.t === it.tier)!;
      const best = odds.reduce((a, b) => ((b.p as number) > (a.p as number) ? b : a), own);
      if (best.t !== it.tier) it.suggestion = `Triage would suggest the ${best.t} tier; the tier is yours to set.`;
    }
  } catch (err) {
    console.error('palimpsest: triage could not read the brief:', err);
  }
}

/** The first `brief.opened` of today, or null. */
function openedToday(day: string): LedgerEntry | null {
  return query({ kind: 'brief.opened' }).find((e) => (e.data as { day?: string }).day === day) ?? null;
}

/** The brief as it stands now: the items of the window with his actions on them, the lead, the usage and the tour. Records nothing. */
export function briefData(now: number, opts: BriefOptions = {}): Brief {
  const day = localDay(now);
  const since = briefSince(now);
  const { drafts, tour, treasury: read } = gather(since, now, opts);
  const items = new Map<string, BriefItem>();
  for (const d of drafts) items.set(d.id, toItem(d));
  // His actions in the window: the newest per item.
  applyActions(items, since);
  const sections: Brief['sections'] = { waiting: [], overnight: [], recommendations: [], city: [] };
  for (const it of items.values()) sections[SECTION[it.kind]].push(it);
  for (const s of Object.values(sections)) s.sort((a, b) => a.at.localeCompare(b.at));
  triage(sections, now);
  const all = [...sections.waiting, ...sections.overnight, ...sections.recommendations, ...sections.city];
  const firstOpen = openedToday(day) === null;
  // The treasury gather read already: his transcripts are read once per brief, not twice.
  const t = read ?? treasury(now);
  const n = numbers(since, day);
  const open = sections.waiting.filter((i) => !briefHandled(i)).length;
  return {
    day,
    since,
    firstOpen,
    // The brief opens before the city only for news or what waits on him: never for a standing recommendation alone.
    due: firstOpen && all.some((it) => !STANDING.has(it.kind) && !it.acted),
    lead: plain(briefLead(open, n.merged, n.all, since, day), 600),
    counts: { waiting: open, merged: n.merged, spent: n.all },
    usage: { fiveHour: t.fiveHour, sevenDay: t.sevenDay, todayCapPct: t.todayCapPct?.pct ?? null, paused: t.paused ? { reason: t.paused.reason, detail: plain(t.paused.detail, 300) } : null },
    sections,
    tour: tour ? { week: tour.week, stops: realStops(tour) } : null,
  };
}

/** How long a built brief answers the page's reads while nothing in the database or the engine has moved. */
export const SHARED_BRIEF_MS = 1_000;
let shared: { key: string; at: number; brief: Brief } | null = null;
let builds = 0;
// Any engine event may change what the brief says (a fix PR found, a run moved): the next read builds afresh.
subscribe(() => {
  shared = null;
});

/** What the database is now: this connection's writes so far and the others' commits, on this home's file. */
function stateKey(): string {
  const db = openDb();
  const changes = (db.prepare('SELECT total_changes() AS c').get() as { c: number }).c;
  const version = (db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
  return `${join(home(), 'palimpsest.db')}|${changes}|${version}`;
}

/**
 * The brief for the page's reads (Dec 3): one build answers every read that
 * comes within SHARED_BRIEF_MS of it while no row was written, by the engine
 * or anyone else, and no event was emitted. An event makes the Brief, the
 * palette and the window read it at once; they share one build instead of
 * each holding the engine's one thread for their own.
 */
export function sharedBrief(now: number = Date.now()): Brief {
  const key = stateKey();
  if (shared && shared.key === key && now >= shared.at && now - shared.at < SHARED_BRIEF_MS) return shared.brief;
  builds++;
  const brief = briefData(now);
  // The key from before the build: anything written while it read (another process's commit) makes the next read build again.
  shared = { key, at: now, brief };
  return brief;
}

/** Briefs sharedBrief has built. For tests. */
export function sharedBriefBuilds(): number {
  return builds;
}

/** Every item of a brief in section order. */
export function briefItems(b: Brief): BriefItem[] {
  return [...b.sections.waiting, ...b.sections.overnight, ...b.sections.recommendations, ...b.sections.city];
}

/**
 * The brief when he opens the app: the first time each local day it records
 * `brief.opened { day, since, items }` (empty morning or not) and says
 * `firstOpen: true`; a later open the same day returns the same items and
 * records nothing more.
 */
export function openBrief(now: number, opts: BriefOptions = {}): Brief {
  const b = briefData(now, opts);
  if (b.firstOpen) {
    const items = briefItems(b).map((i) => i.id);
    record('brief.opened', { day: b.day, since: b.since, items, at: iso(now) });
    emit('brief.opened', { day: b.day, since: b.since, items });
  }
  return b;
}

/** The limit he may set for today: clamped to [5, hardStopPct - 5] (ruling 10). */
export function clampTodayCap(pct: number, hardStopPct: number): number {
  const ceiling = Math.max(5, hardStopPct - 5);
  return Math.min(ceiling, Math.max(5, Math.round(pct)));
}

/**
 * One of his actions on a brief item (ruling 9). Refuses an action the item
 * does not offer, or an item that is not in the brief, with an Error that
 * names it and writes nothing. Otherwise does the thing, records
 * `brief.action { day, itemId, kind, action, taught, at, patch }`, emits it
 * and returns the item with his action on it and what the action produced.
 */
export function actOn(itemId: string, action: BriefAction, body: { tier?: Tier; pct?: number } = {}, now: number = Date.now(), opts: BriefOptions = {}): { item: BriefItem; result: unknown } {
  // Dec 2: the item alone, never the whole brief, so a press is answered at once however much the brief has to read.
  const item = itemNow(itemId, now, opts);
  if (!item) throw new Error(`no brief item ${itemId}`);
  const day = localDay(now);
  if (!item.actions.includes(action)) throw new Error(`${itemId} does not offer ${action}`);
  const patch: { tier?: Tier; pct?: number } = {};
  let result: unknown = null;
  const jobId = item.refs.jobId;
  switch (action) {
    case 'accept':
      result = acceptProposed(jobId!);
      break;
    case 'tier': {
      if (!body.tier || !TIERS.includes(body.tier)) throw new Error('tier needs one of low, normal or high');
      patch.tier = body.tier;
      result = setTier(jobId!, body.tier);
      break;
    }
    case 'dismiss':
      // A proposal is withdrawn by him and its key stays taken; any other line is only hidden.
      result = item.kind === 'proposal' ? dismissProposed(jobId!) : null;
      break;
    case 'retry':
      result = repost(jobId!);
      break;
    case 'resume':
      result = resumeRepo(item.repo!, iso(now));
      break;
    case 'cap': {
      if (typeof body.pct !== 'number' || !Number.isFinite(body.pct)) throw new Error('cap needs pct, a number');
      const pct = clampTodayCap(body.pct, getSettings().hardStopPct);
      patch.pct = pct;
      result = patchSettings({ todayCapPct: { day, pct } }).todayCapPct;
      break;
    }
    case 'audit': {
      const repo = item.repo ? getRepo(item.repo) : null;
      if (!repo) throw new Error(`no repo ${item.repo}`);
      result = queueAudit(repo, 'brief', now);
      break;
    }
    case 'grant':
    case 'decline': {
      // Only his action grants (ruling 17): from the open ask this line is.
      const pair = pairOf(itemId);
      if (!pair) throw new Error(`${itemId} names no pair`);
      result = action === 'grant' ? grant(pair.kind, pair.repo, now) : decline(pair.kind, pair.repo, now);
      break;
    }
    case 'revoke': {
      const act = actOf(itemId);
      if (!act) throw new Error(`${itemId} names no act`);
      result = revoke(act.kind, act.repo, 'him', act.jobId, now);
      break;
    }
    default:
      // why, diff, fly, open-pr and tour change nothing in the engine; the UI does the thing, and the ledger keeps that he did.
      break;
  }
  const at = iso(now);
  const taught = TAUGHT.includes(action);
  const row = { day, itemId, kind: item.kind, action, taught, at, patch };
  record('brief.action', row);
  emit('brief.action', row);
  const acted = settle(item, action, at);
  if (action === 'tier' && patch.tier) {
    acted.tier = patch.tier;
    acted.figures = { kind: 'proposal', cost: TIER_VALUE[patch.tier] };
  }
  return { item: acted, result };
}
