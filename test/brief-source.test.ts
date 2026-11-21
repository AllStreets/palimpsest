/**
 * The Brief on the screens' layer (screens redesign Task 17), held by its
 * source where node cannot build its DOM: it mounts on the screens' shell
 * (os/screen.ts, Stage 4), whose stream is filled through OsPanel.setStream
 * and whose sheet is shown through sheet.show (which dressPanel wraps), keys are weighed rather than left as text buttons, and
 * the old dateline is gone with its import.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const UI = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'src', 'ui');
const src = readFileSync(join(UI, 'brief.ts'), 'utf8');
const words = readFileSync(join(UI, 'brief-words.ts'), 'utf8');
const shell = readFileSync(join(UI, 'os', 'screen.ts'), 'utf8');

test('the Brief fills its stream through the shell, never a stream of its own', () => {
  assert.match(src, /screen\.setStream\(streamWords\(/);
  assert.match(shell, /setStream: \(words\) => panel\.setStream\(words\)/);
  assert.doesNotMatch(src, /createStream/);
});

test('the Brief mounts on the shell, which dresses it as the panel and shows it through the sheet', () => {
  assert.match(src, /mountScreen\(parent, 'brief', /);
  assert.doesNotMatch(src, /createSheet|dressPanel/);
  assert.match(shell, /dressPanel\(sheet\)/);
  assert.match(shell, /sheet\.show\(\)/);
  assert.doesNotMatch(shell, /panel\.show/);
});

test('every key is weighed with its sum, and named with it', () => {
  assert.match(src, /weighKey\([^)]*weightOf\(a\), keySum\(item, a\) \?\? undefined\)/);
  assert.match(src, /keyAria\(item, a, head\)/);
  assert.doesNotMatch(src, /textButton\('brief-act'/);
});

test('the pins are fed the city, and shown and hidden with the screen', () => {
  assert.match(src, /city: opts\.city/);
  assert.doesNotMatch(src, /createPins/);
  assert.match(shell, /createPins\(parent, sheet\.root, list, o\.city, /);
  assert.match(shell, /pins\.show\(\)/);
  assert.match(shell, /pins\.hide\(\)/);
});

test('a run summary is revealed by a sweep, never typed', () => {
  assert.match(src, /brief-sweep/);
  assert.doesNotMatch(src, /typeIn\([^)]*summary/);
});

test('the old dateline is gone', () => {
  assert.doesNotMatch(words, /export function dateline/);
  assert.doesNotMatch(src, /\bdateline\b/);
});
