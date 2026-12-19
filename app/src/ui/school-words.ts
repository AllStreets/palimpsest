/**
 * The Institute screen's words (Phase 4 Task 30), kept free of the page so the
 * tests can read them. Every claim carries its number with its interval and
 * n; every empty state says why, in the engine's own words where it has
 * them (a thin net's cause, a gate's reason, a grant's sentence).
 */
import { pctFor } from '../../../shared/credits.js';
import { AGREE, LORA, NET_MIN, rivalWord, SEALED_USES, SURVIVE_DAYS } from '../../../shared/school-rules.js';
import type { Agreement, ArenaInfo, DataMix, GateState, Graduate, Grant, Interval, JobSchool, NetCard, NetName, NetVersion, Prediction, SchoolSettings, TrainKind, TrainState, VoyageView, WorkKind } from '../../../shared/types.js';
import type { SchoolView } from '../api.js';
import type { SCHOOL_SECTIONS } from '../router.js';
import { cleanText } from './board.js';
import { ago, plural } from './controls.js';
import type { Readout } from './os/readout-model.js';
import type { CampusPart } from './os/subject.js';
import type { Tone } from './os/tokens.js';
import { shortDate } from './story.js';
import { clock } from './time-words.js';

/** Labels a net needs before it reports anything: the training rows plus the held-out ones (ruling 11). */
const NEEDS = NET_MIN.train + NET_MIN.heldOut;

export const fixed = (x: number): string => x.toFixed(2);
/** A difference with its sign, a true minus for the negative. */
export const signed = (x: number): string => `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(2)}`;

/** Ends a sentence the engine wrote without its full stop. */
const stop = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);
/** The engine's sentence lowered to follow a colon. */
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

export type Metric = 'brier' | 'mae' | 'agreement' | 'sealed';

const METRIC_WORD: Record<Metric, string> = { brier: 'Brier', mae: 'Error', agreement: 'Agreement', sealed: 'Score' };
const METRIC_N: Record<Metric, string> = { brier: 'held-out row', mae: 'held-out row', agreement: 'decision', sealed: 'sealed task' };

/** "Brier 0.14, 95% interval 0.10 to 0.19, on 64 held-out rows". */
export function intervalText(i: Interval, metric: Metric): string {
  return `${METRIC_WORD[metric]} ${fixed(i.value)}, 95% interval ${fixed(i.lo)} to ${fixed(i.hi)}, on ${plural(i.n, METRIC_N[metric])}`;
}

/** "+0.14, 95% interval +0.06 to +0.22". */
export function diffText(d: { diff: number; lo: number; hi: number }): string {
  return `${signed(d.diff)}, 95% interval ${signed(d.lo)} to ${signed(d.hi)}`;
}

// ---------------------------------------------------------------- the nets

export const NET_LABEL: Record<NetName, string> = {
  'appraiser-pass': 'Appraiser, pass',
  'appraiser-cost': 'Appraiser, cost',
  router: 'Router',
  durability: 'Durability',
  triage: 'Triage',
  taste: 'Taste',
  master: 'Master',
};

/** What each net learns, for the row beneath its name. */
export const NET_LEARNS: Record<NetName, string> = {
  'appraiser-pass': 'whether an awarded bid will merge',
  'appraiser-cost': 'what an awarded bid will cost',
  router: 'which agent to send a job to',
  durability: 'whether a city merge will survive',
  triage: "what the morning's brief should lead with",
  taste: 'which of two UI changes you would keep',
  master: 'what you will decide',
};

/**
 * What a net's rows leave out that tilts what it learns, said beside it. The
 * cost head's rows are runs that ended merged, failed or closed (datasets.ts):
 * a run that hit its credit cap is left out, and those are the dearest runs,
 * so it learns from the cheaper ones and reads costs low.
 */
export const NET_BIAS: Partial<Record<NetName, string>> = {
  'appraiser-cost':
    'It leaves out runs that hit their credit cap, the dearest ones, so it reads costs low.',
};

/** The ledger's shorter line for a net that has a version: its standing and when, the numbers standing in their own cells. */
export function netRowLine(card: NetCard): string {
  const v = card.current;
  if (!v) return netLine(card);
  if (card.status === 'trusted') return `Trusted at v${v.version}, ${shortDate(v.at)}; ${plural(card.history.length, 'version')} so far.`;
  return netLine(card);
}

/** The engine's word for a net with enough labels that has not trained yet (engine/school/nets.ts). */
const NOT_TRAINED = 'Enough labels; not trained yet';

/**
 * A net's line on the school's ledger, saying when an untrained net with
 * enough labels will train, or why it will not: the school off, or the gate
 * shut and what it waits for. The engine's own refusal is kept whole, and
 * any other standing reads as netRowLine says it.
 */
export function untrainedWhen(card: NetCard, school: { enabled: boolean; window: { from: string; to: string }; idleMinutes: number }, light: GateState): string {
  if (card.status !== 'untrained' || (card.reason !== null && card.reason !== NOT_TRAINED)) return netRowLine(card);
  const enough = `${card.labels} labels, enough to train.`;
  if (!school.enabled) return `${enough} The Institute is off, so nothing trains until you turn it on in Settings.`;
  if (light.ok) return `${enough} The gate is open, so it trains on the Institute's next pass.`;
  const when = `It trains in the next window, ${hour(school.window.from)} to ${hour(school.window.to)}, once the Mac is on power and idle ${plural(school.idleMinutes, 'minute')}`;
  return `${enough} ${when}; now training waits: ${light.reason ?? 'the gate did not say why'}.`;
}

/**
 * What the scores on the school screen mean, in plain words: Brier, its
 * range and n, the baseline, and when a net counts as better.
 */
export const SCORE_KEY =
  'Brier says how far a net\'s chances land from what then happened: 0 is perfect, 0.25 is what saying even odds every time would score, and lower is better. Each score is taken on rows the net never trained on, and the range beside it holds the true score 19 times in 20. The baseline is the plain guess a net must beat, the usual rate; a net is trusted only when it beats it across that whole range. The cost net is scored instead by how many credits its guesses miss by.';

