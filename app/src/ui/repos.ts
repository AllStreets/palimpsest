import type { District, Job, Repo, RootStyle } from '../../../shared/types';
import { pushModeRefusal } from '../../../shared/market-rules';
import { api, ApiError, type AvailableRepo, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { cleanText } from './board';
import { ago, el, latestWins, type LatestWins, markBusy } from './controls';
import { ROOT_NAMES } from './inspector';
import { osField, osKey, osRadios, osSwitch, type Switch, type Weight, weighKey } from './os/control';
import type { OsCity, PinTarget } from './os/pins';
import { figure, readoutRow, tickStrip, type Readout } from './os/readout';
import { mountScreen } from './os/screen';
import { subjectKey } from './os/subject';
import { coalesce } from './pages';
import {
  forgetPushWhy,
  marketNote,
  PUSH_NOTE,
  repoPinFigure,
  repoReadouts,
  reposFigures,
  ROOT_LABEL,
  ROOT_NOTE,
  rootChoiceName,
  STEPS,
  streamWords,
} from './repos-words';
import './repos.css';

const ROOTS: RootStyle[] = ['beauxarts', 'roman', 'gothic', 'pagoda', 'chicago'];

/** Each root as a small elevation drawing, filled in the current colour. */
const ROOT_ICONS: Record<RootStyle, string> = {
  beauxarts:
    '<path d="M11.4 3.5h1.2V6h-1.2z"/><path d="M7 11a5 5 0 0 1 10 0z"/><path d="M6 11.6h12v1.2H6z"/><path d="M7 13.4h1.3v5H7zM10 13.4h1.3v5H10zM12.7 13.4H14v5h-1.3zM15.7 13.4H17v5h-1.3z"/><path d="M4.5 19h15v2h-15z"/>',
  roman:
    '<path d="M12 4.2 21 9.4H3z"/><path d="M3.5 10.2h17v1.3h-17z"/><path d="M5 12.3h1.5v6.4H5zM8.4 12.3h1.5v6.4H8.4zM11.25 12.3h1.5v6.4h-1.5zM14.1 12.3h1.5v6.4h-1.5zM17.5 12.3H19v6.4h-1.5z"/><path d="M3 19.3h18V21H3z"/>',
  gothic:
    '<path d="M12 1.8 14.4 9h-4.8z"/><path d="M9.8 9.6h4.4V21H9.8z"/><path d="M6.8 7.2 8 11H5.6zM17.2 7.2 18.4 11H16z"/><path d="M5.8 11.4h2.2V21H5.8zM16 11.4h2.2V21H16z"/><path d="M8 15.5h1.8V21H8zM14.2 15.5H16V21h-1.8z"/>',
  pagoda:
    '<path d="M11.5 2h1v2.6h-1z"/><path d="M7.5 7.2C9.5 6.6 10.6 5.4 12 4.6c1.4.8 2.5 2 4.5 2.6z"/><path d="M9.6 7.6h4.8v2.2H9.6z"/><path d="M5.8 12C8.4 11.3 10 10.6 12 9.8c2 .8 3.6 1.5 6.2 2.2z"/><path d="M8.6 12.4h6.8v2.4H8.6z"/><path d="M3.8 17.2c3-.8 5.6-1.6 8.2-2.4 2.6.8 5.2 1.6 8.2 2.4z"/><path d="M7.4 17.6h9.2V21H7.4z"/>',
  chicago:
    '<path d="M6.2 3h11.6v1.6H6.2z"/><path d="M7 5h10v16H7zm1.6 1.6v1.6h1.8V6.6zm2.5 0v1.6h1.8V6.6zm2.5 0v1.6h1.8V6.6zM8.6 9.6v1.6h1.8V9.6zm2.5 0v1.6h1.8V9.6zm2.5 0v1.6h1.8V9.6zm-5 3v1.6h1.8v-1.6zm2.5 0v1.6h1.8v-1.6zm2.5 0v1.6h1.8v-1.6zm-5 3v1.6h1.8v-1.6zm2.5 0v1.6h1.8v-1.6zm2.5 0v1.6h1.8v-1.6z"/>',
  // The school's root is drawn as gothic until Task 38; it is never offered in the picker.
  collegiate:
    '<path d="M12 1.8 14.4 9h-4.8z"/><path d="M9.8 9.6h4.4V21H9.8z"/><path d="M6.8 7.2 8 11H5.6zM17.2 7.2 18.4 11H16z"/><path d="M5.8 11.4h2.2V21H5.8zM16 11.4h2.2V21H16z"/><path d="M8 15.5h1.8V21H8zM14.2 15.5H16V21h-1.8z"/>',
};

const icon = (root: RootStyle): string =>
  `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor">${ROOT_ICONS[root]}</svg>`;

/** A small keyhole beside the word private: a shape, not a badge. */
const KEYHOLE =
  '<svg viewBox="0 0 8 11" width="7" height="10" aria-hidden="true" fill="currentColor"><circle cx="4" cy="3.4" r="2.6"/><path d="M2.6 5h2.8l.9 5.4H1.7z"/></svg>';

/** gh's not-found text quotes GraphQL; say what it means instead. Every other engine message is already plain. */
function plainError(message: string): string {
  if (/^Repository not found/i.test(message)) return 'GitHub could not find this repo, or your gh login cannot read it.';
  return message;
}

/** At most this many districts are pinned, those nearest what the list shows (Review Focus 4). */
const PIN_CAP = 20;
/** The most floors the strip draws one tick each; a taller tower's strip keeps its newest floors. */
const STRIP_MAX = 120;

export interface ReposScreen {
  show(): void;
  hide(): void;
}

export interface ReposOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: with it, every connected district is pinned. */
  city?: OsCity;
}

