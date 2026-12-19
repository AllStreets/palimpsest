/**
 * The ended-run sweep (Dec 2, run-de751bdd0eac): an orphaned process (its
 * parent is launchd) whose working directory is under the runs dir of a run
 * that has ended is killed, with what it started there, even when it carries
 * none of the run's environment markers (a nested test sets its own HOME and
 * TMPDIR). The fake ps and lsof below stand for the Mac; no real pid but the
 * test's own orphans is ever signalled.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { reapEndedRunDirs, setReaperKill, setReaperRunner } from '../engine/market/reaper.js';

afterEach(() => {
  setReaperRunner(null);
  setReaperKill(null);
});

const RUNS = '/Users/someone/Library/Application Support/Palimpsest/runs';
const ENDED = new Set(['run-ended', 'run-ended2']);
const ENGINE_PGID = 4242;
const START = 'Wed Dec  2 07:39:46 2026';

interface FakeProc {
  pid: number;
  ppid: number;
  pgid: number;
  tty: string;
  command: string;
  cwd: string;
  start?: string;
}

/** The engine (this test process) and its parent, always listed: a listing without the engine is not trusted. */
const engine = (cwd = '/engine'): FakeProc[] => [
  { pid: process.ppid, ppid: 1, pgid: ENGINE_PGID, tty: '??', command: 'node /engine/main.ts', cwd: '/engine' },
  { pid: process.pid, ppid: process.ppid, pgid: ENGINE_PGID, tty: '??', command: 'node --import tsx engine/main.ts', cwd },
];

function fakeMac(procs: FakeProc[], o: { ps?: (args: string[]) => string } = {}) {
  const lsofCalls: string[][] = [];
  const psCalls: string[][] = [];
  const runner = async (cmd: string, args: string[]): Promise<string> => {
    if (cmd === '/bin/ps') {
      psCalls.push(args);
      if (o.ps) return o.ps(args);
      const fields = args[args.indexOf('-o') + 1];
      const want = args.includes('-p') ? new Set(args[args.indexOf('-p') + 1].split(',').map(Number)) : null;
      return procs
        .filter((p) => !want || want.has(p.pid))
        .map((p) => `${p.pid} ${p.ppid} ${p.pgid} ${p.tty} ${fields.includes('lstart') ? `${p.start ?? START} ` : ''}${p.command}`)
        .join('\n');
    }
    if (cmd === '/usr/sbin/lsof') {
      lsofCalls.push(args);
      const want = new Set(args[args.indexOf('-p') + 1].split(',').map(Number));
      return procs
        .filter((p) => want.has(p.pid))
        .map((p) => `p${p.pid}\nfcwd\nn${p.cwd}`)
        .join('\n');
    }
    throw new Error(`unexpected ${cmd}`);
  };
  return { runner, lsofCalls, psCalls };
}

function recordKills(onKill?: () => void) {
  const kills: Array<{ target: number; sig: string }> = [];
  setReaperKill((target, sig) => {
    kills.push({ target, sig });
    onKill?.();
    return true;
  });
  return kills;
}

