import type { CheckView, InspectionView, JobDetail } from '../../../shared/types';
import { api, ApiError, type EngineEvent } from '../api';
import { placeHref } from '../router';
import { cleanText, money } from './board';
import { el } from './controls';
import { CHECK_WORDS, checkSummary, cleanLog, inspectionTitle, redactLog, verdict } from './detail';
import { externalLink } from './external';
import { drawIn, empty, forget, pageSection, para, slimBar, type PageRow } from './firm';
import { pageSubject, shortName } from './jobs-words';
import { osKey, weighKey } from './os/control';
import { mountPage, type OsPage } from './os/page';
import type { OsCity } from './os/pins';
import { readoutRow, tickStrip } from './os/readout';
import { createTerminal } from './os/terminal';
import { coalesce, namesOf, pageLink, statusMark } from './pages';
import { checkNotes, checkReadouts, checkTone, inspectionReadouts, reviewerWords, RUN_WORDS, runHeld } from './run-words';
import { clock } from './time-words';
import './job-page.css';
import './run-page.css';

export interface InspectionPage {
  show(id: string): void;
  hide(): void;
}

export interface InspectionPageOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  /** The city under the pins, and held still behind the terminal while it is open. */
  city?: OsCity;
}

/** The order the guild runs its checks in. */
const ORDER = ['install', 'test', 'typecheck', 'lint', 'build', 'deploy', 'ci', 'scope', 'review', 'design'];

/** A link to another page, dressed as a look key. */
function lookLink(cls: string, label: string, route: Parameters<typeof placeHref>[0], id: string): HTMLAnchorElement {
  const a = pageLink(cls, label, route, id);
  a.replaceChildren(el('span', 'os-key-label', label));
  a.dataset.focus = cls;
  weighKey(a, 'look');
  return a;
}

const cap = (x: string): string => `${x.charAt(0).toUpperCase()}${x.slice(1)}`;

/**
 * An inspection report (#/inspections/:id) on the page shell (screens redesign stage 5, Task 18): the trail back
 * through its job, the verdict as its title, the head's figures with the checks as a strip of ticks (passed lit, the
 * rest hollow), then each check as a row (its status in a word and a shape, its time, its tests, a check that never
 * answered or found flaky tests in the engine's words), the reviewer (its model, and whether its review may merge a
 * change by itself), the scope, and the design with a row a route.
 *
 * Its long reading opens in terminal mode over the city: a check's log (redactLog, cleanLog, set as text) and a
 * route's before and after shots. The city holds still behind it; Escape and Close hand focus back to the key. Its
 * subject is the job's floor while it stands, else its repo. It only reads: no write leaves it.
 */
