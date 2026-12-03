/**
 * The sandbox-exec profiles every child runs under (ruling 9; Phase 4 ruling 7).
 *
 * - The tool profile bounds every command an agent runs, the install stage,
 *   every check and the push-mode recheck.
 * - The CLI profile bounds the claude process alone, which has no shell
 *   tool (ruling 19) and reaches the broker through an MCP tool.
 * - The trainer profile bounds the school's Python (`school.py`): allow by
 *   default so MLX reaches Metal, with no network, no writes outside the
 *   school and no reads of his credentials.
 *
 * The first two are deny by default. Seatbelt applies the last matching rule, so the
 * order of every block below matters and is tested by execution:
 * the home deny comes before the run root allows, the named secret denies
 * come after every allow, and the port denies come after the loopback allow.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { onRealDataHome } from '../home.js';
import { corepackHome, provisionedRoot, shimBin } from './package-managers.js';

export interface ProfileInput {
  /** `<home>/runs/<runId>` (or a baseline or scratch root). */
  runRoot: string;
  /** His home directory (the one whose reads are denied). */
  home: string;
  /** The Palimpsest data home (inside his home on the real Mac). */
  dataHome: string;
  /** The engine's API port: never reachable from a sandboxed child. */
  enginePort: number;
  /** This run's egress proxy port. */
  proxyPort: number;
  /** Toolchain directories under his home that tools may read (detectToolchains). */
  toolchains: string[];
  /**
   * Loopback ports of other live runs (their proxies and brokers). When
   * omitted, the ports registered with registerRunPorts() are used, minus
   * this run's own.
   */
  otherPorts?: number[];
  /**
   * Which side of the run the command belongs to (Task 15). `base` (the
   * design check's base checkout) writes only the base clone and its own
   * home, cache and tmp; `head` (default: the agent's run dir, the ship
   * clone) writes only those and its own home, cache and tmp. Neither side
   * can write the other's, so the head's code never reaches the before shot.
   */
  side?: 'head' | 'base';
  /**
   * Files no command of this run may write, create, rename or remove, after
   * every allow (an arena's test files and test configuration, ruling 21).
   * Real paths.
   */
  readOnly?: string[];
  /**
   * His xcrun lookup cache (xcrunCache()), read-allowed so the developer
   * tools' shims (/usr/bin/git, cc, make) resolve from it. Default: the
   * detected one; null for none.
   */
  xcrunCache?: string | null;
}

export interface CliProfileInput extends ProfileInput {
  claudeBin: string;
  nodeBin: string;
  /** This run's broker port; null for a bid or review call, which has no broker (Task 9). */
  brokerPort: number | null;
  /**
   * The one directory the CLI may write besides tmp and the runtime paths.
   * Default `<runRoot>/repo`; a plan or review call's scratch root uses
   * `<runRoot>/work` (Task 9).
   */
  workDir?: string;
  /**
   * Directories the CLI may read and never write: a review call's head
   * checkout (`<runs>/<runId>/ship`), read with Read, Glob and Grep alone.
   */
  readDirs?: string[];
}

/**
 * The trainer profile's input (Phase 4 ruling 7). `school` is `paths().school`,
 * `tmp` its temp dir; `bindPort` is the `mlx_lm.server` loopback port (ruling
 * 26) and `proxyPort` the one loopback port of the per-download egress proxy,
 * given for `download_base` alone. `home` is his home (the credential denies
 * hang under it); it defaults to the real one.
 */
export interface TrainerProfileInput {
  school: string;
  tmp: string;
  bindPort?: number;
  proxyPort?: number;
  home?: string;
  /**
   * The profile's file name under `<school>/ctl` (default `trainer.sb`). The
   * download writes its own, so a train starting beside it never launches
   * on the profile that carries the proxy port, nor the reverse. The
   * `mlx_lm.server` (ruling 26) writes `trainer-serve.sb`, the one profile
   * that carries its bind port.
   */
  name?: 'trainer.sb' | 'trainer-download.sb' | 'trainer-serve.sb';
}

/** The Ollama port: only the engine talks to it. */
export const OLLAMA_PORT = 11434;

/**
 * The paths under his home the claude CLI must write while it runs
 * (relative to the home). The Task 11 smoke run (claude 2.1.319) needed
 * nothing more: with these, `~/.claude.json` write-denied and claude's own
 * temp dir moved to the run (CLAUDE_CODE_TMPDIR), `claude -p` starts and
 * finishes a work run. Its writes to `~/.claude/projects` and
 * `~/Library/Caches/claude-cli-nodejs` are denied and it carries on.
 */
export const CLAUDE_RUNTIME_PATHS = ['.claude/debug', '.claude/todos', '.claude/telemetry'] as const;
// Never writable by a city run: his live sessions source `.claude/shell-snapshots`
// and `.claude/session-env`, read `.claude/statsig`, and start every `mcpServers`
// entry in `~/.claude.json`. City runs have no Bash tool, so they need none of
// them. Task 11's smoke run confirmed that `claude -p` starts and works without
// writing `~/.claude.json`, so no per-run CLAUDE_CONFIG_DIR copy is needed.

