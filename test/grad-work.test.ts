/**
 * A graduate's market work (Dec 2, the engine plan's step 2): the work mode
 * that matches its training. The graduates' server is the fake of
 * mlx-fixtures.ts (no Python, no mlx_lm, no model); the repo's test command
 * is a small node script in the run's clone. Temp home only.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { answerEdits, marketPrompt, TESTS_ASK, TESTS_DESCRIBE } from '../engine/market/grad-work.js';
import { isGraduateWorker, mlxProvider } from '../engine/market/mlx.js';
import type { RunLogLine, WorkInput } from '../engine/market/provider.js';
import { applyEdits, applyScopedEdits, ARENA_DESCRIBE, newJournal, rollbackEdits, scopeRefusal } from '../engine/school/arenas.js';
import { editPrompt, editSystem, TRAIN_ASK } from '../engine/school/lora.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { Agent, Job, ModelRef, Repo, RunProgress } from '../shared/types.js';
import { checks, FULL, setUp, tearDown } from './guild-fixtures.js';
import { completion, GRAD_1, installMlx, LORA_1, uninstallMlx, type Mlx } from './mlx-fixtures.js';

let m: Mlx;

const SRC = 'export function a() {\n  return 1;\n}\n';
const TEST = "import { a } from '../src/a.js';\nconst want = 'bad';\n";
/** The repo's test command: TAP output, failing unless test/a.test.js says good. */
const CHECK = "import { readFileSync } from 'node:fs';\nconst t = readFileSync('test/a.test.js', 'utf8');\nif (t.includes('good')) { console.log('ok 1 - a works'); process.exit(0); }\nconsole.log('not ok 1 - a works');\nconsole.error('expected good in test/a.test.js');\nprocess.exit(1);\n";

