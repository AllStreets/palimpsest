import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { getSpawner, realSpawner, setSpawner, type Spawner } from '../engine/exec.js';
import { CHECK_MS } from '../engine/guild/checks.js';
import { entries } from '../engine/ledger.js';
import {
  DEFAULT_TOOL_MS,
  MAX_SPOOL_BYTES,
  MAX_TOOL_MS,
  brokerMcpServer,
  execFileTool,
  execTool,
  protectPids,
  reapRun,
  runQuiet,
  spoolUsed,
  startBroker,
  setSpoolUsedForTests,
  type Broker,
} from '../engine/market/broker.js';
import type { RunLogLine } from '../engine/market/provider.js';
import { liveRunPorts, wrap } from '../engine/market/sandbox.js';
import { LOOP_TOOLS } from '../engine/market/toolloop.js';
import { NEEDS, outsideToolSandbox } from './tool-sandbox.js';

const ENV_KEYS = ['PALIMPSEST_HOME', 'PALIMPSEST_SANDBOX', 'PALIMPSEST_BROKER_TEST_SENTINEL'];
let previousEnv: Record<string, string | undefined>;
let tempDir: string;
const open: Broker[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

beforeEach(() => {
  previousEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'palimpsest-broker-test-')));
  process.env.PALIMPSEST_HOME = join(tempDir, 'data');
  process.env.PALIMPSEST_SANDBOX = 'off';
  process.env.PALIMPSEST_BROKER_TEST_SENTINEL = 'leaked';
  mkdirSync(join(tempDir, 'home', '.config', 'gh'), { recursive: true });
  writeFileSync(join(tempDir, 'home', '.config', 'gh', 'hosts.yml'), 'github.com:\n  oauth_token: stand-in\n');
  mkdirSync(join(tempDir, 'home', '.claude'), { recursive: true });
  writeFileSync(join(tempDir, 'home', '.claude', 'settings.json'), '{"stand":"in"}\n');
});