/** Credential and config files under his home, denied by name in both profiles as a guard against a later edit. */
export const SECRET_PATHS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.config/gh',
  '.netrc',
  '.npmrc',
  '.docker',
  '.gitconfig',
  '.git-credentials',
  '.config/git',
  'Library/Keychains',
] as const;

/** Claude's own configuration: never readable by a tool, never writable by the CLI. */
const CLAUDE_SECRET_PATHS = ['.claude', '.claude.json'] as const;

/** What the CLI may never write under ~/.claude. */
export const CLAUDE_WRITE_DENIED = [
  'settings.json',
  'settings.local.json',
  'CLAUDE.md',
  'skills',
  'plugins',
  'agents',
  'commands',
  'hooks',
  'projects',
  'shell-snapshots',
  'session-env',
  'statsig',
] as const;

/**
 * claude's own temp dir in a run root (TMPDIR and CLAUDE_CODE_TMPDIR of the
 * claude process): readable and writable by the CLI profile, denied by name
 * to the tool profile, so no agent command can plant or read claude's temp
 * files (Task 11).
 */
export const CLAUDE_TMP = 'ctmp';

/** Run root subdirectories the tool profile may read. */
const RUN_READ = ['repo', 'ship', 'deploy', 'base', 'tmp', 'home', 'cache', 'ctl', 'base-home', 'base-cache', 'base-tmp'] as const;
/** Clones under the run root whose `.git` no sandboxed child may write. `deploy` is the deploy check's scratch head (guild/deploy.ts). */
const RUN_CLONES = ['repo', 'ship', 'deploy', 'base'] as const;
/** Run root subdirectories the tool profile may write (the clones minus their .git), by side. */
const RUN_WRITE = { head: ['repo', 'ship', 'deploy', 'tmp', 'home', 'cache'], base: ['base', 'base-tmp', 'base-home', 'base-cache'] } as const;
/** The base side's own home, cache and tmp under the run root. */
export const BASE_SCRATCH = { home: 'base-home', cache: 'base-cache', tmp: 'base-tmp' } as const;

/** System locations every child may read and execute from. */
const BASE_SYSTEM_READ = ['/System', '/usr', '/bin', '/sbin', '/Library', '/opt/homebrew', '/private/etc', '/dev', '/private/var/db/dyld', '/private/var/db/timezone', '/private/var/select', '/private/var/db/xcode_select_link'];

/**
 * The active developer tools (git on a Mac is an xcrun shim that loads them):
 * the app bundle behind `xcode-select`'s link when it is outside /Library.
 */
function developerRoots(): string[] {
  for (const link of ['/private/var/select/developer_dir', '/private/var/db/xcode_select_link']) {
    try {
      const dev = realpathSync.native(link);
      const app = dev.match(/^(.*?\.app)\//);
      const root = app ? app[1] : dev;
      return BASE_SYSTEM_READ.some((b) => root === b || root.startsWith(b + '/')) ? [] : [root];
    } catch {
      // try the next link
    }
  }
  return [];
}

const SYSTEM_READ = [...BASE_SYSTEM_READ, ...developerRoots()];

/** Binaries no tool child may execute. `gh` is matched by regex wherever it lives. */
const TOOL_EXEC_DENIED = ['/usr/bin/security', '/usr/bin/osascript', '/usr/bin/sudo', '/bin/launchctl', '/usr/bin/open'];

/**
 * Mach services a tool child may look up: name resolution through
 * opendirectory (getpwuid), notifications, logging, preferences and the
 * system configuration. The keychain (SecurityServer, securityd), launch
 * services (`open` by another name) and the pasteboard are not on it.
 */
const TOOL_MACH = [
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.opendirectoryd.membership',
  'com.apple.system.notification_center',
  'com.apple.system.logger',
  'com.apple.logd',
  'com.apple.diagnosticd',
  'com.apple.cfprefsd.daemon',
  'com.apple.cfprefsd.agent',
  'com.apple.SystemConfiguration.configd',
  'com.apple.SystemConfiguration.DNSConfiguration',
  'com.apple.trustd',
  'com.apple.trustd.agent',
];

/**
 * The keychain's mach services: denied to every tool child, whatever binary
 * asks, and allowed to the claude process for his login (the smoke run saw
 * claude 2.1.319 look up `com.apple.securityd.xpc` itself; Task 11).
 */
export const KEYCHAIN_MACH = ['com.apple.SecurityServer', 'com.apple.securityd', 'com.apple.securityd.xpc'] as const;

/* ------------------------------------------------------------------ */
/* Live run ports                                                      */
/* ------------------------------------------------------------------ */

const livePorts = new Map<string, Set<number>>();

/** Records a loopback port a run is serving on (its proxy, its broker), so profiles written for other runs deny it. */
export function registerRunPorts(runId: string, ports: number[]): void {
  const set = livePorts.get(runId) ?? new Set<number>();
  for (const p of ports) set.add(p);
  livePorts.set(runId, set);
}

/** Forgets a run's port (when its proxy or broker closes), or every port of the run. */
export function unregisterRunPorts(runId: string, ports?: number[]): void {
  const set = livePorts.get(runId);
  if (!set) return;
  if (ports) for (const p of ports) set.delete(p);
  if (!ports || set.size === 0) livePorts.delete(runId);
}

/** Every port registered by live runs, optionally excluding one run. */
export function liveRunPorts(exceptRunId?: string): number[] {
  const out: number[] = [];
  for (const [id, set] of livePorts) if (id !== exceptRunId) out.push(...set);
  return out.sort((a, b) => a - b);
}

/* ------------------------------------------------------------------ */
/* Profile text                                                        */
/* ------------------------------------------------------------------ */

/** The real path of `p`, resolving symlinks through its deepest existing ancestor (Seatbelt matches resolved paths: /tmp is /private/tmp). */
export function realish(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(realish(parent), basename(abs));
  }
}

