# Stage 4: the rulings made on Connor's behalf

Collected from the SDD ledger at merge (3616b55, 2026-12-01). Each says what it costs if wrong.

- Ruling: CSS removal is by selector after a grep shows no other user, never by the plan's line numbers (they are pre-T6 hints). Why: T6 shifts market.css. Cost: none.
- Ruling: Firms' "Fly there" look key is allowed. It reuses the existing quarter flight that the firm page already has, so it adds no capability. Why: a pinned firm with no way to go there reads unfinished. Cost if wrong: one key removed.
- Ruling: the palette uses createPins directly with quiet:false, plus a way to make a screen's pins step back (OsPins.hide/show from the screen that owns them, via a small module-level "suspend" in pins.ts). Why: the palette is not a sheet. Cost: one small API.
- Ruling: scroll re-capping belongs to the shell, not each screen. Task 6 (Jobs, the first user) adds an opt-in `cap?: number` to ScreenOptions; with it the shell re-runs targetsInView on the list's scroll (rAF-throttled) before setTargets, and Repos and Firms just pass it. Why: one screen's handler copied three times diverges. Cost: a small shell change in T6.
- Ruling: a busy switch still flips (the implementer's pushback is accepted). Repos marks a switch busy while its latestWins request is out, and Review Focus 3 needs the last flip to win during that time. Blocking flips while busy would drop clicks. Cost if wrong: none, because cursor:progress shows the busy state.
- Ruling, spec over plan: the plan said to record "its existing script", but the spec's "no action changes meaning" binds, so all four go in the fixture. Repost and job Resume are planted in the ui-test's own scratch home (a failed job with 1 attempt left; a halted job on a repo that is not halted), the way ui-test-firms plants a balance, never touching the real data home. Cost: a longer ui-test.
- Ruling: a ready repo with 0 floors keeps a distinct "root only" readout (quiet tone), pinned by a words test, done in Task 8 — why: drops the one cue that a zero is normal — cost if wrong: one readout word.
- Ruling: Task 8 adds one stubbed-409 push refusal check so the engine reason display survives the rebuild — why: rebuild touches that row — cost: a short ui-test step.
- Final review (d1bde8f..39e8b8b): With fixes, 0C/2I/5M. MUST-FIX: I1 bankrupt-row hover label contrast (firms.css:526, 2.94 and 2.58:1); I2 wheel scroll leaves the lock on the row that scrolled away (screen.ts:141-161, reset pointerAt in the list scroll listener; add a ui-test step). Fix wave waits for T11 so two agents do not commit in one worktree. Ruling: other deferred minors CAN-WAIT per final-review.md.
- Task 11: INCONCLUSIVE (68fb586). One clean Jobs pair within limits (high -7.9%, medium +6.7% open; city alone level or faster); later pairs were spoiled by the city's own runs, iCloud, llama-server and test suites. Rail animation stops when hidden (0 animations closed). The home guard holds. Ruling: proceed to merge on the clean pair, the Nov 21 pass of the same shell, and the load-independent checks; re-measure Jobs, Repos and Firms at the first quiet window after merge, and revert or fix if any screen-open median is >10% over main. Why: a quiet Mac needs the city stopped, which breaks the two-week test Connor chose. Cost if wrong: a slower screen ships for a day or two.

## Deferred minors still open

- Task 1: minor (deferred): the "track NN" telemetry counts unframed non-repo targets (carry to Task 2: count placed pins only, if the shell shows it)
- Task 1: minor (deferred): firmFrame has no unit test (exercise it in Task 9's ui-test pins per firm)
- Task 1: minor (deferred): tram LOD luminance ui-test read 2.26% vs 2%. Run once on main before the final gate to prove it is a pre-existing flake.
- Task 1: minor (deferred): pins.ts header comment runs long; placeable() relies on standing for repo targets implicitly
- Task 2: minor (deferred): pointerout calls aim() on every child move (early return); fallback-not-in-targets returns null (document it); a hovered row removed without pointerout leaves hoverId stale; brief-source `city: opts.city` regex is loose; mountScreen has no unit test (covered by ui-test)
- Task 3: minor (deferred): the rapid-toggle real-browser behaviour is checked in Task 8's ui-test; the gallery textarea sits below the fold at 1280
- Task 4: minor (deferred): the tool writes PNG, and WebP is a manual cwebp step (later tasks must convert before committing); the palette frames wait does not prove rows rendered; closeScreen swallows the first failure; [data-job]/[data-firm] are assumed for scroll targets (keep them in the rebuilds)
- Task 5: minor (deferred): the voice test does not cover the WORDS constants; SECTION_TITLES is not cut (already 1 to 3 words)
- Task 5: minor (deferred): the audit Tier pick depends on the seed's line not being low (make it explicit); the planted jobs' cleanup assumes Repost and Resume succeeded; contract selectors .job-dismiss/.job-repost/.job-resume/.prop-tier-choice[data-tier] must survive Task 6 or change deliberately
- Task 6: minor (deferred): wheel-scroll under a still mouse leaves the hover lock on the row that scrolled away (screen.ts pointer guard; Brief too).
- Task 6: minor (deferred): fail-first run on the old screen not demonstrated (GPU lock held).
- Task 6: minor (deferred): jobs-rail-flow infinite animation; confirm in perf gate T11.
- Task 6: minor (deferred): jobs-bidding-live.webp captured mid-fold; re-shoot for T12.
- Task 6: minor (deferred): head ~390/800 px at 1280 before folding; look at in T12 polish.
- Task 7: minor (deferred): fixture names seed-dependent repos; re-record with REPOS_ACT_CALLS=record if the seed moves; recording with one key absent writes it missing.
- Task 7: minor (deferred): holdReposContract reports a missing call only at the end, not at the failing step.
- Task 8: minor (deferred): invisible Disconnect is a tab stop until focus-within lights it; give the key its own :focus-visible rule.
- Task 8: minor (deferred): 409 console-excusal loop copied three times in ui-test.ts; a shared helper would remove the copies.
- Task 8: minor (deferred): pushRefusedByEngine relies on seed data (fails loudly if none qualifies).
- Task 8: minor (deferred): no still shows push grant red on; shoot one in T12 (plant a push-on repo in the capture home).
- Task 9: minor (deferred): balanceModel grows hi past best for one firm; clamp pct to 100 so the column stays shared.
- Task 9: minor (deferred): Fly there invisible tab stop (same as T8 Disconnect); one :focus-visible rule for both.
- Task 9: minor (deferred): bankrupt row dims bench/zero hover labels to maybe < 4.5:1 (literal contrast constraint); measure in final review, fix or exempt.
- Task 9: minor (deferred): story.ts keeps unused benchMark()/firmsFacts(); remove later.
- Task 10: minor (deferred): pins.ts syncs registry has no dispose (one per createPins; no growth today).
- Task 10: minor (deferred): palette.setCity while open skips suspend/show until next open (unreachable today).
- Task 10: minor (deferred): placeCaret fires on scroll/focus/keyup/select too; caret not visible in palette.webp.
- Task 10: minor (deferred): a tower under the palette box locks with brackets partly behind the panel.
