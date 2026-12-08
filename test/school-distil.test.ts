/**
 * Self-distillation (the breeding spec's 1.6, Stage 6): local passes as LoRA data. Beagle's store,
 * the arena tasks, the LoRA records, a graduate and its market runs are written straight into a
 * temp home (distil-fixtures.ts); nothing reaches a model, a repo or the network.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { askForSchema } from '../engine/market/provider.js';
import { ARENA_TOOLS, raceTurnSchema } from '../engine/school/arenas.js';
import { unseenTasks } from '../engine/school/breeding.js';
import { arenaPasses, dataMixShares, lineKey, localPasses, marketPasses, mergedMix, mixOfLines, mixPasses, passesDir, readManifest, selfShareFor, writeMarketPass, type Pass } from '../engine/school/distil.js';
import { familyTree, recipeWithMix } from '../engine/school/genomes.js';
import { buildLoraData, editSystem } from '../engine/school/lora.js';
import type { Run } from '../shared/types.js';
import { answer, putArena, putGraduate, putLora, putRun, putTask } from './distil-fixtures.js';
import { setUp, tearDown } from './guild-fixtures.js';

beforeEach(() => {
  setUp('school-distil');
  putArena('arena-p');
});

afterEach(async () => {
  await tearDown();
});

const pass = (key: string, base: string, at = '2026-12-01T00:00:00.000Z', task: string | null = null): Pass => ({
  key,
  from: 'arena',
  teacher: { lora: `lora-${base}`, base },
  task,
  repo: 'acme/widgets',
  at,
  tokens: 10,
  messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, { role: 'assistant', content: answer('x', key) }],
});

/** A merged graduate run in the city's runs table, and its transcript as grad-work keeps it. */
function marketRun(id: string, over: Partial<Run> = {}, transcriptModel?: string): void {
  const run = { id, jobId: `job-${id}`, bidId: 'b', agentId: 'grad-x-1', firmId: 'f', repo: 'acme/widgets', model: 'mlx:grad-x-1', branch: 'b', dir: null, baseSha: null, headSha: null, stage: 'done', outcome: 'merged', endedReason: null, progress: { toolCalls: 0, filesChanged: 1, testsRun: 1, turns: 1 }, startedAt: '2026-12-02T00:00:00.000Z', endedAt: '2026-12-02T01:00:00.000Z', prNumber: 1, prUrl: null, mergeSha: null, inspectionId: null, scar: false, unattended: false, ...over } as Run;
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(id, run.jobId, run.repo, run.stage, JSON.stringify(run));
  mkdirSync(passesDir(), { recursive: true });
  const messages = [
    { role: 'system', content: editSystem('acme/widgets') },
    { role: 'user', content: `A change to acme/widgets was asked for:\nFix ${id}\n\nMake the change to the source.` },
    { role: 'assistant', content: answer('x', `market ${id}`) },
  ];
  writeFileSync(join(passesDir(), `${id}.json`), JSON.stringify({ runId: id, model: transcriptModel ?? run.model, at: '2026-12-02T01:00:00.000Z', messages }));
}

test('the self share starts at 30% and moves linearly to 60% as B holds 300 examples', () => {
  assert.equal(selfShareFor(0), 0.3);
  assert.equal(selfShareFor(150), 0.45);
  assert.equal(selfShareFor(300), 0.6);
  assert.equal(selfShareFor(900), 0.6);
});

test('the mix caps the passes at their share, thins B and C in proportion by a seeded draw, and never thins the verified set', () => {
  const self = Array.from({ length: 80 }, (_, i) => pass(`s${String(i).padStart(3, '0')}`, 'a', `2026-12-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`, `t${i}`));
  const cross = Array.from({ length: 20 }, (_, i) => pass(`c${String(i).padStart(3, '0')}`, 'c'));
  const r = mixPasses({ student: 'a', verified: 70, passes: [...self, ...cross], seed: 7 });
  // B holds 80: the share is 0.3 + 0.3 x 80/300 = 0.38, so the passes may be floor(0.38 x 70 / 0.62) = 42
  assert.equal(r.mix.selfShare, 0.38);
  assert.equal(r.kept.length, 42);
  assert.deepEqual({ verified: r.mix.verified, self: r.mix.self, cross: r.mix.cross, crossFrom: r.mix.crossFrom, available: r.mix.available }, { verified: 70, self: 34, cross: 8, crossFrom: { c: 8 }, available: { self: 80, cross: 20 } });
  assert.equal(r.mix.tasks.length, 34, 'every kept arena pass names its task');
  assert.deepEqual(mixPasses({ student: 'a', verified: 70, passes: [...self, ...cross], seed: 7 }).kept.map((p) => p.key), r.kept.map((p) => p.key), 'the same seed draws the same passes');
  assert.notDeepEqual(mixPasses({ student: 'a', verified: 70, passes: [...self, ...cross], seed: 8 }).kept.map((p) => p.key), r.kept.map((p) => p.key), 'another seed draws others');
  const sorted = [...r.kept].sort((x, y) => x.at.localeCompare(y.at) || x.key.localeCompare(y.key));
  assert.deepEqual(r.kept, sorted, 'oldest first');

  // A student on C: the same passes, the other way round.
  const c = mixPasses({ student: 'c', verified: 70, passes: [...self, ...cross], seed: 7 });
  assert.equal(c.mix.available?.self, 20);
  assert.deepEqual(c.mix.crossFrom, { a: c.mix.cross });

  // Few passes: every one is kept and the verified set is whole (A over its weight, never the set smaller).
  const few = mixPasses({ student: 'a', verified: 500, passes: self.slice(0, 5), seed: 0 });
  assert.equal(few.kept.length, 5);
  assert.equal(few.mix.verified, 500);

  // None: nothing drawn, all verified.
  assert.deepEqual(mixPasses({ student: 'a', verified: 502, passes: [], seed: 0 }), { kept: [], mix: { verified: 502, self: 0, cross: 0, crossFrom: {}, tasks: [], available: { self: 0, cross: 0 }, selfShare: 0.3 } });
});

