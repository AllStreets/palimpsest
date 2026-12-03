# Stage 3: bases, genomes and lineage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three more bases (B, C, D) on disk with manifests, genome v2 records and a lineage table with their ledger kinds, Mistral's tool-call parser, a nightly scheduler that rotates bases, and a family tree on the agent page.

**Architecture:** `shared/bases.ts` pins each base (repo, revision sha, licence, maxSeq, tool format). `engine/school/bases.ts` downloads a base through lora.ts's fenced `fetchModel` (the same `download_base` as base A) into `school/lora/bases/<id>` and writes `manifest.json`. `engine/school/genomes.ts` keeps genome v2 JSON in `genomes` and parent edges in `lineage`, both written only beside a `genome.*` ledger entry so replay rebuilds them. `engine/school/rotation.ts` picks the night's base; `trainLora(now, { base })` trains it, base A's path unchanged.

**Tech Stack:** TypeScript (node:test, tsx), node:sqlite, Python trainer (mlx_lm 0.32.2, huggingface_hub).

**Spec:** `docs/superpowers/specs/2026-12-03-breeding-firms-economy.md` (sections 1.2, 1.3, Stage 3).

## Global Constraints

- Base A stays at `school/lora/base`, trains with `LORA` exactly as today, and is the only base trained on the night of Dec 3 to 4 (night id `2026-12-03`); rotation starts with night `2026-12-04`.
- Licences: Apache 2.0 and MIT only, recorded in the manifest.
- Downloads: pinned 40-hex revision, `HF_TOKEN` empty, Hugging Face hosts only through the per-download egress proxy, one download at a time (the download profile file `trainer-download.sb` is shared).
- C trains at maxSeq 4096. Before a heavy base (B, C) trains: unload Ollama's models with `keep_alive: 0` only when no local run is live; then 20 GB of free memory or the night waits. The existing heavy gate (20 GB free disk) still applies to all.
- Only base A adapters are served or raced until Stage 5 (`trainedAdapter` offers A runs alone).
- Screen text: no em dashes, no "--", no emojis; untrusted text by textContent only.
- Training on Claude transcripts stays excluded.

## Review Focus

- Two base downloads at once: the second must wait, not clobber the first's sandbox profile (it failed live on Dec 3 with EPERM). Test: two `downloadBaseOf` calls spawn one after the other.
- A non-A run newest in `loraRuns()`: base A's train must still find A's own latest run, and `trainedAdapter()` must never offer a B adapter to be served on A's base.
- A Devstral reply with `[TOOL_CALLS]` in either Mistral form (v11 `name[ARGS]{...}`, older JSON list) and with text before it; malformed calls stay as text.
- A base whose manifest is missing (download cut off) is not on disk and never chosen by the scheduler.
- A replayed ledger rebuilds `genomes` and `lineage` exactly (`verifyReplay` has no diffs).

---

### Task 1: Pinned revision in `download_base` (trainer)

**Files:** Modify `trainer/school.py` (`download_base`); Test `trainer/test_school.py` (`DownloadBase`).

- [x] Test `test_download_base_pins_a_revision_and_refuses_one_that_is_not_a_sha`: `revision: "main"` raises ValueError; a 40-hex revision is passed to `snapshot_download(revision=...)` and echoed in the reply.
- [x] Implement: `SHA = re.compile(r"^[0-9a-f]{40}$")`; no revision keeps today's call exactly.

### Task 2: Base catalog, manifests and serial downloads

**Files:** Create `shared/bases.ts`, `engine/school/bases.ts`, `tools/download-bases.ts`; Modify `engine/school/lora.ts` (extract `fetchModel`); Test `test/school-bases.test.ts`.

**Interfaces:** `BASES`, `baseSpec(id)`, `BaseId = 'a'|'b'|'c'|'d'`, `ROTATION`; `baseDir(id)`, `readManifest(id)`, `writeManifest(id, now?)`, `baseOnDisk(id)`, `downloadBaseOf(id, { record? })`, `recordBases()`, `basesView()`; `fetchModel({ repo, revision, dir }, onKill)`.