export function createInspectionPage(parent: HTMLElement, opts: InspectionPageOptions): InspectionPage {
  const page: OsPage = mountPage(parent, 'insppage', { title: '', onDismiss: opts.onDismiss, city: opts.city, quietPins: false });
  page.sheet.root.classList.add('fp', 'jp', 'ip');
  const { head, list: body } = page;
  const title = head.querySelector<HTMLElement>('.sheet-title')!;
  const reads = el('div', 'fp-head-reads');
  const keys = el('div', 'fp-keys jp-keys ip-keys');
  const line = el('div', 'fp-head-line');
  line.append(reads, keys);
  const note = el('div', 'jp-head-note');
  const slim = slimBar();
  head.append(line, note, slim.root);

  const trouble = el('p', 'fp-trouble');
  trouble.hidden = true;
  const parts = { checks: el('div', 'fp-slot'), review: el('div', 'fp-slot'), scope: el('div', 'fp-slot'), design: el('div', 'fp-slot'), cost: el('div', 'fp-slot') };
  body.append(trouble, ...Object.values(parts));
  const open = new Set<string>();

  const term = createTerminal(parent, () => term.close(), opts.city);
  term.el.classList.add('ip-term');

  let id: string | null = null;
  let insp: InspectionView | null = null;
  let job: JobDetail | null = null;
  let names = namesOf([]);
  let unlisten: (() => void) | null = null;

  const read = coalesce(async () => {
    const want = id;
    if (!want) return;
    try {
      const i = await api.inspection(want);
      if (want !== id) return;
      insp = i;
      const [jd, fs] = await Promise.all([api.job(i.jobId).catch(() => null), api.firms().catch(() => [])]);
      if (want !== id) return;
      job = jd;
      if (fs.length) names = namesOf(fs);
      trouble.hidden = true;
    } catch (err) {
      if (want !== id) return;
      trouble.textContent = err instanceof ApiError && err.status === 404 ? 'There is no such inspection.' : `The engine did not answer. ${err instanceof Error ? err.message : String(err)}`;
      trouble.hidden = false;
    }
    render();
  });

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.reconnected') return read();
    if (e.type === 'agent.hired' || e.type === 'firm.bankrupt') read();
  }

  // ---------------------------------------------------------------- the terminal's readings

  /** A check's whole detail and its log, cleaned and redacted, set as text in the terminal. */
  function openLog(c: CheckView): void {
    const words = CHECK_WORDS[c.name] ?? { name: c.name, what: '' };
    const nodes: Node[] = [];
    const full = cleanLog(redactLog(c.detail ?? '')).trim();
    if (full) nodes.push(el('pre', 'check-detail-full', full));
    const log = c.log ? cleanLog(redactLog(c.log)) : '';
    if (log) nodes.push(el('pre', 'check-log', log));
    if (!nodes.length) nodes.push(el('p', 'fp-empty', 'Nothing was written.'));
    term.el.dataset.reading = 'log';
    term.open(`${words.name}, the ${c.log ? 'log' : 'detail'}`, nodes);
  }

  /** A route's before and after shots side by side in the terminal: only the engine's own shot route, by the id and route it names. */
  function openShots(i: InspectionView, s: NonNullable<InspectionView['design']>['shots'][number]): void {
    const pair = el('div', 'insp-pair');
    for (const which of ['before', 'after'] as const) {
      const cell = el('figure', `insp-shot ${which}`);
      cell.append(el('figcaption', 'insp-shot-label', which === 'before' ? 'Before' : 'After'));
      const url = s[which];
      if (url && url === api.shotUrl(i.id, s.route, which)) {
        const a = externalLink(el('a', 'insp-shot-link'), url);
        const img = el('img', 'insp-img');
        img.src = url;
        img.alt = `${s.route} ${which} the change`;
        img.decoding = 'async';
        a.append(img);
        cell.append(a);
      } else cell.append(el('p', 'fp-empty insp-noshot', 'No screenshot.'));
      pair.append(cell);
    }
    term.el.dataset.reading = 'shots';
    term.open(`${cleanText(s.route, 120)}, before and after`, [pair]);
  }

  // ---------------------------------------------------------------- the checks

  function checkRow(c: CheckView): PageRow {
    const words = CHECK_WORDS[c.name] ?? { name: c.name, what: '' };
    const full = cleanLog(redactLog(c.detail ?? '')).trim();
    // The review's own words are read in full under The reviewer; the row says only how it came out.
    const first = c.name === 'review' ? (c.status === 'pass' ? 'Approved the change.' : 'Asked for changes; the concerns are below.') : checkSummary(c.detail);
    const inst = el('div', 'ip-check-inst');
    inst.append(el('p', 'check-detail', first || (c.status === 'skipped' ? 'Not run.' : '')));
    for (const n of checkNotes(c)) {
      const p = el('p', 'ip-note', n.text);
      p.dataset.tone = n.tone;
      inst.append(p);
    }
    const more = !!c.log || (c.name !== 'review' && full.replace(/\s+/g, ' ') !== first);
    if (more) {
      const k = osKey(c.log ? RUN_WORDS.readLog : 'Read it all', 'look', () => openLog(c), { className: 'check-log-btn' });
      k.dataset.focus = `log:${c.name}${c.ciStep ? `:${c.ciStep.id}` : ''}`;
      k.setAttribute('aria-label', `Read the ${words.name.toLowerCase()} ${c.log ? 'log' : 'detail'}`);
      inst.append(k);
    }
    return {
      cls: `check-row s-${c.status}`,
      data: { check: c.name },
      meta: [statusMark(c.status)],
      // A CI check names the step of the repo's own CI it ran; a repo may have several.
      title: c.name === 'ci' && c.ciStep ? `${words.name}: ${cleanText(c.ciStep.tool, 40)} (${cleanText(c.ciStep.workflow, 80)})` : words.name,
      reads: checkReadouts(c),
      inst,
      why: words.what ? [para('ip-what', words.what)] : [],
      tone: checkTone(c),
    };
  }

  function checksSection(i: InspectionView): HTMLElement {
    const fails = i.checks.filter((c) => c.status === 'fail').length;
    const sorted = [...i.checks].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
    return pageSection(
      { sec: 'checks', cls: 'insp-checks', name: RUN_WORDS.checks, count: `${i.checks.length} checks${fails ? `, ${fails} failed` : ', all passed'}`, key: [RUN_WORDS.checksKey], rows: sorted.map(checkRow) },
      open,
    );
  }

  // ---------------------------------------------------------------- the reviewer

  function reviewSection(i: InspectionView): HTMLElement {
    const c = i.checks.find((x) => x.name === 'review');
    const who = i.reviewerAgentId ? `${names.agent(i.reviewerAgentId)} of ${names.firm(i.reviewerFirmId ?? '')}` : '';
    const lead: Array<Node | null> = [];
    if (!c) {
      const failedCheck = i.checks.some((x) => ['install', 'test', 'typecheck', 'lint', 'build', 'deploy', 'ci'].includes(x.name) && x.status === 'fail');
      lead.push(empty(failedCheck ? 'No review: a check had already failed, so no reviewer’s time was spent on it.' : 'No review was made.'));
    } else {
      const rw = reviewerWords(i);
      lead.push(readoutRow(rw.reads));
      if (rw.line) lead.push(para('ip-reviewer-line', rw.line));
      // The reviewer's notes and concerns as the guild carries them; an older record has only its prose.
      const concerns = (c.concerns ?? []).map((x) => cleanText(redactLog(x), 500)).filter(Boolean);
      const notes = cleanText(redactLog(c.notes ?? ''), 2000);
      const said = el('p', `insp-review-verdict ${c.status}`, c.status === 'pass' ? 'Approved the change.' : 'Asked for changes.');
      said.dataset.tone = c.status === 'pass' ? 'ok' : 'fail';
      lead.push(said);
      if (notes) lead.push(el('blockquote', 'insp-note', cap(notes)));
      if (concerns.length) {
        lead.push(para('insp-note-lead', concerns.length === 1 ? 'Concern' : 'Concerns'));
        const ol = el('ol', 'insp-concerns');
        for (const x of concerns) ol.append(el('li', '', cap(x)));
        lead.push(ol);
      }
      if (!notes && !concerns.length) lead.push(el('pre', 'check-detail-full insp-prose', cleanLog(redactLog(c.detail ?? '')) || 'No notes.'));
      // A local refusal that went to a Claude reviewer for a second opinion (review.ts): both verdicts, the Claude one deciding.
      const so = c.secondOpinion;
      if (so) {
        const firstWho = `${cleanText(so.first.name, 80) || 'The first reviewer'} on ${cleanText(so.first.model, 60)}`;
        const firstSaid = so.first.unseen ? 'could not see a check’s output, so it gave no verdict on the change' : so.first.approve ? 'approved it' : 'refused it';
        const second = so.claude
          ? `${cleanText(so.claude.name, 80) || 'A Claude reviewer'} on ${cleanText(so.claude.model, 60)} was asked for a second opinion and ${so.claude.approve ? 'approved it' : 'asked for changes'}; its verdict decides.`
          : `No Claude second opinion could be had${so.why ? `: ${cleanText(redactLog(so.why), 300).replace(/\.?$/, '')}` : ''}.`;
        const p = para('insp-second-opinion', `Second opinion. ${firstWho} ${firstSaid}. ${second}`);
        p.dataset.tone = so.claude ? (so.claude.approve ? 'ok' : 'fail') : 'warn';
        lead.push(p);
        const firstConcerns = (so.first.concerns ?? []).map((x) => cleanText(redactLog(x), 500)).filter(Boolean);
        if (firstConcerns.length) {
          lead.push(para('insp-note-lead', `The first reviewer’s ${firstConcerns.length === 1 ? 'concern' : 'concerns'}`));
          const ol = el('ol', 'insp-concerns insp-first-concerns');
          for (const x of firstConcerns) ol.append(el('li', '', cap(x)));
          lead.push(ol);
        }
      }
    }
    return pageSection({ sec: 'review', cls: 'insp-review', name: RUN_WORDS.reviewer, count: who, key: [RUN_WORDS.reviewerKey], lead }, open);
  }

  // ---------------------------------------------------------------- scope

  function scopeSection(i: InspectionView): HTMLElement {
    const c = i.checks.find((x) => x.name === 'scope');
    const scope = job?.job.scope ?? [];
    const grid = el('div', 'job-terms insp-scope-grid');
    const allowed = el('div', 'job-term');
    allowed.append(el('h3', 'job-term-head', 'The job allows'));
    const ul = el('ul', 'job-globs');
    for (const g of scope.length ? scope : ['**']) ul.append(el('li', 'job-glob', g === '**' ? '** (the whole repo)' : cleanText(g, 200)));
    allowed.append(ul);
    const found = el('div', 'job-term');
    found.append(el('h3', 'job-term-head', c?.status === 'fail' ? 'Outside it' : 'The change'));
    if (!c) found.append(empty('Scope was not checked.'));
    else if (c.status === 'fail') {
      if (c.offenders?.length) {
        const list = el('ul', 'insp-out');
        for (const o of c.offenders) {
          const li = el('li');
          li.append(el('code', 'insp-out-path', cleanText(redactLog(o.path), 300)), el('span', 'insp-out-why', ` ${cleanText(redactLog(o.why), 300)}`));
          list.append(li);
        }
        found.append(list);
      } else found.append(el('pre', 'check-detail-full insp-prose', cleanLog(redactLog(c.detail ?? ''))));
    } else found.append(para('insp-scope-ok', cleanText(c.detail, 240) || 'Every changed file is inside the scope.'));
    grid.append(allowed, found);
    return pageSection({ sec: 'scope', cls: 'insp-scope', name: RUN_WORDS.scope, count: scope.length ? `${scope.length} ${scope.length === 1 ? 'path' : 'paths'}` : '', key: [RUN_WORDS.scopeKey], lead: [grid] }, open);
  }

  // ---------------------------------------------------------------- design

  function designSection(i: InspectionView): HTMLElement | null {
    const c = i.checks.find((x) => x.name === 'design');
    const d = i.design;
    if (!c && !d) return null;
    const lead: Array<Node | null> = [];
    let rows: PageRow[] = [];
    if (!d) lead.push(empty(cleanText(c?.detail, 300)));
    else {
      lead.push(readoutRow([{ v: d.before === null ? 'none' : String(d.before), k: 'before' }, { v: String(d.after), k: 'after, of 10', tone: d.after >= 6 ? 'ok' : 'fail' }, ...(d.diffOnly ? [{ v: 'diff only' }] : [])]));
      if (d.diffOnly) lead.push(para('insp-design-said', `Judged on the diff alone: nothing to render. The repo has no screenshot script and nothing the city can preview, so the vision judge read the change as text and scored it ${d.after} of 10.`));
      // The judge's own notes, as the guild carries them.
      const notes = cleanText(redactLog(c?.notes ?? ''), 2000);
      if (notes) lead.push(el('blockquote', 'insp-note', notes));
      if (!d.diffOnly) {
        if (!d.shots.length) lead.push(empty('No screenshots were kept.'));
        rows = d.shots.map((s, n) => {
          const k = osKey(RUN_WORDS.seeShots, 'look', () => openShots(i, s), { className: 'insp-shots-btn' });
          k.dataset.focus = `shots:${n}`;
          k.setAttribute('aria-label', `See the shots of ${cleanText(s.route, 120)}`);
          const both = !!s.before && !!s.after;
          return { cls: 'insp-route-row', data: { route: s.route }, title: cleanText(s.route, 120), reads: [{ v: both ? 'before and after' : s.after ? 'after only' : 'no shot' }], inst: k, why: [] };
        });
      }
    }
    return pageSection({ sec: 'design', cls: 'insp-design', name: RUN_WORDS.design, count: d ? `${d.before === null ? 'no score' : d.before} before, ${d.after} after` : '', key: [RUN_WORDS.designKey], lead, rows }, open);
  }

  function costSection(i: InspectionView): HTMLElement {
    return para('fp-empty insp-cost', i.cost > 0 ? `The inspection cost ${money(Math.round(i.cost * 100) / 100)} credits, paid by the city.` : 'No model was called for this inspection.');
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (!page.shown || !insp) return;
    const i = insp;
    const j = job?.job ?? null;
    page.setTrail([
      ['Jobs', placeHref('jobs')],
      [`${shortName(i.repo)}${j?.issue != null ? ` #${j.issue}` : ''}`, placeHref('job', i.jobId)],
      [RUN_WORDS.inspection, null],
    ]);
    const v = verdict(i);
    const name = inspectionTitle(i);
    page.sheet.root.dataset.verdict = v.state;
    if (title.dataset.text !== name) {
      title.dataset.text = name;
      const mark = el('i', `verdict-mark ${v.state}`);
      mark.setAttribute('aria-hidden', 'true');
      title.replaceChildren(mark, el('span', 'verdict-text', name));
    }
    const run = job?.runs.find((r) => r.id === i.runId);
    const when = new Date(i.at);
    const date = Number.isNaN(when.getTime()) ? '' : ` on ${when.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} at ${clock(when)}`;
    title.title = `${cleanText(j?.title ?? '', 160) || 'The change'}${run ? `, the work of ${names.agent(run.agentId)} of ${names.firm(run.firmId)}` : ''}, inspected${date}.`;

    const figs = inspectionReadouts(i);
    const passed = i.checks.filter((c) => c.status === 'pass').length;
    drawIn(reads, JSON.stringify([figs, passed, i.checks.length]), () => [readoutRow(figs), i.checks.length ? tickStrip(passed, i.checks.length, 'ip-ticks') : null]);
    drawIn(keys, JSON.stringify([i.runId, i.jobId]), () => [lookLink('insp-run-link', RUN_WORDS.theRun, 'run', i.runId), lookLink('insp-job-link', RUN_WORDS.theJob, 'job', i.jobId)]);
    const held = runHeld(j);
    const why = i.inconclusive ? cleanText(i.inconclusive, 300) : '';
    drawIn(note, JSON.stringify([held, why]), () => [held ? el('p', 'jp-held rn-held', held) : null, why && !held ? el('p', 'rn-parked', `Inconclusive: ${why.replace(/[.]$/, '')}. It is never a strike; the job goes back on the board without spending an attempt.`) : null]);
    slim.title.textContent = name;
    slim.figs.textContent = figs.map((f) => `${f.v}${f.k ? ` ${f.k}` : ''}`).join('   ');

    drawIn(parts.checks, JSON.stringify([i.id, i.checks]), () => [checksSection(i)]);
    drawIn(parts.review, JSON.stringify([i.id, i.checks.find((c) => c.name === 'review'), i.reviewerAgentId, i.reviewerModel, names.agent(i.reviewerAgentId ?? '')]), () => [reviewSection(i)]);
    drawIn(parts.scope, JSON.stringify([i.id, i.checks.find((c) => c.name === 'scope'), j?.scope]), () => [scopeSection(i)]);
    drawIn(parts.design, JSON.stringify([i.id, i.design, i.checks.find((c) => c.name === 'design')]), () => [designSection(i)]);
    drawIn(parts.cost, JSON.stringify([i.id, i.cost]), () => [costSection(i)]);

    if (j) page.setSubject(pageSubject(j, (at) => !!opts.city?.frameOf(at)), { name: shortName(i.repo), figure: figs[0]?.v ?? '' });
    page.setStream([shortName(i.repo), ...figs.map((f) => f.v)].map((w) => cleanText(w, 40)).filter(Boolean));
  }

  function clear(): void {
    insp = null;
    job = null;
    title.replaceChildren();
    title.dataset.text = '';
    title.title = '';
    slim.title.textContent = '';
    slim.figs.textContent = '';
    for (const host of [reads, keys, note, ...Object.values(parts)]) forget(host);
    page.setTargets([]);
  }

  return {
    show(next) {
      const changed = next !== id;
      id = next;
      if (changed) {
        if (term.isOpen()) term.close();
        open.clear();
        clear();
        page.setSubject(null);
      }
      if (!page.shown) {
        page.show();
        unlisten = opts.listen(onEvent);
      }
      if (changed) body.scrollTop = 0;
      read();
    },
    hide() {
      if (term.isOpen()) term.close();
      page.hide();
      unlisten?.();
      unlisten = null;
    },
  };
}
