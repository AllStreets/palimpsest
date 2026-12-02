/**
 * The screens redesign's harness for any screen (Stage 4): the stills every
 * screen is judged by, and its frame times against the city alone, for Jobs,
 * Repos, Firms and the Cmd+K palette, and (Stage 5) School, Treasury and
 * Settings.
 *
 * Starts its own engine in-process on REDESIGN_PORT (4789 by default; 4770
 * and 4771 are refused) with a data home under REDESIGN_HOME (a scratch
 * folder, never the real data home), seeds the sample city and the sample
 * economy, and opens the built UI in Chromium on the GPU.
 *
 *   npm run build
 *   REDESIGN_HOME=<scratch> node --no-warnings --import tsx tools/redesign-screens.ts stills <screen> <out dir>
 *   REDESIGN_HOME=<scratch> node --no-warnings --import tsx tools/redesign-screens.ts frames <screen> <out dir>
 *
 * where <screen> is jobs, repos, firms, palette, school, treasury or settings, or (Stage 5 Part B) one of the
 * detail pages: job, firm, agent, repo, run or inspection, each opened by its sample route (PAGES below).
 *
 * stills, at capture's 1600 x 1000 window and 2x, written as WebP (cwebp -q 82,
 * the PNG removed), for screen <s>: <s>.webp
 * (over the screens framing), <s>-scrolled (its list scrolled to the end),
 * <s>-overview (over the overview), <s>-1280 (a 1280 x 800 window),
 * <s>-reduced-motion (prefers-reduced-motion emulated, shot early),
 * <s>-hover (the pointer on the third row, so its lock and leader show),
 * <s>-closed (the city over the first still's framing once the screen has
 * closed). Then, last, on a page of their own (what they plant would
 * otherwise show in the stills above), each screen's extras:
 * jobs-bidding-live (one second after a seeded bid lands), repos-search
 * ("or" typed), firms-benched (a firm planted at -155), palette-query
 * ("quick" typed), palette-lock ("harbor-ledger" typed: its lock and leader),
 * palette-over-jobs; school-net (#/school/nets/master), school-voyage (the
 * sailing voyage), school-graduate (the first graduate's page),
 * school-hover-dome (the pointer on the master's row);
 * treasury-stale (a stale reading planted, so the pause and Resume show),
 * treasury-open (the first spend row opened to its entries),
 * treasury-hover-firm (the pointer on a firm's row); settings-caps (scrolled
 * to the governor), settings-grant-on (a pair granted: its red),
 * settings-api-on (the API switch on, with a made-up key in the sample
 * keychain), settings-stopped (the kill switch on); repo-tower-hover, repo-push-on,
 * repo-protected and repo-halted (stage 5 Task 17, repoExtras); run-terminal (the log
 * read in terminal mode), run-terminal-reduced-motion, run-file (a file of a change in
 * the terminal), inspection-terminal (a check's log) and inspection-shots (a route's
 * before and after) (stage 5 Task 18). Everything planted goes
 * through the scratch engine's API on REDESIGN_PORT or its scratch home's
 * files (the stale reading), never the real home.
 *
 * The engine is named a keychain file in its scratch run folder and the
 * sample keychain stands in front of its spawner (redesign-harness.ts), so
 * Settings' key routes never reach his login keychain.
 *
 * frames, at perf's 1512 x 890 window and 2x, on high and on medium with the
 * governor held: the city alone from home, then the screen open over the
 * screens framing, each over REDESIGN_RUNS (3) runs of 5 s, through the debug
 * handle's frameLog (run: with its log open in the terminal). Writes frames-<s>.json, or frames-<s>-uncapped.json with
 * REDESIGN_UNCAPPED=1 (vsync and the frame-rate limit lifted).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Browser, Page } from 'playwright';

import { framings, launch, PERF_VIEW, pageUrl, ready, redesignHome, redesignPort, settle, STILL_VIEW, toCity, view } from './redesign-harness.js';
import type { Frame } from './redesign-harness.js';

const PORT = redesignPort();
const HOME_ROOT = redesignHome();

/**
 * How each screen opens and what it is made of. When a screen is rebuilt,
 * change its line here and nothing else.
 *   hash: the route it opens at (null: opened by `key` over the city).
 *   open: what shows once it is open.  row: one row of its list.
 *   scroll: the element its list scrolls in.  search: its find field, if any.
 *   at: the parts its extras point at or open.
 * Treasury's is its new rows (Task 5), School's its new rows and the
 * master's row (Task 7), Settings' its governor and its pairs (Task 11).
 */
