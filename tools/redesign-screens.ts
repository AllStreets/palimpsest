/**
 * The screens redesign's harness for any screen (Stage 4): the stills every
 * screen is judged by, and its frame times against the city alone, for Jobs,
 * Repos, Firms and the Cmd+K palette.
 *
 * Starts its own engine in-process on REDESIGN_PORT (4789 by default; 4770
 * and 4771 are refused) with a data home under REDESIGN_HOME (a scratch
 * folder, never the real data home), seeds the sample city and the sample
 * economy, and opens the built UI in Chromium on the GPU.
 *
 *   npm run build
 *   REDESIGN_HOME=<scratch> node --no-warnings --import tsx tools/redesign-screens.ts stills <jobs|repos|firms|palette> <out dir>
 *   REDESIGN_HOME=<scratch> node --no-warnings --import tsx tools/redesign-screens.ts frames <jobs|repos|firms|palette> <out dir>
 *
 * stills, at capture's 1600 x 1000 window and 2x, for screen <s>: <s>.png
 * (over the screens framing), <s>-scrolled.png (its list scrolled to the
 * end), <s>-overview.png (over the overview), <s>-1280.png (a 1280 x 800
 * window), <s>-reduced-motion.png (prefers-reduced-motion emulated, shot
 * early), <s>-hover.png (the pointer on the third row, so its lock and
 * leader show), <s>-closed.png (the city over the first still's framing once
 * the screen has closed). And each screen's extras: jobs-bidding-live.png
 * (one second after a seeded bid lands), repos-search.png ("or" typed),
 * firms-benched.png (a firm planted at -155), palette-query.png ("quick"
 * typed), palette-lock.png ("harbor-ledger" typed: its lock and leader)
 * and palette-over-jobs.png.
 *
 * frames, at perf's 1512 x 890 window and 2x, on high and on medium with the
 * governor held: the city alone from home, then the screen open over the
 * screens framing, each over REDESIGN_RUNS (3) runs of 5 s, through the debug
 * handle's frameLog. Writes frames-<s>.json, or frames-<s>-uncapped.json with
 * REDESIGN_UNCAPPED=1 (vsync and the frame-rate limit lifted).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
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
 */
const SCREENS = {
  jobs: { hash: '#/jobs', key: null, open: '.sheet.jobs .job-row', row: '.sheet.jobs .job-row', scroll: '.sheet.jobs .sheet-body', search: null },
  repos: { hash: '#/repos', key: null, open: '.sheet.repos .repo-row', row: '.sheet.repos .repo-row', scroll: '.sheet.repos .sheet-body', search: '.sheet.repos .repos-search' },
  firms: { hash: '#/firms', key: null, open: '.sheet.firms .firm-row', row: '.sheet.firms .firm-row', scroll: '.sheet.firms .sheet-body', search: null },
  palette: { hash: null, key: 'Meta+K', open: '.palette:not([hidden])', row: '.palette .palette-row', scroll: '.palette .palette-list', search: '.palette .palette-input' },
} as const;
type ScreenName = keyof typeof SCREENS;
type Screen = (typeof SCREENS)[ScreenName];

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

/** Closes the screen: the palette by Escape, a routed screen back to the city. */
async function closeScreen(page: Page, s: Screen): Promise<void> {
  if (s.hash) await toCity(page);
  else {
    await page.keyboard.press('Escape');
    await page.waitForSelector(s.open, { state: 'detached', timeout: 10_000 }).catch(() => page.waitForSelector(s.open, { state: 'hidden', timeout: 10_000 }));
    await page.waitForTimeout(900);
  }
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

async function stills(name: ScreenName, out: string, browser: Browser): Promise<void> {
  const s = SCREENS[name];
  const url = pageUrl(PORT);
  const shot = async (page: Page, file: string): Promise<void> => {
    await settle(page);
    await page.screenshot({ path: join(out, `${file}.png`) });
    console.log(`  ${file}.png`);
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
    await extras(name, s, page, f, shot);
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
}

/** Each screen's own stills, taken on the first page once its seven are written. */
async function extras(name: ScreenName, s: Screen, page: Page, f: { screens: Frame; overview: Frame }, shot: (page: Page, file: string) => Promise<void>): Promise<void> {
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

const pct = (xs: number[], p: number): number => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.ceil(v.length * p) - 1)] : 0;
};

async function frames(name: ScreenName, out: string, browser: Browser): Promise<void> {
  const s = SCREENS[name];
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
      } else await openScreen(page, s, f.screens);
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
  if ((mode !== 'stills' && mode !== 'frames') || !(screen in SCREENS)) throw new Error(`usage: redesign-screens.ts stills|frames ${Object.keys(SCREENS).join('|')} <out dir>`);
  const name = screen as ScreenName;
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
