/**
 * The school screen's UI checks (Phase 4 Task 30), run by tools/ui-test.ts
 * on its own engine (port UI_PORT, default 4779, a temp home) after the
 * treasury's checks, on the sample economy: seven nets with the appraiser,
 * triage and the master trusted, the master's agreement by kind with
 * harness proposals skewed, a suspended grant with the engine's sentence, a
 * voyage sailing (and advancing live), one finished and one queued, Ada
 * Quarry graduated by +0.14, and the trains. Then, on the empty home at the
 * end of the run (`schoolEmptyChecks`): seven thin nets each naming its
 * cause, no arena, 0 of 100 verified changes with the base model not
 * downloaded, the trainer not set up, and no chart drawn anywhere.
 *
 * Saves school.png, school-master.png, school-net.png, school-voyage.png
 * and school-empty.png at 1600 x 1000 for the quality rounds.
 */
import { join } from 'node:path';

import type { Browser, Locator, Page } from 'playwright';

import type { Graduate, Grant, NetCard, VoyageView, WorkKind } from '../shared/types.js';
import type { SchoolView } from '../app/src/api.js';
import { answered, holdPageContract, holdSettingsContract, pagesRecorder, type ReposCall, type SettingsCall, settingsOldFaces, settingsRecorder, settingsRed } from './ui-test-screens.js';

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

const text = async (page: Page, sel: string): Promise<string> => ((await page.locator(sel).first().textContent()) ?? '').trim();

/** A locator's first text, trimmed, or '' when it is not there within 3 s: a missing part fails its check, never throws. */
const quick = async (l: Locator): Promise<string> => ((await l.first().textContent({ timeout: 3000 }).catch(() => null)) ?? '').trim();

/** A page row's readouts as key to value ("sealed" to "0.61"). */
async function readouts(row: Locator): Promise<Record<string, string>> {
  return row
    .locator('.os-readout')
    .evaluateAll((cells) => Object.fromEntries(cells.map((c) => [(c.querySelector('.os-readout-k')?.textContent ?? '').trim(), (c.querySelector('.os-readout-v')?.textContent ?? '').trim()])))
    .catch(() => ({}));
}

/**
 * School only reads (screens redesign stage 5, Task 6): every key on it is look, so from its opening to the end
 * of its checks no request but a GET to the engine leaves it or its pages. Returns the stop, which reports what
 * left: `[]` when only GETs did.
 */
function onlyGets(page: Page): () => string[] {
  const written: string[] = [];
  const onRequest = (r: { method(): string; url(): string }): void => {
    if (r.method() !== 'GET' && /\/api\//.test(r.url())) written.push(`${r.method()} ${new URL(r.url()).pathname}`);
  };
  page.on('request', onRequest);
  return () => {
    page.off('request', onRequest);
    return written;
  };
}

/** Scrolls the sheet so `sel` stands at the top of the body, for a shot. */
async function toTop(page: Page, sel: string): Promise<void> {
  await page.locator(sel).first().evaluate((sec) => {
    const body = sec.closest('.sheet-body') as HTMLElement;
    body.scrollTop += sec.getBoundingClientRect().top - body.getBoundingClientRect().top;
  });
  await page.waitForTimeout(350);
}

/** The net map's reserved region, as laid out: its box on screen with the list at its top. */
async function regionBox(page: Page): Promise<string> {
  return page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('.sheet.school .sheet-body');
    if (body) body.scrollTop = 0;
    const r = document.querySelector<HTMLElement>('.sheet.school [data-region="netview"]')?.getBoundingClientRect();
    return r ? [r.left, r.top, r.width, r.height].map((n) => Math.round(n)).join(',') : 'none';
  });
}

/** Announces the sailing voyage's next runs as voyages.ts would, so the school redraws on a school event. */
async function advance(sailing: VoyageView, by: number): Promise<VoyageView> {
  const { voyage: stored } = await import('../engine/school/voyage-table.js');
  const { openDb } = await import('../engine/db.js');
  const { record } = await import('../engine/ledger.js');
  const { emit } = await import('../engine/events.js');
  const v = stored(sailing.id)!;
  const next: VoyageView = { ...v, runs: { ...v.runs, done: v.runs.done + by } };
  openDb().prepare('INSERT OR REPLACE INTO voyages (id, json) VALUES (?, ?)').run(next.id, JSON.stringify(next));
  const data = { voyageId: next.id, voyage: structuredClone(next), repo: next.repo ?? null };
  record('voyage.generation', data);
  emit('voyage.generation', structuredClone(data));
  return next;
}