const SCREENS = {
  jobs: { hash: '#/jobs', key: null, open: '.sheet.jobs .job-row', row: '.sheet.jobs .job-row', scroll: '.sheet.jobs .sheet-body', search: null },
  repos: { hash: '#/repos', key: null, open: '.sheet.repos .repo-row', row: '.sheet.repos .repo-row', scroll: '.sheet.repos .sheet-body', search: '.sheet.repos .repos-search' },
  firms: { hash: '#/firms', key: null, open: '.sheet.firms .firm-row', row: '.sheet.firms .firm-row', scroll: '.sheet.firms .sheet-body', search: null },
  palette: { hash: null, key: 'Meta+K', open: '.palette:not([hidden])', row: '.palette .palette-row', scroll: '.palette .palette-list', search: '.palette .palette-input' },
  school: { hash: '#/school', key: null, open: '.sheet.school .sch-row', row: '.sheet.school .sch-row', scroll: '.sheet.school .sheet-body', search: null, at: { master: '.sheet.school .net-row[data-net="master"]', net: '.sheet.school .net-page', voyage: '.sheet.school .voyage-page', graduate: '.sheet.school .graduate-page' } },
  treasury: { hash: '#/treasury', key: null, open: '.sheet.treasury .treasury-row', row: '.sheet.treasury .treasury-row', scroll: '.sheet.treasury .sheet-body', search: null, at: { stale: '.sheet.treasury .treasury-pause[data-reason="stale"]', open: '.sheet.treasury .treasury-row .treasury-open:not([disabled])', entries: '.sheet.treasury .treasury-entries .entry', firm: '.sheet.treasury .treasury-row[data-target^="firm:"]' } },
  settings: { hash: '#/settings', key: null, open: '.sheet.settings .settings-governor', row: '.sheet.settings .grant-entry', scroll: '.sheet.settings .sheet-body', search: null, at: { caps: '.sheet.settings .set-sec.caps', autonomy: '.sheet.settings .set-sec.autonomy', grant: '.sheet.settings .grant-entry', api: '.sheet.settings .prov[data-provider="anthropic-api"]', stop: '.sheet.settings .set-sec.stop' } },
} as const;
type ScreenName = keyof typeof SCREENS;
/** What openScreen and the stills need of a screen or a page. */
type Screen = { hash: string | null; key: string | null; open: string; row: string; scroll: string; search: string | null };

/**
 * The detail pages (Stage 5 Part B, Task 14): each opened at its sample route, read from the scratch engine once it
 * is seeded. The job is the harbor's running job, its run the run page, its scarred sibling's failed inspection the
 * inspection; the firm is Quickset, the agent its first, the district the harbor's. `row` is what the hover still
 * aims at; until a page is rebuilt on mountPage it is a list of the old page's. When a page is rebuilt, change its
 * line here and nothing else.
 */
type Jobs = Array<{ id: string; repo: string; status: string; title: string; runId: string | null }>;
const PAGES = {
  job: { open: '.sheet.jobpage .sheet-title', row: '.sheet.jobpage .bid', scroll: '.sheet.jobpage .sheet-body', route: async () => `#/jobs/${encodeURIComponent((await runningJob()).id)}` },
  run: { open: '.sheet.runpage .rn-tail-line', row: '.sheet.runpage .fp-part', scroll: '.sheet.runpage .sheet-body', route: async () => `#/runs/${encodeURIComponent((await runningJob()).runId ?? '')}` },
  inspection: {
    open: '.sheet.insppage .check-row',
    row: '.sheet.insppage .check-row',
    scroll: '.sheet.insppage .sheet-body',
    route: async () => {
      const jobs = await engine<Jobs>('/api/jobs');
      const scarred = jobs.find((j) => j.title === 'Search index rebuild blocks the API for 40 seconds');
      const d = scarred ? await engine<{ runs: Array<{ id: string; outcome: string | null }>; inspections: Array<{ id: string; runId: string }> }>(`/api/jobs/${scarred.id}`) : null;
      const failed = d?.runs.find((r) => r.outcome === 'failed');
      const insp = d?.inspections.find((i) => i.runId === failed?.id) ?? d?.inspections[0];
      if (!insp) throw new Error('inspection: the scarred job has no inspection');
      return `#/inspections/${encodeURIComponent(insp.id)}`;
    },
  },
  firm: { open: '.sheet.firmpage .books-row', row: '.sheet.firmpage .person[data-target]', scroll: '.sheet.firmpage .sheet-body', route: async () => '#/firms/quickset' },
  agent: {
    open: '.sheet.agentpage .fp-row',
    row: '.sheet.agentpage .fp-row',
    scroll: '.sheet.agentpage .sheet-body',
    route: async () => {
      const firms = await engine<Array<{ id: string; agents: Array<{ id: string }> }>>('/api/firms');
      const a = (firms.find((f) => f.id === 'quickset') ?? firms[0])?.agents[0];
      if (!a) throw new Error('agent: no firm has an agent');
      return `#/agents/${encodeURIComponent(a.id)}`;
    },
  },
  repo: { open: '.sheet.district .check-row[data-check]', row: '.sheet.district .dfloor[data-target]', scroll: '.sheet.district .sheet-body', route: async () => '#/repos/tidewater/harbor-ledger' },
} as const;
type PageName = keyof typeof PAGES;

