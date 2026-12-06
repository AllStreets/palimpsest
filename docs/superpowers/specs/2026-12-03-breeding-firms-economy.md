# Breeding local agents, organic firms and a better economy: design

Date: 2026-12-03. Status: draft for Connor's review. Covers items G, H and I of `docs/superpowers/plans/2026-12-02-connor-asks-evening.md`.
Builds on: the design spec (`2026-11-08-palimpsest-design.md`, sections 7.2 to 7.3 and 9), the two-week engine plan (`docs/superpowers/plans/2026-12-02-two-week-engine.md`), `engine/school/`, `engine/market/`, `trainer/`, and Beagle (`~/Downloads/beagle`).

His words, which this design answers to:

- "train and breed more intelligent local agents. I don't want to just take other local models and definitely not cloud models as the basis ... I want other source models that we've locally downloaded ... continually retrained through our nets, through our data, through jobs to breed and create new agents."
- "firms organically created".
- "a better economy where pricing is better and the cost is better estimated."

## 0. Where it stands tonight (read from the live database, Dec 2 to 3)

**The workers.** Thirteen agents in five firms, two of them bankrupt (Ashlar & Vane, Quickset). Balances: Meridian 333, Sparrow 179, Kiln 27. Every working agent is either a Claude model or an off-the-shelf Ollama model used as it is (Oskar and Bruno on qwen3-coder 30B-A3B, Wren on qwen2.5-coder 7B, Juno on qwen3 1.7B). No graduate exists yet (`graduates` is empty).

**Who does the work.** Runs by model and outcome, all time:

| Model | Merged | Failed or closed | Mean credits per finished run |
|---|---|---|---|
| Claude Sonnet, low tier | 29 | 10 | 6.9 |
| Claude Sonnet, normal tier | 31 | 20 | 6.3 |
| qwen3-coder 30B-A3B (Ollama) | 1 | 4 | 0.9 to 1.4 |
| gpt-oss 20B | 0 | 3 | 0.2 |
| qwen2.5-coder 7B | 0 | 3 | 0.01 |
| qwen3 1.7B | 0 | 2 | 0.04 |

On the one built arena (56 planted bugs in Palimpsest itself), the seeded local agents scored 0 to 9% in the Nov 21 voyage, which is still paused at generation 2 of 4.

**The market since the counteroffer (Dec 2).** 138 rounds on Dec 2, 35 awarded, 6 with counteroffers, 14 held by the budget. Sabine Okoro won 87 of the 106 awards since Nov 25. Prices are converging down: low-tier awards moved from 12 to 14 credits in the morning to 6.5 to 9 by midnight, against a Sonnet run cost of about 7. Every job carries its tier's default value (20, 60 or 150); none has been set by hand.

**Two findings that shape this design.**

