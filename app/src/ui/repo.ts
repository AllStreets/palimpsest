import { REGISTRY_HOSTS, TIER_LABELS } from '../../../shared/market-rules';
import { arenaRefusal, isBeagle, RACE_REFUSAL } from '../../../shared/school-rules';
import type { Audit, AuditView, District, FirmView, Floor, Job, Repo, RepoChecks, Tier } from '../../../shared/types';
import { api, ApiError, type EngineEvent, type RepoPatchBody, type SchoolView } from '../api';
import { placeHref } from '../router';
import { cleanText, money } from './board';
import { ago, el, latestWins, markBusy, plural, textButton } from './controls';
import { ROOT_NAMES } from './inspector';
import {
  CHECK_CAP_LINE,
  CHECK_CAP_SHORT,
  CHECK_WORDS,
  districtReadouts,
  districtStream,
  haltWords,
  isRoute,
  jobGroups,
  jobReadouts,
  lessonLines,
  LESSONS_NOTE,
  LESSONS_TITLE,
  protectedMain,
  pushHeld,
  RECHECK_LINE,
  sourceOf,
  towerTicks,
  type Command,
} from './district-words';
import { drawIn, empty, forget, pageRow, pageSection, para, slimBar, type PageRow } from './firm';
import { coalesce, namesOf, outLink, refusal } from './pages';
import { renderAuditBlock, touchesAudit, type AuditBlockOptions } from './audit';
import { auditHeld, canProposeAgain, OPEN_STATUSES } from './audit-words';
import { marketNote, PUSH_NOTE, repoPinFigure } from './repos-words';
import { longDate, shortDate } from './story';
import { grantsAside, grantsBlock } from './autonomy';
import { arenaCount, sealedLine } from './school-words';
import { osField, osKey, osRadios, osSwitch, weighKey, type Switch, type Weight } from './os/control';
import { mountPage, type OsPage } from './os/page';
import type { OsCity, PinTarget } from './os/pins';
import { readoutRow } from './os/readout';
import { subjectKey } from './os/subject';
import './market.css';
import './repo-page.css';

export interface DistrictPage {
  show(fullName: string): void;
  hide(): void;
}

export interface DistrictPageOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins: the district, and the floors the market earned on it. */
  city?: OsCity;
}

const PREVIEW_KINDS: Array<[NonNullable<RepoChecks['preview']>['kind'] | 'none', string]> = [
  ['vite', 'Vite'],
  ['next', 'Next'],
  ['astro', 'Astro'],
  ['static', 'Static'],
  ['none', 'None'],
];

const ECOSYSTEM_NAMES: Record<keyof typeof REGISTRY_HOSTS, string> = { npm: 'npm', python: 'Python', rust: 'Rust', go: 'Go' };

/** A label, as the engine accepts it. */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const JOBS_SHOWN = 10;
const FLOORS_SHOWN = 6;
/** The most floors the tower down the page's edge draws, one tick each; a taller tower keeps its newest. */
const TOWER_MAX = 160;
/** At most this many targets go to the pins (the shell's cap): the floors nearest the list's window, then the district. */
const PIN_CAP = 12;

const emptyChecks = (): RepoChecks => ({ test: null, typecheck: null, lint: null, build: null, screenshot: null, preview: null, shots: [], install: null, ecosystems: [], detected: false });
const shortName = (fullName: string): string => cleanText(fullName.split('/')[1] ?? fullName, 120);

/** A key with its focus mark, so a redraw gives focus back to it. */
function key(label: string, weight: Weight, cls: string, onClick: () => void, o: { sum?: string; aria?: string } = {}): HTMLButtonElement {
  const b = osKey(label, weight, onClick, { sum: o.sum, className: cls });
  b.dataset.focus = cls;
  if (o.aria) b.setAttribute('aria-label', o.aria);
  return b;
}

/**
 * A district's own page (#/repos/:owner/:name) on the page shell (screens redesign stage 5, Task 17): the trail back
 * to Repos, the repo's short name, its figures as Repos reads them, and its signature, the tower run down the page's
 * edge as a floors strip, a tick a floor, each naming its job on hover, so the page reads as the district it pins.
 * Then its switches as Repos' aligned column (In the city and Market decide, Push mode the grant, red only while
 * on), a protected main in the engine's words, the label, its checks with their baseline-sized cap, the network its
 * jobs may reach, its halt and strikes, its audits, its jobs in Jobs' groups, the floors the market earned (each
 * pinned where it stands), its autonomy through grantsBlock and its arenas, with the build as a spend key. Its
 * subject is the district, locked while no row is aimed at.
 *
 * Every write is the same call to the engine it always was (tools/fixtures/district-act-calls.json). A refusal says
 * the engine's reason in place. The repo's name, description, labels, audit claims and job titles came from GitHub
 * or a model: cleaned and set as text, never as markup.
 */