/** The harbor's running job, or the first job with a run. */
async function runningJob(): Promise<Jobs[number]> {
  const jobs = await engine<Jobs>('/api/jobs');
  const j = jobs.find((x) => x.status === 'running' && x.repo === 'tidewater/harbor-ledger') ?? jobs.find((x) => !!x.runId);
  if (!j) throw new Error('job: no job has a run');
  return j;
}

/** A screen by name, or a page at its sample route, as openScreen takes it. */
async function screenOf(name: ScreenName | PageName): Promise<Screen> {
  if (name in SCREENS) return SCREENS[name as ScreenName];
  const p = PAGES[name as PageName];
  return { hash: await p.route(), key: null, open: p.open, row: p.row, scroll: p.scroll, search: null };
}

const park = (page: Page): Promise<void> => page.mouse.move(STILL_VIEW.width - 8, STILL_VIEW.height - 8);

/** Opens the screen over a framing: its hash (or, from the city route, its key), its rows, the mouse parked, 4.5 s, re-framed. */
async function openScreen(page: Page, s: Screen, f: Frame, wait = 4500): Promise<void> {
  await view(page, f);
  if (s.hash) {
    await page.evaluate((h) => {
      location.hash = h;
    }, s.hash);
  } else if (s.key) {
    // Over the city alone: the app opens on the Brief.
    if ((await page.evaluate(() => document.body.dataset.route)) !== 'city') {
      await toCity(page);
      await view(page, f);
    }
    await page.keyboard.press(s.key);
  }
  await page.waitForSelector(s.open, { timeout: 15_000 });
  // Its rows drawn, not just its frame: the palette reads its sources after it opens (Task 4's frames wait did not prove it).
  await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, s.row, { timeout: 15_000 }).catch(() => console.log(`  no ${s.row} drawn`));
  await park(page);
  // Long enough for any type-in or entrance to finish.
  await page.waitForTimeout(wait);
  await view(page, f);
  await settle(page);
}

/** Closes the screen: the palette by Escape, a routed screen back to the city. A screen that will not close throws its first failure. */
async function closeScreen(page: Page, s: Screen): Promise<void> {
  if (s.hash) await toCity(page);
  else {
    await page.keyboard.press('Escape');
    try {
      await page.waitForSelector(s.open, { state: 'detached', timeout: 10_000 });
    } catch (first) {
      // Hidden, not removed, also counts as closed; if it is neither, the detach's own failure says why.
      const hidden = await page.waitForSelector(s.open, { state: 'hidden', timeout: 10_000 }).then(() => true, () => false);
      if (!hidden) throw first;
    }
    await page.waitForTimeout(900);
  }
}

/** Scrolls the screen's list so `sel` stands 16 px under its top. */
async function scrollToPart(page: Page, s: Screen, sel: string): Promise<boolean> {
  const part = page.locator(sel).first();
  if ((await part.count()) === 0) return false;
  await part.evaluate((r, scroller) => {
    const body = r.closest(scroller) as HTMLElement | null;
    if (body) body.scrollTop += r.getBoundingClientRect().top - body.getBoundingClientRect().top - 16;
  }, s.scroll);
  await page.waitForTimeout(800);
  return true;
}

/** A call on the scratch engine (REDESIGN_PORT only); throws on a refusal, so a still never shows what was not planted. */
async function engine<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: { 'x-palimpsest': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

async function scrollTo(page: Page, s: Screen, where: 'end' | 'top'): Promise<void> {
  await page.locator(s.scroll).first().evaluate((b, w) => {
    b.scrollTop = w === 'end' ? b.scrollHeight : 0;
  }, where);
}

/** Plants a firm at -155, on the bench: an active firm's unsettled charge, settled so its books and bench clock are written. */
async function plantBenched(): Promise<string | null> {
  const { openDb } = await import('../engine/db.js');
  const { balances, settle: settleBooks } = await import('../engine/market/treasury.js');
  const { listFirms } = await import('../engine/market/firms.js');
  const b = balances();
  const f = listFirms().find((x) => x.status === 'active' && (b[x.id] ?? 0) > -150);
  if (!f) return null;
  const amount = Math.round(((b[f.id] ?? 0) + 155) * 1e6) / 1e6;
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, NULL, 'run', ?, NULL, '{}')").run(new Date().toISOString(), f.id, amount);
  settleBooks(Date.now());
  const now = balances()[f.id];
  if (Math.abs(now + 155) > 1e-6) throw new Error(`plantBenched: ${f.id} stands at ${now}, not -155`);
  return f.id;
}