function q(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function sub(p: string): string {
  return `(subpath ${q(p)})`;
}

function lit(p: string): string {
  return `(literal ${q(p)})`;
}

function reEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function rx(pattern: string): string {
  return `(regex #"${pattern.replace(/"/g, '\\"')}")`;
}

/** Every ancestor of `p` (excluding `p`), deepest last. */
function ancestors(p: string): string[] {
  const out: string[] = [];
  let cur = dirname(p);
  while (true) {
    out.unshift(cur);
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return out;
}

function ports(o: ProfileInput, runIdHint?: string): number[] {
  const broker = 'brokerPort' in o ? (o as CliProfileInput).brokerPort : null;
  const own = new Set<number>([o.proxyPort, ...(broker === null || broker === undefined ? [] : [broker])]);
  const others = o.otherPorts ?? liveRunPorts(runIdHint);
  return [...new Set(others)].filter((p) => !own.has(p)).sort((a, b) => a - b);
}

interface Resolved {
  runRoot: string;
  home: string;
  dataHome: string;
  toolchains: string[];
}

function resolveInput(o: ProfileInput): Resolved {
  return {
    runRoot: realish(o.runRoot),
    home: realish(o.home),
    dataHome: realish(o.dataHome),
    toolchains: o.toolchains.map(realish),
  };
}

function header(kind: string, r: Resolved): string[] {
  return [
    '(version 1)',
    `; Palimpsest ${kind} profile for ${r.runRoot}`,
    '(deny default)',
    '',
    '; processes',
    '(allow process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow ipc-posix-sem)',
    '(allow ipc-posix-shm-read* ipc-posix-shm-write-data ipc-posix-shm-write-create)',
    '(allow file-ioctl (subpath "/dev"))',
    '(allow pseudo-tty)',
    '',
  ];
}

/** Read rules shared by both profiles: system, toolchains, the home deny, then the run root allows after it. */
function readRules(r: Resolved): string[] {
  const lines: string[] = [];
  lines.push('; reads: the system and the toolchains');
  lines.push('(allow file-read-metadata)');
  lines.push(`(allow file-read* (literal "/") ${SYSTEM_READ.map(sub).join(' ')})`);
  if (r.toolchains.length) lines.push(`(allow file-read* ${r.toolchains.map(sub).join(' ')})`);
  lines.push('');
  lines.push('; his home (which holds the data home) is unreadable');
  lines.push(`(deny file-read* ${sub(r.home)})`);
  if (!r.dataHome.startsWith(r.home + '/')) lines.push(`(deny file-read* ${sub(r.dataHome)})`);
  lines.push('');
  lines.push('; the run root, allowed after the home deny (the later rule wins)');
  lines.push(`(allow file-read* ${RUN_READ.map((d) => sub(join(r.runRoot, d))).join(' ')})`);
  lines.push(`(allow file-read* ${lit(r.runRoot)})`);
  // Toolchains under the home are read-allowed again after the home deny.
  if (r.toolchains.length) lines.push(`(allow file-read* ${r.toolchains.map(sub).join(' ')})`);
  // Path resolution (realpath, getcwd) stats every ancestor of the run root and the toolchains.
  const anc = new Set<string>();
  for (const p of [r.runRoot, ...r.toolchains]) for (const a of ancestors(p)) anc.add(a);
  lines.push(`(allow file-read-metadata ${[...anc].map(lit).join(' ')})`);
  lines.push('');
  return lines;
}

function secretDenies(r: Resolved, names: readonly string[], writeOnly: readonly string[] = []): string[] {
  return [
    '; credentials and config, denied by name after every allow',
    `(deny file-read* file-write* ${names.map((n) => sub(join(r.home, n))).join(' ')})`,
    ...(writeOnly.length ? [`(deny file-write* ${writeOnly.map((n) => sub(join(r.home, n))).join(' ')})`] : []),
    '',
  ];
}

/** Where his login keychain lives: readable (never writable) by the CLI profile alone, so `security` finds his Claude login. */
export const KEYCHAINS = 'Library/Keychains';
/** The Security framework's MDS directory (its shared memory messages): `security` opens it before any keychain search (Task 11). */
export const MDS_DIR = '/private/var/db/mds';
/** His keychain search list, which the Security framework reads from disk (Task 11). */
export const SECURITY_PREFS = 'Library/Preferences/com.apple.security.plist';

/**
 * Denies writes to each clone's `.git` and to the clone directory itself
 * (its literal path), so a clone can be neither renamed away, nor replaced
 * by another directory or a symlink with a `.git` of the agent's making.
 */
function cloneGitDenies(r: Resolved, clones: readonly string[]): string {
  return `(deny file-write* ${clones.map((c) => `${lit(join(r.runRoot, c))} ${sub(join(r.runRoot, c, '.git'))}`).join(' ')})`;
}

/**
 * The hardlink rule (Phase 5 ruling 19): no link at all, then a link only
 * inside the folders the profile writes. Seatbelt checks a link(2) against
 * both of its paths, so a process can never link a file it may only read
 * (a toolchain, his home under the trainer) into a folder it may write, nor
 * link a file out of one. It sits right after the profile's write allow, so
 * every later write deny (a clone's .git, ctl, the secrets) still wins.
 */
export function hardlinkRule(writable: string[]): string {
  return writable.length ? `(deny file-link)\n(allow file-link ${writable.map(sub).join(' ')})` : '(deny file-link)';
}

function devWrites(): string[] {
  return [
    '(allow file-write-data file-write-mode (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$"))',
  ];
}

let xcrunDb: string | null | undefined;

/**
 * The xcrun lookup cache in his own temp folder (`$(getconf
 * DARWIN_USER_TEMP_DIR)/xcrun_db`), or null when there is none to read.
 *
 * Every developer tools shim (/usr/bin/git, cc, make, python3) asks xcrun
 * where the real tool is. xcrun answers from this cache, and on a miss runs
 * `xcodebuild -find` and writes the answer back. A tool child may write
 * nothing in his temp folder, so before this rule every shim call missed
 * and launched xcodebuild: about 1.5 s idle and 7 s under a test suite's
 * load per `git`, against 0.02 s outside the sandbox, which put a repo's
 * own suite past the check's time cap. The child may read the cache, never
 * write it: the engine's own git calls outside the sandbox keep it filled,
 * and a cache a child could write would point the engine's git elsewhere.
 */
export function xcrunCache(): string | null {
  if (xcrunDb !== undefined) return xcrunDb;
  if (process.platform !== 'darwin') return (xcrunDb = null);
  const r = spawnSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 5_000 });
  const dir = r.status === 0 ? r.stdout.trim() : '';
  return (xcrunDb = dir.startsWith('/') ? join(realish(dir), 'xcrun_db') : null);
}

