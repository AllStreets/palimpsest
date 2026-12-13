/**
 * The mlx backend (Phase 4 Task 26, ruling 26): the school's graduates served
 * by `mlx_lm.server` over the downloaded base, fenced in the trainer profile
 * on one loopback port. Every server child is a fake (mlx-fixtures.ts) and
 * the server is a fake HTTP server on port 0 (test safety rule 11: no
 * Python, no mlx_lm); nothing here reaches the network. Temp home only.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { beginHeavy, ensureServer, gbOf, GraduatesDown, heavyRunning, MLX_GB, MLX_IDLE_MS, MLX_PROMPT_CACHE_GB, MLX_SERVE_MARGIN_GB, mlxProvider, NoRoom, reapStrayServer, roomFor, SchoolOff, servedBaseOf, serverPidFile, serverState, setServeMemory, STRAY_KILL_GRACE_MS } from '../engine/market/mlx.js';
import type { RunLogLine, WorkInput } from '../engine/market/provider.js';
import { providerFor } from '../engine/market/providers.js';
import { loraBaseDir } from '../engine/school/lora.js';
import { TRAINER_DIR } from '../engine/school/trainer-env.js';
import { schoolOff, startSchool } from '../engine/school/tick.js';
import { setGate, startTrain } from '../engine/school/trainer.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { baseSpec } from '../shared/bases.js';
import { localCredits } from '../shared/credits.js';
import { poolOfModel } from '../shared/market-rules.js';
import type { Agent, GateState, Job, ModelRef, RunProgress } from '../shared/types.js';
import { setUp, tearDown } from './guild-fixtures.js';
import { adapterDir, completion, fakeTrainer, GRAD_1, GRAD_2, graduate, installMlx, KEYS, lora, LORA_1, LORA_2, safetensors, SERVER_PID, uninstallMlx, until, type Mlx } from './mlx-fixtures.js';

let m: Mlx;
let spawned: Mlx['spawned'];
let bodies: Mlx['bodies'];
let timers: Mlx['timers'];
let port: number;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function complete(model: ModelRef, text = 'hello', signal = new AbortController().signal): ReturnType<ReturnType<typeof mlxProvider>['complete']> {
  return mlxProvider().complete({ model, system: 'You help.', turns: [{ role: 'user', content: text }], schema: null, signal, maxMs: 60_000, runId: null });
}

beforeEach(async () => {
  setUp('mlx-provider');
  // a graduate is served only while the school is on
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  m = await installMlx();
  ({ spawned, bodies, timers, port } = m);
});

afterEach(async () => {
  setGate(null);
  await uninstallMlx();
  await tearDown();
});

// ---------------------------------------------------------------- fix round 1

function okGate(kind: 'light' | 'heavy'): GateState {
  return { kind, ok: true, reason: null, power: 'ac', powerMode: 0, idleMin: 60, inWindow: true, trainNowUntil: null, freeGB: 300, thermal: 'nominal' };
}

test('turning the school off stops the server, a call in flight ending with an error', async () => {
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  m.replies = [{ json: completion({ content: 'never' }), delayMs: 30_000 }];
  const call = complete(GRAD_1);
  await until(() => bodies.length === 1);
  schoolOff();
  await assert.rejects(call, /stopped|abort/i);
  assert.deepEqual(spawned[0].kills, ['SIGTERM']);
  assert.equal(serverState(), null);
});

test('with the school off no graduate is served, and a run cut off by the flip goes back to the board unspent', async () => {
  m.replies = [{ json: completion({ content: 'never' }), delayMs: 30_000 }];
  const run = mlxProvider().work(workInput('run-flip'));
  await until(() => bodies.length === 1);
  patchSettings({ school: { ...getSettings().school, enabled: false } });
  const r = await run;
  assert.equal(r.ended, 'crashed');
  assert.equal(r.spendsAttempt, false, 'the firm keeps its attempt');
  assert.equal(r.reason, 'the Institute is off');
  assert.equal(serverState(), null);

  // a hired graduate's next call never starts the server again
  await assert.rejects(ensureServer(GRAD_1), (err: Error) => err instanceof SchoolOff && err.message === 'the Institute is off');
  await assert.rejects(complete(GRAD_1), /the Institute is off/);
  const w = await mlxProvider().work(workInput('run-off'));
  assert.equal(w.ended, 'crashed');
  assert.equal(w.spendsAttempt, false);
  assert.equal(w.reason, 'the Institute is off');
  assert.equal(spawned.length, 1, 'no server started after the flip');
});

function workInput(runId: string): WorkInput {
  const runRoot = join(paths().runs, runId);
  const dir = join(runRoot, 'repo');
  for (const d of ['repo/.git', 'repo/src', 'tmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  const job = { id: 'job-1', repo: 'acme/widgets', source: 'issue', issue: 7, url: null, title: 'Add a changelog', body: 'Please add docs/CHANGELOG.md.', scope: ['docs/**'], acceptance: ['docs/CHANGELOG.md exists'], tier: 'normal', value: 60, status: 'running', attempts: 0, postedAt: '2026-11-01T00:00:00.000Z', bidsCloseAt: null, awardedBid: null, runId, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null } as unknown as Job;
  const agent = { id: 'grad-1', firmId: 'firm-1', name: 'Ada Quarry', model: GRAD_1, instructions: 'Keep changes small.', maxTurns: 25 } as unknown as Agent;
  return {
    job, agent, persona: 'Ada is careful.', runId, dir, branch: 'palimpsest/job-1', plan: null, examples: [],
    log: () => {}, onProgress: (_p: Partial<RunProgress>) => {}, signal: new AbortController().signal,
    caps: { maxTurns: 25, maxMinutes: 10, maxCredits: 1000 },
  };
}

test('a tick that starts no train leaves a serving graduate alone', async () => {
  patchSettings({ school: { ...getSettings().school, enabled: true, baseModelReady: true } });
  await ensureServer(GRAD_1);
  const school = startSchool({
    intervalMs: 3_600_000,
    gate: async (kind) => okGate(kind as 'light'),
    labels: () => ({}) as never,
    ask: () => [],
    act: async () => 0,
    // nothing paused to resume, no voyage due, the LoRA refused: no train starts
    resume: async () => [],
    sail: async () => null,
    lora: async () => ({ status: 'refused' }),
  });
  try {
    const r = await school.tick(Date.now());
    assert.equal(r.reason, null);
  } finally {
    school.stop();
  }
  assert.deepEqual(spawned[0].kills, [], 'the server kept running');
  assert.equal(serverState()?.model, GRAD_1);
  assert.equal(heavyRunning(), null);
});

test('a heavy train waits for the calls in flight, stops the server and keeps it down while it runs', async () => {
  m.replies = [{ json: completion({ content: 'finished first' }), delayMs: 300 }, { json: completion({ content: 'after the train' }) }];
  const order: string[] = [];
  const call = complete(GRAD_1).then((r) => {
    order.push(`call ${r.text}`);
    return r;
  });
  await until(() => bodies.length === 1);
  const giveBack = await beginHeavy('a lora train');
  order.push('train');
  assert.equal((await call).text, 'finished first', 'the call in flight was not cut');
  assert.deepEqual(order, ['call finished first', 'train']);
  assert.deepEqual(spawned[0].kills, ['SIGTERM']);
  assert.equal(serverState(), null);

  // while it runs: refused in plain words, nothing started
  assert.equal(heavyRunning(), 'a lora train');
  await assert.rejects(ensureServer(GRAD_1), (err: Error) => err instanceof GraduatesDown && err.message === "The Institute's graduates are not served while a lora train runs");
  await assert.rejects(complete(GRAD_1), /not served while a lora train runs/);
  // a market run on a graduate: the model is unavailable, the job goes back to the board unspent
  const w = await mlxProvider().work(workInput('run-down'));
  assert.equal(w.ended, 'crashed');
  assert.equal(w.spendsAttempt, false);
  assert.match(w.reason ?? '', /not served while a lora train runs/);
  assert.equal(spawned.length, 1);

  giveBack();
  giveBack();
  assert.equal(heavyRunning(), null);
  assert.equal((await complete(GRAD_1)).text, 'after the train');
  assert.equal(spawned.length, 2);
});

test('a run whose next turn finds a train holding the machine goes back to the board unspent', async () => {
  m.replies = [{ json: completion({ tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/a.ts"}' } }] }, 'tool_calls'), delayMs: 300 }];
  const run = mlxProvider().work(workInput('run-between'));
  await until(() => bodies.length === 1);
  const giveBack = await beginHeavy('a voyage');
  try {
    const r = await run;
    assert.equal(r.ended, 'crashed');
    assert.equal(r.spendsAttempt, false);
    assert.equal(r.reason, "The Institute's graduates are not served while a voyage runs");
    assert.equal(bodies.length, 1, 'the first turn finished; the second never reached a server');
  } finally {
    giveBack();
  }
});

test('a heavy startTrain takes the machine only once its gate holds, and gives it back when the train ends', async () => {
  patchSettings({ school: { ...getSettings().school, enabled: true } });
  await ensureServer(GRAD_1);
  // a closed gate starts nothing: the server is left alone
  setGate(async (kind) => ({ ...okGate(kind as 'heavy'), ok: false, reason: 'on battery' }));
  const waiting = await startTrain({ kind: 'lora', gate: 'heavy', command: { cmd: 'sleep' }, gb: 4.3, onLine: () => {} });
  assert.equal(waiting.status, 'waiting');
  assert.deepEqual(spawned[0].kills, []);
  assert.equal(serverState()?.model, GRAD_1);

  // an open gate: the server stops before the trainer spawns, and stays down until it ends
  setGate(async (kind) => okGate(kind as 'heavy'));
  let serverAtSpawn: ReturnType<typeof serverState> | undefined;
  let downAtSpawn: string | null = null;
  const trainer = fakeTrainer(() => {
    serverAtSpawn = serverState();
    downAtSpawn = heavyRunning();
  });
  const train = startTrain({ kind: 'lora', gate: 'heavy', command: { cmd: 'sleep' }, gb: 4.3, onLine: () => {} });
  await until(() => trainer.started);
  assert.equal(serverAtSpawn, null);
  assert.equal(downAtSpawn, 'a lora train');
  assert.deepEqual(spawned[0].kills, ['SIGTERM']);
  await assert.rejects(ensureServer(GRAD_1), GraduatesDown);
  trainer.end();
  assert.equal((await train).status, 'done');
  assert.equal(heavyRunning(), null);

  // a light train (the nets) never touches the server
  await ensureServer(GRAD_1);
  const light = fakeTrainer(() => {});
  const nets = startTrain({ kind: 'nets', gate: 'light', command: { cmd: 'sleep' }, gb: 0.01, onLine: () => {} });
  await until(() => light.started);
  assert.equal(serverState()?.model, GRAD_1);
  assert.equal(heavyRunning(), null);
  light.end();
  await nets;
});

test("the server's pid is kept under ctl while it runs and gone when it stops", async () => {
  await ensureServer(GRAD_1);
  const rec = JSON.parse(readFileSync(serverPidFile(), 'utf8')) as { pid: number; base: string; port: number };
  assert.equal(serverPidFile(), join(paths().school, 'ctl', 'mlx-server.json'));
  assert.equal(rec.pid, SERVER_PID);
  assert.equal(rec.base, loraBaseDir());
  assert.equal(rec.port, port);
  spawned[0].end(null, 'SIGTERM');
  await until(() => !existsSync(serverPidFile()));
});

test('a stray server left by the last engine is killed only while its command line is still ours', async () => {
  const write = (pid: number) => {
    mkdirSync(join(serverPidFile(), '..'), { recursive: true });
    writeFileSync(serverPidFile(), JSON.stringify({ pid, port: 50123, model: GRAD_1, adapterId: LORA_1, base: loraBaseDir(), at: '2026-11-12T03:00:00.000Z' }));
  };
  // ours: SIGTERM to the group now, SIGKILL after the grace
  write(7001);
  m.ps.set(7001, `/venv/bin/python -I -B -m mlx_lm.server --model ${loraBaseDir()} --adapter-path ${adapterDir(LORA_1)} --host 127.0.0.1 --port 50123`);
  assert.equal(await reapStrayServer(), true);
  assert.deepEqual(m.kills, [{ pid: 7001, signal: 'SIGTERM' }]);
  assert.equal(STRAY_KILL_GRACE_MS, 10_000);
  assert.equal(existsSync(serverPidFile()), false);

  // a reused pid running something else is never signalled
  m.kills.length = 0;
  write(7002);
  m.ps.set(7002, '/usr/bin/vim notes.txt');
  assert.equal(await reapStrayServer(), false);
  // an mlx_lm.server over another base is not ours either
  write(7003);
  m.ps.set(7003, '/x/python -m mlx_lm.server --model /elsewhere/base --port 1');
  assert.equal(await reapStrayServer(), false);
  // a pid that is gone
  write(7004);
  assert.equal(await reapStrayServer(), false);
  assert.deepEqual(m.kills, []);
  assert.equal(existsSync(serverPidFile()), false);
  // no file: nothing looked up
  const before = m.runs.length;
  assert.equal(await reapStrayServer(), false);
  assert.equal(m.runs.length, before);
});

test('a port that answers but is not held by our child is never trusted', async () => {
  m.listeners = [SERVER_PID, 9999];
  await assert.rejects(ensureServer(GRAD_1), /not from the mlx server the engine started/);
  assert.deepEqual(spawned[0].kills, ['SIGTERM']);
  m.listeners = [9999];
  await assert.rejects(ensureServer(GRAD_1), /not from the mlx server/);
  m.listeners = [SERVER_PID];
  await ensureServer(GRAD_1);
  const lsof = m.runs.filter((r) => r[0] === '/usr/sbin/lsof').at(-1)!;
  assert.deepEqual(lsof, ['/usr/sbin/lsof', '-nP', '-a', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
});

// ---------------------------------------------------------------- the backend

test('providerFor mlx returns the mlx backend', () => {
  assert.equal(providerFor(GRAD_1).kind, 'mlx');
  assert.equal(poolOfModel(GRAD_1), 'local');
});

test("a work loop's tool call round-trips", async () => {
  m.replies = [
    { json: completion({ content: 'Let me look.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/a.ts"}' } }] }, 'tool_calls') },
    // Qwen's own tag in the text, when the server left it unparsed
    { json: completion({ content: '<tool_call>\n{"name": "write_file", "arguments": {"path": "docs/CHANGELOG.md", "content": "# Changelog\\n"}}\n</tool_call>' }) },
    { json: completion({ tool_calls: [{ id: 'call_3', type: 'function', function: { name: 'finish', arguments: '{"summary":"Added the changelog."}' } }] }, 'tool_calls') },
  ];
  const runId = 'run-mlx';
  const runRoot = join(paths().runs, runId);
  const dir = join(runRoot, 'repo');
  for (const d of ['repo/.git', 'repo/src', 'tmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  const logs: RunLogLine[] = [];
  const job = { id: 'job-1', repo: 'acme/widgets', source: 'issue', issue: 7, url: null, title: 'Add a changelog', body: 'Please add docs/CHANGELOG.md.', scope: ['docs/**'], acceptance: ['docs/CHANGELOG.md exists'], tier: 'normal', value: 60, status: 'running', attempts: 0, postedAt: '2026-11-01T00:00:00.000Z', bidsCloseAt: null, awardedBid: null, runId, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null } as unknown as Job;
  const agent = { id: 'grad-1', firmId: 'firm-1', name: 'Ada Quarry', model: GRAD_1, instructions: 'Keep changes small.', maxTurns: 25 } as unknown as Agent;
  const input: WorkInput = {
    job, agent, persona: 'Ada is careful.', runId, dir, branch: 'palimpsest/job-1', plan: null, examples: [],
    log: (l) => logs.push(l), onProgress: (_p: Partial<RunProgress>) => {}, signal: new AbortController().signal,
    caps: { maxTurns: 25, maxMinutes: 10, maxCredits: 1000 },
  };
  const r = await mlxProvider().work(input);
  assert.equal(r.ended, 'finished', r.reason ?? '');
  assert.equal(r.summary, 'Added the changelog.');
  assert.equal(bodies.length, 3);
  assert.equal(bodies[0].stream, false);
  assert.equal('model' in bodies[0], false, 'the request never names a model: the server serves only the one it was started with');
  assert.equal('adapters' in bodies[0], false);
  assert.deepEqual(((bodies[0].tools as Array<{ function: { name: string } }>) ?? []).map((t) => t.function.name).sort(), ['edit_file', 'finish', 'list_files', 'read_file', 'run', 'search', 'write_file']);
  const second = bodies[1].messages as Array<Record<string, unknown>>;
  const asked = second.find((m) => m.role === 'assistant') as { tool_calls: Array<{ id: string; type: string; function: { name: string; arguments: string } }> };
  assert.equal(asked.tool_calls[0].id, 'call_1');
  assert.equal(asked.tool_calls[0].type, 'function');
  assert.equal(asked.tool_calls[0].function.name, 'read_file');
  assert.deepEqual(JSON.parse(asked.tool_calls[0].function.arguments), { path: 'src/a.ts' });
  const answered = second.find((m) => m.role === 'tool') as { tool_call_id: string; content: string };
  assert.equal(answered.tool_call_id, 'call_1');
  assert.match(answered.content, /export const a = 1/);
  assert.equal(readFileSync(join(dir, 'docs', 'CHANGELOG.md'), 'utf8'), '# Changelog\n');
  assert.equal(spawned.length, 1, 'one server for the whole loop');
});

test('the server starts once under the profile with loopback bind only and stops after 10 idle minutes', async () => {
  delete process.env.PALIMPSEST_SANDBOX;
  m.replies = [{ json: completion({ content: 'one' }) }, { json: completion({ content: 'two' }) }, { json: completion({ content: 'three' }) }];
  assert.equal((await complete(GRAD_1)).text, 'one');
  assert.equal((await complete(GRAD_1)).text, 'two');
  assert.equal(spawned.length, 1, 'started once');

  const f = spawned[0];
  const profile = join(paths().school, 'ctl', 'trainer-serve.sb');
  assert.deepEqual([f.cmd, ...f.args.slice(0, 2)], ['/usr/bin/sandbox-exec', '-f', profile]);
  const argv = f.args.slice(2);
  assert.equal(argv[0], process.env.PALIMPSEST_PYTHON);
  // mlx_lm.server through school.serve, which casts the float16 base to bfloat16 as a train does (Dec 3)
  assert.deepEqual(argv.slice(1, 4), ['-I', '-B', '-c']);
  assert.equal(argv[4], `import sys; sys.path.insert(0, ${JSON.stringify(TRAINER_DIR)}); import school; sys.exit(school.serve(sys.argv[1:]))`);
  assert.equal(argv[5], 'mlx_lm.server');
  assert.equal(flag(argv, '--model'), loraBaseDir());
  assert.equal(flag(argv, '--adapter-path'), adapterDir(LORA_1));
  assert.equal(flag(argv, '--host'), '127.0.0.1');
  assert.equal(flag(argv, '--port'), String(port));
  // the prompt cache is held to a size: unbounded, base D's long race turns ran Metal out of memory (Dec 13)
  assert.equal(flag(argv, '--prompt-cache-bytes'), `${MLX_PROMPT_CACHE_GB}GB`);

  const text = readFileSync(profile, 'utf8');
  assert.match(text, /\(deny network\*\)/);
  assert.ok(text.includes(`(allow network-bind (local ip "localhost:${port}"))`));
  assert.ok(text.includes(`(allow network-inbound (local ip "localhost:${port}"))`));
  assert.equal((text.match(/\(allow network/g) ?? []).length, 2, 'bind and inbound on that port only');
  assert.doesNotMatch(text, /network-outbound/);
  // a train's own profile is another file: it never carries the server's port
  assert.doesNotMatch(readFileSyncOr(join(paths().school, 'ctl', 'trainer.sb')), new RegExp(String(port)));

  assert.equal(f.opts.clearEnv, true);
  const env = f.opts.env ?? {};
  assert.equal(env.HF_HUB_OFFLINE, '1');
  for (const k of KEYS) assert.equal(env[k], undefined, `${k} never reaches the server`);
  assert.equal(env.HOME, join(paths().school, 'tmp'));

  // idle: armed after each call at exactly ten minutes, re-armed by the next call
  const live = timers.filter((t) => !t.cleared);
  assert.equal(live.length, 1);
  assert.equal(live[0].ms, MLX_IDLE_MS);
  assert.equal(MLX_IDLE_MS, 10 * 60_000);
  assert.equal(timers.length, 2, 'one timer per call, the first cleared by the second');
  assert.deepEqual(f.kills, []);
  live[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(f.kills, ['SIGTERM']);
  assert.equal(serverState(), null);

  // the next call starts it again
  assert.equal((await complete(GRAD_1)).text, 'three');
  assert.equal(spawned.length, 2);
});

function readFileSyncOr(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

test('a second graduate stops the first server', async () => {
  m.replies = [{ json: completion({ content: 'first' }) }, { json: completion({ content: 'second' }) }];
  await complete(GRAD_1);
  assert.equal(serverState()?.model, GRAD_1);
  await complete(GRAD_2);
  assert.equal(spawned.length, 2);
  assert.deepEqual(spawned[0].kills, ['SIGTERM'], 'one server at a time');
  assert.equal(flag(spawned[1].args, '--adapter-path'), adapterDir(LORA_2));
  assert.equal(serverState()?.model, GRAD_2);
  assert.ok(timers.filter((t) => !t.cleared).length === 1, "the first server's idle timer went with it");
});

test('only a trained, whole adapter over the downloaded base is ever served', async () => {
  lora('lora-0000000c', 'paused', '2026-11-12T03:00:00.000Z');
  lora('lora-0000000d', 'failed', '2026-11-12T04:00:00.000Z');
  graduate('mlx:grad-paused', 'lora-0000000c');
  graduate('mlx:grad-failed', 'lora-0000000d');
  await assert.rejects(ensureServer('mlx:grad-paused'), /no trained adapter/);
  await assert.rejects(ensureServer('mlx:grad-failed'), /no trained adapter/);
  await assert.rejects(ensureServer('mlx:grad-unknown'), /no trained adapter/);
  // a torn adapter is not whole
  writeFileSync(join(adapterDir(LORA_1), 'adapters.safetensors'), safetensors().subarray(0, 20));
  await assert.rejects(ensureServer(GRAD_1), /no trained adapter/);
  // no base, no server
  patchSettings({ school: { ...getSettings().school, baseModelReady: false } });
  await assert.rejects(ensureServer(GRAD_2), /base model is not downloaded/);
  assert.equal(spawned.length, 0);
});

test('credits are local by seconds', async () => {
  m.replies = [{ json: completion({ content: 'slow' }), delayMs: 250 }];
  const r = await complete(GRAD_1);
  assert.equal(r.usage.usd, 0);
  assert.equal(r.usage.weightedTokens, 0);
  assert.ok(r.usage.seconds >= 0.25, `seconds ${r.usage.seconds}`);
  assert.equal(r.usage.credits, Math.round(localCredits(r.usage.seconds, MLX_GB) * 1e6) / 1e6);
  assert.equal(MLX_GB, 4.3);
});

// ---------------------------------------------------------------- Dec 7: an adapter on another base is served over its own base

/** Base `id` whole on disk, as `downloadBaseOf` leaves it: its config and its manifest. */
function otherBase(id: 'b' | 'c' | 'd'): string {
  const dir = join(paths().school, 'lora', 'bases', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), '{"model_type":"qwen2"}\n');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, repo: `repo-${id}`, files: [] }));
  return dir;
}

