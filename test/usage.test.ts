import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { charge, resetBudget } from '../engine/market/budget.js';
import { getSettings } from '../engine/settings.js';
import {
  calibration,
  calibrationRates,
  cityWeighted,
  hookScript,
  installHook,
  isStale,
  latestReading,
  measureCalibration,
  projectsDir,
  readings,
  recordSessionReading,
  refreshUsageCalibration,
  resetTranscriptCache,
  sessionReadingAt,
  transcriptCacheSize,
  transcriptTokens,
  uninstallHook,
  usageCalibration,
  windowRates,
} from '../engine/usage.js';
import { DEFAULT_TOKENS_PER_PCT } from '../shared/credits.js';
import type { UsageReading } from '../shared/types.js';

let tempDir: string;
let previousHome: string | undefined;
let previousProjects: string | undefined;
let previousFlag: string | undefined;
let projects: string;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  previousProjects = process.env.PALIMPSEST_CLAUDE_PROJECTS;
  previousFlag = process.env.PALIMPSEST_TEST_PROJECTS;
  process.env.PALIMPSEST_TEST_PROJECTS = '1';
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-usage-test-'));
  process.env.PALIMPSEST_HOME = tempDir;
  projects = join(tempDir, 'claude-projects');
  mkdirSync(projects, { recursive: true });
  process.env.PALIMPSEST_CLAUDE_PROJECTS = projects;
  resetBudget();
});

afterEach(() => {
  resetBudget();
  if (previousFlag === undefined) delete process.env.PALIMPSEST_TEST_PROJECTS;
  else process.env.PALIMPSEST_TEST_PROJECTS = previousFlag;
  if (previousProjects === undefined) delete process.env.PALIMPSEST_CLAUDE_PROJECTS;
  else process.env.PALIMPSEST_CLAUDE_PROJECTS = previousProjects;
  if (previousHome === undefined) {
    delete process.env.PALIMPSEST_HOME;
  } else {
    process.env.PALIMPSEST_HOME = previousHome;
  }
  rmSync(tempDir, { recursive: true, force: true });
});

/** Writes `script` to a temp file, chmods it executable, runs it under `sh` with `stdin`, and returns the result. */
function runScript(script: string, stdin: string): { stdout: string; stderr: string; status: number | null } {
  const scriptPath = join(tempDir, 'statusline-under-test.sh');
  writeFileSync(scriptPath, script, { mode: 0o755 });
  const result = spawnSync('sh', [scriptPath], { input: stdin, encoding: 'utf8' });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

function readLines(path: string): string[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '');
}

test('hook records rate limits and chains the previous statusline', () => {
  const stdin = JSON.stringify({
    rate_limits: { five_hour: { used_percentage: 42, resets_at: 1700000000 } },
  });

  const result = runScript(hookScript('printf previous'), stdin);

  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'previous');

  const readings = readLines(join(tempDir, 'usage', 'readings.jsonl'));
  assert.equal(readings.length, 1);
  const parsed = JSON.parse(readings[0]) as { rate_limits: { five_hour: { used_percentage: number } } };
  assert.equal(parsed.rate_limits.five_hour.used_percentage, 42);

  const latest = JSON.parse(readFileSync(join(tempDir, 'usage', 'latest.json'), 'utf8')) as {
    rate_limits: { five_hour: { used_percentage: number } };
  };
  assert.equal(latest.rate_limits.five_hour.used_percentage, 42);

  const reading = latestReading();
  assert.ok(reading);
  assert.equal(reading?.fiveHour?.usedPercentage, 42);
  assert.equal(reading?.fiveHour?.resetsAt, 1700000000);
  assert.equal(reading?.sevenDay, null);
});

test('hook without rate_limits records nothing', () => {
  const stdin = JSON.stringify({ model: 'opus', some_other_field: true });

  const result = runScript(hookScript(null), stdin);

  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(latestReading(), null);
});

test('hook only appends to readings.jsonl when rate_limits changed, but always overwrites latest.json', () => {
  const stdin = JSON.stringify({
    rate_limits: { five_hour: { used_percentage: 10, resets_at: 1700000000 } },
  });

  runScript(hookScript(null), stdin);
  runScript(hookScript(null), stdin);

  const readings = readLines(join(tempDir, 'usage', 'readings.jsonl'));
  assert.equal(readings.length, 1);

  const changedStdin = JSON.stringify({
    rate_limits: { five_hour: { used_percentage: 20, resets_at: 1700000000 } },
  });
  runScript(hookScript(null), changedStdin);

  const after = readLines(join(tempDir, 'usage', 'readings.jsonl'));
  assert.equal(after.length, 2);

  const latest = JSON.parse(readFileSync(join(tempDir, 'usage', 'latest.json'), 'utf8')) as {
    rate_limits: { five_hour: { used_percentage: number } };
  };
  assert.equal(latest.rate_limits.five_hour.used_percentage, 20);
});