export const STATUS_WORD: Record<NetCard['status'], string> = { thin: 'thin', untrained: 'not trained yet', trained: 'trained, not trusted', trusted: 'trusted' };

/**
 * A net's standing in one line: a thin net its counts and cause ("18 of 40
 * labels. No city merge has had 30 days yet."), an untrained one the
 * engine's reason, a trained one why it is not trusted, a trusted one its
 * score with the interval, n and the baseline it beat.
 */
export function netLine(card: NetCard): string {
  const counts = card.reason ?? `${card.labels} of ${card.needs || NEEDS} labels`;
  switch (card.status) {
    case 'thin': {
      if (!card.cause) return stop(counts);
      // The engine's cause often carries the counts itself ("18 of 40 city merges have had 30 days or a revert"): said once.
      const m = /^(\d+) of (\d+)\b/.exec(counts);
      const repeats = m ? new RegExp(`^${m[1]} of ${m[2]}\\b`).test(card.cause) : false;
      return repeats ? stop(card.cause) : `${stop(counts)} ${stop(card.cause)}`;
    }
    case 'untrained':
      return stop(card.reason ?? 'Enough labels; not trained yet');
    case 'trained':
      return stop(card.reason ?? (card.current ? `v${card.current.version} does not beat its baseline on held-out rows` : 'Trained, not yet trusted'));
    case 'trusted': {
      const v = card.current;
      if (!v) return 'Trusted.';
      return `Trusted at v${v.version}: ${intervalText(v.score, v.metric)}, against a baseline of ${fixed(v.baseline.value)}.`;
    }
  }
}

/**
 * The campus's plate in the city, its second line: the nets the school has
 * trained and how many of them are trusted, and its graduates ("4 nets
 * trained, 2 trusted, 1 graduate"); "No net trained yet" before any.
 */
export function campusPlateLine(life: { nets: ReadonlyArray<{ trusted: boolean }>; graduates: ReadonlyArray<unknown> }): string {
  const trained = life.nets.length;
  const trusted = life.nets.filter((n) => n.trusted).length;
  const graduates = life.graduates.length;
  const nets = trained === 0 ? 'No net trained yet' : `${plural(trained, 'net')} trained${trusted ? `, ${trusted} trusted` : ''}`;
  return graduates ? `${nets}, ${plural(graduates, 'graduate')}` : nets;
}

// ---------------------------------------------------------------- the gate

/** A window's edge as Settings stores it, "01:00", "23:30": already the app's clock (time-words.ts). */
const hour = (hhmm: string): string => hhmm;
const hm = (iso: string): string => clock(iso);

/**
 * "Training waits: on battery." or "Training may run: on power in Low Power
 * mode, idle 22 minutes, inside 1:00 to 6:00." The window is the school's
 * setting, since the gate reads only whether it is inside it.
 */
export function gateLine(g: GateState, window?: { from: string; to: string }): string {
  if (!g.ok) return `Training waits: ${g.reason ?? 'the gate did not say why'}.`;
  const parts: string[] = [];
  parts.push(g.power === 'ac' ? (g.powerMode === 1 ? 'on power in Low Power mode' : 'on power') : g.power === 'battery' ? 'on battery' : 'the power source unread');
  if (g.idleMin !== null) parts.push(`idle ${plural(g.idleMin, 'minute')}`);
  if (g.trainNowUntil) parts.push(`on Train now until ${hm(g.trainNowUntil)}`);
  else if (g.inWindow) parts.push(window ? `inside ${hour(window.from)} to ${hour(window.to)}` : 'inside the window');
  return `Training may run: ${parts.join(', ')}.`;
}

// ---------------------------------------------------------------- the master and his kinds

export const KIND_LABEL: Record<WorkKind, string> = {
  'propose:harness': 'Harness proposals',
  'propose:readme-gap': 'README gap proposals',
  'merge:low': 'Low-tier merges',
  'merge:normal': 'Normal-tier merges',
  'merge:high': 'High-tier merges',
  'merge:ui': 'UI merges',
};

export function kindLabel(kind: WorkKind): string {
  return KIND_LABEL[kind] ?? kind;
}

export const SKEWED_LINE = 'You approve nearly all of these, so the master cannot show it knows better than that; this kind may never be offered.';
const NEEDS_LINE = `Autonomy needs ${AGREE.window} at ${Math.round(AGREE.rate * 100)}%.`;

/**
 * A kind's agreement over its window: the count, the rate with its interval,
 * and whether that is enough; the skewed kind says why it may never be offered.
 */
export function agreementLine(a: Agreement): string {
  if (a.skewed) return SKEWED_LINE;
  if (a.rows === 0) return 'No decision of this kind has had a prediction yet.';
  if (!a.rate) return `Agreed with you on ${a.agreed} of ${a.rows} decisions. ${a.eligible ? 'Enough for autonomy.' : NEEDS_LINE}`;
  return `Agreed with you on ${a.agreed} of the last ${a.rows} decisions: ${fixed(a.rate.value)}, 95% interval ${fixed(a.rate.lo)} to ${fixed(a.rate.hi)}. ${a.eligible ? 'Enough for autonomy.' : NEEDS_LINE}`;
}

/** What a kind's score cell says: its count, or in plain words why it has none and cannot be offered. */
export function kindScore(a: Agreement): { text: string; reason: string | null } {
  if (a.skewed) return { text: 'not offerable', reason: 'you approve nearly all of these' };
  if (a.rows === 0) return { text: 'not offerable yet', reason: 'no decision of this kind has had a prediction yet' };
  return { text: `${a.agreed} of ${a.rows}`, reason: null };
}

const times = (n: number): string => (n === 1 ? 'once' : `${n} times`);

