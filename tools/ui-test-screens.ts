/**
 * The screens' checks the end-to-end run takes outside the city (Phase 5
 * Task 0, moved unchanged from tools/ui-test.ts so the screens track never
 * edits that file): the Mac app's splash, the Repos screen against a fake
 * GitHub, a plot given back to the city when its repo goes, Settings
 * against a temp claude settings file, and every screen once more by its
 * address, and the command palette (Phase 5). tools/ui-test.ts hands over its check, its shots folder and its
 * viewport through screensHarness() before it calls any of them.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Browser, Page, Request } from 'playwright';

import type { District, FirmView, Repo } from '../shared/types.js';
import { SAMPLE, SAMPLE_OTHERS, SAMPLE_UNREADABLE } from './sample.js';

type Check = (ok: boolean, what: string) => void;

/** What the run hands over: its check, its shots folder, its viewport, and a switch for requests aborted on purpose. */
export interface ScreensHarness {
  check: Check;
  shots: string;
  viewport: { width: number; height: number };
  /** True while a check aborts requests on purpose: the browser's own "Failed to load resource" line is then expected. */
  aborting(on: boolean): void;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BEARING = { x: 0.63, z: 0.78 };
let check: Check = () => {
  throw new Error('ui-test-screens: screensHarness() was not called');
};
let SHOTS = '';
let VIEWPORT = { width: 1600, height: 940 };
let aborting: (on: boolean) => void = () => {};

export function screensHarness(h: ScreensHarness): void {
  check = h.check;
  SHOTS = h.shots;
  VIEWPORT = h.viewport;
  aborting = h.aborting;
}

/** The debug handle's fields these checks read. */
interface Debug {
  districts: number;
  sites: number;
  plots(): { plazas: number; buildings: number };
  rebuilding(): number;
}

function debug<T>(page: Page, read: (d: Debug) => T): Promise<T> {
  return page.evaluate(`(${read.toString()})(window.__palimpsest)`) as Promise<T>;
}

const cityOf = (page: Page): Promise<District[]> =>
  page.evaluate(() => fetch('/api/city').then((r) => r.json())) as Promise<District[]>;

async function setView(page: Page, eye: number[], target: number[]): Promise<void> {
  await page.evaluate(([e, t]) => {
    (window as unknown as { __palimpsest: { view(e: number[], t: number[]): void } }).__palimpsest.view(e, t);
  }, [eye, target]);
  await page.waitForTimeout(900);
}

// ---------------------------------------------------------------- a fake GitHub

/** Repos the fake gh can see: the sample districts plus a few that are not in the city yet. All fictional. */
const AVAILABLE = [...SAMPLE.map((s) => ({ fullName: s.fullName })), ...SAMPLE_OTHERS];
const UNREADABLE = SAMPLE_UNREADABLE;

// ---------------------------------------------------------------- the Repos contract

/** One write the Repos screen made: its method, its path and its JSON body ({} when it sent none). */
export interface ReposCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

/**
 * The Repos screen's action contract (screens redesign stage 4, Tasks 7 and
 * 8): the writes its ui-test clicks make, in order, recorded from the screen
 * before the rebuild. Two keys: `screens` (reposChecks below) and `market`
 * (the Repos part of tools/ui-test-market.ts). A repo's path names it by
 * owner and name, the same every run, and no body carries an id or a time,
 * so the calls are kept whole. A key is written when it is missing, or with
 * REPOS_ACT_CALLS=record; otherwise the run's calls must deep-equal it.
 */
export const REPOS_ACT_CALLS = join(ROOT, 'tools', 'fixtures', 'repos-act-calls.json');

/** Collects the writes a page sends to /api/repos and /api/jobs, by listening to its requests, not by asking the page. */
export function reposRecorder(page: Page): { calls: ReposCall[]; stop: () => void } {
  const calls: ReposCall[] = [];
  const on = (r: Request): void => {
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method())) return;
    const path = new URL(r.url()).pathname;
    if (!/^\/api\/(repos|jobs)(\/|$)/.test(path)) return;
    let body: Record<string, unknown> = {};
    try {
      body = (r.postDataJSON() as Record<string, unknown> | null) ?? {};
    } catch {
      body = { unread: r.postData() };
    }
    calls.push({ method: r.method(), path, body });
  };
  page.on('request', on);
  return { calls, stop: () => page.off('request', on) };
}

/**
 * Holds one key's calls to what the script meant to send, and to the
 * contract: written when the key is missing or REPOS_ACT_CALLS=record, else
 * deep-equalled. A copy goes to the shots folder each run.
 */
export function holdReposContract(key: 'screens' | 'market', made: ReposCall[], meant: ReposCall[], hold: Check, shots: string): void {
  hold(JSON.stringify(made) === JSON.stringify(meant), `every Repos click made exactly its write, in order (${key}: ${made.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`).join(', ')})`);
  writeFileSync(join(shots, `repos-act-calls-${key}.json`), `${JSON.stringify(made, null, 2)}\n`);
  const all = (existsSync(REPOS_ACT_CALLS) ? JSON.parse(readFileSync(REPOS_ACT_CALLS, 'utf8')) : {}) as Record<string, ReposCall[]>;
  if (!(key in all) || process.env.REPOS_ACT_CALLS === 'record') {
    all[key] = made;
    mkdirSync(dirname(REPOS_ACT_CALLS), { recursive: true });
    writeFileSync(REPOS_ACT_CALLS, `${JSON.stringify({ screens: all.screens, market: all.market }, null, 2)}\n`);
    hold(made.length > 0, `the Repos screen's writes are recorded as the contract (${key}, ${made.length} calls)`);
  } else {
    hold(JSON.stringify(made) === JSON.stringify(all[key]), `the Repos screen's writes are main's contract (${key}: ${made.length} against ${all[key].length})`);
  }
}

// ---------------------------------------------------------------- the detail pages' contracts

/**
 * The detail pages' action contracts (screens redesign stage 5, Task 14): the writes each page's ui-test steps
 * send, in order, recorded from main's pages before Part B rebuilds them. One file a page, one key a script:
 * job-page-act-calls.json and run-act-calls.json (`detail`, tools/ui-test-detail.ts), district-act-calls.json
 * (`market`, the district part of tools/ui-test-market.ts; `audit`, the district part of tools/ui-test-audit.ts;
 * `autonomy`, the district part of autonomyChecks). A job's, run's or audit's id differs from run to run, so the
 * path segment after /api/jobs/, /api/runs/ or /api/audits/ is starred; the run also checks the exact paths
 * against what it meant. A key is written when it is missing, or with PAGES_ACT_CALLS=record; otherwise the run's
 * calls must deep-equal it.
 */
export type PageContract = 'job-page' | 'run' | 'district' | 'audit';
export const pageActCalls = (p: PageContract): string => join(ROOT, 'tools', 'fixtures', `${p}-act-calls.json`);

export const pageCallShape = (c: ReposCall): ReposCall => ({ method: c.method, path: c.path.replace(/^\/api\/(jobs|runs|audits)\/[^/]+/, '/api/$1/*'), body: c.body });

/**
 * Collects every write (any method but GET, HEAD and OPTIONS) the page sends to the engine, by listening to its
 * requests, under the name `at` last gave; with no name (null) nothing is kept, so the script's own fetches between
 * the steps (its clean-ups) stay out. A name no step sends under is a GET-only check: its list must stay empty.
 */
export function pagesRecorder(page: Page): { calls: Record<string, ReposCall[]>; at: (where: string | null) => void; stop: () => void } {
  const calls: Record<string, ReposCall[]> = {};
  let where: string | null = null;
  const on = (r: Request): void => {
    if (where === null || ['GET', 'HEAD', 'OPTIONS'].includes(r.method())) return;
    const path = new URL(r.url()).pathname;
    if (!path.startsWith('/api/')) return;
    let body: Record<string, unknown> = {};
    try {
      body = (r.postDataJSON() as Record<string, unknown> | null) ?? {};
    } catch {
      body = { unread: r.postData() };
    }
    (calls[where] ??= []).push({ method: r.method(), path, body });
  };
  page.on('request', on);
  return {
    calls,
    at: (w) => {
      where = w;
      if (w !== null) calls[w] ??= [];
    },
    stop: () => page.off('request', on),
  };
}

/** Holds one page's calls under one key to what the script meant, and to the page's contract file (pageActCalls). */
export function holdPageContract(p: PageContract, key: string, made: ReposCall[], meant: ReposCall[], hold: Check, shots: string): void {
  const line = (cs: ReposCall[]): string => cs.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`).join(', ');
  const same = JSON.stringify(made) === JSON.stringify(meant);
  const name = { 'job-page': 'job page', run: 'run page', district: 'district page', audit: 'audit page' }[p];
  hold(same, `every ${name} step made exactly its write, in order (${key}: ${line(made)}${same ? '' : `; meant ${line(meant)}`})`);
  const shape = made.map(pageCallShape);
  writeFileSync(join(shots, `${p}-act-calls-${key}.json`), `${JSON.stringify(shape, null, 2)}\n`);
  const file = pageActCalls(p);
  const all = (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}) as Record<string, ReposCall[]>;
  if (!(key in all) || process.env.PAGES_ACT_CALLS === 'record') {
    all[key] = shape;
    mkdirSync(dirname(file), { recursive: true });
    const order = ['detail', 'market', 'audit', 'autonomy'];
    const sorted = Object.fromEntries(Object.keys(all).sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((k) => [k, all[k]]));
    writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
    hold(shape.length > 0, `the ${name}'s writes are recorded as the contract (${key}, ${shape.length} calls)`);
  } else {
    hold(JSON.stringify(shape) === JSON.stringify(all[key]), `the ${name}'s writes are main's contract (${key}: ${shape.length} against ${all[key].length})`);
  }
}

// ---------------------------------------------------------------- the Settings contract

/** One write the Settings screen made: its method, its path and its JSON body ({} when it sent none). */
export interface SettingsCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

/** The fixture's keys: one per script that writes from Settings (preflight F6 adds the market's). */
export type SettingsContractKey = 'settings' | 'school' | 'autonomy' | 'market';

/**
 * Settings' action contract (screens redesign stage 5, Task 9): every write
 * the Settings screen sends in its ui-test scripts, in order, recorded from
 * the old screen before Task 11 rebuilds it. Four keys: `settings`
 * (settingsChecks below), `school` (schoolSettingsChecks), `autonomy` (the
 * Settings part of autonomyChecks) and `market` (the Settings part of
 * tools/ui-test-market.ts). An API key in a body is kept as its shape only,
 * never as the key. A key is written when it is missing, or with
 * SETTINGS_ACT_CALLS=record; otherwise the run's calls must deep-equal it.
 */
export const SETTINGS_ACT_CALLS = join(ROOT, 'tools', 'fixtures', 'settings-act-calls.json');

/** What a key stored from the page reads as in the contract. */
export const KEY_SHAPE = '(the key as typed)';

/**
 * Collects every write (any method but GET, HEAD and OPTIONS) the page sends to the engine, by listening to its
 * requests. `without` runs a step whose writes are not part of the contract (the rapid flips, which latestWins
 * coalesces by timing), and keeps them apart for the step to count.
 */
export function settingsRecorder(page: Page): { calls: SettingsCall[]; stop: () => void; without: (step: () => Promise<void>) => Promise<SettingsCall[]> } {
  const calls: SettingsCall[] = [];
  let aside: SettingsCall[] | null = null;
  const on = (r: Request): void => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(r.method())) return;
    const path = new URL(r.url()).pathname;
    if (!path.startsWith('/api/')) return;
    let body: Record<string, unknown> = {};
    try {
      body = (r.postDataJSON() as Record<string, unknown> | null) ?? {};
    } catch {
      body = { unread: r.postData() };
    }
    if (typeof body.key === 'string') body = { ...body, key: KEY_SHAPE };
    (aside ?? calls).push({ method: r.method(), path, body });
  };
  page.on('request', on);
  return {
    calls,
    stop: () => page.off('request', on),
    async without(step) {
      const mine: SettingsCall[] = [];
      aside = mine;
      try {
        await step();
      } finally {
        aside = null;
      }
      return mine;
    },
  };
}

/**
 * Runs `act` and waits for the engine's answer to the write it sends (`method` on a path `path` matches), so each
 * recorded step lands before the next and the order is fixed. True when the answer came.
 */
