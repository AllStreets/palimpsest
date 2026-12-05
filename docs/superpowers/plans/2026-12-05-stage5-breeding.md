# Stage 5: breeding operators and the nightly loop. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The school breeds its own adapters: merges (linear, TIES, DARE) and mutated retrains within one base, a cheap screen of each child against its parent, a sealed graduation race against the parent for screened children, pruning, a night plan written to the ledger before it runs, and a morning Brief line on which child beat its parent.

**Architecture:** The merge math lives in `trainer/breed.py` (numpy only, its own safetensors reader and writer), reached as the trainer command `merge_adapters`. The engine side is one new module, `engine/school/breeding.ts`: the planner (pure), the operators (merge child, mutant child through `trainLora`'s new `child` option), the screen (a Beagle race of child and parent on planted race and breeding tasks, parent runs kept in one screen voyage per arena so they are run once), pruning, and the report. `tick.ts` gains one breeding step after the night's LoRA and one report check before the gate; `graduateDue` races a screened child against its parent when no first-line adapter is due.

**Tech Stack:** TypeScript (node:test, tsx), Python 3 with numpy and mlx-lm 0.32.2, Beagle.

**Spec:** `docs/superpowers/specs/2026-12-03-breeding-firms-economy.md` (1.3, 1.4, 1.5, 1.8, Stage 5).

## Global Constraints

- Tonight (night `2026-12-05`) does exactly what it did before: no breeding step, no plan, no genome writes. Breeding starts on night `BREED.from = '2026-12-06'`.
- Crossing only within one base: parents of a merge share `base.id`; the trainer refuses tensors that do not line up.
- Mutation bounds (spec 1.4): lr in {1e-5, 3e-5, 1e-4}; rank in {8, 16, 32}; layers in {8, 16, all (-1)}; epochs in {1, 2, 3}; the data mix (the share of test-writing examples) in {as built, 0, 0.25, 0.5}. One or two genes change.
- Screen (spec 1.5): paired against the parent; passes when `lo > -0.05` and `diff > 0`. Only on planted arenas' race and breeding splits (synthetic bugs, never in any adapter's data), at most `BREED.screenTasks = 30` tasks.
- Graduate: as today, one sealed use per arena, `SEALED_USES` and `sealedArenas` untouched; a child races its first parent and graduates only when the paired interval sits above zero; generation 0 races the base. At most one race a night, before the train (tick order unchanged).
- Pruning: a child that fails its screen is retired; at most 12 living genomes and 3 per family; a line with no screened improvement over three generations is frozen (not bred from).
- Night budget: a step goes into the plan only when its estimate fits the minutes left in the window (spec 1.8 estimates until measured).
- Only bases the graduates' server can serve are bred (`BREEDABLE = ['a']` today): a child that cannot be raced is not made.
- A graduate is hired only by his grant, as today.
- No em dashes, "--" or emojis in screen text.

## Review Focus

