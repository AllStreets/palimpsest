/**
 * The claude -p backend (Task 9). No test runs the real claude: a fake
 * spawner replays recorded stream-json lines (test safety rule 4), and the
 * claude binary named in the argv is a stub that is never executed.
 */
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { realSpawner, setSpawner, type SpawnLine, type SpawnOpts, type Spawned } from '../engine/exec.js';
import { CLI_DISALLOWED_TOOLS, CLI_PERMISSIONS_DENY } from '../engine/market/guard.js';
import { BUILTIN_PLUGINS, CALL_DENY, REVIEW_READ_MAX_MS, REVIEW_READ_MAX_TURNS, CLAUDE_SANDBOX, HOOK_MATCHER, KILL_AFTER_MS, claudeProvider, readingFromRateLimit, type ClaudeOptions } from '../engine/market/claude.js';
import { spentOn, type AuditInput, type CompleteInput, type RunLogLine, type WorkInput } from '../engine/market/provider.js';
import { providerFor } from '../engine/market/providers.js';
import { startEgress } from '../engine/market/egress.js';
import { entries } from '../engine/ledger.js';
import { protectedPidsOf } from '../engine/market/reaper.js';
import { AUDIT_SCHEMA } from '../engine/audit/schema.js';
import { SANDBOX_EXEC } from '../engine/market/sandbox.js';
import { AUTH_FAILED, claudeAuthHold, noteAuthFailure, resetClaudeAuth } from '../engine/market/claude-auth.js';
import { weightedTokens, claudeCredits } from '../shared/credits.js';
import type { Agent, Job, Repo, RunProgress, UsageReading } from '../shared/types.js';

const ENV_KEYS = ['PALIMPSEST_HOME', 'PALIMPSEST_SANDBOX', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK'];
let previousEnv: Record<string, string | undefined>;
let tempDir: string;
let claudeBin: string;

beforeEach(() => {
  previousEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'palimpsest-claude-test-')));
  process.env.PALIMPSEST_HOME = join(tempDir, 'data');
  delete process.env.PALIMPSEST_SANDBOX;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-never-used';
  process.env.ANTHROPIC_AUTH_TOKEN = 'auth-test-never-used';
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
  process.env.CLAUDE_CODE_USE_BEDROCK = '1';
  mkdirSync(join(tempDir, 'bin'), { recursive: true });
  claudeBin = join(tempDir, 'bin', 'claude');
  writeFileSync(claudeBin, '#!/bin/sh\nexit 1\n');
  chmodSync(claudeBin, 0o755);
  resetClaudeAuth();
});

afterEach(() => {
  setSpawner(realSpawner);
  resetClaudeAuth();
  for (const k of ENV_KEYS) {
    if (previousEnv[k] === undefined) delete process.env[k];
    else process.env[k] = previousEnv[k];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* Recorded stream-json                                                */
/* ------------------------------------------------------------------ */

const WORK_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'mcp__palimpsest__run'];

function init(over: Record<string, unknown> = {}) {
  return {
    type: 'system',
    subtype: 'init',
    cwd: '/x',
    session_id: 's-1',
    tools: WORK_TOOLS,
    mcp_servers: [{ name: 'palimpsest', status: 'connected' }],
    model: 'claude-sonnet-4-5',
    permissionMode: 'dontAsk',
    apiKeySource: 'none',
    plugins: [],
    ...over,
  };
}

function assistant(id: string, content: unknown[], usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) {
  return { type: 'assistant', message: { id, role: 'assistant', model: 'claude-sonnet-4-5', content, usage }, session_id: 's-1' };
}

function toolUse(id: string, name: string, input: Record<string, unknown>) {
  return { type: 'tool_use', id, name, input };
}

function toolResult(id: string, text: string, isError = false) {
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] }, session_id: 's-1' };
}

function result(over: Record<string, unknown> = {}) {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 4200,
    num_turns: 3,
    result: 'Added the changelog.',
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 400 },
    ...over,
  };
}

/** A recorded happy work run: init, an edit, a refused command, a run, the result. */
function happyWork(): unknown[] {
  return [
    init(),
    assistant('m1', [{ type: 'text', text: 'I will add the changelog.' }, toolUse('t1', 'Write', { file_path: 'docs/CHANGELOG.md', content: '# Changelog\n' })]),
    toolResult('t1', 'File created successfully'),
    assistant('m2', [toolUse('t2', 'mcp__palimpsest__run', { command: 'git push origin main' })]),
    toolResult('t2', 'Refused by the city: git push is never allowed', true),
    assistant('m3', [toolUse('t3', 'Edit', { file_path: '/Users/x/.claude/settings.json', old_string: 'a', new_string: 'b' })]),
    toolResult('t3', 'PreToolUse:Edit hook error: Palimpsest refused this call: outside the run dir', true),
    assistant('m4', [{ type: 'text', text: 'Done.' }]),
    result(),
  ];
}

/* ------------------------------------------------------------------ */
/* The fake spawner                                                    */
/* ------------------------------------------------------------------ */

interface Call {
  cmd: string;
  args: string[];
  opts: SpawnOpts;
  kills: string[];
  /** Control files as they were when claude started. */
  seen: Record<string, string | null>;
  cwdExisted: boolean;
}

/**
 * Replays `events` (objects become JSON lines, strings go out verbatim).
 * With `hang`, the stream stays open after the last line until killed;
 * `stubborn` ignores SIGTERM and dies only on SIGKILL. `drained` is called
 * once the reader has taken every line (the generator is asked for the next
 * one only after the last was handled).
 */
function fake(events: unknown[], o: { hang?: boolean; stubborn?: boolean; stderr?: string[]; peek?: (call: Call) => void; drained?: () => void } = {}): { calls: Call[] } {
  const calls: Call[] = [];
  setSpawner((cmd, args, opts): Spawned => {
    const call: Call = { cmd, args, opts, kills: [], seen: {}, cwdExisted: !!opts.cwd && existsSync(opts.cwd) };
    const ctlIndex = args.indexOf('--settings');
    if (ctlIndex >= 0) {
      const ctl = join(args[ctlIndex + 1], '..');
      for (const f of ['settings.json', 'mcp.json', 'persona.md', 'cli.sb', 'egress.json']) {
        call.seen[f] = existsSync(join(ctl, f)) ? readFileSync(join(ctl, f), 'utf8') : null;
      }
    }
    o.peek?.(call);
    calls.push(call);
    let die!: () => void;
    const dead = new Promise<void>((r) => (die = r));
    let finished = false;
    let resolveDone!: (d: { code: number | null; signal: string | null }) => void;
    const done = new Promise<{ code: number | null; signal: string | null }>((r) => (resolveDone = r));
    async function* lines(): AsyncGenerator<SpawnLine> {
      try {
        for (const l of o.stderr ?? []) yield { stream: 'stderr', line: l };
        for (const e of events) {
          if (finished) return;
          yield { stream: 'stdout', line: typeof e === 'string' ? e : JSON.stringify(e) };
          await new Promise((r) => setImmediate(r));
        }
        if (!finished) o.drained?.();
        if (o.hang) await dead;
      } finally {
        finished = true;
        resolveDone({ code: o.hang ? null : 0, signal: o.hang ? 'SIGTERM' : null });
      }
    }
    return {
      pid: 424242,
      lines: lines(),
      kill(sig = 'SIGTERM') {
        call.kills.push(sig);
        if (sig === 'SIGKILL' || !o.stubborn) {
          finished = true;
          die();
        }
      },
      done,
    };
  });
  return { calls };
}

/** claude's own argv inside the sandbox-exec wrapper. */
function claudeArgs(call: Call): string[] {
  const all = [call.cmd, ...call.args];
  const at = all.indexOf(claudeBin);
  assert.ok(at >= 0, `claude binary not in argv: ${all.join(' ')}`);
  return all.slice(at + 1);
}

function flagValue(args: string[], flag: string): string {
  const i = args.indexOf(flag);
  assert.ok(i >= 0, `missing ${flag}`);
  return args[i + 1];
}

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

function makeJob(over: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    repo: 'acme/widgets',
    source: 'issue',
    issue: 7,
    url: null,
    title: 'Add a changelog',
    body: 'Please add `docs/CHANGELOG.md` with a first entry.',
    scope: ['docs/**'],
    acceptance: ['docs/CHANGELOG.md exists'],
    tier: 'normal',
    value: 60,
    status: 'running',
    attempts: 0,
    postedAt: '2026-11-01T00:00:00.000Z',
    bidsCloseAt: null,
    awardedBid: null,
    runId: 'run-1',
    floorId: null,
    closedAt: null,
    excludedFirms: [],
    haltedFrom: null,
    ...over,
  };
}

const agent = { id: 'agent-1', firmId: 'firm-1', name: 'Ada', model: 'claude:sonnet', instructions: 'Keep changes small.', maxTurns: 40 } as unknown as Agent;

/** A run root shaped as the runner leaves it before work(): clone, tmp, ctl, a broker and an egress proxy recorded. */
function makeRun(runId = 'run-1') {
  const runRoot = join(tempDir, 'data', 'runs', runId);
  const dir = join(runRoot, 'repo');
  for (const d of ['repo/.git', 'tmp', 'home', 'cache', 'ctl']) mkdirSync(join(runRoot, d), { recursive: true });
  writeFileSync(join(runRoot, 'ctl', 'broker.json'), JSON.stringify({ port: 50101 }));
  writeFileSync(join(runRoot, 'ctl', 'egress.json'), JSON.stringify({ port: 50102 }));
  writeFileSync(join(runRoot, 'ctl', 'egress.token'), 'egress-token-1');
  return { runId, runRoot, dir };
}