export async function answered(page: Page, method: string, path: RegExp, act: () => Promise<unknown>, timeout = 6000): Promise<boolean> {
  const done = page.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname), { timeout }).then(
    () => true,
    () => false,
  );
  await act();
  return done;
}

/**
 * Holds one key's calls to what the script meant to send, and to the contract: written when the key is missing or
 * SETTINGS_ACT_CALLS=record, else deep-equalled. A copy goes to the shots folder each run.
 */
export function holdSettingsContract(key: SettingsContractKey, made: SettingsCall[], meant: SettingsCall[], hold: Check, shots: string): void {
  const line = (cs: SettingsCall[]): string => cs.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`).join(', ');
  hold(JSON.stringify(made) === JSON.stringify(meant), `every Settings step made exactly its write, in order (${key}: ${line(made)}${JSON.stringify(made) === JSON.stringify(meant) ? '' : `; meant ${line(meant)}`})`);
  writeFileSync(join(shots, `settings-act-calls-${key}.json`), `${JSON.stringify(made, null, 2)}\n`);
  const all = (existsSync(SETTINGS_ACT_CALLS) ? JSON.parse(readFileSync(SETTINGS_ACT_CALLS, 'utf8')) : {}) as Partial<Record<SettingsContractKey, SettingsCall[]>>;
  const held = all[key];
  if (!held || process.env.SETTINGS_ACT_CALLS === 'record') {
    all[key] = made;
    mkdirSync(dirname(SETTINGS_ACT_CALLS), { recursive: true });
    writeFileSync(SETTINGS_ACT_CALLS, `${JSON.stringify({ settings: all.settings, school: all.school, autonomy: all.autonomy, market: all.market }, null, 2)}\n`);
    hold(made.length > 0, `the Settings screen's writes are recorded as the contract (${key}, ${made.length} calls)`);
  } else {
    hold(JSON.stringify(made) === JSON.stringify(held), `the Settings screen's writes are main's contract (${key}: ${made.length} against ${held.length})`);
  }
}

/** The controls Settings always draws, shown or held; the four moves on a pair stand only while a pair offers them. */
const SETTINGS_ALWAYS = ['apiEnabled', 'apiDaily', 'keyStore', 'keyRemove', 'hook', 'keepAwake', 'dayCapPct', 'nightCapPct', 'hardStopPct', 'claudeConcurrency', 'localConcurrency', 'bidWindowSec', 'auditOnConnect', 'pricingHints', 'auditModel', 'auditMaxCredits', 'schoolEnabled', 'schoolOther', 'schoolCredits', 'trainNow', 'stopTraining', 'downloadBase', 'quality', 'kill'];

/**
 * Each Settings control's data-weight against Task 10's table (settings-words SETTINGS_WEIGHT): every element marked
 * data-setting (its name in the table), and which of the always-drawn controls are missing (screens redesign stage 5, Task 11).
 */
export async function settingsWeights(page: Page): Promise<{ wrong: string[]; missing: string[]; seen: string[] }> {
  const { SETTINGS_WEIGHT } = await import('../app/src/ui/settings-words.js');
  const got = await page.evaluate((table: Record<string, string>) => {
    const els = [...document.querySelectorAll<HTMLElement>('.sheet.settings [data-setting]')];
    return {
      wrong: els.filter((e) => table[e.dataset.setting ?? ''] === undefined || e.dataset.weight !== table[e.dataset.setting ?? '']).map((e) => `${e.dataset.setting}=${e.dataset.weight ?? 'none'}`),
      seen: [...new Set(els.map((e) => e.dataset.setting ?? ''))],
    };
  }, SETTINGS_WEIGHT as Record<string, string>);
  return { ...got, missing: SETTINGS_ALWAYS.filter((c) => !got.seen.includes(c)) };
}

/**
 * Every element drawn in Settings whose ink, ground, edge, glow or shadow is the red, the grant's alone (Review Focus
 * 2): the grant action, the Grant and Grant it again keys, red at rest; and the two states of authority standing, the
 * API switch while on and a pair's designator while its grant stands. Answers the elements that are red but none of
 * these, and the ones that are.
 */
export async function settingsRed(page: Page): Promise<{ stray: string[]; grant: string[] }> {
  // A plain string, so the bundler's name helpers never reach the page.
  return page.evaluate(`(() => {
    // The red token (#ff5532) as the browser computes it, in rgb() or in srgb's 0 to 1 channels.
    const RED = /\\b255,\\s*85,\\s*50\\b|srgb 1 0\\.33\\d* 0\\.19\\d*/;
    const props = ['color', 'background-color', 'background-image', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'box-shadow', 'outline-color', 'fill', 'stroke', 'text-shadow', 'filter'];
    const stray = [];
    const grant = [];
    for (const e of document.querySelectorAll('.sheet.settings, .sheet.settings *')) {
      if (!e.getClientRects().length) continue;
      // The grant action (Grant and Grant it again, red at rest as the Brief's grant key is), and the two red states:
      // the API switch while on, a pair's designator while its grant stands.
      const ok = !!e.closest('.os-key.grant-move[data-weight="grant"]:is([data-move="grant"], [data-move="regrant"])') || !!e.closest('.os-switch.apikey-enable[data-weight="grant"][aria-checked="true"]') || !!e.closest('.grant-entry[data-state="granted"] .grant-entry-des');
      for (const pseudo of [null, '::before', '::after']) {
        const cs = getComputedStyle(e, pseudo);
        if (pseudo && (cs.content === 'none' || cs.content === 'normal')) continue;
        const hit = props.find((p) => RED.test(cs.getPropertyValue(p)));
        if (!hit) continue;
        (ok ? grant : stray).push(e.tagName.toLowerCase() + '.' + [...e.classList].join('.') + (pseudo || '') + ' ' + hit);
        break;
      }
    }
    return { stray: [...new Set(stray)], grant: [...new Set(grant)] };
  })()`);
}

/** Every element drawn in Settings set in IBM Plex or Newsreader, which leave this screen (Task 11): none, or their names. */
export async function settingsOldFaces(page: Page): Promise<string[]> {
  return page.evaluate(`(() => {
    const out = [];
    for (const e of document.querySelectorAll('.sheet.settings, .sheet.settings *')) {
      if (!e.getClientRects().length || !(e.textContent || '').trim()) continue;
      if (/plex|newsreader/i.test(getComputedStyle(e).fontFamily)) out.push(e.tagName.toLowerCase() + '.' + [...e.classList].join('.'));
    }
    return [...new Set(out)];
  })()`);
}

// ---------------------------------------------------------------- repos

const rowSel = (fullName: string): string => `.repo-row[data-repo="${fullName}"]`;

async function within(page: Page, ms: number, ok: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await ok().catch(() => false)) return true;
    await page.waitForTimeout(80);
  }
  return false;
}

/** A row's readouts as "figure key" words, in order (os/readout.ts: each figure and its key are spans side by side). */
async function readoutsOf(page: Page, fullName: string): Promise<string[]> {
  return page
    .locator(`${rowSel(fullName)} .repo-status .os-readout`)
    .evaluateAll((cells) => cells.map((c) => [...c.children].map((n) => n.textContent ?? '').join(' ').trim()))
    .catch(() => [] as string[]);
}

async function waitStatus(page: Page, fullName: string, want: string, seen: Set<string>, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await page.locator(rowSel(fullName)).getAttribute('data-status').catch(() => null);
    if (st) seen.add(st);
    if (st === want) return true;
    await page.waitForTimeout(60);
  }
  return false;
}

export async function reposChecks(page: Page): Promise<void> {
  // Every write the script's clicks make, and the ones it means to make, in order (the Repos contract, Task 7).
  const recorder = reposRecorder(page);
  const meant: ReposCall[] = [];
  const mean = (method: string, fullName: string, action: string | null, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path: `/api/repos/${fullName}${action ? `/${action}` : ''}`, body });
  };
  try {
    await reposScreenChecks(page, mean);
    await page.waitForTimeout(300);
    recorder.stop();
    holdReposContract('screens', recorder.calls, meant, check, SHOTS);
  } finally {
    recorder.stop();
  }
}

/**
 * The engine refuses push mode (a 409 with its reason) on a repo the screen itself would allow: the reason stands
 * beside the switch as the switch's description, the switch goes back off, and nothing is stored (Task 8 ruling). The
 * PATCH is answered by a stub, so the engine is never asked; it runs past the recorded span of the market's part of
 * the Repos checks (ui-test-market.ts), where a repo carries both commands, so the contract is untouched. Returns
 * how many 409s it provoked, for the caller to excuse from the console check.
 */
export async function pushRefusedByEngine(page: Page, hold: Check, shots: string): Promise<number> {
  const check = hold;
  const repos = (await page.evaluate(() => fetch('/api/repos').then((r) => r.json()))) as Repo[];
  const open = repos.find((r) => r.connected && r.status === 'ready' && !r.pushMode && r.checks?.test && r.checks?.build);
  check(!!open, `a connected repo can take push mode for the engine's refusal (${open?.fullName ?? 'none'})`);
  if (!open) return 0;
  const reason = 'Push mode is refused here: the engine says the build command failed on main.';
  const at = `**/api/repos/${open.fullName}`;
  let asked = 0;
  await page.route(at, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    asked++;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: reason }) });
  });
  try {
    await page.locator('.runhead a[data-route="repos"]').click();
    const sw = page.locator(`${rowSel(open.fullName)} [role="switch"].push`);
    await sw.waitFor({ timeout: 8000 });
    await sw.scrollIntoViewIfNeeded();
    await sw.click();
    const said = await within(page, 4000, async () => ((await page.locator(`${rowSel(open.fullName)} .repo-push-why`).textContent()) ?? '').trim() === reason);
    const describedBy = (await sw.getAttribute('aria-describedby')) ?? '';
    const described = describedBy !== '' && ((await page.locator(`[id="${describedBy}"]`).textContent()) ?? '').trim() === reason;
    check(asked === 1 && said && described, `the engine's 409 reason for push mode stands beside the switch as its description (${asked} asked)`);
    check(await within(page, 4000, async () => (await sw.getAttribute('aria-checked')) === 'false'), 'and the switch goes back off');
    const after = ((await page.evaluate(() => fetch('/api/repos').then((r) => r.json()))) as Repo[]).find((r) => r.fullName === open.fullName);
    check(after?.pushMode === false, 'and push mode is not stored');
    await page.screenshot({ path: join(shots, 'repos-push-refused.png') });
  } finally {
    await page.unroute(at);
  }
  // Each stubbed refusal shows in the console as a failed 409; the caller excuses that many.
  return asked;
}