test("an arena pass is the run as it ran: Beagle's system turn rebuilt, then each model turn's input and reply", () => {
  putLora('lora-0000000a', 'a');
  putTask('arena-p:b1', 'arena-p', 'breeding');
  const t = putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a' });
  const got = arenaPasses();
  assert.equal(got.passes.length, 1);
  const p = got.passes[0];
  assert.deepEqual(p.messages, [
    { role: 'system', content: t.system },
    { role: 'user', content: t.user },
    { role: 'assistant', content: t.read },
    // the last turn as the mlx provider sent it in the race (Dec 8): with the turn's schema asked for
    { role: 'user', content: askForSchema(t.result, raceTurnSchema(ARENA_TOOLS)) },
    { role: 'assistant', content: t.reply },
  ]);
  assert.equal(t.system, editSystem('acme/widgets'), 'a raced adapter is held as a verified example is asked');
  assert.deepEqual(p.teacher, { lora: 'lora-0000000a', base: 'a' });
  assert.equal(p.task, 'arena-p:b1');
});

test('no sealed or race task leaks: a race or sealed task, the same planted bug under a breeding id, a past change that was raced, a sealed race, a moved task', () => {
  putLora('lora-0000000a', 'a');
  const bug = { file: 'src/a.ts', line: 3, mutated: 'return 0;' };
  putTask('arena-p:r1', 'arena-p', 'race');
  putTask('arena-p:s1', 'arena-p', 'sealed', bug);
  putTask('arena-p:b-same-bug', 'arena-p', 'breeding', bug);
  putTask('arena-p:b-ok', 'arena-p', 'breeding');
  // a past breeding task whose change is also a race task's
  openDb().prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)').run('arena-p:rp', 'arena-p', 'race', 'commit:abc', JSON.stringify({ truth: { kind: 'past', ref: 'commit:abc', sha: 'abc', commits: ['abc'] } }));
  openDb().prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)').run('arena-p:bp', 'arena-p', 'breeding', 'commit:abc', JSON.stringify({ truth: { kind: 'past', ref: 'commit:abc', sha: 'abc', commits: ['abc'] } }));
  for (const task of ['arena-p:r1', 'arena-p:s1', 'arena-p:b-same-bug', 'arena-p:bp', 'arena-p:gone']) putRun({ arena: 'arena-p', task, genome: 'lora-0000000a' });
  putRun({ arena: 'arena-p', task: 'arena-p:b-ok', genome: 'lora-0000000a', voyageStatus: 'sealed', generation: -1 });
  // a breeding task's id run under another arena
  putArena('arena-q');
  putRun({ arena: 'arena-q', task: 'arena-p:b-ok', genome: 'lora-0000000a' });
  const got = arenaPasses();
  assert.deepEqual(got.passes, []);
  assert.equal(got.left['not-breeding'], 4, 'the race, the sealed, the moved task and the one under another arena');
  assert.equal(got.left.raced, 2, 'the same bug and the raced change');
});

