/**
 * The deploy check (Dec 1): what Vercel would build, run before the change
 * ships, on a repo that deploys there.
 *
 * Job job-f871c5a6bf29 on AllStreets/F1PixelCup added `"build": "node
 * tools/build.js"` to package.json. Vercel runs `npm run build` whenever
 * package.json has a build script, and the repo's .vercelignore leaves
 * tools/ out, so every production deploy after the merge failed with
 * "Cannot find module '/vercel/path0/tools/build.js'". The inspection passed
 * it: its own build check was a `node --check` loop, and nothing knew about
 * the deploy.
 *
 * So a repo deploys to Vercel when its head has vercel.json, .vercel/ or
 * .vercelignore at the root, or when GitHub lists Vercel deployments on it
 * (read once per repo and cached). When the change touches package.json's
 * scripts, vercel.json, .vercelignore or any file the build names, the
 * inspection adds a `deploy` check: in a scratch clone of the head with the
 * files .vercelignore names removed, the repo's install (if it has one),
 * then the build Vercel runs: vercel.json's buildCommand when it sets one,
 * else `npm run build` when package.json has a build script. Everything runs
 * through runCheck under the same tool sandbox and time caps as the other
 * checks. This file holds the pure reading; inspect.ts runs it.
 */
import { posix } from 'node:path';

import { getRunner, realRunner } from '../exec.js';
import { hasVercelDeployments } from '../github.js';
import { onRealDataHome } from '../home.js';

/** The root entries that say a repo deploys to Vercel. */
export const VERCEL_FILES = ['vercel.json', '.vercel', '.vercelignore'] as const;

/** Whether a repo root holding `names` deploys to Vercel by its own files. */
export function vercelSignals(names: Iterable<string>): boolean {
  const set = new Set(names);
  return VERCEL_FILES.some((n) => set.has(n));
}

/** How long a repo's GitHub deployments answer stands before it is read again. */
export const DEPLOYMENTS_CACHE_MS = 24 * 3600_000;
const deploymentsCache = new Map<string, { at: number; vercel: boolean }>();

/** Forgets every cached GitHub deployments answer (tests). */
export function resetDeployCache(): void {
  deploymentsCache.clear();
}

/**
 * Whether GitHub lists Vercel deployments on the repo, cached per repo for
 * DEPLOYMENTS_CACHE_MS. A read that fails answers false and is not cached,
 * so a GitHub hiccup never adds a check and is asked again next time. Away
 * from the real data home with the real runner (a test, a sample home),
 * GitHub is never asked and the answer is false.
 */
