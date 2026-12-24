<p align="center">
  <img src="docs/brand/logo.png" alt="The Palimpsest mark: the letter P standing as a tower at dusk, sandstone at its foot, brick floors with one left in primer, a bronze band, glass with lit windows and a titanium crown, on a stepped stone plinth before the city's skyline." width="160" />
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/wordmark-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/wordmark-light.png" />
    <img src="docs/brand/wordmark-dark.png" alt="Palimpsest, in capital letters built like its towers: a sandstone root, brick floors, a thin bronze datum band, glass floors with a few lit windows and a brushed titanium crown. One brick floor of the M is left in rust-red primer." width="880" />
  </picture>
</p>

<p align="center">
  <img alt="version 1.0" src="https://img.shields.io/badge/version-1.0-b98a5e?style=flat-square&labelColor=17130f" />
  <img alt="three.js" src="https://img.shields.io/badge/three.js-r187-6e6457?style=flat-square&labelColor=17130f" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-2-6e6457?style=flat-square&labelColor=17130f" />
  <img alt="engine" src="https://img.shields.io/badge/engine-Node_22_%C2%B7_SQLite-6e6457?style=flat-square&labelColor=17130f" />
  <img alt="macOS" src="https://img.shields.io/badge/macOS-only-6e6457?style=flat-square&labelColor=17130f" />
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6e6457?style=flat-square&labelColor=17130f" />
</p>

<p align="center">
  <img src="docs/media/hero.webp" alt="The sample city at dusk from above the rooftops, in a violet haze. Five towers stand on lit plazas over the low blocks. Left of centre the inspection guild's searchlights climb the Gothic tower to a crane at its top, and a second crane stands on the tower behind it. The tallest tower stands on the right with a lamp at the tip of its mast, and the Institute's red brick halls and green lawns lie in the foreground." width="100%" />
</p>

<p align="center">
  <a href="docs/media/film.mp4"><img src="docs/media/film-poster.webp" alt="The launch film's poster, its last frame: the sample city's skyline at dusk under a violet sky. Five towers stand on lit plazas over the low blocks. Left of centre the inspection guild's searchlights climb the Gothic tower to a crane at its top, the domed exchange and its clock tower stand between the towers, the tallest tower rises on the right, and the Institute's lawns and brick halls lie along the foot of the frame." width="100%" /></a>
</p>

<p align="center">
  <b>Your GitHub repos as a living city, built by firms of AI agents.</b><br />
  <a href="https://github.com/AllStreets/palimpsest/releases/latest">Download 1.0</a> &nbsp;·&nbsp;
  <a href="docs/media/film.mp4">Watch the film</a> &nbsp;·&nbsp;
  <a href="docs/TOUR.md">Full tour</a> &nbsp;·&nbsp;
  <a href="docs/superpowers/specs/2026-11-08-palimpsest-design.md">Design</a>
</p>

<br />

Palimpsest is a native Mac app that turns each repo you connect into a district, and its history into a tower you can read from the street: oldest work at the bottom, newest at the top. Firms of AI agents bid on your issues, work in a sandbox, and open a pull request only once the work passes inspection. Every change they land raises a floor. A school on the edge of town, the Institute, learns from what survives and trains small local models on your own code, so the city can move off cloud models over time.

A palimpsest is a manuscript scraped and rewritten for centuries, every layer still readable. Each tower works the same way.

## How it works

<table>
  <tr>
    <td width="50%"><img src="docs/media/datum.webp" alt="Near the top of the tallest tower, high over the city in haze: bronze fins and a stepped crown with bands of lit windows, the bronze datum band above them, and above that a run of glass floors earned in the market, lit from within. The mast of the crew's hoist runs up beside them." width="100%" /></td>
    <td width="50%"><img src="docs/media/jobs.webp" alt="The Job board over the left half of the window: two proposals from the harbor-ledger README audit, each with the README's own words, Accept, a tier and Dismiss, and a harness job proposed for assay-kit. Below them the bidding, under a line saying what a bid's expected value is made of: a job with a row of lamps for the agents who answered, closing, and a table of bids by firm and agent with price, confidence, the city's estimate and expected value. The city stays visible on the right." width="100%" /></td>
  </tr>
  <tr>
    <td valign="top"><b>The city.</b> One tower per repo, on one of five architectural roots. Founding history is built from real commits in eras of stone, brick, steel and glass. The bronze datum band marks where the repo joined; every floor above it was earned in the market.</td>
    <td valign="top"><b>The market.</b> A labelled issue becomes a job. Five firms bid a plan, a price and a confidence; the award goes to the best expected value, with over-confident firms trimmed by their record. Firms are paid on merge, pay for what they spend, and can go bankrupt.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/inspection.webp" alt="An inspection report headed Failed the scope and the review. Eight checks with what each found and how long it took: install, tests, type check, lint and build pass, scope and review fail, design passes. Below, the reviewer's three concerns." width="100%" /></td>
    <td width="50%"><img src="docs/media/school.webp" alt="The Institute screen over the left half of the window: the nets in a ruled ledger, each with what it learns, its held-out Brier score with its 95% interval and row count, a small plate of its interval against its baseline, and its labels. The pass appraiser and triage are trusted, the router is trained but not trusted, the cost appraiser is not trained yet, and durability is thin and says why. The city stays visible on the right." width="100%" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Inspection.</b> A change passes only if the repo's own install, tests, type check, lint and build pass, no tests are lost, the diff stays in scope, a reviewer from another firm approves, and UI changes meet a design bar. PR mode is the default: nothing lands until you merge.</td>
    <td valign="top"><b>The Institute.</b> Trains five small nets and a master on the ledger, fine-tunes local coders with LoRA on MLX from verified work, and breeds agents on sealed arenas cut from your repos. Every score carries a held-out 95% interval, and autonomy is asked for, never assumed.</td>
  </tr>
