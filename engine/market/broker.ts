/**
 * The command broker (ruling 19). No agent gets a shell inside a process
 * that can read his login: the claude CLI reaches commands only through the
 * `mcp__palimpsest__run` MCP tool (broker-mcp.mjs), which forwards each call
 * over loopback with a per-run bearer token to startBroker(); the Ollama and
 * Anthropic tool loops call execTool() and execFileTool() directly. Every
 * command passes forbidden() and then runs under the tool profile with an
 * environment built from nothing, in the run's own directory, which always
 * comes from the run context and never from the request.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getSpawner, type Spawned } from '../exec.js';
import { home as dataHomeDir, paths } from '../home.js';
import { record } from '../ledger.js';
import { forbidden } from './guard.js';
import type { RunLogLine } from './provider.js';
import { noteLiveGroup, reapGroup, reapRun, settleRun } from './reaper.js';
import { childEnv, detectToolchains, liveRunPorts, realish, registerRunPorts, unregisterRunPorts, wrap, type ProfileInput } from './sandbox.js';

/**
 * The longest a single agent command may run: the time limit the city's own
 * checks give the repository's test and build commands (CHECK_MS in
 * guild/checks.ts, which a test holds equal), so an agent can always run the
 * repository's whole suite. A request above it is cut to it.
 */
export const MAX_TOOL_MS = 15 * 60_000;
/** The shortest timeout a command gets. */
export const MIN_TOOL_MS = 1_000;
/** What a command run through the broker gets when the request names no timeout. */
export const DEFAULT_TOOL_MS = 2 * 60_000;
/** Output returned to the caller, per stream. */
export const MAX_RETURN_BYTES = 64 * 1024;
/** Output spooled to the run log per run; past it, each call logs only its first and last SPOOL_EDGE_BYTES. */
export const MAX_SPOOL_BYTES = 20 * 1024 * 1024;
export const SPOOL_EDGE_BYTES = 4 * 1024;
export { protectPids, reapRun, runQuiet } from './reaper.js';

/** Concurrent broker calls per run; more get 429. */
export const MAX_CONCURRENT_CALLS = 4;
/** The file tool's own cap. */
const FILE_TOOL_MS = 60_000;
const MAX_FILE_TOOL_STDOUT = 2 * 1024 * 1024;
const MAX_COMMAND_CHARS = 64 * 1024;
const MAX_BODY_BYTES = 1024 * 1024;

export type ToolStage = 'working' | 'install' | 'checks';
/** How a command outside an audit's allow list is refused. */
export const ALLOWED_ONLY = "The audit runs only the repository's own checks:";

export interface ToolResult {
  code: number | null;
  stdout: string;
  stderr: string;
  refused: string | null;
  /** True when the command was ended by its time cap. */
  timedOut?: boolean;
}

export interface ExecToolInput {
  runId: string;
  runRoot: string;
  dir: string;
  command: string;
  timeoutMs: number;
  stage: ToolStage;
  signal: AbortSignal;
  log: (line: RunLogLine) => void;
  /** The side of the run (Task 15, default `head`): `base` runs only in `<runRoot>/base`, under its own profile. */
  side?: 'head' | 'base';
  /**
   * When given, the only command lines accepted, compared whole after
   * trimming (a README audit: the repository's own checks, Phase 3). Anything
   * else is refused before `forbidden()` is even asked.
   */
  allowedCommands?: readonly string[];
  /** Real paths the command may not write (the tool profile denies them after every allow). */
  readOnly?: string[];
  /**
   * The engine's own ceiling for this command, in place of MAX_TOOL_MS: a repo
   * check sized from the repo's baseline (checks.ts checkCapMs). Set only by
   * the city's own callers, never from an agent's request.
   */
  capMs?: number;
  /**
   * The bytes of each stream returned, in place of MAX_RETURN_BYTES: an arena's
   * grade reads its failing and passing test names from the whole suite's
   * output, which can be far longer (Dec 3). Set only by the engine's own
   * callers, never from an agent's request.
   */
  outCap?: number;
}