interface Row {
  fullName: string;
  el: HTMLElement;
  connect: Switch;
  /** One request at a time per control, the user's last choice winning: connect, push mode, market, root. */
  connectSync: LatestWins<boolean>;
  pushSync: LatestWins<boolean> | null;
  marketSync: LatestWins<boolean> | null;
  rootSync: LatestWins<RootStyle> | null;
  des: HTMLElement;
  /** The name: a link to the district page while the repo is in the city. */
  name: HTMLAnchorElement;
  /** The tower's floors as ticks (or the analysis's steps while it reads the repo). */
  strip: HTMLElement;
  /** The readouts, then the row's keys (Retry, Disconnect). */
  line: HTMLElement;
  status: HTMLElement;
  keys: HTMLElement;
  /** A refusal or the analysis's error, in words. */
  error: HTMLElement;
  /** A halt (with Resume) or a harness job waiting on him. */
  alerts: HTMLElement;
  /** Why push mode is held off or was refused. */
  why: HTMLElement;
  /** The switches' column: Connect always, Market and Push while connected. */
  switches: HTMLElement;
  /** The connected repo's own controls, made once and taken off while it is not connected. */
  controls: { market: HTMLElement; push: HTMLElement; held: HTMLElement; root: HTMLElement } | null;
  push: Switch | null;
  market: Switch | null;
  roots: ReturnType<typeof osRadios<RootStyle>> | null;
  /** Text the search matches against. */
  haystack: string;
}

/** What each drawn part last showed, so a part is drawn again only when what it says changes. */
const drawn = new WeakMap<HTMLElement, string>();

/**
 * Sets `host`'s children from `build` when `key` changed since it was last drawn. A key that held focus inside it
 * (marked data-focus) gets it back in the new drawing, so an event for another repo never pulls focus off Retry.
 */
