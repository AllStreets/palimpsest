# Screens Redesign Stage 5 Implementation Plan: School, Treasury and Settings, then the detail pages

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring School, Treasury and Settings onto the screens shell that Jobs, Repos, Firms and the Brief already use, and ship them. Then bring the job, firm, agent and repo pages and inspection onto it, so no screen in the app is left on IBM Plex or Newsreader.

**Architecture:**
- Part A ships first: the three main screens.
  - The shared layer grows a little: a campus subject for the pins, the open shell minors from Stage 4, and the stills tool learns the three screens.
  - Each screen then follows the Stage 4 recipe:
    - pin its action contract in a fixture recorded from main;
    - move its words into a tested words module, cut hard;
    - rebuild it on `mountScreen`;
    - take at least three still and critique rounds.
  - A perf gate, then a final review and merge. No hard stop for Connor's look: he looks in the app after merge.
- Part B follows on a fresh branch from the merged main: a page shell (`mountPage`) on top of `mountScreen`, then the detail pages, then inspection and the run page in terminal mode, then the old faces retire. It ends with its own perf gate, final review and merge.

**Tech Stack:** plain TypeScript DOM and CSS (no framework), three.js city behind, node:test with tsx, Playwright (tools/redesign-harness.ts, tools/redesign-screens.ts, tools/ui-test*.ts).

**Spec:** docs/superpowers/specs/2026-11-20-screens-redesign-design.md. Read it all, especially "The locked direction" and "School (my call)", which reserves the 3D net view's region.
- The plan whose shape this repeats: docs/superpowers/plans/2026-11-21-screens-redesign-stage4.md. Its Tasks 5 to 10 are the recipe.
- Rulings and open minors from Stage 4: docs/superpowers/plans/redesign-stage4/rulings.md. The ones that bind are copied under Global Constraints, and the open minors that touch shared code are folded into Tasks 1 to 3.
- The worked examples on the shell: `app/src/ui/jobs.ts`, `repos.ts`, `firms.ts`, with their `*-words.ts` and `*.css`.

**Connor's direction for this stage (Dec 1):** School, Treasury and Settings still have the old UI, and that is a uniformity issue. The detail pages and inspection are on the old fonts too. He wants the work done without a hard stop for his look before merge, and will look at it in the app.

## Global Constraints

Every constraint in the Stage 4 plan's Global Constraints holds here word for word, except the paths changed below. In short:
- Offline, no framework, textContent only for untrusted text, no `innerHTML` in new code.
- Contrast at least 4.5:1 over the panel's thinnest ground on white, hover labels on dimmed rows included.
- No tracked capitals, letter spacing at most 0.04em.
- No `backdrop-filter`. Transitions and animations touch only `transform` and `opacity`. An infinite animation stops while its screen is hidden.
- Connor's plain voice: no em dashes, no "--", no emojis. A row is a headline plus figures, money sits on the key that spends it, and the full sentence waits behind Why or a hover.
- The four weights: grant, spend, decide, look. Red is reserved for the lock and the grant. **The grant weight applies to anything that grants the city authority to act without asking, and its red shows only while that authority stands** (as Push mode was ruled in Stage 4). Settings' table in Task 10 is the reference.
- GPU lock on both lock files for every capture, ui-test and frames run:
  - `/Users/connorevans/Downloads/palimpsest/.claude/worktrees/agent-a83d5a94629b92b13/.superpowers/sdd/2026-11-14-phase-5-polish-and-launch/gpu.lock`
  - `/Users/connorevans/Downloads/palimpsest/.claude/worktrees/phase3-city/.superpowers/sdd/2026-11-14-phase-5-polish-and-launch/gpu.lock`
  - Write your line, and remove only that line, even on failure.
- Port 4789 and a scratch `REDESIGN_HOME` for the redesign tools; ui-test keeps its own temp home and port. Never use 4770, the real data home, his login keychain, his `~/.claude/settings.json` or Palimpsest.app in a test or capture. The one exception is the merge step, which restarts the real engine through `tools/restart-engine.sh` as Stage 4 did.
- Start full `npm run ui-test` runs only between 01:00 and 23:00 local time. Single-file ui-test runs are fine at any hour.
- Opus builds, Sonnet reviews each task. The final whole-branch review of each part runs on the most capable reviewer (Fable), per Connor's token rule.
- Part A works in a worktree on branch `redesign-stage5` from origin/main (superpowers:using-git-worktrees). Part B works on `redesign-stage5b`, cut from main after Part A merges. Commit after every task.
- Stills are WebP (`cwebp -q 82`, written by the tool itself after Task 3) under `docs/superpowers/plans/redesign-stage5/stills/<task>/`, with critiques in `docs/superpowers/plans/redesign-stage5/critique.md` and rulings in `docs/superpowers/plans/redesign-stage5/rulings.md`.
- **Uniform, then unique.** Every screen and page uses `mountScreen` (or `mountPage`, Task 12, which is built on it): the same panel, brackets, rail, three panes, stream, keys, readouts, pins and head (an `h1`, then figures). What makes a screen its own is its one signature element, named in its task, never its own colours, fonts or control shapes.
- **City pins only where a screen has city subjects.** School pins the campus and the arenas' districts, Treasury pins firm quarters, Settings pins the districts of its autonomy pairs. A row with no subject has no pin.
- **No action changes meaning.** Each screen's ordered `(method, path, body)` writes for its ui-test script deep-equal a fixture recorded from main before its rebuild. A GET-only screen gets a check that no other method leaves it. Settings writes real settings: every PATCH key it can send is in its fixture.
- Stage 4 rulings that bind here:
  - CSS is removed by selector after a grep shows no other user, never by line numbers.
  - Scroll re-capping belongs to the shell: a long list passes `cap` to `mountScreen`.
  - A busy switch still flips; the last flip wins, and `cursor: progress` shows the busy state.
  - Spec over plan for fixtures: every write a screen can send goes in its fixture. A write the existing script does not reach is planted in the ui-test's own scratch home and added to the script, on main's screen, before recording.
  - The perf ruling: with the city running 24/7 the Mac is never quiet, so a perf gate may proceed on one clean BASE/NEW pair plus the load-independent checks, and the screen is re-measured at the first quiet window after merge, reverted or fixed if its screen-open median is more than 10% over main.

## Review Focus

1. **Opening a screen writes nothing, and a field under his hands survives a redraw.** Settings, Treasury and School redraw on every engine event. Opening any of them sends no PATCH, POST or DELETE. A cap field holding focus with a half-typed value keeps its value, caret and focus through a redraw, and sends one PATCH only on Enter, blur or an arrow step. Tests: Task 5's, Task 6's and Task 11's ui-tests open each screen and assert no write left; Task 11 types "7" into By day, fires an event, and asserts the value, `document.activeElement` and zero PATCHes, then Enter and exactly one.
2. **Rapid flips on a grant switch.** On, off, on within 300 ms on the Anthropic API switch or the kill switch ends in the last state. `aria-checked` and the red tell the truth at every step: red only while the switch reads on. Exactly the requests `latestWins` sends today go out. Test: Task 11's ui-test, plus a source check that only grant-weight elements reach `--os-red`.
3. **A fresh or empty home.** No usage reading, no spend, no campus plot yet, nets never trained, no voyages, no grants. Nothing prints "NaN", "null", "undefined" or an empty figure. The spend beam is not drawn under two payers. The net map draws its seven nodes thin. With no campus plot, School has no campus pins and no error. Tests: each words test, and `schoolEmptyChecks` extended in Task 8.
4. **The engine refuses in place.** A school hour of "25:00", a grant the engine refuses, a stale Resume refused, a key the keychain refuses. The engine's own sentence stands under the control that sent it, and the control returns to what the engine holds. Tests: the existing refusal checks in `schoolSettingsChecks`, `autonomyChecks` and `treasuryChecks`, kept through the rebuilds with new selectors.
5. **Untrusted names in the HUD.** A firm name in the spend beam and a treasury pin tag, a repo name on an autonomy pair, a voyage champion's name, a daily report's markdown. Each shows as clipped text and never as markup. Tests: Task 5 plants a firm named `<img src=x onerror=alert(1)>` with 300 characters in the ui-test home and asserts its beam segment's and pin tag's `textContent`; the report still renders through `reportBlocks`.