1. **Tier does not predict cost.** A Sonnet run costs about the same on a low job (6.9) as on a normal one (6.3), while the values differ threefold. Cost varies more by repo (ONEXUS-Agents 4.6, SMADP 8.5) and by model (local runs cost a sixth of Sonnet's) than by tier.
2. **The award ignores what a failure costs the city.** At 23:50 Juno Pike (qwen3 1.7B, 0 of 1 low runs) won a low job at 1 credit with a calibrated 0.5 chance: EV 0.5 x 20 - 1 = 9.0, against Sabine at 6.5 credits and 0.77, EV 8.9. A failed attempt spends one of the job's two attempts, a review and the reviewer's pay, and none of that is in the EV.

**The nets.** Triage is trusted. The cost appraiser (`appraiser-cost`, log1p credits) has a held-out MAE of 0.57 against a baseline of 0.49 on 19 rows: worse than predicting the mean. The pass appraiser ties its baseline. Durability beats its baseline but has only 8 market rows held out.

**The LoRA.** The base is `mlx-community/Qwen2.5-Coder-7B-Instruct-4bit` (4.0 GB on disk). It trains tonight in the 01:00 to 06:00 window on about 109 examples at maxSeq 8192, batch 1, lr 1e-5, 16 layers, 600 iterations. Three things about it matter for what follows:

- **Train and serve do not match.** The examples are in the Beagle arena's protocol (`{"action":"read_file"}`, then one `answer` with all edits, no test run). In the market a graduate works through `toolloop.ts` with OpenAI-style tool calls (`list_files`, `read_file`, `edit_file`, `write_file`, `search`, `run`, `finish`). It is trained on a dialect it will not speak at work.
- **600 iterations at batch 1 over about 98 training examples is about six epochs.** On data this small that risks memorising the examples. mlx-lm saves every 50 steps, but nothing picks the checkpoint with the best validation loss.
- **The sealed race has little statistical power.** Graduation is judged on the one arena's 12 sealed tasks. A paired interval over 12 pass or fail tasks is roughly plus or minus 25 points, so only a very large gain can show. The arena also allows 10 sealed uses in total, and breeding would use them up within a week.

**The data is mostly Claude's already.** In the mirrors, 661 of 706 Palimpsest commits and 446 of 471 F1PixelCup commits carry a `Co-Authored-By: Claude` trailer (SMADP 325 of 3201, crucible 20 of 111). The "verified changes" the LoRA learns from are therefore largely code that Claude wrote and Connor kept. Section 1.6 deals with this.

**The machine.** 64 GB M5 Pro, 160 GB of disk free. The Hugging Face cache holds no coding models; Ollama holds qwen3-coder 30B-A3B (18 GB), gpt-oss 20B (13 GB), qwen2.5-coder 7B, llama3.1 8B, qwen3 1.7B and others. The training gate needs 20 GB free and the window is 01:00 to 06:00.

---

## 1. Breeding local agents

### 1.1 The principle

Every new agent the school makes has open weights that were **downloaded once and then changed only here**: by adapters trained on the city's own data, by merging those adapters, and by selection on sealed races and the market's records. The seeded Ollama agents stay as the **control group**, so each generation is measured against "a local model used as it is". No new off-the-shelf hire is made. As bred agents earn records, they replace the controls in the firms.

### 1.2 Which bases to download (MLX, 4-bit)

The bases come from several families, because adapters can only be crossed within one base (1.4). Diversity between families comes from data and distillation, not from merging.

| # | Base (mlx-community 4-bit) | Params | Disk and serve RAM | Licence | Why |
|---|---|---|---|---|---|
| A | Qwen2.5-Coder-7B-Instruct (on disk) | 7B dense | 4.3 GB | Apache 2.0 | The current line. Fast to train: the workhorse for many cheap generations. |
| B | Qwen2.5-Coder-14B-Instruct | 14B dense | about 8.5 GB | Apache 2.0 | Same tokenizer and template as A, so data and parsers carry over. A clear step up in code quality at about twice A's training time. |
| C | Devstral Small (Mistral, 24B) | 24B dense | about 13 to 14 GB | Apache 2.0 | Trained by Mistral for agentic software work with tool calls. The strongest small model for what the market asks. A different family, tokenizer and tool-call format. |
| D | Seed-Coder-8B-Instruct (ByteDance) | 8B dense | about 4.6 GB | MIT | A third family at A's cost, so a "fast line" exists outside Qwen. |
| E (later) | Qwen3-Coder-30B-A3B-Instruct | 30B MoE, 3B active | about 17 GB | Apache 2.0 | Already Oskar's base in Ollama. Fast at inference because only 3B parameters are active, which suits long tool loops. LoRA on MoE in mlx-lm is newer and less tested, so it comes after A to D work. |
| F (later, small) | Qwen2.5-Coder-1.5B-Instruct (bf16) | 1.5B | about 3 GB | Apache 2.0 | The only size where a **full** fine-tune fits in 64 GB alongside the city (1.5). |

Left out:
- **Gemma 3:** its licence is not open-source.
- **Llama 3.x 8B:** weak at code and under the Llama licence.
- **gpt-oss-20B:** strong at reasoning, but its MXFP4 weights and harmony format make adapter training on MLX awkward. It stays an Ollama control.
- **OLMo (AI2):** fully open, data included, and the purest choice if "open" ever has to mean open data too. It is weaker at code. It is an option, not a recommendation.

**Disk budget.** A to D come to about 31 GB, and E adds 17 GB. Adapters are 10 to 60 MB each. With A to D the school holds under 40 GB, against 160 GB free.

**Memory while training** (estimates, to be measured on the first night of each base; the batch-1 peak at 8192 has not been measured for A either):
- A or D at 8192: about 12 to 18 GB.
- B at 8192: about 20 to 26 GB.
- C at 4096: about 24 to 30 GB, and at 8192 possibly over 35 GB.
- Rule: C trains at maxSeq 4096 until a measured peak allows more.
- The 20 GB free gate still applies, so a night with Oskar's 18 GB qwen3-coder loaded in Ollama will refuse C. The scheduler unloads Ollama's models (`keep_alive 0`) before a heavy train, only when no local run is live.

**Serving.** One mlx server at a time, as today. Each family needs its own tool-call parser in `mlx.ts`: Qwen's `<tool_call>` tags are read today, and Devstral uses Mistral's `[TOOL_CALLS]` format.

**Verify before download.** Confirm each exact `mlx-community/...` repo id and its licence on the model card at download time. The download stays a click by Connor, through the existing egress-fenced `download_base`, and the base manifest (1.3) records the repo, revision sha and licence.

### 1.3 What a genome is

Today's genome (`shared/types.ts` `Genome`, Beagle's `src/genome.ts`) is a prompt design: model, instructions, tools, workflow shape and worked examples. A bred agent also needs its weights and how they were made. Genome v2 keeps every v1 field and adds three parts:

```
Genome v2 {
  id                         // content hash of everything below; never reused
  name, generation, parents[]   // as v1; parents are genome ids
  base:    { family, repo, revision, params, licence, tokenizerHash }   // the downloaded model, pinned
  adapter: null | {
             id, method: 'lora' | 'dora',
             rank, scale, layers, targetModules,
             file, sha256,
             made: { kind: 'trained' | 'merged' | 'fused',
                     recipeId?, merge?: { method: 'linear' | 'ties' | 'dare', parents[], weights[], density? } }
           }
  recipe:  null | {           // how a trained adapter was trained
             dataMix: { verified: w, selfPass: w, arenaTrace: w, ... },   // shares by source (1.6)
             repoWeights: { repo: w },      // optional tilt toward some repos
             format: 'toolloop' | 'arena',  // the protocol the examples are written in
             epochs, lr, maxSeq, seed, dataHash
           }
  traits:  { instructions, tools, workflow, memory, maxTurns, temperature }   // v1's prompt genome, plus serving knobs
}
```

**Where they are kept.**
- A `genomes` table holds the JSON keyed by id, and a `lineage` table holds the edges (child, parent, how).
- Ledger kinds: `genome.bred`, `genome.screened`, `genome.raced`, `genome.graduated`, `genome.retired`.
- `Agent.lineage` keeps its shape and gains `genomeId`.
- A graduate row points at its genome, not only at a LoRA id.
- Beagle's prompt-only genomes are v2 genomes with `adapter: null`, so a voyage's champion and a LoRA graduate share one family tree.

