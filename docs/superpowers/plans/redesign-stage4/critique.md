# Screens redesign, stage 4: critique

One section per visual task. Stills are under `stills/<task>/`.

## Task 3: switches, fields and segmented radios

Stills: `stills/task-3/controls.webp`, `controls-1280.webp` and `controls-reduced-motion.webp` (the final round, round 3) come from `tools/os-stills.ts controls`. The crops come from a one-off scratch script on the same harness. They show the spend switch focused from the keyboard (`switches-focus-spend.webp`, plus `-reduced`), the same switch after one Space (`switches-space-off.webp`), the tier picker after ArrowRight from Standard (`radios-focus-deep.webp`), the Title field focused (`fields-focus.webp`) and the grant switch hovered while off (`switches-hover-grant-off.webp`). The earlier rounds are `controls-round1.webp`, `switches-focus-round2.webp` and `radios-focus-round2.webp`. The GPU lock was held for every shoot.

The `controls` kind now stands wide. The keys are down the left, as in stage 2-3. Down the right are each weight's switch (off, on, held, held on, busy), three radio groups (a tier picker with its sums, a filter, and a held picker) and five fields (text, select, number, a held input and a textarea).

The design is one idea carried through all three controls: **a reticle that locks on**. A switch that is off has its corner ticks standing off and faint. When it is on, they close onto it in its weight's ink. A radio segment that is not checked has no ticks. The checked one is locked in amber corners. A field's ticks close in when it has focus. The keys already speak this language, so the new controls read as the same instrument, not as a form kit.

The switch is a breaker, not a pill. It is a square slot with a scale of fine ticks along its floor. In it sits a square carriage: off, it is an empty frame at the slot's start, and on, it is a solid block at the end, with a two-line grip notch and the slot behind it lit. A mono "off" or "on" word sits beside it. There are no rounded corners and no circular knob.

### Round 1

What works:
- **The switch does not read as an iOS toggle.** It reads as a hardware breaker in a sight. The off state (empty frame at the left over the scale) and the on state (solid lit block at the right) differ in position, fill, ink and the word, so off and on never depend on colour alone.
- **On-ink by weight works down the grid.** Look is ice, decide is the plain ink, spend is amber with the spend glow, and the grant is red. Only the grant row's on, held-on and busy cells are red. The grant's off and held-off cells are amber like every other.
- **The fields read as readouts.** Each has a dark well, an amber hairline floor, a mono value and a mono label above, with corner ticks at rest. The select has a drawn amber chevron, not the system's.

Weaknesses:
1. **The radio rows were mint green, with their words almost unreadable** (`controls-round1.webp`). My segment class, `.os-seg`, collided with the audit claims bar's `.os-seg` in readout.css, which fills each segment in the "ok" ink.
2. **At 1600 the switch grid ran past the gallery's edge** and the busy column was clipped.
3. The ticks on every switch were at full amber at rest, so a grid of twenty switches was a field of brackets, and on looked no more "locked" than off.

Changes: the segment class is `.os-radio` (with `.os-radio-text` and `.os-radio-sum`). The wide gallery is up to 1560 px. A switch's ticks stand 3 px off at 0.6 opacity when off, draw to 1 px off on hover or focus, and lock on at 0 px in the on-ink when on.

### Round 2

1. The radios read as intended: dark segments with a hairline between them. The checked segment has a lit amber face, amber-hi words, its sum in amber, and its own corner ticks.
2. The switch grid now reads at a glance: on cells are locked and lit, off cells are quiet. Space on the focused spend switch flips it exactly once (`switches-space-off.webp`).
3. **Focus doubled up at the corners.** On the switch (ring at 8 px) and the checked radio (ring at 9 px), the amber focus ring sat a few px outside the control's own amber ticks. It read as a thicker, doubled bracket (`switches-focus-round2.webp`, `radios-focus-round2.webp`), the same fault stage 2-3 found on the spend key.
4. **Busy looked the same as on.** Dimming the carriage to 0.55 alone did not show at either size.

Changes: the switch's ring is at 12 px and the radio's at 13 px. A busy switch also dims its lit slot to 0.35.

### Round 3 (final)