- A bred child's paused LoRA must not change which base the rotation picks or be resumed by the first line's `trainLora(now)`: `baseStates` and the first-line path ignore bred runs.
- `trainedAdapter()` with no id must never offer a bred child to the first-line graduation (it would race an unscreened child against the base).
- A merge of adapters with different ranks, scales or key sets: the scales fold into the weights; key or shape mismatch is refused.
- A gen-0 genome whose LoRA failed later (A's `g-329dff…` points at the NaN `lora-66f6304a`) must not be bred from: adoption marks it failed and adopts the trained `lora-5ac98074`.
- The report is written even when the window closes mid-step (the tick writes it outside the gate).

---

### Task 1: `merge_adapters` in the trainer

**Files:** Create `trainer/breed.py`; modify `trainer/school.py` (COMMANDS, `lora_train` takes `lora_parameters`); test `trainer/test_school.py`.

**Interfaces:** request `{cmd: 'merge_adapters', parents: [{dir, weight}], method: 'linear'|'ties'|'dare', density?: float, seed?: int, rank?: int, out: dir}` answers `{rank, modules, method, sha256, seconds}`; writes `out/adapters.safetensors` and `out/adapter_config.json` (first parent's, `lora_parameters.rank` set). Progress lines `{step, of}` per module; stops between modules on SIGTERM.

- [ ] Tests: linear merge reproduces `w1·ΔW1 + w2·ΔW2` exactly at rank r1+r2; TIES and DARE give the dense result's best rank-r factorisation (exact when the merged update is rank r); TIES keeps only sign-agreeing entries; DARE with density 1 equals the linear average; mismatched keys or shapes are refused; scales that differ are folded; `lora_parameters` sets the rank of a train (argument check only).
- [ ] Implement; run `npm run test:trainer`; commit.

### Task 2: genome fields, rules, ledger kinds

**Files:** `shared/types.ts` (recipe `testsShare?`, `warmFrom?`; screen `tasks?`, `parent?`, `passed?`; `Graduate.against?`; `LoraEvaluation.against?`; ledger kinds `breeding.planned`, `breeding.reported`), `shared/school-rules.ts` (`BREED`), `engine/market/replay.ts` (no-op cases).

### Task 3: mutation and the planner (pure)

**Files:** `engine/school/breeding.ts`; test `test/school-breeding.test.ts`.

**Interfaces:** `mutate(parent: GenomeV2, seed: number): { genes: string[]; adapter; recipe }`; `planNight(input: PlanInput): NightPlan` where `PlanInput = { night, now, windowEnd, genomes, runs, screened }` and `NightPlan = { night, base, at, minutes: { left, planned }, steps: PlanStep[], skipped: string[] }`.

- [ ] Tests: genes stay in bounds and one or two change; same seed same child; no plan before `BREED.from`; merges only with two trained living genomes on one base; steps clipped to the window; frozen line not bred.

### Task 4: the operators

**Files:** `engine/school/lora.ts` (`trainLora(now, { child })`, `LoraRun.bred`, first-line filters, `trainedAdapter()` first line only, `mergeAdapters`), `engine/school/rotation.ts` (`baseStates` ignores bred runs), `engine/school/breeding.ts` (`adoptRuns`, `breedMerge`, `breedMutant`).

- [ ] Tests: a mutant trains on its parent's data copy with its lr, layers, epochs and rank (`lora_parameters`), warm-started from the parent when rank and layers match; a merge child is a trained run with the parents' common sealed arenas; rotation and the first line ignore bred runs.

### Task 5: the screen, graduation against the parent, pruning

**Files:** `engine/school/breeding.ts` (`screen`, `prune`), `engine/school/lora.ts` (`evaluate` with an `against` adapter, `graduateDue` picks a screened child).

- [ ] Tests (fake Beagle): screen pairs child and parent per task; pass rule; parent runs reused across screens; graduation races the parent adapter, never the base, and records `against`; prune retires failed screens and caps.

### Task 6: the nightly loop and the Brief

**Files:** `engine/school/tick.ts` (breeding step after the LoRA, report before the gate), `engine/school/breeding.ts` (`breedNight`, `reportDue`), `engine/brief.ts` (a note from `breeding.reported`).

- [ ] Tests: tonight's night runs no breeding step; the plan is recorded before the first step; the report says which child beat its parent and by how much, or that none did; the Brief shows it.

### As built (Dec 5), and the decisions the spec left open

- A mutant trains on its parent's own copy of the data (mixed by its gene), not a fresh build: the parent's held-out sealed splits then stay held out exactly, and a screen compares a gene change, not a data change. The spec's "newest data" retrain is the first line's (`trainLora(now)`), unchanged.
- The data mix gene is the share of test-writing examples. It is offered only when the parent's data holds both kinds (`dataMixable`); lora-5ac98074's Dec 4 data holds none, so its children never draw it.
- A linear cross is exact at the summed rank; TIES and DARE are factored back to the parents' largest rank. On two real rank-8 checkpoints of lora-5ac98074, the TIES update lost about 31% of its norm to that factoring, and still 30% at rank 16 (its trim makes it high rank), so the rank was kept; DARE's child sat 5.6% from the linear average. Measured: linear 0.2 s and 0.3 GB, TIES 124 s and 4.2 GB, DARE 42 s and 2.9 GB peak, 112 modules.
- The screen reuses a parent's runs: one Beagle voyage per arena and task set (`<school>/ctl/screens.json`), generation 0, so a parent races the screen tasks once.
- A dry plan on a copy of the live database (Dec 5): night 2026-12-06 at 02:15 adopts lora-5ac98074 as "Qwen2.5 Coder 7B gen 0, lora-5ac98074", marks A's NaN generation 0 failed, and plans one mutant (2 epochs, 47 minutes); its screen (180 minutes, parent not yet raced) does not fit and goes first on the next night with room.

### Task 7: ship

- [ ] Full `npm test` and `npm run test:trainer`; README count; rebase; push.
