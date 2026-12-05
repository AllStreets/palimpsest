/**
 * Settings' words, kept apart from the page so they can be read and tested
 * alone: how a plan window reads on the page, and the one plain line under
 * each control a first-time reader would otherwise have to guess at. Since
 * screens redesign stage 5 (Task 9) also his privacy promises, the numbers
 * Caps sets, the governor's model, the head's figures and each provider's
 * readouts.
 */
import { localDay } from '../../../shared/day.js';
import { todayCap } from '../../../shared/market-rules.js';
import type { Grant, ProviderUsage, Settings, UsageWindow } from '../../../shared/types.js';
import type { Weight } from './os/control.js';
import type { Readout } from './os/readout-model.js';
import type { Tone } from './os/tokens.js';

/**
 * A window as Settings shows it: the figure as it stands now (the one the
 * brief and the treasury show, from GET /api/usage `now`), and how many
 * points of it the city spent since his last reading. With no figure for
 * now, the reading alone.
 */
export function settingsWindow(now: number | null | undefined, reading: UsageWindow | null | undefined): { pct: number; since: number } | null {
  if (!reading) return null;
  const read = Math.max(0, Math.min(100, Math.round(reading.usedPercentage)));
  if (typeof now !== 'number') return { pct: read, since: 0 };
  const pct = Math.max(0, Math.min(100, now));
  return { pct, since: Math.max(0, pct - read) };
}

/** The window as one line of the page: "45% used, 1 point of it by the city since your last reading; resets at 11:31." */
export function windowSentence(w: { pct: number; since: number }, reset: string): string {
  const since = w.since > 0 ? `, ${w.since} ${w.since === 1 ? 'point' : 'points'} of it by the city since your last reading` : '';
  return `${w.pct}% used${since}${reset ? `; ${reset}` : ''}.`;
}

/** Under the usage hook. */
export const HOOK_NOTE = 'It runs your own statusline as before and writes down only how much of your plan is used, so the city knows what it may spend.';

/** Under the API key's field. */
export const KEYCHAIN_NOTE = "The key goes into your Mac's keychain, never into a file; the city reads it only to call the API for a firm.";

/** Beside the API's daily limit. */
export const API_DAILY_NOTE = 'The most the firms may spend on the API in a day; past it, no firm calls the API until midnight.';

/** Under the API's switch and limit while no key is stored. */
export const API_NEEDS_KEY = 'These stay off until you store a key above.';

/** Whether the API's switch and daily limit are off: until a key is known to be stored (only whether one exists is ever read, never the key). */
export const apiControlsOff = (keySet: boolean | null): boolean => keySet !== true;

/** What the Quality row says under the picker: the note, the one button it offers (or none), and the line under the button (or none). */
export interface QualityNote {
  text: string;
  button: string | null;
  line: string | null;
}

/**
 * The city reads quality once when it opens, so the row compares the stored
 * choice with what the city draws at now. After the city stepped down by
 * itself the stored High still reads High, so the row says what the city
 * is drawing at and offers the way back; the engine is its own launchd
 * process, so a reopen costs the runs, bids and the school nothing.
 */
export function qualityNote(o: { stored: 'high' | 'medium'; drawn: 'high' | 'medium'; drop: { fps: number | null } | null }): QualityNote {
  if (o.stored === o.drawn) return { text: 'Read when the city opens.', button: null, line: null };
  if (o.drop && o.drawn === 'medium') {
    const at = o.drop.fps ? ` at ${Math.round(o.drop.fps)} fps` : '';
    return {
      text: `Drawing at medium now: the city stepped down by itself${at}.`,
      button: 'Reopen at high',
      line: 'Runs, bids and the Institute keep going while it reopens.',
    };
  }
  return { text: 'Takes effect when the city reopens.', button: 'Reopen now', line: null };
}

// ---------------------------------------------------------------- screens redesign stage 5, Task 9

