/**
 * The JavaScript package managers a run's commands use (pnpm and yarn),
 * provisioned by the engine outside the sandbox (Dec 3).
 *
 * The node toolchain's `pnpm` and `yarn` are corepack shims. Inside the tool
 * profile corepack fails before it starts: it reads every package.json from
 * the working directory up to the filesystem root, the one in his home is
 * read-denied (EPERM, which corepack does not skip), and its download cache
 * is the run's own empty fake home. On Dec 3 four Dependabot runs on
 * ONEXUS-Agents (site/pnpm-lock.yaml) could not run pnpm at all and ended
 * with no change, spending both attempts on two jobs.
 *
 * So, before a run whose clone uses pnpm or yarn, the engine installs the
 * exact versions it needs with the host's own corepack (which checks each
 * download's signature) into `<data home>/toolchains/corepack`, and writes
 * shims to `<data home>/toolchains/bin`. Every sandboxed command finds those
 * shims first on its PATH (sandbox.ts childEnv), and the whole folder is a
 * read-only toolchain of the tool profile: a run can run the managers and
 * never change them. The shim (pm-shim.cjs) picks the version and runs it
 * in-process, with no network and no walk past the repo.
 *
 * The sandbox's egress rules are unchanged: the managers' own installs still
 * reach only the registries the run's stage lists.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getRunner, realRunner, type Runner } from '../exec.js';
import { home } from '../home.js';
import type { RunLogLine } from './provider.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHIM_SOURCE = join(HERE, 'pm-shim.cjs');

interface Project {
  pin: { name: string; version: string | null; spec: string } | null;
  lockMajor: number | null;
}
interface ShimModule {
  choose(manager: 'pnpm' | 'yarn', project: Project, available: string[]): { version: string; exact: boolean; why: string } | null;
  wanted(manager: 'pnpm' | 'yarn', project: Project): { want: string; spec: string; why: string };
  readProject(cwd: string): Project;
  pnpmMajorForLockfile(text: string): number | null;
  TOOLS: Record<string, { manager: 'pnpm' | 'yarn'; bin: string }>;
  PNPM_BY_MAJOR: Record<number, string>;
  /** The variable a command sets to run the pnpm the repo's CI runs (refresh.ts). */
  CI_PNPM_ENV: string;
}

/** The shim's own logic, loaded from the file the sandbox runs, so the engine provisions what the shim will pick. */
export const shim: ShimModule = createRequire(import.meta.url)(SHIM_SOURCE) as ShimModule;

/** The folder under the data home that holds the provisioned managers: a read-only toolchain of every run. */
export const TOOLCHAINS = 'toolchains';

/** `<data home>/toolchains`. */
export function toolchainsDir(): string {
  return join(home(), TOOLCHAINS);
}

/** Where the shims live (first on every sandboxed PATH once there). */
export function shimBin(root: string): string {
  return join(root, 'bin');
}

/** The managers' cache (corepack's COREPACK_HOME layout: `v1/<name>/<version>`). */
export function corepackHome(root: string): string {
  return join(root, 'corepack');
}

/** The toolchains folder when it holds shims, else null; never throws (a test with no data home gets null). */
export function provisionedRoot(): string | null {
  try {
    const root = toolchainsDir();
    return existsSync(join(shimBin(root), 'pnpm')) ? root : null;
  } catch {
    return null;
  }
}

/** Lockfiles and manifests are looked for this deep in a clone (site/pnpm-lock.yaml is depth 1). */
const MAX_DEPTH = 4;
const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'target', 'dist', 'build', '.next']);

/** The folders of `dir` (itself included) that hold a package.json, pnpm-lock.yaml or yarn.lock, to MAX_DEPTH. */
function projectDirs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    if (names.some((n) => n === 'package.json' || n === 'pnpm-lock.yaml' || n === 'yarn.lock')) out.push(d);
    if (depth >= MAX_DEPTH) return;
    for (const n of names.sort()) {
      if (SKIP.has(n) || n.startsWith('.')) continue;
      const p = join(d, n);
      let isDir = false;
      try {
        isDir = lstatSync(p).isDirectory();
      } catch {
        isDir = false;
      }
      if (isDir) walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  return out;
}

