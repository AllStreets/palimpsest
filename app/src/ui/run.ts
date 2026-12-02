import type { Bid, JobDetail, RunDetail, RunStage } from '../../../shared/types';
import { api, ApiError, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { cleanText, githubUrl, money } from './board';
import { ago, el, plural } from './controls';
import { blockRanges, blockText, clock, creditsNote, type DiffFile, type Entry, parseDiff, Transcript, verdict } from './detail';
import { drawIn, empty, forget, pageSection, para, slimBar, type PageRow } from './firm';
import { pageSubject, shortName } from './jobs-words';
import { osKey, weighKey, type Weight } from './os/control';
import { mountPage, type OsPage } from './os/page';
import type { OsCity } from './os/pins';
import { readoutRow } from './os/readout';
import { createTerminal } from './os/terminal';
import { coalesce, namesOf, outLink, pageLink, refusal } from './pages';
import { LOG_LEGEND, parkedNote, RUN_WORDS, runCounts, runHeld, runRail, runReadouts, type RunRail, shipNotes, checkNotes } from './run-words';
import './job-page.css';
import './run-page.css';

export interface RunPage {
  show(id: string): void;
  hide(): void;
}

export interface RunPageOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins, and held still behind the terminal while it is open. */
  city?: OsCity;
}

const LIVE = new Set<RunStage>(['preparing', 'installing', 'working', 'inspecting', 'shipping']);
const ENDED: Record<string, string> = { merged: 'merged', failed: 'failed', killed: 'was stopped', capped: 'hit its credit cap', crashed: 'crashed', closed: 'its pull request was closed' };
/** How many entries one block of the transcript holds; blocks far from view are emptied and keep their height. */
const CHUNK = 150;
/** Pages of log read in one go before the page stops and says so. */
const MAX_PAGES = 60;
/** The newest lines the page shows of the log before it is opened in the terminal. */
const TAIL = 5;

