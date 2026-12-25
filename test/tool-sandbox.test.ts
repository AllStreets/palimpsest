/** The sandbox probes behind the suite's skips: a refusal skips, any other failure does not. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { refused } from './tool-sandbox.js';

test('a probe skips its tests only when a sandbox refuses it', () => {
  assert.ok(refused({ error: Object.assign(new Error('spawnSync /bin/ps EPERM'), { code: 'EPERM' }) }));
  assert.ok(refused({ stderr: 'sandbox-exec: sandbox_apply: Operation not permitted\n' }));
  assert.ok(!refused({ stderr: '' }));
  assert.ok(!refused({ error: Object.assign(new Error('spawnSync /usr/bin/sandbox-exec ENOENT'), { code: 'ENOENT' }) }));
  assert.ok(!refused({ stderr: 'sandbox-exec: invalid profile\n' }));
});
