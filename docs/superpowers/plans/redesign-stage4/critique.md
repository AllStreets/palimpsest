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

## Task 8: Repos on the shell

Each round sets the Repos stills beside the Brief's (`redesign-stage2-3/stills/task-17/brief.webp`) and Jobs' (`stills/task-6/jobs.webp`), and names every difference in the head, the row rhythm, the key and switch shapes, and the type. The stills are under `stills/task-8/`, the before stills under `stills/before/repos*.webp`.

### Round 1 (`repos-round1.webp`, `repos-1280-round1.webp`, `repos-scrolled-round1.webp`)

Beside the Brief and Jobs:

- **Head.** The same plate, the same 54 px title, the figures at 32 px as on Jobs. It is short: about 245 px of 1000 at 1600, against Jobs' 390 of 800 at 1280, because the roster needs no rail. Folded, it is the Brief's 48 px bar with "Repos" and the four figures in small. But the first figure's label read "Of 12 in the city": the figure sets its label in sentence case, so a label starting with "of" reads as a typo. At 1280 Find wrapped onto a line of its own under the figures and the head grew to about 307 of 800.
- **Row rhythm.** Jobs' rhythm, value for value: the 44 px designator column with the pin's number in corner ticks, the meta line in the mono (owner in amber, then the language, then private in ice), a 22 px Big Shoulders headline, then a line of readouts with the keys at the right. The quiet rows below are the back pane's: no number, a 17 px ink2 name, the language under it, and the description fades in over the meta line on hover without moving a row.
- **Switches.** The signature's second half failed: the switches' column was 156 px, too narrow for a word and a switch side by side, so every word wrapped onto its own line over its switch. The column still lined up down the roster, but it read as a stack of captions, not one line of settings.
- **Red.** The lock fell on the halted repo (its fallback), and the active designator filled in the row's ink, which for a halted row is the fail ink: a filled red plate. That breaks "red is the lock's and the grant's alone".
- **Words.** Push mode held for lack of commands said its full sentence in two lines under the row, on most rows. Before this round's capture it was already cut to a few words under the switch ("needs a build"), with the sentence kept as the switch's description; the still shows that.
- **Signature.** The floor strips read well: a tick a floor, one pitch on every row, the newest lit, so 115-floor harbor-ledger is a long strip and blank-slate (root only) has none. Every district is pinned, numbered in slot order, and the halted one's pin says halted.

Changes: the label is "In the city, of 11". The switches' column is 172 px and its lines never wrap, the held note under the push switch stands as its own line in the column. The active designator lights in the lock's amber whatever the row's tone (the halted row keeps its fail ink on its ticks only). Find is 180 px and its count takes no room until there is a search, so the head stays one line of figures and Find at 1280.

### Round 2 (`repos-1280-round2.webp`, `repos-search-round2.webp`)

Beside the Brief and Jobs:

- **Head.** One line of figures and Find at 1280 now, the head about 243 of 800 px, under the Brief's 340 and Jobs' 390. The first label reads "In the city, of 11". Typed, Find's count stands beside its well ("07 matches"), the section counts say "04 of 06", and the pins follow the search: only the matching districts keep a pin.
- **Switches.** The signature reads: Connect, Market and Push, a word and a switch on each line, and on every row the three switches stand on the same vertical line, so the city's settings read down the roster. But at 4 px apart the on-switches' corner ticks touched the next switch's, so the column read as one long ladder of brackets rather than three switches.
- **Red.** Gone from everything but the push switch's on state, which no seeded repo has. The lock on the halted repo lights its designator in amber, the fail ink stays on its readout, its halt bar and its ticks.
- **Row rhythm.** At 1280 the main column is about 455 px. Disconnect, shown on the row the lock is on, could not fit beside the readouts ("halted 45 floors never audited") and wrapped onto a line of its own, so the row the pointer is on grew taller than its neighbours. Jobs keeps its keys on the readouts line; here the readouts are longer than a job's.
- **Halt.** The halt's time was in the fail ink beside the fail-ink "halted" readout and the fail bar: three marks of one state on one row. The reason clips at "A city merg…" at 1280, its full text on hover, which is the voice rule.