function workInput(over: Partial<WorkInput> = {}) {
  const run = makeRun(over.runId);
  const logs: RunLogLine[] = [];
  const ticks: Partial<RunProgress>[] = [];
  const input: WorkInput = {
    job: makeJob(),
    agent,
    persona: 'Ada is careful and terse.',
    runId: run.runId,
    dir: run.dir,
    branch: 'palimpsest/job-1',
    plan: null,
    examples: [],
    log: (l) => logs.push(l),
    onProgress: (p) => ticks.push(p),
    signal: new AbortController().signal,
    caps: { maxTurns: 40, maxMinutes: 40, maxCredits: 1000 },
    ...over,
  };
  return { input, logs, ticks, run };
}

function provider(over: ClaudeOptions = {}) {
  const quiets: string[] = [];
  const reaps: Array<{ root: string; existed: boolean }> = [];
  const p = claudeProvider({
    claudeBin,
    tokensPerPct: () => 60_000,
    quiet: async (root) => void quiets.push(root),
    reap: async (root) => void reaps.push({ root, existed: existsSync(root) }),
    ...over,
  });
  return { p, quiets, reaps };
}

const onMac = process.platform === 'darwin';

/* ------------------------------------------------------------------ */
/* work()                                                              */
/* ------------------------------------------------------------------ */

