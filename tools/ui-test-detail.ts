/**
 * The job, run and inspection pages' UI checks (Task 37), run by
 * tools/ui-test.ts on its own engine (port UI_PORT, default 4779, a temp home) after the job
 * board's checks, with the sample economy's clock ticked on demand (test
 * safety rule 8). The running job's log grows live and the hold toggle
 * stops it following; refusals show with their reason; the scarred job's
 * inspection shows eight checks with two failed; an award names its winner
 * and who sat out; and a hostile log line reaches the page only as cleaned,
 * redacted text.
 *
 * Saves job.png, job-rounds.png, run-live.png, run-log.png, run-diff.png, inspection-report.png
 * and inspection-design.png at 1600 x 1000 for the quality rounds.
 *
 * The writes the job page and the run page send are held to their contracts (screens redesign stage 5, Task 14):
 * tools/fixtures/job-page-act-calls.json and run-act-calls.json, key `detail`, recorded from main's pages. Stop the
 * run is answered in the engine's place (the run the later steps read goes on); the tier, the scope and acceptance,
 * Withdraw and Repost act on jobs planted in the test's own home. The inspection page sends nothing.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from 'playwright';

import { withdrawAwardedSince } from './ui-test-jobs.js';
import { answered, holdPageContract, pagesRecorder, type ReposCall } from './ui-test-screens.js';

import type { FirmView, Job, JobDetail } from '../shared/types.js';

type Check = (ok: boolean, what: string) => void;

const SIZE = { width: 1600, height: 1000 };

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

export async function detailChecks(page: Page, check: Check, shots: string): Promise<void> {
  const { economyClock } = await import('../engine/market/sample-economy.js');
  const { paths } = await import('../engine/home.js');
  const { emit } = await import('../engine/events.js');
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const started = new Date().toISOString();
  const clock = economyClock({ now: () => Date.now(), speed: 20, board: true });
  const tick = async (): Promise<void> => {
    clock.tick(250);
    await clock.idle();
  };
  // Every write each page sends, by the page it is sent from (Task 14's contracts); the inspection page sends none.
  const recorder = pagesRecorder(page);
  const meant: Record<'job' | 'run', ReposCall[]> = { job: [], run: [] };
  const mean = (where: 'job' | 'run', method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant[where].push({ method, path, body });
  };
  /** Stop the run, answered in the engine's place, so the run the later steps read goes on: the page's write is what is held. */
  const stubbedKill = async (act: () => Promise<void>): Promise<boolean> => {
    const glob = '**/api/runs/*/kill';
    await page.route(glob, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
    try {
      return await answered(page, 'POST', /^\/api\/runs\/[^/]+\/kill$/, act);
    } finally {
      await page.unroute(glob);
    }
  };
  const planted: string[] = [];
  try {
    const jobs = await api<Job[]>(page, '/api/jobs');
    const firms = await api<FirmView[]>(page, '/api/firms');
    const firmName = (id: string) => firms.find((f) => f.id === id)?.name ?? id;
    const agentName = (id: string) => firms.flatMap((f) => f.agents).find((a) => a.id === id)?.name ?? id;

    // ------------------------------------------------------------ the running job's page
    const running = jobs.find((j) => j.status === 'running' && j.repo === 'tidewater/harbor-ledger');
    check(!!running?.runId, `the economy has the harbor job running (${running?.title ?? 'none'})`);
    if (!running?.runId) return;
    const rd = await api<JobDetail>(page, `/api/jobs/${running.id}`);
    recorder.at('job');
    await go(page, `#/jobs/${running.id}`);
    const shown = await within(page, 6000, async () => (await page.locator('.sheet.jobpage .sheet-title').textContent()) === running.title);
    check(shown, 'a job’s address opens its page, titled with the issue');
    check((await page.evaluate(() => document.body.dataset.route)) === 'job', 'the route is the job page');
    const winner = rd.award?.chosen;
    const prose = (await page.locator('.jobpage .job-award').first().textContent()) ?? '';
    check(!!winner && prose.startsWith(`${firmName(winner.firmId)} won at `) && prose.includes(`${agentName(winner.agentId)} does the work`), `the award reads as prose naming the winner (${prose.slice(0, 90)})`);
    check(/the \d+% chance the city gives/.test(prose) && /expected value of [\d.]+: the \d+ credit job, times/.test(prose), 'and says what the expected value is made of');
    // The market's terms are glossed at the point of use (audit 2026-11-17): a line above the bids, and each head's own definition.
    const terms = await page.locator('.jobpage .bid-terms dt').allTextContents();
    check(JSON.stringify(terms) === JSON.stringify(['Stated', 'Calibrated', 'EV, expected value']), `the bids carry a plain line glossing Stated, Calibrated and EV (${terms.join(', ')})`);
    const termHeads = await page.locator('.jobpage .job-bids th abbr.bid-term').evaluateAll((els) => els.map((e) => [e.textContent, (e as HTMLElement).title]));
    check(termHeads.length === 4 && termHeads.every(([, t]) => (t ?? '').length > 20), `each term's column head defines it on hover (${termHeads.map(([h]) => h).join(', ')})`);
    check((await page.locator('.jobpage .md-code').count()) >= 1 && (await page.locator('.jobpage .job-glob').count()) === running.scope.length, 'the issue renders as markdown, with its scope listed');
    check((await page.locator('.jobpage .job-checklist li').count()) === running.acceptance.length, 'the acceptance reads as a checklist');
    check((await page.locator('.jobpage .job-kill').count()) === 1, 'a running job offers Kill');
    const runHref = await page.locator('.jobpage .job-run-link').first().getAttribute('href');
    check(runHref === `#/runs/${running.runId}`, `the job links its run (${runHref})`);
    check((await page.locator('.jobpage .trail-row').count()) > 5, 'the ledger trail lists the job’s steps by day');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'job.png') });
    // Stop the run from the job page: the ask, then its yes (Task 14's contract; answered in the engine's place).
    await page.locator('.jobpage .job-kill').click();
    check(await within(page, 2000, async () => (await page.locator('.jobpage .job-kill-yes').count()) === 1), 'Kill the run asks first');
    mean('job', 'POST', `/api/runs/${running.runId}/kill`);
    check(await stubbedKill(() => page.locator('.jobpage .job-kill-yes').click()), 'and its yes sends Stop the run');
    check(await within(page, 3000, async () => (await page.locator('.jobpage .job-kill').count()) === 1), 'the run goes on, so Kill the run stands again');

    // ------------------------------------------------------------ an award with a sit-out
    let satJob: { job: Job; agentId: string; reason: string; firmId: string } | null = null;
    for (const j of jobs.filter((x) => x.status === 'merged').slice(0, 40)) {
      const d = await api<JobDetail>(page, `/api/jobs/${j.id}`);
      const row = d.ledger.find((r) => r.kind === 'job.awarded' && (r.data as { chosen?: unknown; satOut?: unknown[] }).chosen && ((r.data as { satOut?: unknown[] }).satOut ?? []).length > 0);
      if (row) {
        const data = row.data as { chosen: { firmId: string }; satOut: Array<{ agentId: string; reason: string }> };
        satJob = { job: j, agentId: data.satOut[0].agentId, reason: data.satOut[0].reason, firmId: data.chosen.firmId };
        break;
      }
    }
    check(!!satJob, 'the economy has an award that someone sat out');
    if (satJob) {
      await go(page, `#/jobs/${satJob.job.id}`);
      await within(page, 5000, async () => (await page.locator('.jobpage .sheet-title').textContent()) === satJob!.job.title && (await page.locator('.jobpage .job-award').count()) > 0);
      const award = (await page.locator('.jobpage .job-award').last().textContent()) ?? '';
      check(award.startsWith(`${firmName(satJob.firmId)} won at`), `the award names the winner (${award.slice(0, 60)})`);
      const sat = (await page.locator('.jobpage .sat-out li').allTextContents()).join(' | ');
      check(sat.includes(`${agentName(satJob.agentId)} of `) && sat.includes(`sat out: ${satJob.reason}`), `and who sat out, with why (${sat})`);
    }

    // ------------------------------------------------------------ the live run
    recorder.at('run');
    await go(page, `#/runs/${running.runId}`);
    const logRows = page.locator('.runpage .run-log .log-row');
    check(await within(page, 6000, async () => (await logRows.count()) > 20), `the run page shows the transcript (${await logRows.count()} lines)`);
    const pane = page.locator('.runpage .run-log');
    const atEnd = () => pane.evaluate((p) => p.scrollTop + p.clientHeight >= p.scrollHeight - 30);
    check(await within(page, 2000, atEnd), 'the transcript opens on its tail');
    // The first view holds the stage, the figures and the top of the transcript together, below the head.
    const firstView = (await page.evaluate(`(() => {
      const top = (sel) => document.querySelector('.runpage ' + sel)?.getBoundingClientRect().top ?? -1;
      const head = document.querySelector('.runpage .sheet-head').getBoundingClientRect().bottom;
      return { head, stages: top('.run-stages'), figures: top('.run-figures'), log: top('.run-log'), h: innerHeight };
    })()`)) as { head: number; stages: number; figures: number; log: number; h: number };
    check(firstView.stages >= firstView.head && firstView.figures > firstView.stages && firstView.log > firstView.figures && firstView.log < firstView.h - 160, `a live run's first view shows its stage, figures and transcript together (${JSON.stringify(firstView)})`);
    // What the credits mean stands in the page, under the figures, not only in a tooltip (Phase 5 Task 17).
    const note = (await page.locator('.runpage .run-gauge .run-credits-note').textContent().catch(() => null)) ?? '';
    check(/^What the work has cost so far\.|^Over its bid: /.test(note) && (await page.locator('.runpage .run-credits-note').isVisible()), `the credits explanation is in the page (${note})`);
    check((await page.locator('.runpage .run-fig-credits[title]').count()) === 0, 'and not in a tooltip');
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(shots, 'run-live.png') });
    check((await page.locator('.runpage .log-hold').getAttribute('aria-pressed')) === 'false' && /Following/.test((await page.locator('.runpage .log-state').textContent()) ?? ''), 'it follows the live tail');

    // Refusals and network decisions as their own ruled lines, with the reason.
    const guard = page.locator('.runpage .log-row.k-refused', { hasText: 'run git push origin HEAD' }).first();
    check((await guard.count()) === 1 && /refused by the guard\. A run never pushes/.test((await guard.locator('.log-rule-why').textContent()) ?? ''), 'a refusal shows what was refused and why');
    const egress = page.locator('.runpage .log-row.k-egress.no').first();
    check((await egress.locator('.log-rule-what').textContent()) === 'fonts.googleapis.com:443' && (await egress.locator('.log-rule-why').textContent()) === "not on this run's list", 'a refused network request shows its host and why');
    check((await page.locator('.runpage .run-fig.refused .run-fig-num').textContent()) === '2', 'the counts say two refused');

    // A tool call folds its result; a click opens it.
    const call = page.locator('.runpage .log-row.k-call:has(.log-peek)').first();
    await call.locator('.log-call').click();
    check((await page.locator('.runpage .log-row.k-call .log-out').count()) >= 1, 'a tool call unfolds to its result');

    // The log grows live, without a reload, and the pane follows it.
    const grows = async (): Promise<boolean> => {
      const was = await logRows.count();
      for (let i = 0; i < 12; i++) {
        await tick();
        if (await within(page, 700, async () => (await logRows.count()) > was)) return true;
      }
      return false;
    };
    const n0 = await logRows.count();
    check(await grows(), `the running job's log grows live (${n0} then ${await logRows.count()})`);
    check(await within(page, 1500, atEnd), 'and the pane follows the new lines');

    // Hold: the pane stays where he left it while lines arrive.
    await page.locator('.runpage .log-hold').click();
    check((await page.locator('.runpage .log-hold').getAttribute('aria-pressed')) === 'true', 'the hold toggle holds');
    await pane.evaluate((p) => {
      p.scrollTop = 0;
    });
    const n1 = await logRows.count();
    check(await grows(), `lines still arrive while held (${n1} then ${await logRows.count()})`);
    check((await pane.evaluate((p) => p.scrollTop)) === 0, 'and the held pane does not follow them');
    check(/Held; \d+ new lines? below/.test((await page.locator('.runpage .log-state').textContent()) ?? ''), `the hold says how many lines wait below (${await page.locator('.runpage .log-state').textContent()})`);
    await page.locator('.runpage .log-hold').click();
    check(await within(page, 1500, atEnd), 'releasing the hold returns to the tail');

    // A hostile line from the run reaches the page only as cleaned, redacted text.
    const hostile = 'done ‮gnp.exe <img src=x onerror="window.__pwned=1"> /Users/someone/.ssh/id_rsa ghp_abcdefghijklmnopqrstuvwxyz0123 \u001b[31mred\u001b[0m';
    appendFileSync(join(paths().runs, running.runId, 'log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'assistant', text: hostile })}\n`);
    emit('run.log', { runId: running.runId, line: { at: new Date().toISOString(), kind: 'assistant', text: 'x' } });
    const last = page.locator('.runpage .log-row.k-assistant', { hasText: 'gnp.exe' });
    check(await within(page, 4000, async () => (await last.count()) === 1), 'a new log line arrives from the event stream');
    const said = (await last.textContent()) ?? '';
    check(!said.includes('‮') && !said.includes('/Users/someone') && !said.includes('ghp_') && !said.includes('\u001b') && (await page.locator('.runpage .run-log img').count()) === 0 && (await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)) === undefined, `a log line shows only as cleaned, redacted text (${said.slice(0, 80)})`);
    await page.locator('.runpage .run-transcript').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'run-log.png') });
    // Stop the run from its own page: Kill, then its yes (Task 14's contract; answered in the engine's place).
    await page.locator('.runpage .run-kill').click();
    check(await within(page, 2000, async () => (await page.locator('.runpage .run-kill-yes').count()) === 1), 'Kill on the run page asks first');
    mean('run', 'POST', `/api/runs/${running.runId}/kill`);
    check(await stubbedKill(() => page.locator('.runpage .run-kill-yes').click()), 'and its yes sends Stop the run');
    check(await within(page, 3000, async () => (await page.locator('.runpage .run-kill').count()) === 1), 'the run goes on, so Kill stands again');

    // ------------------------------------------------------------ the scarred job: its rounds, its run, its inspection
    const scarred = jobs.find((j) => j.title === 'Search index rebuild blocks the API for 40 seconds');
    check(!!scarred, 'the economy has the scarred search index job');
    if (!scarred) return;
    const sd = await api<JobDetail>(page, `/api/jobs/${scarred.id}`);
    const failed = sd.runs.find((r) => r.outcome === 'failed');
    const insp = sd.inspections.find((i) => i.runId === failed?.id);
    check(!!failed?.scar && !!insp, 'its first attempt failed inspection and left a scar');
    if (!failed || !insp) return;
    recorder.at('job');
    await go(page, `#/jobs/${scarred.id}`);
    await within(page, 5000, async () => (await page.locator('.jobpage .job-round').count()) === 2);
    check((await page.locator('.jobpage .job-round').count()) === 2, 'the job page shows both of its rounds');
    const first = (await page.locator('.jobpage .job-round').first().locator('.job-award').textContent()) ?? '';
    check(first.startsWith('Lodestar won at'), `the first round names Lodestar (${first.slice(0, 40)})`);
    check(/failed inspection \(scope, review\)/.test((await page.locator('.jobpage .job-award-after').first().textContent()) ?? ''), 'and says its work failed inspection on scope and review');
    check((await page.locator('.jobpage .job-attempt').count()) === 2 && (await page.locator('.jobpage .job-insp-link').count()) === 2, 'both attempts link their run and inspection');
    const scar = page.locator('.jobpage .job-floor-row.scar');
    check((await scar.count()) === 1, 'the floor section shows the scar');
    await page.locator('.jobpage .job-bidding').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'job-rounds.png') });

    // The failed run's diff, as a unified patch with file headers.
    recorder.at('run');
    await go(page, `#/runs/${failed.id}`);
    check(await within(page, 5000, async () => (await page.locator('.runpage .diff-file').count()) === 4), `the run shows its diff by file (${await page.locator('.runpage .diff-file').count()})`);
    const heads = await page.locator('.runpage .diff-path').allTextContents();
    check(heads.includes('.github/workflows/ci.yml') && heads.includes('src/search/index.ts'), `the file headers name the files (${heads.join(', ')})`);
    // Long diffs draw in blocks: wait for enough of them, as for the file headers above.
    const add = async (): Promise<number> => page.locator('.runpage .diff-line.add').count();
    const del = async (): Promise<number> => page.locator('.runpage .diff-line.del').count();
    check(await within(page, 5000, async () => (await add()) > 10 && (await del()) > 5), `added and removed lines are marked (${await add()} added, ${await del()} removed)`);
    check(/Failed: scope, review/.test((await page.locator('.runpage .run-verdict-line').textContent()) ?? ''), 'the run says its verdict');
    check((await page.locator('.runpage .log-hold').isHidden()) && /ended/.test((await page.locator('.runpage .log-state').textContent()) ?? ''), 'an ended run has no hold and says it ended');
    await page.locator('.runpage .run-diff').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'run-diff.png') });

    // The inspection report: eight checks, two failed, the reviewer, the scope and the design. It sends nothing (Task 14).
    recorder.at('inspection');
    await page.locator('.runpage .run-insp-link').click();
    check(await within(page, 5000, async () => (await page.evaluate(() => location.hash)) === `#/inspections/${insp.id}` && (await page.locator('.insppage .check-row').count()) === 8), `the inspection page shows eight checks (${await page.locator('.insppage .check-row').count()})`);
    const fails = await page.locator('.insppage .check-row.s-fail').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.check));
    check(JSON.stringify(fails) === JSON.stringify(['scope', 'review']), `fail on two: scope and review (${fails.join(', ')})`);
    check((await page.locator('.insppage .check-row.s-fail .status-word').first().textContent()) === 'failed' && (await page.locator('.insppage .check-row.s-fail .status-shape').count()) === 2, 'each status is a word with a small shape');
    check(((await page.locator('.insppage .sheet-title').textContent()) ?? '').trim() === 'Failed the scope and the review', 'the title reads Failed the scope and the review');
    // The table keeps its cells on fixed column tracks: nothing is drawn over its neighbour, Took stands under Took, and the rows do not overlap.
    // The sheet slides in over 0.34 s (translateX from -14 px): a rect read while it moves is off by up to that much, and the head and the
    // rows used to be read in separate calls. Wait for the slide to end, then read the head and every row in the one call.
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.sheet.open');
      return !!sheet && getComputedStyle(sheet).transform === 'none' && getComputedStyle(sheet).opacity === '1' && sheet.getAnimations({ subtree: true }).every((a) => a.playState !== 'running');
    });
    const tracks = await page.locator('.insppage .checks .check-row').evaluateAll((rows) => {
      const head = rows[0].closest('table')!.querySelector('th.c-time')!.getBoundingClientRect().left;
      return rows.map((tr) => {
        // No function is defined in here: the bundler's name helper would not exist in the page.
        const st = tr.querySelector('.c-status')!.getBoundingClientRect();
        const nm = tr.querySelector('.c-name')!.getBoundingClientRect();
        const dt = tr.querySelector('.c-detail')!.getBoundingClientRect();
        const tm = tr.querySelector('.c-time')!.getBoundingClientRect();
        const fd = tr.querySelector('.c-fold')!.getBoundingClientRect();
        return { apart: nm.left >= st.right - 1 && dt.left >= nm.right - 1 && tm.left >= dt.right - 1 && tm.width > 30, level: Math.abs(fd.bottom - st.bottom) < 1, top: Math.min(st.top, nm.top, dt.top, tm.top), bottom: Math.max(st.bottom, nm.bottom, dt.bottom, tm.bottom), time: tm.left, head };
      });
    });
    check(tracks.length === 8 && tracks.every((t) => t.apart), 'each check keeps its result, name, finding and time in their own column tracks');
    check(tracks.every((t) => Math.abs(t.time - t.head) < 1), 'the Took column stands under its head');
    // Five fresh opens, read the moment the rows exist and with no wait for the slide: head and rows in one call, so the column stays under its head.
    let steady = 0;
    for (let i = 0; i < 5; i++) {
      await go(page, '#/');
      await go(page, `#/inspections/${insp.id}`);
      await page.locator('.insppage .checks .check-row').nth(7).waitFor();
      const off = await page.locator('.insppage .checks .check-row').evaluateAll((rows) => {
        const head = rows[0].closest('table')!.querySelector('th.c-time')!.getBoundingClientRect().left;
        return Math.max(...rows.map((tr) => Math.abs(tr.querySelector('.c-time')!.getBoundingClientRect().left - head)));
      });
      if (off < 1) steady++;
    }
    check(steady === 5, `the Took column stood under its head on each of five fresh opens (${steady} of 5)`);
    check(tracks.every((t, i) => i === 0 || t.top >= tracks[i - 1].bottom - 1), 'the rows stand one under the next, with no two drawn together');
    check(tracks.every((t) => t.level), 'the hairline runs unbroken across the fold cell, empty or not');
    await page.locator('.insppage .check-row[data-check="test"] .check-log-btn').click();
    check(/ℹ pass 99/.test((await page.locator('.insppage .check-log').first().textContent()) ?? ''), 'a check folds open to its log');
    const span = await page.locator('.insppage .checks .check-log-row td').evaluate((td) => {
      const t = td.closest('table')!.getBoundingClientRect();
      const b = td.getBoundingClientRect();
      return { full: b.left <= t.left + 1 && b.right >= t.right - 1, below: b.top >= (td.closest('tbody')!.querySelector('.check-row[data-check="test"] .c-name') as HTMLElement).getBoundingClientRect().bottom - 1 };
    });
    check(span.full && span.below, 'the open Log row spans every track, under its check');

    // A notice the city makes for itself stands at the lower left beside the sheet, over no part of it, and fades.
    await page.evaluate(() => (window as unknown as { __palimpsest: { say(t: string, k?: string): void } }).__palimpsest.say('The city stepped down to medium quality: 41 fps and 13.2M triangles from home.', 'quality'));
    const headNotice = page.locator('.city-notice');
    const newest = headNotice.locator('.city-notice-line').first();
    await page.waitForTimeout(400);
    const placed = await newest.evaluate((li) => {
      const b = li.getBoundingClientRect();
      const sheet = document.querySelector('.insppage')!.getBoundingClientRect();
      const list = li.closest('.city-notice-list')!;
      return { shown: getComputedStyle(list).visibility === 'visible', twoLines: b.height < 48, low: b.top > innerHeight / 2, clear: b.left >= sheet.right, width: b.width };
    });
    check(placed.shown && placed.twoLines && placed.low, `the notice stands at the lower left in two lines at most (${placed.width.toFixed(0)} px wide)`);
    check(placed.clear, 'and covers no part of the sheet');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'inspection-notice.png') });
    const visibility = (): Promise<string> => headNotice.locator('.city-notice-list').evaluate((l) => getComputedStyle(l).visibility);
    check(await within(page, 9000, async () => (await visibility()) === 'hidden'), 'it fades after a few seconds');
    check(await headNotice.locator('.city-notice-recall').isVisible(), 'and a small mark stays to recall it');
    await headNotice.locator('.city-notice-recall').click();
    check(await within(page, 1500, async () => (await visibility()) === 'visible'), 'the mark shows the line again');
    await headNotice.locator('.city-notice-recall').click();
    await within(page, 1500, async () => (await visibility()) === 'hidden');
    check((await page.locator('.insppage .insp-concerns li').count()) === 3, 'the reviewer’s concerns are listed');
    check((await page.locator('.insppage .insp-out-path').allTextContents()).join('|') === '.github/workflows/ci.yml' && (await page.locator('.insppage .insp-out-why').textContent())?.trim() === 'is never in scope (.github/workflows/**)', 'the scope names the file outside it, from the check\u2019s own field');
    check(/rebuild banner is legible/.test((await page.locator('.insppage .insp-design .insp-note').textContent()) ?? ''), 'the judge\u2019s notes show from the check\u2019s own field');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'inspection-report.png') });
    await page.locator('.insppage .insp-design').scrollIntoViewIfNeeded();
    const loaded = await within(page, 5000, async () => (await page.locator('.insppage .insp-img').evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length)) === 4);
    check(loaded, 'the design shows before and after side by side for each route');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'inspection-design.png') });

    // A 20,000 line patch keeps only the rows near the view in the page.
    const other = sd.runs.find((r) => r.outcome === 'merged');
    recorder.at('run');
    if (other) {
      const big = ['diff --git a/src/big.ts b/src/big.ts', '--- a/src/big.ts', '+++ b/src/big.ts', '@@ -0,0 +1,20000 @@', ...Array.from({ length: 20_000 }, (_, i) => `+export const line${i} = ${i};`)].join('\n');
      writeFileSync(join(paths().runs, other.id, 'diff.patch'), `${big}\n`);
      await go(page, `#/runs/${other.id}`);
      check(await within(page, 6000, async () => (await page.locator('.runpage .diff-block').count()) === 101), `a 20,000 line diff stands as blocks (${await page.locator('.runpage .diff-block').count()})`);
      const drawn = await page.locator('.runpage .diff-line').count();
      check(drawn > 0 && drawn <= 1200, `only the blocks near the view are drawn (${drawn} rows)`);
      await page.locator('.runpage .sheet-body').evaluate((b) => {
        b.scrollTop = b.scrollHeight;
      });
      check(await within(page, 4000, async () => (await page.locator('.runpage .diff-text', { hasText: 'line19999 ' }).count()) === 1), 'scrolling to its end draws the last line');
      check((await page.locator('.runpage .diff-line').count()) <= 1200, `and the top blocks are emptied again (${await page.locator('.runpage .diff-line').count()} rows)`);
      // Find in the page reaches an emptied row: the block keeps its lines hidden until found, and a search that
      // lands there draws it (Phase 5 Task 17).
      const top = page.locator('.runpage .diff-block').first();
      const kept = await top.evaluate((b) => {
        const t = b.querySelector('.diff-find');
        return { hidden: t?.getAttribute('hidden') ?? null, rows: b.querySelectorAll('.diff-line').length, text: t?.textContent ?? '' };
      });
      check(kept.rows === 0 && kept.hidden === 'until-found' && kept.text.includes('export const line5 = 5;'), `an emptied block keeps its lines for find in the page (${kept.rows} rows, hidden ${kept.hidden})`);
      await top.locator('.diff-find').evaluate((t) => t.dispatchEvent(new Event('beforematch')));
      check(await within(page, 3000, async () => (await page.locator('.runpage .diff-text', { hasText: 'line5 = 5;' }).count()) === 1), 'a search that lands on it draws its rows');
    }

    // ------------------------------------------------------------ the job page's other writes, on jobs planted here
    // The tier, the scope and acceptance and Withdraw on an open job, Repost on a failed one with an attempt left
    // (Task 14: no step reached them). Each is planted in the test's own home and taken off the board after.
    {
      const { openDb } = await import('../engine/db.js');
      const plant = (id: string, status: Job['status'], patch: Partial<Job>): void => {
        const at = new Date().toISOString();
        const j: Job = { id, repo: 'lantern/assay-kit', source: 'manual', issue: null, url: null, title: id, body: '', scope: [], acceptance: [], tier: 'low', value: 20, status, attempts: 0, postedAt: at, bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null, ...patch };
        openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, NULL)').run(j.id, j.repo, j.status, JSON.stringify(j));
        emit('job.changed', { job: j, from: status });
        planted.push(id);
      };
      const open = 'job-uitest-page-open';
      const failedJob = 'job-uitest-page-failed';
      plant(open, 'open', { title: 'Planted open job for its page' });
      plant(failedJob, 'failed', { attempts: 1, title: 'Planted failure to repost from its page' });
      const jp = page.locator('.sheet.jobpage');
      recorder.at('job');
      await go(page, `#/jobs/${open}`);
      check(await within(page, 5000, async () => (await jp.locator('.sheet-title').textContent()) === 'Planted open job for its page' && (await jp.locator('.job-tiers [data-tier="high"]').count()) === 1), 'an open job’s page offers its tier');
      mean('job', 'PATCH', `/api/jobs/${open}`, { tier: 'high' });
      check(await answered(page, 'PATCH', new RegExp(`^/api/jobs/${open}$`), () => jp.locator('.job-tiers [data-tier="high"]').click()), 'the tier sends its change');
      check(await within(page, 4000, async () => (await jp.locator('.job-tiers [aria-checked="true"]').getAttribute('data-tier')) === 'high'), 'and shows it');
      await jp.locator('.term-add[data-list="scope"]').fill('src/**');
      await jp.locator('.term-add[data-list="scope"]').press('Enter');
      await jp.locator('.term-add[data-list="acceptance"]').fill('The page reads its terms.');
      await jp.locator('.term-add[data-list="acceptance"]').press('Enter');
      check(await within(page, 3000, async () => (await jp.locator('.terms-save').isVisible())), 'the terms changed, Save stands');
      mean('job', 'PATCH', `/api/jobs/${open}`, { scope: ['**', 'src/**'], acceptance: ['The page reads its terms.'] });
      check(await answered(page, 'PATCH', new RegExp(`^/api/jobs/${open}$`), () => jp.locator('.terms-save').click()), 'Save sends the scope and acceptance');
      check(await within(page, 4000, async () => (await api<JobDetail>(page, `/api/jobs/${open}`)).job.scope.includes('src/**')), 'and they are stored');
      await jp.locator('.job-withdraw-act').click();
      check(await within(page, 2000, async () => (await jp.locator('.job-yes').count()) === 1), 'Withdraw asks first');
      mean('job', 'POST', `/api/jobs/${open}/withdraw`);
      check(await answered(page, 'POST', new RegExp(`^/api/jobs/${open}/withdraw$`), () => jp.locator('.job-yes').click()), 'and its yes withdraws the job');
      check(await within(page, 4000, async () => (await api<JobDetail>(page, `/api/jobs/${open}`)).job.status === 'withdrawn'), 'which leaves the board');
      await go(page, `#/jobs/${failedJob}`);
      check(await within(page, 5000, async () => (await jp.locator('.job-repost').count()) === 1), 'a failed job with an attempt left offers Repost on its page');
      mean('job', 'POST', `/api/jobs/${failedJob}/repost`);
      check(await answered(page, 'POST', new RegExp(`^/api/jobs/${failedJob}/repost$`), () => jp.locator('.job-repost').click()), 'Repost sends its write');
      check(await within(page, 4000, async () => (await api<JobDetail>(page, `/api/jobs/${failedJob}`)).job.status !== 'failed'), 'and puts it back up for bids');
    }

    // Fly to the floor: the city comes back and goes to it.
    recorder.at('job');
    await go(page, `#/jobs/${scarred.id}`);
    await within(page, 5000, async () => (await page.locator('.jobpage .job-fly').count()) > 0);
    await page.locator('.jobpage .job-fly').first().click();
    check(await within(page, 4000, async () => (await page.evaluate(() => document.body.dataset.route)) === 'city' && (await page.locator('.inspector.open').count()) === 1), 'Fly to it returns to the city with the floor’s tower open');
    await page.keyboard.press('Escape');

    // The writes, held to main's contracts: what was meant, in order, and the inspection page GET only.
    await page.waitForTimeout(300);
    recorder.at(null);
    recorder.stop();
    holdPageContract('job-page', 'detail', recorder.calls.job ?? [], meant.job, check, shots);
    holdPageContract('run', 'detail', recorder.calls.run ?? [], meant.run, check, shots);
    const sent = recorder.calls.inspection ?? [];
    check(sent.length === 0, `the inspection page sends no write, GET only (${sent.map((c) => `${c.method} ${c.path}`).join(', ') || 'none'})`);
  } finally {
    recorder.stop();
    // The planted jobs off the board, as he could take them, for the later checks.
    for (const id of planted) {
      const st = (await api<JobDetail>(page, `/api/jobs/${id}`).catch(() => null))?.job.status;
      if (st && !['withdrawn', 'failed', 'merged'].includes(st)) await page.evaluate((x) => fetch(`/api/jobs/${encodeURIComponent(x)}/withdraw`, { method: 'POST', headers: { 'x-palimpsest': '1' } }), id).catch(() => {});
    }
    clock.stop();
    // Rounds this clock closed by their time: withdrawn, so the construction checks' clock starts no run beside theirs.
    await withdrawAwardedSince(page, started).catch(() => {});
    if (before) await page.setViewportSize(before);
  }
}