export function createDistrictPage(parent: HTMLElement, opts: DistrictPageOptions): DistrictPage {
  const page: OsPage = mountPage(parent, 'district', { title: '', onDismiss: opts.onDismiss, city: opts.city, quietPins: false, cap: PIN_CAP });
  page.sheet.root.classList.add('fp', 'rp');
  const { head, list: body } = page;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;
  const reads = el('div', 'fp-head-reads');
  const keys = el('div', 'fp-keys');
  const line = el('div', 'fp-head-line');
  line.append(reads, keys);
  const facts = el('p', 'rp-facts os-figs');
  const slim = slimBar();
  head.append(line, facts, slim.root);

  // ---------------------------------------------------------------- the signature: the tower down the page's edge

  const tower = el('div', 'rp-tower');
  tower.setAttribute('role', 'img');
  const towerTip = el('p', 'rp-tower-tip');
  towerTip.hidden = true;
  towerTip.setAttribute('aria-hidden', 'true');
  page.sheet.root.append(tower, towerTip);
  /** What each tick names, by its index in the strip. */
  let tickLabels: string[] = [];
  /** How many floors stand below the first tick drawn (a tower taller than the strip keeps its newest). */
  let tickBase = 0;
  tower.addEventListener('pointermove', (e) => {
    const t = (e.target as Element | null)?.closest<HTMLElement>('.rp-floor');
    const i = t ? Number(t.dataset.i) : NaN;
    if (!t || !Number.isFinite(i)) return;
    // Its floor's number from the ground, then what it names, both as text.
    towerTip.replaceChildren(el('span', 'rp-tip-n os-figs', String(tickBase + i + 1)), el('span', 'rp-tip-text', tickLabels[i] ?? ''));
    towerTip.dataset.state = t.dataset.state ?? '';
    const rootTop = page.sheet.root.getBoundingClientRect().top;
    towerTip.style.transform = `translateY(${Math.round(t.getBoundingClientRect().top - rootTop)}px)`;
    towerTip.hidden = false;
    for (const x of tower.querySelectorAll('.rp-floor.is-aimed')) x.classList.remove('is-aimed');
    t.classList.add('is-aimed');
  });
  tower.addEventListener('pointerleave', () => {
    towerTip.hidden = true;
    for (const x of tower.querySelectorAll('.rp-floor.is-aimed')) x.classList.remove('is-aimed');
  });

  function drawTower(floors: Floor[], r: Repo | null): void {
    const ticks = r?.connected ? towerTicks(floors, TOWER_MAX) : [];
    tickLabels = ticks.map((t) => t.label);
    tickBase = Math.max(0, floors.length - ticks.length);
    const k = JSON.stringify(ticks.map((t) => [t.id, t.state]));
    if (tower.dataset.key === k) return;
    tower.dataset.key = k;
    tower.replaceChildren(
      ...ticks.map((t, i) => {
        const tick = el('i', 'rp-floor');
        tick.dataset.state = t.state;
        tick.dataset.i = String(i);
        return tick;
      }),
    );
    const earned = ticks.filter((t) => t.state !== 'founding').length;
    tower.setAttribute('aria-label', ticks.length ? `Its tower: ${plural(floors.length, 'floor')}, ${earned} built by the firms` : 'No tower stands');
    tower.hidden = ticks.length === 0;
    towerTip.hidden = true;
  }

  const trouble = el('p', 'fp-trouble');
  trouble.setAttribute('aria-live', 'polite');
  trouble.hidden = true;
  const open = new Set<string>();

  let fullName: string | null = null;
  let repo: Repo | null = null;
  let jobs: Job[] = [];
  let district: District | null = null;
  let firms: FirmView[] = [];
  /** Its audits, newest first, and the newest that ended, read whole. */
  let audits: Array<Omit<Audit, 'markdownPath'>> = [];
  let shownAudit: AuditView | null = null;
  /** An audit waiting or under way, shown above the last one that ended. */
  let liveAudit: AuditView | null = null;
  let school: SchoolView | null = null;
  let unlisten: (() => void) | null = null;
  /** Proposals and audits with a request in flight here, and the engine's refusal of one, shown in place. */
  const auditBusy = new Set<string>();
  const auditErrors = new Map<string, string>();
  /** The last refusal or failure of a change made here, shown beside what was changed. */
  const why = new Map<string, string>();

  const read = coalesce(async () => {
    const want = fullName;
    if (!want) return;
    try {
      readSchool();
      const [repos, js, ds, fs, as] = await Promise.all([api.repos(), api.jobs({ repo: want }), api.city().catch(() => [] as District[]), api.firms().catch(() => firms), api.audits(want).catch(() => audits)]);
      if (want !== fullName) return;
      const ended = as.find((a) => !OPEN_STATUSES.has(a.status));
      const openA = as.find((a) => OPEN_STATUSES.has(a.status));
      const showId = openA?.id ?? ended?.id ?? null;
      const v = showId ? await api.audit(showId).catch(() => null) : null;
      // An open audit shows where it stands above the newest that ended.
      const last = openA && ended ? await api.audit(ended.id).catch(() => null) : null;
      if (want !== fullName) return;
      audits = as;
      shownAudit = last ?? v;
      liveAudit = openA && v?.id === openA.id ? v : null;
      repo = repos.find((r) => r.fullName === want) ?? null;
      jobs = js;
      district = ds.find((d) => d.repo === want) ?? null;
      firms = fs;
      trouble.hidden = repo !== null;
      if (!repo) trouble.textContent = 'This repo is not connected to the city. Connect it from Repos and its district stands here.';
    } catch (err) {
      if (want !== fullName) return;
      trouble.textContent = `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  /** The school's word on this repo, read beside the page's own so its slower answer never holds the page back. */
  const readSchool = coalesce(async () => {
    const want = fullName;
    const v = await api.school().catch(() => null);
    if (want !== fullName) return;
    school = v;
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (!fullName) return;
    if (e.type === 'engine.reconnected') return read();
    const d = (e.data ?? {}) as Record<string, any>;
    const repoName = d.repo?.fullName ?? (typeof d.repo === 'string' ? d.repo : null) ?? d.job?.repo ?? d.run?.repo ?? null;
    if (repoName === fullName || e.type.startsWith('floor.') || e.type === 'merge.detected') return read();
    // The school's word on this repo: a grant moved anywhere, an arena built or refused, a race begun or ended, the switch.
    if (/^(autonomy\.|arena\.|brief\.action$|settings\.|train\.(started|ended|paused)$|graduate\.)/.test(e.type)) return readSchool();
    if (e.type.startsWith('audit.') && audits.some((a) => touchesAudit(e, a.id, new Set()))) read();
  }

  // ---------------------------------------------------------------- changes

  async function patch(p: RepoPatchBody, k: string): Promise<void> {
    if (!fullName) return;
    why.delete(k);
    try {
      repo = await api.patchRepo(fullName, p);
    } catch (err) {
      why.set(k, err instanceof Error ? err.message : String(err));
    }
    render();
  }

  // ---------------------------------------------------------------- the switches: Repos' aligned column

  const swConnect = osSwitch('connect', 'In the city', 'decide', (on) => connectSync.set(on));
  const swMarket = osSwitch('market', 'Market', 'decide', (on) => marketSync.set(on));
  // Push mode lets the city merge to main by itself: authority, so the grant's weight, red only while on.
  const swPush = osSwitch('push', 'Push mode', 'grant', (on) => pushSync.set(on));
  // Dependency jobs are only proposed: he accepts and merges each, so a decision's weight.
  const swDeps = osSwitch('deps', 'Dependabot', 'decide', (on) => depsSync.set(on));
  const connectSync = latestWins<boolean>(
    async (on) => {
      if (!fullName) return;
      why.delete('connect');
      try {
        if (on) await api.connect(fullName);
        else await api.disconnect(fullName);
      } catch (err) {
        why.set('connect', err instanceof Error ? err.message : String(err));
      }
      read();
    },
    (busy) => {
      markBusy(swConnect.el, busy);
      // Settled, the switch shows what the engine holds (a refusal leaves it where it was).
      if (!busy) render();
    },
  );
  const marketSync = latestWins<boolean>((on) => (repo?.market === on ? Promise.resolve() : patch({ market: on }, 'market')), (busy) => {
      markBusy(swMarket.el, busy);
      // Settled, the switch shows what the engine holds (a refusal leaves it where it was).
      if (!busy) render();
    });
  const depsSync = latestWins<boolean>((on) => ((repo?.dependencyJobs === true) === on ? Promise.resolve() : patch({ dependencyJobs: on }, 'deps')), (busy) => {
      markBusy(swDeps.el, busy);
      if (!busy) render();
    });
  const pushSync = latestWins<boolean>(
    async (on) => {
      const held = on && repo ? pushHeld({ ...repo, pushMode: false }) : null;
      if (held) {
        why.set('push', held.why);
        render();
        return;
      }
      await patch({ pushMode: on }, 'push');
    },
    (busy) => {
      markBusy(swPush.el, busy);
      // Settled, the switch shows what the engine holds (a refusal leaves it where it was).
      if (!busy) render();
    },
  );

  /** One line of the column: its word, what it does and any refusal, then its switch, every switch on one vertical line. */
  function switchLine(sw: Switch, name: string, k: string): { row: HTMLElement; what: HTMLElement; why: HTMLElement; held: HTMLElement; note: HTMLElement } {
    const row = el('div', `rp-sw district-switch ${k}`);
    row.dataset.switch = k;
    const label = el('span', 'rp-sw-name', name);
    // The word flips its switch, as a label would.
    label.addEventListener('click', () => sw.el.click());
    const what = el('p', 'rp-sw-what');
    const note = el('p', 'rp-sw-note');
    note.hidden = true;
    const w = el('p', 'rp-sw-why');
    w.id = `district-why-${k}`;
    w.setAttribute('aria-live', 'polite');
    sw.el.setAttribute('aria-describedby', w.id);
    const main = el('div', 'rp-sw-main');
    main.append(what, note, w);
    const held = el('span', 'rp-sw-held os-figs');
    held.setAttribute('aria-hidden', 'true');
    const side = el('div', 'rp-sw-side');
    side.append(sw.el, held);
    row.append(label, main, side);
    return { row, what, why: w, held, note };
  }

  const connectRow = switchLine(swConnect, 'In the city', 'connect');
  const marketRow = switchLine(swMarket, 'Market', 'market');
  const pushRow = switchLine(swPush, 'Push mode', 'push');
  pushRow.note.classList.add('rp-protected');
  const depsRow = switchLine(swDeps, 'Dependabot', 'deps');

  // The label: its three tiers, set as it will be typed on an issue.
  const labelRow = el('div', 'rp-sw district-label-row');
  const labelName = el('label', 'rp-sw-name', 'Label');
  const labelInput = el('input', 'district-label os-field-control');
  labelInput.id = 'district-label-input';
  labelName.htmlFor = labelInput.id;
  labelInput.spellcheck = false;
  labelInput.autocomplete = 'off';
  labelInput.maxLength = 40;
  const labelWell = el('span', 'district-label-well os-field-well');
  labelWell.append(labelInput);
  const tiers = el('p', 'district-tiers');
  const labelLine = el('div', 'district-label-line');
  labelLine.append(labelWell, tiers);
  const labelWhy = el('p', 'rp-sw-why');
  labelWhy.setAttribute('aria-live', 'polite');
  const labelMain = el('div', 'rp-sw-main');
  labelMain.append(labelLine, labelWhy);
  labelRow.append(labelName, labelMain, el('span', 'rp-sw-side'));

  function fillTiers(base: string): void {
    tiers.replaceChildren();
    const [normal, low, high] = TIER_LABELS(base);
    for (const [label, tier] of [
      [low, 'low'],
      [normal, 'normal'],
      [high, 'high'],
    ] as const) {
      const t = el('span', 'district-tier');
      t.append(el('code', 'district-tier-label', label), el('span', 'district-tier-name', tier));
      tiers.append(t);
    }
  }
  const commitLabel = (): void => {
    const v = labelInput.value.trim();
    if (!repo || v === repo.label) {
      labelWhy.textContent = '';
      return;
    }
    if (!LABEL.test(v)) {
      labelWhy.textContent = 'A label is 1 to 40 letters, digits, dots, dashes or underscores, starting with a letter or digit.';
      return;
    }
    void patch({ label: v }, 'label');
  };
  labelInput.addEventListener('input', () => fillTiers(LABEL.test(labelInput.value.trim()) ? labelInput.value.trim() : (repo?.label ?? 'palimpsest')));
  labelInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitLabel();
    } else if (e.key === 'Escape' && repo && labelInput.value !== repo.label) {
      e.preventDefault();
      e.stopPropagation();
      labelInput.value = repo.label;
      fillTiers(repo.label);
      labelWhy.textContent = '';
    }
  });
  labelInput.addEventListener('blur', commitLabel);

  const switchesCount = el('span', '');
  const column = el('div', 'rp-switches');
  column.append(connectRow.row, marketRow.row, pushRow.row, depsRow.row, labelRow);
  const switchesSec = pageSection(
    {
      sec: 'switches',
      cls: 'district-switches',
      name: 'The market here',
      count: switchesCount,
      key: [
        'In the city raises its tower from its history; off takes the district down, and nothing changes on GitHub.',
        'Market on posts its labelled issues as jobs for the firms to bid on, at the tier its label names.',
        `Push mode ${PUSH_NOTE}. It lets the city merge by itself, so it is the grant, red while it stands.`,
        RECHECK_LINE,
        "Dependabot on proposes its open npm PRs here as jobs, one per package, at most two at a time. You accept and merge each, and close Dependabot's.",
      ],
      lead: [column],
    },
    open,
  );

  function fillSwitches(r: Repo, floors: number): void {
    swConnect.set(connectSync.want ?? r.connected);
    connectRow.what.textContent = r.connected ? `${r.joinedAt ? `since ${longDate(r.joinedAt)}` : 'standing'}${district ? `, ${plural(floors, 'floor')}` : ''}` : 'not in the city';
    connectRow.why.textContent = why.get('connect') ?? '';
    const on = r.connected;
    for (const row of [marketRow.row, pushRow.row, depsRow.row, labelRow]) row.hidden = !on;
    swMarket.set(marketSync.want ?? r.market);
    marketRow.what.textContent = r.market ? `${marketNote(r.label)}, and the firms bid on them` : `issues labelled ${r.label} wait`;
    marketRow.why.textContent = why.get('market') ?? '';
    const held = pushHeld(r);
    swPush.setDisabled(held !== null);
    swPush.set(held ? false : (pushSync.want ?? r.pushMode));
    pushRow.why.textContent = held?.why ?? why.get('push') ?? '';
    pushRow.held.textContent = held?.short ?? '';
    // What it needs is said only while it lacks it; with both commands, what it does.
    pushRow.what.textContent = held ? PUSH_NOTE : (PUSH_NOTE.split(';')[0] ?? PUSH_NOTE);
    pushRow.row.classList.toggle('held', held !== null);
    const prot = protectedMain(r);
    pushRow.note.hidden = !prot;
    pushRow.note.textContent = prot?.line ?? '';
    pushRow.note.title = prot?.detail ?? '';
    pushRow.note.dataset.stale = String(!!prot?.stale);
    swDeps.set(depsSync.want ?? r.dependencyJobs === true);
    depsRow.what.textContent = r.dependencyJobs ? "Dependabot's open npm PRs are proposed as jobs, one per package" : "Dependabot's PRs are left to you";
    depsRow.why.textContent = why.get('deps') ?? '';
    switchesCount.textContent = on ? [r.market ? 'market on' : 'market off', r.pushMode ? 'push on' : 'push off'].join(', ') : 'not in the city';
    if (document.activeElement !== labelInput) {
      labelInput.value = r.label;
      fillTiers(r.label);
    }
    labelWhy.textContent = why.get('label') ?? (document.activeElement === labelInput ? labelWhy.textContent : '');
  }

  // ---------------------------------------------------------------- the checks

  const checksCount = el('span', '');
  const checksList = el('div', 'check-list');
  checksList.setAttribute('role', 'list');
  const cmdInputs = new Map<Command, { input: HTMLInputElement; src: HTMLElement; why: HTMLElement; row: HTMLElement }>();
  for (const [k, name, what] of CHECK_WORDS) {
    const row = el('div', 'check-row');
    row.setAttribute('role', 'listitem');
    row.dataset.check = k;
    const label = el('label', 'check-name');
    const input = el('input', 'check-cmd os-field-control');
    input.id = `check-${k}`;
    label.htmlFor = input.id;
    label.append(el('span', 'check-name-word', name), el('span', 'check-name-what', what));
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.maxLength = 500;
    input.placeholder = 'not set';
    const src = el('span', 'check-src os-figs');
    src.id = `check-src-${k}`;
    const w = el('p', 'check-why');
    w.id = `check-why-${k}`;
    w.setAttribute('aria-live', 'polite');
    // A screen reader hears where the command came from (detected, set by you, none) and any refusal with it.
    input.setAttribute('aria-describedby', `${src.id} ${w.id}`);
    const well = el('span', 'check-well os-field-well');
    well.append(input);
    const main = el('div', 'check-main');
    main.append(well, w);
    row.append(label, main, src);
    checksList.append(row);
    cmdInputs.set(k, { input, src, why: w, row });
    const saved = (): string => repo?.checks?.[k] ?? '';
    const commit = (): void => {
      const v = input.value.trim();
      if (v === saved()) return;
      if (v.length > 500 || /[\x00-\x1f\x7f]/.test(v)) {
        w.textContent = 'A command is one line of up to 500 characters.';
        return;
      }
      void patch({ checks: { [k]: v === '' ? null : v } }, `check-${k}`);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape' && input.value !== saved()) {
        e.preventDefault();
        e.stopPropagation();
        input.value = saved();
        w.textContent = '';
      }
    });
    input.addEventListener('blur', commit);
  }

  // The preview: what kind of site, and the folder its build writes.
  const previewRow = el('div', 'check-row preview-row');
  const previewLabel = el('span', 'check-name');
  previewLabel.append(el('span', 'check-name-word', 'Preview'), el('span', 'check-name-what', 'how the built site is served'));
  type Kind = (typeof PREVIEW_KINDS)[number][0];
  const kindRadios = osRadios<Kind>(
    'Preview kind',
    PREVIEW_KINDS.map(([k, word]) => ({ value: k, text: word })),
    'none',
    (k) => pickKind(k),
    'preview-kind',
  );
  for (const b of kindRadios.root.querySelectorAll<HTMLElement>('[role="radio"]')) {
    b.dataset.kind = b.dataset.value ?? '';
    b.classList.add('preview-choice');
  }
  const outInput = el('input', 'preview-out');
  outInput.spellcheck = false;
  outInput.autocomplete = 'off';
  outInput.maxLength = 100;
  const outWrap = osField(outInput, 'From the folder');
  outWrap.classList.add('preview-out-wrap');
  const previewWhy = el('p', 'check-why');
  previewWhy.setAttribute('aria-live', 'polite');
  const previewMain = el('div', 'check-main');
  const previewLine = el('div', 'preview-line');
  previewLine.append(kindRadios.root, outWrap);
  previewMain.append(previewLine, previewWhy);
  const previewSrc = el('span', 'check-src os-figs');
  previewRow.append(previewLabel, previewMain, previewSrc);

  function pickKind(kind: Kind): void {
    const cur = repo?.checks?.preview ?? null;
    if (kind === 'none') {
      outWrap.hidden = true;
      if (cur !== null) void patch({ checks: { preview: null } }, 'preview');
      return;
    }
    outWrap.hidden = false;
    const outDir = outInput.value.trim() || cur?.outDir || 'dist';
    outInput.value = outDir;
    if (cur?.kind !== kind) void patch({ checks: { preview: { kind, outDir } } }, 'preview');
  }
  const commitOut = (): void => {
    const cur = repo?.checks?.preview;
    const v = outInput.value.trim();
    if (!cur || v === cur.outDir) return;
    if (!/^[A-Za-z0-9_./-]{1,100}$/.test(v) || v.startsWith('/') || v.split('/').includes('..')) {
      previewWhy.textContent = 'A folder inside the repo, such as dist or build/site.';
      return;
    }
    void patch({ checks: { preview: { kind: cur.kind, outDir: v } } }, 'preview');
  };
  outInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitOut();
    }
  });
  outInput.addEventListener('blur', commitOut);

  // The routes the design check shoots: an editable list.
  const shotsRow = el('div', 'check-row shots-row');
  const shotsLabel = el('span', 'check-name');
  shotsLabel.append(el('span', 'check-name-word', 'Routes'), el('span', 'check-name-what', 'shot before and after'));
  const routeList = el('ul', 'shot-routes');
  routeList.setAttribute('aria-label', 'Screenshot routes');
  const addInput = el('input', 'shot-add os-field-control');
  addInput.placeholder = 'Add a route, such as /settings';
  addInput.setAttribute('aria-label', 'Add a screenshot route');
  addInput.spellcheck = false;
  addInput.autocomplete = 'off';
  addInput.maxLength = 200;
  const addWell = el('span', 'check-well os-field-well');
  addWell.append(addInput);
  const shotWhy = el('p', 'check-why shot-why');
  shotWhy.setAttribute('aria-live', 'polite');
  const shotsMain = el('div', 'check-main');
  shotsMain.append(routeList, addWell, shotWhy);
  const shotsSrc = el('span', 'check-src os-figs');
  shotsRow.append(shotsLabel, shotsMain, shotsSrc);
  addInput.addEventListener('input', () => {
    shotWhy.textContent = '';
  });
  addInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = addInput.value.trim();
    if (!v) return;
    const cur = repo?.checks?.shots ?? [];
    if (!isRoute(v)) {
      shotWhy.textContent = 'A route starts with / and has no spaces or backslashes, such as /settings.';
      return;
    }
    if (cur.includes(v)) {
      shotWhy.textContent = `${v} is already shot.`;
      return;
    }
    if (cur.length >= 20) {
      shotWhy.textContent = 'Twenty routes at most.';
      return;
    }
    shotWhy.textContent = '';
    addInput.value = '';
    void patch({ checks: { shots: [...cur, v] } }, 'shots').then(() => addInput.focus({ preventScroll: true }));
  });

  function fillRoutes(shots: string[]): void {
    const k = JSON.stringify(shots);
    if (routeList.dataset.key === k) return;
    routeList.dataset.key = k;
    routeList.replaceChildren();
    for (const r of shots) {
      const li = el('li', 'shot-route');
      li.append(el('code', 'shot-path', r));
      const x = textButton('shot-remove', 'Remove', () => {
        void patch({ checks: { shots: (repo?.checks?.shots ?? []).filter((s) => s !== r) } }, 'shots').then(() => addInput.focus({ preventScroll: true }));
      });
      weighKey(x, 'look');
      x.setAttribute('aria-label', `Stop shooting ${r}`);
      li.append(x);
      routeList.append(li);
    }
    if (!shots.length) routeList.append(el('li', 'shot-none', 'No routes: the design check has nothing to shoot.'));
  }

  const capLine = el('p', 'rp-cap os-figs', CHECK_CAP_SHORT);
  capLine.title = CHECK_CAP_LINE;
  const checksSec = pageSection(
    {
      sec: 'checks',
      cls: 'district-checks',
      name: 'Checks',
      count: checksCount,
      key: ['An inspection runs these in a sandbox with no network. Changing a command forgets the baselines, so the next inspection measures afresh.', CHECK_CAP_LINE, RECHECK_LINE],
      lead: [capLine, checksList, previewRow, shotsRow],
    },
    open,
  );

  function fillChecks(r: Repo): void {
    const c = r.checks ?? emptyChecks();
    checksSec.hidden = !r.connected;
    const mine = CHECK_WORDS.filter(([k]) => sourceOf(r.checks, k) === 'set by you').length;
    const found = CHECK_WORDS.filter(([k]) => sourceOf(r.checks, k) === 'detected').length;
    checksCount.textContent = !r.checks ? 'not read yet' : mine ? `${found} detected, ${mine} set by you` : found ? `${found} of 6 detected` : 'none detected';
    for (const [k] of CHECK_WORDS) {
      const f = cmdInputs.get(k)!;
      if (document.activeElement !== f.input) f.input.value = c[k] ?? '';
      const src = sourceOf(r.checks, k);
      f.src.textContent = src;
      f.src.dataset.src = src;
      f.row.dataset.src = src;
      f.why.textContent = why.get(`check-${k}`) ?? '';
    }
    const kind = c.preview?.kind ?? 'none';
    if (!kindRadios.root.contains(document.activeElement)) kindRadios.set(kind);
    outWrap.hidden = kind === 'none';
    if (document.activeElement !== outInput) outInput.value = c.preview?.outDir ?? '';
    previewWhy.textContent = why.get('preview') ?? (document.activeElement === outInput ? previewWhy.textContent : '');
    previewSrc.textContent = sourceOf(r.checks, 'preview');
    previewSrc.dataset.src = previewSrc.textContent;
    fillRoutes(c.shots);
    shotsSrc.textContent = sourceOf(r.checks, 'shots');
    shotsSrc.dataset.src = shotsSrc.textContent;
    if (why.has('shots')) shotWhy.textContent = why.get('shots')!;
    else if (document.activeElement !== addInput) shotWhy.textContent = '';
  }

  // ---------------------------------------------------------------- the network, read only

  function networkSection(r: Repo): HTMLElement {
    const eco = r.checks?.ecosystems ?? [];
    const list = el('div', 'net-list');
    for (const e of eco) {
      const row = el('div', 'net-row');
      row.append(el('span', 'net-eco', ECOSYSTEM_NAMES[e] ?? e));
      const hosts = el('span', 'net-hosts');
      for (const h of REGISTRY_HOSTS[e] ?? []) hosts.append(el('code', 'net-host', h));
      row.append(hosts);
      list.append(row);
    }
    return pageSection(
      {
        sec: 'network',
        cls: 'district-network',
        name: 'Network',
        count: eco.length ? 'read only, from its ecosystems' : 'read only',
        key: [
          eco.length
            ? `A job here may reach ${eco.length === 1 ? 'this registry' : 'these registries'} while it installs and works, and nothing else; a Claude run also reaches Anthropic. Its checks run with no network at all.`
            : 'No ecosystem was detected, so its jobs reach no registry; a Claude run reaches only Anthropic. Its checks run with no network at all.',
        ],
        lead: [eco.length ? list : empty('No registry: its checks and its jobs reach nothing but Anthropic.')],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- halt and strikes

  function haltSection(r: Repo): HTMLElement {
    const words = haltWords(r);
    const row = el('div', `halt-row${r.halted ? ' halted' : ''}`);
    const strikes = el('span', 'district-strikes');
    strikes.setAttribute('role', 'img');
    strikes.setAttribute('aria-label', `${plural(r.strikes, 'strike')} of 3`);
    for (let i = 0; i < 3; i++) strikes.append(el('i', `strike${i < r.strikes ? ' on' : ''}`));
    const text = el('div', 'halt-text');
    text.append(el('p', 'halt-title', words.title), el('p', 'halt-reason', words.reason));
    row.append(strikes, text);
    if (r.halted) {
      const b = key('Resume', 'spend', 'district-resume', () => void resume(b), { aria: `Resume the market on ${r.fullName}` });
      row.append(b);
    }
    return pageSection({ sec: 'halt', cls: 'district-halt', name: 'Standing', count: r.halted ? 'halted' : 'running', key: ['Three failed inspections in a row halt the repo: its jobs wait, and no new ones open, until you resume. A passing inspection clears the strikes.'], lead: [row] }, open);
  }

  /** The repo's lessons as a plain list (Dec 1): what it taught the city, read into every plan and run on it. */
  function lessonsSection(lines: string[]): HTMLElement {
    const list = el('ul', 'district-lessons-list');
    for (const t of lines) list.append(el('li', 'district-lesson', t));
    return pageSection({ sec: 'lessons', cls: 'district-lessons', name: LESSONS_TITLE, count: String(lines.length), key: [LESSONS_NOTE], lead: [list] }, open);
  }

  async function resume(b: HTMLButtonElement): Promise<void> {
    if (!fullName) return;
    b.disabled = true;
    try {
      repo = await api.resumeRepo(fullName);
    } catch (err) {
      trouble.textContent = `Resume failed: ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    read();
  }

  // ---------------------------------------------------------------- jobs, in Jobs' groups

  function jobRow(j: Job): PageRow {
    const t = cleanText(j.title, 160);
    let inst: HTMLElement | null = null;
    if (j.status === 'proposed' && j.source === 'harness') {
      const a = key('Accept', 'spend', 'djob-accept', () => void accept(j, a), { sum: `${money(j.value)} cr`, aria: `Accept the harness job: ${cleanText(j.title, 120)}` });
      a.dataset.focus = `accept:${j.id}`;
      inst = a;
    } else if (j.source === 'harness' && canProposeAgain(j, jobs)) {
      const again = key('Propose again', 'decide', 'djob-again', () => void auditAct(j.id, 'Propose again', () => api.proposeAgain(j.id)), { aria: `Propose the harness job again: ${cleanText(j.title, 120)}` });
      again.dataset.focus = `again:${j.id}`;
      inst = again;
    }
    const err = auditErrors.get(j.id);
    const posted = el('time', 'fp-meta-when', `posted ${shortDate(j.postedAt)}`);
    posted.dateTime = j.postedAt;
    return {
      cls: `djob status-${j.status}`,
      data: { job: j.id },
      meta: [posted],
      title: t,
      href: placeHref('job', j.id),
      linkCls: 'djob-title',
      reads: jobReadouts(j),
      inst: inst || (err && j.source === 'harness') ? wrapInst(inst, err && j.source === 'harness' ? err : '') : null,
      why: [],
      tone: ['closed', 'withdrawn'].includes(j.status) ? 'quiet' : undefined,
    };
  }

  const wrapInst = (k: HTMLElement | null, err: string): HTMLElement => {
    const box = el('div', 'djob-act');
    if (k) box.append(k);
    if (err) box.append(el('p', 'job-error', err));
    return box;
  };

  function jobsSection(r: Repo): HTMLElement {
    const groups = jobGroups(jobs);
    const live = groups.find((g) => g.key === 'live')?.jobs.length ?? 0;
    let left = JOBS_SHOWN;
    const lead: Node[] = [];
    for (const g of groups) {
      if (left <= 0) break;
      const shown = g.jobs.slice(0, left);
      left -= shown.length;
      const box = el('div', `djob-group g-${g.key}`);
      box.append(el('h3', 'djob-group-name', `${g.name}`), el('span', 'djob-group-n os-figs', String(g.jobs.length)));
      const ol = el('ol', 'fp-rows djob-list');
      ol.append(...shown.map((j) => pageRow(jobRow(j))));
      box.append(ol);
      lead.push(box);
    }
    const after: Node[] = [];
    if (!jobs.length) after.push(empty(r.market ? `None yet. An issue labelled ${r.label} posts one.` : 'None. With the market on, its labelled issues post jobs here.'));
    if (jobs.length > JOBS_SHOWN) {
      const more = el('p', 'fp-more district-more', `And ${plural(jobs.length - JOBS_SHOWN, 'older job')}, closed or merged, on `);
      const board = el('a', 'district-more-link', 'the board');
      board.href = placeHref('jobs');
      more.append(board, '.');
      after.push(more);
    }
    return pageSection(
      {
        sec: 'jobs',
        cls: 'district-jobs',
        name: 'Jobs',
        count: jobs.length ? `${plural(jobs.length, 'job')}, ${live} under way or open` : 'none yet',
        key: ['Its jobs as the board groups them: proposals waiting on you, work under way, and what is done. A harness proposal is accepted here, at its worth.'],
        lead,
        after,
      },
      open,
    );
  }

  async function accept(j: Job, b: HTMLButtonElement): Promise<void> {
    b.disabled = true;
    try {
      await api.acceptJob(j.id);
    } catch (err) {
      trouble.textContent = err instanceof ApiError && err.status < 500 ? `Accept refused: ${err.message}` : `Accept failed: ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    read();
  }

  // ---------------------------------------------------------------- the README against the code

  async function auditAct(k: string, what: string, call: () => Promise<unknown>): Promise<void> {
    if (auditBusy.has(k)) return;
    auditBusy.add(k);
    auditErrors.delete(k);
    render();
    try {
      await call();
    } catch (err) {
      auditErrors.set(k, refusal(what, err));
    } finally {
      auditBusy.delete(k);
      render();
      read();
    }
  }

  const auditActions: AuditBlockOptions = {
    onAccept: (j) => void auditAct(j, 'Accept', () => api.acceptJob(j)),
    onDismiss: (j) => void auditAct(j, 'Dismiss', () => api.dismissJob(j)),
    onTier: (j, t: Tier) => void auditAct(j, 'Changing the tier', () => api.setJobTier(j, t)),
    onProposeAgain: (j) => void auditAct(j, 'Propose again', () => api.proposeAgain(j)),
    onStop: (a) => void auditAct(a, 'Stop', () => api.killAudit(a)),
    busy: auditBusy,
    errors: auditErrors,
  };

  async function startAudit(): Promise<void> {
    if (!fullName || auditBusy.has('start')) return;
    const [owner, name] = fullName.split('/');
    auditBusy.add('start');
    auditErrors.delete('start');
    render();
    try {
      await api.startAudit(owner, name ?? '');
    } catch (err) {
      auditErrors.set('start', err instanceof ApiError && err.status === 409 ? `${err.message.charAt(0).toUpperCase()}${err.message.slice(1).replace(/[.!?]?$/, '.')}` : refusal('Audit', err));
    } finally {
      auditBusy.delete('start');
      read();
    }
  }

  function auditSection(): HTMLElement {
    const v = shownAudit;
    let aside: Node = document.createTextNode('never audited');
    if (v && !OPEN_STATUSES.has(v.status)) {
      const a = el('a', 'audit-page-link', `audit of ${longDate(v.endedAt ?? v.startedAt)}`);
      a.href = placeHref('audit', v.id);
      aside = a;
    } else if (liveAudit) aside = document.createTextNode('an audit is under way');
    const lead: Node[] = [];
    if (liveAudit) lead.push(renderAuditBlock(liveAudit, namesOf(firms), { ...auditActions, jobs }));
    if (v && v.id !== liveAudit?.id) lead.push(renderAuditBlock(v, namesOf(firms), { ...auditActions, jobs, lead: !liveAudit }));
    if (!v && !liveAudit) lead.push(el('p', 'audit-never fp-empty', 'Never audited.'));

    // Audit the README (spend): held, with the reason, while one waits or reads.
    const held = auditHeld(audits);
    const foot = el('div', 'audit-foot');
    const start = key('Audit the README', 'spend', 'audit-start', () => void startAudit());
    start.disabled = held !== null || auditBusy.has('start');
    const said = el('p', 'audit-held');
    said.id = `audit-held-${fullName?.replace(/[^A-Za-z0-9_-]/g, '-')}`;
    said.setAttribute('aria-live', 'polite');
    said.textContent = auditErrors.get('start') ?? held ?? 'Read on claude:sonnet when the caps allow, else the largest local coder; what it spends is charged to the city.';
    said.classList.toggle('err', auditErrors.has('start'));
    said.classList.toggle('quiet', !held && !auditErrors.has('start'));
    start.setAttribute('aria-describedby', said.id);
    foot.append(start, said);

    // The audits before, each on its own page.
    const past = audits.filter((a) => a.id !== v?.id && a.id !== liveAudit?.id);
    const after: Node[] = [foot];
    if (past.length) {
      const box = el('div', 'audit-past');
      box.append(el('h3', 'audit-past-head', 'Earlier audits'));
      const ol = el('ol', 'audit-past-list');
      for (const a of past.slice(0, 8)) {
        const li = el('li', `audit-past-row status-${a.status}`);
        const link = el('a', 'audit-past-link', longDate(a.endedAt ?? a.startedAt));
        link.href = placeHref('audit', a.id);
        const n = a.findings.length;
        const what = a.status === 'done' ? (n ? `${n} ${n === 1 ? 'claim' : 'claims'} read` : 'no README to check') : `ended ${a.status}${a.endedReason ? `: ${cleanText(a.endedReason, 120)}` : ''}`;
        li.append(link, el('span', 'audit-past-what', what));
        ol.append(li);
      }
      box.append(ol);
      after.push(box);
    }
    return pageSection(
      {
        sec: 'audit',
        cls: 'district-audit',
        name: 'README against the code',
        count: aside,
        key: ['An audit reads the README at the head commit, marks each claim real, partial, missing, stubbed or broken with the file and line that show it, and proposes a job for each gap. Nothing is posted to the market until you accept it.'],
        lead,
        after,
      },
      open,
    );
  }

  // ---------------------------------------------------------------- floors earned: each pinned where it stands

  type Earned = Floor & { earned: NonNullable<Floor['earned']> };
  const earnedOf = (): Earned[] => (district?.tower.floors ?? []).filter((f): f is Earned => !!f.earned);
  const FLOOR_STATE: Record<'lit' | 'waiting' | 'scar', string> = { lit: 'lit', waiting: 'waiting on a merge', scar: 'scar' };

  function floorPins(shown: Earned[]): Map<string, { id: string; n: number }> {
    const out = new Map<string, { id: string; n: number }>();
    for (const f of shown) {
      const at = subjectKey({ kind: 'floor', repo: f.repo, floorId: f.id });
      if (opts.city?.frameOf(at)) out.set(f.id, { id: `floor:${f.id}`, n: out.size + 1 });
    }
    return out;
  }

  function floorsSection(shown: Earned[], pins: Map<string, { id: string; n: number }>): HTMLElement {
    const earned = earnedOf();
    const founding = (district?.tower.floors.length ?? 0) - earned.length;
    const names = new Map(firms.map((f) => [f.id, cleanText(f.name, 60)] as const));
    const rows: PageRow[] = shown.map((f) => {
      const when = el('time', 'fp-meta-when', shortDate(f.at));
      when.dateTime = f.at;
      return {
        cls: `dfloor ${f.earned.state}`,
        data: { floor: f.id },
        pin: pins.get(f.id) ?? null,
        meta: [el('span', 'fp-meta-k', names.get(f.earned.firmId) ?? cleanText(f.earned.firmId, 40)), when],
        title: cleanText(f.title, 140),
        href: placeHref('job', f.earned.jobId),
        linkCls: 'dfloor-title',
        reads: [{ v: FLOOR_STATE[f.earned.state], tone: f.earned.state === 'scar' ? 'fail' : f.earned.state === 'waiting' ? 'warn' : 'ok' }],
        why: [],
      };
    });
    const lit = earned.filter((f) => f.earned.state === 'lit').length;
    return pageSection(
      {
        sec: 'floors',
        cls: 'district-floors',
        name: 'Floors earned',
        count: earned.length ? `${earned.length} built, ${lit} lit, above ${plural(founding, 'founding floor')}` : 'none yet',
        key: ['Each job merged here adds a floor above its history, lit once its pull request merges; a failed inspection leaves a scar. Each floor that stands is pinned in the city.'],
        rows,
        after: rows.length ? [] : [empty('None yet. Each job merged here adds a floor above its history.')],
      },
      open,
    );
  }

  // ---------------------------------------------------------------- autonomy and the arena (Phase 4 Task 31)

  const autonomyCount = el('span', '');
  const grants = grantsBlock({ where: 'district', changed: () => read() });
  const autonomySec = pageSection(
    { sec: 'autonomy', cls: 'district-autonomy', name: 'Autonomy', count: autonomyCount, key: ['What the Institute asks to do here by itself, kind by kind, once its master agrees with you. A grant lets it act without asking; Settings holds every pair.'], lead: [grants.el] },
    open,
  );
  autonomySec.hidden = true;

  /** Why the school has asked nothing here, in the engine's terms (ruling 17). */
  function noAsk(r: Repo, v: SchoolView): string {
    if (isBeagle(r.fullName)) return `${r.fullName} is never asked about: Palimpsest imports it as a library.`;
    if (!v.settings.enabled) return 'The Institute is off, so it asks for no autonomy here.';
    if (!r.market) return 'Nothing asked. The Institute asks for autonomy only on a market-on repo, and the market here is off.';
    const missing = [r.checks?.test ? null : 'test', r.checks?.build ? null : 'build'].filter(Boolean);
    if (missing.length) return `Nothing asked. The Institute asks for autonomy only on a repo with a test and a build command, and this one has no ${missing.join(' or ')} command.`;
    if (r.halted) return 'Nothing asked while the repo is halted.';
    return 'Nothing asked yet. The Institute asks once the master has agreed with you on 50 decisions of a kind at 95%, and on its last ten here.';
  }

  function fillAutonomy(r: Repo): void {
    autonomySec.hidden = !r.connected || !school;
    if (!school) return;
    const mine = school.grants.filter((g) => g.repo === r.fullName);
    autonomyCount.textContent = mine.length ? grantsAside(mine) : 'none asked';
    grants.set({ grants: mine, agreements: school.grantAgreements ?? [], repo: r.fullName }, noAsk(r, school));
  }

  type ArenaKind = 'planted' | 'past';
  const ARENA_KINDS: Array<[ArenaKind, string, string]> = [
    ['planted', 'Planted bugs', 'small faults set in its code, each one its own tests must catch'],
    ['past', 'Its past changes', 'your verified changes here, each one its tests failed before and passed after'],
  ];
  let arenaKind: ArenaKind = 'planted';
  let arenaAsked: { kind: ArenaKind; at: number } | null = null;
  let arenaBusy = false;
  let arenaError = '';

  const arenaCountEl = el('span', '');
  const arenaList = el('ol', 'fp-rows darena-list');
  const buildRow = el('div', 'darena-build');
  const kindGroup = osRadios<ArenaKind>(
    'Built from',
    ARENA_KINDS.map(([k, name]) => ({ value: k, text: name })),
    'planted',
    (k) => {
      arenaKind = k;
      arenaError = '';
      render();
    },
    'darena-kinds',
  );
  for (const b of kindGroup.root.querySelectorAll<HTMLElement>('[role="radio"]')) {
    b.classList.add('darena-kind');
    b.dataset.kind = b.dataset.value ?? '';
  }
  const kindWhat = el('p', 'darena-what');
  const buildWhy = el('p', 'darena-why');
  buildWhy.id = 'district-why-arena';
  buildWhy.setAttribute('aria-live', 'polite');
  const buildMain = el('div', 'darena-main');
  buildMain.append(kindGroup.root, kindWhat, buildWhy);
  const buildBtn = key('Build an arena', 'spend', 'darena-go', () => void buildArena());
  buildBtn.setAttribute('aria-describedby', buildWhy.id);
  buildRow.append(buildMain, buildBtn);
  const arenaSec = pageSection(
    { sec: 'arenas', cls: 'district-arena', name: 'Arenas', count: arenaCountEl, key: ['The Institute races its graduates and voyages on an arena built from this repo; its sealed tasks are held out of every training set. Building one spends the city’s local hours.'], lead: [arenaList, buildRow] },
    open,
  );
  arenaSec.hidden = true;

  /** Why an arena cannot be built now, in the engine's words and its order (arenas.ts build()), or null. */
  function arenaHeld(r: Repo, v: SchoolView): string | null {
    if (v.trains.some((t) => t.kind === 'eval' && (t.status === 'running' || t.status === 'waiting'))) return RACE_REFUSAL;
    const w = arenaRefusal(r, v.settings.enabled);
    if (w) return w;
    const building = v.arenas.find((a) => a.status === 'building');
    if (building) return `An arena is already being built (${building.repo})`;
    return null;
  }

  async function buildArena(): Promise<void> {
    const r = repo;
    if (!r || !school || arenaBusy || arenaHeld(r, school)) return;
    arenaBusy = true;
    arenaError = '';
    render();
    try {
      await api.buildArena(r.fullName, arenaKind);
      arenaAsked = { kind: arenaKind, at: Date.now() };
    } catch (err) {
      arenaError = refusal('Building an arena', err);
    } finally {
      arenaBusy = false;
      render();
      read();
    }
  }

  const ARENA_WORD: Record<ArenaKind, string> = { planted: 'of planted bugs', past: 'of its past changes' };
  const ARENA_TONE: Record<string, 'ok' | 'warn' | 'fail' | 'quiet' | undefined> = { building: 'warn', paused: 'warn', ready: 'ok', failed: 'fail', spent: 'quiet' };

  function fillArena(r: Repo): void {
    const v = school;
    arenaSec.hidden = !r.connected || !v;
    if (!v) return;
    const mine = v.arenas.filter((a) => a.repo === r.fullName);
    arenaCountEl.textContent = mine.length ? plural(mine.length, 'arena') : 'none built';
    drawIn(arenaList, JSON.stringify(mine), () =>
      mine.map((a) => {
        const t = a.tasks;
        const count = `${arenaCount(a)}.`;
        const facts = a.status === 'failed' || a.status === 'paused' ? `${count}${a.reason ? ` ${cleanText(a.reason, 300).replace(/\.?$/, '.')}` : ''}` : a.status === 'building' ? count : `${count} ${t.breeding} breeding, ${t.race} race and ${t.sealed} sealed tasks; ${sealedLine(a)}.`;
        const when = el('time', 'fp-meta-when', `built ${shortDate(a.builtAt)}`);
        when.dateTime = a.builtAt;
        const li = pageRow({ cls: `darena status-${a.status}`, data: { arena: a.id }, meta: [when], title: `An arena ${ARENA_WORD[a.kind]}`, href: placeHref('school', 'arenas'), linkCls: 'darena-name', reads: [{ v: a.status, tone: ARENA_TONE[a.status] }], why: [] });
        li.append(el('p', 'darena-line', facts));
        return li;
      }),
    );
    arenaList.hidden = mine.length === 0;
    kindGroup.set(arenaKind);
    kindWhat.textContent = `${ARENA_KINDS.find(([k]) => k === arenaKind)?.[2] ?? ''}.`.replace(/^./, (c) => c.toUpperCase());
    const held = arenaHeld(r, v);
    // A build he asked for that the engine turned away as it started (a race begun meanwhile), newer than his ask.
    const refused = v.arenaRefusals.find((x) => x.repo === r.fullName && (!arenaAsked || Date.parse(x.at) >= arenaAsked.at - 2000));
    const pending = arenaAsked && !refused && !mine.some((a) => Date.parse(a.builtAt) >= arenaAsked!.at - 2000);
    if (held) {
      buildBtn.setAttribute('aria-disabled', 'true');
      buildWhy.textContent = `${held.replace(/\.?$/, '.')}`;
    } else {
      buildBtn.removeAttribute('aria-disabled');
      buildWhy.textContent = arenaError || (pending ? `Asked ${ago(arenaAsked!.at)}: an arena ${ARENA_WORD[arenaAsked!.kind]} is being built. The Institute's page follows it.` : refused ? `Refused ${ago(Date.parse(refused.at))}: ${cleanText(refused.reason, 300).replace(/\.?$/, '.')}` : '');
    }
    buildRow.classList.toggle('held', held !== null);
    buildBtn.disabled = arenaBusy;
    buildRow.setAttribute('aria-busy', String(arenaBusy));
  }

  // ---------------------------------------------------------------- the page's order

  const parts = {
    halt: el('div', 'fp-slot'),
    lessons: el('div', 'fp-slot'),
    audit: el('div', 'fp-slot'),
    jobs: el('div', 'fp-slot'),
    floors: el('div', 'fp-slot'),
    network: el('div', 'fp-slot'),
  };
  body.append(trouble, switchesSec, parts.halt, parts.lessons, checksSec, parts.audit, parts.jobs, parts.floors, autonomySec, arenaSec, parts.network);
  switchesSec.hidden = true;
  checksSec.hidden = true;

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!fullName) return;
    const [owner, name] = fullName.split('/');
    page.setTrail([
      ['Repos', placeHref('repos')],
      [name ?? fullName, null],
    ]);
    const short = shortName(fullName);
    if (title.textContent !== short) title.textContent = short;
    slim.title.textContent = short;
    const r = repo;
    switchesSec.hidden = !r;
    if (!r) {
      checksSec.hidden = true;
      autonomySec.hidden = true;
      arenaSec.hidden = true;
      title.title = '';
      for (const host of [reads, keys, facts, ...Object.values(parts)]) forget(host);
      drawTower([], null);
      page.setTargets([]);
      return;
    }
    title.title = r.description ? cleanText(r.description, 200).replace(/\.?$/, '.') : '';
    const floors = district?.tower.floors ?? [];
    const now = Date.now();
    const figs = districtReadouts(r, district ? floors.length : null, now);
    drawIn(reads, JSON.stringify(figs), () => [readoutRow(figs)]);
    drawIn(keys, JSON.stringify([fullName]), () => {
      const gh = outLink('district-github', 'Open on GitHub', `https://github.com/${fullName}`);
      gh.replaceChildren(el('span', 'os-key-label', 'Open on GitHub'));
      gh.dataset.focus = 'github';
      weighKey(gh, 'look');
      return [gh];
    });
    const factWords = [cleanText(owner ?? '', 60), r.language ? cleanText(r.language, 40) : '', `${ROOT_NAMES[r.root]} root`, r.private ? 'private' : '', r.defaultBranch ? `on ${cleanText(r.defaultBranch, 60)}` : ''].filter(Boolean);
    drawIn(facts, JSON.stringify(factWords), () => factWords.map((w) => el('span', 'rp-fact', w)));
    slim.figs.textContent = figs.map((f) => (f.k ? `${f.v} ${f.k}` : f.v)).join('   ');
    drawTower(floors, r);

    fillSwitches(r, floors.length);
    fillChecks(r);
    fillAutonomy(r);
    fillArena(r);
    const on = r.connected;
    drawIn(parts.network, on ? JSON.stringify(r.checks?.ecosystems ?? []) : 'off', () => (on ? [networkSection(r)] : []));
    drawIn(parts.halt, on ? JSON.stringify([r.halted, r.strikes, Math.floor(now / 60_000)]) : 'off', () => (on ? [haltSection(r)] : []));
    const lessons = lessonLines(r);
    drawIn(parts.lessons, lessons.length ? JSON.stringify(lessons) : 'none', () => (lessons.length ? [lessonsSection(lessons)] : []));
    drawIn(parts.audit, on ? JSON.stringify([audits.map((a) => [a.id, a.status, a.waitingReason]), shownAudit, liveAudit, jobs.map((j) => [j.id, j.status, j.key]), [...auditBusy], [...auditErrors], firms.length]) : 'off', () => (on ? [auditSection()] : []));
    drawIn(parts.jobs, on ? JSON.stringify([jobs.map((j) => [j.id, j.status, j.title, j.tier, j.value]), r.market, r.label, [...auditErrors]]) : 'off', () => (on ? [jobsSection(r)] : []));
    const shown = [...earnedOf()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, FLOORS_SHOWN);
    const pins = floorPins(shown);
    drawIn(parts.floors, on ? JSON.stringify([shown.map((f) => [f.id, f.earned.state, f.title]), [...pins], firms.length]) : 'off', () => (on ? [floorsSection(shown, pins)] : []));

    // The pins: each earned floor that stands, then the page's subject, its district, locked while no row is.
    const targets: PinTarget[] = shown
      .filter((f) => pins.has(f.id))
      .map((f) => ({
        id: pins.get(f.id)!.id,
        n: pins.get(f.id)!.n,
        at: subjectKey({ kind: 'floor', repo: f.repo, floorId: f.id }),
        name: cleanText(f.title, 60),
        figure: FLOOR_STATE[f.earned.state],
        tone: f.earned.state === 'scar' ? ('fail' as const) : f.earned.state === 'waiting' ? ('warn' as const) : ('ok' as const),
      }));
    page.setSubject(on ? subjectKey({ kind: 'repo', repo: r.fullName }) : null, { name: short, figure: repoPinFigure(r, district ? floors.length : null) });
    page.setTargets(targets);
    page.setStream(districtStream(r, district ? floors.length : null, now));
  }

  return {
    show(name) {
      const changed = name !== fullName;
      fullName = name;
      if (changed) {
        repo = null;
        jobs = [];
        district = null;
        audits = [];
        shownAudit = null;
        liveAudit = null;
        auditBusy.clear();
        auditErrors.clear();
        why.clear();
        trouble.hidden = true;
        for (const host of [reads, keys, facts, ...Object.values(parts)]) forget(host);
        switchesSec.hidden = true;
        checksSec.hidden = true;
        school = null;
        arenaAsked = null;
        arenaError = '';
        arenaKind = 'planted';
        autonomySec.hidden = true;
        arenaSec.hidden = true;
        drawTower([], null);
        page.setSubject(null);
        page.setTargets([]);
        body.scrollTop = 0;
      }
      page.show();
      unlisten ??= opts.listen(onEvent);
      read();
    },
    hide() {
      page.hide();
      unlisten?.();
      unlisten = null;
    },
  };
}