/**
 * Lands a bid on an open round: accepts the harness proposal (or the first proposal) and ticks the sample
 * board until the engine holds one more bid on it. Returns the job's id, or null when no bid landed.
 */
async function landBid(page: Page): Promise<string | null> {
  const { economyClock } = await import('../engine/market/sample-economy.js');
  const api = (path: string, method = 'GET'): Promise<unknown> => fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { 'x-palimpsest': '1' } }).then((r) => r.json());
  const proposed = (await api('/api/jobs?status=proposed')) as Array<{ id: string; repo: string; title: string }>;
  const job = proposed.find((j) => j.title === 'Add a baseline test and build harness' && j.repo === 'lantern/assay-kit') ?? proposed[0];
  if (!job) return null;
  await api(`/api/jobs/${job.id}/accept`, 'POST');
  const bidsOf = async (): Promise<number> => ((await api(`/api/jobs/${job.id}`)) as { bids: unknown[] }).bids.length;
  const clock = economyClock({ now: () => Date.now(), speed: 20, board: true });
  try {
    // Five script seconds a tick: the first opens the round, then the board answers once every three ticks.
    const tick = async (): Promise<void> => {
      clock.tick(250);
      await clock.idle();
    };
    await tick();
    await page.waitForTimeout(1500);
    const was = await bidsOf();
    for (let i = 0; i < 8; i++) {
      await tick();
      if ((await bidsOf()) > was) return job.id;
    }
    return null;
  } finally {
    clock.stop();
  }
}

