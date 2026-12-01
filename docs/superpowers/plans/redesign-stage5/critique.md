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
