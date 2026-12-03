/**
 * A run that ends with no change because the engine failed to give it the
 * repo's own package manager is the engine's failure, not the agent's
 * (Dec 3: four Dependabot runs on ONEXUS-Agents could not start pnpm, a
 * corepack shim the sandbox breaks, and each spent an attempt and kept its
 * firm off the job).
 *
 * The live rule (runs.ts) never reads what the agent's commands printed: an
 * agent can print anything (`echo "pnpm: command not found"`). At a
 * no-change end in a clone with a pnpm or yarn lockfile, the engine itself
 * runs `<manager> --version` in that lockfile's folder, under the run's own
 * sandbox and environment, and the run is the engine's only when that probe
 * fails. managerFolders says where to probe.
 *
 * missingManager reads a log line: only the one-off repair of the Dec 3 runs
 * (tools/repair-toolchain-runs.ts, a dry-run plan he reads) uses it, on logs
 * written before the probe existed.
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { RunLogLine } from './provider.js';

export type PackageManager = 'npm' | 'pnpm' | 'yarn';

const LOCKFILES: Record<string, PackageManager> = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
};

const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'target', 'dist', 'build']);

/** Each package manager of a clone with the first folder (relative, `.` for the root) holding its lockfile, root first, four folders deep. */
export function managerFolders(dir: string, maxDepth = 4): Array<{ manager: PackageManager; folder: string }> {
  const first = new Map<PackageManager, string>();
  const walk = (d: string, rel: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      return;
    }
    for (const n of names) {
      const m = Object.hasOwn(LOCKFILES, n) ? LOCKFILES[n] : undefined;
      if (m && !first.has(m) && isFile(join(d, n))) first.set(m, rel);
    }
    if (depth >= maxDepth) return;
    for (const n of names) {
      if (SKIP.has(n) || n.startsWith('.')) continue;
      try {
        if (lstatSync(join(d, n)).isDirectory()) walk(join(d, n), rel === '.' ? n : `${rel}/${n}`, depth + 1);
      } catch {
        // gone or unreadable
      }
    }
  };
  walk(dir, '.', 0);
  return (['npm', 'pnpm', 'yarn'] as const).filter((m) => first.has(m)).map((m) => ({ manager: m, folder: first.get(m) as string }));
}

function isFile(p: string): boolean {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
}

/** The package managers a clone's lockfiles belong to, searched four folders deep (site/pnpm-lock.yaml is one). */
export function repoManagers(dir: string, maxDepth = 4): PackageManager[] {
  const found = new Set<PackageManager>();
  const walk = (d: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) if (Object.hasOwn(LOCKFILES, n) && existsSync(join(d, n))) found.add(LOCKFILES[n]);
    if (depth >= maxDepth) return;
    for (const n of names) {
      if (SKIP.has(n) || n.startsWith('.')) continue;
      try {
        if (lstatSync(join(d, n)).isDirectory()) walk(join(d, n), depth + 1);
      } catch {
        // gone or unreadable
      }
    }
  };
  walk(dir, 0);
  return (['npm', 'pnpm', 'yarn'] as const).filter((m) => found.has(m));
}

/** True for a line of a command's own output: a streamed stdout or stderr line, or a tool result. Never a tool call's input or the agent's text. */
export function isCommandOutput(line: RunLogLine): boolean {
  if (line.kind !== 'tool') return false;
  const data = (line.data ?? {}) as Record<string, unknown>;
  if (data.stream === 'stdout' || data.stream === 'stderr') return true;
  return typeof data.id === 'string' && /^(?:stdout|stderr):/.test(line.text);
}

/** Corepack failing to start a manager: a frame of its own stack, or its download of pnpm or yarn refused. */
const COREPACK = [/node_modules[\\/]corepack[\\/]dist[\\/]/, /Error when performing the request to https?:\/\/\S+\/(?:pnpm|yarn)\b/, /\bcorepack\b.*\b(?:Usage Error|Internal Error)\b/i];

const BY_TOOL: Record<string, PackageManager> = { npm: 'npm', npx: 'npm', pnpm: 'pnpm', pnpx: 'pnpm', yarn: 'yarn', yarnpkg: 'yarn' };
/** The shell's "not found" for a manager (sh, bash and zsh's wordings), and the engine's shim saying a version is not provisioned. */
const NOT_FOUND = [/(?:^|[\s:])(npm|npx|pnpm|pnpx|yarn|yarnpkg): (?:command )?not found\b/m, /\bcommand not found: (npm|npx|pnpm|pnpx|yarn|yarnpkg)\b/, /\bpalimpsest: (pnpm|yarn) \S+ is not provisioned\b/];

/**
 * What a command's output line says about `managers` (the clone's own):
 * the manager that could not start, or null. Corepack serves pnpm and yarn
 * alone, so its failure counts only for a clone that uses one of them.
 */
export function missingManager(line: RunLogLine, managers: PackageManager[]): PackageManager | null {
  if (!isCommandOutput(line)) return null;
  const text = line.text;
  for (const re of NOT_FOUND) {
    const m = re.exec(text);
    const tool = m ? BY_TOOL[m[1]] : undefined;
    if (tool && managers.includes(tool)) return tool;
  }
  if (COREPACK.some((re) => re.test(text))) return managers.find((m) => m === 'pnpm' || m === 'yarn') ?? null;
  return null;
}

/** Why a run with no change is the engine's: the reason it ends with. */
export function toolchainFaultReason(manager: PackageManager): string {
  return `The run finished without changing anything because the engine could not provide ${manager}, the repo's own package manager, inside the sandbox; that is the engine's failure, not the agent's.`;
}