/** `lora()` on base `id`: the record carries its baseId and its base's repo. */
function loraOn(id: string, baseId: 'b' | 'c' | 'd'): void {
  lora(id, 'trained', '2026-11-12T03:00:00.000Z');
  const file = join(paths().school, 'ctl', 'lora', `${id}.json`);
  const run = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...run, baseId, base: 'mlx-community/Qwen2.5-Coder-14B-Instruct-4bit' }));
}

test("a graduate of base B is served over B's own folder, and a server up on A is stopped and started again on B (Dec 7)", async () => {
  const dirB = otherBase('b');
  loraOn('lora-0000000e', 'b');
  graduate('mlx:grad-qwen25c14-1', 'lora-0000000e');
  m.replies = [{ json: completion({ content: 'on a' }) }, { json: completion({ content: 'on b' }) }];
  await complete(GRAD_1);
  assert.equal(flag(spawned[0].args, '--model'), loraBaseDir());
  await complete('mlx:grad-qwen25c14-1');
  assert.equal(spawned.length, 2);
  assert.deepEqual(spawned[0].kills, ['SIGTERM'], "A's server went before B's came up");
  assert.equal(flag(spawned[1].args, '--model'), dirB);
  assert.equal(flag(spawned[1].args, '--adapter-path'), adapterDir('lora-0000000e'));
  // the pid file names B's folder, so a stray B server is reaped by its own command line
  assert.equal(JSON.parse(readFileSync(serverPidFile(), 'utf8')).base, dirB);
});

