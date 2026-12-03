/**
 * The treasury screen's UI checks (Task 39), run by tools/ui-test.ts on its
 * own engine (port UI_PORT, default 4779, a temp home) after the firm pages' checks, on the
 * sample economy: his reading at 44% of the five-hour window and 21% of the
 * week, a calibration measured from 14 pairs, three daily reports and the
 * assay-kit harness job waiting on him. Then the stale variant: the same
 * reading six hours old pauses the city, and Resume anyway clears it.
 *
 * On the screens' shell (screens redesign stage 5, Task 5): the two windows
 * as rangefinders in the head, the spend beam by payer and by model, a row
 * per payer with its balance on Firms' instrument, a pin on each firm payer's
 * standing tower and none for a bankrupt firm whose towers are sold (a credits
 * row is planted for Lodestar today), a hostile firm name shown as text in the
 * beam and its pin, Now as one readout row, Resume as a spend key and nothing
 * weighing grant, and no write from opening it.
 *
 * The two-week test (the scorecard) is checked against GET /api/scorecard and its reader, and shot as treasury-score.png.
 *
 * Saves treasury.png, treasury-spend.png, treasury-stale.png and report.png at 1600 x 1000 for the quality rounds.
 *
 * Every write the page sends while the checks run (any method but GET, with
 * its body) is recorded in order and held to tools/fixtures/treasury-act-calls.json,
 * the contract the Treasury screen's rebuild must keep (screens redesign stage
 * 5, Tasks 4 and 5). Its one write is Resume anyway, past the planted stale
 * reading. The fixture is written when it is missing, or with
 * TREASURY_ACT_CALLS=record; otherwise the run's writes must deep-equal it.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page, Request } from 'playwright';

import { SAMPLE_USED } from '../engine/sample.js';
import { LIVE_JOB_STATUSES, runsHoldingSlots } from '../shared/market-rules.js';
import type { Job, ScorecardView, TreasuryView } from '../shared/types.js';
import { missingSeededDays } from './seeded-reports.js';

type Check = (ok: boolean, what: string) => void;

const SIZE = { width: 1600, height: 1000 };

/** One write the treasury made: its method, its path and its JSON body ({} when it sent none). */
export interface TreasuryCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

export const TREASURY_ACT_CALLS = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'treasury-act-calls.json');