async function reposScreenChecks(page: Page, mean: (method: string, fullName: string, action: string | null, body?: Record<string, unknown>) => void): Promise<void> {
  await page.locator('.runhead a[data-route="repos"]').click();
  const shown = await page
    .waitForSelector(`${rowSel('marlow/tidepool-notes')}`, { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check(shown, 'the Repos screen lists every repo gh can see');
  if (!shown) return;
  let listed = 0;
  for (const a of AVAILABLE) listed += await page.locator(rowSel(a.fullName)).count();
  check(listed === AVAILABLE.length, `every available repo has one row (${listed} of ${AVAILABLE.length})`);
  // A connected repo gh no longer lists (the site from the scaffold check) still stands under "In the city".
  check((await page.locator(rowSel('wren/new-site')).count()) === 1, 'a connected repo outside the gh list is still listed');
  check(
    (await page.locator(`${rowSel('orrery/brass-gears')} .repo-private`).textContent())?.trim() === 'private',
    'a private repo carries the word private',
  );
  check((await page.locator(`${rowSel('quill/marginalia')} .repo-private`).count()) === 0, 'a public repo carries no private marker');
  check(
    (await page.locator(`${rowSel('quill/marginalia')} [role="switch"].connect`).getAttribute('aria-checked')) === 'false',
    'an unconnected repo is off by default',
  );
  // Screens redesign stage 4 Task 8: the screen stands on the screens' shell, its title then its figures.
  check(((await page.locator('.sheet.repos .sheet-title').textContent()) ?? '').trim() === 'Repos', 'the screen is titled Repos');
  const figLabels = await page.locator('.sheet.repos .repos-figs .os-label').allTextContents();
  check(figLabels.length === 4 && /^In the city(, of \d+)?$/.test(figLabels[0]) && figLabels.slice(1).join('|') === 'Market on|Push on|Halted', `the head's figures: in the city, market on, push on, halted (${figLabels.join(', ')})`);
  check((await page.locator('.sheet.repos .os-field .repos-search').count()) === 1, 'Find is a field of the screens');
  // An unconnected repo is quiet: its name, its language and its Connect switch, its description only on hover or focus.
  const quiet = page.locator(rowSel('quill/marginalia'));
  check((await quiet.locator('[role="switch"]').count()) === 1, 'an unconnected repo has its Connect switch alone');
  const descShown = async (): Promise<number> => Number(await quiet.locator('.repo-desc').evaluate((d) => getComputedStyle(d).opacity).catch(() => '1'));
  check((await descShown()) < 0.1, 'and its description waits for a hover');
  await quiet.hover();
  await page.waitForTimeout(350);
  check((await descShown()) > 0.9, 'and shows on hover');
  await page.mouse.move(5, 5);
  // The weights: Connect and Market decide, Push mode is the grant (red only while on).
  // (No named function inside the page: tsx's __name helper is absent there.)
  const weights = await page.evaluate(() => {
    const out: Record<string, string[]> = {};
    for (const k of ['connect', 'market', 'push']) out[k] = [...new Set([...document.querySelectorAll<HTMLElement>(`.sheet.repos [role="switch"].${k}`)].map((b) => b.dataset.weight ?? ''))];
    return out;
  });
  check(weights.connect.join() === 'decide' && weights.market.join() === 'decide' && weights.push.join() === 'grant', `Connect and Market decide, Push is the grant (${JSON.stringify(weights)})`);
  // The switches of every connected repo stand in one column, so the city's settings read down a single line.
  const columns = await page.evaluate(() => {
    const out: Record<string, number[]> = {};
    for (const k of ['connect', 'market', 'push']) out[k] = [...new Set([...document.querySelectorAll<HTMLElement>(`.sheet.repos .repo-row.on [role="switch"].${k}`)].map((b) => Math.round(b.getBoundingClientRect().left)))];
    return out;
  });
  check(columns.connect.length === 1 && columns.connect[0] === columns.market[0] && columns.market.length === 1 && columns.push.length === 1 && columns.push[0] === columns.connect[0], `every connected repo's switches stand in one column (${JSON.stringify(columns)})`);
  // Every connected repo standing in the city is pinned on its district, by the Repos screen's own pins.
  const pinned = await page.evaluate(async () => {
    const repos = (await fetch('/api/repos').then((r) => r.json())) as Array<{ fullName: string; connected: boolean }>;
    const city = (await fetch('/api/city').then((r) => r.json())) as Array<{ repo: string }>;
    const want = repos.filter((r) => r.connected && city.some((d) => d.repo === r.fullName)).map((r) => `repo:${r.fullName}`);
    const layer = [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden])')];
    const pins = layer.flatMap((l) => [...l.querySelectorAll<HTMLElement>('.os-pin')]).filter((p) => !p.classList.contains('quiet')).map((p) => p.dataset.at ?? '');
    const rows = [...document.querySelectorAll<HTMLElement>('.sheet.repos .repo-row[data-target]')].map((r) => r.dataset.target);
    return { want, pins, rows, layers: layer.length, connected: repos.filter((r) => r.connected).length };
  });
  check(pinned.layers === 1 && pinned.want.length > 0 && pinned.want.every((k) => pinned.pins.includes(k)), `a pin stands on every connected district (${pinned.want.length} wanted; ${pinned.pins.length} pinned)`);
  check(pinned.rows.length === pinned.connected, `and every connected row is a pin's target (${pinned.rows.length} rows of ${pinned.connected})`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, 'repos.png') });

  // Search: "/" focuses the field, typing narrows the list.
  await page.keyboard.press('/');
  check(await page.locator('.repos-search').evaluate((e) => e === document.activeElement), '"/" focuses the search');
  await page.keyboard.type('orrery');
  await page.waitForTimeout(150);
  const visible = await page.locator('.repo-row:visible').count();
  check(visible === 2, `search narrows the list (${visible} rows for "orrery")`);
  await page.screenshot({ path: join(SHOTS, 'repos-search.png') });
  await page.keyboard.press('Escape');
  check((await page.locator('.repos-search').inputValue()) === '', 'Escape clears the search first');
  check((await page.locator('.sheet.repos').isVisible()), 'and leaves the screen open');

  // Connect: off to analyzing to ready, by SSE.
  const before = await debug(page, (d) => d.districts);
  const seen = new Set<string>();
  await page.locator(`${rowSel('marlow/tidepool-notes')} [role="switch"].connect`).click();
  mean('POST', 'marlow/tidepool-notes', 'connect');
  const analyzing = await waitStatus(page, 'marlow/tidepool-notes', 'analyzing', seen, 4000);
  check(analyzing, 'connecting shows the analysis under way');
  await page.waitForTimeout(500);
  // The row reads its step of four as a figure; the step's name waits behind a hover.
  const stepSaid = await readoutsOf(page, 'marlow/tidepool-notes');
  const stepTip = (await page.locator(`${rowSel('marlow/tidepool-notes')} .repo-status`).getAttribute('title')) ?? '';
  check(stepSaid.some((w) => /^analyzing( \d\/4)?$/.test(w)) && /Cloning|Reading|Laying|Surveying/.test(stepTip), `the analyzing row reads its step and names it on hover (${stepSaid.join(', ')}; ${stepTip})`);
  await page.screenshot({ path: join(SHOTS, 'repos-analyzing.png') });
  const ready = await waitStatus(page, 'marlow/tidepool-notes', 'ready', seen);
  check(ready && seen.has('analyzing'), `the status passes through analyzing to ready (${[...seen].join(' > ')})`);
  const readySaid = await readoutsOf(page, 'marlow/tidepool-notes');
  check(readySaid[0] === '18 floors', `ready shows the floor count (${readySaid.join(', ')})`);
  // The roster's signature: the tower's floors as ticks, one each, the newest lit.
  const strip = await page.locator(`${rowSel('marlow/tidepool-notes')} svg.repo-floors`).evaluate((s) => {
    const rects = [...s.querySelectorAll('rect')];
    const fills = rects.map((r) => getComputedStyle(r).fill);
    return { n: rects.length, last: fills[fills.length - 1], first: fills[0] };
  }).catch(() => null);
  check(!!strip && strip.n === 18 && strip.last !== strip.first, `the floors strip has a tick a floor, the newest lit (${JSON.stringify(strip)})`);
  const grew = await page
    .waitForFunction((n) => (window as unknown as { __palimpsest: { districts: number } }).__palimpsest.districts === n, before + 1, { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check(grew, 'the new district stands in the city');

  // An unreadable repo: a readable error and a Retry.
  const errSeen = new Set<string>();
  await page.locator(`${rowSel(UNREADABLE)} [role="switch"].connect`).click();
  mean('POST', UNREADABLE, 'connect');
  const failed = await waitStatus(page, UNREADABLE, 'error', errSeen);
  check(failed, 'an unreadable repo ends in an error, not a hang');
  const msg = (await page.locator(`${rowSel(UNREADABLE)} .repo-error`).textContent()) ?? '';
  check(/could not find this repo/i.test(msg), `the error reads plainly (${msg.trim().slice(0, 60)})`);
  check(await page.locator(`${rowSel(UNREADABLE)} .repo-retry`).isVisible(), 'the error offers Retry');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'repos-states.png') });

  // Retry analysis (the contract, Task 7): Retry asks the engine to read the repo again, which fails again here.
  const retrySeen = new Set<string>();
  await page.locator(`${rowSel(UNREADABLE)} .repo-retry`).click();
  mean('POST', UNREADABLE, 'analyze');
  const reread = (await waitStatus(page, UNREADABLE, 'analyzing', retrySeen, 4000)) && (await waitStatus(page, UNREADABLE, 'error', retrySeen));
  check(reread, `Retry reads the repo again, and it ends in its error again (${[...retrySeen].join(' > ')})`);

  // The connect switch off and on again (the contract, Task 7): a disconnect, then a connect, each its own request.
  const unreadableSw = page.locator(`${rowSel(UNREADABLE)} [role="switch"].connect`);
  await unreadableSw.click();
  mean('POST', UNREADABLE, 'disconnect');
  const offSeen = new Set<string>();
  const switchedOff = await waitStatus(page, UNREADABLE, 'off', offSeen);
  check(switchedOff && (await within(page, 4000, async () => (await repoRow(page, UNREADABLE))?.connected === false)), 'the connect switch turned off disconnects the repo');
  check(await within(page, 4000, async () => (await unreadableSw.getAttribute('aria-busy')) === null), 'and the switch is no longer busy');
  await unreadableSw.click();
  mean('POST', UNREADABLE, 'connect');
  const backSeen = new Set<string>();
  check(await waitStatus(page, UNREADABLE, 'error', backSeen), `and turned on again connects it, to its error again (${[...backSeen].join(' > ')})`);
  check(await within(page, 4000, async () => (await unreadableSw.getAttribute('aria-busy')) === null), 'and the switch settles');

  // Rapid on, off, on while the first connect is in flight: the last choice wins.
  const quick = 'quill/marginalia';
  const sw = page.locator(`${rowSel(quick)} [role="switch"].connect`);
  // The first connect is held until the third click, so it is in flight for all three on any machine:
  // latestWins then sends that connect alone, and the contract does not hang on how fast the engine answers.
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const quickConnect = `**/api/repos/${quick}/connect`;
  await page.route(quickConnect, async (route) => {
    await held;
    await route.continue();
  });
  await sw.click();
  await sw.click();
  await sw.click();
  mean('POST', quick, 'connect');
  release();
  const quickSeen = new Set<string>();
  const quickReady = await waitStatus(page, quick, 'ready', quickSeen);
  const quickRepo = ((await page.evaluate(() => fetch('/api/repos').then((r) => r.json()))) as Repo[]).find((r) => r.fullName === quick);
  check(quickReady && quickRepo?.connected === true, `a rapid on, off, on ends connected and ready (${[...quickSeen].join(' > ')})`);
  check((await sw.getAttribute('aria-checked')) === 'true', 'and the switch shows on');
  await page.unroute(quickConnect);

  // The running head and the head's first figure count the same thing.
  const head = (await page.locator('.runhead-count').textContent())?.trim();
  const inCity = ((await page.locator('.sheet.repos .repos-figs .os-figure-v').first().textContent()) ?? '').trim();
  check(Number(inCity) === Number(head), `the running head count matches the head's figure (${head}; ${inCity})`);

  // Push mode by keyboard: focus the switch, Space flips it, and it persists.
  const push = page.locator(`${rowSel('marlow/tidepool-notes')} [role="switch"].push`);
  await push.focus();
  await page.keyboard.press('Space');
  mean('PATCH', 'marlow/tidepool-notes', null, { pushMode: true });
  await page.waitForTimeout(400);
  const repos = (await page.evaluate(() => fetch('/api/repos').then((r) => r.json()))) as Repo[];
  check(repos.find((r) => r.fullName === 'marlow/tidepool-notes')?.pushMode === true, 'Space on the push mode switch stores push mode');
  await page.screenshot({ path: join(SHOTS, 'repos-focus.png') });

  // Push mode on a repo without a test and a build command (ruling 23): refused quietly beside the switch, which stays off.
  const refusedPush = page.locator(`${rowSel('kestrel/fieldnotes')} [role="switch"].push`);
  await refusedPush.focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(400);
  const why = ((await page.locator(`${rowSel('kestrel/fieldnotes')} .repo-push-why`).textContent()) ?? '').trim();
  const afterRefusal = (await page.evaluate(() => fetch('/api/repos').then((r) => r.json()))) as Repo[];
  check(
    (await refusedPush.getAttribute('aria-checked')) === 'false' && afterRefusal.find((r) => r.fullName === 'kestrel/fieldnotes')?.pushMode === false && /test command and a build command/.test(why),
    `push mode without a test and a build stays off and says why (${why.slice(0, 60)})`,
  );

  // Root style: pick another root, the tower is restyled.
  const target = SAMPLE[0].fullName;
  // Said in plain words (audit 2026-11-17): the group is named and described, and every glyph has a name of its own.
  const rootGroup = page.locator(`${rowSel(target)} .root-picker`);
  const rootSaid = await rootGroup.evaluate((g) => ({
    label: document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent ?? '',
    note: document.getElementById(g.getAttribute('aria-describedby') ?? '')?.textContent ?? '',
    names: [...g.querySelectorAll('[role="radio"]')].map((b) => b.getAttribute('aria-label') ?? ''),
  }));
  check(rootSaid.label === 'Tower root' && /base style of this repo's tower/.test(rootSaid.note) && /rebuilds the tower/.test(rootSaid.note), `the Root control says what a root is and that it changes the tower (${rootSaid.label}: ${rootSaid.note})`);
  check(rootSaid.names.length === 5 && rootSaid.names.every((n) => / root$/.test(n)), `each root glyph has an accessible name (${rootSaid.names.join(', ')})`);
  // The note waits behind a hover on the picker, and stands on the screen then, not only for a screen reader.
  await rootGroup.hover();
  await page.waitForTimeout(350);
  const noteShown = await page.locator(`${rowSel(target)} .repo-root-note`).evaluate((n) => n.checkVisibility() && Number(getComputedStyle(n).opacity) > 0.9).catch(() => false);
  check(noteShown, 'and the words stand on the screen on hover, not only for a screen reader');
  check((await page.locator(`${rowSel(target)} .root-choice[data-root]`).count()) === 5, 'the picker is five root glyphs');
  await page.locator(`${rowSel(target)} [role="radio"][data-root="pagoda"]`).click();
  mean('PATCH', target, null, { root: 'pagoda' });
  const restyled = await page
    .waitForFunction(
      (t) => fetch('/api/city').then((r) => r.json()).then((ds: Array<{ repo: string; tower: { root: string } }>) => ds.find((d) => d.repo === t)?.tower.root === 'pagoda'),
      target,
      { timeout: 4000 },
    )
    .then(() => true)
    .catch(() => false);
  check(restyled, 'picking a root restyles the tower');
  await page.locator(`${rowSel(target)} [role="radio"][data-root="beauxarts"]`).click();
  mean('PATCH', target, null, { root: 'beauxarts' });

  // Disconnect from the screen: the district leaves the city.
  const n = await debug(page, (d) => d.districts);
  await page.locator(`${rowSel('marlow/tidepool-notes')} .repo-disconnect`).click();
  mean('POST', 'marlow/tidepool-notes', 'disconnect');
  const left = await page
    .waitForFunction((k) => (window as unknown as { __palimpsest: { districts: number } }).__palimpsest.districts === k, n - 1, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check(left, 'disconnecting removes the district from the city');
  check(
    (await page.locator(`${rowSel('marlow/tidepool-notes')} [role="switch"].connect`).getAttribute('aria-checked')) === 'false',
    'the disconnected repo shows as off',
  );

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, 'repos-1280.png') });
  await page.setViewportSize(VIEWPORT);

  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check(!(await page.locator('.sheet.repos').isVisible()), 'Escape returns to the city');
}

