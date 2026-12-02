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
 * Saves job.png, job-rounds.png, job-held.png, job-states.png, run-live.png, run-log.png, run-diff.png, run-diff-file.png,
 * run-parked.png, run-states.png, inspection-report.png, inspection-design.png and inspection-states.png at 1600 x 1000
 * for the quality rounds.
 *
 * The run page and the inspection read in terminal mode (screens redesign stage 5, Task 18): the log, a file of the
 * change, a check's log and a route's shots each open in the terminal over the city, which holds still (its frame
 * count stands) while it is open; Escape and Close hand focus back to the key that opened it.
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
    // The bids are Jobs' ranked ladder (Task 16): each column's short head defines it on hover.
    const termHeads = await page.locator('.jobpage .bid-ladder-head').first().locator('span[title]').evaluateAll((els) => els.map((e) => [e.textContent, (e as HTMLElement).title]));
    check(termHeads.length === 5 && termHeads.every(([, t]) => (t ?? '').length > 20), `each column of the ladder defines itself on hover (${termHeads.map(([h]) => h).join(', ')})`);
    check(!!winner && (await page.locator(`.jobpage .bid-ladder .bid.lead[data-bid="${winner.id}"]`).count()) >= 1, 'the winning bid is lit on its ladder');
    check((await page.locator('.jobpage .md-code').count()) >= 1 && (await page.locator('.jobpage .job-glob').count()) === running.scope.length, 'the issue renders as markdown, with its scope listed');
    check((await page.locator('.jobpage .job-checklist li').count()) === running.acceptance.length, 'the acceptance reads as a checklist');
    check((await page.locator('.jobpage .job-kill').count()) === 1, 'a running job offers Kill');
    const runHref = await page.locator('.jobpage .job-run-link').first().getAttribute('href');
    check(runHref === `#/runs/${running.runId}`, `the job links its run (${runHref})`);
    check((await page.locator('.jobpage .trail-row').count()) > 5, 'the ledger trail lists the job’s steps by day');
    // The page shell (Task 16): the screens' panel, the life rail at the head, the keys at their weights, nothing on the old faces.
    const shell = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('.sheet.jobpage')!;
      const faces = [...root.querySelectorAll<HTMLElement>('.sheet-head *, .sheet-body *')].filter((e) => /Plex|Newsreader/.test(getComputedStyle(e).fontFamily)).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`);
      const segs = [...root.querySelectorAll<HTMLElement>('.jp-life-seg')];
      return {
        panel: root.classList.contains('os-panel') && root.classList.contains('os-page'),
        trail: (root.querySelector('.os-trail')?.textContent ?? '').replace(/\s+/g, ''),
        stages: segs.map((x) => x.dataset.stage).join(','),
        now: segs.find((x) => x.dataset.state === 'now')?.dataset.stage ?? null,
        timed: segs.filter((x) => x.dataset.state === 'done' || x.dataset.state === 'now').every((x) => /\d/.test(x.querySelector('.jp-life-when')?.textContent ?? '')),
        rail: root.querySelector('.jp-life-rail')?.getAttribute('aria-label') ?? '',
        kill: root.querySelector<HTMLElement>('.job-kill')?.dataset.weight ?? null,
        faces,
      };
    });
    check(shell.panel && /^Jobs\/harbor-ledger/.test(shell.trail) && shell.faces.length === 0, `the job's page is on the page shell, its trail back to Jobs, no old face left (${JSON.stringify({ ...shell, faces: shell.faces.slice(0, 4) })})`);
    check(shell.stages === 'posted,bidding,awarded,running,inspecting,shipping,done' && shell.now === 'running' && shell.timed && /^The job's life: posted /.test(shell.rail), `its life runs as one rail, posted to done, lit at running with each stage's time (${shell.now}; ${shell.rail})`);
    check(shell.kill === 'look', `Stop the run asks first, so its opener weighs nothing (${shell.kill})`);
    // The subject: the job has no floor yet, so its repo's district is pinned, and locked while no row is aimed at.
    await page.mouse.move(SIZE.width - 40, SIZE.height / 2);
    await page.locator('.jobpage .sheet-title').focus();
    await page.evaluate(() => (window as unknown as { __palimpsest: { home(): void } }).__palimpsest.home());
    const subjectAt = '.os-pins:not([hidden]) .os-pin[data-at="repo:tidewater/harbor-ledger"]';
    check(await within(page, 6000, async () => (await page.locator(subjectAt).count()) === 1), 'a job with no floor pins its repo as the page’s subject');
    check(((await page.locator(`${subjectAt} .os-pin-name, ${subjectAt}`).first().textContent()) ?? '').includes('harbor-ledger'), `its pin is named by the repo, as Jobs names it (${await page.locator(subjectAt).first().textContent().catch(() => '')})`);
    check(await within(page, 6000, async () => (await page.locator(`${subjectAt}.locked`).count()) === 1 || ((await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()) ?? '') === 'harbor-ledger'), `and locks it while no row is aimed at (${await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent().catch(() => '')})`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'job.png') });
    // Stop the run from the job page: the ask, then its yes (Task 14's contract; answered in the engine's place).
    await page.locator('.jobpage .job-kill').click();
    check(await within(page, 2000, async () => (await page.locator('.jobpage .job-kill-yes').count()) === 1), 'Kill the run asks first');
    check((await page.locator('.jobpage .job-kill-yes').getAttribute('data-weight')) === 'decide' && (await page.locator('.jobpage .job-no').getAttribute('data-weight')) === 'look', 'its yes is decide, and Let it work is look');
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

    // ------------------------------------------------------------ the live run, read in terminal mode (Task 18)
    recorder.at('run');
    await go(page, `#/runs/${running.runId}`);
    const rp = page.locator('.sheet.runpage');
    check(await within(page, 6000, async () => ((await rp.locator('.sheet-title').textContent()) ?? '') === running.title), 'a run’s address opens its page, titled with its job');
    // The page shell: the panel, the trail back through its job, the head's figures, the stage rail, no old face.
    const runShell = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('.sheet.runpage')!;
      const faces = [...root.querySelectorAll<HTMLElement>('.sheet-head *, .sheet-body *')].filter((e) => /Plex|Newsreader/.test(getComputedStyle(e).fontFamily)).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`);
      return {
        panel: root.classList.contains('os-panel') && root.classList.contains('os-page'),
        trail: (root.querySelector('.os-trail')?.textContent ?? '').replace(/\s+/g, ''),
        first: root.querySelector('.fp-head-reads .os-readout')?.textContent?.trim() ?? '',
        reads: (root.querySelector('.fp-head-reads')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        now: root.querySelector<HTMLElement>('.rn-life .jp-life-seg[data-state="now"]')?.dataset.stage ?? null,
        read: root.querySelector<HTMLElement>('.run-read-log')?.dataset.weight ?? null,
        kill: root.querySelector<HTMLElement>('.run-kill')?.dataset.weight ?? null,
        killInHead: !!root.querySelector('.sheet-head .run-kill'),
        faces,
      };
    });
    check(runShell.panel && /^Jobs\/harbor-ledger#\d+\/Run$/.test(runShell.trail) && runShell.faces.length === 0, `the run's page is on the page shell, its trail back through its job, no old face left (${JSON.stringify({ ...runShell, faces: runShell.faces.slice(0, 4) })})`);
    check(runShell.first === 'working' && /\d+ ?min ?so far/.test(runShell.reads) && /cr of [\d.]+/.test(runShell.reads), `its head reads the stage, the time and the credits against the bid (${runShell.reads})`);
    check(runShell.now === 'working', `its stage rail stands at working (${runShell.now})`);
    check(runShell.read === 'look' && runShell.kill === 'look' && runShell.killInHead, `Read the log is a look, and Stop the run asks first from the head (${runShell.read}, ${runShell.kill})`);
    // What the credits mean stands in the page, under the counts, not only in a tooltip (Phase 5 Task 17).
    const note = (await rp.locator('.run-credits-note').textContent().catch(() => null)) ?? '';
    check(/^What the work has cost so far\.|^Over its bid: /.test(note) && (await rp.locator('.run-credits-note').isVisible()), `the credits explanation is in the page (${note})`);
    check((await rp.locator('.rn-work [title*="cost"]').count()) === 0, 'and not in a tooltip');
    check(((await rp.locator('.rn-work .os-readouts').first().textContent()) ?? '').replace(/\s+/g, '').includes('2refused'), 'the counts say two refused');
    // The subject: the job's floor while it stands, else its repo's district, pinned and locked while no row is aimed at.
    await page.mouse.move(SIZE.width - 40, SIZE.height / 2);
    await page.evaluate(() => (window as unknown as { __palimpsest: { home(): void } }).__palimpsest.home());
    check(await within(page, 6000, async () => (await page.locator('.os-pins:not([hidden]) .os-pin[data-at="repo:tidewater/harbor-ledger"]').count()) === 1), 'the run pins its job’s repo as the page’s subject');
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(shots, 'run-live.png') });

    // Read the log: terminal mode over the city, the transcript live in it.
    const term = page.locator('.os-terminal.rn-term');
    const logRows = term.locator('.run-log .log-row');
    const framesDrawn = (): Promise<number> => page.evaluate(() => (window as unknown as { __palimpsest: { framesDrawn(): number } }).__palimpsest.framesDrawn());
    const framesBefore = await framesDrawn();
    await page.waitForTimeout(300);
    check((await framesDrawn()) > framesBefore, `the city draws while the page is open (${framesBefore} then ${await framesDrawn()})`);
    await rp.locator('.run-read-log').focus();
    await page.keyboard.press('Enter');
    check(await within(page, 3000, async () => (await term.isVisible()) && (await page.evaluate(() => document.documentElement.getAttribute('data-os-mode'))) === 'terminal'), 'Read the log opens the terminal over the city');
    check(await within(page, 6000, async () => (await logRows.count()) > 20), `the terminal shows the transcript (${await logRows.count()} lines)`);
    const pane = term.locator('.run-log');
    const atEnd = () => pane.evaluate((p) => p.scrollTop + p.clientHeight >= p.scrollHeight - 30);
    check(await within(page, 2000, atEnd), 'the transcript opens on its tail');
    check(/^harbor-ledger #\d+, the log$/.test(((await term.locator('.os-sr').textContent()) ?? '').trim()), `the terminal is titled by the run's job (${await term.locator('.os-sr').textContent()})`);
    // The city holds still behind it: once the blur is in, it draws no frame while the terminal is open.
    await page.waitForTimeout(700);
    const held0 = await framesDrawn();
    await page.waitForTimeout(600);
    const held1 = await framesDrawn();
    check(held1 === held0 && (await page.evaluate(() => (window as unknown as { __palimpsest: { cityHeld(): boolean } }).__palimpsest.cityHeld())), `the city's frame count stands still while the terminal is open (${held0} then ${held1})`);
    check(/Following/.test((await term.locator('.log-state').textContent()) ?? '') && (await term.locator('.log-hold').getAttribute('aria-pressed')) === 'false', 'it follows the live tail');

    // Refusals and network decisions as their own ruled lines, with the reason.
    const guard = term.locator('.log-row.k-refused', { hasText: 'run git push origin HEAD' }).first();
    check((await guard.count()) === 1 && /refused by the guard\. A run never pushes/.test((await guard.locator('.log-rule-why').textContent()) ?? ''), 'a refusal shows what was refused and why');
    const egress = term.locator('.log-row.k-egress.no').first();
    check((await egress.locator('.log-rule-what').textContent()) === 'fonts.googleapis.com:443' && (await egress.locator('.log-rule-why').textContent()) === "not on this run's list", 'a refused network request shows its host and why');

    // A tool call folds its result; a click opens it.
    const call = term.locator('.log-row.k-call:has(.log-peek)').first();
    await call.locator('.log-call').click();
    check((await term.locator('.log-row.k-call .log-out').count()) >= 1, 'a tool call unfolds to its result');

    // The log grows live, without a reload, in the open terminal, and the pane follows it.
    const grows = async (): Promise<boolean> => {
      const was = await logRows.count();
      for (let i = 0; i < 12; i++) {
        await tick();
        if (await within(page, 700, async () => (await logRows.count()) > was)) return true;
      }
      return false;
    };
    const n0 = await logRows.count();
    check(await grows(), `the running job's log grows live in the terminal (${n0} then ${await logRows.count()})`);
    check(await within(page, 1500, atEnd), 'and the pane follows the new lines');

    // Hold: the pane stays where he left it while lines arrive.
    await term.locator('.log-hold').click();
    check((await term.locator('.log-hold').getAttribute('aria-pressed')) === 'true', 'the hold toggle holds');
    await pane.evaluate((p) => {
      p.scrollTop = 0;
    });
    const n1 = await logRows.count();
    check(await grows(), `lines still arrive while held (${n1} then ${await logRows.count()})`);
    check((await pane.evaluate((p) => p.scrollTop)) === 0, 'and the held pane does not follow them');
    check(/Held; \d+ new lines? below/.test((await term.locator('.log-state').textContent()) ?? ''), `the hold says how many lines wait below (${await term.locator('.log-state').textContent()})`);
    await term.locator('.log-hold').click();
    check(await within(page, 1500, atEnd), 'releasing the hold returns to the tail');

    // A hostile line from the run reaches the terminal only as cleaned, redacted text: no ANSI, no HTML.
    const hostile = 'done ‮gnp.exe <img src=x onerror="window.__pwned=1"> /Users/someone/.ssh/id_rsa ghp_abcdefghijklmnopqrstuvwxyz0123 \u001b[31mred\u001b[0m';
    appendFileSync(join(paths().runs, running.runId, 'log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'assistant', text: hostile })}\n`);
    emit('run.log', { runId: running.runId, line: { at: new Date().toISOString(), kind: 'assistant', text: 'x' } });
    const last = term.locator('.log-row.k-assistant', { hasText: 'gnp.exe' });
    check(await within(page, 4000, async () => (await last.count()) === 1), 'a new log line arrives from the event stream');
    const said = (await last.textContent()) ?? '';
    check(!said.includes('‮') && !said.includes('/Users/someone') && !said.includes('ghp_') && !said.includes('\u001b') && (await term.locator('img').count()) === 0 && (await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)) === undefined, `a log line shows only as cleaned, redacted text (${said.slice(0, 80)})`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'run-log.png') });
    // Escape closes it, hands focus back to Read the log, and the city draws again.
    await page.keyboard.press('Escape');
    check(await within(page, 2000, async () => (await term.isHidden()) && (await page.evaluate(() => document.documentElement.getAttribute('data-os-mode'))) === null), 'Escape closes the terminal');
    check(await page.evaluate(() => document.activeElement?.classList.contains('run-read-log') ?? false), 'and hands focus back to Read the log');
    check((await rp.isVisible()) && (await page.evaluate(() => location.hash)) === `#/runs/${running.runId}`, 'the run page stays open under it');
    const after0 = await framesDrawn();
    check(await within(page, 2000, async () => (await framesDrawn()) > after0), 'and the city draws again');
    // The opener redrawn while the terminal is open (the run ended as he read, and the head's keys were drawn anew):
    // Escape still hands focus to Read the log, the new one, never to the body (final review, Important 1).
    await rp.locator('.run-read-log').focus();
    await page.keyboard.press('Enter');
    check(await within(page, 3000, async () => term.isVisible()), 'Read the log opens the terminal again');
    check(
      await page.evaluate(() => {
        const k = document.querySelector<HTMLElement>('.runpage .run-read-log');
        if (!k) return false;
        k.replaceWith(k.cloneNode(true));
        return !k.isConnected;
      }),
      'the key that opened it is drawn anew while it is open',
    );
    await page.keyboard.press('Escape');
    check(await within(page, 2000, async () => term.isHidden()), 'Escape closes it');
    check(
      await page.evaluate(() => {
        const a = document.activeElement;
        return !!a && a !== document.body && a.classList.contains('run-read-log') && a.isConnected && !!a.closest('.runpage');
      }),
      'and focus goes to the redrawn Read the log, not the body',
    );
    // Stop the run from its own page's head: the ask, then its yes (Task 14's contract; answered in the engine's place).
    await rp.locator('.run-kill').click();
    check(await within(page, 2000, async () => (await rp.locator('.run-kill-yes').count()) === 1), 'Stop the run on the run page asks first');
    check((await rp.locator('.run-kill-yes').getAttribute('data-weight')) === 'decide' && (await rp.locator('.run-no').getAttribute('data-weight')) === 'look', 'its yes is decide, and Let it work is look');
    mean('run', 'POST', `/api/runs/${running.runId}/kill`);
    check(await stubbedKill(() => rp.locator('.run-kill-yes').click()), 'and its yes sends Stop the run');
    check(await within(page, 3000, async () => (await rp.locator('.run-kill').count()) === 1), 'the run goes on, so Stop the run stands again');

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
    // The hover lets go when the pointer leaves the list (the shell's rule, Task 15): a pinned floor row hovered, then the pointer off.
    // The row hovered is not the subject's own (its floor carries the lock while no row is aimed at).
    const pinnedFloors = page.locator(`.jobpage .job-floor-row[data-target]:not([data-floor="${sd.job.floorId ?? ''}"])`);
    if ((await pinnedFloors.count()) >= 1 && (await page.locator('.jobpage .job-floor-row[data-target]').count()) >= 2) {
      const last = pinnedFloors.last();
      await last.scrollIntoViewIfNeeded();
      await last.hover();
      check(await within(page, 2000, async () => /is-active/.test((await last.getAttribute('class')) ?? '')), 'hovering a pinned floor row locks its floor');
      await page.mouse.move(SIZE.width - 40, SIZE.height / 2);
      check(await within(page, 2000, async () => !/is-active/.test((await last.getAttribute('class')) ?? '')), 'and the pointer leaving the list lets it go');
    }
    await page.locator('.jobpage .job-bidding').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'job-rounds.png') });

    // The failed run's change, split by file: a row a file on the page, each read in the terminal.
    recorder.at('run');
    await go(page, `#/runs/${failed.id}`);
    const rp2 = page.locator('.sheet.runpage');
    const term2 = page.locator('.os-terminal.rn-term');
    check(await within(page, 5000, async () => (await rp2.locator('.rn-file').count()) === 4), `the run lists its change by file (${await rp2.locator('.rn-file').count()})`);
    const heads = await rp2.locator('.rn-file .fp-name').allTextContents();
    check(heads.includes('.github/workflows/ci.yml') && heads.includes('src/search/index.ts'), `each row names its file (${heads.join(', ')})`);
    check(/^\+\d+ ?−\d+/.test(((await rp2.locator('.rn-file .os-readouts').first().textContent()) ?? '').replace(/\s+/g, ' ').trim()), 'with its lines added and removed');
    check(/Failed: scope, review/.test((await rp2.locator('.run-verdict-line').textContent()) ?? ''), 'the run says its verdict');
    check((await rp2.locator('.run-read-log').count()) === 1 && /ended/.test((await rp2.locator('.rn-log-state').textContent()) ?? ''), 'an ended run still reads its log, and says it ended');
    await rp2.locator('.rn-change').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'run-diff.png') });
    await rp2.locator('.rn-file[data-path="src/search/index.ts"] .rn-read-file').click();
    check(await within(page, 3000, async () => (await term2.isVisible()) && (await term2.locator('.diff-file').count()) === 1), 'Read opens the one file in the terminal');
    const add = async (): Promise<number> => term2.locator('.diff-line.add').count();
    const del = async (): Promise<number> => term2.locator('.diff-line.del').count();
    check(await within(page, 5000, async () => (await add()) > 5 && (await del()) > 2), `added and removed lines are marked (${await add()} added, ${await del()} removed)`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'run-diff-file.png') });
    await term2.locator('.os-terminal-close').click();
    check(await within(page, 2000, async () => (await term2.isHidden()) && (await page.evaluate(() => document.activeElement?.classList.contains('rn-read-file') ?? false))), 'Close returns focus to the file’s Read key');

    // The inspection report: eight checks, two failed, the reviewer, the scope and the design. It sends nothing (Task 14).
    recorder.at('inspection');
    await rp2.locator('.run-insp-link').click();
    const ip = page.locator('.sheet.insppage');
    const term3 = page.locator('.os-terminal.ip-term');
    check(await within(page, 5000, async () => (await page.evaluate(() => location.hash)) === `#/inspections/${insp.id}` && (await ip.locator('.check-row').count()) === 8), `the inspection page shows eight checks (${await ip.locator('.check-row').count()})`);
    const fails = await ip.locator('.check-row.s-fail').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.check));
    check(JSON.stringify(fails) === JSON.stringify(['scope', 'review']), `fail on two: scope and review (${fails.join(', ')})`);
    check((await ip.locator('.check-row.s-fail .status-word').first().textContent()) === 'failed' && (await ip.locator('.check-row.s-fail .status-shape').count()) === 2, 'each status is a word with a small shape');
    check(((await ip.locator('.sheet-title').textContent()) ?? '').trim() === 'Failed the scope and the review', 'the title reads Failed the scope and the review');
    const inspShell = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('.sheet.insppage')!;
      const faces = [...root.querySelectorAll<HTMLElement>('.sheet-head *, .sheet-body *')].filter((e) => /Plex|Newsreader/.test(getComputedStyle(e).fontFamily)).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`);
      const ticks = root.querySelectorAll('.ip-ticks rect');
      return {
        panel: root.classList.contains('os-panel') && root.classList.contains('os-page'),
        trail: (root.querySelector('.os-trail')?.textContent ?? '').replace(/\s+/g, ''),
        reads: (root.querySelector('.fp-head-reads')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        ticks: ticks.length,
        on: root.querySelectorAll('.ip-ticks rect.on').length,
        faces,
      };
    });
    check(inspShell.panel && /^Jobs\/[\w-]+(#\d+)?\/Inspection$/.test(inspShell.trail) && inspShell.faces.length === 0, `the inspection is on the page shell, no old face left (${JSON.stringify({ ...inspShell, faces: inspShell.faces.slice(0, 4) })})`);
    check(/^failed\s*6 of 8\s*checks passed/.test(inspShell.reads) && inspShell.ticks === 8 && inspShell.on === 6, `its head reads the verdict and its checks as a strip of ticks (${inspShell.reads}; ${inspShell.on} of ${inspShell.ticks})`);
    // The rows stand one under the next, none drawn over another.
    const rowsApart = await ip.locator('.check-row').evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect()).every((b, i, all) => i === 0 || b.top >= all[i - 1].bottom - 1));
    check(rowsApart, 'the checks stand one under the next');
    // A check's log opens in the terminal, as text; Escape hands focus back to its key.
    const logKey = ip.locator('.check-row[data-check="test"] .check-log-btn');
    await logKey.click();
    check(await within(page, 3000, async () => (await term3.isVisible()) && /ℹ pass 99/.test((await term3.locator('.check-log').first().textContent()) ?? '')), 'a check’s log reads in the terminal');
    check(/^Tests, the log$/.test(((await term3.locator('.os-sr').textContent()) ?? '').trim()), `titled by its check (${await term3.locator('.os-sr').textContent()})`);
    await page.keyboard.press('Escape');
    check(await within(page, 2000, async () => (await term3.isHidden()) && (await page.evaluate(() => document.activeElement?.classList.contains('check-log-btn') ?? false))), 'Escape closes it and hands focus back to the check’s Log key');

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
    check((await ip.locator('.insp-concerns li').count()) === 3, 'the reviewer’s concerns are listed');
    check(/^reviewed by /.test(((await ip.locator('.ip-reviewer-line').textContent()) ?? '').trim()), `the reviewer's model and what its review allows, in the engine's words (${await ip.locator('.ip-reviewer-line').textContent().catch(() => '')})`);
    check((await ip.locator('.insp-out-path').allTextContents()).join('|') === '.github/workflows/ci.yml' && (await ip.locator('.insp-out-why').textContent())?.trim() === 'is never in scope (.github/workflows/**)', 'the scope names the file outside it, from the check’s own field');
    check(/rebuild banner is legible/.test((await ip.locator('.insp-design .insp-note').textContent()) ?? ''), 'the judge’s notes show from the check’s own field');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'inspection-report.png') });
    // The design: a row a route, its before and after shots read side by side in the terminal.
    const routes = ip.locator('.insp-route-row');
    check((await routes.count()) === 2, `the design lists its routes (${await routes.count()})`);
    let loaded = 0;
    for (let i = 0; i < (await routes.count()); i++) {
      await routes.nth(i).locator('.insp-shots-btn').click();
      if (await within(page, 5000, async () => (await term3.locator('.insp-img').evaluateAll((imgs) => imgs.filter((x) => (x as HTMLImageElement).naturalWidth > 0).length)) === 2)) loaded += 2;
      if (i === 0) {
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots, 'inspection-design.png') });
      }
      await page.keyboard.press('Escape');
      await within(page, 2000, async () => term3.isHidden());
    }
    check(loaded === 4, `the design shows before and after side by side for each route (${loaded} shots)`);

    // A 20,000 line patch keeps only the rows near the view in the terminal.
    const other = sd.runs.find((r) => r.outcome === 'merged');
    recorder.at('run');
    if (other) {
      const big = ['diff --git a/src/big.ts b/src/big.ts', '--- a/src/big.ts', '+++ b/src/big.ts', '@@ -0,0 +1,20000 @@', ...Array.from({ length: 20_000 }, (_, i) => `+export const line${i} = ${i};`)].join('\n');
      writeFileSync(join(paths().runs, other.id, 'diff.patch'), `${big}\n`);
      await go(page, `#/runs/${other.id}`);
      check(await within(page, 6000, async () => (await rp2.locator('.rn-file').count()) === 1), 'a one-file change is one row');
      await rp2.locator('.rn-read-file').click();
      check(await within(page, 6000, async () => (await term2.locator('.diff-block').count()) === 101), `a 20,000 line diff stands as blocks (${await term2.locator('.diff-block').count()})`);
      // The terminal's body is the blocks' scroll root: they draw a frame after it stands.
      await within(page, 3000, async () => (await term2.locator('.diff-line').count()) > 0);
      const drawn = await term2.locator('.diff-line').count();
      check(drawn > 0 && drawn <= 1200, `only the blocks near the view are drawn (${drawn} rows)`);
      await term2.locator('.os-terminal-body').evaluate((b) => {
        b.scrollTop = b.scrollHeight;
      });
      check(await within(page, 4000, async () => (await term2.locator('.diff-text', { hasText: 'line19999 ' }).count()) === 1), 'scrolling to its end draws the last line');
      check((await term2.locator('.diff-line').count()) <= 1200, `and the top blocks are emptied again (${await term2.locator('.diff-line').count()} rows)`);
      // Find in the page reaches an emptied row: the block keeps its lines hidden until found, and a search that
      // lands there draws it (Phase 5 Task 17).
      const top = term2.locator('.diff-block').first();
      const kept = await top.evaluate((b) => {
        const t = b.querySelector('.diff-find');
        return { hidden: t?.getAttribute('hidden') ?? null, rows: b.querySelectorAll('.diff-line').length, text: t?.textContent ?? '' };
      });
      check(kept.rows === 0 && kept.hidden === 'until-found' && kept.text.includes('export const line5 = 5;'), `an emptied block keeps its lines for find in the page (${kept.rows} rows, hidden ${kept.hidden})`);
      await top.locator('.diff-find').evaluate((t) => t.dispatchEvent(new Event('beforematch')));
      check(await within(page, 3000, async () => (await term2.locator('.diff-text', { hasText: 'line5 = 5;' }).count()) === 1), 'a search that lands on it draws its rows');
      await page.keyboard.press('Escape');
      await within(page, 2000, async () => term2.isHidden());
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
      check((await jp.locator('.job-tiers').getAttribute('data-weight')) === 'spend', 'the tier spends');
      mean('job', 'PATCH', `/api/jobs/${open}`, { tier: 'high' });
      check(await answered(page, 'PATCH', new RegExp(`^/api/jobs/${open}$`), () => jp.locator('.job-tiers [data-tier="high"]').click()), 'the tier sends its change');
      check(await within(page, 4000, async () => (await jp.locator('.job-tiers [aria-checked="true"]').getAttribute('data-tier')) === 'high'), 'and shows it');
      // The scope editor survives a redraw: a half-typed term and its focus hold through an event and the second's tick.
      const scopeAdd = jp.locator('.term-add[data-list="scope"]');
      await scopeAdd.fill('src/**');
      const held = (await api<JobDetail>(page, `/api/jobs/${open}`)).job;
      emit('job.changed', { job: held, from: held.status });
      await page.waitForTimeout(1500);
      check(
        (await scopeAdd.inputValue()) === 'src/**' && (await scopeAdd.evaluate((n) => document.activeElement === n)),
        'a term half typed into the scope editor keeps its text and its focus through a redraw',
      );
      await scopeAdd.press('Enter');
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
      check((await jp.locator('.job-repost').getAttribute('data-weight')) === 'spend' && ((await jp.locator('.job-repost .os-sum').textContent()) ?? '') === '20 cr', `Repost spends, its sum the job's worth (${await jp.locator('.job-repost .os-sum').textContent().catch(() => '')})`);
      mean('job', 'POST', `/api/jobs/${failedJob}/repost`);
      check(await answered(page, 'POST', new RegExp(`^/api/jobs/${failedJob}/repost$`), () => jp.locator('.job-repost').click()), 'Repost sends its write');
      check(await within(page, 4000, async () => (await api<JobDetail>(page, `/api/jobs/${failedJob}`)).job.status !== 'failed'), 'and puts it back up for bids');
    }

    // ------------------------------------------------------------ the states that landed this week, and a hostile title (Task 16)
    // A job held for a nested sandbox, and a closed one whose ledger holds a kept-plan re-bid and a half-price advance
    // taken back, planted in the test's own home under a firm no check reads. These pages only read.
    {
      const { openDb } = await import('../engine/db.js');
      const { record } = await import('../engine/ledger.js');
      const { NEEDS_UNSANDBOXED } = await import('../engine/market/runs.js');
      const plant = (id: string, status: Job['status'], patch: Partial<Job>): Job => {
        const at = new Date().toISOString();
        const j: Job = { id, repo: 'lantern/assay-kit', source: 'manual', issue: null, url: null, title: id, body: '', scope: [], acceptance: [], tier: 'low', value: 20, status, attempts: 0, postedAt: at, bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null, ...patch };
        openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, NULL)').run(j.id, j.repo, j.status, JSON.stringify(j));
        emit('job.changed', { job: j, from: status });
        planted.push(id);
        return j;
      };
      const jp = page.locator('.sheet.jobpage');
      const heldJob = plant('job-uitest-page-held', 'halted', { title: 'Planted job held for its nested sandbox', haltedFrom: 'inspecting', haltNote: NEEDS_UNSANDBOXED } as Partial<Job>);
      await go(page, `#/jobs/${heldJob.id}`);
      check(await within(page, 5000, async () => ((await jp.locator('.jp-held').textContent()) ?? '') === NEEDS_UNSANDBOXED), `a held job shows the engine's own note in its head (${(await jp.locator('.jp-held').textContent().catch(() => '')) ?? ''})`);
      check(((await jp.locator('.fp-head-reads .os-readout').first().textContent()) ?? '').trim() === 'held' && (await jp.locator('.jp-life-seg[data-state="now"]').getAttribute('data-stage')) === 'inspecting', 'it reads held, its rail stopped where it was held');
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'job-held.png') });

      const hostile = 'Name the custody columns ‮in the header <img src=x onerror="window.__pwned=1">';
      const states = plant('job-uitest-page-states', 'closed', { title: hostile, body: 'Look at `assay/custody/export.py`. <img src=x onerror="window.__pwned=1"> [a link](javascript:alert(1))', value: 60, tier: 'normal' });
      const firmId = 'uitest-firm';
      const t = new Date().toISOString();
      const paid = { id: 'bid-uitest-paid', jobId: states.id, firmId, agentId: 'uitest-agent', plan: 'Name the columns.', price: 28.52, confidence: 0.8, calibrated: 0.75, appraisal: null, ev: 16.5, cost: 1.25, at: t };
      const kept = { ...paid, id: 'bid-uitest-kept', reusedFrom: paid.id, cost: 0, ev: 16.6 };
      record('job.changed', { id: states.id, from: 'open', to: 'bidding', job: states });
      record('bid.placed', { bid: kept });
      record('job.awarded', { jobId: states.id, chosen: kept, considered: [kept], satOut: [], tier: 'normal' });
      record('job.changed', { id: states.id, from: 'bidding', to: 'awarded', job: states });
      record('credits.moved', { kind: 'advance', firmId, from: 'city', to: firmId, amount: 14.26, delta: 14.26, rowIds: [], runId: null, jobId: states.id, inspectionId: null, agentId: null, at: t });
      record('credits.moved', { kind: 'clawback', firmId, from: firmId, to: 'city', amount: 14.26, delta: -14.26, rowIds: [], runId: null, jobId: states.id, inspectionId: null, agentId: null, at: t, reason: 'closed' });
      record('job.changed', { id: states.id, from: 'awarded', to: 'closed', job: states });
      await go(page, `#/jobs/${states.id}`);
      check(await within(page, 5000, async () => (await jp.locator('.bid.kept').count()) === 1), 'a kept-plan re-bid is marked on its ladder');
      const roundFigs = ((await jp.locator('.job-round .os-readouts').first().textContent()) ?? '').replace(/\s+/g, ' ');
      check(((await jp.locator('.bid.kept .bid-kept').textContent()) ?? '') === 'kept plan' && /kept plan/.test(roundFigs) && /(?<!\d)0 ?cr to bid/.test(roundFigs), `and its round counts it, costing nothing to bid (${roundFigs})`);
      const heads = ((await jp.locator('.fp-head-reads').textContent()) ?? '').replace(/\s+/g, ' ');
      check(/14\.26 ?cr advance/.test(heads) && /14\.26 ?cr taken back/.test(heads), `the half-price advance and its clawback read on the head (${heads})`);
      const shownTitle = (await jp.locator('.sheet-title').textContent()) ?? '';
      const inPage = await page.evaluate(() => ({ imgs: document.querySelectorAll('.sheet.jobpage img').length, scripts: document.querySelectorAll('.sheet.jobpage a[href^="javascript"]').length, pwned: (window as unknown as { __pwned?: number }).__pwned }));
      check(shownTitle.startsWith('Name the custody columns') && !shownTitle.includes('‮') && inPage.imgs === 0 && inPage.scripts === 0 && inPage.pwned === undefined, `a hostile title and body show only as cleaned text (${shownTitle}; ${JSON.stringify(inPage)})`);
      await jp.locator('.job-bidding').scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'job-states.png') });
    }

    // ------------------------------------------------------------ this week's engine states on the run and inspection pages (Task 18)
    // Planted in the test's own home after the economy's clock is done: a change parked for a reviewer, and a held
    // job's run whose inspection ran a check out of its baseline-sized cap, found flaky tests and a Claude review, and
    // whose shipping notes say main moved. Taken out of the home after. These pages only read.
    {
      const { openDb } = await import('../engine/db.js');
      const { record } = await import('../engine/ledger.js');
      const { NEEDS_UNSANDBOXED } = await import('../engine/market/runs.js');
      const db = openDb();
      const at = new Date().toISOString();
      const job = (id: string, status: Job['status'], patch: Partial<Job>): Job => {
        const j: Job = { id, repo: 'lantern/assay-kit', source: 'manual', issue: null, url: null, title: id, body: '', scope: [], acceptance: [], tier: 'low', value: 20, status, attempts: 1, postedAt: at, bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null, ...patch };
        db.prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, NULL)').run(j.id, j.repo, j.status, JSON.stringify(j));
        return j;
      };
      const runRow = (id: string, jobId: string, patch: Record<string, unknown>): void => {
        const r = { id, jobId, bidId: `bid-${id}`, agentId: 'uitest-agent', firmId: 'uitest-firm', repo: 'lantern/assay-kit', model: 'claude:haiku', branch: `palimpsest/${jobId}`, dir: null, baseSha: null, headSha: null, stage: 'done', outcome: 'failed', endedReason: null, progress: { toolCalls: 12, filesChanged: 1, testsRun: 40, turns: 6, weightedTokens: 0, credits: 1.5, refusals: 0 }, startedAt: new Date(Date.now() - 50 * 60_000).toISOString(), endedAt: at, prNumber: null, prUrl: null, mergeSha: null, inspectionId: null, scar: false, unattended: false, ...patch };
        db.prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(id, jobId, r.repo, String(r.stage), JSON.stringify(r));
      };
      const parkedJob = job('job-uitest-run-parked', 'inspecting', { title: 'Planted change waiting for a reviewer', runId: 'run-uitest-parked' });
      runRow('run-uitest-parked', parkedJob.id, { stage: 'awaiting-reviewer', outcome: null, endedAt: null, reviewWait: { since: at, reason: 'every reviewer from another firm is busy or paused', checks: [], diff: { files: [], lines: 0, sha256: '', patchPath: '' }, reviewChars: 900 } });
      const heldJob = job('job-uitest-run-held', 'halted', { title: 'Planted held job with a capped check', haltedFrom: 'inspecting', haltNote: NEEDS_UNSANDBOXED, runId: 'run-uitest-held' } as Partial<Job>);
      runRow('run-uitest-held', heldJob.id, { inspectionId: 'insp-uitest-held' });
      const checksOf = [
        { name: 'install', status: 'pass', detail: 'npm ci', durationMs: 20_000, logPath: null, testsRun: null },
        { name: 'test', status: 'pass', detail: 'npm test', durationMs: 70_000, logPath: null, testsRun: 40, flakyTests: ['berth sorts by local day'] },
        { name: 'build', status: 'fail', detail: 'npm run build was stopped', durationMs: 23 * 60_000, logPath: null, testsRun: null, inconclusive: 'timed out', limitMs: 23 * 60_000 },
        { name: 'review', status: 'pass', detail: 'Approved.', durationMs: 40_000, logPath: null, testsRun: null, notes: 'reads well' },
      ];
      db.prepare('INSERT OR REPLACE INTO inspections (id, run_id, json) VALUES (?, ?, ?)').run('insp-uitest-held', 'run-uitest-held', JSON.stringify({ id: 'insp-uitest-held', runId: 'run-uitest-held', jobId: heldJob.id, repo: 'lantern/assay-kit', reviewerAgentId: 'uitest-agent', reviewerFirmId: 'uitest-firm', reviewerModel: 'claude:sonnet', checks: checksOf, passed: false, pushable: false, design: null, cost: 0.3, at, inconclusive: 'The build check ran out of its 23 minute limit' }));
      record('run.note', { runId: 'run-uitest-held', jobId: heldJob.id, repo: 'lantern/assay-kit', note: 'main moved since the checks ran, so the change waits for you', at });
      try {
        const rp3 = page.locator('.sheet.runpage');
        await go(page, '#/runs/run-uitest-parked');
        check(await within(page, 5000, async () => ((await rp3.locator('.fp-head-reads .os-readout').first().textContent()) ?? '').trim() === 'waiting for a reviewer'), `a parked change reads waiting for a reviewer (${await rp3.locator('.fp-head-reads .os-readout').first().textContent().catch(() => '')})`);
        check(/^Checks passed, waiting for a reviewer since \d\d:\d\d: every reviewer from another firm is busy or paused\./.test((await rp3.locator('.rn-parked').textContent()) ?? ''), `with the engine's wait note (${await rp3.locator('.rn-parked').textContent().catch(() => '')})`);
        check((await rp3.locator('.rn-life .jp-life-seg[data-state="now"]').getAttribute('data-stage')) === 'inspecting', 'its rail stands at inspecting');
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots, 'run-parked.png') });
        await go(page, '#/runs/run-uitest-held');
        check(await within(page, 5000, async () => ((await rp3.locator('.rn-held').textContent()) ?? '') === NEEDS_UNSANDBOXED), 'a held job’s run shows the engine’s note word for word');
        check(await within(page, 3000, async () => ((await rp3.locator('.rn-ship-note[data-kind="moved"]').textContent()) ?? '') === 'main moved since the checks ran, so the change waits for you'), 'and its shipping note, in the engine’s words');
        check(/flaky: passed on a second run: berth sorts by local day/.test((await rp3.locator('.rn-verdict').textContent()) ?? ''), 'the flaky tests are named under its verdict');
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots, 'run-states.png') });
        await go(page, '#/inspections/insp-uitest-held');
        const ip2 = page.locator('.sheet.insppage');
        check(await within(page, 5000, async () => (await ip2.locator('.check-row').count()) === 4), 'the planted inspection opens');
        check(((await ip2.locator('.check-row[data-check="build"] .ip-note').textContent()) ?? '') === 'The build check ran out of its 23 minute limit', `a check out of time says its baseline-sized cap (${await ip2.locator('.check-row[data-check="build"] .ip-note').textContent().catch(() => '')})`);
        check(((await ip2.locator('.check-row[data-check="test"] .ip-note').textContent()) ?? '') === 'flaky: passed on a second run: berth sorts by local day', 'flaky tests are named on the test row');
        check(((await ip2.locator('.ip-reviewer-line').textContent()) ?? '').trim() === 'reviewed by claude:sonnet, a Claude model; a Claude review can merge a change by itself', 'a Claude review says it may merge the change by itself');
        check(((await ip2.locator('.rn-held').textContent()) ?? '') === NEEDS_UNSANDBOXED, 'and the held job’s note stands in its head');
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots, 'inspection-states.png') });
      } finally {
        db.prepare("DELETE FROM inspections WHERE id = 'insp-uitest-held'").run();
        db.prepare("DELETE FROM runs WHERE id IN ('run-uitest-parked', 'run-uitest-held')").run();
        db.prepare("DELETE FROM jobs WHERE id IN ('job-uitest-run-parked', 'job-uitest-run-held')").run();
      }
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
      if (st && !['withdrawn', 'failed', 'merged', 'closed'].includes(st)) await page.evaluate((x) => fetch(`/api/jobs/${encodeURIComponent(x)}/withdraw`, { method: 'POST', headers: { 'x-palimpsest': '1' } }), id).catch(() => {});
    }
    clock.stop();
    // Rounds this clock closed by their time: withdrawn, so the construction checks' clock starts no run beside theirs.
    await withdrawAwardedSince(page, started).catch(() => {});
    if (before) await page.setViewportSize(before);
  }
}