/** The tool profile (ruling 9): every command an agent runs, installs and checks. */
export function toolProfile(o: ProfileInput): string {
  const r = resolveInput(o);
  const denyPorts = [o.enginePort, OLLAMA_PORT, ...ports(o)];
  const lines = header('tool', r);

  lines.push('; exec: the system, the toolchains and the run root, minus the binaries that reach his accounts');
  lines.push(`(allow process-exec ${SYSTEM_READ.map(sub).join(' ')} ${r.toolchains.map(sub).join(' ')} ${sub(r.runRoot)})`);
  lines.push(`(deny process-exec ${TOOL_EXEC_DENIED.map(lit).join(' ')} ${rx('/gh$')} ${rx('/claude$')})`);
  lines.push('');

  lines.push(...readRules(r));
  const db = o.xcrunCache === undefined ? xcrunCache() : o.xcrunCache;
  if (db) {
    lines.push("; his xcrun lookup cache, read only: the developer tools' shims resolve from it instead of running xcodebuild");
    lines.push(`(allow file-read* ${lit(realish(db))})`);
    lines.push('');
  }

  lines.push('; writes: the clones, tmp, the fake home and the caches; ctl stays read-only');
  const writable = RUN_WRITE[o.side ?? 'head'].map((d) => join(r.runRoot, d));
  lines.push(`(allow file-write* ${writable.map(sub).join(' ')})`);
  lines.push(hardlinkRule(writable));
  lines.push(...devWrites());
  lines.push("; no clone's .git is writable, after the allow");
  lines.push(cloneGitDenies(r, RUN_CLONES));
  lines.push(`(deny file-write* ${sub(join(r.runRoot, 'ctl'))})`);
  lines.push(`; claude's own temp dir is the CLI profile's alone`);
  lines.push(`(deny file-read* file-write* ${sub(join(r.runRoot, CLAUDE_TMP))})`);
  if (o.readOnly?.length) {
    lines.push('; the tests and their configuration are read-only to the code under test');
    lines.push(`(deny file-write* ${o.readOnly.map(lit).join(' ')})`);
  }
  lines.push('');

  lines.push(...secretDenies(r, [...SECRET_PATHS, ...CLAUDE_SECRET_PATHS]));

  lines.push('; mach: no keychain, no launch services');
  lines.push(`(allow mach-lookup ${TOOL_MACH.map((n) => `(global-name ${q(n)})`).join(' ')})`);
  lines.push(`(deny mach-lookup ${KEYCHAIN_MACH.map((n) => `(global-name ${q(n)})`).join(' ')})`);
  lines.push('');

  lines.push('; network: loopback only (the egress proxy carries the rest), minus the reserved ports');
  lines.push('(allow network-bind (local ip "localhost:*"))');
  lines.push('(allow network-inbound (local ip "localhost:*"))');
  lines.push('(allow network-outbound (remote ip "localhost:*"))');
  lines.push(`(allow network* (local unix-socket ${sub(r.runRoot)}) (remote unix-socket ${sub(r.runRoot)}))`);
  lines.push(`(deny network-outbound ${denyPorts.map((p) => `(remote ip "localhost:${p}")`).join(' ')})`);
  lines.push('');
  return lines.join('\n');
}

