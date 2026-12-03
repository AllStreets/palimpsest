/**
 * The job board's UI checks (Task 36), run by tools/ui-test.ts on its own
 * engine (port UI_PORT, default 4779, a temp home) once the sample economy is seeded. The
 * economy's clock is ticked on demand with the board on (test safety rule
 * 8), a little at a time, so the runs the later checks expect are where the
 * seed left them: no step past the clock's first 55 script seconds runs
 * (eleven ticks at most; the next run step is at 60).
 *
 * Saves jobs.png, jobs-bidding.png, jobs-lower.png and jobs-post.png at
 * 1600 x 1000 for the quality rounds.
 *
 * The writes the run's clicks make (POST, PATCH and DELETE to /api/jobs and
 * /api/repos, with their bodies) are recorded in order and held to
 * tools/fixtures/jobs-act-calls.json, the contract the Jobs screen's rebuild
 * must reproduce (screens redesign stage 4, Tasks 5 and 6). The fixture is
 * written when it is missing, or with JOBS_ACT_CALLS=record.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page, Request } from 'playwright';

import type { Job } from '../shared/types.js';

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

/** One write the board made: its method, its path and its JSON body ({} when it sent none). */
export interface JobsCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

export const JOBS_ACT_CALLS = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jobs-act-calls.json');

/**
 * A call as the fixture keeps it. A job's id differs from run to run (it is
 * minted when the seed or the post makes the job), so the path segment after
 * /api/jobs/ is starred: /api/jobs/x7k2/accept is kept as /api/jobs/*\/accept.
 * Everything else is kept whole: the method, a repo's owner and name (the
 * seed's halted repo is the same every run), the action, and the body (the
 * post's repo, title, body and tier are the script's own words). No body
 * carries a timestamp or an id, so nothing in a body is starred. The run
 * also checks the exact ids against the ones it meant to act on.
 */
export const jobsCallShape = (c: JobsCall): JobsCall => ({ method: c.method, path: c.path.replace(/^\/api\/jobs\/[^/]+/, '/api/jobs/*'), body: c.body });

