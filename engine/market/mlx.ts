/**
 * The mlx backend (Phase 4 Task 26, ruling 26): the school's graduates as
 * local models. A graduate `mlx:<name>` is served by one warm
 * `mlx_lm.server --model <base> --adapter-path <dir> --host 127.0.0.1
 * --port <free>`, started by the engine through the spawner, fenced in the
 * trainer profile with exactly one network exception (bind and inbound on
 * that loopback port; no outbound at all), `HF_HUB_OFFLINE=1` and an
 * environment built from nothing (no key, no token). One server at a time:
 * a call for another graduate waits for the calls in flight, stops the
 * running server and starts its own. A server with no call for ten minutes
 * is stopped.
 *
 * Only an adapter `trainedAdapter()` offers is ever served (a trained LoRA
 * whose checkpoint is whole; never a paused, training or failed one), and
 * only over the base the school downloaded on his click. The graduate's
 * LoRA comes from its `graduates` row (Task 27 writes them); `mlx:lora-<id>`
 * names a trained LoRA directly, for graduation's own sealed race. The base
 * alone (`mlx:base`, no `--adapter-path`, the same fence) is served only
 * while a graduation's sealed race holds it (`serveBase`, Task 27), for the
 * base side of that race. Each adapter is served over its own base (Dec 7):
 * A's folder for A's, `school/lora/bases/<id>` for another's, whose base
 * alone is `mlx:base-<id>`.
 *
 * The transport is OpenAI's chat completions with tools, unstreamed. The
 * request never names a model or an adapter, so the server answers only
 * with the one it was started with. Qwen's `<tool_call>` tags and Mistral's
 * `[TOOL_CALLS]` (Devstral, Dec 3) in the text
 * are read as tool calls when the server leaves them unparsed. Credits are
 * local by seconds (Phase 2 ruling 1) at the size of the base the model
 * is served over (`gbOf`, Dec 7: A's 4.3 GB as always, B's 8.3 GB for a
 * graduate of B); the caller charges them and leases the local pool
 * (`poolOfModel` is `local`). A graduate of a base larger than A is served
 * only with room for it (`roomFor`): a heavy base needs `GATE.minFreeGB`
 * free, as its train and its race do, another its size and
 * `MLX_SERVE_MARGIN_GB`; nothing is unloaded for a market job.
 */
import { request as httpRequest } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { BASES, baseSpec, type BaseId } from '../../shared/bases.js';
import { localCredits } from '../../shared/credits.js';
import { AUDIT_CAPS, AUDIT_LOCAL_RESULT, isGraduateWorker } from '../../shared/market-rules.js';
import { GATE, LORA } from '../../shared/school-rules.js';
import type { ModelRef } from '../../shared/types.js';
import { AUDIT_PERSONA, auditPrompt, checkCommands } from '../audit/schema.js';
import { openDb } from '../db.js';
import { getRunner, getSpawner, signalGroup, type SpawnDone, type Spawned } from '../exec.js';
import { paths } from '../home.js';
import { getSettings } from '../settings.js';
import { TRAINER_DIR, trainerEnv, trainerPython } from '../school/trainer-env.js';
import { planPrompt, reviewPrompt, systemPrompt } from './claude.js';
import { parseAnswer, planAnswer, PLAN_JSON, reviewAnswer, REVIEW_JSON } from './ollama.js';
import type { AuditInput, AuditResult, CompleteInput, CompleteResult, JudgeInput, PlanInput, Provider, ReviewInput, Usage } from './provider.js';
import { askForSchema, withSpent } from './provider.js';
import { wrap } from './sandbox.js';
import { auditLoopTools, runLoop, runToolLoop, type ChatChunk, type ChatMessage, type ChatTransport, type ToolCall, type ToolSpec } from './toolloop.js';

/**
 * The Python a server runs: mlx_lm.server through `school.serve` (trainer/school.py), which casts
 * the model it loads to bfloat16 where the base holds float16, as `train_dtype` casts a train's
 * (Dec 3); mlx_lm 0.32.2's server has no dtype flag. Its argv from "mlx_lm.server" on is the
 * server's own; the command line still names mlx_lm.server and --model, which `isOurServer` reads.
 */
export const SERVE_CODE = `import sys; sys.path.insert(0, ${JSON.stringify(TRAINER_DIR)}); import school; sys.exit(school.serve(sys.argv[1:]))`;

/** A server with no call for this long is stopped (ruling 26). */
export const MLX_IDLE_MS = 10 * 60_000;
/** How long a server may take to load the base and the adapter before the call fails. */
export const MLX_READY_MS = 3 * 60_000;
/** Base A's size, the local credit rate of a model served over A (`gbOf` gives each model its own base's). */
export const MLX_GB = LORA.gb;
/** The memory a graduate of a non-heavy base larger than A needs free beyond its base's size: the server's context and its reply. */
export const MLX_SERVE_MARGIN_GB = 4;
/**
 * The most the server's prompt cache may hold, in GB (Dec 13). mlx_lm 0.32.2 keeps the KV caches of
 * its last ten prompts with no limit on their size; base D's are 5 GB each at 39,000 tokens, and a
 * race's long turns filled the Mac until Metal ran out of memory and the generation thread died
 * ("Insufficient Memory (kIOGPUCommandBufferCallbackErrorOutOfMemory)"). Enough for one long
 * conversation's prefix, the one the next turn reuses.
 */
export const MLX_PROMPT_CACHE_GB = 8;
/** Tokens a reply may run to (mlx_lm.server's own default is far too short to write a file). */
export const MLX_MAX_TOKENS = 4096;
/** Single plan, review, judge and complete calls. */
export const CALL_MAX_MS = 5 * 60_000;
/** What a call that ran past its time fails with: the model's own slowness, never the machine's fault. */
export const CALL_TIMEOUT = 'the mlx call ran out of time';
/** True for a call that failed only because it ran out of time. */
export const ranOutOfTime = (err: unknown): boolean => err instanceof Error && err.message === CALL_TIMEOUT;
/** Ports the server may never take: the engine's API, the UI's dev server, Ollama. */
const RESERVED_PORTS = new Set([4770, 4771, 11434]);
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const LOOPBACK = '127.0.0.1';