test('install then uninstall restores settings byte for byte', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  const original =
    '{\n' +
    '  "theme" :   "dark",\n' +
    '  "statusLine":   { "type": "command",   "command": "bash /Users/connorevans/.claude/statusline.sh" },\n' +
    '  "other"  : [1,2,3]\n' +
    '}\n';
  writeFileSync(settingsPath, original);

  installHook(settingsPath);

  const afterInstall = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
    statusLine: { type: string; command: string };
  };
  assert.equal(afterInstall.statusLine.type, 'command');
  assert.match(afterInstall.statusLine.command, /^sh '.*statusline\.sh'$/);
  assert.equal(getSettings().hookInstalled, true);
  assert.deepEqual(getSettings().previousStatusLine, {
    type: 'command',
    command: 'bash /Users/connorevans/.claude/statusline.sh',
  });

  // The installed script chains to the original custom statusline.
  const scriptPath = join(tempDir, 'usage', 'statusline.sh');
  const installedScript = readFileSync(scriptPath, 'utf8');
  assert.match(installedScript, /bash \/Users\/connorevans\/\.claude\/statusline\.sh/);

  uninstallHook(settingsPath);

  const restored = readFileSync(settingsPath, 'utf8');
  assert.equal(restored, original);
  assert.equal(getSettings().hookInstalled, false);
});

test('installing a second time does not chain the hook to itself', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  writeFileSync(
    settingsPath,
    JSON.stringify({ statusLine: { type: 'command', command: 'bash original.sh' } }, null, 2),
  );

  installHook(settingsPath);
  installHook(settingsPath);

  const scriptPath = join(tempDir, 'usage', 'statusline.sh');
  const installedScript = readFileSync(scriptPath, 'utf8');

  // The hook's own command must never appear as the thing it chains to.
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as { statusLine: { command: string } };
  assert.ok(!installedScript.includes(`'${settings.statusLine.command}'`));
});

test('uninstall when statusLine was changed by something else only resets statusLine', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  writeFileSync(settingsPath, JSON.stringify({ statusLine: { type: 'command', command: 'bash original.sh' } }));

  installHook(settingsPath);

  // Something else (not Palimpsest) changed statusLine after install.
  const tampered = { statusLine: { type: 'command', command: 'bash someone-else.sh' }, extra: true };
  writeFileSync(settingsPath, JSON.stringify(tampered));

  uninstallHook(settingsPath);

  const after = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
    statusLine: { command: string };
    extra: boolean;
  };
  assert.equal(after.statusLine.command, 'bash original.sh');
  assert.equal(after.extra, true);
  assert.equal(getSettings().hookInstalled, false);
});

test('installing twice over a custom statusline chains to the original both times, and uninstall restores byte for byte', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  const original =
    JSON.stringify(
      { theme: 'dark', statusLine: { type: 'command', command: 'bash original.sh' }, other: [1, 2, 3] },
      null,
      2,
    ) + '\n';
  writeFileSync(settingsPath, original);

  installHook(settingsPath);
  const scriptAfterFirst = readFileSync(join(tempDir, 'usage', 'statusline.sh'), 'utf8');
  assert.match(scriptAfterFirst, /bash original\.sh/);
  assert.deepEqual(getSettings().previousStatusLine, { type: 'command', command: 'bash original.sh' });

  // Re-installing (idempotent) must not re-capture its own installed state
  // as the backup or as previousStatusLine; it must still chain to the
  // real original.
  installHook(settingsPath);
  const scriptAfterSecond = readFileSync(join(tempDir, 'usage', 'statusline.sh'), 'utf8');
  assert.match(scriptAfterSecond, /bash original\.sh/);
  assert.deepEqual(getSettings().previousStatusLine, { type: 'command', command: 'bash original.sh' });
  assert.equal(getSettings().hookInstalled, true);

  uninstallHook(settingsPath);

  const restored = readFileSync(settingsPath, 'utf8');
  assert.equal(restored, original);
  assert.equal(getSettings().hookInstalled, false);
});

test('uninstall with no prior install leaves a custom statusLine byte for byte unchanged', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  const original =
    JSON.stringify(
      { theme: 'dark', statusLine: { type: 'command', command: 'bash custom.sh' }, other: [1, 2, 3] },
      null,
      2,
    ) + '\n';
  writeFileSync(settingsPath, original);

  // installHook was never called: hookInstalled is false and statusLine is not ours.
  uninstallHook(settingsPath);

  const after = readFileSync(settingsPath, 'utf8');
  assert.equal(after, original);
  assert.equal(getSettings().hookInstalled, false);
});

