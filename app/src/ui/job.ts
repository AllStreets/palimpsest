import { legalMove, MAX_ATTEMPTS, prUpdateWords, TIER_VALUE } from '../../../shared/market-rules';
import type { AuditView, Bid, FirmView, Job, JobDetail, LedgerRow, RunView, Tier } from '../../../shared/types';
import { api, ApiError, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { estimateCellTip, estimateHeaderTip, estimateSource, BID_TERMS, nextBidsWords } from './bid-words';
import { bidOrder, cleanText, closesIn, githubUrl, money, pct, progressWords, stageOf } from './board';
import { ago, el, plural } from './controls';
import { acceptanceTicks, awardRounds, issueBlocks, ledgerTrail, type Names, refreshWords, type Round, verdict } from './detail';
import { drawIn, empty, forget, pageSection, para, slimBar, type PageRow, pageRow } from './firm';
import {
  attemptReadouts,
  flakyNote,
  FLOOR_WORDS,
  heldNote,
  jobPageReadouts,
  KEPT_PLAN,
  keptPlan,
  ladderHead,
  lifeAria,
  lifeRail,
  PAGE_WORDS,
  pageSubject,
  roundFigures,
  shortName,
  sourceWords,
  TIER_NAMES,
  type LifeRail,
} from './jobs-words';
import { evidenceRef, verdictOf } from './audit';
import { VERDICT_MEANING, whatToBuild } from './audit-words';
import { osKey, osRadios, type Weight } from './os/control';
import { mountPage, type OsPage } from './os/page';
import type { OsCity, PinTarget } from './os/pins';
import { readoutRow } from './os/readout';
import { subjectKey } from './os/subject';
import { blockNodes, coalesce, namesOf, outLink, pageLink, refusal } from './pages';
import { longDate } from './story';
import { masterGuessLine, netsOnJob } from './school-words';
import { clock } from './time-words';
import './jobs.css';
import './job-page.css';

export interface JobPage {
  show(id: string): void;
  hide(): void;
}

export interface JobPageOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: the job's floor, else its repo's district, and the floors it laid. */
  city?: OsCity;
  /** Whether a floor stands in the city now, so the page can fly to it. */
  floorStands(repo: string, floorId: string): boolean;
  /** Closes the page and flies the city to the floor. */
  flyToFloor(repo: string, floorId: string): void;
}

const ORDINAL = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
const LIVE = new Set(['preparing', 'installing', 'working', 'inspecting', 'shipping', 'awaiting-reviewer']);

/** The engine's own rule: a job may be withdrawn unless its pull request is open. */
function withdrawable(j: Job): boolean {
  if (j.status === 'waiting' || (j.status === 'halted' && j.haltedFrom === 'waiting')) return false;
  return legalMove(j.status, 'withdrawn');
}

/** Where the job stands, in a sentence: the title's hover. */
function standing(j: Job, run: RunView | null, names: Names, nextBids: JobDetail['nextBids'] = null): string {
  const by = run ? `${names.agent(run.agentId)} of ${names.firm(run.firmId)}` : '';
  switch (j.status) {
    case 'proposed':
      return 'Proposed by the city. No firm bids on it until you accept it.';
    case 'open':
      if (nextBids && Date.parse(nextBids.at) > Date.now()) return nextBidsWords(nextBids.rounds, nextBids.at, Date.now(), nextBids.budgetHeld);
      return 'Open, waiting for its round of bids to open.';
    case 'bidding':
      return `Taking bids: ${closesIn(j.bidsCloseAt, Date.now())}.`;
    case 'awarded':
      return `Awarded${by ? ` to ${by}` : ''}. The run starts once a work slot and the site are free.`;
    case 'running':
      return `${by || 'An agent'} is at work${run ? `, started ${ago(Date.parse(run.startedAt))}` : ''}.`;
    case 'inspecting':
      return run?.stage === 'awaiting-reviewer' ? 'The checks passed. Every reviewer was busy or paused, so the change waits for one.' : `With the inspectors${by ? `: the work of ${by}` : ''}.`;
    case 'shipping':
      return 'Passed inspection; the city is opening its pull request.';
    case 'waiting':
      // Dec 3: a PR another merge left conflicting, which the city brings up to date or hands to him.
      if (run?.refresh) return `Passed inspection. ${prUpdateWords(run.refresh.state, 'main')}`;
      return 'Passed inspection and waiting on you: merge or close its pull request on GitHub.';
    case 'merged':
      return `Merged${j.closedAt ? ` ${ago(Date.parse(j.closedAt))}` : ''}${by ? `, built by ${by}` : ''}.`;
    case 'closed':
      return 'Closed without merging.';
    case 'failed':
      return j.attempts < MAX_ATTEMPTS ? `Failed on ${plural(j.attempts, 'attempt')} of ${MAX_ATTEMPTS}. Repost it to give another firm a go.` : 'Failed on both attempts; the issue is labelled palimpsest:failed.';
    case 'halted':
      return `Halted${j.haltNote ? `: ${cleanText(j.haltNote, 300)}` : '.'}`;
    case 'withdrawn':
      return 'Withdrawn.';
    default:
      return '';
  }
}

/** A key with its focus mark, so a redraw gives focus back to it. */
function key(label: string, weight: Weight, cls: string, onClick: () => void, o: { sum?: string; disabled?: boolean } = {}): HTMLButtonElement {
  const b = osKey(label, weight, onClick, { sum: o.sum, className: cls });
  b.dataset.focus = cls;
  if (o.disabled) b.disabled = true;
  return b;
}

interface FloorFact {
  id: string;
  state: 'waiting' | 'lit' | 'scar' | 'removed';
  at: string;
}

/** The newest refresh entry of a waiting run that is still about its head (a refresh of an older head says nothing now). */
function lastRefresh(ledger: LedgerRow[], r: RunView): LedgerRow | null {
  const last = ledger.filter((x) => (x.kind === 'pr.refreshed' || x.kind === 'pr.conflicted') && (x.data as { runId?: unknown } | null)?.runId === r.id).at(-1);
  return last && (last.data as { headSha?: unknown }).headSha === r.headSha ? last : null;
}

