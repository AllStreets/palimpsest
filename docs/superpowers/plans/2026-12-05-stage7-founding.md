# Stage 7: firms founded from within, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The treasury's daily tick founds at most one firm a week, by spin-off from a successful school lineage or by charter from unmet demand, with capital that is never new money, and the ledger, replay, Brief and city show it.

**Architecture:** Pure rules (thresholds, names, mottos, capital split, dividends, demand signals, sentences) live in `shared/founding.ts`. `engine/market/founding.ts` reads the database into those rules (`foundingView`) and acts on them (`foundDue`), inside the treasury's atomic write. The treasury gains five money kinds (`invest`, `capital`, `dividend`, `dividend-in`, `levy`) and the venture fund, whose balance is the sum of its rows. A new ledger kind `firm.founded` carries the firm whole (opening balance 0) and, for a spin-off, the moved agent; the capital arrives as `credits.moved`, so replay rebuilds the books exactly.

**Tech Stack:** TypeScript, node:sqlite, node:test, tsx.

**Spec:** `docs/superpowers/specs/2026-12-03-breeding-firms-economy.md`, section 2 and Stage 7.

## Global Constraints

- At most one founding per 7 days; at most 8 active firms.
- Spin-off: school-lineage agent, >= 5 finished market runs on a tier, smoothed pass rate there >= 0.5 (`smoothedPassRate`, (m+1)/(n+2)), no clawback in its last 10 merges, its line holding >= 2 graduated genomes; parent firm >= 250 credits; the new firm holds first refusal on the line's graduates made in the 7 days after founding.
- Charter: over the trailing 7 days, >= 6 jobs of one kind (tier x repo, or tier x `dependency`) ended a round with no award after >= 3 rounds (`job.awarded` `chosen: null`, `noAwardRounds >= 3`), or one agent took > 60% of a tier's awards (at least 5 awards on the tier, so one award is no market). Founder: the best screened, unhired, graduated school genome whose screen covers the kind; never a Claude or API model.
- Capital 150 credits. Spin-off: the fund matches up to 50 (what it holds), the parent invests the rest (100 to 150). Charter: the fund alone, and it waits until it holds 150. The fund is filled only by hire fees, tower sales, commission fees, the levy and dividends on its stakes; it never goes below zero.
- Dividends: 20% of each advance and pay the new firm is paid, to its investors pro rata, until each has 1.5 times its stake back. A bankrupt investor's share is not paid.
- Levy: the mechanism ships with its rate at 0 (off) in `FUND.levy`; turning it on is Connor's call (spec 2.2 "can start at 2%"). When on it never takes a firm's take on a run below that run's cost (his cost floor of Dec 5).
- Names: the founder's surname and a craft word from Plumb, Lintel, Corbel, Truss, Gauge, Trowel, Keystone, Mortar, Fathom, Quoin; first `<Surname> & <Craft>`, then `<Craft> Works`; never a name in use or ever used by a bankrupt firm.
- Root: spin-off inherits its parent's root, a charter takes collegiate.
- Screen text: no em dashes, no "--", no emojis; untrusted text through textContent only. No dated two-week-test UI.
- Never write to the live data home; tests use temp homes; no `claude` CLI.
- Dormancy and dissolution (2.4) are not in this plan; the 8-firm cap and one founding a week hold zombies off until they are built.

## Review Focus