/** A grant's state in a sentence, the engine's own reason kept whole where it wrote one. */
export function grantLine(g: Grant, now = Date.now()): string {
  const when = shortDate(g.at);
  switch (g.state) {
    case 'asked':
      return `Asked ${ago(Date.parse(g.at), now)}; waiting on you.`;
    case 'granted':
      return `Granted by you on ${when}; the city has ${g.acted > 0 ? `acted on it ${times(g.acted)}` : 'not acted on it yet'}.`;
    case 'suspended': {
      const why = g.reason ? `: ${lower(stop(g.reason))}` : '.';
      return `Suspended by the Institute${why}${g.acted > 0 ? ` The city acted on it ${times(g.acted)} before.` : ''}`;
    }
    case 'revoked':
      if (g.by === 'revert') return `Revoked by your revert on ${when}${g.reason ? `: ${lower(stop(g.reason))}` : '.'}`;
      return `Taken back by you on ${when}${g.acted > 0 ? `, after the city acted on it ${times(g.acted)}` : ''}${g.quietUntil ? `; not asked again until ${shortDate(g.quietUntil)}` : ''}.`;
    case 'declined':
      return `Declined by you on ${when}${g.quietUntil ? `; not asked again until ${shortDate(g.quietUntil)}` : ''}.`;
  }
}

// ---------------------------------------------------------------- arenas, voyages, the LoRA

/** "11 of 100 verified changes" (the ones the trainer would use), or that there are enough; before any count, that there is none. */
export function loraLine(l: { examples: number; needs: number; readAt?: string | null }): string {
  if (l.readAt === null) return `Not counted yet, ${l.needs} usable changes needed`;
  if (l.examples < l.needs) return `${l.examples} of ${l.needs} verified changes`;
  return `${l.examples} verified changes, enough to train (${l.needs} needed)`;
}

const ASIDE: Array<[string, (n: number) => string]> = [
  ['no-edit', (n) => `${n} change no code`],
  ['not-unique', (n) => `${n} repeat another`],
  ['too-large', (n) => `${n} too big`],
  ['too-long', (n) => `${n} run too long`],
  ['secret', (n) => `${n} touch secrets`],
  ['sealed', (n) => `${n} held back for testing`],
];

/**
 * The quiet line under the count: how many verified changes there were and why some were set aside, with the
 * real counts. Says when it was counted if the history has moved since. Null before any build, and when nothing was set aside.
 */
export function loraSetAside(l: { examples: number; verified: number | null; skipped: Record<string, number>; readAt: string | null; stale: boolean }): string | null {
  if (l.verified === null) return null;
  // The changes that gave no example (Dec 5: one change may give several examples, so never verified less examples).
  const aside = Object.values(l.skipped).reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0);
  let text = `${plural(l.verified, 'verified change')}, `;
  if (aside <= 0) return null; // nothing set aside: the count above already says it
  const why = ASIDE.filter(([k]) => (l.skipped[k] ?? 0) > 0).map(([k, f]) => f(l.skipped[k]));
  text += `${aside} set aside${why.length ? `: ${why.join(', ')}` : ''}`;
  if (l.stale && l.readAt) text += `. Counted ${shortDate(l.readAt)}, before the latest read.`;
  return text;
}

/**
 * What the examples are (Dec 5): "212 source fixes and 30 test writing; 14 big changes split into 41 parts; 3 copies
 * dropped". Since Dec 8 the exploring examples too: "; 12 first steps to find the file", and since Dec 10 the
 * lessons: "; 40 lessons on a planted bug". Null before a build that counted them, and when there are none.
 */
export function loraMix(m: { source: number; tests: number; explore?: number; lesson?: number; splitChanges: number; parts: number; duplicates: number } | null | undefined): string | null {
  if (!m || m.source + m.tests <= 0) return null;
  const parts = [`${m.source === 1 ? '1 source fix' : `${m.source} source fixes`} and ${m.tests} test writing`];
  if (m.explore) parts.push(`${m.explore === 1 ? '1 first step' : `${m.explore} first steps`} to find the file`);
  if (m.lesson) parts.push(`${m.lesson === 1 ? '1 lesson' : `${m.lesson} lessons`} on a planted bug`);
  if (m.splitChanges > 0) parts.push(`${plural(m.splitChanges, 'big change')} split into ${plural(m.parts, 'part')}`);
  if (m.duplicates > 0) parts.push(`${m.duplicates} ${m.duplicates === 1 ? 'copy' : 'copies'} dropped`);
  return parts.join('; ');
}

/**
 * Where a LoRA's examples came from (Stage 6), in plain words: "Trained on 300 verified changes,
 * 120 passes by its own family and 40 by other families (40 from Devstral Small 2 24B)." A set
 * of verified changes alone says no local passes are in it yet. `lead` opens the sentence; a cross
 * says its parents trained on it. Null without a mix.
 */
export function sourcesLine(m: DataMix | null | undefined, labelOf: (base: string) => string = (b) => `base ${b.toUpperCase()}`, lead = 'Trained on'): string | null {
  if (!m) return null;
  const opening = m.merged ? 'Its parents trained on' : lead;
  const verified = plural(m.verified, 'verified change');
  if (m.self + m.cross <= 0) return `${opening} ${verified}. No local passes yet.`;
  const from = Object.entries(m.crossFrom)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([b, n]) => `${n} from ${cleanText(labelOf(b), 60)}`)
    .join(', ');
  const own = `${m.self} ${m.self === 1 ? 'pass' : 'passes'} by its own family`;
  const other = `${m.cross} by other families${from ? ` (${from})` : ''}`;
  return `${opening} ${verified}, ${own} and ${other}.`;
}

/** "47 of 120 graded, 18 kept"; an older row without the counts says how many candidates were kept. */
export function arenaCount(a: { candidates: number; kept: number; graded?: number; untried?: number }): string {
  if (a.graded === undefined) return `${a.kept} of ${plural(a.candidates, 'candidate')} kept`;
  return `${a.graded} of ${a.candidates} graded, ${a.kept} kept`;
}

/** "sealed set used 3 of 10 times". */
export function sealedLine(info: { sealedUses: number }): string {
  if (info.sealedUses === 0) return `sealed set not yet used, ${SEALED_USES} uses allowed`;
  return `sealed set used ${info.sealedUses} of ${SEALED_USES} times`;
}

const place = (v: VoyageView): string => `generation ${v.generation} of ${v.of}, ${v.runs.done} of ${v.runs.of} runs`;

/** Quiet beyond this with the gate open, and a sailing voyage looks stuck. */
export const STUCK_MINUTES = 90;