test('stale after five hours', () => {
  const now = Date.now();
  const fresh = { at: now - 60_000, fiveHour: null, sevenDay: null };
  const old = { at: now - 5 * 60 * 60 * 1000 - 1, fiveHour: null, sevenDay: null };
  const boundary = { at: now - 5 * 60 * 60 * 1000, fiveHour: null, sevenDay: null };

  assert.equal(isStale(fresh, now), false);
  assert.equal(isStale(old, now), true);
  assert.equal(isStale(boundary, now), false);
});

test('uninstall keeps a change made to another key since install, and puts only the statusline back', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  const original =
    JSON.stringify({ theme: 'dark', statusLine: { type: 'command', command: 'bash original.sh', padding: 2 } }, null, 2) + '\n';
  writeFileSync(settingsPath, original);

  installHook(settingsPath);

  // Claude Code (or the person) changes something unrelated while the hook is installed.
  const installed = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  writeFileSync(settingsPath, JSON.stringify({ ...installed, model: 'opus', theme: 'light' }, null, 2));

  uninstallHook(settingsPath);

  const after = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  assert.equal(after.model, 'opus', 'a key added since install survives');
  assert.equal(after.theme, 'light', 'a key changed since install keeps its new value');
  assert.deepEqual(after.statusLine, { type: 'command', command: 'bash original.sh', padding: 2 });
  assert.equal(getSettings().hookInstalled, false);
});

test('uninstall after a change since install removes the statusline when there was none before', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }, null, 2));

  installHook(settingsPath);
  const installed = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  writeFileSync(settingsPath, JSON.stringify({ ...installed, model: 'opus' }, null, 2));

  uninstallHook(settingsPath);

  const after = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(after, { theme: 'dark', model: 'opus' });
});

test('while installed, the hook keeps the previous statusline settings other than its command', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  writeFileSync(settingsPath, JSON.stringify({ statusLine: { type: 'command', command: 'bash original.sh', padding: 0 } }));

  installHook(settingsPath);
  installHook(settingsPath);

  const statusLine = (JSON.parse(readFileSync(settingsPath, 'utf8')) as { statusLine: Record<string, unknown> }).statusLine;
  assert.equal(statusLine.type, 'command');
  assert.match(String(statusLine.command), /^sh '.*statusline\.sh'$/);
  assert.equal(statusLine.padding, 0);
});

test('reinstalling over a file changed since install does not let uninstall undo that change', () => {
  const settingsPath = join(tempDir, 'claude-settings.json');
  writeFileSync(settingsPath, JSON.stringify({ statusLine: { type: 'command', command: 'bash original.sh' } }, null, 2));

  installHook(settingsPath);
  const installed = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  writeFileSync(settingsPath, JSON.stringify({ ...installed, model: 'opus' }, null, 2));
  installHook(settingsPath);

  uninstallHook(settingsPath);

  const after = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  assert.equal(after.model, 'opus');
  assert.deepEqual(after.statusLine, { type: 'command', command: 'bash original.sh' });
});

// ---------------------------------------------------------------- transcripts and calibration

const T0 = Date.UTC(2026, 10, 9, 12, 0, 0);
const HOUR = 3_600_000;

interface LineOpts {
  at: number;
  id: string;
  requestId: string;
  model: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreation?: number;
}

/** One assistant line as Claude Code writes it to a session transcript. */
function assistantLine(o: LineOpts): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: new Date(o.at).toISOString(),
    requestId: o.requestId,
    message: {
      id: o.id,
      model: o.model,
      role: 'assistant',
      usage: {
        input_tokens: o.input ?? 0,
        output_tokens: o.output ?? 0,
        cache_read_input_tokens: o.cacheRead ?? 0,
        cache_creation_input_tokens: o.cacheCreation ?? 0,
      },
    },
  });
}

function writeTranscript(name: string, lines: string[], dir = projects): void {
  const projectDir = join(dir, '-Users-someone-code-thing');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, name), `${lines.join('\n')}\n`);
}

/** Appends readings as the hook writes them (`at` in seconds, resets_at in seconds). */
function writeReadings(rs: Array<{ at: number; five: number; resets: number; seven?: number; sevenResets?: number }>): void {
  const usageDir = join(tempDir, 'usage');
  mkdirSync(usageDir, { recursive: true });
  const text = rs
    .map((r) =>
      JSON.stringify({
        at: Math.floor(r.at / 1000),
        rate_limits: {
          five_hour: { used_percentage: r.five, resets_at: r.resets },
          seven_day: { used_percentage: r.seven ?? 5, resets_at: r.sevenResets ?? Math.floor(T0 / 1000) + 3 * 86_400 },
        },
      }),
    )
    .join('\n');
  writeFileSync(join(usageDir, 'readings.jsonl'), `${text}\n`);
}