- Focus now reads as two frames on both: the control's own ticks, and the thin amber ring well outside them (`switches-focus-spend.webp`, `radios-focus-deep.webp`). After ArrowRight, the check and the focus both moved to Deep. The field's ring stands 9 px out from ticks that have closed in to the well's edge (`fields-focus.webp`).
- Busy is now plainly a switch that is on and not yet settled: the slot is half lit and the carriage dimmed, and its ticks are still locked on (it is still on).
- At 1280 every switch and radio is in the window. The fields' textarea falls below the fold, and the gallery scrolls.
- The reduced-motion still is whole at 0.7 s. The carriage, lit slot, ticks and radio faces only change by transform and opacity, and all of them have `transition: none` under reduced motion, so the controls jump to their state.
- Contrast over the panel at its thinnest on white: the switch words are dim 5.43, ice 10.25, ink 12.10, amber 8.25 and red 4.55. The checked radio is 8.50 (amber-hi on its lit face) and its sum 6.78. An unchecked radio is 9.16 and its sum 6.87. A field's value is 16.09 and its placeholder 7.22.

### Left, below the anti-goal level

- **The grant switch's red "on" word is 4.55:1**, just over the bar. It holds, but it has no room to dim. A held grant switch at 0.45 opacity falls under 4.5, as every disabled key and control does (disabled controls are outside the contrast bar, and the stage 2-3 keys dim the same way, except the grant key).
- At 1280 the textarea is below the fold in the gallery. The real form (Task 7) is a pane of its own, so this only affects the gallery.
- The switch's visible "off"/"on" word is hidden from screen readers (`aria-checked` says it), so a screen reader never hears it twice.
- Held and busy are separate looks on the switch, but on the radios there is only held, because the picker has no busy state.

### Review fix: the held grant switch

A held switch dimmed the whole switch to 0.45 opacity, which put the grant switch's red "on" word under 4.5:1. A held grant switch now does what the held grant key does: it keeps its opacity at 1, so its word stays at 4.55:1, and dims its ticks and slot to 0.45 instead. A new test in `test/os-tokens.test.ts` pins this. `switches-held-grant.webp` shows it: in the grant row, the held cells keep their words whole and their slot and ticks dimmed, and they still read as held beside the live on cell.

The review also asked for a busy switch to ignore flips. I did not make that change. Repos marks Connect, Market and Push busy for the whole time a `latestWins` request is out, and the rapid on, off, on check (Review Focus 3) clicks through that busy time. If a busy switch ignored flips, those later clicks would be dropped and "on, then off" would end on. A new unit test pins that a busy switch still flips.

## Task 6: Jobs on the shell

Each round sets one Jobs still beside the Brief's (`redesign-stage2-3/stills/task-17/brief.webp`) and names every difference in the head, the row rhythm, the key shape and the type. The stills are under `stills/task-6/`. The before stills are under `stills/before/`.

### Round 1 (`jobs-round1.webp`, `jobs-bidding-live-round1.webp`)

Beside the Brief:

- **Head.** The plate, the title size and the figures matched the Brief. Six figures at 32 px against the Brief's three at 38 px, which is right for six. But the rail labels repeated the figures' counts ("03 proposed" under "03 Proposed"), and a short segment clipped its word ("01 wai…").
- **Row rhythm.** The 44 px designator column, the meta line and the line of readouts with the keys at the right all matched. But the headlines of proposals and audit lines were set in a serif, with the audit's own title in italic serif. The old market.css `.job-title` and `.audit-group-head .job-title` rules were still loaded. This is the anti-goal: two type systems on one panel.
- **Key shape.** Accept, Dismiss and Withdraw were the Brief's keys. But the audit lines' keys fell into a narrow right column, so Dismiss, the tier and Accept stacked down three lines. The old `.prop-line.audit-line` grid was overriding the new one.
- **Instruments.** The round's gauge stood in a narrow box at the right of its well, not across it. The old `.round-clock { margin-left: auto }` was still applied. Two bids from one firm read as the same line twice, because the agent was not shown.
- **Fold.** The head did not fold when the list scrolled. The sheet's title holds programmatic focus, so `:has(:focus-visible)` kept the head open.

Changes: the board's old rules came out of market.css (the CSS removal below), so nothing of the old sheet reaches the new markup. The rail names its stages without counts. Audit lines put their keys on their own line. The gauge spans its well. The ladder shows the agent beside the firm. The fold opens only for the head's own controls (`.jobs-rail-seg`, `.os-radio`).

### Round 2 (`jobs-round2.webp`, `jobs-hover-round2.webp`, `jobs-scrolled-round2.webp`, `jobs-1280-round2.webp`)

Beside the Brief:

