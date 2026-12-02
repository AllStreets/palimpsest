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

## Task 11

Stills: `stills/task-11/`, from `tools/redesign-screens.ts stills settings` on the redesign harness (port 4789, a scratch home, the sample keychain in front of its spawner), under the GPU lock. The finals are `settings.webp`, `-scrolled`, `-overview`, `-1280`, `-reduced-motion`, `-hover`, `-closed`, plus `settings-caps.webp` (scrolled to the governor), `settings-grant-on.webp` (a pair granted: its red designator and the red lock on its tower), `settings-api-on.webp` (the API switch on, red, with that grant still standing) and `settings-stopped.webp` (the kill switch on). Rounds 1 and 2 are kept in `round1/` and `round2/`.

Set beside Treasury (`task-5/treasury.webp`) and School (`task-7/school.webp`): it is one of the family. It has the same near plate and head (the `h1`, then four figures on one line), the same folded slim bar, the same section heads (a name, its count, a rule, Why), the same row rhythm (display name, mono readouts, the control at the right), and pins only on its subjects, the autonomy pairs. Newsreader and Plex are gone from the sheet (the ui-tests check every element's face). What is its own is the governor: one usage scale across the panel, the live run on it, By day and By night struck through it, the hard stop a hard bracket the run cannot pass, and under each mark its field. Directly under it stands the authority column, one row per pair, quiet except a standing grant's designator, which is the screen's one red besides the grant keys and the API switch while on.

Honestly against them: Treasury opens on its beam and School on its map, while Settings opens on the providers (the brief keeps their order), so its signature is the second thing seen. At 1600 by 1000 the governor stands on the first screen; at 1280 by 800 it does not (weakness 1).

### Round 1

- **The providers filled the first screen and the governor stood below the fold** (round 0 `settings.webp`). Every provider carried its "how" line, its detail sentence, its agents and (Ollama) five model chips in the open. Fix: those sentences go behind Why; a provider is a name, its readouts and its key. The six rows now take about 330 px, and the governor stands on the first screen at 1600.
- **The governor's end stole the scale's width.** With Claude at once and Local at once in a column at its right, the scale was about 420 px across a 700 px panel. Fix: the scale runs the panel's full width, and the two strips stand at its end under it, behind a hairline.
- **The Grant key's words were faint on its red.** market.css still set `.grant-move` (once a text button) in the light ink. Fix: its two rules go. The district page uses the same keys now (preflight F15), so it is fixed there too.
- **Audit with and An audit may spend stood at different lefts.** Fix: both fields stand in the row's middle column, one over the other.

### Round 2

- **The concurrency wells stretched to their labels' width**, leaving the tick strip far from its number. Fix: a well is as wide as what it holds.
- **A long repo name was cut beside the Grant key** ("tidewater/harbor-led…"). Fix: the repo wraps under its kind instead.
- **The API row ran five lines with no key stored** (the switch, its words, the limit and its words on lines of their own). Fix: "a day" sits inside the limit's well, opposite the dollar sign. The switch's sentence waits behind Why, so the switch and its limit share one line.

### Round 3 (final)

- **The agreement figures did not line up down the authority column.** Each pair's key column took its own key's width, so 0.96 and 0.98 stood 50 px apart. Fix: the figure and key columns are fixed widths (84 px and 148 px).

What works:
- **The governor** reads at a glance: the run at 45% has passed By night (20) and stops short of By day (50), and the hard stop's bracket at 90 is the scale's one heavy mark. The fields stand under their marks, so the number and the place it sets are one thing. Typing a value moves its mark when the engine answers, and the ui-test checks the field and the mark move together. A drag across a mark sends nothing; the ui-test drags one to prove it. Claude at once and Local at once are a number and a strip of four, the slots not in use hollow in the quiet ink, not the miss's.
- **Red means authority.** The API switch is amber off and red on (`settings-api-on.webp`); the Grant and Grant it again keys are red; a pair's designator is red only while its grant stands (`settings-grant-on.webp`: 01, with the red lock and leader on harbor-ledger's tower). Nothing else on the sheet is red: a source check holds settings.css to it, and a computed-colour scan in three ui-tests holds the page to it.
- **Stopped is a fail readout**, in the head and on the switch's row, with a fail rule at the row's edge (`settings-stopped.webp`), never red.
- **The privacy promises** stand in the open, word for word, in the mono at reading size, the screen's one block of prose.

Weaknesses left:
1. At 1280 by 800 the six providers fill the first screen and the governor is below the fold. Putting the governor first would cure it, but the brief keeps providers first. The rulings name the cost.
2. Two "Grant it again" keys for the sample's two revoked pairs are the loudest things on the screen. That is the grant weight doing its job, but with more pairs taken back the authority column would read as a wall of red keys. If that happens, a revoked pair's Grant it again could wait behind the row's own hover.
3. The API row's Replace key wraps under the key's field at 1600 when a key is stored (`settings-api-on.webp`). It still reads, but it is not aligned.
4. The suspended pair's state is the engine's whole sentence, four lines in the warn ink. That is the contract's word; Why cannot shorten it.

### Fix round 1 (after review)

- **The governor now stands first**, by ruling: the governor, the authority column, then the providers. Weakness 1 above is gone: at 1280 by 800 the scale, its fields and the start of the authority column are on the first screen (`settings-1280.webp`, re-shot; the whole set is re-shot from this build).
- **The grant keys' red is ruled the grant action's**, red at rest as the Brief's grant key is. The red scan and the CSS test now name them, apart from the two red states (the API switch while on, a standing grant's designator).
- **Quality:** a pick on its way is no longer overwritten by a re-read. A refused pick puts the radio back to what the engine holds, so a second click retries.
- **The engine-down check asserts the open trouble line** is visible, not just text behind Why.

## Task 12: the perf gate