test('transcript tokens dedupe by message id and request id', () => {
  writeTranscript('a.jsonl', [
    assistantLine({ at: T0 + 60_000, id: 'msg_1', requestId: 'req_1', model: 'claude-opus-4-1', input: 1000 }),
    // The same message streamed twice: counted once.
    assistantLine({ at: T0 + 61_000, id: 'msg_1', requestId: 'req_1', model: 'claude-opus-4-1', input: 1000 }),
    // Same message id under another request: a distinct call.
    assistantLine({ at: T0 + 62_000, id: 'msg_1', requestId: 'req_2', model: 'claude-opus-4-1', input: 500 }),
    // Outside the range.
    assistantLine({ at: T0 + 2 * HOUR, id: 'msg_9', requestId: 'req_9', model: 'claude-opus-4-1', input: 9999 }),
    JSON.stringify({ type: 'user', timestamp: new Date(T0 + 63_000).toISOString(), message: { role: 'user', content: 'hi' } }),
    'not json at all',
  ]);
  const t = transcriptTokens(T0, T0 + HOUR);
  assert.equal(t.messages, 2);
  assert.equal(t.weighted, 1500);
});

test('readings returns every reading since a time, in order', () => {
  const resets = Math.floor(T0 / 1000) + 3 * 3600;
  writeReadings([
    { at: T0, five: 10, resets },
    { at: T0 + HOUR, five: 12, resets },
    { at: T0 + 2 * HOUR, five: 15, resets },
  ]);
  const rs = readings(T0 + HOUR);
  assert.deepEqual(
    rs.map((r) => r.fiveHour?.usedPercentage),
    [12, 15],
  );
  assert.equal(rs[0].at, T0 + HOUR);
});

test('calibration counts his transcript tokens plus city tokens between readings', () => {
  const resets = Math.floor(T0 / 1000) + 3 * 3600;
  writeReadings([
    { at: T0, five: 10, resets },
    { at: T0 + HOUR, five: 12, resets },
    // A new window: the pair across the reset is not used.
    { at: T0 + 2 * HOUR, five: 1, resets: resets + 5 * 3600 },
  ]);
  writeTranscript('s.jsonl', [
    assistantLine({ at: T0 + 10 * 60_000, id: 'm1', requestId: 'r1', model: 'claude-opus-4-1', input: 100_000 }),
  ]);
  charge({
    runId: 'run-1',
    firmId: 'quickset',
    model: 'claude:opus',
    kind: 'run',
    usage: { weightedTokens: 40_000, seconds: 60, usd: 0, credits: 0 },
    unattended: false,
    at: T0 + 30 * 60_000,
  });

  const c = calibration();
  // observed = (100,000 + 40,000) / 2 = 70,000; blended 0.7 * 60,000 + 0.3 * 70,000.
  assert.equal(c.tokensPerPct, 63_000);
  assert.equal(c.samples, 1);
  assert.equal(c.calibrated, true);

  // Stored, and not counted twice.
  const again = calibration();
  assert.equal(again.tokensPerPct, 63_000);
  assert.equal(again.samples, 1);
  const stored = (getSettings() as unknown as Record<string, { value: number; samples: number }>).tokensPerPct;
  assert.equal(stored.value, 63_000);
  assert.equal(stored.samples, 1);
});

test('calibration with no readings is the assumed prior', () => {
  const c = calibration();
  assert.deepEqual(c, { tokensPerPct: DEFAULT_TOKENS_PER_PCT, calibrated: false, samples: 0 });
});

test('calibration weighs an opus transcript above a haiku one', () => {
  const resets = Math.floor(T0 / 1000) + 3 * 3600;
  const run = (model: string): number => {
    const dir = mkdtempSync(join(tempDir, 'cal-'));
    process.env.PALIMPSEST_HOME = dir;
    process.env.PALIMPSEST_CLAUDE_PROJECTS = join(dir, 'projects');
    const usageDir = join(dir, 'usage');
    mkdirSync(usageDir, { recursive: true });
    writeFileSync(
      join(usageDir, 'readings.jsonl'),
      [
        { at: T0, five: 10 },
        { at: T0 + HOUR, five: 12 },
      ]
        .map((r) => JSON.stringify({ at: r.at / 1000, rate_limits: { five_hour: { used_percentage: r.five, resets_at: resets } } }))
        .join('\n') + '\n',
    );
    writeTranscript('s.jsonl', [assistantLine({ at: T0 + 60_000, id: 'm', requestId: 'r', model, input: 200_000 })], join(dir, 'projects'));
    return calibration().tokensPerPct;
  };
  const opus = run('claude-opus-4-1');
  const haiku = run('claude-haiku-4-5');
  // Opus: observed 100,000, blended 72,000. Haiku: weighted 40,000, observed 20,000, blended 48,000.
  assert.equal(opus, 72_000);
  assert.equal(haiku, 48_000);
  assert.ok(opus > haiku);
});

