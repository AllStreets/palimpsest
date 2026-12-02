# Final review: Stage 5 Part B (Tasks 14 to 20), branch `redesign-stage5b`

Range: `200fdc6..5b71609` (8 commits). Plan: `docs/superpowers/plans/2026-12-01-screens-redesign-stage5.md`, Part B and Global Constraints. Spec: `docs/superpowers/specs/2026-11-20-screens-redesign-design.md`. Ledger: `.superpowers/sdd/2026-12-01-screens-redesign-stage5/progress.md`. Reviewer: Fable, read-only, no subagents.

What I ran here: `npx tsc --noEmit` (clean), and the seven test files this branch adds or changes (`os-page`, `os-fonts`, `os-css`, `run-words`, `district-words`, `jobs-words`, `firms-words`): 118 tests, 118 pass. I did not run the ui-test or any capture; the ledger records the full ui-test at b03ad82 as 1692 ok, 0 FAIL, and the T20 gate on 5b71609.

What I read: the whole of `os/page.ts`, `job.ts`, `firm.ts`, `agent.ts`, `repo.ts`, `run.ts`, `inspection.ts`, `run-words.ts`, `district-words.ts`, the diffs to `jobs-words.ts`, `firms-words.ts`, `os/screen.ts`, `os/terminal.ts`, `main.ts`, `scene.ts`, `pages.ts`, `index.html`, `engine/guild/checks.ts`, `engine/market/ship.ts`, `shared/market-rules.ts`; the five new CSS files by grep for every constrained property and the transition blocks in full; the new tests; the three fixtures; the contract checks in `tools/ui-test-detail.ts`, `ui-test-firms.ts`, `ui-test-screens.ts` (`holdPageContract`); the sample routes in `redesign-screens.ts`; the task reviews for T14 to T18, the T19 and T20 reports, and the T20 critique.

## Strengths

- The page shell is small and honest. `pageTargets` is a pure function (`os/page.ts:56`) that puts the subject after the rows as a target of its own, or lets a row that stands on the subject carry it; the lock rule stays the shell's `pickActive`. It is tested against the shell's own picker (`test/os-page.test.ts`), the trail against a stand-in DOM whose `innerHTML` throws.
- Every page's writes are the same calls to the engine they always were. Per file, the set of `api.*` calls in each rebuilt page equals main's (job, firm, agent, repo, run, inspection: no difference). The three fixtures hold the contract table from Task 14 exactly: job 5 (kill, tier, scope and acceptance, withdraw, repost), run 1, district 18 market, 6 audit, 4 autonomy; `holdPageContract` (`tools/ui-test-screens.ts:181`) compares the made calls to the fixture by `JSON.stringify` and fails on any difference. The firm, agent and inspection pages are held GET-only by request listeners (`ui-test-firms.ts:143`, `ui-test-detail.ts:641`).
- Weights match the table. Withdraw and Stop ask first with a look key, their yes is decide (`job.ts:285-288`, `run.ts:571-579`); Repost spends with the job's value as its sum (`job.ts:294`); the tier radios are spend (`job.ts:273`); Push mode is the one grant switch (`repo.ts:254`); Resume, Audit the README, Accept and Build an arena spend; Stop the run is in the run page's head and never in the terminal.
- Untrusted text never becomes markup. Every title, body, plan, log line, diff line, path, reason, route and name goes through `el(tag, cls, text)` (`textContent`), `cleanText`, `redactLog`/`cleanLog` or the markdown block renderer. The inspection shows an image only when its URL equals the engine's own `api.shotUrl` for that id and route (`inspection.ts:133`). The ui-test keeps the hostile-title and log-redaction checks (`ui-test-detail.ts` lines 259, 571).
- Voice: no em dash, no `--`, no emoji in any string literal of the rebuilt pages or words modules (grep clean; the only hits are the `plain()` regex that strips them). Every words test calls `assertVoice`.
- Motion: every transition in the five new sheets touches only `opacity` and `transform`; the one infinite animation (`jp-life-flow`) runs only on `[data-moving='true']` and is off under reduced motion; T20's load-independent check reads `document.getAnimations()` as 0 with each page hidden. No `backdrop-filter`. Letter spacing peaks at 0.02em; no `text-transform: uppercase`.
- The terminal holds the city still: with the log open, frames cost 0.1 ms on both tiers, and the frame count stands still in the ui-test (`framesDrawn`, one integer increment per drawn frame, the only city change).
- Perf: with the page open, every page is within 10% of main on both tiers (worst +2.1%, the district on medium); city alone within 3% on every counted pair.
- Fonts: `--serif`, `--sans`, `--mono` resolve to the shell faces; `index.html` names neither old face; the `@font-face` rules for Newsreader and Plex stay only for the city's plates and canvas lettering, and `os-fonts.test.ts` checks every loaded family is one the city letters in.
- The shell gained two small, correct rules: `rowOf` skips rows under a hidden ancestor (School's ledger under its pages), and the list's `pointerleave` lets go of the hover so a row redrawn under a still pointer cannot keep the lock.

## Issues

### Critical (must fix)

None.

### Important (should fix)

1. **Escape loses focus when the run page's keys were redrawn while the terminal was open.** `app/src/ui/run.ts:356` (`closeTerm`), with `run.ts:768` (the head keys redraw on `[r.stage, r.outcome, asking, busy, live()]`) and `run.ts:794` (the change rows redraw on `live()`). The terminal returns focus to its opener only `if (back?.isConnected)` (`os/terminal.ts`). On a live run he opens Read the log, reads for a while, and the run ends: `live()` flips, `drawIn` replaces the head keys (and the files' Read keys), the opener is detached, and on Escape focus falls to `document.body`. The page is still shown, so a keyboard user has lost his place on the page whose point is reading a live run to its end. The ui-test's Escape check passes because the run is still live when it presses Escape. Fix: in `closeTerm`, after `term.close()`, if `document.activeElement` is not inside `page.sheet.root`, focus `keys.querySelector('.run-read-log')` (or, for a file read, the matching `[data-focus="read:N"]` recorded at open) with `{ preventScroll: true }`. Inspection is not affected: its keys redraw on `[i.runId, i.jobId]` and its check rows on `[i.id, i.checks]`, both stable while open.