Changes: the switches' lines are 9 px apart, so each switch's ticks stand clear of the next. Disconnect moves to the end of the root line, which has room at every width, and stands back until the row is aimed at, so no row changes height under the pointer. The halt's time is in ice, as Jobs' ages are.

### Round 3 (`repos-1280-round3.webp`, then final: `repos.webp`, `repos-hover.webp`, `repos-scrolled.webp`, `repos-1280.webp`, `repos-overview.webp`, `repos-search.webp`, `repos-reduced-motion.webp`, `repos-closed.webp`)

Beside the Brief and Jobs:

- **Head.** The Brief's plate and title, Jobs' 32 px figures, Find on the same line at both widths. About 245 px of 1000 at 1600 and 243 of 800 at 1280. Folded (`repos-scrolled.webp`, shot after the fold settled), the 48 px bar holds "Repos" and the four figures in small, nothing showing through.
- **Row rhythm.** Unchanged from round 2 and matching Jobs line for line. The hover (`repos-hover.webp`) locks assay-kit: its designator lit in amber, the warm wash, the rail bar at the panel's edge and the lock round its tower with its tag; Disconnect comes forward at the root line's end and nothing else on the row moves.
- **The root line at 1280** (`repos-1280-round3.webp`) failed: with Disconnect on it, the row was too narrow for "Tower root", the five glyphs and the key, so the label broke onto two lines and Disconnect lay over the last glyph. Fixed: the line may wrap, and where the row's main column is 520 px or less the visible label steps out (the group is still named "Tower root" through aria-labelledby, and what a root is stands in the plate on hover). At 1600 the column is also under 520 px, so the glyphs stand alone there too. That is one word fewer on every row; the five drawn elevations read as a choice of style without it, and the hover plate says the rest.
- **Switches.** One column of switches at 9 px pitch, words right-aligned against them, the held note ("needs a build", "needs test, build") under the push switch. The on-ink is the decide weight's plain ink; no seeded repo has push on, so the grant's red never shows in the stills. It is pinned by the ui-test (`data-weight="grant"`) and by Task 3's gallery stills.
- **Type and colour.** Big Shoulders and Azeret Mono only. No IBM Plex or Newsreader on the screen (screens.css's old repo rules are gone). Nothing red: the halt is a fail-ink readout and bar, its time in ice.
- **Signature.** The roster: towers laid on their sides as floor strips, one pitch on every row, the newest floor lit; root-only blank-slate has none and says so quietly; the switches read down one line. Every district pinned in slot order, the halted one's pin saying halted; the search narrows the pins with the rows (`repos-search.webp`).

Left, below the anti-goal level:

- The overview (`repos-overview.webp`) pins only the three districts its framing shows; the rest stand behind the eye or off the pane, as the pins rule (Review Focus 1).
- The lock rests on the halted repo when nothing is hovered (the screen's fallback, as Jobs rests on the job waiting on him). Scrolled, its row can leave the view while the lock stays; the leader goes and the lock stays, as on the Brief.
- The quiet rows' descriptions show only on hover or focus, as asked; the sample's quiet rows have none long enough to clip in the stills.

## Task 9: Firms on the shell

Each round sets the Firms stills beside Jobs' (`stills/task-6/jobs.webp`) and Repos' (`stills/task-8/repos.webp`) and names every difference in the head, the row rhythm, the keys and the type, then judges the signature: the wide balance rangefinder on every row, the bench line at -150 and zero marked, so the city's solvency reads down one column. The stills are under `stills/task-9/`, the before stills under `stills/before/firms*.webp`. The benched still plants a firm at -155 in the capture's own scratch home (`plantBenched`), never the real data home.

### Round 1 (`firms-round1.webp`, `firms-1280-round1.webp`, `firms-hover-round1.webp`, `firms-scrolled-round1.webp`)

Beside Jobs and Repos:

- **Head.** The Brief's plate and 54 px title, the figures at 32 px as on Jobs and Repos: active, benched (in the bench's ink), bankrupt (in the fail ink, coral) and credits held. No rail and no field, so it is the shortest head of the three: about 234 px of 1000 at 1600 and about 233 of 800 at 1280 (Repos 243, Jobs 390). Folded, the 48 px bar with "Firms" and the four figures in small. The old screen's sentence of facts and its footer paragraph are gone; the footer's explanation of the measures stands as the figures' hover title.
- **Row rhythm.** Repos' row, value for value: the 44 px designator column with the pin's number in corner ticks, a mono meta line (the quarter's root in amber), the 22 px Big Shoulders name, the readouts. The motto waits behind a hover over the meta line, as Repos' descriptions do (`firms-hover-round1.webp`). Lodestar's designator is its dark tower, every window out.
- **Signature.** The rangefinders work: one scale on every row, the dashed bench line and the zero line in the same two columns down the list, the balance in a mono column at the right (237.08, 505.74, 285.30, -175.40, 203.28), so the city's solvency reads down the screen. The benched firm's run fills the space from zero back to the bench line in the bench's grey. But the run was a plain gradient bar, closer to a progress bar than an instrument, and the scale was ticked every tenth of its length, a ruling that meant nothing in credits.
- **Words.** The benched row said bench three times: a "benched" readout, "72 h clock held" as another readout, and "benched, clock paused" under its balance. Every active row's meta line said "since 13 Nov", the same date on all five (the city seeded them together), so it said nothing. Lodestar's meta said "failed 19 Nov" beside "bankrupt 19 Nov" under its balance.
- **Width.** The readouts sat in the name's column, short of the key column, so at 1280 every row's "30 floors" wrapped to a second line and the benched row's stipend wrapped too.
- **Keys.** "Fly there" stood on every row in the look ink: five ice words in a column, louder than the names.

Changes: the readouts run the full row (name column and key column). The bench readouts say only the state and the stipend ("benched", "+15 cr a day"); the clock stands once, under the balance ("clock held, 72 h", "bankrupt in 72 h", "bankrupt 19 Nov"), from one `balanceNote`. The meta line is the quarter alone. Fly there stands back until the row is aimed at, as Repos' Disconnect does (the lock's fallback row always shows it). The run is engraved, a strip of 2 px ticks at a 4 px pitch, in the family of Repos' floor strips and Jobs' rail. The list has Jobs' and Repos' section heads, "In the market" and "Bankrupt", each with its count.

### Round 2 (`firms-round2.webp`, `firms-1280-round2.webp`, `firms-benched-round2.webp`)

Beside Jobs and Repos:

- **Head and sections.** Uniform: the section head is Jobs' and Repos' (amber name, rule, mono count), and the bankrupt firm stands under its own.
- **Signature.** The engraved runs read as instruments now, and as kin of Repos' strips. One measure still meant nothing: the scale's ticks fell at tenths of a length that changes with the best balance on screen.
- **Width.** Every active row fits one line of readouts at both widths. The benched row at 1280 still wrapped ("3 agents 11 floors" fell to a second line under "benched +15 cr a day"), so that row's height changed by accident with the window.

Changes: the scale is ruled every 100 credits, counted from zero (`balanceModel().tick`), so a hundred credits is one length on every row and the ticks stand in columns down the list as the marks do. A benched firm's bench and stipend stand on a line of their own above its measures, inset in the bench's ink, as Repos sets a halt on its own line: deliberate at every width, never a wrap.

### Round 3 (`firms-1280-round3.webp`, `firms-scrolled-round3.webp`, `firms-overview-round3.webp`, then final: `firms.webp`, `firms-hover.webp`, `firms-scrolled.webp`, `firms-1280.webp`, `firms-overview.webp`, `firms-benched.webp`, `firms-reduced-motion.webp`, `firms-closed.webp`)

Beside Jobs and Repos:

- **Head.** The Brief's plate and title, the 32 px figures, about 234 px of 1000 at 1600 and 233 of 800 at 1280. Folded (`firms-scrolled.webp`), the slim bar: "Firms 04 active 01 benched 01 bankrupt 1,056 credits held".
- **Signature.** Down the column: the bench lines in one dashed line, zero in one solid line, the 100-credit ticks in columns, the runs to the right of zero for the four firms above it, back to the bench line for the benched, and Lodestar's coral needle on a dimmed scale. The balances read down the right edge. The marks are named ("bench", "0") on the first row and on the row aimed at, never on all six.
- **Pins** (`firms-overview.webp`). Over the overview all five standing firms are pinned on their tallest towers, numbered in list order, each tag the balance ("237 cr", "-175 cr"); the lock and its leader stand on Kiln, the benched firm the fallback rests on. Lodestar, its tower sold to Quickset, has no pin and no number; its designator is the dark tower. In the screens framing only two quarters stand clear of the panel, so two pins show (`firms.webp`), as the pins rule.
- **Benched** (`firms-benched.webp`, Ashlar & Vane planted at -155). Its row has the bench line, its run filling zero back to the bench line, -155.00 in the bench's grey and "clock held, 72 h" under it; the head counts two benched, and its pin says -155 cr with the lock and leader on its tower.
- **Words.** The 1280 still has no accidental wrap. One repetition was left: Lodestar said "bankrupt" in its section head, in a coral readout, and under its balance. The readout went; the section and the dated note say it.
- **Type and colour.** Big Shoulders and Azeret Mono only: market.css's old list rules (Newsreader names and mottos, the IBM Plex table heads) are removed by selector, and the balance figure is set in the mono under `.sheet.firms`. Nothing red: below zero is the warn ink, the bench its own grey, bankrupt the coral fail tone.
- **Reduced motion** (`firms-reduced-motion.webp`, shot 0.7 s after opening) reads whole at once. **Closed** (`firms-closed.webp`): the pins are gone and the city's own plates are back.

Left, below the anti-goal level:

- A firm far below the bench line holds its needle at the scale's foot, as one at -155 does: the figure tells them apart, the rangefinder does not (it marks the bench, as asked).
- Fly there is invisible until a row is aimed at; keyboard focus lights it at once (`:focus-within`), as Repos' Disconnect.
- With one firm far richer than the rest, every other firm's run is short; the scale is the best balance on screen, by design.

## Task 10: the Cmd+K palette in the language

Each round sets the palette beside the Brief (`redesign-stage2-3/stills/task-17/brief.webp`), Jobs (`stills/task-6/jobs.webp`), Repos (`stills/task-8/repos.webp`) and Firms (`stills/task-9/firms.webp`), since Connor asked that the find share the Brief's uniform UI, and judges the signature: the highlighted row's subject locks in the city through the palette's own pins, with a leader from the row. The stills are under `stills/task-10/`, the old palette's under `stills/before/palette*.webp`. `palette-lock` and `palette-over-jobs` with a lock come from the ui-test's own shots (a firm from home, the hostile job over the board) in rounds 1 and 2, and from the capture tool after.

### Round 1 (`palette-round1.webp`, `palette-query-round1.webp`, `palette-1280-round1.webp`, `palette-lock-round1.webp`, `palette-over-jobs-round1.webp`)

Beside the Brief, Jobs, Repos and Firms:

- **Parts.** The warm black ground, the four amber brackets and the range rail are the screens' own, and Newsreader and Plex are gone: the command line and the readouts are Azeret Mono, the names Big Shoulders. But it read as a flat box next to the screens. Every screen has a near plate for its head (proud of the panel at the left, lit along its top and left edge, with two ticks at the proud corner) and a back pane set 16 px back. The palette had neither, so it looked like a cousin of the Brief, not one of its family.
- **Rows.** The corner-ticked designators are the Brief's and Jobs' numbered designators with a kind in place of a number, and the highlighted row's lit designator, warm wash and lit bars at the edges match Jobs' active row. But the empty query is twelve pages, so it showed "SC" twelve times down the column. That is noise, and Connor asked for less text.
- **Signature.** From home (`palette-lock-round1.webp`) it works: Ashlar & Vane highlighted, the lock closing on its tower, the leader leaving the row's lit bar at the right edge, running down and back to the ring from above. The tag repeated the row's whole state, and the 200 px tag clipped it ("237.08 credits, 3 age...").
- **Over a screen** (`palette-over-jobs-round1.webp`). This was a real bug. The board's pins stepped back as intended, but the palette's pane was the whole window, so the hostile job's district (assay-kit, standing behind the Jobs panel) locked on top of the Jobs head: brackets, ring and tag drawn over the figures. The title itself showed as cleaned text everywhere ("Name the custody columns in the header <img ...>" as letters, no bidi, no image).
- **Query over the screens framing** (`palette-query-round1.webp`). Quickset's quarter is off the view in that framing, so it has no lock. That is right by the pins' rule, but the capture had no still that showed the signature at all.
- **Fit.** At 1280 x 800 (`palette-1280-round1.webp`) the twelfth row was cut by the list's 52vh limit, so the list looked broken off.
- **Caret.** The block caret blinks at an even duty, so a still can catch it off; at rest it should read as on.

Changes: the command line is the near plate (proud 12 px at the left, lit edges, the two ticks) and the back pane stands behind, both from the screens' panel. A run of one kind names its kind once; the rows after it carry a hairline, and the highlighted row always shows its designator. The lock's figure is the state's first clause ("237.08 credits", "115 floors", a job's repo). Over a screen the palette's pane starts at that screen's panel edge (`PinsOptions.paneLeft`), so nothing locks on the panel under it, with a unit test. The list's height fits twelve rows at 800 px. The caret is on for 62% of its beat. The capture tool gains `palette-lock` ("harbor-ledger" typed, a district standing in the screens framing).