/** The floors this job laid on its repo's tower, with where each stands now, from the ledger. */
function floorsOf(rows: LedgerRow[]): FloorFact[] {
  const by = new Map<string, FloorFact>();
  for (const row of rows) {
    const d = (row.data ?? {}) as Record<string, any>;
    const tower = String(d.towerId ?? '');
    if (tower.startsWith('agent:')) continue;
    const fid = String(d.floor?.id ?? d.floorId ?? '');
    if (!fid) continue;
    if (row.kind === 'floor.laid') by.set(fid, { id: fid, state: d.floor?.earned?.state === 'lit' ? 'lit' : 'waiting', at: row.at });
    else if (row.kind === 'floor.lit') by.set(fid, { id: fid, state: 'lit', at: row.at });
    else if (row.kind === 'floor.scarred') by.set(fid, { id: fid, state: 'scar', at: row.at });
    else if (row.kind === 'floor.removed') by.set(fid, { id: fid, state: 'removed', at: row.at });
  }
  return [...by.values()];
}

/**
 * A job's own page (#/jobs/:id) on the page shell (screens redesign stage 5, Task 16): the trail back to Jobs, the
 * job's title, its figures, and its signature, the job's life as one stage rail (posted to done, each stage with the
 * time it was reached), the Jobs pipeline rail at the scale of one job. Then why the city proposed it, the issue as it
 * was written (the safe markdown renderer), its scope and what done means (editable while it is proposed or open),
 * each round of bids as Jobs' ranked ladder with the award behind Why, its runs as rows that open the run page, what
 * the school thinks, the floors it laid (each pinned where it stands) and its ledger. Its subject is its floor while
 * the floor stands, else its repo, pinned and locked while no row is aimed at.
 *
 * Withdraw, Repost, the tier and Stop the run are the same calls to the engine they always were
 * (tools/fixtures/job-page-act-calls.json), at Task 14's weights; a refusal says the engine's reason. Every title,
 * body, plan and summary came from GitHub, from him or from a model: cleaned and set as text, never as markup.
 */
