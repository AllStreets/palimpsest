/**
 * The drain (Dec 2): while the drain file is set the scheduler starts no new
 * run or audit, so tools/restart-engine.sh finds a quiet moment. It lifts
 * itself 3 hours after it was set, a fresh engine clears it, and the API sets
 * it. Every test runs on a temp home and an ephemeral port.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { subscribe, type Event } from '../engine/events.js';
import { paths } from '../engine/home.js';
import { clearDrain, DRAIN_MS, draining, setDraining } from '../engine/drain.js';
import { startServer } from '../engine/server.js';

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 2, 3, 0, 0).getTime();

let tempDir: string;
let previousHome: string | undefined;
let previousDist: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  previousDist = process.env.PALIMPSEST_DIST;
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-drain-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  process.env.PALIMPSEST_DIST = join(tempDir, 'dist-missing');
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  if (previousDist === undefined) delete process.env.PALIMPSEST_DIST;
  else process.env.PALIMPSEST_DIST = previousDist;
  rmSync(tempDir, { recursive: true, force: true });
});

test('the drain file sits next to the stop file in the data home', () => {
  const p = paths();
  assert.equal(join(p.drain, '..'), join(p.stop, '..'));
  assert.notEqual(p.drain, p.stop);
});

test('setting the drain writes the file with its time, and clearing it removes the file', () => {
  const seen: Event[] = [];
  const off = subscribe((e) => seen.push(e));
  try {
    assert.equal(draining(NOW), false);
    assert.equal(setDraining(true, NOW), true);
    assert.equal(existsSync(paths().drain), true);
    assert.match(readFileSync(paths().drain, 'utf8'), new RegExp(new Date(NOW).toISOString()));
    assert.equal(draining(NOW + HOUR), true);
    // Setting it again changes nothing and says nothing.
    assert.equal(setDraining(true, NOW + HOUR), true);
    assert.equal(setDraining(false, NOW + HOUR), false);
    assert.equal(existsSync(paths().drain), false);
    assert.equal(draining(NOW + HOUR), false);
    assert.deepEqual(
      seen.filter((e) => e.type === 'engine.drain').map((e) => (e.data as { draining: boolean }).draining),
      [true, false],
    );
  } finally {
    off();
  }
});

test('the drain lifts itself 3 hours after it was set, and the file goes', () => {
  assert.equal(DRAIN_MS, 3 * HOUR);
  setDraining(true, NOW);
  assert.equal(draining(NOW + 3 * HOUR - 1), true);
  assert.equal(existsSync(paths().drain), true);
  assert.equal(draining(NOW + 3 * HOUR), false);
  assert.equal(existsSync(paths().drain), false, 'an expired drain removes its file');
});

test('a drain file with no readable time is dated by its mtime, so it still expires', () => {
  writeFileSync(paths().drain, 'set by hand\n');
  const t = new Date(NOW);
  utimesSync(paths().drain, t, t);
  assert.equal(draining(NOW + HOUR), true);
  assert.equal(draining(NOW + 3 * HOUR + 1), false);
  assert.equal(existsSync(paths().drain), false);
});

test('clearDrain removes a drain the last engine left', () => {
  setDraining(true, Date.now());
  clearDrain();
  assert.equal(existsSync(paths().drain), false);
  assert.equal(draining(), false);
  clearDrain(); // with nothing set, harmless
});

test('a fresh engine starts with the drain cleared', async () => {
  setDraining(true, Date.now());
  const server = await startServer({ port: 0, claudeSettingsPath: join(tempDir, 'claude-settings.json') });
  try {
    assert.equal(existsSync(paths().drain), false);
    const health = (await (await fetch(`http://127.0.0.1:${server.port}/api/health`)).json()) as { draining: boolean };
    assert.equal(health.draining, false);
  } finally {
    await server.close();
  }
});

test('POST /api/drain sets and clears the drain, and /api/health reports it', async () => {
  const server = await startServer({ port: 0, claudeSettingsPath: join(tempDir, 'claude-settings.json') });
  const url = (p: string) => `http://127.0.0.1:${server.port}${p}`;
  const post = (body: unknown, headers: Record<string, string> = { 'x-palimpsest': '1', 'content-type': 'application/json' }) =>
    fetch(url('/api/drain'), { method: 'POST', headers, body: JSON.stringify(body) });
  const health = async () => (await (await fetch(url('/api/health'))).json()) as { ok: boolean; stopped: boolean; draining: boolean };
  try {
    assert.equal((await health()).draining, false);
    assert.equal((await post({ on: true }, { 'content-type': 'application/json' })).status, 403);
    assert.equal(existsSync(paths().drain), false);
    assert.equal((await post({ on: 'yes' })).status, 400);
    assert.equal((await post({})).status, 400);

    const on = await post({ on: true });
    assert.equal(on.status, 200);
    assert.deepEqual(await on.json(), { draining: true });
    assert.equal(existsSync(paths().drain), true);
    const h = await health();
    assert.equal(h.ok, true);
    assert.equal(h.draining, true);
    assert.equal(h.stopped, false, 'a drain is not the kill switch');

    const off = await post({ on: false });
    assert.deepEqual(await off.json(), { draining: false });
    assert.equal(existsSync(paths().drain), false);
    assert.equal((await health()).draining, false);
  } finally {
    await server.close();
  }
});

test('a client that connects to the event stream is told the drain state at once, false on a fresh engine', async () => {
  const server = await startServer({ port: 0, claudeSettingsPath: join(tempDir, 'claude-settings.json') });
  const controller = new AbortController();
  try {
    const sse = await fetch(`http://127.0.0.1:${server.port}/api/events`, { signal: controller.signal });
    const reader = sse.body!.getReader();
    let buffer = '';
    const deadline = Date.now() + 5000;
    while (!buffer.includes('event: engine.drain') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += new TextDecoder().decode(value);
    }
    assert.match(buffer, /event: engine\.drain\ndata: \{"draining":false\}/);
  } finally {
    controller.abort();
    await server.close();
  }
});

test('the restart script drains before it waits and clears the drain when it gives up', () => {
  const script = readFileSync(join(import.meta.dirname, '..', 'tools', 'restart-engine.sh'), 'utf8');
  const body = script.slice(script.indexOf('if [[ "${1:-}" != "--now" ]]'));
  const set = body.indexOf('drain true');
  const wait = body.indexOf('n=$(live)');
  const giveUp = body.indexOf('MAX_WAIT )); then');
  const clear = body.indexOf('drain false');
  const kick = body.indexOf('launchctl kickstart');
  assert.ok(set >= 0 && wait > set, 'the drain is set before the wait, inside the --now guard');
  assert.ok(clear > giveUp && clear < kick, 'giving up clears the drain');
  assert.match(script, /\/api\/drain/);
  assert.match(script, /x-palimpsest: 1/);
  assert.match(body.slice(giveUp, kick), /drain false[^\n]*\n?[^\n]*exit 1/, 'the drain is cleared before the give-up exit');
  assert.doesNotMatch(script, /\u2014/, 'no em dashes');
});
