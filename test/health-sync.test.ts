import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Health } from '../app/src/api.js';
import { syncHealth } from '../app/src/health-sync.js';

function sink() {
  const calls: string[] = [];
  return { calls, to: { setStopped: (s: boolean) => calls.push(`stopped:${s}`), setDraining: (d: boolean) => calls.push(`draining:${d}`) } };
}

test('after a reconnect, health with draining false clears the Draining label and the Stopped readout', async () => {
  const { calls, to } = sink();
  await syncHealth(async () => ({ ok: true, version: 'x', stopped: false, draining: false }) as Health, to);
  assert.deepEqual(calls, ['stopped:false', 'draining:false']);
});

test('a health with no draining field counts as not draining; draining true shows it', async () => {
  const a = sink();
  await syncHealth(async () => ({ ok: true, version: 'x', stopped: true }) as Health, a.to);
  assert.deepEqual(a.calls, ['stopped:true', 'draining:false']);
  const b = sink();
  await syncHealth(async () => ({ ok: true, version: 'x', stopped: false, draining: true }) as Health, b.to);
  assert.deepEqual(b.calls, ['stopped:false', 'draining:true']);
});

test('a failed read is tried once more, so the label does not wait for the next reconnect', async () => {
  const { calls, to } = sink();
  let n = 0;
  await syncHealth(
    async () => {
      if (++n === 1) throw new Error('engine not up yet');
      return { ok: true, version: 'x', stopped: false, draining: false } as Health;
    },
    to,
    1,
  );
  assert.equal(n, 2);
  assert.deepEqual(calls, ['stopped:false', 'draining:false']);
});
