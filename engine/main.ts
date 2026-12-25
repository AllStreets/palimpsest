import { existsSync } from 'node:fs';

import { installProposals } from './audit/proposals.js';

import { baseline } from './guild/baseline.js';
import { paths } from './home.js';
import { installedModels, remodelAgents, reviveAgents, seedFirms } from './market/firms.js';
import { inspect } from './guild/inspect.js';
import { installDeps } from './market/install.js';
import { backfillMilestones, installMilestones } from './market/milestones.js';
import { pollPRs, ship, watchReverts } from './market/ship.js';
import { installRefresh, stopRefreshes } from './market/refresh.js';
import { pollFixPRs } from './fix-prs.js';
import { pollDependencies } from './dependencies.js';
import { watchDeploys } from './market/deploy-watch.js';
import { watchMainCi } from './market/main-ci.js';
import { bankruptcyTick, dailyTick, DAY_MS, HOUR_MS, installTreasury } from './market/treasury.js';
import { startEconomy } from './market/economy.js';
import { backfillReports, ensureDailyReport, latestReportDay } from './market/report.js';
import { createScheduler, failInterruptedRuns, shutdownHandler, sweepEndedRuns, SWEEP_ENDED_MS } from './market/runs.js';
import { failInterruptedAnalyses, seedLessons } from './repos.js';
import { pauseStrandedBuilds, registerArenas } from './school/arenas.js';
import { ensureCampus } from './school/campus.js';
import { closeOrphanedActs } from './school/autonomy.js';
import { catchUpPredictions, installDecisions } from './school/decisions.js';
import { restoreBeagleConcurrency, stopDownload } from './school/lora.js';
import { stopBaseDownloads } from './school/bases.js';
import { reapStrayServer, stopServer } from './market/mlx.js';
import { installRoster } from './school/roster.js';
import { startSchool } from './school/tick.js';
import { pauseStrandedVoyages } from './school/voyages.js';
import { ENGINE_STOPPED_REASON, failInterruptedTrains, pauseAll } from './school/trainer.js';
import { isSampleHome } from './sample.js';
import { bootSampleEngine } from './sample-boot.js';
import { startServer } from './server.js';
import { watchLag } from './lag.js';
import { startupClock, startupLine } from './startup.js';
import { refreshUsageCalibration } from './usage.js';