test("base B alone is served only while a race holds it, over B's folder with no adapter, and never when B is not on disk (Dec 7)", async () => {
  const { serveBase, baseRef, MLX_BASE } = await import('../engine/market/mlx.js');
  assert.equal(baseRef('a'), MLX_BASE, "base A's ref is unchanged");
  assert.equal(baseRef('b'), 'mlx:base-b');
  await assert.rejects(ensureServer('mlx:base-b' as ModelRef), /only for a graduation's sealed race/);
  const release = serveBase('b');
  try {
    // a hold on B is not a hold on A
    await assert.rejects(ensureServer(MLX_BASE), /only for a graduation's sealed race/);
    await assert.rejects(ensureServer('mlx:base-b' as ModelRef), /base model is not downloaded/);
    const dirB = otherBase('b');
    await ensureServer('mlx:base-b' as ModelRef);
    assert.equal(spawned.length, 1);
    assert.equal(flag(spawned[0].args, '--model'), dirB);
    assert.equal(flag(spawned[0].args, '--adapter-path'), undefined);
  } finally {
    release();
  }
  await assert.rejects(ensureServer('mlx:base-b' as ModelRef), /only for a graduation's sealed race/);
});

test('an adapter on base B is not served while B is not on disk, even with A ready (Dec 7)', async () => {
  loraOn('lora-0000000e', 'b');
  graduate('mlx:grad-qwen25c14-1', 'lora-0000000e');
  await assert.rejects(ensureServer('mlx:grad-qwen25c14-1'), /base model is not downloaded/);
  assert.equal(spawned.length, 0);
});

test("a stray server is ours only when its --model is exactly the recorded base, never a folder it is a prefix of (Dec 7)", async () => {
  const write = (pid: number, base: string) => {
    mkdirSync(join(serverPidFile(), '..'), { recursive: true });
    writeFileSync(serverPidFile(), JSON.stringify({ pid, port: 50123, model: GRAD_1, adapterId: LORA_1, base, at: '2026-11-12T03:00:00.000Z' }));
  };
  const dirB = join(paths().school, 'lora', 'bases', 'b');
  assert.ok(dirB.startsWith(loraBaseDir()), "A's folder is a prefix of B's");
  // the file names A's folder, the pid now runs a server over B's: not the one recorded
  write(7101, loraBaseDir());
  m.ps.set(7101, `/venv/bin/python -m mlx_lm.server --model ${dirB} --adapter-path ${adapterDir(LORA_1)} --port 50123`);
  assert.equal(await reapStrayServer(), false);
  assert.deepEqual(m.kills, []);
  // the recorded base, whether more flags follow or it ends the line
  write(7102, dirB);
  m.ps.set(7102, `/venv/bin/python -m mlx_lm.server --model ${dirB} --port 50123`);
  assert.equal(await reapStrayServer(), true);
  write(7103, dirB);
  m.ps.set(7103, `/venv/bin/python -m mlx_lm.server --model ${dirB}`);
  assert.equal(await reapStrayServer(), true);
  assert.deepEqual((m.kills as Array<{ pid: number }>).map((k) => k.pid), [7102, 7103]);
});

// ---------------------------------------------------------------- Dec 7: a graduate of another base is priced and served as that base

/** `lora()` on base `baseId` with that base's own repo, and a graduate row that names the repo too, as `graduate()` in lora.ts writes it. */
function gradOn(model: ModelRef, loraId: string, baseId: 'b' | 'c' | 'd'): void {
  lora(loraId, 'trained', '2026-11-12T03:00:00.000Z');
  const file = join(paths().school, 'ctl', 'lora', `${loraId}.json`);
  const run = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...run, baseId, base: baseSpec(baseId)!.repo }));
  graduate(model, loraId);
}


