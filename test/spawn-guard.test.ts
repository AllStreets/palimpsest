/**
 * The test files' spawn guard (test/spawn-guard.ts): a child a test starts
 * through the real spawner, in its own process group, never outlives the
 * test's teardown or the test process itself (run-de751bdd0eac).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

import { realSpawner } from '../engine/exec.js';
import { guardSpawner, killSpawned, spawnedCount } from './spawn-guard.js';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
}

test('the teardown kills a hanging child in its own group, and forgets one that is done', async () => {
  const spawner = guardSpawner(realSpawner);
  const quick = spawner(process.execPath, ['-e', ''], {});
  await quick.done;
  assert.equal(spawnedCount(), 0, 'a finished child is forgotten');
  const hang = spawner(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {});
  const pid = hang.pid!;
  assert.ok(alive(pid));
  assert.equal(killSpawned(), 1);
  assert.ok(await gone(pid), 'the hanging child was killed');
  await hang.done;
  assert.equal(spawnedCount(), 0);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  test(`a test process stopped by ${sig} takes its guarded children with it`, async () => {
    const script = [
      "import { realSpawner } from '../engine/exec.js';",
      "import { guardSpawner } from './spawn-guard.js';",
      "const s = guardSpawner(realSpawner)(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {});",
      'console.log(s.pid);',
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const child = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: join(import.meta.dirname),
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let grand = 0;
    try {
      grand = await new Promise<number>((resolvePid, reject) => {
        let out = '';
        child.stdout.on('data', (d) => {
          out += d;
          if (out.includes('\n')) resolvePid(Number(out.trim()));
        });
        child.once('exit', () => reject(new Error(`exited early: ${out}`)));
      });
      assert.ok(grand > 1 && alive(grand));
      const exited = new Promise((r) => child.once('exit', r));
      child.kill(sig);
      await exited;
      assert.ok(await gone(grand), `the grandchild in its own group died with the test process (${sig})`);
    } finally {
      child.kill('SIGKILL');
      if (grand > 1) {
        try {
          process.kill(-grand, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  });
}