export async function schoolChecks(page: Page, check: Check, shots: string): Promise<void> {
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const stopWatch = onlyGets(page);
  try {
    const view = await api<SchoolView>(page, '/api/school');
    const scored = view.nets.filter((n) => n.current);
    check(view.nets.length === 7 && scored.length >= 3, `the economy's school has seven nets, ${scored.length} with a version (${view.nets.map((n) => `${n.net} ${n.status}`).join(', ')})`);

    // ------------------------------------------------------------ the school, on the screens' shell (stage 5 Task 7)
    await go(page, '#/school');
    const sheet = page.locator('.sheet.school');
    const rows = sheet.locator('.net-row');
    check(await within(page, 8000, async () => (await rows.count()) === 7), `the Institute lists seven nets, the master among them (${await rows.count()})`);
    check((await sheet.getAttribute('class'))?.includes('os-panel') === true, 'the Institute stands on the screens’ panel');
    check((await page.evaluate(() => document.body.dataset.route)) === 'school', 'the route is the Institute');
    check((await page.locator('.runhead-link[data-route="school"]').getAttribute('aria-current')) === 'page', 'the running head marks School');
    check((await page.locator('.runhead-link[data-route="firms"] + .runhead-link[data-route="school"]').count()) === 1, 'School stands after Firms in the running head');
    check((await page.locator('.inspector.open').count()) === 0, 'the campus inspector does not open under the Institute');
    // The head: the title, then the figures, nets trusted of seven first.
    check((await sheet.locator('.sheet-title').textContent()) === 'Institute for Machine Judgment', 'the head is titled Institute for Machine Judgment');
    const figs = (await sheet.locator('.school-figs .os-figure').allTextContents()).map((t) => t.trim());
    check(figs.length === 5 && /^\d of 7Nets trusted$/.test(figs[0]) && /trained this week|IMJ$/i.test(figs[4]), `the head's figures: nets trusted of seven to the hours trained (${figs.join(' | ')})`);
    check(!/NaN|null|undefined/.test(figs.join(' ')), 'no figure reads NaN, null or undefined');
    // The signature: the net map in the region kept for the 3D view, directly under the head.
    const region = sheet.locator('[data-region="netview"]');
    check((await region.count()) === 1 && (await region.locator('svg.netmap').count()) === 1, 'the net map stands in the 3D view’s reserved region');
    check((await sheet.locator('.sheet-body > :not(.school-trouble)').first().getAttribute('data-region')) === 'netview', 'directly under the head, first in the list');
    check((await region.locator('.netmap-net').count()) === 6 && (await region.locator('.netmap-master').count()) === 1, 'six nets round the master');
    check((await region.locator('.netmap-feed').count()) === 6, 'each with its feed to the master');
    const lit = view.nets.filter((n) => n.net !== 'master' && n.status === 'trusted').map((n) => n.net).sort();
    const litDrawn = (await region.locator('.netmap-net.is-trusted').evaluateAll((ns) => ns.map((n) => (n as HTMLElement).dataset.net ?? ''))).sort();
    check(JSON.stringify(lit) === JSON.stringify(litDrawn), `the trusted nets are lit (${litDrawn.join(', ')})`);
    const agree = view.nets.find((n) => n.net === 'master')?.current?.agreement?.value;
    check(((await region.locator('.netmap-agree').textContent()) ?? '') === (typeof agree === 'number' ? agree.toFixed(2) : 'none'), `the master's agreement stands at its centre (${await region.locator('.netmap-agree').textContent()})`);
    // Every net with a version reads its score with the interval; every one says why behind Why.
    for (const n of view.nets) {
      const row = sheet.locator(`.net-row[data-net="${n.net}"]`);
      const reads = ((await row.locator('.os-readouts').first().textContent()) ?? '').trim();
      const line = ((await row.locator('.net-line').textContent()) ?? '').trim();
      if (n.current) check(/\d\.\d\d(Brier|Error) \d\.\d\d to \d\.\d\d/.test(reads) && new RegExp(`v${n.current.version}`).test(reads), `${n.net} reads its score with the interval and version (${reads})`);
      else check(new RegExp(`^${n.labels}/${n.needs || 40}labels`).test(reads), `${n.net} reads its labels of what it needs (${reads})`);
      if (!n.current && n.status === 'thin') check(new RegExp(`\\b${n.labels} of ${n.needs}\\b`).test(line) && line.endsWith('.') && (!n.cause || line.includes(n.cause)), `the thin ${n.net} names its cause behind Why (${line})`);
      check(line.length > 0 && !/undefined|null|NaN/.test(line), `${n.net}'s line reads (${line.slice(0, 80)})`);
    }
    const why = sheet.locator('.school-part[data-sec="nets"] .sch-why').first();
    check(!(await why.isVisible()), 'a net’s sentence waits behind Why');
    await sheet.locator('.school-part[data-sec="nets"] .school-why-key').click();
    check(await within(page, 2000, () => why.isVisible()), 'and Why shows it');
    check((await sheet.locator('.school-part[data-sec="nets"] .school-why-key').getAttribute('aria-expanded')) === 'true', 'the Why key says it is open');
    await sheet.locator('.school-part[data-sec="nets"] .school-why-key').click();
    check(await within(page, 2000, async () => !(await why.isVisible())), 'and a second press puts it away');
    check((await sheet.locator('.net-row[data-net="appraiser-pass"] .net-self').count()) === (view.nets.find((n) => n.net === 'appraiser-pass')?.selfSelected ? 1 : 0), 'the appraiser says when its rows are partly self-selected');
    // The cost head's rows leave out the runs that hit their credit cap, and it says so (Phase 5 Task 17).
    const bias = (await sheet.locator('.net-row[data-net="appraiser-cost"] .net-bias').textContent().catch(() => null)) ?? '';
    check(/credit cap/.test(bias) && /reads costs low/.test(bias) && (await sheet.locator('.net-bias').count()) === 1, `the cost head discloses its bias from the capped runs it leaves out (${bias.slice(0, 60)})`);
    // Every key on the screen is a look.
    const weights = await sheet.locator('[data-weight]').evaluateAll((ns) => [...new Set(ns.map((n) => (n as HTMLElement).dataset.weight))]);
    check(weights.length > 0 && weights.every((w) => w === 'look'), `every key on the Institute is a look (${weights.join(', ')})`);
    await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'school.png') });

    // ------------------------------------------------------------ the pins: the campus and the arenas' districts
    const pins = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden]) .os-pin')].map((p) => ({ at: p.dataset.at ?? '', quiet: p.classList.contains('quiet') })));
    const campus = await page.evaluate(() => (window as unknown as { __palimpsest?: { campus(): unknown } }).__palimpsest?.campus() ?? null);
    check(pins.every((p) => !p.quiet) && pins.every((p) => /^(campus:(dome|library|clock)|repo:|agent:)/.test(p.at)), `the Institute pins the campus, the arenas' districts and graduates' towers only (${pins.map((p) => p.at).join(', ')})`);
    if (campus) check(['campus:dome', 'campus:library', 'campus:clock'].every((a) => pins.some((p) => p.at === a)), 'the dome, the library and the clock each carry a pin');
    const masterRow = sheet.locator('.net-row[data-net="master"]');
    check((await masterRow.getAttribute('data-target')) === (campus ? 'net:master' : null), `the master's row aims at the dome when the campus stands (${await masterRow.getAttribute('data-target')})`);
    if (campus) {
      await masterRow.locator('.sch-title').hover();
      check(await within(page, 3000, async () => (await masterRow.getAttribute('class'))?.includes('is-active') === true), 'hovering the master’s row lights it');
      check(
        await within(page, 4000, async () => (await page.locator('.os-pins:not([hidden]) .os-pin[data-at="campus:dome"].locked').count()) === 1 || ((await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()) ?? '') === 'Observatory'),
        `and locks the dome's pin (${await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()})`,
      );
      const n = ((await masterRow.locator('.sch-des').textContent()) ?? '').trim();
      check(((await page.locator('.os-pins:not([hidden]) .os-lock-n').textContent()) ?? '').startsWith(n) && n.length === 2, `the lock carries the master row's number (${n})`);
      // Hovering a net on the map lights its row, through the shell's own lock.
      await region.locator('.netmap-net[data-net="triage"] .netmap-node').hover();
      check(await within(page, 3000, async () => (await sheet.locator('.net-row[data-net="triage"]').getAttribute('class'))?.includes('is-active') === true), 'hovering a net on the map lights its row');
      await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
    }

    // ------------------------------------------------------------ the master
    const master = sheet.locator('.school-part[data-sec="master"]');
    const skewed = view.agreements.find((a) => a.skewed);
    check(!!skewed, `the economy marks a kind skewed (${skewed?.kind ?? 'none'})`);
    if (skewed) {
      const row = master.locator(`.kind-row[data-kind="${skewed.kind}"]`);
      check(/You approve nearly all of these, so the master cannot show it knows better than that; this kind may never be offered\./.test((await row.textContent()) ?? ''), `the skewed kind carries its sentence (${((await row.locator('.kind-line').textContent()) ?? '').trim()})`);
      check((await row.locator('svg').count()) === 0, 'and no scale stands in for it');
    }
    const eligible = view.agreements.find((a) => a.eligible && !a.skewed && a.rate);
    if (eligible) {
      const row = master.locator(`.kind-row[data-kind="${eligible.kind}"]`);
      check(/Agreed with you on \d+ of the last \d+ decisions: \d\.\d\d, 95% interval \d\.\d\d to \d\.\d\d\. Enough for autonomy\./.test(((await row.locator('.kind-line').textContent()) ?? '').trim()), `an eligible kind reads its count and interval (${((await row.locator('.kind-line').textContent()) ?? '').trim()})`);
      check((await row.locator('svg.os-ticks').count()) === 1 && ((await row.locator('.os-agree-v').textContent()) ?? '') === `${eligible.agreed}/${eligible.rows}`, `with its run of decisions as ticks (${await row.locator('.os-agree-v').textContent()})`);
    }
    check((await master.locator('.kind-row').count()) === 6, `every kind of work has a row (${await master.locator('.kind-row').count()})`);
    const suspended = view.grants.find((g) => g.state === 'suspended');
    check(!!suspended && /autonomy needs 50 at 95%/.test(suspended.reason ?? ''), `the economy holds a suspended grant with the engine's sentence (${suspended?.reason ?? 'none'})`);
    if (suspended) {
      const row = master.locator(`.grant-row[data-kind="${suspended.kind}"][data-repo="${suspended.repo}"]`);
      check((await row.getAttribute('data-state')) === 'suspended' && /Suspended by the Institute: the master agreed with you on 44 of the last 50 merge:low decisions; autonomy needs 50 at 95%\./.test((await row.textContent()) ?? ''), `the suspended grant reads the engine's sentence (${((await row.locator('.grant-line').textContent()) ?? '').trim()})`);
      check((await row.locator('.os-agree').count()) === 1, 'with the master’s two agreement scales');
    }
    check((await master.locator('.grant-row[data-state="asked"]').count()) === view.grants.filter((g) => g.state === 'asked').length, 'the open ask is listed as asked');
    const mreads = ((await masterRow.locator('.os-readouts').first().textContent()) ?? '').trim();
    check(/\d\.\d\dBrier \d\.\d\d to \d\.\d\d/.test(mreads), `the master's row carries its Brier with the interval (${mreads})`);
    check(/Agreement \d\.\d\d, 95% interval \d\.\d\d to \d\.\d\d, on \d+ decisions/.test((await masterRow.textContent()) ?? ''), 'and its agreement with him, with the interval and n, behind Why');
    await go(page, '#/school/master');
    check(
      await within(page, 4000, async () => {
        const d = await master.evaluate((sec) => Math.abs(sec.getBoundingClientRect().top - sec.closest('.sheet-body')!.getBoundingClientRect().top));
        return d < 40;
      }),
      'the dome’s address, #/school/master, lands on the master’s section',
    );
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'school-master.png') });
    await toTop(page, '.school-part[data-sec="arenas"]');
    await page.screenshot({ path: join(shots, 'school-arenas.png') });
    await toTop(page, '.school-part[data-sec="graduates"]');
    await page.screenshot({ path: join(shots, 'school-graduates.png') });

    // ------------------------------------------------------------ arenas, voyages, graduates, training
    const arenas = sheet.locator('.school-part[data-sec="arenas"] .arena-row');
    check((await arenas.count()) === view.arenas.length && view.arenas.length >= 2, `every arena has a row (${await arenas.count()})`);
    const planted = view.arenas.find((a) => a.kind === 'planted');
    if (planted) check(new RegExp(`${planted.sealedUses}/10sealed uses`).test((await sheet.locator(`.arena-row[data-arena="${planted.id}"] .os-readouts`).textContent()) ?? ''), `the planted arena counts its sealed uses (${planted.sealedUses})`);
    const aimed = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sheet.school .arena-row[data-target]')].map((r) => r.dataset.arena ?? ''));
    const wantAt = view.arenas.filter((a) => aimed.includes(a.id)).map((a) => `repo:${a.repo}`);
    check(wantAt.length > 0 && wantAt.every((at) => pins.some((x) => x.at === at)), `an arena aims at its district's pin (${wantAt.join(', ')})`);
    // A refused arena build, as the engine records one when a build is turned away as it starts.
    {
      const { record } = await import('../engine/ledger.js');
      const { emit } = await import('../engine/events.js');
      const refusal = { repo: 'hoshi/kumo', kind: 'past' as const, reason: 'A graduation race is running; build the arena once it ends', at: new Date().toISOString() };
      record('arena.refused', refusal);
      emit('arena.refused', refusal);
      const shown = sheet.locator('.arena-refusal').first();
      check(await within(page, 8000, async () => /A graduation race is running; build the arena once it ends/.test((await shown.textContent()) ?? '')), `a refused arena build shows with its reason (${((await shown.textContent()) ?? '').trim()})`);
      check(/hoshi\/kumo/.test((await shown.textContent()) ?? '') && /past/.test((await shown.textContent()) ?? ''), 'naming the repo and the kind');
    }

    const voyages = sheet.locator('.school-part[data-sec="voyages"] .voyage-row');
    check((await voyages.count()) === view.voyages.length && view.voyages.length >= 3, `every voyage has a row (${await voyages.count()})`);
    const queued = view.voyages.find((v) => v.queued);
    check(!!queued, 'the economy holds a queued commission');
    if (queued) {
      const row = sheet.locator(`.voyage-row[data-voyage="${queued.id}"]`);
      check((await row.getAttribute('data-status')) === 'queued' && /^Queued\. Commissioned by Quickset/.test(((await row.locator('.voyage-line').textContent()) ?? '').trim()), `the commission reads as queued, not paused (${((await row.locator('.voyage-line').textContent()) ?? '').trim()})`);
      check(/queued/.test((await row.locator('.os-readouts').first().textContent()) ?? ''), 'and its state readout says queued');
    }
    const sailing = view.voyages.find((v) => v.status === 'sailing');
    check(!!sailing, 'a voyage is sailing');
    if (sailing) {
      const row = sheet.locator(`.voyage-row[data-voyage="${sailing.id}"]`);
      const line = ((await row.locator('.voyage-line').textContent()) ?? '').trim();
      // The last-run clause (34eb255) carries a clock-relative age and a rate, so it is matched by shape, and required once the voyage has a last run.
      const place = `Sailing: generation ${sailing.generation} of ${sailing.of}, ${sailing.runs.done} of ${sailing.runs.of} runs\\.`;
      const pulse = sailing.lastRunAt ? ' Last run [^.]+ ago(, about \\d+ runs an hour)?\\.' : '';
      check(new RegExp(`^${place}${pulse} A voyage spans several nights\\.$`).test(line), `the sailing voyage reads its generation and runs (${line})`);
      check(new RegExp(`${sailing.generation}/${sailing.of}generation`).test((await row.locator('.os-readouts').first().textContent()) ?? ''), 'its readouts say its generation of its generations');
      check((await row.locator('svg.os-ticks').count()) === 1, 'with its generations as a strip of ticks');
      // The engine races on: the next generation is announced as voyages.ts announces one, and the row moves with it.
      // The reserved region keeps its box through the redraw, at 1600 and at 1280 (the 3D view replaces it whole).
      const box1600 = await regionBox(page);
      const next = await advance(sailing, 23);
      check(await within(page, 8000, async () => new RegExp(`${next.runs.done}/${next.runs.of}runs`).test((await row.locator('.os-readouts').first().textContent()) ?? '') && new RegExp(`${next.runs.done} of ${next.runs.of} runs`).test((await row.locator('.voyage-line').textContent()) ?? '')), `the sailing voyage advances live (${((await row.locator('.os-readouts').first().textContent()) ?? '').trim()})`);
      check((await regionBox(page)) === box1600 && box1600 !== 'none', `the net map's region keeps its box through a school event at 1600 (${box1600})`);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(500);
      const box1280 = await regionBox(page);
      const after = await advance(next, 7);
      check(await within(page, 8000, async () => new RegExp(`${after.runs.done}/${after.runs.of}runs`).test((await row.locator('.os-readouts').first().textContent()) ?? '')), 'and advances again at 1280');
      check((await regionBox(page)) === box1280 && box1280 !== 'none', `and keeps its box at 1280 (${box1280})`);
      check((await region.locator('.netmap-net').count()) === 6, 'the map still draws its six nets at 1280');
      await page.setViewportSize(SIZE);
      await page.waitForTimeout(400);
    }
    const done = view.voyages.find((v) => v.status === 'done');
    if (done) check(/beat every seeded local agent on the sealed tasks/.test((await sheet.locator(`.voyage-row[data-voyage="${done.id}"]`).textContent()) ?? ''), 'the finished voyage carries its champion’s claim');

    const grads = sheet.locator('.school-part[data-sec="graduates"] .graduate-row');
    check((await grads.count()) === view.graduates.length && view.graduates.length === 1, `the graduate has a row (${await grads.count()})`);
    const g = view.graduates[0] as Graduate | undefined;
    if (g) {
      const row = sheet.locator(`.graduate-row[data-graduate="${g.id}"]`);
      check(/\+0\.14, 95% interval \+0\.06 to \+0\.22against its base/.test((await row.locator('.os-readouts').first().textContent()) ?? ''), `the graduate's difference carries its interval (${((await row.locator('.os-readouts').first().textContent()) ?? '').trim()})`);
      check(/Ada Quarry/.test((await row.locator('.sch-title').textContent()) ?? ''), 'and is named as the roster named it');
      check(/0\.61sealed/.test((await row.locator('.os-readouts').first().textContent()) ?? ''), 'with its sealed score');
    }
    check(/enough to train|verified changes/.test((await sheet.locator('.school-part[data-sec="graduates"] .lora-line').textContent()) ?? ''), `the LoRA counts its verified changes (${await text(page, '.school-part[data-sec="graduates"] .lora-line')})`);
    check(/is downloaded/.test((await sheet.locator('.school-part[data-sec="graduates"] .lora-base').textContent()) ?? ''), `the base model is downloaded on the economy (${await text(page, '.school-part[data-sec="graduates"] .lora-base')})`);

    const training = sheet.locator('.school-part[data-sec="training"]');
    check(/^Training (waits|may run): .+\.$/.test(await text(page, '.school-part[data-sec="training"] .gate-line')), `the gate says whether training may run (${await text(page, '.school-part[data-sec="training"] .gate-line')})`);
    check((await training.locator('.gate-row .os-range').count()) === 1, 'the gate’s hours stand as a rangefinder');
    check((await training.locator('.train-row').count()) === view.trains.length && view.trains.length > 0, `every recent train has a row (${await training.locator('.train-row').count()} of ${view.trains.length})`);
    const pausedLora = view.trains.find((t) => t.kind === 'lora' && t.status === 'paused');
    if (pausedLora) check(/A LoRA, paused: on battery\. \d+ of \d+ steps, \d+ lost to the pause, the optimizer reset\./.test((await training.locator(`.train-row[data-train="${pausedLora.id}"]`).textContent()) ?? ''), `the paused LoRA says what the pause lost (${await text(page, `.train-row[data-train="${pausedLora.id}"] .train-line`)})`);
    check(/^The trainer /.test(await text(page, '.school-part[data-sec="training"] .trainer-line')), `the trainer says where it stands (${await text(page, '.school-part[data-sec="training"] .trainer-line')})`);
    check((await sheet.locator('.sheet-body').evaluate((b) => /\b(undefined|NaN)\b/.test(b.textContent ?? ''))) === false, 'no undefined or NaN anywhere on the Institute');

    // ------------------------------------------------------------ a net's page (stage 5 Task 8: on the screens' layer)
    await go(page, '#/school/nets/appraiser-pass');
    const detail = await api<NetCard & { versions: Array<{ version: number; current: boolean; trusted: boolean }> }>(page, '/api/school/nets/appraiser-pass');
    const netPage = sheet.locator('.school-page.net-page');
    check(await within(page, 8000, async () => (await sheet.getAttribute('data-page')) === 'net' && (await sheet.locator('.sheet-title').textContent()) === 'Appraiser, pass' && (await netPage.locator('.version-row').count()) > 0), `a net's address opens its page (${await sheet.locator('.sheet-title').textContent()})`);
    check(!(await region.isVisible()), 'the net map stands only on the Institute itself');
    // The head: the trail, the net's name, then its readouts as figures.
    check(/IMJ/.test((await sheet.locator('.detail-trail').textContent()) ?? '') && /The nets/.test((await sheet.locator('.detail-trail').textContent()) ?? ''), 'with the trail back to the Institute');
    check(await sheet.locator('.detail-trail').isVisible(), 'the trail shows on a page');
    const trailFont = await sheet.locator('.detail-trail').evaluate((e) => getComputedStyle(e).fontFamily);
    check(!/Plex|Newsreader/i.test(trailFont), `the trail is set in the screens' faces (${trailFont})`);
    const netFigs = (await sheet.locator('.school-figs .os-figure').allTextContents()).map((t) => t.trim());
    check((await sheet.locator('.school-figs').isVisible()) && /^\d+\/\d+Labels$/.test(netFigs[0] ?? '') && netFigs.some((f) => /^\d\.\d\dBrier, held out$/.test(f)) && netFigs.some((f) => /^v\d+(Trusted|Not trusted)$/.test(f)), `the net's figures stand under its name (${netFigs.join(' | ')})`);
    check((await sheet.locator('.detail-sub').count()) === 0, 'no paragraph stands under the title');
    // The plate, kept: one point per version, each with its whisker, the baseline across.
    const plot = netPage.locator('svg.netplot');
    check((await plot.count()) === 1 && (await plot.locator('.netplot-point').count()) === detail.versions.length && detail.versions.length >= 2, `the net's plate carries one point per version (${await plot.locator('.netplot-point').count()} of ${detail.versions.length})`);
    check((await plot.locator('.netplot-whisker').count()) === detail.versions.length, 'each with its interval as a whisker');
    check((await plot.locator('.netplot-base').count()) >= 1, 'and the baseline ruled across it');
    for (const sel of ['.netplot-axis', '.netplot-tick-label']) {
      const style = await plot.locator(sel).first().evaluate((e) => getComputedStyle(e).fontSize);
      check(style === '11px', `${sel} is set at 11 px (${style})`);
    }
    // The versions as rows: the version, its score with the interval, trusted or not.
    const versions = netPage.locator('.school-part[data-sec="versions"] .sch-row.version-row');
    check((await versions.count()) === detail.versions.length, `every version is a row (${await versions.count()} of ${detail.versions.length})`);
    const cur = detail.versions.find((v) => v.current);
    if (cur) {
      const row = netPage.locator(`.version-row[data-version="${cur.version}"]`);
      const reads = ((await row.locator('.os-readouts').textContent()) ?? '').trim();
      check(((await row.locator('.sch-title').textContent()) ?? '').trim() === `v${cur.version}` && /^\d\.\d\dBrier \d\.\d\d to \d\.\d\d(trusted|not trusted)/.test(reads), `the current version reads its score with the interval and its trust (${reads})`);
      check((await row.locator('svg').count()) === 0, 'and no second plate: the versions\' plate above draws the intervals');
    }
    check((await netPage.locator('.version-row[data-trusted="true"]').count()) === detail.versions.filter((v) => v.trusted).length, 'the trusted versions say so');
    // The sentence waits behind Why.
    const netKey = netPage.locator('.school-part[data-sec="versions"] .school-key');
    check(!(await netKey.isVisible()) && /labels|held-out|interval/.test((await netKey.textContent()) ?? ''), `the net's sentence waits behind Why (${((await netKey.textContent()) ?? '').slice(0, 80)})`);
    await netPage.locator('.school-part[data-sec="versions"] .school-why-key').click();
    check(await within(page, 2000, () => netKey.isVisible()), 'and Why shows it');
    const pageWeights = await sheet.locator('.school-page [data-weight]').evaluateAll((ns) => [...new Set(ns.map((n) => (n as HTMLElement).dataset.weight))]);
    check(pageWeights.length > 0 && pageWeights.every((w) => w === 'look'), `every key on a page is a look (${pageWeights.join(', ')})`);
    // The pin: the observatory's dome, locked while no row is aimed at.
    const pinsAt = async () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden]) .os-pin')].map((p) => p.dataset.at ?? ''));
    const lockName = async () => ((await page.locator('.os-pins:not([hidden]) .os-lock-name').textContent()) ?? '').trim();
    if (campus) {
      check(await within(page, 4000, async () => (await pinsAt()).includes('campus:dome') && (await lockName()) === 'Observatory'), `a net's page pins the dome and locks it (${(await pinsAt()).join(', ')}; ${await lockName()})`);
      check((await pinsAt()).every((a) => a === 'campus:dome'), 'and pins nothing else');
    } else check((await pinsAt()).length === 0, 'no campus: a net’s page pins nothing');
    await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'school-net.png') });
    // The master's page: its agreement with him on the agreement scales.
    await go(page, '#/school/nets/master');
    const agreeSec = sheet.locator('.school-page .school-part[data-sec="agreement"]');
    check(await within(page, 8000, async () => (await sheet.locator('.sheet-title').textContent()) === 'Master' && (await agreeSec.count()) === 1), 'the master’s page has its agreement');
    check((await agreeSec.locator('.os-agree').count()) >= 1 && (await agreeSec.locator('.kind-row').count()) === 6, `on the agreement scales, every kind of work a row (${await agreeSec.locator('.os-agree').count()} scales, ${await agreeSec.locator('.kind-row').count()} kinds)`);
    // Back on the school, the page's trail is gone: hidden means hidden (stage 5 Task 3's finding, market.css's flex beat it).
    await go(page, '#/school');
    check(await within(page, 4000, async () => (await sheet.getAttribute('data-page')) === 'school'), 'back on the Institute');
    check(!(await sheet.locator('.detail-trail').isVisible()) && (await sheet.locator('.detail-trail').evaluate((e) => getComputedStyle(e).display)) === 'none', 'and the page’s trail does not stand over the Institute’s title');
    check((await sheet.locator('.sheet-title').textContent()) === 'Institute for Machine Judgment' && (await region.isVisible()), 'the title and the map are the Institute’s again');
    check(/^\d of 7Nets trusted$/.test(((await sheet.locator('.school-figs .os-figure').first().textContent()) ?? '').trim()), 'and the Institute’s own figures');
    // A net with one version draws no plate: the sentence stands instead.
    const one = view.nets.find((n) => n.history.length === 1 && n.current);
    if (one) {
      await go(page, `#/school/nets/${one.net}`);
      check(await within(page, 8000, async () => (await sheet.locator('.sheet-title').textContent()) !== 'Appraiser, pass' && (await sheet.locator('.school-page .version-row').count()) === 1), `a net with one version opens (${one.net})`);
      check((await sheet.locator('svg.netplot').count()) === 0 && /one version/i.test((await sheet.locator('.netplot-none').textContent()) ?? ''), `and says a plate needs two (${await text(page, '.netplot-none')})`);
    }
    // A thin net's page says why, and draws nothing: none yet.
    await go(page, '#/school/nets/taste');
    check(await within(page, 8000, async () => (await sheet.locator('.sheet-title').textContent()) === 'Taste'), 'a thin net opens its page');
    check((await sheet.locator('.school-page svg').count()) === 0 && /labels/.test((await sheet.locator('.school-page .school-part[data-sec="versions"] .school-key').textContent()) ?? ''), `with its counts and cause behind Why, no plate (${await text(page, '.school-page .school-part[data-sec="versions"] .school-key')})`);
    check(((await sheet.locator('.school-page .school-part[data-sec="versions"] .school-sec-count').textContent()) ?? '').trim() === 'none yet' && (await sheet.locator('.school-page .school-empty').count()) === 1, 'its versions say none yet');

    // ------------------------------------------------------------ a voyage's page
    if (sailing) {
      await go(page, `#/school/voyages/${sailing.id}`);
      const vp = sheet.locator('.school-page.voyage-page');
      const gens = vp.locator('.school-part[data-sec="generations"] .sch-row.gen-row');
      check(await within(page, 8000, async () => (await sheet.getAttribute('data-page')) === 'voyage' && (await gens.count()) >= 2), `the sailing voyage's page lists its generations as rows (${await gens.count()})`);
      check((await vp.locator('.gen-row[data-generation="1"] .genome-row').count()) === 4, 'generation 1 is the four seeded local agents');
      check((await vp.locator('.gen-row svg.os-ticks').count()) === (await gens.count()), 'each generation with its ticks');
      check((await vp.locator('.genome-row[data-scored="false"]').count()) > 0 && /racing now/.test((await vp.locator('.genome-row[data-scored="false"]').first().textContent()) ?? ''), 'the generation racing now says so instead of a number');
      check(/Sailing: generation/.test((await vp.locator('.school-part[data-sec="generations"] .school-key').textContent()) ?? ''), 'its line waits behind Why');
      const vf = (await sheet.locator('.school-figs .os-figure').allTextContents()).map((t) => t.trim());
      check(vf.some((f) => /^\d+\/\d+Generation$/.test(f)) && vf.some((f) => /^\d+\.\d\dCredits$/.test(f)), `its figures: generation, runs, champion, credits, state (${vf.join(' | ')})`);
      const arenaRow = vp.locator('.school-part[data-sec="arena"] .arena-row');
      check((await arenaRow.count()) === 1 && (await vp.locator('.school-part[data-sec="arena"] .cost-row').count()) === 1, 'the arena and the cost as rows');
      if (campus) check(await within(page, 4000, async () => (await pinsAt()).includes('campus:library') && (await lockName()) === 'Library'), `a voyage's page pins the library and locks it (${(await pinsAt()).join(', ')}; ${await lockName()})`);
      const arenaAim = await arenaRow.getAttribute('data-target');
      if (arenaAim) {
        check((await pinsAt()).some((a) => a.startsWith('repo:')), 'and the arena’s district');
        await arenaRow.locator('.sch-title').hover();
        check(await within(page, 3000, async () => (await arenaRow.getAttribute('class'))?.includes('is-active') === true), 'hovering the arena’s row moves the lock to its district');
      }
      check((await pinsAt()).every((a) => /^(campus:library|repo:)/.test(a)), `and pins nothing else (${(await pinsAt()).join(', ')})`);
      await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'school-voyage.png') });
    }
    if (done) {
      await go(page, `#/school/voyages/${done.id}`);
      check(await within(page, 8000, async () => (await sheet.locator('.school-page .champion-row').count()) === 1), 'the finished voyage shows its champion');
      check((await sheet.locator('.school-page .vslocal-row').count()) === (done.vsLocal?.length ?? 0) && (done.vsLocal?.length ?? 0) > 0, `against each seeded local agent (${await sheet.locator('.school-page .vslocal-row').count()})`);
      check((await sheet.locator('svg.genplot').count()) === 1 && (await sheet.locator('svg.genplot .genplot-point').count()) === done.of, 'with the best of each generation as a plate');
    }

    // ------------------------------------------------------------ a graduate's page
    if (g) {
      await go(page, `#/school/graduates/${g.id}`);
      const gp = sheet.locator('.school-page.graduate-page');
      check(await within(page, 8000, async () => (await sheet.getAttribute('data-page')) === 'graduate' && (await sheet.locator('.sheet-title').textContent()) === 'Ada Quarry' && (await gp.count()) === 1), `the graduate's page is named for the agent (${await sheet.locator('.sheet-title').textContent()})`);
      const sealedSec = gp.locator('.school-part[data-sec="sealed"]');
      check(((await sealedSec.locator('.school-sec-count').textContent()) ?? '').trim() === '15 sealed tasks', `the sealed race counts its tasks (${await sealedSec.locator('.school-sec-count').textContent()})`);
      const its = ((await sealedSec.locator('.sealed-row[data-who="graduate"] .os-readouts').textContent()) ?? '').trim();
      const base = ((await sealedSec.locator('.sealed-row[data-who="base"] .os-readouts').textContent()) ?? '').trim();
      check(/^0\.610\.52 to 0\.70/.test(its) && /^0\.470\.38 to 0\.56/.test(base), `its sealed score stands against the base's (${its} | ${base})`);
      check((await sealedSec.locator('.sealed-row[data-who="graduate"] svg.ciplate').count()) === 1, 'the two intervals on one plate');
      check((await gp.locator('.school-part[data-sec="lineage"] .lineage-row a[href="#/agents/grad-qwen25c7-1"]').count()) === 1, 'and its lineage links to the agent it became');
      const gf = (await sheet.locator('.school-figs .os-figure').allTextContents()).map((t) => t.trim());
      check(gf[0] === '0.61Sealed' && gf[2] === '+0.14Against its base', `its figures (${gf.join(' | ')})`);
      await within(page, 4000, async () => (await pinsAt()).length > 0);
      const at = await pinsAt();
      check(campus ? at.length === 1 && (at[0] === `agent:${g.agentId}` || at[0] === 'campus:library') : at.every((a) => a === `agent:${g.agentId}`), `a graduate's page pins its agent's tower, else the library (${at.join(', ') || 'none'})`);
    }
    const written = stopWatch();
    check(written.length === 0, `School and its pages send only GETs (${written.join(', ') || 'none other'})`);
    await go(page, '#/');
    await within(page, 4000, async () => (await page.evaluate(() => document.body.dataset.route)) === 'city');
  } finally {
    stopWatch();
    if (before) await page.setViewportSize(before);
  }
}

