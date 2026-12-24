import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAG_LOG_MS, lagLine } from '../engine/lag.js';

test('Dec 24: a stall is logged with its school step only when it is 5 s or more', () => {
  assert.equal(lagLine(LAG_LOG_MS - 1, { step: 'lora' }), null);
  assert.equal(lagLine(Number.NaN, null), null);
  assert.equal(lagLine(42_400, { step: 'lora' }), 'palimpsest: the engine stalled up to 42 s in the last 10 min (school step: lora)');
  assert.match(lagLine(LAG_LOG_MS, null) ?? '', /school step: none\)$/);
});
