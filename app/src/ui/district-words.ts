/**
 * The district page's words (Task 40), kept apart from its DOM so they can be
 * tested: where a check came from, which screenshot routes it accepts, and
 * the lessons the repo taught the city.
 */
import type { CheckField, Repo, RepoChecks } from '../../../shared/types.js';

/** A route to shoot: a path from the site's root, with no space, control character or backslash (as the engine accepts it). */
const ROUTE = /^\/[^\x00-\x1f\x7f\s\\]{0,199}$/;

export function isRoute(v: string): boolean {
  return ROUTE.test(v);
}

/**
 * Where a check came from: none when it is empty (whoever emptied it), set
 * by you when he changed it, else detected. Checks set by hand before the
 * engine kept track of each one read as set by you.
 */
export function sourceOf(checks: RepoChecks | null, field: CheckField): 'set by you' | 'detected' | 'none' {
  const v = checks?.[field];
  const has = Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined;
  if (!has) return 'none';
  if (checks?.setByYou?.includes(field)) return 'set by you';
  return checks?.detected === false && !checks.setByYou ? 'set by you' : 'detected';
}

/** The lessons section's title. */
export const LESSONS_TITLE = 'Lessons';

/** What the lessons section says under its title: where they come from and who reads them. */
export const LESSONS_NOTE = 'What this repo taught the city. Every plan and every run on it reads these.';

/** The repo's lessons as plain lines, oldest first, each ending in a full stop; empty when it has none. */
export function lessonLines(r: Pick<Repo, 'lessons'>): string[] {
  return (r.lessons ?? [])
    .map((l) => String(l?.text ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((t) => (/[.!?]$/.test(t) ? t : `${t}.`));
}