/** Collects the writes a page sends to the board's routes, by listening to its requests, not by asking the page. */
function jobsRecorder(page: Page): { calls: JobsCall[]; stop: () => void } {
  const calls: JobsCall[] = [];
  const on = (r: Request): void => {
    if (!['POST', 'PATCH', 'DELETE'].includes(r.method())) return;
    const path = new URL(r.url()).pathname;
    if (!/^\/api\/(jobs|repos)(\/|$)/.test(path)) return;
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
 * Withdraws every job awarded since `since` that has no run yet, but an
 * audit's proposals, which the audit checks read as he left them: the board
 * clock awards a round once its time is up, and a later check's clock would
 * otherwise start those runs beside the ones it watches.
 */
export async function withdrawAwardedSince(page: Page, since: string): Promise<void> {
  await page.evaluate(async (t) => {
    const jobs = (await fetch('/api/jobs').then((r) => r.json())) as Array<{ id: string; status: string; source: string; runId: string | null }>;
    for (const j of jobs.filter((x) => x.status === 'awarded' && !x.runId && x.source !== 'proposal')) {
      const d = (await fetch(`/api/jobs/${j.id}`).then((r) => r.json())) as { ledger: Array<{ at: string; kind: string }> };
      if (d.ledger.some((e) => e.kind === 'job.awarded' && e.at >= t)) await fetch(`/api/jobs/${j.id}/withdraw`, { method: 'POST', headers: { 'x-palimpsest': '1' } });
    }
  }, since);
}

/**
 * Returns how many refusals it provoked on purpose: each shows in the
 * browser's console as a failed resource (409), which the caller excuses.
 */
export async function jobBoardChecks(page: Page, check: Check, shots: string, abortsExpected: (on: boolean) => void = () => {}): Promise<number> {
  let refusals = 0;
  const { economyClock } = await import('../engine/market/sample-economy.js');
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  // Five script seconds a tick: the board answers each round once every three ticks.
  const started = new Date().toISOString();
  const clock = economyClock({ now: () => Date.now(), speed: 20, board: true });
  const tick = async (): Promise<void> => {
    clock.tick(250);
    await clock.idle();
  };
  // Every write the script's clicks make, and the ones it means to make, in order (the Jobs contract).
  const recorder = jobsRecorder(page);
  const meant: JobsCall[] = [];
  const mean = (method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path, body });
  };
  /** Undoes what the planted checks left, once the recorder has stopped. */
  let restore: (() => Promise<void>) | null = null;
  try {
    await page.evaluate(() => {
      (window as unknown as { __noReload: boolean }).__noReload = true;
    });
    await page.locator('.runhead a[data-route="jobs"]').click();
    const opened = await within(page, 8000, async () => (await page.locator('.sec-bidding .job-row[data-status="bidding"]').count()) === 3);
    check(opened, 'the Jobs link opens the board with the three jobs taking bids');
    if (!opened) return refusals;
    // Screens redesign stage 4, Task 6: the board stands on the screens' shell, titled Jobs, as the top bar names it.
    check((await page.locator('.sheet.jobs .sheet-title').textContent()) === 'Jobs', 'the board is titled Jobs');
    // The head: the six figures, then the pipeline rail with a segment per section on the board, then the filter.
    const figLabels = await page.locator('.sheet.jobs .jobs-figs .os-label').allTextContents();
    check(figLabels.join('|') === 'Proposed|Bidding|Running|Waiting on you|Merged today|Failed', `the head's figures read the board in order (${figLabels.join(', ')})`);
    const railSecs = await page.locator('.sheet.jobs .sheet-head > .jobs-rail:not(.is-slim) .jobs-rail-seg').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sec));
    check(railSecs.length >= 3 && railSecs.every((k, i) => ['proposed', 'bidding', 'running', 'waiting', 'done'].indexOf(k ?? '') > (i ? ['proposed', 'bidding', 'running', 'waiting', 'done'].indexOf(railSecs[i - 1] ?? '') : -1)), `the pipeline rail runs proposed to done (${railSecs.join(', ')})`);
    check((await page.evaluate(() => location.hash)) === '#/jobs', 'at #/jobs');

    // Each round's bids as a ruled list, the same bids the engine holds.
    const rows = page.locator('.sec-bidding .job-row[data-status="bidding"]');
    const ids = await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.job!));
    const counts = await Promise.all(ids.map((id) => page.evaluate((x) => fetch(`/api/jobs/${x}`).then((r) => r.json()).then((d: { bids: unknown[] }) => d.bids.length), id) as Promise<number>));
    const shown = await Promise.all(ids.map((id) => page.locator(`.job-row[data-job="${id}"] .bid-ladder li[data-bid]`).count()));
    check(JSON.stringify(shown) === JSON.stringify(counts) && counts.every((n) => n > 0), `each round lists its bids as a ladder (${shown.join(', ')} of ${counts.join(', ')})`);
    const head = await page.locator('.sec-bidding .bid-ladder-head').first().locator('span').allTextContents();
    check(head.join('|') === 'Firm|Price|Conf|Est|EV', `the ladder's columns read firm, price, confidence, the city's estimate, EV (${head.join(', ')})`);
    // The lead: the bid the award would choose now, lit, at the ladder's top.
    const leads = await Promise.all(ids.map((id) => page.locator(`.job-row[data-job="${id}"] .bid-ladder li[data-bid]`).first().evaluate((li) => li.classList.contains('lead')).catch(() => false)));
    check(leads.some(Boolean), 'a ladder lights its lead at the top');
    // The sit-outs wait behind a look key: "sat out N", and opened, each agent with its reason.
    const satKey = page.locator('.sec-bidding .job-satout').first();
    check((await satKey.count()) === 1 && /^sat out \d+$/.test(((await satKey.locator('.os-key-label').textContent()) ?? '').trim()), `a round with sit-outs offers them behind a key (${await satKey.locator('.os-key-label').textContent().catch(() => '')})`);
    await satKey.click();
    check(await within(page, 2000, async () => (await page.locator('.sec-bidding .sat-out li').count()) >= 1), 'an agent that sat out is named with its reason');
    const sat = (await page.locator('.sec-bidding .sat-out li').first().textContent()) ?? '';
    check(/ of .+ sat out: no slot before the window closed/.test(sat), `the sit-out reads plainly (${sat})`);
    const clockText = (await page.locator('.sec-bidding .round-clock').first().getAttribute('aria-label')) ?? '';
    check(/^closes in \d+:\d\d$|^closing$/.test(clockText), `each round shows its clock (${clockText})`);
    // The answers as a figure: bids over the agents that may answer.
    const bidReads = await Promise.all(ids.map((id) => page.locator(`.job-row[data-job="${id}"] .os-readout`, { hasText: 'bids' }).first().textContent().catch(() => '')));
    check(bidReads.every((t, i) => new RegExp(`^${counts[i]}/\\d+bids$`).test(t ?? '')), `each round reads its bids over who may answer (${bidReads.join(', ')})`);
    // Each section's count says the rows it stands over: grouped proposals count as the rows they make (Phase 5 Task 17).
    const proposedJobs = ((await page.evaluate(() => fetch('/api/jobs?status=proposed').then((r) => r.json()))) as unknown[]).length;
    const proposedRows = await page.locator('.sec-proposed .job-list > li').count();
    const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
    const want = proposedRows < proposedJobs ? `${plural(proposedRows, 'row')}, ${plural(proposedJobs, 'job')}` : plural(proposedJobs, 'job');
    const countSaid = (await page.locator('.sec-proposed .jobs-sec-count').getAttribute('aria-label')) ?? '';
    check(countSaid === want, `the Proposed count says the rows it shows (${countSaid}; ${proposedRows} rows of ${proposedJobs} jobs)`);
    // Where the jobs come from, said once at the board's foot, below the board.
    const sources = page.locator('.jobs-sources');
    const placedSources = await sources.evaluate((p) => {
      const form = document.querySelector('.post-job')!;
      const board = document.querySelector('.jobs-board')!;
      return !!(board.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(form.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING);
    }).catch(() => false);
    check(/issues labelled palimpsest/.test((await sources.textContent().catch(() => '')) ?? '') && placedSources, 'the board says where its jobs come from, after the board, with Post a job above it');
    // Post a job leads the list: under the head, above Proposed, and short enough that the lists show on a 900px window.
    const formTop = await page.evaluate(() => {
      const f = document.querySelector('.post-job')!.getBoundingClientRect();
      const sec = document.querySelector('.sec-proposed')?.getBoundingClientRect();
      const head = document.querySelector('.jobs-board')!.getBoundingClientRect();
      return { h: f.height, above: !sec || f.bottom <= sec.top + 1, listTop: sec ? sec.top : head.top };
    });
    check(formTop.above && formTop.h < 150 && formTop.listTop < 450, `Post a job sits above Proposed, compact (${Math.round(formTop.h)}px tall, lists start at ${Math.round(formTop.listTop)}px)`);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'jobs.png') });

    // The seeded rounds closed before this clock started: the next tick awards them and adds no answer, so no
    // round reads "closing" while its bids still climb (Phase 5 Task 17).
    const answers = async (id: string): Promise<number> => {
      const d = (await page.evaluate((x) => fetch(`/api/jobs/${x}`).then((r) => r.json()), id)) as { bids: unknown[]; satOut: unknown[] };
      return d.bids.length + d.satOut.length;
    };
    const seededAnswers = await Promise.all(ids.map((id) => answers(id)));
    await tick();
    const after = await Promise.all(ids.map((id) => answers(id)));
    check(after.every((n, i) => n <= seededAnswers[i]), `a round past its close takes no more answers (${seededAnswers.join(', ')} then ${after.join(', ')})`);
    check(await within(page, 4000, async () => (await page.locator('.sec-bidding .round-clock[aria-label="closing"]').count()) === 0), 'and is awarded, so no round on the board reads closing');

    // The running job's progress words change with its counts.
    const running = page.locator('.sec-running .job-row[data-status="running"] .os-readouts').first();
    const said = (await running.textContent().catch(() => null)) ?? '';
    check(/\d+\s*tool calls?/.test(said), `the running job says its progress from real counts (${said})`);
    check((await page.locator('.sec-running .job-row[data-status="running"] .job-stages').count()) >= 1, 'a running job carries its stage strip');
    await tick();
    await tick();
    await tick();
    const moved = await within(page, 4000, async () => ((await running.textContent()) ?? '') !== said);
    check(moved, `the running job's progress text changes live (${said} then ${await running.textContent().catch(() => '')})`);

    // The proposed harness job: Accept, and the next tick opens its round under Bidding.
    // The same proposal on several repos stands as one row with a line per repo.
    const proposals = (await page.evaluate(() => fetch('/api/jobs?status=proposed').then((r) => r.json()))) as Array<{ id: string; repo: string; title: string }>;
    const harnesses = proposals.filter((j) => j.title === 'Add a baseline test and build harness');
    const groupRow = page.locator('.sec-proposed .job-row.group');
    check(harnesses.length < 2 || ((await groupRow.count()) === 1 && (await groupRow.locator('.prop-line').count()) === harnesses.length), `identical proposals stand as one row naming each repo (${harnesses.length} proposals, ${await groupRow.locator('.prop-line').count()} lines)`);
    const harness = harnesses.find((j) => j.repo === 'lantern/assay-kit')?.id ?? null;
    const proposed = page.locator(`.sec-proposed [data-job="${harness}"]`);
    const proposedTitle = harnesses.length > 1 ? await groupRow.locator('.job-title').textContent() : await proposed.locator('.job-title').textContent();
    check(!!harness && (await proposed.count()) === 1 && proposedTitle === 'Add a baseline test and build harness', 'the harness job waits under Proposed');
    if (harness) mean('POST', `/api/jobs/${encodeURIComponent(harness)}/accept`);
    await proposed.locator('.job-accept').click();
    const accepted = await within(page, 4000, async () => (await page.locator(`.sec-bidding .job-row[data-job="${harness}"]`).count()) === 1);
    check(accepted, 'Accept moves the harness job under Bidding');
    await tick();
    const roundOpen = await within(page, 4000, async () => (await page.locator(`.sec-bidding .job-row[data-job="${harness}"]`).getAttribute('data-status')) === 'bidding');
    check(roundOpen, 'and its round opens on the next tick');

    // A bid arrives live on the open round, inside its window.
    const bidRows = page.locator(`.job-row[data-job="${harness}"] .bid-ladder li[data-bid]`);
    const bidsOf = async (): Promise<number> => ((await page.evaluate((x) => fetch(`/api/jobs/${x}`).then((r) => r.json()), harness)) as { bids: unknown[] }).bids.length;
    await within(page, 3000, async () => (await bidRows.count()) === (await bidsOf()));
    const was = await bidRows.count();
    // Review Focus 2: the pointer on the harness's row and the keyboard on its Withdraw while a bid lands. The row
    // keeps the lock (the row marked active and the locked pin), and focus stays on the very same key.
    const harnessRow = page.locator(`.job-row[data-job="${harness}"]`);
    await harnessRow.locator('.job-head').hover();
    await harnessRow.locator('.job-withdraw-btn').focus();
    await page.waitForTimeout(300);
    const lockOf = (): Promise<{ row: string | null; pin: string | null }> =>
      page.evaluate(() => ({ row: document.querySelector<HTMLElement>('.sheet.jobs .is-active')?.dataset.target ?? null, pin: document.querySelector<HTMLElement>('.os-pins:not([hidden]) .os-pin.locked')?.dataset.at ?? null }));
    const lockWas = await lockOf();
    await page.evaluate(() => {
      (window as unknown as { __jobsFocus: Element | null }).__jobsFocus = document.activeElement;
    });
    check(lockWas.row === harness, `the hovered round holds the lock (${lockWas.row}, pin ${lockWas.pin})`);
    let grew = false;
    for (let i = 0; harness && i < 5 && !grew; i++) {
      await tick();
      grew = (await bidsOf()) > was;
    }
    const arrived = grew && (await within(page, 4000, async () => (await bidRows.count()) > was));
    check(arrived, `a bid arrives on the board without a reload (${was} then ${await bidRows.count()})`);
    check((await page.locator('.bid-ladder li.fresh').count()) >= 1, 'the new bid sweeps in, marked');
    const lockNow = await lockOf();
    check(lockNow.row === lockWas.row && lockNow.pin === lockWas.pin, `a bid landing under the pointer leaves the lock where it was (${JSON.stringify(lockWas)} then ${JSON.stringify(lockNow)})`);
    check(await page.evaluate(() => document.activeElement === (window as unknown as { __jobsFocus: Element | null }).__jobsFocus && document.activeElement?.classList.contains('job-withdraw-btn') === true), 'and keyboard focus stays on the same key');
    await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
    await page.locator('.sec-bidding').first().screenshot({ path: join(shots, 'jobs-bidding.png') });

    // A wheel scroll under a still pointer (stage 4 final review I2): the rows move and the pointer does not. The lock
    // leaves the row that scrolled away, onto the row now under the pointer, or off it when that row cannot be placed.
    {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const board = page.locator('.sheet.jobs .sheet-body');
      await board.evaluate((e) => e.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForTimeout(200);
      const rowA = page.locator('.sheet.jobs .sheet-body [data-target]').first();
      const boxA = await rowA.boundingBox();
      const idA = await rowA.getAttribute('data-target');
      const aimAt = boxA ? { x: boxA.x + Math.min(boxA.width / 2, 200), y: boxA.y + Math.min(boxA.height / 2, 24) } : null;
      if (aimAt) {
        await page.mouse.move(aimAt.x - 6, aimAt.y);
        await page.mouse.move(aimAt.x, aimAt.y);
      }
      await page.waitForTimeout(250);
      const activeRow = (): Promise<string | null> => page.evaluate(() => document.querySelector<HTMLElement>('.sheet.jobs .sheet-body .is-active')?.dataset.target ?? null);
      const before = await activeRow();
      check(!!aimAt && before === idA, `the hovered first row holds the lock before the scroll (${idA}, lock ${before})`);
      const top0 = await board.evaluate((e) => e.scrollTop);
      await page.mouse.wheel(0, 360);
      await within(page, 2000, async () => (await board.evaluate((e) => e.scrollTop)) > top0);
      // Chromium sends its over and out events once the scroll settles.
      await page.waitForTimeout(400);
      const top1 = await board.evaluate((e) => e.scrollTop);
      const under = aimAt
        ? await page.evaluate(({ x, y }) => {
            const r = document.elementFromPoint(x, y)?.closest<HTMLElement>('.sheet.jobs .sheet-body [data-target]');
            return r?.dataset.target ?? null;
          }, aimAt)
        : null;
      const after = await activeRow();
      check(top1 > top0, `the wheel scrolls the board (${top0} then ${top1})`);
      check(under !== idA && after !== idA, `after a wheel scroll the lock leaves the row that scrolled away (${idA}, lock now ${after}, under the pointer ${under})`);
      check(under === null || after === under, `and follows the row now under the pointer (${under}, lock ${after})`);
      await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
      await board.evaluate((e) => e.scrollTo({ top: 0, behavior: 'instant' }));
    }

    // Post a job: it appears under Bidding, its title shown as plain text however it was written.
    await page.locator('.post-job').scrollIntoViewIfNeeded();
    await page.locator('.post-repo').selectOption('lantern/assay-kit');
    const hostile = 'Name the custody columns ‮in the header <img src=x onerror="window.__pwned=1">';
    await page.locator('.post-input[name="title"]').fill(hostile);
    await page.locator('.post-input[name="body"]').fill('The export header should name `assay/custody/export.py` columns.');
    await page.locator('.post-tier[data-tier="low"]').click();
    check(((await page.locator('.post-submit .os-sum').textContent()) ?? '') === '20 cr', `Post carries the chosen tier's sum (${await page.locator('.post-submit .os-sum').textContent().catch(() => '')})`);
    await page.screenshot({ path: join(shots, 'jobs-post.png') });
    mean('POST', '/api/jobs', { repo: 'lantern/assay-kit', title: hostile, body: 'The export header should name `assay/custody/export.py` columns.', tier: 'low' });
    await page.locator('.post-submit').click();
    const postedOk = await within(page, 4000, async () => /^Posted\./.test((await page.locator('.post-said').textContent()) ?? ''));
    check(postedOk, `Post a job answers (${await page.locator('.post-said').textContent()})`);
    const mine = page.locator('.sec-bidding .job-row', { hasText: 'Name the custody columns' });
    check((await mine.count()) === 1, 'the posted job appears under Bidding');
    await tick();
    const mineOpen = await within(page, 4000, async () => (await mine.getAttribute('data-status')) === 'bidding');
    check(mineOpen, 'and takes bids on the next tick');
    const title = (await mine.locator('.job-title').textContent()) ?? '';
    check(!title.includes('‮') && (await mine.locator('img').count()) === 0 && (await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)) === undefined, `text from outside shows only as cleaned text (${title})`);
    check((await mine.locator('.os-readout').first().textContent())?.trim() === '20cr', `a low tier job is worth 20 credits (${await mine.locator('.os-readout').first().textContent()})`);

    // A refusal shows the engine's reason plainly, and every write carries the header.
    const withdrawUrl = '**/api/jobs/*/withdraw';
    let header = '';
    await page.route(withdrawUrl, async (route) => {
      header = route.request().headers()['x-palimpsest'] ?? '';
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'the job moved on; look again' }) });
    });
    const mineId = (await mine.getAttribute('data-job')) ?? '';
    await mine.locator('.job-withdraw-btn').click();
    const ask = { yes: await mine.locator('.job-yes').getAttribute('data-weight'), no: await mine.locator('.job-no').getAttribute('data-weight') };
    check(ask.yes === 'decide' && ask.no === 'look', `Withdraw asks once more: yes at decide, Keep it at look (${ask.yes}, ${ask.no})`);
    mean('POST', `/api/jobs/${encodeURIComponent(mineId)}/withdraw`);
    await mine.locator('.job-yes').click();
    refusals++;
    const refused = await within(page, 4000, async () => ((await mine.locator('.job-error').textContent()) ?? '') === 'Withdraw refused: the job moved on; look again');
    check(refused, `a refused withdraw says why (${await mine.locator('.job-error').textContent().catch(() => '')})`);
    check(header === '1', 'the withdraw went to the engine with x-palimpsest: 1');
    await page.unroute(withdrawUrl);
    // And a real withdraw takes it off the board.
    await mine.locator('.job-withdraw-btn').click();
    mean('POST', `/api/jobs/${encodeURIComponent(mineId)}/withdraw`);
    await mine.locator('.job-yes').click();
    const gone = await within(page, 4000, async () => (await page.locator('.job-row', { hasText: 'Name the custody columns' }).count()) === 0);
    check(gone, 'a withdrawn job leaves the board');

    // Every key on the board in its weight, by consequence (Task 5's table), and money on the key that spends it.
    // Plain loops inside the page: the test's compiler names inner arrows with a helper the page does not have.
    const keySels = { accept: '.job-accept', dismiss: '.job-dismiss', withdraw: '.job-withdraw-btn', repoResume: '.repo-resume', tier: '.audit-line .prop-tier', post: '.post-submit', pr: '.job-pr-link', audit: '.audit-group-link', sat: '.job-satout' };
    const weights = (await page.evaluate((sels) => {
      const out: Record<string, unknown> = {};
      for (const [k, sel] of Object.entries(sels)) out[k] = [...new Set([...document.querySelectorAll<HTMLElement>(`.sheet.jobs ${sel}`)].map((e) => e.dataset.weight ?? 'none'))];
      out.acceptSums = [...document.querySelectorAll<HTMLElement>('.sheet.jobs .job-accept')].every((b) => / cr$/.test(b.querySelector('.os-sum')?.textContent ?? ''));
      return out;
    }, keySels)) as Record<keyof typeof keySels, string[]> & { acceptSums: boolean };
    const wantWeights = { accept: ['spend'], dismiss: ['decide'], withdraw: ['look'], repoResume: ['spend'], tier: ['spend'], post: ['spend'], pr: ['look'], audit: ['look'], sat: ['look'] };
    // The sit-outs' key stands only while a round with sit-outs is open; by now the seeded rounds are awarded.
    const wrong = Object.entries(wantWeights).filter(([k, v]) => !(k === 'sat' && weights.sat.length === 0) && JSON.stringify(weights[k as keyof typeof wantWeights]) !== JSON.stringify(v));
    check(wrong.length === 0 && weights.acceptSums, `every key stands in its weight, Accept carrying its sum (${wrong.map(([k]) => `${k}: ${weights[k as keyof typeof wantWeights].join('/')}`).join(', ') || 'all'})`);
    // A job's floor is pinned in the city: its pin stands on the floor, not the district, once the floor stands. The
    // engine gives a job its floor when its run passes (ship.ts sets floorId as the job goes to waiting), so a job
    // still running stands on its district; the job waiting on him has its floor, and its pin stands there.
    const floorPins = await page.evaluate(async () => {
      const jobs = (await fetch('/api/jobs').then((r) => r.json())) as Array<{ id: string; status: string; repo: string; floorId: string | null }>;
      const placed = jobs.filter((j) => j.status === 'waiting' && j.floorId);
      const running = jobs.filter((j) => ['running', 'inspecting', 'shipping', 'awarded'].includes(j.status));
      const pins = [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden]) .os-pin')];
      return {
        keys: placed.map((j) => `floor:${j.repo}#${j.floorId}`),
        runningRepos: running.filter((j) => !j.floorId).map((j) => `repo:${j.repo}`),
        all: pins.map((p) => p.dataset.at ?? ''),
        on: pins.filter((p) => p.classList.contains('on')).map((p) => p.dataset.at ?? ''),
      };
    });
    check(floorPins.keys.length > 0 && floorPins.keys.every((k) => floorPins.all.includes(k)), `a waiting job's floor carries its pin (${floorPins.keys.join(', ')} among ${floorPins.all.filter((a) => a.startsWith('floor:')).join(', ') || 'no floor pins'}; on: ${floorPins.on.filter((a) => a.startsWith('floor:')).join(', ') || 'none'})`);
    check(floorPins.runningRepos.every((k) => floorPins.all.includes(k)), `a running job with no floor yet stands on its district (${[...new Set(floorPins.runningRepos)].join(', ')})`);

    // The lower sections: waiting on him with the PR link, done today, failed, halted with Resume.
    const pr = await page.locator('.sec-waiting .job-pr-link').first().getAttribute('href').catch(() => null);
    check(!!pr && /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(pr), `a job waiting on him links its pull request (${pr})`);
    check((await page.locator('.sec-done .job-row').count()) + (await page.locator('.sec-failed .job-row').count()) >= 1, 'done and failed work stays on the board');
    const haltedRepo = page.locator('.sec-halted .halted-repo').first();
    check((await haltedRepo.count()) === 1, 'a halted repo stands under Halted with its reason');
    await page.locator('.sec-waiting').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'jobs-lower.png') });
    const which = await haltedRepo.getAttribute('data-repo');
    if (which) mean('POST', `/api/repos/${which.split('/').map(encodeURIComponent).join('/')}/resume`);
    await haltedRepo.locator('.repo-resume').click();
    const resumed = await within(page, 5000, async () => (await page.locator(`.sec-halted .halted-repo[data-repo="${which}"]`).count()) === 0);
    check(resumed, `Resume clears the halt on ${which}`);

    // The four keys the seed cannot reach as he left it (Task 5, fix round 1): Dismiss and Tier on proposals,
    // Repost on a failed job with an attempt left, Resume on a job halted on a repo that is not. Dismiss, Repost
    // and Resume act on jobs planted here in the test's own home, so the seed's proposals and failures stay as
    // the later checks expect; Tier acts on a seeded audit line and is set back once the writes are recorded.
    const { openDb } = await import('../engine/db.js');
    const { emit } = await import('../engine/events.js');
    const planted: string[] = [];
    const plant = (id: string, status: Job['status'], patch: Partial<Job>): void => {
      const at = new Date().toISOString();
      const j: Job = { id, repo: 'lantern/assay-kit', source: 'manual', issue: null, url: null, title: id, body: '', scope: [], acceptance: [], tier: 'low', value: 20, status, attempts: 0, postedAt: at, bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null, ...patch };
      openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, NULL)').run(j.id, j.repo, j.status, JSON.stringify(j));
      emit('job.changed', { job: j, from: status });
      planted.push(id);
    };
    plant('job-uitest-dismiss', 'proposed', { source: 'proposal', title: 'Planted proposal to dismiss' });
    plant('job-uitest-repost', 'failed', { attempts: 1, title: 'Planted failure to repost' });
    plant('job-uitest-resume', 'halted', { haltedFrom: 'open', haltNote: 'Planted halt to resume', title: 'Planted halt to resume' });
    const rowOf = (id: string) => page.locator(`.job-row[data-job="${id}"]`);
    const leaves = async (id: string, sec: string): Promise<boolean> => within(page, 4000, async () => (await page.locator(`.sec-${sec} .job-row[data-job="${id}"]`).count()) === 0);
    check(await within(page, 4000, async () => (await rowOf('job-uitest-dismiss').locator('.job-dismiss').count()) === 1), 'a planted proposal stands with Dismiss');
    mean('POST', '/api/jobs/job-uitest-dismiss/dismiss');
    // Dec 2: the engine's answer held back for two seconds; the row leaves at the press, long before it lands.
    {
      const { job: storedJob } = await import('../engine/market/jobs.js');
      const path = '**/api/jobs/job-uitest-dismiss/dismiss';
      let release: () => void = () => {};
      const held = new Promise<void>((res) => {
        release = res;
      });
      await page.route(path, async (r) => {
        await held;
        await r.continue();
      });
      const counted = async (): Promise<string> => (await page.locator('.sec-proposed .jobs-sec-count').getAttribute('aria-label')) ?? '';
      const countBefore = await counted();
      const t0 = Date.now();
      await rowOf('job-uitest-dismiss').locator('.job-dismiss').click();
      const gone = await within(page, 1000, async () => (await page.locator('.sec-proposed .job-row[data-job="job-uitest-dismiss"]').count()) === 0);
      const ms = Date.now() - t0;
      check(gone && ms < 1000, `Dismiss takes the proposal off the board at the press, the engine not yet answered (${ms} ms)`);
      check(storedJob('job-uitest-dismiss')?.status === 'proposed', 'while the job is still proposed in the engine (the answer is held)');
      check((await counted()) !== countBefore, `and the Proposed count follows the rows (${countBefore} to ${await counted()})`);
      release();
      check(await within(page, 4000, async () => storedJob('job-uitest-dismiss')?.status === 'withdrawn'), 'once the engine answers, the job is withdrawn by him');
      await page.waitForTimeout(400);
      check(await leaves('job-uitest-dismiss', 'proposed'), 'and the proposal stays off the board');
      await page.unroute(path);
    }
    check(await within(page, 4000, async () => (await rowOf('job-uitest-repost').locator('.job-repost').count()) === 1), 'a failed job with an attempt left offers Repost');
    check((await rowOf('job-uitest-repost').locator('.job-repost').getAttribute('data-weight')) === 'spend' && ((await rowOf('job-uitest-repost').locator('.job-repost .os-sum').textContent()) ?? '') === '20 cr', 'Repost spends, carrying the job\'s worth');
    mean('POST', '/api/jobs/job-uitest-repost/repost');
    await rowOf('job-uitest-repost').locator('.job-repost').click();
    check(await leaves('job-uitest-repost', 'failed'), 'Repost puts it back up for bids');
    check(await within(page, 4000, async () => (await rowOf('job-uitest-resume').locator('.job-resume').count()) === 1), 'a job halted on a running repo offers Resume');
    check((await rowOf('job-uitest-resume').locator('.job-resume').getAttribute('data-weight')) === 'spend', 'Resume spends');
    mean('POST', '/api/jobs/job-uitest-resume/resume');
    await rowOf('job-uitest-resume').locator('.job-resume').click();
    check(await leaves('job-uitest-resume', 'halted'), 'Resume puts the halted job back');
    // Tier on an audit line: the first line that is not low, set to low, so the PATCH the contract holds is the same
    // every run (the seed's lines are not always in one order).
    const lineIds = await page.locator('.sec-proposed .audit-group .prop-line[data-job]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.job ?? ''));
    const tierOf = async (x: string): Promise<Job['tier']> => ((await page.evaluate((y) => fetch(`/api/jobs/${encodeURIComponent(y)}`).then((r) => r.json()), x)) as { job: Job }).job.tier;
    let lineId = '';
    let lineTier: Job['tier'] | null = null;
    for (const x of lineIds) {
      const t = await tierOf(x);
      if (t !== 'low') {
        lineId = x;
        lineTier = t;
        break;
      }
    }
    const line = page.locator(`.sec-proposed .audit-group .prop-line[data-job="${lineId}"]`);
    check(!!lineId && !!lineTier, `an audit line above low stands on the board (${lineId}, ${lineTier})`);
    if (lineId && lineTier) {
      const to = 'low';
      mean('PATCH', `/api/jobs/${encodeURIComponent(lineId)}`, { tier: to });
      await line.locator(`.prop-tier-choice[data-tier="${to}"]`).click();
      const moved = await within(page, 4000, async () => ((await page.evaluate((x) => fetch(`/api/jobs/${encodeURIComponent(x)}`).then((r) => r.json()), lineId)) as { job: Job }).job.tier === to);
      check(moved, `Tier on an audit line changes the proposal's tier (${lineTier} to ${to})`);
    }
    restore = async () => {
      // After the writes are recorded: the seeded line's tier back, the planted jobs off the board for the later checks.
      if (lineId && lineTier) await page.evaluate(([x, t]) => fetch(`/api/jobs/${encodeURIComponent(x)}`, { method: 'PATCH', headers: { 'x-palimpsest': '1', 'content-type': 'application/json' }, body: JSON.stringify({ tier: t }) }), [lineId, lineTier] as const);
      // The dismissed proposal is already off the board (withdrawn by him); the reposted and resumed jobs are open.
      for (const id of planted.filter((x) => x !== 'job-uitest-dismiss')) await page.evaluate((x) => fetch(`/api/jobs/${encodeURIComponent(x)}/withdraw`, { method: 'POST', headers: { 'x-palimpsest': '1' } }), id);
    };

    // Filter by repo: in the head, which folds while the list is scrolled, so the list goes back to its top first.
    await page.locator('.sheet.jobs .sheet-body').evaluate((b) => {
      b.scrollTop = 0;
    });
    await page.waitForTimeout(400);
    await page.locator('.jobs-filter [data-repo="hoshi/kumo"]').click();
    await page.waitForTimeout(200);
    const onlyKumo = await page.locator('.job-row[data-job]').evaluateAll((els) => els.every((e) => e.querySelector('.job-repo')?.textContent === 'kumo'));
    check(onlyKumo && (await page.locator('.job-row[data-job]').count()) > 0, 'the filter shows one repo’s jobs');
    await page.locator('.jobs-filter [data-repo=""]').click();

    // A job's title opens its own page (Task 37), and the trail leads back to the board.
    await page.locator(`.job-row[data-job="${ids[0]}"] .job-title`).click();
    const opened2 = await within(page, 4000, async () => (await page.evaluate(() => location.hash)) === `#/jobs/${ids[0]}` && (await page.locator('.sheet.jobpage:not([hidden]) .sheet-title').textContent()) !== '');
    check(opened2, 'a job’s title opens its own page');
    await page.locator('.jobpage .detail-trail-link', { hasText: 'Jobs' }).click();
    check(await within(page, 3000, async () => (await page.evaluate(() => location.hash)) === '#/jobs'), 'the page’s trail leads back to the board');
    check((await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)) === true, 'nothing on the board reloaded the page');
    await page.keyboard.press('Escape');
    check(await within(page, 3000, async () => (await page.evaluate(() => document.body.dataset.route)) === 'city'), 'Escape returns to the city');

    // The writes: what was meant, and the contract the rebuild must keep (the filter, the links and Keep it send none).
    await page.waitForTimeout(300);
    recorder.stop();
    const made = recorder.calls;
    check(JSON.stringify(made) === JSON.stringify(meant), `every click made exactly its write, in order (${made.map((c) => `${c.method} ${c.path}`).join(', ')})`);
    const shape = made.map(jobsCallShape);
    writeFileSync(join(shots, 'jobs-act-calls.json'), `${JSON.stringify(shape, null, 2)}\n`);
    if (!existsSync(JOBS_ACT_CALLS) || process.env.JOBS_ACT_CALLS === 'record') {
      mkdirSync(dirname(JOBS_ACT_CALLS), { recursive: true });
      writeFileSync(JOBS_ACT_CALLS, `${JSON.stringify(shape, null, 2)}\n`);
      check(made.length > 0, `the board's writes are recorded as the contract (${JOBS_ACT_CALLS})`);
    } else {
      const want = JSON.parse(readFileSync(JOBS_ACT_CALLS, 'utf8')) as JobsCall[];
      check(JSON.stringify(shape) === JSON.stringify(want), `the board's writes are main's contract (${shape.length} against ${want.length})`);
    }
    await restore?.();
    restore = null;

    // Dec 2: a dismissal that never reaches the engine puts the proposal back on the board, with a plain reason.
    {
      const { openDb } = await import('../engine/db.js');
      const { emit } = await import('../engine/events.js');
      const { job: storedJob } = await import('../engine/market/jobs.js');
      const id = 'job-uitest-dismiss-fails';
      const at = new Date().toISOString();
      const j: Job = { id, repo: 'lantern/assay-kit', source: 'proposal', issue: null, url: null, title: 'Planted proposal whose dismissal fails', body: '', scope: [], acceptance: [], tier: 'low', value: 20, status: 'proposed', attempts: 0, postedAt: at, bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null };
      openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, NULL)').run(j.id, j.repo, j.status, JSON.stringify(j));
      await page.locator('.runhead a[data-route="jobs"]').click();
      emit('job.changed', { job: j, from: 'proposed' });
      const row = page.locator(`.sec-proposed .job-row[data-job="${id}"]`);
      check(await within(page, 4000, async () => (await row.locator('.job-dismiss').count()) === 1), 'a planted proposal stands with Dismiss again');
      const path = `**/api/jobs/${id}/dismiss`;
      await page.route(path, (r) => r.abort('connectionrefused'));
      abortsExpected(true);
      await row.locator('.job-dismiss').click();
      const back = await within(page, 3000, async () => /^Dismiss failed: the engine did not answer/.test(((await row.locator('.job-error').textContent().catch(() => '')) ?? '').trim()));
      check(back && (await row.count()) === 1, `a dismissal that fails puts the proposal back with a plain reason (${((await row.locator('.job-error').textContent().catch(() => '')) ?? '').trim()})`);
      check(storedJob(id)?.status === 'proposed', 'and the job is still proposed');
      await page.unroute(path);
      abortsExpected(false);
      await page.evaluate((x) => fetch(`/api/jobs/${encodeURIComponent(x)}/dismiss`, { method: 'POST', headers: { 'x-palimpsest': '1' } }), id);
      await page.keyboard.press('Escape');
      await within(page, 3000, async () => (await page.evaluate(() => document.body.dataset.route)) === 'city');
    }
    // Rounds close by their time now, so this board's ticks award rounds a later check's clock would start runs
    // for, beside runs those checks watch (a second site on kumo beside Ola's waiting run). Withdrawn here, as he
    // could, so the later checks find the runs where the seed left them.
    await withdrawAwardedSince(page, started);

    // Dec 2 evening ask A: with thirty repos on the board, the filter stays one row that scrolls sideways inside the
    // head, the picked repo scrolled into view, the arrow keys still moving the pick. The repos are answered by a
    // route over GET /api/repos alone, after the contract above was recorded, so nothing is written.
    const STRIP = 30;
    const reposUrl = (u: URL): boolean => u.pathname === '/api/repos';
    await page.route(reposUrl, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const real = (await (await route.fetch()).json()) as Array<Record<string, unknown>>;
      const like = real.find((r) => r.connected) ?? real[0];
      const extra = Array.from({ length: STRIP }, (_, i) => ({ ...like, fullName: `strip-test/repo-${String(i).padStart(2, '0')}`, connected: true, market: true, halted: false }));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([...real, ...extra]) });
    });
    try {
      await page.evaluate(() => {
        location.hash = '#/';
      });
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        location.hash = '#/jobs';
      });
      const many = await within(page, 8000, async () => (await page.locator('.jobs-filter .os-radio').count()) > STRIP);
      check(many, `the filter holds ${STRIP} more repos (${await page.locator('.jobs-filter .os-radio').count()} segments)`);
      const stripOf = (): Promise<{ rows: number; scroll: number; client: number; left: number; overflow: string; head: number; inView: boolean; beside: boolean }> =>
        page.locator('.jobs-filter').evaluate((f) => {
          const row = f.querySelector<HTMLElement>('.os-radios-row')!;
          const segs = [...row.querySelectorAll<HTMLElement>('.os-radio')];
          const on = row.querySelector<HTMLElement>('.os-radio[aria-checked="true"]')!;
          const r = row.getBoundingClientRect();
          const b = on.getBoundingClientRect();
          const head = f.closest('.sheet-head')!.getBoundingClientRect();
          return {
            rows: new Set(segs.map((s) => Math.round(s.getBoundingClientRect().top))).size,
            scroll: row.scrollWidth,
            client: row.clientWidth,
            left: Math.round(row.scrollLeft),
            overflow: getComputedStyle(row).overflowX,
            head: Math.round(r.right - head.right),
            inView: b.left >= r.left - 1 && b.right <= r.right + 1,
            beside: ((l) => (l.top + l.bottom) / 2 > r.top && (l.top + l.bottom) / 2 < r.bottom)(f.querySelector<HTMLElement>('.os-radios-label')!.getBoundingClientRect()),
          };
        });
      const s0 = await stripOf();
      check(s0.rows === 1 && s0.overflow === 'auto' && s0.scroll > s0.client && s0.head <= 0 && s0.beside, `the repos stand on one row, beside its label, that scrolls sideways inside the head (${JSON.stringify(s0)})`);
      // The last repo picked by End from the focused pick: it comes into view, the strip alone moving.
      const pageScroll = await page.evaluate(() => document.scrollingElement?.scrollLeft ?? 0);
      await page.locator('.jobs-filter .os-radio[aria-checked="true"]').focus();
      await page.keyboard.press('End');
      await page.waitForTimeout(250);
      const s1 = await stripOf();
      const last = await page.locator('.jobs-filter .os-radio[aria-checked="true"]').getAttribute('data-repo');
      check(last === `strip-test/repo-${String(STRIP - 1).padStart(2, '0')}` && s1.inView && s1.left > 0, `End picks the last repo and scrolls it into view (${last}, ${JSON.stringify(s1)})`);
      check((await page.evaluate(() => document.scrollingElement?.scrollLeft ?? 0)) === pageScroll, 'the strip scrolls, never the page');
      // A vertical wheel over the strip moves it sideways.
      await page.keyboard.press('Home');
      await page.waitForTimeout(250);
      const box = await page.locator('.jobs-filter .os-radios-row').boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 240);
        await page.waitForTimeout(200);
      }
      const s2 = await stripOf();
      check(s2.left > 0, `a wheel over the strip scrolls it sideways (${s2.left}px)`);
      await page.screenshot({ path: join(shots, 'jobs-filter-strip.png') });
      await page.locator('.jobs-filter [data-repo=""]').click();
    } finally {
      await page.unroute(reposUrl);
      // Back over the city, so the board reads the real repos when it next opens.
      await page.evaluate(() => {
        location.hash = '#/';
      });
      await page.waitForTimeout(400);
    }
  } finally {
    recorder.stop();
    await restore?.().catch(() => {});
    clock.stop();
    if (before) await page.setViewportSize(before);
  }
  return refusals;
}