/** " Last run 4 minutes ago, about 55 runs an hour." and, when stale with the gate open, that it looks stuck; empty without a timestamp. */
function sailingPulse(v: VoyageView, ctx?: { now: number; gateOpen: boolean }): string {
  const last = v.lastRunAt ? Date.parse(v.lastRunAt) : NaN;
  if (!ctx || Number.isNaN(last)) return '';
  const sailed = last - Date.parse(v.startedAt);
  const rate = v.runs.done > 0 && sailed >= 10 * 60_000 ? `, about ${Math.max(1, Math.round((v.runs.done / sailed) * 3_600_000))} runs an hour` : '';
  const ran = ` Last run ${ago(last, ctx.now)}${rate}.`;
  return looksStuck(v, ctx.now, ctx.gateOpen) ? `${ran} It looks stuck: nothing has finished in over ${STUCK_MINUTES} minutes and the gate is open.` : ran;
}

/**
 * The one stuck rule, for the line and the readouts alike: a voyage whose last run finished over STUCK_MINUTES ago
 * while the gate is open. Without a timestamp nothing says it is stuck.
 */
function looksStuck(v: VoyageView, now: number, gateOpen: boolean): boolean {
  const last = v.lastRunAt ? Date.parse(v.lastRunAt) : NaN;
  return !Number.isNaN(last) && gateOpen && now - last > STUCK_MINUTES * 60_000;
}

/** A voyage in one line: how far it has sailed, or why it waits, or what its champion claims. */
export function voyageLine(v: VoyageView, ctx?: { now: number; gateOpen: boolean }): string {
  if (v.queued) return `Queued.${v.reason ? ` ${stop(v.reason)}` : ''}`;
  switch (v.status) {
    case 'sailing':
      return `Sailing: ${place(v)}.${sailingPulse(v, ctx)} A voyage spans several nights.`;
    case 'paused':
      return `Paused at ${place(v)}${v.reason ? `: ${lower(stop(v.reason))}` : '.'}`;
    case 'done': {
      const head = `Done after ${plural(v.generation, 'generation')} and ${plural(v.runs.done, 'run')}.`;
      if (!v.champion) return `${head}${v.reason ? ` ${stop(v.reason)}` : ' No champion was kept.'}`;
      if (v.claim) return `${head} ${v.champion.name} beat every seeded local agent on the sealed tasks.`;
      return `${head} ${v.champion.name} makes no claim${v.reason ? `: ${lower(stop(v.reason))}` : '.'}`;
    }
    case 'failed':
      return `Failed at ${place(v)}${v.reason ? `: ${lower(stop(v.reason))}` : '.'}`;
    case 'capped':
      return `Stopped at the cap at ${place(v)}${v.reason ? `: ${lower(stop(v.reason))}` : '.'}`;
  }
}

// ---------------------------------------------------------------- training

export const TRAIN_KIND: Record<TrainKind, string> = { nets: 'The nets', lora: 'A LoRA', arena: 'An arena build', voyage: 'A voyage', eval: 'A sealed race' };

/** "A LoRA, paused: on battery. 350 of 600 steps, 50 lost to the pause, the optimizer reset." */
export function trainLine(t: TrainState): string {
  const why = t.reason && t.status !== 'done' && t.status !== 'running' ? `: ${lower(stop(t.reason))}` : '.';
  let s = `${TRAIN_KIND[t.kind] ?? t.kind}, ${t.status}${why}`;
  if (t.steps) {
    const bits = [`${t.steps.done} of ${t.steps.of} steps`];
    if (t.steps.lost > 0) bits.push(`${t.steps.lost} lost to the pause`);
    if (t.steps.optimizerReset) bits.push('the optimizer reset');
    s += ` ${bits.join(', ')}.`;
  }
  return s;
}

/** The base model's standing, and how his last download ended. */
export function downloadLine(l: { baseReady: boolean; download: { running: boolean; status: 'ready' | 'failed' | null; reason: string | null } | null }, baseModel: string): string {
  if (l.download?.running) return `Downloading the base model, ${baseModel}.`;
  const head = `The base model, ${baseModel}, is ${l.baseReady ? '' : 'not '}downloaded.`;
  if (!l.baseReady && l.download?.status === 'failed') return `${head} The last download failed${l.download.reason ? `: ${lower(stop(l.download.reason))}` : '.'}`;
  return head;
}

/** The trainer's standing: ready with its versions, or the engine's reason. */
export function trainerLine(t: { ready: boolean; reason: string | null; arch: string | null; mlx: string | null; mlxLm: string | null; pinned: boolean }): string {
  if (!t.ready) return stop(t.reason ?? 'The trainer is not set up on this Mac');
  return `The trainer is ready: ${t.arch ?? 'arch unread'}, mlx ${t.mlx ?? '?'}, mlx-lm ${t.mlxLm ?? '?'}, ${t.pinned ? 'the pinned versions' : 'not the pinned versions'}.`;
}