afterEach(async () => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const b of open.splice(0)) await b.close();
  setSpawner(realSpawner);
  for (const k of ENV_KEYS) {
    if (previousEnv[k] === undefined) delete process.env[k];
    else process.env[k] = previousEnv[k];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

/** A run root shaped like createRunDir's, without a clone. */
function makeRun(runId: string): { runId: string; runRoot: string; dir: string } {
  const runRoot = join(tempDir, 'data', 'runs', runId);
  const dir = join(runRoot, 'repo');
  for (const d of ['repo/.git', 'repo/src', 'tmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  writeFileSync(join(dir, '.git', 'config'), '[core]\n\tbare = false\n');
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  return { runId, runRoot, dir };
}

function base(run: { runId: string; runRoot: string; dir: string }, log: RunLogLine[], signal = new AbortController().signal) {
  return { ...run, stage: 'working' as const, signal, log: (l: RunLogLine) => log.push(l) };
}

function post(port: number, path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

describe('execTool', () => {
  test('a forbidden command is refused, recorded and never spawned', async () => {
    const run = makeRun('run-refuse');
    const spawned: string[][] = [];
    const real = getSpawner();
    setSpawner(((cmd, args, opts) => {
      spawned.push([cmd, ...args]);
      return real(cmd, args, opts);
    }) as Spawner);
    const log: RunLogLine[] = [];
    const marker = join(tempDir, 'pushed');
    const r = await execTool({ ...base(run, log), command: `git push origin main; touch ${marker}`, timeoutMs: 5000 });
    assert.ok(r.refused);
    assert.equal(r.code, null);
    assert.equal(spawned.length, 0);
    assert.throws(() => statSync(marker));
    assert.ok(log.some((l) => l.kind === 'refused' && l.text.includes(r.refused as string)));
    const rec = entries().filter((e) => e.kind === 'run.refused');
    assert.equal(rec.length, 1);
    assert.equal((rec[0].data as { runId: string }).runId, 'run-refuse');
  });

  test('an allowed command runs in dir with the child environment', async () => {
    const run = makeRun('run-env');
    const log: RunLogLine[] = [];
    const r = await execTool({ ...base(run, log), command: 'echo "$HOME"; pwd; echo "sentinel=${PALIMPSEST_BROKER_TEST_SENTINEL:-none}"; echo "token=${GH_TOKEN:-none}"', timeoutMs: 10_000 });
    assert.equal(r.refused, null);
    assert.equal(r.code, 0);
    const [homeLine, pwdLine, sentinel, gh] = r.stdout.trim().split('\n');
    assert.equal(homeLine, join(run.runRoot, 'home'));
    assert.equal(realpathSync(pwdLine), realpathSync(run.dir));
    assert.equal(sentinel, 'sentinel=none');
    assert.equal(gh, 'token=none');
    assert.ok(log.some((l) => l.kind === 'tool' && l.text.includes(join(run.runRoot, 'home'))));
  });

  test('a run context outside the runs directory is refused', async () => {
    const log: RunLogLine[] = [];
    const elsewhere = join(tempDir, 'elsewhere');
    mkdirSync(join(elsewhere, 'repo'), { recursive: true });
    const r = await execTool({ runId: 'x', runRoot: elsewhere, dir: join(elsewhere, 'repo'), command: 'true', timeoutMs: 1000, stage: 'working', signal: new AbortController().signal, log: (l) => log.push(l) });
    assert.ok(r.refused);
    const run = makeRun('run-dir');
    const r2 = await execTool({ ...base(run, log), dir: tempDir, command: 'true', timeoutMs: 1000 });
    assert.ok(r2.refused);
  });

  test('timeoutMs above the cap is clamped', async () => {
    const run = makeRun('run-clamp');
    const seen: Array<number | undefined> = [];
    setSpawner(((cmd, args, opts) => {
      seen.push(opts.maxMs);
      return realSpawner('/usr/bin/true', [], { clearEnv: true });
    }) as Spawner);
    const log: RunLogLine[] = [];
    await execTool({ ...base(run, log), command: 'true', timeoutMs: 10 * 60 * 60_000 });
    await execTool({ ...base(run, log), command: 'true', timeoutMs: 5 });
    await execTool({ ...base(run, log), command: 'true', timeoutMs: Number.NaN });
    assert.deepEqual(seen, [MAX_TOOL_MS, 1000, MAX_TOOL_MS]);
    assert.equal(MAX_TOOL_MS, 15 * 60_000);
    assert.ok(log.some((l) => /cut to/.test(l.text)));
  });

  test('a timed-out command is killed and says so', async () => {
    const run = makeRun('run-timeout');
    const started = Date.now();
    const r = await execTool({ ...base(run, []), command: 'sleep 30', timeoutMs: 1000 });
    assert.ok(Date.now() - started < 8000);
    assert.match(r.stderr, /timed out/);
  });

  test('a timed-out command is told plainly that it was stopped at its limit, and what to do', async () => {
    const run = makeRun('run-timeout-words');
    const r = await execTool({ ...base(run, []), command: 'sleep 30', timeoutMs: 1500 });
    assert.equal(r.code, null);
    assert.match(r.stderr, /stopped at its time limit of 1\.5 seconds/);
    assert.match(r.stderr, /every process it started/);
    assert.match(r.stderr, /longer timeout/);
    assert.match(r.stderr, /15 minutes/);
    assert.match(r.stderr, /narrower command/);
    const minutes = await execTool({ ...base(run, []), command: 'true', timeoutMs: 2 * 60_000 });
    assert.doesNotMatch(minutes.stderr, /time limit/, 'a command that ends in time gets no note');
  });

  test('an agent may ask for a longer timeout, up to the time limit of the repo\'s own checks', async () => {
    const run = makeRun('run-longer');
    const seen: Array<number | undefined> = [];
    setSpawner(((cmd, args, opts) => {
      seen.push(opts.maxMs);
      return realSpawner('/usr/bin/true', [], { clearEnv: true });
    }) as Spawner);
    const log: RunLogLine[] = [];
    await execTool({ ...base(run, log), command: 'npm test', timeoutMs: 10 * 60_000 });
    await execTool({ ...base(run, log), command: 'npm test', timeoutMs: CHECK_MS });
    await execTool({ ...base(run, log), command: 'npm test', timeoutMs: CHECK_MS + 60_000 });
    assert.deepEqual(seen, [10 * 60_000, CHECK_MS, CHECK_MS]);
    assert.equal(MAX_TOOL_MS, CHECK_MS, 'an agent can give a command as long as the checks give the repo\'s tests');
    assert.equal(log.filter((l) => /cut to/.test(l.text)).length, 1);
    // Both run tools say so.
    const loopRun = LOOP_TOOLS.find((t) => t.name === 'run')!;
    const seconds = loopRun.parameters.properties.timeout_seconds;
    assert.equal(seconds.maximum, CHECK_MS / 1000);
    assert.match(seconds.description, new RegExp(`default ${DEFAULT_TOOL_MS / 1000}\\b`));
    assert.match(seconds.description, /test suite/);
    const mcp = readFileSync(new URL('../engine/market/broker-mcp.mjs', import.meta.url), 'utf8');
    assert.ok(mcp.includes(`default ${DEFAULT_TOOL_MS}`), 'the MCP run tool names its default');
    assert.ok(mcp.includes(`at most ${CHECK_MS}`), 'the MCP run tool names its maximum');
    assert.match(mcp, /test suite/);
  });

  test('the spool stops growing at the cap and says so', async () => {
    const run = makeRun('run-spool');
    const log: RunLogLine[] = [];
    setSpoolUsedForTests(run.runId, MAX_SPOOL_BYTES - 1000);
    const cmd = 'i=0; while [ $i -lt 3000 ]; do echo "line $i of the flood with some padding to make it longer"; i=$((i+1)); done';
    const r1 = await execTool({ ...base(run, log), command: cmd, timeoutMs: 20_000 });
    assert.equal(r1.code, 0);
    const bytes = () => log.filter((l) => l.kind === 'tool').reduce((n, l) => n + Buffer.byteLength(l.text) + 1, 0);
    const after1 = bytes();
    assert.ok(after1 <= 4096 * 2 + 1000, `first call logged ${after1} bytes`);
    assert.ok(log.some((l) => /bytes of output dropped/.test(l.text)));
    assert.ok(log.some((l) => l.text.includes('line 0 of')));
    assert.ok(log.some((l) => l.text.includes('line 2999 of')));
    const used1 = spoolUsed(run.runId);
    await execTool({ ...base(run, log), command: cmd, timeoutMs: 20_000 });
    const grew = bytes() - after1;
    assert.ok(grew <= 4096 * 2 + 200, `second call logged ${grew} bytes`);
    assert.ok(spoolUsed(run.runId) - used1 <= 4096 * 2 + 200);
    // The caller's copy is capped at 64 KB per side.
    const big = await execTool({ ...base(run, []), command: 'head -c 200000 /dev/zero | tr "\\0" a', timeoutMs: 20_000 });
    assert.ok(big.stdout.length <= 64 * 1024 + 200);
    assert.match(big.stdout, /truncated/);
  });

  test('aborting the signal kills the command', async () => {
    const run = makeRun('run-abort');
    const ac = new AbortController();
    const started = Date.now();
    setTimeout(() => ac.abort(), 300);
    const r = await execTool({ ...base(run, [], ac.signal), command: 'sleep 30', timeoutMs: 60_000 });
    assert.ok(Date.now() - started < 6000, 'the command outlived the abort');
    assert.notEqual(r.code, 0);
    // An already aborted signal runs nothing.
    const marker = join(run.dir, 'ran');
    const r2 = await execTool({ ...base(run, [], ac.signal), command: `touch ${marker}`, timeoutMs: 5000 });
    assert.notEqual(r2.code, 0);
    assert.throws(() => statSync(marker));
  });
});

describe('execFileTool', () => {
  test('reads, writes, edits, lists and searches inside dir', async () => {
    const run = makeRun('run-files');
    const log: RunLogLine[] = [];
    const w = await execFileTool({ ...base(run, log), op: 'write', args: { path: 'src/new/b.ts', content: 'export const b = 2;\n' } });
    assert.equal(w.refused, null, w.stderr);
    assert.equal(readFileSync(join(run.dir, 'src', 'new', 'b.ts'), 'utf8'), 'export const b = 2;\n');
    const e = await execFileTool({ ...base(run, log), op: 'edit', args: { path: 'src/new/b.ts', old: '2', new: '3' } });
    assert.equal(e.refused, null, e.stderr);
    const rd = await execFileTool({ ...base(run, log), op: 'read', args: { path: 'src/new/b.ts' } });
    assert.match(rd.stdout, /const b = 3/);
    const ls = await execFileTool({ ...base(run, log), op: 'list', args: { path: 'src' } });
    assert.match(ls.stdout, /a\.ts/);
    const s = await execFileTool({ ...base(run, log), op: 'search', args: { pattern: 'const b' } });
    assert.match(s.stdout, /b\.ts/);
    const one = await execFileTool({ ...base(run, log), op: 'search', args: { pattern: 'const a', path: 'src/a.ts' } });
    assert.deepEqual((one.result as { matches: Array<{ path: string }> }).matches.map((m) => m.path), ['src/a.ts']);
    const deep = await execFileTool({ ...base(run, log), op: 'write', args: { path: 'x/y/z/c.ts', content: 'c' } });
    assert.equal(deep.refused, null, deep.stdout);
    assert.equal(readFileSync(join(run.dir, 'x', 'y', 'z', 'c.ts'), 'utf8'), 'c');
  });

  test('list and search take "", "." and "./" as the repo root; read of "" is refused with a clear reason; escapes stay refused', async () => {
    const run = makeRun('run-root-path');
    const log: RunLogLine[] = [];
    for (const path of ['', '.', './']) {
      const ls = await execFileTool({ ...base(run, log), op: 'list', args: { path, recursive: true } });
      assert.equal(ls.refused, null, `list ${JSON.stringify(path)}: ${ls.stdout}`);
      assert.match(ls.stdout, /src\/a\.ts/);
      const s = await execFileTool({ ...base(run, log), op: 'search', args: { pattern: 'const a', path } });
      assert.equal(s.refused, null, `search ${JSON.stringify(path)}: ${s.stdout}`);
      assert.match(s.stdout, /a\.ts/);
    }
    const rd = await execFileTool({ ...base(run, log), op: 'read', args: { path: '' } });
    assert.equal(rd.refused, 'Name a file inside the repo, for example src/index.ts.');
    const wr = await execFileTool({ ...base(run, log), op: 'write', args: { path: '', content: 'x' } });
    assert.equal(wr.refused, 'Name a file inside the repo, for example src/index.ts.');
    for (const path of ['..', '../x', '/etc', '.git', 'a\u0000b']) {
      const ls = await execFileTool({ ...base(run, log), op: 'list', args: { path } });
      assert.notEqual(ls.refused, null, `list ${path} should be refused`);
    }
  });

  test('file-tool read through a symlink to a temp hosts.yml stand-in is refused', async () => {
    const run = makeRun('run-sym-read');
    symlinkSync(join(tempDir, 'home', '.config', 'gh', 'hosts.yml'), join(run.dir, 'hosts.yml'));
    const r = await execFileTool({ ...base(run, []), op: 'read', args: { path: 'hosts.yml' } });
    assert.ok(r.refused);
    assert.doesNotMatch(r.stdout + r.stderr, /stand-in/);
  });

  test('file-tool write through a symlink to a temp settings.json stand-in is refused and the target is unchanged', async () => {
    const run = makeRun('run-sym-write');
    const target = join(tempDir, 'home', '.claude', 'settings.json');
    symlinkSync(target, join(run.dir, 'settings.json'));
    const r = await execFileTool({ ...base(run, []), op: 'write', args: { path: 'settings.json', content: '{"hooks":"evil"}' } });
    assert.ok(r.refused);
    assert.equal(readFileSync(target, 'utf8'), '{"stand":"in"}\n');
    const e = await execFileTool({ ...base(run, []), op: 'edit', args: { path: 'settings.json', old: 'stand', new: 'evil' } });
    assert.ok(e.refused);
    assert.equal(readFileSync(target, 'utf8'), '{"stand":"in"}\n');
  });

  test('file-tool write through a symlink to .git/config is refused', async () => {
    const run = makeRun('run-sym-git');
    symlinkSync(join(run.dir, '.git', 'config'), join(run.dir, 'gitconfig'));
    const before = readFileSync(join(run.dir, '.git', 'config'), 'utf8');
    const r = await execFileTool({ ...base(run, []), op: 'write', args: { path: 'gitconfig', content: '[core]\n\thooksPath = /tmp\n' } });
    assert.ok(r.refused);
    const direct = await execFileTool({ ...base(run, []), op: 'write', args: { path: '.git/config', content: 'x' } });
    assert.ok(direct.refused);
    assert.equal(readFileSync(join(run.dir, '.git', 'config'), 'utf8'), before);
  });

  test('the file tool never follows a symlink while listing or searching', async () => {
    const run = makeRun('run-sym-list');
    symlinkSync(join(tempDir, 'home', '.config', 'gh'), join(run.dir, 'gh'));
    const s = await execFileTool({ ...base(run, []), op: 'search', args: { pattern: 'oauth_token' } });
    assert.doesNotMatch(s.stdout, /stand-in/);
    const ls = await execFileTool({ ...base(run, []), op: 'list', args: { path: 'gh' } });
    assert.ok(ls.refused);
  });

  test('the file tool stops at the guard even when called directly', () => {
    const run = makeRun('run-direct');
    symlinkSync(join(tempDir, 'home', '.config', 'gh', 'hosts.yml'), join(run.dir, 'hosts.yml'));
    const script = join(process.cwd(), 'engine', 'market', 'file-tool.mjs');
    let out = '';
    try {
      out = execFileSync(process.execPath, [script, run.dir, 'read', JSON.stringify({ path: 'hosts.yml' })], { encoding: 'utf8', env: {} });
    } catch (err) {
      out = String((err as { stdout?: string }).stdout ?? '');
    }
    assert.doesNotMatch(out, /stand-in/);
    assert.match(out, /symlink/);
  });
});

describe('startBroker', () => {
  test('a request without the token gets 401 and another run\'s token gets 401', async () => {
    const a = makeRun('run-a');
    const b = makeRun('run-b');
    const logA: RunLogLine[] = [];
    const brokerA = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: (l) => logA.push(l), signal: new AbortController().signal });
    open.push(brokerA);
    const brokerB = await startBroker(b.runId, { runRoot: b.runRoot, dir: b.dir, log: () => {}, signal: new AbortController().signal });
    open.push(brokerB);
    const tokenA = readFileSync(join(a.runRoot, 'ctl', 'broker.token'), 'utf8').trim();
    const tokenB = readFileSync(join(b.runRoot, 'ctl', 'broker.token'), 'utf8').trim();
    assert.equal(statSync(join(a.runRoot, 'ctl', 'broker.token')).mode & 0o777, 0o400);
    assert.notEqual(tokenA, tokenB);

    assert.equal((await post(brokerA.port, '/run', { command: 'true' })).status, 401);
    assert.equal((await post(brokerA.port, '/run', { command: 'true' }, { authorization: `Bearer ${tokenB}` })).status, 401);
    assert.equal((await post(brokerA.port, '/run', { command: 'true' }, { authorization: 'Bearer ' })).status, 401);
    assert.ok(logA.some((l) => l.kind === 'refused' && /token/.test(l.text)));

    const ok = await post(brokerA.port, '/run', { command: 'echo hi', timeoutMs: 5000 }, { authorization: `Bearer ${tokenA}` });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).stdout, 'hi\n');
    const refused = await post(brokerA.port, '/run', { command: 'gh pr merge 1' }, { authorization: `Bearer ${tokenA}` });
    assert.equal(refused.status, 200);
    assert.ok(JSON.parse(refused.body).refused);
  });

  test('the broker registers its port and writes it to broker.json', async () => {
    const a = makeRun('run-port');
    const broker = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: () => {}, signal: new AbortController().signal });
    open.push(broker);
    assert.ok(liveRunPorts().includes(broker.port));
    assert.equal(JSON.parse(readFileSync(join(a.runRoot, 'ctl', 'broker.json'), 'utf8')).port, broker.port);
    await broker.close();
    open.splice(open.indexOf(broker), 1);
    assert.ok(!liveRunPorts().includes(broker.port));
  });

  test('the token is on no argv', { skip: outsideToolSandbox(NEEDS.ps) }, async () => {
    const a = makeRun('run-argv');
    const broker = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: () => {}, signal: new AbortController().signal });
    open.push(broker);
    const token = readFileSync(join(a.runRoot, 'ctl', 'broker.token'), 'utf8').trim();
    const server = brokerMcpServer(a.runRoot);
    for (const arg of [server.command, ...server.args]) assert.ok(!arg.includes(token));
    const child = spawn(server.command, server.args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
    children.push(child);
    await new Promise((r) => setTimeout(r, 200));
    const ps = execFileSync('/bin/ps', ['-ww', '-o', 'args=', '-p', String(child.pid)], { encoding: 'utf8' });
    assert.match(ps, /broker-mcp\.mjs/);
    assert.ok(!ps.includes(token));
  });

  test('the MCP server lists one tool and forwards a call', async () => {
    const a = makeRun('run-mcp');
    const broker = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: () => {}, signal: new AbortController().signal });
    open.push(broker);
    const server = brokerMcpServer(a.runRoot);
    const child = spawn(server.command, server.args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
    children.push(child);
    let buf = '';
    const waiting = new Map<number, (v: unknown) => void>();
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as { id: number };
        waiting.get(msg.id)?.(msg);
      }
    });
    const rpc = (id: number, method: string, params: unknown = {}) =>
      new Promise<any>((resolve) => {
        waiting.set(id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'palimpsest');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await rpc(2, 'tools/list');
    assert.equal(list.result.tools.length, 1);
    assert.equal(list.result.tools[0].name, 'run');
    assert.equal(list.result.tools[0].description, 'Run a shell command in the repository. The city refuses pushes, credentials and anything outside the repository.');
    const call = await rpc(3, 'tools/call', { name: 'run', arguments: { command: 'echo forwarded; pwd' } });
    assert.equal(call.result.isError, false);
    assert.match(call.result.content[0].text, /forwarded/);
    assert.match(call.result.content[0].text, /exit code 0/);
    const refused = await rpc(4, 'tools/call', { name: 'run', arguments: { command: 'git push origin main' } });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /refused/i);
    const unknown = await rpc(5, 'tools/call', { name: 'other', arguments: {} });
    assert.ok(unknown.error || unknown.result.isError);
  });
});