/** What leaves this Mac, word for word. */
export const LEAVES =
  "gh calls, your own claude CLI's calls to Anthropic made on your login exactly as when you use it yourself, package downloads from the registries a job needs, and, only if you turn it on, Anthropic API calls on your key. Ollama stays on this Mac.";

/** His privacy promises, label and text, word for word. They are promises, so none is cut. */
export const PRIVACY: ReadonlyArray<readonly [string, string]> = [
  ['Leaves this Mac', LEAVES],
  ['Stays here', 'Repo mirrors, the city, the ledger, every job and its work, and usage readings, all in ~/Library/Application Support/Palimpsest.'],
  ['Never read', "Your Claude, Codex and Gemini logins. Claude usage comes from the statusline hook; Codex and Gemini usage from those CLIs' own logs, read only. Palimpsest keeps no GitHub token."],
  ['Never shown', 'Your API key. It lives in your keychain, is read there only to make a call, and never comes back to this page.'],
  [
    'Audits',
    "An audit reads a fresh clone of your repo on this Mac inside the same sandbox as a job, and only changes nothing; what leaves is the same as a job's: your own claude CLI's calls on your login, or nothing for a local model. A repo whose market is off is audited only when you ask.",
  ],
  [
    'Training',
    'Training happens on this Mac and nothing it learns leaves it. Arenas are built only from repos whose market you turned on, and only when you click. The one download is the base model, when you click Download.',
  ],
  ['Never sent', 'No analytics, no telemetry, no account.'],
];

/** Each provider's name, and how it reaches its models, beneath the name. */
export const PROVIDER_HOW: Record<ProviderUsage['provider'], [string, string]> = {
  claude: ['Claude', 'through your Claude Code'],
  'anthropic-api': ['Anthropic API', 'on a key of your own'],
  ollama: ['Ollama', 'local models on this Mac'],
  openai: ['OpenAI', "the Codex CLI's own logs, read only"],
  gemini: ['Gemini', "the Gemini CLI's own logs, read only"],
  mlx: ['MLX', 'on-device, Apple silicon'],
};

/** The two qualities, each with its name and what it draws. */
export const QUALITIES: ReadonlyArray<readonly [Settings['quality'], string, string]> = [
  ['high', 'High', 'Full shadows and reflections'],
  ['medium', 'Medium', 'Lighter shadows, for older Macs'],
];

/** The other lines Settings says, each under or beside its control, word for word. */
export const SETTINGS_LINES = {
  facts: "Where the city's work runs, what it may spend, and what leaves this Mac.",
  awake: 'Keeps the Mac awake while the city is working.',
  awakeNote: 'Only while a run is under way. The display may still sleep, and closing the lid still sleeps the Mac.',
  capsFoot: 'The most of each usage window the city may spend, and how much of it runs at once. The treasury shows them against your plan.',
  audit: "Audit a repo's README once, when you turn its market on",
  auditNote: 'A repo is audited by itself only once, the first time its market opens; any repo can be audited from its district page at any time.',
  auditModelNote: 'auto is Claude Sonnet when your plan has room, else the largest local coder; or name a model as ollama:<name> or claude:<name>.',
  analysisFoot: 'What the README audit may use. Its spend counts in the caps above, and the treasury shows it.',
  autonomyFoot: 'The Institute asks for one kind of work on one repo at a time, once the master has agreed with you on 50 of that kind at 95%, its last ten there too; beside each pair stands the agreement on that kind across all repos, with its count. A grant lets the city act only where the master is at least 90% sure; it is suspended when the agreement falls short and revoked by your revert. Taking one back keeps it quiet for 30 days; you can grant it again here.',
  autonomyNone: 'No autonomy has been asked for yet. The Institute asks only once the master is trusted and has agreed with you on 50 decisions of a kind at 95%.',
  autonomyOff: 'No autonomy has been asked for. The Institute is off, so it asks for none.',
  pricing: 'Show pricing hints',
  pricingNote: "Each open job's size within its tier and a flag when it is unlikely to clear at its value, and suggested tier values in the Treasury. Shown only: no value, price or pay changes.",
  killNote: 'Stops new runs at once, and running ones within five seconds; nothing starts again until you turn it off. It writes a stop file in the data folder, and off removes it.',
} as const;

