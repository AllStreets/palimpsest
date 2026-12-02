/**
 * The market's switches on the Repos screen, the district page and the
 * provider settings (Task 40), run by tools/ui-test.ts on its own engine
 * (port UI_PORT, default 4779, a temp home) after the treasury's checks, on the sample
 * economy. gh, git and `ollama list` go to the sample stand-in; the API key
 * goes to the sample keychain in this process's memory (installKeychainStandIn),
 * so `security` never runs and no keychain on this Mac is touched; the Codex
 * and Gemini readings come from the sample home's own fixtures.
 *
 * Saves repos.png, district.png, settings-providers.png, settings-caps.png and
 * settings-privacy.png (as market-*.png) at 1600 x 1000 for the quality rounds.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Page, Response } from 'playwright';

import { SAMPLE_USED } from '../engine/sample.js';
import { PUSH_MODE_NEEDS } from '../shared/market-rules.js';
import type { Job, ProviderUsage, Repo } from '../shared/types.js';
import { answered, holdPageContract, holdReposContract, holdSettingsContract, KEY_SHAPE, pagesRecorder, pushRefusedByEngine, type ReposCall, reposRecorder, type SettingsCall, settingsRecorder, settingsRed } from './ui-test-screens.js';

type Check = (ok: boolean, what: string) => void;

const BRIEF_SENTENCE = 'A repo is audited by itself only once, the first time its market opens; any repo can be audited from its district page at any time.';
const DIST = process.env.PALIMPSEST_DIST ?? join(process.cwd(), 'dist');
const SIZE = { width: 1600, height: 1000 };
/** A made-up key in the shape the engine accepts. It exists only in this test and the stand-in's memory. */
const FAKE_KEY = 'sk-ant-api03-UITESTONLY-qz7Jm2Lw9Xc4Rv8Tn';

async function within(page: Page, ms: number, ok: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await ok().catch(() => false)) return true;
    await page.waitForTimeout(80);
  }
  return false;
}

async function api<T>(page: Page, path: string): Promise<T> {
  return (await page.evaluate((p) => fetch(p).then((r) => r.json()), path)) as T;
}

async function go(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    location.hash = h;
  }, hash);
}

/**
 * A harness job proposed and waiting on him. The economy leaves one on
 * assay-kit, but the job board's checks accept it earlier in a full run: then
 * one is proposed (as an analysis would) on a sample repo that has none.
 */
async function proposedHarness(page: Page): Promise<Job | undefined> {
  const waiting = (await api<Job[]>(page, '/api/jobs?status=proposed')).find((j) => j.source === 'harness');
  if (waiting) return waiting;
  const { proposeHarnessJob, listJobs } = await import('../engine/market/jobs.js');
  const { getRepo } = await import('../engine/repos.js');
  for (const name of ['lantern/assay-kit', 'kestrel/fieldnotes', 'alder/blank-slate']) {
    const r = getRepo(name);
    if (!r?.connected || listJobs({ repo: name, source: 'harness' }).some((j) => j.status !== 'merged')) continue;
    const j = proposeHarnessJob(r);
    if (j.status === 'proposed') return j;
  }
  return undefined;
}

const repoOf = async (page: Page, fullName: string): Promise<Repo | undefined> => (await api<Repo[]>(page, '/api/repos')).find((r) => r.fullName === fullName);
const rowSel = (fullName: string): string => `.sheet.repos .repo-row[data-repo="${fullName}"]`;

/**
 * Installs the sample keychain in front of the UI test engine's spawner. Its
 * home has no sample marker, so the engine never enters sample mode and keeps
 * the real spawner: without this the API key route's `security -i` would
 * start. The runner side is already the sample stand-in (sampleGh answers
 * `security`).
 */
export async function installKeychainStandIn(): Promise<void> {
  const { getSpawner, setSpawner } = await import('../engine/exec.js');
  const { sampleSpawner, withSampleKeychain } = await import('../engine/sample.js');
  const next = withSampleKeychain(getSpawner());
  // Keep awake is switched on and off here: caffeinate is never started either.
  setSpawner((cmd, args, opts) => (/(^|\/)caffeinate$/.test(cmd) ? sampleSpawner(cmd, args, opts) : next(cmd, args, opts)));
}

/** Returns how many refusals (409s) it provoked on purpose, which show in the console and are excused by the caller. */
export async function marketChecks(page: Page, check: Check, shots: string): Promise<number> {
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const { haltRepo } = await import('../engine/market/runs.js');
  const { patchSettings, getSettings } = await import('../engine/settings.js');
  const { sampleKeychain } = await import('../engine/sample.js');
  const savedSettings = getSettings();
  let refusals = 0;
  try {
    refusals += await repoChecks(page, check, shots, haltRepo);
    refusals += await districtChecks(page, check, shots);
    await settingsChecks(page, check, shots, sampleKeychain.isSet);
  } finally {
    patchSettings({ auditOnConnect: savedSettings.auditOnConnect, auditModel: savedSettings.auditModel, auditMaxCredits: savedSettings.auditMaxCredits, claudeConcurrency: savedSettings.claudeConcurrency, keepAwake: savedSettings.keepAwake, hardStopPct: savedSettings.hardStopPct, bidWindowSec: savedSettings.bidWindowSec });
    sampleKeychain.reset();
    if (before) await page.setViewportSize(before);
  }
  return refusals;
}

// ---------------------------------------------------------------- the Repos screen

async function repoChecks(
  page: Page,
  check: Check,
  shots: string,
  haltRepo: (fullName: string, reason: string) => unknown,
): Promise<number> {
  const harbor = 'tidewater/harbor-ledger';
  const assay = 'lantern/assay-kit';
  const quarry = 'ferro/quarry';
  // The harbor repo carries every check (its tree is a Vite app); assay-kit has tests and no build.
  check((await repoOf(page, assay))?.checks?.build === null && !!(await repoOf(page, assay))?.checks?.test, 'assay-kit has a test command and no build command');
  haltRepo(quarry, 'Three failed inspections in a row');

  // Every write the script's clicks make on the Repos screen, and the ones it means to make (the Repos contract, Task 7).
  const recorder = reposRecorder(page);
  const meant: ReposCall[] = [];
  const mean = (method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path, body });
  };
  try {
    await repoScreenChecks(page, check, shots, mean, { harbor, assay, quarry });
    await page.waitForTimeout(300);
    recorder.stop();
    holdReposContract('market', recorder.calls, meant, check, shots);
  } finally {
    recorder.stop();
  }

  // The engine's own refusal of push mode (a stubbed 409), past the recorded part so the contract stays main's (Task 8).
  const refused = await pushRefusedByEngine(page, check, shots);

  // The row name opens the district page (a look: no write, and past the recorded part).
  await page.locator(`${rowSel(harbor)} a.repo-name`).click();
  check(await within(page, 5000, async () => (await page.evaluate(() => document.body.dataset.route)) === 'repo'), 'clicking the name opens the district page');
  return refused;
}