/* ------------------------------------------------------------------ */
/* Which adapter a model is                                            */
/* ------------------------------------------------------------------ */

const LORA_REF = /^mlx:(lora-[0-9a-f]{8})$/;

/** Base A alone, with no adapter: the other side of a graduation's sealed race (ruling 25). */
export const MLX_BASE = 'mlx:base' as ModelRef;
/** Another base alone: `mlx:base-<id>` (Dec 7). */
const BASE_REF = /^mlx:base-([a-z])$/;

/** The base-alone model of base `id`: `mlx:base` for A, as always; `mlx:base-<id>` for another. */
export function baseRef(id: BaseId): ModelRef {
  return id === 'a' ? MLX_BASE : (`mlx:base-${id}` as ModelRef);
}

/** The base a base-alone model names, or null when `model` is not one. */
function baseOfRef(model: ModelRef): BaseId | null {
  if (model === MLX_BASE) return 'a';
  const id = BASE_REF.exec(model)?.[1];
  return id && id !== 'a' && baseSpec(id) ? (id as BaseId) : null;
}

/** How many graduation races hold each base-alone server open now (`serveBase`). */
const baseHolds = new Map<BaseId, number>();

/**
 * A graduation's sealed race (Task 27) holds base `id` alone open to be
 * served until the returned function is called, once. Outside such a hold
 * the base alone is refused: no firm's agent is ever a bare base.
 */
export function serveBase(id: BaseId = 'a'): () => void {
  baseHolds.set(id, (baseHolds.get(id) ?? 0) + 1);
  let given = false;
  return () => {
    if (given) return;
    given = true;
    baseHolds.set(id, Math.max(0, (baseHolds.get(id) ?? 0) - 1));
  };
}

/** What a model is served with: a trained adapter over its base, or (`path` null) the base alone; `base` is the base's folder. */
export interface ServedAdapter {
  id: string;
  path: string | null;
  file: string | null;
  base: string;
}

/** The `graduates` row of `model`: the LoRA it was made from and its base's repo; null when no graduate is this model. */
function graduateRow(model: ModelRef): { loraId: string; base: string | null } | null {
  for (const row of openDb().prepare('SELECT json FROM graduates').all() as Array<{ json: string }>) {
    try {
      const g = JSON.parse(row.json) as { model?: unknown; loraId?: unknown; base?: unknown };
      if (g.model === model && typeof g.loraId === 'string') return { loraId: g.loraId, base: typeof g.base === 'string' ? g.base : null };
    } catch {
      // a row that cannot be read names nothing
    }
  }
  return null;
}

/** The LoRA a graduate was made from, from its `graduates` row; null when no graduate is this model. */
function graduateLora(model: ModelRef): string | null {
  return graduateRow(model)?.loraId ?? null;
}

/** The base LoRA `id`'s record names (lora.ts `baseIdOf`, read here without loading lora.ts), or null when there is no record. */
function loraBase(id: string): BaseId | null {
  try {
    const r = JSON.parse(readFileSync(join(paths().school, 'ctl', 'lora', `${id}.json`), 'utf8')) as { baseId?: unknown };
    return baseSpec(typeof r.baseId === 'string' ? r.baseId : 'a')?.id ?? 'a';
  } catch {
    return null;
  }
}

/**
 * The base `model` is served over: a base-alone model's own; else its LoRA's
 * record's, the graduate's or the one `mlx:lora-<id>` names; else the base
 * whose repo the graduate's row names; else A, as every model was before Dec 7.
 */
export function servedBaseOf(model: ModelRef): BaseId {
  const alone = baseOfRef(model);
  if (alone) return alone;
  const row = LORA_REF.test(model) ? null : graduateRow(model);
  const loraId = LORA_REF.exec(model)?.[1] ?? row?.loraId ?? null;
  return (loraId ? loraBase(loraId) : null) ?? BASES.find((b) => b.repo === row?.base)?.id ?? 'a';
}

/** The size in GB the local credit rate of `model` uses: its own base's (`MLX_GB` for a model over A). */
export function gbOf(model: ModelRef): number {
  return baseSpec(servedBaseOf(model))?.gb ?? MLX_GB;
}

/**
 * The adapter `model` is served with, from `trainedAdapter()` alone: the
 * graduate's LoRA, or the LoRA `mlx:lora-<id>` names; `mlx:base` is the
 * base alone, and only while a graduation's race holds it. Throws, with the
 * reason, when there is none or the base is not downloaded.
 */
export async function adapterFor(model: ModelRef): Promise<ServedAdapter> {
  // turning the school off stops the graduates' server: nothing serves one again until it is on
  if (!getSettings().school.enabled) throw new SchoolOff();
  // loaded on use: lora.ts reaches back into the market through history.ts
  const { baseFolder, baseReadyOf, trainedAdapter } = await import('../school/lora.js');
  if (!model.startsWith('mlx:')) throw new Error(`${model} is not an mlx model`);
  const alone = baseOfRef(model);
  if (alone) {
    if (!baseHolds.get(alone)) throw new Error("The base model alone is served only for a graduation's sealed race");
    if (!baseReadyOf(alone)) throw new Error('The base model is not downloaded');
    return { id: alone === 'a' ? 'base' : `base-${alone}`, path: null, file: null, base: baseFolder(alone) };
  }
  const loraId = LORA_REF.exec(model)?.[1] ?? graduateLora(model);
  const adapter = loraId ? trainedAdapter(loraId) : null;
  if (!adapter) throw new Error(`${model} has no trained adapter to serve`);
  // each adapter over its own base (Dec 7): a graduate of base B is served over B's folder, never A's
  if (!baseReadyOf(adapter.base)) throw new Error('The base model is not downloaded');
  return { id: adapter.id, path: adapter.path, file: adapter.file, base: baseFolder(adapter.base) };
}

/* ------------------------------------------------------------------ */
/* The server                                                          */
/* ------------------------------------------------------------------ */