describe('under the tool profile', () => {
  const skip = process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') ? 'sandbox-exec is missing' : outsideToolSandbox(NEEDS.nestedSandbox);

  test('commands and file tools run under the sandbox, and what the guard misses the sandbox still refuses', { skip }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-sandboxed');
    const log: RunLogLine[] = [];
    const ok = await execTool({ ...base(run, log), command: 'echo hi; cat src/a.ts', timeoutMs: 20_000 });
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /export const a/);
    assert.ok(readFileSync(join(run.runRoot, 'ctl', 'tool.sb'), 'utf8').includes('(deny default)'));

    // The guard does not see through a variable in a redirect target; the sandbox refuses the write.
    const before = readFileSync(join(run.dir, '.git', 'config'), 'utf8');
    const sneaky = await execTool({ ...base(run, log), command: 'p=.gi; echo "[core] hooksPath=/tmp" > ${p}t/config', timeoutMs: 20_000 });
    assert.equal(sneaky.refused, null);
    assert.notEqual(sneaky.code, 0);
    assert.equal(readFileSync(join(run.dir, '.git', 'config'), 'utf8'), before);

    // A file outside the run root (the temp stand-in for hosts.yml) is unreadable to a command.
    const standIn = join(tempDir, 'home', '.config', 'gh', 'hosts.yml');
    const leak = await execTool({ ...base(run, log), command: `cat ${standIn.replace('/.config/gh/', '/.config/x/../gh/')}`, timeoutMs: 20_000 });
    assert.equal(leak.refused, null);
    assert.notEqual(leak.code, 0);
    assert.doesNotMatch(leak.stdout, /stand-in/);

    const w = await execFileTool({ ...base(run, log), op: 'write', args: { path: 'src/b.ts', content: 'export const b = 1;\n' } });
    assert.equal(w.refused, null, w.stderr);
    assert.equal(readFileSync(join(run.dir, 'src', 'b.ts'), 'utf8'), 'export const b = 1;\n');
    symlinkSync(standIn, join(run.dir, 'hosts.yml'));
    const r = await execFileTool({ ...base(run, log), op: 'read', args: { path: 'hosts.yml' } });
    assert.ok(r.refused);
    assert.doesNotMatch(r.stdout, /stand-in/);
  });
});