Verdict: **pass, provisional.** With the screen open every screen is within 10% of main at both tiers (worst +3.9%, Treasury on high). City alone is within 3% (worst +1.1%). The home guard holds, and no hidden screen keeps an animation. Every screen has at least two interleaved pairs. They are provisional because Spotlight never let up. The quiet gate (no test run, no foreign headless Chrome, nothing above 50% for 10 s) never opened in 45 minutes (08:36 to 09:18), with `mds_stores` at a flat ~100% of one core the whole time. From 09:18 the gate let `mds_stores` alone through, and held every other rule. The city's own agent runs (`npm test` from `runs/*/repo`) and a `llama-server` burst still held runs back, from 09:34 to 10:13.

Method: `REDESIGN_UNCAPPED=1 tools/redesign-screens.ts frames <s>` on a detached worktree of origin/main (9cbf354, which holds Stage 4) and on this branch (d4bcb12). The runs went BASE, NEW, BASE, NEW, on port 4789 with a scratch `REDESIGN_HOME`, under the GPU lock, and both trees were built first. Main's harness has only jobs, repos, firms and the palette, so BASE ran this branch's `tools/redesign-screens.ts` with School, Treasury and Settings opening on main's rows (`.net-row`, `.spend-row`, `.set-row`). Each run is 3 × 5 s per mode per tier. A cell is the median over the pairs of each run's median frame time in ms (BASE / NEW).

| screen | pairs | high city | high open | medium city | medium open |
|---|---|---|---|---|---|
| School | 2 | 8.70 / 8.65, -0.6% | 7.75 / 7.80, +0.6% | 4.75 / 4.75, 0.0% | 4.55 / 4.55, 0.0% |
| Treasury | 3 | 8.80 / 8.80, 0.0% | 7.70 / 8.00, +3.9% | 4.70 / 4.70, 0.0% | 4.50 / 4.50, 0.0% |
| Settings | 3 | 8.90 / 8.90, 0.0% | 7.90 / 7.90, 0.0% | 4.70 / 4.70, 0.0% | 4.60 / 4.70, +2.2% |
| Jobs (re-measure) | 2 | 9.05 / 9.10, +0.6% | 8.00 / 7.95, -0.6% | 4.70 / 4.65, -1.1% | 4.60 / 4.55, -1.1% |
| Repos (re-measure) | 3 | 9.00 / 9.00, 0.0% | 8.00 / 7.90, -1.2% | 4.70 / 4.70, 0.0% | 4.60 / 4.60, 0.0% |
| Firms (re-measure) | 2 | 8.95 / 8.95, 0.0% | 7.95 / 8.05, +1.3% | 4.70 / 4.75, +1.1% | 4.50 / 4.55, +1.1% |

Pairs, NEW against BASE, city alone and open, on high and on medium:

- School: 1 (-2.3, +1.3, +2.1, +2.2), 2 (+1.2, 0.0, -2.1, -2.2).
- Treasury: 1 (0, 0, 0, 0); 2 (+4.5, +3.9, -2.1, -4.3), taken across a `llama-server` burst; 3 (-1.1, +2.6, 0, 0).
- Settings: 1 (+3.5, -1.3, 0, +2.2), 2 (-2.2, -1.2, +2.2, +2.2), 3 (0, 0, 0, 0).
- Jobs: 1 (+1.1, -1.2, 0, 0), 2 (0, 0, -2.1, -2.2).
- Repos: 1 (-1.1, 0, +2.2, 0), 2 (0, -1.2, +4.3, 0), 3 (0, -1.2, 0, 0).
- Firms: 1 (-1.1, +1.3, +2.1, +2.2), 2 (+1.1, +1.3, 0, 0).

Three single pairs read city alone over 3%: Treasury 2 on high, Settings 1 on high and Repos 2 on medium. A third pair was taken for each, and each third pair came back at 0.0% city alone. The frame log reads to 0.1 ms, so one step is 1.1% on high's ~9 ms and 2.1% on medium's ~4.7 ms. A 3% gate on medium is about one step. City alone is also the same code on both trees. The branch's only city change is `campusFrame`, which runs only when a pin asks for it, and the frames tool measures city alone before any screen opens. The pins hook `city.onFrame` only while shown (`pins.ts` doHide unhooks). Settings' BASE high city alone moved 9% between its pairs (8.5 to 9.3 ms), which is load between pairs, not inside them.

Load-independent checks:

- With the screen hidden (back to the city, the sheet at `display: none`), `document.getAnimations()` holds 0 for the sheet's elements and 0 for the whole document, for School, Treasury, Settings, Jobs, Repos and Firms. Open, Settings runs 17 (`os-fall`, `os-breathe`, `os-turn`), Jobs 8 (with `jobs-rail-flow`), and the rest 2 (`os-fall`).
- `PERF_TIERS=high,medium npm run perf` (PERF_PORT=4789) exits 0 and holds the home guard. High home draws 630 calls and 8.79M triangles, and medium home 514 calls and 5.45M, both with the shadow map redrawn (under 850 and 12M). Every named view holds 58 fps on both tiers (62 views).
- **The tram LOD read fails on main too.** `UI_ONLY=close` on the origin/main worktree (9cbf354) gives "lod-400 frames differ by under 2% in mean luminance (2.65% …)". Stage 4 Task 1's 2.26% is not this branch's. It is a check that misses on main.

Re-measure list for the first quiet window after merge (Spotlight idle, no agent runs): all six screens, two pairs each, under the strict gate.

## Task 15

Stills: `stills/task-15/`, from `tools/redesign-screens.ts stills firm` and `stills agent` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are at the top of the folder; rounds 1 and 2 are kept in `round1/` and `round2/`. Before: `stills/before-b/firm*.webp` and `agent*.webp`.

