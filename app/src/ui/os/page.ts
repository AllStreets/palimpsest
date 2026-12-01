/**
 * The page shell (screens redesign stage 5, Task 14): a page is a screen
 * (mountScreen) about one thing, its subject: a floor, a firm, an agent or a
 * district. It has the screen's panel, brackets, rail, panes, stream, keys,
 * readouts and pins, and two things more: a trail back to where it was
 * opened from, over its title, and its subject pinned and locked while no
 * row is aimed at.
 *
 * The subject is a target of its own (preflight F2): appended after the
 * page's rows with a reserved id, so the shell's fallback rule stands as it
 * is (left out, the first target; null, no lock). When a row already stands
 * on the subject, that row carries it and no second target is made. With
 * the subject taken off (setSubject(null)), nothing is locked until a row is
 * aimed at.
 *
 * The trail is the shell's (preflight F14): `setTrail` writes its steps as
 * text, each but the last a link, and School's pages, which stay on
 * mountScreen, write theirs through it too. The panel is wider than a
 * screen's, by the rule the detail sheet had (page.css).
 *
 * Untrusted text never reaches markup: the trail's steps and the subject's
 * name are set as text. Styles are in page.css; this module brings none, so
 * it runs in node for its tests.
 */
import { el } from '../controls.js';
import type { PinTarget } from './pins.js';
import { mountScreen, type OsScreen, type ScreenOptions } from './screen.js';
import { parseSubject, type Subject } from './subject.js';

export interface PageOptions extends ScreenOptions {
  /** The page's own subject, locked while no row is: its floor, firm, agent or district. */
  subject?: string;
}

export interface OsPage extends OsScreen {
  trail: HTMLElement;
  setTrail(steps: Array<[string, string | null]>): void;
  /**
   * The subject the page is about; null takes the lock off. `tag` names its pin (the title by default) and gives it a
   * figure: the job page names its repo's district by the repo, as Jobs does, not by the job's title.
   */
  setSubject(at: string | null, tag?: { name: string; figure?: string }): void;
}

/** The subject's own target id: reserved, so no row's id is ever it. */
export const SUBJECT_TARGET = 'page:subject';

/** The mark the subject's pin and lock carry in place of a number: the palette's designator for its kind. */
const SUBJECT_MARK: Record<Subject['kind'], string> = { repo: 'RP', floor: 'JB', firm: 'FM', agent: 'AG', campus: 'SC' };

/**
 * The page's targets and its fallback: the rows, then the subject as a target of its own unless a row already stands
 * on it. A fallback left out (undefined) is the subject (the row on it, or its own target), or no lock when there is
 * no subject; an explicit fallback (an id, or null for none) binds as the shell's does.
 */
export function pageTargets(rows: PinTarget[], subject: { at: string; name: string; figure?: string } | null, fallback?: string | null): { targets: PinTarget[]; fallback: string | null | undefined } {
  if (!subject) return { targets: rows, fallback: fallback === undefined ? null : fallback };
  const carrier = rows.find((t) => t.at === subject.at);
  const kind = parseSubject(subject.at)?.kind;
  const targets = carrier ? rows : [...rows, { id: SUBJECT_TARGET, n: 0, at: subject.at, name: subject.name, figure: subject.figure ?? '', tone: 'quiet' as const, ...(kind ? { mark: SUBJECT_MARK[kind] } : {}) }];
  return { targets, fallback: fallback === undefined ? (carrier?.id ?? SUBJECT_TARGET) : fallback };
}

/** The trail: "Jobs / harbor-ledger #214 / Run", each step but the last a link, all set as text. Unchanged steps write nothing. */
export function setTrail(trail: HTMLElement, steps: Array<[string, string | null]>): void {
  const key = JSON.stringify(steps);
  if (trail.dataset.key === key) return;
  trail.dataset.key = key;
  trail.replaceChildren();
  steps.forEach(([text, href], i) => {
    if (i > 0) trail.append(el('span', 'detail-trail-sep', '/'));
    if (href) {
      const a = el('a', 'detail-trail-link', text);
      a.href = href;
      trail.append(a);
    } else trail.append(el('span', 'detail-trail-here', text));
  });
}

/** An empty trail, named for a screen reader: the page shell's, and School's over its own pages. */
export function createTrail(): HTMLElement {
  const trail = el('nav', 'detail-trail os-trail');
  trail.setAttribute('aria-label', 'Where this is');
  return trail;
}

export function mountPage(parent: HTMLElement, name: string, o: PageOptions): OsPage {
  const screen = mountScreen(parent, name, o);
  screen.sheet.root.classList.add('os-page');
  const title = screen.head.querySelector<HTMLElement>('.sheet-title');
  const trail = createTrail();
  screen.head.insertBefore(trail, title);

  let subject: string | null = o.subject ?? null;
  let tag: { name: string; figure?: string } | undefined;
  let rows: PinTarget[] = [];
  let fallback: string | null | undefined;
  /** The page's rows and its subject to the shell; the subject's pin is named by the title as it stands now. */
  const apply = (): void => {
    const p = pageTargets(rows, subject ? { at: subject, name: tag?.name ?? (title?.textContent ?? '').trim(), figure: tag?.figure } : null, fallback);
    screen.setTargets(p.targets, p.fallback);
  };
  if (subject) apply();

  return {
    sheet: screen.sheet,
    panel: screen.panel,
    head: screen.head,
    list: screen.list,
    trail,
    setTrail: (steps) => setTrail(trail, steps),
    setSubject(at, next) {
      if (at === subject && next?.name === tag?.name && next?.figure === tag?.figure) return;
      subject = at;
      tag = next;
      apply();
    },
    setTargets(t, f) {
      rows = t;
      fallback = f;
      apply();
    },
    setStream: (words) => screen.setStream(words),
    show: () => screen.show(),
    hide: () => screen.hide(),
    get shown() {
      return screen.shown;
    },
  };
}