/** Settings' School section, its rows' labels and lines, word for word (settings-school.ts). */
export const SCHOOL_LINES = {
  run: 'Run the Institute',
  runText: 'Off by default. While on, the city trains its nets at night, races agents on arenas you build, and trains coders on this Mac.',
  window: 'Train between',
  windowOf: 'local time, nightly; it may cross midnight',
  idle: 'Only after the Mac has been idle for',
  idleOf: 'minutes, 5 to 120, before a LoRA, an arena or a voyage starts',
  lowPower: 'Train in Low Power mode on power',
  lowPowerOff: 'Off by default: training waits while the Mac is in Low Power mode.',
  now: 'Train now',
  nowNote: 'For three hours it trains outside the window and without the idle wait; never on battery, warm or short of disk.',
  credits: 'The Institute may spend on Claude each day',
  creditsNote: "It takes one of the city's Claude slots and waits while you are using Claude.",
  designer: 'Design agents with',
  designerNote: "The model that writes a voyage's children from their parents; on Claude it spends the allowance above.",
  commits: 'Count my own commits as verified work',
  commitsText: 'Commits that touched source, lasted 30 days with no revert or fix, and pass their tests. This goes beyond changes the guild inspected.',
  taste: 'Read your taste from Understudy',
  tasteText: 'Read only, on this Mac. Your taste statements are also added to the bar every UI change in the market is judged against.',
  base: 'Base model for coders',
  baseNote: 'Your Hugging Face login is not sent.',
  trainer: 'Trainer',
  trainerNote: 'MLX in its own environment, beside the app; it runs offline in a sandbox.',
  foot: 'The Institute trains only when the gate holds: on power, idle, inside the window, cool, with disk, and no local job waiting. Its Claude spend counts in the caps above, and the treasury shows it with its training.',
} as const;

/** Every Settings control that sends a write. */
export type SettingsControl = 'apiEnabled' | 'apiDaily' | 'keyStore' | 'keyRemove' | 'hook' | 'keepAwake' | 'dayCapPct' | 'nightCapPct'
  | 'hardStopPct' | 'claudeConcurrency' | 'localConcurrency' | 'bidWindowSec' | 'auditOnConnect' | 'auditModel' | 'auditMaxCredits'
  | 'schoolEnabled' | 'schoolOther' | 'schoolCredits' | 'trainNow' | 'stopTraining' | 'downloadBase' | 'grant' | 'regrant'
  | 'decline' | 'revoke' | 'quality' | 'kill' | 'pricingHints';

/**
 * Each Settings control's weight, from the plan's Task 10 table. Task 11
 * reads every data-weight from here. Grant means the city may act outside
 * its own books without asking him again; credits spent inside his caps are
 * spend. So the only grants are the API switch (his own dollars, no ask per
 * run), Grant and Grant it again. The kill switch is decide: stopping gives
 * no authority. `schoolOther` is School hours, idle wait, Low Power,
 * designer, understudy and commits as work.
 */
export const SETTINGS_WEIGHT: Readonly<Record<SettingsControl, Weight>> = Object.freeze({
  apiEnabled: 'grant',
  apiDaily: 'spend',
  keyStore: 'decide',
  keyRemove: 'decide',
  hook: 'decide',
  keepAwake: 'decide',
  dayCapPct: 'spend',
  nightCapPct: 'spend',
  hardStopPct: 'spend',
  claudeConcurrency: 'spend',
  localConcurrency: 'spend',
  bidWindowSec: 'decide',
  auditOnConnect: 'spend',
  auditModel: 'decide',
  auditMaxCredits: 'spend',
  schoolEnabled: 'spend',
  schoolOther: 'decide',
  schoolCredits: 'spend',
  trainNow: 'spend',
  stopTraining: 'decide',
  downloadBase: 'decide',
  grant: 'grant',
  regrant: 'grant',
  decline: 'decide',
  revoke: 'decide',
  quality: 'decide',
  kill: 'decide',
  pricingHints: 'decide',
});