export type FileOp = 'read' | 'write' | 'edit' | 'list' | 'search';

export interface ExecFileToolInput {
  runId: string;
  runRoot: string;
  dir: string;
  op: FileOp;
  args: Record<string, unknown>;
  signal: AbortSignal;
  log: (line: RunLogLine) => void;
  stage?: ToolStage;
}

/* ------------------------------------------------------------------ */
/* Control scripts                                                     */
/* ------------------------------------------------------------------ */

const HERE = dirname(fileURLToPath(import.meta.url));
/** The plain JS files the sandboxed processes run. */
export const CONTROL_SCRIPTS = ['guard-core.mjs', 'guard-hook.mjs', 'file-tool.mjs', 'broker-mcp.mjs'] as const;

/**
 * Copies the control scripts into `<runRoot>/ctl/bin` (read-only), because
 * both profiles deny reads of his home, where this repository lives. The
 * hook, the MCP server and the file tool are always run from there.
 */
export function installControlScripts(runRoot: string): Record<(typeof CONTROL_SCRIPTS)[number], string> {
  const bin = join(runRoot, 'ctl', 'bin');
  mkdirSync(bin, { recursive: true });
  const out = {} as Record<(typeof CONTROL_SCRIPTS)[number], string>;
  for (const name of CONTROL_SCRIPTS) {
    const src = readFileSync(join(HERE, name), 'utf8');
    const dest = join(bin, name);
    let same = false;
    try {
      same = readFileSync(dest, 'utf8') === src;
    } catch {
      same = false;
    }
    if (!same) {
      try {
        unlinkSync(dest);
      } catch {
        // not there yet
      }
      writeFileSync(dest, src, { mode: 0o444 });
      chmodSync(dest, 0o444);
    }
    out[name] = dest;
  }
  return out;
}

/**
 * How the claude CLI starts the run tool's MCP server (for the run's
 * mcp.json, Task 9): node with the server script and the two control file
 * paths. The token is read from its file; it is on no argv.
 */
export function brokerMcpServer(runRoot: string): { command: string; args: string[] } {
  const scripts = installControlScripts(runRoot);
  return { command: process.execPath, args: [scripts['broker-mcp.mjs'], join(runRoot, 'ctl', 'broker.json'), join(runRoot, 'ctl', 'broker.token')] };
}

/**
 * How the claude CLI runs the PreToolUse hook (for the run's settings.json,
 * Task 9). `readOnly` (a README audit, Phase 3) appends `--read-only`, under
 * which the hook refuses Edit, Write, MultiEdit and NotebookEdit outright.
 */
export function guardHookCommand(runRoot: string, dir: string, o: { readOnly?: boolean } = {}): string[] {
  const scripts = installControlScripts(runRoot);
  return [process.execPath, scripts['guard-hook.mjs'], dir, dataHomeDir(), ...(o.readOnly ? ['--read-only'] : [])];
}

/* ------------------------------------------------------------------ */
/* Spool                                                               */
/* ------------------------------------------------------------------ */

const spool = new Map<string, number>();

/** Bytes of command output a run has spooled to its log. */
export function spoolUsed(runId: string): number {
  return spool.get(runId) ?? 0;
}

/** Tests only: pretends a run has already spooled `bytes`. */
export function setSpoolUsedForTests(runId: string, bytes: number): void {
  spool.set(runId, bytes);
}

/** Forgets a run's spool count when the run ends. */
export function forgetRun(runId: string): void {
  spool.delete(runId);
}

/* ------------------------------------------------------------------ */
/* Running                                                             */
/* ------------------------------------------------------------------ */

function now(): string {
  return new Date().toISOString();
}