interface Live {
  model: ModelRef;
  adapterId: string;
  /** The base's folder it serves (`--model`). */
  base: string;
  port: number;
  url: string;
  child: Spawned;
  inflight: number;
  idle: unknown;
  exited: boolean;
  /** How it ended, once it has: its exit code or signal (Dec 12). */
  ended: SpawnDone | null;
  drained: Array<() => void>;
  /** Aborted when the server is stopped: a call still in flight ends with an error at once. */
  calls: AbortController;
  /** The server's last lines, for a failure's reason. */
  tail: string[];
  /**
   * Whether its generation thread has died (Dec 13): mlx_lm.server then stays up but fails every
   * call, so the server is stopped and the next call starts a fresh one.
   */
  threadDied: boolean;
  /** What killed the generation thread, as its log first said it, kept when later lines push it out of `tail`. */
  rootCause: string | null;
  /** Reading a dying thread's traceback for its exception line. */
  inRoot: boolean;
}

export interface MlxServer {
  model: ModelRef;
  adapterId: string;
  port: number;
  url: string;
}

let current: Live | null = null;
let chain: Promise<unknown> = Promise.resolve();

/** Runs `fn` after every earlier start and stop: one server at a time. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => undefined);
  return p;
}

type PortPicker = () => Promise<number>;

/** A free loopback port the OS hands out, never one the city already uses. */
async function freePort(): Promise<number> {
  for (let i = 0; i < 10; i++) {
    const port = await new Promise<number>((resolve, reject) => {
      const s = createNetServer();
      s.unref();
      s.on('error', reject);
      s.listen(0, LOOPBACK, () => {
        const p = (s.address() as AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    if (!RESERVED_PORTS.has(port)) return port;
  }
  throw new Error('no free loopback port for the mlx server');
}

let pickPort: PortPicker = freePort;

/** Installs the port picker, for tests (the fake server's port), or `null` for a free one. */
export function setPortPicker(fn: PortPicker | null): void {
  pickPort = fn ?? freePort;
}

export interface ServerTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: ServerTimers = {
  set(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clear(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};
let timers: ServerTimers = realTimers;

/** Installs the idle timer, for tests, or `null` for the real one. */
export function setServerTimers(t: ServerTimers | null): void {
  timers = t ?? realTimers;
}

type Kill = (pgid: number, signal: 'SIGTERM' | 'SIGKILL') => boolean;
let killFn: Kill = signalGroup;

/** Installs the group kill `reapStrayServer` uses, for tests, or `null` for the real one. */
export function setServerKill(fn: Kill | null): void {
  killFn = fn ?? signalGroup;
}

/** How long after a stray server's SIGTERM it gets SIGKILL. */
export const STRAY_KILL_GRACE_MS = 10_000;

/** The running server, or null. */
export function serverState(): { model: ModelRef; adapterId: string; port: number; inflight: number } | null {
  return current && !current.exited ? { model: current.model, adapterId: current.adapterId, port: current.port, inflight: current.inflight } : null;
}

function view(l: Live): MlxServer {
  return { model: l.model, adapterId: l.adapterId, port: l.port, url: l.url };
}

function clearIdle(l: Live): void {
  if (l.idle !== null) timers.clear(l.idle);
  l.idle = null;
}

/* The server's pid, kept under the school's ctl (the trainer profile denies the server writing there), so the next engine reaps a server this one left behind. */

/** Where the running server's pid is recorded: `<school>/ctl/mlx-server.json`. */
export function serverPidFile(): string {
  return join(paths().school, 'ctl', 'mlx-server.json');
}

function writePid(l: Live, base: string): void {
  if (l.child.pid === null) return;
  const file = serverPidFile();
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify({ pid: l.child.pid, port: l.port, model: l.model, adapterId: l.adapterId, base, at: new Date().toISOString() }) + '\n');
}

function readPid(): { pid: number; base: string } | null {
  try {
    const d = JSON.parse(readFileSync(serverPidFile(), 'utf8')) as { pid?: unknown; base?: unknown };
    return typeof d.pid === 'number' && Number.isInteger(d.pid) && typeof d.base === 'string' ? { pid: d.pid, base: d.base } : null;
  } catch {
    return null;
  }
}

/** Removes the pid file when it still names `pid` (a later server's file is left alone). */
function forgetPid(pid: number | null): void {
  if (pid !== null && readPid()?.pid === pid) rmSync(serverPidFile(), { force: true });
}

/** Whether `pid` is still our `mlx_lm.server` over `base`, by its command line, so a reused pid is never signalled. */
async function isOurServer(pid: number, base: string): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    const r = await getRunner()('/bin/ps', ['-o', 'command=', '-p', String(pid)], { timeoutMs: 5_000 });
    if (r.code !== 0 || !r.stdout.includes('mlx_lm.server')) return false;
    // exactly the recorded base: base A's folder (`lora/base`) is a prefix of another's (`lora/bases/b`)
    const flag = `--model ${base}`;
    for (let at = r.stdout.indexOf(flag); at >= 0; at = r.stdout.indexOf(flag, at + 1)) {
      const next = r.stdout[at + flag.length];
      if (next === undefined || /\s/.test(next)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * At engine start: a server the last engine left running (its pid file is
 * still there) gets SIGTERM, and SIGKILL `STRAY_KILL_GRACE_MS` later, but
 * only while its command line is still our `mlx_lm.server` over the
 * school's base; a reused pid is never signalled. The file goes either way.
 * Answers whether a stray was signalled.
 */
export async function reapStrayServer(): Promise<boolean> {
  const rec = readPid();
  if (!rec) {
    rmSync(serverPidFile(), { force: true });
    return false;
  }
  if (current && current.child.pid === rec.pid) return false;
  let hit = false;
  if (await isOurServer(rec.pid, rec.base)) {
    killFn(rec.pid, 'SIGTERM');
    const later = setTimeout(() => killFn(rec.pid, 'SIGKILL'), STRAY_KILL_GRACE_MS);
    later.unref();
    hit = true;
  }
  forgetPid(rec.pid);
  return hit;
}

/**
 * Ends `l`. With `waitForCalls`, first waits for its calls in flight to
 * end; without, they are aborted at once. Then SIGTERM (the spawner
 * escalates to SIGKILL), and waits for it to go.
 */
async function stopLive(l: Live, waitForCalls: boolean): Promise<void> {
  if (waitForCalls && l.inflight > 0) await new Promise<void>((r) => l.drained.push(r));
  clearIdle(l);
  if (current === l) current = null;
  l.calls.abort(new Error('the mlx server was stopped'));
  if (!l.exited) {
    l.child.kill('SIGTERM');
    await l.child.done;
  }
}

/** Waits until the server answers `GET /v1/models`; throws if it exits first or takes past MLX_READY_MS. */
async function waitReady(l: Live): Promise<void> {
  const deadline = Date.now() + MLX_READY_MS;
  for (;;) {
    if (l.exited) throw new Error(`mlx_lm.server ended before it was ready${l.tail.length ? `: ${l.tail.slice(-3).join(' | ').slice(0, 500)}` : ''}`);
    try {
      const res = await fetch(`${l.url}/v1/models`, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
      await res.text();
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`mlx_lm.server did not answer within ${MLX_READY_MS / 1000} s`);
    await sleep(500);
  }
}

/**
 * Whether the port that answered is held by our child and no one else: the
 * pids listening on it (`lsof`) must be exactly the child's. Another
 * process that took the port first would answer the readiness check, and
 * every prompt would go to it.
 */
async function ownsPort(l: Live): Promise<boolean> {
  if (l.child.pid === null) return false;
  try {
    const r = await getRunner()('/usr/sbin/lsof', ['-nP', '-a', `-iTCP:${l.port}`, '-sTCP:LISTEN', '-t'], { timeoutMs: 10_000 });
    if (r.code !== 0) return false;
    const pids = r.stdout.split('\n').map((s) => s.trim()).filter(Boolean).map(Number);
    return pids.length > 0 && pids.every((p) => p === l.child.pid);
  } catch {
    return false;
  }
}

/** Starts the server for `model` over `adapter` under the trainer profile, on one loopback port, and waits until it answers. */
async function start(model: ModelRef, adapter: { id: string; path: string | null; base: string }): Promise<Live> {
  const python = trainerPython();
  if (!python) throw new Error('The trainer is not set up on this Mac');
  const base = adapter.base;
  const port = await pickPort();
  if (!Number.isInteger(port) || port < 1 || port > 65535 || RESERVED_PORTS.has(port)) throw new Error(`the mlx server may not use port ${port}`);
  const school = paths().school;
  const tmp = join(school, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const tail: string[] = [];
  const argv = wrap(
    // -I: no cwd or user site on the path, no PYTHON* variables; -B: no bytecode written into a venv it borrows.
    // mlx_lm.server through school.serve: the float16 base served in bfloat16, as it is trained (Dec 3)
    [python, '-I', '-B', '-c', SERVE_CODE, 'mlx_lm.server', '--model', base, ...(adapter.path === null ? [] : ['--adapter-path', adapter.path]), '--prompt-cache-bytes', `${MLX_PROMPT_CACHE_GB}GB`, '--host', LOOPBACK, '--port', String(port)],
    'trainer',
    { school, tmp, bindPort: port, name: 'trainer-serve.sb' },
    (line) => tail.push(`[palimpsest] ${line}`),
  );
  const child = getSpawner()(argv[0], argv.slice(1), {
    cwd: tmp,
    env: { ...trainerEnv(), HOME: tmp, TMPDIR: tmp },
    clearEnv: true,
  });
  const l: Live = { model, adapterId: adapter.id, base, port, url: `http://${LOOPBACK}:${port}`, child, inflight: 0, idle: null, exited: false, ended: null, drained: [], calls: new AbortController(), tail, threadDied: false, rootCause: null, inRoot: false };
  writePid(l, base);
  void (async () => {
    for await (const line of child.lines) {
      const text = line.line.slice(0, 500);
      readLine(l, text);
      tail.push(text);
      if (tail.length > 20) tail.shift();
    }
  })().catch(() => undefined);
  void child.done.then((d) => {
    l.exited = true;
    l.ended = d;
    clearIdle(l);
    if (current === l) current = null;
    l.calls.abort(new Error(`the mlx server for ${l.model} ended during the call (${endedWords(d)})${lastLines(l)}`));
    forgetPid(child.pid);
    for (const r of l.drained.splice(0)) r();
  });
  try {
    await waitReady(l);
    if (!(await ownsPort(l))) throw new Error(`port ${port} answered, but not from the mlx server the engine started`);
  } catch (err) {
    await stopLive(l, false);
    throw err;
  }
  return l;
}

/** Thrown when a graduate is asked for while a heavy train holds the machine: the model is unavailable, not broken. */
export class GraduatesDown extends Error {
  readonly unavailable = true;
  constructor(what: string) {
    super(`The Institute's graduates are not served while ${what} runs`);
    this.name = 'GraduatesDown';
  }
}

/** The reason a graduate is refused while the school is off. */
export const SCHOOL_OFF = 'the Institute is off';

/** Thrown when a graduate is asked for while the school is off: the model is unavailable, not broken. */
export class SchoolOff extends Error {
  readonly unavailable = true;
  constructor() {
    super(SCHOOL_OFF);
    this.name = 'SchoolOff';
  }
}

/** Thrown when a graduate of a base larger than A is asked for without the memory its base needs: unavailable, not broken. */
export class NoRoom extends Error {
  readonly unavailable = true;
  constructor(why: string) {
    super(why);
    this.name = 'NoRoom';
  }
}

/** Free memory in GB, as `vm_stat` gives it (rotation.ts `parseVmStat`), or null when it cannot be read. */
type FreeMemory = () => Promise<number | null>;

async function vmStatFreeGB(): Promise<number | null> {
  try {
    const r = await getRunner()('vm_stat', [], { timeoutMs: 5_000 });
    // loaded on use, as lora.ts is: rotation.ts reaches back into the market
    return r.code === 0 ? (await import('../school/rotation.js')).parseVmStat(r.stdout) : null;
  } catch {
    return null;
  }
}

let freeMemory: FreeMemory = vmStatFreeGB;

/** Replaces how the free memory is read before a graduate's server starts (tests), or `null` for `vm_stat`. */
export function setServeMemory(fn: FreeMemory | null): void {
  freeMemory = fn ?? vmStatFreeGB;
}

/**
 * Whether there is room to start a server for `model` now: null when there
 * is, else why not. Base A's graduates, and a graduation race's models (its
 * `mlx:lora-<id>` and base alone, which the race made room for), are never
 * held back. A graduate of a heavy base needs `GATE.minFreeGB` free, as its
 * train and its race do (rotation.ts `prepareHeavy`), but nothing is unloaded
 * or stopped for it in the day: a market job only waits for the room. A
 * graduate of another base larger than A needs its base's size and
 * `MLX_SERVE_MARGIN_GB`. `freedGB` is the memory of a running server that
 * would be stopped to make way, counted as free: the check is made before
 * anything is stopped, so a refusal leaves the running server alone.
 */
export async function roomFor(model: ModelRef, freedGB = 0): Promise<string | null> {
  if (baseOfRef(model) || LORA_REF.test(model)) return null;
  const spec = baseSpec(servedBaseOf(model));
  const a = baseSpec('a')!;
  if (!spec || (!spec.heavy && spec.gb <= a.gb)) return null;
  const need = spec.heavy ? GATE.minFreeGB : Math.ceil(spec.gb + MLX_SERVE_MARGIN_GB);
  const name = `base ${spec.id.toUpperCase()} (${spec.label})`;
  const read = await freeMemory();
  const free = read === null ? null : read + Math.max(0, freedGB);
  if (free === null) return `A graduate of ${name} is not served now: the free memory could not be read`;
  return free >= need ? null : `A graduate of ${name} is not served now: only ${Math.floor(free)} GB of memory free, it needs ${need}`;
}

/** The heavy trains holding the machine now, oldest first. */
const heavy: string[] = [];

/** What heavy train keeps the graduates down now, or null. */
export function heavyRunning(): string | null {
  return heavy[0] ?? null;
}

/**
 * A heavy train takes the machine (an arena build, a voyage, a LoRA): from
 * now no server starts, the running one lets its calls in flight finish
 * and stops, and a call for a graduate is refused (`GraduatesDown`) until
 * the returned function is called, once, as the train ends.
 */
export async function beginHeavy(what: string): Promise<() => void> {
  const entry = what;
  heavy.push(entry);
  let given = false;
  const giveBack = () => {
    if (given) return;
    given = true;
    const i = heavy.indexOf(entry);
    if (i >= 0) heavy.splice(i, 1);
  };
  try {
    await stopServer({ drain: true });
  } catch (err) {
    giveBack();
    throw err;
  }
  return giveBack;
}

/** The server for `model`, running and counted as in use: the caller must `release` it. */
function acquire(model: ModelRef, signal?: AbortSignal): Promise<Live> {
  return serialized(async () => {
    signal?.throwIfAborted();
    if (!getSettings().school.enabled) throw new SchoolOff();
    if (heavy.length) throw new GraduatesDown(heavy[0]);
    const adapter = await adapterFor(model);
    // a server whose generation thread died answers nothing again (Dec 13): it is stopped and a fresh one started
    if (current && !current.exited && current.threadDied) await stopLive(current, false);
    let l = current && !current.exited ? current : null;
    const replaced = l && (l.model !== model || l.adapterId !== adapter.id || l.base !== adapter.base) ? l : null;
    if (!l || replaced) {
      // the room is read before anything is stopped, the server it would replace counted as free: a refusal stops nothing
      const why = await roomFor(model, replaced ? gbOf(replaced.model) : 0);
      if (why) throw new NoRoom(why);
    }
    // a server up on another base (or another adapter) is stopped and started again on this one's
    if (replaced) {
      await stopLive(replaced, true);
      l = null;
    }
    if (!l) {
      l = await start(model, adapter);
      current = l;
    }
    clearIdle(l);
    l.inflight++;
    return l;
  });
}

function release(l: Live): void {
  l.inflight = Math.max(0, l.inflight - 1);
  if (l.inflight > 0) return;
  for (const r of l.drained.splice(0)) r();
  if (l.exited || current !== l) return;
  clearIdle(l);
  l.idle = timers.set(() => {
    void serialized(async () => {
      if (current === l && l.inflight === 0) await stopLive(l, false);
    });
  }, MLX_IDLE_MS);
}

/**
 * Starts the server for `model` (ruling 26) unless it is already the one
 * running; stops another graduate's server first. Resolves once the server
 * answers, with its idle timer armed.
 */
export async function ensureServer(model: ModelRef, signal?: AbortSignal): Promise<MlxServer> {
  const l = await acquire(model, signal);
  release(l);
  return view(l);
}

/**
 * Stops the running server, if any. With `drain`, its calls in flight end
 * first (before a heavy train takes the machine); without, they end with an
 * error at once (the school turned off, the engine stopping).
 */
export function stopServer(o: { drain?: boolean } = {}): Promise<void> {
  return serialized(async () => {
    if (current) await stopLive(current, o.drain === true);
  });
}

/** How a server ended, in words: its exit code or the signal that ended it. */
function endedWords(d: SpawnDone): string {
  if (d.signal) return `signal ${d.signal}`;
  if (d.code !== null) return `exit code ${d.code}`;
  return d.error ? `it could not run: ${d.error}` : 'no exit code';
}

/** mlx_lm.server's own line when its generation thread dies: `mlx_lm.server generation thread died: <the exception>`. */
const THREAD_DIED = /mlx_lm\.server generation thread died: ?(.*)$/;
/** A traceback's exception line: `RuntimeError: ...`, `mlx.core.Error: ...`, never an indented frame. */
const EXCEPTION_LINE = /^[A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning)\b(?::.*)?$/;

/**
 * Reads one server line for a dead generation thread (Dec 13). mlx_lm 0.32.2 logs
 * `generation thread died: <e>` with its traceback once, then fails every call with "generation
 * thread died" and a traceback of its own; on Dec 13 those later tracebacks pushed the first out of
 * the 20 lines kept, and the race's reason lost what killed the thread. The exception line ending
 * the first traceback (its type and message) is kept as the root cause, else the logged message.
 */
function readLine(l: Live, text: string): void {
  if (/generation thread died/.test(text)) l.threadDied = true;
  const died = THREAD_DIED.exec(text);
  if (died && l.rootCause === null) {
    l.rootCause = died[1].trim() || 'no message';
    l.inRoot = true;
    return;
  }
  // another call's own "RuntimeError: generation thread died" may come in among the root's lines
  if (l.inRoot && EXCEPTION_LINE.test(text.trim()) && !/^\s/.test(text) && !/generation thread died/.test(text)) {
    l.rootCause = text.trim();
    l.inRoot = false;
  }
}

/** The server's last lines, for a reason: what killed its generation thread first, when it died, then its log's last lines. */
function lastLines(l: Live): string {
  const root = l.rootCause === null ? '' : `; its generation thread died: ${l.rootCause.slice(0, 400)}`;
  const lines = l.tail.filter((x) => x.trim()).slice(-4);
  return root + (lines.length ? `; its last lines: ${lines.join(' | ').slice(-600)}` : '');
}

/** How long a call that lost its connection waits to learn whether the server ended. */
const ENDED_WAIT_MS = 1_500;

/**
 * A call whose connection failed, said plainly (Dec 12): Node's fetch said only "fetch failed" on
 * Dec 11 and 12, which named neither the model, nor whether the server had ended, nor what it last
 * wrote. The server ending is waited for a moment, since its socket closes before its exit is read.
 */
async function callFailure(l: Live, err: unknown): Promise<Error> {
  const e = err instanceof Error ? err : new Error(String(err));
  const code = (e as { code?: unknown }).code;
  // only a failed connection: an answer the server gave (a status, a body) already says what it is
  if (typeof code !== 'string') return e;
  if (!l.exited) {
    // an unref'd wait, so a call that failed as the engine stops never holds it open
    let wait: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([l.child.done, new Promise<void>((r) => (wait = setTimeout(r, ENDED_WAIT_MS)).unref())]);
    clearTimeout(wait);
  }
  if (l.exited && l.ended) return new Error(`the mlx server for ${l.model} ended during the call (${endedWords(l.ended)})${lastLines(l)}`);
  return new Error(`the mlx server for ${l.model} closed the call without a reply (${code}: ${e.message}); it is still running${lastLines(l)}`);
}

/** Whether a failed call shows its server's generation thread dead: the server said so in its log or its answer. */
function diedUnder(l: Live, err: unknown): boolean {
  return l.threadDied || (err instanceof Error && /generation thread died/.test(err.message));
}

/**
 * Runs `fn` on the server for `model`. A server whose generation thread died (Dec 13) fails every
 * call it is given while it stays up, so it is stopped and the call is made once more on a fresh
 * one; a second failure fails the call with its reason, so a crash that comes every time still ends.
 */
async function withServer<T>(model: ModelRef, signal: AbortSignal, fn: (url: string, signal: AbortSignal) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const l = await acquire(model, signal);
    const sig = AbortSignal.any([signal, l.calls.signal]);
    try {
      return await fn(l.url, sig);
    } catch (err) {
      // a stop (the caller's, its time, the server stopped or ended) keeps its own reason
      if (sig.aborted) throw err;
      const failure = await callFailure(l, err);
      if (!diedUnder(l, err)) throw failure;
      l.threadDied = true;
      // a dead server is stopped either way: the next call starts a fresh one
      await retire(l);
      if (attempt > 0 || signal.aborted) throw failure;
    } finally {
      release(l);
    }
  }
}

/** Stops `l` if it still runs, its calls in flight ending at once: a server whose generation thread died serves none of them. */
function retire(l: Live): Promise<void> {
  return serialized(async () => {
    if (!l.exited) await stopLive(l, false);
    else if (current === l) current = null;
  });
}

/* ------------------------------------------------------------------ */
/* The transport                                                       */
/* ------------------------------------------------------------------ */

interface OpenAIToolCall {
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

interface OpenAIReply {
  choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  error?: unknown;
}

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);

function toOpenAIMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    switch (m.role) {
      case 'system':
        return { role: 'system', content: m.content };
      case 'user':
        // a graduate reads text alone: screenshots are never sent
        return { role: 'user', content: m.content };
      case 'assistant':
        return {
          role: 'assistant',
          content: m.content,
          ...(m.toolCalls.length
            ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) } })) }
            : {}),
        };
      case 'tool':
        return { role: 'tool', tool_call_id: m.callId, name: m.name, content: m.content };
    }
  });
}