async function stills(name: ScreenName | PageName, out: string, browser: Browser): Promise<void> {
  const s = await screenOf(name);
  const url = pageUrl(PORT);
  const shot = async (page: Page, file: string): Promise<void> => {
    await settle(page);
    const png = join(out, `${file}.png`);
    await page.screenshot({ path: png });
    execFileSync('cwebp', ['-quiet', '-q', '82', png, '-o', join(out, `${file}.webp`)]);
    rmSync(png);
    console.log(`  ${file}.webp`);
  };
  {
    const page = await browser.newPage({ viewport: STILL_VIEW, deviceScaleFactor: 2 });
    await ready(page, url);
    const f = await framings(page, STILL_VIEW.width, STILL_VIEW.height);
    await openScreen(page, s, f.screens);
    await shot(page, name);
    await scrollTo(page, s, 'end');
    await page.waitForTimeout(1500);
    await shot(page, `${name}-scrolled`);
    await scrollTo(page, s, 'top');
    // The pointer on the third row: its lock and its leader.
    const third = page.locator(s.row).nth(2);
    if ((await third.count()) === 1) {
      await third.hover();
      await page.waitForTimeout(1500);
      await shot(page, `${name}-hover`);
    } else console.log(`  ${name}-hover.png skipped: fewer than three rows`);
    await park(page);
    await closeScreen(page, s);
    await openScreen(page, s, f.overview);
    await scrollTo(page, s, 'top');
    await shot(page, `${name}-overview`);
    // Closed again over the first still's framing: the city's own plates back, the pins gone.
    await closeScreen(page, s);
    await view(page, f.screens);
    await page.waitForTimeout(1500);
    await shot(page, `${name}-closed`);
    await page.close();
  }
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    await ready(page, url);
    const f = await framings(page, 1280, 800);
    await openScreen(page, s, f.screens);
    await shot(page, `${name}-1280`);
    await page.close();
  }
  {
    const page = await browser.newPage({ viewport: STILL_VIEW, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await ready(page, url);
    const f = await framings(page, STILL_VIEW.width, STILL_VIEW.height);
    // Shot early: with reduced motion the screen must read whole at once, with no type-in to wait for.
    await openScreen(page, s, f.screens, 700);
    await shot(page, `${name}-reduced-motion`);
    await page.close();
  }
  {
    // The extras last, on a page of their own: what they plant (a stale reading, a grant, the kill switch) stays planted.
    const page = await browser.newPage({ viewport: STILL_VIEW, deviceScaleFactor: 2 });
    await ready(page, url);
    const f = await framings(page, STILL_VIEW.width, STILL_VIEW.height);
    await extras(name, s, page, f, shot);
    await page.close();
  }
}

/** Each screen's own stills, taken on a fresh page once its seven are written. */
async function extras(name: ScreenName | PageName, s: Screen, page: Page, f: { screens: Frame; overview: Frame }, shot: (page: Page, file: string) => Promise<void>): Promise<void> {
  if (name === 'jobs') {
    await openScreen(page, s, f.screens);
    const id = await landBid(page);
    if (!id) {
      console.log('  jobs-bidding-live.png skipped: no bid landed on the board');
      return;
    }
    await page.waitForTimeout(1000);
    const row = page.locator(`${s.row}[data-job="${id}"]`).first();
    if ((await row.count()) === 1) {
      await row.evaluate((r, sel) => {
        const body = r.closest(sel) as HTMLElement | null;
        if (body) body.scrollTop += r.getBoundingClientRect().top - body.getBoundingClientRect().top - 16;
      }, s.scroll);
    }
    await shot(page, 'jobs-bidding-live');
  } else if (name === 'repos') {
    await openScreen(page, s, f.screens);
    await page.locator(s.search!).fill('or');
    await park(page);
    await page.waitForTimeout(1200);
    await shot(page, 'repos-search');
  } else if (name === 'firms') {
    const id = await plantBenched();
    if (!id) {
      console.log('  firms-benched.png skipped: no active firm to plant');
      return;
    }
    await openScreen(page, s, f.screens);
    const row = page.locator(`${s.row}[data-firm="${id}"]`).first();
    if ((await row.count()) === 1) {
      await row.evaluate((r, sel) => {
        const body = r.closest(sel) as HTMLElement | null;
        if (body) body.scrollTop += r.getBoundingClientRect().top - body.getBoundingClientRect().top - 16;
      }, s.scroll);
      await page.waitForTimeout(800);
    }
    await shot(page, 'firms-benched');
  } else if (name === 'school') {
    await schoolExtras(page, f, shot);
  } else if (name === 'treasury') {
    await treasuryExtras(page, f, shot);
  } else if (name === 'settings') {
    await settingsExtras(page, f, shot);
  } else if (name === 'repo') {
    await repoExtras(page, s, f, shot);
  } else if (name === 'run') {
    await runExtras(page, s, f, shot);
  } else if (name === 'inspection') {
    await inspectionExtras(page, s, f, shot);
  } else if (name in PAGES) {
    // A page has no extras before its rebuild.
  } else {
    await openScreen(page, s, f.screens);
    await page.locator(s.search!).fill('quick');
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, s.row, { timeout: 15_000 });
    await park(page);
    await page.waitForTimeout(1200);
    await shot(page, 'palette-query');
    // A district that stands in the screens framing: the highlighted row's lock and its leader (stage 4 Task 10).
    await page.locator(s.search!).fill('harbor-ledger');
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, s.row, { timeout: 15_000 });
    await park(page);
    await page.waitForTimeout(1500);
    await shot(page, 'palette-lock');
    await closeScreen(page, s);
    // Over the Job board: the palette over a screen, not the city alone.
    await openScreen(page, SCREENS.jobs, f.screens);
    await page.keyboard.press(s.key!);
    await page.waitForSelector(s.open, { timeout: 10_000 });
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, s.row, { timeout: 15_000 });
    await park(page);
    await page.waitForTimeout(1500);
    await shot(page, 'palette-over-jobs');
  }
}

type Shot = (page: Page, file: string) => Promise<void>;
type Framed = { screens: Frame; overview: Frame };

/**
 * The district page's extras (stage 5 Task 17), planted on the scratch engine and set back after: repo-tower-hover
 * (the pointer on the tower's newest floor, its name beside it), repo-push-on (Push mode on: the grant's red),
 * repo-protected (main found protected two days ago: the engine's sentence and its week) and repo-halted (three
 * strikes, halted).
 */