// ---------------------------------------------------------------- plots given back to the city

const post = (page: Page, path: string): Promise<unknown> =>
  page.evaluate((p) => fetch(p, { method: 'POST', headers: { 'x-palimpsest': '1' } }).then((r) => r.json()), path);

type Plots = { plazas: number; buildings: number; sites: number; districts: number };

const plotsNow = (page: Page): Promise<Plots> => debug(page, (d) => ({ ...d.plots(), sites: d.sites, districts: d.districts }));

/** How long a rebuild may take to stand: the quarters' debounce, the plazas laid a block at a time, a freed plot's rise. */
const REBUILT_MS = 20_000;

/**
 * The plots once the city stands as last asked (Task 13): a change is built off screen a step at a time and swapped in,
 * and the ambient blocks are laid again in place a block at a time, so their count read mid-rebuild is neither the old
 * city's nor the new one's. Read only when nothing is being rebuilt (debug.rebuilding() is 0), or null if it never was.
 */
async function standingPlots(page: Page, timeoutMs = REBUILT_MS): Promise<Plots | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await debug(page, (d) => d.rebuilding())) === 0) {
      const p = await plotsNow(page);
      if ((await debug(page, (d) => d.rebuilding())) === 0) return p;
    }
    await page.waitForTimeout(50);
  }
  return null;
}

/** Waits until the city stands with plots matching `want` (nothing left rebuilding), or gives up after `timeoutMs`. */
async function waitPlots(page: Page, want: (p: Plots) => boolean, timeoutMs = REBUILT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const p = await standingPlots(page, deadline - Date.now());
    if (p && want(p)) return true;
    await page.waitForTimeout(50);
  }
  return false;
}

/** A high oblique view of a slot's plot and the blocks round it. */
async function plotView(page: Page, slot: number): Promise<void> {
  const { districtOrigin } = await import('../shared/district-layout.js');
  const o = districtOrigin(slot);
  await setView(page, [o.x + BEARING.x * 300, 150, o.z + BEARING.z * 300], [o.x, 0, o.z]);
}

const repoRow = async (page: Page, fullName: string): Promise<Repo | undefined> =>
  ((await page.evaluate(() => fetch('/api/repos').then((r) => r.json()))) as Repo[]).find((r) => r.fullName === fullName);

/**
 * A repo that is not connected leaves no plaza: a connect stopped before any
 * tower, and a district disconnected, both give the plot back to the same
 * ambient blocks, live; reconnecting clears the plot again.
 */
export async function freedPlotChecks(page: Page): Promise<void> {
  // Each count is read with the city standing: the checks before this one (the Repos screen's disconnect) leave a
  // rebuild in flight, and a count taken in its middle is no baseline.
  const base = await standingPlots(page);
  check(base !== null, 'the city stands, nothing rebuilding, before the freed-plot checks');
  if (!base) return;

  // A connect stopped while it analyzes: the scaffold comes down and stays down while the analysis runs on.
  const stopped = 'orrery/star-catalogue';
  const { slot } = (await post(page, `/api/repos/${stopped}/connect`)) as Repo;
  const raised = await waitPlots(page, (p) => p.sites === base.sites + 1 && p.plazas === base.plazas + 1);
  check(raised, 'connecting raises a scaffold on a paved plot');
  await plotView(page, slot);
  await page.screenshot({ path: join(SHOTS, 'plot-stopped-before.png') });
  await post(page, `/api/repos/${stopped}/disconnect`);
  const cleared = await waitPlots(page, (p) => p.sites === base.sites && p.plazas === base.plazas);
  let worst = await plotsNow(page);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && (await repoRow(page, stopped))?.status === 'analyzing') {
    const now = await plotsNow(page);
    if (now.sites > worst.sites || now.plazas > worst.plazas) worst = now;
    await page.waitForTimeout(40);
  }
  const after = (await standingPlots(page)) ?? (await plotsNow(page));
  if (after.sites > worst.sites || after.plazas > worst.plazas) worst = after;
  const row = await repoRow(page, stopped);
  check(row?.connected === false && row.status !== 'analyzing', `the stopped connect finished its analysis and stays off (${row?.connected}, ${row?.status})`);
  check(
    cleared && worst.sites === base.sites && worst.plazas === base.plazas,
    `a stopped connect leaves no scaffold or plaza while its analysis runs on (sites ${worst.sites} of ${base.sites}, plazas ${worst.plazas} of ${base.plazas})`,
  );
  check(after.buildings === base.buildings, `and its plot holds the same ambient blocks as before (${after.buildings} of ${base.buildings})`);
  await plotView(page, slot);
  await page.screenshot({ path: join(SHOTS, 'plot-stopped-after.png') });

  // A standing district disconnected: its plaza goes and the blocks that stood there before return, without a reload.
  const target = SAMPLE[1].fullName;
  const d = (await cityOf(page)).find((x) => x.repo === target);
  if (!d) {
    check(false, `${target} stands before the disconnect check`);
    return;
  }
  const withIt = (await standingPlots(page)) ?? (await plotsNow(page));
  await plotView(page, d.index);
  await page.screenshot({ path: join(SHOTS, 'plot-district-before.png') });
  await post(page, `/api/repos/${target}/disconnect`);
  const freed = await waitPlots(page, (p) => p.plazas === withIt.plazas - 1 && p.districts === withIt.districts - 1);
  const without = (await standingPlots(page)) ?? (await plotsNow(page));
  check(freed, `disconnecting a district removes its plaza (${withIt.plazas} then ${without.plazas})`);
  check(without.buildings > withIt.buildings, `and fills its plot with ambient blocks (${withIt.buildings} then ${without.buildings} buildings)`);
  await plotView(page, d.index);
  await page.screenshot({ path: join(SHOTS, 'plot-district-after.png') });

  // Reconnecting clears the plot again: the tower it kept returns to the same place.
  await post(page, `/api/repos/${target}/connect`);
  const back = await waitPlots(page, (p) => p.plazas === withIt.plazas && p.districts === withIt.districts && p.buildings === withIt.buildings);
  check(back, 'reconnecting clears the plot for the district again, with the same blocks round it');
  const returned = (await cityOf(page)).find((x) => x.repo === target);
  check(returned?.index === d.index, `and the district returns to its slot (${returned?.index} of ${d.index})`);
  for (let i = 0; i < 300 && (await repoRow(page, target))?.status === 'analyzing'; i++) await page.waitForTimeout(50);
}

// ---------------------------------------------------------------- settings

function reading(atMs: number, five: number, week: number): string {
  const s = Math.floor(atMs / 1000);
  return `${JSON.stringify({ at: s, rate_limits: { five_hour: { used_percentage: five, resets_at: s + 2 * 3600 + 600 }, seven_day: { used_percentage: week, resets_at: s + 4 * 86400 } } })}\n`;
}