/** The engine's API port (PALIMPSEST_PORT, default 4770): denied to every sandboxed child. */
export function enginePort(): number {
  const raw = process.env.PALIMPSEST_PORT;
  const n = Number(raw);
  return raw && /^\d+$/.test(raw) && n >= 1 && n <= 65535 ? n : 4770;
}

function egressPort(runRoot: string): number {
  try {
    const port = (JSON.parse(readFileSync(join(runRoot, 'ctl', 'egress.json'), 'utf8')) as { port: unknown }).port;
    if (typeof port === 'number' && Number.isInteger(port)) return port;
  } catch {
    // no proxy yet: a closed port, so nothing leaks
  }
  return 9;
}

/** The tool profile's input for a run, from the run context alone. */
function profileFor(runRoot: string, side: 'head' | 'base' = 'head', readOnly?: string[]): ProfileInput {
  return {
    side,
    ...(readOnly?.length ? { readOnly } : {}),
    runRoot,
    home: homedir(),
    dataHome: dataHomeDir(),
    enginePort: enginePort(),
    proxyPort: egressPort(runRoot),
    toolchains: detectToolchains(),
  };
}

/**
 * Checks the run context: the run root is a directory under the data
 * home's runs, and `dir` is one of its clones. Returns a reason or null.
 */
function contextProblem(runRoot: string, dir: string, side: 'head' | 'base' = 'head'): string | null {
  const runs = realish(paths().runs);
  const root = realish(runRoot);
  if (dirname(root).toLowerCase() !== runs.toLowerCase()) return 'the run context is not a run root';
  const d = realish(dir);
  if (dirname(d) !== root || !['repo', 'ship', 'deploy', 'base'].includes(basename(d))) return 'the run context names no clone of this run';
  // Each side runs only in its own clones: the base side in the base clone, the head side never there.
  if ((side === 'base') !== (basename(d) === 'base')) return `the ${side} side does not run in the ${basename(d)} clone`;
  if (!existsSync(d)) return 'the run directory does not exist';
  return null;
}

function clampTimeout(requested: number, log: (l: RunLogLine) => void, cap: number = MAX_TOOL_MS): number {
  const max = Number.isFinite(cap) && cap > 0 ? cap : MAX_TOOL_MS;
  if (!Number.isFinite(requested)) {
    log({ at: now(), kind: 'engine', text: `timeoutMs ${String(requested)} is not a number; cut to ${max} ms` });
    return max;
  }
  if (requested > max) {
    log({ at: now(), kind: 'engine', text: `timeoutMs ${requested} cut to ${max} ms (the cap)` });
    return max;
  }
  return Math.max(MIN_TOOL_MS, Math.floor(requested));
}