### Minor (nice to have)

1. `app/src/ui/agent.ts:444`: the agent page has no timer, where the firm page ticks every 60 s (`firm.ts:712`). The firm's balance head on the agent page ("bankrupt in N h", the clock minute key) and "N min so far" on a live run row stand still until an event arrives. Can wait.
2. `app/src/ui/job.ts:963`: `render` runs every second and re-serialises the whole detail each time (`JSON.stringify` of the ledger, bids, runs and inspections in the `drawIn` keys) even when only the round clock moves. Not per frame, and the gate passed, but on a job with a long ledger it is a steady allocation while the page is open. Could key only the time-dependent parts on the second. Can wait.
3. `app/src/ui/job-page.css:152`: `filter: drop-shadow(...)` on the lit life bar whose child sweep animates infinitely while work moves, so the filter is re-rasterised each frame on a running job. The gate measured the job page open on a running job within budget, so this is cost, not a breach. Can wait.
4. `app/src/ui/firms.ts:52`: `gauge()` and its helpers are dead since T15 removed `.gauge*` from market.css (no caller in `app/src`). Remove with the next touch of firms.ts. Can wait.
5. `app/src/ui/style.css:51`: `font-synthesis-style: none` is global, so every `font-style: italic` still declared (11 in the un-rebuilt sheets, plus the browser's default on `em`) now renders upright. `.md em` is still marked by its display face and ink; the persona's `em` (`firm-page.css:743`, `font-family: inherit`) is marked by colour alone. Acceptable until the audit page's rebuild; noted so nobody hunts for a missing italic. Can wait.
6. `app/src/ui/jobs-words.ts:708`: `flakyNote` still casts the check to `{ flakyTests?: unknown }` while `run-words.ts:170` reads the typed `CheckView.flakyTests`. Two readers of the same field; fold `jobs-words` onto `run-words`'s. Can wait (T16 minor 2).
7. `app/src/ui/os/terminal.ts:98`: the Tab ring is rebuilt on every Tab (a `querySelectorAll` plus `getClientRects` per match), and a focused fold whose chunk was emptied is not in `stops`, so Tab goes to the body. Bounded by `LogView` emptying far chunks; Escape and Close always work. Can wait (T18 minors 2 and 3).
8. Test gap: no ui-test types into the job page's scope editor and fires an event to prove the field survives the redraw (Review Focus 1 names Settings only). The editor is rebuilt only when `[j.id, editable, j.scope, j.acceptance]` changes (`job.ts:918`), so a redraw on an unrelated event keeps the typed value, but nothing proves it. Can wait.
9. `app/src/ui/run.ts:848`: `hide()` keeps `id`, so a `readLog` in flight keeps paging (up to 60 pages) into a hidden page's transcript. Main did the same; not a regression. Can wait.

## Declined to judge

- The leaked arena test process (T20 report concern 1): an engine cleanup bug, not on this branch. Worth its own bug.
- The quiet re-measure owed for every Part A screen and the Part B pages (two pairs each, Spotlight stopped), and Settings medium +6.8% on one pair: the Task 12 ruling defers these to the first quiet window after merge, revert or fix if over 10%.
- The audit page and the inspector panel keeping their old layouts with the new faces, and the audit prose wrapping longer under Azeret Mono (T19 concern 3): named by the plan as after this plan.
- The audit and autonomy blocks on the district page keeping the old ledger layout (T17 minor 2): expected carry-over until the audit page's rebuild.
- The founding floors' ticks being pointer-only (T17 minor 1): ruled.
- The ui-test and the stills: not run or opened here; relied on the ledger's recorded runs and the T20 critique.

## Triage of the ledger's parked and deferred minors

| Task | Minor | Ruling |
| --- | --- | --- |
| T14 | subject pin name read once at `apply` | can wait: every page passes a tag or calls `setTargets` after its title |
| T14 | no subject with an undefined fallback gives no lock | can wait: documented in `page.ts`, intended by F2 |
| T14 | market contract verified only per mode | can wait: closed by the full run at b03ad82 (1692 ok) |
| T14 | `rowOf` honours the `hidden` property only | can wait |
| T15 | leave handler has no unit test; synthetic leave | can wait |
| T15 | firm pins uncapped | can wait: a firm has a handful of agents |
| T16 | flaky names joined ", " where the engine says "; " | can wait |
| T16 | cast instead of typed `flakyTests` | can wait (Minor 6 above) |
| T16 | "cr paid" is the net and "taken back" also shows | can wait: the ui-test reads both on the clawback job and they agree |
| T16 | no ui-test plants flaky or awaiting states | can wait: words tests cover them |
| T16 | `.trail-day` lost its top margin | can wait: look item for Connor |
| T17 | founding floors not reachable by keyboard | ruled |
| T17 | audit and autonomy blocks on the old layout | can wait (after the plan) |
| T18 | `framesDrawn` on the production `City` interface | can wait: nil cost, ruled |
| T18 | Tab ring rebuilt per press; emptied fold falls to body | can wait (Minor 7 above) |
| T18 | `--os-fail` is coral, not red | fine: the stage's convention |
| T19 | lineageChecks and the motto hover | fixed in b03ad82 |
| T19 | Azeret as `--sans` wraps the audit prose | can wait (after the plan) |
| T19 | dead `font-style: italic` declarations | can wait (Minor 5 above) |
| T20 | leaked arena test process | out of scope: file as an engine bug |
| T20 | Settings medium +6.8% on one pair | owed re-measure under the Task 12 ruling |

None of the parked or deferred minors must be fixed before merge.

## Recommendations

- Add one ui-test step to `detailChecks`: type into the job page's scope add field, fire an event (or wait a second for the timer), and assert the value and `document.activeElement` hold.
- When the audit page is rebuilt, take `font-synthesis-style` with it: either keep the rule and strip the dead `font-style: italic` declarations, or scope it to the sheets.
- Consider lifting `drawIn`, `pageSection`, `pageRow`, `slimBar` out of `firm.ts` into `os/page.ts` or a `page-parts.ts`: five pages import them from the firm page, which reads oddly and ties the job and run pages to `firms.css`.

## Assessment

**Ready to merge: With fixes.**

**Reasoning:** Spec and plan compliance hold across the branch: every page is on `mountPage`, every write deep-equals its fixture, the read-only pages send only GETs, untrusted text is text, the voice and motion constraints hold by test, no screen is left on the old faces, and the perf gate is within threshold on every page. The one fix before merge is the run page's focus return after a head redraw (Important 1), a few lines in `closeTerm`; everything else can wait.

Counts: Critical 0, Important 1, Minor 9.

Must fix before merge:
- `app/src/ui/run.ts:356` `closeTerm`: when the terminal's opener was redrawn while it was open, Escape and Close drop focus to `document.body`; refocus `.run-read-log` (or the file's Read key) when `document.activeElement` is not inside the page after `term.close()`.