/** The numbers Caps sets. */
export type NumberKey = 'dayCapPct' | 'nightCapPct' | 'hardStopPct' | 'claudeConcurrency' | 'localConcurrency' | 'bidWindowSec';

/**
 * Each number Caps sets: its range, its step for the arrow keys, its unit,
 * its short label beside the field (`of`), and the full line that waits
 * behind Why (`why`). Until Task 11 rebuilds the screen, the old screen
 * still shows `why` beside the field, as it always has.
 */
export const NUMBERS: ReadonlyArray<{ key: NumberKey; label: string; cls: string; lo: number; hi: number; step: number; unit: string; of: string; why: string; aria: string }> = [
  { key: 'dayCapPct', label: 'By day', cls: 'cap-day', lo: 0, hi: 100, step: 5, unit: '%', of: 'of each window', why: 'of each window', aria: 'By day, percent of each usage window' },
  { key: 'nightCapPct', label: 'By night', cls: 'cap-night', lo: 0, hi: 100, step: 5, unit: '%', of: 'of each window', why: 'of each window, for work nobody is watching', aria: 'By night, percent of each usage window' },
  { key: 'hardStopPct', label: 'Hard stop', cls: 'cap-hardstop', lo: 50, hi: 95, step: 5, unit: '%', of: 'of either window', why: 'of either window, whoever spent it: no Claude work starts past it', aria: 'Hard stop, percent of either window' },
  { key: 'claudeConcurrency', label: 'Claude at once', cls: 'cap-claude', lo: 1, hi: 4, step: 1, unit: '', of: 'runs at a time', why: 'runs on your plan at a time, 1 to 4', aria: 'Claude runs at once, 1 to 4' },
  { key: 'localConcurrency', label: 'Local at once', cls: 'cap-local', lo: 1, hi: 4, step: 1, unit: '', of: 'runs at a time', why: 'Ollama runs at a time, 1 to 4', aria: 'Local runs at once, 1 to 4' },
  { key: 'bidWindowSec', label: 'Bid window', cls: 'cap-bidwindow', lo: 30, hi: 600, step: 30, unit: 's', of: 'to bid', why: 'for the firms to bid on a new job, 30 to 600', aria: 'Bid window in seconds, 30 to 600' },
];

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clampPct = (n: number): number => Math.max(0, Math.min(100, n));

/** A mark on the governor's scale: which cap it is, where it stands (0 to 100) and its name. */
export interface GovernorMark {
  key: 'dayCapPct' | 'nightCapPct' | 'hardStopPct' | 'todayCapPct';
  at: number;
  label: string;
}

/**
 * The governor (Task 11's signature): a usage scale from 0 to 100 with the
 * live reading as its run, By day, By night and the hard stop as marks, and
 * today's limit while its day is today (clamped as the engine clamps it,
 * shared todayCap). The run is the fuller of the two windows, since the hard
 * stop holds on either; `over` is true once the run reaches the hard stop.
 * A cap that is not a number is no mark. With no reading there is no run,
 * and the marks still stand.
 */
export function governorModel(
  s: Pick<Settings, 'dayCapPct' | 'nightCapPct' | 'hardStopPct' | 'todayCapPct'>,
  reading: { fiveHour: number | null; sevenDay: number | null } | null,
  now: number = Date.now(),
): { now: number | null; marks: GovernorMark[]; over: boolean } {
  const read = [reading?.fiveHour, reading?.sevenDay].filter(finite);
  const run = read.length ? clampPct(Math.max(...read)) : null;
  const marks: GovernorMark[] = [];
  const mark = (key: GovernorMark['key'], at: unknown, label: string): void => {
    if (finite(at)) marks.push({ key, at: clampPct(at), label });
  };
  mark('dayCapPct', s.dayCapPct, 'By day');
  mark('nightCapPct', s.nightCapPct, 'By night');
  mark('hardStopPct', s.hardStopPct, 'Hard stop');
  const day = localDay(now);
  if (s.todayCapPct?.day === day && finite(s.todayCapPct.pct) && finite(s.hardStopPct)) mark('todayCapPct', todayCap(s, day), "Today's limit");
  return { now: run, marks, over: run !== null && finite(s.hardStopPct) && run >= s.hardStopPct };
}