/** A time limit in words: `2 minutes`, `1.5 seconds`. */
function limitWords(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} minute${ms === 60_000 ? '' : 's'}`;
  const sec = Math.round(ms / 100) / 10;
  return `${sec} second${sec === 1 ? '' : 's'}`;
}

/** What a command that reached its time limit is told, in its result. */
export function timeLimitNote(ms: number): string {
  return (
    `[palimpsest] The command was stopped at its time limit of ${limitWords(ms)}: it was still running, so it was ended with every process it started. ` +
    `If it needs longer (a whole test suite or build often does), run it again with a longer timeout, up to ${limitWords(MAX_TOOL_MS)}; ` +
    'or run a narrower command, such as one test file or one package.\n'
  );
}

function refuse(o: { runId: string; stage?: string; log: (l: RunLogLine) => void }, what: string, reason: string): ToolResult {
  o.log({ at: now(), kind: 'refused', text: `refused: ${reason}`, data: { what: what.slice(0, 2000), reason } });
  record('run.refused', { runId: o.runId, stage: o.stage ?? null, what: what.slice(0, 2000), reason });
  return { code: null, stdout: '', stderr: '', refused: reason };
}

/** Keeps the first `cap` bytes of a stream for the caller and counts the rest. */
class Capped {
  text = '';
  bytes = 0;
  dropped = 0;
  constructor(private cap: number) {}
  add(line: string) {
    const piece = line + '\n';
    const n = Buffer.byteLength(piece);
    if (this.bytes + n <= this.cap) {
      this.text += piece;
      this.bytes += n;
    } else this.dropped += n;
  }
  value(): string {
    return this.dropped ? `${this.text}[palimpsest] output truncated: ${this.dropped} more bytes not shown\n` : this.text;
  }
}

/**
 * Spools a call's output to the run log while the run's spool is under
 * MAX_SPOOL_BYTES, and after that only the call's first and last
 * SPOOL_EDGE_BYTES with a line saying how much was dropped.
 */
class Spooler {
  /** Bytes this call has logged as it streamed. */
  private head = 0;
  private tail: Array<{ stream: string; line: string; n: number }> = [];
  private tailBytes = 0;
  private dropped = 0;
  constructor(private runId: string, private log: (l: RunLogLine) => void) {}
  add(stream: string, line: string) {
    const n = Buffer.byteLength(line) + 1;
    const used = spoolUsed(this.runId);
    // Bytes are reserved in the run's count line by line, so concurrent calls cannot overrun the cap together.
    if (used + n <= MAX_SPOOL_BYTES || this.head + n <= SPOOL_EDGE_BYTES) {
      spool.set(this.runId, used + n);
      this.head += n;
      this.log({ at: now(), kind: 'tool', text: line, data: { stream } });
      return;
    }
    this.tail.push({ stream, line, n });
    this.tailBytes += n;
    while (this.tailBytes > SPOOL_EDGE_BYTES && this.tail.length) {
      const first = this.tail.shift()!;
      this.tailBytes -= first.n;
      this.dropped += first.n;
    }
  }
  end() {
    if (this.dropped) {
      this.log({ at: now(), kind: 'engine', text: `[palimpsest] ${this.dropped} bytes of output dropped from the run log (the run's ${MAX_SPOOL_BYTES} byte spool is full)` });
    }
    for (const t of this.tail) this.log({ at: now(), kind: 'tool', text: t.line, data: { stream: t.stream } });
    spool.set(this.runId, spoolUsed(this.runId) + this.tailBytes);
  }
}