---

## File Structure

New:
- `app/src/ui/os/page.ts`: `mountPage`, the detail pages' shell on `mountScreen` (Part B).
- `app/src/ui/school.css`, `treasury.css`, `settings.css`, and in Part B `page.css`, `job-page.css`, `firm-page.css`, `repo-page.css`: each with every value from `--os-*`.
- `app/src/ui/school-map.ts`: the net map, School's signature, drawn in SVG in the reserved region.
- `tools/fixtures/treasury-act-calls.json`, `tools/fixtures/settings-act-calls.json`, and in Part B `job-page-act-calls.json`, `district-act-calls.json`, `run-act-calls.json`.
- `test/voice.ts`: the shared voice check every words test calls.
- Tests: `test/os-page.test.ts`, `test/school-map.test.ts`, plus extended `test/os-subject.test.ts`, `test/os-pins.test.ts`, `test/os-screen.test.ts`, `test/treasury-words.test.ts`, `test/school-words.test.ts`, `test/settings-words.test.ts`, `test/firms-words.test.ts`.

Modified:
- `app/src/ui/os/subject.ts`, `pins.ts`, `screen.ts`, `control.css`
- `app/src/city/scene.ts` (`campusFrame`), `app/src/main.ts` (`osCity.frameOf`, `osCity.standing`, the three screens' creation)
- `app/src/ui/school.ts`, `school-words.ts`, `treasury.ts`, `treasury-words.ts`, `settings.ts`, `settings-words.ts`, `settings-school.ts`, `autonomy.ts`, `story.ts`, `firms-words.ts`
- `app/src/ui/market.css`, `screens.css`, `style.css`: rebuilt screens' old rules removed by selector
- `tools/redesign-harness.ts`, `tools/redesign-screens.ts`, `tools/ui-test.ts`, `ui-test-school.ts`, `ui-test-treasury.ts`, `ui-test-screens.ts` (`settingsChecks`), `tools/capture.ts`
- Part B: `job.ts`, `firm.ts`, `agent.ts`, `repo.ts`, `run.ts`, `inspection.ts`, `pages.ts`, `tools/ui-test-detail.ts`, `tools/ui-test-firms.ts`

---

# Part A: School, Treasury and Settings

## Stage 5a: the shared layer

### Task 1: A campus subject for the pins

**Files:**
- Modify: `app/src/ui/os/subject.ts`, `app/src/city/scene.ts`, `app/src/main.ts:472-487`, `app/src/ui/os/pins.ts`, `test/os-subject.test.ts`, `test/os-pins.test.ts`

**Interfaces:**
- Produces in `subject.ts`:
  ```ts
  export type CampusPart = 'library' | 'dome' | 'clock';
  export type Subject = /* the four kinds as now */ | { kind: 'campus'; part: CampusPart };
  // subjectKey({ kind: 'campus', part: 'dome' }) === 'campus:dome'; parseSubject('campus:tower') === null
  ```
- Produces in `scene.ts`: `campusFrame(part: CampusPart): Frame | null`, the box of that building (the library, the observatory under its dome, the clock tower) from the campus's own geometry, or null before the campus stands.
- `main.ts`: `osCity.frameOf` dispatches `campus` to `city.campusFrame`. `osCity.standing()` is unchanged: the campus never gets a quiet pin.
- Produces in `pins.ts` (Stage 4 Task 10 minor): `OsPins.dispose(): void`, which takes the pins out of the sync registry and removes their layer. And (Task 1 minor) the "track NN" telemetry counts placed pins only.

- [ ] **Step 1: Write the failing tests:**
  - `os-subject`: `campus:library`, `campus:dome` and `campus:clock` round-trip; `campus:`, `campus:gate`, `campus:tower` and `campus:dome#x` are null.
  - `os-pins`:
    - a `campus:dome` target whose `frameOf` returns null gets no pin, lock or leader (Review Focus 3);
    - after `dispose()`, a sync pass does not touch the disposed pins (spy on its layer);
    - the telemetry count equals the placed pins when one of three targets cannot be framed.
- [ ] **Step 2: Run** `node --no-warnings --import tsx --test test/os-subject.test.ts test/os-pins.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** them. `campusFrame` reads the campus group's children by the names `campus/index.ts` gives them; add a name where one is missing, and change nothing that draws.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS. Then (GPU lock) the gallery's `pins` kind with a `campus:dome` sample target added: one still shows the dome locked, under "Task 1" in critique.md.
- [ ] **Step 5: Commit** with the message "Pins on the campus: the library, the dome and the clock".

### Task 2: The shell's open minors, and one voice check

**Files:**
- Modify: `app/src/ui/os/screen.ts`, `app/src/ui/os/control.css`, `app/src/ui/repos.css`, `app/src/ui/firms.css`, `app/src/ui/firms-words.ts`, `app/src/ui/story.ts`, `test/os-screen.test.ts`, `test/firms-words.test.ts`, every `test/*-words.test.ts` that has its own voice regex
- Create: `test/voice.ts`

**Interfaces:**
- Produces in `test/voice.ts`:
  ```ts
  /** Every string a words module exports (constants, and each value of an exported record), for the voice check. */
  export function exportedStrings(mod: Record<string, unknown>): string[];
  /** Fails on an em dash, "--", or an emoji, naming the string. */
  export function assertVoice(words: string[], where: string): void;
  ```
- Shell changes in `screen.ts`, each a Stage 4 deferred minor:
  - A hovered row removed from the list without a `pointerout` clears `hoverId` (Task 2 minor), so the lock goes to focus or the fallback.
  - `pointerout` re-aims only when the pointer left a `data-target` row, not on every child move.
  - A `fallback` id not among the targets resolves to the first target, documented in the interface comment (today it gives null).
- One shared reveal rule in `control.css`: any key with class `os-reveal` (shown on row hover or focus-within) is shown on its own `:focus-visible`. Repos' Disconnect and Firms' Fly there take the class (Task 8 and Task 9 minors).
- `balanceModel` clamps `pct` to 0..100 (Task 9 minor). Treasury reuses it.
- `story.ts` loses the unused `benchMark()` and `firmsFacts()` (Task 9 minor), after a grep shows no caller.

- [ ] **Step 1: Write the failing tests:**
  - `os-screen` (with the DOM stand-in the os tests use): mount a screen with three rows; hover row 2; remove row 2 from the list with no events; call `setTargets` again; the active id is row 1's (the fallback), not 2.
  - `os-screen`: a fallback id not in the targets resolves to the first.
  - `firms-words`: `balanceModel(10_000)` with a best of 353 has `pct === 100`.
  - Every words test (`brief`, `jobs`, `repos`, `firms`, `district`, `audit`, `bid`, `school`, `treasury`, `settings`, `time`) runs `assertVoice(exportedStrings(mod), '<module>')`. Expect the existing WORDS constants to pass; where one fails, the words test names it and the constant is cut in this task.
  - A source check in `os-css.test.ts`: `.os-reveal:focus-visible` exists and sets `opacity: 1`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** them.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, then `npm run build` and the ui-test parts for Brief, Jobs, Repos and Firms (GPU lock). Expected: PASS, every act-calls fixture still deep-equal.
- [ ] **Step 5: Commit** with the message "The shell's open minors closed, and one voice check for every words module".

### Task 3: The stills tool learns School, Treasury and Settings, safely

**Files:**
- Modify: `tools/redesign-harness.ts`, `tools/redesign-screens.ts`, `tools/ui-test.ts` (the 409 console excusal, Task 8 minor), `tools/ui-test-screens.ts`, `tools/ui-test-market.ts`

**Interfaces:**
- The harness's engine gets a keychain file in its temp dir and the sample keychain in front of it, as `tools/ui-test.ts:4589-4596` does, so Settings' key reads never reach his login keychain. Its `claudeSettingsPath` stays the temp file.
- `SCREENS` in `redesign-screens.ts` gains:
  ```ts
  school:   { hash: '#/school',   open: '.sheet.school .school-row',     row: '.sheet.school .school-row',   scroll: '.sheet.school .sheet-body', ... },
  treasury: { hash: '#/treasury', open: '.sheet.treasury .treasury-row', row: '.sheet.treasury .treasury-row', ... },
  settings: { hash: '#/settings', open: '.sheet.settings .set-row',      row: '.sheet.settings .set-row', ... },
  ```
  The row selectors are the new screens' contract; until a screen is rebuilt, its entry points at the old screen's rows (`.set-sec`, `.repos-sec` heads) for the before stills.
- The tool writes WebP itself (`cwebp -q 82`, then the PNG removed), and `closeScreen` throws its first failure instead of swallowing it (Task 4 minors).
- Each screen's extras:
  - School: `school-net.webp` (`#/school/nets/master`), `school-voyage.webp` (the sailing voyage), `school-hover-dome.webp` (the pointer on the master's row).
  - Treasury: `treasury-stale.webp` (a stale reading planted so the pause and Resume show), `treasury-open.webp` (the first spend row opened to its entries), `treasury-hover-firm.webp`.
  - Settings: `settings-caps.webp` (scrolled to the governor), `settings-grant-on.webp` (a pair granted in the scratch home: its red), `settings-api-on.webp` (the API switch on in the scratch home), `settings-stopped.webp` (the kill switch on in the scratch home).
  - The planting for the extras writes only through the scratch engine's API on 4789, never by clicking a key.
- A shared helper in `tools/ui-test.ts`: `excuse409(page, during: () => Promise<void>): Promise<void>`, which the three copied console-excusal loops call instead.

- [ ] **Step 1: Write** the tool changes. Add a guard: the harness refuses to start if `keychain` would resolve outside its temp dir.
- [ ] **Step 2: Run** `stills school`, `stills treasury` and `stills settings` on the current (old) screens (GPU lock). Expected: every still is written as WebP. They go in `stills/before/`.
- [ ] **Step 3: Run** the Repos and Market ui-test parts (GPU lock). Expected: PASS with `excuse409`.
- [ ] **Step 4: Commit** the tool and the before stills with the message "Stills for School, Treasury and Settings, a scratch keychain, and the before stills".

---

## Stage 5b: the screens

The recipe for each screen: contract fixture, words, rebuild, then rounds. Each rebuild ends with:
- **Round 1:** stills plus a critique naming at least 5 weaknesses against the spec's goals and anti-goals, CORANTO's bar, and the uniformity check: one still of this screen beside `jobs.webp` and `firms.webp` from Stage 4, naming every difference in head, row rhythm, key shape or type.
- **Rounds 2 and 3:** refine, re-shoot and critique. Stop after round 3 only if nothing is left at the anti-goal level; otherwise go on, up to 5 rounds.

Treasury goes first: it is the smallest contract and proves the firm pins and the beam before School's and Settings' larger work.

### Task 4: Treasury: the contract and the words

**Files:**
- Create: `tools/fixtures/treasury-act-calls.json`
- Modify: `tools/ui-test-treasury.ts` (record the writes; plant a stale reading so Resume is reached), `app/src/ui/treasury-words.ts`, `test/treasury-words.test.ts`, `app/src/ui/treasury.ts` (reads its words from here, with no visual change yet)

**Interfaces:**
- The contract, with weights:

  | Key | Call | Weight |
  | --- | --- | --- |
  | Resume (past a stale reading) | `POST /api/treasury/resume-stale` | spend |
  | A spend row opened | `GET /api/treasury/credits?...` | look |
  | A report day | `GET /api/report/:day` | look |
  | Open Settings, a firm's name, a PR link | navigation | look |
  | Fly there on a firm's row | `FirmsOptions`-style `flyToQuarter(firmId)` | look |

  **Ruling for the rulings file:** Resume carries the city past a stale reading until a set time, inside the caps it already has. It spends, but it grants no new authority, so it is spend, not grant. Cost if wrong: one weight.
- Produces in `treasury-words.ts`:
  - `treasuryFigures(v: TreasuryView, now: number): Array<{ value: string; label: string; tone?: Tone | 'hot' }>`, in the order: five-hour window, seven-day window, spent today, spent this week, under way. A window at or over the hard stop is `hot`.
  - `windowModel(w: BudgetWindow, hardStopPct: number, capPct: number, now: number): { pct: number; cap: number; stop: number; tone: Tone; label: string }`, for a `rangefinder` with the cap and the hard stop marked.
  - `spendBeam(p: SpendPeriod, names: Names): { total: number; payers: Array<{ key: string; label: string; n: number; at: string | null }>; models: Array<{ key: string; label: string; n: number }> } | null`. Payers are each firm (with `at: 'firm:<id>'`) and the city's own kinds (`at: 'campus:clock'` for `school` and `train`, else null). Null under two payers or a zero total.
  - `treasuryPinFigure(credits: number): string`, e.g. "12.40 cr today".
  - `streamWords(v: TreasuryView, names: Names): string[]`.
  - `KIND_WORDS` and `CITY_ROWS` move here from treasury.ts, cut: "Reviews", "Design checks", "Audits", "School calls", "Training".

- [ ] **Step 1:** In `ui-test-treasury.ts`, listen for every non-GET request. Plant a stale reading in the ui-test's home, as the existing pause check does, and press Resume once. Record the ordered `(method, path, body)` list into `tools/fixtures/treasury-act-calls.json` (written when missing, or with `TREASURY_ACT_CALLS=record`), and add a check that deep-equals it. Run it (GPU lock). Expected: PASS, the fixture holds one `POST /api/treasury/resume-stale`.
- [ ] **Step 2: Write the failing words tests:**
  - `windowModel` at 72% with a 60% day cap and an 85% hard stop is `warn` with `cap: 60, stop: 85`; at 86% it is `fail`.
  - `spendBeam` of the sample week sums payers and models to the same `total`; a firm row has `at: 'firm:quickset'`; `review` has `at: null`; `school` has `at: 'campus:clock'`.
  - `spendBeam` with one payer is null; with a zero total is null (Review Focus 3).
  - `treasuryFigures` with `reading: null` has no figure whose value is empty, "NaN" or "null".
  - A firm name with bidi controls and 300 characters comes out of `spendBeam` cleaned (`cleanText`) and at most 40 characters.
  - `assertVoice(exportedStrings(words), 'treasury-words')`.
- [ ] **Step 3: Implement** them. treasury.ts reads its words from here.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, then the treasury ui-test (GPU lock). Expected: PASS.
- [ ] **Step 5: Commit** with the message "Treasury: its action contract pinned and its words in one place".

### Task 5: Treasury on the shell

**Files:**
- Modify: `app/src/ui/treasury.ts` (rendering rebuilt; `load`, the `coalesce` reads, the `entryCache`, `resume()` and its focus move, and the report picker's keys kept), `app/src/main.ts` (pass `city: osCity` and `flyToQuarter`), `tools/ui-test-treasury.ts`, `tools/capture.ts`, `app/src/ui/market.css` (the treasury rules, by selector)
- Create: `app/src/ui/treasury.css`

**The screen:**
- **Head:** `h1` "Treasury", then `treasuryFigures`. Under them, the two plan windows as `rangefinder`s from `windowModel`, the cap and the hard stop marked on each.
- **The signature, the spend beam:** one horizontal beam for the period (Today or 7 days, an `osRadios`), its length the period's total. Above it, the models' split; below it, the payers' split; both sum to the same length, so where the money went reads against what it ran on. Each payer segment is labelled in the mono with its credits. Hovering or focusing a payer segment lights its row below and locks its pin. Under two payers the beam is not drawn and one line says why.
- **Rows:** one row per payer, in the beam's order: designator, name (`h3`), readouts (credits, entries, USD where an API dollar was spent), and the firm's balance on Firms' balance instrument (`balanceModel`, the shared column). A row opens to its entries (look), drawn as a compact ledger.
- **Now:** concurrency, keep awake, the API's dollars and the school's trained hours as one readout row in the back pane, not a section of sentences.
- **Pause:** while paused, a fail readout in the head and the Resume spend key; once resumed, the "until" readout takes the key's place and takes focus (kept).
- **Daily report:** the day picker as `osRadios`; the report through `reportBlocks`, never markup.
- **Pins:** every firm payer with `at: firm:<id>`, figure `treasuryPinFigure`, tone from `balanceModel`. The school's and training's row pins `campus:clock`. `quietPins: false`. A firm with no standing tower gets no pin.
- **Stream:** `streamWords`.

- [ ] **Step 1: Update** `ui-test-treasury.ts` deliberately.
  - Keep the existing checks' meaning: the pause and its Resume, the refusal text, the report rendered as text, the opened entries.
  - Add:
    - Resume has `data-weight="spend"`; no element on the screen has `data-weight="grant"`;
    - a pin with `data-at="firm:<id>"` for each firm payer with a standing tower, none for a bankrupt firm whose towers are sold (exercises `firmFrame`, Stage 4 Task 1 minor);
    - opening Treasury sends no write (Review Focus 1);
    - the hostile firm name in the beam and its pin tag as text (Review Focus 5).
  - Run on the old screen. Expected: FAIL.
- [ ] **Step 2: Rebuild** the screen, and remove its old CSS by selector.
- [ ] **Step 3: Run** `npm test`, `npm run typecheck`, then `npm run build` and the treasury ui-test (GPU lock). Expected: PASS, the writes deep-equal `treasury-act-calls.json`.
- [ ] **Step 4: Rounds 1 to 3** with `tools/redesign-screens.ts stills treasury`, under "Task 5", `treasury-stale.webp` and `treasury-open.webp` included.
- [ ] **Step 5: Commit** the code, the stills and the critique with the message "Treasury rebuilt on the screens layer: the spend beam, firm quarters pinned".

### Task 6: School: the contract and the words

**Files:**
- Modify: `tools/ui-test-school.ts` (`schoolChecks`, `lineageChecks`: assert no non-GET leaves School), `app/src/ui/school-words.ts`, `test/school-words.test.ts`, `app/src/ui/school.ts` (reads its words from here, no visual change yet)

**Interfaces:**
- The contract: School sends only GETs (`/api/school`, `/api/school/nets/:net`, `/api/firms`). Every key on it is look: a net, a voyage, a graduate, an arena's district, the master's dome. No fixture; the ui-test asserts no other method leaves the screen or its pages, as Firms does.
- Produces in `school-words.ts`:
  - `schoolFigures(v: SchoolView): Array<{ value: string; label: string; tone?: Tone | 'hot' }>`: nets trusted (of 7), the master's agreement, voyages sailing, graduates, trained hours this week.
  - `netNode(card: NetCard): { net: NetName; label: string; fill: number; tone: Tone; trusted: boolean }`, where `fill` is `labels / needs` clamped to 0..1 and a `needs` of 0 gives 0.
  - `netReadouts(card: NetCard): Readout[]`: labels of needs, the score with its interval, the version.
  - `voyageReadouts(v: VoyageView, now: number): Readout[]`: generation of generations, the champion's score, its state (`sailing`, `queued`, `done`, `stuck` past `STUCK_MINUTES`).
  - `graduateReadouts(g: Graduate): Readout[]`: the sealed score, versus base as `diffText`.
  - `schoolPinFigure(part: CampusPart, v: SchoolView): string`.
  - `streamWords(v: SchoolView): string[]`.
  - `SECTION_TITLE` (from school.ts) moves here, cut to one or two words.

- [ ] **Step 1:** Add the GET-only check to `schoolChecks` and `lineageChecks` (every non-GET request while School or its pages are open fails the check). Run it (GPU lock). Expected: PASS on the current screen.
- [ ] **Step 2: Write the failing words tests:**
  - `netNode` of a thin net at 27 of 40 labels is `fill: 0.675`, `quiet`; of the trusted triage net is `trusted: true`, `ok`; `needs: 0` gives `fill: 0`.
  - `voyageReadouts` of the sailing sample reads `{ v: '<generation>/<of>', k: 'generation' }` from its own fields, and a voyage older than `STUCK_MINUTES` with no new generation reads `stuck` in `warn`.
  - `schoolFigures` of the empty home has no empty, "NaN" or "null" value (Review Focus 3).
  - `netReadouts` never reads `reason` or `cause` (those stay behind Why).
  - `assertVoice(exportedStrings(words), 'school-words')`.
- [ ] **Step 3: Implement** them.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, then the school ui-tests (GPU lock). Expected: PASS.
- [ ] **Step 5: Commit** with the message "School: GET only, and its words in one place".

### Task 7: School on the shell, with the net map

**Files:**
- Modify: `app/src/ui/school.ts` (the ledger rebuilt; the route handling, `#/school/<section>` scrolling, the `coalesce` reads and the event updates kept), `app/src/main.ts`, `tools/ui-test-school.ts`, `tools/capture.ts`, `app/src/ui/market.css` and `screens.css` (School's rules, by selector)
- Create: `app/src/ui/school.css`, `app/src/ui/school-map.ts`, `test/school-map.test.ts`

**Interfaces:**
- Produces in `school-map.ts`:
  ```ts
  /** The reserved region of the 3D net view (spec, "School (my call)"): a fixed box the later view replaces whole. */
  export function netMapRegion(): HTMLElement; // class 'school-netview', data-region="netview", aspect 16:7
  /** Places the seven nets round the master: pure, for the test. */
  export function netMapLayout(nodes: Array<ReturnType<typeof netNode>>, w: number, h: number): Array<{ net: NetName; x: number; y: number; r: number }>;
  /** Draws the map into the region: the nets, their feeds to the master, each net's label fill as an arc. SVG, textContent only. */
  export function drawNetMap(region: HTMLElement, nodes: Array<ReturnType<typeof netNode>>, master: { agreement: number | null; trusted: boolean }): void;
  ```

**The screen:**
- **Head:** `h1` "School", then `schoolFigures`.
- **The signature, the net map:** directly under the head, the reserved 3D region (`netMapRegion`) holds a 2D schematic for now: the seven nets as nodes round the master, each with its label fill as an arc, trusted nets lit, thin ones quiet, and a right-angled feed line from each to the master (the shell's `routeLeader` style). The master's agreement with Connor sits in its centre as a figure. Hovering a net lights its row; clicking it opens its page (look). The 3D view replaces the region whole later, so the box's size and place do not move with the data.
- **Rows**, in the sections he reads (`SCHOOL_SECTIONS`): nets (`netReadouts`), the master (its kinds with `agreementScales`), arenas (their district), voyages (`voyageReadouts`, generations as a `tickStrip`), graduates (`graduateReadouts`), training (a `rangefinder` of the gate's hours). Each section's sentence goes behind Why.
- **Pins:**
  - nets and the master: `campus:dome`;
  - voyages and graduates: `campus:library`;
  - training: `campus:clock`;
  - an arena: `repo:<full>`;
  - a graduate with an `agentId`: `agent:<id>`.
  - `quietPins: false`. Before the campus stands, the campus rows have no pin (Review Focus 3).
- **Stream:** `streamWords`.

- [ ] **Step 1: Write the failing tests:**
  - `school-map`: `netMapLayout` of seven nodes in a 700 by 306 box puts every node inside it, none overlapping (distance between centres at least the sum of radii plus 8), the master at the centre.
  - `drawNetMap` with a net label of `<img onerror>` sets it as text.
  - Update `schoolChecks` deliberately: new selectors and words; keep the section landing (`#/school/master` lands on the master), the live voyage advancing, the suspended grant's sentence and the graduate's +0.14. Add: the region `[data-region="netview"]` has the same box at 1600 and 1280 before and after a school event; a pin `data-at="campus:dome"` locks when the master's row is hovered; no `data-weight` other than `look` on the screen. Run on the old screen. Expected: FAIL.
- [ ] **Step 2: Rebuild** the ledger and remove its old CSS by selector.
- [ ] **Step 3: Run** `npm test`, typecheck, then `npm run build` and the school ui-tests (GPU lock). Expected: PASS, GET only.
- [ ] **Step 4: Rounds 1 to 3** under "Task 7", with `school-hover-dome.webp`.
- [ ] **Step 5: Commit** with the message "School rebuilt on the screens layer: the net map in the 3D view's place, the campus pinned".

### Task 8: School's own pages: a net, a voyage, a graduate

**Files:**
- Modify: `app/src/ui/school.ts` (`netPage`, `voyagePage`, `graduatePage`), `app/src/ui/school.css`, `tools/ui-test-school.ts` (`lineageChecks`, and the net and voyage page checks in `schoolChecks`)

**The pages:** each draws in the same screen's list, with a trail back to School in the head (`setTrail` from pages.ts, restyled in school.css), an `h1` of the net's, voyage's or graduate's name, then its readouts as figures.
- A net: its versions as rows (version, score with interval, trusted), the agreement as `agreementScales`. Pin: `campus:dome`.
- A voyage: its generations as rows with a `tickStrip`, the champion, and the arena and cost as readouts. Pin: `campus:library`, plus the arena's district.
- A graduate: the sealed race and the lineage as rows. Pin: `agent:<id>` when its agent stands, else `campus:library`.
- No new action; GET only (Task 6's check covers the pages).

- [ ] **Step 1: Update** the page checks deliberately: new selectors; keep the lineage links, the sealed race's count and the "none yet" states. Add a pin per page as above. Run on the old pages. Expected: FAIL.
- [ ] **Step 2: Rebuild** the three pages.
- [ ] **Step 3: Run** `npm test`, typecheck and the school ui-tests (GPU lock), and `schoolEmptyChecks` (the empty home: seven thin nodes, no campus pin, no chart). Expected: PASS.
- [ ] **Step 4: Rounds 1 to 3** under "Task 8", with `school-net.webp` and `school-voyage.webp`.
- [ ] **Step 5: Commit** with the message "School's net, voyage and graduate pages on the screens layer".

### Task 9: Settings: the contract and the words

**Files:**
- Create: `tools/fixtures/settings-act-calls.json`
- Modify: `tools/ui-test-screens.ts` (`settingsChecks`), `tools/ui-test-school.ts` (`schoolSettingsChecks`, and `autonomyChecks`' Settings part), `app/src/ui/settings-words.ts`, `test/settings-words.test.ts`, `app/src/ui/settings.ts`, `settings-school.ts` (read their words from here, no visual change yet)

**Interfaces:**
- The contract is Task 10's table. The fixture holds three keys, one per script: `settings`, `school` and `autonomy`.
- First list which writes the three scripts do not reach today. For each one, add a step on main's screen in the ui-test's own scratch home (spec over plan), each step waiting for its response before the next, so the order is fixed. At minimum, check for:
  - each of the six `NUMBERS` keys by Enter;
  - `anthropicApi.dailyUsd`;
  - `auditModel` and `auditMaxCredits`;
  - `quality`;
  - Train now, then Stop training;
  - Download base;
  - Remove the key.
- The rapid-flip and rapid-type checks stay outside the recorded window, because `latestWins` coalesces by timing. They assert the last value wins and at most two requests per flip burst.
- Produces in `settings-words.ts`:
  - `governorModel(s: Settings, reading: { fiveHour: number | null; sevenDay: number | null } | null): { now: number | null; marks: Array<{ key: 'dayCapPct' | 'nightCapPct' | 'hardStopPct' | 'todayCapPct'; at: number; label: string }>; over: boolean }`. `todayCapPct` only while its day is today.
  - `settingsFigures(s: Settings, stopped: boolean, grants: Grant[]): Array<{ value: string; label: string; tone?: Tone | 'hot' }>`: running or stopped (`hot` when stopped), By day, Hard stop, grants standing.
  - `providerReadouts(p: ProviderUsage): Readout[]`.
  - `PRIVACY` and `LEAVES` move here from settings.ts, word for word. These are his privacy promises, so they are not cut.
  - Each `NUMBERS` row's `of` sentence is cut to a short label; the full sentence goes behind Why.

- [ ] **Step 1:** Add the missing steps, record the fixture on the current screen (`SETTINGS_ACT_CALLS=record`), and add the deep-equal check to each script. Run (GPU lock). Expected: PASS, the fixture lists every PATCH key in Task 10's table.
- [ ] **Step 2: Write the failing words tests:**
  - `governorModel` with day 60, night 20, hard stop 85 and a reading at 72 has three marks at 60, 20 and 85, `now: 72`, `over: false`; at 90 `over: true`.
  - A `todayCapPct` for yesterday is not a mark.
  - A null reading gives `now: null` and the marks still stand.
  - `settingsFigures` with `stopped: true` has "stopped" as `hot`.
  - `LEAVES` is unchanged, word for word (a fixed-string check).
  - `assertVoice(exportedStrings(words), 'settings-words')`.
- [ ] **Step 3: Implement** them.
- [ ] **Step 4: Run** `npm test`, typecheck and the three scripts (GPU lock). Expected: PASS.
- [ ] **Step 5: Commit** with the message "Settings: every write pinned, and its words in one place".

### Task 10: The Settings weight table, as tested data

**Files:**
- Modify: `app/src/ui/settings-words.ts`, `test/settings-words.test.ts`

**Interfaces:**
- Produces in `settings-words.ts`:
  ```ts
  export type SettingsControl = 'apiEnabled' | 'apiDaily' | 'keyStore' | 'keyRemove' | 'hook' | 'keepAwake' | 'dayCapPct' | 'nightCapPct'
    | 'hardStopPct' | 'claudeConcurrency' | 'localConcurrency' | 'bidWindowSec' | 'auditOnConnect' | 'auditModel' | 'auditMaxCredits'
    | 'schoolEnabled' | 'schoolOther' | 'schoolCredits' | 'trainNow' | 'stopTraining' | 'downloadBase' | 'grant' | 'regrant'
    | 'decline' | 'revoke' | 'quality' | 'kill';
  /** Each Settings control's weight, from the table below. Task 11 reads every data-weight from here. */
  export const SETTINGS_WEIGHT: Readonly<Record<SettingsControl, Weight>>;
  ```

This table is the reference for Task 11, and for Global Constraints' grant rule. Every call is unchanged.

| Control | Call | Weight | Red |
| --- | --- | --- | --- |
| Let firms work on the Anthropic API (switch) | `PATCH /api/settings {anthropicApi:{enabled}}`, latestWins | **grant** | only while on |
| API daily limit | `PATCH {anthropicApi:{dailyUsd}}` | spend, sum = "$N a day" | no |
| Store in keychain | `POST /api/providers/anthropic/key` | decide | no |
| Remove the key | `DELETE /api/providers/anthropic/key` | decide | no |
| Usage hook (switch) | `POST /api/usage/hook/install` or `/uninstall` | decide | no |
| Keep awake (switch) | `PATCH {keepAwake}` | decide | no |
| By day, By night | `PATCH {dayCapPct}`, `PATCH {nightCapPct}` | spend | no |
| **Hard stop** | `PATCH {hardStopPct}` | spend | no |
| Claude at once, Local at once | `PATCH {claudeConcurrency}`, `PATCH {localConcurrency}` | spend | no |
| Bid window | `PATCH {bidWindowSec}` | decide | no |
| Audit on connect (switch) | `PATCH {auditOnConnect}` | spend | no |
| Audit model | `PATCH {auditModel}` | decide | no |
| Audit credit cap | `PATCH {auditMaxCredits}` | spend | no |
| School on (switch) | `PATCH {school:{enabled}}` | spend | no |
| School hours, idle wait, Low Power, designer, understudy, commits as work | `PATCH {school:{...}}` | decide | no |
| School's Claude credits a day | `PATCH {school:{claudeCreditsPerDay}}` | spend | no |
| Train now / Stop training | `POST` / `DELETE /api/school/train-now` | spend / decide | no |
| Download the base model | `POST /api/school/download-base` | decide | no |
| **Grant**, **Grant it again** on an autonomy pair | `POST /api/autonomy/.../grant` (`{fromSettings:true}` for again) | **grant** | the key, always; the pair's designator only while the grant stands |
| Decline, Take it back | `POST .../decline`, `POST .../revoke` | decide | no |
| Quality | `PATCH {quality}` | decide | no |
| **Kill switch** (Stop everything) | `POST /api/stop {on}`, latestWins | decide | no; stopped shows as a `fail` readout in the head |
| **Push mode default** | none: Settings has no push mode default today; push mode is per repo, on Repos, already grant | n/a | n/a |

Rulings for the rulings file, each with its cost if wrong:
- The caps and the hard stop are spend, not grant. They bound how far the city may spend, but never let it act where it could not, and a field has no "on" for red to follow. Red on them would be permanent and would spend the colour's meaning. Cost: one weight each.
- The Anthropic API switch is grant. On, it lets firms spend his own dollars with no ask per run, which is authority. Cost: one weight.
- The kill switch is decide. On is the safe state, and red belongs to authority given, not taken away. Cost: one weight.
- No push mode default is added. A new setting is a new feature (spec non-goal). If one is ever added, it takes grant.

- [ ] **Step 1: Write the failing tests:** `SETTINGS_WEIGHT` equals the table, row by row; the only `grant` entries are `apiEnabled`, `grant` and `regrant`; every key of `SettingsControl` is present.
- [ ] **Step 2: Run** `node --no-warnings --import tsx --test test/settings-words.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the record. Write the four rulings above into `docs/superpowers/plans/redesign-stage5/rulings.md`.
- [ ] **Step 4: Run** `npm test` and typecheck. Expected: PASS. **Step 5: Commit** with the message "Settings' weights as tested data, grant only where authority is given".

### Task 11: Settings on the shell, with the governor

**Files:**
- Modify: `app/src/ui/settings.ts` (rendering rebuilt; every `latestWins`, `markBusy`, `numberRow`'s commit rules, `readSchool`, `fillStop`, the key form and its focus kept), `app/src/ui/settings-school.ts` (its rows on `osField`, `osSwitch`, `osRadios`; `send` and its refusals kept), `app/src/ui/autonomy.ts` (`grantsBlock` keys on `osKey` with Task 10's weights; the Brief's and the district page's use of it unchanged in meaning), `app/src/main.ts`, `tools/ui-test-screens.ts`, `tools/ui-test-school.ts`, `tools/capture.ts`, `app/src/ui/screens.css` and `style.css` (Settings' rules, by selector)
- Create: `app/src/ui/settings.css`

**The screen:**
- **Head:** `h1` "Settings", then `settingsFigures`.
- **The signature, the governor:** one wide instrument across the screen: a usage-window scale from 0 to 100% with the live reading's run, By day and By night as marks, today's limit when set, and the hard stop as a hard bracket that the run cannot pass. Under each mark sits its field (`osField`), so typing a value moves its mark when the engine answers. The marks are display only, never dragged, so no new way to send a PATCH exists. Claude at once and Local at once sit at the governor's end as `tickStrip`s of 4. The autonomy pairs follow directly under the governor as the authority column: one row per pair, the kind, the repo, its agreement, and its one move key. A pair whose grant stands carries the red grant designator; every other pair is quiet.
- **Sections** keep their order: providers, caps (the governor), analysis, school, autonomy (under the governor, as above), quality, kill switch, privacy. Every control is an `osSwitch`, `osField`, `osRadios` or `osKey` at Task 10's weight. Every sentence that is not a privacy promise goes behind Why.
- **Kill switch:** the switch, with the stopped state as a `fail` readout in the head figures and on its row.
- **Privacy:** the promises as rows of label and text, word for word, in the mono at the reading size.
- **Pins:** the autonomy pairs only, with `at: repo:<full>`. A granted pair's tower takes the red lock, as on the Brief. `quietPins: false`, `cap: 20`. No other row has a subject.
- **Stream:** the providers' states and the figures, as words.

- [ ] **Step 1: Update** the three scripts deliberately: new selectors and words. Keep:
  - the hook install against the temp `claudeSettingsPath`;
  - the key's store, refusal and removal against the sample keychain;
  - the rapid flips;
  - "25:00" refused under the hours field in the engine's words;
  - the grant refusals;
  - Beagle never offered a grant;
  - focus landing on Take it back and Grant it again.

  Add:
  - each control's `data-weight` equals `SETTINGS_WEIGHT` (Task 10);
  - the computed colour of the API switch and of a granted pair's designator is `--os-red` only while on or granted, and no other element on the screen uses it (Review Focus 2);
  - opening Settings sends no write (Review Focus 1);
  - the half-typed field survives an engine event (Review Focus 1);
  - a pin per autonomy pair, the granted one locked red.

  Run on the old screen. Expected: FAIL.
- [ ] **Step 2: Rebuild** the screen, and remove its old CSS by selector. `grants-block` classes used by the Brief and the district page stay where they are used.
- [ ] **Step 3: Run** `npm test`, typecheck, then `npm run build` and the three scripts, plus the Brief's (it shares `grantsBlock`) (GPU lock). Expected: PASS, the writes deep-equal `settings-act-calls.json` under all three keys, and `brief-act-calls.json` unchanged.
- [ ] **Step 4: Rounds 1 to 3** under "Task 11", with `settings-caps.webp`, `settings-grant-on.webp`, `settings-api-on.webp` and `settings-stopped.webp`.
- [ ] **Step 5: Commit** with the message "Settings rebuilt on the screens layer: the governor and the authority column".

### Task 12: The perf gate for Part A

- [ ] **Step 1:** Read the machine: `top -l 1 -o cpu | head -12`. Note any `mds_stores`, `mdworker`, Virtualization VM, `llama-server` or test suite above 20% CPU. The city runs 24/7, so the machine is expected to be busy. Do not stop the city.
- [ ] **Step 2:** Take the GPU lock. Before the gate, run the tram LOD luminance ui-test once on a detached worktree of origin/main, to show whether its 2.26% read is a flake on main too (Stage 4 Task 1 minor). For each of school, treasury and settings, and again for jobs, repos and firms (the re-measure Stage 4 owes), interleave `REDESIGN_UNCAPPED=1 tools/redesign-screens.ts frames <s>` on a detached worktree of origin/main and on this branch: BASE, NEW, BASE, NEW. Aim for 2 pairs; keep going while pairs come back spoiled, up to 4.
- [ ] **Step 3: Check.**
  - With the screen open, the uncapped median is within 10% of main's with the same screen open, at both tiers.
  - City alone is within 3%.
  - `PERF_TIERS=high,medium npm run perf` holds the home guard (under 850 calls and 12M triangles).
  - With the screen hidden, `document.getAnimations().length` is 0 for its elements.
  - **When the machine stays busy:** a screen may proceed on one clean pair (same-tree spread under 5%, both tiers within limits) plus the load-independent checks above. Write that as a ruling with the pair's numbers, and add the screen to the re-measure list for the first quiet window after merge.
  - On a miss on a clean pair, use superpowers:systematic-debugging, bisecting in this order: the net map's SVG and its feeds, the spend beam's segments, the governor's marks, then the pins' per-frame work.
- [ ] **Step 4:** Write the table in critique.md, release the lock, and commit with the message "Perf gate: School, Treasury and Settings on the screens layer".

### Task 13: Final review and merge of Part A

- [ ] **Step 1:** Request the whole-branch review (superpowers:requesting-code-review), from the branch's base on origin/main to HEAD, on Fable. Give it the spec, this plan, the Stage 4 rulings and `docs/superpowers/plans/redesign-stage5/critique.md`. Ask it to check:
  - every fixture deep-equal;
  - Task 10's weights;
  - red only on grant and lock;
  - Review Focus 1 to 5;
  - contrast on dimmed rows;
  - the uniformity of the three screens beside Jobs and Firms.
- [ ] **Step 2:** Triage with superpowers:receiving-code-review. Fix every critical and important finding in one fix wave, with its own ui-test run (GPU lock, between 01:00 and 23:00). Write the remaining minors into `docs/superpowers/plans/redesign-stage5/rulings.md` under "Deferred minors still open", with every ruling made on Connor's behalf in this part, each with what it costs if wrong.
- [ ] **Step 3:** Merge with superpowers:finishing-a-development-branch: rebase or merge onto the current main, `npm test`, typecheck and a full `npm run ui-test` (between 01:00 and 23:00), then fast-forward main and push.
- [ ] **Step 4:** In his checkout, `npm run build`, restart the engine with `tools/restart-engine.sh` (it waits for no live job and two quiet readings 15 s apart), rebuild and install the app (`npm run app`, then replace /Applications/Palimpsest.app and delete the build copy).
- [ ] **Step 5:** Add a dated entry to `.superpowers/HANDOFF.md`. It names the merge commit, the rulings file, and the perf re-measures still owed. Tell Connor that School, Treasury and Settings are live in the app, with the rulings listed as "Rulings I made".

---

# Part B: the detail pages and inspection

Cut `redesign-stage5b` from main after Task 13. Same Global Constraints, stills under `stills/b-<task>/`.

### Task 14: The page shell, and the pages' contracts

**Files:**
- Create: `app/src/ui/os/page.ts`, `app/src/ui/page.css`, `test/os-page.test.ts`, `tools/fixtures/job-page-act-calls.json`, `tools/fixtures/district-act-calls.json`, `tools/fixtures/run-act-calls.json`
- Modify: `tools/ui-test-detail.ts` (record the job page's and run page's writes), `tools/ui-test-screens.ts` or wherever the district page is driven (record its writes), `tools/redesign-screens.ts` (add `job`, `firm`, `agent`, `repo`, `run`, `inspection`, each opened by its sample route)

**Interfaces:**
- Produces in `os/page.ts`:
  ```ts
  export interface PageOptions extends ScreenOptions { /** The page's own subject, locked while no row is: its floor, firm, agent or district. */ subject?: string }
  export interface OsPage extends OsScreen {
    trail: HTMLElement;
    setTrail(steps: Array<[string, string | null]>): void;
    /** The subject the page is about; null takes the lock off. */
    setSubject(at: string | null): void;
  }
  export function mountPage(parent: HTMLElement, name: string, o: PageOptions): OsPage;
  ```
  `mountPage` is `mountScreen` with a trail above the `h1` and the page's subject as the fallback target. The panel is wider, with the same width rule `detailSheet` has.
- The contracts, each with weights:

  | Page | Key | Call | Weight |
  | --- | --- | --- | --- |
  | Job | Withdraw (yes) | `POST /api/jobs/:id/withdraw` | decide |
  | Job | Repost | `POST /api/jobs/:id/repost` | spend, sum = value |
  | Job | Tier | `PATCH /api/jobs/:id {tier}` | spend |
  | Job | Scope and acceptance | `PATCH /api/jobs/:id {scope, acceptance}` | decide |
  | Job, Run | Stop the run | `POST /api/runs/:id/kill` | decide |
  | District | Connect, Disconnect, Market, Root | as Repos (Stage 4 Task 7) | decide |
  | District | Push mode | `PATCH {pushMode}` | grant, red only while on |
  | District | Resume | `POST .../resume` | spend |
  | District | Start an audit / Stop it | `POST .../audit`, `POST /api/audits/:id/kill` | spend / decide |
  | District | Accept, Dismiss, Propose again, Tier on a proposal | as Jobs (Stage 4 Task 5) | spend / decide / decide / spend |
  | District | Build an arena | `POST /api/school/arenas/:o/:n {kind}` | spend |
  | District | Grant, Decline, Take it back | as Task 10 | grant / decide / decide |
  | Firm, Agent, Inspection | none | GETs only | look |

- [ ] **Step 1:** Record the three fixtures on main's pages, adding planted steps for any write the scripts do not reach (spec over plan), and add the GET-only checks for the firm, agent and inspection pages. Run (GPU lock). Expected: PASS.
- [ ] **Step 2: Write the failing `os-page` tests:** with no row hovered or focused the lock is `subject`; hovering a row moves it; `setSubject(null)` with no rows gives no lock; the trail's steps are set as text.
- [ ] **Step 3: Implement** `mountPage`. Run `npm test` and typecheck. Expected: PASS. Shoot the before stills for the six pages into `stills/before-b/`.
- [ ] **Step 4: Commit** with the message "A page shell on the screens layer, and the detail pages' contracts pinned".

### Task 15: The firm and agent pages

**Files:**
- Modify: `app/src/ui/firm.ts`, `app/src/ui/agent.ts`, `app/src/ui/firms-words.ts` (page readouts added), `test/firms-words.test.ts`, `tools/ui-test-firms.ts`, `app/src/ui/market.css` (their rules, by selector; `.gauge` and `.silhouette` go once no page uses them)
- Create: `app/src/ui/firm-page.css`

**The pages:** each `mountPage`, `h1` the name, then `firmReadouts`, or the agent's model, tier and record. The firm's books as a ledger of rows (date, what, credits, running balance); its rounds and deals as rows; the reputation line as a hairline plate drawn only from two or more points. The agent's runs as rows; its genome and lineage behind Why. Signature: the balance instrument from Firms, full width at the head, so the page reads as the same firm. Subject: `firm:<id>` or `agent:<id>`.

- [ ] **Step 1:** Write the failing words tests for the new page readouts (no "NaN" or "null", the voice check). Update `ui-test-firms.ts` deliberately, keeping the balance-equality check across list, firm page and agent page and the 72 h bankrupt check. Run. Expected: FAIL.
- [ ] **Step 2: Rebuild** both pages. **Step 3: Run** `npm test`, typecheck and ui-test-firms (GPU lock). Expected: PASS, GET only.
- [ ] **Step 4: Rounds 1 to 3** under "Task 15". **Step 5: Commit** with the message "The firm and agent pages on the screens layer".

### Task 16: The job page

**Files:**
- Modify: `app/src/ui/job.ts`, `app/src/ui/jobs-words.ts` (page readouts), `test/jobs-words.test.ts`, `tools/ui-test-detail.ts`, `app/src/ui/market.css` (by selector; the bids table classes were shared with Jobs, so check)
- Create: `app/src/ui/job-page.css`

**The page:** `h1` the job's title (cleaned, as text), figures from `jobReadouts`. Signature: the job's life as one stage rail (posted, bidding, awarded, running, inspecting, shipping, done) with each stage's time, the Jobs pipeline rail's shape at the scale of one job. The bids as Jobs' ranked ladder, the issue body through the safe markdown renderer, the award behind Why, the runs as rows linking to the run page. Keys at Task 14's weights. Subject: `floor:<repo>#<floorId>`, else `repo:<repo>`.

- [ ] **Step 1:** Failing words tests (a job with no runs, a job with no floor) and the ui-test updated deliberately, keeping the hostile-title check. Run. Expected: FAIL.
- [ ] **Step 2: Rebuild.** **Step 3: Run** (GPU lock). Expected: PASS, writes deep-equal `job-page-act-calls.json`.
- [ ] **Step 4: Rounds 1 to 3** under "Task 16". **Step 5: Commit** with the message "The job page on the screens layer".

### Task 17: The repo page (district)

**Files:**
- Modify: `app/src/ui/repo.ts`, `app/src/ui/district-words.ts`, `test/district-words.test.ts`, its ui-test, `app/src/ui/screens.css` and `market.css` (by selector)
- Create: `app/src/ui/repo-page.css`

**The page:** `h1` the repo's short name, figures from `repoReadouts` (Stage 4). Signature: the tower as a floors `tickStrip` grown to full height down the page's edge, each floor a tick that names its job on hover, so the page reads as the district it pins. Its switches as Repos' aligned column (Push mode grant, red only while on), its proposals and audits as Jobs' grouped rows, its autonomy pairs through `grantsBlock` at Task 10's weights, the arena build as a spend key. Subject: `repo:<full>`; a floor row pins its floor.

- [ ] **Step 1:** Failing words tests and the ui-test updated deliberately, keeping the push refusal (stubbed 409 and engine reason) and the district autonomy checks. Run. Expected: FAIL.
- [ ] **Step 2: Rebuild.** **Step 3: Run** (GPU lock). Expected: PASS, writes deep-equal `district-act-calls.json`.
- [ ] **Step 4: Rounds 1 to 3** under "Task 17", with a push-on still planted in the scratch home (Stage 4 Task 8 minor). **Step 5: Commit** with the message "The repo page on the screens layer".

### Task 18: The run page and inspection in terminal mode

**Files:**
- Modify: `app/src/ui/run.ts`, `app/src/ui/inspection.ts`, `app/src/ui/os/terminal.ts` (only if a body needs a live append), `app/src/main.ts` (pass the city's `hold`), `tools/ui-test-detail.ts`, `app/src/ui/market.css` (by selector)

**The pages:** each a `mountPage` with its head (figures: stage, time, credits; or the verdict and its checks as a `tickStrip`), whose long reading opens in `createTerminal`: the run's log as the `Transcript`, the diff split by file, the inspection's check logs (`redactLog`, `cleanLog`) and its before and after shots. The terminal keeps its contract: the city holds still behind it, Escape and Close return focus, typing respects reduced motion. Stop the run is a decide key in the page head, never inside the terminal. Subject: the job's floor.

- [ ] **Step 1:** Update the ui-test deliberately, keeping the log's redaction checks and the live log append. Add: the terminal opens on Read the log, the city's frame count stands still while it is open, and Escape returns focus. Run. Expected: FAIL.
- [ ] **Step 2: Rebuild.** **Step 3: Run** (GPU lock). Expected: PASS, writes deep-equal `run-act-calls.json`, inspection GET only.
- [ ] **Step 4: Rounds 1 to 3** under "Task 18". **Step 5: Commit** with the message "Runs and inspections read in terminal mode".

### Task 19: The old faces leave every screen

**Files:**
- Modify: `app/src/ui/style.css`, `app/src/ui/inspector.ts` (the comment only, if the panel's type changes), `test/os-fonts.test.ts`

**Interfaces:**
- `--serif`, `--sans` and `--mono` in style.css point at Big Shoulders and Azeret Mono, so anything not rebuilt (the audit page, the city's inspector panel) takes the shell's faces. Neither is redesigned here.
- The `@font-face` rules for IBM Plex and Newsreader stay only while the city's canvas lettering (`app/src/city/*.ts`) names them, because the city's look is out of scope.

- [ ] **Step 1: Write the failing test** in `os-fonts`: no CSS file under `app/src/ui` other than style.css's `@font-face` block names "IBM Plex" or "Newsreader", and the three variables resolve to the shell faces.
- [ ] **Step 2: Implement** it. **Step 3: Run** `npm test`, then (GPU lock) the `-closed` stills of every screen against Part A's: the city's own lettering unchanged by eye, and the audit page and inspector panel legible at 4.5:1.
- [ ] **Step 4: Commit** with the message "IBM Plex and Newsreader leave the screens; the city keeps its own lettering".

### Task 20: The perf gate for Part B

As Task 12, for `job`, `firm`, `agent`, `repo` and `run` (the terminal open over a run page), with the same busy-machine ruling. Any screen still owed a quiet re-measure from Task 12 is measured here too. Commit with the message "Perf gate: the detail pages on the screens layer".

### Task 21: Final review and merge of Part B

As Task 13, for `redesign-stage5b`. The review adds two checks: no screen left on the old faces (Task 19's test), and every page's fixture deep-equal. The handoff entry closes Stage 5.

---

## After this plan

- The 3D net view, dropped into School's `[data-region="netview"]` box whole.
- The audit page's rebuild on `mountPage` (it takes the shell's faces in Task 19 but keeps its old layout).
- The city's inspector panel, if Connor wants it in the language.

## Signature elements

| Screen | Signature | Why it fits |
| --- | --- | --- |
| School | **The net map**: the seven nets round the master in the 3D view's reserved region, each net's labels as an arc, feeds in right angles to the master, his agreement at the centre | School is what the city learns; the map shows the nets feeding the master and holds the place the 3D view takes |
| Treasury | **The spend beam**: one beam for the period, models above and payers below, both summing to the same length, each payer locking its firm's quarter | Treasury is where the money goes; the beam shows the flow from what it ran on to who spent it |
| Settings | **The governor**: one usage-window scale with By day, By night and today's limit as marks and the hard stop as a bracket, the live reading run across it, and the autonomy pairs as the authority column under it, red only while a grant stands | Settings is the limits and the authority he gives; the governor shows every limit on one instrument and every grant in one column |