function toOpenAITools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

/** What a stopped call rejects with: the signal's own reason, as fetch did. */
const stopped = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('This operation was aborted', 'AbortError');

/**
 * One chat completion, posted with node:http rather than fetch (Dec 12). mlx_lm.server sends a
 * reply's headers only once the whole reply is written, and Node's fetch (undici) gives up on
 * headers after 300 s, as "fetch failed": a long call by Devstral, writing a whole file, hit that
 * before the call's own time (CALL_MAX_MS) did, and stopped a sealed race as the machine's failure
 * where it was the racer's slowness. Here only `signal` (the caller's stop and the call's time) ends
 * a call. A connection that fails rejects with node's error and its `code`, which `withServer` reads.
 */
function post(url: string, body: object, signal: AbortSignal): Promise<OpenAIReply> {
  return new Promise<OpenAIReply>((resolve, reject) => {
    if (signal.aborted) {
      reject(stopped(signal));
      return;
    }
    const data = Buffer.from(JSON.stringify(body));
    const u = new URL('/v1/chat/completions', url);
    let settled = false;
    const finish = (err: unknown, reply?: OpenAIReply): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err !== null) reject(err);
      else resolve(reply!);
    };
    const req = httpRequest(
      { host: u.hostname, port: u.port, path: u.pathname, method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': String(data.length) } },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            finish(new Error('the mlx server answered with too much'));
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on('error', (err) => finish(err));
        // a reply whose connection closed before its end with no error said is a failed connection all the same
        res.on('close', () => finish(Object.assign(new Error('the reply ended before it was whole'), { code: 'ECONNRESET' })));
        res.on('end', () => {
          if (settled) return;
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) return finish(new Error(`the mlx server answered ${status}: ${text.slice(0, 500)}`));
          let reply: OpenAIReply;
          try {
            reply = JSON.parse(text) as OpenAIReply;
          } catch (err) {
            return finish(err);
          }
          if (reply.error !== undefined) return finish(new Error(`mlx: ${JSON.stringify(reply.error).slice(0, 500)}`));
          finish(null, reply);
        });
      },
    );
    const onAbort = (): void => {
      finish(stopped(signal));
      req.destroy();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => finish(err));
    req.end(data);
  });
}

