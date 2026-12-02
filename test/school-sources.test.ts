/**
 * More real rows for the nets (Dec 1): durability rows mined from his repos'
 * history, router rows from the school's voyages, every row with its
 * source, the split that holds other sources aside by repo and time, and the
 * cap that keeps any one source from swamping the market's own labels. Temp
 * home only; the mirror is a temp bare repo and nothing is fetched.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realRunner, realSpawner, setRunner, setSpawner, type Runner, type Spawned, type SpawnLine, type Spawner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { rowsFor, type Row, type VoyageRun } from '../engine/school/datasets.js';
import { historyRows, mineHistory } from '../engine/school/history-rows.js';
import { baselineFor, capSources, netCard, split, trainNet } from '../engine/school/nets.js';
import { setGate } from '../engine/school/trainer.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import { FEATURES } from '../shared/net-features.js';
import { HISTORY_MINE, SOURCE_CAP } from '../shared/school-rules.js';
import type { Repo } from '../shared/types.js';
import { checks, FULL, setUp, tearDown, tempDir } from './guild-fixtures.js';
import { constant, storeJobRow, storeRunRow } from './school-fixtures.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 1, 3, 0).getTime();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

let gitCalls: string[][] = [];
const counting: Runner = async (cmd, args, opts) => {
  if ((cmd.split('/').pop() ?? cmd) === 'git') gitCalls.push(args);
  return realRunner(cmd, args, opts);
};

beforeEach(() => {
  setUp('school-sources');
  gitCalls = [];
  setRunner(counting);
});

afterEach(async () => {
  setRunner(realRunner);
  await tearDown();
});

function gitAt(cwd: string, date: string, ...args: string[]): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(work: string, days: number, files: Record<string, string>, message: string): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name)), { recursive: true });
    writeFileSync(join(work, name), text);
  }
  gitAt(work, ago(days), 'add', '.');
  gitAt(work, ago(days), 'commit', '-q', '-m', message);
  return gitAt(work, ago(days), 'rev-parse', 'HEAD');
}

function putRepo(over: Partial<Repo> = {}): Repo {
  const repo: Repo = {
    fullName: FULL,
    private: false,
    defaultBranch: 'main',
    language: 'TypeScript',
    description: null,
    connected: true,
    pushMode: false,
    root: 'gothic',
    slot: 0,
    status: 'ready',
    error: null,
    connectedAt: '2026-01-01T00:00:00.000Z',
    analyzedAt: '2026-01-01T00:00:00.000Z',
    ...repoMarketDefaults(),
    market: true,
    joinedAt: '2026-01-01T00:00:00.000Z',
    checks: checks({ test: 'node --test' }),
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  return repo;
}

interface History {
  first: string;
  kept: string;
  claude: string;
  reverted: string;
  revert: string;
  fixed: string;
  fix: string;
  docs: string;
  city: string;
  young: string;
  youngFixed: string;
  youngFix: string;
}

/** His repo, as the mirror holds it: changes that held, one reverted, one a fix followed, a docs change, a city commit, and young ones. */
function history(): History {
  putRepo();
  const work = join(tempDir, 'his-work');
  mkdirSync(work, { recursive: true });
  gitAt(work, ago(200), 'init', '-q', '-b', 'main');
  const first = commit(work, 200, { 'src/a.ts': 'export const a = 0;\n' }, 'first');
  const kept = commit(work, 120, { 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\nexport const bb = 2;\n' }, 'Add the bins');
  const claude = commit(work, 110, { 'src/k.ts': 'export const k = 1;\n' }, 'Add k\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>');
  const reverted = commit(work, 100, { 'src/c.ts': 'export const c = 1;\n' }, 'Add the cache');
  gitAt(work, ago(95), 'revert', '--no-edit', reverted);
  const revert = gitAt(work, ago(95), 'rev-parse', 'HEAD');
  const fixed = commit(work, 90, { 'src/d.ts': 'export const d = 1;\n' }, 'Add the dates');
  const fix = commit(work, 85, { 'src/d.ts': 'export const d = 2;\n' }, 'Fix the dates');
  const docs = commit(work, 80, { 'README.md': 'widgets\n' }, 'Say what it is');
  const city = commit(work, 70, { 'src/g.ts': 'export const g = 1;\n' }, 'Add g\n\nPalimpsest-Job: job-c1');
  const young = commit(work, 10, { 'src/y.ts': 'export const y = 1;\n' }, 'Add y');
  const youngFixed = commit(work, 8, { 'src/z.ts': 'export const z = 1;\n' }, 'Add z');
  const youngFix = commit(work, 6, { 'src/z.ts': 'export const z = 2;\n' }, 'Fix z');
  mkdirSync(paths().mirrors, { recursive: true });
  gitAt(tempDir, ago(0), 'clone', '-q', '--bare', work, mirrorDir(FULL));
  return { first, kept, claude, reverted, revert, fixed, fix, docs, city, young, youngFixed, youngFix };
}

const col = (name: string) => FEATURES.durability.indexOf(name);

// ---------------------------------------------------------------- mining his history

test('mining labels each settled change of his: held, reverted, or followed by a fix', async () => {
  const h = history();
  const got = await mineHistory(NOW);
  assert.equal(got.failed[FULL], undefined);
  const rows = historyRows(NOW);
  const by = new Map(rows.map((r) => [r.id, r]));
  const row = (sha: string) => by.get(`history:${FULL}:${sha}`);
  assert.equal(row(h.kept)?.y, 1, 'a change that held 30 days survived');
  assert.equal(row(h.fix)?.y, 1, 'the fix itself held');
  assert.equal(row(h.reverted)?.y, 0, 'a reverted change did not');
  assert.equal(row(h.fixed)?.y, 0, 'a change a fix of the same file followed within 14 days did not');
  assert.equal(row(h.youngFixed), undefined, 'a young change waits its 30 days even when a fix already followed it');
  assert.equal(row(h.young), undefined, 'a young change not yet broken is not settled');
  assert.equal(row(h.youngFix), undefined);
  assert.equal(row(h.revert), undefined, 'a revert is not a change to learn from');
  assert.equal(row(h.docs), undefined, 'a change with no source is not');
  assert.equal(row(h.city), undefined, "the city's own commits are the market's rows, never history's");
  assert.equal(row(h.first), undefined, 'the root commit has no parent to read against');
  for (const r of rows) {
    assert.equal(r.source, 'real');
    assert.equal(r.origin, 'history');
    assert.equal(r.group, FULL);
    assert.equal(r.x.length, FEATURES.durability.length);
  }
  const kept = row(h.kept)!;
  assert.equal(kept.at, ago(120));
  assert.equal(kept.x[col('diff_files')], 2);
  assert.equal(kept.x[col('diff_lines')], 4, 'lines added and removed');
  assert.equal(kept.x[col('his_changes')], 1, 'his own change');
  assert.equal(kept.x[col('checks_passed')], 0, 'no inspection ran');
  assert.equal(kept.x[col('model_family=claude')], 0);
  assert.equal(row(h.claude)!.x[col('model_family=claude')], 1, 'a change Claude co-wrote is of its family');
});

test('mining is cached and incremental: a second pass reads the log once and computes nothing again', async () => {
  const h = history();
  const first = await mineHistory(NOW);
  assert.ok(first.mined > 0);
  const stored = (openDb().prepare('SELECT COUNT(*) AS n FROM history_rows').get() as { n: number }).n;
  assert.equal(stored, first.mined);
  gitCalls = [];
  const again = await mineHistory(NOW);
  assert.equal(again.mined, 0, 'nothing new is mined');
  assert.equal(gitCalls.length, 1, 'one git log, no other read');
  // a change settles as time passes: 21 days on, the young one has held 30 days (the fixed one is a day short)
  const later = await mineHistory(NOW + 21 * DAY);
  assert.equal(later.mined, 1);
  // and a day later the fixed one settles at 0
  await mineHistory(NOW + 22 * DAY);
  assert.equal(historyRows(NOW + 22 * DAY).find((r) => r.id.endsWith(h.youngFixed))?.y, 0);
});

test('mining never fetches, and a repo without a mirror is skipped, not an error', async () => {
  putRepo();
  const got = await mineHistory(NOW);
  assert.equal(got.mined, 0);
  assert.match(got.skipped[FULL] ?? '', /no mirror/);
  history();
  await mineHistory(NOW);
  for (const args of gitCalls) {
    assert.ok(!args.some((a) => a === 'fetch' || a === 'clone' || a === 'pull' || a === 'remote'), `git ${args.join(' ')} reaches no network`);
  }
});

test('mining is bounded per pass and per repo', async () => {
  history();
  const got = await mineHistory(NOW, { perCall: 2 });
  assert.equal(got.mined, 2);
  const capped = await mineHistory(NOW, { perRepo: 3 });
  assert.equal(capped.mined, 1, 'the repo stops at its cap: two mined before, one more now');
  assert.ok(HISTORY_MINE.perRepo > 0 && HISTORY_MINE.perCall > 0);
  assert.equal(historyRows(NOW, { perRepo: 2 }).length, 2, 'reading keeps the newest rows of each repo');
});

test('a disconnected repo gives no rows, and durability reads the market and history together', async () => {
  const h = history();
  await mineHistory(NOW);
  // one city merge the market knows, 40 days old
  storeJobRow('job-m', { status: 'merged', repo: FULL, tier: 'normal' });
  storeRunRow('run-m', 'job-m', FULL, { stage: 'done', outcome: 'merged', endedAt: ago(40), prNumber: null });
  record('merge.detected', { jobId: 'job-m', runId: 'run-m', repo: FULL, pr: null, mergeSha: h.city, mergedAt: ago(40), at: ago(40) });
  const rows = rowsFor('durability', NOW);
  const market = rows.filter((r) => (r.origin ?? 'market') === 'market');
  const hist = rows.filter((r) => r.origin === 'history');
  assert.equal(market.length, 1);
  assert.equal(market[0].id, 'run-m');
  assert.equal(market[0].origin, 'market', 'a market row says so');
  assert.equal(hist.length, historyRows(NOW).length);
  putRepo({ connected: false });
  assert.deepEqual(historyRows(NOW), []);
  assert.equal(rowsFor('durability', NOW).filter((r) => r.origin === 'history').length, 0);
});

// ---------------------------------------------------------------- voyages for the router

test("the router learns from a voyage's race and breeding runs, never a sealed one", () => {
  putRepo({ language: 'TypeScript' });
  const db = openDb();
  const task = (id: string, split: string) => db.prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)').run(id, 'arena-1', split, null, '{}');
  db.prepare('INSERT INTO arenas (id, repo, json) VALUES (?, ?, ?)').run('arena-1', FULL, JSON.stringify({ id: 'arena-1', repo: FULL }));
  task('arena-1:race', 'race');
  task('arena-1:breed', 'breeding');
  task('arena-1:sealed', 'sealed');
  const run = (id: string, t: string, score: number | null, status = 'done'): VoyageRun => ({ id, voyage: 'v-1', arena: 'arena-1', task: t, genome: 'oskar-kiln', model: 'ollama:qwen3-coder:30b', workflow: 'plan-then-answer', score, status, at: ago(5) });
  const runs = [run('r1', 'arena-1:race', 1), run('r2', 'arena-1:breed', 0), run('r3', 'arena-1:sealed', 1), run('r4', 'arena-1:race', null, 'no-answer'), run('r5', 'arena-9:gone', 1)];
  const rows = rowsFor('router', NOW, { voyageRuns: () => runs });
  const v = rows.filter((r) => r.origin === 'voyage');
  assert.deepEqual(v.map((r) => [r.id, r.y]).sort(), [['voyage:r1', 1], ['voyage:r2', 0], ['voyage:r4', 0]]);
  for (const r of v) {
    assert.equal(r.group, 'arena-1');
    assert.equal(r.x[FEATURES.router.indexOf('model_family=ollama')], 1);
    assert.equal(r.x[FEATURES.router.indexOf('workflow=plan-then-answer')], 1);
    assert.equal(r.x[FEATURES.router.indexOf('language=TypeScript')], 1);
  }
  // the appraiser reads bids; a voyage run has none, so it never gets one
  assert.equal(rowsFor('appraiser-pass', NOW, { voyageRuns: () => runs }).filter((r) => r.origin === 'voyage').length, 0);
});

// ---------------------------------------------------------------- the split, the cap and the baseline

const row = (id: string, day: number, y: number, origin?: Row['origin'], group?: string): Row => ({ id, at: ago(100 - day), x: [0], y, weight: 1, source: 'real', ...(origin ? { origin, group } : {}) });

test("the gate holds out the market's own rows alone; other sources are set aside per repo by time", () => {
  const market = Array.from({ length: 20 }, (_, i) => row(`m${i}`, i, i % 2));
  const a = Array.from({ length: 10 }, (_, i) => row(`a${i}`, 50 + i, 1, 'history', 'acme/a'));
  const b = Array.from({ length: 5 }, (_, i) => row(`b${i}`, 10 + i, 0, 'history', 'acme/b'));
  const s = split([...a, ...market, ...b]);
  assert.deepEqual(s.heldOut.map((r) => r.id).sort(), Array.from({ length: 10 }, (_, i) => `m${10 + i}`).sort(), "the newest market rows, at least 10, as before");
  assert.ok(s.heldOut.every((r) => (r.origin ?? 'market') === 'market'));
  assert.deepEqual(s.aside.map((r) => r.id).sort(), ['a8', 'a9', 'b4'], "each repo's newest share");
  const train = new Set(s.train.map((r) => r.id));
  for (const r of [...s.heldOut, ...s.aside]) assert.ok(!train.has(r.id), `${r.id} is never trained on`);
  assert.equal(s.train.length + s.heldOut.length + s.aside.length, 35);
});

test('no source swamps the market: its training weight is capped against the market or the floor', () => {
  const market = Array.from({ length: 50 }, (_, i) => row(`m${i}`, i, 1));
  const hist = Array.from({ length: 400 }, (_, i) => row(`h${i}`, i % 90, 0, 'history', 'acme/a'));
  const vox = Array.from({ length: 10 }, (_, i) => row(`v${i}`, i, 0, 'voyage', 'arena'));
  const out = capSources([...market, ...hist, ...vox]);
  const weigh = (o: string) => out.filter((r) => (r.origin ?? 'market') === o).reduce((s, r) => s + r.weight, 0);
  assert.equal(weigh('market'), 50, "the market's own rows keep their weight");
  assert.ok(Math.abs(weigh('history') - SOURCE_CAP.ratio * 50) < 1e-9, 'history weighs no more than the market');
  assert.equal(weigh('voyage'), 10, 'a source under the cap is left as it is');
  // with the market thin, the floor sets the cap
  const thin = capSources([row('m', 1, 1), ...hist]);
  assert.ok(Math.abs(thin.filter((r) => r.origin === 'history').reduce((s, r) => s + r.weight, 0) - SOURCE_CAP.ratio * SOURCE_CAP.floor) < 1e-9);
  assert.ok(out.every((r) => r.weight <= 1));
});

test("the baseline is the market's own training rows, whatever other sources add", () => {
  const train = [row('m1', 1, 1), row('m2', 2, 1), row('m3', 3, 0), ...Array.from({ length: 30 }, (_, i) => row(`h${i}`, i, 0, 'history', 'acme/a'))];
  const held = [row('m9', 9, 1)];
  const [p] = baselineFor('durability', train, held);
  assert.ok(Math.abs(p - 2 / 3) < 1e-9);
  // with no market row to train on, the real training rows say it
  const [q] = baselineFor('durability', train.filter((r) => r.origin === 'history'), held);
  assert.equal(q, 0);
});

// ---------------------------------------------------------------- a train with history in it

test('a durability train sends history capped, holds out only market rows for the gate, and scores the set-aside rows apart', async () => {
  putRepo();
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  const py = join(tempDir, 'venv', 'bin', 'python');
  mkdirSync(join(py, '..'), { recursive: true });
  writeFileSync(py, '#!/bin/sh\nexit 99\n');
  chmodSync(py, 0o755);
  const savedPy = process.env.PALIMPSEST_PYTHON;
  process.env.PALIMPSEST_PYTHON = py;
  setGate(async (kind) => ({ kind, ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' }));
  let sent: Row[] = [];
  const fake: Spawner = (_cmd, _args, opts): Spawned => {
    const c = JSON.parse(String(opts.stdin)) as { id: string; rows_path: string; out_path: string; version: number };
    sent = readFileSync(c.rows_path, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Row);
    writeFileSync(c.out_path, JSON.stringify(constant('durability', c.version, 0.6)));
    const lines: SpawnLine[] = [{ stream: 'stdout', line: JSON.stringify({ id: c.id, ok: true, epochs: 1, best_epoch: 1, val_loss: 0.1, rows: { fit: 1, val: 1 }, stopped: false }) }];
    return {
      pid: 4244,
      lines: (async function* () {
        yield* lines;
      })(),
      kill: () => {},
      done: Promise.resolve({ code: 0, signal: null }),
    };
  };
  setSpawner(fake);
  try {
    // 100 settled changes of his, stored as a pass would have mined them
    const put = openDb().prepare('INSERT INTO history_rows (repo, sha, at, json) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 100; i++) put.run(FULL, i.toString(16).padStart(40, '0'), ago(200 - i), JSON.stringify({ at: ago(200 - i), y: i % 3 ? 1 : 0, raw: { diff_files: 1 + (i % 4), diff_lines: 10, his_changes: true } }));
    const r = await trainNet('durability', NOW);
    assert.equal(r.status, 'trained', r.reason ?? '');
    const v = r.version!;
    assert.equal(v.rows.heldOut, 0, 'no market row, so nothing for the gate');
    assert.equal(v.trusted, false, 'history alone never makes a net trusted');
    assert.equal(v.rows.aside, 20, "the repo's newest fifth is set aside");
    assert.deepEqual(v.rows.bySource, { history: 100 });
    assert.equal(v.aside?.rows, 20);
    assert.equal(sent.length, 80);
    assert.ok(sent.every((x) => x.origin === 'history' && x.group === FULL));
    const weight = sent.reduce((s, x) => s + x.weight, 0);
    assert.ok(Math.abs(weight - SOURCE_CAP.ratio * SOURCE_CAP.floor) < 1e-9, 'its weight is capped');
    const newestSent = sent.map((x) => x.at).sort().at(-1)!;
    assert.ok(newestSent < ago(200 - 80), 'nothing trained on is newer than what is set aside');
    assert.match(netCard('durability', NOW).reason ?? '', /0 of the 10 market rows/);
  } finally {
    setGate(null);
    setSpawner(realSpawner);
    if (savedPy === undefined) delete process.env.PALIMPSEST_PYTHON;
    else process.env.PALIMPSEST_PYTHON = savedPy;
  }
});
