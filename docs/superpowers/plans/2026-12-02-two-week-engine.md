# Engine plan for the rest of the two-week test (Dec 2 to Dec 14)

**Goal.** Make Palimpsest technically as strong as it looks. It should be a society of firms that merges real, kept work on Connor's repos while he is away, with more and more of that work done by models the Institute trains.

**Metric.** `npm run scorecard`: changes merged and kept per week, and credits per merge.

| Week | Merged | Credits per merge |
|---|---|---|
| Nov 16 | 12 | 388 |
| Nov 23 | 0 | n/a |
| Nov 30 (to Dec 2) | 39 | about 30 |

A new figure joins these: the share of merged work done by local models.

## Where it stands (Dec 2)

**Solid:**
- The market clears, through counteroffers and pricing at cost, and a record guard decides who may win.
- A local reviewer's refusal gets a Claude second opinion.
- Budget readings are calibrated, and the caps count the measured rate.
- Inspection runs each repo's own CI test by test, checks the Vercel build, and never merges on red.
- After a merge the deploy is watched, with clawback and repo lessons.
- Leftover processes are reaped, sign-in failures are the engine's fault, restarts drain first, and repairs back up the database.
- Push mode is on for SMADP, ONEXUS-Agents and crucible.

**Weak:**
- One worker, Sabine Okoro (Meridian, Sonnet), wins and merges almost everything.
- No Institute net is trusted yet. Durability beat its baseline (0.33 against 0.62) but needs 30 market training rows.
- Local workers fail real work: Wren 0 of 3, Oskar 1 of 3, Bruno 0 of 5.
- Progress is visible only through the CLI scorecard.

## Steps

### 1. A second and third capable worker (Dec 2 to 4)
- Widen Anselm Rook (Sparrow, Sonnet) to low-tier jobs.
- Give Kiln a Claude hire, so a second firm can compete on every tier.
- Decide whether to revive one bankrupt firm (Quickset or Ashlar & Vane) through a city grant, with a record guard.
- Every change is a tool with a dry run and a database backup.
- **Done when:** each eligible Claude worker wins at least one contested award a day, counted by distinct jobs and leaving out re-awards after the engine's own failures. (Dec 3: met. Once all three could bid on every tier, Sabine won 55% of awards, and Tamsin and Anselm 4 each. Her edge is an earned calibration record, not a rule.)

### 2. Local models doing real work (Dec 4 to 10)
- Grow the LoRA set (20 of 100) from verified merges, now that the market produces them.
- Train an Institute graduate: a fine-tuned local coder on the MLX or Ollama path.
- Give it a sheltered lane: low-tier test-only jobs with a Claude review and no push mode. Its record feeds the guard.
- Get durability and the appraiser nets to trusted. Use the counteroffer awards and the history rows for labels.
- **Done when:** a local graduate merges at least 3 kept changes, and at least one net is trusted on market rows.

### 3. The scorecard in the app (Dec 6 to 9)
- A Treasury or Brief panel showing:
  - merges per week and credits per merge, as a trend;
  - the share of work done by local models;
  - the award rate;
  - the reasons runs fail.
- It reads the same data as `npm run scorecard`, so the numbers match.
- **Status (Dec 3):** done. Treasury shows the two-week test from GET /api/scorecard, the same reader as the CLI (commit 05ce29f).

### 4. The away week (Dec 10 to 14)
- Connor is mostly away, with push mode on the non-deploying repos and a fresh job board stocked by the city.
- Record a short demo of a merge happening with no one at the keyboard: the city, the Brief and the PR.

## Build ahead by day (Dec 5)
- Nights are for what only nights can do: training, sealed races, arena builds and market outcomes.
- Days build the code those nights will need, tested on sample data: Stage 5 breeding (pulled forward from Dec 8 to 10) and Stage 8 pricing and pay as a replay he chooses from (pulled forward from Dec 18 to 21). Stage 7 founding rules follow.
- Anything that changes prices or pay reaches him as a replay comparison first.

## When the test ends (Dec 14): repurpose, never leave stale
- Connor asked (Dec 5) that nothing built for the test sits on screen out of date afterwards.
- Treasury's "The two-week test" panel becomes a standing progress panel (rolling weeks, local share, award rate, failure reasons) under a new title.
- Audit app/src, engine and shared for test-dated words ("two-week", "Dec 14", "away week") and repurpose or remove each: today they are in treasury.ts, treasury-words.ts, treasury.css, api.ts, usage.ts, market/api.ts, scorecard.ts, shared/scorecard.ts and shared/types.ts.

## Rules that hold throughout
- Coranto gets no jobs.
- Opus builds, Sonnet reviews, Fable does final reviews only.
- Push only after a strict full-suite pass (`.superpowers/test-gate.sh`).
- Restart through `tools/restart-engine.sh`, which drains first.
- Back up the database before any repair.
- Phone pings only for his decisions and milestones.