export async function deploysViaGitHub(fullName: string, now: number = Date.now()): Promise<boolean> {
  if (getRunner() === realRunner && !onRealDataHome()) return false;
  const had = deploymentsCache.get(fullName);
  if (had && now - had.at < DEPLOYMENTS_CACHE_MS) return had.vercel;
  try {
    const vercel = await hasVercelDeployments(fullName);
    deploymentsCache.set(fullName, { at: now, vercel });
    return vercel;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- .vercelignore

/** The patterns of a .vercelignore (gitignore's syntax): no blank lines, no comments; negations are kept with their `!`. */
export function parseIgnore(text: string | null): string[] {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l && !l.startsWith('#'));
}

/** The longest .vercelignore pattern the city reads, and the most `*` one may hold: past either, the deploy check is not judged. */
export const MAX_PATTERN_CHARS = 200;
export const MAX_PATTERN_STARS = 10;
/** The most patterns a .vercelignore may hold. */
export const MAX_PATTERNS = 100;
/** The most alternatives `{a,b}` may make of one pattern. */
const MAX_ALTERNATIVES = 32;

/** Why a .vercelignore is past what the city reads, in plain words, or null when it is within bounds. */
export function ignoreProblem(patterns: readonly string[]): string | null {
  if (patterns.length > MAX_PATTERNS) return `.vercelignore has ${patterns.length} patterns, more than the ${MAX_PATTERNS} the city reads`;
  for (const p of patterns) {
    if (p.length > MAX_PATTERN_CHARS) return `a .vercelignore pattern is ${p.length} characters long, more than the ${MAX_PATTERN_CHARS} the city reads`;
    const stars = (p.match(/\*/g) ?? []).length;
    if (stars > MAX_PATTERN_STARS) return `a .vercelignore pattern holds ${stars} stars, more than the ${MAX_PATTERN_STARS} the city reads`;
    if (expand(p).length > MAX_ALTERNATIVES) return `a .vercelignore pattern makes more than ${MAX_ALTERNATIVES} alternatives`;
  }
  return null;
}

/** A pattern's `{a,b}` alternatives, expanded; at most MAX_ALTERNATIVES + 1 (enough to tell it is too many). */
function expand(p: string): string[] {
  const open = p.indexOf('{');
  const close = open < 0 ? -1 : p.indexOf('}', open);
  if (open < 0 || close < 0) return [p];
  const out: string[] = [];
  for (const alt of p.slice(open + 1, close).split(',')) {
    for (const rest of expand(p.slice(close + 1))) {
      out.push(p.slice(0, open) + alt + rest);
      if (out.length > MAX_ALTERNATIVES) return out;
    }
  }
  return out;
}

/**
 * One path segment against one glob segment: `*` any run of characters,
 * `?` one, anything else literal. The walk keeps one saved star and never
 * backtracks past it, so it takes at most pattern times name steps.
 */
export function segMatch(pat: string, name: string): boolean {
  const p = pat.replace(/\*{2,}/g, '*');
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < name.length) {
    if (i < p.length && (p[i] === '?' || p[i] === name[j])) {
      i++;
      j++;
    } else if (i < p.length && p[i] === '*') {
      star = i++;
      mark = j;
    } else if (star >= 0) {
      i = star + 1;
      j = ++mark;
    } else return false;
  }
  while (i < p.length && p[i] === '*') i++;
  return i === p.length;
}