test('projectsDir defaults under the home directory with no literal tilde', () => {
  delete process.env.PALIMPSEST_CLAUDE_PROJECTS;
  const dir = projectsDir();
  assert.equal(dir, join(homedir(), '.claude', 'projects'));
  assert.ok(!dir.includes('~'));
  process.env.PALIMPSEST_CLAUDE_PROJECTS = projects;
  assert.equal(projectsDir(), projects);
});

test('projectsDir refuses a folder outside ~/.claude/projects without the test flag', () => {
  delete process.env.PALIMPSEST_TEST_PROJECTS;
  assert.throws(() => projectsDir(), /outside/);
  assert.throws(() => transcriptTokens(0, Date.now(), projects), /outside/);
  process.env.PALIMPSEST_TEST_PROJECTS = '1';
  assert.equal(projectsDir(), projects);
});

test('the transcript scan does not follow directory symlinks out of the projects folder', () => {
  const outside = join(tempDir, 'elsewhere');
  mkdirSync(outside, { recursive: true });
  writeFileSync(
    join(outside, 'leak.jsonl'),
    `${assistantLine({ at: T0 + 60_000, id: 'x', requestId: 'x', model: 'claude-opus-4-1', input: 7777 })}\n`,
  );
  symlinkSync(outside, join(projects, 'linked'));
  symlinkSync(join(outside, 'leak.jsonl'), join(projects, 'leak-link.jsonl'));
  writeTranscript('own.jsonl', [assistantLine({ at: T0 + 60_000, id: 'm', requestId: 'r', model: 'claude-opus-4-1', input: 100 })]);
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 100, messages: 1 });
});

test('transcript scans are cached by path, mtime and size and read only the new bytes', () => {
  resetTranscriptCache();
  const file = join(projects, 'session.jsonl');
  const first = assistantLine({ at: T0 + 60_000, id: 'a', requestId: 'a', model: 'claude-opus-4-1', input: 100 });
  writeFileSync(file, `${first}\n`);
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 100, messages: 1 });

  // Spoil the bytes already read (same length) and append a line: a cached scan reads only the new line.
  const fd = openSync(file, 'r+');
  writeSync(fd, 'x'.repeat(first.length), 0);
  closeSync(fd);
  appendFileSync(file, `${assistantLine({ at: T0 + 120_000, id: 'b', requestId: 'b', model: 'claude-opus-4-1', input: 50 })}\n`);
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 150, messages: 2 });

  // A line still being written waits for its newline.
  const partial = assistantLine({ at: T0 + 180_000, id: 'c', requestId: 'c', model: 'claude-opus-4-1', input: 25 });
  appendFileSync(file, partial.slice(0, 40));
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 150, messages: 2 });
  appendFileSync(file, `${partial.slice(40)}\n`);
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 175, messages: 3 });

  // A file that shrank is read again from the start.
  writeFileSync(file, `${assistantLine({ at: T0 + 60_000, id: 'd', requestId: 'd', model: 'claude-opus-4-1', input: 10 })}\n`);
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 10, messages: 1 });
});

test('a deleted transcript leaves the cache', () => {
  resetTranscriptCache();
  writeTranscript('gone.jsonl', [assistantLine({ at: T0 + 60_000, id: 'g', requestId: 'g', model: 'claude-opus-4-1', input: 10 })]);
  writeTranscript('kept.jsonl', [assistantLine({ at: T0 + 60_000, id: 'k', requestId: 'k', model: 'claude-opus-4-1', input: 20 })]);
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 30, messages: 2 });
  assert.equal(transcriptCacheSize(), 2);
  rmSync(join(projects, '-Users-someone-code-thing', 'gone.jsonl'));
  assert.deepEqual(transcriptTokens(T0, T0 + HOUR), { weighted: 20, messages: 1 });
  assert.equal(transcriptCacheSize(), 1);
});

// ---------------------------------------------------------------- readings from the city's own Claude sessions

const SESSION_AT = Date.UTC(2026, 10, 22, 4, 0, 0);

function hookLatest(atMs: number, five: number): void {
  mkdirSync(join(tempDir, 'usage'), { recursive: true });
  writeFileSync(
    join(tempDir, 'usage', 'latest.json'),
    JSON.stringify({ at: Math.floor(atMs / 1000), rate_limits: { five_hour: { used_percentage: five, resets_at: 1796115000 }, seven_day: { used_percentage: 4, resets_at: 1796490000 } } }),
  );
}

