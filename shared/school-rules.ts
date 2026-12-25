/**
 * The school's fixed rules (Phase 4): the kinds of his work autonomy may be
 * granted for, the numbers the plan's rulings pin, and the training window.
 * Pure: no engine import, so the app and the engine read the same values.
 */
import type { Job, Repo, Tier, VoyageView, WorkKind } from './types.js';

/** The six kinds of work, in the order the screens list them (Decision 11). */
export const WORK_KINDS: readonly WorkKind[] = ['propose:harness', 'propose:readme-gap', 'merge:low', 'merge:normal', 'merge:high', 'merge:ui'];

/**
 * The kind of decision a job puts to him (ruling 14). With no inspection it
 * is the proposal itself: `propose:harness` for a harness job,
 * `propose:readme-gap` for an audit's proposal. With an inspection it is the
 * PR: `merge:ui` when the inspection checked the design, else the tier's
 * merge. An issue or manual job is never proposed, so it is always a merge.
 */
export function workKind(job: Pick<Job, 'source'> & { tier: Tier }, inspection: { design?: unknown } | null): WorkKind {
  if (inspection === null) {
    if (job.source === 'harness') return 'propose:harness';
    if (job.source === 'proposal') return 'propose:readme-gap';
  }
  if (inspection?.design) return 'merge:ui';
  return `merge:${job.tier}`;
}

/** The key one decision and its prediction share: `<kind>:<jobId>`. */
export function itemKey(kind: WorkKind, jobId: string): string {
  return `${kind}:${jobId}`;
}

/**
 * The agreement window (Decision 12, rulings 16 to 18): the last `window` of
 * his decisions of a kind at `rate` or better; a repo needs `repoMin` of its
 * own and none of its last `repoLast` against; an act needs `actP` from a
 * master no older than `staleDays`; a decline or revocation is quiet for
 * `quietDays`.
 */
export const AGREE = { window: 50, rate: 0.95, repoMin: 10, repoLast: 10, actP: 0.9, quietDays: 30, staleDays: 8 } as const;
/** A net reports nothing until it has this many training and held-out rows (ruling 11). */
export const NET_MIN = { train: 30, heldOut: 10 } as const;
/** The newest share of rows held out (ruling 11). */
export const HELD_OUT = 0.2;
/**
 * A source other than the market never swamps the market's own labels: in
 * training, each such source's rows together weigh at most `ratio` times the
 * market's own training weight, or `ratio` times `floor` while the market
 * has less (each row at most 1). Its newest `heldOut` share per repo (or
 * arena) is set aside by time and scored apart; the trust gate reads the
 * market's held-out rows alone.
 */
export const SOURCE_CAP = { ratio: 1, floor: 30, heldOut: 0.2 } as const;
/**
 * Mining his repos' history for durability rows: at most `perRepo` changes
 * per repo (the newest whose label is settled) and `perCall` new ones per
 * pass, at most `maxRead` commits read per repo and `diffs` `git diff` reads
 * per pass (past them a change waits for the next night), a fix counted only within
 * `near` lines of what the change changed, read from the mirror as it is
 * (never fetched), each git read cut at
 * `gitMs`.
 */
export const HISTORY_MINE = { perRepo: 400, perCall: 2000, maxRead: 5000, near: 10, diffs: 300, gitMs: 60_000 } as const;
/** Soft labels from the master, at this weight, while a net has fewer than `under` rows of its own (ruling 13). */
export const DISTIL = { weight: 0.3, under: 100 } as const;
/** The training gate (ruling 6): re-read every `pollMs`, `minFreeGB` free, "Train now" for `trainNowHours`, SIGKILL `killGraceMs` after SIGTERM. */
export const GATE = { pollMs: 30_000, minFreeGB: 20, trainNowHours: 3, killGraceMs: 10_000 } as const;
/**
 * LoRA training (ruling 24) and its dataset (ruling 23); `gb` is the base model's size, for its local credits.
 * `maxSeq` was 4,096 until Dec 2: at 8,192 the verified set gives 109 examples instead of 79 (a dry count on
 * the live data). `batch` went from 2 to 1 with it, so the worst batch's logits (sequence times a 152k
 * vocabulary) stay about where batch 2 at 4,096 had them; the peak is not yet measured on his Mac. A run that
 * fails on the same data `LORA_FAIL_CAP` times (lora.ts) is not tried again until the data changes.
 * Since Dec 3 (the breeding spec's 1.7) a LoRA takes min(`iters`, `epochs` x its training examples) steps, the
 * validation loss is read on the weights of each save (every `saveEvery` steps), on at most `valBatches`
 * batches, and the adapter served and raced is the checkpoint with the lowest validation loss.
 */
