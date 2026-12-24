/**
 * The LoRA dataset (Phase 4 Task 24, ruling 23): his verified past work as
 * chat examples in the arena's shape. GitHub is a temp bare repo the mirror
 * is cloned from and a fake runner answering `gh pr list`; sealed tasks are
 * rows written straight into `arena_tasks`. Temp home only; nothing reaches
 * a real repo, the network or a model.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realRunner, setRunner, type Runner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { mirrorDir } from '../engine/mirror.js';
import { getRepo } from '../engine/repos.js';
import { verifiedChanges } from '../engine/school/history.js';
import { applyEdits, applyScopedEdits, ARENA_TOOLS, layoutNote, layoutOf, newJournal, raceTurnSchema, toBeagleArena } from '../engine/school/arenas.js';
import { closeBeagle, loadBeagle } from '../engine/school/beagle.js';
import { askForSchema } from '../engine/market/provider.js';
import { isExploreLine, isLessonLine, mixOfLines, readManifest } from '../engine/school/distil.js';
import { lessonsOf } from '../engine/school/arenas.js';
import { redact } from '../engine/market/jobs.js';
import { marketPrompt } from '../engine/market/grad-work.js';
import { buildLoraData, editPrompt, loraExamplesOf, editSystem, estimateTokens, hunksToEdits, lessonPrompt, partRequest, raceGenome, readCall, readUsable, recordUsable, secretPath, testsPrompt, TRAIN_ASK, type LoraExample } from '../engine/school/lora.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import { LORA } from '../shared/school-rules.js';
import type { Repo } from '../shared/types.js';
import { putArena, putLora, putRun, putTask } from './distil-fixtures.js';
import { checks, FULL, setUp, tearDown, tempDir } from './guild-fixtures.js';

// Dec 23: the golden values below were recorded on Central time, and the order of the examples follows local days, so
// the file failed on Eastern time (his Mac on holiday). Pinned to the zone they were recorded in.
process.env.TZ = 'America/Chicago';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 10, 12, 3, 0).getTime();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

let prs: object[] = [];
let gitCalls: string[][] = [];

const fake: Runner = async (cmd, args, opts) => {
  const base = cmd.split('/').pop() ?? cmd;
  if (base === 'gh') {
    if (args[0] === 'pr' && args[1] === 'list') return { stdout: JSON.stringify(prs), stderr: '', code: 0 };
    return { stdout: '', stderr: `unexpected gh ${args.join(' ')}`, code: 1 };
  }
  if (base === 'git') {
    gitCalls.push(args);
    return realRunner(cmd, args, opts);
  }
  return { stdout: '', stderr: `unexpected ${base}`, code: 1 };
};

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
  gitAt(work, ago(days), 'add', '-A');
  gitAt(work, ago(days), 'commit', '-q', '-m', message);
  return gitAt(work, ago(days), 'rev-parse', 'HEAD');
}

const UTIL = 'export function a() {\n  return 1;\n}\nexport function b() {\n  return 1;\n}\n';
const UTIL_AFTER = 'export function a() {\n  return 1;\n}\nexport function b() {\n  return 2;\n}\n';
/** 30 KB: over LORA.maxFileBytes. */
const BIG = Array.from({ length: 750 }, (_, i) => `export const big${String(i).padStart(4, '0')} = 'abcdefghijklmnop';\n`).join('');
/** 20 KB: under the byte cap; two of them are over LORA.maxSeq tokens once shown. */
const LONG = Array.from({ length: 500 }, (_, i) => `export const v${String(i).padStart(4, '0')} = 'abcdefghijklmnopq';\n`).join('');

interface World {
  repo: Repo;
  util: string;
  big: string;
  long: string;
  prMerge: string;
  prSide: string;
  sealedCommit: string;
  link: string;
  small: string[];
}