function draw(host: HTMLElement, key: string, build: () => Array<Node | null>): void {
  if (drawn.get(host) === key) return;
  drawn.set(host, key);
  const a = document.activeElement as HTMLElement | null;
  const mark = a && host.contains(a) ? a.closest<HTMLElement>('[data-focus]')?.dataset.focus : undefined;
  host.replaceChildren(...build().filter((n): n is Node => n !== null));
  if (mark) host.querySelector<HTMLElement>(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
}

/** A key with a focus mark, so a redraw gives focus back to it. */
function key(label: string, weight: Weight, focus: string, onClick: () => void, className: string, aria?: string): HTMLButtonElement {
  const b = osKey(label, weight, onClick, { className });
  b.dataset.focus = focus;
  if (aria) b.setAttribute('aria-label', aria);
  return b;
}

/** What a repo lacks for push mode, in a few words: needs a build, needs a test, needs both (read while unknown). */
function heldWords(r: Repo): string {
  const c = r.checks;
  if (!c) return r.status === 'analyzing' ? 'reading' : 'needs test, build';
  if (!c.test && !c.build) return 'needs test, build';
  return c.build ? 'needs a test' : 'needs a build';
}

const shortName = (fullName: string): string => fullName.split('/')[1] ?? fullName;
const idOf = (fullName: string): string => fullName.replace(/[^A-Za-z0-9_-]/g, '-');

/**
 * Every repo gh can see, on the screens' shell. The signature is the district
 * roster: each connected repo a row in slot order, its tower's floors as a
 * strip of ticks with the newest lit, its figures, and its settings in one
 * column of switches (Connect, Market, Push) that lines up down the whole
 * city; its root as five glyphs. Every connected district is pinned in the
 * city. The repos not connected stand below, quieter: a name, a language and
 * a Connect switch, the description only on hover or focus.
 */
export function createRepos(parent: HTMLElement, opts: ReposOptions): ReposScreen {
  const screen = mountScreen(parent, 'repos', { title: 'Repos', onDismiss: opts.onDismiss, city: opts.city, quietPins: false, cap: PIN_CAP });
  const { sheet, head, list: body } = screen;

  // ---------------------------------------------------------------- the head: the figures, then Find

  const figs = el('div', 'repos-figs');
  const search = el('input', 'repos-search');
  search.type = 'search';
  search.placeholder = 'Find a repo';
  search.setAttribute('aria-label', 'Find a repo by name or description');
  search.autocomplete = 'off';
  search.spellcheck = false;
  const find = osField(search, 'Find');
  find.classList.add('repos-find');
  const findCount = el('span', 'repos-find-count os-figs');
  findCount.setAttribute('aria-live', 'polite');
  const tools = el('div', 'repos-tools');
  tools.append(find, findCount);
  // The slim bar the head folds to once the list scrolls: the title and the figures in small, for the eye.
  const slim = el('div', 'repos-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimFigs = el('span', 'repos-slim-figs os-figs');
  slim.append(el('span', 'repos-slim-title', 'Repos'), slimFigs);
  const top = el('div', 'repos-top');
  top.append(figs, tools);
  head.append(top, slim);

  const cityHead = sectionHead('In the city', 'city');
  const cityList = el('ol', 'repo-list repo-roster');
  cityList.setAttribute('aria-labelledby', cityHead.el.id);
  const restHead = sectionHead('On GitHub', 'rest');
  const restList = el('ol', 'repo-list repo-rest');
  restList.setAttribute('aria-labelledby', restHead.el.id);
  const notice = el('div', 'repos-notice');
  body.append(cityHead.el, cityList, restHead.el, restList, notice);

  let available: AvailableRepo[] | null = null;
  let availableError: string | null = null;
  const stored = new Map<string, Repo>();
  const floors = new Map<string, number>();
  const steps = new Map<string, string>();
  /** Errors from the screen's own calls (a refused connect, say), shown in the row until the next change. */
  const callErrors = new Map<string, string>();
  /** Why push mode is off where he asked for it on. */
  const pushWhy = new Map<string, string>();
  /** Harness jobs proposed and waiting on him, by repo. */
  const harness = new Map<string, Job>();
  const rows = new Map<string, Row>();
  let unlisten: (() => void) | null = null;

  function sectionHead(title: string, k: string): { el: HTMLElement; count: HTMLElement } {
    const h = el('h2', 'roster-sec');
    h.id = `repos-sec-${k}`;
    const count = el('span', 'roster-sec-count os-figs');
    h.append(el('span', 'roster-sec-name', title), count);
    return { el: h, count };
  }

  // ---------------------------------------------------------------- data

  async function load(): Promise<void> {
    notice.replaceChildren(el('p', 'repos-waiting', 'Asking GitHub for your repos'));
    await Promise.all([loadStored(), loadProposals()]);
    render();
    try {
      available = await api.available();
      availableError = null;
    } catch (err) {
      availableError = err instanceof Error ? err.message : String(err);
    }
    render();
  }

  /** The engine's own record of the repos and their floor counts, read afresh. */
  async function loadStored(): Promise<void> {
    const [repos, districts] = await Promise.all([api.repos().catch(() => [] as Repo[]), api.city().catch(() => [] as District[])]);
    stored.clear();
    for (const r of repos) stored.set(r.fullName, r);
    readFloors(districts);
  }

  /** The harness jobs proposed and waiting on him (ruling 23), one per repo at most. */
  async function loadProposals(): Promise<void> {
    const jobs = await api.jobs({ status: 'proposed' }).catch(() => null);
    if (!jobs) return;
    harness.clear();
    for (const j of jobs) if (j.source === 'harness' && !harness.has(j.repo)) harness.set(j.repo, j);
  }
  const reloadProposals = coalesce(async () => {
    await loadProposals();
    render();
  });

  function readFloors(districts: District[]): void {
    floors.clear();
    for (const d of districts) floors.set(d.repo, d.tower.floors.length);
  }

  function onEvent(e: EngineEvent): void {
    forgetPushWhy(pushWhy, e);
    if (e.type === 'engine.reconnected') {
      // The stream was down, so events may have been missed: take the engine's record as it is now.
      void Promise.all([loadStored(), loadProposals()]).then(render);
      return;
    }
    if (e.type.startsWith('job.')) {
      reloadProposals();
      return;
    }
    // An audit's end dates its repo (auditedAt), which no repo event carries.
    if (e.type === 'repo.halted' || e.type === 'repo.resumed' || e.type === 'audit.ended') {
      void loadStored().then(render);
      return;
    }
    const data = e.data as { repo?: Repo; step?: string; error?: string } | null;
    const repo = data?.repo;
    if (!repo?.fullName || !e.type.startsWith('repo.')) return;
    callErrors.delete(repo.fullName);
    const known = stored.get(repo.fullName);
    if (e.type === 'repo.analyzing') {
      // The step event carries the repo as analysis found it; keep what this screen already knows of its toggles.
      stored.set(repo.fullName, { ...(known ?? repo), status: 'analyzing', error: null });
      steps.set(repo.fullName, data?.step ?? '');
    } else if (e.type === 'repo.error') {
      stored.set(repo.fullName, { ...repo, status: 'error', error: data?.error ?? repo.error });
    } else if (e.type === 'repo.analyzed') {
      // Ready and its floor count arrive together: the row never says a bare "ready" first.
      // A disconnect or patch may land while the city is fetched: the toggles come from the latest
      // state this screen holds, only the analysis result (status, checks) from the event.
      void api.city().then(readFloors, () => {}).finally(() => {
        const latest = stored.get(repo.fullName) ?? repo;
        stored.set(repo.fullName, { ...latest, status: repo.status, error: repo.error, analyzedAt: repo.analyzedAt, checks: repo.checks });
        render();
      });
      return;
    } else {
      stored.set(repo.fullName, repo);
    }
    render();
  }

  // ---------------------------------------------------------------- actions

  async function setConnected(fullName: string, on: boolean): Promise<void> {
    callErrors.delete(fullName);
    try {
      if (on) {
        steps.set(fullName, '');
        stored.set(fullName, await api.connect(fullName));
      } else {
        await api.disconnect(fullName);
        const r = stored.get(fullName);
        if (r) stored.set(fullName, { ...r, connected: false });
      }
    } catch (err) {
      callErrors.set(fullName, err instanceof Error ? err.message : String(err));
    }
    render();
    // Disconnect removes the key that was pressed: focus lands on the row's switch, not the page.
    if (!sheet.root.contains(document.activeElement)) rows.get(fullName)?.connect.el.focus({ preventScroll: true });
  }

  async function retry(fullName: string): Promise<void> {
    const r = stored.get(fullName);
    if (r) stored.set(fullName, { ...r, status: 'analyzing', error: null });
    steps.set(fullName, '');
    callErrors.delete(fullName);
    render();
    try {
      await api.analyze(fullName);
    } catch (err) {
      callErrors.set(fullName, err instanceof Error ? err.message : String(err));
      render();
    }
  }

  /**
   * Push mode (ruling 23): refused here, before any request, when the repo
   * has no test or no build command; and if the engine still refuses it
   * (409), its reason. Either way the reason shows quietly under the row
   * and the switch goes back to what is stored.
   */
  async function patchPush(fullName: string, on: boolean): Promise<void> {
    const refusal = on ? pushModeRefusal(stored.get(fullName)?.checks ?? null) : null;
    if (refusal) {
      pushWhy.set(fullName, refusal);
      render();
      return;
    }
    try {
      stored.set(fullName, await api.patchRepo(fullName, { pushMode: on }));
      pushWhy.delete(fullName);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) pushWhy.set(fullName, err.message);
      else callErrors.set(fullName, err instanceof Error ? err.message : String(err));
    }
    render();
  }

  async function resume(fullName: string): Promise<void> {
    callErrors.delete(fullName);
    try {
      stored.set(fullName, await api.resumeRepo(fullName));
    } catch (err) {
      callErrors.set(fullName, err instanceof Error ? err.message : String(err));
    }
    render();
    // Resume removes the key that was pressed: focus goes to the row's market switch.
    if (!sheet.root.contains(document.activeElement)) rows.get(fullName)?.market?.el.focus({ preventScroll: true });
  }

  async function patch(fullName: string, p: Partial<Pick<Repo, 'pushMode' | 'root' | 'market'>>): Promise<void> {
    try {
      stored.set(fullName, await api.patchRepo(fullName, p));
    } catch (err) {
      callErrors.set(fullName, err instanceof Error ? err.message : String(err));
    }
    render();
  }

  // ---------------------------------------------------------------- rows

  /** One line of the switches' column: its word, then its switch, so every switch stands on one vertical line. */
  function switchLine(cls: string, word: string, sw: Switch, note?: HTMLElement): HTMLElement {
    const line = el('div', `repo-sw ${cls}`);
    const label = el('span', 'repo-sw-label', word);
    // The word flips its switch, as a label would.
    label.addEventListener('click', () => sw.el.click());
    line.append(label);
    if (note) line.append(note);
    line.append(sw.el);
    return line;
  }

  function rowFor(fullName: string, meta: AvailableRepo | Repo): Row {
    const existing = rows.get(fullName);
    if (existing) return existing;
    const [owner, name] = fullName.split('/');
    const li = el('li', 'repo-row');
    li.dataset.repo = fullName;
    const connect = osSwitch('connect', `Connect ${fullName}`, 'decide', (on) => row.connectSync.set(on));

    const des = el('span', 'repo-des os-figs');
    des.setAttribute('aria-hidden', 'true');
    const main = el('div', 'repo-main');
    const metaLine = el('p', 'repo-meta os-figs');
    metaLine.append(el('span', 'repo-owner', cleanText(owner ?? '', 80)));
    if (meta.language) metaLine.append(el('span', 'repo-lang', cleanText(meta.language, 40)));
    if (meta.private) {
      const p = el('span', 'repo-private');
      p.innerHTML = KEYHOLE;
      p.append(document.createTextNode('private'));
      metaLine.append(p);
    }
    // The description waits behind a hover or focus: over the meta line on a repo not connected, never pushing a row.
    const descText = cleanText(meta.description ?? '', 240);
    const sub = el('div', 'repo-sub');
    sub.append(metaLine);
    if (descText) {
      const desc = el('p', 'repo-desc', descText);
      desc.title = descText;
      sub.append(desc);
    }
    const title = el('h3', 'repo-title');
    const link = el('a', 'repo-name', cleanText(name ?? fullName, 120));
    if (descText) link.title = descText;
    title.append(link);
    const strip = el('div', 'repo-strip');
    const status = el('div', 'repo-status');
    status.setAttribute('aria-live', 'polite');
    const keys = el('span', 'repo-keys');
    const line = el('div', 'repo-line');
    line.append(status, keys);
    const error = el('p', 'repo-error');
    error.setAttribute('role', 'alert');
    const alerts = el('div', 'repo-alerts');
    alerts.setAttribute('aria-live', 'polite');
    const why = el('p', 'repo-push-why');
    why.id = `push-why-${idOf(fullName)}`;
    why.setAttribute('aria-live', 'polite');
    main.append(sub, title, strip, line, error, alerts, why);
    const switches = el('div', 'repo-switches');
    switches.append(switchLine('repo-connect', 'Connect', connect));
    li.append(des, main, switches);

    const row: Row = {
      fullName,
      el: li,
      connect,
      connectSync: latestWins<boolean>(
        (on) => setConnected(fullName, on),
        (busy) => {
          markBusy(connect.el, busy);
          if (!busy) render();
        },
      ),
      pushSync: null,
      marketSync: null,
      rootSync: null,
      des,
      name: link,
      strip,
      line,
      status,
      keys,
      error,
      alerts,
      why,
      switches,
      controls: null,
      push: null,
      market: null,
      roots: null,
      haystack: `${fullName} ${meta.description ?? ''} ${meta.language ?? ''}`.toLowerCase(),
    };
    rows.set(fullName, row);
    return row;
  }

  /** A connected repo's Market and Push switches and its root, made once. */
  function controlsFor(row: Row, repo: Repo): NonNullable<Row['controls']> {
    if (row.controls) return row.controls;
    const market = osSwitch('market', `Market for ${row.fullName}`, 'decide', (on) => row.marketSync?.set(on));
    row.marketSync = latestWins<boolean>(
      (on) => (stored.get(row.fullName)?.market === on ? Promise.resolve() : patch(row.fullName, { market: on })),
      (busy) => {
        markBusy(market.el, busy);
        if (!busy) render();
      },
    );
    const marketNoteEl = el('span', 'repo-market-note os-sr', marketNote(repo.label));
    const marketLine = switchLine('repo-market', 'Market', market, marketNoteEl);

    // Push mode lets the city merge to main with no review: authority, so the grant's weight, red only while on.
    const push = osSwitch('push', `Push mode for ${row.fullName}`, 'grant', (on) => row.pushSync?.set(on));
    row.pushSync = latestWins<boolean>(
      (on) => patchPush(row.fullName, on),
      (busy) => {
        markBusy(push.el, busy);
        if (!busy) render();
      },
    );
    push.el.setAttribute('aria-describedby', row.why.id);
    const pushLine = switchLine('repo-push', 'Push', push, el('span', 'repo-push-note os-sr', PUSH_NOTE));
    pushLine.title = `Push mode ${PUSH_NOTE}`;
    // What a held push switch lacks, in a few words under it (the full sentence is its description).
    const held = el('span', 'repo-sw-held os-figs');
    held.setAttribute('aria-hidden', 'true');

    // The root (audit 2026-11-17): five glyphs, named and described; what a root is waits behind a hover.
    const rootId = `root-${idOf(row.fullName)}`;
    const radios = osRadios<RootStyle>(
      ROOT_LABEL,
      ROOTS.map((r) => ({ value: r, text: ROOT_NAMES[r] })),
      repo.root,
      (r) => row.rootSync?.set(r),
      'repo-roots',
    );
    const label = radios.root.querySelector<HTMLElement>('.os-radios-label')!;
    label.id = `${rootId}-label`;
    const note = el('span', 'repo-root-note', ROOT_NOTE);
    note.id = `${rootId}-note`;
    const group = radios.root.querySelector<HTMLElement>('.os-radios-row')!;
    group.classList.add('root-picker');
    group.removeAttribute('aria-label');
    group.setAttribute('aria-labelledby', label.id);
    group.setAttribute('aria-describedby', note.id);
    for (const b of group.querySelectorAll<HTMLElement>('[role="radio"]')) {
      const r = b.dataset.value as RootStyle;
      b.classList.add('root-choice');
      b.dataset.root = r;
      b.dataset.focus = `root:${r}`;
      b.title = rootChoiceName(ROOT_NAMES[r]);
      b.setAttribute('aria-label', rootChoiceName(ROOT_NAMES[r]));
      const glyph = b.querySelector<HTMLElement>('.os-radio-text')!;
      glyph.classList.add('root-glyph');
      glyph.innerHTML = icon(r);
    }
    row.rootSync = latestWins<RootStyle>(
      (r) => (stored.get(row.fullName)?.root === r ? Promise.resolve() : patch(row.fullName, { root: r })),
      (busy) => {
        markBusy(group, busy);
        if (!busy) render();
      },
    );
    // Disconnect, the switch's twin, stands at the root line's end, back until the row is aimed at.
    const cut = key('Disconnect', 'decide', 'disconnect', () => {
      row.connect.set(false);
      row.connectSync.set(false);
    }, 'repo-disconnect', `Disconnect ${row.fullName}`);
    const rootBox = el('div', 'repo-root');
    rootBox.append(radios.root, note, cut);

    row.controls = { market: marketLine, push: pushLine, held, root: rootBox };
    row.push = push;
    row.market = market;
    row.roots = radios;
    return row.controls;
  }

  /**
   * The strip, the readouts and the row's keys. Each part is drawn again only when what it says changes, so an
   * event for another repo never pulls keyboard focus off this row's Retry.
   */
  function fillStatus(row: Row, repo: Repo | undefined): void {
    const callError = callErrors.get(row.fullName) ?? null;
    const on = !!repo?.connected;
    const state = callError ? 'error' : on ? repo!.status : 'off';
    row.el.dataset.status = state;
    const step = steps.get(row.fullName) ?? '';
    const n = floors.get(row.fullName);
    const at = STEPS.findIndex(([k]) => k === step);

    // The strip: the tower's floors as ticks, the newest lit; while the repo is read, its four steps.
    const stripKey = on ? (state === 'analyzing' ? `steps|${at}` : state === 'ready' && n ? `floors|${n}` : '') : '';
    draw(row.strip, stripKey, () => {
      if (stripKey.startsWith('steps')) {
        const s = tickStrip(at + 1, STEPS.length, 'repo-steps');
        s.setAttribute('aria-label', at >= 0 ? `step ${at + 1} of ${STEPS.length}` : `step 0 of ${STEPS.length}`);
        return [s];
      }
      if (stripKey.startsWith('floors') && n) {
        const shown = Math.min(n, STRIP_MAX);
        const s = tickStrip(shown, shown, 'repo-floors');
        s.setAttribute('aria-label', `${n} ${n === 1 ? 'floor' : 'floors'}, the newest lit`);
        return [s];
      }
      return [];
    });
    row.strip.hidden = stripKey === '';

    // The readouts: the repo's own figures (repos-words). The audit's figure links to the district page.
    const outs: Readout[] = on && repo && !callError ? repoReadouts(repo, n ?? null, step) : callError ? [{ v: 'refused', tone: 'fail' }] : [];
    const tip = state === 'analyzing' ? (at >= 0 ? `${STEPS[at][1]}, step ${at + 1} of ${STEPS.length}` : 'Surveying the site') : '';
    if (tip) row.status.title = tip;
    else row.status.removeAttribute('title');
    draw(row.status, JSON.stringify([outs, row.fullName]), () => {
      const line = readoutRow(outs);
      if (!line) return [];
      for (const cell of line.querySelectorAll<HTMLElement>('.os-readout')) {
        const said = cell.textContent ?? '';
        if (!/^(audited |never audited)/.test(said)) continue;
        const a = el('a', `repo-audited${repo?.auditedAt ? '' : ' never'}`);
        a.href = placeHref('repo', row.fullName);
        a.title = repo?.auditedAt ? 'The README against the code, on the district page' : 'Audit the README from the district page';
        a.dataset.focus = 'audited';
        cell.replaceWith(a);
        a.append(cell);
      }
      return [line];
    });

    // The key: Retry where the analysis failed (Disconnect stands on the root line).
    const retrying = on && state === 'error' && !callError;
    draw(row.keys, JSON.stringify([retrying]), () => [retrying ? key('Retry', 'decide', 'retry', () => void retry(row.fullName), 'repo-retry', `Retry reading ${row.fullName}`) : null]);
    row.line.hidden = !on && !callError;

    // The error in words: the engine's refusal, or why the analysis failed.
    const raw = callError ?? (on && state === 'error' ? (repo?.error ?? 'The analysis failed.') : '');
    const said = raw ? plainError(raw) : '';
    if (row.error.textContent !== said) row.error.textContent = said;
    row.error.title = raw;
    row.error.hidden = !said;
  }

  /** The halt (with Resume) and the harness job waiting on him, each a line of its own. */
  function fillAlerts(row: Row, repo: Repo | undefined): void {
    const on = !!repo?.connected;
    const halted = on ? repo!.halted : null;
    const proposal = on ? harness.get(row.fullName) : undefined;
    const k = JSON.stringify([halted, proposal?.id ?? null, proposal?.title ?? null]);
    draw(row.alerts, k, () => {
      const out: HTMLElement[] = [];
      if (halted) {
        const line = el('div', 'repo-halt');
        const reason = cleanText(halted.reason, 240).replace(/\.?$/, '.');
        const words = el('p', 'repo-halt-reason');
        words.append(el('span', 'repo-halt-when os-figs', ago(Date.parse(halted.at))), document.createTextNode(` ${reason}`));
        words.title = `${reason} No jobs open here until you resume.`;
        line.append(words, key('Resume', 'spend', 'resume', () => void resume(row.fullName), 'repo-resume', `Resume the market on ${row.fullName}`));
        out.push(line);
      }
      if (proposal) {
        const line = el('div', 'repo-harness');
        const a = el('a', 'repo-harness-link');
        a.href = placeHref('job', proposal.id);
        a.append(el('span', 'os-key-label', 'Harness proposed'));
        a.dataset.focus = 'harness';
        weighKey(a, 'look');
        const t = cleanText(proposal.title, 160);
        const title = el('span', 'repo-harness-title', t);
        title.title = t;
        line.append(a, title);
        out.push(line);
      }
      return out;
    });
    row.alerts.hidden = !halted && !proposal;
  }

  /**
   * Push mode needs a test and a build command (ruling 23): without them the switch is held off. What is missing
   * stands in a few words under the switch, the full sentence is the switch's description. A reason the engine
   * gave (a 409) stands under the row, held to a line, in full on hover.
   */
  function fillPush(row: Row, repo: Repo): void {
    const refusal = repo.pushMode ? null : pushModeRefusal(repo.checks);
    row.push?.setDisabled(refusal !== null);
    row.push?.set(refusal ? false : (row.pushSync?.want ?? repo.pushMode));
    const text = refusal ?? pushWhy.get(row.fullName) ?? '';
    if (row.why.textContent !== text) row.why.textContent = text;
    row.why.title = text;
    row.why.classList.toggle('os-sr', refusal !== null);
    const held = refusal ? heldWords(repo) : '';
    const note = row.controls?.held;
    if (note && note.textContent !== held) note.textContent = held;
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    const all = new Map<string, AvailableRepo | Repo>();
    for (const a of available ?? []) all.set(a.fullName, a);
    for (const r of stored.values()) if (r.connected) all.set(r.fullName, { ...all.get(r.fullName), ...r });

    const connected: Repo[] = [...stored.values()].filter((r) => r.connected).sort((a, b) => a.slot - b.slot);
    const rest = (available ?? []).filter((a) => !stored.get(a.fullName)?.connected);
    const q = search.value.trim().toLowerCase();
    const numbers = new Map<string, number>();
    connected.forEach((r, i) => numbers.set(r.fullName, i + 1));

    const place = (list: HTMLElement, names: string[]): number => {
      let shown = 0;
      names.forEach((fullName, i) => {
        const row = rowFor(fullName, all.get(fullName)!);
        const repo = stored.get(fullName);
        const on = !!repo?.connected;
        // While a request is in flight the switch shows what the user asked for, not the stale stored state.
        row.connect.set(row.connectSync.want ?? on);
        row.el.classList.toggle('on', on);
        const n = numbers.get(fullName) ?? null;
        const des = on && n !== null ? String(n).padStart(2, '0') : '';
        if (row.des.textContent !== des) row.des.textContent = des;
        if (on) {
          const c = controlsFor(row, repo);
          if (c.market.parentElement !== row.switches) row.switches.append(c.market, c.push, c.held);
          if (c.root.parentElement !== row.line.parentElement) row.line.after(c.root);
          fillPush(row, repo);
          row.market?.set(row.marketSync?.want ?? repo.market);
          const note = c.market.querySelector('.repo-market-note');
          if (note && note.textContent !== marketNote(repo.label)) note.textContent = marketNote(repo.label);
          c.market.title = `Market: ${marketNote(repo.label)}`;
          const href = placeHref('repo', fullName);
          if (row.name.getAttribute('href') !== href) row.name.setAttribute('href', href);
          const root = row.rootSync?.want ?? repo.root;
          // Re-checking moves the tab stop; leave a glyph the user is on alone.
          const checked = row.roots?.root.querySelector<HTMLElement>('[aria-checked="true"]')?.dataset.value;
          if (row.roots && checked !== root) row.roots.set(root);
          row.el.dataset.target = fullName;
          row.el.dataset.tone = repo.halted || repo.status === 'error' ? 'fail' : repo.status === 'analyzing' ? 'warn' : 'amber';
        } else {
          if (row.controls) {
            row.controls.market.remove();
            row.controls.push.remove();
            row.controls.held.remove();
            row.controls.root.remove();
          }
          row.name.removeAttribute('href');
          delete row.el.dataset.target;
          delete row.el.dataset.tone;
          row.why.textContent = '';
        }
        fillStatus(row, repo);
        fillAlerts(row, repo);
        const match = !q || row.haystack.includes(q);
        row.el.hidden = !match;
        if (match) shown++;
        // Keep the order without moving rows that are already in place: moving a node drops its focus.
        if (list.children[i] !== row.el) {
          const hadFocus = row.el.contains(document.activeElement);
          const focused = document.activeElement as HTMLElement | null;
          list.insertBefore(row.el, list.children[i] ?? null);
          if (hadFocus) focused?.focus({ preventScroll: true });
        }
      });
      while (list.children.length > names.length) list.lastElementChild?.remove();
      return shown;
    };
    const shownCity = place(cityList, connected.map((r) => r.fullName));
    const shownRest = place(restList, rest.map((a) => a.fullName));

    const pad = (k: number): string => String(k).padStart(2, '0');
    const cityCount = q ? `${pad(shownCity)} of ${pad(connected.length)}` : pad(connected.length);
    if (cityHead.count.textContent !== cityCount) cityHead.count.textContent = cityCount;
    const restCount = available ? (q ? `${pad(shownRest)} of ${pad(rest.length)}` : pad(rest.length)) : '';
    if (restHead.count.textContent !== restCount) restHead.count.textContent = restCount;
    cityHead.el.hidden = connected.length === 0 && !!q;
    cityList.hidden = connected.length === 0;
    restHead.el.hidden = !available || rest.length === 0;

    // The head: the figures, counted over the connected repos, of every repo gh and the engine know.
    const total = new Set([...(available ?? []).map((a) => a.fullName), ...connected.map((r) => r.fullName)]).size;
    const figures = reposFigures(connected, available ? total : 0);
    const fk = JSON.stringify(figures);
    if (drawn.get(figs) !== fk) {
      drawn.set(figs, fk);
      figs.replaceChildren(...figures.map((f) => figure(f.value, f.label, f.tone)));
      slimFigs.replaceChildren(
        ...figures.map((f) => {
          const s = el('span', `repos-slim-fig${f.tone === 'hot' ? ' hot' : ''}`);
          s.append(el('b', '', f.value), document.createTextNode(` ${f.label}`));
          return s;
        }),
      );
    }
    const matched = shownCity + shownRest;
    const findSaid = q ? `${pad(matched)} ${matched === 1 ? 'match' : 'matches'}` : '';
    if (findCount.textContent !== findSaid) findCount.textContent = findSaid;

    notice.replaceChildren();
    if (availableError) {
      const p = el('div', 'repos-trouble');
      p.append(el('p', 'repos-trouble-text', `GitHub could not be read. ${cleanText(availableError, 240)}`), osKey('Try again', 'look', () => void load(), { className: 'repos-retry-list' }));
      notice.append(p);
    } else if (!available) {
      notice.append(el('p', 'repos-waiting', 'Asking GitHub for your repos'));
    } else if (q && matched === 0) {
      notice.append(el('p', 'repos-waiting', `Nothing matches “${search.value.trim()}”.`));
    }

    // Every connected district is a target, numbered in slot order; a halted one in the fail ink. The rows the search
    // hides are not pinned.
    const targets: PinTarget[] = connected
      .filter((r) => !q || rows.get(r.fullName)?.haystack.includes(q))
      .map((r) => ({
        id: r.fullName,
        n: numbers.get(r.fullName)!,
        at: subjectKey({ kind: 'repo', repo: r.fullName }),
        name: cleanText(shortName(r.fullName), 80),
        figure: repoPinFigure(r, floors.get(r.fullName) ?? null),
        tone: r.halted || r.status === 'error' ? 'fail' : r.status === 'analyzing' ? 'warn' : 'quiet',
      }));
    const halted = targets.find((t) => stored.get(t.id)?.halted)?.id;
    screen.setTargets(targets, halted);
    screen.setStream(streamWords(connected, floors));
  }

  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) {
      e.preventDefault();
      e.stopPropagation();
      search.value = '';
      render();
    }
  });

  // '/' finds, while the screen is open: the listener stands only while it is shown.
  const onKey = (e: KeyboardEvent): void => {
    if (!screen.shown || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (e.key === '/' && !typing) {
      e.preventDefault();
      search.focus();
      search.select();
    }
  };

  return {
    show() {
      if (screen.shown) return;
      screen.show();
      document.addEventListener('keydown', onKey);
      unlisten = opts.listen(onEvent);
      void load();
    },
    hide() {
      screen.hide();
      document.removeEventListener('keydown', onKey);
      unlisten?.();
      unlisten = null;
    },
  };
}