export const LORA = { min: 100, iters: 600, epochs: 3, saveEvery: 50, valBatches: 25, layers: 16, batch: 1, lr: 1e-5, maxSeq: 8192, maxFileBytes: 24_000, gb: 4.3 } as const;
/**
 * Self-distillation (the breeding spec's 1.6 and Stage 6): the share of a LoRA's set its local passes (B, its own
 * family's; C, other families') may take. It starts at `start` and moves linearly to `end` as B holds `ramp`
 * examples; verified changes (A) are never thinned to make room. A run passes at a score of `pass` (the whole
 * suite passing).
 */
export const SELF_MIX = { start: 0.3, end: 0.6, ramp: 300, pass: 1 } as const;

/**
 * Breeding (the breeding spec's 1.4, 1.5, 1.8 and Stage 5).
 *
 * - `from`: the first night (noon to noon, named by its first day) the nightly loop breeds; the night of Dec 5
 *   to 6 trains B's generation 0 as the rotation decides, and nothing else.
 * - Mutation genes and their bounds: `lrs`, `ranks`, `layers` (-1 is every layer), `epochs`, and the data mix,
 *   the share of test-writing examples kept (`testsShares`; null keeps the data as built). One or two change.
 *   The rates stop at 1e-5 (Dec 12): on base A every child above 1e-5 diverged, 1e-4 to NaN at step 23
 *   (lora-a421a933) and 3e-5 to NaN at step 250 (lora-509f0896) and to 6.77 against its parent's 0.67
 *   (lora-10b91996), while 1e-5 trained every time, so nothing above it is bred until a rate there has
 *   trained; and a base whose bred child diverged mutates only below that child's rate (breeding.ts `lrCeiling`).
 * - Merges: `density` for TIES (the share of entries kept) and DARE (1 minus the drop rate), equal weights.
 * - Screen: at most `screenTasks` planted race and breeding tasks, paired against the parent; a child passes
 *   with `lo > screenLo` and `diff > 0`.
 * - Pruning: `maxLiving` genomes, `perFamily` per family, a line frozen after `frozenAfter` generations with no
 *   screened improvement.
 * - `minutes`: the estimates a night is planned with (1.8) until a train's measured speed replaces them: a
 *   trained child per base, one merge, one task raced by one genome, and the margin kept before the window ends.
 */
export const BREED = {
  from: '2026-12-06',
  lrs: [5e-6, 7e-6, 1e-5],
  ranks: [8, 16, 32],
  layers: [8, 16, -1],
  epochs: [1, 2, 3],
  testsShares: [null, 0, 0.25, 0.5],
  density: 0.5,
  screenTasks: 30,
  screenLo: -0.05,
  maxLiving: 12,
  perFamily: 3,
  frozenAfter: 3,
  minutes: { train: { a: 70, b: 140, c: 200, d: 70 }, merge: 5, task: 3, margin: 10 },
} as const;
/**
 * Arenas (rulings 20 and 21). Since Dec 5 (the breeding spec's Stage 4, arenas with power) a planted
 * build whose head suite passes within `fastHeadMs` tries up to `fastMutants` bugs and keeps up to
 * `fastKeep`, so a small repo with a quick suite gives enough race and sealed tasks to tell a model
 * from its base (Beagle splits 25 in 100 to race, 15 to sealed).
 */
export const ARENA = { mutants: 120, keepPlanted: 60, keepPast: 40, maxTurns: 24, fastHeadMs: 120_000, fastMutants: 400, fastKeep: 150 } as const;
/**
 * Lessons (Dec 10): planted bugs graded apart from every split, only to train a LoRA's first read_file
 * call on exactly what a race shows (arenas.ts `plantLessons`). At most `perArena` kept per arena, drawn
 * `tries` fresh candidates at a time from files the suite reaches (a dry arena draws again, Dec 13, never a
 * candidate it tried), and at most `nightMs` of grading a night, so a slow suite never takes the window
 * from the sealed race and the LoRA.
 */
/**
 * The easy exam tier (Dec 18): a planted task that names the broken file and shows `window` numbered lines
 * around the bug, so a 7B to 8B base solves some and a better adapter can show a gap. A repo with a hard
 * planted arena gets one built by the tick; one that failed is tried again after `retryMs`, and after
 * `maxFailures` in a row not until the repo has a newer hard planted arena. A repo stands at up to `perRepo`
 * ready easy arenas (Dec 25): Dec 25's race led its base 0.25 on 12 sealed easy tasks and could not tell the
 * lead from luck, so a second arena of each repo adds its sealed tasks to the next adapters' races.
 */