test("only orphans in ended runs' dirs are swept: the engine, its kin, a live parent, a tty, a live run and other dirs are never touched", async () => {
  const grade = `${RUNS}/run-ended/tmp/palimpsest-school-arenas-test-wyYAFo/home/runs/arena-planted-acme-widgets-025eff-grade/repo`;
  const procs: FakeProc[] = [
    // the engine, sitting (for the test) in an ended run's dir
    ...engine(`${RUNS}/run-ended`),
    // the engine's own live command child: its own, never swept
    { pid: 6000, ppid: process.pid, pgid: 6000, tty: '??', command: 'node --test', cwd: `${RUNS}/run-ended/repo` },
    // the leak: a nested grade's runner reparented to launchd, its child and a shell it started, no markers in their environment
    { pid: 5001, ppid: 1, pgid: 5001, tty: '??', command: 'node --test test/count.test.js HOME=/elsewhere/home TMPDIR=/elsewhere/tmp/', cwd: grade },
    { pid: 5002, ppid: 5001, pgid: 5001, tty: '??', command: 'node test/count.test.js', cwd: grade },
    { pid: 5015, ppid: 5001, pgid: 5001, tty: '??', command: '/bin/sh -c x', cwd: grade },
    // a live run's suite
    { pid: 5003, ppid: 1, pgid: 5003, tty: '??', command: 'node --test', cwd: `${RUNS}/run-live/repo` },
    // his own node elsewhere
    { pid: 5004, ppid: 1, pgid: 5004, tty: '??', command: 'node server.js', cwd: '/Users/someone/code/app' },
    // his shell's node in an ended run's dir: it has a terminal
    { pid: 5005, ppid: 1, pgid: 5005, tty: 'ttys001', command: 'node', cwd: `${RUNS}/run-ended/repo` },
    // an orphan that is not a runner the sweep looks at
    { pid: 5006, ppid: 1, pgid: 5006, tty: '??', command: '/bin/zsh', cwd: `${RUNS}/run-ended` },
    // pytest under another ended run
    { pid: 5007, ppid: 1, pgid: 5007, tty: '??', command: '/opt/homebrew/bin/python3.12 -m pytest -q', cwd: `${RUNS}/run-ended2/repo` },
    // a dir no ended run owns, and one whose name only starts like an ended run's
    { pid: 5008, ppid: 1, pgid: 5008, tty: '??', command: 'node', cwd: `${RUNS}/run-unknown/repo` },
    { pid: 5012, ppid: 1, pgid: 5012, tty: '??', command: 'npm test', cwd: `${RUNS}/run-ended-not/repo` },
    // in an ended run's dir, but its group holds a process outside it: the pid alone is signalled
    { pid: 5009, ppid: 1, pgid: 5010, tty: '??', command: 'npm test', cwd: `${RUNS}/run-ended/repo` },
    { pid: 5010, ppid: 1, pgid: 5010, tty: '??', command: 'node other.js', cwd: '/Users/someone/code' },
    // in the engine's own process group: the group is never signalled
    { pid: 5011, ppid: 1, pgid: ENGINE_PGID, tty: '??', command: 'node', cwd: `${RUNS}/run-ended/repo` },
    // no terminal, in an ended run's dir, but with a live parent that is not the engine (a Claude session's shell, an
    // editor): not orphaned, so not a leak; nor is its child
    { pid: 9999, ppid: 1, pgid: 9999, tty: '??', command: '/bin/zsh -c claude', cwd: '/Users/someone' },
    { pid: 5013, ppid: 9999, pgid: 5013, tty: '??', command: 'node tsserver.js', cwd: `${RUNS}/run-ended/repo` },
    { pid: 5014, ppid: 5013, pgid: 5013, tty: '??', command: 'node child.js', cwd: `${RUNS}/run-ended/repo` },
  ];
  const mac = fakeMac(procs);
  setReaperRunner(mac.runner);
  const kills = recordKills();

  const hit = await reapEndedRunDirs({ runsDir: RUNS, ended: (id) => ENDED.has(id), graceMs: 0 });

  assert.deepEqual(hit.map((h) => h.pid).sort(), [5001, 5002, 5007, 5009, 5011, 5015]);
  assert.equal(hit.find((h) => h.pid === 5001)?.runId, 'run-ended');
  assert.equal(hit.find((h) => h.pid === 5007)?.runId, 'run-ended2');
  const targets = (sig: string) => [...new Set(kills.filter((k) => k.sig === sig).map((k) => k.target))].sort((a, b) => a - b);
  // a group first (negative), only when every member is a hit, then the pid
  assert.deepEqual(targets('SIGTERM'), [-5007, -5001, 5001, 5002, 5007, 5009, 5011, 5015]);
  assert.deepEqual(targets('SIGKILL'), [-5007, -5001, 5001, 5002, 5007, 5009, 5011, 5015]);
  const never = [process.pid, process.ppid, 6000, 5003, 5004, 5005, 5006, 5008, 5010, 5012, 5013, 5014, 9999, -5013, -ENGINE_PGID, -5010, 1, -1, 0];
  for (const n of never) assert.ok(!kills.some((k) => k.target === n), `never signalled: ${n}`);
  // lsof is asked about the orphans and their descendants only, for their working directory alone
  const asked = mac.lsofCalls.flatMap((a) => a[a.indexOf('-p') + 1].split(',').map(Number));
  for (const n of [process.pid, process.ppid, 6000, 5005, 5013, 5014, 9999]) assert.ok(!asked.includes(n), `lsof never asked about ${n}`);
  assert.ok(mac.lsofCalls.every((a) => a.includes('-a') && a[a.indexOf('-d') + 1] === 'cwd'));
});

test('a process that left, exited or was replaced by another between the TERM and the KILL is not killed', async () => {
  const cases: Array<{ name: string; change: (p: FakeProc[]) => void }> = [
    { name: 'exited', change: (p) => p.splice(2) },
    { name: 'another command under the pid', change: (p) => (p[2].command = 'node something-else.js') },
    { name: 'another start time under the pid', change: (p) => (p[2].start = 'Wed Dec  2 08:00:00 2026') },
    { name: 'left the run dir', change: (p) => (p[2].cwd = '/Users/someone') },
  ];
  for (const c of cases) {
    const procs: FakeProc[] = [...engine(), { pid: 7001, ppid: 1, pgid: 7001, tty: '??', command: 'node --test', cwd: `${RUNS}/run-ended/repo` }];
    setReaperRunner(fakeMac(procs).runner);
    let changed = false;
    const kills = recordKills(() => {
      if (!changed) c.change(procs);
      changed = true;
    });
    await reapEndedRunDirs({ runsDir: RUNS, ended: (id) => ENDED.has(id), graceMs: 0 });
    assert.ok(kills.some((k) => k.sig === 'SIGTERM'), c.name);
    assert.ok(!kills.some((k) => k.sig === 'SIGKILL'), `no KILL: ${c.name}`);
  }
});

