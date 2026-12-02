/**
 * The district page's words (Task 40), kept apart from its DOM so they can be
 * tested: where a check came from, which screenshot routes it accepts, and
 * the lessons the repo taught the city.
 * Since stage 5 Task 17, the page's figures, its push mode and protected main,
 * its checks' cap, its halt, its jobs' groups and its tower's ticks too.
 */
import { CHECK_CAP_FACTOR, CHECK_MAX_MS, CHECK_MS, PROTECTED_RECHECK_MS, pushModeRefusal } from '../../../shared/market-rules.js';
import type { CheckField, Floor, Job, JobStatus, Repo, RepoChecks } from '../../../shared/types.js';
import { cleanText, money } from './board.js';
import { ago, plural } from './controls.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';
import { repoReadouts } from './repos-words.js';
import { longDate } from './story.js';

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

// ---------------------------------------------------------------- the page on the screens layer (stage 5, Task 17)


export type Command = 'install' | 'test' | 'typecheck' | 'lint' | 'build' | 'screenshot';

/** The six commands, in the order an inspection meets them, each with what it is for. */
export const CHECK_WORDS: Array<[Command, string, string]> = [
  ['install', 'Install', 'first, with registries open'],
  ['test', 'Test', 'must pass; push mode needs it'],
  ['typecheck', 'Typecheck', 'must pass when set'],
  ['lint', 'Lint', 'must pass when set'],
  ['build', 'Build', 'must pass; push mode needs it'],
  ['screenshot', 'Screenshot', 'renders the routes below'],
];

const minutes = (ms: number): number => Math.round(ms / 60_000);

/** Each check's time cap, sized from the repo's baseline (engine/guild/checks.ts checkCapMs), in his words. */
export const CHECK_CAP_LINE = `Each check may take ${CHECK_CAP_FACTOR} times as long as it took at this repo's baseline, at least ${minutes(CHECK_MS)} and at most ${minutes(CHECK_MAX_MS)} minutes. With no baseline yet, ${minutes(CHECK_MS)} minutes.`;
/** The same, as the checks' figure. */
export const CHECK_CAP_SHORT = `cap ${CHECK_CAP_FACTOR} times its baseline`;

/** Push mode's recheck after its merge (engine/market/ship.ts), in his words. */
export const RECHECK_LINE = 'Under push mode the city merges the change, then installs again and runs the test and the build before it pushes. A recheck that fails sends the change up as a PR.';

/** An engine or GitHub sentence made plain for the screen: no em dash and no "--". */
const plain = (s: string): string => s.replace(/\s*[—–]\s*/g, ', ').replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim();

/**
 * The repo's default branch found protected by push mode (Repo.protectedBranch), or null: the engine's own sentence,
 * when it was found, and the day push mode tries a direct push again (PROTECTED_RECHECK_MS). Past that day the
 * engine no longer takes it for protected, and the line says so. `detail` is what GitHub said, plain.
 */
export function protectedMain(r: Repo, now: number = Date.now()): { head: string; line: string; detail: string; stale: boolean } | null {
  const p = r.protectedBranch;
  if (!p || p.branch !== r.defaultBranch) return null;
  const at = Date.parse(p.at);
  if (!Number.isFinite(at)) return null;
  const branch = cleanText(p.branch, 60);
  const until = at + PROTECTED_RECHECK_MS;
  const stale = now >= until;
  const line = stale
    ? `${branch} was found protected on ${longDate(p.at)}. A week on, push mode tries a direct push again on its next ship.`
    : `${branch} is protected, so push mode opens a PR and merges it. Found ${longDate(p.at)}; push mode tries a direct push again from ${longDate(new Date(until).toISOString())}.`;
  const said = plain(cleanText(p.detail ?? '', 200));
  return { head: `${branch} protected`, line, detail: said ? `GitHub said: ${said.replace(/[.!?]?$/, '.')}` : '', stale };
}

/** Push mode held off (ruling 23): what the repo lacks in a few words, and the engine's reason. Null when it may flip. */
export function pushHeld(r: Repo): { short: string; why: string } | null {
  const why = r.pushMode ? null : pushModeRefusal(r.checks);
  if (!why) return null;
  const c = r.checks;
  const short = !c || (!c.test && !c.build) ? 'needs test, build' : c.build ? 'needs a test' : 'needs a build';
  return { short, why };
}

const ro = (v: string, tone?: Tone): Readout => ({ v, ...(tone ? { tone } : {}) });

/**
 * The page's figures: the Repos row's (halted, floors, audited), then the market, push mode while on, a protected
 * main while the engine takes it for protected, and the strikes short of a halt. An unconnected repo has none.
 */
export function districtReadouts(r: Repo, floors: number | null, now: number = Date.now()): Readout[] {
  if (!r.connected) return [];
  const out = [...repoReadouts(r, floors, '', now)];
  out.push(r.market ? ro('market on') : ro('market off', 'quiet'));
  if (r.pushMode) out.push(ro('push on'));
  const p = protectedMain(r, now);
  if (p && !p.stale) out.push(ro(p.head, 'warn'));
  if (!r.halted && r.strikes > 0) out.push(ro(`${Math.min(3, r.strikes)}/3 strikes`, 'warn'));
  return out;
}