async function repoScreenChecks(
  page: Page,
  check: Check,
  shots: string,
  mean: (method: string, path: string, body?: Record<string, unknown>) => void,
  { harbor, assay, quarry }: { harbor: string; assay: string; quarry: string },
): Promise<void> {
  await go(page, '#/repos');
  const shown = await within(page, 8000, async () => (await page.locator(`${rowSel(harbor)} [role="switch"].market`).count()) === 1);
  check(shown, 'every connected repo carries a Market switch');
  if (!shown) return;
  for (const r of await api<Repo[]>(page, '/api/repos')) {
    if (!r.connected) continue;
    const sw = page.locator(`${rowSel(r.fullName)} [role="switch"].market`);
    if ((await sw.count()) === 1) check((await sw.getAttribute('aria-checked')) === String(r.market), `${r.fullName}'s Market switch shows what is stored (${r.market ? 'on' : 'off'})`);
  }
  const off = (await api<Repo[]>(page, '/api/repos')).find((r) => r.connected && !r.market && r.fullName !== harbor);
  check(!!off, 'a connected repo starts with the market off');

  // The market switch patches `market` and nothing else.
  const patches: string[] = [];
  const onReq = (r: { method(): string; url(): string; postData(): string | null }) => {
    if (r.method() === 'PATCH' && /\/api\/repos\//.test(r.url())) patches.push(r.postData() ?? '');
  };
  page.on('request', onReq);
  const target = off?.fullName ?? harbor;
  await page.locator(`${rowSel(target)} [role="switch"].market`).click();
  mean('PATCH', `/api/repos/${target}`, { market: true });
  check(await within(page, 4000, async () => (await repoOf(page, target))?.market === true), `the Market switch turns the market on for ${target}`);
  page.off('request', onReq);
  check(patches.length === 1 && JSON.stringify(JSON.parse(patches[0] || '{}')) === '{"market":true}', `as one PATCH of market alone (${patches.join(' | ')})`);
  check((await page.locator(`${rowSel(target)} [role="switch"].market`).getAttribute('aria-checked')) === 'true', 'and the switch shows on');
  await page.locator(`${rowSel(target)} [role="switch"].market`).click();
  mean('PATCH', `/api/repos/${target}`, { market: false });
  check(await within(page, 4000, async () => (await repoOf(page, target))?.market === false), 'and off again');

  // Each ready row says when its README was last audited, or that it never was; the word links to the district page.
  const auditedLink = page.locator(`${rowSel(harbor)} a.repo-audited`);
  const auditedText = ((await auditedLink.textContent()) ?? '').trim();
  check(/^audited /.test(auditedText) && !/never/.test(auditedText), `the harbor repo reads audited (${auditedText})`);
  check((await auditedLink.getAttribute('href')) === `#/repos/${harbor}`, 'and links to its district page');
  const unaudited = (await api<Repo[]>(page, '/api/repos')).find((r) => r.connected && r.status === 'ready' && !r.auditedAt);
  check(!!unaudited, 'a connected repo has never been audited');
  if (unaudited) check(((await page.locator(`${rowSel(unaudited.fullName)} a.repo-audited`).textContent()) ?? '').trim() === 'never audited', `and its row reads never audited (${unaudited.fullName})`);
  const built = (await readdir(join(DIST, 'assets'))).filter((f) => f.endsWith('.js'));
  const bundle = (await Promise.all(built.map((f) => readFile(join(DIST, 'assets', f), 'utf8')))).join('\n');
  check(built.length > 0 && !/market opens|when the market|opens later/i.test(bundle.split(BRIEF_SENTENCE).join('')), 'no built script says when the market opens');

  // Push mode beside it: the note says what it does; without a build command the switch is disabled and says why.
  check(((await page.locator(`${rowSel(harbor)} .repo-push .repo-push-note`).textContent()) ?? '').trim() === 'merges to main after inspection; needs a test and a build command', 'the push note says what push mode does and needs');
  const assayPush = page.locator(`${rowSel(assay)} [role="switch"].push`);
  check((await assayPush.getAttribute('aria-disabled')) === 'true', 'push mode is disabled on the repo without a build command');
  const why = ((await page.locator(`${rowSel(assay)} .repo-push-why`).textContent()) ?? '').trim();
  check(why === PUSH_MODE_NEEDS, `and says why beside it (${why})`);
  const describedBy = (await assayPush.getAttribute('aria-describedby')) ?? '';
  check(describedBy !== '' && (await page.locator(`[id="${describedBy}"]`).textContent())?.trim() === PUSH_MODE_NEEDS, "the reason is the switch's description");
  await assayPush.click({ force: true });
  await page.waitForTimeout(300);
  check((await assayPush.getAttribute('aria-checked')) === 'false' && (await repoOf(page, assay))?.pushMode === false, 'clicking the disabled switch changes nothing');
  check((await page.locator(`${rowSel(harbor)} [role="switch"].push`).getAttribute('aria-disabled')) !== 'true', 'push mode stays open where both commands exist');

  // A halted repo says so, with Resume.
  const halt = page.locator(`${rowSel(quarry)} .repo-halt`);
  check(await within(page, 5000, async () => (await halt.count()) === 1), 'a halted repo shows a halted line');
  // Screens redesign stage 4 Task 8: the row's first readout is halted, in the fail ink; the line holds the reason and Resume.
  const haltOut = page.locator(`${rowSel(quarry)} .repo-status .os-readout-v`).first();
  const haltInk = await haltOut.evaluate((v) => v.getAttribute('style') ?? '').catch(() => '');
  check(((await haltOut.textContent()) ?? '').trim() === 'halted' && /--os-fail/.test(haltInk), `the row reads halted first, in the fail ink (${haltInk})`);
  check(/Three failed inspections/.test((await halt.textContent()) ?? ''), `with its reason (${((await halt.textContent()) ?? '').trim()})`);
  const resume = halt.locator('button.repo-resume');
  check((await resume.count()) === 1 && (await resume.getAttribute('data-weight')) === 'spend', 'and a Resume key, a spend');

  // A harness proposal waiting on him (the job board's checks may have accepted assay-kit's): a line links to its job.
  const harness = await proposedHarness(page);
  check(!!harness, `a harness job waits proposed (${harness?.repo ?? 'none'})`);
  const harnessRepo = harness?.repo ?? assay;
  await within(page, 4000, async () => (await page.locator(`${rowSel(harnessRepo)} .repo-harness a`).count()) === 1);
  const harnessLine = page.locator(`${rowSel(harnessRepo)} .repo-harness a`);
  check((await harnessLine.count()) === 1 && (await harnessLine.getAttribute('href')) === `#/jobs/${harness?.id}`, `a "harness proposed" line links to the job (${await harnessLine.getAttribute('href').catch(() => null)})`);
  check(/harness proposed/i.test((await page.locator(`${rowSel(harnessRepo)} .repo-harness`).textContent()) ?? ''), 'and says a harness is proposed');
  check((await harnessLine.getAttribute('data-weight')) === 'look', 'as a look key');

  // The row name opens the district page.
  const name = page.locator(`${rowSel(harbor)} a.repo-name`);
  check((await name.getAttribute('href')) === '#/repos/tidewater/harbor-ledger', `the row name links to the district page (${await name.getAttribute('href')})`);
  await page.locator(`${rowSel(assay)}`).scrollIntoViewIfNeeded();
  await page.locator('.sheet.repos .sheet-body').evaluate((b) => {
    b.scrollTop = 0;
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'market-repos.png') });

  await resume.click();
  mean('POST', `/api/repos/${quarry}/resume`);
  check(await within(page, 5000, async () => (await repoOf(page, quarry))?.halted === null), 'Resume clears the halt');
  check(await within(page, 4000, async () => (await halt.count()) === 0), 'and the halted line goes');
}

// ---------------------------------------------------------------- the district page

/**
 * The district page, with every write it sends held to its contract (screens redesign stage 5, Task 14:
 * tools/fixtures/district-act-calls.json, key `market`). The writes no step reached before are planted after the
 * district's own checks: the label, the preview, Push mode, the market switch, In the city both ways (answered in
 * the engine's place, so no district is built or freed) and Resume on a repo halted here.
 */
async function districtChecks(page: Page, check: Check, shots: string): Promise<number> {
  const recorder = pagesRecorder(page);
  const meant: ReposCall[] = [];
  const mean = (method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path, body });
  };
  recorder.at('market');
  try {
    if (!(await districtSteps(page, check, shots, mean))) return 0;
    await page.waitForTimeout(300);
    recorder.at(null);
    recorder.stop();
    holdPageContract('district', 'market', recorder.calls.market ?? [], meant, check, shots);
  } finally {
    recorder.stop();
  }
  // Past the recorded part (stage 5 Task 17): a protected main planted in the engine, and the engine's own refusal of
  // push mode (a stubbed 409), so the contract stays main's.
  await districtProtected(page, check, shots);
  return districtPushRefused(page, check, shots);
}

/** The red the grant wears (os tokens --os-red). */
const GRANT_RED = /255, 85, 50/;

/**
 * The page on the screens layer (stage 5, Task 17): the shell, the tower down its edge, the subject locked, push mode
 * the grant and red only while on. Reads only.
 */