/** Runs argv under the tool profile with the child environment and collects its output. */
async function runSandboxed(
  o: { runId: string; runRoot: string; dir: string; signal: AbortSignal; log: (l: RunLogLine) => void; side?: 'head' | 'base'; readOnly?: string[]; stage?: ToolStage },
  argv: string[],
  maxMs: number,
  stdin: string | undefined,
  outCap: number,
  spoolIt: boolean,
  errCap: number = MAX_RETURN_BYTES,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean }> {
  // The design check's base checkout is its own side, with its own home, cache and tmp (Task 15).
  const side = o.side ?? 'head';
  const wrapped = wrap(argv, 'tool', profileFor(o.runRoot, side, o.readOnly), (l) => o.log({ at: now(), kind: 'engine', text: l }));
  if (o.signal.aborted) return { code: null, stdout: '', stderr: 'aborted before the command ran\n', timedOut: false, aborted: true };
  const child: Spawned = getSpawner()(wrapped[0], wrapped.slice(1), {
    cwd: o.dir,
    env: childEnv(o.runRoot, { side, ...(o.stage ? { stage: o.stage } : {}) }),
    clearEnv: true,
    maxMs,
    // At its limit, and when the run ends, the whole group is killed at once while the spawner can still prove it is
    // ours: a TERM lets the shell die first, after which a member that ignored it (a test runner's worker) is no
    // longer reachable through the group's escalation.
    timeoutSignal: 'SIGKILL',
    ...(stdin === undefined ? {} : { stdin }),
  });
  noteLiveGroup(o.runRoot, child.pid, true);
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    child.kill('SIGKILL');
  };
  o.signal.addEventListener('abort', onAbort, { once: true });
  const out = new Capped(outCap);
  const err = new Capped(errCap);
  const spooler = spoolIt ? new Spooler(o.runId, o.log) : null;
  let done: Awaited<Spawned['done']> | null = null;
  try {
    for await (const l of child.lines) {
      (l.stream === 'stdout' ? out : err).add(l.line);
      spooler?.add(l.stream, l.line);
    }
    done = await child.done;
  } finally {
    o.signal.removeEventListener('abort', onAbort);
    spooler?.end();
    child.kill('SIGTERM');
    noteLiveGroup(o.runRoot, child.pid, false);
    // What is left of the command's own process group (a member that ignored the TERM, or one that keeps forking
    // so no pid lives long enough to be caught alone) is killed as one group, before the result returns.
    const group = await reapGroup(o.runRoot, child.pid);
    if (group.length) o.log({ at: now(), kind: 'engine', text: `[palimpsest] killed what was left of the command's process group: ${group.join(', ')}` });
    // Reading the output failed: the rest of the run's strays are still killed before the error goes up.
    if (done === null) await reapRun(o.runRoot);
  }
  const timedOut = !!done.timedOut;
  // Whatever else the command left behind (a forked, setsid daemon) is killed too. A command stopped at its limit or by
  // the run's end is reaped until nothing of the run is left, so the next tool turn finds the run quiet.
  const ended = timedOut || aborted;
  const { reaped, left } = ended ? await settleRun(o.runRoot) : { reaped: await reapRun(o.runRoot), left: [] as number[] };
  if (reaped.length) o.log({ at: now(), kind: 'engine', text: `[palimpsest] killed ${reaped.length} process(es) the command left running: ${reaped.join(', ')}` });
  let stderr = err.value();
  if (done.error) stderr += `[palimpsest] the command could not start: ${done.error}\n`;
  if (timedOut) stderr += `[palimpsest] timed out after ${maxMs} ms\n${timeLimitNote(maxMs)}`;
  if (aborted) stderr += '[palimpsest] aborted: the run is ending, so the command was stopped with every process it started\n';
  if (left.length) {
    stderr += `[palimpsest] ${left.length} process(es) it started could not be stopped: ${left.join(', ')}\n`;
    o.log({ at: now(), kind: 'engine', text: `[palimpsest] ${left.length} process(es) the command started could not be stopped: ${left.join(', ')}` });
  }
  return { code: done.code, stdout: out.value(), stderr, timedOut, aborted };
}

/**
 * Runs one agent command: clamps the timeout, refuses through forbidden()
 * (recording `run.refused`, running nothing), else runs `/bin/sh -c` under
 * the tool profile in `dir` with an environment built from nothing.
 */
export async function execTool(o: ExecToolInput): Promise<ToolResult> {
  const timeoutMs = clampTimeout(o.timeoutMs, o.log, o.capMs);
  if (typeof o.command !== 'string' || o.command.length > MAX_COMMAND_CHARS) return refuse(o, String(o.command).slice(0, 200), 'The command is too long or not text.');
  const ctx = contextProblem(o.runRoot, o.dir, o.side);
  if (ctx) return refuse(o, o.command, ctx);
  if (o.allowedCommands && !o.allowedCommands.includes(o.command.trim())) {
    return refuse(o, o.command, `${ALLOWED_ONLY} ${o.allowedCommands.length ? o.allowedCommands.map((c) => JSON.stringify(c)).join(', ') : '(none declared)'}.`);
  }
  // The engine's own port and every other live run's proxy and broker, beside 4770 and 11434.
  const reason = forbidden(o.command, o.dir, dataHomeDir(), [enginePort(), ...liveRunPorts(o.runId)]);
  if (reason) return refuse(o, o.command, reason);

  o.log({ at: now(), kind: 'tool', text: `$ ${o.command}`, data: { stage: o.stage, timeoutMs } });
  const cap = o.outCap !== undefined && Number.isSafeInteger(o.outCap) && o.outCap > MAX_RETURN_BYTES ? o.outCap : MAX_RETURN_BYTES;
  const r = await runSandboxed(o, ['/bin/sh', '-c', o.command], timeoutMs, undefined, cap, true, cap);
  const code = r.aborted && r.code === 0 ? null : r.code;
  // How the command ended, for the log and for the audit runner (a passing test check vouches for a REAL finding).
  o.log({ at: now(), kind: 'engine', text: `exit ${code === null ? 'none' : code}: ${o.command}`, data: { exit: { command: o.command, code, stage: o.stage ?? null } } });
  return { code, stdout: r.stdout, stderr: r.stderr, refused: null, ...(r.timedOut ? { timedOut: true } : {}) };
}