/** The halt, or the strikes short of one, as a title and a sentence. */
export function haltWords(r: Repo, now: number = Date.now()): { title: string; reason: string } {
  if (r.halted) return { title: `Halted ${ago(Date.parse(r.halted.at), now)}`, reason: `${plain(cleanText(r.halted.reason, 300)).replace(/\.?$/, '.')} Its jobs wait, and no new ones open, until you resume.` };
  if (r.strikes === 0) return { title: 'No strikes', reason: 'Its last inspection passed, or none has run. Three failed inspections in a row halt the repo.' };
  return { title: `${plural(r.strikes, 'strike')} of three`, reason: `${r.strikes === 2 ? 'One more failed inspection' : 'Two more failed inspections'} in a row halt the repo. A passing one clears them.` };
}

/** A job's state on the page, as the old list said it. */
export const JOB_WORDS: Record<JobStatus, string> = {
  proposed: 'waiting on you',
  open: 'open',
  bidding: 'bidding',
  awarded: 'awarded',
  running: 'running',
  inspecting: 'inspecting',
  shipping: 'shipping',
  waiting: 'PR open',
  merged: 'merged',
  failed: 'failed',
  closed: 'closed',
  halted: 'halted',
  withdrawn: 'withdrawn',
};

const JOB_TONE: Partial<Record<JobStatus, Tone>> = { proposed: 'warn', merged: 'ok', failed: 'fail', halted: 'fail', closed: 'quiet', withdrawn: 'quiet' };
const LIVE: ReadonlySet<JobStatus> = new Set(['open', 'bidding', 'awarded', 'running', 'inspecting', 'shipping', 'waiting', 'halted']);
const GROUPS: Array<{ key: 'you' | 'live' | 'done'; name: string }> = [
  { key: 'you', name: 'Waiting on you' },
  { key: 'live', name: 'Under way' },
  { key: 'done', name: 'Done' },
];

/** Its jobs as Jobs groups them: waiting on you, under way, done; newest posted first in each. Empty groups go. */
export function jobGroups(jobs: Job[]): Array<{ key: 'you' | 'live' | 'done'; name: string; jobs: Job[] }> {
  const of = (j: Job): 'you' | 'live' | 'done' => (j.status === 'proposed' ? 'you' : LIVE.has(j.status) ? 'live' : 'done');
  const newest = (a: Job, b: Job): number => (Date.parse(b.postedAt) || 0) - (Date.parse(a.postedAt) || 0);
  return GROUPS.map((g) => ({ ...g, jobs: jobs.filter((j) => of(j) === g.key).sort(newest) })).filter((g) => g.jobs.length > 0);
}

/** A job's row as figures: its state, its tier, its worth and where it came from. */
export function jobReadouts(j: Job): Readout[] {
  const from = j.issue !== null && j.issue !== undefined ? `#${j.issue}` : j.source === 'harness' ? 'harness' : j.source === 'proposal' ? 'audit' : j.source === 'deploy-fix' ? 'deploy fix' : j.source === 'dependency' ? 'Dependabot' : '';
  return [ro(JOB_WORDS[j.status] ?? j.status, JOB_TONE[j.status]), ro(j.tier), { v: money(j.value), k: 'cr' }, ...(from ? [ro(from)] : [])];
}

export interface TowerTick {
  id: string;
  state: 'founding' | 'lit' | 'waiting' | 'scar';
  /** What the tick says on hover: the floor's title, and for a floor the market built, that it was built for its job. */
  label: string;
  jobId: string | null;
}

const EARNED_WORD: Record<'lit' | 'waiting' | 'scar', string> = { lit: 'lit', waiting: 'waiting on a merge', scar: 'a scar' };

/**
 * The tower as ticks, ground floor first: each floor a tick naming its title, a floor the firms built naming its job's
 * state. A tower taller than `max` keeps its newest floors. Titles came from GitHub: cleaned, set as text by the page.
 */
export function towerTicks(floors: Floor[], max: number): TowerTick[] {
  return floors.slice(Math.max(0, floors.length - max)).map((f) => {
    const title = cleanText(f.title, 140) || 'A floor';
    if (!f.earned) return { id: f.id, state: 'founding' as const, label: title, jobId: null };
    return { id: f.id, state: f.earned.state, label: `${title}, built for its job, ${EARNED_WORD[f.earned.state]}`, jobId: f.earned.jobId };
  });
}

/** The stream behind the list: the repo's short name, then its figures. */
export function districtStream(r: Repo, floors: number | null, now: number = Date.now()): string[] {
  return [cleanText(r.fullName.split('/')[1] ?? r.fullName, 60), ...districtReadouts(r, floors, now).map((x) => x.v)].filter((w) => /\w/.test(w)).slice(0, 24);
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