/** Collects every write the page sends (any method but GET), by listening to its requests, not by asking the page. */
function treasuryRecorder(page: Page): { calls: TreasuryCall[]; stop: () => void } {
  const calls: TreasuryCall[] = [];
  const on = (r: Request): void => {
    if (r.method() === 'GET' || r.method() === 'HEAD' || r.method() === 'OPTIONS') return;
    const path = new URL(r.url()).pathname;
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

const num = (s: string | null): number => Number((s ?? '').replace(/,/g, '').replace('\u2212', '-'));
const text = async (page: Page, sel: string): Promise<string> => ((await page.locator(sel).first().textContent()) ?? '').trim();

/** A firm's name as a hostile hand might set it (Review Focus 5): a bidi override and markup, to be shown only as text. */
const HOSTILE = 'Quick\u202eset <img src=x onerror="window.__pwned=1">';

export async function treasuryChecks(page: Page, check: Check, shots: string, seededAt: number): Promise<void> {
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const { sampleReading } = await import('../engine/market/sample-economy.js');
  const { patchSettings } = await import('../engine/settings.js');
  const { openDb } = await import('../engine/db.js');
  const recorder = treasuryRecorder(page);
  // Lodestar's dark tower sold, as darkTowerChecks sells it in the full run (a no-op once it is), so its quarter stands in another's name.
  const { sellDarkTowers } = await import('../engine/market/treasury.js');
  sellDarkTowers(Date.now());
  // A credits row for a bankrupt firm whose towers are sold, so it is a payer today: its row stands, its pin does not.
  const plantedRow = Number(openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'lodestar', NULL, 'run', 3.5, NULL, '{}')").run(new Date().toISOString()).lastInsertRowid);
  let renamed: { id: string; json: string } | null = null;
  try {
    // ------------------------------------------------------------ his plan, fresh
    sampleReading(Date.now());
    await go(page, '#/treasury');
    const sheet = page.locator('.sheet.treasury');
    const win = (w: 'five' | 'seven') => sheet.locator(`.treasury-window[data-window="${w}"]`);
    check(await within(page, 6000, async () => (await sheet.locator('.treasury-window .os-range').count()) === 2), `the treasury's head holds the two windows as rangefinders (${await sheet.locator('.treasury-window .os-range').count()})`);
    check((await page.evaluate(() => document.body.dataset.route)) === 'treasury', 'the route is the treasury');
    check((await page.locator('.runhead-link[data-route="treasury"]').getAttribute('aria-current')) === 'page', 'the running head marks Treasury');
    check((await page.locator('.sheet.treasury.os-panel h1.sheet-title').textContent()) === 'Treasury', 'on the screens shell, its title Treasury');
    const labels = await sheet.locator('.sheet-head .os-figure .os-label').allTextContents();
    check(JSON.stringify(labels) === JSON.stringify(['Five-hour window', 'Seven-day window', 'Spent today', 'Spent, last 7 days', 'Under way']), `the head's figures (${labels.join(', ')})`);
    // The figure is the figure now (windowNowPct), the one Settings and the brief show for the same moment.
    const usageNow = ((await page.evaluate(() => fetch('/api/usage').then((r) => r.json()))) as { now: { fiveHour: number | null; sevenDay: number | null } | null }).now;
    const fiveNow = `${usageNow?.fiveHour ?? SAMPLE_USED.five}%`;
    const sevenNow = `${usageNow?.sevenDay ?? 21}%`;
    check((await text(page, '.treasury-window[data-window="five"] .os-range-fig')) === fiveNow, `the five-hour window reads ${fiveNow}, as Settings and the brief do (${await text(page, '.treasury-window[data-window="five"] .os-range-fig')})`);
    check((await text(page, '.treasury-window[data-window="seven"] .os-range-fig')) === sevenNow, `the seven-day window reads ${sevenNow} (${await text(page, '.treasury-window[data-window="seven"] .os-range-fig')})`);
    for (const w of ['five', 'seven'] as const) {
      check((await win(w).locator('.os-range-mark[data-kind="stop"]').count()) === 1, `the ${w} window marks the hard stop`);
      check(/hard stop 90%/.test((await win(w).locator('.os-range').getAttribute('aria-label')) ?? ''), `and says it in words (${await win(w).locator('.os-range').getAttribute('aria-label')})`);
      check(/resets /.test((await win(w).locator('.treasury-window-reset').textContent()) ?? ''), `the ${w} window says when it resets (${await win(w).locator('.treasury-window-reset').textContent()})`);
    }
    check((await win('five').locator('.os-range-cap').count()) === 1 && (await win('seven').locator('.os-range-cap').count()) === 0, 'the five-hour window marks the city’s cap; the week has none');
    check((await sheet.locator('.treasury-windows').getAttribute('title')) === '1% of the window is about 58,000 weighted tokens, measured from 14 pairs.', `the calibration waits behind a hover (${await sheet.locator('.treasury-windows').getAttribute('title')})`);
    check((await sheet.locator('.treasury-pause[data-reason]').count()) === 0, 'a fresh reading does not pause the city');
    // The head stays compact: no more than a third of the window.
    const headH = await sheet.locator('.sheet-head').evaluate((h) => Math.round(h.getBoundingClientRect().height));
    check(headH <= SIZE.height / 3, `the head is compact (${headH} px of ${SIZE.height})`);

    // ------------------------------------------------------------ now: one readout row
    const tNow = await api<TreasuryView>(page, '/api/treasury');
    const nowCell = (k: string) => sheet.locator(`.treasury-now .os-readout[data-now="${k}"]`);
    for (const key of ['claude', 'local', 'night', 'api', 'school', 'awake']) check((await nowCell(key).count()) === 1, `Now reads the ${key} state as a readout`);
    check(((await nowCell('claude').textContent()) ?? '').includes(`${tNow.concurrency.claude}/${tNow.concurrency.claudeMax}`), `Claude's slots read as the runner holds them (${await nowCell('claude').textContent()})`);
    check(((await nowCell('night').textContent()) ?? '').includes(`/${tNow.night.capPct}%`), `the night cap reads against its cap (${await nowCell('night').textContent()})`);
    check((await sheet.locator('.treasury-now p, .treasury-now .now-row').count()) === 0, 'Now is a row of readouts, not sentences');
    const jobsNow = await api<Job[]>(page, '/api/jobs');
    const onBoard = jobsNow.filter((j) => LIVE_JOB_STATUSES.includes(j.status) && !!j.runId).length;
    const held = runsHoldingSlots(tNow.underWay, tNow.concurrency);
    check(onBoard > 0 && tNow.underWay.total === onBoard, `the treasury's books count the same runs the job board counts (${tNow.underWay.total} against ${onBoard} on the board)`);
    const underWay = await sheet.locator('.sheet-head .os-figure').nth(4).locator('.os-figure-v').textContent();
    check(Number(underWay) === held.total, `Under way counts the runs that hold a slot (${underWay} against ${held.total} held)`);

    // ------------------------------------------------------------ the spend beam
    const t = await api<TreasuryView>(page, '/api/treasury');
    const period = t.spend.today;
    const beam = sheet.locator('.treasury-beam');
    check(await within(page, 6000, async () => (await beam.locator('.beam-payer').count()) > 1), `the spend beam is drawn by payer (${await beam.locator('.beam-payer').count()})`);
    check((await sheet.locator('.treasury-period .os-radio[aria-checked="true"]').getAttribute('data-value')) === 'today', 'its period is Today, then 7 days');
    const firmPayers = period.firms.filter((f) => f.firmId !== null && f.credits > 0).map((f) => f.firmId!);
    const cityPayers = period.city.filter((c) => c.credits > 0).map((c) => c.kind);
    check(firmPayers.includes('lodestar'), `the bankrupt firm planted a payer today (${firmPayers.join(', ')})`);
    check((await beam.locator('.beam-payer').count()) === firmPayers.length + cityPayers.length, `a segment for every payer: each firm, then the city's own kinds (${firmPayers.length} + ${cityPayers.length})`);
    check((await beam.locator('.beam-model').count()) === period.models.filter((m) => m.credits > 0).length, 'and one above for every model');
    // No named function inside the page: tsx's __name helper is not there.
    const widths = await beam.evaluate((b) => ({
      payers: [...b.querySelectorAll('.beam-payer')].reduce((s, e) => s + e.getBoundingClientRect().width, 0),
      models: [...b.querySelectorAll('.beam-model')].reduce((s, e) => s + e.getBoundingClientRect().width, 0),
    }));
    check(Math.abs(widths.payers - widths.models) <= 6, `the payers and the models run the same length (${widths.payers.toFixed(1)} against ${widths.models.toFixed(1)})`);
    const qsSeg = beam.locator('.beam-payer[data-payer="firm:quickset"]');
    const qsToday = period.firms.find((f) => f.firmId === 'quickset')?.credits ?? 0;
    check((await qsSeg.count()) === 1 && ((await qsSeg.getAttribute('aria-label')) ?? '').includes(qsToday.toFixed(2)), `a payer's segment is labelled with its credits (${await qsSeg.getAttribute('aria-label')})`);

    // ------------------------------------------------------------ the rows, their balances, and the pins
    const rows = sheet.locator('.treasury-row');
    check((await rows.count()) === firmPayers.length + cityPayers.length, `a row for every payer, in the beam's order (${await rows.count()})`);
    const order = await page.evaluate(() => ({
      beam: [...document.querySelectorAll<HTMLElement>('.sheet.treasury .beam-payer')].map((e) => e.dataset.payer),
      rows: [...document.querySelectorAll<HTMLElement>('.sheet.treasury .treasury-row')].map((e) => e.dataset.payer),
    }));
    check(JSON.stringify(order.beam) === JSON.stringify(order.rows), 'the rows stand in the beam’s order');
    const qs = sheet.locator('.treasury-row[data-payer="firm:quickset"]');
    check((await qs.locator('h3').count()) === 1, 'a row names its payer in a heading');
    check(num(await qs.locator('.treasury-bal-num').textContent()) === Math.round(t.balances.quickset * 100) / 100, `a firm's balance reads as the books (${await qs.locator('.treasury-bal-num').textContent()} against ${t.balances.quickset})`);
    check((await qs.locator('.firm-range[role="img"]').count()) === 1, 'on Firms’ balance instrument');
    const pinned = await page.evaluate(async () => {
      const qsr = (await fetch('/api/quarters').then((r) => r.json())) as Array<{ firmId: string; towers: Array<{ firmId?: string }> }>;
      const fs = (await fetch('/api/firms').then((r) => r.json())) as Array<{ id: string }>;
      const layer = [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden])')];
      const pins = layer.flatMap((l) => [...l.querySelectorAll<HTMLElement>('.os-pin')]);
      return { at: pins.map((p) => p.dataset.at ?? ''), quiet: pins.filter((p) => p.classList.contains('quiet')).length, standing: fs.map((f) => f.id).filter((id) => qsr.some((q) => q.firmId === id && q.towers.some((x) => (x.firmId ?? q.firmId) === id))), layers: layer.length };
    });
    const wantPins = firmPayers.filter((id) => pinned.standing.includes(id)).map((id) => `firm:${id}`);
    check(pinned.layers === 1 && wantPins.length > 0 && wantPins.every((k) => pinned.at.includes(k)), `a pin on every firm payer's standing tower (${wantPins.join(', ')}; ${pinned.at.join(', ')})`);
    check(!pinned.standing.includes('lodestar') && !pinned.at.includes('firm:lodestar') && (await sheet.locator('.treasury-row[data-payer="firm:lodestar"]').getAttribute('data-target')) === null, 'Lodestar, its towers sold, keeps its row and has no pin');
    if (cityPayers.some((k) => k === 'school' || k === 'train')) check(pinned.at.includes('campus:clock'), 'the school’s rows pin the campus clock');
    check(pinned.quiet === 0, 'no quiet pins');
    check(pinned.at.every((a) => /^(firm:|campus:clock$)/.test(a)), `nothing else is pinned (${pinned.at.join(', ')})`);
    // Hovering a payer's segment lights its row and locks its pin.
    await qsSeg.hover();
    check(await within(page, 2000, async () => (await qs.getAttribute('class'))?.includes('is-active') === true), 'hovering a payer’s segment lights its row');
    check(await within(page, 2000, async () => ((await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()) ?? '') === (await qs.locator('h3').textContent())), `and locks its pin (${await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()})`);
    await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'treasury.png') });

    // A row opens to its entries, a compact ledger.
    const busiest = period.firms.find((f) => f.firmId !== null && f.entries > 0 && f.firmId !== 'lodestar');
    if (busiest) {
      const row = sheet.locator(`.treasury-row[data-payer="firm:${busiest.firmId}"]`);
      const open = row.locator('.treasury-open');
      check((await open.getAttribute('data-weight')) === 'look', 'its open key is a look');
      await open.click();
      const entries = row.locator('.treasury-entries .entry');
      check(await within(page, 5000, async () => (await entries.count()) > 0), `a firm's row opens to its credits entries (${await entries.count()})`);
      check((await open.getAttribute('aria-expanded')) === 'true' && (await open.getAttribute('aria-controls')) === (await row.locator('.treasury-entries').getAttribute('id')), 'and says it is open, naming them');
      check(/^No\. \d+$/.test((await entries.first().locator('.entry-id').textContent()) ?? ''), `each entry names its credits row (${await entries.first().locator('.entry-id').textContent()})`);
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, 'treasury-spend.png') });
      // The period changed with the row open: its entries are read again for the new period at once, never left
      // reading until the half-minute read (task 5 review, Important).
      const weekRead = page.waitForRequest((r) => r.method() === 'GET' && /\/api\/treasury\/credits\?/.test(r.url()) && new URL(r.url()).searchParams.get('period') === 'week' && new URL(r.url()).searchParams.get('firm') === busiest.firmId, { timeout: 3000 }).then(() => true, () => false);
      await sheet.locator('.treasury-period .os-radio[data-value="week"]').click();
      const asked = await weekRead;
      const weekShown = await within(page, 3000, async () => (await entries.count()) > 0 && !/Reading its entries/.test((await row.locator('.treasury-entries').textContent()) ?? ''));
      check(asked && weekShown, `switching the period with a row open reads its entries for the new period at once (asked ${asked}, shown ${weekShown}: ${((await row.locator('.treasury-entries').textContent().catch(() => '')) ?? '').slice(0, 60)})`);
      await sheet.locator('.treasury-period .os-radio[data-value="today"]').click();
      await within(page, 3000, async () => (await entries.count()) > 0);
      await open.click();
    }
    // The week: the beam redrawn on the other period.
    await sheet.locator('.treasury-period .os-radio[data-value="week"]').click();
    const weekPayers = t.spend.week.firms.filter((f) => f.firmId !== null && f.credits > 0).length + t.spend.week.city.filter((c) => c.credits > 0).length;
    check(await within(page, 4000, async () => (await rows.count()) === weekPayers), `7 days shows the week's payers (${await rows.count()} against ${weekPayers})`);
    await sheet.locator('.treasury-period .os-radio[data-value="today"]').click();
    await within(page, 4000, async () => (await rows.count()) === firmPayers.length + cityPayers.length);

    // ------------------------------------------------------------ the daily report
    const report = sheet.locator('.report');
    check(await within(page, 6000, async () => (await report.locator('.report-h1').count()) === 1), 'the latest daily report renders below');
    const days = t.reports;
    const dayRadio = (d: string) => sheet.locator(`.report-days .os-radio[data-value="${d}"]`);
    // The three days the seed wrote, from the seed's clock: a run that reaches here after midnight has a later today.
    const missing = missingSeededDays(days, seededAt);
    check(days.length >= 3 && missing.length === 0, `the economy wrote three reports (${days.join(', ')}${missing.length ? `; missing ${missing.join(', ')}` : ''})`);
    check((await sheet.locator('.report-days .os-radio[aria-checked="true"]').getAttribute('data-value')) === days[0], 'the latest day is picked');
    const waiting = report.locator('.report-sec[data-sec="waiting-on-you"]');
    check(/assay-kit/.test((await waiting.textContent()) ?? '') && /proposed job/i.test((await waiting.textContent()) ?? ''), `the proposed harness job waits on him (${((await waiting.textContent()) ?? '').slice(0, 160)})`);
    check((await report.locator('table.report-table').count()) > 0, 'its tables are tables');
    check((await report.locator('img, script, iframe').count()) === 0, 'the report is text, never markup');
    await sheet.locator('.treasury-report').evaluate((sec) => {
      const body = sec.closest('.sheet-body') as HTMLElement;
      body.scrollTop += sec.getBoundingClientRect().top - body.getBoundingClientRect().top - 80;
    });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shots, 'report.png') });
    const firstHead = await text(page, '.treasury .report-h1');
    await dayRadio(days[1]).click();
    check(await within(page, 5000, async () => (await text(page, '.treasury .report-h1')) !== firstHead), `the day picker opens an earlier day (${await text(page, '.treasury .report-h1')})`);
    await dayRadio(days[1]).press('ArrowRight');
    check(await within(page, 5000, async () => (await sheet.locator('.report-days .os-radio[aria-checked="true"]').getAttribute('data-value')) === days[0]), 'and the arrow keys walk the days');

    // ------------------------------------------------------------ many days: a strip inside the panel (Connor, Dec 1)
    // His Treasury on Dec 1 had more days than the row could hold: the row stretched the panel past its edge, the
    // newest off-screen. Here the engine's answer is padded to 10 days (newest first, as it sends them) in a
    // narrower window, read only: nothing is written.
    {
      const many = [...days];
      const step = 86_400_000;
      let at = new Date(`${days[days.length - 1]}T12:00:00`).getTime();
      while (many.length < 10) {
        at -= step;
        const d = new Date(at);
        many.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
      const latest = [...many].sort().at(-1)!;
      await page.route('**/api/treasury', async (route) => {
        const res = await route.fetch();
        const json = (await res.json()) as TreasuryView;
        await route.fulfill({ response: res, json: { ...json, reports: many } });
      });
      // The padded days have no report to read; each answers a one-line one, so no read fails.
      await page.route('**/api/report/*', async (route) => {
        const d = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '');
        if (days.includes(d)) return route.fallback();
        await route.fulfill({ json: { day: d, markdown: `# Report for ${d}\n`, data: null } });
      });
      await page.setViewportSize({ width: 1000, height: 900 });
      await go(page, '#/');
      await go(page, '#/treasury');
      const strip = sheet.locator('.report-days .os-radios-row');
      const radios = sheet.locator('.report-days .os-radio');
      await within(page, 6000, async () => (await radios.count()) >= 7);
      await sheet.locator('.treasury-report').evaluate((sec) => {
        const body = sec.closest('.sheet-body') as HTMLElement;
        body.scrollTop += sec.getBoundingClientRect().top - body.getBoundingClientRect().top - 80;
      });
      await page.waitForTimeout(300);
      const values = await radios.evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.value ?? ''));
      check(values.length >= 7 && values.at(-1) === latest && values.join() === [...values].sort().join(), `with ${many.length} days the strip runs oldest to newest, the newest at the right end (${values.join(', ')})`);
      check((await sheet.locator('.report-days .os-radio[aria-checked="true"]').getAttribute('data-value')) === latest, `it opens on the latest day, ${latest}`);
      const sizes = async () =>
        page.evaluate(() => {
          const panel = document.querySelector('.sheet.treasury') as HTMLElement;
          const body = panel.querySelector('.sheet-body') as HTMLElement;
          const row = panel.querySelector('.report-days .os-radios-row') as HTMLElement;
          const on = row.querySelector('.os-radio[aria-checked="true"]') as HTMLElement;
          // Measured with the head at rest: it spans the panel edge to edge now (Dec 2 evening ask B), so its hover lean
          // under the pointer stands a few px past the edge by design, and is not the strip stretching anything.
          const head = panel.querySelector('.sheet-head') as HTMLElement;
          const lean = [head.style.transition, head.style.transform];
          head.style.transition = 'none';
          head.style.transform = 'none';
          const r = row.getBoundingClientRect();
          const b = on.getBoundingClientRect();
          queueMicrotask(function () {
            head.style.transform = lean[1];
            head.style.transition = lean[0];
          });
          return {
            panel: [panel.scrollWidth, panel.clientWidth],
            body: [body.scrollWidth, body.clientWidth],
            page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
            strip: [row.scrollWidth, row.clientWidth, Math.round(row.scrollLeft)],
            overflow: getComputedStyle(row).overflowX,
            inView: b.left >= r.left - 1 && b.right <= r.right + 1,
            // What stands past the panel's right edge, its corner marks aside (drawn 1px outside on purpose). Nothing stands behind the panel now.
            wide: [...panel.querySelectorAll('*')]
              .filter((e) => !e.closest('.os-marks') && e.getBoundingClientRect().right > panel.getBoundingClientRect().right + 0.5)
              .slice(0, 6)
              .map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}:${Math.round(e.getBoundingClientRect().right - panel.getBoundingClientRect().right)}`),
          };
        });
      const s = await sizes();
      check(s.wide.length === 0 && s.body[0] <= s.body[1] && s.panel[0] <= s.panel[1] + 1 && s.page[0] <= s.page[1], `the panel does not stretch: its scrollWidth is within its clientWidth, its corner marks' 1px aside (${JSON.stringify(s)})`);
      check(s.overflow === 'auto' && s.strip[0] > s.strip[1], `the strip scrolls instead (${s.strip.join(' / ')}, overflow ${s.overflow})`);
      check(s.inView && s.strip[2] > 0, `the picked latest day is scrolled into view (${JSON.stringify(s)})`);
      // The keyboard: Home walks to the oldest day and the strip follows; End comes back to the latest.
      await sheet.locator('.report-days .os-radio[aria-checked="true"]').press('Home');
      await within(page, 3000, async () => (await sizes()).strip[2] === 0);
      const home = await sizes();
      check((await sheet.locator('.report-days .os-radio[aria-checked="true"]').getAttribute('data-value')) === values[0] && home.inView, `Home picks the oldest day shown and the strip scrolls it into view (${JSON.stringify(home.strip)})`);
      await sheet.locator('.report-days .os-radio[aria-checked="true"]').press('End');
      await within(page, 3000, async () => (await sizes()).inView && (await sizes()).strip[2] > 0);
      const end = await sizes();
      check((await sheet.locator('.report-days .os-radio[aria-checked="true"]').getAttribute('data-value')) === latest && end.inView, `End comes back to the latest and the strip follows (${JSON.stringify(end.strip)})`);
      // The wheel: turned over the strip, it scrolls the strip sideways.
      const box = (await strip.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -240);
      const wheeled = await within(page, 2000, async () => (await sizes()).strip[2] < end.strip[2]);
      check(wheeled, `a wheel over the strip scrolls it sideways (${end.strip[2]} to ${(await sizes()).strip[2]})`);
      await page.unroute('**/api/treasury');
      await page.unroute('**/api/report/*');
      await page.setViewportSize(SIZE);
      await go(page, '#/');
      await go(page, '#/treasury');
      await within(page, 6000, async () => (await sheet.locator('.report-days .os-radio').count()) === Math.min(days.length, 7));
    }

    // ------------------------------------------------------------ the two-week test (two-week engine plan, step 3)
    {
      const { scorecardWeeks } = await import('../engine/market/scorecard.js');
      const { scoreWeek } = await import('../shared/scorecard.js');
      const score = await api<ScorecardView>(page, '/api/scorecard');
      check(JSON.stringify(score.weeks) === JSON.stringify(scorecardWeeks(openDb())), `GET /api/scorecard answers the rows npm run scorecard counts (${score.weeks.length} weeks)`);
      const sec = sheet.locator('.treasury-score');
      check((await sheet.locator('#treasury-sec-score .treasury-sec-name').textContent()) === 'The two-week test', 'the treasury holds the two-week test, under its own section head');
      const order = await page.evaluate(() => [...document.querySelectorAll('.sheet.treasury .sheet-body > *')].map((e) => e.className.split(' ')[0]));
      check(order.indexOf('treasury-score') > order.indexOf('treasury-now') && order.indexOf('treasury-score') < order.indexOf('treasury-report'), `between Now and the daily report (${order.join(', ')})`);
      check(await within(page, 6000, async () => (await sec.locator('.score-reads .os-readout').count()) === 4), 'this week reads as four figures');
      const week = score.weeks.find((w) => w.week === scoreWeek(Date.now())) ?? null;
      const cell = (k: string) => sec.locator(`.score-reads .os-readout[data-score="${k}"] .os-readout-v`);
      check((await cell('merged').textContent()) === String(week?.merged ?? 0), `merged and kept reads as the scorecard (${await cell('merged').textContent()} against ${week?.merged ?? 0})`);
      const share = (x: number | null | undefined) => (x == null ? 'none' : `${Math.round(x * 100)}%`);
      check((await cell('local').textContent()) === share(week?.localShare), `the local share reads as the scorecard (${await cell('local').textContent()})`);
      check((await cell('award').textContent()) === share(week?.awardRate), `the award rate reads as the scorecard (${await cell('award').textContent()})`);
      check((await cell('per-merge').textContent()) === (week?.perMerge == null ? 'none' : week.perMerge.toFixed(2)), `credits per merge reads as the scorecard (${await cell('per-merge').textContent()})`);
      const trend = sec.locator('svg.score-trend');
      check((await trend.count()) === 1 && (await trend.locator('rect.score-bar').count()) === 8 && (await trend.getAttribute('role')) === 'img', `the trend is plain SVG, a bar a week for eight weeks (${await trend.locator('rect.score-bar').count()})`);
      check(/^Merged and kept per week, and credits per merge: /.test((await trend.getAttribute('aria-label')) ?? ''), 'and says itself whole for a reader');
      check((await trend.locator('rect.score-bar.is-now').getAttribute('data-week')) === scoreWeek(Date.now()), 'this week is lit at the right');
      const ranked = week?.failures ?? [];
      const items = sec.locator('.score-fail');
      check((await items.count()) === ranked.length && (ranked.length > 0 || /No run has failed this week/.test((await sec.locator('.score-fails-box').textContent()) ?? '')), `the failure reasons are a short ranked list (${await items.count()} against ${ranked.length})`);
      if (ranked.length) check(JSON.stringify(await items.evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.reason))) === JSON.stringify(ranked.map((r) => r.reason)), 'in the scorecard’s order, the commonest first');
      check((await sec.locator('img, script, iframe, canvas').count()) === 0, 'the section is text and SVG, never markup or a canvas');
      const words = (await sec.textContent()) ?? '';
      check(!words.includes('—') && !words.includes('--'), 'in plain words, no em dash and no "--"');
      check((await sec.evaluate((s) => s.getAnimations({ subtree: true }).length)) === 0, 'the section runs no animation');
      await sec.evaluate((s) => {
        const b = s.closest('.sheet-body') as HTMLElement;
        b.scrollTop += s.getBoundingClientRect().top - b.getBoundingClientRect().top - 60;
      });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'treasury-score.png') });
      // Hidden, the page keeps nothing running: no animation under the treasury's sheet.
      await go(page, '#/');
      await page.waitForTimeout(600);
      const hiddenAnims = await page.evaluate(() => {
        const s = document.querySelector('.sheet.treasury');
        return s ? s.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length : 0;
      });
      check(hiddenAnims === 0, `the hidden treasury runs no animation (${hiddenAnims})`);
      await go(page, '#/treasury');
      await within(page, 6000, async () => (await sheet.locator('.treasury-score .os-readout').count()) === 4);
    }

    // ------------------------------------------------------------ a hostile firm name (Review Focus 5)
    const victim = wantPins.find((k) => k !== 'firm:quickset')?.slice(5) ?? 'quickset';
    const row0 = openDb().prepare('SELECT json FROM firms WHERE id = ?').get(victim) as { json: string };
    renamed = { id: victim, json: row0.json };
    openDb().prepare("UPDATE firms SET json = json_set(json, '$.name', ?) WHERE id = ?").run(HOSTILE, victim);
    await go(page, '#/');
    await go(page, '#/treasury');
    const seg = beam.locator(`.beam-payer[data-payer="firm:${victim}"]`);
    const shown = { seg: '', pin: '' };
    const asText = await within(page, 6000, async () => {
      shown.seg = ((await seg.locator('.beam-label').textContent()) ?? '').trim();
      shown.pin = ((await page.locator(`.os-pins:not([hidden]) .os-pin[data-at="firm:${victim}"] .os-pin-name`).textContent()) ?? '').trim();
      return shown.seg.includes('<img') && shown.pin.includes('<img');
    });
    const tag = await page.evaluate(() => ({ imgs: document.querySelectorAll('.sheet.treasury img, .os-pins img').length, pwned: (window as unknown as { __pwned?: number }).__pwned }));
    check(asText && !shown.seg.includes('\u202e') && !shown.pin.includes('\u202e') && tag.imgs === 0 && tag.pwned === undefined, `the hostile firm name shows in the beam and its pin as text (${JSON.stringify(shown)}, ${tag.imgs} images)`);
    openDb().prepare('UPDATE firms SET json = ? WHERE id = ?').run(renamed.json, renamed.id);
    renamed = null;

    // Opening the treasury, reading it, picking a period and a day: no write leaves it (Review Focus 1).
    check(recorder.calls.length === 0, `opening Treasury sends no write (${recorder.calls.map((c) => `${c.method} ${c.path}`).join(', ') || 'none'})`);

    // ------------------------------------------------------------ the stale variant
    sampleReading(Date.now(), { stale: true });
    await go(page, '#/');
    await go(page, '#/treasury');
    const pause = sheet.locator('.sheet-head .treasury-pause[data-reason="stale"]');
    check(await within(page, 6000, async () => (await pause.count()) === 1), 'a reading six hours old pauses the city, said at the head');
    check((await pause.locator('.os-readout-v').first().evaluate((e) => (e as HTMLElement).style.color)) === 'var(--os-fail)', 'as a fail readout');
    check(/6 hours old/.test((await pause.textContent()) ?? ''), `in plain words (${(await pause.textContent()) ?? ''})`);
    const resume = pause.locator('button.pause-resume');
    check((await resume.count()) === 1 && (await resume.textContent()) === 'Resume anyway', 'with the one key that clears it: Resume anyway');
    check((await resume.getAttribute('data-weight')) === 'spend', 'Resume weighs spend');
    check((await sheet.locator('[data-weight="grant"]').count()) === 0 && (await page.locator('.os-pins:not([hidden]) .os-pin.grant').count()) === 0, 'nothing on the screen weighs grant');
    await sheet.locator('.sheet-body').evaluate((b) => {
      b.scrollTop = 0;
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'treasury-stale.png') });
    await resume.click();
    check(await within(page, 5000, async () => (await pause.count()) === 0), 'Resume anyway clears the stale pause');
    const after = await api<TreasuryView>(page, '/api/treasury');
    check(await within(page, 3000, async () => page.evaluate(() => document.activeElement?.classList.contains('treasury-resumed') === true)), 'focus moves to the readout that took the key’s place');
    check((await sheet.locator('.treasury-pause-host').count()) === 1 && (await sheet.locator('.treasury-pause-host').getAttribute('aria-live')) === 'polite', 'and the notice is announced politely as it changes');
    check(after.paused?.reason !== 'stale' && after.resumedUntil !== null, `and the engine carries on until ${after.resumedUntil ? new Date(after.resumedUntil).toLocaleTimeString('en-GB') : 'never'}`);
    check(/Resumed until \d\d:\d\d/.test((await sheet.locator('.treasury-resumed').textContent()) ?? ''), `the head says until when (${await sheet.locator('.treasury-resumed').textContent()})`);

    // The stop switch: Settings is the way out.
    const { paths } = await import('../engine/home.js');
    writeFileSync(paths().stop, 'stop\n');
    try {
      await go(page, '#/');
      await go(page, '#/treasury');
      const stopped = sheet.locator('.treasury-pause[data-reason="stopped"]');
      check(await within(page, 6000, async () => (await stopped.count()) === 1), 'the stop switch shows as stopped');
      check((await stopped.locator('a.pause-settings').getAttribute('href')) === '#/settings', 'with Open Settings as its way out');
    } finally {
      rmSync(paths().stop, { force: true });
    }

    // The writes: what was meant (Resume anyway, once), and the contract the rebuild must keep.
    await page.waitForTimeout(300);
    recorder.stop();
    const made = recorder.calls;
    const meant: TreasuryCall[] = [{ method: 'POST', path: '/api/treasury/resume-stale', body: {} }];
    check(JSON.stringify(made) === JSON.stringify(meant), `every click made exactly its write, in order (${made.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`).join(', ') || 'none'})`);
    writeFileSync(join(shots, 'treasury-act-calls.json'), `${JSON.stringify(made, null, 2)}\n`);
    if (!existsSync(TREASURY_ACT_CALLS) || process.env.TREASURY_ACT_CALLS === 'record') {
      mkdirSync(dirname(TREASURY_ACT_CALLS), { recursive: true });
      writeFileSync(TREASURY_ACT_CALLS, `${JSON.stringify(made, null, 2)}\n`);
      check(made.length > 0, `the treasury's writes are recorded as the contract (${TREASURY_ACT_CALLS})`);
    } else {
      const want = JSON.parse(readFileSync(TREASURY_ACT_CALLS, 'utf8')) as TreasuryCall[];
      check(JSON.stringify(made) === JSON.stringify(want), `the treasury's writes are main's contract (${made.length} against ${want.length})`);
    }
  } finally {
    recorder.stop();
    if (renamed) openDb().prepare('UPDATE firms SET json = ? WHERE id = ?').run(renamed.json, renamed.id);
    openDb().prepare('DELETE FROM credits WHERE id = ?').run(plantedRow);
    patchSettings({ resumeStaleUntil: null });
    sampleReading(Date.now());
    if (before) await page.setViewportSize(before);
  }
}