/** Where macOS records which shell `/bin/sh` runs (a shim that reads it and execs that shell). */
export const SH_SELECT = '/private/var/select/sh';

/**
 * The shell `/bin/sh` hands over to, resolved now (on this Mac `/bin/bash`),
 * or null when the select link is missing. The CLI profile allows exec of
 * `/bin/sh` and of this one shell only, so Claude Code can start the
 * PreToolUse hook; the model itself has no Bash tool (ruling 19).
 */
export function selectedShell(): string | null {
  try {
    return realpathSync.native(SH_SELECT);
  } catch {
    return null;
  }
}

/** The claude runtime paths under `home`, resolved. */
export function claudeRuntimePaths(home: string): string[] {
  return CLAUDE_RUNTIME_PATHS.map((p) => join(realish(home), p));
}

/** The CLI profile (ruling 9): the claude process only. */
export function cliProfile(o: CliProfileInput): string {
  const r = resolveInput(o);
  const claudeBin = realish(o.claudeBin);
  const nodeBin = realish(o.nodeBin);
  const runtime = claudeRuntimePaths(r.home);
  const claudeJson = join(r.home, '.claude.json');
  const claudeDir = join(r.home, '.claude');
  const work = realish(o.workDir ?? join(o.runRoot, 'repo'));
  const isRepo = work === join(r.runRoot, 'repo');
  const lines = header('cli', r);

  lines.push('; exec: only the claude binary, security (his login), node (the hook and the broker client), and /bin/sh with the one shell it selects (claude starts hooks through it)');
  const shell = selectedShell();
  const execs = new Set([o.claudeBin, claudeBin, '/usr/bin/security', o.nodeBin, nodeBin, '/bin/sh', ...(shell ? [shell] : [])].map((p) => resolve(p)));
  lines.push(`(allow process-exec ${[...execs].map(lit).join(' ')})`);
  lines.push('');

  lines.push(...readRules(r));
  lines.push('; the claude install, his claude login state and the runtime paths');
  lines.push(`(allow file-read* ${sub(dirname(claudeBin))} ${lit(o.claudeBin)} ${sub(dirname(nodeBin))} ${rx('^' + reEscape(claudeJson) + '[^/]*$')} ${runtime.map(sub).join(' ')})`);
  lines.push(`(allow file-read-metadata ${lit(claudeDir)})`);
  lines.push(`(allow file-read* ${lit(SH_SELECT)})`);
  if (!isRepo) lines.push(`(allow file-read* ${sub(work)})`);
  lines.push(`(allow file-read* ${sub(join(r.runRoot, CLAUDE_TMP))})`);
  const readOnly = (o.readDirs ?? []).map(realish);
  if (readOnly.length) {
    lines.push('; the checkout a review reads: read only, after the home deny');
    lines.push(`(allow file-read* ${readOnly.map(sub).join(' ')})`);
  }
  lines.push('');
  lines.push('; his login: claude runs `security find-generic-password`, which reads the login keychain and its search list (Task 11)');
  lines.push(`(allow file-read* ${sub(join(r.home, KEYCHAINS))} ${sub(MDS_DIR)} ${lit(join(r.home, SECURITY_PREFS))})`);
  lines.push('(allow user-preference-read (preference-domain "kCFPreferencesAnyApplication") (preference-domain "com.apple.security"))');
  lines.push('');

  lines.push(`; writes: the ${isRepo ? 'repo' : 'work dir'}, tmp and the runtime paths (never ~/.claude.json)`);
  const writable = [work, join(r.runRoot, 'tmp'), join(r.runRoot, CLAUDE_TMP), ...runtime];
  lines.push(`(allow file-write* ${writable.map(sub).join(' ')})`);
  lines.push(hardlinkRule(writable));
  lines.push(...devWrites());
  lines.push(isRepo ? cloneGitDenies(r, ['repo']) : `(deny file-write* ${lit(work)} ${sub(join(work, '.git'))})`);
  lines.push(`(deny file-write* ${sub(join(r.runRoot, 'ctl'))})`);
  if (readOnly.length) lines.push(`(deny file-write* ${readOnly.map(sub).join(' ')})`);
  lines.push('; his claude settings, memory, skills, plugins, agents, commands, hooks and transcripts');
  lines.push(`(deny file-write* ${rx('^' + reEscape(claudeDir) + '/settings[^/]*\\.json$')} ${rx('^' + reEscape(claudeJson) + '[^/]*$')} ${CLAUDE_WRITE_DENIED.map((n) => sub(join(claudeDir, n))).join(' ')})`);
  lines.push(`(deny file-read* ${sub(join(claudeDir, 'projects'))} ${lit(join(claudeDir, 'history.jsonl'))})`);
  lines.push('');

  lines.push(...secretDenies(r, SECRET_PATHS.filter((n) => n !== KEYCHAINS), [KEYCHAINS]));

  lines.push('; mach: the keychain is needed by security for his login');
  lines.push(`(allow mach-lookup ${[...TOOL_MACH, ...KEYCHAIN_MACH].map((n) => `(global-name ${q(n)})`).join(' ')})`);
  lines.push('');

  lines.push(o.brokerPort === null ? "; network: only this call's proxy" : "; network: only this run's proxy and broker");
  const outbound = [o.proxyPort, ...(o.brokerPort === null ? [] : [o.brokerPort])];
  lines.push(`(allow network-outbound ${outbound.map((p) => `(remote ip "localhost:${p}")`).join(' ')})`);
  lines.push('');
  return lines.join('\n');
}