/** "12:04:31" in local time. */
function hms(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `${clock(at)}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/** A key with its focus mark, so a redraw gives focus back to it. */
function key(label: string, weight: Weight, cls: string, onClick: () => void, o: { disabled?: boolean } = {}): HTMLButtonElement {
  const b = osKey(label, weight, onClick, { className: cls });
  b.dataset.focus = cls;
  if (o.disabled) b.disabled = true;
  return b;
}

/** A link to another page, dressed as a look key. */
function lookLink(cls: string, label: string, route: Parameters<typeof placeHref>[0], id: string): HTMLAnchorElement {
  const a = pageLink(cls, label, route, id);
  a.replaceChildren(el('span', 'os-key-label', label));
  a.dataset.focus = cls;
  weighKey(a, 'look');
  return a;
}

// ---------------------------------------------------------------- the transcript's view

/**
 * The transcript as a terminal pane that holds very long logs: entries
 * live in blocks of CHUNK, and a block far outside the pane is emptied to
 * its measured height and filled again as it scrolls near. New lines are
 * appended to the last block, and a call that gains a result redraws only
 * its own row, so a live log never re-renders as a whole.
 */
class LogView {
  readonly pane: HTMLElement;
  private readonly inner: HTMLElement;
  private chunks: Array<{ el: HTMLElement; filled: boolean; height: number }> = [];
  private rows = new Map<number, HTMLElement>();
  private open = new Set<number>();
  private io: IntersectionObserver;
  following = true;
  onUserScroll: () => void = () => {};

  constructor(private t: Transcript) {
    this.pane = el('div', 'run-log');
    this.pane.tabIndex = 0;
    this.pane.setAttribute('role', 'log');
    this.pane.setAttribute('aria-label', 'The run’s transcript');
    this.inner = el('div', 'run-log-inner');
    this.pane.append(this.inner);
    this.io = new IntersectionObserver((seen) => {
      for (const s of seen) {
        const i = Number((s.target as HTMLElement).dataset.chunk);
        if (s.isIntersecting) this.fill(i);
        else if (i < this.chunks.length - 1) this.empty(i);
      }
    }, { root: this.pane, rootMargin: '1200px 0px' });
    // He scrolled up (wheel, keys, the bar): the pane holds still instead of following.
    const user = (): void => {
      requestAnimationFrame(() => {
        const atEnd = this.pane.scrollTop + this.pane.clientHeight >= this.pane.scrollHeight - 24;
        if (!atEnd && this.following) this.onUserScroll();
      });
    };
    this.pane.addEventListener('wheel', user, { passive: true });
    this.pane.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) user();
    });
    this.pane.addEventListener('pointerdown', (e) => {
      // A drag on the pane's own scroll bar.
      if (e.target === this.pane) user();
    });
  }

  reset(t: Transcript): void {
    this.t = t;
    this.io.disconnect();
    this.inner.replaceChildren();
    this.chunks = [];
    this.rows.clear();
    this.open.clear();
  }

  private chunkOf(index: number): number {
    return Math.floor(index / CHUNK);
  }

  private ensureChunk(c: number): void {
    while (this.chunks.length <= c) {
      const div = el('div', 'run-log-chunk');
      div.dataset.chunk = String(this.chunks.length);
      this.inner.append(div);
      this.chunks.push({ el: div, filled: true, height: 0 });
      this.io.observe(div);
    }
  }

  private fill(c: number): void {
    const ch = this.chunks[c];
    if (!ch || ch.filled) return;
    ch.el.style.height = '';
    const from = c * CHUNK;
    const to = Math.min(this.t.entries.length, from + CHUNK);
    for (let i = from; i < to; i++) ch.el.append(this.row(this.t.entries[i]));
    ch.filled = true;
  }

  private empty(c: number): void {
    const ch = this.chunks[c];
    if (!ch || !ch.filled) return;
    ch.height = ch.el.offsetHeight;
    if (!ch.height) return;
    ch.el.style.height = `${ch.height}px`;
    for (let i = c * CHUNK; i < (c + 1) * CHUNK; i++) this.rows.delete(i);
    ch.el.replaceChildren();
    ch.filled = false;
  }

  /** New entries go on the end; calls that gained results redraw in place. */
  apply(added: Entry[], grown: Entry[]): void {
    for (const e of added) {
      const c = this.chunkOf(e.index);
      this.ensureChunk(c);
      if (this.chunks[c].filled) this.chunks[c].el.append(this.row(e));
    }
    for (const e of grown) {
      const old = this.rows.get(e.index);
      if (old) old.replaceWith(this.row(e));
    }
    if (this.following) this.toEnd();
  }

  toEnd(): void {
    this.pane.scrollTop = this.pane.scrollHeight;
  }

  private row(e: Entry): HTMLElement {
    const row = el('div', `log-row k-${e.kind}`);
    row.dataset.i = String(e.index);
    const time = el('span', 'log-time', hms(e.at));
    switch (e.kind) {
      case 'call': {
        if (e.failed) row.classList.add('failed');
        const open = this.open.has(e.index);
        const head = el('button', 'log-call');
        head.type = 'button';
        head.setAttribute('aria-expanded', String(open));
        head.disabled = e.out.length === 0;
        const fold = el('i', 'log-fold');
        fold.setAttribute('aria-hidden', 'true');
        head.append(fold, el('span', 'log-call-text', e.text));
        if (e.out.length && !open) head.append(el('span', 'log-peek', e.out.length === 1 ? e.out[0].split('\n')[0] : `${e.out.length} lines`));
        head.addEventListener('click', () => {
          if (this.open.has(e.index)) this.open.delete(e.index);
          else this.open.add(e.index);
          row.replaceWith(this.row(e));
        });
        row.append(time, head);
        if (open) {
          const out = el('div', 'log-out', e.out.join('\n'));
          row.append(out);
        }
        break;
      }
      case 'refused':
      case 'egress': {
        const word = e.kind === 'refused' ? 'Refused' : e.allowed === true ? 'Allowed' : e.allowed === false ? 'Refused' : 'Network';
        row.classList.add('log-rule');
        if (e.kind === 'egress') row.classList.add(e.allowed === false ? 'no' : 'yes');
        const what = el('span', 'log-rule-what', e.kind === 'egress' && e.allowed !== null ? `${e.what}` : e.what || e.text);
        row.append(time, el('span', 'log-rule-word', e.kind === 'egress' && e.allowed !== null ? `Network ${word.toLowerCase()}` : word), what);
        if (e.reason) row.append(el('span', 'log-rule-why', e.reason));
        break;
      }
      case 'result':
        row.append(time, el('span', 'log-result-word', 'Result'), el('span', 'log-text', e.text));
        break;
      default:
        row.append(time, el('span', 'log-text', e.text));
    }
    this.rows.set(e.index, row);
    return row;
  }
}

// ---------------------------------------------------------------- the diff's view

/** Diff rows per block; a block far from view is emptied to its height and filled again as it scrolls near. */
const DIFF_BLOCK = 200;
/** A diff row's height before it has been drawn (12 px type at a 1.6 line height). */
const DIFF_ROW_PX = 19.2;

function diffRow(l: DiffFile['lines'][number]): HTMLElement {
  const row = el('div', `diff-line ${l.kind}`);
  row.append(el('span', 'diff-n', l.a !== undefined && l.kind !== 'add' ? String(l.a) : ''), el('span', 'diff-n', l.b !== undefined && l.kind !== 'del' ? String(l.b) : ''), el('span', 'diff-sign', l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''), el('span', 'diff-text', l.text));
  return row;
}

/**
 * One file of the diff: its header, and its lines in blocks of DIFF_BLOCK
 * that are drawn only near the view (`root` is the scrolling sheet), so a
 * patch of tens of thousands of lines keeps a few hundred rows in the page.
 */
function diffFile(f: DiffFile, open: boolean, root: HTMLElement): HTMLElement {
  const box = el('section', `diff-file${open ? ' open' : ''}`);
  const head = el('button', 'diff-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  const fold = el('i', 'log-fold');
  fold.setAttribute('aria-hidden', 'true');
  const name = el('span', 'diff-path');
  if (f.from) name.append(el('span', 'diff-from', `${f.from} → `));
  name.append(document.createTextNode(f.path || f.from || ''));
  const counts = el('span', 'diff-counts');
  if (f.binary) counts.append(el('span', 'diff-bin', 'binary'));
  else counts.append(el('span', 'diff-add', `+${f.added}`), el('span', 'diff-del', `−${f.removed}`));
  head.append(fold, name, counts);
  box.append(head);
  const body = el('div', 'diff-body');
  const filled = new Set<HTMLElement>();
  const fill = (b: HTMLElement): void => {
    if (filled.has(b)) return;
    const from = Number(b.dataset.from);
    const to = Number(b.dataset.to);
    b.style.height = '';
    b.replaceChildren();
    for (let i = from; i < to; i++) b.append(diffRow(f.lines[i]));
    filled.add(b);
  };
  // A block not drawn keeps its lines as text, hidden until found: find in the page reaches every row, and the
  // block is drawn as the search lands on it.
  const findable = (b: HTMLElement): HTMLElement => {
    const t = el('div', 'diff-find', blockText(f.lines, Number(b.dataset.from), Number(b.dataset.to)));
    t.setAttribute('hidden', 'until-found');
    t.addEventListener('beforematch', () => requestAnimationFrame(() => fill(b)));
    return t;
  };
  const empty = (b: HTMLElement): void => {
    if (!filled.has(b)) return;
    // A folded file measures nothing: it keeps the height it last had.
    const h = b.offsetHeight;
    if (h) b.style.height = `${h}px`;
    b.replaceChildren(findable(b));
    filled.delete(b);
  };
  let io: IntersectionObserver | null = null;
  const fillBody = (): void => {
    if (io) return;
    io = new IntersectionObserver(
      (seen) => {
        for (const s of seen) {
          if (s.isIntersecting) fill(s.target as HTMLElement);
          else empty(s.target as HTMLElement);
        }
      },
      { root, rootMargin: '1500px 0px' },
    );
    for (const [from, to] of blockRanges(f.lines.length, DIFF_BLOCK)) {
      const b = el('div', 'diff-block');
      b.dataset.from = String(from);
      b.dataset.to = String(to);
      b.style.height = `${(to - from) * DIFF_ROW_PX}px`;
      b.append(findable(b));
      body.append(b);
      io.observe(b);
    }
  };
  if (open) fillBody();
  head.addEventListener('click', () => {
    const now = !box.classList.contains('open');
    box.classList.toggle('open', now);
    head.setAttribute('aria-expanded', String(now));
    if (now) fillBody();
  });
  box.append(body);
  return box;
}

// ---------------------------------------------------------------- the page

/**
 * A run's own page (#/runs/:id) on the page shell (screens redesign stage 5, Task 18): the trail back through its
 * job, the job's title, the head's figures (where it stands, how long, its credits against the bid), the run's stage
 * rail, and Stop the run in the head, a look that asks first, its yes decide (tools/fixtures/run-act-calls.json).
 * Then its log, its work, its change split by file, its inspection and its shipping notes.
 *
 * Its long reading opens in terminal mode over the city (os/terminal.ts): the transcript, live (new lines append in
 * place, and Hold keeps the pane still), and each file of the change. The city holds still behind it; Escape and
 * Close hand focus back to the key that opened it. Its subject is the job's floor while it stands, else its repo.
 *
 * The log is the agent's output: it is set as text, line by line, never as markup, and ANSI is never interpreted
 * (cleanLog takes it out, redactLog the paths and keys); the diff is the repo's own code, set as text.
 */
export function createRunPage(parent: HTMLElement, opts: RunPageOptions): RunPage {
  const page: OsPage = mountPage(parent, 'runpage', { title: '', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  page.sheet.root.classList.add('fp', 'jp', 'rn');
  const { head, list: body } = page;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;
  const reads = el('div', 'fp-head-reads');
  const keys = el('div', 'fp-keys jp-keys rn-keys');
  const line = el('div', 'fp-head-line');
  line.append(reads, keys);
  const life = el('div', 'jp-life-host');
  const note = el('div', 'jp-head-note');
  const slim = slimBar();
  head.append(line, life, note, slim.root);

  const trouble = el('p', 'fp-trouble');
  trouble.hidden = true;
  const parts = { log: el('div', 'fp-slot'), work: el('div', 'fp-slot'), change: el('div', 'fp-slot'), verdict: el('div', 'fp-slot'), ship: el('div', 'fp-slot') };
  body.append(trouble, ...Object.values(parts));
  const open = new Set<string>();

  // The terminal: the log and the change's files are read in it, over a city held still.
  const term = createTerminal(parent, () => closeTerm(), opts.city);
  term.el.classList.add('rn-term');
  const termBody = term.el.querySelector<HTMLElement>('.os-terminal-body')!;
  // The mark of the key that opened the terminal, so focus finds it again if a redraw replaced it while open.
  let opener: string | null = null;
  const closeTerm = (refocus = true): void => {
    term.close();
    delete term.el.dataset.reading;
    const mark = opener;
    opener = null;
    // The terminal hands focus back to its opener when it is still in the page; when the run ended while he read and
    // the keys were redrawn, the same key in the new draw takes it, so Escape never drops him on the body.
    if (!refocus || !mark || !page.shown || page.sheet.root.contains(document.activeElement)) return;
    page.sheet.root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
  };

  // The transcript, built once and fed; it lives in the terminal.
  const logBar = el('div', 'rn-log-bar');
  const logState = el('span', 'log-state');
  logState.setAttribute('aria-live', 'polite');
  const holdBtn = osKey(RUN_WORDS.hold, 'look', () => setHold(!held), { className: 'log-hold' });
  holdBtn.title = 'Hold the transcript still while new lines arrive';
  const legend = el('p', 'log-key');
  for (const [cls, text] of LOG_LEGEND) {
    const s = el('span', `log-key-item ${cls}`);
    s.append(el('i', 'log-key-swatch'), document.createTextNode(text));
    legend.append(s);
  }
  logBar.append(logState, holdBtn, legend);
  let transcript = new Transcript();
  const view = new LogView(transcript);
  const logNote = el('p', 'log-note');
  logNote.hidden = true;

  let id: string | null = null;
  let run: RunDetail | null = null;
  let job: JobDetail | null = null;
  let names = namesOf([]);
  let unlisten: (() => void) | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let asking = false;
  let busy = false;
  let error = '';
  let held = false;
  let unseen = 0;
  let diffFor = '';
  let files: DiffFile[] = [];
  let diffRead = false;
  let lastPage: string | null = null;

  const live = (): boolean => !!run && run.outcome === null && LIVE.has(run.stage);

  function setHold(on: boolean): void {
    held = on;
    view.following = !on;
    holdBtn.setAttribute('aria-pressed', String(on));
    if (!on) {
      unseen = 0;
      view.toEnd();
    }
    renderLogState();
  }
  view.onUserScroll = () => setHold(true);

  function logStateText(): string {
    if (!run) return '';
    if (!live()) return run.outcome === null ? RUN_WORDS.notWorking : RUN_WORDS.ended;
    if (held) return unseen ? `Held; ${plural(unseen, 'new line')} below` : 'Held';
    return RUN_WORDS.following;
  }

  function renderLogState(): void {
    holdBtn.hidden = !live();
    const text = logStateText();
    if (logState.textContent !== text) logState.textContent = text;
    term.el.classList.toggle('is-live', live());
  }

  function openLog(): void {
    if (!run) return;
    opener = 'run-read-log';
    term.el.dataset.reading = 'log';
    const j = run.job;
    term.open(`${shortName(run.repo)}${j?.issue != null ? ` #${j.issue}` : ''}, the log`, [logBar, view.pane, logNote]);
    // The terminal's body is the log's frame; the pane scrolls itself, from its tail while it follows.
    if (view.following) requestAnimationFrame(() => view.toEnd());
    view.pane.focus({ preventScroll: true });
  }

  function openFile(f: DiffFile, i: number): void {
    opener = `read:${i}`;
    term.el.dataset.reading = 'diff';
    term.open(`${f.path || f.from || 'a file'}, the change`, [diffFile(f, true, termBody)]);
  }

  /** Reads every log line after the ones already shown, a page at a time. */
  const readLog = coalesce(async () => {
    const want = id;
    if (!want) return;
    for (let p = 0; p < MAX_PAGES; p++) {
      const lines = await api.runLog(want, transcript.lines);
      if (want !== id) return;
      if (!lines.length) break;
      // A log too big to page from its start answers with its newest lines whatever `since` says.
      const first = `${lines[0].at}|${lines[0].text}`;
      if (p > 0 && first === lastPage) {
        logNote.textContent = RUN_WORDS.tooLong;
        logNote.hidden = false;
        break;
      }
      lastPage = first;
      const ch = transcript.push(lines);
      view.apply(ch.added, ch.grown);
      if (held) unseen += lines.length;
      if (lines.length < 2000) break;
    }
    renderLogState();
    render();
  });

  const readRun = coalesce(async () => {
    const want = id;
    if (!want) return;
    try {
      const r = await api.run(want);
      if (want !== id) return;
      run = r;
      trouble.hidden = true;
      const [jd, fs] = await Promise.all([api.job(r.jobId).catch(() => null), api.firms().catch(() => [])]);
      if (want !== id) return;
      job = jd;
      if (fs.length) names = namesOf(fs);
    } catch (err) {
      if (want !== id) return;
      trouble.textContent = err instanceof ApiError && err.status === 404 ? 'There is no such run.' : `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
    void readDiff();
  });

  async function readDiff(): Promise<void> {
    if (!run) return;
    const k = `${run.id}|${run.headSha ?? ''}|${run.stage}`;
    if (k === diffFor) return;
    diffFor = k;
    let text: string | null = null;
    try {
      // The diff is written when the work is committed (the head sha); before that there is nothing to ask for.
      if (run.headSha) text = await api.runDiff(run.id);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) {
        diffFor = '';
        return;
      }
    }
    if (!run) return;
    files = text ? parseDiff(text) : [];
    diffRead = true;
    render();
  }

  function onEvent(e: EngineEvent): void {
    if (!id) return;
    if (e.type === 'engine.reconnected') {
      readRun();
      readLog();
      return;
    }
    const d = (e.data ?? {}) as Record<string, any>;
    const runId = d.runId ?? d.run?.id ?? d.inspection?.runId ?? null;
    if (runId !== id && !(run && (d.job?.id ?? d.jobId) === run.jobId)) return;
    switch (e.type) {
      case 'run.log':
        readLog();
        return;
      case 'run.progress':
        if (run && d.progress) {
          run.progress = d.progress;
          render();
        }
        return;
      case 'run.stage':
        if (run && typeof d.stage === 'string') {
          run.stage = d.stage as RunStage;
          render();
        }
        readRun();
        readLog();
        return;
      default:
        readRun();
        readLog();
    }
  }

  function bidOf(): Bid | null {
    if (!run || !job) return null;
    const found = job.bids.find((b) => b.id === run!.bidId) ?? (job.award?.chosen?.id === run.bidId ? job.award.chosen : null);
    if (found) return found;
    for (const row of job.ledger) {
      const b = (row.data as { bid?: Bid; chosen?: Bid } | null)?.bid ?? (row.data as { chosen?: Bid } | null)?.chosen;
      if (b && b.id === run.bidId) return b;
    }
    return null;
  }

  async function kill(): Promise<void> {
    if (!run || busy) return;
    busy = true;
    error = '';
    render();
    try {
      await api.killRun(run.id);
    } catch (err) {
      error = refusal('Kill', err);
    } finally {
      busy = false;
      asking = false;
      render();
      readRun();
    }
  }

  // ---------------------------------------------------------------- the head: its keys, lightest to heaviest

  function headKeys(): Node[] {
    if (!run) return [];
    if (asking && live()) {
      return [
        el('span', 'jp-ask', RUN_WORDS.stopAsk),
        key(RUN_WORDS.letItWork, 'look', 'run-no', () => {
          asking = false;
          render();
          keys.querySelector<HTMLElement>('.run-kill')?.focus({ preventScroll: true });
        }),
        key(RUN_WORDS.stop, 'decide', 'run-kill-yes', () => void kill(), { disabled: busy }),
      ];
    }
    const out: Node[] = [key(RUN_WORDS.readLog, 'look', 'run-read-log', openLog), lookLink('run-job-link', RUN_WORDS.theJob, 'job', run.jobId)];
    if (live()) {
      out.push(
        key(RUN_WORDS.stop, 'look', 'run-kill', () => {
          asking = true;
          render();
          keys.querySelector<HTMLElement>('.run-no')?.focus({ preventScroll: true });
        }),
      );
    }
    return out;
  }

  /** The run's stage rail, the job page's life rail at the scale of one run. */
  function railOf(r: RunRail): HTMLElement {
    const box = el('div', 'jp-life rn-life');
    if (r.tone) box.dataset.tone = r.tone;
    const ol = el('ol', 'jp-life-rail');
    ol.setAttribute('aria-label', r.aria);
    for (const s of r.stages) {
      const li = el('li', 'jp-life-seg');
      li.dataset.stage = s.key;
      li.dataset.state = s.state;
      if (s.state === 'now' && r.moving) li.dataset.moving = 'true';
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
    return box;
  }

  // ---------------------------------------------------------------- the sections

  /** The log: how many lines, where it stands, and its newest lines; the whole of it reads in the terminal. */
  function logSection(): HTMLElement {
    const tail = el('ol', 'rn-tail');
    for (const e of transcript.entries.slice(-TAIL)) {
      const li = el('li', `rn-tail-line k-${e.kind}`);
      li.append(el('span', 'rn-tail-at os-figs', hms(e.at)), el('span', 'rn-tail-text', e.kind === 'refused' ? `Refused ${e.what || e.text}` : e.kind === 'egress' ? `${e.allowed === false ? 'Network refused' : e.allowed === true ? 'Network allowed' : 'Network'} ${e.what || e.text}` : e.text));
      tail.append(li);
    }
    const state = el('span', 'rn-log-state', logStateText());
    return pageSection(
      {
        sec: 'log',
        cls: 'rn-log',
        name: RUN_WORDS.log,
        count: plural(transcript.entries.length, 'line'),
        key: [RUN_WORDS.logKey],
        lead: [state, transcript.entries.length ? tail : empty(live() ? 'No lines yet.' : 'This run wrote no log.')],
      },
      open,
    );
  }

  function workSection(r: RunDetail, bid: Bid | null): HTMLElement {
    const spent = Math.round(r.progress.credits * 100) / 100;
    const lead: Node[] = [];
    const counts = readoutRow(runCounts(r.progress));
    if (counts) lead.push(counts);
    if (bid && bid.price > 0) {
      const bar = el('div', 'rn-meter');
      bar.setAttribute('role', 'meter');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', String(bid.price));
      bar.setAttribute('aria-valuenow', String(spent));
      bar.setAttribute('aria-label', 'Credits spent against the bid');
      const fill = el('i', `rn-meter-fill${spent > bid.price ? ' over' : ''}`);
      fill.style.transform = `scaleX(${Math.min(1, Math.max(0, spent / bid.price))})`;
      bar.append(fill);
      const ends = el('p', 'rn-meter-ends os-figs');
      ends.append(el('span', '', `${money(spent)} cr`), el('span', '', `${names.firm(r.firmId)}'s bid, ${money(bid.price)} cr`));
      lead.push(bar, ends);
    }
    // What the credits mean, in the page under the figures rather than in a tooltip (Phase 5 Task 17).
    lead.push(para('run-credits-note', creditsNote(spent, bid ? bid.price : null)));
    return pageSection({ sec: 'work', cls: 'rn-work', name: RUN_WORDS.work, count: `${cleanText(r.model, 60)}`, key: [RUN_WORDS.workKey], lead }, open);
  }

  function changeSection(): HTMLElement {
    const added = files.reduce((n, f) => n + f.added, 0);
    const removed = files.reduce((n, f) => n + f.removed, 0);
    const rows: PageRow[] = files.map((f, i) => {
      const read = key(RUN_WORDS.readFile, 'look', 'rn-read-file', () => openFile(f, i));
      read.dataset.focus = `read:${i}`;
      read.setAttribute('aria-label', `Read ${f.path || f.from}`);
      return {
        cls: 'rn-file',
        data: { path: f.path || f.from || '' },
        meta: f.from ? [el('span', 'fp-meta-k', `moved from ${f.from}`)] : [],
        title: f.path || f.from || '',
        reads: f.binary ? [{ v: 'binary' }] : [{ v: `+${f.added}`, tone: 'ok' as const }, { v: `−${f.removed}`, tone: f.removed ? ('warn' as const) : undefined }, { v: String(f.lines.length), k: f.lines.length === 1 ? 'line' : 'lines' }],
        inst: read,
        why: [],
      };
    });
    return pageSection(
      {
        sec: 'change',
        cls: 'rn-change',
        name: RUN_WORDS.change,
        count: files.length ? `${plural(files.length, 'file')}, +${added} −${removed}` : '',
        key: [RUN_WORDS.changeKey],
        rows,
        after: files.length ? [] : [empty(live() ? RUN_WORDS.noChangeLive : RUN_WORDS.noChange)],
      },
      open,
    );
  }

  function verdictSection(r: RunDetail): HTMLElement {
    const i = r.inspection;
    const lead: Node[] = [];
    if (!i) lead.push(empty(live() ? RUN_WORDS.notInspectedLive : RUN_WORDS.notInspected));
    else {
      const v = verdict(i);
      const p = el('p', `run-verdict-line ${v.state}`);
      p.dataset.tone = v.state === 'pass' ? 'ok' : v.state === 'fail' ? 'fail' : 'warn';
      p.append(el('i', 'run-verdict-mark'), el('span', '', v.text));
      lead.push(p);
      // A check that never answered, and flaky tests, in the engine's words.
      for (const c of i.checks) for (const n of checkNotes(c)) {
        const q = el('p', 'rn-check-note', n.text);
        q.dataset.tone = n.tone;
        lead.push(q);
      }
      const links = el('p', 'rn-links');
      links.append(lookLink('run-insp-link', 'Read the inspection', 'inspection', i.id));
      const pr = githubUrl(r.prUrl);
      if (pr && r.prNumber) {
        const a = outLink('job-pr-link', `Pull request #${r.prNumber}`, pr);
        a.replaceChildren(el('span', 'os-key-label', `Pull request #${r.prNumber}`));
        weighKey(a, 'look');
        links.append(a);
      }
      lead.push(links);
    }
    return pageSection({ sec: 'verdict', cls: 'rn-verdict', name: RUN_WORDS.verdict, count: i ? `${i.checks.length} checks` : '', key: [RUN_WORDS.verdictKey], lead }, open);
  }

  function shipSection(r: RunDetail): HTMLElement | null {
    const notes = job ? shipNotes(job.ledger, r.id) : [];
    if (!notes.length) return null;
    const lead = notes.map((n) => {
      const p = el('p', 'rn-ship-note', n.text);
      p.dataset.kind = n.kind;
      p.dataset.tone = n.tone;
      return p;
    });
    return pageSection({ sec: 'ship', cls: 'rn-ship', name: RUN_WORDS.shipping, count: plural(notes.length, 'note'), key: [RUN_WORDS.shippingKey], lead }, open);
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!page.shown || !run) return;
    const r = run;
    const j = r.job;
    const now = Date.now();
    page.setTrail([
      ['Jobs', placeHref('jobs')],
      [`${shortName(r.repo)}${j?.issue != null ? ` #${j.issue}` : ''}`, placeHref('job', r.jobId)],
      [RUN_WORDS.run, null],
    ]);
    const name = cleanText(j?.title ?? '', 200) || 'A run';
    if (title.textContent !== name) title.textContent = name;
    const by = `${names.agent(r.agentId)} of ${names.firm(r.firmId)}, on ${cleanText(r.model, 60)}`;
    let when: string;
    if (r.endedAt && r.outcome) when = `It started ${ago(Date.parse(r.startedAt))} and ${ENDED[r.outcome] ?? `ended ${cleanText(r.outcome, 40)}`}.`;
    else when = `It started ${ago(Date.parse(r.startedAt))}.`;
    title.title = `${by}. ${when} On the branch ${cleanText(r.branch, 120)}.`;
    page.sheet.root.dataset.stage = r.stage;

    const bid = bidOf();
    const figs = runReadouts(r, bid ? bid.price : null, now);
    drawIn(reads, JSON.stringify(figs), () => [readoutRow(figs)]);
    drawIn(keys, JSON.stringify([r.stage, r.outcome, asking, busy, live()]), () => {
      if (busy) keys.setAttribute('aria-busy', 'true');
      else keys.removeAttribute('aria-busy');
      return headKeys();
    });
    const rail = runRail(r, job?.ledger ?? []);
    drawIn(life, JSON.stringify([rail, Math.floor(now / 60_000)]), () => [railOf(rail)]);
    const parked = parkedNote(r, now);
    const heldNote = runHeld(j);
    drawIn(note, JSON.stringify([parked, heldNote, error]), () => {
      const out: HTMLElement[] = [];
      if (parked) out.push(el('p', 'rn-parked', parked));
      if (heldNote) out.push(el('p', 'jp-held rn-held', heldNote));
      if (error) {
        const p = el('p', 'job-error', error);
        p.setAttribute('role', 'alert');
        out.push(p);
      }
      return out;
    });
    slim.title.textContent = name;
    slim.figs.textContent = figs.map((f) => `${f.v}${f.k ? ` ${f.k}` : ''}`).join('   ');

    const tailKey = transcript.entries.slice(-TAIL).map((e) => [e.index, e.kind, e.text, e.out.length]);
    drawIn(parts.log, JSON.stringify([transcript.entries.length, tailKey, logStateText()]), () => [logSection()]);
    drawIn(parts.work, JSON.stringify([r.progress, bid?.price ?? null, names.firm(r.firmId), r.model]), () => [workSection(r, bid)]);
    drawIn(parts.change, JSON.stringify([diffFor, diffRead, files.length, live()]), () => [diffRead || files.length ? changeSection() : null]);
    drawIn(parts.verdict, JSON.stringify([r.inspection?.id ?? null, r.inspection?.checks.map((c) => [c.status, c.inconclusive, c.flakyTests]), r.inspection?.inconclusive, r.prUrl, live()]), () => [verdictSection(r)]);
    drawIn(parts.ship, JSON.stringify([job?.ledger.length ?? 0, r.id]), () => [shipSection(r)]);
    renderLogState();

    // The subject: the job's floor while it stands, else its repo's district, named by the repo.
    if (j) page.setSubject(pageSubject(j, (at) => !!opts.city?.frameOf(at)), { name: shortName(r.repo), figure: figs[0]?.v ?? '' });
    page.setStream([shortName(r.repo), ...figs.map((f) => f.v)].map((w) => cleanText(w, 40)).filter(Boolean));
  }

  function clear(): void {
    run = null;
    job = null;
    error = '';
    asking = false;
    diffFor = '';
    files = [];
    diffRead = false;
    lastPage = null;
    transcript = new Transcript();
    view.reset(transcript);
    logNote.hidden = true;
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
        if (term.isOpen()) closeTerm(false);
        open.clear();
        clear();
        page.setSubject(null);
        setHold(false);
      }
      if (!page.shown) {
        page.show();
        unlisten = opts.listen(onEvent);
        // Events can be thinned under load: while the run is live, the page also reads on its own every few seconds.
        poll = setInterval(() => {
          if (live()) readLog();
          render();
        }, 3000);
      }
      if (changed) body.scrollTop = 0;
      readRun();
      readLog();
    },
    hide() {
      if (term.isOpen()) closeTerm(false);
      page.hide();
      unlisten?.();
      unlisten = null;
      if (poll) clearInterval(poll);
      poll = null;
    },
  };
}