/**
 * Runs one file tool call (ruling 29) through file-tool.mjs under the tool
 * profile, like any command. A refusal by the file tool's own guard is
 * recorded like a command refusal. `result` is the tool's parsed JSON.
 */
export async function execFileTool(o: ExecFileToolInput): Promise<ToolResult & { result: unknown }> {
  const what = `file-tool ${String(o.op)} ${JSON.stringify(o.args).slice(0, 300)}`;
  if (!['read', 'write', 'edit', 'list', 'search'].includes(o.op)) return { ...refuse(o, what, 'unknown file operation'), result: null };
  const ctx = contextProblem(o.runRoot, o.dir);
  if (ctx) return { ...refuse(o, what, ctx), result: null };
  const scripts = installControlScripts(o.runRoot);
  o.log({ at: now(), kind: 'tool', text: `file ${o.op} ${typeof o.args.path === 'string' ? o.args.path : ''}`.trim() });
  const r = await runSandboxed(o, [process.execPath, scripts['file-tool.mjs'], o.dir, o.op, '-'], FILE_TOOL_MS, JSON.stringify(o.args), MAX_FILE_TOOL_STDOUT, false);
  let result: unknown = null;
  try {
    result = JSON.parse(r.stdout);
  } catch {
    result = null;
  }
  const refusedReason = result && typeof result === 'object' && typeof (result as { refused?: unknown }).refused === 'string' ? (result as { refused: string }).refused : null;
  if (refusedReason) {
    refuse(o, what, refusedReason);
    return { code: r.code, stdout: r.stdout, stderr: r.stderr, refused: refusedReason, result };
  }
  return { code: r.code, stdout: r.stdout, stderr: r.stderr, refused: null, result };
}

/* ------------------------------------------------------------------ */
/* The loopback broker                                                 */
/* ------------------------------------------------------------------ */

export interface BrokerContext {
  runRoot: string;
  dir: string;
  log: (line: RunLogLine) => void;
  signal: AbortSignal;
  /** The run's current stage (default `working`). */
  stage?: () => ToolStage;
  /** The only command lines the run tool accepts (an audit: the repository's own checks). */
  allowedCommands?: readonly string[];
}

export interface Broker {
  port: number;
  /**
   * Stops every command still running for the agent (one it started before
   * its pass was capped or ended) and resolves once each has returned, its
   * process group killed and reaped. Resolves to how many it stopped. The
   * broker keeps serving: a later pass may run commands again.
   */
  stopCommands(): Promise<number>;
  /** Stops the commands (stopCommands), then closes the server. */
  close(): Promise<void>;
}