async function repoExtras(page: Page, s: Screen, f: Framed, shot: Shot): Promise<void> {
  const harbor = 'tidewater/harbor-ledger';
  const { updateRepoMarket } = await import('../engine/repos.js');
  await openScreen(page, s, f.screens);
  const tick = page.locator('.sheet.district .rp-tower .rp-floor').last();
  if ((await tick.count()) === 1) {
    await tick.hover();
    await page.waitForTimeout(600);
    await shot(page, 'repo-tower-hover');
    await park(page);
  }
  const was = await engine<Array<{ fullName: string; pushMode: boolean }>>('/api/repos').then((rs) => rs.find((r) => r.fullName === harbor));
  await engine(`/api/repos/${harbor}`, 'PATCH', { pushMode: true });
  try {
    await page.waitForTimeout(1500);
    await shot(page, 'repo-push-on');
  } finally {
    await engine(`/api/repos/${harbor}`, 'PATCH', { pushMode: was?.pushMode ?? false });
  }
  updateRepoMarket(harbor, { protectedBranch: { branch: 'main', at: new Date(Date.now() - 2 * 86_400_000).toISOString(), detail: 'protected branch hook declined' } });
  try {
    await closeScreen(page, s);
    await openScreen(page, s, f.screens, 2500);
    await shot(page, 'repo-protected');
  } finally {
    updateRepoMarket(harbor, { protectedBranch: null });
  }
  const { haltRepo } = await import('../engine/market/runs.js');
  updateRepoMarket(harbor, { strikes: 3 });
  haltRepo(harbor, 'Three failed inspections in a row');
  try {
    await closeScreen(page, s);
    await openScreen(page, s, f.screens, 2500);
    await shot(page, 'repo-halted');
  } finally {
    await engine(`/api/repos/${harbor}/resume`, 'POST');
  }
}

/**
 * The run page's extras (stage 5 Task 18): run-terminal (Read the log: the transcript in the terminal over a held
 * city), run-file (the scarred job's failed run, its first file read in the terminal). Nothing is planted.
 */
/** Opens the run page's log in the terminal over it and waits for its rows. */
async function openRunTerminal(page: Page): Promise<void> {
  await page.locator('.sheet.runpage .run-read-log').click();
  await page.waitForSelector('.os-terminal.rn-term .run-log .log-row', { timeout: 15_000 });
  await park(page);
  await page.waitForTimeout(1500);
}

async function runExtras(page: Page, s: Screen, f: Framed, shot: Shot): Promise<void> {
  await openScreen(page, s, f.screens);
  await openRunTerminal(page);
  await shot(page, 'run-terminal');
  await page.keyboard.press('Escape');
  const jobs = await engine<Jobs>('/api/jobs');
  const scarred = jobs.find((j) => j.title === 'Search index rebuild blocks the API for 40 seconds');
  const d = scarred ? await engine<{ runs: Array<{ id: string; outcome: string | null }> }>(`/api/jobs/${scarred.id}`) : null;
  const failed = d?.runs.find((r) => r.outcome === 'failed');
  if (!failed) {
    console.log('  run-file.png skipped: no failed run');
    return;
  }
  await openAt(page, f.screens, `#/runs/${encodeURIComponent(failed.id)}`, '.sheet.runpage .rn-file');
  await shot(page, 'run-change');
  await page.locator('.sheet.runpage .rn-file[data-path="src/search/index.ts"] .rn-read-file, .sheet.runpage .rn-read-file').first().click();
  await page.waitForSelector('.os-terminal.rn-term .diff-line', { timeout: 15_000 });
  await park(page);
  await page.waitForTimeout(1200);
  await shot(page, 'run-file');
  await page.keyboard.press('Escape');
}

/** The inspection's extras (stage 5 Task 18): inspection-terminal (the tests' log in the terminal), inspection-shots (a route's before and after). */
async function inspectionExtras(page: Page, s: Screen, f: Framed, shot: Shot): Promise<void> {
  await openScreen(page, s, f.screens);
  await page.locator('.sheet.insppage .check-row[data-check="test"] .check-log-btn').click();
  await page.waitForSelector('.os-terminal.ip-term .check-log', { timeout: 15_000 });
  await park(page);
  await page.waitForTimeout(1500);
  await shot(page, 'inspection-terminal');
  await page.keyboard.press('Escape');
  const shots = page.locator('.sheet.insppage .insp-shots-btn').first();
  if ((await shots.count()) === 1) {
    await shots.scrollIntoViewIfNeeded();
    await shots.click();
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.os-terminal.ip-term .insp-img')].filter((i) => i.naturalWidth > 0).length === 2, null, { timeout: 15_000 });
    await park(page);
    await page.waitForTimeout(1200);
    await shot(page, 'inspection-shots');
    await page.keyboard.press('Escape');
  }
}

/** Opens a screen at a hash of its own (a page under it) and waits for `sel`. */
async function openAt(page: Page, f: Frame, hash: string, sel: string): Promise<void> {
  await view(page, f);
  await page.evaluate((h) => {
    location.hash = h;
  }, hash);
  await page.waitForSelector(sel, { timeout: 15_000 });
  await park(page);
  await page.waitForTimeout(4500);
  await view(page, f);
  await settle(page);
}

