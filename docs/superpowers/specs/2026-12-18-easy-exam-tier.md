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

No click is needed. The school tick, once a night, after the night's LoRA and breeding are settled and
before the voyage, calls `buildEasyDue`: for each repo that qualifies (connected, market on, test
command) and has a hard planted arena ready or spent (today ember, f1pixelcup, palimpsest), it builds an
easy arena when the repo has none building, paused or ready, and none failed in the last 7 days. A spent
easy arena is rebuilt the same way. Builds are behind the heavy gate as always; a paused one resumes
through `resumeArenas` on a later tick.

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

## What it needs

A restart of the engine to load the code. The first easy arenas are built on the first night after it;
the first adapter judged on them is the first one whose data is built after they are ready (its
`sealedArenas` then holds them), raced the following night.