export async function settingsChecks(page: Page, claudeSettingsPath: string): Promise<void> {
  const { paths } = await import('../engine/home.js');
  const readings = join(paths().usage, 'readings.jsonl');
  writeFileSync(readings, reading(Date.now() - 7 * 3600_000, 62, 18));

  // Every write from here, in order (Task 9's contract, key `settings`): opening Settings sends none.
  const recorder = settingsRecorder(page);
  await page.locator('.runhead a[data-route="settings"]').click();
  const shown = await page.waitForSelector('.sheet.settings .usage-five', { timeout: 5000 }).then(() => true).catch(() => false);
  check(shown, 'the Settings screen opens from the running head');
  if (!shown) {
    recorder.stop();
    return;
  }
  await page.waitForTimeout(400);
  const five = (await page.locator('.usage-five .usage-pct').textContent())?.trim();
  const week = (await page.locator('.usage-week .usage-pct').textContent())?.trim();
  // Settings shows each window as it stands now, the brief's own figure (GET /api/usage now): the seeded five-hour
  // window of 62% has reset since, so it stands at what was spent after the reset; the week holds its 18%.
  const usageNow = ((await page.evaluate(() => fetch('/api/usage').then((r) => r.json()))) as { now: { fiveHour: number | null; sevenDay: number | null } | null }).now;
  const want = { five: `${usageNow?.fiveHour ?? 62}%`, week: `${usageNow?.sevenDay ?? 18}%` };
  check(five === want.five && week === want.week && week === '18%', `usage shows each window as it stands now, as the brief does (${five}, ${week}; the engine says ${want.five}, ${want.week})`);
  check(await page.locator('.usage-stale').isVisible(), 'an old reading carries the stale warning');
  check(/reset/i.test((await page.locator('.usage-five').textContent()) ?? ''), 'each window shows when it resets');
  check(/^reset at \d\d:\d\d, after the last reading$/.test((await page.locator('.usage-five .usage-reset').textContent()) ?? ''), 'a reset already past reads as past');
  await page.screenshot({ path: join(SHOTS, 'settings.png') });
  await page.screenshot({ path: join(SHOTS, 'settings-full.png'), fullPage: false });

  check(recorder.calls.length === 0, `opening Settings sends no write (${recorder.calls.map((c) => `${c.method} ${c.path}`).join(', ') || 'none'})`);
  // Every control at Task 10's weight, and nothing red on the screen while no grant stands (Task 11).
  {
    const w = await settingsWeights(page);
    check(w.wrong.length === 0 && w.missing.length === 0, `every control's data-weight is Task 10's (${w.seen.length} controls; wrong ${w.wrong.join(', ') || 'none'}; missing ${w.missing.join(', ') || 'none'})`);
    const red = await settingsRed(page);
    check(red.stray.length === 0, `nothing on Settings is red but the Grant and Grant it again keys, the API switch while on, and a standing grant's designator (${red.stray.join(', ') || 'none'})`);
    const faces = await settingsOldFaces(page);
    check(faces.length === 0, `IBM Plex and Newsreader have left Settings (${faces.join(', ') || 'none'})`);
    // The signature: one usage scale, By day, By night and the hard stop standing on it, each field under its mark.
    const gov = page.locator('.sheet.settings .set-sec.caps .settings-governor');
    check((await gov.count()) === 1 && (await gov.locator('.os-range[role="img"]').count()) === 1, 'Caps is the governor: one usage scale');
    const fields = await gov.locator('.gov-field').evaluateAll((fs) => fs.map((f) => (f as HTMLElement).dataset.key));
    check(fields.join() === 'dayCapPct,nightCapPct,hardStopPct', `By day, By night and the hard stop each stand under their mark (${fields.join(', ')})`);
    check((await gov.locator('.gov-end svg.os-ticks').count()) === 2, 'Claude at once and Local at once sit at its end as strips of four');
  }
  const meant: SettingsCall[] = [];
  const mean = (method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path, body });
  };
  const { getSettings, patchSettings } = await import('../engine/settings.js');
  const was = getSettings();
  try {
    // The usage hook, against the temp claude settings file only.
    const original = readFileSync(claudeSettingsPath, 'utf8');
    check(/not installed/i.test((await page.locator('.hook-state').textContent()) ?? ''), 'the hook reads as not installed');
    await answered(page, 'POST', /^\/api\/usage\/hook\/install$/, () => page.locator('.hook-install').click());
    mean('POST', '/api/usage/hook/install');
    await page.waitForFunction(() => /installed/i.test(document.querySelector('.hook-state')?.textContent ?? '') && !/not/i.test(document.querySelector('.hook-state')?.textContent ?? ''), null, { timeout: 4000 }).catch(() => {});
    const installed = readFileSync(claudeSettingsPath, 'utf8');
    check(/statusLine/.test(installed), 'Install writes the hook into the (temp) claude settings');
    check(!/not/i.test((await page.locator('.hook-state').textContent()) ?? ''), 'the hook then reads as installed');
    await page.screenshot({ path: join(SHOTS, 'settings-hook.png') });
    await answered(page, 'POST', /^\/api\/usage\/hook\/uninstall$/, () => page.locator('.hook-remove').click());
    mean('POST', '/api/usage/hook/uninstall');
    await page.waitForFunction(() => /not installed/i.test(document.querySelector('.hook-state')?.textContent ?? ''), null, { timeout: 4000 }).catch(() => {});
    check(readFileSync(claudeSettingsPath, 'utf8') === original, 'Remove restores the claude settings byte for byte');

    // Caps: typed, stored.
    const settingsPath = /^\/api\/settings$/;
    const day = page.locator('input.cap-day');
    let capPatches = 0;
    const countPatch = (r: { method(): string; url(): string }) => {
      if (r.method() === 'PATCH' && r.url().endsWith('/api/settings')) capPatches++;
    };
    page.on('request', countPatch);
    await day.fill('40');
    await answered(page, 'PATCH', settingsPath, () => day.press('Enter'));
    mean('PATCH', '/api/settings', { dayCapPct: 40 });
    await day.blur();
    await page.waitForTimeout(400);
    page.off('request', countPatch);
    check(capPatches === 1, `Enter then leaving the field sends one PATCH (${capPatches})`);
    let st = (await page.evaluate(() => fetch('/api/settings').then((r) => r.json()))) as { dayCapPct: number; quality: string };
    check(st.dayCapPct === 40, `the day cap is stored (${st.dayCapPct})`);
    // Its mark moves once the engine answers: the field under it and the mark on the scale.
    const govAt = (key: string): Promise<string> => page.locator(`.settings-governor .gov-field[data-key="${key}"]`).evaluate((e) => (e as HTMLElement).style.getPropertyValue('--at')).catch(() => '');
    const markAt = (key: string): Promise<string> => page.locator(`.settings-governor .os-range-mark[data-key="${key}"]`).evaluate((e) => (e as HTMLElement).style.getPropertyValue('--os-mark')).catch(() => '');
    check(await within(page, 3000, async () => (await govAt('dayCapPct')) === '40%' && (await markAt('dayCapPct')) === '40%'), `typing By day moves its mark when the engine answers (${await govAt('dayCapPct')}, ${await markAt('dayCapPct')})`);
    await day.focus();
    await answered(page, 'PATCH', settingsPath, () => page.keyboard.press('ArrowUp'));
    mean('PATCH', '/api/settings', { dayCapPct: 45 });
    await page.waitForTimeout(200);
    st = (await page.evaluate(() => fetch('/api/settings').then((r) => r.json()))) as { dayCapPct: number; quality: string };
    check(st.dayCapPct === 45, `ArrowUp steps the cap by 5 (${st.dayCapPct})`);
    await day.fill('50');
    await answered(page, 'PATCH', settingsPath, () => day.press('Enter'));
    mean('PATCH', '/api/settings', { dayCapPct: 50 });
    // Every other number Caps sets, each by Enter, each stored (planted for the contract: no step reached them).
    for (const [cls, key, value] of [
      ['cap-night', 'nightCapPct', 25],
      ['cap-hardstop', 'hardStopPct', 85],
      ['cap-claude', 'claudeConcurrency', 3],
      ['cap-local', 'localConcurrency', 2],
      ['cap-bidwindow', 'bidWindowSec', 150],
    ] as const) {
      const f = page.locator(`input.${cls}`);
      await f.fill(String(value));
      const ok = await answered(page, 'PATCH', settingsPath, () => f.press('Enter'));
      mean('PATCH', '/api/settings', { [key]: value });
      check(ok && getSettings()[key] === value, `${key} is stored by Enter (${getSettings()[key]})`);
    }
    // The marks are drawn, never dragged: a drag across one sends nothing.
    {
      const sent = recorder.calls.length;
      const mark = page.locator('.settings-governor .os-range-mark[data-key="nightCapPct"]');
      const box = await mark.boundingBox().catch(() => null);
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 160, box.y + box.height / 2, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(400);
      }
      check(!!box && recorder.calls.length === sent && getSettings().nightCapPct === 25, `a mark cannot be dragged: a drag sends nothing (${recorder.calls.length - sent} sent)`);
    }
    // A field half typed survives an engine event: the screen reads the settings again, and leaves his typing alone.
    {
      const { emit } = await import('../engine/events.js');
      const night = page.locator('input.cap-night');
      await night.fill('3');
      const reread = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/settings', { timeout: 4000 }).then(
        () => true,
        () => false,
      );
      emit('brief.action', { action: 'todayCap', at: new Date().toISOString() });
      const heard = await reread;
      await page.waitForTimeout(300);
      const kept = await night.evaluate((i) => ({ value: (i as HTMLInputElement).value, focused: document.activeElement === i }));
      check(heard && kept.value === '3' && kept.focused, `a half-typed field survives an engine event (${heard ? 'read again' : 'not read again'}; ${JSON.stringify(kept)})`);
      await page.keyboard.press('Escape');
      check(await within(page, 2000, async () => (await night.inputValue()) === '25'), 'and Escape puts it back as saved, sending nothing');
    }

    // Quality.
    await answered(page, 'PATCH', settingsPath, () => page.locator('.quality-picker [role="radio"][data-value="medium"]').click());
    mean('PATCH', '/api/settings', { quality: 'medium' });
    await page.waitForTimeout(200);
    st = (await page.evaluate(() => fetch('/api/settings').then((r) => r.json()))) as { dayCapPct: number; quality: string };
    check(st.quality === 'medium', 'quality is stored');
    // The city draws at high (no drop): a stored Medium waits for a reopen, and High again has nothing to reopen.
    const qNote = page.locator('.quality-note');
    check(/Takes effect when the city reopens\./.test((await qNote.textContent()) ?? '') && (await qNote.locator('.quality-reload').textContent()) === 'Reopen now', 'a stored Medium, with the city at high, offers Reopen now');
    await answered(page, 'PATCH', settingsPath, () => page.locator('.quality-picker [role="radio"][data-value="high"]').click());
    mean('PATCH', '/api/settings', { quality: 'high' });
    await page.waitForTimeout(200);
    check((await qNote.textContent()) === 'Read when the city opens.' && (await qNote.locator('.quality-reload').count()) === 0, 'the stored High, with the city at high, has nothing to reopen');

    // The kill switch.
    const kill = page.locator('[role="switch"].kill');
    await answered(page, 'POST', /^\/api\/stop$/, () => kill.click());
    mean('POST', '/api/stop', { on: true });
    await page.waitForTimeout(300);
    check(existsSync(paths().stop), 'the kill switch writes the stop file');
    check(/stopped/i.test((await page.locator('.runhead').textContent()) ?? ''), 'the running head says the city is stopped');
    // Stopped is a fail readout, in the head's figures and on the switch's row (preflight F9).
    {
      const fig = page.locator('.sheet.settings .settings-figs .os-figure[data-tone="fail"]');
      check(await within(page, 3000, async () => (await fig.count()) === 1 && /^stopped/.test(((await fig.textContent()) ?? '').trim())), `the head says stopped as a fail figure (${((await fig.textContent().catch(() => '')) ?? '').trim()})`);
      const row = page.locator('.sheet.settings .stop-state .os-readout-v');
      check((await row.textContent().catch(() => '')) === 'stopped' && (await row.evaluate((e) => (e as HTMLElement).style.color).catch(() => '')) === 'var(--os-fail)', `and its row reads stopped in the fail ink (${await row.textContent().catch(() => 'none')})`);
      check((await kill.getAttribute('data-weight')) === 'decide', 'the kill switch weighs decide');
    }
    await kill.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, 'settings-stopped.png') });
    await answered(page, 'POST', /^\/api\/stop$/, () => kill.click());
    mean('POST', '/api/stop', { on: false });
    await page.waitForTimeout(300);
    check(!existsSync(paths().stop), 'turning it off removes the stop file');

    // Outside the contract, since latestWins coalesces by timing: a burst of on, off, on on the kill switch ends
    // stopped with at most two requests, and a burst of three typed values on a cap ends on the last.
    const burst = await recorder.without(async () => {
      await kill.evaluate((b) => {
        for (let i = 0; i < 3; i++) (b as HTMLElement).click();
      });
      await within(page, 4000, async () => existsSync(paths().stop) && (await kill.getAttribute('aria-busy')) === null);
    });
    check(burst.length >= 1 && burst.length <= 2 && burst.every((c) => c.path === '/api/stop') && JSON.stringify(burst.at(-1)?.body) === '{"on":true}', `a burst of on, off, on sends at most two requests, the last on (${burst.map((c) => JSON.stringify(c.body)).join(', ')})`);
    check(existsSync(paths().stop) && (await kill.getAttribute('aria-checked')) === 'true', 'and ends stopped, the switch reading on');
    const back = await recorder.without(async () => {
      await answered(page, 'POST', /^\/api\/stop$/, () => kill.click());
      await within(page, 4000, async () => !existsSync(paths().stop));
    });
    check(back.length === 1 && !existsSync(paths().stop), 'one more flip runs the city again');
    const night = page.locator('input.cap-night');
    const typed = await recorder.without(async () => {
      await night.evaluate((input) => {
        const i = input as HTMLInputElement;
        for (const v of ['30', '35', '40']) {
          i.value = v;
          i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }
      });
      await within(page, 4000, async () => getSettings().nightCapPct === 40 && (await night.inputValue()) === '40');
    });
    check(typed.length >= 1 && typed.length <= 2 && JSON.stringify(typed.at(-1)?.body) === '{"nightCapPct":40}', `three values typed at once send at most two requests, the last value (${typed.map((c) => JSON.stringify(c.body)).join(', ')})`);
    check(getSettings().nightCapPct === 40 && (await night.inputValue()) === '40', `and the last value wins (${getSettings().nightCapPct})`);
    await night.blur();
    await page.waitForTimeout(200);

    await page.waitForTimeout(300);
    recorder.stop();
    holdSettingsContract('settings', recorder.calls, meant, check, SHOTS);
  } finally {
    recorder.stop();
    // The planted values go back to what the run had, so nothing after this reads another cap.
    patchSettings({ dayCapPct: was.dayCapPct, nightCapPct: was.nightCapPct, hardStopPct: was.hardStopPct, claudeConcurrency: was.claudeConcurrency, localConcurrency: was.localConcurrency, bidWindowSec: was.bidWindowSec, quality: was.quality });
  }
  await page.locator('.settings-privacy').scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SHOTS, 'settings-privacy.png') });

  // A fresh reading: no warning.
  appendFileSync(readings, reading(Date.now() - 10 * 60_000, 23, 19));
  await page.locator('.runhead a[data-route="city"]').click();
  await page.locator('.runhead a[data-route="settings"]').click();
  await page.waitForTimeout(600);
  check((await page.locator('.usage-five .usage-pct').textContent())?.trim() === '23%', 'a new reading shows on reopening');
  check(!(await page.locator('.usage-stale').isVisible()), 'a fresh reading carries no stale warning');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, 'settings-1280.png') });
  await page.setViewportSize(VIEWPORT);

  // The engine not answering: no empty fields, no buttons, a plain sentence.
  await page.locator('.runhead a[data-route="city"]').click();
  aborting(true);
  await page.route('**/api/settings', (r) => r.abort());
  await page.locator('.runhead a[data-route="settings"]').click();
  await page.waitForTimeout(600);
  check(/did not answer/.test((await page.locator('.hook-state').textContent()) ?? '') && (await page.locator('.sheet.settings .settings-trouble').isVisible()) && /did not answer/.test((await page.locator('.sheet.settings .settings-trouble').textContent()) ?? ''), 'settings that fail to load say the engine did not answer, in the open');
  check(!(await page.locator('.hook-install').isVisible()) && !(await page.locator('.hook-remove').isVisible()), 'and show neither hook button');
  check(!(await page.locator('input.cap-day').isVisible()), 'and no empty cap fields');
  await page.screenshot({ path: join(SHOTS, 'settings-down.png') });
  await page.unroute('**/api/settings');
  aborting(false);
  await page.locator('#settings-title').focus();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check(!(await page.locator('.sheet.settings').isVisible()), 'Escape leaves Settings for the city');
}