### Round 2 (`palette-round2.webp`, `palette-lock-round2.webp`, `palette-over-jobs-round2.webp`, `palette-1280-round2.webp`)

Beside the Brief, Jobs, Repos and Firms:

- **Parts.** It now reads as one of the family. The command line is a near plate proud at the left with its two ticks, the back pane's thin brackets echo at the right and the foot, and the brackets and rail are the panel's own. Set beside `brief.webp`, the plate, the ground and the amber marks are the same values.
- **Signature** (`palette-lock-round2.webp`, "harbor-ledger" typed over the screens framing). The district's spire locks: brackets from head to foot, the ring at its head, the tag "RP tidewater/harbor-ledger 115 floors" whole in its 200 px. The leader leaves the highlighted row's lit bar at the right edge, steps out, climbs to a channel, runs along it and comes down onto the ring from above. It reads as the Brief's lock pointing from a row.
- **Rows.** A run of one kind names it once: "SC" on City, then hairlines down the pages. Over a query of mixed kinds (VY, GT, BR, JB) the column now marks where each kind starts, as section heads would, without the room they take.
- **Over a screen** (`palette-over-jobs-round2.webp`). The board's pins are gone while the palette is open, and nothing is drawn on the Jobs panel.
- **Two faults.** The near plate's long cast (the screens' `--os-shadow-near`, 80 px) fell across the first rows and dulled the highlighted designator to a brown; on a screen the head casts onto the list's padding, here it lands on the selected row. And the caret did not show in any still: it was turned off whenever the field was not the active element at the moment it was placed, which the capture's settle caught.
- **Fit.** At 1280 x 800 all twelve rows and the foot stand whole.