export const EASY = { window: 21, edge: 3, retryMs: 7 * 24 * 60 * 60_000, maxFailures: 2, lineChars: 200, passMs: 75 * 60_000, perRepo: 2 } as const;
export const LESSONS = { perArena: 20, tries: 40, nightMs: 30 * 60_000 } as const;
/** The repo the engine imports as a library: never asked about, granted or acted on (ruling 1). */
export const BEAGLE_REPO = 'AllStreets/beagle';
/** Whether `name` is Beagle by any spelling: GitHub names ignore case, so the pin must too. */
export const isBeagle = (name: string): boolean => name.trim().toLowerCase() === BEAGLE_REPO.toLowerCase();

/** Why an arena build is refused while a graduation's sealed race holds the graduates' server (Task 27). */
export const RACE_REFUSAL = 'A graduation race is running; build the arena once it ends';
/** Why an arena build is refused while another train (the nets, a LoRA, a voyage) holds the machine: one train at a time. */
export const BUSY_REFUSAL = 'A train is already running; build the arena once it ends';

/**
 * Why an arena cannot be built from `repo` (ruling 20), or null: the school
 * off, the repo not connected, its market off, or no test command to judge a
 * planted bug. The engine refuses with these words and the district page
 * disables its "Build an arena" with them, so the two never disagree.
 */
export function arenaRefusal(repo: Pick<Repo, 'fullName' | 'connected' | 'market'> & { checks: { test: string | null } | null }, schoolOn: boolean): string | null {
  if (!schoolOn) return 'The Institute is off';
  if (!repo.connected) return `${repo.fullName} is not connected`;
  if (!repo.market) return `The market is off on ${repo.fullName}; an arena is built only from a market-on repo`;
  if (!repo.checks?.test) return `${repo.fullName} has no test command, so its tests cannot judge a planted bug`;
  return null;
}

/** Voyages (ruling 22). */
export const VOYAGE = { population: 8, generations: 4, concurrency: 1 } as const;

/**
 * A commissioned voyage not yet sailed (Task 23): stored at commissioning as
 * `paused` at generation 0 with no scores. It is queued, not paused, in every
 * view, and never the campus's live voyage.
 */
export function voyageQueued(v: Pick<VoyageView, 'status' | 'generation' | 'scores'>): boolean {
  return v.status === 'paused' && v.generation === 0 && (v.scores?.length ?? 0) === 0;
}
/**
 * Kept lessons a base's newest LoRA has not seen before the night builds its data again (Dec 12): fewer
 * would spend a night's train on a handful of new examples.
 */
export const LESSONS_REBUILD_MIN = 10;
/**
 * The shape of the LoRA data's edits (Dec 21). 1: a find kept the diff's unchanged context lines (3 a side);
 * 2: a find holds the changed lines alone, widened only until unique. A LoRA built on an older shape is due a
 * rebuild once its race is settled (lora.ts `formatRebuildDue`): Dec 20's 14B answered with finds of 290 to
 * 1662 chars that never applied, and lost 0 of 12 to its base's 4 of 12.
 */
export const LORA_DATA_FORMAT = 2;
/** Sealed races an arena's sealed split allows before it is spent (ruling 25). */
export const SEALED_USES = 10;
/** A firm's commission of a voyage (ruling 22, Decision 15). */
export const COMMISSION = { fee: 120, minBalance: 400, firstRefusalDays: 7 } as const;
/** Days after a city merge a fix by him counts as a follow-up (ruling 9). */
export const FOLLOWUP_DAYS = 14;
/** Days a change must survive to count as verified or durable (rulings 8 and 23). */
export const SURVIVE_DAYS = 30;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutes(hhmm: string): number | null {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Whether the local time at `now` is inside `window`, start included and end
 * excluded. A window whose end is before its start crosses midnight (22:00
 * to 04:00). A window it cannot read, or one that starts where it ends, is
 * never open: the gate fails closed.
 */
export function inWindow(window: { from: string; to: string }, now: number): boolean {
  const from = minutes(window.from);
  const to = minutes(window.to);
  if (from === null || to === null || from === to) return false;
  const d = new Date(now);
  const t = d.getHours() * 60 + d.getMinutes();
  return from < to ? t >= from && t < to : t >= from || t < to;
}

/**
 * What a sealed race was run against (Stage 5): the base for generation 0 and the first line, or a
 * bred child's parent adapter. Every screen that says "beat its base" says this word instead.
 */
export function rivalWord(x: { against?: string | null } | null | undefined): 'base' | 'parent' {
  return x?.against && x.against !== 'base' ? 'parent' : 'base';
}