Set beside the before stills, the two pages leave the detail sheet whole. Before, the firm page was Newsreader and IBM Plex: an italic serif motto, a serif balance of 529.88 standing alone, three engraved gauges, a serif-ruled reputation chart with a long caption, people as silhouette glyphs with a persona line each, and section heads in italic serif. Set beside Firms (`stage4/stills/task-9`) and School's pages (`task-8/school-graduate.webp`), they are now the same screen. The trail, an `h1`, the readouts on one line, the section heads (a name, a count, a rule, Why), the rows (a designator in corner ticks, a meta line, a display headline, mono readouts) and the lock all match. What is the pages' own is the signature: Firms' balance rangefinder run the panel's width at the head, the bench line and zero named, the balance at its right in the list's column of figures. The firm page reads as the row of the list it was opened from, made large. Its sentences (its founding, what it opened with, the per-agent trim, how the score is made) wait behind Standing's Why and stand on the title's hover. The agent page carries its firm's instrument under "Quickset holds", so an agent's page says at once which firm's money its bids spend.

### Round 1

- **The keys stood on a line of their own.** Fly there, and on the agent page Follow, Ride up and Read its persona, took a 50 px row under the instrument, so the head ran to a third of the window. Fix: the readouts and the keys share one line, the keys at its right, as a Firms row carries Fly there at its right.
- **The instrument's mark names floated.** "bench" and "0" stood 20 px over the scale, closer to the agent page's "Quickset holds" line than to their own marks. Fix: the rangefinder sits 4 px higher under its names, and the names sit 2 px lower.
- **The calibration row's headline said the name twice:** "Dagny reckoned by Dagny's own bids". Fix: "Reckoned by its own bids", or "New to the market" with no record. The full sentence, unchanged in its words since the per-agent calibration (fc6ab07, 0d0f8a1), stands behind Why.
- **The tower's "with Claude" was the inspector's old amber,** set by hex from style.css. Fix: on the page it takes the ice ink, a look, as a model's name does elsewhere.
- Checked and kept: the persona's long read is set in the os mono at 12.5 px over a 74ch measure. It is heavier than the old serif, but only two faces stand on the screens.

### Round 2