/** Arguments as the model gave them: parsed JSON when they parse, else the raw text for the loop to refuse. */
function args(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const TOOL_TAG = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
const MISTRAL_CALLS = '[TOOL_CALLS]';
const MISTRAL_NAMED = /^([A-Za-z0-9_.-]+)\[ARGS\]([\s\S]*)$/;

/**
 * Mistral's tool calls in the text (Devstral, base C): `[TOOL_CALLS]name[ARGS]{...}`, one marker a
 * call, or the older `[TOOL_CALLS][{"name", "arguments"}, ...]`. The text before the first marker is
 * kept; a closing `</s>` is dropped. Null when there is no marker or any call cannot be read, so a
 * malformed reply stays text and makes no call.
 */
function mistralCalls(content: string): { text: string; calls: ToolCall[] } | null {
  const at = content.indexOf(MISTRAL_CALLS);
  if (at < 0) return null;
  const parts = content.slice(at + MISTRAL_CALLS.length).replace(/<\/s>\s*$/, '').split(MISTRAL_CALLS);
  const calls: ToolCall[] = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (part.startsWith('[')) {
      let list: unknown;
      try {
        list = JSON.parse(part);
      } catch {
        return null;
      }
      if (!Array.isArray(list) || list.length === 0) return null;
      for (const v of list as Array<{ name?: unknown; arguments?: unknown }>) {
        if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name) return null;
        calls.push({ id: `call_${calls.length}`, name: v.name, arguments: args(v.arguments) });
      }
      continue;
    }
    const m = MISTRAL_NAMED.exec(part);
    if (!m) return null;
    calls.push({ id: `call_${calls.length}`, name: m[1], arguments: args(m[2].trim()) });
  }
  return calls.length ? { text: content.slice(0, at).trim(), calls } : null;
}