/**
 * Settings' head figures: whether the city runs (stopped is a fail readout,
 * as on the kill switch's own row, preflight F9), By day, the hard stop,
 * and how many grants stand now.
 */
export function settingsFigures(s: Pick<Settings, 'dayCapPct' | 'hardStopPct'>, stopped: boolean, grants: Grant[]): Array<{ value: string; label: string; tone?: Tone | 'hot' }> {
  const pct = (n: number): { value: string; tone?: Tone } => (finite(n) ? { value: `${n}%` } : { value: 'unset', tone: 'quiet' });
  const standing = grants.filter((g) => g.state === 'granted').length;
  return [
    { value: stopped ? 'stopped' : 'running', label: 'the city', tone: stopped ? 'fail' : 'ok' },
    { ...pct(s.dayCapPct), label: 'by day' },
    { ...pct(s.hardStopPct), label: 'hard stop' },
    { value: String(standing), label: standing === 1 ? 'grant standing' : 'grants standing' },
  ];
}

/** A provider's state as one word, and its tone. */
const PROVIDER_STATE: Record<ProviderUsage['status'], Readout> = {
  ready: { v: 'ready', tone: 'ok' },
  off: { v: 'off', tone: 'quiet' },
  'not-found': { v: 'not found', tone: 'quiet' },
  later: { v: 'later', tone: 'quiet' },
  unknown: { v: 'not read', tone: 'warn' },
};

const counted = new Intl.NumberFormat('en-US');
const windowName = (label: string): string => (label === '5 hours' ? 'five hours' : label);
const dollars = (n: number): string => `$${(finite(n) ? n : 0).toFixed(2)}`;
const tokens = (n: number): string => counted.format(finite(n) ? n : 0);

/**
 * What a provider reads now, as readouts: its state, then (while it is
 * ready) each plan window it reports, its tokens or its dollars, and the
 * models installed. A window not read says so; no figure is NaN or empty.
 */
export function providerReadouts(p: ProviderUsage): Readout[] {
  const out: Readout[] = [{ ...PROVIDER_STATE[p.status] }];
  if (p.status !== 'ready') return out;
  for (const w of p.windows) out.push(finite(w.usedPct) ? { v: `${Math.round(clampPct(w.usedPct))}%`, k: windowName(w.label) } : { v: 'unread', k: windowName(w.label), tone: 'quiet' });
  if (p.tokens) out.push({ v: tokens(p.tokens.today), k: 'tokens today' }, { v: tokens(p.tokens.week), k: 'this week' });
  if (p.spendUsd) out.push({ v: dollars(p.spendUsd.today), k: 'today' }, { v: dollars(p.spendUsd.week), k: 'this week' });
  if (p.models) out.push({ v: String(p.models.length), k: p.models.length === 1 ? 'model' : 'models' });
  return out;
}

// ---------------------------------------------------------------- screens redesign stage 5, Task 11

/** A cap that stands as a field under its mark on the governor. Today's limit is set from the Brief, so it has none. */
export type GovernorField = 'dayCapPct' | 'nightCapPct' | 'hardStopPct';

const MARK_KIND: Record<GovernorMark['key'], 'cap' | 'stop' | 'limit'> = { dayCapPct: 'cap', nightCapPct: 'cap', hardStopPct: 'stop', todayCapPct: 'limit' };

/**
 * The governor's marks as the shared rangefinder draws them (os/readout-model
 * marksModel): By day and By night as caps, the hard stop as the stop, and
 * today's limit as the limit he set. Each label names its figure.
 */