async function districtShell(page: Page, check: Check, shots: string): Promise<void> {
  const harbor = 'tidewater/harbor-ledger';
  const shell = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.sheet.district')!;
    const faces = [...root.querySelectorAll<HTMLElement>('.sheet-head *, .sheet-body *')].filter((e) => /Plex|Newsreader/.test(getComputedStyle(e).fontFamily)).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`);
    const push = root.querySelector<HTMLElement>('.district-switches [role="switch"].push');
    const sws = [...root.querySelectorAll<HTMLElement>('.district-switches [role="switch"]')].map((b) => Math.round(b.getBoundingClientRect().right));
    return {
      panel: root.classList.contains('os-panel') && root.classList.contains('os-page'),
      trail: (root.querySelector('.os-trail')?.textContent ?? '').replace(/\s+/g, ''),
      faces,
      weights: [...root.querySelectorAll<HTMLElement>('.district-switches [role="switch"]')].map((b) => `${[...b.classList].find((c) => ['connect', 'market', 'push', 'deps'].includes(c))}=${b.dataset.weight}`).join(','),
      pushInk: push ? getComputedStyle(push.querySelector('.os-switch-word')!).color : '',
      column: new Set(sws).size,
      ticks: root.querySelectorAll('.rp-tower .rp-floor').length,
      cap: root.querySelector('.district-checks .rp-cap')?.textContent ?? '',
    };
  });
  const city = await api<Array<{ repo: string; tower: { floors: unknown[] } }>>(page, '/api/city');
  const floors = city.find((d) => d.repo === harbor)?.tower.floors.length ?? 0;
  check(shell.panel && /^Repos\/harbor-ledger$/.test(shell.trail) && shell.faces.length === 0, `the district page is on the page shell, its trail back to Repos, no old face left (${JSON.stringify({ ...shell, faces: shell.faces.slice(0, 4) })})`);
  check(shell.weights === 'connect=decide,market=decide,push=grant,deps=decide' && shell.column === 1, `its switches stand in one column, Push mode the grant, Dependabot a decision (${shell.weights}; ${shell.column} column)`);
  check(!GRANT_RED.test(shell.pushInk), `push mode off is not red (${shell.pushInk})`);
  check(shell.ticks === Math.min(floors, 160) && floors > 0, `the tower runs down the page's edge, a tick a floor (${shell.ticks} of ${floors})`);
  check(/2\.5 times/.test(shell.cap), `the checks say their cap is sized from the baseline (${shell.cap})`);
  // A tick names its floor on hover.
  const tick = page.locator('.sheet.district .rp-tower .rp-floor').last();
  await tick.hover();
  const tip = page.locator('.sheet.district .rp-tower-tip');
  check(await within(page, 2000, async () => (await tip.isVisible()) && ((await tip.textContent()) ?? '').trim().length > 3), `a floor's tick names it on hover (${((await tip.textContent().catch(() => '')) ?? '').trim().slice(0, 60)})`);
  // The subject: the district's pin, locked while no row is aimed at.
  await page.mouse.move(SIZE.width - 40, SIZE.height / 2);
  check(await within(page, 2000, async () => !(await tip.isVisible())), 'and lets the name go when the pointer leaves');
  await page.evaluate(() => (window as unknown as { __palimpsest: { home(): void } }).__palimpsest.home());
  const subjectAt = `.os-pins:not([hidden]) .os-pin[data-at="repo:${harbor}"]`;
  check(await within(page, 6000, async () => (await page.locator(subjectAt).count()) === 1), 'the page pins its district as its subject');
  check(await within(page, 6000, async () => (await page.locator(`${subjectAt}.locked`).count()) === 1 || ((await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()) ?? '') === 'harbor-ledger'), `and locks it while no row is aimed at (${await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent().catch(() => '')})`);
  const pins = await page.locator('.os-pins:not([hidden]) .os-pin').count();
  check(pins <= 21, `its pins are capped as the shell caps them (${pins})`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'market-district-shell.png') });
}

/** A protected main planted on the harbor: the engine's sentence under Push mode, the figure in the head, then cleared. */
async function districtProtected(page: Page, check: Check, shots: string): Promise<void> {
  const harbor = 'tidewater/harbor-ledger';
  const { updateRepoMarket } = await import('../engine/repos.js');
  const was = (await repoOf(page, harbor))?.protectedBranch ?? null;
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  updateRepoMarket(harbor, { protectedBranch: { branch: 'main', at, detail: 'protected branch hook declined' } });
  try {
    await go(page, '#/repos');
    await page.waitForTimeout(200);
    await go(page, `#/repos/${harbor}`);
    const said = page.locator('.sheet.district .rp-protected');
    check(await within(page, 6000, async () => /^main is protected, so push mode opens a PR and merges it\. Found .+; push mode tries a direct push again from .+\.$/.test(((await said.textContent()) ?? '').trim())), `a protected main says so under Push mode, in the engine's words, with its week (${((await said.textContent().catch(() => '')) ?? '').trim()})`);
    check(((await page.locator('.sheet.district .fp-head-reads').textContent()) ?? '').includes('main protected'), 'and the head says main protected');
    await page.locator('.sheet.district .district-switches').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'market-district-protected.png') });
  } finally {
    updateRepoMarket(harbor, { protectedBranch: was });
  }
}

/** The engine refuses push mode (a stubbed 409): its reason stands under the switch, and the switch goes back off. Returns the 409s it provoked. */
async function districtPushRefused(page: Page, check: Check, shots: string): Promise<number> {
  const harbor = 'tidewater/harbor-ledger';
  const r = await repoOf(page, harbor);
  if (!r || r.pushMode || !r.checks?.test || !r.checks?.build) {
    check(false, `the harbor can take push mode for the engine's refusal (${r?.pushMode ? 'on' : 'no checks'})`);
    return 0;
  }
  const reason = 'Push mode is refused here: the engine says the build command failed on main.';
  const glob = `**/api/repos/${harbor}`;
  let asked = 0;
  await page.route(glob, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    asked++;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: reason }) });
  });
  try {
    await go(page, `#/repos/${harbor}`);
    const sw = page.locator('.sheet.district .district-switches [role="switch"].push');
    check(await within(page, 6000, async () => (await sw.count()) === 1 && (await sw.getAttribute('aria-disabled')) === null), 'the harbor’s push switch stands free');
    await sw.click();
    const why = page.locator('.sheet.district #district-why-push');
    check(await within(page, 4000, async () => ((await why.textContent()) ?? '').trim() === reason) && asked === 1, `the engine's 409 reason stands under push mode (${asked} asked)`);
    check(((await sw.getAttribute('aria-describedby')) ?? '').split(' ').includes('district-why-push'), 'as the switch’s description');
    check(await within(page, 4000, async () => (await sw.getAttribute('aria-checked')) === 'false'), 'and the switch goes back off');
    check((await repoOf(page, harbor))?.pushMode === false, 'and push mode is not stored');
    await page.screenshot({ path: join(shots, 'market-district-push-refused.png') });
  } finally {
    await page.unroute(glob);
  }
  return asked;
}