- An agent mid-run or holding an awarded job must not spin off (its run and bids name the old firm): `foundingView` marks it not idle; test `spinoff waits while the agent works`.
- A firm founded after the economy replay's `since` must open at 0, not START_BALANCE: test in `founding.test.ts` `replay and balances open a founded firm at 0`.
- The fund must never pay out more than it holds, including the spin-off match: test `the fund matches only what it holds`.
- A bankrupt firm's name never returns: test `names skip a bankrupt firm's name`.
- On today's data nothing founds: the dry run (`tools/founding.ts`) on a snapshot prints each rule's view.

---

### Task 1: Pure rules (`shared/founding.ts`)

**Files:** Create `shared/founding.ts`; Test `test/founding-rules.test.ts`.

**Interfaces (produces):**
- `FOUNDING` constants: `everyDays 7, maxActive 8, capital 150, spinoff { minRuns 5, minRate 0.5, merges 10, minGraduated 2, parentMin 250, fundMatchMax 50 }, charter { windowDays 7, minJobs 6, minRounds 3, share 0.6, minAwards 5 }, firstRefusalDays 7`; `FUND = { levy: 0, dividendShare 0.2, returnMultiple 1.5 }`; `CRAFT_WORDS`.
- `firmNameFor(surname, taken: Set<string>): string | null`; `surnameOf(name)`.
- `mottoFor(specialty, record?)`.
- `capitalPlan(kind, fund, parentBalance): { from: string; amount: number }[] | null`.
- `dividendSplit(amount, stakes: {investor, stake, returned}[]): {investor, amount}[]`.
- `levyOn(amount, takeSoFar, runCost, share): number`.
- `demandSignals(rounds, awards, now): DemandSignal[]`.
- `foundedSentence(f: FoundedData): string`.

Steps: write tests with the values above (name order, bankrupt skip, capital 150 from fund 50 + parent 100, fund 20 matches 20 and parent 130, charter null under 150, dividend stops at 1.5x, levy capped at cost, signal at 6 jobs not 5, dominance at 61% with 5 awards and not with 4, sentence has no em dash); run, fail; implement; pass; commit.

### Task 2: Money kinds, fund, dividends and levy (`treasury.ts`)

**Files:** Modify `engine/market/treasury.ts`; Test `test/founding.test.ts`.

- `MoneyKind` += `invest` (-1), `capital` (+1), `dividend` (-1), `dividend-in` (+1), `levy` (-1). `transfer()` takes an optional `counterparty` for from/to (`fund`, or a firm id).
- `fundBalance(): number` from credits rows: hire + sale + commission + levy + dividend to `fund`, less capital from `fund`.
- After an `advance` or `pay` transfer: `levy` (when `FUND.levy > 0`), then dividends of a founded firm to its investors (`dividend` on the child, `dividend-in` on a firm investor; to the fund only the child row).
- `openings()` and `replayBalances()` read `firm.founded` like `firm.seeded`.
- Tests: dividends flow and stop at 1.5x; levy off moves nothing; levy on is capped at the run's cost.

### Task 3: Founding (`engine/market/founding.ts`, `firms.ts`, ledger, replay)

**Files:** Create `engine/market/founding.ts`; Modify `engine/market/firms.ts` (`foundFirm`, `moveAgent`), `shared/ledger-kinds.ts` (`firm.founded`), `engine/market/replay.ts`, `engine/market/firm-story.ts`, `engine/market/economy-replay.ts`, `engine/market/treasury.ts` (`dailyTick` calls `foundDue`), `engine/school/roster.ts` (first refusal for a spin-off's line).

- `foundingView(now): FoundingView` with `spinoff: { candidates: SpinoffCandidate[] }`, `charter: { signals, founders }`, `fund`, `lastFoundedAt`, `active`, `due: FoundingPlan | null`, and `lines: string[]` in words.
- `foundDue(now): Firm | null`: one founding inside the treasury's atomic block: `firm.founded { firm, kind, founder, agent?, capital, signals, lineage?, why }`, then the capital transfers; emits `firm.founded`.
- Tests: a spin-off founds with the agent's tower in the new quarter, parent pays, books replay exactly (`verifyReplay` ok); a charter founds from the fund and hires the graduate; nothing founds twice in 7 days; a Claude seed never charters; today's shape (no school agent) founds nothing.

### Task 4: Brief, city and words

**Files:** Modify `engine/brief.ts` (a `note` item per `firm.founded` since the last Brief, text `foundedSentence`), `app/src/api.ts` and `app/src/main.ts` (`firm.founded` in the events, REFRESH_ON, NAMES_ON), `app/src/ui/story.ts`, `app/src/ui/detail.ts` (words for the new kinds and `firm.founded`).

- Test: the Brief carries "founded" with the reason; story words for the new kinds.

### Task 5: Dry run tool and ship

**Files:** Create `tools/founding.ts` (snapshot only, refuses the live database, prints `foundingView` lines). Run on a `sqlite3 -readonly .backup` copy; README test count; full `npm test`; rebase, push.