async function main(): Promise<void> {
  // A sample home (tools/sample.ts) reaches nothing real, from the first call on: `ollama list` and gh go to the
  // sample stand-in and the budget reads the sample's own folders. Its runs are scripted, so none is failed here.
  if (isSampleHome()) return sampleMain();
  const clock = startupClock();
  // An analysis the last engine was running when it stopped can never finish: say so, with a Retry.
  failInterruptedAnalyses();
  // Likewise a run the last engine had live: its strays are reaped, it ends crashed and its job returns to the board once (ruling 16).
  await failInterruptedRuns();
  clock.mark('interrupted runs');
  // Phase 4 ruling 7: a train the last engine had running is reaped if it still runs and paused in the ledger.
  await failInterruptedTrains();
  clock.mark('interrupted trains');
  // ...and an arena build or a voyage it had going reads paused ("the engine stopped") until the tick resumes it
  try {
    pauseStrandedBuilds();
    pauseStrandedVoyages();
  } catch (err) {
    console.error('palimpsest: a stopped build or voyage could not be marked paused:', err);
  }
  clock.mark('stranded builds');
  // a graduates' server the last engine left running (ruling 26), only while it is still ours
  await reapStrayServer().catch((err) => console.error('palimpsest: a stray mlx server could not be reaped:', err));
  // Beagle's concurrency a graduation race set aside when the last engine stopped mid-race
  await restoreBeagleConcurrency().catch((err) => console.error("palimpsest: Beagle's concurrency could not be put back:", err));
  clock.mark('mlx server and Beagle');
  // The five firms are seeded here and only here (never inside startServer, so tests never run ollama list).
  // An agent whose Ollama model is not installed seeds retired; seeding is idempotent per firm.
  const installed = await installedModels();
  clock.mark('installed models');
  seedFirms(installed);
  // An agent that seeded retired for a missing model comes back once that model is installed.
  reviveAgents(installed);
  // A seeded agent whose model has changed since it was stored (MODEL_MOVES) takes its new model, once it is installed.
  for (const a of remodelAgents(installed)) console.log(`palimpsest: ${a.name} now runs on ${a.model}`);
  // Phase 4 ruling 27: the university takes the next free plot the first time this engine starts, and keeps it.
  ensureCampus();
  // Task 17: the treasury books every payment and cost from the event bus. Every hour it checks
  // for bankruptcy (72 hours below zero); once a day it sells dark towers and hires (ruling 6).
  installTreasury();
  clock.mark('firms, campus and treasury');
  // Dec 5: the award rule and pay rule in Settings take effect from here (an economy.rules row when they changed); nothing past is redone.
  try {
    const r = startEconomy();
    console.log(`palimpsest: award rule ${r.award}, pay rule ${r.pay}${r.since ? `, since ${r.since}` : ''}`);
  } catch (err) {
    console.error('palimpsest: the economy rules could not be put in force:', err);
  }
  // Dec 1: the lessons seeded by hand (F1PixelCup's Vercel build), once; idempotent on every start.
  try {
    seedLessons();
  } catch (err) {
    console.error('palimpsest: the seeded lessons could not be added:', err);
  }
  // Phase 3 Task 5: every verified gap a done audit found becomes a proposed job that waits for his click.
  installProposals();
  // Phase 3 Task 7: the spire, the finial, revivals and ribbons from the floors as they go up, backfilled once from the towers.
  installMilestones();
  // Phase 4 ruling 14: his accepts, dismissals, merges, closes and reverts, against the master's earlier guess; never the city's own acts.
  installDecisions();
  // Phase 4 Task 23: the roster reads the school's specialists, hires prefer them where the router is trusted, and the daily tick may commission a voyage.
  installRoster();
  clock.mark('economy, lessons and installs');
  try {
    backfillMilestones(Date.now());
  } catch (err) {
    console.error('palimpsest: the milestone backfill failed:', err);
  }
  clock.mark('milestones backfill');
  const every = (name: string, fn: (now: number) => void, ms: number) => {
    const once = () => {
      try {
        fn(Date.now());
      } catch (err) {
        console.error(`palimpsest: the ${name} failed:`, err);
      }
    };
    once();
    setInterval(once, ms).unref();
  };
  // Dec 2 (run-de751bdd0eac): what an ended run left running in its dir, found by working directory, now and every 10 minutes.
  every('ended-run sweep', () => void sweepEndedRuns().catch((err) => console.error('palimpsest: the ended-run sweep failed:', err)), SWEEP_ENDED_MS);
  every('bankruptcy check', bankruptcyTick, HOUR_MS);
  every('daily treasury tick', dailyTick, DAY_MS);
  // Dec 2: a percent of each window measured from his readings, again once a day (checked hourly, so a restart neither
  // measures it twice nor skips a day): what a blind window is estimated at, in place of the assumed 60,000 a percent.
  every('usage calibration', (now) => void refreshUsageCalibration(now), HOUR_MS);
  // Phase 4 Task 17: a proposal accept the engine died in the middle of gets its result row now, from what the store
  // shows, before anything can move (a merge's waits for the PR poll, which alone can say whether gh merged).
  try {
    closeOrphanedActs();
  } catch (err) {
    console.error('palimpsest: the cut-short acts could not be closed:', err);
  }
  clock.mark('sweeps and cut-short acts');
  const { close, port } = await startServer();
  clock.mark('server');
  const stopped = existsSync(paths().stop);
  // eslint-disable-next-line no-console
  console.log(`Palimpsest engine listening on 127.0.0.1:${port} (stop file ${stopped ? 'present' : 'absent'})`);
  const slowStart = startupLine(clock.steps());
  if (slowStart) console.log(slowStart);
  // The scheduler always starts; each tick does nothing while the stop file is set, so clearing it
  // resumes the market without a restart.
  // Task 18 ruling: a past day with ledger entries and no report (the engine was down at midnight) gets one now,
  // and the scheduler's last day seen starts from the newest report, so the day in progress is reported when it ends.
  try {
    backfillReports();
  } catch (err) {
    console.error('palimpsest: the daily report backfill failed:', err);
  }
  const scheduler = createScheduler({
    lastDay: latestReportDay(),
    installDeps,
    // Ruling 12: the repo's checks at the run's base commit, cached per sha, in its own run root.
    baseline,
    // Task 15: the inspection guild (checks against the baseline, scope, another firm's review, design).
    inspect,
    // Task 16: a PR (or, in push mode past every gate, a fast-forward of the default branch) from the engine's own clone.
    ship,
    // Task 16: every waiting PR every five minutes, every repo with lit floors every thirty for a revert.
    pollPRs,
    // Dec 1: his maintenance fix PRs (fix/palimpsest-*) for the Brief, one read per repo every 10 minutes at most.
    pollFixPRs,
    // Dec 2: Dependabot's open PRs on the repos he opted in (dependencyJobs), one read per repo an hour at most, made into jobs.
    pollDependencies: (now) => pollDependencies(now),
    watchReverts,
    // Dec 1: a city merge's production deploy, read from GitHub's deployment statuses for 20 minutes after it.
    watchDeploys,
    // Dec 6: each market-on repo's default branch, read from GitHub's checks every 6 hours; a red one waits on him in the Brief.
    watchMainCi,
    // Task 18: once a local day has ended, its report (reports/<day>.md) says what the market did and what waits on him.
    daily: async (day) => {
      ensureDailyReport(day);
    },
  });
  // Dec 3: a waiting dependency PR another merge left conflicting is refreshed onto main by the city (refresh.ts).
  installRefresh();
  scheduler.start();
  // Phase 4 ruling 12: the nightly retrain. Each tick does nothing while the school is off or the light gate says no;
  // never started on a sample home (sampleMain) or by a test (tests call startSchool themselves, with fakes).
  const school = startSchool();
  // Dec 24: a stall of 5 s or more is logged with the school step that ran, so the next one can be told apart.
  watchLag();
  // Phase 4 ruling 21: every ready (or spent) arena is known to Beagle before anything races on it, and scratch
  // clones an earlier engine left are removed. Only here, never on a sample home or under a test.
  registerArenas().catch((err) => console.error('palimpsest: the arenas could not be registered with Beagle:', err));
  // Phase 4 ruling 15: a proposal or an open PR that became pending while no engine ran gets the master's guess now,
  // only while it is still undecided, so every guess stays prospective.
  catchUpPredictions();

  // A first signal stops the market (runs killed and reaped, leases aborted) within a 10 s grace; a second exits at once.
  // eslint-disable-next-line no-console
  // Phase 4 ruling 7: every live train gets SIGTERM as the engine stops; a restart reaps what outlives it.
  const closeAll = async () => {
    school.stop();
    await pauseAll(ENGINE_STOPPED_REASON);
    // a PR refresh under way stops with its sandboxed install; its clone is removed as it ends
    await stopRefreshes().catch((err) => console.error('palimpsest: the PR refreshes could not be stopped:', err));
    // a base model download in progress stops too; its partial files resume at his next click
    stopDownload();
    stopBaseDownloads();
    // the graduate server (ruling 26) goes with the engine; the spawner escalates to SIGKILL
    await stopServer().catch((err) => console.error('palimpsest: the mlx server could not be stopped:', err));
    await close();
  };
  const shutdown = shutdownHandler(scheduler, { close: closeAll, exit: (code) => process.exit(code), log: (l) => console.log(l) });

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

/**
 * The engine on a sample home: the firms (on the sample's installed models)
 * and the treasury, but no scheduler, no PR poll and no daily ticks. The
 * sample economy's clock (PALIMPSEST_SAMPLE_ECONOMY=live, started by
 * startServer) is all that moves the market, on the fake provider.
 */
async function sampleMain(): Promise<void> {
  await bootSampleEngine();
  const { close, port } = await startServer();
  // eslint-disable-next-line no-console
  console.log(`Palimpsest sample engine listening on 127.0.0.1:${port} (economy ${process.env.PALIMPSEST_SAMPLE_ECONOMY === 'live' ? 'live' : 'still'})`);
  const stop = () => {
    void close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err) => {
  console.error('Palimpsest engine failed to start:', err);
  process.exit(1);
});