test("a graduate's credits are priced at its own base's size: A's numbers unchanged, B's at 8.3 GB (Dec 7)", async () => {
  otherBase('b');
  gradOn('mlx:grad-qwen25c14-1' as ModelRef, 'lora-0000000e', 'b');
  assert.equal(servedBaseOf(GRAD_1), 'a');
  assert.equal(gbOf(GRAD_1), MLX_GB);
  assert.equal(servedBaseOf('mlx:grad-qwen25c14-1' as ModelRef), 'b');
  assert.equal(gbOf('mlx:grad-qwen25c14-1' as ModelRef), 8.3);
  assert.equal(gbOf('mlx:lora-0000000e' as ModelRef), 8.3, 'the race names the LoRA itself');
  assert.equal(gbOf('mlx:base-d' as ModelRef), 6.7);
  assert.equal(gbOf('mlx:base' as ModelRef), 4.3);
  // a graduate row whose LoRA record is gone still finds its base by the repo the row names
  openDb().prepare('INSERT OR REPLACE INTO graduates (id, json) VALUES (?, ?)').run('grad-x', JSON.stringify({ id: 'grad-x', model: 'mlx:grad-x', base: baseSpec('c')!.repo, loraId: 'lora-0000ffff' }));
  assert.equal(servedBaseOf('mlx:grad-x' as ModelRef), 'c');

  m.replies = [{ json: completion({ content: 'on a' }), delayMs: 120 }, { json: completion({ content: 'on b' }), delayMs: 120 }];
  const a = await complete(GRAD_1);
  assert.equal(a.usage.credits, Math.round(localCredits(a.usage.seconds, 4.3) * 1e6) / 1e6);
  const b = await complete('mlx:grad-qwen25c14-1' as ModelRef);
  assert.equal(b.usage.credits, Math.round(localCredits(b.usage.seconds, 8.3) * 1e6) / 1e6);
  assert.ok(b.usage.credits > localCredits(b.usage.seconds, 4.3), 'more than base A would charge');
});