// ---------------------------------------------------------------- the splash

/**
 * The Mac app's splash, opened from its files with Tauri's invoke stood in.
 * When the engine answers but the window cannot be swapped for the city, the
 * splash must not freeze on its hairline: it shows the engine-down state with
 * the reason and a working Start button, both at launch and after Start.
 */
export async function splashChecks(browser: Browser): Promise<void> {
  const splash = pathToFileURL(join(ROOT, 'src-tauri', 'splash', 'index.html')).href;
  for (const [when, healthyAtLaunch] of [['at launch', true], ['after Start', false]] as const) {
    const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    // A string, not a function: tsx would wrap a function in helpers the page does not have.
    await page.addInitScript(`
      let installed = false;
      window.__TAURI__ = {
        core: {
          invoke: async (cmd) => {
            if (cmd === 'engine_healthy') return ${healthyAtLaunch} || installed;
            if (cmd === 'engine_command') return 'node ~/palimpsest/bin/palimpsest.mjs engine install';
            if (cmd === 'install_engine') { installed = true; return null; }
            if (cmd === 'open_city') throw 'the window is gone';
            throw new Error('unexpected ' + cmd);
          },
        },
      };
    `);
    await page.goto(splash);
    if (!healthyAtLaunch) {
      await page.waitForFunction(() => document.body.dataset.state === 'down', null, { timeout: 8000 });
      await page.locator('#start').click();
    }
    const shown = await page
      .waitForFunction(() => document.body.dataset.state === 'down' && !document.getElementById('error')!.hidden, null, { timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    const text = (await page.locator('#error').textContent()) ?? '';
    if (when === 'at launch') {
      const mark = await page
        .locator('.sheet img.mark')
        .evaluate((img) => {
          const el = img as HTMLImageElement;
          const r = el.getBoundingClientRect();
          return { loaded: el.complete && el.naturalWidth > 0, w: Math.round(r.width), h: Math.round(r.height), shown: r.width > 0 && getComputedStyle(el).visibility !== 'hidden' };
        })
        .catch(() => null);
      const name = ((await page.locator('.sheet h1.name').textContent().catch(() => '')) ?? '').trim();
      check(!!mark && mark.loaded && mark.shown && mark.w >= 96 && mark.w === mark.h && name === 'Palimpsest', `the splash shows the mark and the name (${mark ? `${mark.w}x${mark.h}, loaded ${mark.loaded}` : 'no mark'}; "${name}")`);
    }
    check(shown && /could not open the city/i.test(text) && /window is gone/.test(text), `splash ${when}: a failed open shows the engine-down state with the reason (${text || 'nothing shown'})`);
    check(!(await page.locator('#start').isDisabled()), `splash ${when}: Start the engine works again`);
    check(errors.length === 0, `splash ${when}: no unhandled errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    await page.close();
  }
}


// ---------------------------------------------------------------- the mark

/**
 * The mark where the window shows it (Task 22): the running head draws it at
 * 18 px before the name, and the browser tab's favicon is served as a PNG.
 */
export async function brandChecks(page: Page): Promise<void> {
  const head = await page
    .locator('.runhead img.runhead-icon')
    .evaluate((img) => {
      const el = img as HTMLImageElement;
      const r = el.getBoundingClientRect();
      const name = el.nextElementSibling as HTMLElement | null;
      const nr = name?.getBoundingClientRect();
      return {
        loaded: el.complete && el.naturalWidth > 0,
        w: Math.round(r.width),
        h: Math.round(r.height),
        beforeName: !!nr && r.right <= nr.left + 1 && Math.abs((r.top + r.bottom) / 2 - (nr.top + nr.bottom) / 2) < 8,
        src: el.currentSrc,
      };
    })
    .catch(() => null);
  check(!!head && head.loaded && head.w === 18 && head.h === 18 && head.beforeName, `the running head draws the mark at 18 px (${head ? `${head.w}x${head.h}, loaded ${head.loaded}, before the name ${head.beforeName}, ${head.src}` : 'no mark'})`);
  const favicon = (await page.evaluate(async () => {
    const link = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
    if (!link) return { href: null, status: 0, type: '' };
    const r = await fetch(link.href);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const png = bytes.length > 8 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    return { href: link.getAttribute('href'), status: r.status, type: r.headers.get('content-type') ?? '', png };
  })) as { href: string | null; status: number; type: string; png?: boolean };
  check(favicon.href !== null && favicon.status === 200 && favicon.png === true, `the favicon is served (${favicon.href ?? 'no link'}: ${favicon.status} ${favicon.type})`);
  await page.screenshot({ path: join(SHOTS, 'brand-runhead.png'), clip: { x: 0, y: 0, width: 520, height: 70 } });
}

// ---------------------------------------------------------------- every screen by its address

/**
 * Every screen once more, by its address, after the whole run has moved the economy on (Task 42): each opens on its
 * sheet and adds no console error of its own. The ids are read from the engine, so each page opens on a real record.
 */
export async function everyScreenChecks(page: Page, errors: string[]): Promise<void> {
  const api = <T>(path: string): Promise<T> => page.evaluate((p) => fetch(p).then((r) => r.json()), path) as Promise<T>;
  const jobs = await api<Array<{ id: string; runId: string | null }>>('/api/jobs');
  const firms = await api<FirmView[]>('/api/firms');
  const withRun = jobs.find((j) => j.runId);
  const detail = withRun ? await api<{ inspections: Array<{ id: string }> }>(`/api/jobs/${withRun.id}`) : null;
  const screens: Array<[string, string, string]> = [
    ['city', '#/', '.runhead'],
    ['job board', '#/jobs', '.sheet.jobs, .sheet .sec-bidding, .sheet-title'],
    ...(jobs[0] ? ([['job', `#/jobs/${jobs[0].id}`, '.sheet.jobpage .sheet-title']] as Array<[string, string, string]>) : []),
    ...(withRun?.runId ? ([['run', `#/runs/${withRun.runId}`, '.runpage .sheet-title']] as Array<[string, string, string]>) : []),
    ...(detail?.inspections[0] ? ([['inspection', `#/inspections/${detail.inspections[0].id}`, '.insppage .sheet-title']] as Array<[string, string, string]>) : []),
    ['firms', '#/firms', '.sheet.firms .firm-row'],
    ...(firms[0] ? ([['firm', `#/firms/${firms[0].id}`, '.sheet.firmpage .sheet-title']] as Array<[string, string, string]>) : []),
    ...(firms[0]?.agents[0] ? ([['agent', `#/agents/${firms[0].agents[0].id}`, '.sheet.agentpage .sheet-title']] as Array<[string, string, string]>) : []),
    ['treasury', '#/treasury', '.sheet.treasury .sheet-title'],
    ['school', '#/school', '.sheet.school .net-row'],
    ['repos', '#/repos', '.sheet.repos .sheet-title'],
    ['district', `#/repos/${SAMPLE[0].fullName}`, '.sheet.district .sheet-title'],
    ['settings', '#/settings', '.sheet.settings .sheet-title'],
  ];
  for (const [name, hash, ready] of screens) {
    const before = errors.length;
    await page.evaluate((h) => {
      location.hash = h;
    }, hash);
    const shown = await page
      .waitForSelector(ready, { state: 'attached', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    await page.waitForTimeout(600);
    const fresh = errors.slice(before);
    check(shown && fresh.length === 0, `the ${name} screen opens at ${hash} with no console error${fresh.length ? `: ${fresh.join(' | ')}` : ''}`);
  }
  // The running head lights one place on every screen, whatever the pointer last touched.
  await navLightingChecks(page);
  // The command palette (Phase 5), over the city and over a screen.
  await paletteChecks(page, errors);
  await page.evaluate(() => {
    location.hash = '#/';
  });
  // The screens' city pins and lock-on (screens redesign Task 10), from the gallery's pins kind.
  await pinsChecks(page, errors);
  // Terminal mode (screens redesign Task 12), from the gallery's terminal kind.
  await terminalChecks(page, errors);
}

// ---------------------------------------------------------------- the city pins (screens redesign Task 10)

/** The gallery's handle, its frame hook count, and the plates' drawn opacity. */
const gallery = (page: Page, kind: string | null): Promise<void> =>
  page.evaluate((k) => (window as unknown as { __palimpsest: { osGallery(k: string | null): void } }).__palimpsest.osGallery(k), kind);
const frameHooks = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __palimpsest: { frameHooks(): number } }).__palimpsest.frameHooks());
const platesOpacity = (page: Page): Promise<string> => page.evaluate(() => {
  const p = document.querySelector('.plates');
  return p ? getComputedStyle(p).opacity : 'none';
});

/**
 * The pins over the sample city (Review Focus 2 and 3): with targets, pins stand and the city's own plates fade;
 * a target whose district does not stand makes no pin and no error; unmounted, the plates are back within 600 ms,
 * the frame hook is gone and no pin is left; five opens and closes in two seconds leave the same. Shot: pins.png.
 */
export async function pinsChecks(page: Page, errors: string[]): Promise<void> {
  const before = errors.length;
  await page.evaluate(() => {
    location.hash = '#/';
  });
  await page.waitForSelector('body[data-route="city"]', { timeout: 8000 });
  await gallery(page, 'pins');
  const mounted = await page
    .waitForSelector('.os-gallery[data-kind="pins"] .os-pins', { state: 'attached', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  check(mounted, 'the gallery\'s pins kind mounts over the city');
  if (!mounted) return;
  // A frame or two to measure the tags, and the plates' 450 ms fade.
  await page.waitForTimeout(900);
  const targets = await page.locator('.os-gallery[data-kind="pins"] .os-sample-row[data-target]').count();
  const on = await page.locator('.os-pin.on').count();
  check(targets >= 3 && on > 0, `with ${targets} targets, ${on} pins stand on their towers`);
  check((await platesOpacity(page)) === '0', `the city's own plates fade while the pins show (${await platesOpacity(page)})`);
  check((await frameHooks(page)) === 1, `the pins run one frame hook (${await frameHooks(page)})`);
  const unbuilt = await page.locator('.os-sample-row[data-target][data-unbuilt]').count();
  const unbuiltPins = await page.evaluate(() => {
    // A pin carries its subject's key (subject.ts): a district's is `repo:<full>`.
    const keys = [...document.querySelectorAll<HTMLElement>('.os-sample-row[data-unbuilt]')].map((r) => `repo:${r.dataset.repo}`);
    return [...document.querySelectorAll<HTMLElement>('.os-pin')].filter((p) => keys.includes(p.dataset.at ?? '')).length;
  });
  check(unbuilt === 1 && unbuiltPins === 0 && errors.length === before, `a target whose district does not stand makes no pin and no error (${unbuilt} such, ${unbuiltPins} pins)`);
  await page.screenshot({ path: join(SHOTS, 'pins.png') });

  await gallery(page, null);
  const back = await page
    .waitForFunction(() => {
      const p = document.querySelector('.plates');
      return !p || getComputedStyle(p).opacity === '1';
    }, null, { timeout: 600, polling: 'raf' })
    .then(() => true)
    .catch(() => false);
  check(back, `unmounted, the plates are back at full opacity within 600 ms (${await platesOpacity(page)})`);
  check((await frameHooks(page)) === 0, `unmounted, no frame hook is left (${await frameHooks(page)})`);
  // The Brief keeps its own pins in the page, hidden while it is closed (Task 17): what counts is a pin standing.
  check((await page.locator('.os-pins:not([hidden]) .os-pin').count()) === 0, 'unmounted, no pin is left standing in the page');

  // Five opens and closes in two seconds (Review Focus 3).
  for (let i = 0; i < 5; i++) {
    await gallery(page, 'pins');
    await page.waitForTimeout(200);
    await gallery(page, null);
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(600);
  check((await frameHooks(page)) === 0 && (await platesOpacity(page)) === '1' && (await page.locator('.os-pins:not([hidden]) .os-pin').count()) === 0, `five opens and closes in two seconds leave no hook, no pin and the plates whole (${await frameHooks(page)} hooks, plates ${await platesOpacity(page)})`);
  const fresh = errors.slice(before);
  check(fresh.length === 0, `the pins raised no console error${fresh.length ? `: ${fresh.join(' | ')}` : ''}`);
}

// ---------------------------------------------------------------- terminal mode (screens redesign Task 12)

/** The gallery's terminal, not the run page's or the inspection's, which stand hidden beside it (stage 5 Task 18). */
const GALLERY_TERMINAL = '.os-terminal:not(.rn-term, .ip-term)';

/** What terminal mode shows: the mode on <html>, the city host's drawn filter, where focus is, and the panel's edges. */
async function terminalState(page: Page): Promise<{ mode: string | null; filter: string; focus: string; top: number; bottom: number; lines: number; shown: boolean; held: boolean }> {
  return page.evaluate(() => {
    // The gallery's own terminal: the run page and the inspection keep theirs, hidden, beside it (stage 5 Task 18).
    const term = document.querySelector<HTMLElement>('.os-terminal:not(.rn-term, .ip-term)');
    const r = term?.getBoundingClientRect();
    const a = document.activeElement as HTMLElement | null;
    const focus = !a || a === document.body ? 'body' : a.closest('.os-terminal') ? 'terminal' : a.matches('[data-terminal-opener]') ? 'opener' : a.className;
    return {
      mode: document.documentElement.getAttribute('data-os-mode'),
      filter: getComputedStyle(document.getElementById('city')!).filter,
      focus,
      top: r ? Math.round(r.top) : -1,
      bottom: r ? Math.round(innerHeight - r.bottom) : -1,
      lines: term?.querySelectorAll('.os-terminal-body > *').length ?? 0,
      shown: !!term && !term.hidden && getComputedStyle(term).display !== 'none',
      held: (window as unknown as { __palimpsest: { cityHeld(): boolean } }).__palimpsest.cityHeld(),
    };
  });
}

/**
 * Terminal mode over the sample city (Task 12): the gallery's terminal kind opens it from its opener, so html
 * carries data-os-mode="terminal", the city host is blurred and dimmed, and the panel stands 64 px under the top
 * and 16 px over the foot with its 80 lines; Escape and Close each take the mode off, hand focus back to the
 * opener and leave the city host with no filter; unmounted while open, the mode goes with it. Shot: terminal.png.
 */
export async function terminalChecks(page: Page, errors: string[]): Promise<void> {
  const before = errors.length;
  await page.evaluate(() => {
    location.hash = '#/';
  });
  await page.waitForSelector('body[data-route="city"]', { timeout: 8000 });
  await gallery(page, 'terminal');
  const mounted = await page
    .waitForSelector(GALLERY_TERMINAL, { state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  check(mounted, 'the gallery\'s terminal kind opens the terminal over the city');
  if (!mounted) return;
  // The city's filter eases in over MOTION.slow.
  await page.waitForTimeout(700);
  let s = await terminalState(page);
  check(s.mode === 'terminal', `terminal mode is set on html (data-os-mode=${s.mode})`);
  check(/blur\(6px\)/.test(s.filter) && /brightness\(0\.3\)/.test(s.filter) && /saturate\(0\.6\)/.test(s.filter), `the city host is blurred and dimmed behind it (${s.filter})`);
  check(s.top === 64 && s.bottom === 16, `the panel stands 64 px under the top and 16 px over the foot (${s.top}, ${s.bottom})`);
  check(s.lines === 80, `the sample run log shows its 80 lines (${s.lines})`);
  check(s.focus === 'terminal', `focus is in the terminal while it is open (${s.focus})`);
  check(s.held, 'the city holds still behind the open terminal');
  await page.screenshot({ path: join(SHOTS, 'terminal.png') });

  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  s = await terminalState(page);
  check(s.mode === null && !s.shown, `Escape takes terminal mode off (data-os-mode=${s.mode}, shown ${s.shown})`);
  check(s.focus === 'opener', `Escape hands focus back to the opener (${s.focus})`);
  check(s.filter === 'none', `closed, the city host has no filter (${s.filter})`);
  check(!s.held, 'Escape lets the city draw again');

  // Opened again from its opener, and closed with the Close key.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  s = await terminalState(page);
  check(s.mode === 'terminal' && s.shown, `the opener opens it again (data-os-mode=${s.mode})`);
  await page.locator(`${GALLERY_TERMINAL} .os-terminal-close`).click();
  await page.waitForTimeout(100);
  s = await terminalState(page);
  check(s.mode === null && s.focus === 'opener' && s.filter === 'none' && !s.held, `Close takes it off, hands focus back and lets the city draw (data-os-mode=${s.mode}, focus ${s.focus}, ${s.filter}, held ${s.held})`);

  // Unmounted while open: the mode leaves with it.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check((await terminalState(page)).held, 'opened again, the city holds once the blur is in');
  await gallery(page, null);
  await page.waitForTimeout(100);
  s = await terminalState(page);
  check(s.mode === null && s.filter === 'none' && !s.held && (await page.locator(GALLERY_TERMINAL).count()) === 0, `unmounted while open, no mode, filter, hold or panel is left (data-os-mode=${s.mode}, ${s.filter}, held ${s.held})`);
  const fresh = errors.slice(before);
  check(fresh.length === 0, `the terminal raised no console error${fresh.length ? `: ${fresh.join(' | ')}` : ''}`);
}

// ---------------------------------------------------------------- the running head's lighting

/** Each head link's route, its drawn colour and whether it is the current place. */
export async function headColours(page: Page): Promise<Array<{ route: string; color: string; current: boolean }>> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>('.runhead-link')].map((a) => ({
      route: a.dataset.route ?? '',
      color: getComputedStyle(a).color,
      current: a.getAttribute('aria-current') === 'page',
    })),
  );
}

/**
 * The lit place is the current one alone (audit 2026-11-17): every idle link draws in one colour and only the
 * aria-current link differs. Taken the way the stills reached each screen: City clicked from the head, the pointer
 * left resting on it, then each screen opened by its address (as the palette, a plate or a brief row would).
 */
export async function navLightingChecks(page: Page): Promise<void> {
  await page.evaluate(() => {
    location.hash = '#/brief';
  });
  await page.waitForSelector('body[data-route="brief"]', { timeout: 8000 });
  await page.locator('.runhead a[data-route="city"]').click();
  await page.waitForSelector('body[data-route="city"]', { timeout: 8000 });
  for (const route of ['brief', 'jobs', 'school', 'treasury', 'settings', 'firms', 'repos']) {
    await page.evaluate((r) => {
      location.hash = `#/${r}`;
    }, route);
    await page.waitForSelector(`body[data-route="${route}"]`, { timeout: 8000 });
    const links = await headColours(page);
    const current = links.filter((l) => l.current);
    const idle = new Set(links.filter((l) => !l.current).map((l) => l.color));
    const ok = current.length === 1 && current[0].route === route && idle.size === 1 && !idle.has(current[0].color);
    check(ok, `on ${route} with the pointer resting on City, every idle head link draws in one colour and only ${route} differs${ok ? '' : `: ${JSON.stringify(links)}`}`);
  }
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height - 40);
}

// ---------------------------------------------------------------- the command palette (Phase 5)

/** The palette's rows as shown: kind, name, state and which is selected. */
async function paletteRows(page: Page): Promise<Array<{ kind: string; name: string; state: string; selected: boolean }>> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.palette-row')].map((r) => ({
      kind: r.querySelector('.palette-kind')?.textContent ?? '',
      name: r.querySelector('.palette-name')?.textContent ?? '',
      state: r.querySelector('.palette-state')?.textContent ?? '',
      selected: r.getAttribute('aria-selected') === 'true',
    })),
  );
}