test("Source D stays out: no Claude model's run, in an arena or the market, can become an example", async () => {
  putLora('lora-0000000a', 'a');
  putTask('arena-p:b1', 'arena-p', 'breeding');
  // Claude raced on a breeding task, under its own id, under an adapter's id, as a baseline, and an ollama model
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'sabine', model: 'claude:opus', reply: answer('x', 'claude 1') });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', model: 'claude:sonnet', generation: 1, reply: answer('x', 'claude 2') });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'baseline:claude', model: 'mlx:base', generation: 2, reply: answer('x', 'claude 3') });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', model: 'anthropic:claude-opus', generation: 3, reply: answer('x', 'claude 4') });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', model: 'ollama:qwen', generation: 4, reply: answer('x', 'not ours 5') });
  // the market: a Claude run with a transcript beside it, and a forged transcript naming a graduate for a Claude run
  putGraduate('grad-x-1', 'lora-0000000a');
  marketRun('run-claude', { model: 'claude:sonnet', agentId: 'sabine' });
  marketRun('run-forged', { model: 'claude:opus', agentId: 'sabine' }, 'mlx:grad-x-1');
  // writeMarketPass keeps only a graduate's transcript
  writeMarketPass({ runId: 'run-claude-2', model: 'claude:sonnet', at: '2026-12-02T00:00:00.000Z', messages: [] });
  const scan = localPasses();
  assert.deepEqual(scan.passes, []);
  assert.equal(scan.left['not-adapter'], 7);
  assert.equal(readFileSync(join(passesDir(), 'run-claude.json'), 'utf8').includes('claude:sonnet'), true);
  assert.equal(existsSync(join(passesDir(), 'run-claude-2.json')), false, 'a Claude transcript is never kept');

  // and the set built from them holds none of their replies
  const data = await buildLoraData(Date.parse('2026-12-05T00:00:00.000Z'));
  const text = readFileSync(data.path, 'utf8') + readFileSync(data.validPath, 'utf8');
  for (const word of ['claude 1', 'claude 2', 'claude 3', 'claude 4', 'not ours 5', 'market run-claude', 'market run-forged']) assert.ok(!text.includes(word), word);
  assert.equal(data.mix?.self, 0);
});

test('a market pass is a graduate run merged as shipped and kept; a failed, changed, taken back or unknown one is not', () => {
  putLora('lora-0000000a', 'a');
  putGraduate('grad-x-1', 'lora-0000000a');
  marketRun('run-ok');
  marketRun('run-failed', { outcome: 'failed' });
  marketRun('run-changed', { mergedWithChanges: { headRefOid: null, baseRefName: null, mergeSha: null } });
  marketRun('run-his', { hisChanges: { headRefOid: 'x', commits: ['y'] } });
  marketRun('run-back');
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, json) VALUES (?, ?, ?, 'clawback', ?, ?)").run('2026-12-03T00:00:00.000Z', 'f', 'run-back', 1, JSON.stringify({ jobId: 'job-run-back' }));
  marketRun('run-stranger', { model: 'mlx:grad-y-9', agentId: 'grad-y-9' });
  const got = marketPasses();
  assert.deepEqual(got.passes.map((p) => p.key), ['market:run-ok']);
  assert.deepEqual(got.passes[0].teacher, { lora: 'lora-0000000a', base: 'a' });
  assert.equal(got.left['not-kept'], 4);
  assert.equal(got.left['unknown-teacher'], 1);
});

test('a pass with a path of this Mac in it is left out as secret, and one over LORA.maxSeq as too long', () => {
  putLora('lora-0000000a', 'a');
  putTask('arena-p:b1', 'arena-p', 'breeding');
  putTask('arena-p:b2', 'arena-p', 'breeding');
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', reply: answer('x', homedir()) });
  putRun({ arena: 'arena-p', task: 'arena-p:b2', genome: 'lora-0000000a', reply: answer('x', 'y'.repeat(40_000)) });
  const got = arenaPasses();
  assert.deepEqual(got.passes, []);
  assert.deepEqual({ secret: got.left.secret, long: got.left['too-long'] }, { secret: 1, long: 1 });
});