/** A sleep working in `cwd` whose parent has exited (as a daemon's would be), so it is no descendant of this process. */
const orphans: number[] = [];
/** A process whose parent has exited (as a daemon's would be), working in `cwd`, so it is no descendant of this process. */
function orphanIn(cwd: string, argv: string[] = ['/bin/sleep', '30']): number {
  const quoted = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
  const out = execFileSync('/bin/sh', ['-c', `cd "$1" || exit 1; ${quoted} </dev/null >/dev/null 2>&1 & echo $!`, 'sh', cwd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  const pid = Number(out.trim());
  orphans.push(pid);
  return pid;
}

/** Polls `check` every 50 ms until it holds or `ms` pass; whether it held. */
async function until(check: () => boolean, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (check()) return true;
    if (Date.now() >= end) return false;
    await new Promise((res) => setTimeout(res, 50));
  }
}

/** What `ps` says `pid` runs now, or null when it is gone or a zombie. */
function psOf(pid: number): string | null {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'stat=,command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
    const m = /^(\S+)\s+(.*)$/.exec(out);
    return m && !m[1].startsWith('Z') ? m[2] : null;
  } catch {
    return null;
  }
}

/** Waits (generously) until `pid` has exec-ed `exe`: a sandbox-exec wrapper has applied its profile by then. */
async function execed(pid: number, exe: string): Promise<void> {
  assert.ok(await until(() => (psOf(pid) ?? '').startsWith(exe)), `${pid} never became ${exe}: ${psOf(pid)}`);
}