// ---------------------------------------------------------------- a job (Task 31)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "12 November at 18:30", in local time. */
const writtenAt = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} at ${clock(d)}`;
};

/**
 * The master's guess on a job, written down before he decided: which way it
 * leaned, the probability that he approves, the version and when; or its
 * abstention, in the engine's own reason.
 */
export function masterGuessLine(p: Prediction): string {
  if (p.p === null) return p.reason ? `The master made no guess: ${lower(stop(p.reason.trim()))}` : 'The master made no guess.';
  const verb = p.kind.startsWith('propose:') ? 'accept' : 'merge';
  const from = `${p.version !== null ? `, from v${p.version}` : ''}, written down ${writtenAt(p.at)}.`;
  if (p.p >= 0.5) return `The master guessed you would ${verb} it: ${fixed(p.p)}${from}`;
  return `The master guessed you would not ${verb} it: ${fixed(p.p)} that you would${from}`;
}

/** The other nets on a job, one sentence each, only those that spoke (the school on and the net trusted). */
export function netsOnJob(s: JobSchool, agent: (id: string) => string): string[] {
  const out: string[] = [];
  if (s.appraisal !== null) out.push(`The appraiser gives the awarded bid ${fixed(s.appraisal)} to merge.`);
  const top = s.router.slice(0, 3).map((r) => `${agent(r.agentId)} (${fixed(r.p)})`);
  if (top.length === 1) out.push(`The router would send it to ${top[0]}.`);
  else if (top.length > 1) out.push(`The router would send it first to ${top[0]}, then ${top.length === 2 ? top[1] : `${top[1]} and ${top[2]}`}.`);
  if (s.durability !== null) out.push(`Durability gives the latest inspected run ${fixed(s.durability)} to survive ${SURVIVE_DAYS} days.`);
  return out;
}

// ---------------------------------------------------------------- Settings and the treasury (Task 32)

/** Why "Train now" is held, in the engine's words (gate.ts refuses it off AC power), or null when he may press it. */
export function trainNowHeld(g: GateState): string | null {
  if (g.power === 'ac') return null;
  return g.power === 'battery' ? 'on battery' : 'could not read the power source';
}

/** "until 04:10": when "Train now" ends, in local time. */
export function untilLine(iso: string): string {
  return `until ${clock(iso)}`;
}

/** Said beside the Low Power switch only when the Mac is in Low Power on AC, which is when it matters. */
export function lowPowerNote(g: GateState): string | null {
  return g.power === 'ac' && g.powerMode === 1 ? 'Your Mac is set to Low Power on power; training then runs slower and cooler.' : null;
}

/** "30 credits, 3% of a window": the school's daily Claude allowance against a five-hour window. */
export function dailyCreditsText(n: number): string {
  if (n === 0) return '0 credits, none of a window';
  const pct = Math.round(pctFor(n) * 10) / 10;
  return `${n} credits, ${pct}% of a window`;
}

/** The base model's button: its label, and whether it is downloading or there. */
export function baseButton(l: { baseReady: boolean; download: { running: boolean; status: 'ready' | 'failed' | null; reason: string | null } | null }): { label: string; state: 'none' | 'running' | 'ready' } {
  if (l.baseReady) return { label: 'Ready', state: 'ready' };
  if (l.download?.running) return { label: 'Downloading', state: 'running' };
  return { label: `Download, about ${LORA.gb} GB`, state: 'none' };
}

/** Seconds as a clerk would note hours: "3 h 12 min", "3 h", "42 min". */
export function hoursText(seconds: number): string {
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** "Trained 3 h 12 min on power this week." (training only ever runs on power). */
export function trainedLine(seconds: number): string {
  if (seconds <= 0) return 'Nothing trained this week.';
  if (seconds < 60) return 'Trained under a minute on power this week.';
  return `Trained ${hoursText(seconds)} on power this week.`;
}

// ---------------------------------------------------------------- an agent's page (Task 33)

const ARENA_WORD: Record<'planted' | 'past', string> = { planted: 'planted bugs', past: 'past changes' };

/** "the planted bugs arena on tidewater/harbor-ledger"; "the easy planted bugs arena on ..." for the easy exam tier (Dec 18). */
export function arenaWords(a: { repo: string; kind: 'planted' | 'past'; tier?: 'hard' | 'easy' }): string {
  return `the ${a.tier === 'easy' ? 'easy ' : ''}${ARENA_WORD[a.kind] ?? a.kind} arena on ${a.repo}`;
}

/** Where a bred specialist came from: its generation, the voyage's arena, and who commissioned it. */
export function bredLine(v: { generation: number; commissionedBy: string | null }, arena: { repo: string; kind: 'planted' | 'past' } | null, firm: (id: string) => string): string {
  if (!arena && !v.commissionedBy) return `Bred in generation ${v.generation} of one of the Institute’s own voyages.`;
  const on = arena ? ` on ${arenaWords(arena)}` : '';
  return `Bred in generation ${v.generation} of a voyage${on}, ${v.commissionedBy ? `commissioned by ${firm(v.commissionedBy)}` : 'the Institute’s own'}.`;
}

/** What a graduate was taught on, and the arenas of its sealed race. */
export function graduatedLine(g: { examples: number; arenas: string[] }, arenas: Array<{ id: string; repo: string; kind: 'planted' | 'past'; tier?: 'hard' | 'easy' }>): string {
  const raced = g.arenas.map((id) => {
    const a = arenas.find((x) => x.id === id);
    return a ? arenaWords(a) : `arena ${id}`;
  });
  const where = raced.length ? `, and raced sealed on ${raced.length === 1 ? raced[0] : `${raced.slice(0, -1).join(', ')} and ${raced.at(-1)}`}` : '';
  return `Taught on ${plural(g.examples, 'verified change')}${where}.`;
}

// ---------------------------------------------------------------- the rebuilt screen (screens redesign stage 5, Task 6)

/** The school's sections as the screen heads them, one or two words each (moved here from school.ts). */
export const SECTION_TITLE: Record<(typeof SCHOOL_SECTIONS)[number], string> = {
  now: 'Now',
  latest: 'Latest result',
  family: 'Family tree',
  nets: 'The nets',
  master: 'The master',
  arenas: 'Arenas',
  voyages: 'Voyages',
  graduates: 'Graduates',
  training: 'Training',
};

const finiteOr0 = (n: number): number => (Number.isFinite(n) ? n : 0);
const trustedOf = (v: SchoolView): number => v.nets.filter((n) => n.status === 'trusted').length;
const sailingOf = (v: SchoolView): number => v.voyages.filter((x) => x.status === 'sailing' && !x.queued).length;
/** The master's agreement with him, as its current version reports it beside its Brier; null before one does. */
const agreementOf = (v: SchoolView): number | null => {
  const a = v.nets.find((n) => n.net === 'master')?.current?.agreement?.value;
  return typeof a === 'number' && Number.isFinite(a) ? a : null;
};

/**
 * Seconds trained over the last seven days: the engine's own figure (trainedSince, every train counted), the one the
 * treasury reads, never a sum of the trains the school lists (Task 6 review). Seconds it could not count are none.
 */
const weekSeconds = (v: SchoolView): number => Math.max(0, finiteOr0(v.trainedSeconds ?? 0));

/** The head's figures: nets trusted of seven, the master's agreement, voyages sailing, graduates, hours trained this week. */
export function schoolFigures(v: SchoolView, now = Date.now()): Array<{ value: string; label: string; tone?: Tone | 'hot' }> {
  const trusted = trustedOf(v);
  const agreement = agreementOf(v);
  const sailing = sailingOf(v);
  const grads = v.graduates.length;
  return [
    { value: `${trusted} of ${v.nets.length}`, label: 'nets trusted', ...(trusted ? {} : { tone: 'quiet' as const }) },
    agreement === null ? { value: 'none', label: "master's agreement", tone: 'quiet' } : { value: fixed(agreement), label: "master's agreement" },
    { value: String(sailing), label: sailing === 1 ? 'voyage sailing' : 'voyages sailing', ...(sailing ? {} : { tone: 'quiet' as const }) },
    { value: String(grads), label: grads === 1 ? 'graduate' : 'graduates', ...(grads ? {} : { tone: 'quiet' as const }) },
    v.settings.enabled ? { value: hoursText(weekSeconds(v)), label: 'trained this week' } : { value: 'off', label: 'IMJ', tone: 'quiet' },
  ];
}

const NODE_TONE: Record<NetCard['status'], Tone> = { trusted: 'ok', trained: 'benched', untrained: 'quiet', thin: 'quiet' };

/**
 * A net as the map draws it: its label, how full its labels are (`labels / needs`, held to 0..1; a net that needs
 * none has no fill to show), its tone (trusted lit, a trained net that does not yet beat its baseline benched, the
 * rest quiet) and whether it is trusted.
 */
export function netNode(card: NetCard): { net: NetName; label: string; fill: number; tone: Tone; trusted: boolean } {
  const fill = card.needs > 0 ? Math.max(0, Math.min(1, finiteOr0(card.labels) / card.needs)) : 0;
  return { net: card.net, label: NET_LABEL[card.net] ?? cleanText(card.net, 40), fill, tone: NODE_TONE[card.status] ?? 'quiet', trusted: card.status === 'trusted' };
}

/**
 * A net's row as figures: its labels of what it needs, its score with the interval once it has a version, and that
 * version. Its reason and cause never stand here: they wait behind Why (netLine says them).
 */
export function netReadouts(card: NetCard): Readout[] {
  const out: Readout[] = [{ v: `${finiteOr0(card.labels)}/${card.needs || NEEDS}`, k: 'labels', ...(card.status === 'thin' ? { tone: 'quiet' as const } : {}) }];
  const cur = card.current;
  if (cur) {
    out.push({ v: fixed(cur.score.value), k: `${METRIC_WORD[cur.metric]} ${fixed(cur.score.lo)} to ${fixed(cur.score.hi)}`, ...(card.status === 'trusted' ? { tone: 'ok' as const } : {}) });
    out.push({ v: `v${cur.version}`, k: 'version' });
  }
  return out;
}

/** A voyage's state, the stuck rule voyageLine uses included (preflight F4). */
function voyageState(v: VoyageView, now: number, gateOpen: boolean): Readout {
  if (v.queued) return { v: 'queued', tone: 'quiet' };
  switch (v.status) {
    case 'sailing':
      return looksStuck(v, now, gateOpen) ? { v: 'stuck', tone: 'warn' } : { v: 'sailing', tone: 'ok' };
    case 'paused':
      return { v: 'paused', tone: 'benched' };
    case 'capped':
      return { v: 'capped', tone: 'warn' };
    case 'failed':
      return { v: 'failed', tone: 'fail' };
    case 'done':
      return { v: 'done', tone: v.claim ? 'ok' : 'quiet' };
  }
}

/**
 * A voyage's row as figures: its generation of generations, its champion's score once it has one (sealed when it
 * raced sealed, else its own mean), and its state.
 */
export function voyageReadouts(v: VoyageView, now: number, gateOpen: boolean): Readout[] {
  const out: Readout[] = [{ v: `${v.generation}/${v.of}`, k: 'generation' }];
  if (v.champion) {
    if (v.sealed) out.push({ v: fixed(v.sealed.value), k: 'champion, sealed' });
    else {
      const own = v.scores.find((s) => s.genome === v.champion?.genome && s.scored !== false);
      if (own) out.push({ v: fixed(own.mean), k: 'champion' });
    }
  }
  out.push(voyageState(v, now, gateOpen));
  return out;
}

/** A graduate's row as figures: its sealed score, and what it beat its base by with the interval. */
export function graduateReadouts(g: Graduate): Readout[] {
  return [
    { v: fixed(g.sealed.value), k: 'sealed' },
    { v: diffText(g.vsBase), k: `against its ${rivalWord(g)}`, ...(g.vsBase.lo > 0 ? { tone: 'ok' as const } : {}) },
  ];
}

/** A campus pin's figure: the dome its nets trusted, the library its voyages and graduates, the clock its hours this week. */
export function schoolPinFigure(part: CampusPart, v: SchoolView, now = Date.now()): string {
  switch (part) {
    case 'dome':
      return `${trustedOf(v)} of ${v.nets.length} trusted`;
    case 'library': {
      const sailing = sailingOf(v);
      const grads = v.graduates.length;
      if (!sailing && !grads) return 'none sailing';
      return [sailing && `${sailing} sailing`, grads && plural(grads, 'graduate')].filter(Boolean).join(', ');
    }
    case 'clock':
      return v.settings.enabled ? `${hoursText(weekSeconds(v))} this week` : 'IMJ off';
  }
}

/** The most words the stream carries. */
const STREAM_MAX = 24;

/** The stream under the screen: the nets trusted, the master's agreement, each voyage sailing and its generation, the graduates, the hours. */
export function streamWords(v: SchoolView, now = Date.now()): string[] {
  const agreement = agreementOf(v);
  const voyages = v.voyages.filter((x) => x.status === 'sailing' && !x.queued).flatMap((x) => {
    const full = cleanText(x.repo ?? x.arena, 120);
    return [cleanText(full.split('/')[1] ?? full, 60), `gen ${x.generation}/${x.of}`];
  });
  const hours = v.settings.enabled ? ['Trained', hoursText(weekSeconds(v))] : ['IMJ', 'off'];
  return ['Nets', `${trustedOf(v)} of ${v.nets.length} trusted`, 'Master', agreement === null ? 'none' : fixed(agreement), ...voyages, 'Graduates', String(v.graduates.length), ...hours].filter((w) => /\w/.test(w)).slice(0, STREAM_MAX);
}

// ---------------------------------------------------------------- the rows on the shell (screens redesign stage 5, Task 7)

/** The campus's buildings as their pins name them. */
export const CAMPUS_NAME: Record<CampusPart, string> = { dome: 'Observatory', library: 'Library', clock: 'Clock tower' };

/** A kind of his work as figures: the master's rate with its interval and whether it is enough; or plainly why none. */
export function kindReadouts(a: Agreement): Readout[] {
  if (a.skewed) return [{ v: 'not offerable', tone: 'quiet' }];
  if (a.rows === 0) return [{ v: 'none yet', k: 'decisions', tone: 'quiet' }];
  const out: Readout[] = [];
  if (a.rate) out.push({ v: fixed(a.rate.value), k: `agreed, ${fixed(a.rate.lo)} to ${fixed(a.rate.hi)}` });
  out.push(a.eligible ? { v: 'enough', k: 'for autonomy', tone: 'ok' } : { v: 'short', k: 'for autonomy', tone: 'quiet' });
  return out;
}

const GRANT_WORD: Record<Grant['state'], Readout> = {
  asked: { v: 'asked' },
  granted: { v: 'granted', tone: 'ok' },
  suspended: { v: 'suspended', tone: 'warn' },
  revoked: { v: 'taken back', tone: 'quiet' },
  declined: { v: 'declined', tone: 'quiet' },
};

/** A grant as figures: its state in a word (never red: School only reads it) and how often the city acted on it. */
export function grantReadouts(g: Grant): Readout[] {
  const acted = Math.max(0, finiteOr0(g.acted));
  return [{ ...GRANT_WORD[g.state] }, { v: String(acted), k: acted === 1 ? 'act' : 'acts' }];
}

const ARENA_TONE: Record<ArenaInfo['status'], Tone | undefined> = { building: undefined, paused: 'benched', ready: 'ok', failed: 'fail', spent: 'quiet' };

/** An arena as figures: its race and sealed tasks, its sealed set's uses of what it is allowed, its state. */
export function arenaReadouts(a: ArenaInfo): Readout[] {
  const tone = ARENA_TONE[a.status];
  return [
    { v: String(finiteOr0(a.tasks.race)), k: 'race tasks' },
    { v: String(finiteOr0(a.tasks.sealed)), k: 'sealed tasks' },
    { v: `${finiteOr0(a.sealedUses)}/${SEALED_USES}`, k: 'sealed uses' },
    { v: a.status, ...(tone ? { tone } : {}) },
  ];
}

/** Seconds as a clerk would note them: "41 s", "12 min", "3 h 10 min". */
function duration(seconds: number): string {
  const s = Math.max(0, finiteOr0(seconds));
  if (s < 90) return `${Math.round(s)} s`;
  return hoursText(s);
}

const TRAIN_TONE: Record<TrainState['status'], Tone> = { waiting: 'quiet', running: 'ok', done: 'quiet', paused: 'benched', failed: 'fail' };

/** A train as figures: its state, how long it ran (so far, while it runs) and the credits it cost. */
export function trainReadouts(t: TrainState): Readout[] {
  const running = t.status === 'running' && !t.endedAt;
  const credits = finiteOr0(t.credits);
  return [{ v: t.status, tone: TRAIN_TONE[t.status] ?? 'quiet' }, { v: duration(t.seconds), k: running ? 'so far' : 'ran' }, ...(credits > 0 ? [{ v: credits.toFixed(2), k: 'credits' }] : [])];
}

const minutesOf = (hm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * The gate's hours as a rangefinder reads them: the scale named by the window ("01:00 to 06:00"), the hours it
 * opens a week, and the share of them the school trained this week (the engine's own seconds). A window it cannot
 * read has no reading.
 */
export function gateHours(s: Pick<SchoolSettings, 'window'>, trainedSeconds: number): { label: string; pct: number | null; hours: number; of: string; over: boolean } {
  const label = `${s.window.from} to ${s.window.to}`;
  const from = minutesOf(s.window.from);
  const to = minutesOf(s.window.to);
  if (from === null || to === null) return { label, pct: null, hours: 0, of: '', over: false };
  const nightly = (to - from + 1440) % 1440 || 1440;
  const hours = Math.round((nightly * 7) / 60);
  const pct = Math.round((Math.max(0, finiteOr0(trainedSeconds)) / (nightly * 7 * 60)) * 1000) / 10;
  // Past the window's hours (the gate's Train now, or trains that ran on): said in a word, never by colour alone.
  return { label, pct, hours, of: `of ${hours} h`, over: pct > 100 };
}

/** The LoRA as figures: the usable changes it has of what it needs (none counted yet, it says so), and its base model. */
export function loraReadouts(l: SchoolView['lora']): Readout[] {
  const counted = l.readAt !== null;
  const enough = counted && l.examples >= l.needs;
  return [
    { v: counted ? `${finiteOr0(l.examples)}/${l.needs}` : 'not counted', k: 'usable changes', tone: enough ? 'ok' : 'quiet' },
    l.baseReady ? { v: 'ready', k: 'base model' } : { v: 'not downloaded', k: 'base model', tone: 'quiet' },
  ];
}

// ---------------------------------------------------------------- the pages under the school (screens redesign stage 5, Task 8)

/** A figure in a page's head: its value, its label, its tone. */
export interface HeadFigure {
  value: string;
  label: string;
  tone?: Tone | 'hot';
}

/**
 * A net's page head as figures: its labels of what it needs; once it has a version, its score held out (lit when
 * trusted), the master's agreement with him, the baseline, and the version, trusted or not. Before any, "none".
 */
export function netPageFigures(card: NetCard): HeadFigure[] {
  const out: HeadFigure[] = [{ value: `${finiteOr0(card.labels)}/${card.needs || NEEDS}`, label: 'labels', ...(card.status === 'thin' ? { tone: 'quiet' as const } : {}) }];
  const cur = card.current;
  if (!cur) return [...out, { value: 'none', label: 'version', tone: 'quiet' }];
  out.push({ value: fixed(cur.score.value), label: `${METRIC_WORD[cur.metric]}, held out`, ...(cur.trusted ? { tone: 'ok' as const } : {}) });
  if (cur.agreement) out.push({ value: fixed(cur.agreement.value), label: 'agreement' });
  out.push({ value: fixed(cur.baseline.value), label: 'baseline' });
  out.push({ value: `v${cur.version}`, label: cur.trusted ? 'trusted' : 'not trusted', ...(cur.trusted ? {} : { tone: 'quiet' as const }) });
  return out;
}

/** A version's row as figures: its score with the interval, trusted or not, its margin on its baseline, its held-out rows. */
export function versionReadouts(v: Pick<NetVersion, 'metric' | 'score' | 'baseline' | 'vsBaseline' | 'trusted' | 'rows'>): Readout[] {
  return [
    { v: fixed(v.score.value), k: `${METRIC_WORD[v.metric]} ${fixed(v.score.lo)} to ${fixed(v.score.hi)}`, ...(v.trusted ? { tone: 'ok' as const } : {}) },
    v.trusted ? { v: 'trusted', tone: 'ok' } : { v: 'not trusted', tone: 'quiet' },
    { v: signed(finiteOr0(v.vsBaseline.diff)), k: `on baseline ${fixed(v.baseline.value)}` },
    { v: String(finiteOr0(v.rows.heldOut)), k: 'held out' },
  ];
}

/** The champion's score: its sealed score when it raced sealed, else its own mean; null before a champion. */
function championScore(v: VoyageView): { value: string; sealed: Interval | null } | null {
  if (!v.champion) return null;
  if (v.sealed) return { value: fixed(v.sealed.value), sealed: v.sealed };
  const own = v.scores.find((s) => s.genome === v.champion?.genome && s.scored !== false);
  return own ? { value: fixed(own.mean), sealed: null } : null;
}

/** A voyage's page head as figures: its generation of generations, its runs once it sails, its champion, its credits and its state. */
export function voyagePageFigures(v: VoyageView, now: number, gateOpen: boolean): HeadFigure[] {
  const champ = championScore(v);
  const state = voyageState(v, now, gateOpen);
  return [
    { value: `${v.generation}/${v.of}`, label: 'generation' },
    ...(v.queued ? [] : [{ value: `${finiteOr0(v.runs.done)}/${finiteOr0(v.runs.of)}`, label: 'runs' }]),
    champ ? { value: champ.value, label: champ.sealed ? 'champion, sealed' : 'champion' } : { value: 'none', label: 'champion', tone: 'quiet' },
    { value: finiteOr0(v.credits).toFixed(2), label: 'credits' },
    { value: state.v, label: 'state', ...(state.tone ? { tone: state.tone } : {}) },
  ];
}

type Genome = VoyageView['scores'][number];

/** A generation's row as figures: how many of its genomes have raced, and its best so far. */
export function generationReadouts(rows: Genome[]): Readout[] {
  const scored = rows.filter((s) => s.scored !== false);
  const out: Readout[] = [{ v: `${scored.length}/${rows.length}`, k: 'raced', ...(scored.length ? {} : { tone: 'quiet' as const }) }];
  if (scored.length) {
    const best = scored.reduce((a, b) => (b.mean > a.mean ? b : a));
    out.push({ v: fixed(best.mean), k: `best, ${cleanText(best.name, 40)}` });
  }
  return out;
}

/** What a generation is: the first the seeded local agents, the rest the children bred. */
export function generationMeta(g: number, n: number): string {
  return g === 1 ? 'the seeded local agents' : `${n} ${n === 1 ? 'child' : 'children'} bred`;
}

/** A genome's line as figures: its mean with the interval, or racing now; kept when it beat its parent. */
export function genomeReadouts(s: Genome, promoted: { diff: number; lo?: number; hi?: number } | null): Readout[] {
  if (s.scored === false) return [{ v: 'racing now', tone: 'quiet' }];
  const out: Readout[] = [{ v: fixed(s.mean), k: `${fixed(s.lo)} to ${fixed(s.hi)}` }];
  if (promoted) out.push({ v: 'kept', k: `beat its parent by ${signed(promoted.diff)}`, tone: 'ok' });
  return out;
}

/** The champion as figures: its sealed score with the interval (else its own mean), and whether its claim stands. */
export function championReadouts(v: VoyageView): Readout[] {
  const champ = championScore(v);
  const out: Readout[] = [];
  if (champ?.sealed) out.push({ v: champ.value, k: `sealed, ${fixed(champ.sealed.lo)} to ${fixed(champ.sealed.hi)}` });
  else if (champ) out.push({ v: champ.value, k: 'its own mean' });
  out.push(v.claim ? { v: 'claim stands', tone: 'ok' } : { v: 'no claim', tone: 'quiet' });
  return out;
}

/** The champion against one seeded local agent: the difference with its interval, lit when the whole of it lies above zero. */
export function vsLocalReadouts(x: { diff: number; lo: number; hi: number }): Readout[] {
  return [{ v: signed(x.diff), k: `${signed(x.lo)} to ${signed(x.hi)}`, ...(x.lo > 0 ? { tone: 'ok' as const } : {}) }];
}

/** A graduate's page head as figures: its sealed score, its base's, the margin, and the verified changes it was taught on. */
export function graduatePageFigures(g: Graduate): HeadFigure[] {
  return [
    { value: fixed(g.sealed.value), label: 'sealed' },
    { value: fixed(g.baseSealed.value), label: 'its base' },
    { value: signed(g.vsBase.diff), label: `against its ${rivalWord(g)}`, ...(g.vsBase.lo > 0 ? { tone: 'ok' as const } : {}) },
    { value: String(finiteOr0(g.examples)), label: 'verified changes' },
  ];
}

/** A sealed score as figures: the score with its interval, and the tasks it was raced on. */
export function sealedReadouts(i: Interval): Readout[] {
  return [
    { v: fixed(i.value), k: `${fixed(i.lo)} to ${fixed(i.hi)}` },
    { v: String(finiteOr0(i.n)), k: 'sealed tasks' },
  ];
}