function repo(test: string | null): void {
  const r: Repo = {
    fullName: FULL, private: false, defaultBranch: 'main', language: 'TypeScript', description: null, connected: true, pushMode: false, root: 'gothic', slot: 0, status: 'ready', error: null,
    connectedAt: '2026-01-01T00:00:00.000Z', analyzedAt: '2026-01-01T00:00:00.000Z', ...repoMarketDefaults(), market: true, joinedAt: '2026-01-01T00:00:00.000Z', checks: checks({ test }),
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(r.fullName, JSON.stringify(r));
}

function job(runId: string): Job {
  return {
    id: 'job-1', repo: FULL, source: 'issue', issue: 7, url: null, title: 'Test a()', body: 'Cover src/a.js with a test in test/a.test.js.', scope: ['test/**'], acceptance: ['test/a.test.js checks a()'], tier: 'low', value: 30,
    status: 'running', attempts: 0, postedAt: '2026-11-01T00:00:00.000Z', bidsCloseAt: null, awardedBid: null, runId, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null,
  } as unknown as Job;
}

function agent(model: ModelRef, origin: 'school' | 'roster' | 'seeded'): Agent {
  return { id: 'grad-1', firmId: 'firm-1', name: 'Ada Quarry', model, instructions: 'Keep changes small.', maxTurns: 25, lineage: { origin, parents: [], generation: 1, at: '2026-11-12T03:00:00.000Z' } } as unknown as Agent;
}

/** A run root as runs.ts lays it out, its clone holding the source, a test and the check script. */
function run(runId: string): string {
  const runRoot = join(paths().runs, runId);
  for (const d of ['repo/.git', 'repo/src', 'repo/test', 'tmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  const dir = join(runRoot, 'repo');
  writeFileSync(join(dir, 'src', 'a.js'), SRC);
  writeFileSync(join(dir, 'test', 'a.test.js'), TEST);
  writeFileSync(join(dir, 'check.mjs'), CHECK);
  return dir;
}

function input(runId: string, a: Agent, logs: RunLogLine[] = []): WorkInput {
  return {
    job: job(runId), agent: a, persona: 'Ada is careful.', runId, dir: join(paths().runs, runId, 'repo'), branch: 'palimpsest/job-1', plan: null, examples: [],
    log: (l) => logs.push(l), onProgress: (_p: Partial<RunProgress>) => {}, signal: new AbortController().signal,
    caps: { maxTurns: 25, maxMinutes: 10, maxCredits: 1000 },
  };
}

const answer = (edits: Array<{ file: string; find: string; replace: string }>) => completion({ content: JSON.stringify({ action: 'answer', answer: { edits } }) });
type Msg = { role: string; content: string };

beforeEach(async () => {
  setUp('grad-work');
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  m = await installMlx();
});

afterEach(async () => {
  await uninstallMlx();
  await tearDown();
});

// ---------------------------------------------------------------- who works this way

test('only a school agent on an mlx:grad- model works in the edit mode', () => {
  assert.equal(isGraduateWorker(agent(GRAD_1, 'school')), true);
  assert.equal(isGraduateWorker(agent(GRAD_1, 'roster')), false, 'a graduate model alone is not enough');
  assert.equal(isGraduateWorker(agent(`mlx:${LORA_1}` as ModelRef, 'school')), false, 'a LoRA named directly keeps the tool loop');
  assert.equal(isGraduateWorker(agent('mlx:base' as ModelRef, 'school')), false);
  assert.equal(isGraduateWorker(agent('ollama:qwen2.5-coder:7b' as ModelRef, 'school')), false);
  assert.equal(isGraduateWorker({ model: GRAD_1 } as unknown as Agent), false, 'an agent with no lineage is not a graduate');
});

test('a non-graduate on an mlx model keeps the tool loop', async () => {
  repo('node check.mjs');
  run('run-roster');
  m.replies = [{ json: completion({ tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'finish', arguments: '{"summary":"Nothing to do."}' } }] }, 'tool_calls') }];
  const r = await mlxProvider().work(input('run-roster', agent(GRAD_1, 'roster')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.equal(r.summary, 'Nothing to do.');
  assert.ok(Array.isArray(m.bodies[0].tools), 'the tool loop offers its tools');
  assert.equal((m.bodies[0].messages as Msg[])[0].content, 'Ada is careful.\n\nKeep changes small.', "the tool loop's persona prompt");
});

// ---------------------------------------------------------------- the prompt

test("a source-fix job is asked with lora's training prompt word for word, the job as the request and its scope", () => {
  const reads = [{ file: 'src/a.js', text: SRC }];
  const fix = { ...job('r'), title: 'Make a() return 2', body: 'a() should return 2.', acceptance: ['a() is 2'], scope: ['src/a.js'] };
  const got = marketPrompt(fix, reads);
  // a source fix asks for the race's schema on its last turn, as its training examples do (Dec 8)
  const plain = editPrompt({ system: editSystem(FULL), repo: FULL, request: 'x', reads, race: true });
  assert.match(got.at(-1)!.content, /\n\nAnswer only with a JSON object matching this JSON schema: \{"type":"object","required":\["action"\]/);
  assert.equal(got[0].content, plain[0].content, 'the same system turn as a training example');
  assert.equal(got[0].content, editSystem(FULL));
  assert.match(got[0].content, /You may not change the tests\./);
  assert.deepEqual(got.slice(2), plain.slice(2), 'the files shown as the training shows them: read_file turns');
  assert.deepEqual(JSON.parse(got[2].content), { action: 'read_file', args: { file: 'src/a.js' } });
  const user = got[1].content;
  assert.ok(user.startsWith(`A change to ${FULL} was asked for:\nMake a() return 2\n\na() should return 2.\n\nAcceptance:\n- a() is 2`), user);
  assert.match(user, /The scope \(the only paths you may change; new files may be made inside it\):\n- src\/a\.js/);
  assert.ok(user.endsWith(`\n\n${TRAIN_ASK}`), 'the training ask');
  assert.equal(got.length, 4, 'the prompt ends before the answer');
});

test('a test-only job is asked with the add-or-extend-tests variant, all else identical', () => {
  const reads = [{ file: 'src/a.js', text: SRC }];
  const got = marketPrompt(job('r'), reads);
  const train = editSystem(FULL);
  assert.notEqual(got[0].content, train);
  assert.ok(got[0].content.includes(TESTS_DESCRIBE));
  assert.doesNotMatch(got[0].content, /You may not change the tests/);
  assert.match(TESTS_DESCRIBE, /add or extend tests/i);
  assert.equal(got[0].content.replace(TESTS_DESCRIBE, ARENA_DESCRIBE), train, 'only the task paragraph differs from the training system turn');
  const user = got[1].content;
  assert.ok(user.startsWith(`A change to ${FULL} was asked for:\nTest a()\n\nCover src/a.js with a test in test/a.test.js.\n\nAcceptance:\n- test/a.test.js checks a()`), user);
  assert.match(user, /- test\/\*\*/);
  assert.ok(user.endsWith(`\n\n${TESTS_ASK}`));
  assert.deepEqual(got.slice(2), editPrompt({ system: train, repo: FULL, request: 'x', reads }).slice(2));
});

test('an answer is read from the JSON edit form, and a tool call or prose is not an answer', () => {
  assert.deepEqual(answerEdits('{"action":"answer","answer":{"edits":[{"file":"a","find":"","replace":"x"}]}}'), { edits: [{ file: 'a', find: '', replace: 'x' }] });
  assert.deepEqual(answerEdits('Here:\n```json\n{"edits":[]}\n```'), { edits: [] });
  assert.ok('error' in answerEdits('{"action":"read_file","args":{"file":"a"}}'));
  assert.ok('error' in answerEdits('I fixed it.'));
  assert.ok('error' in answerEdits('{"action":"answer","answer":{}}'));
});

// ---------------------------------------------------------------- the applier

test('market edits apply inside the scope, test files included, and are refused outside it', () => {
  const dir = run('run-apply');
  const scope = ['test/**'];
  const j = newJournal();
  // A test file inside the scope: refused by the arena, allowed in market mode.
  const edit = [{ file: 'test/a.test.js', find: "'bad'", replace: "'good'" }];
  assert.match(applyEdits(dir, edit, 'node check.mjs') ?? '', /tests may not be changed/);
  assert.equal(applyScopedEdits(dir, edit, scope, j), null);
  assert.match(readFileSync(join(dir, 'test', 'a.test.js'), 'utf8'), /'good'/);
  // A new test file inside the scope, in a new folder.
  assert.equal(applyScopedEdits(dir, [{ file: 'test/unit/b.test.js', find: '', replace: 'ok\n' }], scope, j), null);
  assert.equal(readFileSync(join(dir, 'test', 'unit', 'b.test.js'), 'utf8'), 'ok\n');

  // Outside the scope, climbing out, hidden, denied, a runner's shadow, through a link.
  assert.match(applyScopedEdits(dir, [{ file: 'src/a.js', find: 'return 1', replace: 'return 2' }], scope, newJournal()) ?? '', /outside the job's scope/);
  assert.match(applyScopedEdits(dir, [{ file: '../outside.test.js', find: '', replace: 'x' }], scope, newJournal()) ?? '', /not a file of the repository/);
  assert.match(applyScopedEdits(dir, [{ file: 'test/.hidden/x.test.js', find: '', replace: 'x' }], scope, newJournal()) ?? '', /hidden/);
  assert.match(scopeRefusal('.github/workflows/ci.yml', ['**']) ?? '', /hidden/);
  assert.match(scopeRefusal('test/id_rsa', ['test/**']) ?? '', /never in scope/);
  assert.match(scopeRefusal('test/a.test.js', []) ?? '', /outside the job's scope/, 'an empty scope allows nothing');
  assert.match(applyScopedEdits(dir, [{ file: 'test/conftest.py', find: '', replace: 'x' }], scope, newJournal()) ?? '', /shadow a runner/);
  symlinkSync(join(dir, 'src'), join(dir, 'test', 'linked'));
  assert.match(applyScopedEdits(dir, [{ file: 'test/linked/a.js', find: 'return 1', replace: 'return 2' }], scope, newJournal()) ?? '', /link/);
  assert.match(applyScopedEdits(dir, [{ file: 'test/linked/n.test.js', find: '', replace: 'x' }], scope, newJournal()) ?? '', /link/);
  assert.equal(readFileSync(join(dir, 'src', 'a.js'), 'utf8'), SRC, 'nothing outside the scope changed');
  assert.equal(existsSync(join(dir, 'src', 'n.test.js')), false);

  // The journal undoes what was applied.
  rollbackEdits(dir, j);
  assert.equal(readFileSync(join(dir, 'test', 'a.test.js'), 'utf8'), TEST);
  assert.equal(existsSync(join(dir, 'test', 'unit')), false, 'a folder it made is removed');
});

// ---------------------------------------------------------------- the work

test('a graduate answers once in the trained form, the tests run, and its second answer gets the failure', async () => {
  repo('node check.mjs');
  const dir = run('run-grad');
  m.replies = [
    { json: answer([{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'worse';" }]) },
    { json: answer([{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'good';" }]) },
  ];
  const logs: RunLogLine[] = [];
  const r = await mlxProvider().work(input('run-grad', agent(GRAD_1, 'school'), logs));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.match(r.summary, /answer 2 of 2/);
  assert.ok(r.usage.seconds > 0 && r.usage.credits > 0, 'the seconds are charged as local credits');
  assert.equal(m.bodies.length, 2, 'at most two answers');
  assert.equal('tools' in m.bodies[0], false, 'no tools are offered: the answer is the edits');

  // The first ask is the training prompt: the files the job names and its scope's files, shown as read_file turns.
  const first = m.bodies[0].messages as Msg[];
  assert.deepEqual(first, marketPrompt(job('run-grad'), [{ file: 'src/a.js', text: SRC }, { file: 'test/a.test.js', text: TEST }]));

  // The second ask carries the first answer and the failure, as the arena's run_tests result.
  const second = m.bodies[1].messages as Msg[];
  assert.deepEqual(second.slice(0, first.length), first);
  assert.equal(second[first.length].role, 'assistant');
  assert.match(second[first.length].content, /worse/);
  const fed = second[first.length + 1];
  assert.equal(fed.role, 'user');
  assert.match(fed.content, /^Result of run_tests: /);
  assert.match(fed.content, /not ok 1 - a works/);
  assert.match(fed.content, /expected good in test\/a\.test\.js/);
  assert.match(fed.content, /"failing":\["a works"\]/);
  assert.ok(!fed.content.includes(paths().runs), 'no path of this Mac is fed back');

  // The second answer replaced the first, on the code as it was.
  assert.equal(readFileSync(join(dir, 'test', 'a.test.js'), 'utf8'), TEST.replace("'bad'", "'good'"));
  assert.equal(readFileSync(join(dir, 'src', 'a.js'), 'utf8'), SRC);
});

test('a suite whose failure comes after 64 KB of passing tests is still read whole: the failing test is named and shown', async () => {
  repo('node check.mjs');
  const dir = run('run-long');
  // 3000 passing TAP tests (~140 KB) before the one that fails, as his palimpsest suite writes ~460 KB
  writeFileSync(
    join(dir, 'check.mjs'),
    "import { readFileSync } from 'node:fs';\nconst t = readFileSync('test/a.test.js', 'utf8');\nfor (let i = 1; i <= 3000; i++) console.log(`ok ${i} - passing test number ${i} with a long enough name`);\nif (t.includes('good')) { console.log('ok 3001 - a works'); } else {\nconsole.log('not ok 3001 - a works');\nconsole.log('  ---');\nconsole.log(\"  error: 'expected good in test/a.test.js'\");\nconsole.log('  ...');\n// exitCode, not exit(): exit() can cut a piped stdout short before its 140 KB is written (flaky, Dec 5)\nprocess.exitCode = 1; }\n",
  );
  m.replies = [
    { json: answer([{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'worse';" }]) },
    { json: answer([{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'good';" }]) },
  ];
  const r = await mlxProvider().work(input('run-long', agent(GRAD_1, 'school')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  const second = m.bodies[1].messages as Msg[];
  const fed = second.at(-1)!;
  assert.match(fed.content, /"failing":\["a works"\]/, 'the failing test past the 64 KB mark is named');
  assert.match(fed.content, /not ok 3001 - a works/, 'the shown output is the failure, not the passing head');
  assert.match(fed.content, /expected good in test\/a\.test\.js/);
  assert.ok(fed.content.length < 9_000, 'the model is shown no more than the feedback cap');
});

test('a first answer that passes the tests is the only call', async () => {
  repo('node check.mjs');
  const dir = run('run-pass');
  m.replies = [{ json: answer([{ file: 'test/a.test.js', find: "'bad'", replace: "'good'" }]) }];
  const r = await mlxProvider().work(input('run-pass', agent(GRAD_1, 'school')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.match(r.summary, /passed/);
  assert.equal(m.bodies.length, 1);
  assert.match(readFileSync(join(dir, 'test', 'a.test.js'), 'utf8'), /'good'/);
});

test('an answer outside the scope is refused whole and told why once; a second answer outside it leaves nothing', async () => {
  repo('node check.mjs');
  const dir = run('run-out');
  m.replies = [
    { json: answer([{ file: 'test/a.test.js', find: "'bad'", replace: "'good'" }, { file: 'src/a.js', find: 'return 1', replace: 'return 2' }]) },
    { json: answer([{ file: 'src/a.js', find: 'return 1', replace: 'return 3' }]) },
  ];
  const r = await mlxProvider().work(input('run-out', agent(GRAD_1, 'school')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.match(r.summary, /No answer could be applied: src\/a\.js is outside the job's scope/);
  const fed = (m.bodies[1].messages as Msg[]).at(-1)!;
  assert.match(fed.content, /could not be applied, and none of them was kept: src\/a\.js is outside the job's scope/);
  assert.equal(readFileSync(join(dir, 'test', 'a.test.js'), 'utf8'), TEST, 'the edit inside the scope of a refused answer is undone too');
  assert.equal(readFileSync(join(dir, 'src', 'a.js'), 'utf8'), SRC);
});

test('a second answer that cannot be applied leaves the first in place', async () => {
  repo('node check.mjs');
  const dir = run('run-keep');
  m.replies = [
    { json: answer([{ file: 'test/b.test.js', find: '', replace: "const want = 'worse';\n" }]) },
    { json: answer([{ file: 'src/a.js', find: 'return 1', replace: 'return 2' }]) },
  ];
  const r = await mlxProvider().work(input('run-keep', agent(GRAD_1, 'school')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.match(r.summary, /answer 1 of 2/);
  assert.equal(readFileSync(join(dir, 'test', 'b.test.js'), 'utf8'), "const want = 'worse';\n");
  assert.equal(readFileSync(join(dir, 'src', 'a.js'), 'utf8'), SRC);
});

test('a repo with no test command gets one answer; a turn cap of one gets one answer', async () => {
  repo(null);
  run('run-notest');
  m.replies = [{ json: answer([{ file: 'test/a.test.js', find: "'bad'", replace: "'worse'" }]) }];
  const r = await mlxProvider().work(input('run-notest', agent(GRAD_1, 'school')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.equal(m.bodies.length, 1);

  repo('node check.mjs');
  run('run-one');
  m.bodies.length = 0;
  m.replies = [{ json: answer([{ file: 'test/a.test.js', find: "'bad'", replace: "'worse'" }]) }];
  const i = input('run-one', agent(GRAD_1, 'school'));
  const r2 = await mlxProvider().work({ ...i, caps: { ...i.caps, maxTurns: 1 } });
  assert.equal(r2.ended, 'finished', r2.reason ?? '');
  assert.equal(m.bodies.length, 1, 'the tests are left to the inspection');
});

test('the credit cap holds for a graduate', async () => {
  repo('node check.mjs');
  run('run-cap');
  m.replies = [{ json: answer([{ file: 'test/a.test.js', find: "'bad'", replace: "'worse'" }]), delayMs: 30_000 }];
  const i = input('run-cap', agent(GRAD_1, 'school'));
  const r = await mlxProvider().work({ ...i, caps: { ...i.caps, maxCredits: 1e-9 } });
  assert.equal(r.ended, 'capped');
  assert.match(r.reason ?? '', /credit cap/);
  assert.equal(readFileSync(join(paths().runs, 'run-cap', 'repo', 'test', 'a.test.js'), 'utf8'), TEST);
});

test('Stage 6: the turns up to the kept answer are kept whole, the answer as the arena JSON; a run with no answer kept leaves none', async () => {
  repo('node check.mjs');
  run('run-kept');
  m.replies = [
    { json: answer([{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'worse';" }]) },
    { json: answer([{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'good';" }]) },
  ];
  const r = await mlxProvider().work(input('run-kept', agent(GRAD_1, 'school')));
  assert.equal(r.ended, 'finished', r.reason ?? '');
  const file = join(paths().school, 'lora', 'passes', 'run-kept.json');
  const t = JSON.parse(readFileSync(file, 'utf8')) as { runId: string; model: string; messages: Msg[] };
  assert.equal(t.runId, 'run-kept');
  assert.equal(t.model, GRAD_1);
  const second = m.bodies[1].messages as Msg[];
  assert.deepEqual(t.messages.slice(0, second.length), second, 'the turns as they ran: the prompt, the first answer and the failure');
  assert.deepEqual(t.messages.at(-1), { role: 'assistant', content: JSON.stringify({ action: 'answer', answer: { edits: [{ file: 'test/a.test.js', find: "const want = 'bad';", replace: "const want = 'good';" }] } }) });

  run('run-none');
  m.replies = [{ json: answer([{ file: 'src/a.js', find: 'return 1', replace: 'return 2' }]) }, { json: answer([{ file: 'src/a.js', find: 'return 1', replace: 'return 3' }]) }];
  await mlxProvider().work(input('run-none', agent(GRAD_1, 'school')));
  assert.equal(existsSync(join(paths().school, 'lora', 'passes', 'run-none.json')), false);
});
