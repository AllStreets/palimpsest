/**
 * Dec 3: "Accept failed: the engine did not answer". The engine is one
 * thread; while it was held (a write waiting on an outside reader's lock),
 * the server's keep-alive timer for the page's idle socket ran out, and the
 * first thing the engine did when it was free was close that socket, with
 * his Accept already sent on it: a reset, which fetch reports as a network
 * error. The page's client here is a child process, so it can send while
 * this process is held, as the webview did. Temp home, ephemeral port.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { startServer } from '../engine/server.js';

let tempDir: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ['PALIMPSEST_HOME', 'PALIMPSEST_DIST']) saved[k] = process.env[k];
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-keepalive-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  process.env.PALIMPSEST_DIST = join(tempDir, 'dist-missing');
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tempDir, { recursive: true, force: true });
});

/** The page: one keep-alive socket, a first request, then (after `waitMs`) a second on the same socket. */
const CLIENT = `
const { Agent, request } = require('node:http');
const [port, waitMs] = process.argv.slice(1).map(Number);
const agent = new Agent({ keepAlive: true, maxSockets: 1 });
const go = (method, path) => new Promise((done) => {
  const r = request({ host: '127.0.0.1', port, method, path, agent, headers: { 'x-palimpsest': '1', 'content-type': 'application/json' } }, (res) => {
    res.resume();
    res.on('end', () => done({ status: res.statusCode, reused: r.reusedSocket }));
  });
  r.on('error', (e) => done({ error: e.code || e.message, reused: r.reusedSocket }));
  r.end(method === 'POST' ? '{}' : undefined);
});
(async () => {
  const first = await go('GET', '/api/health');
  process.stdout.write(JSON.stringify({ first }) + '\\n');
  await new Promise((r) => setTimeout(r, waitMs));
  const second = await go('POST', '/api/no-such-route');
  process.stdout.write(JSON.stringify({ second }) + '\\n');
  agent.destroy();
})();
`;

test('a request sent on an idle keep-alive socket while the engine is held is answered, not reset', async () => {
  const server = await startServer({ port: 0, claudeSettingsPath: join(tempDir, 'settings.json') });
  try {
    // Node's default keep-alive timeout is 5 s: idle 5.5 s by the client's clock, the engine held for 7 s.
    const child = spawn(process.execPath, ['-e', CLIENT, String(server.port), '5500'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const lines: Array<Record<string, { status?: number; error?: string; reused?: boolean }>> = [];
    let buf = '';
    const done = new Promise<void>((resolve) => child.on('exit', () => resolve()));
    await new Promise<void>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          lines.push(JSON.parse(buf.slice(0, i)));
          buf = buf.slice(i + 1);
          if (lines.length === 1) {
            // The engine's one thread held, as a write waiting on a lock held it.
            const end = Date.now() + 7000;
            while (Date.now() < end) {
              /* held */
            }
          }
        }
      });
      child.on('exit', () => resolve());
    });
    await done;
    assert.equal(lines[0]?.first?.status, 200);
    const second = lines[1]?.second;
    assert.equal(second?.reused, true, 'the second request went on the first one\'s socket');
    assert.equal(second?.error, undefined, `the second request failed: ${second?.error}`);
    assert.equal(second?.status, 404);
  } finally {
    await server.close();
  }
});
