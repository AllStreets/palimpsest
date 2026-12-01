# Screens redesign, stage 5: critique

One section per visual task. Stills are under `stills/<task>/`.

## Task 1

Stills: `stills/task-1/pins.webp`, `pins-1280.webp` and `pins-reduced-motion.webp`, from `tools/os-stills.ts pins` on the redesign harness (port 4789, a scratch home, which takes the campus plot). The GPU lock was held for the shoot.

The gallery's `pins` kind now leads with a campus row, "the nets train under the dome", on `campus:dome`. Being the first target, it takes the lock.

What works:
- **The lock stands on the observatory.** The brackets and the ring close on the small copper dome at the campus's back corner, beside the halls and the lawns, at both window sizes. The leader leaves the row's rail and comes down to the ring in right angles, clear of the other pins.
- **The telemetry counts what is placed.** It reads "track 04": the dome and the three district items whose towers stand. The not-built-yet row, which has no frame, is not counted (before this task it would have been).
- The district pins, the grant's red on fieldnotes and the quiet pins are as they were.

Weaknesses:
1. The dome is small beside the towers, so its brackets are small and its tag reads larger than the building it names. That is honest about the building's size. If School finds it too faint, a minimum bracket size for campus subjects is a School (Task 7) question, not a pins one.
2. The lock's tag stands over the campus's front lawn and hides part of it at this framing. The tag placement is the shared one, so this is not changed here.

## Task 5

Stills: `stills/task-5/`, from `tools/redesign-screens.ts stills treasury` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are `treasury.webp`, `-scrolled`, `-overview`, `-1280`, `-reduced-motion`, `-hover`, `-closed`, `treasury-open.webp`, `treasury-hover-firm.webp` and `treasury-stale.webp`. Rounds 1 and 2 of the main, scrolled and 1280 stills are kept as `-round1` and `-round2`. The old screen is in `stills/before/`.