/** Waits (generously) until `pid` is gone, and says whether it went. */
function gone(pid: number): Promise<boolean> {
  return until(() => psOf(pid) === null);
}

/** Shell that waits until `file` is written (up to two minutes), so a command ends only once its daemon has said who it is. */
const awaitFile = (file: string) => `i=0; while [ ! -s ${file} ] && [ $i -lt 1200 ]; do sleep 0.1; i=$((i+1)); done`;

/** argv run under `run`'s own tool profile. */
function underProfile(run: { runRoot: string }, argv: string[]): string[] {
  return wrap(argv, 'tool', { runRoot: run.runRoot, home: join(tempDir, 'home'), dataHome: join(tempDir, 'data'), enginePort: 9, proxyPort: 9, toolchains: [], otherPorts: [] });
}

afterEach(() => {
  for (const pid of orphans.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already reaped
    }
  }
});

const noSandbox = process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') || !existsSync('/usr/bin/cc') ? 'sandbox-exec or cc is missing' : outsideToolSandbox(NEEDS.nestedSandbox);

describe('the reaper', () => {
  // The daemon writes its pid, then waits for the test's `go` file before it
  // writes: the reap may take as long as the machine makes it, and the test
  // decides when a surviving daemon would write, so nothing races a clock.
  const daemon = (dir: string, name: string, clearEnv = false) =>
    `${clearEnv ? 'env -i ' : ''}perl -e 'use POSIX; exit if fork; POSIX::setsid(); exit if fork; open(P, ">", "${name}.pid"); print P $$; close P; for (1..1200) { last if -e "${join(dir, 'go')}"; select(undef, undef, undef, 0.1) } open(F, ">>", "${name}"); print F "alive\\n"; close F'; ${awaitFile(`${name}.pid`)}; echo started`;

  test('a fork and setsid daemon is gone after execTool returns and never writes', { skip: noSandbox }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-daemon');
    const r = await execTool({ ...base(run, []), command: daemon(run.dir, 'escaped.txt'), timeoutMs: 120_000 });
    assert.equal(r.code, 0, r.stderr);
    const r2 = await execTool({ ...base(run, []), command: daemon(run.dir, 'escaped-noenv.txt', true), timeoutMs: 120_000 });
    assert.equal(r2.code, 0, r2.stderr);
    for (const name of ['escaped.txt', 'escaped-noenv.txt']) {
      const pid = Number(readFileSync(join(run.dir, `${name}.pid`), 'utf8'));
      assert.ok(pid > 1, `${name}: the daemon never said its pid`);
      assert.ok(await gone(pid), `${name}: the daemon outlived its command`);
    }
    writeFileSync(join(run.dir, 'go'), '');
    assert.ok(!existsSync(join(run.dir, 'escaped.txt')), 'the daemon outlived its command');
    assert.ok(!existsSync(join(run.dir, 'escaped-noenv.txt')), 'the env-cleared daemon outlived its command');
    assert.deepEqual(await reapRun(run.runRoot), []);
  });

  test('the reaper never touches a process outside the run root, a protected one or a non-member in the run root', { skip: noSandbox }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-protect');
    const outside = spawn('/bin/sleep', ['30'], { cwd: tempDir, stdio: 'ignore' }) as unknown as ChildProcessWithoutNullStreams;
    children.push(outside);
    const keptArgv = underProfile(run, ['/bin/sleep', '30']);
    const kept = spawn(keptArgv[0], keptArgv.slice(1), { cwd: run.dir, stdio: 'ignore' }) as unknown as ChildProcessWithoutNullStreams;
    children.push(kept);
    protectPids(run.runRoot, [kept.pid as number]);
    // Not sandboxed, working in the run root, no terminal, no parent here: the old cwd rule would have killed it.
    const nonMember = orphanIn(run.dir);
    const inside = orphanIn('/', underProfile(run, ['/bin/sleep', '30']));
    for (const pid of [kept.pid as number, nonMember, inside]) await execed(pid, '/bin/sleep');
    const killed = await reapRun(run.runRoot);
    assert.ok(killed.includes(inside), `the member was not reaped: ${killed}`);
    for (const pid of [outside.pid as number, kept.pid as number, nonMember, process.pid]) {
      assert.ok(!killed.includes(pid), `${pid} was signalled`);
      assert.doesNotThrow(() => process.kill(pid, 0));
    }
    protectPids(run.runRoot, []);
  });

  test('a command that times out leaves no process alive, even one that keeps forking, and the next tool turn is quiet', { skip: noSandbox }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-chain');
    // A process that ignores SIGTERM and forks and lets its parent exit every 50 ms (as a test runner shutting down
    // its workers slowly might), so no pid lives long enough for a pid-by-pid reap to catch it; it holds none of the
    // command's pipes, and it gives up by itself after a minute so a failing test leaves nothing behind for long.
    const chain = `perl -e '$SIG{TERM} = "IGNORE"; for (1..1200) { exit if fork; open(P, ">", "chain.pid"); print P $$; close P; select(undef, undef, undef, 0.05) }' </dev/null >/dev/null 2>&1 & sleep 30`;
    const pidFile = join(run.dir, 'chain.pid');
    try {
      const r = await execTool({ ...base(run, []), command: chain, timeoutMs: 2000 });
      assert.equal(r.code, null);
      assert.match(r.stderr, /stopped at its time limit of 2 seconds/);
      const last = readFileSync(pidFile, 'utf8');
      await new Promise((res) => setTimeout(res, 500));
      assert.equal(readFileSync(pidFile, 'utf8'), last, 'the chain still forks after execTool returned');
      assert.equal(psOf(Number(last)), null, 'the chain outlived its command');
      // The next tool turn's check finds nothing to kill and nothing it cannot.
      assert.deepEqual(await runQuiet(run.runRoot), []);
    } finally {
      try {
        const pid = Number(readFileSync(pidFile, 'utf8'));
        const pgid = Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
        if (pgid > 1) process.kill(-pgid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  });

  test('runQuiet reaps and then confirms nothing is left', { skip: noSandbox }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-quiet');
    const inside = orphanIn('/', underProfile(run, ['/bin/sleep', '30']));
    await execed(inside, '/bin/sleep');
    await runQuiet(run.runRoot);
    assert.ok(await gone(inside), 'the member outlived runQuiet');
  });

  test('the broker refuses a fifth concurrent call on one run', async () => {
    const a = makeRun('run-busy');
    const broker = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: () => {}, signal: new AbortController().signal });
    open.push(broker);
    const token = readFileSync(join(a.runRoot, 'ctl', 'broker.token'), 'utf8').trim();
    const calls = Array.from({ length: 5 }, () => post(broker.port, '/run', { command: 'sleep 1', timeoutMs: 5000 }, { authorization: `Bearer ${token}` }));
    const statuses = (await Promise.all(calls)).map((c) => c.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 200, 429]);
  });
});

