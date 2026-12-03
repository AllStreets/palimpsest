# Connor's requests, Dec 2 evening: breakdown and owners

## A. Repo filter chips (Jobs, and anywhere else with a repo filter)
**Problem:** with 16 repos the "Show jobs on" chips wrap into a ragged second row.
**Wanted:** a tidy single-row strip that scrolls sideways, like the Treasury day strip, with the selected one in view, or another compact form that scales to 30 repos.

## B. Title plates on the main pages
**Problem:** the large title card (Jobs, Repos, Firms, Brief, Treasury, IMJ, Settings) sits offset to the left, with a back frame poking out.
**Wanted:** flat on top and symmetrical, spanning the sheet.
**Keep:** the hover movement and the collapse on scroll.

## C. Remove the "back screen"
**Problem:** a decorative back panel or frame sits behind every page: a left rail with ruler ticks and vertical text, and an offset frame.
**Wanted:** removed on all pages, so the sheet stands alone over the city.

## D. Old-UI pages to the new UI
- **Done today:** the detail pages (job, firm, agent, repo, run and inspection) were merged Dec 2.
- **Still old:** the audit page and the inspector panel. Migrate them.

## E. Dismiss is slow and counts lag
**Problem:** dismissing a job in the Brief or on Jobs takes a long time or never registers. The "Waiting on you" count shows 3 when it should be 2.
**Wanted:** an instant optimistic update, the engine confirming fast, and counts that match.

## F. Where the Claude Sonnet agents run (answered in chat)
They are Claude Code CLI sessions run by the engine under Connor's own subscription login, the same plan as his terminal. Not API tokens.

## G. Breed local agents from open-weight bases
- Not cloud models, and not off-the-shelf local models used as they are.
- Download open-weight base models locally, then keep retraining them on our nets' data, the city's jobs and his repos (LoRA and later full fine-tunes), with breeding (crossing adapters or merging, selection by sealed races) to create new agents over generations.
- Build on what exists: the Institute's LoRA and graduates, Beagle voyages and genomes, arenas.

## H. Firms created organically
New firms form from within the economy: for example, a graduate lineage with a strong record and capital spins off its own firm, or founding rules respond to unmet demand. Bankruptcy stays final.

## I. A better economy
Better pricing, and cost estimated before the bid rather than after:
- a trained cost appraiser;
- tier values from observed costs and value;
- prices that converge.

## How it's being handled
- A + B + C: one UI agent, since they touch the same CSS and shell.
- D: after A to C merge, to avoid conflicts.
- E: one engine and app agent.
- G + H + I: one architect writes a design spec first; it is built in stages after review.
- Everything already running carries on: the damage audit, the graduate work format, and tonight's training.