### 1.4 How new agents are bred

There are four operators. Each child records which one made it and why.

**1. Train (from data).**
- A new adapter on a base, from a recipe.
- Generation 0 of each family is one adapter on the current verified set.
- Later generations retrain from the parent's adapter (warm start) on the newest data. This is the "continually retrained" path.

**2. Mutate.**
- A child changes one or two recipe or trait genes from its parent:
  - lr (1e-5, 3e-5, 1e-4);
  - rank (8, 16, 32);
  - layers (8, 16, all);
  - epochs (1 to 3);
  - the data mix shares;
  - repo weights;
  - lora or dora;
  - temperature;
  - workflow shape;
  - worked examples;
  - instructions, edited by the designer.
- Today's lr of 1e-5 is mlx-lm's default and on the cautious side for LoRA. Mutation should find out whether 3e-5 or 1e-4 does better rather than assume it.

**3. Cross (merge two or three parents of the same base).**
- *Linear:* stack the parents' LoRA factors (A = [A1; A2], B = [B1 B2], each scaled by its weight). This gives exactly w1·ΔW1 + w2·ΔW2 at rank r1 + r2, cheaply and losslessly.
- *TIES or DARE:* these work on the dense update ΔW = B·A of each adapted matrix:
  - DARE drops a random share p of each parent's ΔW entries and rescales the rest by 1/(1 - p);
  - TIES trims each ΔW to its top-k magnitudes, elects a sign per entry and averages only the entries that agree;
  - the result is factored back to rank r by truncated SVD.
- For a 7B model with 16 adapted layers this is a few minutes on CPU and a few GB of RAM. It is written in `trainer/` as a new `merge_adapters` command and fenced like every trainer command.
- Merging is never done across families, or across sizes within a family. The tensors do not line up, so it would be meaningless.
- A merge is never fused into the 4-bit base for serving. It stays an adapter, so the base on disk stays one shared file.

**4. Distil across families.**
- A strong lineage in one family cannot be merged into another, but its **passing trajectories** can become training data for the other.
- For example, Devstral children solve breeding tasks, and those passing traces enter the data mix of a Qwen 7B child.
- This is how lines of different families "cross". It is all local: teacher and student are both bred here.

**The designer.** Beagle's designer (a Claude model) can keep proposing trait changes (instructions, workflow). It edits prompts, not weights, so the basis stays open. To be fully local, a later stage gives the designer role to the best local lineage (section 4, Stage 9).

### 1.5 Selection

| Stage | On what | Cost | Decides |
|---|---|---|---|
| Screen | The race split of every arena, plus the breeding split's tasks the child's data never saw | Minutes per task | Which children may go on. Paired against the parent; a child must not be worse (`lo > -0.05`) and must be better on the point estimate. |
| Graduate | The sealed splits, one sealed use per arena | About 2 hours per race | Whether a child becomes hireable. As today: the paired interval against its **parent** (not only the raw base) must sit above zero. Generation 0 races the base. |
| Work | The market's own record on the sheltered lane, then the open lanes | Real jobs | Whether its lineage keeps breeding. Smoothed pass rate, durability, credits per merge, and calibration of its stated confidence. |

**Fitness for breeding** is the market record when a genome has at least 5 finished runs, and the screen score before that. A lineage's standing is its best living genome's fitness.

**Pruning.**
- A lineage with no screened improvement over three generations is frozen. Its adapters are archived, and only the best one is kept on disk.
- Breeding stays concentrated: at most 3 living lines per family and 12 living genomes in all.

**Statistical power is the binding constraint, not compute.**
- With 11 race and 12 sealed tasks, most real gains cannot be seen.
- Before breeding means anything, the school needs planted arenas on at least four more repos with test commands (SMADP, ONEXUS-Agents, crucible, F1PixelCup and beagle are candidates), plus past-change arenas, to reach at least 150 race tasks and at least 60 sealed.
- Sealed uses stay at 10 per arena. With five arenas that is 50 graduations before a rebuild, which is enough because only screened children are raced.

**Evaluate in the harness it will work in.** The graduation race moves to a toolloop runner: the same tools, turn caps and sandbox the market uses, graded by the arena's tests. The Beagle protocol stays only for prompt-only voyages.

### 1.6 The data, and the line on "cloud as basis"

Each source, how it is shaped, what it is allowed for, and the recommendation:

**A. Verified changes** (his repos' merged PRs and commits that survived 30 days, plus city merges)
- Shape: the change rewritten as a toolloop trajectory: `list_files` and `read_file` of the files it touched, `edit_file` or `write_file` per hunk, `run` of the repo's test command (the result recorded at verification), `finish`.
- Allowed? Yes, as the base of the data. Most of it was written with Claude Code, but it is **his kept code, judged by his merge, his tests and 30 days of survival**. The model learns his repos, not Claude's behaviour.

**B. Self-generated passes** (local genomes' own runs that passed: breeding-split arena tasks, sheltered-lane merges)
- Shape: the actual trajectory, as it ran.
- Allowed? Yes, and it should grow to dominate. This is expert iteration (rejection sampling): the line learns from its own successes as judged by tests. It is the most honest form of "breeding through jobs".

**C. Arena traces of other local lineages**
- Shape: as B.
- Allowed? Yes. This is cross-family distillation (operator 4).

**D. Claude's run transcripts** (plans, tool calls and reasoning of Sabine and the other Claude workers)
- Shape: full trajectories.
- Allowed? **No, by default.** This is distillation of Claude's behaviour: the closest thing to "cloud as basis" short of using Claude's weights. Anthropic's consumer terms also restrict using outputs to develop or train AI models, and the design spec makes breaking Anthropic's terms an anti-goal (section 4). Only Connor can reopen this, after reading the current terms himself.

**E. His decisions, reviews, refusals and pass/fail pairs**
- Shape: preference pairs (the same task, a passing and a failing local trajectory).
- Allowed? Yes, later, for DPO (Stage 9).

**The honest middle case is A.** Code Claude wrote is also Claude output, and the terms' wording may reach it. The recommendation:
- treat A as acceptable, since it is his own codebase, already in the LoRA set Phase 4 approved, and filtered by outcome rather than copied as behaviour;
- weight A down as B grows: verified 0.7 and self-passes 0.3 at the start, reaching 0.4 and 0.6 once B holds 300 examples;
- show the mix on each genome, so the provenance of every agent is visible.

**This is Connor's decision.** The spec flags it and does not settle it.

### 1.7 LoRA, DoRA or a full fine-tune

**LoRA (and DoRA) for every base from 7B up.**
- A full fine-tune of a 7B model in bf16 needs about 14 GB for the weights, 14 GB for the gradients and 56 GB for Adam's state. That does not fit in 64 GB, let alone beside the city.
- QLoRA-style adapters on the 4-bit base are the only way to train 7B to 24B models here, and on about 100 to 1,000 examples they are also the right tool. A full fine-tune would overfit worse.

**A full fine-tune only for a small specialist (base F, 1.5B):**
- once there are at least 1,000 examples of one narrow kind of work (for example dependency patch bumps, or test-only jobs);
- at about 25 to 35 GB peak, in a window with the city idle.

A small model fully tuned on a narrow lane can beat a big general model on that lane, and it is the one place "our own model" stops meaning "an adapter on someone's model". It is worth trying in January, not before Dec 14.

**Fixes to the current trainer** (Stage 2):
- iterations = min(600, 3 x training examples);
- validation loss read at each save;
- the adapter served is the checkpoint with the lowest validation loss, not the last one.

### 1.8 Compute per night

The window is 01:00 to 06:00: 300 minutes, behind the gate. These are estimates for an M5 Pro, to be replaced by measurements after night one (tokens per second and peak memory are logged per train).

| Work | Minutes |
|---|---|
| Nets | 5 |
| One trained adapter on A or D (about 1.5M tokens at about 400 to 600 tok/s) | 50 to 70 |
| or one on B | 100 to 140 |
| or one on C at 4096 | 150 to 200 |
| Merges (linear, TIES, DARE), three children | 15 |
| Screening one 7B child on 30 race tasks (about 3 minutes each, prefill-bound tool loops) | about 90 |
| One sealed graduation race (child and parent on about 12 tasks across arenas) | about 90 to 120 |

**A realistic night** trains one adapter, makes two or three merges, screens two children, and races at most one for graduation. That is about one generation per family every two to three nights, so **three to four generations on line A by Dec 14** and fewer on B and C.

**Levers, each Connor's call:**
- **Widen the window during the away week** (Dec 10 to 14). When he is away and the Mac is on power and idle, the gate could run 22:00 to 08:00 plus idle daytime hours, which gives about three times the compute.
- **Pause local market work at night.** Ollama's control agents compete for the same GPU and RAM.

**Claude credits.** The designer's calls stay under the existing `claudeCreditsPerDay: 30` school cap. Everything else in breeding is local and costs only local credits, charged to the city as `school` rows.

### 1.9 What to expect, honestly

**What it does well.** A 7B to 14B coder adapted on about 100 to 1,000 of his changes learns:
- his repos' conventions and file layout;
- the tool protocol;
- small, local edits.

**What it does not gain.** Much in multi-step reasoning. 100 examples teach form, not intelligence.

Public agentic benchmarks put the 7B and 8B coders well under 20% on real repository issues, while Devstral-class 24B models and Qwen3-Coder-30B-A3B reach about half of SWE-bench Verified with a good harness. The city's own numbers agree: qwen3-coder 30B merged 1 of 5 real jobs, and the 7B, 1.7B and 20B models merged none.

| Lane | What to expect by Dec 14 | Later, once self-distillation runs |
|---|---|---|
| Test-only low jobs (the sheltered lane) | A 7B or 14B graduate at 20 to 40% passing | 40 to 60% |
| Dependency patch and minor bumps (mechanical: run the package manager, keep the lockfile clean) | The most promising local lane: 30 to 60% with C or E | |
| Normal-tier bug fixes | Under 15% for 7B and 14B; 20 to 35% for a C-line graduate | |
| High tier and UI | Claude's for the foreseeable future | |

**The two-week plan's local goal** (a local graduate merges at least 3 kept changes) is reachable, most likely through the sheltered lane and dependency jobs.

**"More intelligent over generations" is real but slow.** Expect a few points per generation, often within noise, until the arenas are large enough to see them. The design reports every claim with its interval, as the Institute already does.

---

## 2. Organic firm creation

### 2.1 How a firm is founded

The treasury's `dailyTick` checks two kinds of founding. At most **one founding happens per 7 days**.

**Spin-off (from success).**
- The candidate is a school-lineage agent working in a firm, with:
  - at least 5 finished market runs on a tier;
  - a smoothed pass rate there of at least 0.5;
  - no clawback in its last 10 merges;
  - its lineage holding at least 2 graduated genomes.
- Its parent firm must hold at least 250 credits.
- The agent leaves to found its own firm and takes its lineage's breeding rights with it: the new firm gets first refusal on the lineage's next graduates for 7 days, reusing `firstRefusal`.
- Its tower moves to the new quarter.

**Charter (from unmet demand).**
- The demand signal is one of these, over the trailing 7 days:
  - at least 6 jobs of one kind (tier x repo, or tier x source such as `dependency`) ended a round with no award after at least 3 rounds;
  - or one agent took over 60% of the awards on a tier, so there is no competition.
- The best screened, unhired school genome whose screen covers that kind is chartered as a firm's founder.
- **The founder of a charter must be school-lineage.** A charter never founds a Claude firm, so organic growth is growth of the bred population, and Claude hires stay what they are today: city grants into existing firms, decided by Connor.

### 2.2 Capital that is not invented

**How money works today.**
- The city issues money only by paying for work: advances and pay, against prices at or under values Connor set.
- It takes money back through hire fees, tower sales and commissions.
- A founding must not add a new issue.

**The two sources:**

1. **The parent's investment** (spin-off). The parent transfers 100 to 150 credits: `credits.moved`, kind `invest`.
   - In return it receives `dividend` rows of 20% of the child's pay until it has 1.5 times its stake back. Then the stake is settled.
   - If the child goes bankrupt, the stake is lost.
2. **The city venture fund** (charters, and matching a spin-off up to 50%).
   - It is filled only by money already moving to the city:
     - every hire fee, tower sale and commission fee;
     - a **3% levy on every advance and pay**, so firms receive 97% of the agreed price.
   - The fund's balance is the sum of its rows. It never goes below zero, and a charter waits until it holds the capital.
   - It also invests as a stakeholder: its dividends go back into the fund.

**Founding capital** is 150 credits (half of `START_BALANCE`). A local-model firm's costs are its bid fees (at least 0.25 credits each) and local seconds, so 150 lasts weeks.

**The honest arithmetic.**
- Dec 2's advances and pay came to about 505 credits, so a 3% levy fills the fund at about 15 credits a day.
- The fund has received 122 credits in sales all time, and nothing from hires (grants pay no fee).
- A charter funded wholly by the fund takes **about 10 days of levy**. Spin-offs, mostly parent-funded, are the faster route.

**The trade-off.** The levy lowers every firm's margin by 3%. At today's thin margins (low jobs clear at 6.5 to 9 against a cost of about 7) that matters. The levy can start at 2% and is shown on every pay row.

### 2.3 Names and identity

- **Name.** The founder's surname and a craft word in the city's trade vocabulary (the existing names are Ashlar, Kiln, Quickset, Meridian, Sparrow): Plumb, Lintel, Corbel, Truss, Gauge, Trowel, Keystone, Mortar, Fathom, Quoin. The first free pair from a fixed list is used, never one in use or ever used by a bankrupt firm. For example, "Hale & Lintel" or "Plumb Works".
- **Root style.**
  - A spin-off inherits its parent's root: lineage shows in the stone, as section 6.2 of the design spec intends.
  - A charter takes collegiate, the university's own root.
- **Motto and temperament.** Templated from the founder's specialty and its record, for example "Tests first, and only tests" for a test-lane graduate. No model call, and no invented history.
- **Colour.** The firm's mark colour comes from its slot, as `firmMarkColor` already does.
- **The ledger.** `firm.founded { firm, founder, kind: 'spinoff' | 'charter', capital: [{ from, amount }], signals }`. The city shows a ribbon on the new quarter's first floor, a milestone in spec 18's sense.

### 2.4 Limits and winding down

**At most 8 active firms.** There are 3 active today, so 5 can be founded. Firm quarters share the district spiral with repos, and 16 repos and 5 firms already stand, so each new quarter is placed by `nextSlot` and the city view's framing grows with it.

**Dormancy.**
- A firm is dormant when it has won no award in 21 days and placed no bid in 14.
- A dormant firm's tower lights dim, and it is listed as dormant.
- It wakes with its next bid.

**Dissolution.**
- After 30 days dormant with a positive balance, the firm dissolves itself.
- Its balance repays its investors' outstanding stakes pro rata, and the rest goes to the venture fund.
- Its school agents return to the school roster as hireable seeds, keeping their records and lineage.
- Its towers go dark and sell under the existing dark-tower rule.
- The ledger records `firm.dissolved`.

**Bankruptcy stays final**, exactly as today: 72 hours below zero, with the bench and the stipend, no revival and no payout of debt. A dissolved firm is not revived either. A later founding is a new firm with a new id and name.

**As built (Dec 5; shared/founding.ts `DORMANT`, engine/market/founding.ts `dissolveDue`).** Where this section was silent:
- **A quiet market judges no one.** When no firm has bid in 14 days (no jobs posted, say), no firm is dormant, and when bidding resumes every firm's clock starts again from then. Turning the market off for a month must not dissolve every firm.
- **The rule starts when it shipped.** Every clock starts no earlier than `DORMANT.from`, 2026-12-05 UTC, so no firm is judged on history from before it. The earliest any firm can dissolve is 51 days later.
- **The rule covers every firm**, seeded or founded. A firm with a live run or a job it won still at work (awarded, running, inspecting, shipping, or its PR waiting) waits for that to end.
- **School towers are held dark, not sold.** Every tower goes dark. A Claude or hand-written hire leaves with the firm, and its tower sells under the dark-tower rule. A school agent goes back on the Institute's roster as the same agent, and its tower is tied to its id: its floors, record and lineage. So its tower stays dark on its plot, not for sale, and moves with it when a firm hires it again. Selling it would have handed the buyer floors that walk away on a re-hire.
- **Money.** `wind-up` rows pay the balance out (to an investor for its stake, or the rest to the fund), and `wind-up-in` credits an investing firm. A stake is repaid up to what is outstanding, its stake less the dividends it had back. A dissolved investor's stakes in other firms are forfeited like a bankrupt's: it is paid no dividend and no repayment.
- **After it is gone.** A dissolved firm is paid nothing more, its late bids are never entered or awarded, and a clawback after it wound up shows as dissolved, never as a bankruptcy clock.

### 2.5 Why this is not just more Claude firms

Every founding is tied to a **bred local lineage**. Firms are how the city expresses which lineages are earning a living. Claude workers stay a scarce resource drawn from his plan, granted by him. In time the market's shape shows the breeding: many small collegiate and lineage-rooted firms on the low lanes, and a few Claude houses on the hard work.

---

## 3. Economy improvements

### 3.1 Price failure into the award (do first)

Today a bid's EV is p x V - P. The city's real expected value is:

**EV = p x V - P - (1 - p) x F**

**F, the city's cost of a failed attempt**, is measured from the ledger, not guessed. It is made of:
- the review and judge calls the city pays (about 1 to 2 credits a review today);
- the reviewer's pay (5% of V);
- the value of the attempt burned. With `MAX_ATTEMPTS` 2, a first failure halves the job's remaining chances, and a second ends it. This part is taken as F_attempt = 0.25 x V on a first attempt and 0.5 x V on the last.

**On the Juno case**, with V = 20:
- F is about 1.5 + 1 + 5 = 7.5;
- Juno's EV is 9 - 0.5 x 7.5 = 5.25;
- Sabine's is 8.9 - 0.23 x 7.5 = 7.2;
- so Sabine wins, as she should.

Shading and the counteroffer use the same EV, so their limits (at least half a credit of EV) hold under it.

### 3.2 A prior on the record guard

Today the guard reads only an agent's own runs on a tier once it has at least 3, so a brand-new agent is judged by its stated chance alone. That is how a 1.7B model won at 1 credit. Instead, the smoothed pass rate starts from a **prior** worth 3 runs:
- a seeded or roster agent takes its model's record across all agents on that tier;
- a bred agent takes its parent genome's market record, or else its screen score.

Juno would start from qwen3 1.7B's 0 of 2 and sit out. A new Sonnet hire would start from Sonnet's 29 of 39 and bid freely.

### 3.3 Cost estimated before the bid

**Replace the cost net in the cost chain with an empirical-Bayes estimator that cannot lose to the mean.**
- The estimate is of log1p(run credits), in cells that shrink one into the next:
  - agent x repo x tier;
  - then agent x tier;
  - then model x tier;
  - then model;
  - then tier.
- Each cell's mean is pulled toward its parent cell's by n / (n + k), with k fitted nightly on held-out runs.
- The cells come from the same finished runs the appraiser reads.
- The estimator gives a median and an 80% interval.

**The fallback chain becomes:**
1. the trusted cost net;
2. else this estimator;
3. else the tier default.

Its first effect: a Sonnet job on ONEXUS-Agents is priced near 4.6 and one on SMADP near 8.5, instead of one Sonnet-wide figure.

**The cost net becomes a residual model.** It learns what the estimator misses from features the job and plan give before a bid:
- the files the plan names;
- whether the plan runs an install (dependency jobs do, and they cost more);
- the job's source;
- acceptance lines;
- the repo's test duration (from `ci_steps`).

It is trusted only when it beats **the estimator** on held-out rows. The estimator becomes its baseline, and that is a higher bar than the mean.

**Every bid records the cost estimate it was made against** (`costEstimate: { p50, p80, source }`), so how good the estimate is can be measured continuously, not only at night.

The plan prompt's "about N credits" reads the median, so the pricing-at-cost rule speaks with the repo-aware figure.

### 3.4 Tier values

**Value stays Connor's** (spec section 17: values are set by people, so the market is not circular). What changes is what he is shown.

- **Tier defaults are recalibrated as proposals, never applied silently.** Once a month, or when he asks, the Treasury shows for each tier:
  - the observed cost distribution;
  - the clearing price;
  - his merge rate;
  - his dismiss rate;
  - a suggested default.
  He accepts or ignores it. No change before 30 more normal-tier merges. Today's evidence (normal costs no more than low) suggests normal's 60 is generous, but 51 runs is thin.
- **A size hint per job.** At posting, the cost estimator places the job within its tier (small, medium or large by its predicted p50), and the job page shows it. He can raise or lower the value in one click.
- **Underpriced jobs.** When V x the best eligible p is below the estimator's p80 cost plus the expected failure cost F, the job is flagged "unlikely to clear at this value". This is the visible answer to jobs that go nine rounds, and the same flag feeds the charter's demand signal (2.1).

### 3.5 How prices converge (Stage 8, after Dec 14)

**Today.**
- Plans state a price.
- Shading, the counteroffer and the two-round repricing pull it toward cost.
- That works: the Dec 2 low-tier clearing price fell from about 13 to about 7.
- But it is a set of patches on a first-price auction, in which the right strategy is to guess the others' bids.

**Proposed: a second-price award in EV terms.**
- The winner is still the highest EV, but the winner is **paid the price at which its EV would equal the runner-up's** (P_win = p_win x V - (1 - p_win) x F - EV_second), never more than its own p x V minus the half-credit floor, and never less than it asked.
- With one eligible bidder, the counteroffer's price is the reserve.
- Under a second-price rule, asking your true cost is a firm's best strategy. Prices then reveal costs, and the repricing patches can retire.

**The trade-off.** The city pays somewhat more per award than under first-price, roughly the gap between the best and second-best EV, in exchange for honest prices and a simpler rulebook. Before switching, it is replayed on every round since Dec 1 and the city's spend difference is shown to Connor.

**The cheaper alternative, if he prefers.** Each agent keeps a markup m over its cost estimate:
- a round lost to a lower price cuts m by a fifth;
- a win raises it by 0.05;
- m stays between 0 and 1.5.
This is deterministic with no model call, and it converges to a competitive markup.

### 3.6 Metrics to watch (scorecard, Treasury panel)

**Cost estimate.**
- Held-out MAE in log1p credits, for the estimator and the net.
- Interval coverage: the share of runs inside the 80% interval. The target is 0.75 to 0.85.

**Clearing.**
- Award rate per round, by tier.
- Median rounds to award.
- Jobs flagged underpriced.

**Prices.**
- Price over the cost estimate (the markup), by tier and agent.
- The interquartile range of winning prices per tier per week. Convergence shows as a falling IQR.

**Competition.**
- The top agent's share of awards (the plan's 60% line).
- The Herfindahl index across firms.

**City surplus.**
- Realised value (V of merged jobs) minus paid, per week.
- Realised F per failure.

**Spend.**
- Credits per merge, overall and by model.
- Bid spend over run spend. Dec 1 was 509 against 427 before kept plans, and Dec 2 was 30 against 214.

**Local share.**
- Merges by local models.
- Merges by bred genomes against the Ollama controls.

**Firms.**
- The number active, dormant and founded.
- The venture fund's balance.
- Investors' outstanding stakes.

---

## 4. Phasing

Each stage is one buildable plan of 1 to 3 days. Opus builds, Sonnet reviews, and Fable gives the final reviews. Every money or rule change comes with a ledger replay and a dry-run tool, and every repair backs the database up.

The away week (Dec 10 to 14) gets **no market-rule changes**, only fixes. Breeding runs inside the school's fenced nights.

**Stage 0. Tonight (Dec 2 to 3): measure; no code.**
- The LoRA trains as planned.
- In the handoff, record:
  - peak memory;
  - tokens per second;
  - validation loss at each save;
  - the sealed result.
- **Done when** those four numbers are in `.superpowers/HANDOFF.md`.

**Stage 1. The award and cost fixes (Dec 3 to 4, about 1.5 days). Sections 3.1, 3.2 and 3.3 (the estimator only).**
- Failure cost in the EV.
- The guard's prior.
- The empirical-Bayes cost estimator in the cost chain.
- `costEstimate` recorded on every bid.
- A replay tool over every round since Dec 1.
- **Done when:**
  - the replay shows no award going to a bid whose chance is more than 0.2 below a rival's within 1.5 EV;
  - the estimator's MAE on the last 30 finished runs is below the tier-mean baseline;
  - the full suite passes.
- **Risk:** F set too high starves local agents completely. Start at the measured review cost plus 0.25 x V, and watch the local share.

**Stage 2. Train what it will do (Dec 4 to 5, about 1.5 days). Sections 1.5 and 1.7.**
- Toolloop-format examples built from verified changes.
- An epoch cap and best-checkpoint choice.
- A toolloop runner for arena races.
- Retrain A in the new format.
- **Done when:**
  - an A adapter trained on toolloop data has been raced against the base on the race split in the toolloop harness;
  - the result and its interval are on the school screen, whether it won or not.
- **Risk:** synthetic trajectories (a test run recorded, not re-run) teach the model to claim tests passed. Mitigation: the `run` result in each example is the real recorded output, failures included.

**Stage 3. Genomes, lineage and two more bases (Dec 5 to 7, about 2 days). Sections 1.2 and 1.3.**
- The `genomes` and `lineage` tables, with the ledger kinds.
- A base manifest with licence and revision.
- Downloads by his click: B (Qwen2.5-Coder-14B) and C (Devstral Small), then D.
- Mistral's tool-call parser in `mlx.ts`.
- A nightly scheduler that rotates bases.
- The agent page shows the family tree.
- **Done when:**
  - three bases are on disk with their manifests;
  - each has a generation-0 adapter with a screen score;
  - the lineage view lists them with parents and recipes.
- **Risk:** C's training memory. It runs at maxSeq 4096, and the gate unloads Ollama first.

**Stage 4. Arenas with power (Dec 6 to 8, 1 to 2 days, alongside Stage 3).**
- Planted-bug arenas on four or more repos with test commands.
- Past-change arenas.
- **Done when** there are at least 150 race tasks and at least 60 sealed tasks across at least 4 repos, none of them in any adapter's data (checked by `sealedRefs`).
- **Risk:** planted bugs are not real jobs (Goodhart). Market records stay the final word on breeding (1.5).

**Stage 5. Breeding operators and the nightly loop (Dec 8 to 10, 2 to 3 days). Sections 1.4, 1.5 and 1.8.**
- `merge_adapters` (linear, TIES, DARE) in `trainer/`.
- Recipe mutation.
- Screen, then graduate.
- Pruning.
- The night's plan written to the ledger before it starts.
- A graduate goes to a firm on a city grant into the sheltered lane, with Connor's approval as today.
- **Done when:**
  - one full night runs the loop unattended;
  - it produces at least 2 children, each screened, with ledger events;
  - the morning Brief says which child beat its parent and by how much, or that none did.

**The away week (Dec 10 to 14): the loop runs; no rule changes.**
- Optionally, he widens the training window (1.8).
- **Done when:**
  - at least 3 generations are recorded on line A, and at least one on B or C;
  - the scorecard shows the local share and the bred-against-control comparison;
  - the two-week goal of 3 kept local merges is met, or there is a plain account of why not.

**Stage 6. Self-distillation (Dec 15 to 17, about 2 days). Section 1.6, B and C.**
- Passing local trajectories from arenas' breeding splits and the sheltered lane become data.
- The provenance mix is shown on each genome.
- Cross-family distillation, starting with a C-line teacher for an A-line student.
- **Done when** a generation trained with at least 30% self-passes screens no worse than its verified-only sibling, and the mix is visible.
- **As built (Dec 5), where this section was silent:**
  - B is the passes of adapters on the student's own base, C those on every other base; which one a pass is depends only on the student. C is recorded by the teacher's base.
  - A pass is a run scored 1 (the whole suite passing). Arena passes are read from Beagle's store: breeding-split tasks only, never a sealed race, and a task whose change or planted bug is also a race or sealed task's is left out. Sheltered-lane passes are a graduate's transcript (kept whole since Stage 6, `<school>/lora/passes`) whose PR merged as the city shipped it, with no clawback.
  - D is enforced by model, not by trust: only a school adapter's own model (`mlx:<its LoRA>` in Beagle, `mlx:grad-` in the market, the run's own model, never the transcript's word) is read. A test pins that no Claude run can enter.
  - The weights are a cap on the passes: they may take at most 0.3 of the set, rising linearly to 0.6 as B holds 300. Over the cap, B and C are thinned in proportion by a seeded draw. Verified changes are never thinned to make room, so a scarce B leaves A over its weight rather than the set smaller.
  - The passes go after the verified training lines; valid.jsonl stays the newest verified changes, so siblings are judged on the same held-out examples. With no pass, both files are byte for byte what they were (pinned by a test).
  - Each LoRA run records its mix (`mix`), counted on its own copy of the data (a shorter base's fit, a mutant's gene); a cross's is its parents' summed. A recipe's `dataMix` says the shares once any pass is in it. The screen leaves out every task the child's or the parent's data saw.
  - The dry run is `tools/lora-mix.ts` on a snapshot.

**Stage 7. Firms founded from within (Dec 15 to 18, 2 to 3 days). Section 2.**
- The venture fund and levy.
- `invest` and `dividend`.
- The spin-off and charter checks.
- Names and roots.
- Dormancy and dissolution.
- A dry-run tool, `tools/founding.ts`, that says on live data who would found what, and why, or why no one.
- Live after his OK.
- **Done when:**
  - the dry run on live data is reviewed by him;
  - the first `firm.founded` lands with its capital rows summing to zero new money (the books replay exactly).
- **Risk:** zombie firms. Dormancy and dissolution exist for that, with the 8-firm cap and one founding a week.

**Stage 8. Pricing that converges (Dec 18 to 21, about 2 days). Sections 3.4 and 3.5.**
- A second-price award in EV terms, or the markup rule, as he chooses after seeing the replay.
- Tier-value proposals.
- Size hints and the underpriced flag.
- The economy metrics in the Treasury panel.
- **How firms are paid (Connor asked, Dec 3):** review what a merged job pays against what it cost and what it was worth to him (tier value, durability, clawbacks), and propose a payout rule alongside the pricing rule, with the replay showing each firm's balance under it.
- **Done when:**
  - the replay of Dec 1 onward shows the city's spend difference and the price IQR;
  - he has chosen;
  - two weeks later, the IQR of winning low-tier prices is below its Dec 2 week.

**Stage 9. January.**
- A full fine-tune of a 1.5B specialist on one narrow lane, once there are at least 1,000 examples.
- DPO on pass and fail pairs.
- A local designer replacing Claude's in voyages.
- Base E (MoE) adapters.
- Each is planned when the earlier stages' numbers say it is worth it.

## 5. Risks and trade-offs, in one place

- **Small data.** About 100 examples teach form, not skill. Gains over generations will be small and noisy until self-passes and bigger arenas arrive. This is said plainly on the school screen, with intervals.
- **Train and serve skew** (found tonight). Until Stage 2, a graduate is trained in one protocol and works in another. Tonight's adapter is a measurement, not a likely worker.
- **The terms of Claude's outputs** (1.6). Category D is excluded by default. Category A is his decision.
- **Licences.** Apache 2.0 and MIT bases only. Each is recorded in the manifest, and in `CREDITS.md` if any weights are ever shown or shipped. They are not: weights never leave the Mac.
- **Memory and the city.** Heavy trains need the 20 GB gate and Ollama unloaded. The city's own render at night is light, since the app is usually closed.
- **Concentration.** Spin-offs could move the only good local agent out of a firm that needs it. A spin-off needs the lineage to have a second graduate.
- **The levy and margins.** At 2 to 3%, it is visible on every pay row.
- **A second-price award costs the city more.** It is replayed and decided by him.
- **Goodhart on arenas.** Breeding fitness moves to the market record as soon as a genome has 5 runs.
- **Sealed sets wearing out.** Only screened children are raced, at 10 uses per arena, with rebuilds as repos move on.