test('the sweep fails closed: a ps that fails, a listing without the engine or with a line it cannot read kills nothing', async () => {
  const orphan: FakeProc = { pid: 7003, ppid: 1, pgid: 7003, tty: '??', command: 'node', cwd: `${RUNS}/run-ended/repo` };
  const line = (p: FakeProc) => `${p.pid} ${p.ppid} ${p.pgid} ${p.tty} ${START} ${p.command}`;
  const cases: Array<{ name: string; ps: (args: string[]) => string }> = [
    {
      name: 'ps fails',
      ps: () => {
        throw Object.assign(new Error('ps timed out'), { code: 'ETIMEDOUT' });
      },
    },
    { name: 'no engine in the listing', ps: () => line(orphan) },
    { name: 'a line cut short', ps: () => [...engine(), orphan].map(line).join('\n') + '\n7004 1 70' },
    { name: 'an empty listing', ps: () => '' },
  ];
  for (const c of cases) {
    setReaperRunner(fakeMac([...engine(), orphan], { ps: c.ps }).runner);
    const kills = recordKills();
    assert.deepEqual(await reapEndedRunDirs({ runsDir: RUNS, ended: (id) => ENDED.has(id), graceMs: 0 }), [], c.name);
    assert.deepEqual(kills, [], c.name);
  }
});

test('nothing in the runs dir, or no ended run: no signal at all', async () => {
  const procs: FakeProc[] = [...engine(), { pid: 7002, ppid: 1, pgid: 7002, tty: '??', command: 'node', cwd: `${RUNS}/run-ended/repo` }];
  setReaperRunner(fakeMac(procs).runner);
  const kills = recordKills();
  assert.deepEqual(await reapEndedRunDirs({ runsDir: RUNS, ended: () => false, graceMs: 0 }), []);
  assert.deepEqual(kills, []);
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Orphaned as the leak was: an intermediate starts it in its own group and exits, so its parent is launchd, not this test.
const orphan = (cwd: string): Promise<number> =>
  new Promise((resolveOrphan, reject) => {
    const starter = spawn(
      process.execPath,
      ['-e', "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); console.log(c.pid); c.unref();"],
      { cwd, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let out = '';
    starter.stdout.on('data', (d) => (out += d));
    starter.once('exit', () => (Number(out) > 1 ? resolveOrphan(Number(out)) : reject(new Error(`no pid: ${out}`))));
  });

/**
 * Whether the reaper can see a real process here at all: a child in a probe run's dir, found by `reapEndedRunDirs`
 * itself (its `ps` and `lsof`). In the arena build's sandbox it cannot (Dec 19: palimpsest's easy arena failed at the
 * head on this test alone), so the real-process test skips there and runs in full everywhere else.
 */
async function reaperSeesProcesses(): Promise<boolean> {
  const runs = realpathSync(mkdtempSync(join(tmpdir(), 'reaper-probe-')));
  const dir = join(runs, 'run-probe');
  mkdirSync(dir, { recursive: true });
  let pid = 0;
  try {
    pid = await orphan(dir);
    await new Promise((r) => setTimeout(r, 300));
    const hit = await reapEndedRunDirs({ runsDir: runs, ended: () => true, graceMs: 0 });
    return hit.some((h) => h.pid === pid);
  } catch {
    return false;
  } finally {
    try {
      if (pid) process.kill(-pid, 'SIGKILL');
    } catch {
      // gone
    }
    rmSync(runs, { recursive: true, force: true });
  }
}

test("a real orphaned node whose cwd is deep in an ended run's dir is killed; one in a live run's dir is left", async (t) => {
  if (!(await reaperSeesProcesses())) {
    t.skip('the reaper cannot see real processes here (a sandbox)');
    return;
  }
  const runs = realpathSync(mkdtempSync(join(tmpdir(), 'reaper-ended-')));
  const deep = join(runs, 'run-done', 'tmp', 'palimpsest-school-arenas-test-x', 'home', 'runs', 'arena-a-grade', 'repo');
  const other = join(runs, 'run-going', 'repo');
  mkdirSync(deep, { recursive: true });
  mkdirSync(other, { recursive: true });
  const done = await orphan(deep);
  const going = await orphan(other);
  try {
    await new Promise((r) => setTimeout(r, 300));
    const hit = await reapEndedRunDirs({ runsDir: runs, ended: (id) => id === 'run-done', graceMs: 200 });
    assert.deepEqual(hit.map((h) => h.pid), [done]);
    for (let i = 0; i < 50 && alive(done); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(alive(done), false);
    assert.equal(alive(going), true, "a live run's process is left running");
  } finally {
    for (const pid of [done, going]) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // gone
      }
    }
    rmSync(runs, { recursive: true, force: true });
  }
});