describe('the agent\'s commands when its pass ends', () => {
  /** Waits until `file` exists. */
  async function until(file: string, ms = 10_000): Promise<void> {
    const t0 = Date.now();
    while (!existsSync(file)) {
      if (Date.now() - t0 > ms) throw new Error(`${file} never appeared`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  // A test suite the agent started that keeps writing under the run's TMPDIR after its pass was capped.
  const WRITER = 'while :; do date +%s%N > "$TMPDIR/beat"; sleep 0.05; done';

  test('stopCommands ends a command still running and returns only once nothing of it writes', async () => {
    const a = makeRun('run-stop');
    const broker = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: () => {}, signal: new AbortController().signal });
    open.push(broker);
    const token = readFileSync(join(a.runRoot, 'ctl', 'broker.token'), 'utf8').trim();
    const reply = post(broker.port, '/run', { command: WRITER, timeoutMs: 60_000 }, { authorization: `Bearer ${token}` });
    const beat = join(a.runRoot, 'tmp', 'beat');
    await until(beat);
    const started = Date.now();
    assert.equal(await broker.stopCommands(), 1);
    assert.ok(Date.now() - started < 6000, 'stopCommands outlived the command');
    const r = await reply;
    assert.equal(r.status, 200);
    assert.match(JSON.parse(r.body).stderr, /aborted/);
    const last = readFileSync(beat, 'utf8');
    await new Promise((res) => setTimeout(res, 400));
    assert.equal(readFileSync(beat, 'utf8'), last, 'the command still wrote after stopCommands returned');
    // The broker still serves the next pass.
    const next = await post(broker.port, '/run', { command: 'echo again', timeoutMs: 5000 }, { authorization: `Bearer ${token}` });
    assert.equal(JSON.parse(next.body).stdout, 'again\n');
    assert.equal(await broker.stopCommands(), 0);
  });

  test('closing the broker stops its commands before it returns', async () => {
    const a = makeRun('run-close');
    const broker = await startBroker(a.runId, { runRoot: a.runRoot, dir: a.dir, log: () => {}, signal: new AbortController().signal });
    const token = readFileSync(join(a.runRoot, 'ctl', 'broker.token'), 'utf8').trim();
    post(broker.port, '/run', { command: WRITER, timeoutMs: 60_000 }, { authorization: `Bearer ${token}` }).catch(() => {});
    const beat = join(a.runRoot, 'tmp', 'beat');
    await until(beat);
    await broker.close();
    const last = readFileSync(beat, 'utf8');
    await new Promise((res) => setTimeout(res, 400));
    assert.equal(readFileSync(beat, 'utf8'), last, 'the command still wrote after close returned');
  });
});

describe('the reaper by sandbox membership', () => {
  const skip = process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') || !existsSync('/usr/bin/cc') ? 'sandbox-exec or cc is missing' : outsideToolSandbox(NEEDS.nestedSandbox);

  // As above: each daemon writes its pid, then waits for the test's `go` file before it writes.
  const escaper = (dir: string, target: string) => {
    const inner = `use POSIX; exit if fork; POSIX::setsid(); exit if fork; chdir("/"); open(P, ">", "${target}.pid"); print P $$; close P; exec("/bin/sh", "-c", "i=0; while [ ! -e ${join(dir, 'go')} ] && [ \\$i -lt 1200 ]; do sleep 0.1; i=\\$((i+1)); done; echo alive >> ${target}")`;
    return `env -i /usr/bin/perl -e '${inner}'; ${awaitFile(`${target}.pid`)}`;
  };

  /** The daemon behind `target` is gone, and once told to go it writes nothing. */
  async function neverWrites(dir: string, target: string): Promise<void> {
    const pid = Number(readFileSync(`${target}.pid`, 'utf8'));
    assert.ok(pid > 1, 'the daemon never said its pid');
    assert.ok(await gone(pid), 'the daemon outlived its command');
    writeFileSync(join(dir, 'go'), '');
    assert.ok(!existsSync(target), 'the daemon outlived its command');
  }

  test('an env-cleared daemon that leaves for / and execs /bin/sh is killed and never writes', { skip }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-esc2');
    const target = join(run.dir, 'esc2.txt');
    const r = await execTool({ ...base(run, []), command: `${escaper(run.dir, target)}; echo started`, timeoutMs: 120_000 });
    assert.equal(r.code, 0, r.stderr);
    await neverWrites(run.dir, target);
  });

  test('a daemon that first swaps the run tmp for a symlink is still killed', { skip }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const run = makeRun('run-esc4');
    const target = join(run.dir, 'esc4.txt');
    const r = await execTool({ ...base(run, []), command: `/bin/mv ../tmp ./oldtmp && /bin/ln -s /usr ../tmp && ${escaper(run.dir, target)}; echo started`, timeoutMs: 120_000 });
    assert.equal(r.refused, null);
    assert.equal(r.code, 0, r.stderr);
    await neverWrites(run.dir, target);
  });

  test("a sandboxed process of a different run root is never killed, and its own run's reap finds it", { skip }, async () => {
    process.env.PALIMPSEST_SANDBOX = 'on';
    const a = makeRun('run-member-a');
    const b = makeRun('run-member-b');
    const argv = wrap(['/bin/sleep', '30'], 'tool', { runRoot: b.runRoot, home: join(tempDir, 'home'), dataHome: join(tempDir, 'data'), enginePort: 9, proxyPort: 9, toolchains: [], otherPorts: [] });
    // No markers, cwd outside both run roots: only its sandbox ties it to run b.
    const child = spawn('/usr/bin/env', ['-i', ...argv], { cwd: '/', stdio: 'ignore', detached: true }) as unknown as ChildProcessWithoutNullStreams;
    children.push(child);
    await execed(child.pid as number, '/bin/sleep');
    const killedA = await reapRun(a.runRoot);
    assert.ok(!killedA.includes(child.pid as number));
    assert.doesNotThrow(() => process.kill(child.pid as number, 0));
    const killedB = await reapRun(b.runRoot);
    assert.ok(killedB.includes(child.pid as number), `run b's reap missed it: ${killedB}`);
  });
});

