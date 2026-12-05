/**
 * The job board (#/jobs), rebuilt on the screens' shell (screens redesign
 * stage 4, Task 6): the first screen after the Brief, and the pattern Repos
 * and Firms follow. The panel, the brackets, the rail, the three panes, the
 * stream, the head's fold, the keys, the readouts and the pins are the
 * shell's (os/screen.ts); what is the board's own is its signature, the
 * pipeline rail across the head, and its live instruments: a bidding row's
 * round as a rangefinder counting its window down, over the bids as a ranked
 * ladder, the lead lit and a fresh bid sweeping in; a running row's stages
 * as a tick strip.
 *
 * Jobs stand in the sections he reads them in, under Post a job: waiting on
 * you first, so nothing waiting on him is ever below the fold, then
 * proposed, bidding, running, done today, failed, halted. Every change arrives from the
 * event stream without a reload. Every action is the same call to the engine
 * it always was (tools/fixtures/jobs-act-calls.json holds them), weighed by
 * consequence (Task 5's table), and a refusal says the engine's reason.
 *
 * While the board is open the city's plates give way to its pins: each job
 * proposed, bidding, running or waiting has a numbered pin over its floor
 * (its repo's district when the floor does not stand), at most 20 of them,
 * those nearest what the list shows. The lock follows the row under the
 * pointer, then the row holding focus. A row is drawn in parts, each redrawn
 * only when what it shows changed, so a bid landing on a hovered or focused
 * round leaves its keys, its focus and its lock where they were (Review
 * Focus 2).
 *
 * Every title and body came from GitHub or from him: cleaned (board.ts
 * cleanText) and set as text, never as markup.
 */
import type { AuditView, Bid, FirmView, Job, JobDetail, Repo, RunStage, RunView, Tier } from '../../../shared/types';
import { estimateCellTip, estimateHeaderTip, estimateSource } from './bid-words';
import { MAX_ATTEMPTS, TIER_VALUE } from '../../../shared/market-rules';
import { api, ApiError, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { BOARD_SOURCES, bidOrder, boardSections, cleanText, closesIn, eligible, excerpt, githubUrl, LIVE_STAGES, money, pct, type Section, sectionCount, sectionOf, stageOf, stripStage } from './board';
import {
  auditLink,
  auditTip,
  boardEmpty,
  boardFigures,
  byWords,
  type Detail,
  jobPinFigure,
  jobReadouts,
  keyAria,
  ladderHead,
  marketOff,
  prLink,
  RAIL,
  railAria,
  railSegAria,
  refusalWords,
  runOf as runOfDetail,
  satOutKey,
  satOutWords,
  shortName,
  sourceWord,
  TIER_NAMES,
  tierAria,
  troubleWords,
  valueTip,
  withdrawAsk,
  WORDS,
} from './jobs-words';
import { ago, el } from './controls';
import { longDate } from './story';
import { namesOf } from './pages';
import { externalLink } from './external';
import { osField, osKey, osRadios, revealChecked, stripRadios, weighKey, type Weight } from './os/control';
import { stillMotion } from './os/motion';
import type { OsCity, PinTarget } from './os/pins';
import { figure, rangefinder, readoutRow, tickStrip, type Readout } from './os/readout';
import { mountScreen } from './os/screen';
import { subjectKey } from './os/subject';
import './jobs.css';

export interface JobsScreen {
  /** Opens the board; with a job id, scrolls to that job and marks it. */
  show(jobId?: string | null): void;
  hide(): void;
}

export interface JobsOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: with it, each job in flight is pinned over its floor. */
  city?: OsCity;
}

/** How long a bid that just arrived keeps its mark. */
const FRESH_MS = 2400;
/** The sections whose jobs are pinned in the city: the work still moving. */
const PINNED = new Set(['proposed', 'bidding', 'running', 'waiting']);
/** At most this many pins, those nearest what the list shows (Review Focus 4). */
const PIN_CAP = 20;

/** What one action is called in a refusal: "Accept refused: only a proposed job can be accepted." */
function refusal(what: string, err: unknown): string {
  // A fetch that never reached the engine throws a TypeError ("Failed to fetch"): say that plainly.
  if (err instanceof TypeError) return `${what} failed: the engine did not answer, so nothing changed.`;
  const msg = err instanceof Error ? err.message : String(err);
  return refusalWords(what, msg, err instanceof ApiError && err.status >= 500);
}

// ---------------------------------------------------------------- drawing in parts

/** One part of a host: its name, what it shows (compared as JSON), and how to draw it. */
type Part = [name: string, key: unknown, build: () => HTMLElement | null];

const partsOf = new WeakMap<HTMLElement, Map<string, { key: string; el: HTMLElement | null }>>();

/** The focus mark of the element holding focus inside `node`: its data-focus, so a redrawn part can take it back. */
function focusMark(node: HTMLElement | null): string | null {
  const a = document.activeElement as HTMLElement | null;
  if (!node || !a || !node.contains(a)) return null;
  return a.closest<HTMLElement>('[data-focus]')?.dataset.focus ?? null;
}

/**
 * Sets `host`'s children to its parts, in order, drawing again only the parts whose key changed; a part that held
 * focus gives it to the same key in its new drawing. Nodes that stay are never moved, so focus inside them stays.
 */
function patch(host: HTMLElement, parts: Part[]): void {
  const had = partsOf.get(host) ?? new Map<string, { key: string; el: HTMLElement | null }>();
  const now = new Map<string, { key: string; el: HTMLElement | null }>();
  const want: HTMLElement[] = [];
  const refocus: string[] = [];
  for (const [name, key, build] of parts) {
    const k = JSON.stringify(key ?? null);
    const old = had.get(name);
    let node: HTMLElement | null;
    if (old && old.key === k) node = old.el;
    else {
      const mark = focusMark(old?.el ?? null);
      if (mark) refocus.push(mark);
      node = build();
    }
    now.set(name, { key: k, el: node });
    if (node) want.push(node);
  }
  partsOf.set(host, now);
  place(host, want);
  for (const mark of refocus) host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
}

/** The part named `name` of `host`, as last drawn. */
const partOf = (host: HTMLElement, name: string): HTMLElement | null => partsOf.get(host)?.get(name)?.el ?? null;

/** Sets `host`'s children to `want` in order: the ones not wanted go first, so no kept node is ever moved needlessly. */
function place(host: HTMLElement, want: HTMLElement[]): void {
  const keep = new Set<Element>(want);
  for (const c of [...host.children]) if (!keep.has(c)) c.remove();
  want.forEach((n, i) => {
    if (host.children[i] !== n) host.insertBefore(n, host.children[i] ?? null);
  });
}

/** A key with its focus mark, so a redraw gives focus back to it. */
function key(label: string, weight: Weight, focus: string, onClick: () => void, opts: { sum?: string; className?: string; aria?: string; disabled?: boolean } = {}): HTMLButtonElement {
  const b = osKey(label, weight, onClick, { sum: opts.sum, className: opts.className });
  b.dataset.focus = focus;
  if (opts.aria) b.setAttribute('aria-label', opts.aria);
  if (opts.disabled) b.disabled = true;
  return b;
}

/** A link dressed as a look key. */
function linkKey(a: HTMLAnchorElement, label: string, focus: string): HTMLAnchorElement {
  a.append(el('span', 'os-key-label', label));
  a.dataset.focus = focus;
  weighKey(a, 'look');
  return a;
}

const sumOf = (n: number): string => `${money(n)} cr`;

/** Where a job stands in the city: its floor while the floor stands, else its repo's district. */
function subjectOf(j: Job, city: OsCity | undefined): string {
  if (j.floorId) {
    const floor = subjectKey({ kind: 'floor', repo: j.repo, floorId: j.floorId });
    if (city?.frameOf(floor)) return floor;
  }
  return subjectKey({ kind: 'repo', repo: j.repo });
}