/** A loopback port a trainer profile may name: an integer in the port range, never 0 (which would mean any port on some rules). */
function loopbackPort(name: string, port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a port between 1 and 65535 (got ${port})`);
  return port;
}

/**
 * The trainer profile (Phase 4 ruling 7). Allow by default (MLX needs Metal
 * and its mach services), then, in this order: every network operation
 * denied, with exactly two exceptions after it, loopback bind and inbound on
 * `bindPort` and outbound to loopback `proxyPort`, each only when given;
 * every write denied, then the school, its tmp and the device files allowed
 * (and a hard link only inside the school and its tmp, `hardlinkRule`),
 * then the school's `ctl` (where this profile is written) denied again; and
 * last, after every allow, his credentials and his claude config denied by
 * name for reading and writing. The binaries the tool profile denies
 * (`security`, `gh`, `claude`, `osascript`, `sudo`, `launchctl`, `open`) and
 * the keychain's mach services are denied too. Seatbelt applies the last matching rule, so a profile with
 * neither port has no `allow network` line at all.
 */
export function trainerProfile(o: TrainerProfileInput): string {
  const school = realish(o.school);
  const tmp = realish(o.tmp);
  const home = realish(o.home ?? homedir());
  const bindPort = o.bindPort === undefined ? null : loopbackPort('bindPort', o.bindPort);
  const proxyPort = o.proxyPort === undefined ? null : loopbackPort('proxyPort', o.proxyPort);
  // a control character in a path could end the comment, or a quoted string, and start a rule of its own
  for (const path of [school, tmp, home]) if (/[\x00-\x1f\x7f]/.test(path)) throw new Error('a trainer profile path holds a control character');
  const lines = [
    '(version 1)',
    `; Palimpsest trainer profile for ${school}`,
    '(allow default)',
    '',
    '; exec: never the binaries that reach his accounts, his login or his machine',
    `(deny process-exec ${TOOL_EXEC_DENIED.map(lit).join(' ')} ${rx('/gh$')} ${rx('/claude$')})`,
    '; mach: never the keychain',
    `(deny mach-lookup ${KEYCHAIN_MACH.map((n) => `(global-name ${q(n)})`).join(' ')})`,
    '',
    '; network: none, then the two named exceptions (the later rule wins)',
    '(deny network*)',
  ];
  if (bindPort !== null) {
    lines.push(`; the mlx_lm.server port (ruling 26)`);
    lines.push(`(allow network-bind (local ip "localhost:${bindPort}"))`);
    lines.push(`(allow network-inbound (local ip "localhost:${bindPort}"))`);
  }
  if (proxyPort !== null) {
    lines.push(`; the download proxy, for download_base alone (ruling 25)`);
    lines.push(`(allow network-outbound (remote ip "localhost:${proxyPort}"))`);
  }
  lines.push('');
  lines.push('; writes: the school and its tmp alone');
  lines.push('(deny file-write*)');
  lines.push(`(allow file-write* ${sub(school)} ${sub(tmp)})`);
  lines.push(hardlinkRule([school, tmp]));
  lines.push(...devWrites());
  lines.push('; the profile itself is written to the school ctl: no trainer rewrites it for the next launch');
  lines.push(`(deny file-write* ${sub(join(school, 'ctl'))})`);
  lines.push('');
  lines.push(...secretDenies({ runRoot: school, home, dataHome: home, toolchains: [] }, [...SECRET_PATHS, ...CLAUDE_SECRET_PATHS]));
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* wrap                                                                */
/* ------------------------------------------------------------------ */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** True when children run unsandboxed: PALIMPSEST_SANDBOX=off, or not a Mac. */
export function sandboxOff(): boolean {
  return process.env.PALIMPSEST_SANDBOX === 'off' || process.platform !== 'darwin';
}

/**
 * Writes the profile for `kind` to `<runRoot>/ctl/<kind>.sb` (the trainer's
 * to `<school>/ctl/trainer.sb`) and returns
 * the argv that runs `argv` under it. When the sandbox is off it returns
 * `argv` unchanged and logs `sandbox off`, but never on the real data home.
 */
export function wrap(argv: string[], kind: 'tool', o: ProfileInput, log?: (line: string) => void): string[];
export function wrap(argv: string[], kind: 'cli', o: CliProfileInput, log?: (line: string) => void): string[];
export function wrap(argv: string[], kind: 'trainer', o: TrainerProfileInput, log?: (line: string) => void): string[];
export function wrap(argv: string[], kind: 'tool' | 'cli' | 'trainer', o: ProfileInput | CliProfileInput | TrainerProfileInput, log?: (line: string) => void): string[] {
  if (sandboxOff()) {
    if (onRealDataHome()) throw new Error('sandbox cannot be off on the real data home');
    (log ?? ((l: string) => console.warn(l)))('sandbox off');
    return argv;
  }
  let text: string;
  let ctl: string;
  let name: string;
  if (kind === 'trainer') {
    const t = o as TrainerProfileInput;
    text = trainerProfile(t);
    ctl = join(t.school, 'ctl');
    name = t.name ?? 'trainer.sb';
  } else {
    const m = o as ProfileInput | CliProfileInput;
    text = kind === 'tool' ? toolProfile(m) : cliProfile(m as CliProfileInput);
    ctl = join(m.runRoot, 'ctl');
    name = kind === 'tool' && m.side === 'base' ? 'tool-base.sb' : `${kind}.sb`;
  }
  mkdirSync(ctl, { recursive: true });
  const path = join(ctl, name);
  try {
    unlinkSync(path);
  } catch {
    // not there yet
  }
  writeFileSync(path, text, { mode: 0o444 });
  chmodSync(path, 0o444);
  return [SANDBOX_EXEC, '-f', path, ...argv];
}

/* ------------------------------------------------------------------ */
/* Toolchains and the child environment                                */
/* ------------------------------------------------------------------ */

/**
 * The install root of the node the engine runs on (`<root>/bin/node`), or
 * null when it is too broad to open: the filesystem root, the home itself or
 * any folder above the home.
 */
export function nodeRoot(execPath: string = process.execPath, home: string = homedir()): string | null {
  const bin = dirname(realish(execPath));
  const root = basename(bin) === 'bin' ? dirname(bin) : bin;
  const h = realish(home);
  if (root === '/' || root === h || h.startsWith(root + '/')) return null;
  return root;
}

/**
 * Toolchain roots under `home` that exist (ruling 9), in a fixed order, and
 * then the engine's own node wherever it lives: the file tools run that node
 * under the profile, so a node from Volta, fnm, asdf or a home other than the
 * one it was installed under is read and run like a toolchain. It is added
 * only when no toolchain or system path already holds it.
 */
export function detectToolchains(home: string = homedir(), execPath: string = process.execPath, packageManagers: string | null = provisionedRoot()): string[] {
  const found = ['.nvm', '.cargo/bin', '.rustup', 'go/bin', '.pyenv', '.local/bin']
    .map((p) => join(home, p))
    .filter((p) => existsSync(p));
  const root = nodeRoot(execPath, home);
  const holds = (t: string): boolean => root !== null && (root === realish(t) || root.startsWith(realish(t) + '/'));
  if (root && !found.some(holds) && !SYSTEM_READ.some(holds)) found.push(root);
  // The engine's provisioned pnpm and yarn (package-managers.ts): read and run, never written, by every run.
  if (packageManagers) found.push(packageManagers);
  return found;
}

/** The provisioned package managers' folder among `toolchains` (the one holding the shims), or null. */
function packageManagerRoot(toolchains: string[]): string | null {
  return toolchains.find((t) => existsSync(join(t, 'pm-shim.cjs')) && existsSync(shimBin(t))) ?? null;
}

/** The bin directories to put on PATH for the detected toolchains. */
function toolchainBins(toolchains: string[]): string[] {
  const bins: string[] = [];
  // The package manager shims come first, ahead of the node toolchain's corepack shims of the same names.
  const pm = packageManagerRoot(toolchains);
  if (pm) bins.push(shimBin(pm));
  for (const t of toolchains) {
    if (t === pm) continue;
    if (t.endsWith('/.nvm')) {
      const nodeDir = dirname(process.execPath);
      if (nodeDir.startsWith(t + '/')) {
        bins.push(nodeDir);
      } else {
        try {
          const versions = readdirSync(join(t, 'versions', 'node')).sort(compareVersions);
          const last = versions.at(-1);
          if (last) bins.push(join(t, 'versions', 'node', last, 'bin'));
        } catch {
          // no node versions installed
        }
      }
    } else if (t.endsWith('/.pyenv')) {
      bins.push(join(t, 'shims'), join(t, 'bin'));
    } else if (t.endsWith('/.rustup')) {
      // rustup's proxies live in ~/.cargo/bin
    } else if (t === nodeRoot()) {
      // the engine's own node, where it lives outside the toolchains named above
      bins.push(dirname(realish(process.execPath)));
    } else {
      bins.push(t);
    }
  }
  return bins;
}

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The developer tools' own bin (git without the xcrun shim, which wants a cache outside the sandbox). */
function developerBins(): string[] {
  for (const link of ['/private/var/select/developer_dir', '/private/var/db/xcode_select_link']) {
    try {
      return [join(realpathSync.native(link), 'usr', 'bin')];
    } catch {
      // try the next link
    }
  }
  return [];
}

export const SYSTEM_PATH = ['/opt/homebrew/bin', '/usr/local/bin', ...developerBins(), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

export interface ChildEnvExtra {
  /** This run's egress proxy port. Default: read from `<ctl>/egress.json`; when unknown, a closed port so nothing leaks. */
  proxyPort?: number;
  /** This run's egress token. Default: read from `<ctl>/egress.token`. */
  proxyToken?: string;
  /** Toolchain roots. Default: detectToolchains(). */
  toolchains?: string[];
  /** Extra variables the caller names explicitly. */
  env?: Record<string, string>;
  /** The base side gets its own home, cache and tmp (see ProfileInput.side). */
  side?: 'head' | 'base';
  /** The broker's stage: a `checks` command is told it runs in the tool sandbox (IN_TOOL_SANDBOX_ENV). */
  stage?: 'working' | 'install' | 'checks';
}

/**
 * Set to `1` for a check (stage `checks`): the repo's suite runs inside the
 * tool profile, where a nested sandbox-exec, real network and a loopback
 * server reached through the egress proxy are all refused. A test that
 * needs one skips itself on it, saying why (test/tool-sandbox.ts), and the
 * test check names each such skip (checks.ts parseSandboxSkips).
 */
export const IN_TOOL_SANDBOX_ENV = 'PALIMPSEST_IN_TOOL_SANDBOX';

/** pytest's options for a check: its short summary lists skips and xfails with their reasons, then failures and errors. */
export const PYTEST_CHECK_OPTS = '-rsxfE';

/** The URL a run's children use for their egress proxy, carrying the run's token. */
export function proxyUrl(port: number, token: string): string {
  return `http://palimpsest:${encodeURIComponent(token)}@127.0.0.1:${port}`;
}