const paletteOpen = (page: Page): Promise<boolean> => page.evaluate(() => !document.querySelector<HTMLElement>('.palette')!.hidden);
const activeIs = (page: Page, sel: string): Promise<boolean> => page.evaluate((s) => document.activeElement === document.querySelector(s), sel);
const camera = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as { __palimpsest: { camera(): number[] } }).__palimpsest.camera());
const moved = (a: number[], b: number[]): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1;

/** Opens the palette with the keyboard and waits for its first read. */
/** The hostile title the job board posts (ui-test-jobs.ts), shown only as cleaned text wherever it goes. */
const HOSTILE = 'Name the custody columns \u202ein the header <img src=x onerror="window.__pwned=1">';

/** Posts the hostile job unless one stands already; its id when planted here (to withdraw after), else null. */
async function plantHostileJob(page: Page): Promise<string | null> {
  const jobs = await page.evaluate(() => fetch('/api/jobs').then((r) => r.json())) as Array<{ id: string; title: string; status: string }>;
  if (jobs.some((j) => j.title.includes('Name the custody columns') && j.status !== 'withdrawn')) return null;
  const made = await page.evaluate(
    (title) => fetch('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-palimpsest': '1' }, body: JSON.stringify({ repo: 'lantern/assay-kit', title, body: 'The export header should name the custody columns.', tier: 'low' }) }).then((r) => r.json()),
    HOSTILE,
  ) as { id?: string; job?: { id: string } };
  return made.job?.id ?? made.id ?? null;
}

/** The pins layers showing now: the palette's (os-pins-over) and any screen's. */
const pinLayers = (page: Page): Promise<{ palette: number; screens: number; locked: string[] }> =>
  page.evaluate(() => {
    const shown = [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden])')];
    return {
      palette: shown.filter((p) => p.classList.contains('os-pins-over')).length,
      screens: shown.filter((p) => !p.classList.contains('os-pins-over')).length,
      locked: shown.flatMap((p) => [...p.querySelectorAll<HTMLElement>('.os-pin.locked')].map((x) => x.dataset.at ?? '')),
    };
  });

/**
 * The palette's lock (stage 4 Task 10): over the city from home, the row highlighted on a firm locks its tower, one
 * locked pin in the one visible layer; a page has no lock; Escape takes it down. Over the job board, the board's pins
 * step back while the palette is open and come back on Escape, the hostile title shows as text in the row and in the
 * pin's tag, and focus returns where it was.
 */