/** The reply's text and its tool calls: the server's parsed calls, else Qwen's `<tool_call>` tags read out of the text. */
export function readReply(reply: OpenAIReply): { text: string; calls: ToolCall[] } {
  const message = reply.choices?.[0]?.message;
  let text = typeof message?.content === 'string' ? message.content : '';
  const calls: ToolCall[] = [];
  if (Array.isArray(message?.tool_calls) && message.tool_calls.length) {
    message.tool_calls.forEach((c: OpenAIToolCall, n: number) => {
      calls.push({ id: typeof c?.id === 'string' && c.id ? c.id : `call_${n}`, name: String(c?.function?.name ?? ''), arguments: args(c?.function?.arguments) });
    });
    return { text, calls };
  }
  const mistral = mistralCalls(text);
  if (mistral) return mistral;
  let n = 0;
  text = text.replace(TOOL_TAG, (whole, inner: string) => {
    try {
      const v = JSON.parse(inner) as { name?: unknown; arguments?: unknown };
      if (!v || typeof v !== 'object' || typeof v.name !== 'string') return whole;
      calls.push({ id: `call_${n++}`, name: v.name, arguments: args(v.arguments) });
      return '';
    } catch {
      return whole;
    }
  });
  return { text: calls.length ? text.trim() : text, calls };
}