function readCtl(runRoot: string, name: string): string | null {
  try {
    return readFileSync(join(runRoot, 'ctl', name), 'utf8').trim();
  } catch {
    return null;
  }
}

/**
 * The tool environment, built from nothing (ruling 8): a fake home, a run
 * tmp, per-run caches, an empty global git config, the egress proxy and
 * no variable from the engine's own environment.
 */
export function childEnv(runRoot: string, extra: ChildEnvExtra = {}): Record<string, string> {
  const root = realish(runRoot);
  const ctl = join(root, 'ctl');
  const based = extra.side === 'base';
  const cache = join(root, based ? BASE_SCRATCH.cache : 'cache');
  const homeDir = join(root, based ? BASE_SCRATCH.home : 'home');
  const tmpDir = join(root, based ? BASE_SCRATCH.tmp : 'tmp');
  const toolchains = extra.toolchains ?? detectToolchains();

  let port = extra.proxyPort;
  if (port === undefined) {
    const raw = readCtl(root, 'egress.json');
    try {
      port = raw ? (JSON.parse(raw) as { port: number }).port : undefined;
    } catch {
      port = undefined;
    }
  }
  const token = extra.proxyToken ?? readCtl(root, 'egress.token') ?? 'none';
  const proxy = proxyUrl(port ?? 9, token);

  const env: Record<string, string> = {
    HOME: homeDir,
    TMPDIR: tmpDir + '/',
    PATH: [...toolchainBins(toolchains), ...SYSTEM_PATH].join(':'),
    LANG: 'en_US.UTF-8',
    GIT_CONFIG_GLOBAL: join(ctl, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: 'localhost,127.0.0.1',
    npm_config_cache: join(cache, 'npm'),
    npm_config_userconfig: join(ctl, 'npmrc'),
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: join(homeDir, '.config'),
    PIP_CACHE_DIR: join(cache, 'pip'),
    CARGO_HOME: join(cache, 'cargo'),
    GOMODCACHE: join(cache, 'gomod'),
    GOCACHE: join(cache, 'go'),
    CI: '1',
  };
  const pm = packageManagerRoot(toolchains);
  if (pm) {
    // Anything that still reaches corepack (`corepack pnpm@9 ...`) reads the provisioned cache, never downloads
    // into the run's home, and never pins itself into a package.json.
    env.COREPACK_HOME = corepackHome(pm);
    env.COREPACK_ENABLE_DOWNLOAD_PROMPT = '0';
    env.COREPACK_ENABLE_AUTO_PIN = '0';
  }
  const rustup = toolchains.find((t) => t.endsWith('/.rustup'));
  if (rustup) env.RUSTUP_HOME = rustup;
  const pyenv = toolchains.find((t) => t.endsWith('/.pyenv'));
  if (pyenv) env.PYENV_ROOT = pyenv;
  if (extra.stage === 'checks') {
    env[IN_TOOL_SANDBOX_ENV] = '1';
    // pytest names each skip and its reason (checks.ts parseTestSkips), after which its default fE still names
    // what failed last. It changes what pytest prints, never what passes or fails.
    env.PYTEST_ADDOPTS = PYTEST_CHECK_OPTS;
  }
  return { ...env, ...(extra.env ?? {}) };
}
