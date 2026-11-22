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
export async function jobBoardChecks(page: Page, check: Check, shots: string): Promise<number> {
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
    check((await page.locator('.sheet-title', { hasText: 'Job board' }).count()) === 1, 'the board is titled Job board');
    check((await page.evaluate(() => location.hash)) === '#/jobs', 'at #/jobs');

    // Each round's bids as a ruled list, the same bids the engine holds.
    const rows = page.locator('.sec-bidding .job-row[data-status="bidding"]');
    const ids = await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.job!));
    const counts = await Promise.all(ids.map((id) => page.evaluate((x) => fetch(`/api/jobs/${x}`).then((r) => r.json()).then((d: { bids: unknown[] }) => d.bids.length), id) as Promise<number>));
    const shown = await Promise.all(ids.map((id) => page.locator(`.job-row[data-job="${id}"] .bids tbody tr[data-bid]`).count()));
    check(JSON.stringify(shown) === JSON.stringify(counts) && counts.every((n) => n > 0), `each round lists its bids (${shown.join(', ')} of ${counts.join(', ')})`);
    const head = await page.locator('.sec-bidding .bids').first().locator('th').allTextContents();
    check(head.join('|') === "Firm|Agent|Price|Confidence|City's estimate|EV", `the bid columns read firm, agent, price, confidence, the city's estimate, EV (${head.join(', ')})`);
    check((await page.locator('.sec-bidding .sat-out li').count()) >= 1, 'an agent that sat out is named with its reason');
    const sat = (await page.locator('.sec-bidding .sat-out li').first().textContent()) ?? '';
    check(/ of .+ sat out: no slot before the window closed/.test(sat), `the sit-out reads plainly (${sat})`);
    const clockText = (await page.locator('.sec-bidding .round-clock').first().getAttribute('aria-label')) ?? '';
    check(/^closes in \d+:\d\d$|^closing$/.test(clockText), `each round shows its clock (${clockText})`);
    check((await page.locator('.sec-bidding .round-lamps i.bid').count()) >= counts.reduce((a, b) => a + b, 0), 'a lamp is lit for every bid');
    // Each section's count says the rows it stands over: grouped proposals count as the rows they make (Phase 5 Task 17).
    const proposedJobs = ((await page.evaluate(() => fetch('/api/jobs?status=proposed').then((r) => r.json()))) as unknown[]).length;
    const proposedRows = await page.locator('.sec-proposed .job-list > li').count();
    const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
    const want = proposedRows < proposedJobs ? `${plural(proposedRows, 'row')}, ${plural(proposedJobs, 'job')}` : plural(proposedJobs, 'job');
    const countSaid = (await page.locator('.sec-proposed .repos-sec-count').textContent()) ?? '';
    check(countSaid === want, `the Proposed count says the rows it shows (${countSaid}; ${proposedRows} rows of ${proposedJobs} jobs)`);
    // Where the jobs come from, said once at the board's foot, above the form.
    const sources = page.locator('.jobs-sources');
    const placedSources = await sources.evaluate((p) => {
      const form = document.querySelector('.post-job')!;
      const board = document.querySelector('.jobs-board')!;
      return !!(board.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(p.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING);
    }).catch(() => false);
    check(/issues labelled palimpsest/.test((await sources.textContent().catch(() => '')) ?? '') && placedSources, 'the board says where its jobs come from, between the board and Post a job');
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
    const running = page.locator('.sec-running .job-row[data-status="running"] .run-counts').first();
    const said = (await running.textContent().catch(() => null)) ?? '';
    check(/\d+ tool calls?/.test(said), `the running job says its progress from real counts (${said})`);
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
    const bidRows = page.locator(`.job-row[data-job="${harness}"] .bids tbody tr[data-bid]`);
    const bidsOf = async (): Promise<number> => ((await page.evaluate((x) => fetch(`/api/jobs/${x}`).then((r) => r.json()), harness)) as { bids: unknown[] }).bids.length;
    await within(page, 3000, async () => (await bidRows.count()) === (await bidsOf()));
    const was = await bidRows.count();
    let grew = false;
    for (let i = 0; harness && i < 5 && !grew; i++) {
      await tick();
      grew = (await bidsOf()) > was;
    }
    const arrived = grew && (await within(page, 4000, async () => (await bidRows.count()) > was));
    check(arrived, `a bid arrives on the board without a reload (${was} then ${await bidRows.count()})`);
    check((await page.locator('.bids tr.fresh').count()) >= 1, 'the new bid is marked as it comes in');
    await page.locator('.sec-bidding').first().screenshot({ path: join(shots, 'jobs-bidding.png') });

    // Post a job: it appears under Bidding, its title shown as plain text however it was written.
    await page.locator('.post-job').scrollIntoViewIfNeeded();
    await page.locator('.post-repo').selectOption('lantern/assay-kit');
    const hostile = 'Name the custody columns ‮in the header <img src=x onerror="window.__pwned=1">';
    await page.locator('.post-input[name="title"]').fill(hostile);
    await page.locator('.post-input[name="body"]').fill('The export header should name `assay/custody/export.py` columns.');
    await page.locator('.post-tier[data-tier="low"]').click();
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
    check((await mine.locator('.job-value').textContent())?.trim() === '20 credits', 'a low tier job is worth 20 credits');

    // A refusal shows the engine's reason plainly, and every write carries the header.
    const withdrawUrl = '**/api/jobs/*/withdraw';
    let header = '';
    await page.route(withdrawUrl, async (route) => {
      header = route.request().headers()['x-palimpsest'] ?? '';
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'the job moved on; look again' }) });
    });
    const mineId = (await mine.getAttribute('data-job')) ?? '';
    await mine.locator('.job-withdraw-btn').click();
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
    await rowOf('job-uitest-dismiss').locator('.job-dismiss').click();
    check(await leaves('job-uitest-dismiss', 'proposed'), 'Dismiss takes the proposal off the board');
    check(await within(page, 4000, async () => (await rowOf('job-uitest-repost').locator('.job-repost').count()) === 1), 'a failed job with an attempt left offers Repost');
    mean('POST', '/api/jobs/job-uitest-repost/repost');
    await rowOf('job-uitest-repost').locator('.job-repost').click();
    check(await leaves('job-uitest-repost', 'failed'), 'Repost puts it back up for bids');
    check(await within(page, 4000, async () => (await rowOf('job-uitest-resume').locator('.job-resume').count()) === 1), 'a job halted on a running repo offers Resume');
    mean('POST', '/api/jobs/job-uitest-resume/resume');
    await rowOf('job-uitest-resume').locator('.job-resume').click();
    check(await leaves('job-uitest-resume', 'halted'), 'Resume puts the halted job back');
    // Tier on an audit line: a tier it does not have, so the PATCH goes out.
    const line = page.locator('.sec-proposed .audit-group .prop-line[data-job]').first();
    const lineId = (await line.getAttribute('data-job').catch(() => null)) ?? '';
    const lineTier = lineId ? ((await page.evaluate((x) => fetch(`/api/jobs/${encodeURIComponent(x)}`).then((r) => r.json()), lineId)) as { job: Job }).job.tier : null;
    check(!!lineId && !!lineTier, `an audit line stands on the board with its tier (${lineId}, ${lineTier})`);
    if (lineId && lineTier) {
      const to = lineTier === 'low' ? 'high' : 'low';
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

    // Filter by repo.
    await page.locator('.jobs-filter [data-repo="hoshi/kumo"]').click();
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
    // Rounds close by their time now, so this board's ticks award rounds a later check's clock would start runs
    // for, beside runs those checks watch (a second site on kumo beside Ola's waiting run). Withdrawn here, as he
    // could, so the later checks find the runs where the seed left them.
    await withdrawAwardedSince(page, started);
  } finally {
    recorder.stop();
    await restore?.().catch(() => {});
    clock.stop();
    if (before) await page.setViewportSize(before);
  }
  return refusals;
}