export interface Needed {
  /** Exact specs to provision, e.g. `pnpm@9.15.9` or `pnpm@9.12.0+sha512.<hex>`, at most MAX_SPECS. */
  specs: string[];
  /** The managers the clone uses, for the log. */
  managers: Array<'pnpm' | 'yarn'>;
  /** Specs past MAX_SPECS, named and never installed. */
  dropped: string[];
}

/** The most manager versions one clone has provisioned: each is a download and disk, and the clone chooses them. */
export const MAX_SPECS = 2;

/**
 * The manager versions a clone's projects need: for each folder with a
 * pnpm-lock.yaml or yarn.lock (or a packageManager pin naming pnpm or yarn),
 * what the shim would pick there.
 */
export function neededSpecs(dir: string): Needed {
  // In the order the folders are found (the root first): the cap keeps the clone's main projects.
  const specs = new Set<string>();
  const managers = new Set<'pnpm' | 'yarn'>();
  for (const d of projectDirs(dir)) {
    const project = shim.readProject(d);
    const uses: Array<'pnpm' | 'yarn'> = [];
    if (isFile(join(d, 'pnpm-lock.yaml')) || project.pin?.name === 'pnpm') uses.push('pnpm');
    if (isFile(join(d, 'yarn.lock')) || project.pin?.name === 'yarn') uses.push('yarn');
    for (const m of uses) {
      managers.add(m);
      specs.add(shim.wanted(m, project).spec);
    }
  }
  const all = [...specs];
  return { specs: all.slice(0, MAX_SPECS), managers: [...managers].sort(), dropped: all.slice(MAX_SPECS) };
}

function isFile(p: string): boolean {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
}

/** `pnpm@9.12.0+sha512.abc` as its name and version. */
function nameVersion(spec: string): { name: string; version: string } {
  const at = spec.indexOf('@');
  return { name: spec.slice(0, at), version: spec.slice(at + 1).split('+')[0] };
}

/** Whether `spec` is already in the cache under `root`. */
export function isProvisioned(spec: string, root: string): boolean {
  const { name, version } = nameVersion(spec);
  return existsSync(join(corepackHome(root), 'v1', name, version, '.corepack'));
}

/** The host's corepack script beside the engine's node, or null when that node ships none. */
export function hostCorepack(execPath: string = process.execPath): string | null {
  let bin: string;
  try {
    bin = dirname(realpathSync.native(execPath));
  } catch {
    return null;
  }
  for (const p of [join(bin, 'corepack'), join(dirname(bin), 'lib', 'node_modules', 'corepack', 'dist', 'corepack.js')]) {
    try {
      return realpathSync.native(p);
    } catch {
      // try the next
    }
  }
  return null;
}

/** The shim scripts, one per tool, each running the shim with node. */
function shimScript(nodeBin: string, shimFile: string, tool: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\n# Palimpsest: runs the provisioned ${tool} (package-managers.ts), never corepack's download.\nexec ${q(nodeBin)} ${q(shimFile)} ${tool} "$@"\n`;
}