test('a graduate of a heavy base is served only with GATE.minFreeGB free, and a market job without the room goes back unspent; nothing is unloaded or stopped for it (Dec 7)', async () => {
  otherBase('b');
  gradOn('mlx:grad-qwen25c14-1' as ModelRef, 'lora-0000000e', 'b');
  let free: number | null = 12;
  setServeMemory(async () => free);
  // A's graduate keeps its server up: the refusal of B's stops nothing (the room is read before any stop)
  m.replies = [{ json: completion({ content: 'on a' }) }];
  await complete(GRAD_1);
  assert.equal(spawned.length, 1);
  // 12 GB free and A's 4.3 GB counted as freed by stopping its server: 16, short of 20
  await assert.rejects(ensureServer('mlx:grad-qwen25c14-1' as ModelRef), (err: Error) => err instanceof NoRoom && /only 16 GB of memory free, it needs 20/.test(err.message) && !/--|—/.test(err.message));
  assert.equal(spawned.length, 1, 'no server for B');
  assert.deepEqual(spawned[0].kills, [], "A's server was sent no signal");
  assert.equal(serverState()?.model, GRAD_1, "A's server is still the one running");
  assert.ok(!m.runs.some((r) => r.join(' ').includes('ollama')), 'nothing unloaded');

  const w = await mlxProvider().work({ ...workInput('run-room'), agent: { id: 'grad-b', firmId: 'firm-1', name: 'Bo', model: 'mlx:grad-qwen25c14-1', instructions: '', maxTurns: 25 } as unknown as Agent });
  assert.equal(w.ended, 'crashed');
  assert.equal(w.spendsAttempt, false, 'the firm keeps its attempt');
  assert.match(w.reason ?? '', /base B \(Qwen2\.5 Coder 14B\) is not served now: only 16 GB/);
  assert.deepEqual(spawned[0].kills, [], "a refused market job stops nothing either");
  assert.equal(serverState()?.model, GRAD_1);

  free = null;
  assert.match((await roomFor('mlx:grad-qwen25c14-1' as ModelRef)) ?? '', /free memory could not be read/);
  free = 20;
  assert.equal(await roomFor('mlx:grad-qwen25c14-1' as ModelRef), null);
  // 16 read with A's server up: A's 4.3 GB counted as freed makes the 20, so A's server goes and B's comes up
  free = 16;
  await ensureServer('mlx:grad-qwen25c14-1' as ModelRef);
  assert.equal(spawned.length, 2);
  assert.deepEqual(spawned[0].kills, ['SIGTERM'], "A's server is stopped only once B's may start");
  assert.equal(serverState()?.model, 'mlx:grad-qwen25c14-1');
});