export function governorMarks(g: { marks: GovernorMark[] }): Array<{ key: GovernorMark['key']; at: number; kind: 'cap' | 'stop' | 'limit'; label: string }> {
  return g.marks.map((m) => ({ key: m.key, at: m.at, kind: MARK_KIND[m.key], label: `${m.label} ${Math.round(m.at)}%` }));
}

/** How far the governor's run is drawn: the reading, held at the hard stop, which it cannot pass. No reading, no run. */
export function governorRun(g: { now: number | null; marks: GovernorMark[]; over?: boolean }): number {
  if (g.now === null || !finite(g.now)) return 0;
  const stop = g.marks.find((m) => m.key === 'hardStopPct')?.at;
  return clampPct(Math.min(g.now, stop ?? 100));
}

/** Points apart, on a 0 to 100 scale, at which two fields under their marks would touch. */
const SLOT_GAP = 14;

/**
 * Where each field stands under the governor: at its mark, on the first of
 * two lanes that keeps it clear of the field before it (a third crowding
 * field shares the emptier lane), and read inward from its mark at either
 * end of the scale. Given back in the order given.
 */
export function governorSlots(marks: Array<{ key: GovernorField; at: number }>): Array<{ key: GovernorField; at: number; lane: 0 | 1; anchor: 'start' | 'mid' | 'end' }> {
  const held = marks.map((m, i) => ({ key: m.key, at: finite(m.at) ? clampPct(m.at) : 0, i }));
  const last = [-Infinity, -Infinity];
  const lanes = new Map<number, 0 | 1>();
  for (const m of [...held].sort((a, b) => a.at - b.at || a.i - b.i)) {
    const lane: 0 | 1 = m.at - last[0] >= SLOT_GAP ? 0 : m.at - last[1] >= SLOT_GAP ? 1 : last[0] <= last[1] ? 0 : 1;
    last[lane] = m.at;
    lanes.set(m.i, lane);
  }
  return held.map((m) => ({ key: m.key, at: m.at, lane: lanes.get(m.i) ?? 0, anchor: m.at < 8 ? 'start' : m.at > 92 ? 'end' : 'mid' }));
}

/** A pair's state on its pin, in a word or two. */
const PAIR_STATE: Record<Grant['state'], string> = { asked: 'asked', granted: 'granted', suspended: 'suspended', revoked: 'taken back', declined: 'declined' };

/** Text from a repo name for a pin's tag: no control or direction marks, cut at 40. Set as text, never markup. */
const plainName = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').slice(0, 40);

/**
 * Settings' pins (its one kind of city subject): each autonomy pair on its
 * repo's district, numbered in the list's order. A pair whose grant stands
 * is the grant's tone, red on the city; every other pair is quiet.
 */
export function pairTargets(grants: Grant[]): Array<{ id: string; n: number; at: string; name: string; figure: string; tone: 'grant' | 'quiet' }> {
  return grants.map((g, i) => ({
    id: `pair:${g.kind} ${g.repo}`,
    n: i + 1,
    at: `repo:${g.repo}`,
    name: plainName(g.repo.split('/').pop() ?? g.repo),
    figure: PAIR_STATE[g.state] ?? '',
    tone: g.state === 'granted' ? 'grant' : 'quiet',
  }));
}

/** Where the lock rests while no pair is aimed at: the first standing grant, else nowhere. */
export const pairRest = (targets: Array<{ id: string; tone: string }>): string | null => targets.find((t) => t.tone === 'grant')?.id ?? null;

/**
 * The stream behind Settings' list: each provider's state, then the head's
 * figures, in words. A count leads its words ("1 grant standing"); any other
 * figure follows its label ("by day 60%").
 */
export function settingsStream(providers: ProviderUsage[] | null, figures: Array<{ value: string; label: string }>): string[] {
  const out = providers ? providers.map((p) => `${PROVIDER_HOW[p.provider]?.[0] ?? p.provider} ${PROVIDER_STATE[p.status]?.v ?? 'not read'}`) : ['providers not read'];
  for (const f of figures) out.push(/^\d+$/.test(f.value) ? `${f.value} ${f.label}` : `${f.label} ${f.value}`);
  return out;
}