/** What a section's row shows on the board: a job alone, one proposal made for several repos, one audit's proposals, a halted repo. */
type Item = { kind: 'job'; sec: Section['key']; j: Job } | { kind: 'group'; id: string; js: Job[] } | { kind: 'audit'; id: string; repo: string; auditId: string; js: Job[] } | { kind: 'halted'; r: Repo };

/**
 * The proposals as they stand: an audit's proposals together under the audit, one group per repo and audit (by
 * repo name); the same proposal on several repos as one row; any other proposal on its own.
 */
function proposedItems(list: Job[]): Item[] {
  const fromAudits = new Map<string, Job[]>();
  const groups = new Map<string, Job[]>();
  for (const j of list) {
    if (j.source === 'proposal' && j.proposal?.auditId) {
      const k = `${j.repo}|${j.proposal.auditId}`;
      fromAudits.set(k, [...(fromAudits.get(k) ?? []), j]);
      continue;
    }
    const k = `${j.source}|${cleanText(j.title, 160)}`;
    groups.set(k, [...(groups.get(k) ?? []), j]);
  }
  const audited: Item[] = [...fromAudits.entries()]
    .sort(([a], [b]) => shortName(a.split('|')[0]).localeCompare(shortName(b.split('|')[0])))
    .map(([k, js]) => {
      const [repo, auditId] = k.split('|');
      return { kind: 'audit', id: `audit:${k}`, repo, auditId, js };
    });
  const rest: Item[] = [...groups.entries()].map(([k, js]) => (js.length === 1 ? { kind: 'job', sec: 'proposed', j: js[0] } : { kind: 'group', id: `group:${k}`, js }));
  return [...audited, ...rest];
}

const itemId = (it: Item): string => (it.kind === 'job' ? it.j.id : it.kind === 'halted' ? `repo:${it.r.fullName}` : it.id);
const itemJobs = (it: Item): Job[] => (it.kind === 'job' ? [it.j] : it.kind === 'halted' ? [] : it.js);