test("a graduate of a non-heavy base larger than A needs its base's size and the margin free; A's graduates and a race's models are never held back (Dec 7)", async () => {
  otherBase('d');
  gradOn('mlx:grad-seedcoder8-1' as ModelRef, 'lora-0000000f', 'd');
  const need = Math.ceil(6.7 + MLX_SERVE_MARGIN_GB);
  let free = need - 0.5;
  let reads = 0;
  setServeMemory(async () => {
    reads++;
    return free;
  });
  await assert.rejects(ensureServer('mlx:grad-seedcoder8-1' as ModelRef), new RegExp(`base D \\(Seed Coder 8B\\) is not served now: only ${Math.floor(free)} GB of memory free, it needs ${need}`));
  free = need;
  await ensureServer('mlx:grad-seedcoder8-1' as ModelRef);
  assert.equal(spawned.length, 1);
  // a running server is not checked again
  const before = reads;
  await ensureServer('mlx:grad-seedcoder8-1' as ModelRef);
  assert.equal(reads, before);

  free = 0;
  reads = 0;
  // base A's graduate, the race's LoRA and the base alone: no memory read at all
  await ensureServer(GRAD_1);
  await ensureServer('mlx:lora-0000000f' as ModelRef);
  assert.equal(reads, 0);
  assert.equal(await roomFor('mlx:base-b' as ModelRef), null);
});