function world(extra?: (work: string) => void): World {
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
    checks: checks({ test: null }),
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  const work = join(tempDir, 'his-work');
  mkdirSync(work, { recursive: true });
  gitAt(work, ago(200), 'init', '-q', '-b', 'main');
  const root: Record<string, string> = { 'README.md': 'widgets\n', 'src/util.ts': UTIL, 'src/big.ts': BIG, 'src/long.ts': LONG, 'src/long2.ts': LONG.replace(/ = 'a/g, " = 'b"), 'src/p.ts': 'export const p = 1;\n', 'src/q.ts': 'export const q = 1;\n', 'src/s.ts': 'export const s = 1;\n' };
  for (let i = 0; i < 10; i++) root[`src/n${i}.ts`] = `export const n${i} = 1;\n`;
  commit(work, 200, root, 'first');
  const util = commit(work, 150, { 'src/util.ts': UTIL_AFTER, 'test/util.test.ts': "test('b is 2', () => {});\n" }, 'Make b answer two\n\nThe callers want two.');
  const big = commit(work, 140, { 'src/big.ts': BIG.replace('big0001', 'big0001b') }, 'Rename one big constant');
  const long = commit(work, 130, { 'src/long.ts': LONG.replace("v0007 = 'abcdefghijklmnopq'", "v0007 = 'changed'"), 'src/long2.ts': LONG.replace(/ = 'a/g, " = 'b").replace("v0009 = 'bbcdefghijklmnopq'", "v0009 = 'changed'") }, 'Change one constant in each long file');
  gitAt(work, ago(121), 'checkout', '-q', '-b', 'feature');
  const prSide = commit(work, 121, { 'src/p.ts': 'export const p = 2;\n' }, 'Make p two');
  gitAt(work, ago(120), 'checkout', '-q', 'main');
  gitAt(work, ago(120), 'merge', '-q', '--no-ff', '-m', 'Merge pull request #5 from acme/feature', 'feature');
  const prMerge = gitAt(work, ago(120), 'rev-parse', 'HEAD');
  const sealedCommit = commit(work, 115, { 'src/q.ts': 'export const q = 2;\n' }, 'Make q two');
  symlinkSync('util.ts', join(work, 'src', 'alias.ts'));
  const link = commit(work, 105, { 'src/s.ts': 'export const s = 2;\n' }, 'Make s two and alias util');
  const small: string[] = [];
  for (let i = 0; i < 10; i++) small.push(commit(work, 100 - i, { [`src/n${i}.ts`]: `export const n${i} = 2;\n` }, `Make n${i} two`));
  extra?.(work);
  const remote = join(tempDir, 'github', 'acme__widgets.git');
  mkdirSync(dirname(remote), { recursive: true });
  gitAt(tempDir, ago(0), 'clone', '-q', '--bare', work, remote);
  mkdirSync(paths().mirrors, { recursive: true });
  gitAt(tempDir, ago(0), 'clone', '-q', '--bare', remote, mirrorDir(FULL));
  prs = [{ number: 5, title: 'Make p two', mergedAt: ago(120), mergeCommit: { oid: prMerge }, url: `https://github.com/${FULL}/pull/5`, headRefName: 'feature' }];
  return { repo: getRepo(FULL)!, util, big, long, prMerge, prSide, sealedCommit, link, small };
}

/** A sealed past task, as Task 20 writes it (or a task of another split, the same way). */
function sealTask(id: string, ref: string, truth: { ref: string; sha: string; commits: string[] }, split: 'sealed' | 'race' | 'breeding' = 'sealed'): void {
  openDb()
    .prepare('INSERT INTO arena_tasks (id, arena, split, ref, json) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'arena-x', split, ref, JSON.stringify({ id, arena: 'arena-x', split, ref, input: {}, truth: { kind: 'past', parent: '', testFiles: [], sourceFiles: [], failing: [], fix: '', ...truth } }));
}

/** Applies edits the way the arena does: each find exactly once, replaced whole. */
function applyAll(text: string, edits: Array<{ find: string; replace: string }>): string {
  let s = text;
  for (const e of edits) {
    assert.ok(e.find.length > 0, 'a find is never empty');
    assert.equal(s.split(e.find).length - 1, 1, `find appears once: ${JSON.stringify(e.find)}`);
    s = s.replace(e.find, () => e.replace);
  }
  return s;
}

const shaOf = (e: LoraExample) => e.sha;
/** The examples that answer (Dec 8: not the exploring examples drawn beside them). */
const answering = (e: LoraExample) => e.kind !== 'explore';
const readJsonl = (p: string) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { messages: Array<{ role: string; content: string }> });

beforeEach(() => {
  setUp('school-lora-data');
  prs = [];
  gitCalls = [];
  setRunner(fake);
  patchSettings({ school: { ...getSettings().school, enabled: true, commitsAsWork: true } });
});

afterEach(async () => {
  setRunner(realRunner);
  await tearDown();
});

test('hunksToEdits widens a repeated line until unique and reproduces the after text', () => {
  const patch = '--- a/src/util.ts\n+++ b/src/util.ts\n@@ -5 +5 @@ export function b() {\n-  return 1;\n+  return 2;\n';
  const edits = hunksToEdits(UTIL, patch);
  assert.ok(edits, 'the patch becomes edits');
  assert.equal(edits.length, 1);
  assert.notEqual(edits[0].find, '  return 1;\n', 'the repeated line alone is not unique');
  assert.equal(UTIL.split(edits[0].find).length - 1, 1, 'the widened find is unique');
  assert.equal(applyAll(UTIL, edits), UTIL_AFTER);

  // A real git patch with several hunks, an insertion with no context and a last line with no newline.
  const before = Array.from({ length: 40 }, (_, i) => (i % 5 === 0 ? '}\n' : `line ${i}\n`)).join('') + 'end';
  const after = before.replace('line 3\n', 'line three\n').replace('line 21\n', 'line 21\n}\nnew\n').replace(/end$/, 'the end\n');
  const dir = join(tempDir, 'hunks');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a'), before);
  writeFileSync(join(dir, 'b'), after);
  for (const u of ['-U0', '-U3']) {
    const r = spawnSync('git', ['diff', '--no-index', u, 'a', 'b'], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    const got = hunksToEdits(before, r.stdout);
    assert.ok(got, `${u} becomes edits`);
    assert.equal(applyAll(before, got), after, `${u} reproduces the after text`);
  }

  // Nothing to anchor on: a file created from nothing, or a patch that does not fit the before text.
  assert.equal(hunksToEdits('', '@@ -0,0 +1 @@\n+x\n'), null);
  assert.equal(hunksToEdits(UTIL, '@@ -5 +5 @@\n-  return 9;\n+  return 2;\n'), null);
});

test("hunksToEdits drops a diff's unchanged context lines, so a find is only as wide as uniqueness needs (Dec 21)", () => {
  // Dec 20's race: the 14B LoRA answered with finds of 290 to 1662 chars and none applied; its data's finds carried git's 3 context lines a side.
  const before = Array.from({ length: 30 }, (_, i) => `const v${i} = ${i};\n`).join('');
  const after = before.replace('const v12 = 12;\n', 'const v12 = 120;\n').replace('const v20 = 20;\n', 'const v20 = 20;\nconst extra = 1;\n');
  const dir = join(tempDir, 'context');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a'), before);
  writeFileSync(join(dir, 'b'), after);
  const r = spawnSync('git', ['diff', '--no-index', '-U3', 'a', 'b'], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  const got = hunksToEdits(before, r.stdout);
  assert.ok(got, 'the patch becomes edits');
  assert.deepEqual(got, [
    { find: 'const v12 = 12;\n', replace: 'const v12 = 120;\n' },
    // a pure insertion anchors on one neighbouring line
    { find: 'const v20 = 20;\n', replace: 'const v20 = 20;\nconst extra = 1;\n' },
  ]);
  assert.equal(applyAll(before, got), after);

  // A repeated changed line still widens only as far as it must.
  const patch = '@@ -3,4 +3,4 @@\n }\n export function b() {\n-  return 1;\n+  return 2;\n }\n';
  const edits = hunksToEdits(UTIL, patch);
  assert.deepEqual(edits, [{ find: 'export function b() {\n  return 1;\n', replace: 'export function b() {\n  return 2;\n' }]);
});

test("a race task's change is never in the data either (Dec 5), and a breeding task's still is", async () => {
  const w = world();
  // the sealed commit stands here as a race task, and util as a breeding one
  sealTask('arena-x:3', w.sealedCommit, { ref: `commit:${w.sealedCommit}`, sha: w.sealedCommit, commits: [w.sealedCommit] }, 'race');
  sealTask('arena-x:4', w.util, { ref: `commit:${w.util}`, sha: w.util, commits: [w.util] }, 'breeding');
  const got = await buildLoraData(NOW);
  const shas = got.examples.map(shaOf);
  assert.ok(!shas.includes(w.sealedCommit), 'the race task is not an example');
  assert.ok(shas.includes(w.util), 'a breeding task may be trained on');
  assert.equal(got.skipped.sealed, 1);
  // the dry count reads the same refs as the build
  const change = (await verifiedChanges(w.repo, NOW)).find((c) => c.sha === w.sealedCommit);
  assert.ok(change, 'the race task is a verified change');
  const dry = await loraExamplesOf(w.repo, change);
  assert.ok(!('error' in dry) && dry.skip === 'sealed', JSON.stringify(dry));
});

test('each verified change is an example and a sealed one is skipped as sealed', async () => {
  const w = world();
  // A merge PR sealed only through its inner commit, and a direct commit sealed by its task ref.
  sealTask('arena-x:1', 'other', { ref: `commit:${w.prSide}`, sha: w.prSide, commits: [w.prSide] });
  sealTask('arena-x:2', w.sealedCommit, { ref: `commit:${w.sealedCommit}`, sha: w.sealedCommit, commits: [w.sealedCommit] });
  const got = await buildLoraData(NOW);
  const shas = got.examples.filter(answering).map(shaOf);
  assert.ok(!got.examples.some((e) => e.sha === w.prMerge || e.sha === w.sealedCommit), 'nothing of a sealed change, exploring examples included');
  assert.ok(!shas.includes(w.prMerge), "the PR whose inner commit is sealed is not an example");
  assert.ok(!shas.includes(w.sealedCommit), 'the sealed commit is not an example');
  assert.equal(got.skipped.sealed, 2);
  assert.deepEqual(shas, [w.util, w.util, w.link, ...w.small], 'every other verified change is an example, oldest first; util added a test, so it is a test example too');
  assert.deepEqual(got.examples.filter((e) => e.sha === w.util).map((e) => e.kind), ['explore', 'source', 'tests'], "a change's source example comes before its test example, its exploring example (Dec 8) before both");

  const util = got.examples.find((e) => e.sha === w.util && e.kind === 'source')!;
  assert.equal(util.ref, `commit:${w.util}`);
  assert.equal(util.repo, FULL);
  const [sys, user, ...rest] = util.messages;
  assert.equal(sys.role, 'system');
  assert.match(sys.content, /Reply with JSON only\./);
  assert.match(sys.content, /"action": "answer"/);
  assert.match(sys.content, /read_file/);
  assert.equal(user.role, 'user');
  assert.match(user.content, /Make b answer two/);
  assert.match(user.content, /The callers want two\./);
  assert.match(user.content, /test\/util\.test\.ts/, 'the tests it added are shown');
  // read_file of the source file, its result, then the answer.
  assert.deepEqual(rest.map((m) => m.role), ['assistant', 'user', 'assistant']);
  assert.deepEqual(JSON.parse(rest[0].content), { action: 'read_file', args: { file: 'src/util.ts' } });
  assert.match(rest[1].content, /^Result of read_file: /);
  assert.match(rest[1].content, /5:   return 1;/);
  const answer = JSON.parse(rest[2].content) as { action: string; answer: { edits: Array<{ file: string; find: string; replace: string }> } };
  assert.equal(answer.action, 'answer');
  assert.ok(answer.answer.edits.every((e) => e.file === 'src/util.ts'), 'only source is edited, never the test');
  assert.equal(applyAll(UTIL, answer.answer.edits), UTIL_AFTER);

  const link = got.examples.find((e) => e.sha === w.link && e.kind === 'source')!;
  const text = link.messages.map((m) => m.content).join('\n');
  assert.ok(!text.includes('alias.ts'), 'a symlinked file is never read nor edited');
  assert.match(text, /src\/s\.ts/);
  assert.ok(!gitCalls.some((a) => a.join(' ').includes('alias.ts')), 'git never reads the link by name');
});

test("an example's prompt is editPrompt's, the builder a graduate's market work is asked with", async () => {
  const w = world();
  const got = await buildLoraData(NOW);
  const util = got.examples.find((e) => e.sha === w.util && e.kind === 'source')!;
  const user = util.messages[1].content;
  const tests = user.slice(user.indexOf('The tests it added or changed:\n') + 'The tests it added or changed:\n'.length, user.lastIndexOf(`\n\n${TRAIN_ASK}`));
  assert.match(tests, /^--- \/dev\/null\n\+\+\+ b\/test\/util\.test\.ts/);
  const prompt = editPrompt({ system: editSystem(FULL), repo: FULL, request: 'Make b answer two\n\nThe callers want two.', tests, race: true, reads: [{ file: 'src/util.ts', text: UTIL }] });
  assert.deepEqual(util.messages.slice(0, -1), prompt, 'everything before the answer is the shared builder');
  // A source-fix market prompt shares its system turn and its read turns.
  const market = marketPrompt({ repo: FULL, title: 't', body: 'b', acceptance: [], scope: ['src/util.ts'] }, [{ file: 'src/util.ts', text: UTIL }]);
  assert.equal(market[0].content, util.messages[0].content);
  assert.deepEqual(market.slice(2), util.messages.slice(2, -1));
});

test('a 30 KB file skips the change', async () => {
  const w = world();
  assert.ok(Buffer.byteLength(BIG) > LORA.maxFileBytes);
  const got = await buildLoraData(NOW);
  assert.ok(!got.examples.map(shaOf).includes(w.big));
  assert.equal(got.skipped['too-large'], 1);
});

test('an example over LORA.maxSeq tokens is skipped', async () => {
  const w = world();
  assert.ok(Buffer.byteLength(LONG) < LORA.maxFileBytes);
  const got = await buildLoraData(NOW);
  assert.ok(!got.examples.map(shaOf).includes(w.long));
  assert.equal(got.skipped['too-long'], 1);
  assert.ok(got.examples.every((e) => e.tokens <= LORA.maxSeq && e.tokens === estimateTokens(e.messages)));
});

test('the latest 10% go to valid.jsonl', async () => {
  const w = world();
  const got = await buildLoraData(NOW);
  assert.equal(got.examples.filter(answering).length, 15, "13 changes' source examples and util's test example");
  assert.equal(got.examples.length, 29, 'and an exploring example beside each whole source example (Dec 8)');
  const train = readJsonl(got.path);
  const valid = readJsonl(got.validPath);
  assert.equal(valid.filter((m) => m.messages.at(-1)!.content.startsWith('{"action":"answer"')).length, 2, 'one in ten answers, rounded, is held for validation');
  assert.equal(valid.length, 4, 'with their exploring examples');
  assert.equal(train.length, 25);
  const last = got.examples.at(-1)!;
  assert.equal(last.sha, w.small[9], 'the newest change');
  assert.deepEqual(valid[3], { messages: last.messages });
  assert.deepEqual(train, got.examples.slice(0, 25).map((e) => ({ messages: e.messages })));
});

test('the data stays under paths().school', async () => {
  world();
  const got = await buildLoraData(NOW);
  const school = realpathSync(paths().school);
  for (const p of [got.path, got.validPath]) {
    assert.ok(existsSync(p));
    assert.ok(realpathSync(p).startsWith(`${school}/lora/`), `${p} is under the Institute`);
  }
  assert.equal(dirname(got.path), dirname(got.validPath));
  assert.deepEqual(readdirSync(dirname(got.path)).sort(), ['train.jsonl', 'valid.jsonl']);
  assert.ok(school.startsWith(realpathSync(tempDir)), 'the Institute is the temp home');
});

test('a token in a test diff or a commit message, or a .env change, is skipped as secret', async () => {
  const token = `ghp_${'aB3'.repeat(12)}`;
  let inTest = '';
  let inMessage = '';
  let env = '';
  let plain = '';
  const w = world((work) => {
    inTest = commit(work, 60, { 'src/n0.ts': 'export const n0 = 3;\n', 'test/n0.test.ts': `const t = '${token}';\n` }, 'Make n0 three');
    inMessage = commit(work, 58, { 'src/n1.ts': 'export const n1 = 3;\n' }, `Make n1 three\n\nUsed ${token} to check.`);
    env = commit(work, 56, { 'src/n2.ts': 'export const n2 = 3;\n', 'config/.env.local': 'A=1\n' }, 'Make n2 three');
    plain = commit(work, 54, { 'src/n3.ts': 'export const n3 = 3;\n' }, 'Make n3 three');
  });
  gitCalls = [];
  const got = await buildLoraData(NOW);
  const shas = got.examples.map(shaOf);
  for (const s of [inTest, inMessage, env]) assert.ok(!shas.includes(s), 'a change with a secret is no example');
  assert.equal(got.skipped.secret, 3);
  assert.ok(shas.includes(plain), 'an ordinary change still becomes an example');
  assert.ok(shas.includes(w.small[0]));
  const text = [readFileSync(got.path, 'utf8'), readFileSync(got.validPath, 'utf8')].join('');
  assert.ok(!text.includes(token), 'the token is nowhere in the data');
  assert.ok(!text.includes('.env'), 'the .env change is nowhere in the data');
  assert.ok(!gitCalls.some((a) => a.join(' ').includes('.env')), 'the .env file is never read');

  for (const p of ['.env', 'a/.env.production', 'certs/server.pem', 'k/tls.KEY', 'id_rsa.pub', 'credentials.json', 'secrets.yaml', 'home/.ssh/config', 'x/.aws/credentials', '.npmrc', '.netrc', '.git-credentials', 'cert.p12', 'dot/.config/gh/hosts.yml', '.docker/config.json', '.gnupg/k']) {
    assert.ok(secretPath(p), `${p} is secret`);
  }
  for (const p of ['src/env.ts', 'src/keyboard.ts', 'src/config/gh.ts', 'src/secret_sauce.ts', 'environment.md']) assert.ok(!secretPath(p), `${p} is not secret`);
});

test('a change that creates a source file is an example whose answer creates it with an empty find; one that removes a source file is still not-unique', async () => {
  const HALF = 'export function half(n: number): number {\n  return n / 2;\n}\n';
  let creates = '';
  let removes = '';
  world((work) => {
    creates = commit(work, 80, { 'src/lib/half.ts': HALF, 'src/util.ts': UTIL_AFTER.replace('return 2;', 'return 3;'), 'test/half.test.ts': "test('half', () => {});\n" }, 'Add half');
    gitAt(work, ago(79), 'rm', '-q', 'src/s.ts');
    gitAt(work, ago(79), 'commit', '-q', '-m', 'Drop s');
    removes = gitAt(work, ago(79), 'rev-parse', 'HEAD');
  });
  const got = await buildLoraData(NOW);
  const shas = got.examples.map(shaOf);
  assert.ok(shas.includes(creates), 'the change that creates a file is an example');
  assert.ok(!shas.includes(removes), 'the change that removes a file is not');
  assert.equal(got.skipped['not-unique'], 1);

  const ex = got.examples.find((e) => e.sha === creates && e.kind === 'source')!;
  const reads = ex.messages.filter((m) => m.role === 'assistant' && m.content.includes('"read_file"')).map((m) => JSON.parse(m.content).args.file);
  assert.deepEqual(reads, ['src/util.ts'], 'only the file that was there is read');
  const answer = JSON.parse(ex.messages.at(-1)!.content) as { answer: { edits: Array<{ file: string; find: string; replace: string }> } };
  const made = answer.answer.edits.filter((e) => e.file === 'src/lib/half.ts');
  assert.deepEqual(made, [{ file: 'src/lib/half.ts', find: '', replace: HALF }]);
  assert.ok(!answer.answer.edits.some((e) => e.file.startsWith('test/')), 'the test it added is shown, never written');
  assert.match(ex.messages[1].content, /test\/half\.test\.ts/);

  // The arena's own applyEdits turns the tree before the change into the tree after it.
  const dir = join(tempDir, 'apply-created');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/util.ts'), UTIL_AFTER);
  assert.equal(applyEdits(dir, answer.answer.edits, ''), null);
  assert.equal(readFileSync(join(dir, 'src/lib/half.ts'), 'utf8'), HALF);
  assert.equal(readFileSync(join(dir, 'src/util.ts'), 'utf8'), UTIL_AFTER.replace('return 2;', 'return 3;'));
  assert.match(ex.messages[0].content, /To create a new source file, give an empty find/);
});

test('a change that created a file the arena would refuse to create (a runner shadow, a test by another convention) is not an example', async () => {
  let shadow = '';
  world((work) => {
    shadow = commit(work, 78, { 'src/test-helper.js': 'export const h = 1;\n', 'src/util.ts': UTIL_AFTER.replace('return 2;', 'return 4;') }, 'Add a helper');
  });
  const got = await buildLoraData(NOW);
  assert.ok(!got.examples.map(shaOf).includes(shadow));
  assert.equal(got.skipped['not-unique'], 1);
});

test('a merged PR that edits no source (a data refresh of many files) is skipped as no-edit without reading the size of each file', async () => {
  let refresh = '';
  const w = world((work) => {
    const data: Record<string, string> = {};
    for (let i = 0; i < 300; i++) data[`data/item${i}.json`] = `{"i": ${i}}\n`;
    refresh = commit(work, 90, data, 'Refresh the catalog (#6)');
  });
  prs.push({ number: 6, title: 'Refresh the catalog', mergedAt: ago(90), mergeCommit: { oid: refresh }, url: `https://github.com/${FULL}/pull/6`, headRefName: 'chore/refresh' });
  gitCalls = [];
  const got = await buildLoraData(NOW);
  assert.ok(!got.examples.map(shaOf).includes(refresh));
  assert.ok(got.examples.map(shaOf).includes(w.util), 'the other changes still make examples');
  assert.equal(got.skipped['no-edit'], 1);
  const sizes = gitCalls.filter((a) => a.includes('cat-file') && a.includes('-s')).length;
  assert.ok(sizes < 100, `${sizes} blob size reads: a change with no source to edit is never sized file by file`);
});

// ---------------------------------------------------------------- Dec 5: test examples, and big changes split

type Edit = { file: string; find: string; replace: string };
const answerOf = (e: LoraExample) => (JSON.parse(e.messages.at(-1)!.content) as { answer: { edits: Edit[] } }).answer.edits;
const readsOf = (e: LoraExample) => e.messages.filter((m) => m.role === 'assistant' && m.content.includes('"read_file"')).map((m) => (JSON.parse(m.content) as { args: { file: string } }).args.file);
const UTIL_TEST = "test('b is 2', () => {});\n";

/** 9 KB: one fits an example with room to spare, three do not. */
const med = (tag: string) => Array.from({ length: 200 }, (_, i) => `export const ${tag}${String(i).padStart(3, '0')} = 'abcdefghijklmnopqrstu';\n`).join('');

test('a change that only writes tests is a test example, asked exactly as a graduate is asked for a test-only job', async () => {
  const ADDED = "test('n0 is 1', () => {});\n";
  const CHANGED = UTIL_TEST.replace('});\n', "});\ntest('a is 1', () => {});\n");
  let only = '';
  world((work) => {
    only = commit(work, 70, { 'test/n0.test.ts': ADDED, 'test/util.test.ts': CHANGED }, 'Cover n0 and a');
  });
  const got = await buildLoraData(NOW);
  const mine = got.examples.filter((e) => e.sha === only);
  assert.deepEqual(mine.map((e) => e.kind), ['tests'], 'a test-only change is one test example, no longer no-edit');
  assert.equal(got.skipped['no-edit'], 0);
  const ex = mine[0];
  assert.equal(ex.part, undefined, 'it fits whole');
  const reads = [{ file: 'test/util.test.ts', text: UTIL_TEST }];
  assert.deepEqual(ex.messages.slice(0, -1), testsPrompt({ repo: FULL, request: 'Cover n0 and a', scope: ['test/n0.test.ts', 'test/util.test.ts'], reads }), 'the prompt is the shared test builder');
  // The market's test-only prompt for a job titled as the change, with the same scope and files, is the same prompt.
  const market = marketPrompt({ repo: FULL, title: 'Cover n0 and a', body: '', acceptance: [], scope: ['test/n0.test.ts', 'test/util.test.ts'] }, reads);
  assert.deepEqual(market, ex.messages.slice(0, -1), 'trained and asked word for word alike');

  // The market's applier, with the scope the example names, turns the tests before into the tests after.
  const dir = join(tempDir, 'apply-tests');
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'test/util.test.ts'), UTIL_TEST);
  assert.equal(applyScopedEdits(dir, answerOf(ex), ['test/n0.test.ts', 'test/util.test.ts'], newJournal()), null);
  assert.equal(readFileSync(join(dir, 'test/n0.test.ts'), 'utf8'), ADDED);
  assert.equal(readFileSync(join(dir, 'test/util.test.ts'), 'utf8'), CHANGED);
});

test('a change with source and tests is a source example and a test example; the test example shows the source as it became', async () => {
  const w = world();
  const got = await buildLoraData(NOW);
  const tests = got.examples.find((e) => e.sha === w.util && e.kind === 'tests')!;
  assert.deepEqual(readsOf(tests), ['src/util.ts'], 'the new test file is not read; the source it tests is');
  assert.match(tests.messages[3].content, /5:   return 2;/, 'the source is shown after the change');
  assert.deepEqual(answerOf(tests), [{ file: 'test/util.test.ts', find: '', replace: UTIL_TEST }]);
  assert.match(tests.messages[0].content, /add or extend tests/i);
  assert.ok(answerOf(got.examples.find((e) => e.sha === w.util && e.kind === 'source')!).every((e) => e.file === 'src/util.ts'), 'the source example still never writes a test');
  assert.deepEqual(got.kinds, { source: 14, tests: 1, explore: 14, lesson: 0 });
});

test('a test a graduate could never write (a hidden path, a name no new file takes) gives no test example', async () => {
  let hidden = '';
  let shadow = '';
  world((work) => {
    hidden = commit(work, 72, { '.ci/test/x.test.ts': "test('x', () => {});\n" }, 'Hidden test');
    shadow = commit(work, 71, { 'test/test-helper.js': 'export const h = 1;\n' }, 'Shadow');
  });
  const got = await buildLoraData(NOW);
  assert.ok(!got.examples.some((e) => e.sha === hidden || e.sha === shadow));
  assert.equal(got.skipped['not-unique'], 2);
});

test('a token in a test-only change keeps it out as secret', async () => {
  const token = `ghp_${'aB3'.repeat(12)}`;
  let leak = '';
  world((work) => {
    leak = commit(work, 66, { 'test/leak.test.ts': `const t = '${token}';\n` }, 'Leak');
  });
  const got = await buildLoraData(NOW);
  assert.ok(!got.examples.some((e) => e.sha === leak));
  assert.equal(got.skipped.secret, 1);
  assert.ok(!readFileSync(got.path, 'utf8').includes(token) && !readFileSync(got.validPath, 'utf8').includes(token));
});

test('a change too long whole is split into parts, each naming its files and fitting, which together are the change', async () => {
  const A = med('a');
  const B = med('b');
  const C = med('c');
  let three = '';
  let adds = '';
  world((work) => {
    adds = commit(work, 69,{ 'src/ma.ts': A, 'src/mb.ts': B, 'src/mc.ts': C }, 'Add the medium files');
    three = commit(work, 68, { 'src/ma.ts': A.replace('a005', 'a005x'), 'src/mb.ts': B.replace('b006', 'b006x'), 'src/mc.ts': C.replace('c007', 'c007x') }, 'Rename one constant in each');
  });
  const got = await buildLoraData(NOW);
  const parts = got.examples.filter((e) => e.sha === three);
  assert.ok(parts.length >= 2, `split into ${parts.length} parts`);
  assert.ok(parts.every((e) => e.kind === 'source' && e.part && e.tokens <= LORA.maxSeq && e.tokens === estimateTokens(e.messages)));
  assert.deepEqual(parts.flatMap((e) => e.part!), ['src/ma.ts', 'src/mb.ts', 'src/mc.ts'], 'every file is in exactly one part, in order');
  for (const e of parts) {
    assert.ok(e.messages[1].content.includes(partRequest('Rename one constant in each', e.part!)), 'the request is the change, naming the part');
    assert.ok(!e.messages[1].content.includes('The tests it added'), 'a part carries no tests diff');
    assert.deepEqual(readsOf(e), e.part);
    assert.deepEqual([...new Set(answerOf(e).map((x) => x.file))], e.part);
  }
  const files: Record<string, string> = { 'src/ma.ts': A, 'src/mb.ts': B, 'src/mc.ts': C };
  for (const x of parts.flatMap(answerOf)) files[x.file] = applyAll(files[x.file], [x]);
  assert.deepEqual(files, { 'src/ma.ts': A.replace('a005', 'a005x'), 'src/mb.ts': B.replace('b006', 'b006x'), 'src/mc.ts': C.replace('c007', 'c007x') });
  // The commit that made the three files is split too: three whole files as created are over LORA.maxSeq at once.
  const made = got.examples.filter((e) => e.sha === adds);
  assert.deepEqual(made.flatMap((e) => e.part!), ['src/ma.ts', 'src/mb.ts', 'src/mc.ts']);
  assert.ok(made.every((e) => readsOf(e).length === 0 && answerOf(e).every((x) => x.find === '')), 'a created file is never read, its edit an empty find');
  assert.deepEqual(got.split, { changes: 2, parts: parts.length + made.length });
  assert.equal(got.skipped['too-long'], 1, 'the change of two files each too long alone still stays out');
});

test('a big file beside the change is left out: data never shown no longer drops it, and a big source file leaves the rest as a part', async () => {
  let withData = '';
  let withBig = '';
  world((work) => {
    withData = commit(work, 67, { 'data/catalog.json': `${BIG}x\n`, 'src/q.ts': 'export const q = 3;\n' }, 'Refresh the catalog and q');
    withBig = commit(work, 65, { 'src/big.ts': BIG.replace('big0002', 'big0002b'), 'src/p.ts': 'export const p = 5;\n' }, 'Rename a big one and p');
  });
  const got = await buildLoraData(NOW);
  const data = got.examples.filter((e) => e.sha === withData && answering(e));
  assert.equal(data.length, 1);
  assert.equal(data[0].part, undefined, 'the change is whole: the catalog is not source and is never shown');
  const big = got.examples.filter((e) => e.sha === withBig && answering(e));
  assert.equal(big.length, 1);
  assert.deepEqual(big[0].part, ['src/p.ts'], 'the big file is left out and the part names what it holds');
  assert.ok(!big[0].messages.some((m) => m.content.includes('big0002')), 'nothing of the big file is shown');
  assert.equal(got.skipped['too-large'], 1, 'a change whose only source is too big still stays out');
});

test('the same change in a fork trains once, and the build is the same bytes each time', async () => {
  world();
  const fork = { ...getRepo(FULL)!, fullName: 'acme/gadgets', slot: 1 };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(fork.fullName, JSON.stringify(fork));
  gitAt(tempDir, ago(0), 'clone', '-q', '--bare', join(tempDir, 'github', 'acme__widgets.git'), mirrorDir(fork.fullName));
  const got = await buildLoraData(NOW);
  assert.equal(got.examples.filter(answering).length, 15, 'one copy of each');
  assert.equal(got.duplicates, 15, "the fork's copies are dropped");
  const first = [readFileSync(got.path, 'utf8'), readFileSync(got.validPath, 'utf8')];
  const again = await buildLoraData(NOW);
  assert.deepEqual([readFileSync(again.path, 'utf8'), readFileSync(again.validPath, 'utf8')], first, 'the same inputs write the same data');

  const rec = recordUsable(got, NOW);
  assert.deepEqual(readUsable(), rec);
  assert.equal(rec.verified, 32, "both repos' 16 verified changes were looked at");
  assert.deepEqual(rec.skipped, { sealed: 0, secret: 0, 'too-large': 2, 'too-long': 2, 'not-unique': 0, 'no-edit': 0 }, 'set aside counts changes that gave no example; a copy dropped is not one');
  assert.deepEqual({ usable: rec.usable, kinds: rec.kinds, split: rec.split, duplicates: rec.duplicates }, { usable: 15, kinds: { source: 14, tests: 1, explore: 14, lesson: 0 }, split: { changes: 0, parts: 0 }, duplicates: 15 });
});

// ---------------------------------------------------------------- Stage 6: no pass, no change

/**
 * The world's set as the builder wrote it before local passes existed (Dec 5, 9cafb93): its train and valid files' sha256 and its examples' refs in order.
 * Since Dec 8 the files also hold exploring examples, and each race-shaped example's last user turn asks for the
 * race's schema as the mlx provider asks in a race: the answers alone are these bytes (b3b268da… and 023f9bf1… before
 * the schema line), the order is unchanged. Dec 21: train is a55fe8c5... (c23a3d54... before) as finds lost the diff's context lines.
 */
const GOLD = {
  train: 'a55fe8c5d85f5efb32fa62bf6b903f91cf441c0a5421dd2762c4193b9445c7e6',
  valid: 'a4bbe2209fbbe2c30ea9cf1244f9be44c40933d270e4f8035fb5001183dcaaff',
  order: 'e1b3e7c93c4176e9c99b952e39f1545872b9fcd82d2b7d82adda273e67d29e51',
};

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** A data file's bytes without its exploring examples (Dec 8): the answers alone, as the file was before them. */
const answerSha = (path: string) => sha(readFileSync(path, 'utf8').split('\n').filter((l) => l && !isExploreLine(l)).map((l) => `${l}\n`).join(''));

test('Stage 6: with no local pass the set is the very same bytes, examples and order it was before passes existed', async () => {
  const w = world();
  sealTask('arena-x:3', w.sealedCommit, { ref: `commit:${w.sealedCommit}`, sha: w.sealedCommit, commits: [w.sealedCommit] }, 'race');
  sealTask('arena-x:4', w.util, { ref: `commit:${w.util}`, sha: w.util, commits: [w.util] }, 'breeding');
  const got = await buildLoraData(NOW);
  const before = readFileSync(got.path, 'utf8');
  const order = sha(got.examples.filter(answering).map((e) => `${e.repo} ${e.ref} ${e.kind} ${(e.part ?? []).join(',')}`).join('\n'));
  assert.deepEqual({ train: answerSha(got.path), valid: answerSha(got.validPath), order }, GOLD);
  assert.deepEqual(got.mix, { verified: got.examples.filter(answering).length, explore: got.examples.length - got.examples.filter(answering).length, self: 0, cross: 0, crossFrom: {}, tasks: [], available: { self: 0, cross: 0 }, selfShare: 0.3 });

  // An unreadable Beagle store and a manifest that cannot be written change nothing either.
  mkdirSync(join(paths().school, 'beagle'), { recursive: true });
  writeFileSync(join(paths().school, 'beagle', 'beagle.db'), 'not a database');
  rmSync(join(paths().school, 'lora', 'mix.json'), { force: true });
  mkdirSync(join(paths().school, 'lora', 'mix.json', 'in-the-way'), { recursive: true });
  const broken = await buildLoraData(NOW);
  assert.deepEqual({ train: answerSha(broken.path), valid: answerSha(broken.validPath) }, { train: GOLD.train, valid: GOLD.valid });
  assert.deepEqual(broken.examples, got.examples);
  rmSync(join(paths().school, 'lora', 'mix.json'), { recursive: true, force: true });
  rmSync(join(paths().school, 'beagle', 'beagle.db'), { force: true });

  // Passing runs that may never train change nothing: Claude's, a race task's, a sealed race's, a failed one.
  putArena('arena-p');
  putTask('arena-p:b1', 'arena-p', 'breeding');
  putTask('arena-p:r1', 'arena-p', 'race');
  putLora('lora-0000000a', 'a');
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'claude-genome', model: 'claude:sonnet' });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', model: 'claude:opus', generation: 1 });
  putRun({ arena: 'arena-p', task: 'arena-p:r1', genome: 'lora-0000000a' });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', voyageStatus: 'sealed', generation: -1 });
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a', score: 0.5 });
  const again = await buildLoraData(NOW);
  assert.equal(answerSha(again.path), GOLD.train);
  assert.equal(answerSha(again.validPath), GOLD.valid);
  assert.deepEqual(again.examples, got.examples);
  assert.equal(again.mix?.self, 0);
  assert.deepEqual({ claude: again.passesLeft?.['not-adapter'], raced: again.passesLeft?.['not-breeding'] }, { claude: 2, raced: 1 });

  // One pass that may train goes after the verified training lines; valid.jsonl is untouched.
  putRun({ arena: 'arena-p', task: 'arena-p:b1', genome: 'lora-0000000a' });
  const mixed = await buildLoraData(NOW);
  assert.equal(answerSha(mixed.validPath), GOLD.valid);
  assert.ok(readFileSync(mixed.path, 'utf8').startsWith(before), 'the verified lines are first and unchanged');
  assert.equal(readFileSync(mixed.path, 'utf8').split('\n').filter(Boolean).length, before.split('\n').filter(Boolean).length + 1);
  assert.deepEqual({ self: mixed.mix?.self, cross: mixed.mix?.cross, tasks: mixed.mix?.tasks }, { self: 1, cross: 0, tasks: ['arena-p:b1'] });
});

// ---------------------------------------------------------------- Dec 8: exploring examples

/** The repo two levels deep at `rev`, as an arena shows a task that names no file. */
function layoutAtRev(rev: string): string {
  const r = spawnSync('git', ['-C', mirrorDir(FULL), 'ls-tree', '-r', '-z', '--name-only', rev], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  return layoutOf(r.stdout.split('\0').filter(Boolean));
}

test('Dec 8: a whole source example is also an exploring example, its prompt with the repo layout at the parent and its learned turn the read_file call of its first file', async () => {
  const w = world();
  const got = await buildLoraData(NOW);
  const mine = got.examples.filter((e) => e.sha === w.util);
  assert.deepEqual(mine.map((e) => e.kind), ['explore', 'source', 'tests'], 'the exploring example comes just before the source example it is drawn from');
  const [ex, src] = mine;
  const layout = layoutAtRev(`${w.util}^`);
  assert.match(layout, /^src\/$/m);
  assert.match(layout, /^README\.md$/m);
  const user = src.messages[1].content;
  const tests = user.slice(user.indexOf('The tests it added or changed:\n') + 'The tests it added or changed:\n'.length, user.lastIndexOf(`\n\n${TRAIN_ASK}`));
  const prompt = editPrompt({ system: editSystem(FULL), repo: FULL, request: 'Make b answer two\n\nThe callers want two.', tests, layout, race: true, reads: [] });
  assert.deepEqual(ex.messages.slice(0, -1), prompt, 'the prompt is the shared builder, with the layout and no file shown');
  assert.ok(prompt[1].content.includes(`${layoutNote(layout)}\n\n${TRAIN_ASK}`), "the layout is told in the arena's own words, just before the ask");
  assert.equal(ex.messages.length, 3);
  // its learned turn is the exact bytes of the source example's first call, as a race feeds a model's call back
  assert.deepEqual(ex.messages[2], src.messages[2]);
  assert.equal(ex.messages[2].content, '{"action":"read_file","args":{"file":"src/util.ts"}}');
  assert.equal(ex.ref, src.ref);
  assert.equal(ex.part, undefined);
  assert.ok(ex.tokens === estimateTokens(ex.messages) && ex.tokens <= LORA.maxSeq);
  assert.ok(!user.includes(layoutNote(layout)), 'the source example itself is as it was: no layout');
  assert.deepEqual(got.kinds, { source: 14, tests: 1, explore: 14, lesson: 0 });
});

test('Dec 8: no exploring example for a part, a change that only creates files or a sealed change; a fork copy drops its exploring example too', async () => {
  const A = med('a');
  const B = med('b');
  const C = med('c');
  let three = '';
  let adds = '';
  const w = world((work) => {
    adds = commit(work, 69, { 'src/ma.ts': A, 'src/mb.ts': B, 'src/mc.ts': C }, 'Add the medium files');
    three = commit(work, 68, { 'src/ma.ts': A.replace('a005', 'a005x'), 'src/mb.ts': B.replace('b006', 'b006x'), 'src/mc.ts': C.replace('c007', 'c007x') }, 'Rename one constant in each');
  });
  sealTask('arena-x:3', w.sealedCommit, { ref: `commit:${w.sealedCommit}`, sha: w.sealedCommit, commits: [w.sealedCommit] }, 'race');
  const fork = { ...getRepo(FULL)!, fullName: 'acme/gadgets', slot: 1 };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(fork.fullName, JSON.stringify(fork));
  gitAt(tempDir, ago(0), 'clone', '-q', '--bare', join(tempDir, 'github', 'acme__widgets.git'), mirrorDir(fork.fullName));
  const got = await buildLoraData(NOW);
  const explore = got.examples.filter((e) => e.kind === 'explore');
  assert.ok(explore.length > 0);
  assert.ok(!explore.some((e) => e.sha === three || e.sha === adds || e.sha === w.sealedCommit));
  explore.forEach((e) => {
    const next = got.examples[got.examples.indexOf(e) + 1];
    assert.deepEqual([next.kind, next.repo, next.ref], ['source', e.repo, e.ref], 'each stands just before its own source example');
  });
  assert.equal(new Set(explore.map((e) => e.sha)).size, explore.length, "one per change: the other copy's is dropped with its source example");
  assert.equal(got.duplicates, got.examples.filter((e) => e.kind !== 'explore').length, 'a copy dropped counts once, by its answer');
  for (const e of explore) {
    const file = (JSON.parse(e.messages.at(-1)!.content) as { args: { file: string } }).args.file;
    const r = spawnSync('git', ['-C', mirrorDir(FULL), 'cat-file', '-e', `${e.sha}^:${file}`]);
    assert.equal(r.status, 0, `${file} is there before ${e.ref}`);
  }
});

test("Dec 8: the held-out answers are the same as without exploring examples, each exploring example in its source example's file; the mix counts them apart from verified changes", async () => {
  const w = world();
  const got = await buildLoraData(NOW);
  const train = readJsonl(got.path);
  const valid = readJsonl(got.validPath);
  const isExplore = (m: { messages: Array<{ content: string }> }) => !m.messages.at(-1)!.content.startsWith('{"action":"answer"');
  assert.equal(valid.filter((m) => !isExplore(m)).length, 2, 'one in ten answers, rounded');
  assert.deepEqual(valid, got.examples.filter((e) => e.sha === w.small[8] || e.sha === w.small[9]).map((e) => ({ messages: e.messages })), 'with the exploring examples of those two');
  assert.equal(valid.length, 4);
  assert.equal(train.length + valid.length, got.examples.length);
  assert.equal(got.mix?.verified, 15);
  assert.equal(got.mix?.explore, 14);
  const lines = [...readFileSync(got.path, 'utf8').split('\n'), ...readFileSync(got.validPath, 'utf8').split('\n')].filter(Boolean);
  const m = mixOfLines(lines, readManifest(join(paths().school, 'lora', 'mix.json')));
  assert.equal(m.verified, 15, 'the trainer counts verified changes without them');
  assert.equal(m.explore, 14);
  assert.equal(lines.filter(isExploreLine).length, 14);
});

test("Dec 8: the schema Beagle asks of a race's every turn is raceTurnSchema, and the mlx provider's words for it are askForSchema", async () => {
  const b = await loadBeagle();
  try {
    const arena = toBeagleArena({ id: 'arena-q', repo: FULL, kind: 'planted' });
    const tools = arena.tools.map((t) => t.name);
    const asked: string[] = [];
    let n = 0;
    b.models.setDriver(async (_p, _name, _turns, o) => {
      asked.push(JSON.stringify(o.schema));
      n++;
      return { text: n === 1 ? '{"action":"read_file","args":{"file":"src/a.ts"}}' : '{"action":"answer","answer":{"edits":[]}}', usd: 0, ms: 1 };
    });
    await b.runner.run(raceGenome('lora-0000000q', 'mlx:lora-0000000q', tools), { id: 'arena-q:1', input: { kind: 'planted', repo: FULL, failing: [] } }, arena);
    assert.equal(n, 2);
    assert.deepEqual(asked, [JSON.stringify(raceTurnSchema(tools)), JSON.stringify(raceTurnSchema(tools))], 'the same schema at every turn, key for key');
  } finally {
    closeBeagle();
    delete process.env.BEAGLE_HOME;
  }
  assert.equal(askForSchema('Turn.', { a: 1 }), 'Turn.\n\nAnswer only with a JSON object matching this JSON schema: {"a":1}');
});

test("Dec 8: the turn before every race-shaped example's learned turn asks for the race's schema, as the mlx provider asks in a race; a test example and the turns before it do not", async () => {
  const w = world();
  const got = await buildLoraData(NOW);
  const ask = (text: string) => askForSchema(text, raceTurnSchema(ARENA_TOOLS));
  const suffix = ask('');
  const [explore, src, tests] = got.examples.filter((e) => e.sha === w.util);
  for (const e of [explore, src]) {
    const users = e.messages.filter((m) => m.role === 'user');
    assert.ok(users.at(-1)!.content.endsWith(suffix), `${e.kind}: its last user turn asks for the schema`);
    assert.ok(users.slice(0, -1).every((m) => !m.content.includes(suffix.trim())), `${e.kind}: no earlier turn does`);
    assert.equal(e.messages.at(-2)!.role, 'user');
  }
  assert.equal(src.messages.at(-2)!.content, ask(src.messages.at(-2)!.content.slice(0, -suffix.length)));
  assert.ok(!tests.messages.some((m) => m.content.includes(suffix.trim())), "a test example is a graduate's market job, where nothing asks for the schema");
  for (const e of got.examples.filter((x) => x.kind !== 'tests')) assert.ok(e.messages.at(-2)!.content.endsWith(suffix));
  assert.ok(got.examples.every((e) => e.tokens === estimateTokens(e.messages) && e.tokens <= LORA.maxSeq));
});

/**
 * A planted arena of the world's repo built at its head, with lessons (Dec 10) kept in its lesson state as
 * plantLessons writes them. Each lesson is `{ key, file, line, output }`.
 */
function lessonArena(lessons: Array<{ key: string; file: string; line: number; output?: string }>, o: { id?: string; status?: string; sha?: string } = {}): string {
  const id = o.id ?? 'planted-acme-widgets-a1b2c3';
  const sha = o.sha ?? gitAt(mirrorDir(FULL), ago(0), 'rev-parse', 'refs/heads/main');
  const info = { id, repo: FULL, kind: 'planted', sha, tasks: { breeding: 0, race: 0, sealed: 0 }, candidates: 0, kept: 0, sealedUses: 0, sealedHash: null, builtAt: ago(2), status: o.status ?? 'ready', reason: null };
  openDb().prepare('INSERT OR REPLACE INTO arenas (id, repo, json) VALUES (?, ?, ?)').run(id, FULL, JSON.stringify(info));
  const dir = join(paths().school, 'arenas', id);
  mkdirSync(dir, { recursive: true });
  const candidates = lessons.map((l) => ({
    key: l.key,
    mutant: { file: l.file, line: l.line, original: '  return 1;', mutated: '  return 0;' },
    state: 'kept',
    failing: ['b is 2'],
    output: l.output ?? "not ok 1 - b is 2\n  ---\n  location: 'test/util.test.ts:1:1'\n  ...\n# fail 1",
    at: ago(1),
  }));
  writeFileSync(join(dir, 'lessons.json'), JSON.stringify({ arena: id, sha, candidates }));
  return id;
}

test("Dec 10: a lesson is asked exactly as a race asks a task that names no file, token for token, and learns the first read_file call on the bug's file", async () => {
  world();
  const id = lessonArena([{ key: 'l1', file: 'src/util.ts', line: 5 }]);
  const got = await buildLoraData(NOW);
  const lessons = got.examples.filter((e) => e.kind === 'lesson');
  assert.equal(lessons.length, 1);
  const lesson = lessons[0];
  assert.deepEqual(lesson.messages.at(-1), readCall({ file: 'src/util.ts' }), 'its learned turn is the read_file call a racer must make');
  assert.ok(lesson.messages[1].content.includes(layoutNote('')), 'it names no file and is shown the layout');

  // what the race sends: Beagle's runner on the same task, with the turn's last message asked for the schema as the mlx provider asks
  const input = lessonsOf(id)[0].input;
  const b = await loadBeagle();
  let sent: Array<{ role: string; content: string }> | null = null;
  try {
    const arena = toBeagleArena({ id, repo: FULL, kind: 'planted' });
    const tools = arena.tools.map((t) => t.name);
    b.models.setDriver(async (_p, _name, turns, o) => {
      if (!sent) sent = turns.map((t, i) => ({ role: t.role, content: i === turns.length - 1 && o.schema ? askForSchema(t.content, o.schema) : t.content }));
      return { text: '{"action":"answer","answer":{"edits":[]}}', usd: 0, ms: 1 };
    });
    await b.runner.run(raceGenome('lora-0000000q', 'mlx:lora-0000000q', tools), { id: `${id}:l1`, input }, arena);
  } finally {
    closeBeagle();
    delete process.env.BEAGLE_HOME;
  }
  assert.ok(sent, 'the race asked');
  assert.deepEqual(lesson.messages.slice(0, -1), sent, 'the prompt is the race\'s, byte for byte');
  assert.equal(lesson.tokens, estimateTokens(lesson.messages));
});

test('Dec 10: lessons are counted apart: never verified changes, never usable answers, never held for validation, and the mix names them', async () => {
  world();
  lessonArena([
    { key: 'l1', file: 'src/util.ts', line: 5 },
    { key: 'l2', file: 'src/p.ts', line: 1, output: 'not ok 1 - p is 1' },
  ]);
  const got = await buildLoraData(NOW);
  assert.equal(got.kinds.lesson, 2);
  assert.equal(got.mix?.lesson, 2);
  assert.equal(got.mix?.verified, 15, 'the verified changes are as before');
  assert.equal(got.mix?.explore, 14);
  const train = readFileSync(got.path, 'utf8').split('\n').filter(Boolean);
  const valid = readFileSync(got.validPath, 'utf8').split('\n').filter(Boolean);
  assert.equal(train.filter(isLessonLine).length, 2, 'both in train.jsonl');
  assert.equal(valid.filter(isLessonLine).length, 0, 'valid.jsonl stays the newest answers and their exploring examples');
  assert.equal(train.filter(isLessonLine).filter(isExploreLine).length, 0, 'a lesson is no exploring example: it stands alone');
  const m = mixOfLines([...train, ...valid], readManifest(join(paths().school, 'lora', 'mix.json')));
  assert.equal(m.lesson, 2);
  assert.equal(m.explore, 14);
  assert.equal(m.verified, 15);
  const usable = recordUsable(got, NOW);
  assert.equal(usable.usable, got.examples.length - 14 - 2, 'answers alone');
  assert.equal(usable.kinds?.lesson, 2);
});

test('Dec 10: a lesson whose words redact() would change, one over the length, or one of an arena not ready is left out; the same lesson twice trains once', async () => {
  world();
  const token = `ghp_${'aB3'.repeat(12)}`;
  lessonArena([
    { key: 'l1', file: 'src/util.ts', line: 5 },
    { key: 'l2', file: 'src/util.ts', line: 5 },
    { key: 'l3', file: 'src/p.ts', line: 1, output: `not ok 1 - leaked ${token}` },
    { key: 'l4', file: 'src/q.ts', line: 1, output: 'x '.repeat(LORA.maxSeq * 3) },
  ]);
  lessonArena([{ key: 'l5', file: 'src/s.ts', line: 1 }], { id: 'planted-acme-widgets-zzzzzz', status: 'failed' });
  const got = await buildLoraData(NOW);
  const lessons = got.examples.filter((e) => e.kind === 'lesson');
  assert.equal(lessons.length, 1, 'l1 alone: l2 is the same example, l3 holds a token, l4 is too long, l5 is of a failed arena');
  assert.ok(lessons[0].messages.every((m) => redact(m.content) === m.content));
});

test('Dec 10: a lesson whose repository layout cannot be read is left out: never trained without the layout a race shows', async () => {
  world();
  // a commit the mirror does not hold: git cannot list it, so there is no layout
  lessonArena([{ key: 'l1', file: 'src/util.ts', line: 5 }], { sha: 'f'.repeat(40) });
  assert.equal(lessonsOf().length, 1);
  const got = await buildLoraData(NOW);
  assert.equal(got.examples.filter((e) => e.kind === 'lesson').length, 0);
  assert.equal(lessonPrompt('planted-acme-widgets-a1b2c3', lessonsOf()[0].input), null);
});

test('Dec 10: a lesson line is known by its opening and by the ask it ends with; one that opens the same but asks nothing of a race is no lesson', () => {
  const line = (user: string) => JSON.stringify({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: user }, { role: 'assistant', content: '{"action":"read_file","args":{"file":"src/a.ts"}}' }] });
  const ask = askForSchema('The test suite of acme/widgets has started to fail.\n\nMake the change to the source.', raceTurnSchema(ARENA_TOOLS));
  assert.equal(isLessonLine(line(ask)), true);
  assert.equal(isExploreLine(line(ask)), false);
  assert.equal(isLessonLine(line('The test suite of acme/widgets has started to fail.\n\nMake the change to the source.')), true, 'without the schema line too');
  assert.equal(isLessonLine(line('The test suite of acme/widgets, and nothing asked')), false);
  assert.equal(isExploreLine(line('The test suite of acme/widgets, and nothing asked')), true);
});