Changes: the plate casts the short mid shadow, so the first row keeps its full amber. The caret is off only while a range is selected (the field holds focus the whole time the palette is open), and blur no longer hides it.

### Round 3 (`palette-lock-round3.webp`, `palette-reduced-motion-round3.webp`, then final: `palette.webp`, `palette-query.webp`, `palette-lock.webp`, `palette-over-jobs.webp`, `palette-over-jobs-lock.webp`, `palette-hover.webp`, `palette-overview.webp`, `palette-1280.webp`, `palette-reduced-motion.webp`, `palette-closed.webp`)

Beside the Brief, Jobs, Repos and Firms:

- **Parts.** Uniform: the plate, the back pane, the brackets, the rail, the two faces and the tokens are the screens' own, value for value, and nothing on it is red. What is the palette's own is its command line and its lock.
- **Signature** (`palette-lock-round3.webp`). It holds: the highlighted designator is full amber again under the shorter cast, the leader leaves its row's lit bar and comes down onto the spire's ring, and the lock's tag reads "RP tidewater/harbor-ledger 115 floors" whole. Over the board (`palette-over-jobs-lock`, the ui-test's shot) the hostile job's district stands behind the Jobs panel, so it has no lock, and nothing is drawn on the panel. The row shows the title as cleaned letters.
- **Caret.** It shows now, but the reduced-motion still (`palette-reduced-motion-round3.webp`, where it does not blink) shows the block at the line's start sitting on the placeholder's first letter: "> █ district, firm, ...". The "a" was hidden under it.
- **Rows and words.** No accidental wrap at either width. Names clip with an ellipsis where they must ("May the city accept its own README proposals on tidewater/harb..."), and the state column stays one line.