function writeIfChanged(path: string, text: string, mode: number): void {
  try {
    if (readFileSync(path, 'utf8') === text) return;
  } catch {
    // not there yet
  }
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

/** Writes the shim and its per-tool scripts under `root` (idempotent; they run `nodeBin`). */
export function installShims(root: string, nodeBin: string = process.execPath): void {
  const bin = shimBin(root);
  mkdirSync(bin, { recursive: true });
  const shimFile = join(root, 'pm-shim.cjs');
  writeIfChanged(shimFile, readFileSync(SHIM_SOURCE, 'utf8'), 0o444);
  let node = nodeBin;
  try {
    node = realpathSync.native(nodeBin);
  } catch {
    // keep it as given
  }
  for (const tool of Object.keys(shim.TOOLS)) writeIfChanged(join(bin, tool), shimScript(node, shimFile, tool), 0o555);
}

export interface ProvisionOptions {
  /** The toolchains folder (default `<data home>/toolchains`). */
  root?: string;
  /** Runs the host's corepack (default the engine's runner). */
  runner?: Runner;
  /** The host corepack script (default the one beside the engine's node). */
  corepack?: string | null;
  log?: (line: RunLogLine) => void;
  /**
   * Exact pnpm versions to provision beside what the clone asks for: the one the repo's CI runs, read from its
   * workflows (refresh.ts). Only `pnpm@x.y.z`; anything else is ignored.
   */
  extra?: string[];
}

export interface Provisioned {
  /** What the clone needs (at most MAX_SPECS). */
  specs: string[];
  /** What this call installed (the rest was already there). */
  installed: string[];
  /** Versions the clone asks for that the registry does not have: the repo's pin, not the engine's failure. */
  skipped: Array<{ spec: string; why: string }>;
}

/** corepack's words when the registry has no such version (HTTP 404 for the tarball). */
const NO_SUCH_VERSION = /Server answered with HTTP 404 when performing the request/;

/** One provisioning at a time: two runs never write the cache at once. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Makes sure every manager version `dir` needs is in the toolchains cache,
 * installing what is missing with the host's corepack (outside the sandbox,
 * with the network), and that the shims are written. Throws, naming what
 * failed, when a version cannot be installed: the caller ends the run as
 * the engine's failure.
 */
export function provisionPackageManagers(dir: string, o: ProvisionOptions = {}): Promise<Provisioned> {
  const next = queue.catch(() => {}).then(() => provisionNow(dir, o));
  queue = next.catch(() => {});
  return next;
}

async function provisionNow(dir: string, o: ProvisionOptions): Promise<Provisioned> {
  const needed = neededSpecs(dir);
  const { dropped } = needed;
  const specs = [...new Set([...needed.specs, ...(o.extra ?? []).filter((x) => /^pnpm@\d+\.\d+\.\d+$/.test(x))])];
  const note = (text: string) => o.log?.({ at: new Date().toISOString(), kind: 'engine', text: `[palimpsest] ${text}` });
  if (dropped.length) note(`the clone asks for more than ${MAX_SPECS} package manager versions; not provisioned: ${dropped.join(', ')}`);
  if (!specs.length) return { specs, installed: [], skipped: [] };
  const root = o.root ?? toolchainsDir();
  mkdirSync(corepackHome(root), { recursive: true });
  const missing = specs.filter((s) => !isProvisioned(s, root));
  const installed: string[] = [];
  const skipped: Provisioned['skipped'] = [];
  if (missing.length) {
    const runner = o.runner ?? getRunner();
    // Never the network from a test: one that reaches here without a fake runner fails loudly (test safety rule 4).
    if (runner === realRunner && process.env.NODE_TEST_CONTEXT) throw new Error(`corepack install ${missing.join(' ')} refused in tests: pass a fake runner`);
    const script = o.corepack === undefined ? hostCorepack() : o.corepack;
    if (!script) throw new Error(`the engine could not provide ${missing.join(', ')}: its node (${process.execPath}) has no corepack`);
    note(`provisioning ${missing.join(', ')} for the run (host corepack, outside the sandbox)`);
    const env: Record<string, string> = {
      PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: root,
      COREPACK_HOME: corepackHome(root),
      COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      COREPACK_ENABLE_AUTO_PIN: '0',
    };
    // One version per call, so a pin the registry lacks never blocks the others.
    for (const spec of missing) {
      const r = await runner(process.execPath, [script, 'install', '-g', spec], { cwd: root, env, timeoutMs: 5 * 60_000 });
      if (r.code === 0 && isProvisioned(spec, root)) {
        installed.push(spec);
        continue;
      }
      const out = `${r.stderr}\n${r.stdout}`;
      if (r.code !== 0 && NO_SUCH_VERSION.test(out)) {
        const why = 'the registry has no such version (corepack got HTTP 404): the repo pins a version that does not exist';
        skipped.push({ spec, why });
        note(`not provisioned: ${spec}, ${why}`);
        continue;
      }
      const tail = out.trim().split('\n').slice(-4).join(' ');
      throw new Error(`the engine could not provide ${spec}: corepack install exited ${r.code}${tail ? `: ${tail}` : ''}`);
    }
  }
  installShims(root);
  return { specs, installed, skipped };
}