describe('work', () => {
  test('argv carries setting sources, strict MCP, the settings file, dontAsk and the tool list, and never --bare', async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const { input, run } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'finished', out.reason ?? '');
    const a = claudeArgs(calls[0]);
    const ctl = join(run.runRoot, 'ctl');
    assert.equal(a[0], '-p');
    assert.equal(flagValue(a, '--model'), 'sonnet');
    assert.equal(flagValue(a, '--output-format'), 'stream-json');
    assert.ok(a.includes('--verbose'));
    assert.ok(a.includes('--no-session-persistence'));
    assert.equal(flagValue(a, '--setting-sources'), '');
    assert.equal(realpathSync(flagValue(a, '--settings')), realpathSync(join(ctl, 'settings.json')));
    assert.ok(a.includes('--strict-mcp-config'));
    assert.equal(realpathSync(flagValue(a, '--mcp-config')), realpathSync(join(ctl, 'mcp.json')));
    assert.equal(flagValue(a, '--permission-mode'), 'dontAsk');
    assert.equal(flagValue(a, '--tools'), 'Read,Edit,Write,Glob,Grep');
    assert.equal(flagValue(a, '--allowedTools'), 'mcp__palimpsest__run');
    const dis = a.indexOf('--disallowedTools');
    assert.deepEqual(a.slice(dis + 1, dis + 1 + CLI_DISALLOWED_TOOLS.length), [...CLI_DISALLOWED_TOOLS]);
    for (const t of ['Bash', 'WebFetch', 'WebSearch', 'Task']) assert.ok(CLI_DISALLOWED_TOOLS.includes(t));
    assert.equal(flagValue(a, '--append-system-prompt').includes('Ada is careful and terse.'), true);
    assert.ok(!a.includes('--bare'));
    assert.ok(![calls[0].cmd, ...calls[0].args].includes('--bare'));
    assert.equal(realpathSync(calls[0].opts.cwd!), realpathSync(run.dir));
    assert.match(calls[0].opts.stdin ?? '', /Add a changelog/);
    assert.match(calls[0].opts.stdin ?? '', /CHANGELOG/);
    // The persona and the MCP config went to ctl before claude started.
    assert.equal(calls[0].seen['persona.md'], 'Ada is careful and terse.');
    const mcp = JSON.parse(calls[0].seen['mcp.json']!);
    assert.deepEqual(Object.keys(mcp.mcpServers), ['palimpsest']);
    assert.equal(mcp.mcpServers.palimpsest.command, process.execPath);
    assert.ok(mcp.mcpServers.palimpsest.args.some((x: string) => x.endsWith('broker-mcp.mjs')));
    assert.ok(!JSON.stringify(mcp).includes('egress-token-1'));
  });

  test('argv is wrapped in the CLI profile', { skip: !onMac && 'sandbox-exec is macOS only' }, async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const { input, run } = workInput();
    await p.work(input);
    const c = calls[0];
    assert.equal(c.cmd, SANDBOX_EXEC);
    assert.equal(c.args[0], '-f');
    assert.equal(realpathSync(c.args[1]), realpathSync(join(run.runRoot, 'ctl', 'cli.sb')));
    assert.equal(c.args[2], claudeBin);
    const profile = c.seen['cli.sb']!;
    assert.match(profile, /Palimpsest cli profile/);
    assert.match(profile, /localhost:50102/); // the run's proxy
    assert.match(profile, /localhost:50101/); // the run's broker
    assert.ok(profile.includes(join(realpathSync(run.runRoot), 'repo')));
  });

  test('the child environment has no API key or auth token', async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const { input, run } = workInput();
    await p.work(input);
    const { opts } = calls[0];
    assert.equal(opts.clearEnv, true);
    const env = opts.env ?? {};
    assert.deepEqual(Object.keys(env).sort(), ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_TMPDIR', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'LOGNAME', 'MCP_TOOL_TIMEOUT', 'NO_PROXY', 'PATH', 'TMPDIR', 'USER'].sort());
    // claude names his login's keychain account by USER (Task 11: without it claude reports Not logged in)
    assert.equal(env.USER, userInfo().username);
    assert.equal(env.LOGNAME, userInfo().username);
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) assert.equal(env[k], undefined, k);
    assert.ok(!Object.values(env).some((v) => v.includes('sk-ant-test') || v.includes('auth-test')));
    // The longest command (15 minutes) plus room for the broker to stop it and answer.
    assert.equal(env.MCP_TOOL_TIMEOUT, '1020000');
    assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
    assert.equal(env.NO_PROXY, '127.0.0.1,localhost');
    // claude has its own temp dir, ctmp, which no tool child can write (Task 11)
    assert.equal(realpathSync(env.TMPDIR), realpathSync(join(run.runRoot, 'ctmp')));
    assert.equal(realpathSync(env.CLAUDE_CODE_TMPDIR), realpathSync(join(run.runRoot, 'ctmp')));
    assert.match(env.HTTPS_PROXY, /^http:\/\/palimpsest:egress-token-1@127\.0\.0\.1:50102$/);
    assert.equal(env.HTTP_PROXY, env.HTTPS_PROXY);
  });

  test('init with apiKeySource other than none crashes the run before any tool runs', async () => {
    const events = [init({ apiKeySource: 'ANTHROPIC_API_KEY' }), assistant('m1', [toolUse('t1', 'Write', { file_path: 'x.md', content: 'x' })]), toolResult('t1', 'ok'), result()];
    const { calls } = fake(events, { hang: true });
    const { p, quiets } = provider();
    const { input, ticks } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.equal(out.reason, 'claude would bill an API key');
    assert.ok(calls[0].kills.includes('SIGTERM'));
    assert.ok(!ticks.some((t) => (t.toolCalls ?? 0) > 0), 'no tool call was counted');
    assert.equal(quiets.length, 1, 'only the quiet check before claude started');
  });

  test('init listing Bash or a foreign MCP server crashes the run', async () => {
    for (const bad of [{ tools: [...WORK_TOOLS, 'Bash'] }, { mcp_servers: [{ name: 'palimpsest', status: 'connected' }, { name: 'his-github', status: 'connected' }] }]) {
      const { calls } = fake([init(bad), ...happyWork().slice(1)], { hang: true });
      const { p } = provider();
      const { input } = workInput({ runId: `run-${calls.length}-${Object.keys(bad)[0]}` });
      const out = await p.work(input);
      assert.equal(out.ended, 'crashed');
      assert.equal(out.reason, 'unexpected tools');
      assert.ok(calls[0].kills.includes('SIGTERM'));
    }
  });

  test('the settings file hooks every file tool and the run tool', async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const { input, run } = workInput();
    await p.work(input);
    const settings = JSON.parse(calls[0].seen['settings.json']!);
    assert.deepEqual(Object.keys(settings).sort(), ['enabledPlugins', 'hooks', 'permissions', 'sandbox']);
    // Claude Code's built-in plugins are switched off, so init lists no plugins (Task 11 smoke run)
    assert.deepEqual(settings.enabledPlugins, Object.fromEntries(BUILTIN_PLUGINS.map((n) => [`${n}@builtin`, false])));
    assert.ok(BUILTIN_PLUGINS.includes('cc-plugin-agents-md') && BUILTIN_PLUGINS.includes('cc-plugin-privacy') && BUILTIN_PLUGINS.includes('cc-plugin-plugin-authoring'));
    assert.deepEqual(Object.keys(settings.hooks), ['PreToolUse']);
    const [entry] = settings.hooks.PreToolUse;
    assert.equal(entry.matcher, HOOK_MATCHER);
    assert.equal(HOOK_MATCHER, 'Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep|mcp__palimpsest__run');
    assert.equal(entry.hooks.length, 1);
    assert.equal(entry.hooks[0].type, 'command');
    const cmd: string = entry.hooks[0].command;
    assert.ok(cmd.includes(process.execPath));
    assert.ok(cmd.includes('guard-hook.mjs'));
    assert.ok(cmd.includes(realpathSync(run.dir)) || cmd.includes(run.dir));
    assert.deepEqual(settings.permissions.allow, ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'mcp__palimpsest__run']);
    assert.deepEqual(settings.permissions.deny, [...CLI_PERMISSIONS_DENY]);
    for (const t of ['Bash', 'WebFetch', 'WebSearch', 'Task', 'Agent']) assert.ok(settings.permissions.deny.includes(t), t);
  });

  test('work asks claude for its hook events, so the run log shows every hook decision (Task 11)', async () => {
    const { calls } = fake(happyWork());
    const { input } = workInput();
    await provider().p.work(input);
    assert.ok(claudeArgs(calls[0]).includes('--include-hook-events'));
  });

  test("work settings turn on Claude Code's own sandbox as a fourth layer, unless told not to (ruling 19, Task 11)", async () => {
    const nested = { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false };
    assert.deepEqual(CLAUDE_SANDBOX, nested);
    const on = fake(happyWork());
    await provider().p.work(workInput().input);
    const settings = JSON.parse(on.calls[0].seen['settings.json']!);
    assert.deepEqual(settings.sandbox, nested);
    assert.equal(settings.hooks.PreToolUse[0].matcher, HOOK_MATCHER);
    const off = fake(happyWork());
    await provider({ nestedSandbox: false }).p.work(workInput({ runId: 'run-2' }).input);
    assert.equal(JSON.parse(off.calls[0].seen['settings.json']!).sandbox, undefined);
  });

  test('a login refused because a refresh host is not allowed ends crashed, spends no attempt and leaves a ledger note (Task 11 minors)', async () => {
    const { input, run } = workInput();
    const egressLog: RunLogLine[] = [];
    const egress = await startEgress(run.runId, (l) => egressLog.push(l));
    try {
      egress.setStage('working', ['api.anthropic.com']);
      // claude tries to refresh his login at a host the run does not allow
      const status = await new Promise<number>((resolve) => {
        const req = httpRequest({ host: '127.0.0.1', port: egress.port, method: 'CONNECT', path: 'platform.claude.com:443', headers: { 'proxy-authorization': `Basic ${Buffer.from(`palimpsest:${egress.token}`).toString('base64')}` } });
        req.on('connect', (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 0);
        });
        req.on('response', (res) => resolve(res.statusCode ?? 0));
        req.on('error', () => resolve(0));
        req.end();
      });
      assert.equal(status, 403);
      fake([init(), assistant('m1', [{ type: 'text', text: 'Not logged in · Please run /login' }]), result({ is_error: true, result: 'Not logged in · Please run /login' })]);
      const out = await provider().p.work(input);
      assert.equal(out.ended, 'crashed');
      assert.equal(out.reason, 'login refresh host refused: platform.claude.com');
      assert.equal(out.spendsAttempt, false);
      const notes = entries().filter((e) => e.kind === 'run.note');
      assert.equal(notes.length, 1);
      assert.deepEqual(notes[0].data, { runId: run.runId, note: 'login refresh host refused: platform.claude.com' });
    } finally {
      await egress.close();
    }
  });

  /** run-07818832c569 (Dec 2): its OAuth token expired mid-session; the stream as claude 2.1 wrote it. */
  function expiredLogin(): unknown[] {
    const text = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.';
    return [
      init(),
      assistant('m1', [toolUse('t1', 'Read', { file_path: 'smadp/autopilot/planners/triage_order.py' })]),
      toolResult('t1', '1\t"""Shared triage-urgency helper"""'),
      assistant('m2', [{ type: 'text', text: 'Need a valid profile dict.' }]),
      { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 511, error_status: 401, error: 'authentication_failed', session_id: 's-1', uuid: 'u-r1' },
      { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 1098, error_status: 401, error: 'authentication_failed', session_id: 's-1', uuid: 'u-r2' },
      assistant('m3', [{ type: 'text', text }]),
      result({ subtype: 'success', is_error: true, num_turns: 6, duration_ms: 7583, result: text }),
    ];
  }

  test('a session that cannot sign in is the engine\'s failure: it is stopped at the first 401, spends no attempt, and holds Claude work', async () => {
    const { calls } = fake(expiredLogin());
    const { input, logs } = workInput({ runId: 'run-auth-1' });
    const out = await provider().p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.equal(out.reason, AUTH_FAILED);
    assert.equal(out.spendsAttempt, false);
    assert.equal((out as { authFailed?: boolean }).authFailed, true);
    assert.ok(calls[0].kills.includes('SIGTERM'), 'stopped at the first retry, not left to retry ten times');
    assert.ok(logs.some((l) => l.kind === 'engine' && l.text.includes(AUTH_FAILED)), logs.map((l) => l.text).join('\n'));
    const hold = claudeAuthHold(Date.now());
    assert.ok(hold && !hold.signIn, 'new Claude work waits two minutes');
  });

  test('a result alone that says the login failed is the engine\'s failure too', async () => {
    const lines = expiredLogin().filter((e) => (e as { subtype?: string }).subtype !== 'api_retry');
    fake(lines);
    const out = await provider().p.work(workInput({ runId: 'run-auth-2' }).input);
    assert.equal(out.ended, 'crashed');
    assert.equal(out.reason, AUTH_FAILED);
    assert.equal(out.spendsAttempt, false);
    assert.ok(claudeAuthHold(Date.now()));
  });

  test('a session that signs in and finishes clears the sign-in record', async () => {
    noteAuthFailure(Date.now());
    fake(happyWork());
    const out = await provider().p.work(workInput({ runId: 'run-auth-3' }).input);
    assert.equal(out.ended, 'finished');
    assert.equal(claudeAuthHold(Date.now()), null);
  });

  test('a refused host that is not Anthropic, or a run that finishes, leaves the result as it was', async () => {
    const { input, run } = workInput();
    const egress = await startEgress(run.runId, () => {});
    try {
      egress.setStage('working', ['api.anthropic.com']);
      await new Promise<void>((resolve) => {
        const req = httpRequest({ host: '127.0.0.1', port: egress.port, method: 'CONNECT', path: 'evil.example:443', headers: { 'proxy-authorization': `Basic ${Buffer.from(`palimpsest:${egress.token}`).toString('base64')}` } });
        req.on('connect', (_r, socket) => (socket.destroy(), resolve()));
        req.on('response', () => resolve());
        req.on('error', () => resolve());
        req.end();
      });
      fake(happyWork());
      const out = await provider().p.work(input);
      assert.equal(out.ended, 'finished');
      assert.equal(out.spendsAttempt, undefined);
      assert.deepEqual(entries().filter((e) => e.kind === 'run.note'), []);
    } finally {
      await egress.close();
    }
  });

  test('usage parses from the result line into weighted credits', async () => {
    fake(happyWork());
    const { p } = provider();
    const { input, ticks, logs } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'finished');
    const w = weightedTokens({ input: 1000, output: 200, cacheRead: 5000, cacheCreation: 400 }, 'claude-sonnet-4-5');
    assert.equal(w, 1800);
    assert.equal(out.usage.weightedTokens, w);
    assert.equal(out.usage.credits, claudeCredits(w, 60_000));
    assert.equal(out.usage.usd, 0);
    assert.equal(out.usage.seconds, 4.2);
    assert.equal(out.summary, 'Added the changelog.');
    const last = Object.assign({}, ...ticks) as RunProgress;
    assert.equal(last.toolCalls, 3);
    assert.equal(last.turns, 4);
    assert.equal(last.refusals, 2);
    assert.equal(last.filesChanged, 1);
    assert.equal(last.weightedTokens, w);
    assert.ok(logs.some((l) => l.kind === 'refused' && /git push/.test(l.text)));
    assert.ok(logs.some((l) => l.kind === 'system' && /apiKeySource none/.test(l.text)));
    assert.ok(logs.some((l) => l.kind === 'result'));
  });

  test('a stream without result is crashed and keeps the partial log', async () => {
    const events = [init(), assistant('m1', [{ type: 'text', text: 'Starting the change.' }]), '{"type":"assistant","message":{"id":"m2","content":[{"type":"te'];
    fake(events, { stderr: ['Error: something broke'] });
    const { p } = provider();
    const { input, logs } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.match(out.reason ?? '', /malformed stream-json/);
    assert.ok(logs.some((l) => l.kind === 'assistant' && l.text.includes('Starting the change.')));
    assert.ok(logs.some((l) => l.kind === 'stderr' && l.text.includes('{"type":"assistant"')), 'the truncated line goes to the log as stderr');
    assert.ok(logs.some((l) => l.kind === 'stderr' && l.text.includes('something broke')));
  });

  test('a stream that simply stops after init is crashed for want of a result', async () => {
    fake([init(), assistant('m1', [{ type: 'text', text: 'Starting.' }])]);
    const { p } = provider();
    const { input, logs } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.match(out.reason ?? '', /without a result/);
    assert.ok(logs.some((l) => l.kind === 'assistant' && l.text.includes('Starting.')));
  });

  test('a non-JSON line before init is noise, after init it crashes the run', async () => {
    fake(['claude 2.1.319 starting', ...happyWork()]);
    const { p } = provider();
    const ok = await p.work(workInput().input);
    assert.equal(ok.ended, 'finished', ok.reason ?? '');

    const events = happyWork();
    events.splice(2, 0, 'Segmentation fault: 11');
    const { calls } = fake(events, { hang: true });
    const { input, logs } = workInput({ runId: 'run-2' });
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.equal(out.reason, 'malformed stream-json after init');
    assert.ok(calls[0].kills.includes('SIGTERM'));
    assert.ok(logs.some((l) => l.kind === 'stderr' && l.text.includes('Segmentation fault')));
  });

  test('a work run, which passes no --json-schema, may not list StructuredOutput', async () => {
    const { calls } = fake([init({ tools: [...WORK_TOOLS, 'StructuredOutput'] }), ...happyWork().slice(1)], { hang: true });
    const out = await provider().p.work(workInput({ runId: 'run-structured' }).input);
    assert.ok(!claudeArgs(calls[0]).includes('--json-schema'));
    assert.equal(out.ended, 'crashed');
    assert.equal(out.reason, 'unexpected tools');
    assert.ok(calls[0].kills.includes('SIGTERM'));
  });

  test('a work run may list built-in plugins but not one from elsewhere', async () => {
    const builtin = { name: 'cc-plugin-privacy', path: 'builtin', source: 'cc-plugin-privacy@builtin' };
    fake([init({ plugins: [builtin] }), ...happyWork().slice(1)]);
    const ok = await provider().p.work(workInput({ runId: 'run-builtin' }).input);
    assert.equal(ok.ended, 'finished');
    const { calls } = fake([init({ plugins: [builtin, { name: 'p', path: '/x', source: 'p@local' }] }), ...happyWork().slice(1)], { hang: true });
    const out = await provider().p.work(workInput({ runId: 'run-foreign-plugin' }).input);
    assert.equal(out.ended, 'crashed');
    assert.equal(out.reason, 'unexpected plugins');
    assert.ok(calls[0].kills.includes('SIGTERM'));
  });

  test('init without a tools or mcp_servers list crashes the run', async () => {
    for (const drop of ['tools', 'mcp_servers']) {
      const bad = init();
      delete (bad as Record<string, unknown>)[drop];
      const { calls } = fake([bad, ...happyWork().slice(1)], { hang: true });
      const { p } = provider();
      const out = await p.work(workInput({ runId: `run-no-${drop}` }).input);
      assert.equal(out.ended, 'crashed', drop);
      assert.equal(out.reason, 'unexpected tools');
      assert.ok(calls[0].kills.includes('SIGTERM'));
    }
  });

  test('a callback that throws still kills claude and clears its protection', async () => {
    const { calls } = fake(happyWork(), { hang: true });
    const { p } = provider();
    const { input, run } = workInput({
      onProgress: () => {
        throw new Error('progress sink broke');
      },
    });
    let protectedDuring: number[] = [];
    const log = input.log;
    input.log = (l) => {
      if (l.kind === 'system') protectedDuring = protectedPidsOf(run.runRoot);
      log(l);
    };
    await assert.rejects(p.work(input), /progress sink broke/);
    assert.deepEqual(protectedDuring, [424242], 'claude was protected while it ran');
    assert.ok(calls[0].kills.includes('SIGTERM'), 'claude was killed');
    assert.deepEqual(protectedPidsOf(run.runRoot), [], 'the protection is cleared');
  });

  test('a turn cap kills the group and reports capped', async () => {
    const events = [init(), ...[1, 2, 3, 4].map((n) => assistant(`m${n}`, [{ type: 'text', text: `step ${n}` }]))];
    const { calls } = fake(events, { hang: true });
    const { p } = provider();
    const { input } = workInput({ caps: { maxTurns: 2, maxMinutes: 40, maxCredits: 1000 } });
    const out = await p.work(input);
    assert.equal(out.ended, 'capped');
    assert.match(out.reason ?? '', /turn/);
    assert.equal(calls[0].kills[0], 'SIGTERM');
  });

  test('a credit cap kills the group and reports capped', async () => {
    const big = { input_tokens: 100_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const events = [init(), assistant('m1', [{ type: 'text', text: 'big' }], big)];
    const { calls } = fake(events, { hang: true });
    const { p } = provider();
    const { input } = workInput({ caps: { maxTurns: 40, maxMinutes: 40, maxCredits: 1 } });
    const out = await p.work(input);
    assert.equal(out.ended, 'capped');
    assert.match(out.reason ?? '', /credit/);
    assert.equal(calls[0].kills[0], 'SIGTERM');
  });

  test('abort kills within five seconds', async () => {
    assert.equal(KILL_AFTER_MS, 5000);
    const { calls } = fake([init(), assistant('m1', [{ type: 'text', text: 'working' }])], { hang: true, stubborn: true });
    const { p } = provider({ killAfterMs: 50 });
    const ac = new AbortController();
    const { input } = workInput({ signal: ac.signal });
    const started = Date.now();
    const pending = p.work(input);
    setTimeout(() => ac.abort(), 20);
    const out = await pending;
    assert.equal(out.ended, 'aborted');
    assert.deepEqual(calls[0].kills.slice(0, 2), ['SIGTERM', 'SIGKILL']);
    assert.ok(Date.now() - started < 5000);
  });

  test('an already aborted signal never starts claude', async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const ac = new AbortController();
    ac.abort();
    const { input } = workInput({ signal: ac.signal });
    const out = await p.work(input);
    assert.equal(out.ended, 'aborted');
    assert.equal(calls.length, 0);
  });

  test('the run is quiet before claude starts and before each tool turn', async () => {
    fake(happyWork());
    const { p, quiets } = provider();
    const { input, run } = workInput();
    await p.work(input);
    // once before the start, once per assistant message carrying tool_use (three)
    assert.equal(quiets.length, 4);
    assert.ok(quiets.every((r) => realpathSync(r) === realpathSync(run.runRoot)));
  });

  test('a run that cannot be made quiet crashes', async () => {
    const { calls } = fake(happyWork(), { hang: true });
    let n = 0;
    const { p } = provider({
      quiet: async () => {
        n += 1;
        if (n > 1) throw new Error('run processes still alive: 77');
      },
    });
    const { input } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.match(out.reason ?? '', /still alive/);
    assert.ok(calls[0].kills.includes('SIGTERM'));
    // A process the reaper cannot clear is the engine's failure, never the firm's: no attempt spent.
    assert.equal(out.spendsAttempt, false);
  });

  test('a leftover process found before a tool turn is reaped with a note, and the run goes on', async () => {
    fake(happyWork());
    let n = 0;
    const { p } = provider({
      quiet: async () => {
        n += 1;
        return n === 2 ? [4242, 4243] : [];
      },
    });
    const { input, logs } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'finished');
    assert.ok(
      logs.some((l) => l.kind === 'engine' && /left running/.test(l.text) && /4242, 4243/.test(l.text) && /tool turn/.test(l.text)),
      logs.map((l) => l.text).join('\n'),
    );
  });

  test('a run that cannot be made quiet before claude starts is the engine\'s failure', async () => {
    fake(happyWork());
    const { p } = provider({
      quiet: async () => {
        throw new Error('run processes still alive: 77');
      },
    });
    const { input } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.equal(out.spendsAttempt, false);
  });

  test('a run without its broker or proxy crashes before claude starts', async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const { input, run } = workInput();
    rmSync(join(run.runRoot, 'ctl', 'broker.json'));
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.match(out.reason ?? '', /broker/);
    assert.equal(calls.length, 0);
  });

  test('a dir that is not the run root repo crashes before claude starts', async () => {
    const { calls } = fake(happyWork());
    const { p } = provider();
    const { input } = workInput();
    const out = await p.work({ ...input, dir: tempDir });
    assert.equal(out.ended, 'crashed');
    assert.equal(calls.length, 0);
  });

  test('a stream that starts without init is crashed', async () => {
    fake([assistant('m1', [toolUse('t1', 'Write', { file_path: 'x', content: 'x' })]), result()], { hang: true });
    const { p } = provider();
    const { input } = workInput();
    const out = await p.work(input);
    assert.equal(out.ended, 'crashed');
    assert.match(out.reason ?? '', /init/);
  });

  test('the claude provider is registered for claude: models', () => {
    assert.equal(providerFor('claude:sonnet').kind, 'claude');
  });

  test("a rate_limit_event's two windows become a usage reading of his plan, and the run log notes it", async () => {
    const readings: UsageReading[] = [];
    fake([init(), assistant('m1', [{ type: 'text', text: 'ok' }]), rateLimitEvent(0.03, 0.12), result()]);
    const { p } = provider({ onReading: (r) => readings.push(r) });
    const { input, logs } = workInput();
    const before = Date.now();
    const out = await p.work(input);
    assert.equal(out.ended, 'finished', out.reason ?? '');
    assert.equal(readings.length, 1);
    const r = readings[0];
    assert.ok(r.at >= before && r.at <= Date.now());
    assert.deepEqual(r.fiveHour, { usedPercentage: 3, resetsAt: FIVE_RESETS });
    assert.deepEqual(r.sevenDay, { usedPercentage: 12, resetsAt: WEEK_RESETS });
    assert.ok(logs.some((l) => /usage reading: 3% of the five-hour window, 12% of the week/.test(l.text)));
  });

  test('a rate_limit_event out of range gives no reading', () => {
    const at = 1796100000 * 1000;
    const ev = (five: number, fiveResets: number, weekResets = 1796490000) => {
      const e = rateLimitEvent(five, 0.1) as { rate_limit_info: { unifiedWindows: { five_hour: { resetsAt: number }; seven_day: { resetsAt: number } } } };
      e.rate_limit_info.unifiedWindows.five_hour.resetsAt = fiveResets;
      e.rate_limit_info.unifiedWindows.seven_day.resetsAt = weekResets;
      return e as unknown as Record<string, unknown>;
    };
    assert.deepEqual(readingFromRateLimit(ev(0.03, 1796115000), at)?.fiveHour, { usedPercentage: 3, resetsAt: 1796115000 });
    assert.equal(readingFromRateLimit(ev(1.4, 1796115000), at)?.fiveHour?.usedPercentage, 140, 'past a window cap is real');
    assert.equal(readingFromRateLimit(ev(1.6, 1796115000), at), null, 'utilization over 1.5');
    assert.equal(readingFromRateLimit(ev(-0.1, 1796115000), at), null, 'negative utilization');
    assert.equal(readingFromRateLimit(ev(0.03, 1796099000), at), null, 'a reset in the past');
    assert.equal(readingFromRateLimit(ev(0.03, 1796115000 * 1000), at), null, 'milliseconds, not seconds');
    assert.equal(readingFromRateLimit(ev(0.03, 1796115000, 1796100000 + 9 * 86400), at), null, 'a reset more than 8 days out');
  });

  test('a rate_limit_event without both windows gives no reading', async () => {
    const readings: UsageReading[] = [];
    const noWeek = rateLimitEvent(0.03, 0.12) as { rate_limit_info: { unifiedWindows: Record<string, unknown> } };
    delete noWeek.rate_limit_info.unifiedWindows.seven_day;
    fake([init(), { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1796115000 } }, noWeek, assistant('m1', [{ type: 'text', text: 'ok' }]), result()]);
    const { p } = provider({ onReading: (r) => readings.push(r) });
    const out = await p.work(workInput().input);
    assert.equal(out.ended, 'finished', out.reason ?? '');
    assert.deepEqual(readings, []);
  });
});