Change: while the field is empty its words stand two letters in, so the caret at the start of the line covers none of them. Final stills taken after.

Left, below the anti-goal level:

- The capture's own over-the-board still rests on "City", a page, so it shows no lock. The lock over a screen is shown by the ui-test's hostile-job shot, where the tower stands behind the panel and so is rightly not locked. No still shows a lock right of a screen's panel. The rule is held by a unit test (`over a screen: a pane that starts at the screen's panel keeps the lock off it`).
- A tower whose head stands under the palette's own box locks with its brackets partly behind the panel, and its tag drops below the panel whole.

## Task 11: the perf gate

Verdict: inconclusive. The machine never stayed quiet long enough for three clean interleaved pairs per screen, so no pass or fail is called on frame times. The load-independent checks pass.

Method: `REDESIGN_UNCAPPED=1 tools/redesign-screens.ts frames <s>` on a detached worktree of origin/main (75bc621, with this branch's `tools/redesign-screens.ts` copied in, since main has only the harness) and on this branch (39e8b8b), BASE then NEW, port 4789, scratch `REDESIGN_HOME`, under the GPU lock. Each cell is the median over 3 runs of 5 s. Started 22:06 on Nov 30 with the Docker VM idle (2-3%), no Spotlight, Safari's WebKit at about 40%.

Jobs, uncapped median frame time in ms (BASE / NEW, change):

| pair | high city | high jobs | medium city | medium jobs | state |
|---|---|---|---|---|---|
| 1 (22:06) | 9.2 / 8.6, -6.5% | 8.9 / 8.2, -7.9% | 4.8 / 4.8, 0.0% | 4.5 / 4.8, +6.7% | quiet |
| 2 | 10.3 / 10.7, +3.9% | 8.8 / 9.2, +4.5% | 5.2 / 5.6, +7.7% | 5.2 / 6.0, +15.4% | load rising (city alone up 8% on BASE) |
| 3 | 11.2 / 16.1 | 9.9 / 17.8 | 9.2 / 8.7 | 9.0 / 9.0 | another agent's `npm test`; discarded |
| gated 1 (22:21) | 8.7 / 9.8 | 7.7 / 14.1 | 4.7 / 8.1 | 4.4 / 8.1 | load arrived mid-NEW (city alone 4.7 to 8.1 ms, a path this branch does not touch); discarded |

Repos: one pair taken during the `npm test` load, discarded. Firms: not measured.

After 22:24 a gate that waits for no test run, no foreign headless Chrome and nothing above 50% CPU held for 25 minutes without a quiet window: iCloud (fileproviderd 90-125%, bird, cloudd), a local llama-server at about 160%, then mds_stores at 100% and further node test runs from other worktrees.

What the data does say: in the one quiet pair, NEW is within the 10% gate at both tiers with Jobs open (-7.9% high, +6.7% medium) and city alone is -6.5% high and 0.0% medium. Pair 2's +15.4% on medium Jobs came with BASE's own city alone already 8% above pair 1, so it is load, not the branch; it still needs a clean re-measure before it can be ruled out.

Load-independent checks:

- The Jobs rail's `jobs-rail-flow` animation: 4 running with the board open, 0 once it closes (the sheet goes to `display: none`), from `document.getAnimations()`. The deferred minor from Task 6 is closed.
- `PERF_TIERS=high,medium npm run perf` (PERF_PORT=4789) holds the home guard: high home 630 calls and 8.77M triangles, medium home 514 calls and 5.44M, with the shadow map redrawn (under 850 and 12M). Every one of high's 62 views held 58 fps despite the load.

Next: re-run three interleaved pairs per screen (jobs, repos, firms) when the Mac is quiet (iCloud sync done, no Spotlight, no other agent's test suite). Raw data is in the scratchpad `perf-s4/` of session 261ca3a3.