Set beside Jobs, Repos and Firms (stage 4 `task-9/firms.webp`): it is now one of the family. It has the same near plate and head (an `h1`, then figures in the mono over display labels), the same section heads (a name, a rule, then what the section is read by), and the same row rhythm (designator in corner ticks, meta line in amber, a 22 px headline, readouts, then Firms' own balance instrument in the shared column). The pins sit on the firms' towers. Newsreader and Plex are gone, and the only colour on it is the tokens'. What is its own is the beam.

### Round 1

- **The beam did not read.** Today's beam was drawn at its share of the week's length, which came to 19%: about 120 px with four empty cells. That was the signature, and it was unreadable. Fix: every period's beam runs the full width, with its total in credits at its end. Recorded in rulings.md.
- **The narrow segments named nothing.** Fix: a pinned payer's segment carries its pin's number, the same number as its row's designator and its tower's tag. A segment over 7% also shows its credits, and one over 14% shows its name as well.
- **The head did not fold when scrolled.** A `:focus-within` rule kept the head open because the sheet's own close key in the head holds focus. Fix: only a keyboard-focused key in the pause keeps the head open, as the Brief does for its ranges.
- **Smaller issues.** The slim bar ran its fourth figure off the plate, so it now carries three. A filler word "balance" sat under every positive balance, which Firms does not do, so it was removed. Hovering a row now lights its own segment of the beam, the mirror of a segment lighting its row.

### Round 2

- **At 1280 x 800 the five figures wrapped to two lines,** which pushed the head toward 300 px. Fix: one line at every width, the numerals clamped from 22 to 28 px. The head is now about 227 of 800 px at 1280, under Repos' 243.
- **A mid-sized segment truncated its figure** ("02 55.…") because the number and the figure shared one line. Fix: in a figure-only segment the number stands over the figure. A segment too narrow for its words now drops them from layout, so its number centres.

### Round 3 (final)

What works:
- **The beam.** The models' band in ice sits above, the amber line in the middle, and the payers below, both bands the same length to the pixel (the ui-test measures them). Kiln Brothers' 503.99 on the 30b local model is plainly most of today, and Meridian's 55.50 is the same cell on both sides. Aiming at a segment lights its row and locks its tower, and aiming at a row lights its segment.
- **The head** holds the five figures and the two windows on the shared rangefinder: the cap bracket on the five-hour window, the hard stop struck on both, and the reset under each. Paused, a coral readout and Resume, a spend key, take one line under them (`treasury-stale.webp`).
- **The rows** read as Firms' rows do, so a firm's balance reads the same on both screens. Kiln Brothers on the bench reads −175.40, "clock held, 72 h", in its tone.
- **Now** is one readout row on a set-back plate, and the daily report keeps its text, headings and tables in the screen's two faces.

Weaknesses left:
1. Payers under about 2% of the period (Quickset's 7.20 and Sparrow's 2.40 today) are slivers with no number. Their rows below name them, and hovering a sliver still locks its tower. A minimum width would break the beam's one promise, that both bands are the same length in the same units.
2. The model band names only the models over 14% of the period. The rest say themselves through their tooltips and the band's reading in words. A legend would add a second list of models, which is what the old screen's model table was.
3. The rows are as tall as Firms' (about 170 px), so only four payers show under the beam at 1600 x 1000. That is the uniform rhythm, and it is kept.

## Task 7

Stills: `stills/task-7/`, from `tools/redesign-screens.ts stills school` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are `school.webp`, `-scrolled`, `-overview`, `-1280`, `-reduced-motion`, `-hover`, `-closed`, `school-hover-dome.webp` (the pointer on the master's row), `school-net.webp` and `school-voyage.webp`. Rounds 1 and 2 are kept in `round1/` and `round2/`.

Set beside Treasury (`task-5/treasury.webp`), Firms and Jobs: it is one of the family. It has the same near plate and head (an `h1`, then five figures on one line), the same folded slim bar, the same section heads (a name, its count, a rule, then a look key), the same row rhythm (designator in corner ticks, a meta line, a display headline, mono readouts), and pins on its subjects. Newsreader and Plex are gone from the whole sheet, pages included. What is its own is the net map: the six nets in two columns of three round the master, each net's labels as an arc on its ring, trusted nets lit amber with lit feeds, a trained net in the bench's ink, thin ones quiet, the master's 0.92 at the centre.

### Round 1

- **At 1280 the master's figure sat over its key.** The circle shrinks with the region, but the 22 px figure did not, so "0.92" overlapped "agreement". Fix: the figure is sized to the circle (0.42 of its radius, 12 to 24 px), and the name, figure and key are spaced by the radius.
- **The kinds of work were noisy.** Each kind's run repeated the label "Last 50, every repo" under a 20 px count, four times over, and the master's section ran past two screens. Fix: a kind's one run sits on one line with its count small. The grants keep both scales at full size, because there the two runs are the evidence.

### Round 2

- **The training's log was twenty full rows.** Each train took about 92 px, with a date, a headline and readouts on three lines, so the gate scrolled away from its trains. Fix: a train is one line: when, what, then its state, how long it ran and its credits. Twenty now fit under the gate in one screen (`school-scrolled.webp`).

### Round 3 (final)

What works:
- **The map** reads at a glance: three trusted, one benched (Router), two thin, each net's labels on its ring, and the master's agreement at the centre. Its box is the 3D view's and does not move: the ui-test measures it the same before and after a school event at 1600 and at 1280. Hovering a net lights its row and locks the dome through the shell. Hovering a row lights its net.
- **The pins** stand on the campus: the observatory carries the six nets and the master ("01 +6"), the library the voyages and the graduate's fallback, the clock tower the training, plus the arenas' districts and Ada Quarry's tower. Hovering the master's row locks the observatory with the row's own number, 07 (`school-hover-dome.webp`).
- **The rows** are headlines and figures. Every sentence (a thin net's cause, the suspended grant's reason, the voyage's last run) is behind its section's Why, and the first sentence is also the headline's hover.

Weaknesses left:
1. The gate's rangefinder reads 102% on the sample economy, which trains more than its five-hour window holds in a week (the sample's trains run outside the window). With no cap it shows no "over" word. That is what the data says.
2. The net, voyage and graduate pages are the old ledger in the new faces (`school-net.webp`). Their section heads still slant and their tables are the old grid. Task 8 rebuilds them.
3. The net readouts say "78/40 labels" for a net with more labels than it needs. That is the contract's reading (Task 6), and the arc is full.

## Task 8

Stills: `stills/task-8/`, from `tools/redesign-screens.ts stills school` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are the School screen's set again plus `school-net.webp` (the master's page), `school-voyage.webp` (the sailing voyage) and `school-graduate.webp` (Ada Quarry), a still the tool now takes too. Rounds 1 and 2 are kept in `round1/` and `round2/`.

Set beside the School screen (`task-7/school.webp`) the pages are the same screen: the same head (the trail, an `h1`, then the subject's readouts as figures on one line), the same section heads (a name, its count, a rule, Why), the same rows (a designator in corner ticks, a meta line, a display headline, mono readouts) and the same lock. Task 7's `school-net.webp` and `school-voyage.webp` were the old ledger in the new faces: slanted italic section heads, a four-column grid, the sentence under the title. All of that is gone. The sentence is now the title's hover and the first section's Why. The plate of a net's versions stays as the page's instrument, redrawn in the os inks.

### Round 1

- **Every version row carried its own small plate** under its readouts: its interval against its baseline on a 0 to 0.3 scale, 260 px wide. That is the plate above, drawn five times smaller. Fix: the rows are headline and figures only, and the versions' plate above draws the intervals once.
- **The graduate's agent row read backwards:** "mlx:grad-qwen25c7-1 served as", a model id set as a figure with its key after it. Fix: "served as mlx:grad-qwen25c7-1" moves to the meta line, and the row's headline is the agent's name as a link.
- **Generations not yet reached, and genomes not yet raced, were stroked in the miss's ink** (the tick strip's `off`), a warm red on a voyage that is simply still sailing. Fix: on School a generation's hollow ticks are dim. They are what is still to come, not a miss. This also fixes the ledger's voyage rows.

### Round 2

- **The gate said its hours twice:** "35 h window a week" as a readout, and "of 35 h" on the rangefinder's reading (Task 7's minor, taken here). Fix: the readout goes, and the rangefinder reads "102% of 35 h over".
- **A sailing voyage opened on "One generation scored so far; a plate needs two."** That is a sentence about a missing chart, in the first place he reads. Each generation's ticks already say how far it has raced. Fix: before two generations are scored, there is no plate and no sentence. A net with one version keeps its line, because its single row cannot show a trend.
- Considered and declined: putting the master's Agreement section above its Versions. The agreement is already the master page's third figure, and every net page leads with its versions, so the pages stay uniform.