test("cross-family: a C-line teacher's pass is C for an A-line student, B for a C-line one, and a copy's mix counts its own lines", () => {
  putLora('lora-0000000a', 'a');
  putLora('lora-0000000c', 'c');
  putTask('arena-p:b1', 'arena-p', 'breeding');
  putTask('arena-p:b2', 'arena-p', 'breeding');
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000c' });
  putRun({ arena: 'arena-p', task: 'arena-p:b2', genome: 'lora-0000000a' });
  const passes = arenaPasses().passes;
  const forA = mixPasses({ student: 'a', verified: 100, passes, seed: 0 }).mix;
  assert.deepEqual({ self: forA.self, cross: forA.cross, crossFrom: forA.crossFrom, tasks: forA.tasks }, { self: 1, cross: 1, crossFrom: { c: 1 }, tasks: ['arena-p:b1', 'arena-p:b2'] });
  const forC = mixPasses({ student: 'c', verified: 100, passes, seed: 0 }).mix;
  assert.deepEqual({ self: forC.self, cross: forC.cross, crossFrom: forC.crossFrom }, { self: 1, cross: 1, crossFrom: { a: 1 } });

  // a copy that kept some lines (a shorter base's fit, a mutant's gene) counts those alone
  const manifest = { mix: { ...forA, available: { self: 1, cross: 1 }, selfShare: 0.301 }, lines: { [lineKey('p1')]: { from: 'cross' as const, base: 'c', lora: 'lora-0000000c', task: 'arena-p:b1' }, [lineKey('p2')]: { from: 'self' as const, base: 'a', lora: 'lora-0000000a', task: 'arena-p:b2' } } };
  assert.deepEqual(mixOfLines(['v1', 'p1', 'v2'], manifest), { verified: 2, self: 0, cross: 1, crossFrom: { c: 1 }, tasks: ['arena-p:b1'], available: { self: 1, cross: 1 }, selfShare: 0.301 });
  assert.deepEqual(mixOfLines(['v1'], readManifest(join(paths().school, 'nowhere.json'))), { verified: 1, self: 0, cross: 0, crossFrom: {}, tasks: [] }, 'no manifest: every line verified');
});

test("a screen leaves out every task the child's or the parent's data saw; a cross's mix is its parents' summed", () => {
  const rows = [{ id: 't1' }, { id: 't2' }, { id: 't3' }, { id: 't4' }];
  const child = { examples: 10, mix: { verified: 8, self: 2, cross: 0, crossFrom: {}, tasks: ['t2'] } };
  const parent = { examples: 10, mix: { verified: 9, self: 0, cross: 1, crossFrom: { c: 1 }, tasks: ['t4'] } };
  assert.deepEqual(unseenTasks(rows, child, parent), [{ id: 't1' }, { id: 't3' }]);
  assert.deepEqual(unseenTasks(rows, { examples: 5 }, { examples: 5 }), rows, 'a run from before saw no task');
  assert.deepEqual(mergedMix([child.mix, parent.mix]), { verified: 17, self: 2, cross: 1, crossFrom: { c: 1 }, tasks: ['t2', 't4'], merged: true });
});

test("a recipe's data mix gene says the shares a LoRA trained on, and stays as it was for verified changes alone", () => {
  const recipe = { dataMix: { verified: 1 }, repoWeights: {}, format: 'arena' as const, epochs: 3, lr: 1e-5, maxSeq: 8192, seed: 0, dataHash: null };
  assert.equal(recipeWithMix(recipe, { verified: 100, self: 0, cross: 0, crossFrom: {}, tasks: [] }), recipe);
  assert.equal(recipeWithMix(recipe, null), recipe);
  assert.deepEqual(recipeWithMix(recipe, { verified: 70, self: 20, cross: 10, crossFrom: { c: 10 }, tasks: [] }).dataMix, { verified: 0.7, selfPass: 0.2, arenaTrace: 0.1 });
  assert.equal(dataMixShares(undefined), null);
  assert.deepEqual(familyTree(false).genomes, []);
});

test("a market pass whose job, PR, head or merge is a race or sealed task's is left out as raced, read when the set is built", () => {
  putLora('lora-0000000a', 'a');
  putGraduate('grad-x-1', 'lora-0000000a');
  marketRun('run-pr', { prNumber: 41 });
  marketRun('run-city');
  marketRun('run-merge', { prNumber: 43, mergeSha: 'c'.repeat(40) });
  marketRun('run-ok', { prNumber: 44 });
  assert.equal(marketPasses().passes.length, 4, 'nothing is raced yet');
  // sealed after the transcripts were kept
  const raced = (id: string, ref: string, sha = '') =>
    openDb().prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)').run(id, 'arena-p', 'race', ref, JSON.stringify({ truth: { kind: 'past', ref, sha, commits: sha ? [sha] : [] } }));
  raced('arena-p:r-pr', 'pr:41');
  raced('arena-p:r-city', 'city:job-run-city');
  raced('arena-p:r-merge', `commit:${'c'.repeat(40)}`, 'c'.repeat(40));
  const got = localPasses();
  assert.deepEqual(got.passes.map((p) => p.key), ['market:run-ok']);
  assert.equal(got.left.raced, 3);
});

test("an unreadable Beagle store drops the arena passes alone; the market's still count", () => {
  putLora('lora-0000000a', 'a');
  putGraduate('grad-x-1', 'lora-0000000a');
  marketRun('run-ok');
  mkdirSync(join(paths().school, 'beagle'), { recursive: true });
  writeFileSync(join(paths().school, 'beagle', 'beagle.db'), 'not a database at all, just text');
  assert.deepEqual(arenaPasses().passes, []);
  assert.deepEqual(localPasses().passes.map((p) => p.key), ['market:run-ok']);
});