// ---------------------------------------------------------------- Dec 12: a call that fails says why

test("a call is posted without Node's fetch, whose own 300 s wait for a reply's headers cut Devstral's long calls as \"fetch failed\" (Dec 12)", async () => {
  m.replies = [{ json: completion({ content: 'a long file' }) }];
  const real = globalThis.fetch;
  // the server's readiness check may use fetch; the call itself must not: undici gives up on a reply's headers after 300 s
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes('/v1/chat/completions')) throw new TypeError('fetch failed');
    return real(url, init);
  }) as typeof fetch;
  try {
    const r = await complete(GRAD_1);
    assert.equal(r.text, 'a long file');
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(bodies.length, 1);
});

test('a server that closes a call without a reply says so, with the model it serves and its last lines, never a bare "fetch failed" (Dec 12)', async () => {
  m.replies = [
    {
      hangUp: true,
      first: () => {
        spawned[0].say('Traceback (most recent call last):');
        spawned[0].say("KeyError: 'arguments'");
      },
    },
  ];
  const err = await complete(GRAD_1).then(
    () => null,
    (e: unknown) => e as Error,
  );
  assert.ok(err, 'the call failed');
  assert.doesNotMatch(err.message, /^fetch failed$/);
  assert.match(err.message, /mlx:grad-qwen25c7-1/);
  assert.match(err.message, /closed the call without a reply/);
  assert.match(err.message, /still running/);
  assert.match(err.message, /KeyError: 'arguments'/);
  assert.ok(serverState(), 'a server still running is left to serve the next call');
});