- **A deal said what it was twice:** "tower bought" in the meta line and again as a readout after its price. Fix: the price alone is the figure ("28 cr paid"; a sold tower's "its price"). The kind stays in the meta line.
- Checked and kept: a failed run's row is quiet (its headline in the second ink, its designator dim), so the eye runs down the merged ones. The failure is still the meta line's first word.
- Checked and kept: the books are the one place the page keeps a table. It is a ledger of rows (when, what, credits, balance), the day headed in amber, money in on the ok ink and out in the second ink, and a balance below zero in warn. It has no red.

### Round 3 (final)

What works:
- **One firm, one instrument.** The list, the firm's page and the agent's page draw the same rangefinder on the same scale, the best balance of the firms trading. The ui-test holds the three balances equal with charges unsettled.
- **The pins.** The firm page pins each person's tower in the list's order (01 to 04) and its quarter as the page's subject (FM), which is locked while no row is aimed at. Hovering Ola Bergstrom's row runs the leader to his tower. The agent page has one pin, its tower (AG), locked.
- **The reputation plate** is a hairline step line over dotted era rules. Its score and era stand at its right, and each resolved bid is a tick on the base (ok merged, warn failed). It draws only from two resolved bids. Before that, one line says why.
- **Every untrusted string** (a firm's name and motto, an agent's name, persona and model, a job's title) is set as text.

Weaknesses left:
1. The persona in mono is a long, dense read on a long agent file. A second face for prose is not allowed, so this stays.
2. The firm page's head is taller than School's graduate page, because the instrument adds a band. The fold takes it away at the first scroll.
3. A firm with many people standing pins them all over its one quarter, and their tags crowd round the FM pin. Quickset's four fit. If a firm grows past six, the page should pass the shell's `cap`.

## Task 16

Stills: `stills/task-16/`, from `tools/redesign-screens.ts stills job` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are at the top of the folder; rounds 1 and 2 are kept in `round1/` and `round2/`. `round2/job-held.webp`, `job-states.webp` and `job-rounds.webp` are the detail ui-test's own shots (its temp home), converted to WebP: a job held for a nested sandbox, a closed job with a kept-plan re-bid and a half-price advance taken back (and the hostile title), and the scarred job's two rounds. Before: `stills/before-b/job*.webp`.

Set beside the before stills, the page leaves the detail sheet whole. Before, it was Newsreader and IBM Plex: a serif title over a long sentence ("Priya Rao of Quickset is working on it in a sandboxed copy of the repo, started 40 minutes ago. Worth 60 credits, normal tier."), a boxed "Kill the run" and an underlined Withdraw, italic serif section heads, the bids as a six-column table under a three-line glossary, and the award as a serif paragraph in a ruled box. Set beside Jobs (`stage4/stills/task-6/jobs.webp`) and the firm page (`task-15/firm.webp`), it is now the same screen: the trail, an `h1` in the display face, the readouts on one line with the keys at its right, the section heads (a name, a count, a rule, Why), the rows (corner-tick designators, a meta line, a display headline, mono readouts), and Jobs' bid ladder value for value (rank, firm and agent, price, confidence, estimate, EV over a bar, the winner lit in amber). The one difference in head from Jobs: Jobs' head carries six big figures over its pipeline rail; a page carries readouts, as the firm page does, since one job has no counts. What is the page's own is its signature: the job's life as one rail, the Jobs pipeline's notched plates at the scale of one job, posted to done, each stage with the time it was reached, the stage it stands at lit in its ink.

### Round 1

- **The pin over the city was named by the title, truncated:** "RP Berth schedule puts ar...". The subject is the repo's district, and Jobs names a district's pin by the repo with a figure. Fix: the page shell's `setSubject` takes an optional tag (os/page.ts, tested in os-page), and the job page names its pin by the repo with the head's first figure ("harbor-ledger / working").
- **"Working" stood on a line of its own under the rail,** saying again what the head's first readout says. Fix: the line under the rail stands only when the engine's words say more than the first readout ("Checks passed, waiting for a reviewer", "Closed without merging", "Held").
- **The stage it stands at dropped 3 px below the others:** its plate was drawn taller with a negative margin, which pushed its label down. Fix: the plate keeps its height and is lit by a soft drop shadow in its own ink.
- **The hover still was skipped** ("fewer than three rows"): a running job has one run row. Fix: the still hovers a rung of the ladder (`.bid`), which carries the bid's plan on hover.
- Checked and kept: the issue's markdown is in the os mono at 13 px over a 76ch measure. It is a heavier read than the old serif, but only two faces stand on the screens (as Task 15 ruled for the persona).
- Checked and kept: Withdraw and Stop the run are look keys while they only ask; the yes is decide, and Keep it and Let it work are look (Jobs' pattern).

### Round 2

- **A closed job's rail lit stages it never lived.** A job awarded and then closed showed running, inspecting and shipping as lived plates with no times. Fix: a stage passed over on the way here is `skipped` (`lifeRail`, tested), drawn hatched like a stage ahead, and the rail's name for the reader leaves it out.
- **The held note** stands in the head under the rail, the engine's sentence word for word (`NEEDS_UNSANDBOXED`), in the fail ink with a hairline at its left; the first readout reads "held" and the rail stops at inspecting, where it was held. Kept.
- **The kept-plan re-bid** carries a small ice "kept plan" plate after its agent, with the engine's meaning on hover, and the round's figures count it and say "0 cr to bid". The half-price advance and its clawback read on the head as "14.26 cr advance" and "14.26 cr taken back" (warn). Kept.
- Checked and kept: a hostile title shows whole, as text, markup included; a `javascript:` link in the body is not a link.
- Checked and kept: the folded head leaves a band of empty panel when the list is scrolled only a little (`job-hover.webp`). It is the shell's fold, the same on Firms and the firm page; the band fills as the list scrolls on.

### Round 3 (final)

What works:
- **One job, one rail.** Posted, bidding, awarded, running, inspecting, shipping, done: the Jobs pipeline's plates and inks (ice, amber, ok, warn, the second ink), each stage lived with its time, the one it stands at lit and swept while work moves there, the stop in its tone (failed or held in the fail ink, waiting on you in warn). A job put back on the board starts its rail again after posted.
- **The bids read as on the board.** Each round is Jobs' plate: its name and time, who won and its figures at the right, then the ladder with the winner lit. The award in prose, the failed-inspection line and who sat out wait behind Bids' Why, with the market's glossary.
- **The runs are rows** that open the run page: the attempt and model over the agent and firm, then its state ("waiting for a reviewer" in warn while a change is parked), its credits, tool calls and files, a flaky test as "flaky" with the engine's "flaky: passed on a second run: ..." under it, and its inspection and pull request.
- **The pins.** With no floor, the repo's district is pinned and locked while no row is aimed at (RP, named by the repo). Once the job has a floor that stands, the floor is the subject, carried by its row in The floor; each floor it laid that stands is pinned. The pointer leaving the list lets a hovered floor go (the ui-test holds it).
- **The contract.** The five writes deep-equal `job-page-act-calls.json`; the keys stand at Task 14's weights (Tier and Repost spend, with Repost's sum the job's worth; Withdraw's yes, Save and Stop the run's yes decide).

Weaknesses left:
1. The `flakyTests` field the note reads lands with main's inspection work (4863b3c and after), not yet on this branch: the page reads it when present, and else the engine's "(flaky: passed on a second run)" in the check's detail. It is tested in the words test only; no ui-test plants a flaky inspection.
2. "Awaiting a reviewer" is tested in the words test, not planted in the ui-test, which would mean planting a run.
3. The issue's long markdown in the mono is dense; see Round 1.
4. The head is taller than the firm page's when the title runs to three lines; the fold takes it away at the first scroll.

## Task 17

Stills: `stills/task-17/`, from `tools/redesign-screens.ts stills repo` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are at the top of the folder; rounds 1 and 2 are kept in `round1/` and `round2/`. The extras: `repo-tower-hover` (the pointer on the tower's newest floor), `repo-push-on` (Push mode on, planted through the scratch engine and set back), `repo-protected` (main found protected two days ago, planted in the scratch home and cleared after) and `repo-halted` (three strikes, halted, then resumed). Before: `stills/before-b/repo*.webp`. Beside: the Repos screen (`stage4/stills/task-8/repos.webp`) and the firm and job pages (`task-15/`, `task-16/`).

Set beside the before stills, the page leaves the detail sheet whole. Before, it was Newsreader and IBM Plex: a serif title, the description as a sentence under it, italic serif section heads ("The market here", "Checks"), each switch a long sentence ("Its tower has stood in the city since 2 November 2026, 115 floors high. Off takes the district down; nothing changes on GitHub.") beside a bronze slide, and the commands as bare hairline fields. Set beside Repos and the firm and job pages, it is now the same screen: the trail, an `h1` in the display face, Repos' own figures for the row (floors, audited, market) with Open on GitHub at the right, the section heads (a name, a count, a rule, Why), the rows (designators, a meta line, a display headline, mono readouts), and the switches as Repos' aligned column: the word, what it does in a few words, and the switch, every switch on one vertical line with the column's rule at its left. What is the page's own is its signature: the district's tower run down the page's left edge, a tick a floor, ground floor at the foot, the 92 founding floors faint and the market's 23 in their state's ink at the top, each naming itself on hover.

### Round 0 (the ui-test's own shots, before the stills)

- **The label's field stood in the name's column**, 112 px wide, so "palimpsest" was cut to "palimpses". Fix: the word Label stands in the name column as a real `<label>`, and its field (180 px) and its three tiers share the line in the middle column.
- **The tower's ticks ran together into one bar.** Fix: a 2 px gap and a fainter founding floor, so it reads as storeys.
- **The subject's pin read "RP harbor-ledger / 115"**, the floors without their word. Fix: the pin's figure is Repos' own pin figure (`repoPinFigure`, "115 floors", "halted").
- **A refused Push mode stayed on** after the engine's 409: the switch was set before the request settled, and nothing drew it again after. Fix: each switch's busy callback draws the page once it settles, as Repos does (the ui-test holds it: the reason under the switch, the switch off, nothing stored).

### Round 1

- **The slim bar dropped the readouts' keys** ("115 audited 29h market on"). Fix: each figure with its key ("115 floors   audited 29h   market on").
- **A tick's name on hover gave no place in the tower.** Fix: the tip leads with the floor's number from the ground, in amber, then its title, both as text.
- Checked and kept: the pins. The district is pinned and locked while no row is aimed at (RP, "harbor-ledger / 115 floors"); the six newest earned floors are rows pinned on their floors (01 to 06); hovering a floor row draws its leader to the floor and lets go when the pointer leaves the list. The shell caps the pins at 12.
- Checked and kept: Push mode off is the grant's switch at rest, not red; on, it alone is red on the page (the ui-test scans every element). The autonomy block's "Let the city do this on its own here" is red at rest, by Task 11's ruling (the grant action), and stays.
- Checked and kept: halted, the head reads "halted" first in the fail ink, the three strikes fill in the fail ink, Resume is a spend key at the row's end, and the pin's figure reads "halted".

### Round 2

- **The tower's name on hover was cut at 46 characters** ("115 Tide tables cache misses on every requ..."). Fix: the tip runs to 72 characters, clipped with an ellipsis past that, still on one line.
- **Push mode said "needs a test and a build command" on a repo that has both.** Fix: what it needs is said only while it lacks it (with the few words under the switch and the engine's sentence as its description); with both, the line says what it does: "merges to main after inspection".
- Checked and kept: the protected main (`repo-protected`). Under Push mode, in a warn rule at its left: "main is protected, so push mode opens a PR and merges it. Found 29 November 2026; push mode tries a direct push again from 6 December 2026." GitHub's own words stand on its hover. The head reads "main protected" in warn. Nothing else moves.
- Checked and kept: Push mode on (`repo-push-on`): the switch alone in red, its word "on", the head's "push on", the section's count "market on, push on".

### Round 3 (final)

What works:
- **The district reads as its tower.** Down the page's left edge, its 115 floors run as ticks from the ground. The 92 founding floors are faint and the 23 the firms built are lit in their state's ink at the top. The pointer on a tick names it ("115 Tide tables cache misses on every request after midnight, built for its job, lit"). The pin over the city stands on the same tower (RP, "harbor-ledger / 115 floors"), with its six newest earned floors pinned 01 to 06.
- **Its switches are Repos' column.** In the city, Market and Push mode, each a word, a few words of what it does and a switch on one vertical line. In the city and Market decide. Push mode is the grant, red only while on (`repo-push-on`); held off, it says what it lacks under the switch and the engine's sentence as its description. The engine's 409 stands under it in place.
- **This week's repo state, in the engine's words:**
  - a protected main, with when it was found and the seven-day recheck (`repo-protected`);
  - the six checks with install, test and build marked as push mode's, and the cap sized from the baseline ("cap 2.5 times its baseline", its sentence and push mode's recheck behind Why);
  - halted and strikes (`repo-halted`);
  - the audits, with Audit the README as a spend key.
- **The contract.** The district's writes deep-equal `district-act-calls.json`: market 18/18, audit 6/6, autonomy 4/4. The fixture was not re-recorded.

Weaknesses left:
1. The audit block and the autonomy block are still drawn by their own modules (audit.ts, autonomy.ts) in the old ledger's layout, with only their faces moved to the screens' two through `--serif`, `--sans` and `--mono`. The audit page is not rebuilt yet, and they share it.
2. The per-check cap is one figure for all six checks, not a minute count on each, since the engine keeps baseline durations off the API (ruling).
3. The tower's ticks are not keys. A floor is reached by keyboard through the Floors earned rows, which carry the links and the pins.
4. The page is long. The switches, the standing and the checks fill the first screen, and the audit, jobs, floors, autonomy, arenas and network follow below.

## Task 18

Stills: `stills/task-18/`, from `tools/redesign-screens.ts stills run` and `stills inspection` on the redesign harness (port 4789, a scratch home), under the GPU lock. The finals are at the top of the folder; rounds 1 and 2 are kept in `round1/` and `round2/`. The extras: `run-terminal` (Read the log: the transcript in the terminal over the held city), `run-change` (the scarred job's failed run, its change a row a file), `run-file` (one file read in the terminal), `inspection-terminal` (the tests' log) and `inspection-shots` (a route's before and after). The detail ui-test's own shots (its temp home) were round 0, converted to WebP as `round1/uitest-*.webp`, and show this week's states planted there: `run-parked` (a change waiting for a reviewer), `run-states` (a held job's run: the engine's nested-sandbox note, a check out of its 23 minute cap, flaky tests named, main moved), `inspection-states` (the capped check, the flaky tests, a Claude review that may merge by itself). Before: `stills/before-b/run*.webp` and `inspection*.webp`. Beside: the job page (`task-16/`).

Set beside the before stills, both pages leave the detail sheet whole. Before, the run page was Newsreader and IBM Plex: a serif title over a sentence ("Priya Rao of Quickset, on claude:haiku. It started 40 minutes ago."), a boxed Kill, a five-step underline for the stages, six big figures in ruled cells, and the transcript as a tall bordered pane in the page under an italic serif "Transcript". The inspection was a serif title with a hatched mark, a five-column ruled table of checks with Log folds opening logs inline, and the reviewer's concerns in a large serif list. Now each is the page shell, as the job page is: the trail, an `h1` in the display face, the readouts on one line with the keys at its right, and the sections (a name, a count, a rule, Why). What is theirs is how they read: the long reading opens in terminal mode, over the city, which holds still behind it.

### Round 0 (the ui-test's own shots)

- **The page showed through the terminal.** The terminal's ground is 0.94 opaque, and the run page's display title stood behind it as a ghost ("arrivals after" over the log's first lines). Fix: while the terminal is open, the page it was opened from falls back to 0.22 with the city (opacity, eased in, at once under reduced motion), and comes back at once on close.
- **The rows were five lines tall.** A check, a file and a route each stacked the status, the headline, the figures, the first line and the key. Fix: a file and a route are one line (the headline, the figures, Read or See the shots at the right); a check is the name and its status word on the first line with its time and tests at the right, then what it found, its notes and Read the log.
- **A file row repeated its folder** as a meta line over the path. Fix: the path is the headline; a meta line only for a moved file ("moved from ...").
- Checked and kept: the hostile line (`<img onerror>`, a right-to-left mark, a home path, a token, ANSI) reaches the terminal as cleaned, redacted text; no image, no colour codes.

### Round 1

- **The reviewer's readout said "not on record reviewer".** Fix: its key is "its model" ("claude:sonnet its model", "not on record its model"), beside "may merge by itself" (ok) or "opens a PR" (warn), and the engine's sentence under them.
- **The inspection's cost read "5.1 credits".** Fix: the credits are written as everywhere else ("5.10").
- **A check's Read the log floated mid-row,** after its first line's 40ch. Fix: it stands at the row's right edge, under the time.
- Checked and kept: the stage rail is the job page's life rail at the scale of one run (preparing to shipping), each stage with the time it was reached from the run's own `run.stage` rows, the stage it stands at lit and swept while work moves, a stop in its tone (failed at inspecting in the fail ink, a parked change in warn).
- Checked and kept: the city holds still behind the terminal (the ui-test reads its frame count, 999 then 999), and the subject pin stands over it: RP harbor-ledger for the running job, JB harbor-ledger on the scarred job's floor.

### Round 2

- **The log's tail on the page dropped the word of a refusal**: "fonts.googleapis.com:443" with no "Network refused". Fix: the tail line says it as the terminal does ("Refused ...", "Network refused ..."), in warn.
- Checked and kept: at 1280 by 800 the inspection's head and its first six checks stand on the first screen; the reviewer is one scroll down.
- Checked and kept: reduced motion shows the page whole at once; the terminal's title is set whole, with no type-in.

### Round 3 (final)

What works:
- **One shell, read in terminal mode.** Both pages are the job page's shell, value for value. Read the log, a file's Read, a check's Read the log and a route's See the shots each open the terminal: amber mono on the near-black ground, the city blurred, dimmed and held still behind it with the page fallen back, Escape or Close handing focus to the key that opened it.
- **The log is live in the terminal.** New lines append in place while it is open, the pane follows the tail, Hold keeps it still and counts what waits below, a tool call folds with its result, and refusals and the network's decisions stand on ruled lines with why.
- **The change splits by file.** A row a file with its lines added and removed, and Read opens that one file in the terminal; a 20,000 line file still draws in blocks there, and find in the page still reaches an emptied block.
- **This week's engine states, in the engine's words:**
  - a change waiting for a reviewer: "waiting for a reviewer" (warn) on the head and its pin, the rail at inspecting, and "Checks passed, waiting for a reviewer since 15:51: ..." with the day it waits at most (`run-parked`);
  - a check out of its baseline-sized cap: "The build check ran out of its 23 minute limit", with "out of time" on its row (`inspection-states`);
  - flaky tests: "flaky: passed on a second run: berth sorts by local day", from `check.flakyTests`;
  - the nested sandbox: a held job's note, `NEEDS_UNSANDBOXED` word for word, on both pages, and the check's own "could not run tests that start their own sandbox-exec" line;
  - the reviewer's model, and "a Claude review can merge a change by itself" or the engine's "only a Claude review can merge a change by itself, so this change goes up as a PR and waits for you";
  - shipping: the run's `run.note` rows word for word (the PR merged by the city in ok, "main moved since the checks ran, so the change waits for you" in warn).
- **The contract.** Stop the run is a look in the head that asks first, its yes decide, never inside the terminal; the run page's write deep-equals `run-act-calls.json` (1 against 1) and the inspection sends nothing.

Weaknesses left:
1. The parked, held and capped states are planted in the ui-test's own home, not in the redesign harness, so the stills of them are the ui-test's shots, not the 2x stills.
2. The terminal is 880 px wide at most, so a route's two shots stand at about 500 px each; each is a link to the full image.
3. The empty designator column (a dash on a row with no pin) is the shell's, as on the firm and job pages.

## Task 19

Stills: `stills/task-19/`, from a one-off script on the redesign harness (port 4789, a scratch home), under the GPU lock: the city closed over the screens framing and over the overview, the harbor tower's inspector (top, scrolled, and at 1280 by 800), and the harbor audit's page (top, middle, end, and at 1280 by 800). `before/` is HEAD 9c39287; `round1/` is the repoint alone; `round2/` is the final. The script also read each element's computed face and the app's font list, and every element that overflows its box.

What changed: `--serif`, `--sans` and `--mono` in style.css now point at `--os-display`, `--os-mono` and `--os-mono`, as the job and repo pages already did on their own sheets. So everything not rebuilt (the inspector, the audit page, the ride's caption, the city's notices) takes the screens' two faces. The window's own body face and the loading veil ("Pouring concrete") left IBM Plex and Newsreader too. The city keeps its lettering: the canvas signs name their faces literally in `app/src/city/*.ts`, and the name plates now name `--city-serif` and `--city-sans` (Newsreader and IBM Plex Sans), so the repoint cannot reach them. The four old `@font-face` rules stay because the city letters in all four: Newsreader on the exchange, quarters, transit signs and facades, IBM Plex Sans on the river and facades and the plates' second line, IBM Plex Mono on the transit signs, and Newsreader's italic on a disabled plate. That italic is now loaded only when a disabled plate draws (the font list reads it "unloaded" over the sample city, where before the veil and the inspector's era names loaded it).

### Round 1 (the repoint alone)

- **The display face was thin.** Big Shoulders at the serif's 400 read as a weak hairline condensed face: the audit's claims and lead, the inspector's name. Fix: the display uses on these two surfaces take the shell's weights: 600 for names and heads (the inspector's name, its eras, the sheet title, the past audits' head, a proposal's label and its tier figures), 500 for running lines (the audit lead, a claim, an unfound note, the ride's claim), each a size or two up, since the condensed face sets narrower than the serif at the same size.
- **Leaned type.** Neither screen face has an italic, so every `font-style: italic` the old rules ask for (the inspector's eras, "Proposed", an unfound note) was a browser oblique of a condensed grotesque. Fix: `font-synthesis-style: none` on the root, so they stand upright, as the shell's own heads do. Newsreader's italic is a real face, so a disabled plate still slants.
- **The inspector's rows were cramped in mono.** At 13.5 px Azeret Mono, a floor's title cut at about 20 characters ("Tide tables cache misse..."). Fix: a floor's title is the row's headline in the display face at 17 px, 500, as a shell row is a headline plus figures; it now carries about 30 characters ("Tide tables cache misses on every re..."). The ref, the date and the meta line stay in mono.

### Round 2 (final)

What works:
- **The city is untouched by eye.** `city-closed` and `city-overview` against `before/`: every plate is the same Newsreader name over the same IBM Plex Sans line, at the same place. The computed faces say so too.
- **The inspector reads as the shell.** The repo's name is a display head, the eras ("Built in the market", "Brick era") are upright display section names with their floor counts in mono, and each floor is a display headline over mono figures. The hairlines, the bronze rules and the inks have not moved.
- **The audit page reads.** The title, the lead and each claim are display; the evidence, the file refs and the engine's sentences are mono. Nothing overflows the sheet (the script's overflow list for `.sheet.auditpage` is empty at 1600 and 1280).
- **Contrast.** No ink changed. The faintest ink on either surface is `--ink-3` (#847e74): 4.89:1 on the inspector's paper and 4.62:1 on the sheet's ground. `--ink-2` is 8.75:1 or better. Letter spacing is at most 0.02em.

Weaknesses left:
1. **Mono is wide for prose.** The audit's sentences ("dayOf() slices the ISO string, ...") and the inspector's market key wrap to more lines than in IBM Plex Sans, because `--sans` is Azeret Mono, as the rebuilt pages ruled. F18 offered a readable body face for prose; there is none among the two screen faces, so it is accepted: the lines stay readable at their size, and the audit page's rebuild is where its prose gets its measure.
2. **The inspector's meta line still clips a firm name** ("Priya Rao, Qui... with Claude Dec 1, 2026"): the mono date and "with Claude" take the room. It clipped before too ("Hal Meridian, Meridian Wor..."), just later. The full name is on the row's hover and the agent's page.
3. The inspector's floor rows report a scrollWidth of 371 in a 343 box at every round, before included: it is the row's hover and selection ground (`.insp-floor::after`, inset 28 px past each side to reach the panel's edges), not text, and nothing shows past the panel.
4. The inspector and the audit page are still the old layouts in the new faces, not rebuilt; that is the plan's scope for this task.

## Task 20: the perf gate for Part B

Verdict: **pass, provisional.** With the page open, every detail page is within 10% of main at both tiers. The worst is +2.1%, the district page on medium. The run page with its log open in the terminal is 98% faster, because the city holds still behind the terminal. City alone is within 3% on every counted pair, which is what counting means here (see below). The home guard holds. No hidden page keeps an animation. The six Part A screens, re-measured because the font repoint touches them, are also within thresholds, though on one or two pairs each. They are provisional for two reasons. Spotlight (`mds_stores` at a flat ~100% of one core) was let through from the start, as Task 12 ruled. And the machine was rarely quiet. The city's agent runs (`npm test` under `runs/*/repo`), `llama-server`, Safari's WebKit, `corespotlightd` and `mediaanalysisd` came and went inside runs. From 01:40 to 12:30 on Dec 2 no run could start. An orphaned `node --test test/count.test.js`, a school-arena grading test leaked from a city run, spun at 100% for 11 hours. The coordinator killed it (PIDs 42745/42767), and the gate's rules then held unchanged.

Method: `REDESIGN_UNCAPPED=1 tools/redesign-screens.ts frames <page>`. BASE was a detached worktree of 200fdc6, this branch's merge base with main. Main has since taken the city locomotion, the Institute rename and more, and the coordinator ruled to keep BASE at the merge base so the city did not move under the comparison. NEW was this branch at b03ad82, plus this task's harness change. The runs went BASE then NEW per pair, on port 4789 with a scratch `REDESIGN_HOME`, under the GPU lock on both files, and both trees were built first. Main's pages are the old ones, so BASE ran this branch's harness with the old pages' selectors from a747a42 (`.run-log`, `.trail-row`, `.books-row`, `.check-row`). On BASE, `run` measures the old run page, whose log is inline. `run` on NEW is the page with its log open in the terminal (the harness's frames now opens it, `openRunTerminal`). `run page` is the same page with the terminal shut, on both trees. Each run is 3 × 5 s per mode per tier. A cell is the median over the counted pairs of each run's median frame time in ms (BASE / NEW).

Counting: city alone is the same per-frame code on both trees. The only city change is a `drawnFrames++` counter. So a pair whose city alone moved more than 3% on a tier measured the machine, not the branch, and is set aside on that tier. The gate checks quiet only before a run, and load that arrived mid-run (agent test runs, `llama-server`) shows here. The tier's counted pairs are in brackets.

| page | high city | high open | medium city | medium open |
|---|---|---|---|---|
| Job [3,4 / 1,3] | 9.10 / 9.00, -1.1% | 8.30 / 8.00, -3.6% | 4.75 / 4.70, -1.1% | 4.70 / 4.65, -1.1% |
| Firm [1,2,3 / 1,3] | 8.70 / 8.60, -1.1% | 7.80 / 7.80, 0.0% | 4.90 / 4.80, -2.0% | 4.50 / 4.45, -1.1% |
| Agent [3,5 / 2,3,4,5] | 9.45 / 9.45, 0.0% | 8.35 / 8.25, -1.2% | 4.80 / 4.80, 0.0% | 4.65 / 4.70, +1.1% |
| Repo (district) [4,5 / 1,4,5] | 9.40 / 9.40, 0.0% | 8.25 / 8.35, +1.2% | 4.80 / 4.80, 0.0% | 4.70 / 4.80, +2.1% |
| Run, terminal open [1,3 / 1,2,3] | 8.60 / 8.55, -0.6% | 7.80 / 0.10, -98.7% | 4.90 / 4.90, 0.0% | 4.60 / 0.10, -97.8% |
| Run page, terminal shut [3,4,5 / 4,5] | 9.40 / 9.40, 0.0% | 8.30 / 8.40, +1.2% | 4.80 / 4.80, 0.0% | 4.60 / 4.65, +1.1% |
| Inspection [1,2,3,4 / 1,4] | 8.75 / 8.75, 0.0% | 8.00 / 7.90, -1.3% | 4.75 / 4.75, 0.0% | 4.65 / 4.55, -2.2% |
| Jobs (re-measure) [2 / 2] | 8.60 / 8.60, 0.0% | 7.80 / 7.80, 0.0% | 4.80 / 4.80, 0.0% | 4.60 / 4.60, 0.0% |
| Repos (re-measure) [2 / 1,2] | 9.40 / 9.50, +1.1% | 8.20 / 8.40, +2.4% | 4.80 / 4.85, +1.0% | 4.65 / 4.70, +1.1% |
| Firms (re-measure) [1 / 1] | 9.50 / 9.50, 0.0% | 8.30 / 8.30, 0.0% | 4.80 / 4.70, -2.1% | 4.70 / 4.70, 0.0% |
| School (re-measure) [1 / 1] | 9.50 / 9.50, 0.0% | 8.30 / 8.30, 0.0% | 4.80 / 4.80, 0.0% | 4.60 / 4.60, 0.0% |
| Treasury (re-measure) [1 / 1] | 9.40 / 9.40, 0.0% | 8.30 / 8.60, +3.6% | 4.80 / 4.80, 0.0% | 4.70 / 4.70, 0.0% |
| Settings (re-measure) [1 / 1] | 9.00 / 9.00, 0.0% | 7.90 / 8.00, +1.3% | 4.70 / 4.70, 0.0% | 4.40 / 4.70, +6.8% |

Every pair, NEW against BASE, as city alone and open on high, then city alone and open on medium:

- Job: 1 (-21.4, -3.7, -2.1, 0.0), 2 (+23.2, -4.7, -9.1, +4.8), 3 (-1.1, -8.3, 0.0, -2.1), 4 (-1.1, +1.2, +38.3, +35.4). 4's medium had `llama-server` at 107% on NEW.
- Firm: 1 (-1.1, 0.0, -2.0, -2.3), 2 (-1.9, -3.1, -14.8, +11.5), 3 (0.0, 0.0, -2.0, 0.0), 4 (-8.5, -1.2, +4.2, 0.0).
- Agent: 1 (-3.4, -7.1, +6.7, -10.9), 2 (+10.5, +7.3, -1.8, -5.1), 3 (+1.1, 0.0, +2.1, 0.0), 4 (+6.1, +3.6, 0.0, 0.0), 5 (-1.0, -2.4, -2.1, +4.4).
- Repo: 1 (+15.1, +5.1, 0.0, +4.7), 2 (+41.9, +81.0, +44.7, +48.9), 3 (-4.0, -11.5, -4.9, -4.6), 4 (+1.1, +2.5, -2.1, +2.1), 5 (-1.0, 0.0, 0.0, 0.0). 2's NEW run had five agent-run `node` processes and `fsck_hfs` from its first second, so the city alone moved as much as the page.
- Run, terminal open: 1 (0.0, -98.7, -2.0, -97.8), 2 (+11.0, -98.8, +1.8, -96.4), 3 (-1.2, -98.7, +2.1, -97.8).
- Run page, terminal shut: 3 (+1.0, +2.4, +22.9, +28.3), 4 (0.0, +1.2, 0.0, +2.2), 5 (0.0, -1.2, 0.0, 0.0).
- Inspection: 1 (0.0, -2.4, 0.0, -4.3), 2 (0.0, 0.0, -5.7, 0.0), 3 (-1.2, +1.3, +4.2, +4.3), 4 (0.0, 0.0, 0.0, 0.0).
- Jobs: 1 (-11.3, -12.4, -16.1, -16.4), 2 (0.0, 0.0, 0.0, 0.0). Repos: 1 (+23.5, +10.1, +2.1, 0.0), 2 (+1.1, +2.4, 0.0, +2.2). Firms 1 (0.0, 0.0, -2.1, 0.0). School 1 (0.0, 0.0, 0.0, 0.0). Treasury 1 (0.0, +3.6, 0.0, 0.0). Settings 1 (0.0, +1.3, 0.0, +6.8).

No set-aside pair reads the other way. Where the city alone moved by more than 3%, the page moved with it, and in no pair did the page alone get worse while the city held. The frame log reads to 0.1 ms, so one step is about 1.1% on high and 2.1% on medium.

Load-independent checks:

- With each page hidden (back to the city), `document.getAnimations()` holds 0 for the page's sheet and 0 for the whole document, on job, firm, agent, repo, run (terminal open, then closed by Escape) and inspection. Open, the job page runs 3 (`os-fall`, `jp-life-flow`, `os-lock-close-a`), the district 7 (with `os-breathe`, `os-turn`), the run page with its terminal 3, and the rest 2.
- `PERF_TIERS=high,medium npm run perf` (PERF_PORT=4789) exits 0 and holds the home guard. High home draws 630 calls and 8.78M triangles, and medium home 514 calls and 5.45M, both with the shadow map redrawn (under 850 and 12M). Every named view holds 59.9 fps on both tiers. Live home holds 60 fps, with 0 frames over 20.8 ms in 10 s.
- **The terminal stops the city's cost.** With the run's log open, frames take 0.1 ms on both tiers (over 100,000 frames in 15 s, uncapped), because terminal mode holds the city still (`city.hold`, Task 12 of Part A). Reading a run is now the cheapest thing on the screens.

Still owed: the six Part A screens have one counted pair each (Jobs and Repos two on some tiers), and every page here was measured with Spotlight let through. All of them, two pairs each, under the strict gate, the first time the machine is truly quiet.