async function districtSteps(page: Page, check: Check, shots: string, mean: (method: string, path: string, body?: Record<string, unknown>) => void): Promise<boolean> {
  const harbor = 'tidewater/harbor-ledger';
  const harborPath = `/api/repos/${harbor}`;
  await go(page, '#/repos/tidewater/harbor-ledger');
  const sheet = page.locator('.sheet.district');
  const shown = await within(page, 6000, async () => (await sheet.locator('.check-row[data-check]').count()) === 6);
  check(shown, `the district page lists six checks (${await sheet.locator('.check-row[data-check]').count()})`);
  if (!shown) return false;
  check(((await sheet.locator('.sheet-title').textContent()) ?? '').trim() === 'harbor-ledger', "titled with the repo's name");
  check((await page.locator('.runhead-link[data-route="repos"]').getAttribute('aria-current')) === 'page', 'the running head marks Repos');
  check((await sheet.locator('.detail-trail a').first().getAttribute('href')) === '#/repos', 'the trail leads back to Repos');
  for (const k of ['connect', 'market', 'push']) check((await sheet.locator(`.district-switches [role="switch"].${k}`).count()) === 1, `it carries the ${k} switch`);
  check((await sheet.locator('input.district-label').inputValue()) === 'palimpsest', 'and the label');
  const names = await sheet.locator('.check-row[data-check]').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.check));
  check(names.join(',') === 'install,test,typecheck,lint,build,screenshot', `in order: ${names.join(', ')}`);
  const testRow = sheet.locator('.check-row[data-check="test"]');
  check(((await testRow.locator('.check-src').textContent()) ?? '').trim() === 'detected', `a detected command says so (${await testRow.locator('.check-src').textContent()})`);

  // The network its jobs may reach, from its ecosystems, read only.
  const hosts = await sheet.locator('.district-network .net-host').allTextContents();
  check(hosts.includes('registry.npmjs.org'), `the network names the npm registry (${hosts.join(', ')})`);
  // Its section's Why key only opens its sentence (a look); nothing in it changes the network.
  check((await sheet.locator('.district-network input, .district-network button:not(.fp-why-key)').count()) === 0, 'and offers nothing to change');
  check((await sheet.locator('.district-halt').count()) === 1 && /strike/i.test((await sheet.locator('.district-halt').textContent()) ?? ''), 'the halt state and strikes are shown');
  check((await sheet.locator('.district-strikes .strike').count()) === 3, 'three strike marks, as three halt the repo');
  check((await sheet.locator('.district-jobs .djob').count()) > 0, `the jobs on this repo are listed (${await sheet.locator('.district-jobs .djob').count()})`);
  check((await sheet.locator('.district-floors').count()) === 1, 'floors earned are shown');
  check((await sheet.locator('.district-note').count()) === 0 && (await sheet.locator('.district-autonomy').count()) === 1, 'and its autonomy in place of the old note');
  await sheet.locator('.sheet-body').evaluate((b) => {
    b.scrollTop = 0;
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'market-district.png') });
  await districtShell(page, check, shots);

  // Save a test command: Enter stores it, and the row says he set it.
  const cmd = 'npm test -- --run';
  const input = testRow.locator('input.check-cmd');
  await input.fill(cmd);
  mean('PATCH', harborPath, { checks: { test: cmd } });
  await input.press('Enter');
  check(await within(page, 4000, async () => (await repoOf(page, harbor))?.checks?.test === cmd), 'a test command typed and Entered is stored');
  check(await within(page, 3000, async () => ((await testRow.locator('.check-src').textContent()) ?? '').trim() === 'set by you'), `and the row says set by you (${await testRow.locator('.check-src').textContent()})`);
  check(((await sheet.locator('.check-row[data-check="build"] .check-src').textContent()) ?? '').trim() === 'detected', 'the others still say detected');
  check(((await input.getAttribute('aria-describedby')) ?? '').split(' ').includes((await testRow.locator('.check-src').getAttribute('id')) ?? '-'), 'the input is described by where its command came from');

  // Emptying a command leaves nothing to call his: it reads none.
  const lint = sheet.locator('.check-row[data-check="lint"]');
  await lint.locator('input.check-cmd').fill('');
  mean('PATCH', harborPath, { checks: { lint: null } });
  await lint.locator('input.check-cmd').press('Enter');
  check(await within(page, 4000, async () => (await repoOf(page, harbor))?.checks?.lint === null), 'an emptied command is stored as none');
  check(await within(page, 3000, async () => ((await lint.locator('.check-src').textContent()) ?? '').trim() === 'none'), `and the row says none, not set by you (${await lint.locator('.check-src').textContent()})`);

  // Add a screenshot route.
  const routes = (await repoOf(page, harbor))?.checks?.shots ?? [];
  const add = sheet.locator('input.shot-add');
  await add.fill('/berths');
  mean('PATCH', harborPath, { checks: { shots: [...routes, '/berths'] } });
  await add.press('Enter');
  check(await within(page, 4000, async () => ((await repoOf(page, harbor))?.checks?.shots ?? []).includes('/berths')), 'a screenshot route added is stored');
  const after = (await repoOf(page, harbor))?.checks?.shots ?? [];
  check(after.length === routes.length + 1 && routes.every((r) => after.includes(r)), `beside the routes it had (${after.join(', ')})`);
  check(await within(page, 3000, async () => (await sheet.locator('.shot-route', { hasText: '/berths' }).count()) === 1), 'and listed');
  const bad = 'no slash';
  await add.fill(bad);
  await add.press('Enter');
  await page.waitForTimeout(300);
  check(!((await repoOf(page, harbor))?.checks?.shots ?? []).includes(bad) && /\//.test((await sheet.locator('.shot-why').textContent()) ?? ''), 'a route without a leading slash is refused, and says why');
  mean('PATCH', harborPath, { checks: { shots: routes } });
  await sheet.locator('.shot-route', { hasText: '/berths' }).locator('button.shot-remove').click();
  check(await within(page, 4000, async () => !((await repoOf(page, harbor))?.checks?.shots ?? []).includes('/berths')), 'and a route can be removed');

  // A harness proposal is accepted from its district.
  const harness = await proposedHarness(page);
  const repoName = harness?.repo ?? 'lantern/assay-kit';
  await go(page, `#/repos/${repoName}`);
  const accept = sheet.locator('.district-jobs button.djob-accept');
  check(await within(page, 5000, async () => (await accept.count()) === 1), `the ${repoName} district offers Accept on its proposed harness job`);
  mean('POST', `/api/jobs/${harness?.id}/accept`);
  await accept.click();
  check(await within(page, 5000, async () => (await api<Job[]>(page, `/api/jobs?repo=${encodeURIComponent(repoName)}`)).find((j) => j.id === harness?.id)?.status === 'open'), 'Accept opens the harness job');
  check((await sheet.locator('.district-switches [role="switch"].push').getAttribute('aria-disabled')) === 'true', 'and push mode stays disabled there, with no build command');

  // ------------------------------------------------------------ the writes no step reached (Task 14), planted
  const patched = (path: string, act: () => Promise<unknown>): Promise<boolean> => answered(page, 'PATCH', new RegExp(`^${path}$`), act);
  await go(page, '#/repos/tidewater/harbor-ledger');
  check(await within(page, 6000, async () => (await sheet.locator('.check-row[data-check]').count()) === 6 && ((await sheet.locator('.sheet-title').textContent()) ?? '').trim() === 'harbor-ledger'), 'back on the harbor’s district');
  // The label, changed and set back.
  const label = sheet.locator('input.district-label');
  const wasLabel = (await repoOf(page, harbor))?.label ?? 'palimpsest';
  for (const v of [`${wasLabel}-ui`, wasLabel]) {
    await label.fill(v);
    mean('PATCH', harborPath, { label: v });
    check(await patched(harborPath, () => label.press('Enter')), `the label sends ${v}`);
    check(await within(page, 4000, async () => (await repoOf(page, harbor))?.label === v), `and ${v} is stored`);
  }
  // The preview: another kind, another folder, then both set back.
  const was = (await repoOf(page, harbor))?.checks?.preview ?? null;
  const kind = (k: string) => sheet.locator(`.preview-kind [role="radio"][data-kind="${k}"]`);
  const out = sheet.locator('input.preview-out');
  const outTo = async (v: string, k: string): Promise<void> => {
    await out.fill(v);
    mean('PATCH', harborPath, { checks: { preview: { kind: k, outDir: v } } });
    check(await patched(harborPath, () => out.press('Enter')), `the preview's folder sends ${v}`);
    check(await within(page, 4000, async () => (await repoOf(page, harbor))?.checks?.preview?.outDir === v), `and ${v} is stored`);
  };
  const kindTo = async (k: string, outDir: string | null): Promise<void> => {
    mean('PATCH', harborPath, { checks: { preview: outDir === null ? null : { kind: k, outDir } } });
    check(await patched(harborPath, () => kind(k).click()), `the preview's kind sends ${k}`);
    check(await within(page, 4000, async () => ((await repoOf(page, harbor))?.checks?.preview?.kind ?? 'none') === k), `and ${k} is stored`);
  };
  if (was) {
    const other = was.kind === 'static' ? 'vite' : 'static';
    await kindTo(other, was.outDir);
    await outTo('build', other);
    await kindTo(was.kind, 'build');
    await outTo(was.outDir, was.kind);
  } else {
    await kindTo('vite', 'dist');
    await outTo('build', 'vite');
    await kindTo('none', null);
  }
  // Push mode, on and back (the grant: harbor has a test and a build command).
  const push = sheet.locator('.district-switches [role="switch"].push');
  const pushWas = (await repoOf(page, harbor))?.pushMode === true;
  for (const on of [!pushWas, pushWas]) {
    mean('PATCH', harborPath, { pushMode: on });
    check(await patched(harborPath, () => push.click()), `Push mode sends ${on ? 'on' : 'off'}`);
    check(await within(page, 4000, async () => (await repoOf(page, harbor))?.pushMode === on && (await push.getAttribute('aria-checked')) === String(on)), `and reads ${on ? 'on' : 'off'}`);
    // The grant is red only while it stands (Stage 4's ruling on Push mode).
    const ink = (): Promise<string> => push.locator('.os-switch-word').evaluate((w) => getComputedStyle(w).color).catch(() => '');
    check(await within(page, 2000, async () => GRANT_RED.test(await ink()) === on), `and is ${on ? '' : 'not '}red (${await ink()})`);
    if (on) {
      const stray = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sheet.district *')].filter((e) => !e.closest('[data-weight="grant"]') && /255, 85, 50/.test(`${getComputedStyle(e).color} ${getComputedStyle(e).backgroundColor} ${getComputedStyle(e).borderTopColor}`)).map((e) => e.className).slice(0, 4));
      check(stray.length === 0, `and nothing else on the page is red (${stray.join(', ') || 'none'})`);
      await push.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shots, 'market-district-push-on.png') });
    }
  }
  // The market switch, flipped and flipped back, on a repo whose market is not the harbor's.
  const slate = 'alder/blank-slate';
  await go(page, `#/repos/${slate}`);
  const market = sheet.locator('.district-switches [role="switch"].market');
  check(await within(page, 6000, async () => ((await sheet.locator('.sheet-title').textContent()) ?? '').trim() === 'blank-slate' && (await market.count()) === 1), 'blank-slate’s district carries the market switch');
  const marketWas = (await repoOf(page, slate))?.market === true;
  for (const on of [!marketWas, marketWas]) {
    mean('PATCH', `/api/repos/${slate}`, { market: on });
    check(await patched(`/api/repos/${slate}`, () => market.click()), `the market switch sends ${on ? 'on' : 'off'}`);
    check(await within(page, 4000, async () => (await repoOf(page, slate))?.market === on), `and the market is ${on ? 'on' : 'off'}`);
  }
  // In the city, both ways, answered in the engine's place: no district is built or freed by the contract.
  const stub = async (glob: string, body: unknown, path: RegExp, act: () => Promise<unknown>): Promise<boolean> => {
    await page.route(glob, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
    try {
      return await answered(page, 'POST', path, act);
    } finally {
      await page.unroute(glob);
    }
  };
  const connect = sheet.locator('.district-switches [role="switch"].connect');
  // tidepool-notes: connected and disconnected again by the Repos screen's checks, so its district page stands, off.
  const loose = (await api<Repo[]>(page, '/api/repos')).find((r) => !r.connected && r.fullName === 'marlow/tidepool-notes');
  check(!!loose, 'tidepool-notes stands outside the city, known to it');
  if (loose) {
    await go(page, `#/repos/${loose.fullName}`);
    check(await within(page, 6000, async () => ((await sheet.locator('.sheet-title').textContent()) ?? '').trim() === 'tidepool-notes' && (await connect.getAttribute('aria-checked')) === 'false'), 'its district page offers In the city, off');
    mean('POST', `/api/repos/${loose.fullName}/connect`);
    check(await stub('**/api/repos/marlow/tidepool-notes/connect', loose, /^\/api\/repos\/marlow\/tidepool-notes\/connect$/, () => connect.click()), 'In the city on sends connect');
  }
  const fieldnotes = 'kestrel/fieldnotes';
  await go(page, `#/repos/${fieldnotes}`);
  check(await within(page, 6000, async () => ((await sheet.locator('.sheet-title').textContent()) ?? '').trim() === 'fieldnotes' && (await connect.getAttribute('aria-checked')) === 'true'), 'fieldnotes’ district page reads In the city, on');
  mean('POST', `/api/repos/${fieldnotes}/disconnect`);
  check(await stub('**/api/repos/kestrel/fieldnotes/disconnect', { ok: true }, /^\/api\/repos\/kestrel\/fieldnotes\/disconnect$/, () => connect.click()), 'In the city off sends disconnect');
  check((await repoOf(page, fieldnotes))?.connected === true, 'and fieldnotes stands, the engine never asked');
  // Resume, on a repo halted here.
  const { haltRepo } = await import('../engine/market/runs.js');
  const quarry = 'ferro/quarry';
  haltRepo(quarry, 'Three failed inspections in a row');
  await go(page, `#/repos/${quarry}`);
  const resume = sheet.locator('.district-halt .district-resume');
  check(await within(page, 6000, async () => (await resume.count()) === 1), 'a halted repo’s district offers Resume');
  mean('POST', `/api/repos/${quarry}/resume`);
  check(await answered(page, 'POST', /^\/api\/repos\/ferro\/quarry\/resume$/, () => resume.click()), 'Resume sends its write');
  check(await within(page, 4000, async () => !(await repoOf(page, quarry))?.halted), 'and the halt is cleared');
  return true;
}