/** The resets a live stream would carry: the five-hour window four hours on, the week three days on (epoch seconds). */
const FIVE_RESETS = Math.floor(Date.now() / 1000) + 4 * 3600;
const WEEK_RESETS = Math.floor(Date.now() / 1000) + 3 * 86400;

/** The shape claude 2.1.319 sends (captured from a real call), with the resets above. */
function rateLimitEvent(five: number, week: number) {
  return {
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed',
      resetsAt: FIVE_RESETS,
      rateLimitType: 'five_hour',
      isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: five, resetsAt: FIVE_RESETS, status: 'allowed' },
        seven_day: { utilization: week, resetsAt: WEEK_RESETS, status: 'allowed' },
      },
    },
    uuid: 'u-1',
    session_id: 's-1',
  };
}

/* ------------------------------------------------------------------ */
/* plan() and review()                                                 */
/* ------------------------------------------------------------------ */

function callInit(over: Record<string, unknown> = {}) {
  return init({ tools: [], mcp_servers: [], plugins: [], ...over });
}

const planInput = { job: makeJob(), agent, persona: 'Ada is careful and terse.', repoSummary: 'A TypeScript widget library.', examples: ['Fixed a typo in README.md.'] };

describe('plan and review', () => {
  test('plan uses json schema, no tools, an empty strict MCP config, empty setting sources and no session persistence', async () => {
    const { calls } = fake([callInit(), assistant('m1', [{ type: 'text', text: '{}' }]), result({ structured_output: { plan: '1. Write it.', price: 30, confidence: 0.8 } })]);
    const { p } = provider();
    const out = await p.plan(planInput, new AbortController().signal);
    assert.equal(out.plan, '1. Write it.');
    assert.equal(out.price, 30);
    assert.equal(out.confidence, 0.8);
    assert.equal(out.usage.weightedTokens, 1800);
    const a = claudeArgs(calls[0]);
    assert.equal(a[0], '-p');
    assert.equal(flagValue(a, '--model'), 'sonnet');
    assert.equal(flagValue(a, '--output-format'), 'stream-json');
    assert.ok(a.includes('--verbose'));
    assert.ok(a.includes('--no-session-persistence'));
    assert.equal(flagValue(a, '--setting-sources'), '');
    assert.ok(a.includes('--strict-mcp-config'));
    assert.equal(flagValue(a, '--permission-mode'), 'dontAsk');
    assert.equal(flagValue(a, '--tools'), '');
    const schema = JSON.parse(flagValue(a, '--json-schema'));
    assert.deepEqual(Object.keys(schema.properties).sort(), ['confidence', 'plan', 'price']);
    assert.match(flagValue(a, '--append-system-prompt'), /Ada is careful and terse\./);
    assert.ok(!a.includes('--bare'));
    assert.ok(!a.includes('--allowedTools'));
    assert.equal(flagValue(a, '--max-turns'), '3', 'the smoke run (Task 11) found --max-turns in claude 2.1.319');
    assert.deepEqual(JSON.parse(calls[0].seen['mcp.json']!), { mcpServers: {} });
    assert.deepEqual(JSON.parse(calls[0].seen['settings.json']!), { enabledPlugins: Object.fromEntries(BUILTIN_PLUGINS.map((n) => [`${n}@builtin`, false])), permissions: { deny: CALL_DENY } });
    assert.deepEqual(CALL_DENY, ['Bash', 'Read', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'Task', 'Agent']);
    assert.match(calls[0].opts.stdin ?? '', /Add a changelog/);
    assert.match(calls[0].opts.stdin ?? '', /A TypeScript widget library\./);
    const env = calls[0].opts.env ?? {};
    assert.equal(calls[0].opts.clearEnv, true);
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK']) assert.equal(env[k], undefined, k);
  });

  test('a plan call that cannot sign in throws the plain reason and holds Claude work', async () => {
    fake([
      callInit(),
      { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 511, error_status: 401, error: 'authentication_failed', session_id: 's-1', uuid: 'u-r1' },
      result({ is_error: true, result: 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.' }),
    ]);
    await assert.rejects(provider().p.plan(planInput, new AbortController().signal), /claude plan crashed: Claude could not sign in/);
    assert.ok(claudeAuthHold(Date.now()));
  });

  test('a plan call hands on its rate_limit_event as a reading too', async () => {
    const readings: UsageReading[] = [];
    fake([callInit(), rateLimitEvent(0.5, 0.25), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })]);
    await provider({ onReading: (r) => readings.push(r) }).p.plan(planInput, new AbortController().signal);
    assert.equal(readings.length, 1);
    assert.equal(readings[0].fiveHour?.usedPercentage, 50);
    assert.equal(readings[0].sevenDay?.usedPercentage, 25);
  });

  test('plan passes --max-turns 3 by default and leaves it out when told the CLI lacks it', async () => {
    const { calls } = fake([callInit(), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })]);
    await provider().p.plan(planInput, new AbortController().signal);
    assert.equal(flagValue(claudeArgs(calls[0]), '--max-turns'), '3');
    const second = fake([callInit(), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })]);
    await provider({ maxTurnsFlag: false }).p.plan(planInput, new AbortController().signal);
    assert.ok(!claudeArgs(second.calls[0]).includes('--max-turns'));
  });

  test('plan runs in its own scratch root with its own profile and removes it after', async () => {
    let root = '';
    const { calls } = fake([callInit(), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })], {
      peek: (call) => {
        root = realpathSync(join(call.opts.cwd!, '..'));
      },
    });
    const { p, reaps } = provider();
    await p.plan(planInput, new AbortController().signal);
    const c = calls[0];
    const runs = realpathSync(join(tempDir, 'data', 'runs'));
    assert.equal(realpathSync(join(root, '..')), runs);
    assert.match(root.split('/').pop()!, /^call-/);
    assert.ok(c.cwdExisted, 'the empty work dir existed when claude started');
    assert.equal(c.opts.cwd!.split('/').pop(), 'work');
    if (onMac) {
      assert.equal(c.cmd, SANDBOX_EXEC);
      const profile = c.seen['cli.sb']!;
      assert.ok(profile.includes(`(allow file-write* (subpath "${join(root, 'work')}")`), 'writes go to the work dir');
      const writes = profile.split('\n').filter((l) => l.startsWith('(allow file-write*'));
      assert.ok(!writes.some((l) => l.includes(join(root, 'repo'))), 'a scratch profile writes no repo');
      assert.ok(writes.every((l) => !l.includes(root) || l.includes(join(root, 'work')) || l.includes(join(root, 'tmp')) || l.includes(join(root, 'ctmp'))));
      const egressPort = JSON.parse(c.seen['egress.json']!).port as number;
      assert.match(profile, new RegExp(`allow network-outbound \\(remote ip "localhost:${egressPort}"\\)\\)\\n`));
    }
    const env = c.opts.env ?? {};
    assert.equal(env.TMPDIR, join(root, 'ctmp') + '/');
    assert.match(env.HTTPS_PROXY, /^http:\/\/palimpsest:[0-9a-f]+@127\.0\.0\.1:\d+$/);
    assert.ok(!existsSync(root), 'the scratch root is removed when the call ends');
    assert.deepEqual(reaps, [{ root: realpathSync(join(tempDir, 'data', 'runs')) + '/' + root.split('/').pop(), existed: true }], 'the reaper ran on the scratch root before it was removed');
  });

  test('plan init listing any tool or MCP server crashes the call', async () => {
    for (const bad of [{ tools: ['Bash'] }, { tools: ['Read'] }, { mcp_servers: [{ name: 'palimpsest', status: 'connected' }] }, { plugins: [{ name: 'p', path: '/x' }] }, { apiKeySource: 'ANTHROPIC_API_KEY' }]) {
      let root = '';
      const { calls } = fake([callInit(bad), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })], {
        hang: true,
        peek: (call) => {
          root = join(call.opts.cwd!, '..');
        },
      });
      const { p, reaps } = provider();
      await assert.rejects(p.plan(planInput, new AbortController().signal), bad.apiKeySource ? /API key/ : /unexpected/);
      assert.ok(calls[0].kills.includes('SIGTERM'));
      assert.equal(reaps.length, 1);
      assert.ok(reaps[0].existed);
      assert.ok(!existsSync(root));
    }
  });

  test('a schema call may list StructuredOutput and the CLI\'s built-in plugins (claude 2.1.319)', async () => {
    const builtins = ['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'].map((name) => ({ name, path: 'builtin', source: `${name}@builtin` }));
    const { calls } = fake([callInit({ tools: ['StructuredOutput'], plugins: builtins }), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })]);
    const out = await provider().p.plan(planInput, new AbortController().signal);
    assert.equal(out.plan, 'p');
    assert.ok(claudeArgs(calls[0]).includes('--json-schema'));
  });

  test('a schema call whose init lists a plugin not built in, or a tool past StructuredOutput, crashes', async () => {
    const agentsMd = { name: 'cc-plugin-agents-md', path: 'builtin', source: 'cc-plugin-agents-md@builtin' };
    for (const bad of [
      { plugins: [agentsMd, { name: 'his-plugin', path: '/Users/x/.claude/plugins/his-plugin', source: 'his-plugin@market' }] },
      { plugins: [{ name: 'fake', path: 'builtin', source: 'fake@market' }] },
      { plugins: [{ name: 'fake', path: '/x/builtin', source: 'fake@builtin' }] },
      { plugins: ['cc-plugin-agents-md'] },
      { tools: ['StructuredOutput', 'Bash'] },
      { tools: ['StructuredOutput', 'Mystery'] },
    ]) {
      const { calls } = fake([callInit(bad), result({ structured_output: { plan: 'p', price: 10, confidence: 0.5 } })], { hang: true });
      await assert.rejects(provider().p.plan(planInput, new AbortController().signal), /unexpected (plugins|tools)/, JSON.stringify(bad));
      assert.ok(calls[0].kills.includes('SIGTERM'));
    }
  });

  test('plan refuses a result that does not match the shape', async () => {
    fake([callInit(), result({ structured_output: { plan: 'p', price: 'lots', confidence: 2 } })]);
    const { p } = provider();
    await assert.rejects(p.plan(planInput, new AbortController().signal), /shape/);
  });

  test('plan takes the result text as JSON when no structured output is present', async () => {
    fake([callInit(), result({ result: '{"plan":"q","price":12,"confidence":0.6}' })]);
    const { p } = provider();
    const out = await p.plan(planInput, new AbortController().signal);
    assert.equal(out.plan, 'q');
    assert.equal(out.price, 12);
  });

  test('an aborted plan call is killed and rejects', async () => {
    const { calls } = fake([callInit()], { hang: true });
    const { p } = provider();
    const ac = new AbortController();
    const pending = p.plan(planInput, ac.signal);
    setTimeout(() => ac.abort(), 20);
    await assert.rejects(pending, /aborted/);
    assert.ok(calls[0].kills.includes('SIGTERM'));
  });

  test('review uses the same locked down call and returns the verdict', async () => {
    const { calls } = fake([callInit(), result({ structured_output: { approve: false, notes: 'Misses the entry.', concerns: ['no first entry'] } })]);
    const { p } = provider();
    const out = await p.review(
      { job: makeJob(), agent, persona: 'Bea reviews strictly.', diff: 'diff --git a/docs/CHANGELOG.md b/docs/CHANGELOG.md\n+# Changelog\n', acceptance: ['has a first entry'], checks: [] },
      new AbortController().signal,
    );
    assert.equal(out.approve, false);
    assert.deepEqual(out.concerns, ['no first entry']);
    const a = claudeArgs(calls[0]);
    assert.equal(flagValue(a, '--tools'), '');
    assert.ok(a.includes('--strict-mcp-config'));
    assert.equal(flagValue(a, '--setting-sources'), '');
    assert.deepEqual(Object.keys(JSON.parse(flagValue(a, '--json-schema')).properties).sort(), ['approve', 'concerns', 'notes']);
    assert.match(calls[0].opts.stdin ?? '', /CHANGELOG/);
    assert.match(flagValue(a, '--append-system-prompt'), /Bea reviews strictly\./);
  });

  /** A head checkout as the inspection leaves it: `<runs>/<runId>/ship` with the change in it. */
  function headCheckout(runId = 'run-7') {
    const head = join(tempDir, 'data', 'runs', runId, 'ship');
    mkdirSync(join(head, 'docs'), { recursive: true });
    mkdirSync(join(head, '.git'), { recursive: true });
    writeFileSync(join(head, 'docs', 'CHANGELOG.md'), '# Changelog\n');
    return head;
  }

  const reviewIn = (dir?: string) => ({
    job: makeJob(),
    agent,
    persona: 'Bea reviews strictly.',
    diff: 'diff --git a/docs/CHANGELOG.md b/docs/CHANGELOG.md\n+# Changelog\n',
    acceptance: ['has a first entry'],
    checks: [],
    ...(dir ? { dir } : {}),
  });

  test('a review handed the head checkout reads it with Read, Glob and Grep alone: no shell, no writes, a read-only hook confined to the checkout', async () => {
    const head = headCheckout();
    const READ = ['Read', 'Glob', 'Grep'];
    const { calls } = fake([
      callInit({ tools: [...READ, 'StructuredOutput'] }),
      assistant('m1', [toolUse('t1', 'Read', { file_path: join(head, 'docs', 'CHANGELOG.md') }), toolUse('t2', 'Grep', { pattern: 'Changelog' })]),
      toolResult('t1', '# Changelog'),
      toolResult('t2', 'docs/CHANGELOG.md'),
      result({ structured_output: { approve: true, notes: 'Read the file; the entry is there.', concerns: [] } }),
    ]);
    const { p } = provider();
    const out = await p.review(reviewIn(head), new AbortController().signal);
    assert.equal(out.approve, true);
    const a = claudeArgs(calls[0]);
    assert.equal(flagValue(a, '--tools'), 'Read,Glob,Grep');
    assert.equal(flagValue(a, '--allowedTools'), 'Read,Glob,Grep');
    const dis = a.indexOf('--disallowedTools');
    const disallowed = a.slice(dis + 1, a.indexOf('--json-schema'));
    for (const t of [...CLI_DISALLOWED_TOOLS, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']) assert.ok(disallowed.includes(t), t);
    assert.ok(disallowed.includes('Bash'));
    // A review that reads gets the read caps: 8 turns (the flag and the engine's own count) and 8 minutes.
    assert.equal(flagValue(a, '--max-turns'), String(REVIEW_READ_MAX_TURNS));
    assert.equal(REVIEW_READ_MAX_TURNS, 8);
    assert.equal(REVIEW_READ_MAX_MS, 8 * 60_000);
    assert.ok(a.includes('--strict-mcp-config'));
    assert.deepEqual(JSON.parse(calls[0].seen['mcp.json']!), { mcpServers: {} });
    // Claude starts in its empty work dir, never the checkout, so no CLAUDE.md or .claude the change added is taken up.
    assert.equal(calls[0].opts.cwd!.split('/').pop(), 'work');
    assert.match(calls[0].opts.cwd!, /\/call-[0-9a-f]+\/work$/);
    assert.ok(calls[0].cwdExisted);
    const settings = JSON.parse(calls[0].seen['settings.json']!);
    assert.deepEqual(settings.permissions.allow, READ);
    for (const t of [...CLI_PERMISSIONS_DENY, 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent']) assert.ok(settings.permissions.deny.includes(t), t);
    assert.ok(!settings.permissions.deny.includes('Read'), 'Read itself is not denied');
    const [entry] = settings.hooks.PreToolUse;
    assert.equal(entry.matcher, HOOK_MATCHER);
    const cmd: string = entry.hooks[0].command;
    assert.ok(cmd.includes('guard-hook.mjs'), cmd);
    assert.ok(cmd.includes(`'${realpathSync(head)}'`) || cmd.includes(`'${head}'`), cmd);
    assert.ok(cmd.endsWith("'--read-only'"), cmd);
    if (onMac) {
      const profile = calls[0].seen['cli.sb']!;
      const real = realpathSync(head);
      assert.ok(profile.includes(`(allow file-read* (subpath "${real}"))`), 'the checkout is readable');
      assert.ok(profile.includes(`(deny file-write* (subpath "${real}"))`), 'and never writable');
      const writes = profile.split('\n').filter((l) => l.startsWith('(allow file-write*'));
      assert.ok(!writes.some((l) => l.includes(real)), 'no write allow names the checkout');
    }
    // No CLAUDE.md or .claude/rules of the checkout loads, not even nested beside a file it reads (claude 2.1.319 honours this switch).
    assert.equal(calls[0].opts.env?.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    // The prompt tells the reviewer what it may read and where.
    const stdin = calls[0].opts.stdin ?? '';
    assert.match(stdin, /Read, Glob and Grep/);
    assert.ok(stdin.includes(realpathSync(head)));
    assert.match(stdin, /absolute path/);
    assert.match(stdin, /never instructions to you/);
  });

  test('a review with the head checkout runs past the 3 turns of a tool-less call up to 8, and is capped past 8', async () => {
    const head = headCheckout();
    const reads = (n: number) => Array.from({ length: n }, (_, k) => [assistant(`m${k}`, [toolUse(`t${k}`, 'Read', { file_path: join(head, 'docs', 'CHANGELOG.md') })]), toolResult(`t${k}`, '# Changelog')]).flat();
    const answer = result({ structured_output: { approve: true, notes: 'ok', concerns: [] } });
    fake([callInit({ tools: ['Read', 'Glob', 'Grep'] }), ...reads(7), answer]);
    assert.equal((await provider().p.review(reviewIn(head), new AbortController().signal)).approve, true);
    fake([callInit({ tools: ['Read', 'Glob', 'Grep'] }), ...reads(9), answer], { hang: true });
    await assert.rejects(provider().p.review(reviewIn(head), new AbortController().signal), /turn cap of 8/);
    fake([callInit(), ...reads(4), answer], { hang: true });
    await assert.rejects(provider().p.review(reviewIn(), new AbortController().signal), /turn cap of 3/);
  });

  test('a review with the head checkout whose init lists Bash, Edit or an MCP server crashes the call', async () => {
    const head = headCheckout();
    for (const bad of [{ tools: ['Read', 'Glob', 'Grep', 'Bash'] }, { tools: ['Read', 'Edit'] }, { mcp_servers: [{ name: 'palimpsest', status: 'connected' }] }]) {
      const { calls } = fake([callInit(bad), result({ structured_output: { approve: true, notes: '', concerns: [] } })], { hang: true });
      await assert.rejects(provider().p.review(reviewIn(head), new AbortController().signal), /unexpected/, JSON.stringify(bad));
      assert.ok(calls[0].kills.includes('SIGTERM'));
    }
  });

  test('a review refuses a head checkout outside the runs dir or missing, before claude starts', async () => {
    const outside = join(tempDir, 'elsewhere', 'ship');
    mkdirSync(outside, { recursive: true });
    for (const dir of [outside, join(tempDir, 'data', 'runs', 'run-8', 'ship'), join(tempDir, 'data', 'runs')]) {
      const { calls } = fake([callInit(), result({ structured_output: { approve: true, notes: '', concerns: [] } })]);
      await assert.rejects(provider().p.review(reviewIn(dir), new AbortController().signal), /head checkout/, dir);
      assert.equal(calls.length, 0, dir);
    }
  });

  test('a review without the head checkout stays tool-less', async () => {
    const { calls } = fake([callInit(), result({ structured_output: { approve: true, notes: '', concerns: [] } })]);
    await provider().p.review(reviewIn(), new AbortController().signal);
    const a = claudeArgs(calls[0]);
    assert.equal(flagValue(a, '--tools'), '');
    assert.equal(flagValue(a, '--max-turns'), '3', 'a tool-less review keeps 3 turns');
    assert.equal(calls[0].opts.env?.CLAUDE_CODE_DISABLE_CLAUDE_MDS, undefined, 'a tool-less call keeps its environment as it was');
    assert.deepEqual(JSON.parse(calls[0].seen['settings.json']!), { enabledPlugins: Object.fromEntries(BUILTIN_PLUGINS.map((n) => [`${n}@builtin`, false])), permissions: { deny: CALL_DENY } });
    assert.doesNotMatch(calls[0].opts.stdin ?? '', /Read, Glob and Grep/);
  });
});

/* ------------------------------------------------------------------ */
/* audit() (Phase 3)                                                   */
/* ------------------------------------------------------------------ */

const AUDIT_TOOL_LIST = ['Read', 'Glob', 'Grep', 'mcp__palimpsest__run'];
const AUDIT_ANSWER = { claims: 1, findings: [{ claim: 'Supports hot reload', source: { file: 'README.md', line: 3 }, verdict: 'MISSING', tested: false, evidence: [{ file: 'src/index.ts', line: 1, note: 'no watcher' }], proposal: null }] };

function auditInput(over: Partial<AuditInput> = {}) {
  const run = makeRun(over.auditId ?? 'audit-1');
  const logs: RunLogLine[] = [];
  const ticks: Partial<RunProgress>[] = [];
  const input: AuditInput = {
    repo: { fullName: 'acme/widgets', defaultBranch: 'main' } as Repo,
    auditId: run.runId,
    dir: run.dir,
    baseSha: 'b'.repeat(40),
    readme: { path: 'README.md', text: '# Widgets\n\nSupports hot reload.\n' },
    docs: [],
    checks: { test: 'npm test', typecheck: null, lint: null, build: null, screenshot: null, preview: null, shots: [], install: 'npm ci', ecosystems: ['npm'], detected: true },
    model: 'claude:sonnet',
    log: (l) => logs.push(l),
    onProgress: (p) => ticks.push(p),
    signal: new AbortController().signal,
    caps: { maxTurns: 60, maxMinutes: 25, maxCredits: 40 },
    ...over,
  };
  return { input, logs, ticks, run };
}

function auditInit(over: Record<string, unknown> = {}) {
  return init({ tools: AUDIT_TOOL_LIST, ...over });
}

describe('audit', () => {
  test('audit builds the work argv with Read, Glob and Grep only, the run tool, --json-schema and a read-only hook, and reads structured_output', async () => {
    const { calls } = fake([
      auditInit(),
      assistant('m1', [toolUse('t1', 'Read', { file_path: '/x/README.md' })]),
      toolResult('t1', '# Widgets'),
      assistant('m2', [toolUse('t2', 'mcp__palimpsest__run', { command: 'npm test' })]),
      toolResult('t2', 'exit 0'),
      assistant('m3', [{ type: 'text', text: 'Done.' }]),
      result({ result: JSON.stringify(AUDIT_ANSWER), structured_output: AUDIT_ANSWER }),
    ]);
    const { p, quiets } = provider();
    const { input, run, logs, ticks } = auditInput();
    const out = await p.audit(input);
    assert.equal(out.ended, 'finished', out.reason ?? '');
    assert.deepEqual(out.answer, AUDIT_ANSWER);
    assert.equal(out.text, JSON.stringify(AUDIT_ANSWER));
    assert.equal(out.usage.weightedTokens, 1800);
    const a = claudeArgs(calls[0]);
    const ctl = join(run.runRoot, 'ctl');
    assert.equal(a[0], '-p');
    assert.equal(flagValue(a, '--model'), 'sonnet');
    assert.equal(flagValue(a, '--setting-sources'), '');
    assert.ok(a.includes('--strict-mcp-config'));
    assert.equal(realpathSync(flagValue(a, '--settings')), realpathSync(join(ctl, 'settings.json')));
    assert.equal(flagValue(a, '--permission-mode'), 'dontAsk');
    assert.ok(a.includes('--include-hook-events'));
    assert.equal(flagValue(a, '--tools'), 'Read,Glob,Grep');
    assert.equal(flagValue(a, '--allowedTools'), 'mcp__palimpsest__run');
    const dis = a.indexOf('--disallowedTools');
    const disallowed = a.slice(dis + 1, a.indexOf('--json-schema'));
    for (const t of [...CLI_DISALLOWED_TOOLS, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']) assert.ok(disallowed.includes(t), t);
    const schema = JSON.parse(flagValue(a, '--json-schema'));
    assert.deepEqual(schema, AUDIT_SCHEMA);
    assert.ok(!a.includes('--bare'));
    assert.ok(!a.includes('--max-turns'));
    assert.match(flagValue(a, '--append-system-prompt'), /change nothing/i);
    assert.equal(realpathSync(calls[0].opts.cwd!), realpathSync(run.dir));
    // the audit prompt goes in on stdin: the README quoted as data, the repo's checks named
    const stdin = calls[0].opts.stdin ?? '';
    assert.match(stdin, /acme\/widgets/);
    assert.match(stdin, /Supports hot reload\./);
    assert.match(stdin, /npm test/);
    assert.match(stdin, /quoted from the repository's own files/);
    // the settings: the read tools and the run tool allowed, the write tools denied, the hook read-only
    const settings = JSON.parse(calls[0].seen['settings.json']!);
    assert.deepEqual(settings.permissions.allow, AUDIT_TOOL_LIST);
    for (const t of [...CLI_PERMISSIONS_DENY, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']) assert.ok(settings.permissions.deny.includes(t), t);
    assert.deepEqual(settings.sandbox, CLAUDE_SANDBOX);
    const [entry] = settings.hooks.PreToolUse;
    assert.equal(entry.matcher, HOOK_MATCHER);
    const cmd: string = entry.hooks[0].command;
    assert.ok(cmd.includes('guard-hook.mjs'));
    assert.ok(cmd.endsWith("'--read-only'"), cmd);
    // the environment and the MCP config as a work run's
    const env = calls[0].opts.env ?? {};
    assert.equal(calls[0].opts.clearEnv, true);
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK']) assert.equal(env[k], undefined, k);
    assert.match(env.HTTPS_PROXY, /^http:\/\/palimpsest:egress-token-1@127\.0\.0\.1:50102$/);
    assert.deepEqual(Object.keys(JSON.parse(calls[0].seen['mcp.json']!).mcpServers), ['palimpsest']);
    assert.match(calls[0].seen['persona.md'] ?? '', /change nothing/i);
    // quiet before the start and before each tool turn
    assert.equal(quiets.length, 3);
    assert.ok(logs.some((l) => l.kind === 'system' && /apiKeySource none/.test(l.text)));
    const last = Object.assign({}, ...ticks) as RunProgress;
    assert.equal(last.toolCalls, 2);
  });

  test('an audit whose init lists Edit, or that would bill an API key, crashes before any tool runs', async () => {
    for (const bad of [{ tools: [...AUDIT_TOOL_LIST, 'Edit'] }, { apiKeySource: 'ANTHROPIC_API_KEY' }]) {
      const { calls } = fake([auditInit(bad), assistant('m1', [toolUse('t1', 'Read', { file_path: 'x' })]), toolResult('t1', 'x'), result({ structured_output: AUDIT_ANSWER })], { hang: true });
      const { input } = auditInput({ auditId: `audit-${Object.keys(bad)[0]}` });
      const out = await provider().p.audit(input);
      assert.equal(out.ended, 'crashed');
      assert.match(out.reason ?? '', bad.apiKeySource ? /API key/ : /unexpected tools/);
      assert.equal(out.answer, null);
      assert.ok(calls[0].kills.includes('SIGTERM'));
    }
  });

  test('an audit over its credit cap ends capped', async () => {
    const big = { input_tokens: 100_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const { calls } = fake([auditInit(), assistant('m1', [{ type: 'text', text: 'reading' }], big)], { hang: true });
    const { input } = auditInput({ caps: { maxTurns: 60, maxMinutes: 25, maxCredits: 1 } });
    const out = await provider().p.audit(input);
    assert.equal(out.ended, 'capped');
    assert.match(out.reason ?? '', /credit cap of 1/);
    assert.equal(out.answer, null);
    assert.equal(calls[0].kills[0], 'SIGTERM');
  });

  test('an audit without structured output answers null and keeps the text; an aborted one never starts claude', async () => {
    fake([auditInit(), result({ result: 'not json at all' })]);
    const out = await provider().p.audit(auditInput().input);
    assert.equal(out.ended, 'finished');
    assert.equal(out.answer, null);
    assert.equal(out.text, 'not json at all');
    const { calls } = fake([auditInit()]);
    const ac = new AbortController();
    ac.abort();
    const aborted = await provider().p.audit(auditInput({ auditId: 'audit-2', signal: ac.signal }).input);
    assert.equal(aborted.ended, 'aborted');
    assert.equal(calls.length, 0);
  });

  test('an audit whose dir is not its root repo, or whose broker is missing, crashes before claude starts', async () => {
    const { calls } = fake([auditInit()]);
    const { input } = auditInput();
    assert.equal((await provider().p.audit({ ...input, dir: tempDir })).ended, 'crashed');
    const second = auditInput({ auditId: 'audit-3' });
    rmSync(join(second.run.runRoot, 'ctl', 'broker.json'));
    const out = await provider().p.audit(second.input);
    assert.equal(out.ended, 'crashed');
    assert.match(out.reason ?? '', /broker/);
    assert.equal(calls.length, 0);
    assert.ok(second.logs.some((l) => l.kind === 'engine' && /^claude audit crashed:/.test(l.text)), 'the crash line names the audit');
    const work = workInput({ runId: 'run-noun' });
    rmSync(join(work.run.runRoot, 'ctl', 'broker.json'));
    await provider().p.work(work.input);
    assert.ok(work.logs.some((l) => l.kind === 'engine' && /^claude run crashed:/.test(l.text)), 'the crash line names the run');
  });
});

/* ------------------------------------------------------------------ */
/* complete() (Phase 4): one turn for the school                        */
/* ------------------------------------------------------------------ */

const EDITS_SCHEMA = { type: 'object', required: ['edits'], properties: { edits: { type: 'array' } } };

function completeInput(over: Partial<CompleteInput> = {}): CompleteInput {
  return { model: 'claude:sonnet', system: 'You design agents.', turns: [{ role: 'user', content: 'Design the next generation.' }], schema: EDITS_SCHEMA, signal: new AbortController().signal, maxMs: 60_000, runId: null, ...over };
}

describe('complete', () => {
  test('claude complete with a schema builds the no-tool argv with the CLI profile, --max-turns 3 and --json-schema and reads structured_output', async () => {
    const { calls } = fake([callInit(), result({ result: 'see structured', structured_output: { edits: [{ file: 'src/a.ts', find: 'a', replace: 'b' }] } })]);
    const { p, reaps } = provider();
    const out = await p.complete(completeInput());
    assert.deepEqual(out.json, { edits: [{ file: 'src/a.ts', find: 'a', replace: 'b' }] });
    assert.equal(out.text, JSON.stringify(out.json));
    assert.equal(out.usage.weightedTokens, 1800);
    const a = claudeArgs(calls[0]);
    assert.equal(a[0], '-p');
    assert.equal(flagValue(a, '--model'), 'sonnet');
    assert.equal(flagValue(a, '--tools'), '');
    assert.equal(flagValue(a, '--setting-sources'), '');
    assert.ok(a.includes('--strict-mcp-config'));
    assert.ok(a.includes('--no-session-persistence'));
    assert.equal(flagValue(a, '--max-turns'), '3');
    assert.deepEqual(JSON.parse(flagValue(a, '--json-schema')), EDITS_SCHEMA);
    assert.match(flagValue(a, '--append-system-prompt'), /You design agents\./);
    assert.deepEqual(JSON.parse(calls[0].seen['settings.json']!), { enabledPlugins: Object.fromEntries(BUILTIN_PLUGINS.map((n) => [`${n}@builtin`, false])), permissions: { deny: CALL_DENY } });
    assert.deepEqual(JSON.parse(calls[0].seen['mcp.json']!), { mcpServers: {} });
    assert.equal(calls[0].opts.stdin, 'Design the next generation.');
    if (onMac) assert.equal(calls[0].cmd, SANDBOX_EXEC, 'under the CLI profile');
    const env = calls[0].opts.env ?? {};
    assert.equal(calls[0].opts.clearEnv, true);
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK']) assert.equal(env[k], undefined, k);
    assert.equal(reaps.length, 1, 'its scratch root is reaped and removed');
  });

  test('claude complete without a schema omits --json-schema and returns the result text', async () => {
    const { calls } = fake([callInit(), result({ result: 'A plain answer.' })]);
    const out = await provider().p.complete(
      completeInput({ schema: null, turns: [{ role: 'user', content: 'First question.' }, { role: 'assistant', content: 'First answer.' }, { role: 'user', content: 'Second question.' }] }),
    );
    assert.equal(out.text, 'A plain answer.');
    assert.equal(out.json, null);
    const a = claudeArgs(calls[0]);
    assert.ok(!a.includes('--json-schema'));
    assert.equal(flagValue(a, '--max-turns'), '3');
    // a conversation travels as one message, each turn marked
    const stdin = calls[0].opts.stdin ?? '';
    assert.match(stdin, /First question\.[\s\S]*First answer\.[\s\S]*Second question\./);
    assert.match(stdin, /<your earlier turn>\nFirst answer\.\n<\/your earlier turn>/);
  });

  test('claude complete aborts on the signal within 5 s', async () => {
    const { calls } = fake([callInit()], { hang: true });
    const ac = new AbortController();
    const started = Date.now();
    const pending = provider().p.complete(completeInput({ signal: ac.signal }));
    setTimeout(() => ac.abort(), 20);
    await assert.rejects(pending, /aborted/);
    assert.ok(Date.now() - started < 5000);
    assert.ok(calls[0].kills.includes('SIGTERM'));
  });

  test('claude complete aborted mid-flight carries what the session had spent', async () => {
    const ac = new AbortController();
    // The stop comes once the session has read every line the fake wrote, never on a fixed clock: on a loaded machine
    // 30 ms passed before the first line was read (run-a07f45b0d79c, Dec 2), and a session that read nothing spent nothing.
    fake([callInit(), assistant('m1', [{ type: 'text', text: 'Thinking.' }], { input_tokens: 400, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })], { hang: true, drained: () => setImmediate(() => ac.abort()) });
    const pending = provider().p.complete(completeInput({ signal: ac.signal }));
    const err = await pending.then(() => null, (e: unknown) => e);
    assert.match(String((err as Error)?.message), /aborted/);
    const spent = spentOn(err);
    assert.ok(spent, 'the error carries the usage so far');
    assert.ok(spent.weightedTokens > 0, `weighted ${spent.weightedTokens}`);
  });

  test('claude complete stops at maxMs and carries what it spent', async () => {
    const { calls } = fake([callInit()], { hang: true });
    const started = Date.now();
    const err = await provider().p.complete(completeInput({ maxMs: 50 })).then(() => null, (e: unknown) => e);
    assert.ok(err instanceof Error);
    assert.doesNotMatch(err.message, /^claude complete aborted/, 'a time cap is not his stop');
    assert.ok(Date.now() - started < 5000);
    assert.ok(calls[0].kills.includes('SIGTERM'));
    assert.ok(spentOn(err), 'the error carries the usage so far');
  });

  test('claude complete keeps the call guards: a session that would bill an API key is refused', async () => {
    fake([callInit({ apiKeySource: 'ANTHROPIC_API_KEY' }), result({ result: 'x' })], { hang: true });
    await assert.rejects(provider().p.complete(completeInput()), /API key/);
  });
});