/**
 * The school on a fresh home with no repos (the economy's is never empty):
 * every net thin with its cause, no arena, no voyage, no graduate, the base
 * model not downloaded, the trainer not set up, and no chart anywhere but the
 * net map, which draws its seven nodes thin. No campus plot: no campus pin.
 */
export async function schoolEmptyChecks(browser: Browser, origin: string, check: Check, shots: string): Promise<void> {
  const page = await browser.newPage({ viewport: SIZE });
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    const view = (await (await fetch(`${origin}/api/school`)).json()) as SchoolView;
    check(view.nets.every((n) => n.status === 'thin') && view.arenas.length === 0 && view.voyages.length === 0 && view.graduates.length === 0, 'a fresh home has a thin school');
    await page.goto(`${origin}/?debug#/school`);
    await page.waitForFunction(() => (window as unknown as { __palimpsest?: { ready: boolean } }).__palimpsest?.ready === true, null, { timeout: 30_000 });
    const sheet = page.locator('.sheet.school');
    const rows = sheet.locator('.net-row');
    check(await within(page, 8000, async () => (await rows.count()) === 7), `the empty school lists seven nets (${await rows.count()})`);
    check((await sheet.locator('.net-row[data-status="thin"]').count()) === 7, 'every one thin');
    for (const n of view.nets) {
      const line = await text(page, `.net-row[data-net="${n.net}"] .net-line`);
      check(new RegExp(`^0 of ${n.needs} labels[.:] .+\\.$`).test(line), `${n.net} names its cause (${line})`);
      check(n.cause !== null && line.includes(n.cause), `in the engine's words (${n.cause})`);
    }
    const map = sheet.locator('[data-region="netview"]');
    check((await map.locator('.netmap-net[data-tone="quiet"]').count()) === 6 && (await map.locator('.netmap-master[data-tone="quiet"]').count()) === 1, 'the net map draws its seven nodes thin');
    check(((await map.locator('.netmap-agree').textContent()) ?? '') === 'none', 'the master’s centre says none');
    check(/No arena/.test(await text(page, '.school-part[data-sec="arenas"] .school-empty')), `no arena, and why (${await text(page, '.school-part[data-sec="arenas"] .school-empty')})`);
    check(/No voyage/.test(await text(page, '.school-part[data-sec="voyages"] .school-empty')), `no voyage, and why (${await text(page, '.school-part[data-sec="voyages"] .school-empty')})`);
    check((await text(page, '.school-part[data-sec="graduates"] .lora-line')) === 'Not counted yet, 100 usable changes needed', `before any count, the LoRA says it is not counted yet and what it needs (${await text(page, '.school-part[data-sec="graduates"] .lora-line')})`);
    check(/is not downloaded\.$/.test(await text(page, '.school-part[data-sec="graduates"] .lora-base')), `the base model is not downloaded (${await text(page, '.school-part[data-sec="graduates"] .lora-base')})`);
    check((await text(page, '.school-part[data-sec="training"] .trainer-line')) === 'The trainer is not set up on this Mac.', `the trainer is not set up (${await text(page, '.school-part[data-sec="training"] .trainer-line')})`);
    check((await sheet.locator('.school-part[data-sec="master"] .kind-row').count()) === 6 && (await sheet.locator('.school-part[data-sec="master"] .kind-row .kind-line', { hasText: 'No decision of this kind has had a prediction yet.' }).count()) === 6, 'every kind says no decision has had a prediction yet');
    check(/^The master is thin/.test(await text(page, '.net-row[data-net="master"] .master-line')), `the master's row says it is thin (${(await text(page, '.net-row[data-net="master"] .master-line')).slice(0, 80)})`);
    check(/No autonomy/.test(await text(page, '.school-part[data-sec="master"] .school-empty')), `no autonomy asked, and why (${await text(page, '.school-part[data-sec="master"] .school-empty')})`);
    check(/No train/.test(await text(page, '.school-part[data-sec="training"] .school-empty')), `no train yet, and why (${await text(page, '.school-part[data-sec="training"] .school-empty')})`);
    check((await sheet.locator('svg:not(.netmap):not(.netmap *)').count()) === 0, `no chart element anywhere on the empty school but the net map (${await sheet.locator('svg:not(.netmap):not(.netmap *)').count()})`);
    check((await page.locator('.os-pins:not([hidden]) .os-pin[data-at^="campus:"]').count()) === 0 && (await sheet.locator('[data-target]:not([data-alias])').count()) === 0, 'with no campus plot, no campus pin and no row aims at one');
    check((await sheet.locator('.sheet-body').evaluate((b) => /\b(undefined|null|NaN)\b/.test(b.textContent ?? ''))) === false, 'no undefined, null or NaN in its text');
    check(!/NaN|null|undefined/.test((await sheet.locator('.school-figs').textContent()) ?? ''), 'nor in its figures');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'school-empty.png') });
    await go(page, '#/school/nets/master');
    check(await within(page, 8000, async () => (await sheet.getAttribute('data-page')) === 'net' && (await sheet.locator('.sheet-title').textContent()) === 'Master'), 'a thin net’s page opens on the empty home');
    const emptyKey = '.sheet.school .school-page .school-part[data-sec="versions"] .school-key';
    check((await sheet.locator('.school-page svg').count()) === 0 && /^0 of 40 labels\. /.test(await text(page, emptyKey)), `with its counts and cause behind Why, no plate (${await text(page, emptyKey)})`);
    check((await text(page, '.sheet.school .school-page .school-part[data-sec="versions"] .school-sec-count')) === 'none yet', 'its versions say none yet');
    check((await page.locator('.os-pins:not([hidden]) .os-pin[data-at^="campus:"]').count()) === 0, 'and with no campus, no pin');
    check(errors.length === 0, `the empty school has no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } finally {
    await page.close();
  }
}

// ---------------------------------------------------------------- autonomy where he decides (Phase 4 Task 31)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dayMonth = (ms: number): string => `${new Date(ms).getDate()} ${MONTHS[new Date(ms).getMonth()]}`;

/** Gives `sel` keyboard focus (Shift+Tab then Tab back onto it), so :focus-visible applies as it would for him. */
async function keyFocus(page: Page, sel: string): Promise<boolean> {
  const el = page.locator(sel).first();
  await el.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  // Drawn as an outline, or as the screens' focus ring (os/tokens.css .os-focus, its ::after).
  return el.evaluate((e) => document.activeElement === e && e.matches(':focus-visible') && (getComputedStyle(e).outlineStyle !== 'none' || (e.classList.contains('os-focus') && getComputedStyle(e, '::after').content !== 'none')));
}

/** Every action in `scope` is a button or a link in the tab order (none taken out of it). */
async function tabbable(page: Page, scope: string): Promise<{ all: boolean; n: number }> {
  return page.locator(scope).evaluate((root) => {
    // What is drawn: a key standing in a hidden line (Settings' Run the school while the school is on) is not offered.
    const acts = [...root.querySelectorAll<HTMLElement>('button, a[href]')].filter((a) => !a.closest('[hidden]'));
    return { all: acts.every((a) => a.tabIndex >= 0 && !a.hasAttribute('inert')), n: acts.length };
  });
}

/**
 * Autonomy in the four places he already looks, on the economy: the
 * harbor's open ask granted from the brief shows granted in Settings and
 * on the district page live (a second window holds the district page); Take
 * it back in Settings revokes it with its quiet date; Settings grants it
 * again; a suspension for his undo names it; the district's "Build an
 * arena" is held with the engine's reason on a market-off repo and while a
 * graduation race runs; a job page shows the master's guess and another its
 * abstention. Every move by the keyboard, with the focus visible.
 *
 * Saves brief-autonomy.png, autonomy-settings.png, district-autonomy.png
 * and job-school.png at 1600 x 1000. Answers the number of refusals it
 * provoked on purpose (each a 409 in the console), for the caller to excuse.
 */
export async function autonomyChecks(page: Page, check: Check, shots: string): Promise<number> {
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const { openDb } = await import('../engine/db.js');
  const { record } = await import('../engine/ledger.js');
  const { emit } = await import('../engine/events.js');
  const { suspend } = await import('../engine/school/autonomy.js');
  const { holdTrain } = await import('../engine/school/trainer.js');
  const { arenaRefusal, RACE_REFUSAL } = await import('../shared/school-rules.js');
  const harbor = 'tidewater/harbor-ledger';
  const kind = 'propose:readme-gap';
  const pairSel = (root: string) => `${root} .grant-entry[data-kind="${kind}"][data-repo="${harbor}"]`;
  /** Two pairs the economy never asked about, on a repo the district checks below do not list: one to grant, one to decline. */
  const planted: Array<[WorkKind, string]> = [
    ['merge:high', 'lantern/assay-kit'],
    ['merge:ui', 'lantern/assay-kit'],
  ];
  const second = await page.context().browser()!.newPage({ viewport: SIZE });
  const errors2: string[] = [];
  second.on('console', (m) => {
    if (m.type() === 'error') errors2.push(m.text());
  });
  second.on('pageerror', (e) => errors2.push(String(e)));
  try {
    const view = await api<SchoolView>(page, '/api/school');
    const ask = view.grants.find((g) => g.kind === kind && g.repo === harbor);
    check(ask?.state === 'asked', `the economy holds the harbor's open ask for README gap proposals (${ask?.state ?? 'none'})`);
    check(view.settings.enabled, 'the Institute is on in the economy');

    // ------------------------------------------------------------ a second window on the harbor's district page
    await second.goto(`${new URL(page.url()).origin}/#/repos/tidewater/harbor-ledger`);
    const district2 = second.locator('.sheet.district');
    check(await within(second, 15_000, async () => (await second.locator(pairSel('.sheet.district')).count()) === 1), 'the harbor’s district page lists its ask');
    check((await second.locator(pairSel('.sheet.district')).getAttribute('data-state')) === 'asked' && /^asked (today|yesterday)$/.test(((await second.locator(`${pairSel('.sheet.district')} .grant-entry-state`).textContent()) ?? '').trim()), `as asked (${((await second.locator(`${pairSel('.sheet.district')} .grant-entry-state`).textContent()) ?? '').trim()})`);
    check((await district2.locator('.district-note').count()) === 0, 'the Phase 3 note is gone');
    {
      // The district's moves are the screens' keys at Task 10's weights (screens redesign stage 5, Task 11; preflight F15).
      const moves = await second.locator(`${pairSel('.sheet.district')} [data-move]`).evaluateAll((bs) => bs.map((b) => `${(b as HTMLElement).dataset.move}=${(b as HTMLElement).dataset.weight}${b.classList.contains('os-key') ? '' : ' (no key)'}`));
      check(moves.join() === 'grant=grant,decline=decide', `the district's ask offers Grant and Decline as keys of their weights (${moves.join(', ')})`);
    }

    // ------------------------------------------------------------ the brief: the ask, granted by the keyboard
    await go(page, '#/brief');
    const brief = page.locator('.sheet.brief');
    const itemId = `autonomy:${kind}:${harbor}`;
    const row = brief.locator(`.brief-item[data-item="${itemId}"]`);
    check(await within(page, 8000, async () => (await row.count()) === 1), 'the brief holds the ask, waiting on him');
    const sentence = ((await row.locator('.brief-sentence').textContent()) ?? '').trim();
    check(/README gap proposals/.test(sentence) && !/propose:readme-gap/.test(sentence), `its sentence names the kind in words (${sentence.slice(0, 120)})`);
    const labels = await row.locator('.brief-act').allTextContents();
    check(labels.includes('Let it act here') && labels.includes('Not yet'), `it offers the grant and Not yet (${labels.join(', ')})`);
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(shots, 'brief-autonomy.png') });
    // Ask why: the kind's agreement and where every grant is kept.
    await row.locator('.brief-act[data-action="why"]').click();
    check(await within(page, 6000, async () => /the master agreed with you on \d+ of the last \d+ decisions/.test((await row.locator('.brief-why').textContent()) ?? '')), `Ask why gives the kind's agreement (${((await row.locator('.brief-why').textContent()) ?? '').trim().slice(0, 140)})`);
    check((await row.locator('.brief-why a[href="#/settings"]').count()) === 1, 'and points to Settings');
    check(await keyFocus(page, `.brief-item[data-item="${itemId}"] .brief-act[data-action="grant"]`), 'the grant takes the keyboard’s focus, visibly');
    await page.keyboard.press('Enter');
    const said = async (sel: string) => ((await row.locator(sel).textContent({ timeout: 500 }).catch(() => '')) ?? '').trim();
    check(await within(page, 8000, async () => /^Granted \d{2}:\d{2}$/.test(await said('.brief-acted'))), `the row says it was granted (${(await said('.brief-acted')) || (await said('.brief-error')) || `focus on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`})`);
    check((await row.locator('.brief-act[data-action="grant"]').count()) === 0, 'and offers the grant no longer');
    // Answered, the ask is an ordinary row: no red brackets, no red wash (red is the open grant's and the lock's alone).
    // A settled row may stand in its run's quiet bracket (polish round), in its state's ink, never the red.
    const plain = await row.evaluate((r) => {
      const b = getComputedStyle(r, '::before');
      return { ask: r.classList.contains('is-ask'), before: b.content, mark: `${b.backgroundImage} ${b.borderLeftColor} ${b.borderTopColor}`, bg: getComputedStyle(r).backgroundImage };
    });
    check(!plain.ask && (plain.before === 'none' || !/255, 85, 50/.test(plain.mark)) && !/255, 85, 50/.test(plain.bg), `and keeps no red brackets once granted (${JSON.stringify(plain).slice(0, 160)})`);
    check(await within(second, 8000, async () => (await second.locator(pairSel('.sheet.district')).getAttribute('data-state')) === 'granted'), 'the district page in the other window shows it granted, live');
    check(/^granted \d+ [A-Z][a-z]+, none since$/.test(((await second.locator(`${pairSel('.sheet.district')} .grant-entry-state`).textContent()) ?? '').trim()), `in a ledger's words (${((await second.locator(`${pairSel('.sheet.district')} .grant-entry-state`).textContent()) ?? '').trim()})`);

    // ------------------------------------------------------------ Settings: every pair, Take it back, grant it again
    // Every write Settings sends from here to the district part, in order (Task 9's contract, key `autonomy`).
    const recorder = settingsRecorder(page);
    const meant: SettingsCall[] = [];
    const moveOn = (k: string, repo: string, m: 'grant' | 'decline' | 'revoke', body: Record<string, unknown> = {}): void => {
      const [owner, name] = repo.split('/');
      meant.push({ method: 'POST', path: `/api/autonomy/${encodeURIComponent(k)}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/${m}`, body });
    };
    const movePath = /^\/api\/autonomy\//;
    const now = await api<SchoolView>(page, '/api/school');
    try {
      await go(page, '#/settings');
      const settings = page.locator('.sheet.settings .set-sec.autonomy');
      check(await within(page, 8000, async () => (await settings.locator('.grant-entry').count()) === now.grants.length), `Settings lists every pair (${await settings.locator('.grant-entry').count()} of ${now.grants.length})`);
      const srow = page.locator(pairSel('.sheet.settings'));
      check((await srow.getAttribute('data-state')) === 'granted', 'the harbor’s pair reads granted in Settings');
      // The authority column: a pin per pair on its district, the standing grant locked in red, and red nowhere else.
      await page.mouse.move(SIZE.width - 8, SIZE.height - 8);
      const desInk = (): Promise<string> => srow.locator('.grant-entry-des').evaluate((d) => getComputedStyle(d).color).catch(() => '');
      check(/255, 85, 50/.test(await desInk()), `the granted pair carries the red designator (${await desInk()})`);
      {
        const pinned = await page.evaluate(() => {
          const layer = [...document.querySelectorAll<HTMLElement>('.os-pins:not([hidden])')];
          const pins = layer.flatMap((l) => [...l.querySelectorAll<HTMLElement>('.os-pin')]).filter((p) => !p.classList.contains('quiet'));
          return { at: pins.map((p) => p.dataset.at ?? ''), grant: pins.filter((p) => p.classList.contains('grant')).map((p) => p.dataset.at ?? ''), lock: layer.some((l) => !!l.querySelector('.os-lock.on.grant')), layers: layer.length };
        });
        const repos = [...new Set(now.grants.map((g) => `repo:${g.repo}`))];
        check(pinned.layers === 1 && pinned.at.length > 0 && pinned.at.every((a) => repos.includes(a)) && pinned.at.includes(`repo:${harbor}`), `a pin per pair, on its district (${pinned.at.join(', ')})`);
        // The lock rests on the standing grant in red (drawn on the tower whenever the camera frames it).
        const lockName = async (): Promise<string> => page.evaluate(() => document.querySelector('.os-pins:not([hidden]) .os-lock.grant .os-lock-name')?.textContent ?? '');
        check(pinned.grant.includes(`repo:${harbor}`) && (await within(page, 3000, async () => (await lockName()) === 'harbor-ledger')), `the granted pair's tower takes the red lock (${pinned.grant.join(', ')}; lock on ${await lockName() || 'nothing'})`);
        const rows = await page.locator('.sheet.settings .grant-entry').evaluateAll((rs) => rs.map((r) => (r as HTMLElement).dataset.target ?? ''));
        check(rows.every((t) => /^pair:/.test(t)), 'every pair row pins, and no other row of Settings does');
        check((await page.locator('.sheet.settings [data-target]:not(.grant-entry)').count()) === 0, 'no other row has a subject');
      }
      {
        const red = await settingsRed(page);
        check(red.stray.length === 0 && red.grant.some((x) => x.includes('grant-entry-des')), `nothing else on Settings is red (${red.stray.join(', ') || 'none'})`);
        const faces = await settingsOldFaces(page);
        check(faces.length === 0, `no pair is set in IBM Plex or Newsreader (${faces.join(', ') || 'none'})`);
      }
      check((await srow.locator('[data-move="revoke"]').getAttribute('data-weight')) === 'decide', 'Take it back weighs decide');
      check((await srow.locator('.grant-entry-repo').getAttribute('href')) === '#/repos/tidewater/harbor-ledger', 'its repo links to the district page');
      check(/^\d\.\d\d$/.test(((await srow.locator('.grant-entry-rate').textContent()) ?? '').trim()) && /^\d+ of \d+$/.test(((await srow.locator('.grant-entry-of').textContent()) ?? '').trim()), `with the master's agreement on the kind (${((await srow.locator('.grant-entry-fig').textContent()) ?? '').trim()})`);
      check(((await srow.locator('.grant-entry-where').textContent()) ?? '').trim() === 'on all repos', 'Settings labels it the kind’s, on all repos');
      {
        const fig = second.locator(`${pairSel('.sheet.district')} .grant-entry-fig`);
        const where = ((await fig.locator('.grant-entry-where').textContent().catch(() => '')) ?? '').trim();
        const of = ((await fig.locator('.grant-entry-of').textContent().catch(() => '')) ?? '').trim();
        const own = (await api<SchoolView>(page, '/api/school')).grantAgreements.find((a) => a.kind === kind && a.repo === harbor);
        check(where === 'on this repo' && !!own && of === `${own.repoAgreed} of ${own.repoRows}`, `the district page shows the repo's own agreement, labelled (${of} ${where}; engine ${own?.repoAgreed} of ${own?.repoRows})`);
      }
      const kumo = now.grants.find((g) => g.state === 'suspended');
      if (kumo) {
        const k = page.locator(`.sheet.settings .grant-entry[data-kind="${kumo.kind}"][data-repo="${kumo.repo}"] .grant-entry-state`);
        check(/^suspended: the master agreed with you on 44 of the last 50 low-tier merges; autonomy needs 50 at 95%$/.test(((await k.textContent()) ?? '').trim()), `the window's suspension keeps the engine's sentence, its kind in words (${((await k.textContent()) ?? '').trim()})`);
      }
      const reverted = now.grants.find((g) => g.state === 'revoked' && g.by === 'revert');
      if (reverted) check(/^revoked by a revert on \d+ [A-Z][a-z]+$/.test(((await page.locator(`.sheet.settings .grant-entry[data-kind="${reverted.kind}"][data-repo="${reverted.repo}"] .grant-entry-state`).textContent()) ?? '').trim()), 'a revert’s revocation says so');
      check((await page.locator('.sheet.settings .grant-entry[data-repo="AllStreets/beagle" i] [data-move="grant"], .sheet.settings .grant-entry[data-repo="AllStreets/beagle" i] [data-move="regrant"]').count()) === 0, 'Beagle is never offered a grant');
      const tab = await tabbable(page, '.sheet.settings .set-sec.autonomy');
      check(tab.all && tab.n > 0, `every move in Settings is in the tab order (${tab.n})`);
      check(await keyFocus(page, `${pairSel('.sheet.settings')} [data-move="revoke"]`), 'Take it back takes the keyboard’s focus, visibly');
      await answered(page, 'POST', movePath, () => page.keyboard.press('Enter'));
      moveOn(kind, harbor, 'revoke');
      const quiet = dayMonth(Date.now() + 30 * 86_400_000);
      check(await within(page, 8000, async () => ((await srow.locator('.grant-entry-state').textContent()) ?? '').trim() === `you took it back; quiet until ${quiet}`), `Take it back revokes it and shows the quiet date (${((await srow.locator('.grant-entry-state').textContent()) ?? '').trim()})`);
      check(!/255, 85, 50/.test(await desInk()), `taken back, its designator is quiet (${await desInk()})`);
      check((await srow.locator('[data-move="regrant"]').getAttribute('data-weight')) === 'grant', 'Grant it again weighs grant');
      check((await page.evaluate(() => document.activeElement?.closest('[data-pair]')?.getAttribute('data-pair') ?? '')) === `${kind} ${harbor}`, 'focus stays on the pair after the move');
      check(await within(second, 8000, async () => (await second.locator(pairSel('.sheet.district')).getAttribute('data-state')) === 'revoked'), 'the district page shows it taken back, live');
      check((await second.locator(`${pairSel('.sheet.district')} [data-move]`).count()) === 0 && (await second.locator(`${pairSel('.sheet.district')} .grant-entry-to`).getAttribute('href')) === '#/settings', 'and there sends him to Settings to grant it again');
      check(await keyFocus(page, `${pairSel('.sheet.settings')} [data-move="regrant"]`), 'Grant it again takes the keyboard’s focus, visibly');
      await answered(page, 'POST', movePath, () => page.keyboard.press('Enter'));
      moveOn(kind, harbor, 'grant', { fromSettings: true });
      check(await within(page, 8000, async () => (await srow.getAttribute('data-state')) === 'granted'), 'Settings grants it again');
      check(await within(second, 8000, async () => (await second.locator(pairSel('.sheet.district')).getAttribute('data-state')) === 'granted'), 'and the district page follows, live');

      // His undo of an accepted proposal suspends the pair (decisions.ts's hook, UNDO_REASON): the row names it.
      suspend(kind, harbor, 'he undid it', Date.now());
      check(await within(page, 8000, async () => ((await srow.locator('.grant-entry-state').textContent()) ?? '').trim() === 'suspended: you undid an accepted proposal'), `the suspended row names his undo (${((await srow.locator('.grant-entry-state').textContent()) ?? '').trim()})`);
      check((await srow.locator('[data-move]').allTextContents()).join() === 'Take it back', 'and offers to take it back');
      await page.locator('.sheet.settings .sheet-body').evaluate((b) => {
        const sec = b.querySelector('.set-sec.autonomy') as HTMLElement;
        b.scrollTop += sec.getBoundingClientRect().top - b.getBoundingClientRect().top - 24;
      });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'autonomy-settings.png') });

      // A move the engine refuses keeps its sentence under the row. He takes the suspended pair back; meanwhile it is
      // granted again where this window cannot hear (the row and its ledger entry written, no event), so his Grant it
      // again meets the engine's refusal.
      // The revoke reads the school again twice over (the move's own changed() and its autonomy event): both land before
      // the grant is written behind the page's back, or a late read shows it granted and takes the Grant it again move
      // away before it is clicked (a full run on phase-5, 2026-11-17: the click waited 30 s on a detached button).
      let lastSchoolRead = Date.now();
      const onSchoolRead = (r: { url(): string }): void => {
        if (new URL(r.url()).pathname === '/api/school') lastSchoolRead = Date.now();
      };
      page.on('response', onSchoolRead);
      await answered(page, 'POST', movePath, () => srow.locator('[data-move="revoke"]').click());
      moveOn(kind, harbor, 'revoke');
      check(await within(page, 8000, async () => (await srow.getAttribute('data-state')) === 'revoked'), 'Take it back on the suspended pair revokes it');
      await within(page, 8000, async () => Date.now() - lastSchoolRead > 1000);
      page.off('response', onSchoolRead);
      {
        const row = openDb().prepare('SELECT json FROM grants WHERE kind = ? AND repo = ?').get(kind, harbor) as { json: string };
        const g = { ...(JSON.parse(row.json) as Grant), state: 'granted' as const, at: new Date().toISOString(), by: 'him' as const, reason: null, quietUntil: null };
        openDb().prepare('UPDATE grants SET state = ?, at = ?, json = ? WHERE kind = ? AND repo = ?').run(g.state, g.at, JSON.stringify(g), kind, harbor);
        record('autonomy.granted', { kind, repo: harbor, fromSettings: true, grant: g, at: g.at });
      }
      await answered(page, 'POST', movePath, () => srow.locator('[data-move="regrant"]').click());
      moveOn(kind, harbor, 'grant', { fromSettings: true });
      const refused = srow.locator('.grant-entry-error');
      check(await within(page, 8000, async () => ((await refused.textContent().catch(() => '')) ?? '').trim() === `Grant it again refused: ${kind} on ${harbor} is already granted.`), `the engine's refusal stands under the row in its own words (${((await refused.textContent().catch(() => '')) ?? '').trim()})`);
      check((await refused.getAttribute('role')) === 'alert', 'and is announced');
      check(await within(page, 8000, async () => (await srow.getAttribute('data-state')) === 'granted'), 'and the row reads the pair as the engine has it');

      // A fresh ask granted and taken back, and another declined, from Settings (planted for Task 9's contract: no
      // step reached Grant or Decline there). Each ask is written as the tick writes one, on repos outside the
      // district checks below, and taken out again after.
      for (const [k, repo] of planted) {
        const rate = (JSON.parse((openDb().prepare('SELECT json FROM grants WHERE kind = ? AND repo = ?').get(kind, harbor) as { json: string }).json) as Grant).rate;
        const g: Grant = { kind: k, repo, state: 'asked', at: new Date().toISOString(), by: 'school', rate, reason: null, acted: 0, quietUntil: null };
        openDb().prepare('INSERT INTO grants (kind, repo, state, at, json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, repo) DO UPDATE SET state = excluded.state, at = excluded.at, json = excluded.json').run(g.kind, g.repo, g.state, g.at, JSON.stringify(g));
        record('autonomy.asked', { kind: k, repo, grant: g, at: g.at });
        emit('autonomy.asked', { kind: k, repo, grant: g });
      }
      const [[grantKind, grantRepo], [declineKind, declineRepo]] = planted;
      const pRow = (k: string, repo: string) => page.locator(`.sheet.settings .grant-entry[data-kind="${k}"][data-repo="${repo}"]`);
      check(await within(page, 8000, async () => (await pRow(grantKind, grantRepo).getAttribute('data-state')) === 'asked' && (await pRow(declineKind, declineRepo).getAttribute('data-state')) === 'asked'), 'Settings lists the two fresh asks');
      const askMoves = await pRow(grantKind, grantRepo).locator('[data-move]').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.move));
    check(askMoves.join() === 'grant,decline', `an ask offers its grant and its decline in Settings (${askMoves.join(', ')})`);
      await answered(page, 'POST', movePath, () => pRow(grantKind, grantRepo).locator('[data-move="grant"]').click());
      moveOn(grantKind, grantRepo, 'grant');
      check(await within(page, 8000, async () => (await pRow(grantKind, grantRepo).getAttribute('data-state')) === 'granted'), 'Grant in Settings grants the ask');
      await answered(page, 'POST', movePath, () => pRow(declineKind, declineRepo).locator('[data-move="decline"]').click());
      moveOn(declineKind, declineRepo, 'decline');
      check(await within(page, 8000, async () => (await pRow(declineKind, declineRepo).getAttribute('data-state')) === 'declined'), 'Decline in Settings declines the ask');
      await answered(page, 'POST', movePath, () => pRow(grantKind, grantRepo).locator('[data-move="revoke"]').click());
      moveOn(grantKind, grantRepo, 'revoke');
      check(await within(page, 8000, async () => (await pRow(grantKind, grantRepo).getAttribute('data-state')) === 'revoked'), 'and Take it back leaves no authority standing');
      await page.waitForTimeout(300);
      recorder.stop();
      holdSettingsContract('autonomy', recorder.calls, meant, check, shots);
    } finally {
      recorder.stop();
      for (const [k, repo] of planted) openDb().prepare('DELETE FROM grants WHERE kind = ? AND repo = ?').run(k, repo);
    }

    // ------------------------------------------------------------ the district page: the arena held with its reason
    await second.close();
    const repos = await api<Array<{ fullName: string; connected: boolean; market: boolean; checks: { test: string | null } | null }>>(page, '/api/repos');
    const onRepo = repos.find((r) => r.connected && arenaRefusal(r, true) === null && r.fullName === 'hoshi/kumo') ?? repos.find((r) => r.connected && arenaRefusal(r, true) === null);
    if (onRepo) {
      await go(page, `#/repos/${onRepo.fullName}`);
      const sec = page.locator('.sheet.district .district-arena');
      const btn = sec.locator('.darena-go');
      check(await within(page, 8000, async () => (await btn.count()) === 1 && (await btn.textContent()) === 'Build an arena'), `${onRepo.fullName}'s district page offers Build an arena`);
      check(await within(page, 4000, async () => (await btn.getAttribute('aria-disabled')) === null), `enabled on a market-on repo with a test command (${((await sec.locator('.darena-why').textContent()) ?? '').trim() || 'no reason'})`);
      check((await sec.locator('.darena-kind[role="radio"]').count()) === 2, 'with its two kinds, planted bugs and past changes');
      // The block draws after the page's own school read lands: waited for, as the arena button above is.
      check(await within(page, 8000, async () => (await page.locator('.sheet.district .district-autonomy .grant-entry').count()) === now.grants.filter((g) => g.repo === onRepo.fullName).length), 'its pairs are listed on its page');
      await page.locator('.sheet.district .district-autonomy').evaluate((s) => {
        const body = s.closest('.sheet-body') as HTMLElement;
        body.scrollTop += s.getBoundingClientRect().top - body.getBoundingClientRect().top - 24;
      });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'district-autonomy.png') });
      // A graduation race holds the graduates' server: the build is refused with the engine's reason (Task 27).
      const release = holdTrain({ id: 'ui-eval', kind: 'eval', status: 'running', reason: null, startedAt: new Date().toISOString(), endedAt: null, seconds: 0, steps: null, credits: 0 }, () => {});
      try {
        await go(page, '#/repos');
        await page.waitForTimeout(300);
        await go(page, `#/repos/${onRepo.fullName}`);
        check(await within(page, 8000, async () => (await btn.getAttribute('aria-disabled')) === 'true' && ((await sec.locator('.darena-why').textContent()) ?? '').trim() === `${RACE_REFUSAL}.`), `while a graduation race runs it is held with the engine's reason (${((await sec.locator('.darena-why').textContent()) ?? '').trim()})`);
        check(await keyFocus(page, '.sheet.district .darena-go'), 'the held button still takes focus, so its reason is heard');
        const asked = await api<SchoolView>(page, '/api/school');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(600);
        const after = await api<SchoolView>(page, '/api/school');
        check(after.arenas.length === asked.arenas.length && after.arenaRefusals.length === asked.arenaRefusals.length, 'and Enter on it asks the engine nothing');
      } finally {
        release();
      }

      // ---------------------------------------------------------- the district's writes (Task 14's contract, key `autonomy`)
      // Planted: no step sent a move or a build from a district page. Two fresh asks on this repo, written as the tick
      // writes one and taken out after: one granted and taken back, one declined. Build an arena is answered in the
      // engine's place, so no arena is built.
      const dRecorder = pagesRecorder(page);
      const dMeant: ReposCall[] = [];
      const fresh = (['merge:high', 'merge:ui', 'merge:normal', 'merge:low'] as WorkKind[]).filter((k) => !now.grants.some((g) => g.kind === k && g.repo === onRepo.fullName)).slice(0, 2);
      const dRow = (k: string) => page.locator(`.sheet.district .district-autonomy .grant-entry[data-kind="${k}"][data-repo="${onRepo.fullName}"]`);
      const [owner, name] = onRepo.fullName.split('/');
      const dMove = (k: string, m: 'grant' | 'decline' | 'revoke'): string => `/api/autonomy/${encodeURIComponent(k)}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/${m}`;
      try {
        check(fresh.length === 2, `two kinds stand unasked on ${onRepo.fullName} (${fresh.join(', ')})`);
        const rate = (JSON.parse((openDb().prepare('SELECT json FROM grants WHERE kind = ? AND repo = ?').get(kind, harbor) as { json: string }).json) as Grant).rate;
        for (const k of fresh) {
          const g: Grant = { kind: k, repo: onRepo.fullName, state: 'asked', at: new Date().toISOString(), by: 'school', rate, reason: null, acted: 0, quietUntil: null };
          openDb().prepare('INSERT INTO grants (kind, repo, state, at, json) VALUES (?, ?, ?, ?, ?)').run(g.kind, g.repo, g.state, g.at, JSON.stringify(g));
          record('autonomy.asked', { kind: k, repo: onRepo.fullName, grant: g, at: g.at });
          emit('autonomy.asked', { kind: k, repo: onRepo.fullName, grant: g });
        }
        const [grantK, declineK] = fresh;
        dRecorder.at('autonomy');
        await go(page, '#/repos');
        await page.waitForTimeout(300);
        await go(page, `#/repos/${onRepo.fullName}`);
        check(await within(page, 8000, async () => (await dRow(grantK).getAttribute('data-state')) === 'asked' && (await dRow(declineK).getAttribute('data-state')) === 'asked'), 'the district lists the two fresh asks');
        dMeant.push({ method: 'POST', path: dMove(grantK, 'grant'), body: {} });
        check(await answered(page, 'POST', /^\/api\/autonomy\//, () => dRow(grantK).locator('[data-move="grant"]').click()), 'the district’s grant sends its move');
        check(await within(page, 8000, async () => (await dRow(grantK).getAttribute('data-state')) === 'granted'), 'and grants the ask');
        dMeant.push({ method: 'POST', path: dMove(declineK, 'decline'), body: {} });
        check(await answered(page, 'POST', /^\/api\/autonomy\//, () => dRow(declineK).locator('[data-move="decline"]').click()), 'the district’s Not yet sends its move');
        check(await within(page, 8000, async () => (await dRow(declineK).getAttribute('data-state')) === 'declined'), 'and declines the ask');
        dMeant.push({ method: 'POST', path: dMove(grantK, 'revoke'), body: {} });
        check(await answered(page, 'POST', /^\/api\/autonomy\//, () => dRow(grantK).locator('[data-move="revoke"]').click()), 'the district’s Take it back sends its move');
        check(await within(page, 8000, async () => (await dRow(grantK).getAttribute('data-state')) === 'revoked'), 'and leaves no authority standing');
        // Build an arena, of planted bugs (the kind the page starts on).
        check(await within(page, 8000, async () => (await btn.getAttribute('aria-disabled')) === null), 'Build an arena stands enabled again once the race is over');
        const glob = `**/api/school/arenas/${onRepo.fullName}`;
        await page.route(glob, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ repo: onRepo.fullName, kind: 'planted', status: 'building' }) }));
        try {
          dMeant.push({ method: 'POST', path: `/api/school/arenas/${onRepo.fullName}`, body: { kind: 'planted' } });
          check(await answered(page, 'POST', /^\/api\/school\/arenas\//, () => btn.click()), 'Build an arena sends its write');
        } finally {
          await page.unroute(glob);
        }
        await page.waitForTimeout(300);
        dRecorder.at(null);
        dRecorder.stop();
        holdPageContract('district', 'autonomy', dRecorder.calls.autonomy ?? [], dMeant, check, shots);
      } finally {
        dRecorder.stop();
        for (const k of fresh) openDb().prepare('DELETE FROM grants WHERE kind = ? AND repo = ?').run(k, onRepo.fullName);
      }
    } else check(false, 'the economy holds a market-on repo with a test command');
    const off = repos.find((r) => r.connected && !r.market);
    const offName = off?.fullName ?? 'kestrel/fieldnotes';
    if (!off) await page.evaluate((n) => fetch(`/api/repos/${n}`, { method: 'PATCH', headers: { 'x-palimpsest': '1', 'content-type': 'application/json' }, body: JSON.stringify({ market: false }) }), offName);
    try {
      await go(page, `#/repos/${offName}`);
      const sec = page.locator('.sheet.district .district-arena');
      const reason = `The market is off on ${offName}; an arena is built only from a market-on repo.`;
      check(await within(page, 8000, async () => (await sec.locator('.darena-go').getAttribute('aria-disabled')) === 'true' && ((await sec.locator('.darena-why').textContent()) ?? '').trim() === reason), `on the market-off ${offName} Build an arena is held with the engine's reason (${((await sec.locator('.darena-why').textContent()) ?? '').trim()})`);
      check(((await page.locator('.sheet.district .district-autonomy .grants-empty, .sheet.district .district-autonomy .grant-entry').first().textContent()) ?? '').length > 0, 'and its autonomy says where it stands');
    } finally {
      if (!off) await page.evaluate((n) => fetch(`/api/repos/${n}`, { method: 'PATCH', headers: { 'x-palimpsest': '1', 'content-type': 'application/json' }, body: JSON.stringify({ market: true }) }), offName);
    }

    // ------------------------------------------------------------ a job page: the master's guess, and an abstention
    const jobs = await api<Array<{ id: string; repo: string; status: string; title: string }>>(page, '/api/jobs');
    const [guessed, abstained] = jobs.filter((j) => j.status === 'proposed' || j.status === 'merged');
    const write = (jobId: string, repo: string, p: number | null, reason: string | null) => {
      const data = { key: `${kind}:${jobId}`, kind, repo, jobId, p, version: p === null ? null : 5, reason, at: new Date(Date.now() - 40 * 60_000).toISOString() };
      const id = record('master.predicted', { ...data, inputs: {} });
      openDb().prepare('INSERT OR IGNORE INTO predictions (id, key, kind, repo, at, json) VALUES (?, ?, ?, ?, ?, ?)').run(id, data.key, kind, repo, data.at, JSON.stringify({ id, ...data }));
      emit('master.predicted', { prediction: { id, ...data } });
    };
    if (guessed && abstained) {
      write(guessed.id, guessed.repo, 0.88, null);
      write(abstained.id, abstained.repo, null, 'The master v5 is 9 days old.');
      await go(page, `#/jobs/${guessed.id}`);
      const sec = page.locator('.sheet.jobpage .job-school');
      check(await within(page, 8000, async () => /^The master guessed you would accept it: 0\.88, from v5, written down \d+ [A-Z][a-z]+ at \d{1,2}:\d\d\.$/.test(((await sec.locator('.job-school-master').textContent()) ?? '').trim())), `a job page shows the master's guess (${((await sec.locator('.job-school-master').textContent().catch(() => '')) ?? '').trim()})`);
      check(((await sec.locator('.fp-sec-name').textContent()) ?? '') === 'What the Institute thinks', 'under What the Institute thinks (the page shell’s section head, Task 16)');
      check((await sec.locator('a.job-school-link').getAttribute('href')) === '#/school/master', 'with a way to the master');
      await sec.evaluate((s) => {
        const body = s.closest('.sheet-body') as HTMLElement;
        body.scrollTop += s.getBoundingClientRect().top - body.getBoundingClientRect().top - 24;
      });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, 'job-school.png') });
      await go(page, `#/jobs/${abstained.id}`);
      check(await within(page, 8000, async () => ((await page.locator('.sheet.jobpage .job-school-master').textContent().catch(() => '')) ?? '').trim() === 'The master made no guess: the master v5 is 9 days old.'), `another shows the abstention's reason (${((await page.locator('.sheet.jobpage .job-school-master').textContent().catch(() => '')) ?? '').trim()})`);
    } else check(false, 'the economy holds two jobs to guess on');
    check(errors2.length === 0, `the second window has no console errors${errors2.length ? `: ${errors2.join(' | ')}` : ''}`);
    await go(page, '#/');
    await within(page, 4000, async () => (await page.evaluate(() => document.body.dataset.route)) === 'city');
    return 1;
  } finally {
    if (!second.isClosed()) await second.close();
    if (before) await page.setViewportSize(before);
  }
}