- **Head.** The head folds to the Brief's slim bar, with the title and the rail in small (each stage's count beside its plate). The rail is the one thing the Brief does not have, and it reads as the board's own. At 1280 the full head stands about 430 px of 800: the title, the figures, the rail with a word row under it, and a 34 px filter. That is a third more than the Brief's head.
- **Row rhythm.** Same as the Brief's, line for line. The quieter ledgers (done, failed, halted) step their headlines down to 18 px ink2, as the Brief's other ledgers do.
- **Key shape.** Same keys. On the audit lines the tier radios still showed a bronze hairline floating above the checked tier. The district page's `.prop-tier-choice[aria-checked]::after` rule reached the new radios, which carry the same class for the contract. And `all: unset` from the same rule fought the segment's own face.
- **Type.** Only the two faces now. The README claim is set in the mono in ink2, not in the old italic serif.
- **Instruments.** The round's well holds a gauge line, then the ladder: rank, firm and agent, price, confidence, estimate, and EV as a figure over a bar measured against the best bid. The lead has an amber rule, a lit rank in corner ticks and an amber-hi EV. The gauge took two lines (its name and clock over a mostly empty scale), which made a six-round board long.
- **Live.** The hover still holds the lock and the leader on the hovered round (04, harbor-ledger, with its tag over the tower).

Changes: the figures carry their stage's ink as a small plate before each label, the key to the rail under them, so the rail drops its word row. Failed, which is not on the rail, gets a hollow fail-ink plate. The filter's segments are 30 px. The gauge is one line: its name, the scale draining toward the close, and the clock. The district page's tier rules are scoped to `:not(.os-radio)`, so they keep drawing the district page and no longer reach the board.

### Round 3 (final: `jobs.webp`, `jobs-hover.webp`, `jobs-bidding-live.webp`, `jobs-scrolled.webp`, `jobs-1280.webp`, `jobs-overview.webp`, `jobs-reduced-motion.webp`, `jobs-closed.webp`)

Beside the Brief:

- **Head.** The same plate, the same 54 px title and the same slim fold. The figures sit where the Brief's do, each label led by a small plate in its stage's ink. The rail under them is keyed by those plates, with no word row. The Brief's right-hand rangefinders become the Jobs head's rail and filter, under the figures rather than beside them. At 1280 the head stands about 390 px of 800, down from 430. Folded, it is the Brief's 48 px bar with "Jobs" and the rail in small, each stage counted beside its plate.
- **Row rhythm.** Identical to the Brief's: the 44 px designator column, the pin number in corner ticks in its stage's ink (ice proposed, amber bidding, green running, warm waiting), a meta line in the mono (repo in amber, then source, then age in ice), a 22 px Big Shoulders headline, and a line of readouts with the keys at the right. Under that come the board's own instruments. The quieter ledgers step down as the Brief's do.
- **Key shape.** The Brief's four weights, nothing else: Accept and Repost spend with their sum, Dismiss decides, Withdraw and Open PR look, and Withdraw's yes decides. The audit tier is the segmented radios, each with its sum, the checked one locked in its ticks.
- **Type.** Big Shoulders and Azeret Mono only. No IBM Plex and no Newsreader anywhere on the screen.
- **Signature and live.** The rail is a conveyor of notched plates, each as long as its count. Bidding and running carry a light that runs down the plate. Each round is a gauge line draining toward its close, over a ranked ladder whose lead is locked in amber. A fresh bid sweeps onto its rung with one scan across it. The hover still holds the lock and the leader on the hovered round. The waiting job's pin now stands on its floor ("13 kumo review"), apart from kumo's district pin ("04 +1 kumo 20 cr").

Left, below the anti-goal level:

- `jobs-bidding-live.webp` catches the head mid-fold: the scroll comes just before the shot, so the figures show faintly through the slim bar. `jobs-scrolled.webp` (1.5 s later) shows the fold finished. The Brief's fold has the same 140 ms fade.
- Running jobs stand on their district, not a floor. The engine gives a job its floor only when its run passes (ship.ts sets `floorId` as the job goes to waiting), so there is no floor to pin while a job runs. The waiting job's floor is pinned.
- The six seeded rounds have closed before the stills are taken, so their gauges read 0:04 or closing and their runs are nearly empty. The draining run shows only on a fresh round.
- Two small fixes after this round, too small to need a fourth capture: the post form's details field gets a one-line placeholder (the full hint is on hover) and short repo names in its select, and a halted repo reads "halted 16 hours ago", without "since".