test("a reading from the city's own Claude session is the latest reading when it is newer than the hook's", () => {
  hookLatest(SESSION_AT - 6 * 3600_000, 20);
  assert.equal(sessionReadingAt(), null);
  recordSessionReading({ at: SESSION_AT, fiveHour: { usedPercentage: 3, resetsAt: 1796115000 }, sevenDay: { usedPercentage: 1, resetsAt: 1796490000 } });
  assert.equal(sessionReadingAt(), SESSION_AT);
  const r = latestReading();
  assert.equal(r?.at, SESSION_AT);
  assert.equal(r?.fiveHour?.usedPercentage, 3);
  assert.equal(r?.sevenDay?.usedPercentage, 1);
  // Calibration reads only the hook's readings: a session reading never lands in readings.jsonl.
  assert.deepEqual(readings(0), []);
});

test("the hook's reading wins when it is the newer one", () => {
  recordSessionReading({ at: SESSION_AT, fiveHour: { usedPercentage: 3, resetsAt: 1796115000 }, sevenDay: { usedPercentage: 1, resetsAt: 1796490000 } });
  hookLatest(SESSION_AT + 60_000, 7);
  assert.equal(latestReading()?.fiveHour?.usedPercentage, 7);
});

test('a session reading missing a window, or with a bad number, is never recorded', () => {
  recordSessionReading({ at: SESSION_AT, fiveHour: { usedPercentage: 3, resetsAt: 1796115000 }, sevenDay: null });
  recordSessionReading({ at: SESSION_AT, fiveHour: { usedPercentage: Number.NaN, resetsAt: 1796115000 }, sevenDay: { usedPercentage: 1, resetsAt: 1796490000 } });
  assert.equal(sessionReadingAt(), null);
  assert.equal(latestReading(), null);
});

// ---------------------------------------------------------------- the reading his statusline takes one second after a reset

test('a reading taken just after the five-hour window reset, which leaves that window out, reads it as reset to zero', () => {
  // What his statusline really writes: 12% at 01:38, then at 01:50:01, a second after the reset, no five_hour at all.
  const reset = Math.floor(Date.UTC(2026, 10, 20, 1, 50, 0) / 1000);
  const week = { used_percentage: 70, resets_at: 1795280400 };
  mkdirSync(join(tempDir, 'usage'), { recursive: true });
  const full = { at: reset - 12 * 60, rate_limits: { five_hour: { used_percentage: 12, resets_at: reset }, seven_day: week } };
  const partial = { at: reset + 1, rate_limits: { seven_day: week } };
  writeFileSync(join(tempDir, 'usage', 'readings.jsonl'), `${JSON.stringify(full)}\n${JSON.stringify(partial)}\n`);
  writeFileSync(join(tempDir, 'usage', 'latest.json'), `${JSON.stringify(partial)}\n`);
  const r = latestReading();
  assert.equal(r?.at, (reset + 1) * 1000);
  assert.deepEqual(r?.fiveHour, { usedPercentage: 0, resetsAt: reset });
  assert.deepEqual(r?.sevenDay, { usedPercentage: 70, resetsAt: 1795280400 });
});

test('a window left out long after its last reset, or one that never reset, gives way to the last whole reading', () => {
  const reset = Math.floor(Date.UTC(2026, 10, 20, 1, 50, 0) / 1000);
  const week = { used_percentage: 70, resets_at: 1795280400 };
  mkdirSync(join(tempDir, 'usage'), { recursive: true });
  const full = { at: reset - 12 * 60, rate_limits: { five_hour: { used_percentage: 12, resets_at: reset }, seven_day: week } };
  // Twenty minutes past the reset: not the statusline's moment at a reset, so nothing is assumed of the gap,
  // and the partial reading is set aside for the whole one before it (whose window the treasury reads as reset).
  const late = { at: reset + 20 * 60, rate_limits: { seven_day: week } };
  writeFileSync(join(tempDir, 'usage', 'readings.jsonl'), `${JSON.stringify(full)}\n${JSON.stringify(late)}\n`);
  writeFileSync(join(tempDir, 'usage', 'latest.json'), `${JSON.stringify(late)}\n`);
  assert.equal(latestReading()?.at, full.at * 1000);
  assert.deepEqual(latestReading()?.fiveHour, { usedPercentage: 12, resetsAt: reset });
  // Before the window's reset (Dec 2, 13:56:41Z): the whole reading before it stands.
  const early = { at: reset - 60, rate_limits: { seven_day: week } };
  writeFileSync(join(tempDir, 'usage', 'readings.jsonl'), `${JSON.stringify(full)}\n${JSON.stringify(early)}\n`);
  writeFileSync(join(tempDir, 'usage', 'latest.json'), `${JSON.stringify(early)}\n`);
  assert.equal(latestReading()?.at, full.at * 1000);
  // With no whole reading in the last ten hours, the window stays missing (and so stale).
  writeFileSync(join(tempDir, 'usage', 'readings.jsonl'), `${JSON.stringify({ ...full, at: reset - 11 * 3600 })}\n${JSON.stringify(early)}\n`);
  assert.equal(latestReading()?.fiveHour, null);
});