async function paletteLockChecks(page: Page, firms: FirmView[]): Promise<void> {
  await page.evaluate(() => {
    location.hash = '#/';
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as unknown as { __palimpsest: { home(): void } }).__palimpsest.home());
  await page.waitForTimeout(2500);
  let locked: { id: string; layers: Awaited<ReturnType<typeof pinLayers>> } | null = null;
  for (const f of firms.filter((x) => x.status === 'active')) {
    await openPalette(page);
    await page.keyboard.type(f.name);
    await page.waitForTimeout(250);
    // Down off the firm and back up onto it: the lock follows the highlight.
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    const off = await pinLayers(page);
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(700);
    const layers = await pinLayers(page);
    const rows = await paletteRows(page);
    if (rows[0]?.selected && rows[0].name === f.name && layers.locked.includes(`firm:${f.id}`)) {
      check(!off.locked.includes(`firm:${f.id}`), `ArrowDown off ${f.name} takes its lock off (${off.locked.join(', ') || 'none'})`);
      locked = { id: f.id, layers };
      if (process.env.UI_SHOTS !== '0') await page.screenshot({ path: join(SHOTS, 'palette-lock.png') });
      break;
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  check(!!locked, `the row highlighted on a firm locks its tower over the city (${locked?.id ?? 'no firm locked from home'})`);
  if (locked) {
    check(locked.layers.palette === 1 && locked.layers.screens === 0 && locked.layers.locked.length === 1 && locked.layers.locked[0] === `firm:${locked.id}`, `one visible pins layer, the palette's, with one locked pin: ${JSON.stringify(locked.layers)}`);
    check(await page.evaluate(() => document.querySelectorAll('.os-pins-over .os-lock.on').length === 1), 'the lock is drawn round it');
    // A page has no subject: no lock.
    await page.locator('.palette-input').fill('Treasury');
    await page.waitForTimeout(400);
    const page0 = await pinLayers(page);
    check(page0.locked.length === 0 && (await page.evaluate(() => document.querySelectorAll('.os-pins-over .os-lock.on').length === 0)), `a page highlighted locks nothing (${page0.locked.join(', ') || 'none'})`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const after = await pinLayers(page);
    check(after.palette === 0 && after.locked.length === 0, `Escape takes the palette's lock down: ${JSON.stringify(after)}`);
  }

  // Over the job board: its pins step back, the hostile title is text, Escape brings them back and focus with them.
  await page.evaluate(() => {
    location.hash = '#/jobs';
  });
  await page.waitForSelector('.sheet.jobs .job-row', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(900);
  const board = await pinLayers(page);
  check(board.screens === 1 && board.palette === 0, `the job board shows its own pins: ${JSON.stringify(board)}`);
  const focusSel = '.runhead a[data-route="jobs"]';
  await page.focus(focusSel);
  await openPalette(page);
  const under = await pinLayers(page);
  check(under.screens === 0 && under.palette === 1, `the board's pins step back while the palette is open: ${JSON.stringify(under)}`);
  await page.keyboard.type('custody columns');
  await page.waitForTimeout(700);
  const rows = await paletteRows(page);
  const shownTitle = rows[0]?.name ?? '';
  const tag = await page.evaluate(() => ({
    pin: [...document.querySelectorAll<HTMLElement>('.os-pins-over .os-pin .os-pin-name')].map((n) => n.textContent ?? ''),
    lock: document.querySelector('.os-pins-over .os-lock-name')?.textContent ?? '',
    imgs: document.querySelectorAll('.palette img, .os-pins-over img').length,
    pwned: (window as unknown as { __pwned?: number }).__pwned,
  }));
  check(rows[0]?.kind === 'Job' && shownTitle.startsWith('Name the custody columns') && !shownTitle.includes('\u202e') && tag.imgs === 0 && tag.pwned === undefined, `the hostile title shows as cleaned text in the row: "${shownTitle}"`);
  check(tag.pin.length === 1 && tag.pin[0] === shownTitle && tag.lock === shownTitle, `and as the same text in the pin's tag and the lock's: ${JSON.stringify(tag)}`);
  if (process.env.UI_SHOTS !== '0') await page.screenshot({ path: join(SHOTS, 'palette-over-jobs-lock.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const back = await pinLayers(page);
  check(back.palette === 0 && back.screens === 1, `Escape brings the board's pins back: ${JSON.stringify(back)}`);
  check(await activeIs(page, focusSel), 'and focus returns where it was');
}

async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('.palette:not([hidden])', { timeout: 4000 });
  await page.waitForFunction(() => document.querySelectorAll('.palette-row').length > 0, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(350);
}

/**
 * Cmd+K opens the palette over the city and over a screen; the empty query
 * counts the city and lists pages; typing filters one ranked list; Enter on a
 * district flies the city, on a firm flies to its quarter, on a net opens its
 * school page; Escape and a click outside close it, with focus back where it
 * was; all of it by keyboard. Shots: palette-empty.png and palette-query.png.
 */
export async function paletteChecks(page: Page, errors: string[]): Promise<void> {
  const before = errors.length;
  // The hostile title (Review Focus 5): the job board's checks post it in the full run; alone, it is planted here, and
  // withdrawn after. Neither write is the palette's.
  const planted = await plantHostileJob(page);
  // The palette itself sends no write: every request it makes from here on is a GET.
  const writes: string[] = [];
  const onRequest = (r: Request): void => {
    if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
  };
  page.on('request', onRequest);
  const api = <T>(path: string): Promise<T> => page.evaluate((p) => fetch(p).then((r) => r.json()), path) as Promise<T>;
  const repos = await api<Repo[]>('/api/repos');
  const firms = await api<FirmView[]>('/api/firms');
  const city = await api<District[]>('/api/city');
  const school = await api<{ nets: Array<{ net: string }> }>('/api/school');
  const standing = repos.filter((r) => r.connected && city.some((d) => d.repo === r.fullName));

  // From the city, by the keyboard, with focus on a link of the running head first so its return can be seen.
  await page.evaluate(() => {
    location.hash = '#/';
  });
  await page.waitForTimeout(600);
  await page.focus('.runhead a[data-route="jobs"]');
  await openPalette(page);
  check(await paletteOpen(page), 'Cmd+K opens the palette over the city');
  check(await activeIs(page, '.palette-input'), 'the palette takes focus into its field');
  check(await page.evaluate(() => document.querySelector('.palette')?.getAttribute('role') === 'dialog' && document.querySelector('.palette')?.getAttribute('aria-modal') === 'true' && document.querySelector('.palette-input')?.getAttribute('role') === 'combobox' && document.querySelector('.palette-list')?.getAttribute('role') === 'listbox'), 'the palette is a dialog with a combobox over a listbox, labelled for a screen reader');
  let rows = await paletteRows(page);
  const foot = (await page.locator('.palette-foot').textContent()) ?? '';
  check(/^The city holds \d+ districts? and \d+ floors?, \d+ firms? and \d+ agents?\.$/.test(foot), `the empty query counts what the city holds: "${foot}"`);
  check(rows.length > 0 && rows[0].selected && rows.some((r) => r.kind === 'Page' && r.name === 'Treasury'), `the empty query lists the pages with the first row selected (${rows.length} rows)`);
  await page.screenshot({ path: join(SHOTS, 'palette-empty.png') });
  // Tab stays inside.
  await page.keyboard.press('Tab');
  check(await activeIs(page, '.palette-input'), 'Tab keeps focus inside the palette');
  // Arrow keys move the selection and the field says which row is active.
  await page.keyboard.press('ArrowDown');
  rows = await paletteRows(page);
  check(rows[1]?.selected === true && (await page.evaluate(() => document.querySelector('.palette-input')?.getAttribute('aria-activedescendant'))) === 'palette-opt-1', 'ArrowDown moves the selection and aria-activedescendant follows');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  rows = await paletteRows(page);
  check(rows.at(-1)?.selected === true, 'ArrowUp from the first row wraps to the last');
  // Escape closes and focus returns to the link that had it.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check(!(await paletteOpen(page)), 'Escape closes the palette');
  check(await activeIs(page, '.runhead a[data-route="jobs"]'), 'focus returns to where it was before the palette opened');
  check(await page.evaluate(() => document.body.dataset.route === 'city'), 'Escape in the palette does not leave the city or close anything else');

  // A district: the query filters one ranked list, the first row the repo by prefix, and Enter flies the city to it.
  const target = standing[0];
  if (target) {
    const prefix = target.fullName.slice(0, 5);
    await openPalette(page);
    await page.keyboard.type(prefix);
    await page.waitForTimeout(250);
    rows = await paletteRows(page);
    check(rows[0]?.kind === 'District' && rows[0].name === target.fullName && /\d+ floors?/.test(rows[0].state), `typing "${prefix}" puts the district ${target.fullName} first with its floors: ${JSON.stringify(rows[0])}`);
    check(rows.every((r) => new RegExp(prefix, 'i').test(`${r.name} ${r.state}`) || r.kind !== 'Page'), 'every row shown answers to the query');
    await page.screenshot({ path: join(SHOTS, 'palette-query.png') });
    const cam0 = await camera(page);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1600);
    check(!(await paletteOpen(page)), 'Enter closes the palette');
    check(await page.evaluate(() => document.body.dataset.route === 'city') && moved(cam0, await camera(page)), 'Enter on a district flies the city to its tower');
  } else check(false, 'a standing district for the palette to fly to');

  // A firm: Enter flies to its quarter when it stands, else opens its page.
  const firm = firms.find((f) => f.status === 'active') ?? firms[0];
  if (firm) {
    await openPalette(page);
    await page.keyboard.type(firm.name);
    await page.waitForTimeout(250);
    rows = await paletteRows(page);
    check(rows[0]?.kind === 'Firm' && rows[0].name === firm.name && /credits, \d+ agents?|Bankrupt/.test(rows[0].state), `typing the firm's name puts ${firm.name} first with its balance: ${JSON.stringify(rows[0])}`);
    const cam0 = await camera(page);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1600);
    const route = await page.evaluate(() => document.body.dataset.route);
    const hash = await page.evaluate(() => location.hash);
    check((route === 'city' && moved(cam0, await camera(page))) || hash === `#/firms/${encodeURIComponent(firm.id)}`, `Enter on a firm flies to its quarter or opens its page (${route} ${hash})`);
  } else check(false, 'a firm for the palette to go to');

  // A school page: a net by its name, Enter opens it; and the palette opens over a screen too.
  const net = school.nets.find((n) => n.net === 'triage') ?? school.nets[0];
  if (net) {
    await page.evaluate(() => {
      location.hash = '#/jobs';
    });
    await page.waitForTimeout(700);
    await openPalette(page);
    check(await paletteOpen(page), 'Cmd+K opens the palette over a screen');
    await page.keyboard.type('Triage');
    await page.waitForTimeout(250);
    rows = await paletteRows(page);
    check(rows[0]?.kind === 'Net' && rows[0].name === 'Triage' && rows[0].state.length > 0, `typing "Triage" puts the net first with its trust: ${JSON.stringify(rows[0])}`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
    check((await page.evaluate(() => location.hash)) === '#/school/nets/triage' && (await page.evaluate(() => document.body.dataset.route)) === 'net', 'Enter on a net opens its school page');
  } else check(false, 'a net for the palette to open');

  // Nothing answers: said plainly. A click outside closes. The Find word in the head opens it too, and recent picks rise.
  await openPalette(page);
  await page.keyboard.type('zqxv');
  await page.waitForTimeout(250);
  check((await paletteRows(page)).length === 0 && /Nothing in the city answers to/.test((await page.locator('.palette-foot').textContent()) ?? ''), 'a query nothing answers says so');
  await page.mouse.click(30, 900);
  await page.waitForTimeout(200);
  check(!(await paletteOpen(page)), 'a click outside closes the palette');
  await page.locator('.runhead-find').click();
  await page.waitForTimeout(500);
  rows = await paletteRows(page);
  check(await paletteOpen(page) && rows[0]?.kind === 'Net' && rows[0].name === 'Triage', `Find in the running head opens the palette, the last pick first: ${JSON.stringify(rows[0])}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // The signature (stage 4 Task 10): the highlighted row's subject locks in the city, through the palette's own pins.
  await paletteLockChecks(page, firms);
  page.off('request', onRequest);
  check(writes.length === 0, `the palette sends no write (${writes.join(', ') || 'none'})`);
  if (planted) await page.evaluate((id) => fetch(`/api/jobs/${id}/withdraw`, { method: 'POST', headers: { 'x-palimpsest': '1' } }), planted);
  const fresh = errors.slice(before);
  check(fresh.length === 0, `the palette raised no console error${fresh.length ? `: ${fresh.join(' | ')}` : ''}`);
  await page.evaluate(() => {
    location.hash = '#/';
  });
  await page.waitForTimeout(600);
}