- [ ] Tests: catalog pins (B, C, D each a 40-hex revision, licence apache-2.0 or mit, C maxSeq 4096); `writeManifest` lists regular files with sha256 and the tokenizer hash, skips dot files; `downloadBaseOf('b')` with a fake spawner sends `revision` and `dir` = `school/lora/bases/b`, writes the manifest and records `base.downloaded` once; two downloads run one after the other; `recordBases()` records a manifest found on disk once.
- [ ] Ledger kinds: `base.downloaded`, `genome.bred`, `genome.screened`, `genome.raced`, `genome.graduated`, `genome.retired`.

### Task 3: Genomes and lineage

**Files:** Create `engine/school/genomes.ts`; Modify `engine/db.ts` (tables), `engine/market/replay.ts`, `shared/types.ts` (`GenomeV2`, `Agent.lineage.genomeId?`); Test `test/school-genomes.test.ts`.

**Interfaces:** `genomeId(g)` (sha256 of the canonical genome without `id`, first 16 hex, prefixed `g-`); `breed(g, how, now)` records `genome.bred { genome, edges }`; `updateGenome(id, kind, patch)` records `genome.screened|raced|graduated|retired { genome }`; `listGenomes()`, `lineageEdges()`, `familyTree()`; `seedGenerationZero(now)` makes one gen-0 genome per base on disk that has none (`adapter: null` until trained, `status: 'planned'`, recipe from the base's maxSeq and `LORA`, `adapterPath` the folder its first LoRA will use), parent edge from `base:<id>` with how `train`.

- [ ] Tests: id is stable and changes with any field; breed writes both tables and the ledger; replay of the ledger equals the tables; gen-0 is seeded once per base on disk and not for a base without a manifest.

### Task 4: Mistral's tool calls in `mlx.ts`

**Files:** Modify `engine/market/mlx.ts` (`readReply`); Test `test/mlx-mistral.test.ts`.

- [ ] Tests: `[TOOL_CALLS]read_file[ARGS]{"path":"a"}` gives one call; two calls in a row give two; `[TOOL_CALLS][{"name":"x","arguments":{}}]` gives one; text before it is kept; a malformed one stays text; `</s>` is trimmed; Qwen tags still read.

### Task 5: The nightly base rotation

**Files:** Create `engine/school/rotation.ts`; Modify `engine/school/lora.ts` (`trainLora(now, { base })`, `loraArgs` takes `model` and `maxSeq`, runs carry `baseId`, `trainedAdapter` A only), `engine/school/tick.ts` (the LoRA step asks `nightBase`); Test `test/school-rotation.test.ts`.

**Interfaces:** `nightBase(night, runs, onDisk): BaseId`; `prepareHeavy(base): Promise<string|null>` (null when it may train; unloads Ollama when no local run is live; reads `vm_stat` for 20 GB free memory).

- [ ] Tests: night `2026-12-03` is always `a`; from `2026-12-04` an unfinished run's base first, then the first base in `ROTATION` on disk with no run, else `a`; a base without its manifest is never chosen; `prepareHeavy` never unloads while a local run is live; unloads each loaded model with `keep_alive: 0`; refuses under 20 GB; `loraArgs` for C carries `--max-seq-length 4096` and its own model dir; A's argv is byte-identical to today's.

### Task 6: Routes and the family tree

**Files:** Modify `engine/school/api.ts` (`GET` school view gains `bases` and `lineage`; `POST /api/school/bases/:id/download`), `app/src/api.ts`, the agent page (`app/src/ui/...agent...`) and the school settings; Test `test/school-routes.test.ts`, UI test.

- [ ] Tests: the download route answers 202 and is the only caller of `downloadBaseOf`; the view lists bases with licence and revision and the lineage with parents and recipes; the agent page renders the family tree by textContent.