async function schoolExtras(page: Page, f: Framed, shot: Shot): Promise<void> {
  const s = SCREENS.school;
  // The pointer on the master's row: the dome's lock and its leader. First, before a page under the school has set its trail.
  await openScreen(page, s, f.screens);
  if (await scrollToPart(page, s, s.at.master)) {
    await page.locator(s.at.master).first().hover();
    await page.waitForTimeout(1500);
    await shot(page, 'school-hover-dome');
  } else console.log("  school-hover-dome.webp skipped: no master's row");
  await park(page);
  // The master's own page.
  await openAt(page, f.screens, '#/school/nets/master', s.at.net);
  await shot(page, 'school-net');
  // The voyage under sail.
  const { voyages } = await engine<{ voyages: Array<{ id: string; status: string }> }>('/api/school');
  const sailing = voyages.find((v) => v.status === 'sailing');
  if (sailing) {
    await openAt(page, f.screens, `#/school/voyages/${encodeURIComponent(sailing.id)}`, s.at.voyage);
    await shot(page, 'school-voyage');
  } else console.log(`  school-voyage.webp skipped: no voyage is sailing (${voyages.map((v) => v.status).join(', ') || 'none'})`);
  // A graduate's page: the sealed race and its lineage, its agent's tower pinned.
  const { graduates } = await engine<{ graduates: Array<{ id: string }> }>('/api/school');
  if (graduates[0]) {
    await openAt(page, f.screens, `#/school/graduates/${encodeURIComponent(graduates[0].id)}`, s.at.graduate);
    await shot(page, 'school-graduate');
  } else console.log('  school-graduate.webp skipped: no graduate');
}

async function treasuryExtras(page: Page, f: Framed, shot: Shot): Promise<void> {
  const s = SCREENS.treasury;
  // The first spend row opened to its entries.
  await openScreen(page, s, f.screens);
  const opener = page.locator(s.at.open).first();
  if ((await opener.count()) === 1) {
    await opener.click();
    await page.waitForSelector(s.at.entries, { timeout: 10_000 });
    await park(page);
    await page.waitForTimeout(1500);
    await scrollToPart(page, s, s.at.open);
    await shot(page, 'treasury-open');
    await opener.click();
    await page.waitForTimeout(600);
  } else console.log('  treasury-open.webp skipped: no spend row has entries');
  // The pointer on a firm's row.
  if (await scrollToPart(page, s, s.at.firm)) {
    await page.locator(s.at.firm).first().hover();
    await page.waitForTimeout(1500);
    await shot(page, 'treasury-hover-firm');
  } else console.log("  treasury-hover-firm.webp skipped: no firm's row");
  await park(page);
  // A stale reading, written to the scratch home's usage folder: the city pauses and offers Resume.
  await closeScreen(page, s);
  const { sampleReading } = await import('../engine/market/sample-economy.js');
  sampleReading(Date.now(), { stale: true });
  await openScreen(page, s, f.screens);
  await page.waitForSelector(s.at.stale, { timeout: 10_000 });
  await scrollTo(page, s, 'top');
  await page.waitForTimeout(600);
  await shot(page, 'treasury-stale');
}

async function settingsExtras(page: Page, f: Framed, shot: Shot): Promise<void> {
  const s = SCREENS.settings;
  const reopen = async (): Promise<void> => {
    await closeScreen(page, s);
    await openScreen(page, s, f.screens);
  };
  // Scrolled to the governor: the caps.
  await openScreen(page, s, f.screens);
  if (await scrollToPart(page, s, s.at.caps)) await shot(page, 'settings-caps');
  else console.log('  settings-caps.webp skipped: no caps');
  // A pair granted: an open ask granted, or one revoked or suspended granted again from Settings.
  const { grants } = await engine<{ grants: Array<{ kind: string; repo: string; state: string }> }>('/api/school');
  const pair = grants.find((g) => g.state === 'asked') ?? grants.find((g) => g.state === 'revoked' || g.state === 'suspended');
  if (pair) {
    const [owner, repo] = pair.repo.split('/');
    await engine(`/api/autonomy/${encodeURIComponent(pair.kind)}/${encodeURIComponent(owner)}/${encodeURIComponent(repo ?? '')}/grant`, 'POST', pair.state === 'asked' ? undefined : { fromSettings: true });
    await reopen();
    const sel = `${s.at.grant}[data-kind="${pair.kind}"][data-repo="${pair.repo}"]`;
    await page.waitForSelector(`${sel}[data-state="granted"]`, { timeout: 10_000 });
    await scrollToPart(page, s, s.at.autonomy);
    await shot(page, 'settings-grant-on');
  } else console.log(`  settings-grant-on.webp skipped: no pair to grant (${grants.map((g) => g.state).join(', ') || 'none'})`);
  // The API switch on, with a made-up key held only in the sample keychain's memory.
  await engine('/api/providers/anthropic/key', 'POST', { key: 'sk-ant-api03-REDESIGNONLY-qz7Jm2Lw9Xc4Rv8Tn' });
  await engine('/api/settings', 'PATCH', { anthropicApi: { enabled: true } });
  await reopen();
  await scrollToPart(page, s, s.at.api);
  await shot(page, 'settings-api-on');
  // The kill switch on.
  await engine('/api/stop', 'POST', { on: true });
  await reopen();
  await scrollToPart(page, s, s.at.stop);
  await shot(page, 'settings-stopped');
  await engine('/api/stop', 'POST', { on: false });
}

