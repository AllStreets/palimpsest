/**
 * Connor's plain voice, checked once for every words module (screens redesign Stage 5 Task 2): no em dash, no
 * "--" and no emoji in any string a module exports. A words test runs
 * `assertVoice(exportedStrings(mod), '<module>')` over `import * as mod`, and adds the sentences its functions make.
 */
import assert from 'node:assert/strict';

const EM_DASH = '—';
const EMOJI = /\p{Extended_Pictographic}/u;

/**
 * Every string a words module exports: its string constants, and every string inside an exported array, tuple or
 * record, however deep (preflight F9). Functions are skipped; their sentences are checked by the words test itself.
 */
export function exportedStrings(mod: Record<string, unknown>): string[] {
  const out: string[] = [];
  const seen = new Set<object>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      out.push(v);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x);
  };
  for (const v of Object.values(mod)) walk(v);
  return out;
}

/** Fails on an em dash, "--", or an emoji, naming the string and where it came from. */
export function assertVoice(words: string[], where: string): void {
  for (const w of words) {
    assert.ok(!w.includes(EM_DASH), `${where}: an em dash in "${w}"`);
    assert.ok(!w.includes('--'), `${where}: "--" in "${w}"`);
    assert.ok(!EMOJI.test(w), `${where}: an emoji in "${w}"`);
  }
}