/** Path segments against glob segments, where a `**` segment is any number of segments; memoised, so at most pattern times path segment matches. */
function pathMatch(pat: string[], path: string[]): boolean {
  const memo = new Map<number, boolean>();
  const go = (i: number, j: number): boolean => {
    const key = i * (path.length + 1) + j;
    const had = memo.get(key);
    if (had !== undefined) return had;
    let r: boolean;
    if (i === pat.length) r = j === path.length;
    else if (pat[i] === '**') r = go(i + 1, j) || (j < path.length && go(i, j + 1));
    else r = j < path.length && segMatch(pat[i], path[j]) && go(i + 1, j + 1);
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

interface Rule {
  raw: string;
  negate: boolean;
  dirOnly: boolean;
  anchored: boolean;
  alts: string[][];
}

function rule(raw: string): Rule | null {
  const negate = raw.startsWith('!');
  let pat = negate ? raw.slice(1) : raw;
  const dirOnly = pat.endsWith('/');
  pat = pat.replace(/\/+$/, '');
  const anchored = pat.startsWith('/') || pat.includes('/');
  pat = pat.replace(/^\/+/, '');
  if (!pat) return null;
  return { raw, negate, dirOnly, anchored, alts: expand(pat).map((a) => a.split('/').filter(Boolean)) };
}

function ruleMatches(r: Rule, segs: string[], isDir: boolean): boolean {
  if (r.dirOnly && !isDir) return false;
  return r.alts.some((a) => (r.anchored ? pathMatch(a, segs) : a.length === 1 && segMatch(a[0], segs[segs.length - 1])));
}

/**
 * The pattern of `patterns` that leaves `path` out of the upload, as git
 * reads a .gitignore: a pattern with no slash but a trailing one matches a
 * name at any depth; one with a slash is anchored at the root; a trailing
 * slash matches folders only. A later `!pattern` lets a path back in, but
 * never one under a folder already left out (git cannot re-include it).
 * Null when nothing leaves it out. Throws when the patterns are past the
 * bounds ignoreProblem names, so a hostile file cannot make it slow.
 */
export function ignoredBy(path: string, patterns: readonly string[]): string | null {
  return compileIgnore(patterns)(path);
}

/**
 * The patterns read and checked once (ignoreProblem), as a function of a
 * path that answers as ignoredBy does. What it learns of each folder is kept,
 * so files in the same folder do not pay for it again. Throws when the
 * patterns are past the bounds.
 */
export function compileIgnore(patterns: readonly string[]): (path: string) => string | null {
  const problem = ignoreProblem(patterns);
  if (problem) throw new Error(problem);
  const rules = patterns.map(rule).filter((r): r is Rule => r !== null);
  /** Each folder already read: the pattern that leaves it out, or null. */
  const folders = new Map<string, string | null>();
  const at = (segs: string[], isDir: boolean): string | null => {
    let hit: string | null = null;
    for (const r of rules) if (ruleMatches(r, segs, isDir)) hit = r.negate ? null : r.raw;
    return hit;
  };
  return (path: string) => {
    const p = posix.normalize(path).replace(/^\.\//, '').replace(/\/+$/, '');
    if (!p || p === '.' || p.startsWith('../')) return null;
    const segs = p.split('/');
    for (let k = 1; k < segs.length; k++) {
      const key = segs.slice(0, k).join('/');
      let hit = folders.get(key);
      if (hit === undefined) {
        hit = at(segs.slice(0, k), true);
        folders.set(key, hit);
      }
      // A folder left out takes everything under it, whatever a later negation says.
      if (hit) return hit;
    }
    return at(segs, false);
  };
}

// ---------------------------------------------------------------- the build Vercel runs

interface PackageJson {
  scripts?: Record<string, unknown>;
}

function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

/** package.json's scripts as text, by name; empty when there is none or it does not parse. */
export function scriptsOf(pkgText: string | null): Record<string, string> {
  const scripts = parseJson<PackageJson>(pkgText)?.scripts;
  if (!scripts || typeof scripts !== 'object') return {};
  return Object.fromEntries(Object.entries(scripts).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
}

/** vercel.json's buildCommand, when it sets a non-empty one. */
export function vercelBuildCommand(vercelText: string | null): string | null {
  const c = parseJson<{ buildCommand?: unknown }>(vercelText)?.buildCommand;
  return typeof c === 'string' && c.trim() ? c.trim() : null;
}

/** The package manager Vercel would build with, read from the lockfile at the root. */
export function managerFor(names: Iterable<string>): 'npm' | 'pnpm' | 'yarn' {
  const set = new Set(names);
  if (set.has('pnpm-lock.yaml')) return 'pnpm';
  if (set.has('yarn.lock')) return 'yarn';
  return 'npm';
}

/** What Vercel builds, and where the command came from; null when it builds nothing (no buildCommand, no build script). */
export interface DeployBuild {
  command: string;
  from: 'vercel.json' | 'package.json';
}

/** The build Vercel runs on a head: vercel.json's buildCommand, else `<manager> run build` when package.json has a build script. */
export function deployBuild(names: Iterable<string>, pkgText: string | null, vercelText: string | null): DeployBuild | null {
  const own = vercelBuildCommand(vercelText);
  if (own) return { command: own, from: 'vercel.json' };
  const build = scriptsOf(pkgText).build;
  if (build && build.trim()) return { command: `${managerFor(names)} run build`, from: 'package.json' };
  return null;
}

/** Words of a command that may name files: no options, no assignments, no shell punctuation. */
function words(command: string): string[] {
  return command
    .split(/[\s;&|()<>]+/)
    .map((w) => w.replace(/^['"]|['"]$/g, '').replace(/^\.\//, ''))
    .filter((w) => w && !w.startsWith('-') && !w.includes('=') && !w.includes('$'));
}

/**
 * The repo paths a build command names, with the package scripts it runs
 * (`npm run build` reads the build script and its prebuild and postbuild).
 * A word with no slash and no dot in it (`node`, `vite`) is a program, not a file.
 */
export function namedPaths(command: string, scripts: Record<string, string>): string[] {
  const all = [...words(command)];
  const run = /\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([A-Za-z0-9:._-]+)/.exec(command);
  if (run) for (const n of [`pre${run[1]}`, run[1], `post${run[1]}`]) all.push(...words(scripts[n] ?? ''));
  const out = new Set<string>();
  for (const w of all) {
    if (!w.includes('/') && !/\.[A-Za-z0-9]+$/.test(w)) continue;
    const p = posix.normalize(w).replace(/\/+$/, '');
    if (!p || p === '.' || p.startsWith('..') || p.startsWith('/')) continue;
    out.add(p);
  }
  return [...out];
}

/** Whether changed `path` is one a build names: the file itself, or a file under a folder it names. */
function named(path: string, paths: readonly string[]): boolean {
  return paths.some((n) => path === n || path.startsWith(`${n}/`));
}

/**
 * Whether a change touches how Vercel builds the repo: package.json's scripts
 * changed, vercel.json or .vercelignore changed, or a changed file is one the
 * build (at the base or the head) names.
 */
export function touchesDeploy(changed: readonly string[], base: { scripts: Record<string, string>; named: string[] }, head: { scripts: Record<string, string>; named: string[] }): string | null {
  if (JSON.stringify(sortKeys(base.scripts)) !== JSON.stringify(sortKeys(head.scripts))) return "package.json's scripts";
  for (const f of ['vercel.json', '.vercelignore']) if (changed.includes(f)) return f;
  const hit = changed.find((p) => named(p, head.named) || named(p, base.named));
  return hit ?? null;
}

function sortKeys(o: Record<string, string>): Array<[string, string]> {
  return Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
}

// ---------------------------------------------------------------- the lesson a failed deploy leaves

/** A path an agent-written build may name, safe to put in a lesson: letters, digits, `.`, `_` and `-` only. */
const LESSON_WORD = /^[A-Za-z0-9._-]{1,60}$/;

/**
 * The plain lesson a failed production deploy leaves on its repo. When the
 * build names a path .vercelignore leaves out, it says so in a line an agent
 * can follow ("Vercel runs any npm build script, and .vercelignore leaves
 * tools/ out: do not add a build script that needs tools/."); otherwise it
 * says to run the build Vercel runs before changing how the repo builds,
 * naming the merge by its short sha. No text from a job, an issue or a
 * model reaches it: only a folder name that passes LESSON_WORD.
 */
export function deployLesson(o: { sha: string; build: DeployBuild | null; scripts: Record<string, string>; ignore: string[] }): string {
  if (o.build && !ignoreProblem(o.ignore)) {
    for (const p of namedPaths(o.build.command, o.scripts)) {
      const pat = ignoredBy(p, o.ignore);
      if (!pat) continue;
      const top = p.split('/')[0];
      if (!LESSON_WORD.test(top)) continue;
      const dir = p.includes('/') ? `${top}/` : top;
      const lead = o.build.from === 'vercel.json' ? 'Vercel runs the buildCommand in vercel.json' : 'Vercel runs any npm build script';
      return `${lead}, and .vercelignore leaves ${dir} out: do not add a build script that needs ${dir}.`;
    }
  }
  const sha = /^[0-9a-f]{7,40}$/.test(o.sha) ? o.sha.slice(0, 7) : 'a city merge';
  return `The production deploy failed after the merge ${sha}. Before changing package.json scripts, vercel.json or .vercelignore, run the build Vercel runs on the files .vercelignore leaves in.`;
}