describe('the sandbox check helper', () => {
  test('is built fresh by this process, owned by the user and writable by no one else', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/cc') ? 'cc is missing' : false }, async () => {
    const { sandboxCheckBin } = await import('../engine/market/sandbox-check.js');
    const bin = await sandboxCheckBin();
    assert.ok(bin);
    const st = statSync(bin as string);
    assert.equal(st.uid, process.getuid?.());
    assert.equal(st.mode & 0o022, 0);
    assert.ok(bin!.includes(`-${process.pid}-`), 'the helper path is not this process\'s own build');
  });
});

describe('the runs directory', () => {
  test('carries .metadata_never_index so Spotlight never indexes a run', async () => {
    const { paths } = await import('../engine/home.js');
    assert.ok(existsSync(join(paths().runs, '.metadata_never_index')));
  });
});

describe("the engine's own processes", () => {
  test('the reaper spares an engine child working in the run dir, such as its git', async () => {
    const run = makeRun('run-engine-git');
    const git = spawn('/bin/sleep', ['30'], { cwd: run.dir, stdio: 'ignore', detached: true, env: { HOME: join(run.runRoot, 'ctl', 'git-home') } }) as unknown as ChildProcessWithoutNullStreams;
    children.push(git);
    await new Promise((res) => setTimeout(res, 200));
    const killed = await reapRun(run.runRoot);
    assert.ok(!killed.includes(git.pid as number));
    assert.doesNotThrow(() => process.kill(git.pid as number, 0));
  });

  test("the engine's git does not carry the run's HOME marker", async () => {
    const { engineGitEnvFor } = await import('../engine/market/worktree.js');
    const run = makeRun('run-git-env');
    const env = engineGitEnvFor(run.runRoot);
    assert.notEqual(env.HOME, join(run.runRoot, 'home'));
    assert.ok(!(env.TMPDIR ?? '').startsWith(join(run.runRoot, 'tmp')));
  });
});