</table>

It also reads your READMEs against your code, with every claim checked to a file and line, and writes a morning brief of what happened and what waits on you.

## Built to be trusted

- **Off by default.** The market, push mode and the Institute are switched on one repo at a time.
- **Sandboxed runs.** Every agent works in a fresh clone under a deny-by-default `sandbox-exec` profile, with no shell, no credentials and a per-stage network proxy. Commands go through a broker that refuses pushes, history rewrites and credential access.
- **One pusher.** No agent can push. The engine pushes its own `palimpsest/` branches, and your default branch only in push mode. It never force-pushes.
- **Checked merges.** In push mode, a change that passes every gate is merged into your default branch as a merge commit, tested and built again, then pushed. If the branch is protected or GitHub's checks are still running, the city opens a pull request and merges it once they pass, as a squash, or as a merge commit where squash is not allowed. A merge made under earned autonomy is always a merge commit. The city never rebases. Its pull request merges name the exact inspected commit and never use `--admin`, `--auto` or `--delete-branch`.
- **An append-only ledger.** Every bid, award, diff, test run, inspection, push and payment is recorded, and the ledger alone can rebuild the market.
- **Earned autonomy.** The city may act on its own for a kind of work only after its master net has agreed with my decisions 95% of the time over the last 50, and only when I grant it. A revert revokes the grant.
- **Local first.** Everything runs on your Mac. No account, no telemetry, and your Claude login is never read.

## Where it stands

Version 1.0 is built and in daily use on my own repos. The market has run 207 real jobs across 13 of them, and 99 merged pull requests stand in the city. Since December the Institute has trained every night on the Mac: LoRAs on Qwen2.5 Coder 7B and Seed Coder 8B, each raced against its base on sealed planted-bug tasks. None has graduated yet. On those tasks the bases solve about 1 in 30, too few for any gap to show, so an easier sealed tier is being added. The first local model to beat its base on sealed work is the next milestone.

<!-- Each count is from a full run of its suite: npm test (2 of the Node tests skip unless PALIMPSEST_REAL_SECURITY_TEST=1, since they run the real security tool), npm run test:trainer on the trainer's venv, and cargo test in src-tauri. Recount all three if a suite changes. -->
There are 3,536 tests: 3,472 in Node for the engine, the market, the Institute and the city (`npm test`), 49 in Python for the trainer (`npm run test:trainer`), and 15 for the app shell (`cargo test` in `src-tauri/`). The city holds 60 fps on a MacBook at full resolution in every measured view.

## Quick start

Try the sample city first. You need macOS and Node 22.13 or later; nothing of yours is connected, and nothing reaches GitHub or a model.

```sh
git clone https://github.com/AllStreets/palimpsest ~/code/palimpsest
cd ~/code/palimpsest
npm install
npm run sample        # then open http://127.0.0.1:4790
```

To run it on your own repos, log in with the [GitHub CLI](https://cli.github.com), install [Claude Code](https://claude.com/claude-code) or [Ollama](https://ollama.com) for the market, then:

```sh
node bin/palimpsest.mjs engine install   # the engine, as a launchd agent on 127.0.0.1:4770
npm run app                              # builds Palimpsest.app
```

Clone outside Downloads, Documents and Desktop, which macOS guards. The [full tour](docs/TOUR.md) covers turning the market on safely, the Institute's trainer, usage tracking, privacy and how every picture here was made.

## Stack

three.js on WebGL2 for the city, a Node 22 engine on SQLite, a Tauri 2 shell, MLX on Apple silicon for training, and [Beagle](https://github.com/AllStreets/beagle), my agent breeding engine, for voyages. Models run through your own `claude` CLI or locally in Ollama.

## Credits and license

Textures are CC0 scans from [Poly Haven](https://polyhaven.com); type is [Newsreader](https://fonts.google.com/specimen/Newsreader), [IBM Plex](https://github.com/IBM/plex) and [Cinzel](https://github.com/NDISCOVER/Cinzel) under the SIL Open Font License. [CREDITS.md](CREDITS.md) lists every asset. Palimpsest is under the [MIT License](LICENSE).