/** The transport the tool loop talks through: one unstreamed chat completion per turn, with the tools. */
export function mlxTransport(model: ModelRef): ChatTransport {
  return {
    async *chat(messages, tools, signal): AsyncGenerator<ChatChunk> {
      const started = Date.now();
      let reply: OpenAIReply;
      try {
        reply = await withServer(model, signal, (url, sig) =>
          post(url, { messages: toOpenAIMessages(messages), ...(tools.length ? { tools: toOpenAITools(tools) } : {}), stream: false, max_tokens: MLX_MAX_TOKENS }, sig),
        );
      } catch (err) {
        // the machine was busy until the call failed: its seconds are charged
        yield { type: 'usage', usage: { seconds: (Date.now() - started) / 1000 } };
        throw err;
      }
      const { text, calls } = readReply(reply);
      if (text) yield { type: 'text', text };
      for (const call of calls) yield { type: 'tool_call', call };
      yield { type: 'usage', usage: { input: num(reply.usage?.prompt_tokens), output: num(reply.usage?.completion_tokens), seconds: (Date.now() - started) / 1000 } };
    },
  };
}

/* ------------------------------------------------------------------ */
/* The provider                                                        */
/* ------------------------------------------------------------------ */

/** Seconds on the machine as usage, its credits at the size of the base it ran over (`gbOf`). */
function usageOf(seconds: number, gb: number = MLX_GB): Usage {
  return { weightedTokens: 0, seconds: Math.round(seconds * 1000) / 1000, usd: 0, credits: Math.round(localCredits(seconds, gb) * 1e6) / 1e6 };
}