test('three minutes past the reset is already too late to assume the left-out window reset', () => {
  const reset = Math.floor(Date.UTC(2026, 10, 20, 1, 50, 0) / 1000);
  const week = { used_percentage: 70, resets_at: 1795280400 };
  mkdirSync(join(tempDir, 'usage'), { recursive: true });
  const full = { at: reset - 12 * 60, rate_limits: { five_hour: { used_percentage: 12, resets_at: reset }, seven_day: week } };
  const late = { at: reset + 3 * 60, rate_limits: { seven_day: week } };
  writeFileSync(join(tempDir, 'usage', 'readings.jsonl'), `${JSON.stringify(full)}\n${JSON.stringify(late)}\n`);
  writeFileSync(join(tempDir, 'usage', 'latest.json'), `${JSON.stringify(late)}\n`);
  // Not read as a fresh zero at the partial reading's time: the whole reading before it stands.
  assert.equal(latestReading()?.at, full.at * 1000);
  assert.equal(latestReading()?.fiveHour?.usedPercentage, 12);
});

test('readings.jsonl that cannot be read is no readings, never a throw', () => {
  mkdirSync(join(tempDir, 'usage', 'readings.jsonl'), { recursive: true });
  assert.deepEqual(readings(0), []);
  writeFileSync(join(tempDir, 'usage', 'latest.json'), `${JSON.stringify({ at: 1795000000, rate_limits: { seven_day: { used_percentage: 3, resets_at: 1795280400 } } })}\n`);
  assert.equal(latestReading()?.fiveHour, null);
});

// ---------------------------------------------------------------- the measured calibration (Dec 2)

/** A whole reading (ms; windows' resets in seconds). */
function whole(at: number, five: number, fiveResets: number, seven: number, sevenResets: number): UsageReading {
  return { at, fiveHour: { usedPercentage: five, resetsAt: fiveResets }, sevenDay: { usedPercentage: seven, resetsAt: sevenResets } };
}

test('the calibration pairs readings a 3-point rise apart in one window, takes the median, and never pairs across a reset', () => {
  const r1 = 1_000_000;
  const r2 = r1 + 18_000;
  const week = 2_000_000;
  const at = (min: number) => T0 + min * 60_000;
  const rs: UsageReading[] = [
    whole(at(0), 10, r1, 20, week),
    // A rise of one point: not yet a pair, the anchor stays at 10.
    whole(at(10), 11, r1, 20, week),
    // A reading without its five-hour window is passed over, never an anchor.
    { at: at(15), fiveHour: null, sevenDay: { usedPercentage: 20, resetsAt: week } },
    // 10 -> 13: the first pair.
    whole(at(20), 13, r1, 21, week),
    // 13 -> 17: the second.
    whole(at(30), 17, r1, 23, week),
    // The window resets: 17 -> 2 is across a reset, never a pair; 2 is the new anchor.
    whole(at(40), 2, r2, 23, week),
    // 2 -> 6: the third.
    whole(at(50), 6, r2, 24, week),
    // A pair whose tokens come to nothing (another device's use) measures nothing.
    whole(at(60), 9, r2, 24, week),
  ];
  const tokens = new Map<number, number>([
    [at(20), 300_000], // 300,000 / 3 = 100,000
    [at(30), 2_000_000], // 2,000,000 / 4 = 500,000
    [at(40), 99_000_000], // across the reset: never measured
    [at(50), 1_200_000], // 1,200,000 / 4 = 300,000
    [at(60), 0],
  ]);
  const between = (a: number, b: number): number => {
    let n = 0;
    for (const [t, w] of tokens) if (t > a && t <= b) n += w;
    return n;
  };
  assert.deepEqual(calibrationRates(rs, 'fiveHour', between), [100_000, 500_000, 300_000]);
  // The week rises three points once, 20 -> 23 by minute 30, over 2,300,000 tokens.
  assert.deepEqual(calibrationRates(rs, 'sevenDay', between), [Math.round(2_300_000 / 3)]);

  const m = measureCalibration(rs, between);
  assert.deepEqual(m.fiveHour, { tokensPerPct: 300_000, samples: 3 });
  assert.deepEqual(m.sevenDay, { tokensPerPct: Math.round(2_300_000 / 3), samples: 1 });
  // An even count takes the mean of the middle two.
  assert.deepEqual(measureCalibration(rs.slice(0, 5), between).fiveHour, { tokensPerPct: 300_000, samples: 2 });
  assert.deepEqual(measureCalibration([], between).fiveHour, { tokensPerPct: null, samples: 0 });
});

