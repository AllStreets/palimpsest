# The easy exam tier (Dec 18)

## Why

Across 57+ sealed planted tasks the 7B and 8B bases solved about 1 and every LoRA 0, so no adapter can
show a paired win (graduation needs the whole paired-difference interval above zero). The tasks ask a
small model to find one broken line in a whole repository with four tools and 24 turns; the 7B rarely
even calls `read_file`. The exam measures navigation, which neither side can do, so it cannot tell a
better adapter from its base.

## The choice: name the file and show the lines around the bug

An easy task is a planted bug (the same one-line mutants, graded and kept the same way, twice-failing
tests, the same splits by `splitOf`) whose task also:

- names the broken file (as the "names the file" half of the hard tier already does), and
- shows a window of `EASY.window` (21) numbered lines of that file as they are now (bug planted), with
  the broken line at a seeded place inside it (never the first or last three lines), and says the bug
  is in those lines.

Why this and not less: naming only the file is what half the hard tasks already do, and the bases still
solve about nothing, because a 7B does not reliably read the file. Why not more: naming the exact line
turns it into a pure "undo the obvious edit" test that both sides pass, which also tells nothing.
With 21 lines, the failing tests and their output, a 7B has to read code and reason about which
comparison, literal or boolean breaks the named test: our estimate is 15 to 40 percent for a base,
which leaves room for a better adapter to show a gap. The window is part of the task's input, so it is
in the sealed hash.

## Building them, on the engine's own schedule

`ArenaInfo.tier` is `'easy'` on an easy arena; absent means hard, so every stored row, ledger entry and
build state reads as before. An easy arena is a planted build (`build('planted', ..., 'easy')`, id
`easy-<repo>-<6 hex>`) with its own seed, and it never plants on a line any task of the repo's arenas
already holds (so no easy sealed task is the same bug as a hard race, breeding or sealed task).

No click is needed. The school tick, after the night's sealed race and before the lessons and the LoRA
(moved there on Dec 19, see below), with no train live, calls `buildEasyDue`: for each repo that qualifies (connected, market on, test
command) and has a hard planted arena ready or spent (today ember, f1pixelcup, palimpsest), it builds an
easy arena when the repo has none building, paused or ready, and none failed in the last 7 days (after 2 failures in a row, not until a newer hard arena). A spent
easy arena is rebuilt the same way. Builds are behind the heavy gate as always; a paused one resumes
in the easy slot on a later tick.

## Racing: the verdict comes from the easy tier

`scoringArenas` (lora.ts) works as before (held out of the adapter's data, unchanged hash, not spent,
not already told apart), and then: if any easy arena is left, only the easy arenas are raced, and the
verdict (unchanged statistics: paired CI over the raced sealed tasks, above zero to graduate) is over
easy sealed tasks alone. If the adapter's pending partial races were on the easy tier and no easy arena
is left, it is judged over those (never mixed with the hard tier). Only when an adapter has no easy
arena at all does it race the hard tier, exactly as today, so an adapter trained before the easy arenas
existed (whose data was not proven built without them) keeps today's behaviour. Each evaluation records
`tier` so the screens say which exam judged it.

The hard tier stays built, sealed and shown. Its sealing is unchanged. Voyages (`dueArenas`, firms'
commissions, `sailVoyage`) do not sail easy arenas, so their 10 sealed uses are kept for the LoRA's
verdict. Lessons are not drawn from easy arenas, and the existing bars keep every lesson out of any file
an easy task holds.

## The easy slot moves before the LoRA (Dec 19)

On the first night the slot waited for the LoRA and breeding to settle. A 14B LoRA started at 05:02
(after a sealed race the idle gate stopped and an engine restart reran) and paused at the window's close,
so the slot was never reached and no easy arena was built. Since only a LoRA whose data is built after an
easy arena exists is judged on the easy tier, every night the slot waits on the LoRA costs a night of
easy results. The slot now runs right after the sealed race, before the lessons and the LoRA, with no
train live. Nothing is due once a repo has its easy arena, so the cost is one window's build time per
repo, once; the voyage still waits for the LoRA and breeding to settle.

## Review fixes (Dec 18, second commit)

- A paused easy build resumes only in the easy slot (`buildEasyDue` calls `resumeArenas(now, 'easy')`),
  (Dec 19: the slot is now before the lessons and the LoRA); the tick's early `resumeArenas` is the hard tier's alone.
- A run's tier is fixed by the data it was built without (`runTier`: its `sealedArenas` names an easy
  arena, by row or by its `easy-` id; a tier an evaluation recorded is kept). An easy-tier run whose easy
  arenas are all gone or changed is refused with that reason, never raced on the hard tier.
- After `EASY.maxFailures` (2) failed easy builds in a row, a repo is not tried again until it has a
  newer hard planted arena.

## Known limits

- A hard arena built after an easy one is not barred from the easy arena's lines (only the easy build
  reads the bars), so a later hard task can be the same bug as an easy one. Hard arenas are built only on
  his click; if this matters, the hard build can read the same bars.
- More task files mean fewer files for lessons, since every task's file bars lessons.
- The 15 to 40 percent solve rate is an estimate, not a measurement; the first easy races will tell.

## What it needs

A restart of the engine to load the code. The first easy arenas are built on the first night after it;
the first adapter judged on them is the first one whose data is built after they are ready (its
`sealedArenas` then holds them), raced the following night.

## The easy slot's time per pass (Dec 19)

A rehearsal of the night's easy builds on a scratch copy of the data home found palimpsest's easy build
grading 120 candidate bugs at about 4 minutes each (its whole suite per grade): about 8 hours, most of a
night, while the easy slot now runs before the lessons and the LoRA. Each pass of the slot (`buildEasyDue`)
now has `EASY.passMs` (75 minutes). Past it, the build in flight pauses with its grades kept
(`EASY_PASS_REASON`), the pass ends, and the tick goes on to the lessons and the LoRA. A later pass, that
night once the LoRA is done or a later night, resumes it first. Ember (about 3 minutes) and F1PixelCup
(about 27) fit in one pass; palimpsest's takes several nights of leftover time, and until it is ready a
LoRA's data holds out only the easy arenas that are.