// ---------------------------------------------------------------- Settings

/**
 * The market's part of Settings, with every write it sends held to Task 9's contract (key `market`): the key's
 * store and removal against the stand-in keychain, the API switch and its daily limit while a key is stored, the
 * concurrency, keep awake, and the audit's switch, model and credit cap.
 */
async function settingsChecks(page: Page, check: Check, shots: string, keySet: () => boolean): Promise<void> {
  const recorder = settingsRecorder(page);
  const meant: SettingsCall[] = [];
  const mean = (method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path, body });
  };
  try {
    await settingsSteps(page, check, shots, keySet, recorder, mean);
    await page.waitForTimeout(300);
    recorder.stop();
    holdSettingsContract('market', recorder.calls, meant, check, shots);
  } finally {
    recorder.stop();
  }
}

async function settingsSteps(
  page: Page,
  check: Check,
  shots: string,
  keySet: () => boolean,
  recorder: ReturnType<typeof settingsRecorder>,
  mean: (method: string, path: string, body?: Record<string, unknown>) => void,
): Promise<void> {
  await go(page, '#/settings');
  const sheet = page.locator('.sheet.settings');
  const shown = await within(page, 6000, async () => (await sheet.locator('.prov').count()) === 6);
  check(shown, `Settings lists six providers (${await sheet.locator('.prov').count()})`);
  if (!shown) return;
  const order = await sheet.locator('.prov').evaluateAll((ps) => ps.map((p) => (p as HTMLElement).dataset.provider));
  check(order.join(',') === 'claude,anthropic-api,ollama,openai,gemini,mlx', `in the engine's order (${order.join(', ')})`);
  check((await sheet.locator('.prov[data-provider="claude"] .usage-five').count()) === 1 && (await sheet.locator('.prov[data-provider="claude"] .usage-week').count()) === 1, 'Claude carries the five-hour and weekly readings');

  const providers = await api<ProviderUsage[]>(page, '/api/providers');
  const ollama = sheet.locator('.prov[data-provider="ollama"]');
  check(await within(page, 4000, async () => /reachable at 127\.0\.0\.1:11434/i.test((await ollama.locator('.prov-state').textContent()) ?? '')), `Ollama is reachable at its host (${await ollama.locator('.prov-state').textContent()})`);
  check(!/not reachable/i.test((await ollama.locator('.prov-state').textContent()) ?? ''), 'not "not reachable"');
  const models = providers.find((p) => p.provider === 'ollama')?.models ?? [];
  check(models.length === 5 && (await ollama.locator('.prov-model').count()) === models.length, `its installed models are listed (${await ollama.locator('.prov-model').count()} of ${models.length})`);
  check((await ollama.locator('.prov-agents').count()) === 1 && /\w/.test((await ollama.locator('.prov-agents').textContent()) ?? ''), `and the agents that use them (${((await ollama.locator('.prov-agents').textContent()) ?? '').trim().slice(0, 80)})`);

  const codex = providers.find((p) => p.provider === 'openai');
  const openai = sheet.locator('.prov[data-provider="openai"]');
  // Each window the Codex CLI reports is a readout on its row (screens redesign stage 5, Task 11).
  const wins = await openai.locator('.os-readout').evaluateAll((ws) => ws.map((w) => (w.textContent ?? '').replace(/\s+/g, ' ').trim()));
  check(codex?.status === 'ready' && codex.windows.length === 2, `the sample fixture gives Codex two windows (${codex?.windows.map((w) => `${w.label} ${w.usedPct}%`).join(', ')})`);
  for (const w of codex?.windows ?? []) check(wins.some((t) => t.includes(`${Math.round(w.usedPct ?? -1)}%`)), `Settings shows the Codex ${w.label} window at ${w.usedPct}% (${wins.join(' | ')})`);
  check(/tokens/i.test((await openai.textContent()) ?? ''), 'and its tokens');
  check(/Gemini/.test((await sheet.locator('.prov[data-provider="gemini"]').textContent()) ?? '') && /tokens/i.test((await sheet.locator('.prov[data-provider="gemini"]').textContent()) ?? ''), 'Gemini shows its tokens');
  {
    // MLX says where the school's graduates stand (Phase 4 Task 32), never that it arrives later.
    const mlx = ((await sheet.locator('.prov[data-provider="mlx"]').textContent()) ?? '').trim();
    check(/(graduates? of the Institute runs? on it|No graduate yet|Off while the Institute is off)/.test(mlx) && !/arrive/i.test(mlx), `MLX says where the school's graduates stand (${mlx.slice(0, 120)})`);
  }
  const apiProv = sheet.locator('.prov[data-provider="anthropic-api"]');
  check(((await apiProv.locator('.prov-line').textContent()) ?? '').trim() === "Spends your API key's dollars, not your Claude plan.", 'the API key says whose dollars it spends');
  check((await apiProv.locator('[role="switch"].apikey-enable').getAttribute('aria-checked')) === 'false', 'the Anthropic API is off by default');
  check((await apiProv.locator('input.apikey-daily').count()) === 1, 'with a daily dollar limit');
  await sheet.locator('.sheet-body').evaluate((b) => {
    b.scrollTop = 0;
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'market-settings-providers.png') });

  // When the transcripts trend cannot be read, the statusline percentages still hold: the page says what failed,
  // on a wrapped line of its own, apart from what held and when it was read.
  const longPath = '/Users/someone/Library/Application Support/Palimpsest/sample-home/claude-projects';
  await page.route('**/api/providers', async (route) => {
    const r = await route.fetch();
    const list = (await r.json()) as ProviderUsage[];
    for (const p of list) if (p.provider === 'claude') Object.assign(p, { detail: 'The statusline percentages held', trouble: `The transcripts trend could not be read: transcripts folder ${longPath} is outside /Users/someone/.claude/projects` });
    await route.fulfill({ response: r, body: JSON.stringify(list), headers: { ...r.headers(), 'content-type': 'application/json' } });
  });
  try {
    await go(page, '#/');
    await go(page, '#/settings');
    const claudeP = sheet.locator('.prov[data-provider="claude"]');
    const trouble = claudeP.locator('.prov-trouble');
    check(await within(page, 6000, async () => (await trouble.count()) === 1 && (await trouble.isVisible())), 'a failed transcripts trend has its own line');
    const troubleText = ((await trouble.textContent()) ?? '').trim();
    check(troubleText.includes(longPath) && /is outside/.test(troubleText), `with the whole reason, not cut mid-word (${troubleText.slice(-40)})`);
    const fit = await trouble.evaluate((e) => {
      const b = e.getBoundingClientRect();
      const col = e.parentElement!.getBoundingClientRect();
      return { wrapped: b.height > parseFloat(getComputedStyle(e).lineHeight) * 1.5, inside: b.right <= col.right + 1 && e.scrollWidth <= e.clientWidth + 1 };
    });
    check(fit.wrapped && fit.inside, 'wrapped inside its column');
    check(/^The statusline percentages held, read .* ago\.$/.test(((await claudeP.locator('.prov-state').textContent()) ?? '').trim()), `and the state line says what held and when it was read (${await claudeP.locator('.prov-state').textContent()})`);
    // The windows still stand under the trouble line: as they stand now where the engine could read that, else the reading.
    const usageNow = ((await page.evaluate(() => fetch('/api/usage').then((r) => r.json()))) as { now: { fiveHour: number | null; sevenDay: number | null } | null }).now;
    const shownFive = await claudeP.locator('.usage-five .usage-pct').textContent();
    const shownWeek = await claudeP.locator('.usage-week .usage-pct').textContent();
    check(shownFive === `${usageNow?.fiveHour ?? SAMPLE_USED.five}%` && shownWeek === `${usageNow?.sevenDay ?? SAMPLE_USED.week}%`, `with the windows still shown under it (${shownFive}, ${shownWeek}; the engine says ${usageNow?.fiveHour ?? 'the reading'}, ${usageNow?.sevenDay ?? 'the reading'})`);
    const troubleBox = await trouble.boundingBox();
    const stateBox = await claudeP.locator('.prov-state-line').boundingBox();
    check(!!troubleBox && !!stateBox && troubleBox.y >= stateBox.y + stateBox.height - 1, 'the trouble line stands under the state line, never over the readings');
    await page.screenshot({ path: join(shots, 'market-settings-claude-trouble.png') });
  } finally {
    await page.unroute('**/api/providers');
    await go(page, '#/');
    await go(page, '#/settings');
    await within(page, 6000, async () => (await sheet.locator('.prov').count()) === 6 && (await sheet.locator('.prov[data-provider="claude"] .prov-trouble').count()) === 0);
  }

  // The API key: posted, stored in the (stand-in) keychain, never shown again.
  const bodies: string[] = [];
  const pending: Array<Promise<void>> = [];
  const onResponse = (r: Response) => {
    if (!/\/api\//.test(r.url()) || /\/api\/events/.test(r.url())) return;
    pending.push(r.text().then((t) => void bodies.push(`${r.url()} ${t}`)).catch(() => {}));
  };
  page.on('response', onResponse);
  const keyInput = apiProv.locator('input.apikey-input');
  check((await keyInput.getAttribute('type')) === 'password' && (await keyInput.getAttribute('autocomplete')) === 'off', 'the key field is a password field that nothing fills');
  check(/No key/i.test((await apiProv.locator('.apikey-state').textContent()) ?? ''), `before, no key is stored (${await apiProv.locator('.apikey-state').textContent()})`);
  await keyInput.fill(FAKE_KEY);
  await answered(page, 'POST', /^\/api\/providers\/anthropic\/key$/, () => apiProv.locator('button.apikey-save').click());
  mean('POST', '/api/providers/anthropic/key', { key: KEY_SHAPE });
  check(await within(page, 5000, async () => /stored in your keychain/i.test((await apiProv.locator('.apikey-state').textContent()) ?? '')), `the page says a key is stored (${await apiProv.locator('.apikey-state').textContent()})`);
  check(keySet(), 'the stand-in keychain holds a key');
  check((await keyInput.inputValue()) === '', 'the field empties');
  // The keychain refusing a key: the engine's sentence stands under the form, and nothing is kept. Outside the
  // contract, since it is a refusal the page cannot plant through a control (the stand-in's security exits 1).
  {
    const { getSpawner, setSpawner } = await import('../engine/exec.js');
    const spawner = getSpawner();
    setSpawner((cmd, args, o) => (/(^|\/)security$/.test(cmd) ? { pid: null, lines: { [Symbol.asyncIterator]: async function* () {} }, kill: () => {}, done: Promise.resolve({ code: 1, signal: null }) } : spawner(cmd, args, o)));
    const refusedKey = FAKE_KEY.replace('UITESTONLY', 'UITESTONLYX');
    let said = '';
    try {
      const sent = await recorder.without(async () => {
        await keyInput.fill(refusedKey);
        await answered(page, 'POST', /^\/api\/providers\/anthropic\/key$/, () => apiProv.locator('button.apikey-save').click());
        await within(page, 4000, async () => (await apiProv.locator('.apikey-error').isVisible()) && /stored in your keychain/i.test((await apiProv.locator('.apikey-state').textContent()) ?? ''));
      });
      said = ((await apiProv.locator('.apikey-error').textContent()) ?? '').trim();
      check(sent.length === 1 && /^The keychain did not store the key: security exited 1/.test(said) && (await apiProv.locator('.apikey-error').isVisible()), `the keychain's refusal stands under the form in the engine's words (${said})`);
      check(!said.includes(refusedKey) && (await keyInput.inputValue()) === '', 'the refused key is nowhere on the page, and the field is empty');
      check(keySet() && /stored in your keychain/i.test((await apiProv.locator('.apikey-state').textContent()) ?? ''), 'the key stored before is still the one held');
    } finally {
      setSpawner(spawner);
    }
  }
  const status = await api<{ set: boolean }>(page, '/api/providers/anthropic/key');
  check(status.set === true && Object.keys(status).join() === 'set', `GET says only that a key is set (${JSON.stringify(status)})`);
  // Every API answer the page has read since, and a fresh read of each route the page uses.
  for (const path of ['/api/providers', '/api/providers/anthropic/key', '/api/settings', '/api/treasury', '/api/firms', '/api/repos']) {
    const t = (await page.evaluate((p) => fetch(p).then((r) => r.text()), path)) as string;
    bodies.push(`${path} ${t}`);
  }
  await go(page, '#/');
  await go(page, '#/settings');
  await within(page, 4000, async () => /stored in your keychain/i.test((await apiProv.locator('.apikey-state').textContent()) ?? ''));
  await page.waitForTimeout(500);
  const html = await page.content();
  const values = await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).join('\n'));
  check(!html.includes(FAKE_KEY) && !values.includes(FAKE_KEY) && !html.includes('UITESTONLY'), 'the key appears nowhere in the page afterwards');

  // With a key stored, the API's switch and its daily limit: each sent once and stored (planted for Task 9's contract).
  const apiNow = (): Promise<{ anthropicApi: { enabled: boolean; dailyUsd: number } }> => api(page, '/api/settings');
  const enable = apiProv.locator('[role="switch"].apikey-enable');
  const daily = apiProv.locator('input.apikey-daily');
  check(await within(page, 4000, async () => (await enable.getAttribute('aria-disabled')) === null && !(await daily.isDisabled())), 'with a key stored the API switch and its limit are offered');
  const wasDaily = (await apiNow()).anthropicApi.dailyUsd;
  await answered(page, 'PATCH', /^\/api\/settings$/, () => enable.click());
  mean('PATCH', '/api/settings', { anthropicApi: { enabled: true } });
  check((await apiNow()).anthropicApi.enabled && (await enable.getAttribute('aria-checked')) === 'true', 'the API switch stores on');
  // The API switch weighs grant, and is red only while on; nothing else on the screen is (Review Focus 2).
  const switchInk = (): Promise<string> => enable.locator('.os-switch-word').evaluate((w) => getComputedStyle(w).color).catch(() => '');
  check((await enable.getAttribute('data-weight')) === 'grant' && /255, 85, 50/.test(await switchInk()), `on, the API switch is red (${await switchInk()})`);
  {
    const red = await settingsRed(page);
    check(red.stray.length === 0 && red.grant.some((x) => x.includes('os-switch')), `and nothing else on Settings is red (${red.stray.join(', ') || 'none'})`);
  }
  await daily.fill('7.5');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => daily.press('Enter'));
  mean('PATCH', '/api/settings', { anthropicApi: { dailyUsd: 7.5 } });
  check((await apiNow()).anthropicApi.dailyUsd === 7.5, `the daily limit is stored by Enter (${(await apiNow()).anthropicApi.dailyUsd})`);
  await daily.fill(String(wasDaily));
  await answered(page, 'PATCH', /^\/api\/settings$/, () => daily.press('Enter'));
  mean('PATCH', '/api/settings', { anthropicApi: { dailyUsd: wasDaily } });
  await answered(page, 'PATCH', /^\/api\/settings$/, () => enable.click());
  mean('PATCH', '/api/settings', { anthropicApi: { enabled: false } });
  check(!(await apiNow()).anthropicApi.enabled && (await apiNow()).anthropicApi.dailyUsd === wasDaily, 'and back off, at its limit as it was');
  check(await within(page, 2000, async () => !/255, 85, 50/.test(await switchInk())), `off, it is not red (${await switchInk()})`);
  // Outside the contract, since latestWins coalesces by timing: on, off, on at once ends on, with at most two requests.
  const burst = await recorder.without(async () => {
    await enable.evaluate((b) => {
      for (let i = 0; i < 3; i++) (b as HTMLElement).click();
    });
    await within(page, 4000, async () => (await apiNow()).anthropicApi.enabled && (await enable.getAttribute('aria-busy')) === null);
  });
  check(burst.length >= 1 && burst.length <= 2 && JSON.stringify(burst.at(-1)?.body) === '{"anthropicApi":{"enabled":true}}', `a burst of on, off, on on the API switch sends at most two requests, the last on (${burst.map((c) => JSON.stringify(c.body)).join(', ')})`);
  check((await apiNow()).anthropicApi.enabled && (await enable.getAttribute('aria-checked')) === 'true', 'and ends on, the switch reading on');
  await recorder.without(async () => {
    await answered(page, 'PATCH', /^\/api\/settings$/, () => enable.click());
  });
  check(!(await apiNow()).anthropicApi.enabled, 'one more flip turns it off');

  await answered(page, 'DELETE', /^\/api\/providers\/anthropic\/key$/, () => apiProv.locator('button.apikey-clear').click());
  mean('DELETE', '/api/providers/anthropic/key');
  check(await within(page, 5000, async () => /No key/i.test((await apiProv.locator('.apikey-state').textContent()) ?? '')), 'Clear removes it, and the page says no key is stored');
  check(!keySet() && (await api<{ set: boolean }>(page, '/api/providers/anthropic/key')).set === false, 'and the keychain holds none');
  await Promise.all(pending);
  page.off('response', onResponse);
  const leaked = bodies.filter((b) => b.includes(FAKE_KEY) || b.includes('UITESTONLY'));
  check(bodies.length > 6 && leaked.length === 0, `no API response carried the key (${bodies.length} read${leaked.length ? `; leaked in ${leaked.map((b) => b.split(' ')[0]).join(', ')}` : ''})`);

  // Caps: concurrency, the bid window, the hard stop and keep awake.
  const caps = sheet.locator('.set-sec.caps');
  for (const cls of ['cap-day', 'cap-night', 'cap-hardstop', 'cap-claude', 'cap-local', 'cap-bidwindow']) check((await caps.locator(`input.${cls}`).count()) === 1, `Caps carries ${cls}`);
  const conc = caps.locator('input.cap-claude');
  await conc.fill('3');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => conc.press('Enter'));
  mean('PATCH', '/api/settings', { claudeConcurrency: 3 });
  check(await within(page, 3000, async () => (await api<{ claudeConcurrency: number }>(page, '/api/settings')).claudeConcurrency === 3), 'Claude concurrency is stored');
  await conc.fill('9');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => conc.press('Enter'));
  mean('PATCH', '/api/settings', { claudeConcurrency: 4 });
  check((await api<{ claudeConcurrency: number }>(page, '/api/settings')).claudeConcurrency === 4 && (await conc.inputValue()) === '4', 'and held to its range (4 at most)');
  await conc.fill('2');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => conc.press('Enter'));
  mean('PATCH', '/api/settings', { claudeConcurrency: 2 });
  await within(page, 3000, async () => (await api<{ claudeConcurrency: number }>(page, '/api/settings')).claudeConcurrency === 2);
  const awake = caps.locator('[role="switch"].awake');
  check(/keeps the Mac awake while the city is working/i.test((await caps.textContent()) ?? ''), 'keep awake says what it does');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => awake.click());
  mean('PATCH', '/api/settings', { keepAwake: true });
  check(await within(page, 3000, async () => (await api<{ keepAwake: boolean }>(page, '/api/settings')).keepAwake === true), 'and the switch stores it');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => awake.click());
  mean('PATCH', '/api/settings', { keepAwake: false });
  await within(page, 3000, async () => (await api<{ keepAwake: boolean }>(page, '/api/settings')).keepAwake === false);
  await caps.scrollIntoViewIfNeeded();
  await sheet.locator('.sheet-body').evaluate((b) => {
    const c = b.querySelector('.set-sec.caps') as HTMLElement;
    b.scrollTop += c.getBoundingClientRect().top - b.getBoundingClientRect().top - 28;
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'market-settings-caps.png') });

  // Analysis: the audit switch, the model and the credit cap, each checked by the page before it is sent.
  const analysis = sheet.locator('.set-sec.analysis');
  const settingsNow = (): Promise<{ auditOnConnect: boolean; auditModel: string; auditMaxCredits: number }> => api(page, '/api/settings');
  check((await analysis.count()) === 1 && (await analysis.locator('h2 .set-sec-name').textContent()) === 'Analysis', 'Settings has an Analysis section');
  {
    // The sections in their order: the governor first, the authority column under it (screens redesign stage 5, Task 11).
    const order = (await sheet.locator('.set-sec').evaluateAll((s) => s.map((x) => (x as HTMLElement).dataset.sec))).join(',');
    check(order === 'caps,autonomy,providers,analysis,school,quality,stop,privacy', `the governor first, then the authority column, the providers and Analysis (${order})`);
  }
  const auditSw = analysis.locator('[role="switch"].audit-on');
  check(
    /Audit a repo's README once, when you turn its market on/.test((await analysis.textContent()) ?? '') &&
      /A repo is audited by itself only once, the first time its market opens; any repo can be audited from its district page at any time\./.test((await analysis.textContent()) ?? ''),
    'it says what the switch audits, and that once is all',
  );
  const wasOn = (await settingsNow()).auditOnConnect;
  check((await auditSw.getAttribute('aria-checked')) === String(wasOn), 'the audit switch shows what is stored');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => auditSw.click());
  mean('PATCH', '/api/settings', { auditOnConnect: !wasOn });
  check(await within(page, 3000, async () => (await settingsNow()).auditOnConnect === !wasOn), 'the audit switch stores its flip');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => auditSw.click());
  mean('PATCH', '/api/settings', { auditOnConnect: wasOn });
  check(await within(page, 3000, async () => (await settingsNow()).auditOnConnect === wasOn), 'and flips back');
  const settingsPatches: string[] = [];
  const onSettingsReq = (r: { method(): string; url(): string }): void => {
    if (r.method() === 'PATCH' && /\/api\/settings/.test(r.url())) settingsPatches.push(r.url());
  };
  const model = analysis.locator('input.audit-model');
  check(/Claude Sonnet when your plan has room, else the largest local coder/.test((await analysis.textContent()) ?? ''), 'Audit with says what auto means');
  check((await model.inputValue()) === 'auto', 'the model reads auto');
  check((await model.evaluate((e) => getComputedStyle(e).textAlign)) === 'left', 'and sits at the left of its underline');
  const mBox = await model.boundingBox();
  const cBox = await analysis.locator('input.audit-credits').boundingBox();
  check(!!mBox && !!cBox && Math.abs(mBox.x - cBox.x) < 3, 'in line with the credits field');
  await model.fill('ollama:qwen2.5-coder:7b');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => model.press('Enter'));
  mean('PATCH', '/api/settings', { auditModel: 'ollama:qwen2.5-coder:7b' });
  check(await within(page, 3000, async () => (await settingsNow()).auditModel === 'ollama:qwen2.5-coder:7b'), 'a model typed as ollama:<name> is stored');
  await model.fill('claude:haiku');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => model.press('Enter'));
  mean('PATCH', '/api/settings', { auditModel: 'claude:haiku' });
  check(await within(page, 3000, async () => (await settingsNow()).auditModel === 'claude:haiku'), 'and claude:<name>');
  page.on('request', onSettingsReq);
  await model.fill('gpt-4');
  await model.press('Enter');
  await page.waitForTimeout(300);
  page.off('request', onSettingsReq);
  check(settingsPatches.length === 0, `a model of the wrong shape sends no request (${settingsPatches.length})`);
  check((await model.getAttribute('aria-invalid')) === 'true', 'and marks the field invalid');
  await model.fill('x');
  check((await model.getAttribute('aria-invalid')) === null && (await analysis.locator('.audit-model-why').isHidden()), 'typing again clears the mark and the message');
  await model.fill('gpt-4');
  await model.press('Enter');
  await page.waitForTimeout(100);
  check((await settingsNow()).auditModel === 'claude:haiku' && (await model.inputValue()) === 'claude:haiku', 'a model of the wrong shape is refused and the field goes back');
  check(/ollama:<name> or claude:<name>/.test((await analysis.locator('.audit-model-why').textContent()) ?? ''), 'and says the shapes that are allowed');
  await model.fill('auto');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => model.press('Enter'));
  mean('PATCH', '/api/settings', { auditModel: 'auto' });
  check(await within(page, 3000, async () => (await settingsNow()).auditModel === 'auto'), 'auto is stored again');
  const credits = analysis.locator('input.audit-credits');
  await credits.fill('60');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => credits.press('Enter'));
  mean('PATCH', '/api/settings', { auditMaxCredits: 60 });
  check(await within(page, 3000, async () => (await settingsNow()).auditMaxCredits === 60), 'the audit credit cap is stored');
  check(/60 credits, 6% of a window/.test((await analysis.locator('.audit-credits-of').textContent()) ?? ''), 'and read as a share of a five-hour window');
  page.on('request', onSettingsReq);
  await credits.fill('5');
  await credits.press('Enter');
  await page.waitForTimeout(300);
  page.off('request', onSettingsReq);
  check(settingsPatches.length === 0, `five credits sends no request (${settingsPatches.length})`);
  check((await credits.getAttribute('aria-invalid')) === 'true', 'and marks the field invalid');
  await credits.fill('7');
  check((await credits.getAttribute('aria-invalid')) === null && (await analysis.locator('.audit-credits-why').isHidden()), 'typing again clears the mark and the message');
  await credits.fill('5');
  await credits.press('Enter');
  await page.waitForTimeout(100);
  check((await settingsNow()).auditMaxCredits === 60 && (await credits.inputValue()) === '60', 'five credits is refused and the field goes back');
  check(/10 to 200/.test((await analysis.locator('.audit-credits-why').textContent()) ?? ''), 'and says the range');
  await credits.fill('40');
  await answered(page, 'PATCH', /^\/api\/settings$/, () => credits.press('Enter'));
  mean('PATCH', '/api/settings', { auditMaxCredits: 40 });
  check(await within(page, 3000, async () => (await settingsNow()).auditMaxCredits === 40), 'forty credits, the default, is stored again');
  check(/40 credits, 4% of a window/.test((await analysis.locator('.audit-credits-of').textContent()) ?? ''), 'and reads 4% of a window');
  const aMain = sheet.locator('.sheet-body');
  await aMain.evaluate((b) => {
    const c = b.querySelector('.set-sec.analysis') as HTMLElement;
    b.scrollTop += c.getBoundingClientRect().top - b.getBoundingClientRect().top - 28;
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'market-settings-analysis.png') });

  const stopText = (await sheet.locator('.set-sec.stop').textContent()) ?? '';
  check(/new runs at once/.test(stopText) && /within five seconds/.test(stopText), `the kill switch says what stops (${stopText.replace(/\s+/g, ' ').slice(0, 140)})`);
  const leaves = sheet.locator('.settings-privacy .set-row[data-privacy="Leaves this Mac"]');
  const said = `${((await leaves.locator('.set-label-name').textContent()) ?? '').trim()}: ${((await leaves.locator('.set-text').textContent()) ?? '').trim()}`;
  check(
    said === "Leaves this Mac: gh calls, your own claude CLI's calls to Anthropic made on your login exactly as when you use it yourself, package downloads from the registries a job needs, and, only if you turn it on, Anthropic API calls on your key. Ollama stays on this Mac.",
    `Privacy says what leaves this Mac (${said.slice(0, 60)})`,
  );
  const audits = ((await sheet.locator('.settings-privacy .set-row[data-privacy="Audits"] .set-text').textContent()) ?? '').trim();
  check(
    audits ===
      'An audit reads a fresh clone of your repo on this Mac inside the same sandbox as a job, and only changes nothing; what leaves is the same as a job\'s: your own claude CLI\'s calls on your login, or nothing for a local model. A repo whose market is off is audited only when you ask.',
    `Privacy says what an audit reads and what leaves (${audits.slice(0, 60)})`,
  );
  const all = (((await sheet.textContent()) ?? '') + ((await page.locator('.sheet.repos').textContent()) ?? '')).split(BRIEF_SENTENCE).join('');
  check(!/market opens|when the market|opens later/i.test(all), 'no copy says the market opens later');
  await sheet.locator('.sheet-body').evaluate((b) => {
    const c = b.querySelector('.settings-privacy') as HTMLElement;
    b.scrollTop += c.getBoundingClientRect().top - b.getBoundingClientRect().top - 28;
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'market-settings-privacy.png') });
  await go(page, '#/');
}