test('a server that ends during a call says how it ended: its exit code or signal (Dec 12)', async () => {
  m.replies = [
    {
      hangUp: true,
      first: () => {
        spawned[0].say('[METAL] Command buffer execution failed: Insufficient Memory');
        spawned[0].end(null, 'SIGKILL');
      },
    },
  ];
  await assert.rejects(complete(GRAD_1), (e: Error) => {
    assert.match(e.message, /the mlx server for mlx:grad-qwen25c7-1 ended during the call \(signal SIGKILL\)/);
    assert.match(e.message, /Insufficient Memory/);
    return true;
  });
  assert.equal(serverState(), null);

  // and with an exit code
  m.replies.push({ hangUp: true, first: () => spawned[1].end(1) });
  await assert.rejects(complete(GRAD_1), /ended during the call \(exit code 1\)/);
});

test('a reply cut off part way through its body fails the call plainly and never leaves it waiting (Dec 12)', async () => {
  m.replies = [{ cutOff: true }];
  await assert.rejects(complete(GRAD_1), (e: Error) => {
    assert.match(e.message, /the mlx server for mlx:grad-qwen25c7-1 closed the call without a reply/);
    return true;
  });
  assert.ok(serverState(), 'the server still runs');
});

// ---------------------------------------------------------------- Dec 13: a dead generation thread

/** What mlx_lm 0.32.2 writes when its generation thread dies: the root exception once, then a handler's traceback for every call after. */
function threadDies(child: Mlx['spawned'][number], root = 'RuntimeError: [METAL] Command buffer execution failed: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory).'): void {
  child.say(`2026-12-13 01:29:58,001 - ERROR - mlx_lm.server generation thread died: ${root.replace(/^\w+: /, '')}`);
  child.say('Traceback (most recent call last):');
  child.say('  File "/venv/mlx_lm/server.py", line 544, in _run_generate');
  child.say('    self._generate()');
  // another call's handler failing at the same moment, its lines among the root's
  child.say('RuntimeError: generation thread died');
  child.say('  File "/venv/mlx_lm/generate.py", line 1434, in _step');
  child.say(root);
  // a later call's own failure, many lines long: the root above is pushed out of the lines kept
  for (let i = 0; i < 25; i++) child.say(`  File "/venv/socketserver.py", line ${600 + i}, in handle`);
  child.say('  File "/venv/mlx_lm/server.py", line 1160, in _await_response');
  child.say('    raise RuntimeError("generation thread died") from None');
  child.say('RuntimeError: generation thread died');
  child.say('----------------------------------------');
}

test("a server whose generation thread died is stopped and the call made once more on a fresh one (Dec 13)", async () => {
  m.replies = [{ hangUp: true, first: () => threadDies(spawned[0]) }, { json: completion({ content: 'answered on a fresh server' }) }];
  const r = await complete(GRAD_1);
  assert.equal(r.text, 'answered on a fresh server');
  assert.equal(spawned.length, 2, 'a fresh server was started');
  assert.deepEqual(spawned[0].kills, ['SIGTERM'], 'the dead one was stopped');
  assert.equal(bodies.length, 2);
  assert.equal(serverState()?.model, GRAD_1);
});

test("a generation thread that dies every time fails the call after one retry, its reason naming the root exception, not only the last lines (Dec 13)", async () => {
  m.replies = [
    { hangUp: true, first: () => threadDies(spawned[0]) },
    { hangUp: true, first: () => threadDies(spawned[1]) },
  ];
  const err = await complete(GRAD_1).then(
    () => null,
    (e: unknown) => e as Error,
  );
  assert.ok(err, 'the call failed');
  assert.match(err.message, /closed the call without a reply/);
  assert.match(err.message, /its generation thread died: RuntimeError: \[METAL\] Command buffer execution failed: Insufficient Memory \(00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory\)/);
  assert.match(err.message, /RuntimeError: generation thread died/, 'its last lines still follow');
  assert.equal(spawned.length, 2, 'one retry, never more');
  assert.equal(bodies.length, 2);
  assert.deepEqual(spawned[1].kills, ['SIGTERM'], 'the second dead server is stopped too: the next call starts fresh');
  assert.equal(serverState(), null);
});

test("a server that answers an error saying its generation thread died is replaced for the retry too (Dec 13)", async () => {
  m.replies = [{ json: { error: 'generation thread died' } }, { json: completion({ content: 'fresh' }) }];
  const r = await complete(GRAD_1);
  assert.equal(r.text, 'fresh');
  assert.equal(spawned.length, 2);
  assert.deepEqual(spawned[0].kills, ['SIGTERM']);
});

test('a hang-up with no dead generation thread is not retried: the server is left running (Dec 13)', async () => {
  m.replies = [{ hangUp: true, first: () => spawned[0].say("KeyError: 'arguments'") }, { json: completion({ content: 'never asked' }) }];
  await assert.rejects(complete(GRAD_1), /closed the call without a reply/);
  assert.equal(bodies.length, 1);
  assert.equal(spawned.length, 1);
  assert.ok(serverState());
});

test('a server whose generation thread died between calls is replaced before the next call reaches it (Dec 13)', async () => {
  m.replies = [{ json: completion({ content: 'first' }), first: () => threadDies(spawned[0]) }, { json: completion({ content: 'second' }) }];
  assert.equal((await complete(GRAD_1)).text, 'first');
  await until(() => serverState() !== null);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await complete(GRAD_1)).text, 'second');
  assert.equal(spawned.length, 2);
  assert.deepEqual(spawned[0].kills, ['SIGTERM']);
});