/** One call with no tools: the reply's text and its seconds, stopped by the signal or after `maxMs`; a failure carries its seconds. */
async function once(model: ModelRef, messages: ChatMessage[], signal: AbortSignal, maxMs: number): Promise<{ text: string; usage: Usage }> {
  signal.throwIfAborted();
  const started = Date.now();
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(new Error(CALL_TIMEOUT)), Math.max(1, Math.min(maxMs, CALL_MAX_MS)));
  const gb = gbOf(model);
  try {
    const reply = await withServer(model, ctl.signal, (url, sig) => post(url, { messages: toOpenAIMessages(messages), stream: false, max_tokens: MLX_MAX_TOKENS }, sig));
    return { text: readReply(reply).text, usage: usageOf((Date.now() - started) / 1000, gb) };
  } catch (err) {
    throw withSpent(err instanceof Error ? err : new Error(String(err)), usageOf((Date.now() - started) / 1000, gb));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export { isGraduateWorker };

function mlxRef(model: string): ModelRef {
  if (!/^mlx:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(model)) throw new Error(`bad mlx model name ${JSON.stringify(model.slice(0, 80))}`);
  return model as ModelRef;
}

export function mlxProvider(): Provider {
  return {
    kind: 'mlx',

    /** One turn for the school: the schema asked for in words and read back; the caller charges the usage. */
    async complete(i: CompleteInput): Promise<CompleteResult> {
      const model = mlxRef(i.model);
      const turns = i.turns.map((t, n) => ({
        role: t.role,
        content: n === i.turns.length - 1 && i.schema ? askForSchema(t.content, i.schema) : t.content,
      }));
      const messages: ChatMessage[] = [
        { role: 'system', content: i.system },
        ...turns.map((t): ChatMessage => (t.role === 'user' ? { role: 'user', content: t.content } : { role: 'assistant', content: t.content, toolCalls: [] })),
      ];
      const out = await once(model, messages, i.signal, i.maxMs);
      return { text: out.text, json: i.schema ? parseAnswer(out.text) : null, usage: out.usage };
    },

    async work(i) {
      let model: ModelRef;
      try {
        model = mlxRef(i.agent.model);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        i.log({ at: new Date().toISOString(), kind: 'engine', text: `mlx run crashed: ${reason}` });
        return { summary: '', usage: usageOf(0), ended: 'crashed', reason };
      }
      // the school is off: no graduate is served, so the job goes back to the board unspent
      if (!getSettings().school.enabled) {
        i.log({ at: new Date().toISOString(), kind: 'engine', text: SCHOOL_OFF });
        return { summary: '', usage: usageOf(0), ended: 'crashed', reason: SCHOOL_OFF, spendsAttempt: false };
      }
      // a heavy train holds the machine: the model is unavailable, so the job goes back to the board unspent
      const down = heavyRunning();
      if (down) {
        const reason = new GraduatesDown(down).message;
        i.log({ at: new Date().toISOString(), kind: 'engine', text: reason });
        return { summary: '', usage: usageOf(0), ended: 'crashed', reason, spendsAttempt: false };
      }
      const gb = gbOf(model);
      let refused: string | null = null;
      // a graduate works in the form it was trained on: one JSON answer of edits, a second after failing tests (grad-work.ts)
      if (isGraduateWorker(i.agent)) {
        // loaded on use: it reaches lora.ts, which reaches back into the market
        const { gradWork } = await import('./grad-work.js');
        const r = await gradWork(
          i,
          async (messages, signal) => {
            const started = Date.now();
            try {
              const reply = await withServer(model, signal, (url, sig) => post(url, { messages, stream: false, max_tokens: MLX_MAX_TOKENS }, sig));
              return { text: readReply(reply).text, seconds: (Date.now() - started) / 1000 };
            } catch (err) {
              if (err instanceof GraduatesDown || err instanceof NoRoom) refused = err.message;
              throw withSpent(err instanceof Error ? err : new Error(String(err)), usageOf((Date.now() - started) / 1000, gb));
            }
          },
          { creditsFor: (s) => localCredits(s, gb) },
        );
        if (refused !== null && r.ended === 'crashed') return { ...r, reason: refused, spendsAttempt: false as const };
        if (r.ended === 'crashed' && !getSettings().school.enabled) return { ...r, reason: SCHOOL_OFF, spendsAttempt: false as const };
        return r;
      }
      const inner = mlxTransport(model);
      const transport: ChatTransport = {
        async *chat(messages, tools, signal) {
          try {
            yield* inner.chat(messages, tools, signal);
          } catch (err) {
            if (err instanceof GraduatesDown || err instanceof NoRoom) refused = err.message;
            throw err;
          }
        },
      };
      const r = await runToolLoop(transport, i, {
        maxTurns: i.caps.maxTurns,
        maxMs: i.caps.maxMinutes * 60_000,
        creditsFor: (u) => localCredits(u.seconds, gb),
      });
      // a train took the machine between turns, or there was no room for its base: unavailable, not the agent's failure
      if (refused !== null && r.ended === 'crashed') return { ...r, reason: refused, spendsAttempt: false as const };
      // the school was turned off mid-run, its server stopped under the call: unavailable too, the firm's attempt kept
      if (r.ended === 'crashed' && !getSettings().school.enabled) return { ...r, reason: SCHOOL_OFF, spendsAttempt: false as const };
      return r;
    },

    /** The README audit on a graduate: the local audit's tools, caps and result size, as on Ollama. */
    async audit(i: AuditInput): Promise<AuditResult> {
      let model: ModelRef;
      try {
        model = mlxRef(i.model);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        i.log({ at: new Date().toISOString(), kind: 'engine', text: `mlx audit crashed: ${reason}` });
        return { answer: null, text: '', usage: usageOf(0), ended: 'crashed', reason };
      }
      const commands = checkCommands(i.checks);
      const r = await runLoop({
        transport: mlxTransport(model),
        runId: i.auditId,
        dir: i.dir,
        system: AUDIT_PERSONA,
        user: auditPrompt(i),
        tools: auditLoopTools(commands),
        finish: 'json',
        resultCap: AUDIT_LOCAL_RESULT,
        allowedCommands: commands,
        maxTurns: Math.min(i.caps.maxTurns, AUDIT_CAPS.local.maxTurns),
        maxMs: Math.min(i.caps.maxMinutes, AUDIT_CAPS.local.maxMinutes) * 60_000,
        creditsFor: (u) => localCredits(u.seconds, gbOf(model)),
        log: i.log,
        onProgress: i.onProgress,
        signal: i.signal,
        caps: i.caps,
      });
      return { answer: r.answer, text: r.summary, usage: r.usage, ended: r.ended, reason: r.reason };
    },

    async plan(i: PlanInput, signal) {
      const model = mlxRef(i.agent.model);
      const out = await once(model, [{ role: 'system', content: systemPrompt(i.persona, i.agent.instructions) }, { role: 'user', content: `${planPrompt(i)}\n${PLAN_JSON}\n` }], signal, CALL_MAX_MS);
      return { ...planAnswer(parseAnswer(out.text), 'mlx'), usage: out.usage };
    },

    async review(i: ReviewInput, signal) {
      const model = mlxRef(i.agent.model);
      const out = await once(model, [{ role: 'system', content: systemPrompt(i.persona, i.agent.instructions) }, { role: 'user', content: `${reviewPrompt(i)}\n${REVIEW_JSON}\n` }], signal, CALL_MAX_MS);
      return { ...reviewAnswer(parseAnswer(out.text), 'mlx'), usage: out.usage };
    },

    /**
     * Refused: the design judges are fixed models (the vision judge and the
     * text judge, never an `mlx:` one), a judge's input names no graduate to
     * serve, and a graduate cannot see the screenshots it would score.
     */
    async judge(_i: JudgeInput, _signal) {
      throw new Error('mlx judge: a graduate is never a design judge (it cannot see screenshots, and the judge input names no graduate)');
    },
  };
}
