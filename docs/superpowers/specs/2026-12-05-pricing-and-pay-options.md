# Pricing and pay: the options, replayed since Dec 1

Date: 2026-12-05. Status: Chosen Dec 5: markup covering failures, pay by cause with a cost floor; live from 6eea98a.
Answers Stage 8 of `2026-12-03-breeding-firms-economy.md` (sections 3.4 and 3.5) and your Dec 3 line on how firms are paid.

## Live (Dec 5)

- **When.** The rules hold from the engine's next start. It writes one `economy.rules` row to the ledger, and the Treasury's Pricing and pay section says "Live: Markup covering failures, Cause and floor. Active since Dec 5." Nothing past is paid again: a job awarded before that row is paid and taken back by today's rules.
- **Same functions as the replay.** The live award and the treasury call the replay's own rules in `shared/economy.ts` (`markupRound`, `markupSettle`, `advancePay`, `floorTopUp`, `takeBack`). Tests award real rounds, replay that same ledger, and get the same winners, prices and balances.
- **Prices.** Each bid is priced at its firm's expected cost times one plus its agent's markup, never below 1/p - 1. Each agent's markup starts from its first ask after the switch. The award then runs as before: shading, the counteroffer, the record guard. Each bid keeps what its agent asked.
- **Pay.** A revert you mark `Palimpsest: declined` counts as a decline, like a PR you close: the firm keeps a quarter of the price. An unmarked revert or a failed deploy gives back everything. The replay now reads the revert's kind too.
  - Dec 3's eight reverts were marked declined. Over the real awards to Dec 5 13:47, cause and floor now pays 793 against today's 782. Without the kind it would have paid less than today.
- **The old rules stay selectable.** Settings `economy` takes `award` (`today`, `markup-covered`, `second-price-at-cost`) and `pay` (`today`, `cause-floor`, `scaled-clawback`). A change holds from the engine's next start.

## The short answer

- **Prices: the markup rule, with a floor that covers failures.** It costs the city the same as today's award (751 against 750 credits for work since Dec 1). It halves the spread of low-tier prices (IQR 2.97 against 4.50). No award goes below the firm's expected cost, and none is bad value.
- **Pay: "cause and floor".**
  - Broken work (a revert, a failed deploy) gives back everything it was paid.
  - A PR you close keeps a quarter of its price, since that is often taste, not broken work.
  - A merge never pays less than its run cost.
  - Over the real awards since Dec 1 the city pays 19 credits less. Kiln ends a little higher.
- **Not now: the holdback.** Holding a fifth of the pay for a week leaves Kiln 41 hours below zero instead of 3, against the 72-hour bankruptcy rule.
- **The alternative, if you would rather pay for the healthiest firms:** a second-price award where each firm asks its cost. It costs about 21% more (906 against 750). It keeps Kiln within 8 credits of zero, and prices tell the truth.

What you choose: one award rule and one pay rule (section 6). Look at them in the Treasury under **Pricing and pay**: click any cell of the grid.

## 1. What was replayed

Every award round and every payment from Dec 1 (local midnight) to Dec 5 17:00. That is:

- 339 rounds with bids;
- 126 jobs (one per real award, plus open rounds after a job's last award).

The tool is `tools/replay-economy.ts` (engine/market/economy-replay.ts, shared/economy.ts). It is read-only, run on a `sqlite3 -readonly .backup` copy, and deterministic. Its check: replaying what happened under today's pay lands on every firm's real ledger balance to the cent.

How it treats the past:

- **Each round** is decided again with what the ledger knew before it:
  - the calibration;
  - the record guard;
  - the failure cost;
  - the cost estimator fitted on the runs that had ended.
- **Each job's rounds run up to its real award.** Under a rule, the first round it awards takes the job.
- **When the rule's winner is the agent that really did the work,** its real outcome is kept (shipped, merged, closed, reverted, its real run cost). It is paid at the rule's price under the rule's pay terms.
- **When the winner is someone else,** the work never ran. The firm is charged its expected cost and paid the pass chance times the price, 12 hours after the award. That is the "guess" column. It is 10 to 18 of about 120 awards for the rules that matter, so most of the figures are real outcomes.
- **Everything else stays as it was:** bid fees, review pay, refunds, stipends.

The figures below are in credits.
- *Paid*: what the city paid firms for work.
- *Kept*: the value of merges that held, less what was paid.
- *Rounds awarded*: the share of rounds that ended in an award.
- *Bad value*: an award with expected value at or below zero, or one to a chance more than 0.2 below a rival's within 1.5 EV.

## 2. Award rules (each under today's pay)

| Award rule | Paid | Kept | Rounds awarded | Low IQR (median) | Bad value | Below cost | Guess |
|---|---|---|---|---|---|---|---|
| As it happened | 776 | 1224 | 37% | 5.50 (10.50) | 42 | 22 | 0 |
| Today's award (Dec 3 rules) | 750 | 1338 | 55% | 4.50 (9.00) | 0 | 24 | 10 |
| Second price, prices as asked | 749 | 868 | 28% | 6.05 (10.84) | 0 | 6 | 5 |
| Second price, each firm asking its cost | 906 | 1142 | 59% | 2.23 (10.15) | 0 | 0 | 14 |
| Markup rule | 723 | 1346 | 55% | 3.00 (10.00) | 0 | 0 | 18 |
| Markup covering failures | 751 | 1307 | 55% | 2.97 (10.23) | 0 | 0 | 17 |

What each rule did:

- **Today's award.** The Dec 3 rules fix the bad-value awards (42 to 0) and award half again as many rounds as happened. But prices still spread, and 24 awards are paid below the firm's own expected cost: the firm's own ask, which the award takes.
- **Second price, prices as asked.** It awards only 28% of rounds. With no counteroffer, firms asking what they ask today mostly ask above the reserve. This rule only works if firms change how they ask, which is the next row.
- **Second price, asking cost.**
  - It does what the spec promised: prices tell the truth and their spread falls fastest (Dec 3's low-tier IQR is 1.05, against 7.13 as it happened).
  - The city pays the gap to the runner-up: about 156 credits more than today's award over five days.
  - Firms are healthiest under it: Meridian ends at 391, Kiln never further than 7.37 below zero (7 hours).
  - The firms' asks would in practice be the city's own cost estimate, so the estimator would set pay.
- **Markup rule.**
  - It is the cheapest, and its spread falls.
  - But a markup that falls to zero pays a firm its cost on a merge and nothing on a failure. A 70% agent then loses money on every job.
  - Kiln falls to -35 on Dec 2 (24 hours below zero), and Meridian briefly to -6.
- **Markup covering failures.**
  - It is the same rule, except the markup never falls below 1/p - 1: 0.43 at a 70% chance, the markup at which merges pay for failures.
  - It costs what today's award costs, and keeps the spread low.
  - Kiln still dips on Dec 2. Part of that is the replay's 12-hour wait for the pay of work that never ran, with its costs charged at once. Kiln ends at 10.80, the highest of any rule.

Low-tier IQR by local day, so you can see convergence:

| Award rule | Dec 1 | Dec 2 | Dec 3 |
|---|---|---|---|
| As it happened | 1.75 | 2.88 | 7.13 |
| Today's award | 2.50 | 3.00 | 7.13 |
| Second price, asking cost | 2.06 | 5.30 | 1.05 |
| Markup rule | 2.00 | 4.09 | 2.46 |

No low-tier job was awarded on Dec 4 or 5. Five days is short; the spec's line is the IQR two weeks after the switch against the Dec 2 week.

## 3. How firms are paid (each on the real awards)

Today a merged job pays its price: half when the work ships, half at merge.
- A closed PR gives the advance back, so the firm keeps nothing.
- A revert gives only the advance back, so the firm keeps half.
- A failed deploy gives everything back.

So a merge you reverted pays better than a PR you closed. That is backwards against what each was worth to you.

| Pay rule | Paid | Held back | Meridian | Kiln (lowest; hours below zero) | Sparrow |
|---|---|---|---|---|---|
| Today's pay | 776 | 0 | 261 | 1.15 (-4.53; 3h) | 173 |
| Holdback for a week | 610 | 142 | 134.5 | -1.61 (-5.91; 41h) | 137 |
| Clawback by cause | 728 | 0 | 227 | 1.15 (-4.53; 3h) | 159 |
| Cost floor on merges | 805 | 0 | 289 | 2.75 (-4.53; 3h) | 173 |
| Cause and floor | 757 | 0 | 255 | 2.75 (-4.53; 3h) | 159 |
| Holdback, cause and floor | 615 | 142 | 146 | -0.01 (-5.91; 41h) | 129 |

The firms started Dec 1 at Meridian 99, Kiln 30 and Sparrow 249.

- **Holdback.** A fifth of each price waits until the merge has held 7 days. Nothing merged since Dec 1 has held a week yet, so 142 credits sit held at the end. That is timing, not loss: they are paid as each week passes. But a thin firm feels it at once: Kiln spends 41 hours below zero instead of 3.
- **Clawback by cause.**
  - The 8 reverts since Dec 1 give back everything (Meridian 7, Sparrow 1). The 4 closed PRs keep a quarter of their price.
  - The city pays 48 less.
  - It is the one rule that ties pay to what the work was worth to you.
- **Cost floor.**
  - The city tops a merge up to its run cost when the price was below it. That is 29 credits since Dec 1, nearly all to Meridian, where Sabine's asks were under her real run cost.
  - It stops a merge from costing a firm money. It does not reward failure: a failed or closed run is still unpaid beyond the rules above.
- **Cause and floor.** The two together cost 19 less than today. Reverted work pays nothing back to the firm, merged work never loses it money, and Kiln is no worse off.

## 4. The two pairs worth choosing between

| Pair | Paid | Kept | Low IQR | Meridian end | Kiln end (lowest; hours below zero) | Sparrow end |
|---|---|---|---|---|---|---|
| Today's award, today's pay (live now) | 750 | 1338 | 4.50 | 253 | -9.08 (-16.55; 54h) | 142 |
| Markup covering failures, cause and floor | 728 | 1330 | 2.97 | 248 | 10.80 (-35.01; 23h) | 90 |
| Second price at cost, cause and floor | 862 | 1186 | 2.23 | 362 | 4.82 (-7.37; 7h) | 125 |

- **Kiln under the live rules.** Under the award rules live today, Kiln would have spent 54 of its 72 hours below zero.
- **The markup pair** is cost-neutral, converges and keeps Kiln's time below zero to 23 hours. Margins are thinner: Sparrow ends 51 lower than under today's award, mostly from Anselm's normal-tier wins at 25 to 38 credits that the markup prices near 10.
- **The second-price pair** is the gentlest on the firms and the most honest on prices, at about 110 credits more for the city per five days.

## 5. The cost estimate (changed live, behind the same interface)

**What drove the 13.3 cluster.** On Dec 3 Sabine had one ember low run, the merge after two crashes, at 12.36 credits. The estimator pulled each cell toward its parent with one shared weight (k), chosen by leave-one-out error; that evening it was 0.5. So a cell of one run counted twice its parent. Her next ember low jobs were estimated at 13.3 (mean) and cost 4.1 to 5.1.

**The fix.** Each level (model, model and tier, model and repo, agent and repo) now has its own weight, chosen the same way. The data picks:
- the model level standing on its own (weight 0);
- the deeper cells leaning hard on it (weight 20).

The cluster is now estimated at 7.4. Tested in `test/cost-estimate.test.ts`.

**Error on runs it had not seen**, each run estimated from the runs that ended before it:

| Held out | Runs | Error, log credits | Mean's bias per run | Under the 80% line |
|---|---|---|---|---|
| From Dec 1, before | 107 | 0.415 | +0.22 credits | 79% |
| From Dec 1, after | 107 | 0.387 | +0.00 | 73% |
| From Dec 3 06:00, before | 22 | 0.329 | +0.39 | 86% |
| From Dec 3 06:00, after | 22 | 0.301 | -0.07 | 82% |

- The estimate no longer runs dear.
- Its 80% line is a little tight over the longer window (73% against a 75 to 85% target). It is within the target on the Dec 3 runs.

This is the one live change in this package. It only moves the cost figure the award already reads (shading, the counteroffer, the plan's "about N credits"), and it moves it toward what runs really cost.

## 6. What you choose

1. **An award rule:** today's (no change), the markup covering failures, or the second price at cost.
2. **A pay rule:** today's, cause and floor, or one of the others in the grid.
3. **Pricing hints** (Settings, Analysis, "Pricing hints", off by default). When on:
   - each open job shows its size within its tier (small, medium or large, by its likeliest winner's cost estimate);
   - a job is flagged "unlikely to clear at this value" when value times the best chance is below the 80th-percentile cost plus the chance of a failure times its cost;
   - the Treasury shows the tier proposals.
   They show; they change nothing.

**The tier proposals today,** each the lowest value at which the tier's 80th-percentile run, asked at cost, still clears at your merge rate:

- **Low.** Runs cost 3.6 to 8.4 (median 5.1); 39 of 60 merged; you dismissed 11 of 57. Clears from 18.4, so the lowest default is 20, where it is now.
- **Normal.** Runs cost 3.3 to 8.0 (median 5.2); 43 of 77 merged; you dismissed 13 of 73. Clears from 22.2, so the lowest default is 25, against 60 now.
  - That matches the spec's guess that 60 is generous for what normal work costs.
  - At today's clearing price of 25, though, it clears only from 60.5: the high asks, not the work, need the 60.
  - What a job is worth to you stays yours to set.
- **High.** 2 of 4 merged; no suggestion before 30 merges.

## 7. Caveats

- **Five days, one firm doing most of the work.** Sabine won most rounds. The rules that change the winner rest partly on expected outcomes (the guess column).
- **The markup rule's starting markups** are each agent's first ask in the window over its cost. A different start shifts the first day.
- **Firms answer to the rule they bid under.** The replay re-prices the asks the firms made under today's rules. Under a second-price award they would ask differently; the "asking cost" row is that case.
- **Bankrupt firms** (Ashlar & Vane, Quickset) are left out; their books no longer move.

Run it yourself: `node --no-warnings --import tsx tools/replay-economy.ts <snapshot.db> --firms` (add `--shared-k` for the estimator of before Dec 5, `--json out.json` for every figure).
