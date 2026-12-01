/**
 * The shared voice check (test/voice.ts, Stage 5 Task 2): exportedStrings reaches every string a module exports,
 * however deep in its arrays and records (preflight F9), and assertVoice names the string that breaks his voice.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertVoice, exportedStrings } from './voice.js';

test('exportedStrings takes constants and recurses into arrays, tuples and records, skipping functions', () => {
  const mod = {
    TITLE: 'Jobs',
    STEPS: [['a', 'b'], ['c', 'd']],
    TERMS: [{ term: 'bid', means: 'an offer' }],
    WORDS: { open: 'Open', nested: { deep: 'deep' } },
    count: 3,
    nothing: null,
    say: () => 'not taken',
  };
  assert.deepEqual(exportedStrings(mod).sort(), ['Jobs', 'Open', 'a', 'an offer', 'b', 'bid', 'c', 'd', 'deep'].sort());
});

test('exportedStrings stops on a cycle', () => {
  const a: Record<string, unknown> = { s: 'x' };
  a.self = a;
  assert.deepEqual(exportedStrings({ a }), ['x']);
});

test('assertVoice fails on an em dash, "--" or an emoji, naming the string and the module', () => {
  assert.doesNotThrow(() => assertVoice(['Plain words, 12.50 credits', 'a-b'], 'm'));
  assert.throws(() => assertVoice(['one — two'], 'm'), /m: an em dash in "one — two"/);
  assert.throws(() => assertVoice(['one -- two'], 'm'), /"--" in "one -- two"/);
  assert.throws(() => assertVoice(['done \u{1F389}'], 'm'), /an emoji/);
});