test('a fall within a window starts a new anchor rather than measuring from the higher reading', () => {
  const r = 1_000_000;
  const week = 2_000_000;
  const rs = [whole(T0, 66, r, 1, week), whole(T0 + 1000, 73, r, 1, week), whole(T0 + 2000, 72, r, 1, week), whole(T0 + 60_000, 75, r, 1, week)];
  // 66 -> 73 is a pair; 73 -> 72 falls, so 72 anchors; 72 -> 75 is a pair.
  assert.deepEqual(calibrationRates(rs, 'fiveHour', (a, b) => b - a), [1000 / 7, 58_000 / 3].map(Math.round));
});

test('refreshUsageCalibration measures both windows from his readings, his transcripts and the city, stores it, and refreshes a day later', () => {
  const resets = Math.floor(T0 / 1000) + 5 * 3600;
  const sevenResets = Math.floor(T0 / 1000) + 3 * 86_400;
  const rs: Array<{ at: number; five: number; resets: number; seven: number; sevenResets: number }> = [];
  const lines: string[] = [];
  // Six pairs, each a 3-point rise of both windows over 600,000 weighted tokens.
  for (let i = 0; i <= 6; i++) {
    rs.push({ at: T0 + i * 10 * 60_000, five: 10 + 3 * i, resets, seven: 20 + 3 * i, sevenResets });
    if (i > 0) lines.push(assistantLine({ at: T0 + i * 10 * 60_000 - 60_000, id: `m${i}`, requestId: `r${i}`, model: 'claude-opus-4-1', input: 600_000 }));
  }
  writeReadings(rs);
  writeTranscript('s.jsonl', lines);
  const now = T0 + 2 * HOUR;
  const c = refreshUsageCalibration(now);
  assert.deepEqual(c.fiveHour, { tokensPerPct: 200_000, samples: 6 });
  assert.deepEqual(c.sevenDay, { tokensPerPct: 200_000, samples: 6 });
  assert.equal(c.at, now);
  assert.deepEqual(usageCalibration(), c);
  const rates = windowRates();
  assert.equal(rates.fiveHour, 200_000);
  assert.equal(rates.sevenDay, 200_000);
  assert.deepEqual(rates.measured, { fiveHour: true, sevenDay: true });

  // The city's own spend between two readings counts too; within a day the stored figure stands.
  charge({
    runId: 'run-1',
    firmId: 'quickset',
    model: 'claude:opus',
    kind: 'run',
    usage: { weightedTokens: 6_000_000, seconds: 60, usd: 0, credits: 0 },
    unattended: false,
    at: T0 + 5 * 60_000,
  });
  assert.deepEqual(refreshUsageCalibration(now + HOUR), c);
  const next = refreshUsageCalibration(now + 25 * HOUR);
  assert.equal(next.at, now + 25 * HOUR);
  // The first pair now reads (600,000 + 6,000,000) / 3, an outlier the median of six passes over.
  assert.deepEqual(next.fiveHour, { tokensPerPct: 200_000, samples: 6 });
  assert.equal(calibrationRates(readings(0), 'fiveHour', (a, b) => transcriptTokens(a, b).weighted + cityWeighted(a, b))[0], 2_200_000);
});

test('with too few pairs the windows keep the assumed rate', () => {
  const resets = Math.floor(T0 / 1000) + 5 * 3600;
  writeReadings([
    { at: T0, five: 10, resets },
    { at: T0 + HOUR, five: 14, resets },
  ]);
  writeTranscript('s.jsonl', [assistantLine({ at: T0 + 60_000, id: 'm', requestId: 'r', model: 'claude-opus-4-1', input: 4_000_000 })]);
  const c = refreshUsageCalibration(T0 + 2 * HOUR);
  assert.deepEqual(c.fiveHour, { tokensPerPct: 1_000_000, samples: 1 });
  const rates = windowRates();
  assert.equal(rates.fiveHour, DEFAULT_TOKENS_PER_PCT);
  assert.equal(rates.sevenDay, DEFAULT_TOKENS_PER_PCT / 0.25);
  assert.deepEqual(rates.measured, { fiveHour: false, sevenDay: false });
  assert.equal(usageCalibration()?.fiveHour.samples, 1);
});

test('no calibration stored reads as none, with the assumed rates', () => {
  assert.equal(usageCalibration(), null);
  assert.deepEqual(windowRates(), { fiveHour: DEFAULT_TOKENS_PER_PCT, sevenDay: DEFAULT_TOKENS_PER_PCT / 0.25, measured: { fiveHour: false, sevenDay: false } });
});