const pct = (xs: number[], p: number): number => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.ceil(v.length * p) - 1)] : 0;
};

async function frames(name: ScreenName | PageName, out: string, browser: Browser): Promise<void> {
  const s = await screenOf(name);
  const runs = Number(process.env.REDESIGN_RUNS ?? 3);
  const result: Record<string, Record<string, { median: number; p95: number; frames: number; runs: Array<{ median: number; p95: number }> }>> = {};
  for (const tier of ['high', 'medium'] as const) {
    await fetch(`http://127.0.0.1:${PORT}/api/settings`, {
      method: 'PATCH',
      headers: { 'x-palimpsest': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ quality: tier }),
    });
    const page = await browser.newPage({ viewport: PERF_VIEW, deviceScaleFactor: 2 });
    await ready(page, pageUrl(PORT));
    const stands = await page.evaluate('window.__palimpsest.quality()');
    if (stands !== tier) throw new Error(`frames: the city opened at ${stands}, not ${tier}`);
    const f = await framings(page, PERF_VIEW.width, PERF_VIEW.height);
    result[tier] = {};
    for (const mode of ['city', name] as const) {
      if (mode === 'city') {
        await toCity(page);
        await view(page, f.overview);
      } else {
        await openScreen(page, s, f.screens);
        // The run is measured as it is read: its log open in the terminal over the page (Task 20).
        if (name === 'run') await openRunTerminal(page);
      }
      await page.waitForTimeout(1500);
      const all: number[] = [];
      const each: Array<{ median: number; p95: number }> = [];
      for (let i = 0; i < runs; i++) {
        await page.evaluate('window.__palimpsest.frameLog.start()');
        await page.waitForTimeout(5000);
        const ms = ((await page.evaluate('window.__palimpsest.frameLog.stop()')) as number[]).filter((t) => t > 0);
        all.push(...ms);
        each.push({ median: pct(ms, 0.5), p95: pct(ms, 0.95) });
      }
      result[tier][mode] = { median: pct(all, 0.5), p95: pct(all, 0.95), frames: all.length, runs: each };
      console.log(`${tier} ${mode}: median ${pct(all, 0.5).toFixed(2)} ms, p95 ${pct(all, 0.95).toFixed(2)} ms over ${all.length} frames (${each.map((r) => `${r.median.toFixed(1)}/${r.p95.toFixed(1)}`).join(', ')})`);
    }
    await page.close();
  }
  writeFileSync(join(out, `frames-${name}${process.env.REDESIGN_UNCAPPED === '1' ? '-uncapped' : ''}.json`), JSON.stringify(result, null, 1));
}

async function main(): Promise<void> {
  const [mode, screen, outArg] = process.argv.slice(2);
  if ((mode !== 'stills' && mode !== 'frames') || !(screen in SCREENS || screen in PAGES)) throw new Error(`usage: redesign-screens.ts stills|frames ${[...Object.keys(SCREENS), ...Object.keys(PAGES)].join('|')} <out dir>`);
  const name = screen as ScreenName | PageName;
  const out = resolve(outArg ?? join(HOME_ROOT, mode, name));
  mkdirSync(out, { recursive: true });
  // REDESIGN_UNCAPPED=1 lifts vsync and the frame-rate limit, so a frame's time is its cost and not the 60 Hz refresh.
  const run = await launch({ uncapped: process.env.REDESIGN_UNCAPPED === '1' });
  try {
    if (mode === 'stills') await stills(name, out, run.browser);
    else await frames(name, out, run.browser);
  } finally {
    await run.close();
  }
  console.log(`Wrote to ${out}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