export function createJobPage(parent: HTMLElement, opts: JobPageOptions): JobPage {
  const page: OsPage = mountPage(parent, 'jobpage', { title: '', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  page.sheet.root.classList.add('fp', 'jp');
  const { head, list: body } = page;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;
  const reads = el('div', 'fp-head-reads');
  const keys = el('div', 'fp-keys jp-keys');
  const line = el('div', 'fp-head-line');
  line.append(reads, keys);
  const life = el('div', 'jp-life-host');
  const note = el('div', 'jp-head-note');
  const slim = slimBar();
  head.append(line, life, note, slim.root);

  const trouble = el('p', 'fp-trouble');
  trouble.hidden = true;
  const parts = {
    why: el('div', 'fp-slot'),
    issue: el('div', 'fp-slot'),
    terms: el('div', 'fp-slot'),
    bids: el('div', 'fp-slot'),
    runs: el('div', 'fp-slot'),
    school: el('div', 'fp-slot'),
    floor: el('div', 'fp-slot'),
    ledger: el('div', 'fp-slot'),
  };
  body.append(trouble, ...Object.values(parts));

  let id: string | null = null;
  let detail: JobDetail | null = null;
  /** The audit a proposal came from, for the claim behind it. */
  let audit: AuditView | null = null;
  let firms: FirmView[] = [];
  let names: Names = namesOf([]);
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let error = '';
  let asking: 'withdraw' | 'kill' | null = null;
  let busy = false;
  const open = new Set<string>();

  const liveRun = (): RunView | null => detail?.runs.find((r) => r.outcome === null && LIVE.has(r.stage)) ?? null;
  const currentRun = (): RunView | null => (detail ? (detail.runs.find((r) => r.id === detail!.job.runId) ?? detail.runs.at(-1) ?? null) : null);

  const read = coalesce(async () => {
    const want = id;
    if (!want) return;
    try {
      const [d, fs] = await Promise.all([api.job(want), firms.length ? Promise.resolve(firms) : api.firms().catch(() => [] as FirmView[])]);
      const auditId = d.job.proposal?.auditId ?? null;
      const a = auditId ? await api.audit(auditId).catch(() => (audit?.id === auditId ? audit : null)) : null;
      if (want !== id) return;
      detail = d;
      audit = a;
      firms = fs;
      names = namesOf(fs);
      trouble.hidden = true;
    } catch (err) {
      if (want !== id) return;
      trouble.textContent = err instanceof Error && /unknown job/.test(err.message) ? PAGE_WORDS.noSuchJob : `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (!id) return;
    if (e.type === 'engine.reconnected') return read();
    const d = (e.data ?? {}) as Record<string, any>;
    const runIds = new Set(detail?.runs.map((r) => r.id) ?? []);
    const jobId = d.job?.id ?? d.jobId ?? d.bid?.jobId ?? d.satOut?.jobId ?? d.run?.jobId ?? d.inspection?.jobId ?? d.site?.jobId ?? d.prediction?.jobId ?? d.decision?.jobId ?? null;
    const runId = d.runId ?? d.run?.id ?? d.inspection?.runId ?? null;
    if (e.type === 'run.log') return;
    if (e.type === 'run.progress' && runIds.has(runId) && detail) {
      // Counts only: the runs redraw their figures without a read.
      const r = detail.runs.find((x) => x.id === runId);
      if (r && d.progress) r.progress = d.progress;
      render();
      return;
    }
    if (jobId === id || (runId && runIds.has(runId))) read();
    else if (e.type === 'agent.hired' || e.type === 'firm.bankrupt' || e.type === 'firm.dissolved' || e.type === 'tower.sold') {
      firms = [];
      read();
    }
  }

  async function act(what: string, call: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    error = '';
    render();
    try {
      await call();
    } catch (err) {
      error = refusal(what, err);
    } finally {
      busy = false;
      asking = null;
      render();
      read();
    }
  }

  const ask = (what: 'withdraw' | 'kill'): void => {
    asking = what;
    render();
    keys.querySelector<HTMLElement>('.job-no')?.focus({ preventScroll: true });
  };
  const unask = (back: string): void => {
    asking = null;
    render();
    keys.querySelector<HTMLElement>(`.${back}`)?.focus({ preventScroll: true });
  };

  // ---------------------------------------------------------------- the head: its keys, lightest to heaviest

  function tierRadios(j: Job): HTMLElement {
    const r = osRadios<Tier>(
      PAGE_WORDS.tier,
      TIER_NAMES.map(([t]) => ({ value: t, text: t, sum: money(TIER_VALUE[t]) })),
      j.tier,
      (t) => void act(PAGE_WORDS.changingTier, () => api.setJobTier(j.id, t)),
      'job-tiers',
    );
    r.root.dataset.weight = 'spend';
    for (const b of r.root.querySelectorAll<HTMLElement>('[role="radio"]')) {
      b.dataset.tier = b.dataset.value ?? '';
      b.dataset.focus = `tier-${b.dataset.value}`;
    }
    r.disable(busy);
    return r.root;
  }

  function headKeys(j: Job): Node[] {
    const live = liveRun();
    if (asking === 'withdraw') {
      return [el('span', 'jp-ask', live ? PAGE_WORDS.withdrawRun : PAGE_WORDS.withdrawAsk), key(PAGE_WORDS.keepIt, 'look', 'job-no', () => unask('job-withdraw-act')), key(PAGE_WORDS.withdraw, 'decide', 'job-yes', () => void act(PAGE_WORDS.withdraw, () => api.withdrawJob(j.id)), { disabled: busy })];
    }
    if (asking === 'kill' && live) {
      return [el('span', 'jp-ask', PAGE_WORDS.stopAsk), key(PAGE_WORDS.letItWork, 'look', 'job-no', () => unask('job-kill')), key(PAGE_WORDS.stop, 'decide', 'job-kill-yes', () => void act('Kill', () => api.killRun(live.id)), { disabled: busy })];
    }
    const out: Node[] = [];
    if (withdrawable(j)) out.push(key(PAGE_WORDS.withdraw, 'look', 'job-withdraw-act', () => ask('withdraw')));
    if (live) out.push(key(PAGE_WORDS.stop, 'look', 'job-kill', () => ask('kill')));
    if (j.status === 'proposed' || j.status === 'open') out.push(tierRadios(j));
    if (j.status === 'failed' && j.attempts < MAX_ATTEMPTS) out.push(key(PAGE_WORDS.repost, 'spend', 'job-repost', () => void act(PAGE_WORDS.repost, () => api.repostJob(j.id)), { sum: `${money(j.value)} cr`, disabled: busy }));
    return out;
  }

  // ---------------------------------------------------------------- the signature: the job's life as one rail

  /**
   * Seven stages, posted to done, as the Jobs pipeline rail draws its five: a notched plate each, the stages lived
   * lit in their ink, the one it stands at lit brightest (and swept while work moves there), the rest hollow. Under
   * each, its word and the time it was reached. Where it stands is said under the rail in the engine's words.
   */
  function lifeOf(r: LifeRail, moving: boolean, said: boolean): HTMLElement {
    const box = el('div', 'jp-life');
    if (r.tone) box.dataset.tone = r.tone;
    const ol = el('ol', 'jp-life-rail');
    ol.setAttribute('aria-label', lifeAria(r));
    for (const s of r.stages) {
      const li = el('li', 'jp-life-seg');
      li.dataset.stage = s.key;
      li.dataset.state = s.state;
      if (s.state === 'now' && moving) li.dataset.moving = 'true';
      li.setAttribute('aria-hidden', 'true');
      const bar = el('span', 'jp-life-bar');
      bar.append(el('span', 'jp-life-sweep'));
      const label = el('span', 'jp-life-label');
      label.append(el('span', 'jp-life-word', s.word));
      if (s.when) {
        const t = el('time', 'jp-life-when os-figs', s.when);
        if (s.at) t.dateTime = s.at;
        label.append(t);
      }
      li.append(bar, label);
      ol.append(li);
    }
    box.append(ol);
    if (said) box.append(el('p', 'jp-life-said', r.said));
    return box;
  }

  // ---------------------------------------------------------------- why the city proposes it

  function whySection(j: Job, a: AuditView | null): HTMLElement | null {
    const p = j.proposal;
    if (!p) return null;
    const still = j.status === 'proposed' || j.status === 'open';
    const link = el('a', 'why-audit-link', a ? `README audit of ${longDate(a.endedAt ?? a.startedAt)}` : 'its README audit');
    link.href = placeHref('audit', p.auditId);
    const lead: Node[] = [];
    const f = a?.findings.find((x) => x.id === p.findingId);
    if (!a || !f) lead.push(empty(a ? 'The finding behind it is no longer in its audit.' : 'The audit behind it could not be read.'));
    else {
      const claim = el('blockquote', 'why-claim');
      claim.append(el('p', 'why-claim-text', cleanText(f.claim, 400)));
      const where = f.source?.file ? `${cleanText(f.source.file, 120)}${f.source.line ? `, line ${f.source.line}` : ''}` : 'the README';
      claim.append(el('cite', 'why-claim-source', `${cleanText(j.repo, 120)}, ${where}`));
      const said = el('p', 'why-verdict');
      const meaning = VERDICT_MEANING[f.verdict];
      said.append(verdictOf(f.verdict), el('span', 'why-verdict-text', `${meaning.charAt(0).toUpperCase()}${meaning.slice(1)}${f.tested ? '' : ', and no test covers it'}.`));
      const ev = el('ul', 'why-evidence');
      for (const e of f.evidence.slice(0, 3)) {
        const li = el('li', `why-ev${e.verified ? '' : ' unfound'}`);
        li.append(evidenceRef(j.repo, a.baseSha, e));
        const n = cleanText(e.note, 300);
        if (n) li.append(el('span', 'why-ev-note', n.replace(/[.!?]?$/, '.')));
        if (!e.verified) li.append(el('span', 'why-ev-note', 'Not found at the commit.'));
        ev.append(li);
      }
      lead.push(claim, said, ev);
    }
    const sec = pageSection({ sec: 'why', cls: 'job-why', name: still ? PAGE_WORDS.whyNow : PAGE_WORDS.whyWas, count: link, key: ['The claim its README makes, what the audit found against the code, and where it looked.'], lead }, open);
    return sec;
  }

  // ---------------------------------------------------------------- the issue

  function issueSection(j: Job): HTMLElement {
    const url = githubUrl(j.url);
    const aside: Node = j.source === 'issue' && j.issue !== null ? (url ? outLink('job-issue-link', `Issue #${j.issue} on GitHub`, url) : el('span', 'job-issue-link', `Issue #${j.issue}`)) : document.createTextNode(sourceWords(j.source));
    // A proposal's body opens with its claim and evidence, which the section above sets; here, what to build.
    const build = j.proposal ? whatToBuild(j.body) : null;
    const blocks = issueBlocks(build ? build.text : j.body);
    const prose = el('div', 'md jp-md');
    if (blocks.length) prose.append(...blockNodes(blocks));
    else prose.append(el('p', 'md-p quiet', PAGE_WORDS.noIssue));
    return pageSection(
      {
        sec: 'issue',
        cls: 'job-issue',
        name: build ? PAGE_WORDS.build : PAGE_WORDS.issue,
        count: aside,
        key: ['The issue as it was written, its markdown drawn as text: links go to GitHub only, and nothing in it runs.'],
        lead: [build?.again ? para('job-again', PAGE_WORDS.againNote) : null, prose],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- scope and done when

  function termsRead(j: Job): HTMLElement {
    const terms = el('div', 'job-terms');
    const scope = el('div', 'job-term');
    scope.append(el('h3', 'job-term-head', 'Scope'));
    const globs = el('ul', 'job-globs');
    for (const g of j.scope.length ? j.scope : ['**']) globs.append(el('li', 'job-glob', g === '**' ? '** (the whole repo)' : cleanText(g, 200)));
    scope.append(globs);
    const done = el('div', 'job-term');
    done.append(el('h3', 'job-term-head', 'Done when'));
    const list = el('ul', 'job-checklist');
    for (const a of acceptanceTicks(j.body, j.acceptance)) {
      const li = el('li', a.ticked ? 'ticked' : '');
      const box = el('i', 'job-box');
      box.setAttribute('aria-hidden', 'true');
      li.append(box, el('span', '', a.text));
      list.append(li);
    }
    done.append(list);
    terms.append(scope, done);
    return terms;
  }

  /**
   * The scope and the checklist while the job is proposed or open: each a list he can edit in place, one glob or
   * line a row; Save (decide) sends both through the engine, which refuses a denied glob with its reason, shown here
   * as it says it.
   */
  function termsEditor(j: Job): HTMLElement {
    const terms = el('div', 'job-terms editable');
    type Kind = 'scope' | 'acceptance';
    const saved: Record<Kind, string[]> = { scope: j.scope.length ? [...j.scope] : ['**'], acceptance: [...j.acceptance] };
    const lists: Record<Kind, string[]> = { scope: [...saved.scope], acceptance: [...saved.acceptance] };
    const uls = {} as Record<Kind, HTMLUListElement>;
    const adds = {} as Record<Kind, HTMLInputElement>;
    const foot = el('div', 'terms-foot');
    const save = osKey(PAGE_WORDS.save, 'decide', () => void commit(), { className: 'terms-save' });
    const discard = osKey(PAGE_WORDS.discard, 'look', () => {
      lists.scope = [...saved.scope];
      lists.acceptance = [...saved.acceptance];
      why.textContent = '';
      draw('scope');
      draw('acceptance');
      sync();
    }, { className: 'terms-discard' });
    const why = el('p', 'terms-why');
    why.id = `terms-why-${j.id.replace(/[^A-Za-z0-9_-]/g, '-')}`;
    why.setAttribute('aria-live', 'polite');
    foot.append(discard, save, why);
    let saving = false;

    const clean = (xs: string[]): string[] => xs.map((x) => x.trim()).filter(Boolean);
    const fit = (t: HTMLTextAreaElement): void => {
      t.style.height = 'auto';
      t.style.height = `${t.scrollHeight}px`;
    };
    const dirty = (): boolean => JSON.stringify(clean(lists.scope)) !== JSON.stringify(saved.scope) || JSON.stringify(clean(lists.acceptance)) !== JSON.stringify(saved.acceptance);
    function sync(): void {
      const d = dirty();
      foot.hidden = !d && !why.textContent;
      save.hidden = !d;
      discard.hidden = !d;
      save.disabled = saving;
      save.style.cursor = saving ? 'progress' : '';
    }

    function draw(kind: Kind): void {
      const ul = uls[kind];
      ul.replaceChildren();
      lists[kind].forEach((v, i) => {
        const li = el('li', kind === 'scope' ? 'job-glob' : 'job-line-item');
        if (kind === 'acceptance') {
          const box = el('i', 'job-box');
          box.setAttribute('aria-hidden', 'true');
          li.append(box);
        }
        // A glob is one short line; a line of what done means wraps, and grows with what he writes.
        const input = kind === 'scope' ? el('input', 'term-input mono-field') : el('textarea', 'term-input term-line');
        if (input instanceof HTMLTextAreaElement) {
          input.rows = 1;
          requestAnimationFrame(() => fit(input));
        }
        input.value = v;
        input.dataset.list = kind;
        input.spellcheck = kind === 'acceptance';
        input.autocomplete = 'off';
        input.maxLength = kind === 'scope' ? 200 : 400;
        input.setAttribute('aria-label', kind === 'scope' ? `Glob ${i + 1} of the scope` : `Line ${i + 1} of what done means`);
        input.addEventListener('input', () => {
          if (input instanceof HTMLTextAreaElement) {
            input.value = input.value.replace(/\n/g, ' ');
            fit(input);
          }
          lists[kind][i] = input.value;
          li.classList.remove('refused');
          input.removeAttribute('aria-invalid');
          input.removeAttribute('aria-describedby');
          sync();
        });
        input.addEventListener('keydown', (e: Event) => {
          if ((e as KeyboardEvent).key === 'Enter') {
            e.preventDefault();
            if (dirty()) void commit();
          }
        });
        const x = osKey('Remove', 'look', () => {
          lists[kind].splice(i, 1);
          draw(kind);
          sync();
          adds[kind].focus({ preventScroll: true });
        }, { className: 'term-remove' });
        x.setAttribute('aria-label', `Remove ${v || 'this line'}`);
        li.append(input, x);
        if (kind === 'scope' && v.trim() === '**') li.append(el('span', 'term-hint', 'the whole repo'));
        ul.append(li);
      });
    }

    function column(kind: Kind, name: string, placeholder: string): HTMLElement {
      const col = el('div', 'job-term');
      col.append(el('h3', 'job-term-head', name));
      const ul = el('ul', kind === 'scope' ? 'job-globs' : 'job-checklist');
      ul.setAttribute('aria-label', name);
      uls[kind] = ul;
      const add = el('input', `term-add${kind === 'scope' ? ' mono-field' : ''}`);
      add.dataset.list = kind;
      add.placeholder = placeholder;
      add.autocomplete = 'off';
      add.spellcheck = kind === 'acceptance';
      add.maxLength = kind === 'scope' ? 200 : 400;
      add.setAttribute('aria-label', kind === 'scope' ? 'Add a glob to the scope' : 'Add a line to what done means');
      add.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const v = add.value.trim();
          if (!v) {
            if (dirty()) void commit();
            return;
          }
          if (!lists[kind].map((x) => x.trim()).includes(v)) lists[kind].push(v);
          add.value = '';
          draw(kind);
          sync();
        } else if (e.key === 'Escape' && add.value) {
          e.preventDefault();
          e.stopPropagation();
          add.value = '';
        }
      });
      adds[kind] = add;
      const addRow = el('div', 'term-add-row');
      addRow.append(add);
      col.append(ul, addRow);
      draw(kind);
      return col;
    }

    async function commit(): Promise<void> {
      if (saving || !dirty()) return;
      saving = true;
      why.textContent = '';
      sync();
      try {
        const next = await api.setJobScope(j.id, { scope: clean(lists.scope), acceptance: clean(lists.acceptance) });
        if (detail && detail.job.id === next.id) detail = { ...detail, job: next };
        saving = false;
        render();
        // The editor is rebuilt from what was stored; the hand goes back to where the next glob is written.
        body.querySelector<HTMLElement>('.term-add[data-list="scope"]')?.focus({ preventScroll: true });
      } catch (err) {
        saving = false;
        const msg = err instanceof Error ? err.message : String(err);
        // The engine's reason, as it says it: "scope refused: **/.env is denied by .env".
        const reason = msg.replace(/^scope refused: /, '');
        why.textContent = err instanceof ApiError && err.status < 500 ? `Not saved: ${reason}` : `Saving failed: ${msg}`;
        for (const li of uls.scope.querySelectorAll<HTMLElement>('li')) {
          const input = li.querySelector<HTMLInputElement>('input');
          const bad = !!input && !!input.value.trim() && reason.startsWith(`${input.value.trim()} `);
          li.classList.toggle('refused', bad);
          if (bad) {
            input!.setAttribute('aria-invalid', 'true');
            input!.setAttribute('aria-describedby', why.id);
          } else {
            input?.removeAttribute('aria-invalid');
            input?.removeAttribute('aria-describedby');
          }
        }
        sync();
      }
    }

    terms.append(column('scope', 'Scope', 'Add a glob, such as src/export/**'), column('acceptance', 'Done when', 'Add a line'), foot);
    sync();
    return terms;
  }

  function termsSection(j: Job): HTMLElement {
    const editable = j.status === 'proposed' || j.status === 'open';
    const lines = j.acceptance.length || acceptanceTicks(j.body, j.acceptance).length;
    return pageSection(
      {
        sec: 'terms',
        cls: 'job-terms-part',
        name: PAGE_WORDS.terms,
        count: `${plural(j.scope.length || 1, 'glob')}, ${plural(lines, 'line')}${editable ? ', open to change' : ''}`,
        key: [PAGE_WORDS.termsKey],
        lead: [editable ? termsEditor(j) : termsRead(j)],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- the bids: Jobs' ranked ladder, a round at a time

  /** One bid on the ladder: its place, the firm and agent, the price, the firm's confidence, the city's estimate, its EV over a bar. */
  function bidRung(b: Bid, rank: number, lead: boolean, top: number): HTMLElement {
    const li = el('li', `bid${lead ? ' lead' : ''}${b.ev > 0 ? '' : ' neg'}${keptPlan(b) ? ' kept' : ''}`);
    li.dataset.bid = b.id;
    const plan = cleanText(b.plan, 600);
    if (plan) li.title = `${names.agent(b.agentId)}'s plan: ${plan}`;
    li.append(el('span', 'bid-rank os-figs', String(rank).padStart(2, '0')));
    const firm = el('span', 'bid-firm');
    firm.append(el('span', 'bid-firm-name', names.firm(b.firmId)), el('span', 'bid-agent os-figs', names.agent(b.agentId)));
    if (keptPlan(b)) {
      const k = el('span', 'bid-kept os-figs', KEPT_PLAN);
      k.title = PAGE_WORDS.keptPlanTip;
      firm.append(k);
    }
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

  function ladder(bids: Bid[], chosen: string | null, label: string): HTMLElement {
    const box = el('div', 'bid-ladder-box');
    const h = el('div', 'bid-ladder-head');
    h.setAttribute('aria-hidden', 'true');
    for (const [text, tip] of ladderHead(estimateHeaderTip(bids))) {
      const s = el('span', '', text);
      if (tip) s.title = tip;
      h.append(s);
    }
    const ol = el('ol', 'bid-ladder');
    ol.setAttribute('aria-label', label);
    const ranked = bidOrder(bids);
    const top = Math.max(0, ...ranked.map((b) => b.ev));
    ranked.forEach((b, i) => ol.append(bidRung(b, i + 1, b.id === chosen, top)));
    box.append(h, ol);
    if (!bids.length) box.append(el('p', 'bid-none', 'No bids.'));
    return box;
  }

  function satOutList(list: Array<{ agentId: string; firmId: string | null; reason: string }>): HTMLElement | null {
    if (!list.length) return null;
    const ul = el('ul', 'sat-out');
    for (const s of list) {
      const li = el('li');
      const fid = s.firmId ?? firms.find((f) => f.agents.some((a) => a.id === s.agentId))?.id ?? null;
      const who = fid ? `${names.agent(s.agentId)} of ${names.firm(fid)}` : names.agent(s.agentId);
      li.append(el('span', 'sat-who', who), document.createTextNode(` sat out: ${cleanText(s.reason, 240) || 'no reason given'}.`.replace(/\.\.$/, '.')));
      ul.append(li);
    }
    return ul;
  }

  /** A round: its head (which, when) and figures, the ladder with the winner lit, and behind Why the award in prose and who sat out. */
  function roundBlock(r: Round, total: number, j: Job, d: JobDetail): HTMLElement {
    const box = el('div', 'job-round');
    box.dataset.round = String(r.number);
    const h = el('div', 'jp-round-head');
    const when = el('time', 'jp-round-when os-figs', `${new Date(r.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${clock(r.at)}`);
    when.dateTime = r.at;
    h.append(el('span', 'jp-round-name', total > 1 ? `${ORDINAL[r.number - 1] ?? `Round ${r.number}`} round` : 'The round'), when);
    const figs = readoutRow([...(r.chosen ? [{ v: names.firm(r.chosen.firmId), k: 'won' }] : [{ v: 'no award', tone: 'quiet' as const }]), ...roundFigures(r.bids, r.satOut.length)]);
    if (figs) h.append(figs);
    box.append(h);
    const why = el('div', 'fp-why');
    why.append(el('p', 'job-award', r.prose));
    // What happened to the winner's work, when the ledger says.
    const run = r.chosen ? d.runs.find((x) => x.bidId === r.chosen!.id) : undefined;
    if (run?.outcome && run.outcome !== 'merged') {
      const insp = d.inspections.find((i) => i.runId === run.id);
      const said = run.outcome === 'failed' ? (insp ? `The work failed inspection (${verdict(insp).text.replace(/^Failed: /, '')}), so the job came back to the board without that firm.` : 'The work failed, so the job came back to the board without that firm.') : run.outcome === 'killed' ? 'The run was stopped, so the job came back to the board.' : run.outcome === 'closed' ? 'Its pull request was closed without merging.' : `The run ended ${run.outcome}.`;
      why.append(el('p', 'job-award-after', said));
    }
    const sat = satOutList(r.satOut);
    if (sat) why.append(sat);
    box.append(ladder(r.bids, r.chosen?.id ?? null, `Bids in round ${r.number} on ${cleanText(j.title, 80)}, highest expected value first`), why);
    return box;
  }

  function bidTerms(): HTMLElement {
    const dl = el('dl', 'bid-terms');
    for (const t of BID_TERMS.filter((x) => x.term !== 'Price')) dl.append(el('dt', '', t.term === 'EV' ? 'EV, expected value' : t.term), el('dd', '', `${t.means}.`));
    return dl;
  }

  function bidsSection(j: Job, d: JobDetail): HTMLElement {
    const rounds = awardRounds(d.ledger, names, j.value, ['awarded', 'running', 'inspecting', 'shipping'].includes(j.status));
    const live = j.status === 'bidding';
    const blocks: Node[] = rounds.map((r) => roundBlock(r, rounds.length + (live ? 1 : 0), j, d));
    if (live) {
      const box = el('div', 'job-round live');
      const h = el('div', 'jp-round-head');
      h.append(el('span', 'jp-round-name', rounds.length ? PAGE_WORDS.thisRound : 'The round, open'));
      const figs = readoutRow(roundFigures(d.bids, d.satOut.length));
      if (figs) h.append(figs);
      box.append(h);
      const lead = bidOrder(d.bids)[0];
      box.append(ladder(d.bids, lead && lead.ev > 0 ? lead.id : null, `Bids so far on ${cleanText(j.title, 80)}, highest expected value first`));
      const why = el('div', 'fp-why');
      why.append(el('p', 'job-award', d.bids.length ? `${plural(d.bids.length, 'bid')} so far. ${lead && lead.ev > 0 ? `${names.firm(lead.firmId)} leads at ${money(lead.price)} credits, an expected value of ${money(lead.ev)}.` : 'None is worth taking at its price yet.'}` : 'No bids yet. Each eligible agent answers once: a bid, or a reason it sits out.'));
      const sat = satOutList(d.satOut.map((s) => ({ agentId: s.agentId, firmId: s.firmId, reason: s.reason })));
      if (sat) why.append(sat);
      box.append(why);
      blocks.push(box);
    }
    const after: Array<Node | null> = [];
    // Stage 8, with pricing hints on: the job's size within its tier, or that it is unlikely to clear at its value.
    if (d.pricing) after.push(para(`job-pricing${d.pricing.underpriced ? ' is-under' : ''}`, d.pricing.why));
    if (!live && j.status === 'open' && d.nextBids && Date.parse(d.nextBids.at) > Date.now()) after.push(para('job-award-after fp-empty', nextBidsWords(d.nextBids.rounds, d.nextBids.at, Date.now(), d.nextBids.budgetHeld)));
    if (!rounds.length && !live) after.push(empty(j.status === 'proposed' ? PAGE_WORDS.noRoundProposed : PAGE_WORDS.noRound));
    return pageSection(
      {
        sec: 'bids',
        cls: 'job-bidding',
        name: PAGE_WORDS.bids,
        count: live ? closesIn(j.bidsCloseAt, Date.now()) : plural(rounds.length, 'round'),
        key: ['A job goes to the bid with the highest expected value, lit at the top of its ladder. Under each round, the award in a sentence and who sat out, with why.', bidTerms()],
        lead: blocks,
        after,
      },
      open,
    );
  }

  // ---------------------------------------------------------------- the runs: rows that open the run page

  function runRow(j: Job, r: RunView, n: number, total: number, d: JobDetail): PageRow {
    const insp = d.inspections.find((i) => i.id === r.inspectionId) ?? d.inspections.filter((i) => i.runId === r.id).at(-1) ?? null;
    let said: string;
    if (r.outcome === null) said = `${stageOf(j, r.stage)}, started ${ago(Date.parse(r.startedAt))}. ${progressWords(r.progress)}.`;
    else if (r.outcome === 'merged') said = `Merged${r.endedAt ? ` ${ago(Date.parse(r.endedAt))}` : ''}.`;
    else if (r.outcome === 'failed') said = insp ? `Failed inspection: ${verdict(insp).text.replace(/^Failed: /, '')}.` : `Failed${r.endedReason ? `: ${cleanText(r.endedReason, 200)}` : '.'}`;
    else said = `Ended ${r.outcome}${r.endedReason ? `: ${cleanText(r.endedReason, 200)}` : '.'}`;
    const why = [para('job-attempt-said', said.replace(/\.\.$/, '.'))];
    const summary = cleanText(r.summary ?? '', 400);
    if (summary && r.outcome !== null) why.push(para('job-attempt-summary', summary));
    const started = el('time', 'fp-meta-when', ago(Date.parse(r.startedAt)));
    started.dateTime = r.startedAt;
    const inst = el('div', 'jp-run-links');
    const flaky = flakyNote(insp);
    if (flaky) inst.append(el('p', 'jp-flaky', flaky));
    if (r.outcome === null && r.stage === 'awaiting-reviewer') inst.append(el('p', 'jp-parked', stageOf(j, r.stage)));
    // A waiting dependency PR another merge left conflicting (Dec 3): refreshed by the city, or not, and why.
    const fresh = r.outcome === null && r.stage === 'waiting' ? lastRefresh(d.ledger, r) : null;
    const freshWords = fresh ? refreshWords(fresh) : null;
    if (fresh && freshWords) inst.append(el('p', `jp-refresh ${fresh.kind === 'pr.conflicted' ? 'conflicted' : 'refreshed'}`, freshWords));
    const links = el('p', 'job-attempt-links');
    if (insp) links.append(pageLink('job-insp-link', `${PAGE_WORDS.inspection}: ${verdict(insp).text}`, 'inspection', insp.id));
    const pr = githubUrl(r.prUrl);
    if (pr && r.prNumber) links.append(outLink('job-pr-link', `Pull request #${r.prNumber}`, pr));
    if (links.childElementCount) inst.append(links);
    return {
      cls: `job-attempt ${r.outcome ?? 'live'}`,
      data: { run: r.id },
      meta: [el('span', 'fp-meta-k', total > 1 ? `${(ORDINAL[n] ?? `Attempt ${n + 1}`).toLowerCase()} attempt` : 'the run'), el('span', 'fp-meta-when', cleanText(r.model, 60)), started],
      title: `${names.agent(r.agentId)} of ${names.firm(r.firmId)}`,
      href: placeHref('run', r.id),
      linkCls: 'job-run-link',
      reads: attemptReadouts(j, r, insp),
      inst: inst.childElementCount ? inst : null,
      why,
      tone: r.outcome === null || r.outcome === 'merged' ? undefined : 'quiet',
    };
  }

  function runsSection(j: Job, d: JobDetail): HTMLElement {
    return pageSection(
      {
        sec: 'runs',
        cls: 'job-work',
        name: PAGE_WORDS.runs,
        count: plural(d.runs.length, 'attempt'),
        key: [PAGE_WORDS.runsKey],
        rows: d.runs.map((r, i) => runRow(j, r, i, d.runs.length, d)),
        after: d.runs.length ? [] : [empty(j.status === 'awarded' ? PAGE_WORDS.noRunAwarded : PAGE_WORDS.noRun)],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- what the school thinks

  function schoolSection(d: JobDetail): HTMLElement | null {
    const s = d.school;
    const others = netsOnJob(s, (agentId) => names.agent(agentId));
    if (!s.master && !others.length) return null;
    const toMaster = el('a', 'job-school-link', 'The master');
    toMaster.href = placeHref('school', 'master');
    const lead: Node[] = [];
    if (s.master) lead.push(el('p', `job-school-master${s.master.p === null ? ' abstained' : ''}`, masterGuessLine(s.master)));
    if (others.length) {
      const ul = el('ul', 'job-school-nets');
      for (const l of others) ul.append(el('li', 'job-school-net', l));
      lead.push(ul);
    }
    return pageSection({ sec: 'school', cls: 'job-school', name: PAGE_WORDS.school, count: toMaster, key: [PAGE_WORDS.schoolKey], lead }, open);
  }

  // ---------------------------------------------------------------- the floor: each pinned where it stands

  const FLOOR_HEAD: Record<FloorFact['state'], string> = { lit: 'Lit floor', waiting: 'Floor waiting on you', scar: 'Scar floor', removed: 'Floor taken down' };

  function floorPins(j: Job, floors: FloorFact[]): Map<string, { id: string; n: number }> {
    const out = new Map<string, { id: string; n: number }>();
    for (const f of floors) if (f.state !== 'removed' && opts.floorStands(j.repo, f.id)) out.set(f.id, { id: `floor:${f.id}`, n: out.size + 1 });
    return out;
  }

  function floorSection(j: Job, floors: FloorFact[], pins: Map<string, { id: string; n: number }>): HTMLElement {
    const rows: PageRow[] = floors.map((f) => {
      const when = el('time', 'fp-meta-when', longDate(f.at));
      when.dateTime = f.at;
      let inst: HTMLElement | null = null;
      if (pins.has(f.id)) {
        inst = key(PAGE_WORDS.flyTo, 'look', 'job-fly', () => opts.flyToFloor(j.repo, f.id));
        inst.dataset.focus = `fly:${f.id}`;
      }
      return {
        cls: `job-floor-row ${f.state}`,
        data: { floor: f.id },
        pin: pins.get(f.id) ?? null,
        meta: [el('span', 'fp-meta-k', shortName(j.repo)), when],
        title: FLOOR_HEAD[f.state],
        reads: [],
        inst,
        why: [para('job-floor-said', FLOOR_WORDS[f.state])],
        tone: f.state === 'removed' ? 'quiet' : f.state === 'scar' ? 'fail' : f.state === 'waiting' ? 'warn' : 'ok',
      };
    });
    return pageSection(
      {
        sec: 'floor',
        cls: 'job-floor',
        name: PAGE_WORDS.floor,
        count: shortName(j.repo),
        key: [PAGE_WORDS.floorKey],
        rows,
        after: rows.length ? [] : [empty(`No floor yet. Work that passes inspection lays a floor on ${shortName(j.repo)}'s tower; a failed inspection leaves a scar.`)],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- the ledger

  function ledgerSection(d: JobDetail): HTMLElement {
    const table = el('div', 'jp-ledger');
    for (const day of ledgerTrail(d.ledger, names)) {
      const block = el('div', 'trail-day');
      block.append(el('h3', 'trail-head', day.heading));
      const ol = el('ol', 'trail');
      for (const r of day.rows) {
        const li = el('li', `trail-row k-${r.kind.replace(/[^a-z]/g, '-')}`);
        const t = el('time', 'trail-time os-figs', r.time);
        t.dateTime = r.at;
        li.append(t, el('span', 'trail-text', r.text));
        ol.append(li);
      }
      block.append(ol);
      table.append(block);
    }
    return pageSection({ sec: 'ledger', cls: 'job-ledger', name: PAGE_WORDS.ledger, count: `${d.ledger.length} ${d.ledger.length === 1 ? 'entry' : 'entries'}`, key: [PAGE_WORDS.ledgerKey], after: [table.childElementCount ? table : empty('Nothing on the ledger yet.')] }, open);
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!page.shown || !detail) return;
    const d = detail;
    const j = d.job;
    const now = Date.now();
    const run = currentRun();
    page.setTrail([
      ['Jobs', placeHref('jobs')],
      [`${shortName(j.repo)}${j.issue !== null ? ` #${j.issue}` : ''}`, null],
    ]);
    const name = cleanText(j.title, 200) || PAGE_WORDS.untitled;
    if (title.textContent !== name) title.textContent = name;
    title.title = standing(j, run, names, d.nextBids);
    page.sheet.root.dataset.status = j.status;

    // The head: figures, keys, the life rail, a held job's note and a refusal.
    const figs = jobPageReadouts(j, d, names, now);
    drawIn(reads, JSON.stringify(figs), () => [readoutRow(figs)]);
    drawIn(keys, JSON.stringify([j.status, j.tier, j.value, j.attempts, j.haltedFrom, asking, busy, liveRun()?.id ?? null]), () => {
      const ks = headKeys(j);
      if (busy) keys.setAttribute('aria-busy', 'true');
      else keys.removeAttribute('aria-busy');
      return ks;
    });
    const rail = lifeRail(j, d.ledger, run, now);
    const moving = ['bidding', 'running', 'inspecting', 'shipping'].includes(j.status) && run?.stage !== 'awaiting-reviewer';
    // Where it stands is said under the rail only when the engine's words say more than the head's first figure.
    const sayIt = rail.said.toLowerCase() !== (figs[0]?.v ?? '').toLowerCase();
    drawIn(life, JSON.stringify([rail, moving, sayIt, Math.floor(now / 60_000)]), () => [lifeOf(rail, moving, sayIt)]);
    const held = heldNote(j);
    drawIn(note, JSON.stringify([held, error]), () => {
      const out: HTMLElement[] = [];
      if (held) out.push(el('p', 'jp-held', held));
      if (error) {
        const p = el('p', 'job-error', error);
        p.setAttribute('role', 'alert');
        out.push(p);
      }
      return out;
    });
    slim.title.textContent = name;
    slim.figs.textContent = rail.said;

    // The sections, each drawn again only when what it says changed.
    const auditKey = audit?.findings.find((f) => f.id === j.proposal?.findingId) ?? null;
    drawIn(parts.why, JSON.stringify([j.proposal ?? null, j.status === 'proposed' || j.status === 'open', audit?.id ?? null, auditKey]), () => [whySection(j, audit)]);
    drawIn(parts.issue, JSON.stringify([j.title, j.body, j.url, j.issue, j.source]), () => [issueSection(j)]);
    drawIn(parts.terms, JSON.stringify([j.id, j.status === 'proposed' || j.status === 'open', j.scope, j.acceptance, j.status === 'proposed' || j.status === 'open' ? '' : j.body]), () => [termsSection(j)]);
    const second = j.status === 'bidding' ? closesIn(j.bidsCloseAt, now) : '';
    drawIn(parts.bids, JSON.stringify([j.status, j.bidsCloseAt, d.bids, d.satOut, d.ledger.filter((r) => r.kind === 'job.awarded' || r.kind === 'bid.placed').length, d.runs.map((r) => r.outcome), firms.length, d.nextBids, second, d.pricing ?? null]), () => [bidsSection(j, d)]);
    drawIn(parts.runs, JSON.stringify([d.runs, d.inspections.map((i) => [i.id, i.checks.map((c) => c.status)]), firms.length, Math.floor(now / 60_000)]), () => [runsSection(j, d)]);
    drawIn(parts.school, JSON.stringify([d.school, firms.length]), () => [schoolSection(d)]);
    const floors = floorsOf(d.ledger);
    const pins = floorPins(j, floors);
    drawIn(parts.floor, JSON.stringify([floors, [...pins]]), () => [floorSection(j, floors, pins)]);
    drawIn(parts.ledger, JSON.stringify([d.ledger.length, d.ledger.at(-1)?.id, firms.length, new Date().getDate()]), () => [ledgerSection(d)]);

    // The pins: each floor it laid that stands, then the page's subject (its floor, else its repo), locked while no row is.
    const targets: PinTarget[] = floors
      .filter((f) => pins.has(f.id))
      .map((f) => ({ id: pins.get(f.id)!.id, n: pins.get(f.id)!.n, at: subjectKey({ kind: 'floor', repo: j.repo, floorId: f.id }), name: FLOOR_HEAD[f.state], figure: shortName(j.repo), tone: f.state === 'scar' ? ('fail' as const) : f.state === 'waiting' ? ('warn' as const) : ('ok' as const) }));
    page.setSubject(pageSubject(j, (at) => !!opts.city?.frameOf(at)), { name: shortName(j.repo), figure: figs[0]?.v ?? '' });
    page.setTargets(targets);
  }

  function clear(): void {
    detail = null;
    audit = null;
    error = '';
    asking = null;
    title.textContent = '';
    title.title = '';
    slim.title.textContent = '';
    slim.figs.textContent = '';
    for (const host of [reads, keys, life, note, ...Object.values(parts)]) forget(host);
    page.setTargets([]);
  }

  return {
    show(next) {
      const changed = next !== id;
      id = next;
      if (changed) {
        open.clear();
        clear();
        page.setSubject(null);
      }
      if (!page.shown) {
        page.show();
        unlisten = opts.listen(onEvent);
        // The round's clock and the ages ("started 4 minutes ago") move on by themselves.
        timer = setInterval(render, 1000);
      }
      if (changed) body.scrollTop = 0;
      read();
    },
    hide() {
      page.hide();
      unlisten?.();
      unlisten = null;
      if (timer) clearInterval(timer);
      timer = null;
      // Emptied, so reopening never shows the last job before its own arrives.
      id = null;
      clear();
      page.setSubject(null);
    },
  };
}