### Round 3 (final)

What works:
- **The head carries the claim:** each page's figures are its readouts. A net shows its labels, its score held out (lit when trusted), the master's agreement, its baseline, and its version trusted or not. A voyage shows its generation, runs, champion, credits and state. A graduate shows its sealed score, its base's, the margin and the changes it was taught on.
- **The pins:** each page pins its subject and locks it while no row is aimed at, as the page shell will (Task 14). A net locks the observatory with the current version's row as its leader. A voyage locks the library from the generation racing now, and its arena's row pins harbor-ledger's district. Ada Quarry locks her own tower. Nothing else is pinned.
- **The trail** is the os mono, the page itself in amber, and is hidden on School itself. The `[hidden]` rule holds, and the ui-test checks it.
- **The gate** reads "102% of 35 h over", and a school switched off shows "Turn it on in Settings" on the gate's row, not behind Why.

Weaknesses left:
1. A voyage's generation 2 lists eight "racing now" lines. Until they race, the list is long and says little. It is the data, and a sailing voyage finishes them within the night.
2. The graduate's plate is drawn on a 0 to 1 scale, so two intervals 0.14 apart sit close together. The figures beside it carry the reading.
3. The trail is still School's own (F14). Task 14 moves it into the shell; `pageTrail` in school.ts is the one call to repoint.