export function createJobs(parent: HTMLElement, opts: JobsOptions): JobsScreen {
  const screen = mountScreen(parent, 'jobs', { title: WORDS.title, onDismiss: opts.onDismiss, city: opts.city, quietPins: false, cap: PIN_CAP });
  const { sheet, head, list: body } = screen;

  // ---------------------------------------------------------------- the head: the figures, the pipeline rail, the filter

  const figs = el('div', 'jobs-figs');
  const rail = el('div', 'jobs-rail');
  rail.setAttribute('role', 'group');
  const filterHost = el('div', 'jobs-filter-host');
  // The slim bar the head folds to once the list scrolls: the title and the rail in small, for the eye.
  const slim = el('div', 'jobs-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimRail = el('div', 'jobs-rail is-slim');
  slim.append(el('span', 'jobs-slim-title', WORDS.title), slimRail);
  head.append(figs, rail, filterHost, slim);

  const trouble = el('div', 'jobs-trouble');
  trouble.hidden = true;
  const boardEl = el('div', 'jobs-board');
  const empty = el('p', 'jobs-empty');
  empty.hidden = true;
  body.append(trouble, boardEl, empty);

  // ---------------------------------------------------------------- state

  const jobs = new Map<string, Job>();
  const details = new Map<string, Detail>();
  /** Run id to job id, for the run events. */
  const runJob = new Map<string, string>();
  let repos: Repo[] = [];
  let firms: FirmView[] = [];
  let names = namesOf([]);
  /** The round's length, for its rangefinder (the engine's setting; 120 s until read). */
  let windowMs = 120_000;
  let only: string | null = null;
  let focusId: string | null = null;
  /** The engine's refusal of an action, shown on the row (or repo) it was taken on until the next change. */
  const errors = new Map<string, string>();
  /** Rows asking "Withdraw this job?" */
  const confirming = new Set<string>();
  /** Actions in flight, by row. */
  const busy = new Set<string>();
  /** Bids that arrived while the board was open, marked for a moment. */
  const fresh = new Map<string, number>();
  /** Rounds whose sit-outs are open. */
  const satOpen = new Set<string>();
  /** Each row's element, by item id: kept across renders, drawn in parts. */
  const rows = new Map<string, HTMLElement>();
  let loaded = false;
  /** The audits behind the proposals on the board, read once each (again when one ends), for the claim behind each proposal. */
  const audits = new Map<string, AuditView | null>();
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const agentName = (id: string): string => names.agent(id);
  const firmName = (id: string): string => names.firm(id);
  const repoOf = (fullName: string): Repo | undefined => repos.find((r) => r.fullName === fullName);
  const runOf = (j: Job): RunView | null => runOfDetail(j, details.get(j.id));

  // ---------------------------------------------------------------- data

  /** Sections whose rows need the job's bids or runs. */
  const NEEDS_DETAIL = new Set(['bidding', 'running', 'waiting', 'done', 'failed', 'halted']);

  const reading = new Map<string, Promise<void>>();
  function readDetail(id: string): Promise<void> {
    const inflight = reading.get(id);
    if (inflight) {
      // One more read after the one in flight, so an event that lands meanwhile is not lost.
      return inflight.then(() => readDetail(id));
    }
    const p = api
      .job(id)
      .then((d) => {
        jobs.set(id, d.job);
        details.set(id, { round: d.job.bidsCloseAt, bids: d.bids, satOut: d.satOut ?? [], runs: d.runs, eligible: eligible(d.job, firms).length });
        for (const r of d.runs) runJob.set(r.id, id);
      })
      .catch(() => {})
      .finally(() => {
        reading.delete(id);
        render();
      });
    reading.set(id, p);
    return p;
  }

  /** Jobs the event stream brought while a load was in flight, which the load's older read must not undo. */
  let heard: Map<string, Job> | null = null;

  async function load(): Promise<void> {
    const since = new Map<string, Job>();
    heard = since;
    try {
      const [js, rs, fs, st] = await Promise.all([api.jobs(), api.repos(), api.firms().catch(() => [] as FirmView[]), api.settings().catch(() => null)]);
      jobs.clear();
      for (const j of js) jobs.set(j.id, j);
      for (const [id, j] of since) jobs.set(id, j);
      for (const [id, j] of moved) jobs.set(id, j);
      repos = rs;
      setFirms(fs);
      if (st && Number.isFinite(st.bidWindowSec) && st.bidWindowSec > 0) windowMs = st.bidWindowSec * 1000;
      trouble.hidden = true;
    } catch (err) {
      if (heard === since) heard = null;
      const retry = key(WORDS.tryAgain, 'look', 'retry', () => void load(), { className: 'jobs-retry' });
      trouble.replaceChildren(el('p', 'jobs-trouble-text', troubleWords(err instanceof Error ? err.message : String(err))), retry);
      trouble.hidden = false;
      return;
    }
    if (heard === since) heard = null;
    loaded = true;
    render();
    const now = Date.now();
    await Promise.all([...jobs.values()].filter((j) => NEEDS_DETAIL.has(sectionOf(j, now) ?? '')).map((j) => readDetail(j.id)));
    if (focusId) reveal(focusId);
  }

  function setFirms(fs: FirmView[]): void {
    firms = fs;
    names = namesOf(fs);
    // Who may answer each round, counted again with the firms as they now stand.
    for (const [id, d] of details) {
      const j = jobs.get(id);
      if (j) d.eligible = eligible(j, firms).length;
    }
  }

  /** Reads an audit a proposal on the board came from; the board redraws once it is in. */
  function readAudit(id: string, again = false): void {
    if (audits.has(id) && !again) return;
    if (!audits.has(id)) audits.set(id, null);
    void api.audit(id).then(
      (v) => {
        audits.set(id, v);
        render();
      },
      () => {},
    );
  }

  const readRepos = (): void => {
    void api.repos().then((rs) => {
      repos = rs;
      render();
    }, () => {});
  };
  const readFirms = (): void => {
    void api.firms().then((fs) => {
      setFirms(fs);
      render();
    }, () => {});
  };

  /**
   * Whether an answer can join the bids already shown: the job is taking bids
   * and its round is the one they were read in. An answer from another round
   * (a repost, a new window) reads the job's bids again instead.
   */
  function inRound(jobId: string, d: Detail): boolean {
    const j = jobs.get(jobId);
    return !!j && j.status === 'bidding' && j.bidsCloseAt === d.round;
  }

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.reconnected') {
      void load();
      return;
    }
    const data = (e.data ?? {}) as Record<string, any>;
    switch (e.type) {
      case 'job.posted':
      case 'job.proposed':
      case 'job.changed': {
        const j = data.job as Job | undefined;
        if (!j?.id) return;
        if (moved.has(j.id) && j.status === 'proposed') return;
        jobs.set(j.id, j);
        heard?.set(j.id, j);
        errors.delete(j.id);
        confirming.delete(j.id);
        if (NEEDS_DETAIL.has(sectionOf(j, Date.now()) ?? '')) void readDetail(j.id);
        render();
        return;
      }
      case 'job.awarded':
        if (typeof data.jobId === 'string') void readDetail(data.jobId);
        return;
      case 'bid.placed': {
        const b = data.bid as Bid | undefined;
        if (!b?.jobId) return;
        const d = details.get(b.jobId);
        if (!d || !inRound(b.jobId, d)) {
          void readDetail(b.jobId);
          return;
        }
        if (!d.bids.some((x) => x.id === b.id)) d.bids.push(b);
        fresh.set(b.id, Date.now());
        setTimeout(() => {
          fresh.delete(b.id);
          render();
        }, FRESH_MS);
        render();
        return;
      }
      case 'bid.satOut': {
        const s = data.satOut as (JobDetail['satOut'][number] & { jobId: string }) | undefined;
        if (!s?.jobId) return;
        const d = details.get(s.jobId);
        if (!d || !inRound(s.jobId, d)) {
          void readDetail(s.jobId);
          return;
        }
        if (!d.satOut.some((x) => x.agentId === s.agentId)) d.satOut.push({ agentId: s.agentId, firmId: s.firmId, reason: s.reason, at: s.at });
        render();
        return;
      }
      case 'run.started': {
        const r = data.run as RunView | undefined;
        if (r?.jobId) {
          runJob.set(r.id, r.jobId);
          void readDetail(r.jobId);
        }
        return;
      }
      case 'run.stage':
      case 'run.progress': {
        const jobId = runJob.get(data.runId);
        const d = jobId ? details.get(jobId) : undefined;
        const r = d?.runs.find((x) => x.id === data.runId);
        if (!r) return;
        if (e.type === 'run.stage') r.stage = data.stage;
        else r.progress = data.progress;
        render();
        return;
      }
      case 'run.ended':
      case 'inspection.done':
      case 'merge.detected': {
        const runId = data.runId ?? data.inspection?.runId;
        const jobId = data.jobId ?? (runId ? runJob.get(runId) : undefined);
        if (jobId) void readDetail(jobId);
        return;
      }
      case 'audit.ended': {
        const id = data.audit?.id ?? data.auditId;
        if (typeof id === 'string' && audits.has(id)) readAudit(id, true);
        return;
      }
      case 'repo.halted':
      case 'repo.resumed':
      case 'repo.patched':
      case 'repo.connected':
      case 'repo.disconnected':
      case 'repo.analyzed':
        readRepos();
        return;
      case 'agent.hired':
      case 'agent.retired':
      case 'firm.bankrupt':
      case 'firm.dissolved':
      case 'tower.sold':
        readFirms();
        return;
      default:
    }
  }

  // ---------------------------------------------------------------- actions

  /**
   * Jobs he moved at the press, before the engine answered (Dec 2): a
   * dismissed proposal leaves the board at once and an accepted one goes up
   * for bids. A read or an event that still has it proposed meanwhile does
   * not bring it back; a refusal does, with the reason under it.
   */
  const moved = new Map<string, Job>();

  async function act(id: string, what: string, call: () => Promise<unknown>, after?: (v: unknown) => void, mine?: Job): Promise<void> {
    if (busy.has(id)) return;
    busy.add(id);
    errors.delete(id);
    const was = jobs.get(id);
    if (mine) {
      moved.set(id, mine);
      jobs.set(id, mine);
    }
    render();
    try {
      const v = await call();
      moved.delete(id);
      after?.(v);
    } catch (err) {
      if (moved.delete(id) && was) jobs.set(id, was);
      errors.set(id, refusal(what, err));
    } finally {
      busy.delete(id);
      confirming.delete(id);
      render();
    }
  }

  const takeJob = (v: unknown): void => {
    const j = v as Job | null;
    if (j?.id) {
      jobs.set(j.id, j);
      if (NEEDS_DETAIL.has(sectionOf(j, Date.now()) ?? '')) void readDetail(j.id);
    }
  };
  const actJob = (j: Job, what: string, call: () => Promise<unknown>, mine?: Job): Promise<void> => act(j.id, what, call, takeJob, mine);
  /** The proposal as his press leaves it, shown until the engine answers: dismissed (withdrawn by him) or posted (open). */
  const pressed = (j: Job, to: 'withdrawn' | 'open'): Job =>
    to === 'withdrawn' ? { ...j, status: 'withdrawn', withdrawnBy: 'him', closedAt: new Date().toISOString() } : { ...j, status: 'open' };

  // ---------------------------------------------------------------- the keys

  const accept = (j: Job): HTMLElement =>
    key(WORDS.accept, 'spend', `${j.id}:accept`, () => void actJob(j, WORDS.accept, () => api.acceptJob(j.id), pressed(j, 'open')), {
      className: 'job-accept',
      sum: sumOf(TIER_VALUE[j.tier] ?? j.value),
      aria: `${keyAria(WORDS.accept, j.title)}, ${sumOf(TIER_VALUE[j.tier] ?? j.value)}`,
      disabled: busy.has(j.id),
    });
  const dismiss = (j: Job): HTMLElement =>
    key(WORDS.dismiss, 'decide', `${j.id}:dismiss`, () => void actJob(j, WORDS.dismiss, () => api.dismissJob(j.id), pressed(j, 'withdrawn')), { className: 'job-dismiss', aria: keyAria(WORDS.dismiss, j.title), disabled: busy.has(j.id) });

  /** Withdraw, asked once more before it is sent: a running job's work is stopped and lost. */
  function withdrawKeys(j: Job): HTMLElement[] {
    if (confirming.has(j.id)) {
      const live = j.status === 'running' || j.status === 'inspecting' || (j.status === 'awarded' && !!j.runId);
      return [
        el('span', 'job-ask', withdrawAsk(live)),
        key(WORDS.keepIt, 'look', `${j.id}:no`, () => {
          confirming.delete(j.id);
          refocus = `${j.id}:withdraw`;
          render();
        }, { className: 'job-no' }),
        key(WORDS.withdraw, 'decide', `${j.id}:yes`, () => void actJob(j, WORDS.withdraw, () => api.withdrawJob(j.id)), { className: 'job-yes', disabled: busy.has(j.id) }),
      ];
    }
    return [
      key(WORDS.withdraw, 'look', `${j.id}:withdraw`, () => {
        confirming.add(j.id);
        refocus = `${j.id}:no`;
        render();
      }, { className: 'job-withdraw-btn', aria: keyAria(WORDS.withdraw, j.title) }),
    ];
  }
  /** Where focus goes after the next render, by focus mark. */
  let refocus: string | null = null;

  /** The keys of a job's row, lightest to heaviest, so the key that spends stands at the right edge. */
  function keysOf(sec: Section['key'], j: Job): HTMLElement[] {
    const r = runOf(j);
    switch (sec) {
      case 'proposed':
        return [dismiss(j), accept(j)];
      case 'bidding':
      case 'running':
        return withdrawKeys(j);
      case 'waiting': {
        const url = githubUrl(r?.prUrl);
        // Dec 3: no way to merge a PR while the city brings it up to date with main; it is offered again once clean.
        if (!r?.prNumber || !url || r.refresh?.state === 'updating') return [];
        const a = externalLink(el('a', 'job-pr-link'), url);
        a.setAttribute('aria-label', `${prLink(r.prNumber)}, on GitHub`);
        return [linkKey(a, 'Open PR', `${j.id}:pr`)];
      }
      case 'failed':
        return MAX_ATTEMPTS - j.attempts > 0
          ? [key(WORDS.repost, 'spend', `${j.id}:repost`, () => void actJob(j, WORDS.repost, () => api.repostJob(j.id)), { className: 'job-repost', sum: sumOf(j.value), aria: `${keyAria(WORDS.repost, j.title)}, ${sumOf(j.value)}`, disabled: busy.has(j.id) })]
          : [];
      case 'halted':
        return repoOf(j.repo)?.halted ? [] : [key(WORDS.resume, 'spend', `${j.id}:resume`, () => void actJob(j, WORDS.resume, () => api.resumeJob(j.id)), { className: 'job-resume', aria: keyAria(WORDS.resume, j.title), disabled: busy.has(j.id) })];
      default:
        return [];
    }
  }

  // ---------------------------------------------------------------- a row's parts

  /** The designator: the pin's number in four corner ticks, or a short hairline for a row with no pin. */
  const designator = (n: number | null, cls = 'job-des'): HTMLElement => {
    const d = el('span', `${cls} os-figs`, n === null ? '' : String(n).padStart(2, '0'));
    d.setAttribute('aria-hidden', 'true');
    return d;
  };

  function metaOf(j: Job): HTMLElement {
    const meta = el('p', 'job-meta os-figs');
    meta.append(el('span', 'job-repo', shortName(j.repo)));
    if (j.source === 'issue' && j.issue !== null) {
      const url = githubUrl(j.url);
      const ref = url ? externalLink(el('a', 'job-ref'), url) : el('span', 'job-ref');
      ref.textContent = `#${j.issue}`;
      if (url) ref.title = WORDS.issueTip;
      meta.append(ref);
    }
    meta.append(el('span', 'job-src', sourceWord(j.source)), el('span', 'job-ago', ago(Date.parse(j.postedAt))));
    return meta;
  }

  function headOf(j: Job): HTMLElement {
    const h = el('h3', 'job-head');
    const title = el('a', 'job-title', cleanText(j.title, 160) || WORDS.untitled);
    title.href = placeHref('job', j.id);
    title.dataset.focus = `${j.id}:title`;
    title.title = valueTip(j.tier);
    h.append(title);
    return h;
  }

  function errorOf(id: string): HTMLElement | null {
    const msg = errors.get(id);
    if (!msg) return null;
    const p = el('p', 'job-error', msg);
    p.setAttribute('role', 'alert');
    return p;
  }

  /** The round as a rangefinder: the window's time left as a lit run draining toward its close, the clock as its figure. */
  function roundGauge(j: Job): HTMLElement {
    const g = rangefinder('round', 100, null);
    g.classList.add('round-clock', 'job-round-gauge');
    g.dataset.close = j.bidsCloseAt ?? '';
    setClock(g, Date.now());
    return g;
  }

  /** Sets a round's gauge to `now`: its run, its head, its clock figure and its name for the reader. */
  function setClock(g: HTMLElement, now: number): void {
    const close = g.dataset.close || null;
    const t = closesIn(close, now);
    const left = close ? Math.max(0, Date.parse(close) - now) : 0;
    const share = Math.max(0, Math.min(1, left / windowMs));
    g.style.setProperty('--os-run', share.toFixed(4));
    g.style.setProperty('--os-head', `${(share * 100).toFixed(2)}%`);
    g.classList.toggle('is-late', left > 0 && left <= 20_000);
    g.classList.toggle('is-closed', left <= 0);
    if (g.getAttribute('aria-label') === t) return;
    g.setAttribute('aria-label', t);
    const fig = g.querySelector<HTMLElement>('.os-range-fig');
    if (fig) {
      const m = /^closes in (\d+:\d\d)$/.exec(t);
      fig.textContent = m ? m[1] : t;
    }
  }

  /** One bid on the ladder: its place, the firm, the price, the firm's confidence, the city's estimate, and its EV as a figure over a bar. */
  function bidRung(b: Bid, rank: number, lead: boolean, top: number): HTMLElement {
    const li = el('li', `bid${lead ? ' lead' : ''}${fresh.has(b.id) ? ' fresh' : ''}${b.ev > 0 ? '' : ' neg'}`);
    li.dataset.bid = b.id;
    li.append(el('span', 'bid-rank os-figs', String(rank).padStart(2, '0')));
    const firm = el('span', 'bid-firm');
    firm.title = byWords(agentName(b.agentId), firmName(b.firmId));
    firm.append(el('span', 'bid-firm-name', firmName(b.firmId)), el('span', 'bid-agent os-figs', agentName(b.agentId)));
    li.append(firm, el('span', 'bid-num os-figs', money(b.price)), el('span', 'bid-num os-figs', pct(b.confidence)));
    const est = el('span', `bid-num bid-est os-figs${b.appraisal === null ? ' none' : ''}${estimateSource(b) === 'appraiser' ? ' by-appraiser' : ''}`, b.appraisal === null ? 'none' : pct(b.appraisal));
    est.title = estimateCellTip(b);
    li.append(est);
    const ev = el('span', 'bid-ev');
    const bar = el('span', 'bid-ev-bar');
    bar.style.setProperty('--ev', top > 0 ? Math.max(0, Math.min(1, b.ev / top)).toFixed(3) : '0');
    ev.append(bar, el('span', 'bid-ev-v os-figs', money(b.ev)));
    li.append(ev);
    return li;
  }

  /** The bids as a ranked ladder: highest expected value first, the lead lit; each rung kept while its bid is unchanged, so only a new one sweeps in. */
  function ladderOf(j: Job, d: Detail): HTMLElement {
    const box = el('div', 'bid-ladder-box');
    const h = el('div', 'bid-ladder-head');
    h.setAttribute('aria-hidden', 'true');
    for (const [text, tip] of ladderHead(estimateHeaderTip(d.bids))) {
      const s = el('span', '', text);
      if (tip) s.title = tip;
      h.append(s);
    }
    const ol = el('ol', 'bid-ladder');
    ol.setAttribute('aria-label', `Bids on ${cleanText(j.title, 80)}, highest expected value first`);
    box.append(h, ol);
    if (!d.bids.length) box.append(el('p', 'bid-none', WORDS.noBids));
    return box;
  }

  function fillLadder(box: HTMLElement, d: Detail): void {
    const ol = box.querySelector<HTMLElement>('.bid-ladder');
    if (!ol) return;
    const ranked = bidOrder(d.bids);
    const top = Math.max(0, ...ranked.map((b) => b.ev));
    patch(
      ol,
      ranked.map((b, i) => [b.id, [b, i, fresh.has(b.id), top, firmName(b.firmId), agentName(b.agentId)], () => bidRung(b, i + 1, i === 0 && b.ev > 0, top)]),
    );
  }

  function satOutOf(j: Job, d: Detail): HTMLElement {
    const box = el('div', 'job-satout-box');
    const open = satOpen.has(j.id);
    const k = key(satOutKey(d.satOut.length), 'look', `${j.id}:sat`, () => {
      if (satOpen.has(j.id)) satOpen.delete(j.id);
      else satOpen.add(j.id);
      render();
    }, { className: 'job-satout' });
    k.setAttribute('aria-expanded', String(open));
    box.append(k);
    if (open) {
      const ul = el('ul', 'sat-out');
      for (const s of d.satOut) {
        const li = el('li');
        li.append(el('span', 'sat-who', byWords(agentName(s.agentId), firmName(s.firmId))), el('span', 'sat-why', satOutWords(s.reason)));
        ul.append(li);
      }
      box.append(ul);
    }
    return box;
  }

  /** A bidding row's instrument: the gauge and the ladder (and the sit-outs behind their key), or, before its round, why it waits. */
  function drawRound(box: HTMLElement, j: Job): void {
    const d = details.get(j.id);
    if (j.status !== 'bidding') {
      const market = repoOf(j.repo)?.market;
      patch(box, [['wait', [market === false], () => el('p', 'job-quiet', market === false ? marketOff(j.repo) : WORDS.roundWaiting)]]);
      return;
    }
    patch(box, [
      ['gauge', [j.bidsCloseAt], () => roundGauge(j)],
      ['ladder', [!!d, d ? d.bids.length === 0 : true, d ? estimateHeaderTip(d.bids) : ''], () => (d ? ladderOf(j, d) : null)],
      ['sat', d && d.satOut.length ? [d.satOut, satOpen.has(j.id), firms.length] : null, () => (d && d.satOut.length ? satOutOf(j, d) : null)],
    ]);
    const ladder = partOf(box, 'ladder');
    if (ladder && d) fillLadder(ladder, d);
  }

  /** A running row's instrument: the five live stages as a tick strip, the stage reached lit. */
  function stagesOf(j: Job, r: RunView | null): HTMLElement {
    const stage = j.status === 'awarded' ? null : (r?.stage ?? null);
    const at = stage ? LIVE_STAGES.indexOf(stripStage(stage) as RunStage) : -1;
    const box = el('div', 'job-stages-box');
    const strip = tickStrip(at + 1, LIVE_STAGES.length, 'job-stages');
    strip.setAttribute('aria-label', `Stage ${Math.max(0, at + 1)} of ${LIVE_STAGES.length}${stage ? `, ${stageOf(j, stage).toLowerCase()}` : ', starting'}`);
    const words = el('span', 'job-stage-words os-figs');
    words.setAttribute('aria-hidden', 'true');
    LIVE_STAGES.forEach((s, i) => words.append(el('span', i === at ? 'now' : i < at ? 'done' : '', s)));
    box.append(strip, words);
    return box;
  }

  /** What a row says under its headline that is not a figure: a halt's note, a failure's reason, held to a line, in full on hover. */
  function quietOf(sec: Section['key'], j: Job, r: RunView | null): string {
    if (sec === 'failed') return cleanText(r?.endedReason ?? '', 240);
    if (sec === 'halted') return cleanText(j.haltNote ?? '', 240);
    return '';
  }

  // ---------------------------------------------------------------- rows

  function rowEl(id: string, cls: string): HTMLElement {
    let li = rows.get(id);
    if (!li) {
      li = el('li', cls);
      rows.set(id, li);
    }
    if (li.className.split(' ').filter((c) => c !== 'is-active').join(' ') !== cls) {
      const active = li.classList.contains('is-active');
      li.className = cls;
      if (active) li.classList.add('is-active');
    }
    return li;
  }

  const toneOf = (sec: Section['key'] | 'halted', j?: Job): string =>
    sec === 'waiting' ? 'warn' : sec === 'running' ? 'ok' : sec === 'bidding' ? 'amber' : sec === 'failed' || sec === 'halted' ? 'fail' : sec === 'done' ? (j?.status === 'merged' ? 'ok' : 'quiet') : 'ice';

  function jobRow(sec: Section['key'], j: Job, n: number | null, now: number): HTMLElement {
    const li = rowEl(j.id, `job-row ${sec}`);
    li.dataset.job = j.id;
    li.dataset.status = j.status;
    li.dataset.tone = toneOf(sec, j);
    if (n !== null) li.dataset.target = j.id;
    else delete li.dataset.target;
    li.classList.toggle('focus', focusId === j.id);
    if (busy.has(j.id)) li.setAttribute('aria-busy', 'true');
    else li.removeAttribute('aria-busy');
    const d = details.get(j.id) ?? null;
    const r = runOf(j);
    const minute = Math.floor(now / 60_000);
    const outs = jobReadouts(j, d, names, now).filter((x) => !(sec === 'bidding' && (x.k === 'closes' || x.v === 'closing')));
    const quiet = quietOf(sec, j, r);
    patch(li, [
      ['des', [n], () => designator(n)],
      ['meta', [j.repo, j.issue, j.url, j.source, j.postedAt, minute], () => metaOf(j)],
      ['head', [j.title, j.tier, j.id], () => headOf(j)],
      ['line', 'line', () => el('div', 'job-line')],
      ['round', sec === 'bidding' ? 'round' : null, () => (sec === 'bidding' ? el('div', 'job-round') : null)],
      ['stages', sec === 'running' ? [j.status, r?.stage ?? null] : null, () => (sec === 'running' ? stagesOf(j, r) : null)],
      ['quiet', quiet || null, () => {
        if (!quiet) return null;
        const p = el('p', 'job-quiet', quiet);
        p.title = quiet;
        return p;
      }],
      ['error', errors.get(j.id) ?? null, () => errorOf(j.id)],
    ]);
    const line = partOf(li, 'line')!;
    patch(line, [
      ['outs', outs, () => readoutRow(outs)],
      ['keys', [sec, j.status, j.tier, j.value, j.attempts, j.runId, confirming.has(j.id), busy.has(j.id), r?.prUrl ?? null, r?.prNumber ?? null, sec === 'halted' ? !!repoOf(j.repo)?.halted : 0], () => {
        const ks = keysOf(sec, j);
        if (!ks.length) return null;
        const span = el('span', 'job-acts');
        span.append(...ks);
        return span;
      }],
    ]);
    const round = partOf(li, 'round');
    if (round) drawRound(round, j);
    return li;
  }

  /** One sub-line of a proposal group or an audit: its own designator, name, keys and refusal. */
  function propLine(j: Job, n: number | null, audit: AuditView | null, inAudit: boolean): HTMLElement {
    const li = rowEl(`line:${j.id}`, inAudit ? 'prop-line audit-line' : 'prop-line');
    li.dataset.job = j.id;
    if (n !== null) li.dataset.target = j.id;
    else delete li.dataset.target;
    if (busy.has(j.id)) li.setAttribute('aria-busy', 'true');
    else li.removeAttribute('aria-busy');
    const claim = inAudit ? cleanText(audit?.findings.find((f) => f.id === j.proposal?.findingId)?.claim ?? '', 300) : '';
    patch(li, [
      ['des', [n], () => designator(n, 'prop-des')],
      ['main', [j.title, j.repo, j.postedAt, claim, Math.floor(Date.now() / 60_000)], () => {
        const main = el('div', 'prop-main');
        if (inAudit) {
          const title = el('a', 'audit-line-title', cleanText(j.title, 160) || WORDS.untitled);
          title.href = placeHref('job', j.id);
          title.dataset.focus = `${j.id}:title`;
          main.append(title);
          if (claim) {
            const p = el('p', 'prop-claim');
            p.title = claim;
            p.append(el('span', 'prop-claim-word', 'README '), el('q', 'prop-claim-text', claim));
            main.append(p);
          }
        } else {
          const name = el('a', 'prop-repo', shortName(j.repo));
          name.href = placeHref('job', j.id);
          name.title = j.repo;
          name.dataset.focus = `${j.id}:title`;
          main.append(name, el('span', 'prop-age os-figs', ago(Date.parse(j.postedAt))));
        }
        return main;
      }],
      ['keys', [j.tier, busy.has(j.id)], () => {
        const span = el('span', 'job-acts');
        span.append(dismiss(j));
        if (inAudit) span.append(tierRadios(j));
        span.append(accept(j));
        return span;
      }],
      ['error', errors.get(j.id) ?? null, () => errorOf(j.id)],
    ]);
    return li;
  }

  /** An audit line's tier: segmented radios, each tier with its sum; a change spends (Task 5's table). */
  function tierRadios(j: Job): HTMLElement {
    const r = osRadios<Tier>(
      tierAria(j.title),
      TIER_NAMES.map(([t]) => ({ value: t, text: t, sum: money(TIER_VALUE[t]) })),
      j.tier,
      (t) => {
        refocus = `${j.id}:tier-${t}`;
        void actJob(j, WORDS.changingTier, () => api.setJobTier(j.id, t));
      },
      'prop-tier',
    );
    r.root.dataset.weight = 'spend';
    for (const b of r.root.querySelectorAll<HTMLElement>('[role="radio"]')) {
      b.classList.add('prop-tier-choice');
      b.dataset.tier = b.dataset.value ?? '';
      b.dataset.focus = `${j.id}:tier-${b.dataset.value}`;
    }
    r.disable(busy.has(j.id));
    return r.root;
  }

  /** One audit's proposals on one repo: the repo and the audit as the head, then a line per proposal with its claim. */
  function auditRow(it: Extract<Item, { kind: 'audit' }>, numbers: Map<string, number>, now: number): HTMLElement {
    readAudit(it.auditId);
    const audit = audits.get(it.auditId) ?? null;
    const li = rowEl(it.id, 'job-row proposed audit-group');
    li.dataset.repo = it.repo;
    li.dataset.audit = it.auditId;
    li.dataset.tone = 'ice';
    const since = ago(Math.min(...it.js.map((j) => Date.parse(j.postedAt))), now);
    patch(li, [
      ['des', 'des', () => designator(null)],
      ['meta', [it.repo, since], () => {
        const meta = el('p', 'job-meta os-figs');
        meta.append(el('span', 'job-repo', shortName(it.repo)), el('span', 'job-src', 'audit'), el('span', 'job-ago', since));
        return meta;
      }],
      ['head', [it.repo, it.auditId, audit?.endedAt ?? null], () => {
        const h = el('h3', 'job-head audit-group-head');
        h.append(el('span', 'job-title plain', 'README against the code'));
        const link = el('a', 'audit-group-link');
        link.href = placeHref('audit', it.auditId);
        link.title = auditTip(it.repo);
        h.append(linkKey(link, auditLink(audit?.endedAt ? longDate(audit.endedAt) : null), `${it.id}:audit`));
        return h;
      }],
      ['outs', [it.js.length], () => readoutRow([{ v: String(it.js.length), k: it.js.length === 1 ? 'gap' : 'gaps' }, { v: 'no bids', k: 'until accepted', tone: 'quiet' }])],
      ['lines', 'lines', () => el('ol', 'prop-lines audit-lines')],
    ]);
    place(partOf(li, 'lines')!, it.js.map((j) => propLine(j, numbers.get(j.id) ?? null, audit, true)));
    return li;
  }

  /** The city's same proposal on several repos: one row, a line per repo with its own keys. */
  function groupRow(it: Extract<Item, { kind: 'group' }>, numbers: Map<string, number>): HTMLElement {
    const first = it.js[0];
    const li = rowEl(it.id, 'job-row proposed group');
    li.dataset.group = cleanText(first.title, 160);
    li.dataset.tone = 'ice';
    patch(li, [
      ['des', 'des', () => designator(null)],
      ['meta', [it.js.length], () => {
        const meta = el('p', 'job-meta os-figs');
        meta.append(el('span', 'job-src', 'proposed'), el('span', 'job-repo', `${it.js.length} repos`));
        return meta;
      }],
      ['head', [first.title], () => {
        const h = el('h3', 'job-head');
        h.append(el('span', 'job-title plain', cleanText(first.title, 160) || WORDS.untitled));
        return h;
      }],
      ['outs', [first.value, first.tier], () => readoutRow([{ v: money(first.value), k: 'cr each' }, { v: first.tier, k: 'tier' }])],
      ['ex', [first.body], () => {
        const ex = excerpt(first.body, 220);
        return ex ? el('p', 'os-sr', ex) : null;
      }],
      ['lines', 'lines', () => el('ol', 'prop-lines')],
    ]);
    place(partOf(li, 'lines')!, it.js.map((j) => propLine(j, numbers.get(j.id) ?? null, null, false)));
    return li;
  }

  function haltedRepoRow(r: Repo, now: number): HTMLElement {
    const id = `repo:${r.fullName}`;
    const li = rowEl(id, 'job-row halted-repo');
    li.dataset.repo = r.fullName;
    li.dataset.tone = 'fail';
    if (busy.has(r.fullName)) li.setAttribute('aria-busy', 'true');
    else li.removeAttribute('aria-busy');
    const since = r.halted ? ago(Date.parse(r.halted.at), now) : '';
    const reason = cleanText(r.halted?.reason ?? '', 240);
    patch(li, [
      ['des', 'des', () => designator(null)],
      ['meta', [r.fullName], () => {
        const meta = el('p', 'job-meta os-figs');
        meta.append(el('span', 'job-repo', r.fullName.split('/')[0]), el('span', 'job-src', 'market stopped'));
        return meta;
      }],
      ['head', [r.fullName], () => el('h3', 'job-head', shortName(r.fullName))],
      ['line', 'line', () => el('div', 'job-line')],
      ['quiet', [reason], () => {
        if (!reason) return null;
        const p = el('p', 'job-quiet', reason);
        p.title = `${reason} ${WORDS.haltedRepoNote}`;
        return p;
      }],
      ['error', errors.get(r.fullName) ?? null, () => errorOf(r.fullName)],
    ]);
    const outs: Readout[] = [{ v: 'halted', tone: 'fail' }, ...(since ? [{ v: since }] : [])];
    patch(partOf(li, 'line')!, [
      ['outs', outs, () => readoutRow(outs)],
      ['keys', [busy.has(r.fullName)], () => {
        const span = el('span', 'job-acts');
        span.append(
          key(WORDS.resumeRepo, 'spend', `${id}:resume`, () =>
            void act(r.fullName, WORDS.resume, () => api.resumeRepo(r.fullName), (v) => {
              const next = v as Repo | null;
              if (next?.fullName) repos = repos.map((x) => (x.fullName === next.fullName ? next : x));
              void load();
            }), { className: 'repo-resume', disabled: busy.has(r.fullName) }),
        );
        return span;
      }],
    ]);
    return li;
  }

  // ---------------------------------------------------------------- sections

  const secEls = new Map<string, { wrap: HTMLElement; count: HTMLElement; list: HTMLElement }>();

  function sectionEl(s: Section): { wrap: HTMLElement; count: HTMLElement; list: HTMLElement } {
    let x = secEls.get(s.key);
    if (!x) {
      const wrap = el('section', `jobs-sec sec-${s.key}`);
      wrap.dataset.sec = s.key;
      const h = el('h2', 'jobs-sec-head');
      h.id = `jobs-sec-${s.key}`;
      const count = el('span', 'jobs-sec-count os-figs');
      h.append(el('span', 'jobs-sec-name', s.title), count);
      wrap.append(h);
      // What a round is decided by, for the reader; on the screen the EV column's head says it on hover.
      if (s.key === 'bidding') wrap.append(el('p', 'os-sr', WORDS.evKey));
      const list = el('ol', 'job-list');
      list.setAttribute('aria-labelledby', h.id);
      wrap.append(list);
      x = { wrap, count, list };
      secEls.set(s.key, x);
    }
    return x;
  }

  // ---------------------------------------------------------------- the head

  let headKey = '';
  function drawHead(all: Job[], sections: Section[], now: number): void {
    const counts = RAIL.map((r) => sections.find((s) => s.key === r.key)?.jobs.length ?? 0);
    const figures = boardFigures(all, now);
    const k = JSON.stringify([counts, figures]);
    if (k === headKey) return;
    headKey = k;
    // Each figure takes him to its section, as its rail segment does (Dec 5).
    figs.replaceChildren(
      ...figures.map((f) => {
        const fig = figure(f.value, f.label, f.tone);
        const go = el('button', 'jobs-fig-go os-focus');
        go.type = 'button';
        go.dataset.sec = f.sec;
        go.setAttribute('aria-label', `${f.value} ${f.label}: go to the section`);
        go.append(fig);
        go.addEventListener('click', () => goTo(f.sec));
        return go;
      }),
    );
    drawRail(rail, counts, false);
    drawRail(slimRail, counts, true);
  }

  /**
   * The pipeline rail, the board's signature: one bar across the head, a segment per stage work moves through,
   * each as long as its count (an empty stage keeps a notch, so the five always read), inked by its state, its
   * count over it. A segment takes him to its section. The slim copy in the folded bar is for the eye alone.
   */
  function drawRail(host: HTMLElement, counts: number[], small: boolean): void {
    if (!small) host.setAttribute('aria-label', railAria(counts));
    const segs = RAIL.map((r, i) => {
      const n = counts[i];
      const seg = el(small ? 'span' : 'button', 'jobs-rail-seg');
      if (seg instanceof HTMLButtonElement) {
        seg.type = 'button';
        seg.classList.add('os-focus');
        seg.setAttribute('aria-label', railSegAria(n, r.word));
        seg.disabled = n === 0;
      }
      seg.dataset.sec = r.key;
      seg.dataset.n = String(n);
      seg.style.setProperty('--n', String(n));
      seg.classList.toggle('is-empty', n === 0);
      const bar = el('span', 'jobs-rail-bar');
      bar.setAttribute('aria-hidden', 'true');
      bar.append(el('span', 'jobs-rail-sweep'));
      seg.append(bar);
      // The head's figures over the rail say each count and name, each in its stage's ink; folded, the figures are
      // gone, so the slim rail counts.
      if (small) {
        const label = el('span', 'jobs-rail-label');
        label.append(el('span', 'jobs-rail-n os-figs', String(n).padStart(2, '0')));
        seg.append(label);
      } else seg.title = `${n} ${r.word}`;
      seg.addEventListener('click', () => goTo(r.key));
      return seg;
    });
    host.replaceChildren(...segs);
  }

  /** Brings a section to the list's top, under the folded head. */
  function goTo(sec: string): void {
    const x = secEls.get(sec);
    if (!x || !x.wrap.isConnected) return;
    const top = body.scrollTop + x.wrap.getBoundingClientRect().top - body.getBoundingClientRect().top - 6;
    body.scrollTo({ top, behavior: stillMotion() ? 'auto' : 'smooth' });
  }

  /** The repo filter, segments under the rail: All, then each repo on the board. Built again only when the repos change. */
  let filterKey = '';
  let filter: ReturnType<typeof osRadios<string>> | null = null;
  /** The strip and the pick it last scrolled into view, so a redraw does not pull back a strip he scrolled himself. */
  let filterRevealed = '';
  function drawFilter(): void {
    const now = Date.now();
    const repoNames = [...new Set([...[...jobs.values()].filter((j) => sectionOf(j, now)).map((j) => j.repo), ...repos.filter((r) => r.connected && (r.market || r.halted)).map((r) => r.fullName)])].sort((a, b) =>
      shortName(a).localeCompare(shortName(b)),
    );
    if (only && !repoNames.includes(only)) repoNames.push(only);
    const want = ['', ...repoNames];
    const k = JSON.stringify(want);
    if (k !== filterKey || !filter) {
      filterKey = k;
      const had = focusMark(filterHost);
      filter = osRadios<string>(
        WORDS.filterLabel,
        want.map((n) => ({ value: n, text: n ? shortName(n) : 'All' })),
        only ?? '',
        (v) => {
          only = v || null;
          render();
        },
        'jobs-filter',
      );
      for (const b of filter.root.querySelectorAll<HTMLElement>('[role="radio"]')) {
        b.dataset.repo = b.dataset.value ?? '';
        b.dataset.focus = `filter:${b.dataset.value}`;
        if (b.dataset.value) b.title = b.dataset.value;
      }
      // One row that scrolls sideways, as Treasury's days do, however many repos stand (Dec 2 evening ask A). A
      // rebuilt strip keeps where he had scrolled it.
      stripRadios(filter.root);
      const was = filterHost.querySelector<HTMLElement>('.os-radios-row')?.scrollLeft ?? 0;
      filterHost.replaceChildren(filter.root);
      if (was) {
        const row = filter.root.querySelector<HTMLElement>('.os-radios-row');
        if (row) row.scrollLeft = was;
      }
      if (had) filterHost.querySelector<HTMLElement>(`[data-focus="${CSS.escape(had)}"]`)?.focus({ preventScroll: true });
    } else filter.set(only ?? '');
    filterHost.hidden = repoNames.length < 2;
    // The picked repo comes into view once laid out, when it changes or the strip is new; the strip alone moves.
    const picked = `${filterKey}|${only ?? ''}`;
    if (picked !== filterRevealed && !filterHost.hidden) {
      filterRevealed = picked;
      const root = filter.root;
      requestAnimationFrame(() => revealChecked(root));
    }
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!screen.shown) return;
    drawFilter();
    if (!loaded) return;
    const now = Date.now();
    const all = [...jobs.values()];
    const sections = boardSections(all, repos, now, only);
    drawHead(all, sections, now);

    // The rows in the order they stand, and the pins' targets numbered in that order.
    const laid = sections.map((s) => ({ s, items: [...s.repos.map((r): Item => ({ kind: 'halted', r })), ...(s.key === 'proposed' ? proposedItems(s.jobs) : s.jobs.map((j): Item => ({ kind: 'job', sec: s.key, j })))] }));
    const targets: PinTarget[] = [];
    const numbers = new Map<string, number>();
    for (const { s, items } of laid) {
      if (!PINNED.has(s.key)) continue;
      for (const it of items) {
        for (const j of itemJobs(it)) {
          const n = targets.length + 1;
          numbers.set(j.id, n);
          targets.push({
            id: j.id,
            n,
            at: subjectOf(j, opts.city),
            name: cleanText(shortName(j.repo), 80),
            figure: jobPinFigure(j),
            tone: s.key === 'waiting' ? 'warn' : s.key === 'running' ? 'ok' : 'quiet',
          });
        }
      }
    }

    const liveIds = new Set<string>();
    const wraps: HTMLElement[] = [];
    for (const { s, items } of laid) {
      const x = sectionEl(s);
      const els = items.map((it) => {
        liveIds.add(itemId(it));
        for (const j of itemJobs(it)) liveIds.add(`line:${j.id}`);
        switch (it.kind) {
          case 'job':
            return jobRow(it.sec, it.j, numbers.get(it.j.id) ?? null, now);
          case 'group':
            return groupRow(it, numbers);
          case 'audit':
            return auditRow(it, numbers, now);
          case 'halted':
            return haltedRepoRow(it.r, now);
        }
      });
      // The count says the rows it stands over, and for the reader how many jobs they hold.
      const said = sectionCount(s, items.length);
      const c = String(items.length).padStart(2, '0');
      if (x.count.textContent !== c) x.count.textContent = c;
      if (x.count.getAttribute('aria-label') !== said) x.count.setAttribute('aria-label', said);
      place(x.list, els);
      wraps.push(x.wrap);
    }
    place(boardEl, wraps);
    for (const id of [...rows.keys()]) if (!liveIds.has(id)) rows.delete(id);
    empty.hidden = sections.length > 0;
    empty.textContent = boardEmpty(only);
    renderForm();

    const waiting = sections.find((s) => s.key === 'waiting')?.jobs[0]?.id ?? null;
    const rest = focusId && numbers.has(focusId) ? focusId : waiting;
    screen.setTargets(targets, rest ?? undefined);
    if (refocus) {
      const f = refocus;
      refocus = null;
      body.querySelector<HTMLElement>(`[data-focus="${CSS.escape(f)}"]`)?.focus({ preventScroll: true });
    }
  }

  let minuteShown = Math.floor(Date.now() / 60_000);
  /** The round gauges count down every second without a redraw; once a minute the rows redraw, so "4 minutes ago" moves on. */
  function tickClocks(): void {
    const now = Date.now();
    for (const g of boardEl.querySelectorAll<HTMLElement>('.round-clock')) setClock(g, now);
    const minute = Math.floor(now / 60_000);
    if (minute !== minuteShown) {
      minuteShown = minute;
      render();
    }
  }

  function reveal(id: string): void {
    const row = rows.get(id) ?? rows.get(`line:${id}`);
    row?.scrollIntoView({ block: 'center' });
  }

  // ---------------------------------------------------------------- post a job, at the top, under the head

  const form = el('form', 'post-job');
  form.noValidate = true;
  const formHead = el('h2', 'jobs-sec-head');
  const formName = el('span', 'jobs-sec-name', WORDS.postTitle);
  formName.id = 'post-job-title';
  formHead.append(formName);
  form.setAttribute('aria-labelledby', 'post-job-title');

  const repoSel = el('select', 'post-repo');
  repoSel.name = 'repo';
  const titleIn = el('input', 'post-input');
  titleIn.name = 'title';
  titleIn.maxLength = 200;
  titleIn.placeholder = WORDS.postTitleHint;
  titleIn.autocomplete = 'off';
  const bodyIn = el('textarea', 'post-input post-body');
  bodyIn.name = 'body';
  bodyIn.rows = 1;
  bodyIn.maxLength = 20_000;
  bodyIn.placeholder = WORDS.postBodyShort;
  bodyIn.title = WORDS.postBodyHint;
  const fields = el('div', 'post-fields');
  const repoField = osField(repoSel, WORDS.postRepo);
  repoField.classList.add('post-field-repo');
  const titleField = osField(titleIn, WORDS.postTitleLabel);
  titleField.classList.add('post-field-title');
  const bodyField = osField(bodyIn, `${WORDS.postDetails}, optional`);
  bodyField.classList.add('post-field-body');
  fields.append(repoField, titleField, bodyField);

  let tier: Tier = 'normal';
  const postBtn = el('button', 'post-submit');
  postBtn.type = 'submit';
  postBtn.dataset.focus = 'post';
  postBtn.append(el('span', 'os-key-label', WORDS.post));
  const weighPost = (): void => {
    weighKey(postBtn, 'spend', sumOf(TIER_VALUE[tier]));
    postBtn.setAttribute('aria-label', `${WORDS.post}, ${sumOf(TIER_VALUE[tier])}`);
  };
  weighPost();
  const tiers = osRadios<Tier>(
    WORDS.postTier,
    TIER_NAMES.map(([t, name]) => ({ value: t, text: name, sum: money(TIER_VALUE[t]) })),
    tier,
    (t) => {
      tier = t;
      weighPost();
    },
    'post-tier-group',
  );
  tiers.root.title = WORDS.postTierHint;
  for (const b of tiers.root.querySelectorAll<HTMLElement>('[role="radio"]')) {
    b.classList.add('post-tier');
    b.dataset.tier = b.dataset.value ?? '';
  }
  const repoNote = el('p', 'post-hint');
  const postSaid = el('p', 'post-said');
  postSaid.setAttribute('aria-live', 'polite');
  const postFoot = el('div', 'post-foot');
  // The name sits with the tier and Post on the second line (or the only one, when the window is wide).
  postFoot.append(formHead, tiers.root, postBtn);
  form.append(fields, postFoot, repoNote, postSaid);
  // The form leads the list, directly under the head; where the jobs come from is said once, at the board's foot.
  const sources = el('p', 'jobs-sources', BOARD_SOURCES);
  body.prepend(form);
  body.append(sources);

  function renderForm(): void {
    const open = repos.filter((r) => r.connected).sort((a, b) => shortName(a.fullName).localeCompare(shortName(b.fullName)));
    const want = open.map((r) => r.fullName);
    const have = [...repoSel.options].map((o) => o.value);
    if (JSON.stringify(want) !== JSON.stringify(have)) {
      const keep = repoSel.value;
      repoSel.replaceChildren(
        ...open.map((r) => {
          const o = el('option', '', shortName(r.fullName));
          o.value = r.fullName;
          o.title = r.fullName;
          return o;
        }),
      );
      if (want.includes(keep)) repoSel.value = keep;
      else if (only && want.includes(only)) repoSel.value = only;
    }
    const r = repoOf(repoSel.value);
    const note = !r ? WORDS.connectFirst : r.halted ? WORDS.haltedHere : !r.market ? WORDS.marketOffHere : '';
    if (repoNote.textContent !== note) repoNote.textContent = note;
    repoNote.hidden = !note;
    postBtn.disabled = open.length === 0;
  }
  repoSel.addEventListener('change', renderForm);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const repo = repoSel.value;
    const title = titleIn.value.trim();
    if (!repo) {
      postSaid.className = 'post-said err';
      postSaid.textContent = WORDS.chooseRepo;
      repoSel.focus();
      return;
    }
    if (!title) {
      postSaid.className = 'post-said err';
      postSaid.textContent = WORDS.needsTitle;
      titleIn.focus();
      return;
    }
    postBtn.disabled = true;
    postSaid.className = 'post-said';
    postSaid.textContent = WORDS.posting;
    const bodyText = bodyIn.value.trim();
    api
      .postJob({ repo, title, ...(bodyText ? { body: bodyText } : {}), tier })
      .then((j) => {
        jobs.set(j.id, j);
        titleIn.value = '';
        bodyIn.value = '';
        postSaid.className = 'post-said ok';
        const r = repoOf(repo);
        postSaid.textContent = r?.market && !r.halted ? WORDS.postedOpen : WORDS.postedWaits;
        render();
      })
      .catch((err: unknown) => {
        postSaid.className = 'post-said err';
        postSaid.textContent = refusal(WORDS.postAction, err);
      })
      .finally(() => {
        postBtn.disabled = false;
      });
  });

  // ---------------------------------------------------------------- open and close

  return {
    show(jobId = null) {
      focusId = jobId;
      if (!screen.shown) {
        screen.show();
        unlisten = opts.listen(onEvent);
        timer = setInterval(tickClocks, 1000);
        void load();
      } else {
        render();
        if (jobId) reveal(jobId);
      }
    },
    hide() {
      screen.hide();
      unlisten?.();
      unlisten = null;
      if (timer) clearInterval(timer);
      timer = null;
      loaded = false;
      satOpen.clear();
      confirming.clear();
    },
  };
}