function bearerOk(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const m = header.match(/^Bearer\s+(\S+)$/);
  if (!m) return false;
  const given = Buffer.from(m[1]);
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

/**
 * Starts the run's broker on 127.0.0.1:0. Writes a fresh token to
 * `<ctl>/broker.token` (mode 0400) and the port to `<ctl>/broker.json`,
 * registers the port so profiles written for other runs deny it, and
 * answers `POST /run { command, timeoutMs }` carrying this run's bearer
 * token with execTool()'s result. Anything else gets 401, 404 or 400.
 */
export async function startBroker(runId: string, ctx: BrokerContext): Promise<Broker> {
  const ctl = join(ctx.runRoot, 'ctl');
  mkdirSync(ctl, { recursive: true });
  const token = randomBytes(32).toString('hex');
  const tokenPath = join(ctl, 'broker.token');
  try {
    unlinkSync(tokenPath);
  } catch {
    // first start
  }
  writeFileSync(tokenPath, token, { mode: 0o400 });
  chmodSync(tokenPath, 0o400);
  installControlScripts(ctx.runRoot);

  const note = (text: string) => ctx.log({ at: now(), kind: 'refused', text: `broker: ${text}` });
  let inFlight = 0;
  // Each command in flight, with its own stop: the run's signal ends them all with the run, this ends them with a pass.
  const running = new Set<{ stop: AbortController; done: Promise<unknown> }>();

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.origin !== undefined) {
      note('request from a web page refused');
      send(res, 403, { error: 'forbidden' });
      req.resume();
      return;
    }
    if (!bearerOk(req.headers.authorization, token)) {
      note(`request without this run's token refused (${req.method} ${req.url})`);
      send(res, 401, { error: 'unauthorized' });
      req.resume();
      return;
    }
    if (req.method !== 'POST' || req.url !== '/run') {
      send(res, 404, { error: 'not found' });
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooBig = true;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) {
        send(res, 413, { error: 'request too large' });
        return;
      }
      let body: { command?: unknown; timeoutMs?: unknown };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        send(res, 400, { error: 'bad json' });
        return;
      }
      if (typeof body !== 'object' || body === null || typeof body.command !== 'string') {
        send(res, 400, { error: 'command must be a string' });
        return;
      }
      const timeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : DEFAULT_TOOL_MS;
      if (inFlight >= MAX_CONCURRENT_CALLS) {
        note(`more than ${MAX_CONCURRENT_CALLS} commands at once refused`);
        send(res, 429, { error: `at most ${MAX_CONCURRENT_CALLS} commands run at once` });
        return;
      }
      inFlight += 1;
      const stop = new AbortController();
      const entry = { stop, done: Promise.resolve() as Promise<unknown> };
      running.add(entry);
      entry.done = execTool({
        runId,
        runRoot: ctx.runRoot,
        dir: ctx.dir,
        command: body.command,
        timeoutMs,
        stage: ctx.stage?.() ?? 'working',
        signal: AbortSignal.any([ctx.signal, stop.signal]),
        log: ctx.log,
        ...(ctx.allowedCommands ? { allowedCommands: ctx.allowedCommands } : {}),
      })
        .then(
          (r) => send(res, 200, r),
          (err: unknown) => send(res, 500, { error: err instanceof Error ? err.message : String(err) }),
        )
        .catch(() => {
          // The caller is gone (its pass ended): the reply has nowhere to go.
        })
        .finally(() => {
          inFlight -= 1;
          running.delete(entry);
        });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  writeFileSync(join(ctl, 'broker.json'), JSON.stringify({ port }) + '\n');
  registerRunPorts(runId, [port]);

  const stopCommands = async (): Promise<number> => {
    // A request accepted while the stopped ones wind down is stopped too: the loop ends only once none is left.
    let stopped = 0;
    while (running.size) {
      const now = [...running];
      for (const e of now) e.stop.abort(new Error('the agent\'s pass ended'));
      await Promise.allSettled(now.map((e) => e.done));
      stopped += now.length;
    }
    return stopped;
  };

  return {
    port,
    stopCommands,
    async close() {
      // Nothing the agent started outlives the broker: each command returns with its process group reaped first.
      await stopCommands();
      unregisterRunPorts(runId, [port]);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        unlinkSync(tokenPath);
      } catch {
        // already gone
      }
    },
  };
}