// ---------------------------------------------------------------- the school's settings and its spend (Phase 4 Task 32)

/**
 * Settings' School section and the treasury's school rows, on the economy.
 * Every switch is flipped and flipped back, each time checked against the
 * engine's settings; "25:00" is refused in place in the engine's words and
 * nothing is kept; Train now is held on battery (the gate's pmset probe is
 * answered "Battery Power" by a runner put in front of the sample's), then
 * on AC it opens the window "until h:mm" with Stop; the base model is made
 * not ready and Download answers 202 and then reads Ready, through a stand-in
 * installed at the engine (`setBaseDownloader`), so nothing is downloaded;
 * the treasury lists the school's calls and its training from the credits
 * rows, and how long it trained this week. No bundle carries a placeholder.
 *
 * Saves settings-school.png, settings-school-base.png and treasury-school.png
 * at 1600 x 1000. Answers the number of refusals it provoked (each a 400 in
 * the console), for the caller to excuse.
 */
export async function schoolSettingsChecks(page: Page, check: Check, shots: string, dist: string): Promise<number> {
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const { readdirSync, readFileSync } = await import('node:fs');
  const { getSettings, patchSettings } = await import('../engine/settings.js');
  const { getRunner, setRunner } = await import('../engine/exec.js');
  const { resetGateCache } = await import('../engine/school/gate.js');
  const { setBaseDownloader } = await import('../engine/school/api.js');
  const runner = getRunner();
  let refusals = 0;
  const wasSchool = getSettings().school;
  // Every write Settings' School section sends below, in order (Task 9's contract, key `school`).
  const recorder = settingsRecorder(page);
  const meant: SettingsCall[] = [];
  const mean = (method: string, path: string, body: Record<string, unknown> = {}): void => {
    meant.push({ method, path, body });
  };
  const settingsPath = /^\/api\/settings$/;
  try {
    // ------------------------------------------------------------ no placeholder in any bundle
    const assets = join(dist, 'assets');
    const js = readdirSync(assets).filter((f) => f.endsWith('.js'));
    const placeholder = js.filter((f) => /arrives? with (Phase 4|the Institute)/i.test(readFileSync(join(assets, f), 'utf8')));
    check(js.length > 0 && placeholder.length === 0, `no bundle says the Institute arrives later (${placeholder.join(', ') || `${js.length} read`})`);

    await go(page, '#/settings');
    const sec = page.locator('.sheet.settings .set-sec.school');
    check(await within(page, 8000, async () => (await sec.locator('[role="switch"].school-on').isVisible()) && ((await sec.locator('.school-gate').textContent()) ?? '').length > 0), 'Settings has its School section, read from the engine');
    const labels = (await sec.locator('.set-label-name').allTextContents()).map((s) => s.trim());
    const want = ['Run the Institute', 'Train between', 'Only after the Mac has been idle for', 'Train in Low Power mode on power', 'Train now', 'The Institute may spend on Claude each day', 'Design agents with', 'Count my own commits as verified work', 'Read your taste from Understudy', 'Base model for coders', 'Trainer'];
    check(want.every((w, i) => labels[i] === w), `its rows in order (${labels.join(' | ')})`);
    // Every sentence that is no privacy promise waits behind the section's Why (screens redesign stage 5, Task 11).
    check(((await sec.locator('.set-row.school-on .set-why').first().textContent()) ?? '').trim() === 'Off by default. While on, the city trains its nets at night, races agents on arenas you build, and trains coders on this Mac.', 'the switch says what the Institute does, behind Why');
    check(((await sec.locator('.school-credits-of').textContent()) ?? '').trim() === `${getSettings().school.claudeCreditsPerDay} credits, ${Math.round(getSettings().school.claudeCreditsPerDay * 0.1 * 10) / 10}% of a window`, `the daily Claude credits read against a window (${await sec.locator('.school-credits-of').textContent()})`);
    check((await sec.locator('.set-why', { hasText: "It takes one of the city's Claude slots and waits while you are using Claude." }).count()) === 1, 'and say they take a Claude slot and wait for him');
    check((await sec.locator('.set-why', { hasText: 'Commits that touched source, lasted 30 days with no revert or fix, and pass their tests. This goes beyond changes the guild inspected.' }).count()) === 1, 'his commits say what counts');
    check((await sec.locator('.set-why', { hasText: 'Read only, on this Mac. Your taste statements are also added to the bar every UI change in the market is judged against.' }).count()) === 1, 'Understudy says it is read only');
    {
      // Behind Why until asked: closed, the sentences take no room; the key opens them.
      const why = sec.locator('.set-why-key');
      const shut = !(await sec.locator('.set-why').first().isVisible());
      await why.click();
      const open = await within(page, 2000, async () => (await sec.locator('.set-why').first().isVisible()) && (await why.getAttribute('aria-expanded')) === 'true');
      await why.click();
      check(shut && open && (await why.getAttribute('data-weight')) === 'look', 'the Institute\'s sentences wait behind its Why, a look key');
      const weights = await sec.locator('[data-setting]').evaluateAll((cs) => cs.map((c) => `${(c as HTMLElement).dataset.setting}=${(c as HTMLElement).dataset.weight}`));
      const want: Record<string, string> = { schoolEnabled: 'spend', schoolOther: 'decide', schoolCredits: 'spend', trainNow: 'spend', stopTraining: 'decide', downloadBase: 'decide' };
      check(weights.length >= 10 && weights.every((w) => want[w.split('=')[0]] === w.split('=')[1]), `each school control at its weight (${weights.join(', ')})`);
    }
    check(/^Training (waits|may run): /.test(((await sec.locator('.school-gate').textContent()) ?? '').trim()), `the heavy gate's line (${((await sec.locator('.school-gate').textContent()) ?? '').trim()})`);
    check(((await sec.locator('.school-trainer').textContent()) ?? '').trim().length > 0, `the trainer's line (${((await sec.locator('.school-trainer').textContent()) ?? '').trim()})`);
    const privacy = ((await page.locator('.sheet.settings .settings-privacy .set-row[data-privacy="Training"] .set-text').textContent()) ?? '').trim();
    check(privacy === 'Training happens on this Mac and nothing it learns leaves it. Arenas are built only from repos whose market you turned on, and only when you click. The one download is the base model, when you click Download.', `Privacy says where training happens (${privacy.slice(0, 60)})`);
    const mlxText = async () => ((await page.locator('.sheet.settings .prov[data-provider="mlx"]').textContent()) ?? '').trim();
    check(await within(page, 8000, async () => /One graduate of the Institute runs on it, on this Mac\./.test(await mlxText()) && /Ada Quarry/.test(await mlxText())), `MLX says the graduate runs on it, by name (${(await mlxText()).slice(0, 120)})`);
    check(!/arrive/i.test(await mlxText()), 'and never that it arrives later');

    // ------------------------------------------------------------ each switch patches its own field, and back
    for (const [cls, key] of [['school-on', 'enabled'], ['school-lowpower', 'allowLowPower'], ['school-commits', 'commitsAsWork'], ['school-understudy', 'understudy']] as const) {
      const sw = sec.locator(`[role="switch"].${cls}`);
      const was = getSettings().school[key];
      await answered(page, 'PATCH', settingsPath, () => sw.click());
      mean('PATCH', '/api/settings', { school: { [key]: !was } });
      const flipped = await within(page, 6000, async () => getSettings().school[key] === !was && (await sw.getAttribute('aria-checked')) === String(!was));
      await answered(page, 'PATCH', settingsPath, () => sw.click());
      mean('PATCH', '/api/settings', { school: { [key]: was } });
      const back = await within(page, 6000, async () => getSettings().school[key] === was && (await sw.getAttribute('aria-checked')) === String(was));
      check(flipped && back, `${key} patches its own field, and back (${was} to ${!was} to ${was})`);
    }
    // The fields: the window, the idle wait, the credits and the designer, each sent and read back.
    // Each typed value waits for the engine's answer (or its refusal), and a beat for the field to settle, before the next.
    const typeIn = async (sel: string, value: string, part: Record<string, unknown>) => {
      const f = sec.locator(sel);
      await f.fill(value);
      await answered(page, 'PATCH', settingsPath, () => f.press('Enter'));
      mean('PATCH', '/api/settings', { school: part });
      await page.waitForTimeout(150);
    };
    const windowTo = getSettings().school.window.to;
    await typeIn('.school-from', '0:30', { window: { from: '00:30', to: windowTo } });
    check(await within(page, 6000, async () => getSettings().school.window.from === '00:30'), `the window's start patches window.from (${getSettings().school.window.from})`);
    await typeIn('.school-idle', '20', { idleMinutes: 20 });
    check(await within(page, 6000, async () => getSettings().school.idleMinutes === 20), 'the idle wait patches idleMinutes');
    await typeIn('.school-credits', '25', { claudeCreditsPerDay: 25 });
    check(await within(page, 6000, async () => getSettings().school.claudeCreditsPerDay === 25 && ((await sec.locator('.school-credits-of').textContent()) ?? '').trim() === '25 credits, 2.5% of a window'), `the daily credits patch claudeCreditsPerDay (${await sec.locator('.school-credits-of').textContent()})`);
    await typeIn('.school-designer', 'ollama:qwen2.5-coder:14b', { designer: 'ollama:qwen2.5-coder:14b' });
    check(await within(page, 6000, async () => getSettings().school.designer === 'ollama:qwen2.5-coder:14b'), 'the designer patches designer');

    // ------------------------------------------------------------ 25:00 refused in place, in the engine's words
    await typeIn('.school-to', '25:00', { window: { from: '00:30', to: '25:00' } });
    refusals++;
    const winWhy = sec.locator('#school-window-why');
    check(await within(page, 6000, async () => ((await winWhy.textContent()) ?? '').trim() === '25:00 is not a time of day: say it as hours and minutes, 00:00 to 23:59.' && (await winWhy.isVisible())), `25:00 is refused under the window in the engine's words (${((await winWhy.textContent()) ?? '').trim()})`);
    check((await sec.locator('.school-to').getAttribute('aria-invalid')) === 'true' && (await sec.locator('.school-to').getAttribute('aria-describedby')) === 'school-window-why', 'the field is marked and names the refusal');
    check(getSettings().school.window.to === wasSchool.window.to, `nothing refused is kept (${getSettings().school.window.to})`);
    await typeIn('.school-idle', '2', { idleMinutes: 2 });
    refusals++;
    check(await within(page, 6000, async () => ((await sec.locator('#school-idle-why').textContent()) ?? '').trim() === 'The idle wait is a whole number of minutes, 5 to 120.'), `an idle wait of 2 is refused in place (${((await sec.locator('#school-idle-why').textContent()) ?? '').trim()})`);
    await typeIn('.school-designer', 'gpt-4', { designer: 'gpt-4' });
    refusals++;
    check(await within(page, 6000, async () => ((await sec.locator('#school-designer-why').textContent()) ?? '').trim() === 'Name a model as ollama:<name> or claude:<name>.'), 'a malformed designer is refused in place');
    await sec.locator('.school-to').scrollIntoViewIfNeeded();
    await page.locator('.sheet.settings .sheet-body').evaluate((b) => {
      const s = b.querySelector('.set-sec.school') as HTMLElement;
      b.scrollTop += s.getBoundingClientRect().top - b.getBoundingClientRect().top - 24;
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'settings-school.png') });
    // Escape puts each back as saved, and its refusal goes.
    for (const sel of ['.school-to', '.school-idle', '.school-designer']) {
      await sec.locator(sel).focus();
      await page.keyboard.press('Escape');
    }
    check(await within(page, 4000, async () => (await sec.locator('.set-error:visible').count()) === 0), 'Escape puts the fields back and their refusals go');

    // ------------------------------------------------------------ Train now: held on battery, then open until h:mm, then Stop
    setRunner(async (cmd, args, o) => (cmd === '/usr/bin/pmset' && args.join(' ') === '-g batt' ? { stdout: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging; 4:10 remaining present: true\n", stderr: '', code: 0 } : runner(cmd, args, o)));
    resetGateCache();
    await go(page, '#/');
    await page.waitForTimeout(300);
    await go(page, '#/settings');
    const now = sec.locator('.school-train-now');
    check(await within(page, 8000, async () => (await now.getAttribute('aria-disabled')) === 'true' && ((await sec.locator('.school-held').textContent()) ?? '').trim() === 'Train now waits: on battery.'), `on battery Train now is held with the reason (${((await sec.locator('.school-held').textContent()) ?? '').trim()})`);
    check((await now.getAttribute('aria-describedby')) === 'school-held', 'the held button names its reason');
    check(await keyFocus(page, '.sheet.settings .school-train-now'), 'and still takes the keyboard’s focus, visibly');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    check(getSettings().school.trainNowUntil === null, 'Enter on it asks the engine nothing');
    setRunner(runner);
    resetGateCache();
    await go(page, '#/');
    await page.waitForTimeout(300);
    await go(page, '#/settings');
    check(await within(page, 8000, async () => (await now.getAttribute('aria-disabled')) === null && (await now.isVisible())), 'on power Train now is offered');
    await answered(page, 'POST', /^\/api\/school\/train-now$/, () => now.click());
    mean('POST', '/api/school/train-now');
    const until = sec.locator('.school-until');
    check(await within(page, 8000, async () => /^until \d{1,2}:\d\d$/.test(((await until.textContent()) ?? '').trim()) && (await until.isVisible())), `Train now opens the window, until h:mm (${((await until.textContent()) ?? '').trim()})`);
    {
      const u = getSettings().school.trainNowUntil;
      const d = u ? new Date(u) : null;
      check(!!d && ((await until.textContent()) ?? '').trim() === `until ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, 'the time is the engine’s, three hours on');
    }
    {
      const g = (await api<SchoolView>(page, '/api/school')).gate.heavy;
      check(g.trainNowUntil === getSettings().school.trainNowUntil, `the gate reads Train now as live (${g.trainNowUntil}; the line: ${((await sec.locator('.school-gate').textContent()) ?? '').trim()})`);
    }
    await answered(page, 'DELETE', /^\/api\/school\/train-now$/, () => sec.locator('.school-stop').click());
    mean('DELETE', '/api/school/train-now');
    check(await within(page, 8000, async () => getSettings().school.trainNowUntil === null && (await now.isVisible()) && !(await until.isVisible())), 'Stop ends it, and Train now is offered again');

    // ------------------------------------------------------------ the base model: Download answers 202, then Ready
    let landed = false;
    setBaseDownloader(async () => {
      await new Promise((r) => setTimeout(r, 2500));
      patchSettings({ school: { ...getSettings().school, baseModelReady: true } });
      landed = true;
      return { status: 'ready', reason: null };
    });
    patchSettings({ school: { ...getSettings().school, baseModelReady: false } });
    await go(page, '#/');
    await page.waitForTimeout(300);
    await go(page, '#/settings');
    const dl = sec.locator('.school-download');
    check(await within(page, 8000, async () => ((await dl.textContent()) ?? '').trim() === 'Download, about 4.3 GB' && (await dl.isVisible())), `with the base model not there, Download says its size (${((await dl.textContent()) ?? '').trim()})`);
    check(((await sec.locator('.school-base-state').textContent()) ?? '').includes('is not downloaded') && (await sec.locator('.set-why', { hasText: 'Your Hugging Face login is not sent.' }).count()) === 1, 'it says the base is not downloaded, and that his login is not sent');
    await sec.locator('.school-base-row').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, 'settings-school-base.png') });
    const answer = page.waitForResponse((r) => r.url().endsWith('/api/school/download-base') && r.request().method() === 'POST', { timeout: 6000 });
    await dl.click();
    const r = await answer.catch(() => null);
    mean('POST', '/api/school/download-base');
    check(r?.status() === 202, `Download answers 202 (${r?.status() ?? 'no answer'})`);
    check(await within(page, 4000, async () => ((await dl.textContent()) ?? '').trim() === 'Downloading' && (await dl.getAttribute('aria-disabled')) === 'true'), 'it reads Downloading while it comes down');
    check(await within(page, 10_000, async () => landed && (await sec.locator('.school-ready').isVisible()) && !(await dl.isVisible())), 'and then Ready, without a reload');
    check(((await sec.locator('.school-base-state').textContent()) ?? '').includes('is downloaded'), 'the line says it is downloaded');
    await page.waitForTimeout(300);
    recorder.stop();
    holdSettingsContract('school', recorder.calls, meant, check, shots);

    // ------------------------------------------------------------ the treasury: the school's calls, its training, its week
    await go(page, '#/treasury');
    const t = await api<{ spend: { week: { city: Array<{ kind: string; credits: number; entries: number }> } }; school: { enabled: boolean; trainedSeconds: number } }>(page, '/api/treasury');
    const tsheet = page.locator('.sheet.treasury');
    // The week's payers: the school's rows stand among them (screens redesign stage 5, Task 5).
    await tsheet.locator('.treasury-period .os-radio[data-value="week"]').click({ timeout: 8000 }).catch(() => undefined);
    for (const kind of ['school', 'train']) {
      const k = t.spend.week.city.find((x) => x.kind === kind);
      const row = tsheet.locator(`.treasury-row[data-payer="kind:${kind}"]`);
      check(!!k && k.entries > 0 && (await within(page, 8000, async () => (await row.count()) === 1)), `the treasury lists the ${kind} spend from its credits rows (${k ? `${k.credits} credits, ${k.entries} entries` : 'none'})`);
      if (k) check(new RegExp(`(^|\\D)${k.entries}\\s*entr`).test((await row.locator('.treasury-reads').textContent()) ?? ''), `with its entries (${await row.locator('.treasury-reads').textContent()})`);
      if (k) check((await row.getAttribute('data-target')) === `kind:${kind}`, 'and pins the campus clock');
    }
    {
      const row = tsheet.locator('.treasury-row[data-payer="kind:school"]');
      await row.locator('.treasury-open').click();
      const entries = row.locator('.treasury-entries .entry');
      check(await within(page, 6000, async () => (await entries.count()) > 0 && /Institute call/.test((await entries.first().textContent()) ?? '')), `the Institute's row opens to its own entries (${await entries.count()})`);
      await row.locator('.treasury-open').click();
    }
    const line = ((await tsheet.locator('.treasury-now .os-readout[data-now="school"]').textContent()) ?? '').trim();
    const h = Math.floor(t.school.trainedSeconds / 3600);
    const m = Math.floor((t.school.trainedSeconds % 3600) / 60);
    check(t.school.trainedSeconds > 0 && line.startsWith(h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`), `the treasury says how long the Institute trained (${line})`);
    await tsheet.locator('.treasury-now').evaluate((s) => {
      const body = s.closest('.sheet-body') as HTMLElement;
      body.scrollTop += s.getBoundingClientRect().top - body.getBoundingClientRect().top - 24;
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'treasury-school.png') });
  } finally {
    recorder.stop();
    setRunner(runner);
    resetGateCache();
    setBaseDownloader(null);
    patchSettings({ school: { ...getSettings().school, ...wasSchool, trainNowUntil: null, baseModelReady: true } });
    // The stand-in wrote nothing to disk: the sample's base folder is as the economy left it.
    if (before) await page.setViewportSize(before);
  }
  await go(page, '#/');
  return refusals;
}

// ---------------------------------------------------------------- lineage on the agent page (Phase 4 Task 33)

/**
 * A school agent's own page, on the economy. Ada Quarry, the graduate of the
 * voyage Quickset commissioned (hired by Ashlar & Vane, since Quickset's
 * quarter is full), shows its base model, its adapter, the examples it was
 * taught on and the arena of its sealed race, and its sealed score against
 * its base with the difference and interval. A bred specialist, written for
 * the check as voyages.ts and the roster would leave one (a finished voyage
 * whose generation 2 champion was bred from two seeded local agents, hired
 * through `hireSeed` with no event, so no tower rises in the city) and taken
 * out again after, links its two parents, names its voyage, generation and
 * commissioner, and its score against each seeded local agent. A seeded
 * agent's page is unchanged.
 *
 * Saves agent-graduate.png and agent-bred.png at 1600 x 1000.
 */
export async function lineageChecks(page: Page, check: Check, shots: string): Promise<void> {
  const before = page.viewportSize();
  await page.setViewportSize(SIZE);
  const { openDb } = await import('../engine/db.js');
  const { hireSeed } = await import('../engine/market/firms.js');
  const { bredId, schoolRoster } = await import('../engine/school/roster.js');
  const errors: string[] = [];
  const onConsole = (m: { type(): string; text(): string }) => {
    if (m.type() === 'error') errors.push(m.text());
  };
  const onError = (e: Error) => errors.push(String(e));
  page.on('console', onConsole);
  page.on('pageerror', onError);
  const stopWatch = onlyGets(page);
  const bredVoyage = 'v-ui-bred-1';
  let bredAgent: string | null = null;
  try {
    // ------------------------------------------------------------ Ada Quarry, the graduate
    const view = await api<SchoolView>(page, '/api/school');
    const g = view.graduates.find((x) => x.id === 'grad-qwen25c7-1');
    check(!!g && g.agentId === 'grad-qwen25c7-1', `the economy's graduate is on the roster (${g?.agentId ?? 'none'})`);
    const firms = await api<Array<{ id: string; name: string; agents: Array<{ id: string; name: string; model: string; lineage: { origin: string } }> }>>(page, '/api/firms');
    const holder = firms.find((f) => f.agents.some((a) => a.id === 'grad-qwen25c7-1'));
    check(holder?.id === 'ashlar-vane', `Ashlar & Vane hired it (${holder?.name ?? 'nobody'})`);
    const commissioned = view.voyages.find((v) => v.commissionedBy === 'quickset');
    check(!!commissioned, 'Quickset commissioned the voyage');
    await go(page, '#/agents/grad-qwen25c7-1');
    const sheet = page.locator('.sheet.agentpage');
    // The agent page on the page shell (stage 5 Task 15): the school is a section, its one row the graduate's, with
    // its figures as readouts and its sentences behind Why; the genome's fields stand in the lineage section.
    const sec = sheet.locator('.fp-part.agent-school [data-school="graduate"]');
    const lineageSec = sheet.locator('.fp-part.agent-lineage');
    check(await within(page, 8000, async () => (await sheet.locator('.sheet-title').textContent()) === 'Ada Quarry' && (await sec.count()) === 1), 'Ada Quarry’s page has where it came from');
    if (g && (await sec.count()) === 1) {
      const reads = await readouts(sec);
      const meta = await quick(sec.locator('.fp-meta'));
      const adapter = await quick(sec.locator('.agent-school-adapter'));
      check(meta.includes(`on ${g.base}`) && adapter.includes(`trained on ${g.base} on this Mac`), `its base model (${g.base}: ${meta})`);
      check(adapter.startsWith(`Its LoRA ${g.loraId},`), `its adapter (${adapter})`);
      check(reads.examples === String(g.examples), `the examples it was taught on (${reads.examples})`);
      check(adapter.includes('Taught on 112 verified changes, and raced sealed on the planted bugs arena on tidewater/harbor-ledger.'), `the arena of its sealed race (${adapter})`);
      const diff = await quick(sec.locator('.agent-school-diff'));
      check(diff.startsWith('Beat its base by +0.14, 95% interval +0.06 to +0.22 on the sealed race, so it graduated.') && reads['against its base'] === '+0.14, 95% interval +0.06 to +0.22', `its difference against its base with the interval (${diff})`);
      check(reads.sealed === '0.61' && reads['its base'] === '0.47', `its sealed score beside its base's (${reads.sealed} ${reads['its base']})`);
      check(/Score 0\.61, 95% interval 0\.52 to 0\.70, on 15 sealed tasks/.test(diff), 'each with its interval and n');
      check((await sec.locator('a.agent-school-link').getAttribute('href', { timeout: 3000 }).catch(() => null)) === '#/school/graduates/grad-qwen25c7-1', 'and a way to its record in the Institute');
      // Its genome and lineage: the model it serves as, and no parents, since a graduate is taught and not bred.
      const model = await quick(lineageSec.locator('.design-row[data-field="model"] .design-val'));
      check(model === g.model, `its genome names the model it serves as (${model})`);
      const chain = await quick(lineageSec.locator('.lineage-chain'));
      check(chain.startsWith('Parents: none, taught and not bred.'), `and says it has no parents (${chain})`);
    }
    await toTop(page, '.sheet.agentpage .agent-lineage');
    await page.screenshot({ path: join(shots, 'agent-graduate.png') });
    // Its record in the school, and back: the graduate's page names its lineage, the agent a link (stage 5 Task 8).
    await sheet.locator('a.agent-school-link').click();
    const school = page.locator('.sheet.school');
    const lineage = school.locator('.school-page.graduate-page .school-part[data-sec="lineage"]');
    check(await within(page, 8000, async () => (await school.getAttribute('data-page')) === 'graduate' && (await lineage.count()) === 1), 'the way to its record opens the graduate’s page');
    check((await lineage.locator('.lineage-row[data-kind="agent"] a[href="#/agents/grad-qwen25c7-1"]').count()) === 1, 'whose lineage links back to the agent');
    if (g) check(((await lineage.locator('.lineage-row[data-kind="lora"] .sch-title').textContent()) ?? '').trim() === g.loraId && (await lineage.locator('.lineage-row[data-kind="arena"]').count()) === g.arenas.length, `and names its adapter and the arenas it raced on (${g.loraId})`);

    // ------------------------------------------------------------ a seeded agent's page is unchanged
    const seeded = firms.flatMap((f) => f.agents).find((a) => a.lineage.origin === 'seeded');
    if (seeded) {
      await go(page, `#/agents/${seeded.id}`);
      check(await within(page, 8000, async () => (await sheet.locator('.sheet-title').textContent()) === seeded.name && (await sheet.locator('.agent-lineage').count()) === 1), `${seeded.name}'s page opens`);
      check((await sheet.locator('.agent-school').count()) === 0, 'a seeded agent’s page shows no school section');
    }

    // ------------------------------------------------------------ a bred specialist, bred from two seeded local agents
    const locals = firms.flatMap((f) => f.agents).filter((a) => a.lineage.origin === 'seeded' && a.model.startsWith('ollama:')).slice(0, 2);
    const arena = view.arenas.find((a) => a.kind === 'planted') ?? view.arenas[0];
    const now = Date.now();
    const genome = 'ui-harbor-2-1';
    const v: VoyageView = {
      id: bredVoyage,
      arena: arena.id,
      repo: arena.repo,
      status: 'done',
      generation: 2,
      of: 2,
      runs: { done: 240, of: 240 },
      commissionedBy: 'quickset',
      scores: [
        ...locals.map((a) => ({ genome: a.id, name: a.name, generation: 1, mean: 0.41, lo: 0.32, hi: 0.5, parents: [] as string[] })),
        { genome, name: 'Harbor 2.1', generation: 2, mean: 0.62, lo: 0.53, hi: 0.71, parents: locals.map((a) => a.id) },
      ],
      promoted: [{ child: genome, parent: locals[0].id, diff: 0.21, lo: 0.12, hi: 0.3 }],
      sealed: { value: 0.58, lo: 0.46, hi: 0.7, n: 15 },
      credits: 14.2,
      startedAt: new Date(now - 2 * 86_400_000).toISOString(),
      endedAt: new Date(now - 86_400_000).toISOString(),
      reason: null,
      pausedAt: null,
      champion: { genome, name: 'Harbor 2.1', model: locals[0].model, generation: 2, parents: locals.map((a) => a.id), body: { id: genome, name: 'Harbor 2.1', model: locals[0].model, instructions: 'Read the failing test first; change the least code that makes it pass.\n', tools: ['read', 'edit', 'run'], workflow: { shape: 'single' }, memory: { examples: 2 } } },
      vsLocal: locals.map((a, i) => ({ agent: a.id, name: a.name, diff: 0.19 - 0.03 * i, lo: 0.11 - 0.03 * i, hi: 0.27 - 0.03 * i })),
      claim: true,
      notCompared: 'Claude agents are never raced.',
      sealedUsesSpent: 1,
    };
    openDb().prepare('INSERT OR REPLACE INTO voyages (id, json) VALUES (?, ?)').run(v.id, JSON.stringify(v));
    const seed = schoolRoster().find((s) => s.id === bredId(genome));
    const room = firms.map((f) => f.id).find((id) => id !== 'lodestar' && seed && !!hireSeed(id, seed));
    bredAgent = seed && room ? seed.id : null;
    check(locals.length === 2 && !!bredAgent, `a firm with room hires the bred champion (${room ?? 'none'})`);
    if (bredAgent) {
      await go(page, `#/agents/${bredAgent}`);
      const bred = sheet.locator('.fp-part.agent-school [data-school="bred"]');
      check(await within(page, 8000, async () => (await sheet.locator('.sheet-title').textContent()) === 'Harbor 2.1' && (await bred.count()) === 1), 'the bred specialist’s page has where it came from');
      // Its parents are links in the genome and lineage section (stage 5 Task 15); the school row says them in words.
      const links = lineageSec.locator('.lineage-chain a.lineage-link');
      const hrefs = await links.evaluateAll((as) => as.map((a) => a.getAttribute('href'))).catch(() => [] as Array<string | null>);
      check(hrefs.length === 2 && locals.every((a) => hrefs.includes(`#/agents/${a.id}`)), `it links its two parents (${hrefs.join(', ')})`);
      const parentsSaid = await quick(bred.locator('.agent-school-parents'));
      check(parentsSaid === `Bred from ${locals[0].name} and ${locals[1].name}.`, `in words (${parentsSaid})`);
      const origin = await quick(bred.locator('.agent-school-origin'));
      check(origin === `Bred in generation 2 of a voyage on the planted bugs arena on ${arena.repo}, commissioned by Quickset.`, `its voyage, generation and commissioner (${origin})`);
      const reads = await readouts(bred);
      const schoolCount = await quick(sheet.locator('.fp-part.agent-school .fp-sec-count'));
      const genomeCount = await quick(lineageSec.locator('.fp-sec-count'));
      check(reads.generation === '2' && schoolCount === 'generation 2' && genomeCount === 'generation 2', `its generation, on its row and on its genome (${reads.generation}; ${schoolCount}; ${genomeCount})`);
      check(reads.sealed === '0.58', `its sealed score (${reads.sealed})`);
      const vs = bred.locator('.vslocal-row');
      const firstVs = await quick(vs);
      check((await vs.count()) === 2 && firstVs === `Against ${locals[0].name}: +0.19, 95% interval +0.11 to +0.27.` && reads['local agents beaten'] === '2/2', `against each seeded local agent, with the interval (${await vs.count()} lines; ${firstVs})`);
      // Its genome, field by field, as the engine holds it for the hired agent.
      const gen = (await api<{ genome: { tools: string[]; workflow: { shape: string }; memory: { examples: number } } }>(page, `/api/agents/${bredAgent}`)).genome;
      const tools = (await lineageSec.locator('.design-row[data-field="tools"] .design-tool').allTextContents().catch(() => [] as string[])).map((t) => t.trim());
      const shape = await quick(lineageSec.locator('.design-row[data-field="workflow.shape"] .design-val'));
      const examples = await quick(lineageSec.locator('.design-row[data-field="memory.examples"] .design-val'));
      check(tools.length > 0 && tools.join(' ') === gen.tools.join(' ') && shape === gen.workflow.shape && examples === String(gen.memory.examples), `its genome rows read its genome (${tools.join(' ')}; ${shape}; ${examples})`);
      check((await bred.locator('a.agent-school-link').getAttribute('href', { timeout: 3000 }).catch(() => null)) === `#/school/voyages/${bredVoyage}`, 'and a way to its voyage');
      check((await api<{ school: { voyage: VoyageView | null } }>(page, `/api/agents/${bredAgent}`)).school.voyage?.champion?.body === undefined, 'its voyage is served without the genome’s body');
      await toTop(page, '.sheet.agentpage .agent-lineage');
      await page.screenshot({ path: join(shots, 'agent-bred.png') });
      // Its voyage in the school: the champion named, each parent's line, the margin on each seeded local agent (stage 5 Task 8).
      await bred.locator('a.agent-school-link').click();
      const vp = page.locator('.sheet.school .school-page.voyage-page');
      check(await within(page, 8000, async () => ((await vp.locator('.champion-row .sch-title').textContent()) ?? '').trim() === 'Harbor 2.1'), 'the way to its voyage opens the voyage’s page, its champion named');
      check((await vp.locator('.champion-row .vslocal-row').count()) === 2, 'with its margin on each seeded local agent');
      const bredLine = ((await vp.locator(`.genome-row[data-genome="${genome}"] .genome-parents`).textContent()) ?? '').trim();
      check(bredLine === `from ${locals[0].name} and ${locals[1].name}`, `and the champion's line names its two parents (${bredLine})`);
    }
    check(errors.length === 0, `the agent pages have no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    const written = stopWatch();
    check(written.length === 0, `the Institute's agent pages send only GETs (${written.join(', ') || 'none other'})`);
  } catch (e) {
    // A wait that fails is a FAIL here, never a throw: the run goes on to the checks after this one.
    check(false, `the Institute's agent pages: a wait failed (${String(e).split('\n')[0]})`);
  } finally {
    stopWatch();
    page.off('console', onConsole);
    page.off('pageerror', onError);
    // The fixture goes: the bred agent and its voyage, so nothing later sees a tower or a voyage the economy never made.
    if (bredAgent) openDb().prepare('DELETE FROM agents WHERE id = ?').run(bredAgent);
    openDb().prepare('DELETE FROM voyages WHERE id = ?').run(bredVoyage);
    await go(page, '#/');
    if (before) await page.setViewportSize(before);
  }
}
